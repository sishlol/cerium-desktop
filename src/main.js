'use strict';
/**
 * Cerium Desktop — main process.
 *
 * The window is frameless. The window's own web contents render the custom title bar
 * (src/titlebar), and the Cerium web app lives in a WebContentsView underneath it, so
 * none of the web app's markup, CSS or layout is touched.
 *
 * The app loads your live site when `appUrl` is set (config.json or Windows Settings),
 * which means every deploy shows up automatically. With no URL it runs the bundled /web copy.
 */
const {
  app, BrowserWindow, WebContentsView, Tray, Menu, shell, ipcMain,
  nativeImage, session, protocol, net, Notification, screen, clipboard, dialog, globalShortcut
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { Store, DEFAULTS, SCHEMA, coerce } = require('./store');
const config = require('../config.json');

/* ------------------------------------------------------------------ constants */
const TITLE_HEIGHTS = { compact: 30, normal: 36, tall: 44 };
const BG = '#181818';
const PARTITION = 'persist:cerium';
const WEB_ROOT = path.join(__dirname, '..', 'web');
const ASSETS = path.join(__dirname, 'assets');
const BUNDLED_URL = 'cerium://app/index.html';
// The web app is NOT part of the open-source desktop project. A /web folder is only used if someone adds one.
const HAS_BUNDLE = fs.existsSync(path.join(WEB_ROOT, 'index.html'));
const ALLOWED_PERMISSIONS = new Set([
  'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'pointerLock'
]);
const WEB_POLL_MS = 2 * 60 * 1000;      // how often we look for a new Vercel deploy
const SHELL_POLL_MS = 30 * 60 * 1000;   // how often we look for a new desktop release

protocol.registerSchemesAsPrivileged([
  { scheme: 'cerium', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }
]);

/* ------------------------------------------------------------ single instance */
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.setAppUserModelId('com.eightey.cerium');
const store = new Store();
if (!store.get('hardwareAcceleration')) app.disableHardwareAcceleration();

/* --------------------------------------------------------------------- state */
let win = null;
let appView = null;
let tray = null;
let quitting = false;
let unread = 0;
let lastContext = { kind: 'home', title: '', sub: '' };
let lastTheme = null;
let blurAt = 0;
let webFingerprint = null;
let webUpdateReady = false;
let webCheckedAt = 0;
let updater = null;
let upd = { state: 'idle', version: '', percent: 0, message: '' };
let toastedVersion = '';
let miniRestore = null;            // window bounds to go back to when mini mode ends
let hotkeyFailed = false;
let lastPageNotifyAt = 0;
let pageLoadedAt = 0;
const liveNotifications = new Map(); // keeps references so Windows click events still fire
const launchedHidden = process.argv.includes('--hidden');

/* ------------------------------------------------------------------- helpers */
function normalizeUrl(u) {
  u = String(u || '').trim();
  if (!u) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = 'https://' + u;
  try {
    const p = new URL(u);
    if (!/^https?:$/.test(p.protocol)) return '';
    return p.toString();
  } catch (e) { return ''; }
}
const liveUrl = () => normalizeUrl(store.get('appUrl')) || normalizeUrl(config.appUrl);
const liveOrigin = () => { const u = liveUrl(); return u ? new URL(u).origin : ''; };
const appMode = () => (liveUrl() ? 'live' : (HAS_BUNDLE ? 'bundled' : 'none'));

function isInternal(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'cerium:') return true;
    const o = liveOrigin();
    return !!o && u.origin === o;
  } catch (e) { return false; }
}
function openExternal(url) {
  try {
    const u = new URL(url);
    if (['http:', 'https:', 'mailto:'].includes(u.protocol)) shell.openExternal(u.toString());
  } catch (e) { /* ignore malformed links */ }
}
const readInject = f => { try { return fs.readFileSync(path.join(__dirname, 'inject', f), 'utf8'); } catch (e) { return ''; } };
const wcOf = v => (v && !v.webContents.isDestroyed() ? v.webContents : null);
const tbContents = () => (win && !win.isDestroyed() && !win.webContents.isDestroyed() ? win.webContents : null);
const fromApp = e => !!appView && e.sender === appView.webContents;
const fromTitlebar = e => !!win && e.sender === win.webContents;

function sendTitlebar(channel, payload) { const w = tbContents(); if (w) w.send(channel, payload); }
function sendApp(channel, payload) { const w = wcOf(appView); if (w) w.send(channel, payload); }

function currentMeta() {
  return {
    version: app.getVersion(),
    platform: process.platform,
    packaged: app.isPackaged,
    mode: appMode(),
    liveUrl: liveUrl(),
    customUrl: normalizeUrl(store.get('appUrl')) !== '',
    dnd: dndActive(),
    mini: !!miniRestore,
    zoom: Math.round(Math.pow(1.2, store.get('zoomLevel') || 0) * 100),
    hotkeyFailed,
    notificationsSupported: Notification.isSupported()
  };
}
function updateStatus() { return { ...upd, current: app.getVersion(), web: webUpdateReady, mode: appMode() }; }
function broadcastUpdate() {
  const s = updateStatus();
  sendTitlebar('update', s);
  sendApp('update-status', s);
  refreshTray();
}
function setUpd(patch) { upd = { ...upd, ...patch }; broadcastUpdate(); }

/* -------------------------------------------------------------------- window */
function visibleBoundsOk(w) {
  if (!Number.isFinite(w.x) || !Number.isFinite(w.y)) return false;
  const b = screen.getDisplayMatching({ x: w.x, y: w.y, width: w.width, height: w.height }).workArea;
  return w.x < b.x + b.width - 80 && w.x + w.width > b.x + 80 && w.y >= b.y - 10 && w.y < b.y + b.height - 80;
}

