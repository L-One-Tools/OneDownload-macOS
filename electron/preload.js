'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('oneDownloadApp', {
  hide: () => ipcRenderer.send('panel-hide'),
  getPinned: () => ipcRenderer.invoke('panel-get-pinned'),
  togglePin: () => ipcRenderer.invoke('panel-toggle-pin'),
  resize: (height) => ipcRenderer.send('panel-resize', height),
  openConsole: () => ipcRenderer.send('panel-open-console')
});
