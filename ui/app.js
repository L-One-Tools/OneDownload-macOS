'use strict';

const els = {
  bridgeState: document.getElementById('bridge-state'),
  bridgeStateText: document.getElementById('bridge-state-text'),
  saveDir: document.getElementById('save-dir'),
  changeDir: document.getElementById('change-dir'),
  openDir: document.getElementById('open-dir'),
  analyzeForm: document.getElementById('analyze-form'),
  urlInput: document.getElementById('url-input'),
  analyzeButton: document.getElementById('analyze-button'),
  analyzeStatus: document.getElementById('analyze-status'),
  result: document.getElementById('result'),
  jobs: document.getElementById('jobs'),
  jobsEmpty: document.getElementById('jobs-empty'),
  refreshJobs: document.getElementById('refresh-jobs'),
  toast: document.getElementById('toast'),
  dirDialog: document.getElementById('dir-dialog'),
  dirForm: document.getElementById('dir-form'),
  dirInput: document.getElementById('dir-input'),
  dirCancel: document.getElementById('dir-cancel')
};

let currentUrl = '';
let currentAnalysis = null;
let currentDir = '';
let analysisTimer = null;
let toastTimer = null;
let busyAnalyzing = false;
let jobsPollTimer = null;
let formatListCollapsed = false;
let formatToggleButton = null;

function setHidden(el, hidden) {
  el.hidden = hidden;
}

function toast(message, isError) {
  els.toast.textContent = message;
  els.toast.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.className = 'toast'; }, 3200);
}

function authHeaders(json) {
  return json ? { 'Content-Type': 'application/json' } : {};
}

async function getJson(url, options) {
  const res = await fetch(url, { cache: 'no-store', ...(options || {}) });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new Error(data && data.error || `HTTP ${res.status}`);
  return data;
}

function setBridgeState(kind, text) {
  els.bridgeState.className = `connection ${kind}`;
  els.bridgeStateText.textContent = text;
}

function setDir(dir) {
  currentDir = dir || '';
  els.saveDir.textContent = currentDir || '未设置';
  els.saveDir.title = currentDir || '';
}

function fmtDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor(total % 3600 / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function metaText(analysis) {
  return [analysis.creator, analysis.platform, analysis.route, fmtDuration(analysis.duration)].filter(Boolean).join(' · ');
}

function clearResult(message, isError) {
  currentAnalysis = null;
  formatListCollapsed = false;
  formatToggleButton = null;
  els.result.classList.remove('formats-collapsed');
  els.result.replaceChildren();
  setHidden(els.result, true);
  if (message) {
    els.analyzeStatus.textContent = message;
    els.analyzeStatus.className = `status-line${isError ? ' error' : ''}`;
    setHidden(els.analyzeStatus, false);
  } else {
    setHidden(els.analyzeStatus, true);
  }
}

function formatRow(option) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'format-row';
  button.dataset.key = option.key;

  const main = document.createElement('span');
  main.className = 'format-main';
  const label = document.createElement('span');
  label.className = 'format-label';
  label.textContent = option.label || option.key;
  const details = document.createElement('span');
  details.className = 'format-details';
  details.textContent = [option.container, option.details].filter(Boolean).join(' · ');
  main.append(label, details);

  const size = document.createElement('span');
  size.className = 'format-size';
  size.textContent = option.size || '';

  const arrow = document.createElement('span');
  arrow.className = 'format-arrow';
  arrow.setAttribute('aria-hidden', 'true');
  arrow.textContent = '↓';

  button.append(main, size, arrow);
  button.addEventListener('click', () => startDownload(option, button));
  return button;
}

function renderResult(analysis) {
  currentAnalysis = analysis;
  els.result.replaceChildren();

  const meta = document.createElement('div');
  meta.className = 'result-meta';
  const text = document.createElement('div');
  const title = document.createElement('h3');
  title.className = 'result-title';
  title.textContent = analysis.title || '未命名视频';
  const sub = document.createElement('p');
  sub.className = 'result-sub';
  sub.textContent = metaText(analysis) || analysis.url || '';
  text.append(title, sub);
  const pill = document.createElement('button');
  pill.type = 'button';
  pill.className = 'pill format-toggle';
  pill.setAttribute('aria-expanded', 'true');
  pill.addEventListener('click', () => setFormatsCollapsed(!formatListCollapsed));
  formatToggleButton = pill;
  formatListCollapsed = false;
  els.result.classList.remove('formats-collapsed');
  meta.append(text, pill);

  const options = document.createElement('div');
  options.className = 'options';
  (analysis.options || []).forEach((option) => options.append(formatRow(option)));
  if (!analysis.options || !analysis.options.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    empty.textContent = '没有可选格式，请换一个链接重试。';
    options.append(empty);
  }

  els.result.append(meta, options);
  setHidden(els.result, false);
  els.analyzeStatus.hidden = true;
  updateFormatToggle();
}

