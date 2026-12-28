'use strict';

// OneDownload for Mac bridge.
// Local-only HTTP API + control-panel server for the OneDownload browser extension.
// Uses the yt-dlp macOS binary for general sites and captures the current <video>
// source as a fallback for sites (notably Douyin/Xiaohongshu) whose page APIs block
// yt-dlp unless a full browser session is available.

const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');


const APP_NAME = 'OneDownload for Mac';
const VERSION = '0.3.0';
const routes = require('./platforms');
const media = require('./media');
const PORT = Number(process.env.ONE_DOWNLOAD_PORT || 17890);
const BIN_DIR = path.resolve(process.env.ONE_DOWNLOAD_BIN || path.join(__dirname, 'bin'));
const UI_DIR = path.resolve(__dirname, '..', 'ui');
const DATA_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'OneDownloadMac');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const LOG_PATH = path.join(DATA_DIR, 'download.log');
const BRIDGE_INFO_PATH = path.join(DATA_DIR, 'bridge.json');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const YTDLP = path.join(BIN_DIR, 'yt-dlp');
const FFMPEG = path.join(BIN_DIR, 'ffmpeg');
const FFPROBE = path.join(BIN_DIR, 'ffprobe');
const PYTHON = path.join(BIN_DIR, 'python', 'bin', 'python3');
const YTDLP_PYZ = path.join(BIN_DIR, 'yt-dlp.pyz');
const NODE = process.execPath;
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const STARTED_AT = Date.now();
const ANALYZE_ATTEMPT_TIMEOUT_MS = 10_000;
const ANALYZE_EXTENDED_TIMEOUT_MS = 30_000;
const validateUrl = routes.normalize;

let config = {
  dir: path.join(os.homedir(), 'Downloads')
};

const jobs = new Map();
const analysisCache = new Map();

function log(message) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.appendFileSync(LOG_PATH, `${new Date().toISOString()} ${routes.redact(message)}\n`, 'utf8');
  } catch {
    // Logging must never break a download.
  }
}



function expandHome(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (text === '~') return os.homedir();
  if (text.startsWith('~/')) return path.join(os.homedir(), text.slice(2));
  return text;
}

async function loadConfig() {
  try {
    const raw = await fsp.readFile(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.dir === 'string' && parsed.dir.trim()) config.dir = parsed.dir;
  } catch {
    // First run: use the default directory.
  }
  await ensureUsableDirectory(config.dir).catch(() => {});
}

async function saveConfig() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${CONFIG_PATH}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(config, null, 2), 'utf8');
  await fsp.rename(tmp, CONFIG_PATH);
}

async function ensureUsableDirectory(dir) {
  if (!dir || typeof dir !== 'string') throw new Error('保存目录无效');
  const resolved = path.resolve(expandHome(dir));
  await fsp.mkdir(resolved, { recursive: true });
  const probe = path.join(resolved, `.onedownload-write-test-${id()}`);
  await fsp.writeFile(probe, 'ok');
  await fsp.unlink(probe).catch(() => {});
  return resolved;
}

async function setSaveDirectory(dir) {
  const resolved = await ensureUsableDirectory(dir);
  config.dir = resolved;
  await saveConfig();
  return resolved;
}

function nowMs() {
  return Date.now();
}

function id() {
  return crypto.randomUUID().replace(/-/g, '');
}

function isHttpUrl(value) {
  try {
    const u = new URL(value);
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function platformFor(url) { return routes.site(url).name; }

function sanitizePageVideoUrl(value) {
  if (typeof value !== 'string' || !isHttpUrl(value)) return '';
  // Douyin uses a tiny static app placeholder in some <video> elements.
  if (/douyinstatic\.com\/obj\/douyin-pc-web\//i.test(value)) return '';
  return value;
}

function cleanError(text) {
  const lines = String(text || '').replace(/([?&](?:token|appKey|expiredAt)=)[^&\s]+/gi, '$1***').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const preferred = lines.find((line) => /^ERROR:/i.test(line)) || lines.find((line) => /error|需要|失败|超时/i.test(line)) || lines[lines.length - 1] || '操作失败';
  if (/XPC_VERIFY/.test(preferred)) return '新片场返回了验证页。请先在浏览器完成网站验证。';
  if (/XPC_PERMISSION/.test(preferred)) return '新片场当前会话的下载标志为关闭。已停止站内下载，请在作品页核对授权。';
  if (/\[Xinpianchang\].*Unable to extract next\.js data/i.test(preferred)) return '未读到新片场作品数据，请在浏览器确认作品页能正常打开。';
  if (/\[Xinpianchang\].*JSON metadata.*HTTP Error 403/i.test(preferred)) {
    return '新片场拒绝了视频信息请求（403）。请在作品页确认访问和下载权限。';
  }
  return preferred.replace(/^ERROR:\s*/i, '').slice(0, 500);
}

function runCapture(command, args, options = {}) {
  const timeoutMs = options.timeoutMs ?? 30_000;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, {
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONNOUSERSITE: '1', PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH || ''}` },
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = Buffer.alloc(0);
    let stderr = Buffer.alloc(0);
    let settled = false;
    let timer = null;
    let timedOut = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 64 * 1024 * 1024) stdout = Buffer.concat([stdout, chunk]);
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 8 * 1024 * 1024) stderr = Buffer.concat([stderr, chunk]);
    });
    child.on('error', (error) => finish(reject, error));
    child.on('close', (code, signal) => finish(resolve, {
      code,
      signal,
      timedOut,
      stdout: stdout.toString('utf8'),
      stderr: stderr.toString('utf8')
    }));
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGTERM'); } catch { /* best effort */ }
        setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* best effort */ } }, 2_000).unref();
      }, timeoutMs);
    }
  });
}

function runStream(command, args, handlers, options = {}) {
  const timeoutMs = options.timeoutMs ?? 0;
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, {
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONNOUSERSITE: '1', PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH || ''}` },
        stdio: ['ignore', 'pipe', 'pipe']
      });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let outBuffer = '';
    let errBuffer = '';
    let stderrTail = '';
    let settled = false;
    let timer = null;
    let timedOut = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    const onStdout = (chunk) => {
      outBuffer += chunk;
      const lines = outBuffer.split(/\r?\n/);
      outBuffer = lines.pop() || '';
      for (const line of lines) {
        stdout += line + '\n';
        try { handlers.onLine?.(line); } catch { /* ignore observer errors */ }
      }
    };
    const onStderr = (chunk) => {
      errBuffer += chunk;
      stderrTail = (stderrTail + chunk).slice(-32_000);
      const lines = errBuffer.split(/\r?\n/);
      errBuffer = lines.pop() || '';
      for (const line of lines) {
        try { handlers.onLine?.(line); } catch { /* ignore observer errors */ }
      }
    };
    child.stdout.on('data', onStdout);
    child.stderr.on('data', onStderr);
    child.on('error', (error) => finish(reject, error));
    child.on('close', (code, signal) => {
      if (outBuffer) {
        stdout += outBuffer + '\n';
        try { handlers.onLine?.(outBuffer); } catch { /* ignore */ }
      }
      finish(resolve, { code, signal, timedOut, stdout, stderr: stderrTail });
    });
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        try { child.kill('SIGTERM'); } catch { /* best effort */ }
        setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* best effort */ } }, 2_000).unref();
      }, timeoutMs);
    }
  });
}

