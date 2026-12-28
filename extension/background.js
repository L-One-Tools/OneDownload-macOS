// Bridge client: the content script cannot call loopback cross-origin reliably, so HTTP happens here.
const BRIDGE = "http://127.0.0.1:17890";

async function call(path, body, method) {
  try {
    const res = await fetch(BRIDGE + path, {
      method: method || "POST",
      headers: { "Content-Type": "application/json" },
      body: method === "GET" ? undefined : JSON.stringify(body || {})
    });
    return await res.json();
  } catch (e) {
    return { ok: false, error: "连接不上 OneDownload（程序是否在运行？端口 17890）" };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;
  if (msg.type === "od-ping") { call("/ping", {}).then(sendResponse); return true; }
  if (msg.type === "od-config") { call("/config", {}, "GET").then(sendResponse); return true; }
  if (msg.type === "od-analyze") { call("/analyze", { url: msg.url, page: msg.page, refresh: !!msg.refresh }).then(sendResponse); return true; }
  if (msg.type === "od-download") { call("/download", { url: msg.url, key: msg.key, dir: msg.dir, page: msg.page }).then(sendResponse); return true; }
  if (msg.type === "od-reveal") { call("/reveal", { path: msg.path }).then(sendResponse); return true; }
  if (msg.type === "od-progress") { call("/progress?id=" + encodeURIComponent(msg.id), {}, "GET").then(sendResponse); return true; }
  if (msg.type === "od-choose-dir") { call("/choose-dir", {}).then(sendResponse); return true; }
});

// Clicking the toolbar icon opens the local OneDownload for Mac control panel.
// If the local bridge is not running, show installation/start instructions instead
// of a browser error page.
chrome.action.onClicked.addListener(async () => {
  try {
    const res = await fetch(BRIDGE + "/ping", { cache: "no-store" });
    const data = await res.json();
    if (data && data.ok) {
      await chrome.tabs.create({ url: BRIDGE + "/" });
      return;
    }
  } catch {
    // Fall through to the local help page.
  }
  await chrome.tabs.create({ url: chrome.runtime.getURL("offline.html") });
});
