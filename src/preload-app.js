'use strict';
/* Exposes a small, explicit desktop API to the Cerium web app as window.ceriumDesktop. */
const { contextBridge, ipcRenderer } = require('electron');

const boot = ipcRenderer.sendSync('settings:get') || { settings: {}, meta: {}, update: {} };
let settings = boot.settings;
let meta = boot.meta;
let update = boot.update;
const settingsListeners = new Set();
const updateListeners = new Set();

ipcRenderer.on('settings-changed', (_e, p) => {
  settings = p.settings; meta = p.meta;
  settingsListeners.forEach(cb => { try { cb(settings, meta); } catch (e) { /* listener error */ } });
});
ipcRenderer.on('update-status', (_e, u) => {
  update = u;
  updateListeners.forEach(cb => { try { cb(u); } catch (e) { /* listener error */ } });
});

contextBridge.exposeInMainWorld('ceriumDesktop', {
  isDesktop: true,
  platform: process.platform,
  getSettings: () => ({ ...settings }),
  getMeta: () => ({ ...meta }),
  getUpdate: () => ({ ...update }),
  set: async (key, value) => {
    const r = await ipcRenderer.invoke('settings:set', key, value);
    if (r && r.ok) { settings = r.settings; meta = r.meta; }   // keep the local copy current right away
    return r;
  },
  onSettings: cb => { settingsListeners.add(cb); },
  onUpdate: cb => { updateListeners.add(cb); },
  checkUpdates: () => ipcRenderer.invoke('update:check'),
  installUpdate: () => ipcRenderer.send('update:install'),
  applyWebUpdate: () => ipcRenderer.send('update:apply-web'),
  relaunch: () => ipcRenderer.send('app:relaunch'),
  showWindow: () => ipcRenderer.send('app:show-window'),
  notified: () => ipcRenderer.send('app:notified'),
  setContext: ctx => ipcRenderer.send('app:context', ctx),
  setTheme: t => ipcRenderer.send('app:theme', t),
  retryLoad: () => ipcRenderer.send('app:retry-load')
});