// Use the same public page context for the metadata request and the
// subsequent re-extraction during download. Never forward query parameters.
function xpcArgs(url) {
  if (!/^https?:\/\/(?:www\.)?xinpianchang\.com\/a[0-9]+(?:[/?#]|$)/i.test(url)) return [];
  const origin = 'https://www.xinpianchang.com';
  return ['--referer', origin + '/', '--add-headers', 'Origin:' + origin,
    '--user-agent', BROWSER_UA];
}

function ytDlpBaseArgs(url) {
  return [
    '--ignore-config',
    ...xpcArgs(url),
    '--no-playlist',
    '--encoding', 'utf-8',
    '--js-runtimes', `node:${NODE}`,
    // visionos is the JS-less YouTube client in current yt-dlp. Limiting the
    // extraction to it avoids a second full player request and JS challenge,
    // which is the main reason analysis used to take 30-45 seconds here.
    ...(routes.site(url).id==='youtube' ? ['--extractor-args','youtube:player_client=visionos;skip=hls,dash'] : []),
    '--socket-timeout', '20',
    '--retries', '2',
    '--fragment-retries', '2',
    '--ffmpeg-location', BIN_DIR
  ];
}

function ytDlpAvailable() {
  return fs.existsSync(YTDLP) || (fs.existsSync(PYTHON) && fs.existsSync(YTDLP_PYZ));
}

// Only the dedicated XPC child process loads this adapter. The short-lived
// values stay in Python memory and are never passed on the command line.
function xpcUrl(url) {
  if (!xpcArgs(url).length) return url;
  const u = new URL(url);
  for (const name of ['searchKw','from','index']) u.searchParams.delete(name);
  u.hash = '';
  return u.href;
}

function ytDlpInvocation(url) {
  if ((routes.site(url).id==='xyz' || xpcArgs(url).length) && (!fs.existsSync(PYTHON) || !fs.existsSync(YTDLP_PYZ)))
    throw Error('平台解析组件缺失，请修复安装。');
  if (routes.site(url).id === 'xyz') return { command: PYTHON, args: ['-B', path.join(__dirname,'podcast.py'),YTDLP_PYZ] };
  if (xpcArgs(url).length) {
    return { command: PYTHON, args: ['-B', path.join(__dirname,'xpc.py'), YTDLP_PYZ] };
  }

  if (fs.existsSync(PYTHON) && fs.existsSync(YTDLP_PYZ)) {
    return { command: PYTHON, args: ['-B',YTDLP_PYZ] };
  }
  return { command: YTDLP, args: [] };
}

function hasCodec(codec) {
  return Boolean(codec) && codec !== 'none';
}

function codecName(codec) {
  const text = String(codec || '');
  if (text === 'none' || !text) return '无';
  if (text.startsWith('avc') || text === 'h264') return 'H.264';
  if (text.startsWith('av01')) return 'AV1';
  if (text.startsWith('vp')) return 'VP9';
  if (text.startsWith('mp4a') || text === 'aac') return 'AAC';
  if (text.startsWith('opus')) return 'Opus';
  return text.split('.')[0].toUpperCase();
}

function formatSize(bytes, estimated) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '大小未知';
  let size = bytes / 1024 / 1024;
  let unit = 'MB';
  if (size >= 1024) {
    size /= 1024;
    unit = 'GB';
  }
  return `${estimated ? '约 ' : ''}${size.toFixed(1)} ${unit}`;
}

function videoCodecPriority(codec) {
  const name = codecName(codec);
  if (name === 'H.264') return 0;
  if (name === 'AV1') return 1;
  if (name === 'VP9') return 2;
  return 3;
}

function audioContainerPriority(ext) {
  const value = String(ext || '').toLowerCase();
  if (value === 'm4a') return 0;
  if (value === 'mp3') return 1;
  if (value === 'webm') return 2;
  if (value === 'ogg' || value === 'oga' || value === 'opus') return 3;
  if (value === 'flac' || value === 'wav' || value === 'aiff') return 4;
  return 5;
}

function parseVideoInfo(info, sourceUrl) {
  if (!info || typeof info !== 'object') throw new Error('解析结果为空');
  if (info.is_live === true) throw new Error('这条链接正在直播，请结束后再解析回放。');
  const title = String(info.title || info.fulltitle || '').trim();
  if (!title) throw new Error('未读取到视频标题，请检查链接后重试。');
  const duration = Number.isFinite(info.duration) ? info.duration : 0;
  const sources = [];

  for (const f of Array.isArray(info.formats) ? info.formats : []) {
    if (!f || f.has_drm === true) continue;
    const formatId = String(f.format_id || '');
    const ext = String(f.ext || '');
    // Progressive MP4 entries from this extractor omit both codec names.
    const progressive = ['xpc','douyin','xhs','ig'].includes(routes.site(sourceUrl).id) && ext === 'mp4' && f.height > 0
      && !f.vcodec && !f.acodec && /^https?$/.test(f.protocol || '');
    const vcodec = String(f.vcodec || (progressive ? '未知编码' : ''));
    const acodec = String(f.acodec || (progressive ? '音轨待确认' : ''));
    if (!formatId || !f.url || (!hasCodec(vcodec) && !hasCodec(acodec))) continue;
    let size = Number(f.filesize || 0);
    let estimated = false;
    if (size <= 0) {
      size = Number(f.filesize_approx || 0);
      estimated = size > 0;
    }
    let bitrate = Number(f.tbr || 0);
    if (bitrate <= 0) bitrate = Number(f.abr || 0) + Number(f.vbr || 0);
    if (size <= 0 && bitrate > 0 && duration > 0) {
      size = bitrate * 1000 / 8 * duration;
      estimated = true;
    }
    sources.push({
      id: formatId,
      ext,
      video: vcodec,
      audio: acodec,
      width: Number(f.width)||0,
      height: Number.isFinite(f.height) ? Number(f.height) : 0,
      fps: Number.isFinite(f.fps) ? Number(f.fps) : 0,
      bitrate,
      size,
      estimated,
      language: String(f.language || ''),
      preference: Number.isFinite(f.language_preference) ? Number(f.language_preference) : 0,
      protocol: String(f.protocol || ''),
      dynamicRange: String(f.dynamic_range || '')
    });
  }

  const audio = sources.filter((x) => !hasCodec(x.video) && hasCodec(x.audio));
  const bestAudio = (mp4) => audio
    .filter((x) => !mp4 || x.ext === 'm4a')
    .slice()
    .sort((a, b) => (b.preference - a.preference) || (b.bitrate - a.bitrate) || ((b.protocol === 'https' ? 1 : 0) - (a.protocol === 'https' ? 1 : 0)))[0];

  const videoSources = sources.filter((x) => hasCodec(x.video) && x.height > 0);
  const bestMp4Audio = bestAudio(true);
  const bestAnyAudio = bestAudio(false);

  const makeCandidate = (videoSource, audioSource, combined, requireMp4) => {
    if (requireMp4 && videoSource.ext !== 'mp4') return null;
    if (!combined && !audioSource) return null;
    const container = combined
      ? videoSource.ext
      : videoSource.ext === 'mp4' && audioSource.ext === 'm4a'
        ? 'mp4'
        : videoSource.ext === 'webm' && audioSource.ext === 'webm'
          ? 'webm'
          : 'mkv';
    if (requireMp4 && container !== 'mp4') return null;
    return { videoSource, audioSource, combined, container };
  };

  const collectCandidates = (requireMp4) => {
    const list = [];
    for (const source of videoSources) {
      const combined = hasCodec(source.audio);
      const audioSource = combined ? null : (requireMp4 ? bestMp4Audio : bestAnyAudio);
      const candidate = makeCandidate(source, audioSource, combined, requireMp4);
      if (candidate) list.push(candidate);
    }
    return list;
  };

  // Prefer formats with sound. Label silent sources only when no audio is exposed.
  let videoCandidates = collectCandidates(true);
  let requireMp4 = true;
  if (!videoCandidates.length) {
    videoCandidates = collectCandidates(false);
    requireMp4 = false;
  }

  if (!videoCandidates.length && !audio.length && ['ig','xhs','douyin'].includes(routes.site(sourceUrl).id)) {
    videoCandidates=videoSources.filter(f=>f.ext==='mp4' && f.audio==='none')
      .map(videoSource=>({videoSource, combined:true, silent:true, container:'mp4'}));
    requireMp4=true;
  }
  const compareVideoCandidate = (a, b) => {
    const aHttps = a.videoSource.protocol === 'https' ? 0 : 1;
    const bHttps = b.videoSource.protocol === 'https' ? 0 : 1;
    if (aHttps !== bHttps) return aHttps - bHttps;
    const aCodec = videoCodecPriority(a.videoSource.video);
    const bCodec = videoCodecPriority(b.videoSource.video);
    if (aCodec !== bCodec) return aCodec - bCodec;
    if (a.combined !== b.combined) return a.combined ? -1 : 1;
    if (b.videoSource.fps !== a.videoSource.fps) return b.videoSource.fps - a.videoSource.fps;
    if (b.videoSource.bitrate !== a.videoSource.bitrate) return b.videoSource.bitrate - a.videoSource.bitrate;
    return (b.videoSource.size || 0) - (a.videoSource.size || 0);
  };

  const byHeight = new Map();
  for (const candidate of videoCandidates) {
    const height = candidate.videoSource.height;
    const current = byHeight.get(height);
    if (!current || compareVideoCandidate(candidate, current) < 0) byHeight.set(height, candidate);
  }

  const options = [];
  const selectedHeights = [...byHeight.keys()].sort((a, b) => b - a).slice(0, 4);
  for (const height of selectedHeights) {
    const candidate = byHeight.get(height);
    const { videoSource, audioSource, combined, container } = candidate;
    const selector = combined ? videoSource.id : `${videoSource.id}+${audioSource.id}`;
    const size = combined
      ? videoSource.size
      : (videoSource.size > 0 && audioSource.size > 0 ? videoSource.size + audioSource.size : 0);
    const estimated = !combined || videoSource.estimated;
    const resolution = videoSource.width && videoSource.height>videoSource.width ? `${videoSource.width} × ${videoSource.height}` : `${videoSource.height}p`;
    const label = `${resolution}${videoSource.fps > 0 ? ` · ${videoSource.fps.toFixed(0)} fps` : ''}${videoSource.dynamicRange && videoSource.dynamicRange !== 'SDR' ? ` · ${videoSource.dynamicRange}` : ''}`;
    const audioCodec = combined ? codecName(videoSource.audio) : codecName(audioSource.audio);
    const language = combined ? videoSource.language : audioSource.language;
    options.push({
      key: selector,
      label: candidate.silent ? label+' · 仅画面（无音轨）' : label,
      silent: !!candidate.silent,
      container: (requireMp4 ? 'MP4' : container.toUpperCase()),
      size: formatSize(size, estimated),
      details: candidate.silent ? '源文件未提供音轨' : videoSource.audio === '音轨待确认' ? 'MP4 · 下载后检查音视频轨' : `${codecName(videoSource.video)} + ${audioCodec}${language ? ` · ${language}` : ''}`,
      audio: false,
      height: videoSource.height
    });
  }

  // Pure audio: keep the preferred/original audio language, one best stream
  // per common container/codec, and at most three choices.
  const maxAudioPreference = audio.length ? Math.max(...audio.map((x) => x.preference)) : 0;
  const preferredAudio = audio.filter((x) => x.preference === maxAudioPreference);
  const audioGroups = new Map();
  for (const source of preferredAudio) {
    const key = `${source.ext}|${codecName(source.audio)}`;
    const current = audioGroups.get(key);
    if (!current
      || (source.protocol === 'https') > (current.protocol === 'https')
      || ((source.protocol === 'https') === (current.protocol === 'https') && source.bitrate > current.bitrate)) {
      audioGroups.set(key, source);
    }
  }
  const selectedAudio = [...audioGroups.values()]
    .sort((a, b) => (audioContainerPriority(a.ext) - audioContainerPriority(b.ext)) || (b.bitrate - a.bitrate))
    .slice(0, 3);
  const directMp3 = selectedAudio.some((source) => source.ext === 'mp3');
  const directAudio = directMp3 ? selectedAudio : selectedAudio.slice(0, 2);
  const audioOptions = directAudio.map((source) => ({
      key: source.id,
      label: `仅音频${source.bitrate > 0 ? ` · ${source.bitrate.toFixed(0)} kbps` : ''}`,
      container: source.ext.toUpperCase(),
      size: formatSize(source.size, source.estimated),
      details: `${codecName(source.audio)}${source.language ? ` · ${source.language}` : ''}`,
      audio: true,
      height: 0
    }));
  if (selectedAudio.length && !directMp3) {
    const mp3Kbps = 192;
    audioOptions.push({
      key: 'audio-mp3',
      label: '仅音频 · MP3',
      container: 'MP3',
      size: formatSize(duration > 0 ? mp3Kbps * 1000 / 8 * duration : 0, true),
      details: `约 ${mp3Kbps} kbps · 转换`,
      audio: true,
      height: 0,
      transcode: 'mp3'
    });
  }
  audioOptions.sort((a, b) => audioContainerPriority(a.container) - audioContainerPriority(b.container));
  options.push(...audioOptions);

  if (!options.length) throw new Error('未找到可下载的音视频版本，请检查链接后重试。');

  return {
    url: sourceUrl,
    title,
    duration,
    creator: String(info.uploader || info.channel || info.creator || ''),
    platform: platformFor(sourceUrl),
    options
  };
}

async function runYtDlpAnalyze(url, timeoutMs = ANALYZE_ATTEMPT_TIMEOUT_MS) {
  if (!ytDlpAvailable()) throw new Error('下载组件缺失：yt-dlp。请重新安装 OneDownload for Mac。');
  const yt = ytDlpInvocation(url);
  const startedAt = Date.now();
  const args = [
    ...ytDlpBaseArgs(url),
    '--ignore-no-formats-error',
    '--dump-single-json',
    '--', xpcUrl(url)
  ];
  const result = await runCapture(yt.command, [...yt.args, ...args], { timeoutMs });
  if (result.code !== 0) {
    const message = result.timedOut ? '解析超时，请稍后重试。' : cleanError(result.stderr);
    log(`analyze yt-dlp error (${Date.now() - startedAt}ms): ${message}`);
    const error = new Error(message);
    if (result.timedOut) error.analyzeTimedOut = true;
    error.analyzeRetryable = Boolean(result.timedOut)
      || /connection reset|TransportError|ETIMEDOUT|ECONNRESET|temporar(?:y|ily)|timed out|unable to download (?:webpage|api page)/i.test(String(result.stderr || ''));
    throw error;
  }
  let info;
  try {
    info = JSON.parse(result.stdout);
  } catch {
    log(`analyze yt-dlp returned invalid JSON (${Date.now() - startedAt}ms) for ${url}`);
    throw new Error('解析器没有返回有效的 JSON。');
  }
  if (info._type==='playlist' || info._type==='multi_video') throw Error('该链接包含多条内容，请选择一条独立作品。');
  if (info.has_drm || (info.formats?.length && info.formats.every(f=>f.has_drm))) throw Error('DRM 保护内容。');
  // Some mobile sites omit codec and resolution metadata for progressive MP4.
  // Inspect one ordinary media file before offering silent-only variants.
  if (['ig','xhs','douyin'].includes(routes.site(url).id) && Array.isArray(info.formats)
      && !info.formats.some(f=>hasCodec(f.acodec))) {
    const file=info.formats.find(f=>!f.has_drm && f.ext==='mp4' && !f.height
      && !f.vcodec && media.allowed(url,f.url));
    if(file) {
      const probe=await probeUrl(file.url,new URL(url).origin+'/',5000);
      if(probe?.video){
        Object.assign(file,{height:probe.height,width:probe.width,vcodec:probe.video.codec_name,
          acodec:probe.audio?.codec_name || 'none'});
        if(!info.duration)info.duration=probe.duration;
      }
    }
  }
  return parseVideoInfo(info, url);
}

function parseProbeOutput(text) {
  const data = JSON.parse(text || '{}');
  const streams = Array.isArray(data.streams) ? data.streams : [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const audio = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(data.format && data.format.duration) || 0;
  const formatName = String(data.format && data.format.format_name || '');
  let container = '';
  if (/mp4/i.test(formatName)) container = 'MP4';
  else if (/webm/i.test(formatName)) container = 'WEBM';
  else if (/matroska/i.test(formatName)) container = 'MKV';
  else if (/quicktime/i.test(formatName)) container = 'MOV';
  else if (/mp3/i.test(formatName)) container = 'MP3';
  else if (/mpeg/i.test(formatName)) container = 'MP3';
  return {
    video,
    audio,
    duration,
    container,
    width: video && Number(video.width) || 0,
    height: video && Number(video.height) || 0,
    videoCodec: video ? codecName(video.codec_name) : '',
    audioCodec: audio ? codecName(audio.codec_name) : ''
  };
}

async function probeUrl(url, referer, timeoutMs = 10_000) {
  if (!fs.existsSync(FFPROBE)) return null;
  try {
    const headers = `Referer: ${referer}\r\nUser-Agent: ${BROWSER_UA}\r\n`;
    const result = await runCapture(FFPROBE, [
      '-v', 'error',
      '-rw_timeout', '8000000',
      '-headers', headers,
      '-show_entries', 'stream=codec_type,codec_name,width,height:stream_disposition=attached_pic:format=duration,format_name',
      '-of', 'json',
      url
    ], { timeoutMs });
    if (result.code !== 0) return null;
    return parseProbeOutput(result.stdout);
  } catch {
    return null;
  }
}

async function analyzeDirectPageVideo(url, page) {
  const sourceUrl = sanitizePageVideoUrl(page && page.videoUrl);
  if(page?.protectedMedia) throw Error('播放器限制保存。');
  if (!sourceUrl) throw new Error('当前页面没有可直取的视频源。');
  let origin = '';
  try { origin = new URL(url).origin + '/'; } catch { /* ignore */ }
  if (!media.allowed(url,sourceUrl)) throw Error('当前媒体地址与作品平台不匹配。');
  const probe = await probeUrl(sourceUrl, origin, 8000);
  if (!probe?.video) throw Error('页面视频未通过预检，请打开具体作品并播放后再试。');
  const height = probe && probe.height || (page && Number(page.height)) || 0;
  const title = String(page && page.title || '').trim().slice(0, 160) || `${platformFor(url) || '页面'}视频`;
  const container = probe && probe.container || 'MP4';
  const details = [
    '页面直取',
    probe && probe.videoCodec && probe.audioCodec ? `${probe.videoCodec} + ${probe.audioCodec}` : '',
    probe && probe.video && !probe.audio ? '无音轨' : ''
  ].filter(Boolean).join(' · ');
  return {
    url,
    title,
    duration: probe && probe.duration || 0,
    creator: '',
    platform: String(page && page.platform || platformFor(url)),
    options: [{
      key: 'page-direct',
      label: (height ? (probe.width && height>probe.width ? `${probe.width} × ${height}` : `${height}p`) + ' · 当前页面视频' : '当前页面视频') + (!probe.audio ? '（无音轨）' : ''),
      silent: !probe.audio,
      container,
      size: '页面直取',
      details,
      audio: false,
      height
    }]
  };
}

function cacheAnalysis(url, analysis) {
  analysisCache.set(url, { analysis, at: Date.now() });
  if (analysisCache.size > 60) {
    const oldest = [...analysisCache.entries()].sort((a, b) => a[1].at - b[1].at).slice(0, 20).map(([key]) => key);
    for (const key of oldest) analysisCache.delete(key);
  }
}

async function analyze(url, page, options = {}) {
  url = validateUrl(url);
  const site = routes.site(url);
  const src = sanitizePageVideoUrl(page?.videoUrl);
  if(page?.protectedMedia) throw Object.assign(Error("该播放器限制保存，请查看平台提供的下载选项。"), {code:"restricted"});
  if (src && media.allowed(url,src)) {
    try {
      const direct = await analyzeDirectPageVideo(url,page);
      direct.route = '页面视频';
      return direct;
    } catch (e) { log('page probe: '+e.message); }
  }
  try {
    const parsed=await runYtDlpAnalyze(url,options.timeoutMs);
    parsed.route=site.id==='xyz'?'公开单集':site.id==='xpc'?'作品页':'链接解析';
    cacheAnalysis(url,parsed);
    return parsed;
  } catch(error) {
    throw routes.describe(error,url);
  }
}

function selectedOption(analysis, key) {
  if (!analysis || !Array.isArray(analysis.options)) return null;
  return analysis.options.find((option) => option.key === key) || null;
}

async function downloadWithYtDlp(job, analysis, option, directory) {
  if (!ytDlpAvailable() || !fs.existsSync(FFMPEG)) throw new Error('下载组件缺失：yt-dlp 或 FFmpeg。请重新安装 OneDownload for Mac。');
  const yt = ytDlpInvocation(analysis.url);
  await fsp.mkdir(directory, { recursive: true });
  const args = [
    ...ytDlpBaseArgs(analysis.url),
    '--newline', '--progress',
    '--windows-filenames',
    '--no-overwrites',
    '--continue',
    '-P', directory,
    '-P', `temp:${directory}`,
    '-o', '%(title).120B [%(id)s] [%(format_id)s].%(ext)s',
    '-f', option.transcode ? 'bestaudio/best' : option.key,
    '--progress-template', 'download:PROGRESS:%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s',
    '--print', 'after_move:FINAL:%(filepath)s'
  ];
  if (option.transcode === 'mp3') {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', '2');
  } else if (!option.audio) {
    args.push('--merge-output-format', String(option.container || 'mp4').toLowerCase());
  }
  args.push('--', xpcUrl(analysis.url));
  let output = '';
  let previousPercent = -1;
  let streamIndex = 0;
  const result = await runStream(yt.command, [...yt.args, ...args], {
    onLine(line) {
      if (line.startsWith('FINAL:')) {
        output = line.slice(6).trim();
      } else if (line.startsWith('PROGRESS:')) {
        const fields = line.slice(9).split('|');
        const value = Number.parseFloat(String(fields[0] || '').replace('%', '').trim());
        if (!Number.isFinite(value)) return;
        const separateStreams = option.key.includes('+');
        if (separateStreams && previousPercent >= 99.9 && value < 1) streamIndex = 1;
        previousPercent = value;
        const overall = separateStreams
          ? (streamIndex === 0 ? value * 0.86 : 86 + value * 0.08)
          : value * 0.94;
        const speed = String(fields[1] || '').trim();
        job.percent = Math.max(0, Math.min(94, overall));
        job.message = `${separateStreams ? (streamIndex === 0 ? '下载视频' : '下载音频') : '下载中'} ${value.toFixed(1)}%${speed ? ` · ${speed}` : ''}`;
        job.updatedAt = nowMs();
      } else if (line.includes('[Merger]')) {
        job.message = '正在合并视频和声音…';
        job.percent = Math.max(job.percent, 96);
        job.updatedAt = nowMs();
      }
    }
  }, { timeoutMs: 6 * 60 * 60 * 1000 });
  if (result.code !== 0) {
    const err = new Error(cleanError(result.stderr));
    const classified = routes.describe(err,analysis.url);
    throw classified.code==='page_needed' ? err : classified;
  }
  if (!output || !fs.existsSync(output)) throw new Error('未找到下载成品，请稍后重试或查看日志。');
  job.message = '正在检查音视频轨…';
  job.percent = 98;
  const probe = await probeFile(output);
  if (!probe?.duration) throw new Error('成品时长无效，请重新解析。');
  if (option.audio && (!probe || !probe.audio)) throw new Error('成品缺少音轨，已标记失败。');
  if (!option.audio && (!probe || !probe.video)) throw new Error('成品缺少视频轨，已标记失败。');
  if (!option.audio && !option.silent && probe && !probe.audio) throw new Error('成品缺少音轨，已标记失败。');
  return { file: output, probe };
}



async function probeFile(file) {
  if (!fs.existsSync(FFPROBE)) return null;
  try {
    const result = await runCapture(FFPROBE, [
      '-v', 'error',
      '-show_entries', 'stream=codec_type,codec_name,width,height:stream_disposition=attached_pic:format=duration,format_name',
      '-of', 'json',
      file
    ], { timeoutMs: 30_000 });
    if (result.code !== 0) return null;
    return parseProbeOutput(result.stdout);
  } catch {
    return null;
  }
}

function sanitizeFilename(name) {
  let stem = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim();
  stem = stem.replace(/[. ]+$/g, '');
  if (!stem) stem = 'OneDownload video';
  return stem.slice(0, 100);
}

function createJob(url, key, directory, page) {
  const jobId = id();
  const job = {
    id: jobId,
    url,
    key,
    directory,
    page: page || null,
    title: '',
    status: 'running',
    percent: 0,
    message: '准备解析…',
    file: '',
    error: '',
    createdAt: nowMs(),
    updatedAt: nowMs()
  };
  jobs.set(jobId, job);
  return job;
}

async function runJob(job) {
  try {
    let analysis;
    if (job.key === 'page-direct' && sanitizePageVideoUrl(job.page && job.page.videoUrl)) {
      analysis = await analyzeDirectPageVideo(job.url, job.page);
    } else {
      const cached = analysisCache.get(job.url);
      if (cached && nowMs() - cached.at < 10 * 60 * 1000) {
        analysis = cached.analysis;
      } else {
        analysis = await analyze(job.url, job.page, { timeoutMs: ANALYZE_EXTENDED_TIMEOUT_MS });
      }
    }
    const option = selectedOption(analysis, job.key);
    if (!option) throw new Error('所选格式已过期，请重新解析链接后再下载。');
    job.title = analysis.title;
    job.label = option.label;
    job.key = option.key;
    job.percent = 1;
    job.message = '开始下载…';
    job.updatedAt = nowMs();
    const result=await media.stage(job.directory,async dir=>{
      if(option.key==='page-direct') {
        const copy=await media.copyPage(job,analysis,dir,BROWSER_UA,sanitizeFilename(analysis.title),probeFile);
        if (!option.silent && !copy.probe.audio) throw Error('成品缺少预期音轨。');
        return copy;
      }
      return downloadWithYtDlp(job,analysis,option,dir);
    });

    job.file = result.file;
    job.percent = 100;
    job.status = 'done';
    job.message = option.audio
      ? '下载完成 · 音频检查通过'
      : result.probe && result.probe.video && !result.probe.audio
        ? '下载完成 · 仅画面，无音轨'
        : '下载完成 · 音视频检查通过';
    job.updatedAt = nowMs();
    log(`job done ${job.id} ${job.file}`);
  } catch (error) {
    job.status = 'error';
    job.error = routes.redact(error.message || String(error));
    job.message = job.error;
    job.updatedAt = nowMs();
    log(`job failed ${job.id}: ${job.error}`);
  }
}

function pruneJobs() {
  const cutoff = nowMs() - 60 * 60 * 1000;
  for (const [jobId, job] of jobs) {
    if (job.status !== 'running' && job.updatedAt < cutoff) jobs.delete(jobId);
  }
}

function json(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

async function readBody(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('请求内容过大');
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    throw new Error('请求 JSON 无效');
  }
}

function allowedOrigin(origin) {
  if (!origin) return true;
  if (origin.startsWith('chrome-extension://') || origin.startsWith('moz-extension://')) return true;
  return origin === `http://127.0.0.1:${PORT}` || origin === `http://localhost:${PORT}`;
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (!origin) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Vary': 'Origin'
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const UI_FILES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.css': 'app.css',
  '/app.js': 'app.js',
  '/favicon.svg': 'favicon.svg',
  '/mini': 'mini.html',
  '/mini.html': 'mini.html',
  '/mini.css': 'mini.css',
  '/mini.js': 'mini.js'
};

async function serveUi(req, res, file) {
  if (file.includes('..') || file.includes('\0') || file.includes('\\')) {
    json(res, 400, { ok: false, error: 'bad path' });
    return;
  }
  const full = path.join(UI_DIR, file);
  if (!full.startsWith(UI_DIR + path.sep)) {
    json(res, 400, { ok: false, error: 'bad path' });
    return;
  }
  try {
    const data = await fsp.readFile(full);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Content-Length': data.length,
      'Cache-Control': 'no-store'
    });
    res.end(data);
  } catch {
    json(res, 404, { ok: false, error: 'not found' });
  }
}

async function handle(req, res) {
  const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const pathname = reqUrl.pathname.replace(/\/+$/, '') || '/';
  const origin = req.headers.origin;
  if (![`localhost:${PORT}`,`127.0.0.1:${PORT}`].includes(req.headers.host) || !allowedOrigin(origin)) {
    json(res, 403, { ok: false, error: 'origin not allowed' });
    return;
  }
  const cors = corsHeaders(req);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    res.end();
    return;
  }

  if (UI_FILES[pathname]) {
    if (req.method !== 'GET') {
      json(res, 405, { ok: false, error: 'method not allowed' }, cors);
      return;
    }
    await serveUi(req, res, UI_FILES[pathname]);
    return;
  }

  if (pathname === '/ping' || pathname === '/health') {
    json(res, 200, {
      ok: true,
      app: APP_NAME,
      version: VERSION,
      platforms:routes.sites.map(s=>s.name),
      port: PORT,
      startedAt: STARTED_AT,
      dir: config.dir,
      tools: {
        ytDlp: ytDlpAvailable(),
        ffmpeg: fs.existsSync(FFMPEG),
        ffprobe: fs.existsSync(FFPROBE)
      }
    }, cors);
    return;
  }

  if (pathname === '/config') {
    if (req.method === 'GET') {
      json(res, 200, { ok: true, version: VERSION, dir: config.dir }, cors);
      return;
    }
    if (req.method === 'POST') {
      try {
        const body = await readBody(req);
        if (typeof body.dir !== 'string' || !body.dir.trim()) throw new Error('请填写保存目录');
        const dir = await setSaveDirectory(body.dir);
        json(res, 200, { ok: true, dir }, cors);
      } catch (error) {
        json(res, 400, { ok: false, error: error.message || String(error) }, cors);
      }
      return;
    }
    json(res, 405, { ok: false, error: 'method not allowed' }, cors);
    return;
  }

  if (pathname === '/open-source') {
    if (req.method !== 'POST' || origin !== 'http://'+req.headers.host) {
      json(res,403,{ok:false,error:'请从本机面板打开作品。'},cors); return;
    }
    try {
      const url = validateUrl((await readBody(req)).url);
      if(routes.site(url).id==='generic' || !url.startsWith('https://') || new URL(url).port)
        throw Error('仅支持已识别平台的 HTTPS 作品链接。');
      const result=await runCapture('/usr/bin/open',[url],{timeoutMs:5000});
      if(result.code!==0) throw Error('请在浏览器手动打开作品链接。');
      json(res,200,{ok:true},cors);
    } catch(e) { json(res,400,{ok:false,error:e.message},cors); }
    return;
  }

  if (pathname === '/analyze') {
    if (req.method !== 'POST') {
      json(res, 405, { ok: false, error: 'method not allowed' }, cors);
      return;
    }
    const startedAt = Date.now();
    let url = '';
    try {
      const body = await readBody(req);
      url = validateUrl(body.url);
      const pageVideoUrl = sanitizePageVideoUrl(body.page && body.page.videoUrl);
      const cacheable = !pageVideoUrl && !body.refresh;
      if (cacheable) {
        const cached = analysisCache.get(url);
        if (cached && nowMs() - cached.at < 10 * 60 * 1000) {
          log(`analyze cache hit (${Date.now() - startedAt}ms): ${url}`);
          json(res, 200, { ok: true, ...cached.analysis, cached: true }, cors);
          return;
        }
      }

      const phases = routes.steps(url);

      let lastError = null;
      for (let i = 0; i < phases.length; i++) {
        const phase = phases[i];
        const attemptStarted = Date.now();
        log(`analyze attempt ${i + 1}/${phases.length} (${phase.label}, ${phase.timeoutMs}ms) start: ${url}`);
        try {
          const analysis = await analyze(url, body.page, { timeoutMs: phase.timeoutMs });
          log(`analyze attempt ${i + 1}/${phases.length} ok (${Date.now() - attemptStarted}ms): ${url} — ${analysis.options.length} 个格式`);
          json(res, 200, { ok: true, ...analysis, cached: false }, cors);
          return;
        } catch (error) {
          lastError = error;
          log(`analyze attempt ${i + 1}/${phases.length} failed (${Date.now() - attemptStarted}ms): ${url} — ${error.message || String(error)}`);
          if (!error.analyzeTimedOut && !error.analyzeRetryable) throw error;
        }
      }
      if (lastError && !lastError.analyzeTimedOut) throw lastError;
      const failure = new Error(platformFor(url)+' · 解析超时，请检查网络后重试。');
      failure.analyzeTimedOut = true;
      throw failure;
    } catch (error) {
      log(`analyze failed (${Date.now() - startedAt}ms): ${url || '(invalid url)'} — ${error.message || String(error)}`);
      json(res, 200, { ok: false, code:error.code||'analysis', openSource:!!url && routes.site(url).id!=='generic' && url.startsWith('https://'), error:routes.redact(error.message||error) }, cors);
    }
    return;
  }

  if (pathname === '/download') {
    if (req.method !== 'POST') {
      json(res, 405, { ok: false, error: 'method not allowed' }, cors);
      return;
    }
    try {
      const body = await readBody(req);
      const url = validateUrl(body.url);
      const key = typeof body.key === 'string' ? body.key : '';
      if (!key) throw Error('请先选择下载格式。');
      const page = body.page && typeof body.page === 'object' ? body.page : null;
      let directory;
      if (typeof body.dir === 'string' && body.dir.trim()) {
        directory = await ensureUsableDirectory(body.dir);
      } else {
        directory = await ensureUsableDirectory(config.dir);
      }
      const existing=[...jobs.values()].find(j=>j.status==='running' && j.url===url && j.key===key && j.directory===directory);
      if(existing){json(res,200,{ok:true,id:existing.id,existing:true},cors);return;}
      const job = createJob(url, key, directory, page);
      if (page && page.title && !job.title) job.title = String(page.title).slice(0, 160);
      runJob(job).catch((error) => log(`unhandled job error: ${error.message || error}`));
      json(res, 200, { ok: true, id: job.id }, cors);
    } catch (error) {
      json(res, 400, { ok: false, error: error.message || String(error) }, cors);
    }
    return;
  }

  if (pathname === '/progress') {
    if (req.method !== 'GET') {
      json(res, 405, { ok: false, error: 'method not allowed' }, cors);
      return;
    }
    const jobId = reqUrl.searchParams.get('id') || '';
    const job = jobs.get(jobId);
    if (!job) {
      json(res, 200, { ok: false, error: 'unknown id' }, cors);
      return;
    }
    json(res, 200, {
      ok: true,
      status: job.status,
      percent: job.percent,
      message: job.message,
      file: job.file,
      error: job.error,
      title: job.title
    }, cors);
    return;
  }

  if (pathname === '/jobs') {
    if (req.method !== 'GET') {
      json(res, 405, { ok: false, error: 'method not allowed' }, cors);
      return;
    }
    pruneJobs();
    const list = [...jobs.values()].sort((a, b) => b.createdAt - a.createdAt).slice(0, 50);
    json(res, 200, { ok: true, jobs: list.map(({page,url,...item})=>({...item,url:routes.redact(url)})), dir: config.dir }, cors);
    return;
  }

  if (pathname === '/reveal') {
    if (req.method !== 'POST') {
      json(res, 405, { ok: false, error: 'method not allowed' }, cors);
      return;
    }
    try {
      const body = await readBody(req);
      const target = String(body.path || '').trim();
      if (!target) throw new Error('缺少路径');
      const exists = await fsp.access(target).then(() => true).catch(() => false);
      if (!exists) throw new Error('文件或目录不存在');
      const stat = await fsp.stat(target);
      const child = spawn('/usr/bin/open', stat.isDirectory() ? [target] : ['-R', target], { detached: true, stdio: 'ignore' });
      child.unref();
      json(res, 200, { ok: true }, cors);
    } catch (error) {
      json(res, 200, { ok: false, error: error.message || String(error) }, cors);
    }
    return;
  }

  if (pathname === '/choose-dir') {
    if (req.method !== 'POST') {
      json(res, 405, { ok: false, error: 'method not allowed' }, cors);
      return;
    }
    try {
      const result = await runCapture('/usr/bin/osascript', [
        '-e',
        'POSIX path of (choose folder with prompt "选择 OneDownload 保存目录")'
      ], { timeoutMs: 120_000 });
      const chosen = result.stdout.trim();
      if (result.code !== 0 || !chosen) throw new Error(cleanError(result.stderr) || '未选择文件夹');
      const dir = await setSaveDirectory(chosen);
      json(res, 200, { ok: true, dir }, cors);
    } catch (error) {
      json(res, 200, { ok: false, error: error.message || String(error) }, cors);
    }
    return;
  }

  json(res, 404, { ok: false, error: 'not found' }, cors);
}

