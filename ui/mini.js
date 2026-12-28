'use strict';

const els = {
  bridgeDot: document.getElementById('bridge-dot'),
  pinButton: document.getElementById('pin-button'),
  hideButton: document.getElementById('hide-button'),
  content: document.getElementById('content'),
  contentInner: document.getElementById('content-inner'),
  urlForm: document.getElementById('url-form'),
  urlInput: document.getElementById('url-input'),
  analyzeButton: document.getElementById('analyze-button'),
  message: document.getElementById('message'),
  result: document.getElementById('result'),
  resultHead: document.getElementById('result-head'),
  formatList: document.getElementById('format-list'),
  taskCount: document.getElementById('task-count'),
  jobs: document.getElementById('jobs'),
  jobsEmpty: document.getElementById('jobs-empty'),
  refreshJobs: document.getElementById('refresh-jobs'),
  savePath: document.getElementById('save-path'),
  openConsole: document.getElementById('open-console'),
  toast: document.getElementById('toast')
};

let currentUrl = '';
let currentResult = null;
let analyzing = false;
let analysisStartedAt = 0;
let analysisTimer = null;
let jobsTimer = null;
let toastTimer = null;
let messageTimer = null;
let lastRunning = false;
let formatListCollapsed = false;
let formatToggleButton = null;
const appBridge = window.oneDownloadApp;

