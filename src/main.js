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
  nativeImage, session, protocol, net, Notification, screen
} = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { Store } = require('./store');
const config = require('../config.json');

/* ------------------------------------------------------------------ constants */
const TITLE_H = 36;
const BG = '#181818';
const PARTITION = 'persist:cerium';
const WEB_ROOT = path.join(__dirname, '..', 'web');
const ASSETS = path.join(__dirname, 'assets');
const BUNDLED_URL = 'cerium://app/index.html';
// The web app is NOT part of the open-source desktop project. A /web folder is only used if someone adds one.
const HAS_BUNDLE = fs.existsSync(path.join(WEB_ROOT, 'index.html'));
const BOOLEAN_SETTINGS = [
  'startWithWindows', 'startMinimized', 'closeToTray', 'hardwareAcceleration',
  'alwaysOnTop', 'flashOnNotification', 'showContextInTitle', 'autoUpdate'
];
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
    customUrl: normalizeUrl(store.get('appUrl')) !== ''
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
  const th = win.isFullScreen() ? 0 : TITLE_H;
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
  if (!win || win.isDestroyed()) return;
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

  win.once('ready-to-show', () => { if (!startHidden) win.show(); pushState(); });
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
  ses.setPermissionRequestHandler((wc, permission, cb) => cb(ALLOWED_PERMISSIONS.has(permission)));
  ses.setPermissionCheckHandler((wc, permission) => ALLOWED_PERMISSIONS.has(permission));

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
  wc.on('did-finish-load', () => {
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

  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    const ctrl = input.control || input.meta;
    const key = (input.key || '').toLowerCase();
    if (key === 'f12' || (ctrl && input.shift && key === 'i')) { wc.toggleDevTools(); e.preventDefault(); }
    else if (key === 'f5' || (ctrl && !input.shift && key === 'r')) { wc.reload(); e.preventDefault(); }
    else if (ctrl && input.shift && key === 'r') { wc.reloadIgnoringCache(); e.preventDefault(); }
    else if (key === 'f11') { if (win) win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    else if (ctrl && (key === '=' || key === '+')) { zoomBy(0.5); e.preventDefault(); }
    else if (ctrl && key === '-') { zoomBy(-0.5); e.preventDefault(); }
    else if (ctrl && key === '0') { setZoom(0); e.preventDefault(); }
  });
}

function setZoom(level) {
  level = Math.max(-3, Math.min(5, level));
  store.set('zoomLevel', level);
  const wc = wcOf(appView); if (wc) wc.setZoomLevel(level);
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
  unread = n;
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
  if (BOOLEAN_SETTINGS.includes(key)) {
    value = !!value;
  } else if (key === 'appUrl') {
    const raw = String(value || '').trim();
    const norm = raw ? normalizeUrl(raw) : '';
    if (raw && !norm) return { ok: false, error: 'invalid-url' };
    value = norm;
  } else {
    return { ok: false, error: 'unknown-setting' };
  }
  const prev = store.get(key);
  store.set(key, value);

  switch (key) {
    case 'startWithWindows':
    case 'startMinimized': applyLoginItem(); break;
    case 'alwaysOnTop': if (win) win.setAlwaysOnTop(value); pushState(); break;
    case 'showContextInTitle': updateWindowTitle(); break;
    case 'autoUpdate': scheduleUpdates(); break;
    case 'appUrl':
      if (prev !== value) { webFingerprint = null; webUpdateReady = false; loadApp(); broadcastUpdate(); }
      break;
    default: break;
  }
  broadcastSettings();
  return { ok: true, settings: store.all(), meta: currentMeta() };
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
ipcMain.on('app:notified', e => {
  if (!fromApp(e) || !win || !store.get('flashOnNotification')) return;
  if (!win.isFocused() && win.isVisible()) win.flashFrame(true);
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
app.on('second-instance', () => showWindow());
app.on('before-quit', () => { quitting = true; store.flush(); });
app.on('activate', () => showWindow());
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createWindow(launchedHidden && !!store.get('startMinimized'));
  createTray();
  applyLoginItem();
  setupUpdater();
  if (!updater) { clearInterval(updateTimer); if (store.get('autoUpdate')) updateTimer = setInterval(checkWeb, WEB_POLL_MS); }
});

// Exposed only so the self-test script in /test can inspect the windows.
module.exports = { _debug: () => ({ win, appView, store }) };
