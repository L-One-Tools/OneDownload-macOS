'use strict';

const { app, BrowserWindow, Tray, Menu, nativeImage, screen, shell, ipcMain, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');

const BRIDGE_ORIGIN = 'http://127.0.0.1:17890';
const PANEL_WIDTH = 420;
const PANEL_MIN_HEIGHT = 190;
const PANEL_MAX_HEIGHT = 650;
const RUNTIME_BRIDGE = path.join(os.homedir(), 'Library', 'Application Support', 'OneDownloadMac', 'runtime', 'bridge');
const EXTENSION_DIR = path.join(os.homedir(), 'Applications', 'OneDownload for Mac Extension');
const CONFIG_PATH = path.join(os.homedir(), 'Library', 'Application Support', 'OneDownloadMac', 'config.json');

let mainWindow = null;
let tray = null;
let pinned = false;
let prefsPath = '';
let isQuitting = false;
let blurTimer = null;
let lastBlurAt = 0;

app.setName('OneDownload');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (app.isReady()) showPanel();
  });

  app.whenReady().then(bootstrap).catch((error) => {
    dialog.showErrorBox('OneDownload for Mac', error.message || String(error));
    app.quit();
  });
}

async function bootstrap() {
  prefsPath = path.join(app.getPath('userData'), 'panel-prefs.json');
  loadPreferences();
  createApplicationMenu();
  if (process.platform === 'darwin') app.dock.hide();
  createTray();
  const bridgeReady = await ensureBridge();
  if (!bridgeReady) {
    dialog.showMessageBox({
      type: 'error',
      title: 'OneDownload for Mac',
      message: '本地下载组件没有启动',
      detail: '请先在 Code Tools/OneDownload-macOS 中运行 install.command，或运行 start-bridge.command。'
    }).finally(() => app.quit());
    return;
  }
  createWindow();
  mainWindow.once('ready-to-show', showPanel);
  mainWindow.loadURL(`${BRIDGE_ORIGIN}/mini`);
}

function readDownloadDir() {
  try {
    const data = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    if (data && typeof data.dir === 'string' && data.dir) return data.dir;
  } catch {
    // Use the default below.
  }
  return path.join(os.homedir(), 'Downloads');
}

function loadPreferences() {
  try {
    const data = JSON.parse(fs.readFileSync(prefsPath, 'utf8'));
    pinned = Boolean(data && data.pinned);
  } catch {
    pinned = false;
  }
}

function savePreferences() {
  try {
    fs.mkdirSync(path.dirname(prefsPath), { recursive: true });
    fs.writeFileSync(prefsPath, JSON.stringify({ pinned }, null, 2));
  } catch {
    // A preference write failure should not block the panel.
  }
}

function setPinned(value) {
  pinned = Boolean(value);
  savePreferences();
  if (pinned) {
    clearTimeout(blurTimer);
    blurTimer = null;
  }
}

function runtimeBridgeDir() {
  const env = process.env.ONE_DOWNLOAD_RUNTIME;
  if (env && fs.existsSync(path.join(env, 'bridge.js'))) return env;
  if (fs.existsSync(path.join(RUNTIME_BRIDGE, 'bridge.js'))) return RUNTIME_BRIDGE;
  const dev = path.resolve(__dirname, '..', 'bridge');
  if (fs.existsSync(path.join(dev, 'bridge.js'))) return dev;
  return '';
}

function pingBridge(timeoutMs = 700) {
  return new Promise((resolve) => {
    const req = http.get(`${BRIDGE_ORIGIN}/ping`, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { if (body.length < 20_000) body += chunk; });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          resolve(Boolean(data && data.ok && data.app === 'OneDownload for Mac'));
        } catch {
          resolve(false);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

async function waitForBridge(timeoutMs = 10_000) {
  const again = () => new Promise((resolve) => setTimeout(resolve, 250));
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await pingBridge()) return true;
    await again();
  }
  return pingBridge();
}

async function ensureBridge() {
  if (await pingBridge()) return true;
  const dir = runtimeBridgeDir();
  if (!dir) return false;
  const node = path.join(dir, 'bin', 'node');
  const bridge = path.join(dir, 'bridge.js');
  if (!fs.existsSync(node) || !fs.existsSync(bridge)) return false;
  try {
    const child = spawn(node, [bridge], {
      cwd: dir,
      detached: true,
      stdio: 'ignore',
      env: { ...process.env }
    });
    child.unref();
  } catch {
    return false;
  }
  return waitForBridge(10_000);
}

function createWindow() {
  const area = screen.getPrimaryDisplay().workArea;
  const x = Math.round(area.x + (area.width - PANEL_WIDTH) / 2);
  const y = Math.round(area.y + 10);
  mainWindow = new BrowserWindow({
    width: PANEL_WIDTH,
    height: 240,
    x,
    y,
    minWidth: PANEL_WIDTH,
    maxWidth: PANEL_WIDTH,
    minHeight: PANEL_MIN_HEIGHT,
    maxHeight: PANEL_MAX_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    resizable: false,
    movable: true,
    fullscreenable: false,
    maximizable: false,
    minimizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    acceptFirstMouse: true,
    show: false,
    title: 'OneDownload',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });

  mainWindow.setAlwaysOnTop(true, 'floating');
  if (process.platform === 'darwin') {
    mainWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }

  mainWindow.on('blur', () => {
    lastBlurAt = Date.now();
    scheduleAutoHide();
  });
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(BRIDGE_ORIGIN)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(BRIDGE_ORIGIN)) event.preventDefault();
  });
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _message, _url) => {
    if (errorCode === -102 && !isQuitting && mainWindow) {
      setTimeout(() => {
        if (mainWindow && mainWindow.webContents.getURL() === '') mainWindow.loadURL(`${BRIDGE_ORIGIN}/mini`);
      }, 400);
    }
  });
}

