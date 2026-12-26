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
  // window bar
  barHeight: 'normal',
  barStyle: 'rounded',
  barSide: 'right',
  barTitleAlign: 'center',
  barShowLogo: true,
  barShowName: true,
  barShowReload: true,
  barShowFind: true,
  barShowPin: true,
  barShowDnd: true,
  barShowShot: false,
  barShowClock: false,
  barAccentLine: false,
  barColorMode: 'theme',
  barColor: '#181818',
  // notifications
  notifications: true,
  notifySound: true,
  notifyPreview: true,
  notifyOnlyUnfocused: true,
  notifyUnreadFallback: true,
  quietHours: false,
  quietFrom: '22:00',
  quietTo: '07:00',
  dndUntil: 0,            // 0 = off, -1 = until turned off, otherwise a timestamp
  // window extras
  windowOpacity: 100,
  hotkey: 'off',
  askWhereToSave: true,
  appUrl: '',
  zoomLevel: 0,
  trayHintShown: false,
  window: { width: 1280, height: 820, x: undefined, y: undefined, maximized: false }
};

/* What the settings screen is allowed to change, and which values are valid. */
const SCHEMA = {};
for (const [k, v] of Object.entries(DEFAULTS)) if (typeof v === 'boolean' && k !== 'trayHintShown') SCHEMA[k] = 'bool';
Object.assign(SCHEMA, {
  barHeight: ['compact', 'normal', 'tall'],
  barStyle: ['rounded', 'windows', 'mac'],
  barSide: ['right', 'left'],
  barTitleAlign: ['center', 'left'],
  barColorMode: ['theme', 'custom'],
  barColor: /^#[0-9a-f]{6}$/i,
  quietFrom: /^([01]\d|2[0-3]):[0-5]\d$/,
  quietTo: /^([01]\d|2[0-3]):[0-5]\d$/,
  hotkey: ['off', 'Control+Alt+C', 'Control+Shift+Space', 'Alt+Shift+C'],
  windowOpacity: { min: 70, max: 100 }
});
function coerce(key, value) {
  const rule = SCHEMA[key];
  if (rule === 'bool') return !!value;
  if (Array.isArray(rule)) return rule.includes(value) ? value : undefined;
  if (rule instanceof RegExp) return rule.test(String(value)) ? String(value) : undefined;
  if (rule && Number.isFinite(Number(value))) return Math.round(Math.max(rule.min, Math.min(rule.max, Number(value))));
  return undefined;
}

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

module.exports = { Store, DEFAULTS, SCHEMA, coerce };
