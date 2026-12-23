/* Cerium Desktop — runs inside the web app (desktop only). It never edits the web app's files:
   it adds the "Windows Settings" block to Preferences, tells the title bar which room/DM is open,
   and routes notification clicks to the window. */
(function () {
  const D = window.ceriumDesktop;
  if (!D || window.__cdReady) return;
  window.__cdReady = true;

  const $ = id => document.getElementById(id);
  const guard = fn => { try { return fn(); } catch (e) { return undefined; } };
  document.documentElement.classList.add('is-desktop');

  /* ------------------------------------------------ 1. what the title bar shows */
  function currentContext() {
    return guard(() => {
      const user = typeof S !== 'undefined' && S && S.user;
      if (!user) {
        const au = $('screen-auth');
        const authShown = au && getComputedStyle(au).display !== 'none' && au.getBoundingClientRect().width > 0;
        return authShown ? { kind: 'auth', title: 'Sign in', sub: '' } : { kind: 'home', title: '', sub: '' };
      }
      const shown = id => { const e = $(id); return !!e && !e.classList.contains('hidden'); };
      if (shown('view-room') && S.activeRoom) {
        const dm = S.activeRoom.type === 'dm';
        const bc = $('bc-room');
        const title = ((bc && bc.textContent) || S.activeRoom.name || '').trim();
        return { kind: dm ? 'dm' : 'room', title, sub: dm ? 'Direct message' : 'Room' };
      }
      if (shown('view-explore')) return { kind: 'discover', title: 'Discover', sub: '' };
      if (shown('view-saved')) return { kind: 'saved', title: 'Bookmarks', sub: '' };
      return { kind: 'home', title: 'Overview', sub: '' };
    }) || { kind: 'home', title: '', sub: '' };
  }
  let lastCtx = '';
  setInterval(() => {
    const c = currentContext(), k = JSON.stringify(c);
    if (k !== lastCtx) { lastCtx = k; D.setContext(c); }
  }, 400);

  /* ----------------------------------------- 2. keep the title bar on-theme */
  let lastTheme = '';
  function pushTheme() {
    guard(() => {
      const cs = getComputedStyle(document.documentElement), g = n => cs.getPropertyValue(n).trim();
      const t = { bg: g('--bg'), fg: g('--text'), dim: g('--dim'), border: g('--border'), hover: g('--glass-hi'), accent: g('--accent') };
      const k = JSON.stringify(t);
      if (k !== lastTheme) { lastTheme = k; D.setTheme(t); }
    });
  }
  pushTheme();
  setInterval(pushTheme, 1500);

  /* ------------------------------------------ 3. notifications -> the window */
  guard(() => {
    const Native = window.Notification;
    if (!Native || Native.__cd) return;
    function CeriumNotification(title, opts) {
      const n = new Native(title, opts);
      guard(() => D.notified());
      n.addEventListener('click', () => guard(() => D.showWindow()));
      return n;
    }
    CeriumNotification.prototype = Native.prototype;
    CeriumNotification.requestPermission = (...a) => Native.requestPermission(...a);
    Object.defineProperty(CeriumNotification, 'permission', { get: () => Native.permission });
    Object.defineProperty(CeriumNotification, 'maxActions', { get: () => Native.maxActions });
    CeriumNotification.__cd = true;
    window.Notification = CeriumNotification;
  });

  /* ------------------------------------ 4. Preferences -> "Windows Settings" */
  const winLabel = D.platform === 'win32' ? 'Windows Settings' : 'Desktop Settings';
  const sw = (key, label, sub, on) =>
    `<div class="re-perm"><span>${label}<small>${sub}</small></span><button type="button" class="sw" role="switch" aria-checked="${!!on}" aria-label="${label}" onclick="cdToggle('${key}')"></button></div>`;

  function updateText(u) {
    switch (u.state) {
      case 'checking': return 'Checking for updates…';
      case 'downloading': return `Downloading ${u.version ? 'version ' + u.version : 'update'}… ${u.percent || 0}%`;
      case 'ready': return `Version ${u.version} is ready — restart to install`;
      case 'uptodate': return u.web ? 'A new version of Cerium is ready' : 'You’re on the latest version';
      case 'error': return 'Couldn’t check for updates' + (u.message ? ' — ' + u.message : '');
      case 'dev': return 'Portable build — site updates apply automatically; use the installer for app updates';
      default: return u.web ? 'A new version of Cerium is ready' : 'Up to date';
    }
  }
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function sectionHTML() {
    const s = D.getSettings();
    return `<div class="cd-sec-wrap">
      <div class="ap-sec" style="margin-top:22px"><span>${winLabel} <small style="text-transform:none;letter-spacing:0">· desktop app</small></span></div>` +
      sw('startWithWindows', 'Start with Windows', 'Launch Cerium automatically when you sign in to your PC', s.startWithWindows) +
      sw('startMinimized', 'Start minimized to tray', 'When it starts with Windows, stay in the tray instead of opening the window', s.startMinimized) +
      sw('closeToTray', 'Close to tray', 'Closing the window keeps Cerium running so you still get notifications', s.closeToTray) +
      sw('hardwareAcceleration', 'Hardware acceleration', 'Uses your GPU for smoother scrolling and animations. Needs a restart', s.hardwareAcceleration) +
      sw('alwaysOnTop', 'Always on top', 'Keep the Cerium window above other windows', s.alwaysOnTop) +
      sw('flashOnNotification', 'Flash taskbar for notifications', 'Highlights Cerium in the taskbar when something needs your attention', s.flashOnNotification) +
      sw('showContextInTitle', 'Show chat name in title bar', 'Displays the open room or DM at the top of the window', s.showContextInTitle) +
      sw('autoUpdate', 'Keep Cerium up to date', 'Checks for new versions in the background and applies them for you', s.autoUpdate) +
      '</div>';
  }

  function rerenderSection() {
    const w = document.querySelector('.cd-sec-wrap');
    if (!w || (document.activeElement && document.activeElement.id === 'cd-url')) return;
    w.outerHTML = sectionHTML();
  }

  // Add the block to the existing Preferences tab by wrapping the app's own renderer.
  guard(() => {
    const original = window.settingsPrefs;
    if (typeof original !== 'function' || original.__cd) return;
    const wrapped = function (body) {
      const r = original.apply(this, arguments);
      guard(() => { if (body && !body.querySelector('.cd-sec-wrap')) body.insertAdjacentHTML('beforeend', sectionHTML()); });
      return r;
    };
    wrapped.__cd = true;
    window.settingsPrefs = wrapped;
  });

  window.cdToggle = async function (key) {
    const next = !D.getSettings()[key];
    const r = await D.set(key, next);
    if (!r || !r.ok) { guard(() => toast('Couldn’t change that setting')); return; }
    rerenderSection();
    if (key === 'hardwareAcceleration') {
      const ok = await guard(() => confirmDialog({
        title: 'Restart Cerium?',
        message: 'Hardware acceleration changes apply after Cerium restarts.',
        confirmText: 'Restart now', cancelText: 'Later', icon: 'check'
      }));
      if (ok) D.relaunch();
    }
  };

  D.onSettings(() => rerenderSection());
  D.onUpdate(u => {
    const t = $('cd-upd-text');
    if (t) t.textContent = updateText(u);
    rerenderSection();
    guard(() => { if (u.state === 'ready' && window.__cdToastedV !== u.version) { window.__cdToastedV = u.version; toast('Update ready — restart Cerium to install'); } });
  });
})();