async function start() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.mkdir(CACHE_DIR, { recursive: true });
  await loadConfig();
  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      log(`handler error: ${error.stack || error.message}`);
      try {
        if (!res.headersSent) json(res, 500, { ok: false, error: error.message || String(error) });
        else res.end();
      } catch { /* ignore */ }
    });
  });
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      log(`port ${PORT} already in use; exiting`);
      process.exit(0);
    }
    log(`server error: ${error.message}`);
    process.exit(1);
  });
  server.listen(PORT, '127.0.0.1', async () => {
    try {
      await fsp.writeFile(BRIDGE_INFO_PATH, JSON.stringify({ pid: process.pid, port: PORT, startedAt: STARTED_AT }, null, 2));
    } catch { /* ignore */ }
    log(`listening on 127.0.0.1:${PORT}`);
    console.log(`${APP_NAME} ${VERSION} listening on http://127.0.0.1:${PORT}/`);
  });
  const shutdown = () => {
    log('shutting down');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2_000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if(require.main===module){
setInterval(pruneJobs, 5 * 60 * 1000).unref();

start().catch((error) => {
  log(`fatal: ${error.stack || error.message}`);
  console.error(error);
  process.exit(1);
});

}
module.exports={analyze,ytDlpBaseArgs,xpcArgs,xpcUrl,cleanError,ytDlpInvocation,parseVideoInfo,parseProbeOutput,runJob,createJob,probeFile};
