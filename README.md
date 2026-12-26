<div align="center">

# Cerium Desktop

**The Windows desktop app for [Cerium](https://ceriumweb.vercel.app).**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D6)
![Built with Electron](https://img.shields.io/badge/built%20with-Electron-47848F)

</div>

Cerium Desktop opens Cerium in its own window and adds the things a browser tab can't do: a custom title bar,
a system tray icon, starting with Windows and updates that happen on their own.

> **This repository contains only the desktop app.** The Cerium web app is a separate, private project and is not included.

## Features

**Window**
- Custom frameless title bar with minimize, maximize and close buttons
- Shows the room or DM you have open in the title bar, and follows your Cerium theme
- Unread count next to the logo and as a badge on the taskbar icon
- Remembers its size and position

**System integration**
- Tray icon with quick actions
- Close to tray, so notifications keep arriving
- Start with Windows, optionally minimized to the tray
- Flash the taskbar for new notifications, and always-on-top
- Notification clicks bring the window to the front
- Single instance: opening it again focuses the running window

**Preferences**
A **Windows Settings** section is added at the bottom of Cerium's Preferences page, in Cerium's own style:
start with Windows, start minimized, close to tray, hardware (GPU) acceleration, always on top,
flash taskbar for notifications, show chat name in title bar, and keep Cerium up to date.

**Updates**
- **The site:** the app loads Cerium live, so every deploy appears automatically. It checks every 2 minutes
  and shows a "New version · Reload" button. If you are away and have nothing typed, it reloads by itself.
- **The desktop app:** checks GitHub Releases every 30 minutes and installs updates in the background.

**Everyday behaviour**
- Links to other sites open in your normal browser
- Right-click menus for text, links and images, with spell-check suggestions
- Offline page that reconnects on its own

## New in 1.1.0

- Real Windows notifications (including ones the site sends through a service worker), do not disturb, quiet hours, private previews
- Window bar options: height, button style and side, chat name position, colour, clock, accent line, quick buttons
- "More" menu, find on page, screenshots, mini mode, global show/hide shortcut, window opacity, download options
- Fixed: window buttons moving to the middle when the chat name was hidden
- Desktop-side repair for the theme preset previews

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `Ctrl+Shift+F` | Find on page |
| `Ctrl+Shift+M` | Mini mode |
| `Ctrl+Shift+D` | Do not disturb |
| `Ctrl+Shift+P` | Always on top |
| `Ctrl+Shift+S` | Copy screenshot |
| `Alt+Left` / `Alt+Right` | Back / forward |
| `F12` or `Ctrl+Shift+I` | Developer tools |
| `Ctrl+R` / `F5` | Reload |
| `Ctrl+Shift+R` | Reload, ignoring cache |
| `F11` | Fullscreen |
| `Ctrl` + `+` / `-` / `0` | Zoom in / out / reset |

## Install

Download the latest `Cerium-Setup-1.1.0.exe` from [Releases](../../releases) and run it. It installs for your
user account (no admin needed), adds Start menu and desktop shortcuts, and appears in **Settings > Apps**.
Installing a newer version over an old one upgrades it in place and keeps your login and settings.

Windows may show a SmartScreen warning because the app is not code-signed yet. Choose **More info > Run anyway**.

## Build from source

Requires Node.js 20 or newer, on Windows.

```bash
git clone https://github.com/sishlol/cerium-desktop.git
cd cerium-desktop
npm install
npm start          # run in development
npm run dist       # build the installer into dist/
```

## Configuration

`config.json`:

| Key | Description |
| --- | --- |
| `appUrl` | The Cerium address the app loads, for example `https://ceriumchat.vercel.app/` |

## Project layout

```
src/
  main.js            window, tray, auto-start, updates, IPC
  preload-app.js     small desktop API exposed to the page
  preload-titlebar.js
  store.js           saved desktop settings
  titlebar/          custom title bar
  inject/            Windows Settings section, room/DM name, notification hook
  offline.html       shown when Cerium can't be reached
build/               icons and installer script
```

## Releasing

```bash
npm version patch
git push --follow-tags
```

Publish the built installer as a GitHub Release. Installed apps pick it up on their next update check.

## Privacy

The app stores only its own preferences (such as close to tray) on your PC. It sends nothing anywhere except to
Cerium and to GitHub when checking for updates.

## License

[MIT](LICENSE) © Eightey Inc.

## Building the one-click installer without electron-builder's installer

`build/installer.nsi` also removes earlier Cerium installs. After `npx electron-builder --win --dir`:

```
cd build
makensis -DVERSION=1.1.0 -DOUTFILE=../dist/Cerium-Setup-1.1.0.exe -DPLUGINS=<folder containing WinShell.dll> installer.nsi
```