function layout() {
  if (!win || win.isDestroyed() || !appView) return;
  const [w, h] = win.getContentSize();
  const th = win.isFullScreen() ? 0 : (TITLE_HEIGHTS[store.get('barHeight')] || 36);
  appView.setBounds({ x: 0, y: th, width: w, height: Math.max(0, h - th) });
}
function windowState() {
  return {
    maximized: !!win && win.isMaximized(),
    fullscreen: !!win && win.isFullScreen(),
    focused: !!win && win.isFocused(),
    alwaysOnTop: !!win && win.isAlwaysOnTop()
  };
}
const pushState = () => sendTitlebar('state', windowState());

function saveWindowState() {
  if (!win || win.isDestroyed() || miniRestore) return;
  const prev = store.get('window');
  const maximized = win.isMaximized();
  const next = maximized || win.isFullScreen() || win.isMinimized() ? { ...prev, maximized } : { ...win.getBounds(), maximized: false };
  store.set('window', next);
}

function showWindow() {
  if (!win || win.isDestroyed()) { createWindow(false); return; }
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

function createWindow(startHidden) {
  const w = store.get('window');
  const opts = {
    width: w.width || 1280,
    height: w.height || 820,
    minWidth: 900,
    minHeight: 560,
    frame: false,
    show: false,
    backgroundColor: BG,
    title: 'Cerium',
    icon: path.join(ASSETS, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-titlebar.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      devTools: !app.isPackaged
    }
  };
  if (visibleBoundsOk(w)) { opts.x = w.x; opts.y = w.y; }
  win = new BrowserWindow(opts);
  miniRestore = null;
  applyOpacity();
  if (w.maximized) win.maximize();
  if (store.get('alwaysOnTop')) win.setAlwaysOnTop(true);
  win.loadFile(path.join(__dirname, 'titlebar', 'index.html'));

  /* --- the Cerium web app, in a view below the title bar --- */
  const ses = session.fromPartition(PARTITION);
  setupSession(ses);
  appView = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, 'preload-app.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      partition: PARTITION,
      spellcheck: true,
      backgroundThrottling: false
    }
  });
  appView.setBackgroundColor(BG);
  win.contentView.addChildView(appView);
  wireAppContents(appView.webContents);
  layout();
  loadApp();

  win.once('ready-to-show', () => { if (!startHidden) win.show(); pushState(); pushVisibility(); });
  win.webContents.on('before-input-event', handleShortcut);
  ['show', 'hide', 'minimize', 'restore'].forEach(ev => win.on(ev, pushVisibility));
  ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'].forEach(ev => win.on(ev, () => { layout(); pushState(); }));
  win.on('focus', () => {
    win.flashFrame(false); pushState();
    if (Date.now() - webCheckedAt > 2 * 60 * 1000) checkWeb();
  });
  win.on('blur', () => {
    blurAt = Date.now(); pushState();
    setTimeout(maybeAutoApplyWeb, 95 * 1000);
  });
  win.on('hide', () => setTimeout(maybeAutoApplyWeb, 95 * 1000));
  win.on('always-on-top-changed', pushState);
  win.on('close', e => {
    saveWindowState();
    if (!quitting && store.get('closeToTray')) {
      e.preventDefault();
      win.hide();
      hintTray();
    }
  });
  win.on('closed', () => { win = null; appView = null; });
}

/* ------------------------------------------------------------------- session */
function setupSession(ses) {
  if (ses.__cerium) return;
  ses.__cerium = true;
  // Camera and microphone (voice notes, calls) are granted to Cerium itself only, never to another origin.
  const allowed = (permission, url) => ALLOWED_PERMISSIONS.has(permission) || (permission === 'media' && isInternal(url));
  ses.setPermissionRequestHandler((wc, permission, cb, details) => cb(allowed(permission, (details && details.requestingUrl) || '')));
  ses.setPermissionCheckHandler((wc, permission, origin) => allowed(permission, origin || ''));
  ses.on('will-download', handleDownload);

  // Notifications go through the desktop's own notification API (more reliable than a service worker here).
  ses.webRequest.onBeforeRequest({ urls: ['*://*/sw.js', '*://*/sw.js?*'] }, (details, cb) => cb({ cancel: true }));

  // Always revalidate the live site's code so a fresh deploy is picked up on the next load.
  ses.webRequest.onHeadersReceived({ urls: ['http://*/*', 'https://*/*'] }, (details, cb) => {
    const o = liveOrigin();
    if (o && details.url.startsWith(o) && ['mainFrame', 'script', 'stylesheet', 'subFrame'].includes(details.resourceType)) {
      const headers = { ...(details.responseHeaders || {}) };
      for (const k of Object.keys(headers)) if (/^(cache-control|expires|pragma)$/i.test(k)) delete headers[k];
      headers['Cache-Control'] = ['no-cache'];
      return cb({ responseHeaders: headers });
    }
    cb({});
  });

  // Serves the bundled copy of the web app (used only when no live address is configured).
  ses.protocol.handle('cerium', req => {
    try {
      const u = new URL(req.url);
      let rel = decodeURIComponent(u.pathname);
      if (rel === '/' || rel === '') rel = '/index.html';
      const file = path.normalize(path.join(WEB_ROOT, rel));
      if (!file.startsWith(WEB_ROOT + path.sep)) return new Response('Forbidden', { status: 403 });
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) return new Response('Not found', { status: 404 });
      return net.fetch(pathToFileURL(file).toString());
    } catch (e) { return new Response('Error', { status: 500 }); }
  });
}

