'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const on = (channel, cb) => ipcRenderer.on(channel, (_e, payload) => cb(payload));

contextBridge.exposeInMainWorld('tb', {
  init: () => ipcRenderer.sendSync('tb:init'),
  minimize: () => ipcRenderer.send('win:minimize'),
  toggleMax: () => ipcRenderer.send('win:toggle-max'),
  close: () => ipcRenderer.send('win:close'),
  setBadge: (dataUrl, text) => ipcRenderer.send('badge', dataUrl, text),
  installUpdate: () => ipcRenderer.send('update:install'),
  applyWebUpdate: () => ipcRenderer.send('update:apply-web'),
  onState: cb => on('state', cb),
  onContext: cb => on('context', cb),
  onTheme: cb => on('theme', cb),
  onUnread: cb => on('unread', cb),
  onUpdate: cb => on('update', cb),
  onSettings: cb => on('settings-changed', cb)
});
