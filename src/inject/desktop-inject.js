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

  const head = text => `<div class="ap-sec" style="margin-top:22px"><span>${text}</span></div>`;
  const row = (label, sub, control) => `<div class="re-perm"><span>${label}<small>${sub}</small></span>${control}</div>`;
  const select = (key, value, options) =>
    `<select class="cd-input" data-cd-key="${key}">` +
    options.map(([v, t]) => `<option value="${esc(v)}"${String(v) === String(value) ? ' selected' : ''}>${t}</option>`).join('') + '</select>';
  const field = (type, key, value, extra = '') => `<input class="cd-input" type="${type}" data-cd-key="${key}" value="${esc(value)}" ${extra}>`;
  const button = (action, text) => `<button type="button" class="cd-btn" data-cd-action="${action}">${text}</button>`;

  function sectionHTML() {
    const s = D.getSettings(), m = D.getMeta();
    const toggle = (key, label, sub) => sw(key, label, sub, s[key]);
    const colour = s.barColorMode === 'custom' ? row('Bar colour', 'Text colour adjusts itself to stay readable', field('color', 'barColor', s.barColor)) : '';
    const quiet = s.quietHours ? row('Quiet from', 'No notifications after this time', field('time', 'quietFrom', s.quietFrom)) +
      row('Quiet until', 'Notifications return at this time', field('time', 'quietTo', s.quietTo)) : '';
    return `<div class="cd-sec-wrap">` +
      head(`${winLabel} <small style="text-transform:none;letter-spacing:0">· desktop app ${esc(m.version || '')}</small>`) +
      toggle('startWithWindows', 'Start with Windows', 'Launch Cerium automatically when you sign in to your PC') +
      toggle('startMinimized', 'Start minimized to tray', 'When it starts with Windows, stay in the tray instead of opening the window') +
      toggle('closeToTray', 'Close to tray', 'Closing the window keeps Cerium running so you still get notifications') +
      toggle('alwaysOnTop', 'Always on top', 'Keep the Cerium window above other windows') +
      toggle('hardwareAcceleration', 'Hardware acceleration', 'Uses your GPU for smoother scrolling and animations. Needs a restart') +
      toggle('autoUpdate', 'Keep Cerium up to date', 'Checks for new versions in the background and applies them for you') +
      toggle('askWhereToSave', 'Ask where to save downloads', 'When off, files go straight to your Downloads folder') +
      row('Show / hide shortcut', m.hotkeyFailed ? 'Another app is already using this shortcut' : 'Works from anywhere in Windows',
        select('hotkey', s.hotkey, [['off', 'Off'], ['Control+Alt+C', 'Ctrl+Alt+C'], ['Control+Shift+Space', 'Ctrl+Shift+Space'], ['Alt+Shift+C', 'Alt+Shift+C']])) +
      row('Window opacity', `${s.windowOpacity}%`, field('range', 'windowOpacity', s.windowOpacity, 'min="70" max="100" step="5"')) +

      head('Notifications') +
      toggle('notifications', 'Windows notifications', 'Show new messages as Windows notifications') +
      toggle('notifySound', 'Notification sound', 'Play the Windows sound with each notification') +
      toggle('notifyPreview', 'Show message preview', 'When off, notifications hide who wrote and what they said') +
      toggle('notifyOnlyUnfocused', 'Only when Cerium is in the background', 'Stay silent while you are looking at Cerium') +
      toggle('notifyUnreadFallback', 'Notify on new unread messages', 'Backup alert when the unread count goes up') +
      toggle('flashOnNotification', 'Flash taskbar for notifications', 'Highlights Cerium in the taskbar when something needs your attention') +
      toggle('quietHours', 'Quiet hours', 'Silence notifications on a daily schedule') + quiet +
      row('Do not disturb', m.dnd ? 'On: notifications are silenced' : 'Also in the tray and title bar', button('dnd', m.dnd ? 'Turn off' : 'Turn on')) +
      row('Test notification', m.notificationsSupported === false ? 'Windows reports notifications are unavailable' : 'If nothing appears, check Windows Settings › System › Notifications', button('test-notification', 'Send')) +

      head('Window bar') +
      row('Height', 'How tall the title bar is', select('barHeight', s.barHeight, [['compact', 'Compact'], ['normal', 'Normal'], ['tall', 'Tall']])) +
      row('Button style', 'Look of minimize, maximize and close', select('barStyle', s.barStyle, [['rounded', 'Rounded'], ['windows', 'Windows'], ['mac', 'Mac dots']])) +
      row('Button side', 'Where the window buttons sit', select('barSide', s.barSide, [['right', 'Right'], ['left', 'Left']])) +
      row('Chat name position', 'Where the room or DM name appears', select('barTitleAlign', s.barTitleAlign, [['center', 'Centre'], ['left', 'Left']])) +
      row('Colour', 'Follow your Cerium theme or choose your own', select('barColorMode', s.barColorMode, [['theme', 'Match theme'], ['custom', 'Custom']])) + colour +
      toggle('showContextInTitle', 'Show chat name in title bar', 'Displays the open room or DM at the top of the window') +
      toggle('barShowLogo', 'Show logo', 'Cerium logo in the title bar') +
      toggle('barShowName', 'Show app name', 'The word Cerium next to the logo') +
      toggle('barShowClock', 'Show clock', 'Current time in the title bar') +
      toggle('barAccentLine', 'Accent line', 'A thin line in your accent colour under the bar') +
      toggle('barShowReload', 'Reload button', 'Quick reload') +
      toggle('barShowFind', 'Find button', 'Search the text on the current page') +
      toggle('barShowShot', 'Screenshot button', 'Copy a picture of Cerium to the clipboard') +
      toggle('barShowPin', 'Pin button', 'Toggle always on top') +
      toggle('barShowDnd', 'Do not disturb button', 'Silence notifications with one click') +

      head('Tools') +
      row('Mini mode', 'A small window in the corner that stays on top (Ctrl+Shift+M)', button('mini', m.mini ? 'Exit' : 'Start')) +
      row('Keyboard shortcuts', 'Everything you can do from the keyboard', button('shortcuts', 'View')) +
      row('Downloads', 'Open your Downloads folder', button('open-downloads', 'Open')) +
      row('Clear cache', 'Fixes a stale or broken page. You stay signed in', button('clear-cache', 'Clear and reload')) +
      row('Reset desktop settings', 'Puts every option on this page back to default', button('reset-settings', 'Reset')) +
      '</div>';
  }

  function rerenderSection() {
    const w = document.querySelector('.cd-sec-wrap'), a = document.activeElement;
    // Don't redraw underneath an open picker or a slider being dragged.
    if (!w || (a && w.contains(a) && a.tagName === 'INPUT')) return;
    w.outerHTML = sectionHTML();
  }

  async function change(key, value) {
    const r = await D.set(key, value);
    if (!r || !r.ok) { guard(() => toast('Couldn’t change that setting')); return false; }
    rerenderSection();
    return true;
  }
  document.addEventListener('change', e => {
    const el = e.target && e.target.closest && e.target.closest('.cd-sec-wrap [data-cd-key]');
    if (!el) return;
    el.blur();
    change(el.dataset.cdKey, el.type === 'range' ? Number(el.value) : el.value);
  });
  document.addEventListener('click', async e => {
    const el = e.target && e.target.closest && e.target.closest('.cd-sec-wrap [data-cd-action]');
    if (!el) return;
    const action = el.dataset.cdAction;
    if (action === 'reset-settings') {
      let ok = false;
      try {
        ok = typeof confirmDialog === 'function'
          ? await confirmDialog({ title: 'Reset desktop settings?', message: 'Your account and messages are not affected.', confirmText: 'Reset', cancelText: 'Cancel', icon: 'check' })
          : window.confirm('Reset desktop settings?');
      } catch (err) { ok = false; }
      if (!ok) return;
    }
    D.action(action);
  });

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
    if (!(await change(key, !D.getSettings()[key]))) return;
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

  /* ------------------------------------ 5. Theme presets: draw working previews */
  // name -> [background, sidebar, line, text, accent]
  const PRESETS = {
    'Default Dark': ['#181818', '#101010', '#303034', '#f2f2f3', '#3461ee'],
    'Light': ['#ffffff', '#f1f1f3', '#d9d9de', '#18181b', '#3461ee'],
    'Light Gray': ['#e4e4e7', '#d4d4d8', '#b9b9c0', '#27272a', '#3461ee']
  };
  function preview([bg, side, line, text, accent]) {
    const bar = (w, c, extra = '') => `<i style="display:block;height:5px;width:${w};border-radius:3px;background:${c};${extra}"></i>`;
    const box = document.createElement('span');
    box.className = 'cd-preview';
    box.setAttribute('aria-hidden', 'true');
    box.style.background = bg;
    box.style.borderColor = line;
    box.innerHTML =
      `<span style="background:${side};border-right:1px solid ${line}">${bar('70%', text, 'opacity:.7')}${bar('90%', line)}${bar('80%', line)}</span>` +
      `<span>${bar('55%', line)}${bar('72%', line)}${bar('46%', accent, 'align-self:flex-end;height:8px')}</span>`;
    return box;
  }
  function presetCards() {
    const found = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const name = walker.currentNode.nodeValue.trim();
      let el = walker.currentNode.parentElement;
      if (!Object.prototype.hasOwnProperty.call(PRESETS, name) || !el || el.closest('option, select, .cd-sec-wrap')) continue;
      while (el.parentElement && el.parentElement.textContent.trim() === name) el = el.parentElement;
      found.push({ name, card: el });
    }
    return found;
  }
  function repairPresets() {
    guard(() => {
      const all = presetCards();
      const dark = all.find(f => f.name === 'Default Dark');
      if (!dark) return;
      // only the group of cards that sits together with "Default Dark"
      const group = all.filter(f => f.card.parentElement === dark.card.parentElement);
      if (group.length < 2) return;
      group.forEach(({ name, card }) => {
        if (card.querySelector('.cd-preview')) return;
        [...card.children].forEach(c => { if (!c.textContent.trim() && c.tagName.toLowerCase() !== 'svg') c.classList.add('cd-hide'); });
        card.classList.add('cd-card');
        card.prepend(preview(PRESETS[name]));
      });
    });
  }
  let repairTimer = null;
  new MutationObserver(records => {
    const relevant = records.some(r => [...r.addedNodes].some(n => (n.textContent || '').includes('Default Dark')));
    if (relevant) { clearTimeout(repairTimer); repairTimer = setTimeout(repairPresets, 30); }
  }).observe(document.body, { childList: true, subtree: true });
  repairPresets();
})();
