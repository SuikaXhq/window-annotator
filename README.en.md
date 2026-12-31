<div align="center">

<img src="docs/logo.png" alt="Window Annotator logo" width="112">

# Window Annotator

**All-in-one Windows desktop canvas: live window-following annotations, floating whiteboards, Snipaste-style screenshot pins, and a searchable canvas history library.**

Annotate live on any window, pop up a floating whiteboard anytime, capture & pin screenshots or clipboard content on top of your desktop, and effortlessly find or export any past canvas later.

![Platform](https://img.shields.io/badge/Platform-Windows%2010%2F11-0e8fd8)
![Version](https://img.shields.io/badge/Version-v2.0.0-e5484d)
![Tech](https://img.shields.io/badge/Electron-koffi_FFI-2f9e63)
![License](https://img.shields.io/badge/License-MIT-ee9d2b)

[中文](README.md) · [What's New in This Fork](#-whats-new-in-this-fork) · [Install](#-install) · [Quick Start](#-quick-start) · [FAQ](#-faq) · [Roadmap](docs/ROADMAP.md)

<img src="docs/hero.png" alt="Annotating a web page" width="820">

</div>

---

> **📌 About This Fork & Upstream Credit**
>
> This repository is a personal extended fork based on **[yunmin311/window-annotator](https://github.com/yunmin311/window-annotator)** (MIT License).
>
> While preserving all of the upstream project's core strengths — live window-following transparent overlays, Windows UI Automation multi-region scroll tracking, and the liquid-glass toolbar — this fork adds the everyday workflows I rely on most: **standalone floating whiteboards, Snipaste-style multi-display screenshot & clipboard pinning, an enhanced shared vector drawing engine, a visual canvas history library, customizable global hotkeys, and packaged Windows `.exe` releases**.

---

## ✨ What's New in This Fork

Building on the original window-following overlay, all three desktop canvas modes now share one unified vector drawing engine and silent sharded persistence:

| Canvas Mode | Background | Placement | Typical Use |
| --- | --- | --- | --- |
| **Window Annotation** (Upstream) | Transparent | Tracks target window & scrolling | Live markup over browsers, PDFs, and editors |
| **Floating Whiteboard** (New) | Pure white `#ffffff` | Standalone always-on-top window | Instant scratchpad for diagrams, notes, and demos |
| **Screenshot / Clipboard Pin** (New) | Captured or pasted image | Standalone always-on-top window | Snipaste-style pinned references with live markup |

### 1. 🧾 Standalone Floating Whiteboard (`Ctrl+Alt+N`)
- Instant always-on-top pure white canvas ready for drawing; press `Esc` to enter quiet view mode, double-click anytime to re-edit.
- Drag to move, resize any of the 8 edges to expand the logical canvas (marks stay 1:1 without distortion), smooth wheel zoom without Windows DWM flicker, and `Alt + wheel` opacity adjustment.
- Right-click context menu for always-on-top, click-through (with one-click global unlock in tray), 100% reset, and high-DPI offscreen PNG copy/save.
- Silent auto-save & thumbnailing: empty boards discard cleanly on close, non-empty boards archive silently into the history library, and open boards automatically restore on next launch.

### 2. ✂️ Snipaste-Style Multi-Display Capture & Clipboard Pin (`Ctrl+Alt+S` / `Ctrl+Alt+V`)
- Native Win32 GDI `BitBlt` screen capture (with automatic `desktopCapturer` fallback) avoids Windows DXGI duplication timeouts across multi-GPU/multi-monitor setups; instant per-display frozen selectors handle heterogeneous DPI, Win32 Z-order window snapping, 8-handle/arrow-key nudging, and an 11×11 pixel magnifier with `HEX`/`RGB` color picking (`Shift` to toggle, `C` to copy).
- Compact post-capture action bar (`[Pin icon] [Save icon] | [×] [Copy (green)]`): Pin to desktop (`Enter` / double-click), Copy (`Ctrl+C`), or Save PNG (`Ctrl+S`).
- Clipboard pinning: images become floating image pins preserving 100% original resolution; plain text automatically lays out as a crisp pure-white note card. Double-click any image pin to annotate and export at full source resolution.

### 3. 🎨 Enhanced Shared Vector Drawing Engine (All Modes)
- **Select & Edit (`V`)**: Click-select objects (hollow rects/ellipses hit only their strokes), drag to move, resize via handles (`Shift` snaps 45° or locks square/circle), arrow-key nudge (`1px`/`10px`), edit color/width/style/step number in place, and delete via the top-right red-cross corner button.
- **Clean / Sketch Dual Styles & More Shapes**: Defaults to crisp clean geometry with one-click toggle to classic hand-drawn sketch style (notes switch sans-serif / handwriting in sync; legacy saves preserve sketch look). Adds **Line (`L`)**, **Ellipse (`O`)**, auto-incrementing **Step Bubbles (`N`)**, and **4 stroke widths**.
- **Dual-Mode Eraser**: Switch between **Object Eraser** (whole stroke) and **Precision Local Eraser** (accurately cuts pen, line, highlighter, rectangle, ellipse, and arrow strokes locally while protecting pasted image stamps), bundled into single atomic undo steps.
- **Streamlined Toolbar & Full Undo/Redo**: Hover-grouped arrow/line and rect/ellipse buttons, on-demand sub-toolbar for colors/widths/style, non-blocking clear confirmation, full **Redo (`Ctrl+Y` / `Ctrl+Shift+Z`)**, and in-canvas **`Ctrl+V` image stamps** persisted as sharded assets under strokes.

### 4. 🗂️ Visual Canvas History Library & Memory Governance (`Ctrl+Alt+L`)
- Standalone light/dark window displaying thumbnail cards of all whiteboards, image pins, and window annotations (automatically syncing legacy `annotations.json` saves).
- Filter by type (All / Board / Pin / Window) and status (Active / Archived), real-time multi-keyword search (title, note text, app name, window title), and inline renaming.
- Double-click boards/pins to re-pin to desktop; locate and focus live target windows for window annotations or **convert offline window annotations into standalone whiteboards**; zero-popup offscreen high-res PNG copy/save directly from the library.
- One-click **"Archive All Desktop Canvases"** in both the library toolbar and tray menu to free renderer memory without losing data, plus configurable auto-retention rules for archived items (default 30 days / 200 items, never touching active canvases or window annotations).

### 5. ⌨️ Theme Switching, Configurable Hotkeys & Packaged Windows `.exe`
- **Live Theme Switching**: Defaults to a clean Snipaste-style flat light theme (`Simple`) with one-click live toggle to the original `Liquid Glass` theme from the tray menu.
- Visual **"Shortcuts…"** settings window in the tray menu with conflict detection and one-click reset.
- Packaged NSIS installer (`Setup.exe`) and single-file portable (`portable.exe`) builds, plus a GitHub Actions workflow for automated releases.

---

## 🪟 Upstream Core Capabilities Preserved

All signature features from [yunmin311/window-annotator](https://github.com/yunmin311/window-annotator) remain intact:
- **Live window-following overlays** over browsers, PDFs, chats, and editors via Win32 DWM bounds;
- **Multi-region scroll tracking** via Windows UI Automation (gracefully falling back to window-pinning for virtual-scroll apps);
- **Measure ruler**, **draggable zoom loupe** (circle/square, 2×/3×/4×), **OS-native screen eyedropper**, **click-through view mode**, and **per-app+title auto-restore**.

---

## 📦 Install

### Option 1: Download `.exe` (Recommended, v2.0.0)

Download from [GitHub Releases](https://github.com/SuikaXhq/window-annotator/releases):
- **`Window-Annotator-Setup-2.0.0.exe` (Installer, recommended)**: custom install path, Start Menu/Desktop shortcuts, reliable start-on-login; stores user data in `%APPDATA%\window-annotator\data` so upgrades never lose history.
- **`Window-Annotator-2.0.0-portable.exe` (Portable)**: single executable, no installation required; stores data in `./data/` alongside the `.exe` (falling back to `%APPDATA%` if read-only).

### Option 2: Run or Build from Source

```bash
git clone https://github.com/SuikaXhq/window-annotator.git
cd window-annotator
npm install
npm start          # Run in dev mode
npm run dist:win   # Build NSIS installer & portable .exe into dist/
```

### Default Global Hotkeys (All Customizable in Tray → "快捷键设置…")

| Action | Default Shortcut | Description |
| --- | --- | --- |
| **Region Capture** | `Ctrl+Alt+S` | Multi-display freeze capture with window snap & color picker |
| **Clipboard Pin** | `Ctrl+Alt+V` | Pin clipboard image or auto-formatted plain-text card |
| **New Whiteboard** | `Ctrl+Alt+N` | Pop up a standalone pure-white floating scratchpad |
| **Window Annotate** | `Ctrl+Alt+A` | Toggle live transparent annotation on the active window |
| **History Library** | `Ctrl+Alt+L` | Browse, search, export, or re-pin past canvases |
| **Hide / Show All** | `Ctrl+Alt+H` | Toggle visibility of all overlays, whiteboards, and pins |
| **Quit** | `Ctrl+Alt+Q` | Flush all open canvases and exit cleanly |

---

## 🚀 Quick Start

1. **Whiteboard**: Press **`Ctrl+Alt+N`** to sketch immediately; press `Esc` to move, resize, or zoom.
2. **Capture & Pin**: Press **`Ctrl+Alt+S`** to capture and press `Enter` to pin (or **`Ctrl+Alt+V`** to pin from clipboard); double-click any pin to annotate.
3. **Window Markup**: Press **`Ctrl+Alt+A`** on any window to annotate live; press `Esc` to go click-through.
4. **Canvas History**: Press **`Ctrl+Alt+L`** anytime to recover, search, or export previous work.

---

## ❓ FAQ

**Hotkey not responding?**
Check that the red ✎ icon is running in the system tray. If another app occupies a shortcut (e.g., QQ uses `Ctrl+Alt+A`), open Tray → **"快捷键设置…"** to view conflicts and rebind any key.

**Why do some apps not scroll-follow?**
Scroll tracking relies on Windows **UI Automation**. Apps with virtualized rendering (VS Code, Obsidian, ChatGPT web chat) do not expose scroll offsets to accessibility APIs and automatically fall back to stable window-pinning.

---

## 🙏 Credits & Origin

- **Upstream project**: Built upon **[yunmin311/window-annotator](https://github.com/yunmin311/window-annotator)** — huge thanks to the original author for the Win32 window tracking and UIA multi-region scroll architecture.
- **Inspiration**: Screenshot & pin UX inspired by [Snipaste](https://zh.snipaste.com/); original hand-drawn annotation concept inspired by **letschips**' Obsidian plugin **Crisp Annotations**.
- **Fonts**: Uses built-in Windows fonts (Segoe UI / Ink Free / Segoe Print).

## 📄 License

[MIT](LICENSE) © 2026