function updateFormatToggle() {
  if (!formatToggleButton || !currentAnalysis) return;
  const count = (currentAnalysis.options || []).length;
  formatToggleButton.textContent = formatListCollapsed ? `展开 ${count} 个格式` : `收起 ${count} 个格式`;
  formatToggleButton.setAttribute('aria-expanded', String(!formatListCollapsed));
  formatToggleButton.title = formatListCollapsed ? '展开解析清单' : '收起解析清单';
  els.result.classList.toggle('formats-collapsed', formatListCollapsed);
}

function setFormatsCollapsed(collapsed) {
  if (!currentAnalysis) return;
  formatListCollapsed = Boolean(collapsed);
  updateFormatToggle();
}

function analysisStatusText(started) {
  const elapsed = Math.max(0, (Date.now() - started) / 1000);
  return `正在检查可用格式 · 已等待 ${Math.floor(elapsed)} 秒`;

}

async function analyzeUrl(url) {
  currentUrl = url;
  clearResult('正在检查可用格式…');
  els.analyzeButton.disabled = true;
  busyAnalyzing = true;
  const started = Date.now();
  analysisTimer = setInterval(() => {
    els.analyzeStatus.textContent = analysisStatusText(started);
  }, 500);
  try {
    const data = await getJson('/analyze', {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ url })
    });
    if (!data || !data.ok) throw Object.assign(new Error(data?.error || '解析失败'),{analysis:data});
    currentUrl=data.url || url;
    renderResult(data);
  } catch (error) {
    clearResult(error.message || String(error), true);
    if(error.analysis?.openSource) showSource(els.analyzeStatus,url);
  } finally {
    clearInterval(analysisTimer);
    analysisTimer = null;
    els.analyzeButton.disabled = false;
    busyAnalyzing = false;
  }
}

async function startDownload(option, button) {
  if (!currentAnalysis || !currentUrl) return;
  if (button) button.disabled = true;
  try {
    const data = await getJson('/download', {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ url: currentUrl, key: option.key })
    });
    if (!data || !data.ok) throw new Error(data && data.error || '提交失败');
    toast('已加入下载任务');
    setFormatsCollapsed(true);
    await loadJobs();
    startJobsPolling();
  } catch (error) {
    toast(error.message || String(error), true);
  } finally {
    if (button) button.disabled = false;
  }
}

function statusLabel(job) {
  if (job.status === 'done') return '已完成';
  if (job.status === 'error') return '失败';
  if (job.status === 'running') return `${Math.max(0, Math.min(100, Math.round(job.percent || 0)))}%`;
  return job.status || '等待';
}

function jobCard(job) {
  const card = document.createElement('article');
  card.className = `job ${job.status || ''}`;
  card.dataset.id = job.id;

  const top = document.createElement('div');
  top.className = 'job-top';
  const titleWrap = document.createElement('div');
  const title = document.createElement('p');
  title.className = 'job-title';
  title.textContent = job.title || job.label || '视频任务';
  if (!job.title) {
    const muted = document.createElement('span');
    muted.className = 'job-default';
    muted.textContent = '（等待解析）';
    title.append(muted);
  }
  titleWrap.append(title);
  const state = document.createElement('span');
  state.className = 'job-state';
  state.textContent = statusLabel(job);
  top.append(titleWrap, state);

  const progress = document.createElement('div');
  progress.className = 'progress';
  const fill = document.createElement('div');
  fill.className = 'progress-fill';
  const pct = job.status === 'done' ? 100 : Math.max(0, Math.min(100, Number(job.percent) || 0));
  fill.style.width = `${pct}%`;
  if (job.status === 'error') fill.style.background = 'var(--bad)';
  progress.append(fill);

  const foot = document.createElement('div');
  foot.className = 'job-foot';
  const detail = document.createElement('span');
  detail.className = 'job-detail';
  const labelBits = [job.label, job.message].filter(Boolean).join(' · ');
  detail.textContent = labelBits || (job.status === 'error' ? job.error : '');
  foot.append(detail);

  if (job.status === 'done' && job.file) {
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'text-button';
    open.textContent = '打开文件夹';
    open.addEventListener('click', () => revealPath(job.file));
    foot.append(open);
  } else if (job.status === 'error' && job.error) {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'text-button';
    retry.textContent = '重新解析页面';
    retry.addEventListener('click', () => {
      if (job.url) els.urlInput.value = job.url;
      els.urlInput.focus();
      toast('已填入原作品地址，若链接含临时参数请重新复制。');
    });
    foot.append(retry);
  }

  card.append(top, progress, foot);
  return card;
}