function showToast(text, isError) {
  els.toast.textContent = text;
  els.toast.className = `toast show${isError ? ' error' : ''}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.className = 'toast'; }, 2600);
}

function setMessage(text, isError) {
  clearTimeout(messageTimer);
  if (!text) {
    els.message.hidden = true;
    els.message.textContent = '';
    resizePanel();
    return;
  }
  els.message.textContent = text;
  els.message.className = `message${isError ? ' error' : ''}`;
  els.message.hidden = false;
  resizePanel();
}

function setBridgeState(kind, title) {
  els.bridgeDot.className = `bridge-dot ${kind}`;
  els.bridgeDot.title = title;
}

async function getJson(url, options) {
  const res = await fetch(url, { cache: 'no-store', ...(options || {}) });
  let data = null;
  try { data = await res.json(); } catch { /* ignore */ }
  if (!res.ok) throw new Error(data && data.error || `HTTP ${res.status}`);
  return data;
}

function resizePanel() {
  if (!appBridge || typeof appBridge.resize !== 'function') return;
  // The window is 420px wide and height follows the content until the maximum.
  // content.scrollHeight is the natural height even while the current window is smaller.
  const height = Math.ceil(
    document.querySelector('.titlebar').offsetHeight
    + els.contentInner.offsetHeight
    + document.querySelector('.footer').offsetHeight
  );
  appBridge.resize(height);
}

function fmtDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor(total % 3600 / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

function clearResult() {
  currentResult = null;
  formatListCollapsed = false;
  formatToggleButton = null;
  els.result.classList.remove('formats-collapsed');
  els.formatList.hidden = false;
  els.formatList.replaceChildren();
  els.resultHead.replaceChildren();
  els.result.hidden = true;
}

function updateFormatToggle() {
  if (!formatToggleButton || !currentResult) return;
  const count = (currentResult.options || []).length;
  formatToggleButton.textContent = formatListCollapsed ? `展开 ${count} 个格式` : `收起 ${count} 个格式`;
  formatToggleButton.setAttribute('aria-expanded', String(!formatListCollapsed));
  formatToggleButton.title = formatListCollapsed ? '展开解析清单' : '收起解析清单';
  els.formatList.hidden = formatListCollapsed;
  els.result.classList.toggle('formats-collapsed', formatListCollapsed);
  resizePanel();
}

function setFormatsCollapsed(collapsed) {
  if (!currentResult) return;
  formatListCollapsed = Boolean(collapsed);
  updateFormatToggle();
}

function renderResult(data) {
  currentResult = data;
  els.resultHead.replaceChildren();

  const title = document.createElement('h3');
  title.className = 'result-title';
  title.textContent = data.title || '未命名视频';
  const meta = document.createElement('div');
  meta.className = 'result-meta';
  const left = document.createElement('span');
  left.textContent = [data.creator, data.platform, data.route, fmtDuration(data.duration)].filter(Boolean).join(' · ');
  const right = document.createElement('button');
  right.type = 'button';
  right.className = 'format-toggle';
  right.setAttribute('aria-expanded', 'true');
  right.addEventListener('click', () => setFormatsCollapsed(!formatListCollapsed));
  formatToggleButton = right;
  formatListCollapsed = false;
  els.result.classList.remove('formats-collapsed');
  els.formatList.hidden = false;
  meta.append(left, right);
  els.resultHead.append(title, meta);

  els.formatList.replaceChildren();
  (data.options || []).forEach((option) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'format-row';
    row.dataset.key = option.key;

    const main = document.createElement('span');
    main.className = 'format-main';
    const label = document.createElement('span');
    label.className = 'format-label';
    label.textContent = option.label || option.key;
    const detail = document.createElement('span');
    detail.className = 'format-detail';
    detail.textContent = [option.container, option.details].filter(Boolean).join(' · ');
    main.append(label, detail);

    const size = document.createElement('span');
    size.className = 'format-size';
    size.textContent = option.size || '';
    const arrow = document.createElement('span');
    arrow.className = 'format-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '↓';
    row.append(main, size, arrow);
    row.addEventListener('click', () => submitDownload(option, row));
    els.formatList.append(row);
  });
  els.result.hidden = false;
  updateFormatToggle();
}

function analysisProgressText() {
  const elapsed = Math.max(0, (Date.now() - analysisStartedAt) / 1000);
  return `正在检查可用格式 · 已等待 ${Math.floor(elapsed)} 秒`;

}

async function analyze() {
  const url = els.urlInput.value.trim();
  if (!url || analyzing) return;
  analyzing = true;
  currentUrl = url;
  clearResult();
  els.analyzeButton.disabled = true;
  els.analyzeButton.textContent = '解析中';
  analysisStartedAt = Date.now();
  setMessage(analysisProgressText());
  clearInterval(analysisTimer);
  analysisTimer = setInterval(() => {
    if (analyzing) setMessage(analysisProgressText());
  }, 500);
  try {
    const data = await getJson('/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url })
    });
    if (!data || !data.ok) throw Object.assign(new Error(data?.error || '解析失败'),{analysis:data});
    currentUrl=data.url || url;
    setMessage('');
    renderResult(data);
    setBridgeState('ok', '本地桥已连接');
  } catch (error) {
    setMessage(error.message || String(error), true);
    if (error.analysis) setBridgeState('ok','本地服务正常，作品解析失败');
    else setBridgeState('bad','本地服务未连接');
    if (error.analysis?.openSource) showSource(els.message,url);
  } finally {
    clearInterval(analysisTimer);
    analysisTimer = null;
    analyzing = false;
    els.analyzeButton.disabled = false;
    els.analyzeButton.textContent = '解析';
    resizePanel();
  }
}

async function submitDownload(option, row) {
  if (!currentUrl || !currentResult) return;
  if (row) row.disabled = true;
  try {
    const data = await getJson('/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: currentUrl, key: option.key })
    });
    if (!data || !data.ok) throw new Error(data && data.error || '提交失败');
    showToast('已开始下载');
    setFormatsCollapsed(true);
    await loadJobs();
  } catch (error) {
    showToast(error.message || String(error), true);
  } finally {
    if (row) row.disabled = false;
  }
}

function stateLabel(job) {
  if (job.status === 'done') return '已完成';
  if (job.status === 'error') return '失败';
  if (job.status === 'running') return `${Math.max(0, Math.min(100, Math.round(job.percent || 0)))}%`;
  return job.status || '';
}

function renderJob(job) {
  const card = document.createElement('article');
  card.className = `job ${job.status || ''}`;
  const top = document.createElement('div');
  top.className = 'job-top';
  const title = document.createElement('p');
  title.className = 'job-title';
  title.textContent = job.title || job.label || '视频任务';
  const state = document.createElement('span');
  state.className = 'job-state';
  state.textContent = stateLabel(job);
  top.append(title, state);

  const progress = document.createElement('div');
  progress.className = 'progress';
  const fill = document.createElement('div');
  fill.className = 'progress-fill';
  fill.style.width = `${job.status === 'done' ? 100 : Math.max(0, Math.min(100, Number(job.percent) || 0))}%`;
  progress.append(fill);

  const foot = document.createElement('div');
  foot.className = 'job-foot';
  const detail = document.createElement('span');
  detail.className = 'job-detail';
  detail.textContent = [job.label, job.message].filter(Boolean).join(' · ') || (job.status === 'error' ? job.error : '');
  foot.append(detail);
  if (job.status === 'done' && job.file) {
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'link';
    open.textContent = '打开';
    open.addEventListener('click', () => revealPath(job.file));
    foot.append(open);
  }
  card.append(top, progress, foot);
  return card;
}

function renderJobs(list) {
  els.jobs.replaceChildren();
  list.slice(0, 8).forEach((job) => els.jobs.append(renderJob(job)));
  els.taskCount.textContent = list.length ? String(list.length) : '';
  els.jobsEmpty.hidden = list.length > 0;
  resizePanel();
}

async function loadJobs() {
  try {
    const data = await getJson('/jobs');
    renderJobs(data.jobs || []);
    const running = (data.jobs || []).some((job) => job.status === 'running');
    if (running) startJobsPolling();
    setBridgeState('ok', '本地桥已连接');
    return data;
  } catch {
    setBridgeState('bad', '本地桥未连接');
    return null;
  }
}

function startJobsPolling() {
  if (jobsTimer) return;
  jobsTimer = setInterval(() => {
    if (document.hidden) return;
    loadJobs().then((data) => {
      const running = data && (data.jobs || []).some((job) => job.status === 'running');
      if (lastRunning && !running) showToast('下载任务有更新');
      lastRunning = Boolean(running);
      if (!data || !running) {
        clearInterval(jobsTimer);
        jobsTimer = null;
      }
    });
  }, 800);
}

async function revealPath(path) {
  try {
    const data = await getJson('/reveal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path })
    });
    if (!data || !data.ok) throw new Error(data && data.error || '无法打开');
  } catch (error) {
    showToast(error.message || String(error), true);
  }
}

async function refreshConfig() {
  try {
    const data = await getJson('/config');
    if (data && data.ok) {
      els.savePath.textContent = `保存到 ${data.dir || ''}`;
      els.savePath.title = data.dir || '';
    }
  } catch {
    // The bridge dot indicates connectivity.
  }
}

async function checkBridge() {
  try {
    const data = await getJson('/ping');
    if (!data || !data.ok) throw new Error('bad bridge response');
    setBridgeState('ok', '本地桥已连接');
    await refreshConfig();
  } catch {
    setBridgeState('bad', '本地桥未连接');
    setMessage('本地桥未运行。请在 Code Tools/OneDownload-macOS 中运行 start-bridge.command。', true);
  }
}

function setPinned(pinned) {
  els.pinButton.setAttribute('aria-pressed', pinned ? 'true' : 'false');
  els.pinButton.title = pinned ? '取消固定（恢复失焦自动隐藏）' : '固定面板（关闭失焦自动隐藏）';
}

async function restorePinState() {
  if (!appBridge || typeof appBridge.getPinned !== 'function') return;
  try { setPinned(Boolean(await appBridge.getPinned())); } catch { /* ignore */ }
}

els.urlForm.addEventListener('submit', (event) => {
  event.preventDefault();
  analyze();
});

els.refreshJobs.addEventListener('click', () => { loadJobs(); });

els.pinButton.addEventListener('click', async () => {
  if (!appBridge || typeof appBridge.togglePin !== 'function') return;
  try { setPinned(Boolean(await appBridge.togglePin())); } catch { /* ignore */ }
});

els.hideButton.addEventListener('click', () => {
  if (appBridge && typeof appBridge.hide === 'function') appBridge.hide();
});

els.openConsole.addEventListener('click', () => {
  if (appBridge && typeof appBridge.openConsole === 'function') {
    appBridge.openConsole();
  } else {
    window.open('http://127.0.0.1:17890/', '_blank');
  }
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && appBridge && typeof appBridge.hide === 'function') {
    appBridge.hide();
  }
});

window.addEventListener('focus', () => {
  if (!analyzing && !currentUrl) els.urlInput.focus();
  loadJobs();
  refreshConfig();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    loadJobs();
    refreshConfig();
    resizePanel();
  }
});

window.addEventListener('load', async () => {
  await restorePinState();
  await checkBridge();
  await loadJobs();
  startJobsPolling();
  resizePanel();
  setTimeout(resizePanel, 60);
});

function showSource(container,url) {
  const button=document.createElement('button');
  button.type='button';
  button.className='link';
  button.textContent='打开原作品 ↗';
  button.onclick=async ()=>{
    try {await getJson('/open-source',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url})});}
    catch(e){button.textContent=e.message;}
  };
  container.append(' ',button);
  resizePanel();
}
