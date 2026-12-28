(function () {
  if (window.__odBridgeLoaded) return;
  window.__odBridgeLoaded = true;

  const ANALYZE_TIMEOUT = 80000;
  const ANALYZE_ATTEMPTS = 1;
  const STORE_KEY = "od_tasks";

  const btn = document.createElement("div");
  btn.id = "od-bridge-button";
  btn.title = "用 OneDownload 下载当前页面";
  btn.textContent = "⬇";
  document.documentElement.appendChild(btn);

  const panel = document.createElement("div");
  panel.id = "od-bridge-panel";
  panel.style.display = "none";
  document.documentElement.appendChild(panel);

  panel.addEventListener("mousemove", function () { lastActive = Date.now(); hovering = true; });
  panel.addEventListener("mouseenter", function () { lastActive = Date.now(); hovering = true; });
  panel.addEventListener("mouseleave", function () { lastActive = Date.now(); hovering = false; });
  panel.addEventListener("click", function () { lastActive = Date.now(); });
  panel.addEventListener("keydown", function () { lastActive = Date.now(); });
  panel.addEventListener("wheel", function () { lastActive = Date.now(); }, { passive: true });

  // 无操作 2 秒自动收起（鼠标停在面板上时不收，避免看不到）
  setInterval(function () {
    if (panel.style.display !== "block") return;
    if (busy) { lastActive = Date.now(); return; }        // 解析中不收起
    if (hovering) { lastActive = Date.now(); return; }    // 鼠标在面板上不收起
    if (Date.now() - lastActive > 2000) close();
  }, 300);

  let busy = false;
  let saveDir = "";
  let cache = { url: "", res: null, at: 0 };

  let refreshing = false;
  let tasks = [];
  let lastActive = Date.now();
  let hovering = false;
  let storeReady = false;

  // ---------- 任务记忆 ----------
  function loadTasks(done) {
    try {
      chrome.storage.local.get([STORE_KEY], function (data) {
        const stored = data && data[STORE_KEY];
        if (Array.isArray(stored)) tasks = stored;
        storeReady = true;
        tasks.forEach(function (t) { if (t.status === "running" || t.status === "submitting") resume(t); });
        if (done) done();
      });
    } catch (e) { storeReady = true; if (done) done(); }
  }

  function saveTasks() {
    try { chrome.storage.local.set({ [STORE_KEY]: tasks.slice(0, 50) }); } catch (e) { }
  }

  function upsert(task) {
    const i = tasks.findIndex(function (t) { return t.id === task.id; });
    if (i >= 0) Object.assign(tasks[i], task); else tasks.unshift(task);
    tasks = tasks.slice(0, 50);
    saveTasks();
    if (panel.style.display !== "block" || !cache.res) return;
    if (!updateTaskDom(task)) refreshIfOpen();
  }

  function workUrl(url) {
    try {
      const u=new URL(url);
      const key=['v','modal_id','vid'].find(k=>u.searchParams.has(k));
      return u.origin+u.pathname+(key?'?'+key+'='+encodeURIComponent(u.searchParams.get(key)):'');
    } catch { return ''; }
  }
  function tasksFor(url) { return tasks.filter(t=>workUrl(t.url)===workUrl(url)); }

  function resume(t) {
    if (!t.id) return;
    setTimeout(function () { pollTask(t.id); }, 300);
  }

  function pollTask(id) {
    send({ type: "od-progress", id: id }, 15000).then(function (st) {
      const t = tasks.find(function (x) { return x.id === id; });
      if (!t) return;
      if (!st || !st.ok) {
        t.misses = (t.misses || 0) + 1;
        if (t.misses >= 5) {
          t.status = "unknown";
          t.message = "拿不到任务进度，可能已结束，去保存目录确认";
          upsert(t);
          return;
        }
        upsert(t);
        setTimeout(function () { pollTask(id); }, 900);
        return;
      }
      t.misses = 0;
      t.status = st.status;
      t.percent = st.percent;
      t.message = st.message;
      if (st.file) t.file = st.file;
      if (st.error) t.error = st.error;
      upsert(t);
      if (st.status === "running") setTimeout(function () { pollTask(id); }, 500);
    });
  }

  // ---------- 通用 ----------
  function close() { panel.style.display = "none"; panel.innerHTML = ""; }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  function send(msg, timeoutMs) {
    return new Promise(function (resolve) {
      let settled = false;
      const timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        resolve({ ok: false, timeout: true, error: "请求超时（" + Math.round(timeoutMs / 1000) + " 秒无响应）" });
      }, timeoutMs);
      try {
        chrome.runtime.sendMessage(msg, function (res) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(res || { ok: false, error: "没有收到响应" });
        });
      } catch (e) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function thumbFor(url) {
    const href = String(url || location.href);
    const yt = /[?&]v=([\w-]{6,})/.exec(href);
    if (yt) return "https://i.ytimg.com/vi/" + yt[1] + "/mqdefault.jpg";
    const og = document.querySelector('meta[property="og:image"]');
    if (og && og.content) return og.content;
    const v = document.querySelector("video");
    if (v && v.poster) return v.poster;
    const img = document.querySelector("ytd-player img, #thumbnail img, img.thumbnail");
    if (img && img.getAttribute("src")) return img.getAttribute("src");
    return "";
  }

  // Only inspect visible video elements on supported pages after a click.
  function wantsPageVideo(url) {
    try {
      const host = new URL(url).hostname;
      return /(^|\.)(douyin|xiaohongshu|instagram)\.com$/.test(host);
    } catch (e) {
      return false;
    }
  }

  function collectPage() {
    let protectedMedia=false;
    const videos = Array.from(wantsPageVideo(location.href) ? document.querySelectorAll("video") : []).map(function (v) {
      if(v.mediaKeys || v.controlsList?.contains("nodownload")){
        const rect=v.getBoundingClientRect();
        if(rect.bottom>0 && rect.right>0 && rect.left<innerWidth && rect.top<innerHeight && rect.width>0 && rect.height>0) protectedMedia=true;
        return null;
      }
      let src = v.currentSrc || v.src || "";
      if (!src) {
        const source = v.querySelector("source");
        if (source) src = source.src || "";
      }
      if (!/^https?:\/\//i.test(src)) return null;
      if (/douyinstatic\.com\/obj\/douyin-pc-web\//i.test(src)) return null;
      const width = v.videoWidth || 0;
      const height = v.videoHeight || 0;
      const duration = Number.isFinite(v.duration) ? v.duration : 0;
      const rect = v.getBoundingClientRect();
      const visible = Math.max(0,Math.min(innerWidth,rect.right)-Math.max(0,rect.left)) *
        Math.max(0,Math.min(innerHeight,rect.bottom)-Math.max(0,rect.top));
      if(!visible || v.mediaKeys || v.controlsList?.contains("nodownload")) return null;
      const score = (!v.paused ? 1e10 : 0) + visible * 100 + width * height + (duration > 0 ? 10000000 : 0) + (v.readyState >= 2 ? 1000000 : 0) + (v.currentTime > 0 ? 100000 : 0);
      return { src: src, width: width, height: height, duration: duration, score: score };
    }).filter(Boolean);
    videos.sort(function (a, b) { return b.score - a.score || b.duration - a.duration; });
    const best = videos[0] || null;
    const h1 = document.querySelector("h1");
    const ogTitle = document.querySelector('meta[property="og:title"]');
    const metaDesc = document.querySelector('meta[name="description"]');
    const title = [
      h1 && h1.textContent,
      ogTitle && ogTitle.content,
      document.title,
      metaDesc && metaDesc.content
    ].map(function (s) { return String(s || "").replace(/\s+/g, " ").trim(); })
      .find(Boolean) || "";
    const host = location.hostname;
    return {
      protectedMedia:protectedMedia && !best,
      videoUrl: best ? best.src : "",
      title: title.slice(0, 160),
      width: best ? best.width : 0,
      height: best ? best.height : 0,
      platform: host.includes("douyin.com") ? "抖音" : host.includes("xiaohongshu.com") ? "小红书" : ""
    };
  }

  function waitForPageVideo(timeoutMs) {
    return new Promise(function (resolve) {
      const started = Date.now();
      (function tick() {
        const page = collectPage();
        if (page.protectedMedia || page.videoUrl || Date.now() - started >= timeoutMs) {
          resolve(page);
          return;
        }
        setTimeout(tick, 400);
      })();
    });
  }

  function shell(inner) {
    lastActive = Date.now();
    panel.innerHTML = '<div class="od-head"><span>OneDownload</span><span class="od-ops">' +
      '<span class="od-refresh" title="重新解析当前页面">⟳</span>' +
      '<span class="od-dirbtn" title="更换保存位置">📁</span><span class="od-x">×</span></span></div>' + inner;
    const x = panel.querySelector(".od-x");
    if (x) x.onclick = close;
    const d = panel.querySelector(".od-dirbtn");
    if (d) {
      d.onclick = function (ev) { ev.stopPropagation(); pickDir(); };
      if (refreshing) d.classList.add("od-spin");
    }
    const rf = panel.querySelector(".od-refresh");
    if (rf) {
      rf.onclick = function (ev) { ev.stopPropagation(); doRefresh(); };
      if (refreshing) rf.classList.add("od-spin");
    }
    panel.style.display = "block";
  }

  function pickDir() {
    const row = panel.querySelector(".od-dir");
    if (row) row.textContent = "请在弹出的窗口中选择文件夹…";
    send({ type: "od-choose-dir" }, 120000).then(function (res) {
      const target = panel.querySelector(".od-dir");
      if (res && res.ok && res.dir) { saveDir = res.dir; if (target) target.textContent = "保存到：" + saveDir; }
      else if (target) target.textContent = "未更改" + (res && res.error ? "：" + res.error : "");
    });
  }

  function metaBlock(res) {
    const thumb = thumbFor(res.url || location.href);
    const img = thumb
      ? '<img class="od-thumb" src="' + esc(thumb) + '" referrerpolicy="no-referrer" onerror="this.style.display=\'none\';this.parentNode.classList.add(\'od-nothumb\')">'
      : '<div class="od-thumb od-nothumb">▶</div>';
    return '<div class="od-meta">' + img +
      '<div class="od-tinfo"><div class="od-t">' + esc(res.title || document.title) + '</div>' +
      '<div class="od-c">' + esc([res.creator, res.platform, res.route, res.duration ? Math.round(res.duration) + " 秒" : ""].filter(Boolean).join(" · ")) + '</div></div></div>';
  }

  function statusText(t) {
    if (t.status === "done") return "已完成";
    if (t.status === "error") return "失败";
    if (t.status === "unknown") return "状态未知";
    if (t.status === "submitting") return "提交中…";
    return "下载中 " + Math.max(0, Math.min(100, Math.round(t.percent || 0))) + "%";
  }

  function taskBlock(url) {
    const list = tasksFor(url);
    const others = tasks.length - list.length;
    if (list.length === 0 && others <= 0) return "";
    const rows = list.map(function (t) {
      const pct = Math.max(0, Math.min(100, Number(t.percent) || 0));
      const bar = t.status === "done" ? 100 : t.status === "error" ? 0 : pct;
      const open = t.status === "done" && t.file
        ? '<span class="od-open od-mini" data-path="' + esc(t.file) + '">打开</span>' : "";
      return '<div class="od-task" data-id="' + esc(t.id) + '">' +
        '<div class="od-task-top"><span class="od-task-title" title="' + esc(t.title) + '">' + esc(t.title || "任务") + '</span>' +
        '<span class="od-task-state">' + esc(statusText(t)) + '</span></div>' +
        '<div class="od-task-bar"><div class="od-task-fill" style="width:' + bar + '%"></div></div>' +
        '<div class="od-task-foot"><span class="od-task-detail">' + esc([t.label, t.message].filter(Boolean).join(" · ")) + '</span>' + open + '</div>' +
        '</div>';
    }).join("");
    const other = others > 0 ? '<div class="od-task-other">还有 ' + others + ' 条任务在其它页面</div>' : "";
    return '<div class="od-tasks"><div class="od-tasks-head">下载任务（' + list.length + '）</div>' + rows + other + '</div>';
  }

  function renderFormats(res) {
    const rows = (res.options || []).map(function (o) {
      return '<div class="od-row" data-key="' + esc(o.key) + '">' +
        '<div class="od-l"><div class="od-label">' + esc(o.label) + '</div>' +
        '<div class="od-detail">' + esc([o.container, o.details].filter(Boolean).join(" · ")) + '</div></div>' +
        '<div class="od-size">' + esc(o.size || "") + '</div></div>';
    }).join("");
    return '<div class="od-body">' + (rows || '<div class="od-err">没有可选格式</div>') + '</div>';
  }

  function bindPanel(res) {
    const foot = panel.querySelector(".od-foot");
    if (foot) foot.innerHTML = '<span class="od-dir">保存到：' + esc(saveDir || "OneDownload 默认目录") + '</span>';
    Array.prototype.forEach.call(panel.querySelectorAll(".od-tasks .od-open"), function (b) {
      b.onclick = function (ev) {
        ev.stopPropagation();
        send({ type: "od-reveal", path: b.getAttribute("data-path") }, 15000);
      };
    });
    Array.prototype.forEach.call(panel.querySelectorAll(".od-row"), function (row) {
      row.onclick = function () {
        const key = row.getAttribute("data-key");
        if (row.classList.contains("od-busy")) return;
        if (res.odLocation!==location.href || (key==="page-direct" && res.odSource.videoUrl!==collectPage().videoUrl)) {
          close(); doRefresh(); return;
        }
        row.classList.add("od-busy");
        row.querySelector(".od-size").textContent = "提交中…";
        const label = (res.options || []).filter(function (o) { return o.key === key; }).map(function (o) { return o.label; })[0] || key;
        const local = { id: "pending-" + Date.now(), url: workUrl(location.href), title: res.title || document.title, key: key, label: label, status: "submitting", percent: 0, message: "已提交", at: Date.now() };
        upsert(local);
        send({ type: "od-download", url: location.href, key: key, page: res.odSource }, 60000).then(function (start) {
          row.classList.remove("od-busy");
          if (!start || !start.ok) {
            local.status = "error"; local.message = (start && start.error) || "提交失败";
            upsert(local);
            row.querySelector(".od-size").textContent = "失败";
            return;
          }
          row.querySelector(".od-size").textContent = "已提交";
          const real = tasks.find(function (t) { return t.id === local.id; });
          if (real) { real.id = start.id; real.status = "running"; real.message = "已提交"; }
          saveTasks();
          refreshIfOpen();
          pollTask(start.id);
        });
      };
    });
  }

  function paint(res) {
    shell(
      metaBlock(res) +
      taskBlock(location.href) +
      renderFormats(res) +
      '<div class="od-foot"><span class="od-dir">保存到：' + esc(saveDir || "OneDownload 默认目录") + '</span></div>'
    );
    bindPanel(res);
  }

  // Update one task row in place so the list does not flicker or lose scroll while downloading.
  function updateTaskDom(t) {
    const el = panel.querySelector('.od-task[data-id="' + t.id + '"]');
    if (!el) return false;
    const pct = t.status === "done" ? 100 : Math.max(0, Math.min(100, Number(t.percent) || 0));
    const fill = el.querySelector(".od-task-fill");
    if (fill) fill.style.width = pct + "%";
    const st = el.querySelector(".od-task-state");
    if (st) st.textContent = statusText(t);
    const d = el.querySelector(".od-task-detail");
    if (d) d.textContent = [t.label, t.message].filter(Boolean).join(" · ");
    const done = t.status === "done" && t.file;
    if (done && !el.querySelector(".od-open")) return false; // need the extra button: repaint
    return true;
  }

  function refreshIfOpen() {
    if (panel.style.display !== "block" || !cache.res || cache.url!==location.href) return;
    paint(cache.res);
  }

  async function analyzeWithRetry(url, onTick, waitPageVideo) {
    let last = null;
    if (waitPageVideo) await waitForPageVideo(7000);
    for (let attempt = 1; attempt <= ANALYZE_ATTEMPTS; attempt++) {
      const started = Date.now();
      const ticker = setInterval(function () { if (onTick) onTick(attempt, Math.round((Date.now() - started) / 1000)); }, 500);
      const page = collectPage();
      if(location.href!==url){clearInterval(ticker);return {ok:false,error:"页面已切换，请重新解析。"};}
      last = await send({ type: "od-analyze", url: url, page: page, refresh: refreshing }, ANALYZE_TIMEOUT);
      if(last && last.ok) {
        last.odSource = page;
        last.odLocation = url;
      }
      clearInterval(ticker);
      if (last && last.ok && location.href===url) { cache = { url: url, res: last, at: Date.now() }; btn.classList.add("od-ready"); return last; }
      if (last && last.error === "连接不上 OneDownload（程序是否在运行？端口 17890）") return last;
      if (attempt < ANALYZE_ATTEMPTS) await new Promise(function (r) { setTimeout(r, 1500); });
    }
    return last;
  }

  function showAnalyzing(_attempt, seconds) {
    const line = panel.querySelector(".od-statusline");
    if (!line) return;
    const text = "正在检查可用格式 · " + seconds + " 秒";
    line.textContent = text;
  }

  async function doRefresh() {
    if (busy) return;
    refreshing = true;
    cache = { url: "", res: null, at: 0 };
    btn.classList.remove("od-ready");
    try { await openPanel(true); } finally { refreshing = false; }
  }

  async function openPanel(force) {
    const url = location.href;
    if (!force && cache.url === url && cache.res && Date.now()-cache.at<120000) { paint(cache.res); return; }
    busy = true;
    send({ type: "od-config" }, 10000).then(cfg=>{ if(cfg && cfg.ok) saveDir=cfg.dir||""; });
    shell('<div class="od-body"><div class="od-statusline">正在检查可用格式…</div></div>');
    const res = await analyzeWithRetry(url, showAnalyzing, wantsPageVideo(url));
    busy = false;
    if (location.href!==url) return;
    if (!res || !res.ok) {
      shell('<div class="od-body od-err">' + esc((res && res.error) || "解析失败") +
        '</div><div class="od-foot"><span class="od-retry">重新解析</span></div>');
      const retry = panel.querySelector(".od-retry");
      if (retry) retry.onclick = function (ev) { ev.stopPropagation(); close(); openPanel(true); };
      return;
    }
    paint(res);
  }

  btn.addEventListener("click", function (e) {
    e.stopPropagation();
    if (busy) return;
    if (panel.style.display === "block") { close(); return; }
    if (!storeReady) { loadTasks(function () { openPanel(false); }); return; }
    openPanel(false);
  });

  btn.classList.add("od-armed");
  loadTasks(function () {

    refreshIfOpen();
  });
  let lastHref = location.href;
  setInterval(function () {
    if (location.href !== lastHref) {
      lastHref = location.href;
      cache = { url:"",res:null,at:0 };
      if (panel.style.display === "block") close();
      btn.classList.remove("od-ready");
  
    }
  }, 1000);

  document.addEventListener("keydown", function (e) { if (e.key === "Escape") close(); });
})();