function wireAppContents(wc) {
  wc.setUserAgent(wc.getUserAgent().replace(/\sElectron\/\S+/, '').replace(/\scerium-desktop\/\S+/i, '').replace(/\sCerium\/\S+/, ''));

  wc.setWindowOpenHandler(({ url }) => {
    if (isInternal(url)) { wc.loadURL(url); } else openExternal(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    if (url.startsWith('file:')) return;
    if (!isInternal(url)) { e.preventDefault(); openExternal(url); }
  });
  wc.on('did-fail-load', (e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || String(url).startsWith('file:')) return;
    wc.loadFile(path.join(__dirname, 'offline.html'));
  });
  wc.on('render-process-gone', (e, details) => { if (details.reason !== 'clean-exit') wc.reload(); });

  wc.on('dom-ready', async () => {
    if (!isInternal(wc.getURL())) return;
    try {
      await wc.insertCSS(readInject('desktop-inject.css'));
      await wc.executeJavaScript(readInject('desktop-inject.js'));
    } catch (e) { console.error('inject failed', e); }
  });
  wc.on('did-start-loading', () => { pageLoadedAt = 0; });
  wc.on('did-finish-load', () => {
    pageLoadedAt = Date.now();
    pushVisibility();
    wc.setZoomLevel(store.get('zoomLevel') || 0);
    if (isInternal(wc.getURL()) && appMode() === 'live') setTimeout(checkWeb, 3000);
  });

  // The web app puts the unread count in the page title: "(3) Cerium".
  wc.on('page-title-updated', (e, title) => {
    e.preventDefault();
    const m = /^\((\d+)\)/.exec(title || '');
    setUnread(m ? parseInt(m[1], 10) : 0);
  });

  wc.on('context-menu', (e, p) => {
    const items = [];
    if (p.linkURL) {
      items.push({ label: 'Open link in browser', click: () => openExternal(p.linkURL) });
      items.push({ label: 'Copy link address', click: () => require('electron').clipboard.writeText(p.linkURL) });
    }
    if (p.mediaType === 'image' && p.srcURL) {
      items.push({ label: 'Copy image', click: () => wc.copyImageAt(p.x, p.y) });
      items.push({ label: 'Open image in browser', click: () => openExternal(p.srcURL) });
      items.push({ label: 'Save image as…', click: () => wc.downloadURL(p.srcURL) });
    }
    if (p.isEditable) {
      if (p.misspelledWord) {
        (p.dictionarySuggestions || []).slice(0, 5).forEach(s => items.push({ label: s, click: () => wc.replaceMisspelling(s) }));
        items.push({ label: 'Add to dictionary', click: () => wc.session.addWordToSpellCheckerDictionary(p.misspelledWord) });
        items.push({ type: 'separator' });
      }
      const f = p.editFlags;
      items.push(
        { label: 'Undo', role: 'undo', enabled: f.canUndo }, { label: 'Redo', role: 'redo', enabled: f.canRedo },
        { type: 'separator' },
        { label: 'Cut', role: 'cut', enabled: f.canCut }, { label: 'Copy', role: 'copy', enabled: f.canCopy },
        { label: 'Paste', role: 'paste', enabled: f.canPaste }, { label: 'Select all', role: 'selectAll' }
      );
    } else if (p.selectionText) {
      items.push({ label: 'Copy', role: 'copy' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });

  wc.on('before-input-event', handleShortcut);
  wc.on('found-in-page', (e, r) => sendTitlebar('find-result', { active: r.activeMatchOrdinal, total: r.matches }));
}

function handleShortcut(e, input) {
  if (input.type !== 'keyDown') return;
  const wc = wcOf(appView); if (!wc) return;
  const ctrl = input.control || input.meta;
  const key = (input.key || '').toLowerCase();
  const run = fn => { e.preventDefault(); fn(); };
  if (key === 'f12' || (ctrl && input.shift && key === 'i')) run(() => wc.toggleDevTools());
  else if (key === 'f5' || (ctrl && !input.shift && key === 'r')) run(() => wc.reload());
  else if (ctrl && input.shift && key === 'r') run(() => wc.reloadIgnoringCache());
  else if (key === 'f11') run(() => { if (win) win.setFullScreen(!win.isFullScreen()); });
  else if (ctrl && (key === '=' || key === '+')) run(() => zoomBy(0.5));
  else if (ctrl && key === '-') run(() => zoomBy(-0.5));
  else if (ctrl && key === '0') run(() => setZoom(0));
  else if (ctrl && input.shift && key === 'f') run(openFind);
  else if (ctrl && input.shift && key === 'm') run(toggleMini);
  else if (ctrl && input.shift && key === 'd') run(toggleDnd);
  else if (ctrl && input.shift && key === 'p') run(() => changeSetting('alwaysOnTop', !store.get('alwaysOnTop')));
  else if (ctrl && input.shift && key === 's') run(() => screenshot('copy'));
  else if (input.alt && key === 'arrowleft') run(() => goHistory(-1));
  else if (input.alt && key === 'arrowright') run(() => goHistory(1));
}

function setZoom(level) {
  level = Math.max(-3, Math.min(5, level));
  store.set('zoomLevel', level);
  const wc = wcOf(appView); if (wc) wc.setZoomLevel(level);
  broadcastSettings();
}
const zoomBy = d => setZoom((store.get('zoomLevel') || 0) + d);

function loadApp() {
  const wc = wcOf(appView); if (!wc) return;
  const target = liveUrl() || (HAS_BUNDLE ? BUNDLED_URL : '');
  if (target) wc.loadURL(target); else wc.loadFile(path.join(__dirname, 'offline.html'));
}

/* ---------------------------------------------------------------------- tray */
function trayImage() {
  if (process.platform === 'win32') return nativeImage.createFromPath(path.join(ASSETS, 'icon.ico'));
  return nativeImage.createFromPath(path.join(ASSETS, 'tray.png')).resize({ width: 18, height: 18 });
}
function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip('Cerium');
  tray.on('click', showWindow);
  refreshTray();
}
function refreshTray() {
  if (!tray) return;
  const items = [
    { label: 'Open Cerium', click: showWindow },
    { label: 'Do not disturb', submenu: dndMenu() },
    { label: 'Mini mode', type: 'checkbox', checked: !!miniRestore, click: () => { showWindow(); toggleMini(); } },
    { type: 'separator' },
    { label: 'Start with Windows', type: 'checkbox', checked: !!store.get('startWithWindows'), click: m => changeSetting('startWithWindows', m.checked) },
    { label: 'Close to tray', type: 'checkbox', checked: !!store.get('closeToTray'), click: m => changeSetting('closeToTray', m.checked) },
    { type: 'separator' }
  ];
  if (upd.state === 'ready') items.push({ label: 'Restart to update', click: installUpdate });
  else if (webUpdateReady) items.push({ label: 'Reload to update', click: applyWebUpdate });
  else items.push({ label: 'Check for updates', click: () => checkForUpdates(true) });
  items.push({ type: 'separator' }, { label: 'Quit Cerium', click: quitApp });
  tray.setContextMenu(Menu.buildFromTemplate(items));
}
function hintTray() {
  if (store.get('trayHintShown') || !Notification.isSupported()) return;
  store.set('trayHintShown', true);
  new Notification({ title: 'Cerium is still running', body: 'It’s in the system tray. Click the tray icon to open it, or right-click to quit.', icon: path.join(ASSETS, 'icon.png') }).show();
}
function quitApp() { quitting = true; app.quit(); }

/* -------------------------------------------------------------------- unread */
function setUnread(n) {
  if (n === unread) return;
  const grew = n > unread;
  unread = n;
  if (grew) unreadFallback(n);
  sendTitlebar('unread', n);
  if (tray) tray.setToolTip(n ? `Cerium — ${n} unread` : 'Cerium');
  updateWindowTitle();
}
function updateWindowTitle() {
  if (!win || win.isDestroyed()) return;
  const name = lastContext.title && store.get('showContextInTitle') ? `${lastContext.title} — Cerium` : 'Cerium';
  win.setTitle(unread ? `(${unread}) ${name}` : name);
}

/* ------------------------------------------------------------ login/auto-start */
function applyLoginItem() {
  if (!app.isPackaged || process.platform !== 'win32') return;
  app.setLoginItemSettings({
    openAtLogin: !!store.get('startWithWindows'),
    path: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath,
    args: store.get('startMinimized') ? ['--hidden'] : []
  });
}

/* ------------------------------------------------------------------ settings */
function broadcastSettings() {
  const payload = { settings: store.all(), meta: currentMeta() };
  sendTitlebar('settings-changed', payload);
  sendApp('settings-changed', payload);
  refreshTray();
}
function changeSetting(key, value) {
  if (key === 'appUrl') {
    const raw = String(value || '').trim();
    const norm = raw ? normalizeUrl(raw) : '';
    if (raw && !norm) return { ok: false, error: 'invalid-url' };
    value = norm;
  } else if (Object.prototype.hasOwnProperty.call(SCHEMA, key)) {
    value = coerce(key, value);
    if (value === undefined) return { ok: false, error: 'invalid-value' };
  } else {
    return { ok: false, error: 'unknown-setting' };
  }
  const prev = store.get(key);
  store.set(key, value);
  applySetting(key, value, prev);
  broadcastSettings();
  return { ok: true, settings: store.all(), meta: currentMeta() };
}
function applySetting(key, value, prev) {
  switch (key) {
    case 'startWithWindows':
    case 'startMinimized': applyLoginItem(); break;
    case 'alwaysOnTop': if (win) win.setAlwaysOnTop(value || !!miniRestore); pushState(); break;
    case 'showContextInTitle': updateWindowTitle(); break;
    case 'autoUpdate': scheduleUpdates(); break;
    case 'barHeight': layout(); break;
    case 'windowOpacity': applyOpacity(); break;
    case 'hotkey': applyHotkey(); break;
    case 'appUrl':
      if (prev !== value) { webFingerprint = null; webUpdateReady = false; loadApp(); broadcastUpdate(); }
      break;
    default: break;
  }
}
function resetSettings() {
  for (const key of Object.keys(SCHEMA)) {
    const prev = store.get(key);
    store.set(key, DEFAULTS[key]);
    if (prev !== DEFAULTS[key] && key !== 'autoUpdate') applySetting(key, DEFAULTS[key], prev);
  }
  scheduleUpdates();
  setZoom(0);
}

/* ------------------------------------------------------------- notifications */
function dndActive() {
  const until = store.get('dndUntil') || 0;
  return until === -1 || until > Date.now();
}
function quietNow() {
  if (!store.get('quietHours')) return false;
  const mins = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
  const d = new Date(), now = d.getHours() * 60 + d.getMinutes();
  const from = mins(store.get('quietFrom')), to = mins(store.get('quietTo'));
  return from <= to ? now >= from && now < to : now >= from || now < to;
}
function setDnd(until) {
  store.set('dndUntil', until);
  broadcastSettings();
}
const toggleDnd = () => setDnd(dndActive() ? 0 : -1);
function dndMenu() {
  const tomorrow = () => { const d = new Date(); d.setDate(d.getDate() + (d.getHours() >= 8 ? 1 : 0)); d.setHours(8, 0, 0, 0); return d.getTime(); };
  return [
    { label: 'Off', type: 'radio', checked: !dndActive(), click: () => setDnd(0) },
    { label: 'For 30 minutes', click: () => setDnd(Date.now() + 30 * 60000) },
    { label: 'For 1 hour', click: () => setDnd(Date.now() + 60 * 60000) },
    { label: 'Until 8:00 in the morning', click: () => setDnd(tomorrow()) },
    { label: 'Until I turn it off', type: 'radio', checked: store.get('dndUntil') === -1, click: () => setDnd(-1) }
  ];
}
async function notificationIcon(url) {
  const fallback = path.join(ASSETS, 'icon.png');
  try {
    if (!url) return fallback;
    const abs = new URL(url, liveUrl() || BUNDLED_URL).toString();
    if (abs.startsWith('data:image/')) return nativeImage.createFromDataURL(abs);
    if (!/^https?:/.test(abs)) return fallback;
    const r = await net.fetch(abs, { signal: AbortSignal.timeout(2500) });
    const img = nativeImage.createFromBuffer(Buffer.from(await r.arrayBuffer()));
    return img.isEmpty() ? fallback : img;
  } catch (e) { return fallback; }
}
function flashIfAway() {
  if (win && store.get('flashOnNotification') && !win.isFocused() && win.isVisible()) win.flashFrame(true);
}
function presentNotification({ title, body, icon, silent, onClick, onClose }) {
  if (!Notification.isSupported()) return null;
  const n = new Notification({ title, body, icon, silent });
  n.on('click', () => { showWindow(); if (onClick) onClick(); });
  n.on('close', () => { if (onClose) onClose(); });
  n.on('failed', (e, err) => console.error('notification failed', err));
  n.show();
  return n;
}
async function pageNotification(data) {
  lastPageNotifyAt = Date.now();
  if (!store.get('notifications') || dndActive() || quietNow()) return;
  if (store.get('notifyOnlyUnfocused') && win && win.isFocused()) return;
  const preview = store.get('notifyPreview');
  const icon = await notificationIcon(preview ? data.icon : '');
  const key = data.tag || data.id;
  const old = liveNotifications.get(key);
  if (old) old.close();
  const n = presentNotification({
    title: preview ? data.title : 'Cerium',
    body: preview ? data.body : 'New message',
    icon,
    silent: data.silent || !store.get('notifySound'),
    onClick: () => sendApp('native', { type: 'notification-click', id: data.id }),
    onClose: () => { if (liveNotifications.get(key) === n) liveNotifications.delete(key); }
  });
  if (!n) return;
  liveNotifications.set(key, n);
  if (liveNotifications.size > 30) liveNotifications.delete(liveNotifications.keys().next().value);
  flashIfAway();
}
/* If the unread count goes up and the page raised no notification itself, raise one. */
function unreadFallback(n) {
  if (!pageLoadedAt || Date.now() - pageLoadedAt < 8000) return;
  setTimeout(() => {
    if (!store.get('notifications') || !store.get('notifyUnreadFallback')) return;
    if (unread < n || Date.now() - lastPageNotifyAt < 6000 || dndActive() || quietNow()) return;
    if (!win || win.isFocused()) return;
    pageNotification({ id: 'unread', tag: 'unread', title: 'Cerium', body: n === 1 ? 'You have 1 unread message' : `You have ${n} unread messages` });
  }, 2500);
}
function testNotification() {
  presentNotification({
    title: 'Cerium notifications work', body: 'Click this to bring Cerium to the front.',
    icon: path.join(ASSETS, 'icon.png'), silent: !store.get('notifySound')
  });
}
function pushVisibility() {
  if (!win || win.isDestroyed()) return;
  sendApp('native', { type: 'visibility', hidden: !win.isVisible() || win.isMinimized() });
}

/* --------------------------------------------------------------------- tools */
function applyOpacity() {
  if (win && !win.isDestroyed()) win.setOpacity((store.get('windowOpacity') || 100) / 100);
}
function applyHotkey() {
  globalShortcut.unregisterAll();
  hotkeyFailed = false;
  const key = store.get('hotkey');
  if (!key || key === 'off') return;
  hotkeyFailed = !globalShortcut.register(key, () => {
    if (win && win.isVisible() && win.isFocused()) { if (store.get('closeToTray')) win.hide(); else win.minimize(); }
    else showWindow();
  });
}
function toggleMini() {
  if (!win || win.isDestroyed()) return;
  if (miniRestore) {
    const r = miniRestore; miniRestore = null;
    win.setMinimumSize(900, 560);
    win.setBounds(r.bounds);
    if (r.maximized) win.maximize();
    win.setAlwaysOnTop(!!store.get('alwaysOnTop'));
  } else {
    if (win.isFullScreen()) win.setFullScreen(false);
    const maximized = win.isMaximized();
    if (maximized) win.unmaximize();
    saveWindowState();
    miniRestore = { bounds: win.getBounds(), maximized };
    const area = screen.getDisplayMatching(miniRestore.bounds).workArea;
    const width = 420, height = Math.min(680, area.height - 32);
    win.setMinimumSize(360, 480);
    win.setBounds({ x: area.x + area.width - width - 16, y: area.y + area.height - height - 16, width, height });
    win.setAlwaysOnTop(true);
  }
  layout(); pushState(); broadcastSettings();
}
function goHistory(dir) {
  const h = wcOf(appView) && appView.webContents.navigationHistory;
  if (!h) return;
  const i = h.getActiveIndex() + dir;
  const entry = i >= 0 && i < h.length() ? h.getEntryAtIndex(i) : null;
  if (entry && isInternal(entry.url)) h.goToIndex(i);
}
function openFind() {
  const w = tbContents(); if (!w || (win && win.isFullScreen())) return;
  w.focus();
  sendTitlebar('find-open');
}
function uniquePath(dir, name) {
  const { name: base, ext } = path.parse(path.basename(name) || 'download');
  let file = path.join(dir, base + ext);
  for (let i = 1; fs.existsSync(file); i++) file = path.join(dir, `${base} (${i})${ext}`);
  return file;
}
function handleDownload(e, item) {
  if (!store.get('askWhereToSave')) item.setSavePath(uniquePath(app.getPath('downloads'), item.getFilename()));
  item.on('updated', () => {
    const total = item.getTotalBytes();
    if (win && total > 0) win.setProgressBar(item.getReceivedBytes() / total);
  });
  item.once('done', (ev, state) => {
    if (win) win.setProgressBar(-1);
    if (state !== 'completed' || !store.get('notifications') || dndActive()) return;
    const file = item.getSavePath();
    const n = presentNotification({ title: 'Download complete', body: path.basename(file), icon: path.join(ASSETS, 'icon.png'), silent: true });
    if (n) { n.removeAllListeners('click'); n.on('click', () => shell.showItemInFolder(file)); liveNotifications.set('dl:' + file, n); }
  });
}
async function screenshot(mode) {
  const wc = wcOf(appView); if (!wc) return;
  try {
    const img = await wc.capturePage();
    if (mode === 'copy') {
      clipboard.writeImage(img);
      sendTitlebar('flash-message', 'Screenshot copied');
    } else {
      const dir = path.join(app.getPath('pictures'), 'Cerium');
      fs.mkdirSync(dir, { recursive: true });
      const file = uniquePath(dir, `Cerium ${new Date().toISOString().slice(0, 19).replace('T', ' ').replace(/:/g, '-')}.png`);
      fs.writeFileSync(file, img.toPNG());
      shell.showItemInFolder(file);
    }
  } catch (e) { sendTitlebar('flash-message', 'Screenshot failed'); }
}
async function clearCacheAndReload() {
  const wc = wcOf(appView); if (!wc) return;
  await wc.session.clearCache();          // cache only: sign-in and site data are kept
  wc.reloadIgnoringCache();
}
function showShortcuts() {
  dialog.showMessageBox(win, {
    type: 'none', title: 'Keyboard shortcuts', message: 'Cerium keyboard shortcuts', buttons: ['Close'],
    detail: ['Ctrl+Shift+F   Find on page', 'Ctrl+Shift+M   Mini mode', 'Ctrl+Shift+D   Do not disturb',
      'Ctrl+Shift+P   Always on top', 'Ctrl+Shift+S   Copy screenshot', 'Alt+Left / Right   Back / forward',
      'Ctrl+R or F5   Reload', 'Ctrl+Shift+R   Reload, ignoring cache', 'F11   Full screen', 'Ctrl + / - / 0   Zoom'].join('\n')
  });
}
function showMainMenu() {
  Menu.buildFromTemplate([
    { label: 'Back', accelerator: 'Alt+Left', click: () => goHistory(-1) },
    { label: 'Forward', accelerator: 'Alt+Right', click: () => goHistory(1) },
    { label: 'Reload', accelerator: 'Ctrl+R', click: () => runAction('reload') },
    { label: 'Clear cache and reload', click: () => runAction('clear-cache') },
    { type: 'separator' },
    { label: 'Find on page…', accelerator: 'Ctrl+Shift+F', click: openFind },
    { label: 'Zoom', submenu: [
      { label: 'Zoom in', accelerator: 'Ctrl+Plus', click: () => zoomBy(0.5) },
      { label: 'Zoom out', accelerator: 'Ctrl+-', click: () => zoomBy(-0.5) },
      { label: `Reset (now ${currentMeta().zoom}%)`, accelerator: 'Ctrl+0', click: () => setZoom(0) }
    ] },
    { label: 'Screenshot', submenu: [
      { label: 'Copy to clipboard', accelerator: 'Ctrl+Shift+S', click: () => screenshot('copy') },
      { label: 'Save to Pictures', click: () => screenshot('save') }
    ] },
    { type: 'separator' },
    { label: 'Mini mode', accelerator: 'Ctrl+Shift+M', type: 'checkbox', checked: !!miniRestore, click: toggleMini },
    { label: 'Always on top', accelerator: 'Ctrl+Shift+P', type: 'checkbox', checked: !!store.get('alwaysOnTop'), click: m => changeSetting('alwaysOnTop', m.checked) },
    { label: 'Full screen', accelerator: 'F11', click: () => win.setFullScreen(!win.isFullScreen()) },
    { label: 'Do not disturb', submenu: dndMenu() },
    { type: 'separator' },
    { label: 'Open downloads folder', click: () => runAction('open-downloads') },
    { label: 'Send test notification', click: testNotification },
    { label: 'Keyboard shortcuts', click: showShortcuts },
    { label: 'Check for updates', click: () => checkForUpdates(true) },
    { type: 'separator' },
    { label: `Cerium ${app.getVersion()}`, enabled: false },
    { label: 'Quit Cerium', click: quitApp }
  ]).popup({ window: win });
}
function runAction(name) {
  switch (name) {
    case 'menu': showMainMenu(); break;
    case 'reload': { const wc = wcOf(appView); if (wc) wc.reload(); break; }
    case 'clear-cache': clearCacheAndReload().catch(() => {}); break;
    case 'find': openFind(); break;
    case 'pin': changeSetting('alwaysOnTop', !store.get('alwaysOnTop')); break;
    case 'dnd': toggleDnd(); break;
    case 'screenshot': screenshot('copy'); break;
    case 'mini': toggleMini(); break;
    case 'zoom-reset': setZoom(0); break;
    case 'open-downloads': shell.openPath(app.getPath('downloads')); break;
    case 'test-notification': testNotification(); break;
    case 'shortcuts': showShortcuts(); break;
    case 'reset-settings': resetSettings(); broadcastSettings(); break;
    default: break;
  }
}

/* ------------------------------------------------- web (deploy) update checks */
async function fingerprintSite(base) {
  const get = async u => {
    const r = await net.fetch(u, { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text();
  };
  const html = await get(base);
  const hash = crypto.createHash('sha1').update(html);
  const origin = new URL(base).origin;
  const refs = new Set();
  const re = /(?:src|href)=["']([^"'#]+?\.(?:js|css))(?:\?[^"']*)?["']/gi;
  let m;
  while ((m = re.exec(html))) {
    try { const u = new URL(m[1], base); if (u.origin === origin) refs.add(u.toString()); } catch (e) { /* skip */ }
  }
  const bodies = await Promise.all([...refs].sort().map(u => get(u).catch(() => 'missing:' + u)));
  bodies.forEach(b => hash.update(b));
  return hash.digest('hex');
}

async function checkWeb() {
  const base = liveUrl();
  if (!base) return false;
  webCheckedAt = Date.now();
  try {
    const fp = await fingerprintSite(base);
    if (webFingerprint === null) { webFingerprint = fp; return false; }
    if (fp !== webFingerprint && !webUpdateReady) {
      webUpdateReady = true;
      broadcastUpdate();
      maybeAutoApplyWeb();
    }
  } catch (e) { /* offline or the host is down — try again next time */ }
  return webUpdateReady;
}

async function draftIsEmpty() {
  const wc = wcOf(appView); if (!wc) return true;
  try {
    return await wc.executeJavaScript("(()=>{const c=document.getElementById('composer');return !(c&&c.value&&c.value.trim());})()");
  } catch (e) { return false; }
}
async function maybeAutoApplyWeb() {
  if (!webUpdateReady || !store.get('autoUpdate') || !win || win.isDestroyed()) return;
  const away = !win.isVisible() || win.isMinimized() || !win.isFocused();
  if (!away || Date.now() - blurAt < 90 * 1000) return;
  if (await draftIsEmpty()) applyWebUpdate();
}
async function applyWebUpdate() {
  const wc = wcOf(appView); if (!wc) return;
  webUpdateReady = false; webFingerprint = null;
  broadcastUpdate();
  try { await wc.session.clearCache(); } catch (e) { /* ignore */ }
  wc.reloadIgnoringCache();
}

/* -------------------------------------------------- desktop (installer) updates */
function setupUpdater() {
  if (!app.isPackaged || process.env.PORTABLE_EXECUTABLE_FILE) return;
  try {
    ({ autoUpdater: updater } = require('electron-updater'));
  } catch (e) { return; }
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.logger = null;
  updater.on('checking-for-update', () => setUpd({ state: 'checking', message: '' }));
  updater.on('update-available', i => setUpd({ state: 'downloading', version: i.version, percent: 0 }));
  updater.on('update-not-available', () => setUpd({ state: 'uptodate', message: '' }));
  updater.on('download-progress', p => setUpd({ state: 'downloading', percent: Math.round(p.percent || 0) }));
  updater.on('update-downloaded', i => {
    setUpd({ state: 'ready', version: i.version, percent: 100 });
    if (toastedVersion !== i.version && Notification.isSupported()) {
      toastedVersion = i.version;
      const n = new Notification({ title: 'Cerium update ready', body: `Version ${i.version} will install the next time you restart Cerium. Click to restart now.`, icon: path.join(ASSETS, 'icon.png') });
      n.on('click', installUpdate);
      n.show();
    }
  });
  updater.on('error', err => setUpd({ state: 'error', message: String((err && err.message) || err).split('\n')[0].slice(0, 140) }));
  scheduleUpdates();
}
let updateTimer = null, shellTimer = null;
function scheduleUpdates() {
  clearInterval(updateTimer); clearInterval(shellTimer);
  updateTimer = null;
  if (!store.get('autoUpdate')) return;
  setTimeout(() => checkForUpdates(false), 8000);
  updateTimer = setInterval(() => checkWeb(), WEB_POLL_MS);
  shellTimer = setInterval(() => checkForUpdates(false), SHELL_POLL_MS);
}
async function checkForUpdates(manual) {
  if (manual) checkWeb();
  if (!updater) {
    if (manual) setUpd({ state: app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE ? 'error' : 'dev', message: app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE ? 'Updater unavailable' : '' });
    return updateStatus();
  }
  if (['downloading', 'ready'].includes(upd.state)) return updateStatus();
  try { await updater.checkForUpdates(); } catch (e) { if (manual) setUpd({ state: 'error', message: String((e && e.message) || e).split('\n')[0].slice(0, 140) }); }
  return updateStatus();
}
function installUpdate() {
  if (updater && upd.state === 'ready') { quitting = true; updater.quitAndInstall(false, true); }
  else if (webUpdateReady) applyWebUpdate();
}

/* ----------------------------------------------------------------------- IPC */
ipcMain.on('win:minimize', e => { if (fromTitlebar(e) && win) win.minimize(); });
ipcMain.on('win:toggle-max', e => { if (fromTitlebar(e) && win) (win.isMaximized() ? win.unmaximize() : win.maximize()); });
ipcMain.on('win:close', e => { if (fromTitlebar(e) && win) win.close(); });

ipcMain.on('tb:init', e => {
  if (!fromTitlebar(e)) return;
  e.returnValue = {
    state: windowState(), context: lastContext, theme: lastTheme, unread,
    update: updateStatus(), settings: store.all(), meta: currentMeta()
  };
});
ipcMain.on('badge', (e, dataUrl, text) => {
  if (!fromTitlebar(e) || !win) return;
  if (!dataUrl) return win.setOverlayIcon(null, '');
  try { win.setOverlayIcon(nativeImage.createFromDataURL(String(dataUrl)), String(text || '')); } catch (err) { /* ignore */ }
});

ipcMain.on('settings:get', e => {
  if (!fromApp(e) && !fromTitlebar(e)) { e.returnValue = null; return; }
  e.returnValue = { settings: store.all(), meta: currentMeta(), update: updateStatus() };
});
ipcMain.handle('settings:set', (e, key, value) => (fromApp(e) ? changeSetting(String(key), value) : { ok: false }));

ipcMain.on('app:context', (e, ctx) => {
  if (!fromApp(e) || !ctx || typeof ctx !== 'object') return;
  lastContext = {
    kind: String(ctx.kind || 'home').slice(0, 16),
    title: String(ctx.title || '').slice(0, 120),
    sub: String(ctx.sub || '').slice(0, 60)
  };
  sendTitlebar('context', lastContext);
  updateWindowTitle();
});
ipcMain.on('app:theme', (e, t) => {
  if (!fromApp(e) || !t || typeof t !== 'object') return;
  const clean = {};
  for (const k of ['bg', 'fg', 'dim', 'border', 'hover', 'accent']) if (typeof t[k] === 'string') clean[k] = t[k].slice(0, 80);
  lastTheme = clean;
  sendTitlebar('theme', clean);
});
ipcMain.on('app:show-window', e => { if (fromApp(e)) showWindow(); });
ipcMain.on('app:notify', (e, d) => {
  if (!fromApp(e) || !isInternal(e.sender.getURL()) || !d || typeof d !== 'object') return;
  const str = (v, max) => String(v == null ? '' : v).slice(0, max);
  pageNotification({
    id: str(d.id, 64), tag: str(d.tag, 120), title: str(d.title, 120) || 'Cerium', body: str(d.body, 300),
    icon: str(d.icon, 100000), silent: !!d.silent
  }).catch(err => console.error('notification failed', err));
});
ipcMain.on('app:action', (e, name) => { if (fromApp(e) || fromTitlebar(e)) runAction(String(name)); });
ipcMain.on('find:query', (e, text, forward, next) => {
  const wc = wcOf(appView); if (!fromTitlebar(e) || !wc) return;
  text = String(text || '').slice(0, 200);
  if (text) wc.findInPage(text, { forward: forward !== false, findNext: !next });
  else { wc.stopFindInPage('clearSelection'); sendTitlebar('find-result', { active: 0, total: 0 }); }
});
ipcMain.on('find:close', e => {
  const wc = wcOf(appView); if (!fromTitlebar(e) || !wc) return;
  wc.stopFindInPage('clearSelection'); wc.focus();
});
ipcMain.on('app:retry-load', e => { if (fromApp(e)) loadApp(); });
ipcMain.on('app:relaunch', e => {
  if (!fromApp(e)) return;
  store.flush(); quitting = true;
  app.relaunch({ args: process.argv.slice(1).filter(a => a !== '--hidden') });
  app.exit(0);
});
ipcMain.handle('update:check', e => ((fromApp(e) || fromTitlebar(e)) ? checkForUpdates(true) : null));
ipcMain.on('update:install', e => { if (fromApp(e) || fromTitlebar(e)) installUpdate(); });
ipcMain.on('update:apply-web', e => { if (fromApp(e) || fromTitlebar(e)) applyWebUpdate(); });

/* -------------------------------------------------------------------- start */
app.on('second-instance', (e, argv) => {
  if (argv.includes('--quit')) return quitApp();
  if (argv.includes('--dnd-toggle')) return toggleDnd();
  showWindow();
});
app.on('before-quit', () => { quitting = true; store.flush(); });
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('activate', () => showWindow());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow(launchedHidden && !!store.get('startMinimized'));
  createTray();
  applyLoginItem();
  applyHotkey();
  if (process.platform === 'win32' && app.isPackaged) {
    const task = (arg, title) => ({ program: process.execPath, arguments: arg, iconPath: process.execPath, iconIndex: 0, title, description: title });
    app.setUserTasks([task('--dnd-toggle', 'Toggle do not disturb'), task('--quit', 'Quit Cerium')]);
  }
  // Clear an expired "do not disturb" so the bell updates by itself.
  setInterval(() => { if (store.get('dndUntil') > 0 && !dndActive()) setDnd(0); }, 15000);
  setupUpdater();
  if (!updater) { clearInterval(updateTimer); if (store.get('autoUpdate')) updateTimer = setInterval(checkWeb, WEB_POLL_MS); }
});

// Exposed only so the self-test script in /test can inspect the windows.
module.exports = { _debug: () => ({ win, appView, store }) };
