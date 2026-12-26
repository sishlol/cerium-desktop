'use strict';
/* Exposes a small, explicit desktop API to the Cerium web app as window.ceriumDesktop. */
const { contextBridge, ipcRenderer, webFrame } = require('electron');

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

const nativeListeners = new Set();
let pageHidden = false;
ipcRenderer.on('native', (_e, m) => {
  if (m.type === 'visibility') pageHidden = m.hidden;
  nativeListeners.forEach(cb => { try { cb(m); } catch (e) { /* listener error */ } });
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
  notify: data => ipcRenderer.send('app:notify', data),
  onNative: cb => { nativeListeners.add(cb); if (pageHidden) cb({ type: 'visibility', hidden: true }); },
  action: name => ipcRenderer.send('app:action', name),
  setContext: ctx => ipcRenderer.send('app:context', ctx),
  setTheme: t => ipcRenderer.send('app:theme', t),
  retryLoad: () => ipcRenderer.send('app:retry-load')
});

/* Runs in the page's own JavaScript world before the web app does.
   Routes every kind of web notification to real Windows notifications. */
function notificationBridge() {
  const D = window.ceriumDesktop;
  if (!D || window.__cdNotify) return;
  window.__cdNotify = true;
  const open = new Map();
  let seq = 0, hidden = false;

  class CeriumNotification extends EventTarget {
    constructor(title, options = {}) {
      super();
      this.title = String(title);
      for (const k of ['body', 'icon', 'tag', 'data']) this[k] = options[k] === undefined ? '' : options[k];
      this.silent = !!options.silent;
      this.onclick = this.onclose = this.onshow = this.onerror = null;
      this._id = Date.now().toString(36) + '-' + (++seq);
      open.set(this._id, this);
      if (open.size > 50) open.delete(open.keys().next().value);
      D.notify({ id: this._id, title: this.title, body: String(this.body), icon: String(this.icon || ''), tag: String(this.tag || ''), silent: this.silent });
      setTimeout(() => this._fire('show'), 0);
    }
    _fire(type) {
      const ev = new Event(type, { cancelable: true });
      if (typeof this['on' + type] === 'function') { try { this['on' + type](ev); } catch (e) { console.error(e); } }
      this.dispatchEvent(ev);
    }
    close() { if (open.delete(this._id)) this._fire('close'); }
    static get permission() { return 'granted'; }
    static get maxActions() { return 0; }
    static requestPermission(cb) { if (typeof cb === 'function') cb('granted'); return Promise.resolve('granted'); }
  }
  Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: CeriumNotification });

  /* The desktop app does not run the site's service worker, so give the site a stand-in
     registration. Without it, "navigator.serviceWorker.ready" would never resolve. */
  if (navigator.serviceWorker) {
    const bus = new EventTarget();
    const registration = {
      scope: location.origin + '/', active: null, installing: null, waiting: null,
      showNotification: (title, options) => { new CeriumNotification(title, options); return Promise.resolve(); },
      getNotifications: () => Promise.resolve([...open.values()]),
      update: () => Promise.resolve(), unregister: () => Promise.resolve(true),
      addEventListener() {}, removeEventListener() {},
      pushManager: {
        getSubscription: () => Promise.resolve(null),
        permissionState: () => Promise.resolve('granted'),
        subscribe: () => Promise.reject(new DOMException('Push is not available in the desktop app', 'NotSupportedError'))
      }
    };
    const container = {
      controller: null, ready: Promise.resolve(registration),
      register: () => Promise.resolve(registration),
      getRegistration: () => Promise.resolve(registration),
      getRegistrations: () => Promise.resolve([registration]),
      startMessages() {}, onmessage: null, oncontrollerchange: null,
      addEventListener: bus.addEventListener.bind(bus), removeEventListener: bus.removeEventListener.bind(bus)
    };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, get: () => container });
  }

  /* Tell the site the truth when the window is minimized or in the tray. */
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (hidden ? 'hidden' : 'visible') });

  D.onNative(m => {
    if (m.type === 'visibility' && m.hidden !== hidden) {
      hidden = m.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
    } else if (m.type === 'notification-click') {
      const n = open.get(m.id);
      if (n) { window.focus(); n._fire('click'); }
    }
  });
}
webFrame.executeJavaScript('(' + notificationBridge.toString() + ')()').catch(e => console.error('notification bridge failed', e));
