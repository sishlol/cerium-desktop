'use strict';
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const DEFAULTS = {
  startWithWindows: false,
  startMinimized: false,
  closeToTray: true,
  hardwareAcceleration: true,
  alwaysOnTop: false,
  flashOnNotification: true,
  showContextInTitle: true,
  autoUpdate: true,
  appUrl: '',
  zoomLevel: 0,
  trayHintShown: false,
  window: { width: 1280, height: 820, x: undefined, y: undefined, maximized: false }
};

class Store {
  constructor() {
    this.file = path.join(app.getPath('userData'), 'desktop-settings.json');
    this.data = { ...DEFAULTS, window: { ...DEFAULTS.window } };
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      for (const k of Object.keys(DEFAULTS)) if (raw[k] !== undefined) this.data[k] = raw[k];
      this.data.window = { ...DEFAULTS.window, ...(raw.window || {}) };
    } catch (e) { /* first run or unreadable file: use defaults */ }
    this._t = null;
  }
  get(k) { return this.data[k]; }
  all() { const { window, trayHintShown, zoomLevel, ...pub } = this.data; return pub; }
  set(k, v) { this.data[k] = v; this.save(); }
  save() {
    clearTimeout(this._t);
    this._t = setTimeout(() => this.flush(), 250);
  }
  flush() {
    clearTimeout(this._t);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
      fs.renameSync(tmp, this.file);
    } catch (e) { console.error('Could not save settings', e); }
  }
}

module.exports = { Store, DEFAULTS };