function renderJobs(data) {
  const list = data && Array.isArray(data.jobs) ? data.jobs : [];
  els.jobs.replaceChildren();
  list.slice(0, 12).forEach((job) => els.jobs.append(jobCard(job)));
  setHidden(els.jobsEmpty, list.length > 0);
}

async function loadJobs() {
  try {
    const data = await getJson('/jobs');
    renderJobs(data);
  } catch {
    // The bridge connection indicator already reports connectivity.
  }
}

function startJobsPolling() {
  if (jobsPollTimer) return;
  jobsPollTimer = setInterval(async () => {
    if (document.hidden) return;
    try {
      const data = await getJson('/jobs');
      renderJobs(data);
      if (data && data.jobs && !data.jobs.some((job) => job.status === 'running')) {
        clearInterval(jobsPollTimer);
        jobsPollTimer = null;
      }
    } catch {
      clearInterval(jobsPollTimer);
      jobsPollTimer = null;
    }
  }, 900);
}

async function revealPath(path) {
  try {
    const data = await getJson('/reveal', {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ path })
    });
    if (!data || !data.ok) throw new Error(data && data.error || '无法打开');
  } catch (error) {
    toast(error.message || String(error), true);
  }
}

async function refreshConfig() {
  try {
    const data = await getJson('/config');
    if (data && data.ok) setDir(data.dir);
  } catch {
    // Connection panel reports the actual problem.
  }
}

async function checkBridge() {
  try {
    const data = await getJson('/ping');
    if (!data || !data.ok) throw new Error('本地桥返回无效状态');
    setDir(data.dir);
    const toolsOk = data.tools && data.tools.ytDlp && data.tools.ffmpeg && data.tools.ffprobe;
    setBridgeState(toolsOk ? 'ok' : 'bad', toolsOk ? '本地桥已连接' : '下载组件缺失');
    if (!toolsOk) toast('下载组件不完整，请检查 bridge/bin 目录。', true);
  } catch {
    setBridgeState('bad', '本地桥未运行');
    toast('连接不上本地桥，请先启动 OneDownload for Mac。', true);
  }
}

els.analyzeForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (busyAnalyzing) return;
  const url = els.urlInput.value.trim();
  if (!url) return;
  analyzeUrl(url);
});

els.refreshJobs.addEventListener('click', () => { loadJobs(); });

els.changeDir.addEventListener('click', () => {
  els.dirInput.value = currentDir;
  if (typeof els.dirDialog.showModal === 'function') els.dirDialog.showModal();
  else {
    const chosen = window.prompt('保存目录', currentDir);
    if (chosen) saveDir(chosen);
  }
});

els.dirCancel.addEventListener('click', () => els.dirDialog.close());

els.dirForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  await saveDir(els.dirInput.value.trim());
});

async function saveDir(dir) {
  if (!dir) return;
  try {
    const data = await getJson('/config', {
      method: 'POST',
      headers: authHeaders(true),
      body: JSON.stringify({ dir })
    });
    if (!data || !data.ok) throw new Error(data && data.error || '保存失败');
    setDir(data.dir);
    els.dirDialog.close();
    toast('保存目录已更新');
  } catch (error) {
    toast(error.message || String(error), true);
  }
}

els.openDir.addEventListener('click', () => {
  if (currentDir) revealPath(currentDir);
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) loadJobs();
});

window.addEventListener('load', async () => {
  await checkBridge();
  await loadJobs();
  startJobsPolling();
});

function showSource(container,url) {
  const button=document.createElement('button');
  button.type='button';
  button.className='text-button';
  button.textContent='打开原作品 ↗';
  button.onclick=async ()=>{
    try {await getJson('/open-source',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})});}
    catch(e){button.textContent=e.message;}
  };
  container.append(' ',button);

}