function scheduleAutoHide() {
  if (pinned) return;
  clearTimeout(blurTimer);
  blurTimer = setTimeout(() => {
    if (pinned || !mainWindow || mainWindow.isDestroyed() || isQuitting) return;
    if (!mainWindow.isFocused() && !mainWindow.webContents.isDevToolsOpened()) mainWindow.hide();
  }, 160);
}

function showPanel() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  clearTimeout(blurTimer);
  blurTimer = null;
  if (process.platform === 'darwin') app.focus({ steal: true });
  mainWindow.show();
  mainWindow.focus();
}

function hidePanel() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  clearTimeout(blurTimer);
  mainWindow.hide();
}

function handleTrayClick() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isVisible() && (mainWindow.isFocused() || Date.now() - lastBlurAt < 600)) {
    hidePanel();
  } else {
    showPanel();
  }
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    {
      label: '显示面板',
      click: showPanel
    },
    {
      label: '隐藏面板',
      enabled: Boolean(mainWindow && mainWindow.isVisible()),
      click: hidePanel
    },
    {
      label: '固定面板（关闭自动收起）',
      type: 'checkbox',
      checked: pinned,
      click: (item) => setPinned(item.checked)
    },
    { type: 'separator' },
    {
      label: '打开完整控制台',
      click: () => shell.openExternal(`${BRIDGE_ORIGIN}/`)
    },
    {
      label: '打开下载文件夹',
      click: () => shell.openPath(readDownloadDir())
    },
    {
      label: '打开扩展目录',
      click: () => shell.openPath(EXTENSION_DIR)
    },
    { type: 'separator' },
    {
      label: '退出 OneDownload',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
}

function createTray() {
  const trayImage = nativeImage.createFromPath(path.join(__dirname, 'assets', 'trayTemplate.png'));
  trayImage.setTemplateImage(true);
  tray = new Tray(trayImage);
  tray.setToolTip('OneDownload for Mac');
  tray.on('click', handleTrayClick);
  tray.on('right-click', () => {
    tray.popUpContextMenu(buildTrayMenu());
  });
}

function createApplicationMenu() {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: 'OneDownload',
      submenu: [
        { label: '显示面板', click: showPanel },
        { label: '隐藏面板', click: hidePanel },
        { type: 'separator' },
        { label: '隐藏 OneDownload', role: 'hide' },
        { type: 'separator' },
        { label: '退出 OneDownload', role: 'quit' }
      ]
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' }
      ]
    }
  ]));
}

ipcMain.on('panel-hide', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  hidePanel();
});

ipcMain.handle('panel-get-pinned', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  return pinned;
});

ipcMain.handle('panel-toggle-pin', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  setPinned(!pinned);
  return pinned;
});

ipcMain.on('panel-resize', (event, requestedHeight) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return;
  const height = Math.min(PANEL_MAX_HEIGHT, Math.max(PANEL_MIN_HEIGHT, Math.round(Number(requestedHeight) || PANEL_MIN_HEIGHT)));
  const bounds = mainWindow.getBounds();
  if (bounds.height !== height) {
    mainWindow.setBounds({ x: bounds.x, y: bounds.y, width: PANEL_WIDTH, height }, false);
  }
});

ipcMain.on('panel-open-console', (event) => {
  if (!mainWindow || event.sender !== mainWindow.webContents) return;
  shell.openExternal(`${BRIDGE_ORIGIN}/`);
});

app.on('activate', () => {
  if (mainWindow) showPanel();
});

app.on('before-quit', () => {
  isQuitting = true;
  clearTimeout(blurTimer);
});

app.on('window-all-closed', () => {
  // Menu-bar utility: keep running until the user chooses Quit.
});
