// Window Annotator — 给任意 Windows 窗口贴手绘标注,标注跟着窗口走
// Ctrl+Alt+A: 给当前窗口开/关标注模式   Ctrl+Alt+Q: 退出程序
'use strict';
const { app, BrowserWindow, globalShortcut, ipcMain, screen, Tray, Menu, Notification, nativeImage, shell, desktopCapturer, clipboard, dialog, net } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const win32 = require('./src/win32');
const appPaths = require('./src/app-paths');
const store = require('./src/store');
const settings = require('./src/settings');
const scrollUia = require('./src/scroll-uia');
const regions = require('./src/regions');
const trayPos = require('./src/tray-pos');
const trayMenuWindow = require('./src/tray-menu-window');
const shotGeom = require('./src/shot-geom');
const snipGeom = require('./src/snip-geom');
const boardGeom = require('./src/board-geom');
const drawGeom = require('./src/draw-geom');
const historyQuery = require('./src/history-query');
const { createCanvasStore } = require('./src/canvas-store');
const { createHotkeys, formatAccelerator } = require('./src/hotkeys');
const { createPinManager } = require('./src/pin-manager');
const { createSnipManager } = require('./src/snip-manager');
const { createScreenCapture } = require('./src/screen-capture');
const { createHistoryManager } = require('./src/history-manager');
const updates = require('./src/updates');
const updateFetch = require('./src/update-fetch')(net);
const APP_VERSION = require('./package.json').version;
let annotationsHidden = false;
let updateResult = null;
let updatePromise = null;
let hotkeysWin = null;

// 解析可写数据目录：开发态保持仓库 data/，打包安装态落到 userData/data，便携版优先同目录 data/。
const isPackaged = !!(app && app.isPackaged);
const dataDir = appPaths.resolveDataDir({
  isPackaged,
  appRoot: __dirname,
  userDataDir: isPackaged && typeof app.getPath === 'function' ? app.getPath('userData') : '',
  portableDir: (process.env && process.env.PORTABLE_EXECUTABLE_DIR) || '',
});
if (typeof store.setDefaultDataDir === 'function') store.setDefaultDataDir(dataDir);
if (typeof settings.setDefaultDataDir === 'function') settings.setDefaultDataDir(dataDir);

// 测试模式下自动将分片存储隔离到临时目录，避免既有 E2E 污染仓库 data/canvases/。
const canvasBaseDir = process.env.WA_CANVAS_DIR
  || (process.env.WA_TEST === '1'
    ? path.join(os.tmpdir(), `wa-test-canvases-${process.pid || 'vm'}`)
    : path.join(dataDir, 'canvases'));
const canvasStore = createCanvasStore({ baseDir: canvasBaseDir });

// 跟随页面滚动:走系统无障碍(UIA)读目标窗口真实滚动位置,标注绝对跟踪、不漂移。
// 支持的软件(浏览器/PDF/多数笔记软件)能精确跟随;读不到的就退回"标注钉在窗口上"。
let scrollFollow = settings.get('scrollFollow', true);

// UIA 滚动读取的最小间隔(ms):UIA 遍历无障碍树是重活,~30fps 足够顺(渲染端还有缓动插值抹顺),
// 别每帧都读——这是"运行有点卡"的主要来源。位置对齐(applyBounds)不受此限,仍每帧跟手。
const UIA_MIN_MS = 32;

// 系统通知统一带上我们的 logo(不然开发模式下用的是 electron 默认图标)。配合 app.setAppUserModelId 用。
const NOTIF_ICON = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
function notify(opts) { return new Notification(Object.assign({ icon: NOTIF_ICON }, opts)); }

// key = 目标窗口 hwnd 字符串 -> { win, overlayHwnd, target, storeKey, drawMode, visible, lastBounds }
const overlays = new Map();

function storeKeyOf(info) {
  // 去掉标题开头的未读计数(如 "(3) ")—— 否则计数一跳就被当成切了标签页,标注乱闪
  const title = (info.title || '').replace(/^\(\d+\+?\)\s*/, '');
  return `${info.exe}|${title}`;
}

// 只在真有标注浮层、且跟随开着时才跑 UIA 读取器 —— 平时(没标注 / 刚开机)零 UIA 开销,不拖慢系统。
// 之前开机就拉起读取器、立刻不停扫前台窗口那棵极大的无障碍树,是"启动很卡"的主因。start/stop 都幂等。
function syncReader() {
  if (scrollFollow && !annotationsHidden && overlays.size > 0) scrollUia.start();
  else scrollUia.stop();
}

function getDrawStyle() {
  return settings.get('drawStyle', 'clean') === 'sketch' ? 'sketch' : 'clean';
}

function getEraserMode() {
  return settings.get('eraserMode', 'object') === 'precision' ? 'precision' : 'object';
}

function normalizeUiTheme(v) {
  return v === 'glass' ? 'glass' : 'simple';
}

function getUiTheme() {
  return normalizeUiTheme(settings.get('uiTheme', 'simple'));
}

function setUiTheme(nextTheme) {
  const theme = normalizeUiTheme(nextTheme);
  settings.set('uiTheme', theme);
  broadcastToCanvases('ui-theme-updated', { theme });
  if (snipManager && typeof snipManager.setTheme === 'function') snipManager.setTheme(theme);
  refreshTrayState();
  return theme;
}

function broadcastToCanvases(channel, payload) {
  for (const o of overlays.values()) {
    if (o.win && !o.win.isDestroyed()) {
      try { o.win.webContents.send(channel, payload); } catch { /* 忽略 */ }
    }
  }
  pinManager.broadcast(channel, payload);
}

// 目标窗口标题变了(浏览器多半=切了标签页):换到新标题对应的那套标注,别让旧页的标注赖在新页上。
// 当前这套已由自动存(按旧 key)持久化,这里只需切 key + 载入新 key 的标注 + 让浮层重载。
function checkTitle(o) {
  const info = win32.getWindowInfo(o.target);
  if (!info || !info.exe) return;
  const key = storeKeyOf(info);
  if (key === o.storeKey) return;
  o.storeKey = key;
  o.info = info;
  const loaded = typeof store.load === 'function' ? store.load(key) : [];
  o.win.webContents.send('init', {
    surfaceKind: 'window',
    items: loaded,
    itemAssets: canvasStore.loadItemAssets(loaded),
    drawStyle: getDrawStyle(),
    eraserMode: getEraserMode(),
    uiTheme: getUiTheme(),
    appName: info.exe.replace(/\.exe$/i, ''),
    annotateKey: fmtKey(trayKeys.annotateKey),
  });
  if (historyManager) historyManager.notifyChanged('overlay-tab');
}

function createOverlay(targetHwnd, info) {
  const state = win32.getWindowState(targetHwnd);
  if (!state || !state.rect) return;

  const win = new BrowserWindow({
    x: 0, y: 0, width: 400, height: 300,
    frame: false, transparent: true, resizable: false, movable: false,
    skipTaskbar: true, hasShadow: false, fullscreenable: false,
    type: 'toolbar', show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setMenu(null);

  const o = {
    win,
    overlayHwnd: win.getNativeWindowHandle().readBigInt64LE(0),
    target: targetHwnd,
    storeKey: storeKeyOf(info),
    info,
    drawMode: false,
    visible: false,
    capturing: false,      // 截图进行中:追踪循环这段时间跳过它,别把浮层退出画笔/隐藏,免得工具条回不来
    picking: false,        // 屏幕取色进行中(原生吸管):同理挂起追踪,焦点一走别把浮层判成"离开前台"退出画笔
    lastBounds: null,
    lastPhys: null,
    lastTitleCheck: 0,     // 上次查标题的时间戳(节流用):标题变=多半切了标签页,换对应标注
    lastUiaRead: 0,        // 上次读 UIA 滚动区的时间戳(节流到 ~30fps,见 UIA_MIN_MS)
    regionsKeyed: [],      // 上一帧带 key 的可滚动区 [{key, rect}](物理),跨帧保持同一块区的 key
    keyRef: { n: 0 },      // 给新区发号
    lastRegionsSent: null, // 上次发给浮层的区 payload 签名;变了才重发
    bindState: null,       // 上次发的绑定状态('scroll'/'window');变了才重发
  };
  overlays.set(win32.hkey(targetHwnd), o);
  syncReader(); // 第一个浮层出现,按需拉起读取器
  if (historyManager) historyManager.notifyChanged('overlay-open');

  win.webContents.on('did-finish-load', () => {
    const loaded = typeof store.load === 'function' ? store.load(o.storeKey) : [];
    win.webContents.send('init', {
      surfaceKind: 'window',
      items: loaded,
      itemAssets: canvasStore.loadItemAssets(loaded),
      drawStyle: getDrawStyle(),
      eraserMode: getEraserMode(),
      uiTheme: getUiTheme(),
      appName: info.exe.replace(/\.exe$/i, ''),
      annotateKey: fmtKey(trayKeys.annotateKey),
    });
    applyBounds(o, state.rect);
    if (!annotationsHidden) {
      win.showInactive();
      o.visible = true;
      setDrawMode(o, true);
    }
  });
  win.on('closed', () => {
    overlays.delete(win32.hkey(targetHwnd));
    syncReader();
    if (historyManager) historyManager.notifyChanged('overlay-closed');
  });
  win.loadFile(path.join(__dirname, 'overlay', 'overlay.html'));
}

function applyBounds(o, physRect) {
  const dip = screen.screenToDipRect(o.win, {
    x: physRect.x, y: physRect.y, width: physRect.width, height: physRect.height,
  });
  const b = {
    x: Math.round(dip.x), y: Math.round(dip.y),
    width: Math.max(1, Math.round(dip.width)), height: Math.max(1, Math.round(dip.height)),
  };
  const k = `${b.x},${b.y},${b.width},${b.height}`;
  if (o.lastBounds === k) return;
  o.lastBounds = k;
  o.win.setBounds(b);
}

// 算这一帧目标窗口的所有可滚动区,交给浮层。每块:{ key, rect:{x,y,w,h}(浮层本地 DIP), off(内容已上移 DIP) }。
// key 由跨帧矩形匹配保持稳定(给浮层做每块缓动用);读不到返回 []。绝对量、自我校正、不漂移。
function computeRegions(o, physRect) {
  const raw = scrollUia.getRegions(o.target);
  if (!raw || !raw.length) { o.regionsKeyed = []; return []; }
  const keyed = regions.matchRegions(o.regionsKeyed, raw, o.keyRef);
  o.regionsKeyed = keyed.map((k) => ({ key: k.key, rect: { x: k.x, y: k.y, w: k.w, h: k.h } }));
  const db = o.win.getBounds();
  const scale = db.height > 0 ? physRect.height / db.height : 1; // = DPR
  return keyed.map((k) => {
    const rect = regions.toLocalDip({ x: k.x, y: k.y, w: k.w, h: k.h }, physRect, scale);
    return { key: k.key, rect, off: regions.offsetDip(k.percent, k.viewsize, rect.h) };
  });
}

function setDrawMode(o, on) {
  if (o.drawMode === on) return;
  o.drawMode = on;
  o.lastRegionsSent = null; o.bindState = null; // 每次切换重设:下次查看重发区+状态牌
  if (on) {
    o.win.setIgnoreMouseEvents(false);
    o.win.focus();
  } else {
    o.win.setIgnoreMouseEvents(true, { forward: true });
    win32.setForegroundWindow(o.target); // 把焦点还给目标窗口
  }
  o.win.webContents.send('mode', on ? 'draw' : 'view');
}

// 判断指定系统窗口句柄是否属于本应用自建的辅助窗口（托盘菜单、快捷键设置窗、历史画布库、区域截图选区窗），避免误套窗口标注浮层。
function isOwnUtilityWindow(hwnd) {
  if (snipManager && snipManager.isOwnWindow(hwnd)) return true;
  if (historyManager && historyManager.isOwnWindow(hwnd)) return true;
  const ownWins = [menuWin, hotkeysWin];
  for (const w of ownWins) {
    if (!w || w.isDestroyed()) continue;
    try {
      const h = w.getNativeWindowHandle().readBigInt64LE(0);
      if (win32.same(h, hwnd)) return true;
    } catch { /* 忽略 */ }
  }
  return false;
}

// 快捷键:前台是已贴标注的窗口 -> 切换标注模式;是白板/贴图 -> 切换其涂鸦/查看态;是新外部窗口 -> 贴上并进入标注模式
function toggleAnnotate() {
  // 区域截图选区活跃期间直接忽略，不打断选区也不篡改全局显隐状态
  if (snipManager && snipManager.isActive()) return;
  const wasHidden = annotationsHidden;
  if (wasHidden) {
    annotationsHidden = false;
    pinManager.setGlobalHidden(false);
    syncReader();
    refreshTrayState();
  }
  const fg = win32.getForegroundWindow();
  for (const o of overlays.values()) {
    if (win32.same(o.overlayHwnd, fg)) { setDrawMode(o, false); return; }
  }
  // 守卫：前台是独立悬浮白板或图片贴图时直接切换其涂鸦/查看态，绝不再套透明浮层
  const board = pinManager.findByHwnd(fg, win32.same);
  if (board) { pinManager.toggleMode(board); return; }
  // 守卫：前台是托盘菜单、快捷键设置窗或截图选区窗时直接忽略
  if (isOwnUtilityWindow(fg)) return;

  const key = win32.hkey(fg);
  const existing = overlays.get(key);
  if (existing) {
    if (wasHidden) { tick(); setDrawMode(existing, true); existing.win.focus(); }
    else setDrawMode(existing, !existing.drawMode);
    return;
  }

  const info = win32.getWindowInfo(fg);
  if (!info || !info.exe || info.exe.toLowerCase() === 'explorer.exe' && !info.title) return;
  createOverlay(fg, info);
}

// 隐藏不退出程序、不丢标注;恢复时同步恢复目标窗口浮层与所有桌面悬浮白板/贴图。
function toggleVisibility() {
  if (snipManager && snipManager.isActive()) snipManager.cancel();
  annotationsHidden = !annotationsHidden;
  if (annotationsHidden) {
    const fg = win32.getForegroundWindow();
    for (const o of overlays.values()) {
      if (win32.same(fg, o.overlayHwnd)) win32.setForegroundWindow(o.target);
      o.win.setIgnoreMouseEvents(true, { forward: true });
      o.win.hide(); o.visible = false;
    }
  } else {
    tick();
  }
  pinManager.setGlobalHidden(annotationsHidden);
  syncReader();
  refreshTrayState();
}

// 追踪循环:跟随移动/缩放,目标最小化或失去前台就藏起来;查看模式下按 UIA 真实滚动平移标注
// 返回这一帧是否"有动静"(位置变了 / 滚动了),用来驱动自适应节奏
function tick() {
  if (annotationsHidden || !overlays.size) return false;
  const fg = win32.getForegroundWindow();
  let busy = false;
  for (const [key, o] of overlays) {
    if (o.capturing || o.picking) continue; // 正在截图/取色:这段时间别动它(别退出画笔/别隐藏),完事自然复原
    const state = win32.getWindowState(o.target);
    if (!state) { // 目标窗口关闭
      o.win.destroy();
      overlays.delete(key);
      syncReader(); // 没浮层了就停读取器,回到零开销
      continue;
    }
    const active = win32.same(fg, o.target) || win32.same(fg, o.overlayHwnd);
    const shouldShow = !state.minimized && !state.cloaked && state.rect && active;
    if (shouldShow) {
      // 物理矩形没变就整帧跳过 DPI 换算/setBounds,只有真移动了才对齐,拖动时才顶格出力
      const r = state.rect;
      const pk = `${r.x},${r.y},${r.width},${r.height}`;
      if (pk !== o.lastPhys) { o.lastPhys = pk; applyBounds(o, r); busy = true; }
      if (!o.visible) {
        o.win.showInactive(); o.visible = true; busy = true;
        o.win.setIgnoreMouseEvents(!o.drawMode, o.drawMode ? undefined : { forward: true });
        if (o.drawMode) o.win.focus();
      }
      // 标题变了(多半切了标签页)就换这个窗口对应的那套标注(节流,别每帧查)
      if (Date.now() - o.lastTitleCheck > 400) { o.lastTitleCheck = Date.now(); checkTitle(o); }
      // 查看模式且目标在前台:算出所有可滚动区发给浮层(变了才发),并更新绑定状态牌。
      // computeRegions 走 UIA 遍历无障碍树,是这循环里最重的活;位置对齐可以 60fps,但 UIA 没必要那么勤——
      // 节流到 ~30fps 读一次,渲染端 easeRegions 每帧 0.35 缓动插值,视觉照样顺,却省掉一半 UIA 开销(卡的主因)。
      if (!o.drawMode && win32.same(fg, o.target)) {
        if (scrollFollow) {
          if (Date.now() - (o.lastUiaRead || 0) >= UIA_MIN_MS) {
            o.lastUiaRead = Date.now();
            const payload = computeRegions(o, state.rect);
            const bs = payload.length ? 'scroll' : 'window';
            if (o.bindState !== bs) { o.bindState = bs; o.win.webContents.send('bind-state', bs); }
            const sig = JSON.stringify(payload);
            if (sig !== o.lastRegionsSent) { o.lastRegionsSent = sig; o.win.webContents.send('regions', payload); busy = true; }
          }
        } else if (o.bindState !== null) {
          o.bindState = null; o.lastRegionsSent = '[]'; o.win.webContents.send('regions', []); // 关跟随:清区+状态
        }
      }
    } else {
      if (o.drawMode && !win32.same(fg, o.overlayHwnd)) setDrawMode(o, false);
      if (o.visible) { o.win.hide(); o.visible = false; o.lastPhys = null; o.lastRegionsSent = null; busy = true; }
    }
  }
  return busy;
}

// 自适应节奏:有动静时 16ms(60fps)高频跟手,静止后回落 24ms 省电,完全没标注时 120ms 极懒待命。
// 高频档从 8ms(125fps)提到 16ms:窗口跟随视觉上 60fps 已足够跟手,却省掉近一半的每帧 FFI/循环开销。
let trackTimer = null;
let calmFrames = 0;
function trackLoop() {
  const busy = tick();
  calmFrames = busy ? 0 : Math.min(calmFrames + 1, 9999);
  let delay;
  if (annotationsHidden || !overlays.size) delay = 120;
  else if (calmFrames < 24) delay = 16;  // 刚有动静的一小段时间保持 60fps,拖动/滚动跟得紧
  else delay = 24;                        // 静止:一秒 ~40 次,足够第一时间发现窗口又动了
  trackTimer = setTimeout(trackLoop, delay);
}

function overlayOf(sender) {
  for (const o of overlays.values()) if (o.win.webContents === sender) return o;
  return null;
}

ipcMain.on('annotations-changed', (e, items) => {
  const o = overlayOf(e.sender);
  if (o) {
    const clean = canvasStore.filterPersistable(items);
    if (typeof store.save === 'function') store.save(o.storeKey, clean);
    canvasStore.syncWindowMeta(o.storeKey, clean);
    historyManager.notifyChanged('window-annotations');
    return;
  }
  const b = pinManager.findBySender(e.sender);
  if (b) {
    pinManager.saveItems(b, items);
    historyManager.notifyChanged('board-annotations');
  }
});
ipcMain.on('draw-style-changed', (_e, payload) => {
  const style = payload && payload.style === 'sketch' ? 'sketch' : 'clean';
  settings.set('drawStyle', style);
  broadcastToCanvases('draw-style-updated', { style });
});
ipcMain.on('eraser-mode-changed', (_e, payload) => {
  const mode = payload && payload.mode === 'precision' ? 'precision' : 'object';
  settings.set('eraserMode', mode);
  broadcastToCanvases('eraser-mode-updated', { mode });
});
ipcMain.on('canvas-paste-request', (e, payload) => {
  const requestId = payload && payload.requestId;
  if (!e.sender || e.sender.isDestroyed()) return;
  const o = overlayOf(e.sender);
  const b = o ? null : pinManager.findBySender(e.sender);
  const hostWin = (o && o.win) || (b && b.win) || null;
  let dpr = 1;
  try {
    if (hostWin && !hostWin.isDestroyed()) {
      const disp = screen.getDisplayMatching(hostWin.getBounds());
      if (disp && disp.scaleFactor > 0) dpr = disp.scaleFactor;
    }
  } catch { /* 保持 1 */ }

  try {
    const img = clipboard && typeof clipboard.readImage === 'function' ? clipboard.readImage() : null;
    if (img && typeof img.isEmpty === 'function' && !img.isEmpty()) {
      const sz = img.getSize();
      const pngBuf = img.toPNG();
      if (sz && sz.width > 0 && sz.height > 0 && pngBuf && pngBuf.length > 0) {
        const assetFile = canvasStore.saveItemAsset(pngBuf);
        if (assetFile) {
          e.sender.send('canvas-paste-result', {
            requestId,
            kind: 'image',
            assetFile,
            dataURL: 'data:image/png;base64,' + pngBuf.toString('base64'),
            natW: sz.width,
            natH: sz.height,
            logicalW: Math.max(16, Math.round(sz.width / dpr)),
            logicalH: Math.max(16, Math.round(sz.height / dpr)),
          });
          return;
        }
      }
    }
  } catch { /* 图片读取失败回退到文本检查 */ }

  try {
    const rawText = clipboard && typeof clipboard.readText === 'function' ? String(clipboard.readText() || '') : '';
    const trimmed = rawText.replace(/\r\n/g, '\n').trim();
    if (trimmed) {
      const text = trimmed.length > 2000 ? (trimmed.slice(0, 2000) + '…') : trimmed;
      e.sender.send('canvas-paste-result', { requestId, kind: 'text', text });
      return;
    }
  } catch { /* 忽略 */ }

  e.sender.send('canvas-paste-result', { requestId, kind: 'empty' });
});
ipcMain.on('exit-draw', (e) => {
  const o = overlayOf(e.sender);
  if (o) { setDrawMode(o, false); return; }
  const b = pinManager.findBySender(e.sender);
  if (b) pinManager.setMode(b, 'view');
});
ipcMain.on('enter-draw', (e) => {
  const o = overlayOf(e.sender);
  if (o) { setDrawMode(o, true); return; }
  const b = pinManager.findBySender(e.sender);
  if (b) pinManager.setMode(b, 'draw');
});
ipcMain.on('set-ignore', (e, ignore) => {
  const o = overlayOf(e.sender);
  if (o && !o.drawMode) o.win.setIgnoreMouseEvents(ignore, ignore ? { forward: true } : undefined);
});
// 屏幕取色开始/结束:挂起/恢复对该浮层的追踪(见 tick 里的 picking 守卫)
ipcMain.on('eyedropper-active', (e, active) => {
  const o = overlayOf(e.sender);
  if (o) o.picking = !!active;
});

// 独立白板专用 IPC 路由
ipcMain.on('board-drag-start', (e, payload) => {
  const b = pinManager.findBySender(e.sender);
  if (b) pinManager.startDrag(b, payload);
});
ipcMain.on('board-drag-move', (e) => {
  const b = pinManager.findBySender(e.sender);
  if (b) pinManager.moveDrag(b);
});
ipcMain.on('board-drag-end', (e) => {
  const b = pinManager.findBySender(e.sender);
  if (b) pinManager.endDrag(b);
});
ipcMain.on('board-wheel-zoom', (e, payload) => {
  const b = pinManager.findBySender(e.sender);
  if (b) pinManager.wheelZoom(b, payload);
});
ipcMain.on('board-wheel-opacity', (e, payload) => {
  const b = pinManager.findBySender(e.sender);
  if (b) pinManager.wheelOpacity(b, payload);
});
ipcMain.on('board-context-menu', (e) => {
  const b = pinManager.findBySender(e.sender);
  if (b) pinManager.showContextMenu(b);
});
ipcMain.on('board-export', (e, payload) => {
  const b = pinManager.findBySender(e.sender);
  if (b) void pinManager.handleExport(b, payload);
});
ipcMain.on('board-thumb', (e, payload) => {
  const b = pinManager.findBySender(e.sender);
  if (b && payload && payload.dataURL) {
    pinManager.saveThumb(b, payload.dataURL);
    historyManager.notifyChanged('board-thumb');
  }
});
ipcMain.on('board-close-request', (e) => {
  const b = pinManager.findBySender(e.sender);
  if (b) {
    void pinManager.closeOrArchiveBoard(b.id).then(() => {
      historyManager.scheduleRetention(500);
    });
  }
});
ipcMain.on('board-flushed', (_e, payload) => {
  pinManager.resolveFlush(payload);
});

// 区域截图选区器专用 IPC 路由（统一使用 ipcMain.on）
ipcMain.on('snip-ready', (e, payload) => { snipManager.handleReady(e.sender, payload); });
ipcMain.on('snip-hover-display', (e, payload) => { snipManager.handleHoverDisplay(e.sender, payload); });
ipcMain.on('snip-lock-display', (e, payload) => { snipManager.handleLockDisplay(e.sender, payload); });
ipcMain.on('snip-unlock-display', (e, payload) => { snipManager.handleUnlockDisplay(e.sender, payload); });
ipcMain.on('snip-copy-color', (_e, payload) => { snipManager.handleCopyColor(payload); });
ipcMain.on('snip-action', (_e, payload) => { snipManager.handleAction(payload); });
ipcMain.on('snip-cancel', () => { snipManager.cancel(); });

// 快捷键配置窗口 IPC 路由
ipcMain.on('hotkeys:get', (e) => {
  if (!e.sender.isDestroyed()) e.sender.send('hotkeys:state', { items: hotkeys.getState() });
});
ipcMain.on('hotkeys:pause', () => hotkeys.pause());
ipcMain.on('hotkeys:resume', () => hotkeys.resume());
ipcMain.on('hotkeys:set', (e, payload) => {
  const res = hotkeys.setHotkey(payload && payload.id, payload ? payload.accelerator : '');
  if (!e.sender.isDestroyed()) e.sender.send('hotkeys:set-result', res);
});
ipcMain.on('hotkeys:reset', (e) => {
  const res = hotkeys.resetAll();
  if (!e.sender.isDestroyed()) e.sender.send('hotkeys:set-result', res);
});

// 历史画布库专用 IPC 路由（全部使用 ipcMain.on，保证 vm 沙箱与规范一致）
ipcMain.on('history:get-state', (e, payload) => {
  if (!e.sender || e.sender.isDestroyed()) return;
  const state = historyManager.getState();
  e.sender.send('history:state', Object.assign({ requestId: payload && payload.requestId }, state));
});
ipcMain.on('history:open', async (e, payload) => {
  const res = await historyManager.openCanvas(payload && payload.id);
  if (e.sender && !e.sender.isDestroyed()) {
    e.sender.send('history:action-result', Object.assign({ requestId: payload && payload.requestId }, res));
  }
});
ipcMain.on('history:window-to-board', (e, payload) => {
  const res = historyManager.convertWindowToBoard(payload && payload.id);
  if (e.sender && !e.sender.isDestroyed()) {
    e.sender.send('history:action-result', Object.assign({ requestId: payload && payload.requestId }, res));
  }
});
ipcMain.on('history:rename', (e, payload) => {
  const res = historyManager.renameCanvas(payload && payload.id, payload ? payload.title : '');
  if (e.sender && !e.sender.isDestroyed()) {
    e.sender.send('history:action-result', Object.assign({ requestId: payload && payload.requestId }, res));
  }
});
ipcMain.on('history:delete', (e, payload) => {
  const res = historyManager.deleteCanvas(payload && payload.id);
  if (e.sender && !e.sender.isDestroyed()) {
    e.sender.send('history:action-result', Object.assign({ requestId: payload && payload.requestId }, res));
  }
});
ipcMain.on('history:clear-archived', (e, payload) => {
  const res = historyManager.clearArchived();
  if (e.sender && !e.sender.isDestroyed()) {
    e.sender.send('history:action-result', Object.assign({ requestId: payload && payload.requestId }, res));
  }
});
ipcMain.on('history:archive-all-desktop', async (e, payload) => {
  const res = await historyManager.archiveAllDesktop();
  if (e.sender && !e.sender.isDestroyed()) {
    e.sender.send('history:action-result', Object.assign({ requestId: payload && payload.requestId }, res));
  }
});
ipcMain.on('history:set-retention', (e, payload) => {
  const res = historyManager.setRetention(payload && payload.retention, { applyNow: !!(payload && payload.applyNow) });
  if (e.sender && !e.sender.isDestroyed()) {
    e.sender.send('history:action-result', Object.assign({ requestId: payload && payload.requestId }, res));
  }
});
ipcMain.on('history:load-render-data', (e, payload) => {
  const res = historyManager.loadRenderData(payload && payload.id);
  if (e.sender && !e.sender.isDestroyed()) {
    e.sender.send('history:render-data', Object.assign({ requestId: payload && payload.requestId }, res));
  }
});
ipcMain.on('history:save-thumb', (_e, payload) => {
  if (payload && payload.id && payload.dataURL) {
    historyManager.saveThumbFromRenderer(payload.id, payload.dataURL);
  }
});
ipcMain.on('history:export-direct', (e, payload) => {
  const res = historyManager.exportDirect(payload && payload.id, payload && payload.mode);
  if (e.sender && !e.sender.isDestroyed()) {
    e.sender.send('history:action-result', Object.assign({ requestId: payload && payload.requestId }, res));
  }
});
ipcMain.on('history:export-result', (e, payload) => {
  const res = historyManager.exportDataUrl(payload || {});
  if (e.sender && !e.sender.isDestroyed()) {
    e.sender.send('history:action-result', Object.assign({ requestId: payload && payload.requestId }, res));
  }
});

// 截图:把目标窗口那块屏幕整张抓下来。抓的是"屏幕合成后的像素",所以窗口内容 + 我们置顶的标注浮层
// 天然叠在一起 = 所见即所得。浮层已先自行隐藏工具条/描边/提示牌(body.shooting)并重绘上屏,才发来这条。
// 复制到剪贴板(主用途)+ 存一张 PNG 到 图片\Window Annotator(以防丢);裁剪几何走 shot-geom(已单测)。
// 截图保存位置:用户在托盘菜单里设过就用自定义目录,否则默认「图片\Window Annotator」。
// 存一个绝对路径在设置里(将来和大项目对接时,大项目那头也读同一个目录)。
function shotsDir() {
  const custom = settings.get('shotsDir', '');
  return (custom && String(custom).trim()) ? custom : path.join(app.getPath('pictures'), 'Window Annotator');
}
// Windows 横幅超时后仍可能留在通知中心；保留对象直到点击/明确移除。
// 限制历史条数，并同步移除最老的系统通知，避免留下点不动的旧通知。
const shotNotifications = new Set();
function showShotNotice(title, body, dir) {
  const n = notify({ title, body });
  shotNotifications.add(n);
  const release = () => shotNotifications.delete(n);
  n.once('failed', (_event, error) => { release(); console.warn('截图通知失败:', error); });
  n.on('close', (_event, reason) => {
    if (reason === 'userCanceled' || reason === 'applicationHidden') release();
  });
  n.once('click', () => {
    if (dir) void openShotsFolder(dir);
    release();
  });
  while (shotNotifications.size > 100) {
    const oldest = shotNotifications.values().next().value;
    try { oldest.close(); } catch { /* 系统可能已移除它 */ }
    shotNotifications.delete(oldest);
  }
  try { n.show(); } catch (error) { release(); throw error; }
}
async function openShotsFolder(dir = shotsDir()) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const error = await shell.openPath(dir);
    if (error) throw new Error(error);
  } catch (error) {
    console.warn('无法打开截图文件夹:', dir, error);
    try { showShotNotice('无法打开截图文件夹', `${dir}\n${error.message || error}`); } catch { /* 通知禁用 */ }
  }
}
function notifySavedShot(file, region = false) {
  const dir = path.dirname(file);
  try {
    showShotNotice(region ? '📷 已截图(框选区域)· 已复制到剪贴板' : '📷 已截图 · 已复制到剪贴板',
      `已保存到：${dir}\n点击打开此截图所在的文件夹`, dir);
  } catch { /* 通知被系统关闭时，截图结果仍回传浮层 */ }
}
// 弹系统选文件夹对话框,选定后写进设置。托盘菜单和原生兜底菜单共用。
async function pickShotsDir() {
  const cur = shotsDir();
  let dflt;
  try { dflt = fs.existsSync(cur) ? cur : app.getPath('pictures'); } catch { dflt = app.getPath('pictures'); }
  const res = await dialog.showOpenDialog({
    title: '选择截图保存位置',
    defaultPath: dflt,
    buttonLabel: '就存这里',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths || !res.filePaths[0]) return;
  settings.set('shotsDir', res.filePaths[0]);
  refreshTrayState();
  try { showShotNotice('✅ 截图保存位置已更新', res.filePaths[0] + '\n点击打开文件夹', res.filePaths[0]); } catch { /* 通知被关也没关系 */ }
}
// 抓浮层本地 DIP 区域 region={x,y,w,h} 那块的屏幕像素(合成后,含已画标注=所见即所得)。
// 整窗截图 / 框选区域截图 / 放大镜 共用同一套双引擎抓屏(Windows 正式态优先原生 GDI，失败回退 desktopCapturer)。
async function captureRegion(o, region, thumbScale) {
  const b = o.win.getBounds();
  const disp = screen.getDisplayMatching(b);
  const screenRect = { x: b.x + region.x, y: b.y + region.y, width: region.w, height: region.h };
  return screenCapture.captureRegionRect(disp, screenRect, thumbScale);
}
// 复制到剪贴板 + 存一张带时间戳的 PNG,返回文件路径。整窗截图 / 框选区域截图共用。
function saveShotImage(shot) {
  clipboard.writeImage(shot);
  const dir = shotsDir();
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const file = path.join(dir,
    `WA_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.png`);
  fs.writeFileSync(file, shot.toPNG());
  return file;
}
async function captureWindow(o) {
  const b = o.win.getBounds();                       // 浮层正贴着目标窗口 -> 整块就是截图范围(DIP)
  const shot = await captureRegion(o, { x: 0, y: 0, w: b.width, h: b.height });
  return saveShotImage(shot);
}
ipcMain.on('capture-window', async (e) => {
  const o = overlayOf(e.sender);
  if (!o) {
    const b = pinManager.findBySender(e.sender);
    if (b) { void pinManager.handleExport(b, { mode: 'copy-and-save', fallback: true }); return; }
    // 即便没找到对应浮层也要回话,否则渲染端的 .shooting 撤不掉、工具条回不来(渲染端另有兜底超时双保险)
    if (!e.sender.isDestroyed()) e.sender.send('capture-result', { ok: false, error: '找不到浮层' });
    return;
  }
  o.capturing = true;   // 抓图这段时间让追踪循环别碰这个浮层(别因前台抖动退出画笔模式/隐藏它)
  try {
    const file = await captureWindow(o);
    if (!e.sender.isDestroyed()) e.sender.send('capture-result', { ok: true, file });
    notifySavedShot(file);
  } catch (err) {
    if (!e.sender.isDestroyed()) e.sender.send('capture-result', { ok: false, error: String((err && err.message) || err) });
  } finally {
    o.capturing = false;
  }
});

// 框选区域截图:抓框选那块(sf 高清,含标注),复制剪贴板 + 存 PNG(和整窗截图同款落地,共用 capture-result)
// 兼容白板：渲染层统一发逻辑坐标，白板在此乘以 zoom 转屏幕 DIP 后抓屏。
ipcMain.on('capture-region', async (e, region) => {
  const o = overlayOf(e.sender);
  const b = o ? null : pinManager.findBySender(e.sender);
  if (!o && !b) { if (!e.sender.isDestroyed()) e.sender.send('capture-result', { ok: false, error: '找不到浮层' }); return; }
  if (o) o.capturing = true;
  try {
    const host = o || { win: b.win };
    const z = b ? b.zoom : 1;
    const screenRegion = z === 1
      ? region
      : { x: region.x * z, y: region.y * z, w: region.w * z, h: region.h * z };
    const shot = await captureRegion(host, screenRegion);   // 默认 sf 高清(要存盘)
    const file = saveShotImage(shot);
    if (!e.sender.isDestroyed()) e.sender.send('capture-result', { ok: true, file });
    notifySavedShot(file, true);
  } catch (err) {
    if (!e.sender.isDestroyed()) e.sender.send('capture-result', { ok: false, error: String((err && err.message) || err) });
  } finally {
    if (o) o.capturing = false;
  }
});

// 放大镜:抓框选那块的快照,放大 2x,回给渲染端做成一枚可拖的镜片(静态=那一刻的样子,用户已认可)
// 兼容白板：白板乘以 zoom 抓屏，同时原样回传逻辑 region 供渲染层放置镜片。
ipcMain.on('capture-loupe', async (e, region) => {
  const o = overlayOf(e.sender);
  const b = o ? null : pinManager.findBySender(e.sender);
  if (!o && !b) { if (!e.sender.isDestroyed()) e.sender.send('loupe-result', { ok: false, error: '找不到浮层' }); return; }
  if (o) o.capturing = true;
  try {
    const host = o || { win: b.win };
    const z = b ? b.zoom : 1;
    const screenRegion = z === 1
      ? region
      : { x: region.x * z, y: region.y * z, w: region.w * z, h: region.h * z };
    // 不在主进程放大(resize + 大图 toDataURL 慢,会超时→"没有响应");抓原区域直接回传,放大交给渲染端 CSS。
    // 抓屏用 1× 逻辑分辨率(放大镜够用、快很多)。
    const img = await captureRegion(host, screenRegion, 1);
    if (!e.sender.isDestroyed()) e.sender.send('loupe-result', { ok: true, region, dataURL: img.toDataURL() });
  } catch (err) {
    if (!e.sender.isDestroyed()) e.sender.send('loupe-result', { ok: false, error: String((err && err.message) || err) });
  } finally {
    if (o) o.capturing = false;
  }
});

// 开机自启:交给系统的登录项(注册表 Run 键),自己不用记状态。
// 开发态需传 [项目目录]；打包安装版传空参数 []；便携单文件版指向 PORTABLE_EXECUTABLE_FILE 防指向临时解压目录。
function loginItemOptions() {
  return appPaths.resolveLoginItemOptions({
    isPackaged,
    appRoot: __dirname,
    execPath: process.execPath,
    portableExecFile: (process.env && process.env.PORTABLE_EXECUTABLE_FILE) || '',
  });
}
function isAutoStart() {
  try { return app.getLoginItemSettings(loginItemOptions()).openAtLogin; } catch { return false; }
}
function setAutoStart(on) {
  const opts = loginItemOptions();
  app.setLoginItemSettings({ openAtLogin: on, path: opts.path, args: opts.args });
}

let tray = null;
let trayKeys = { annotateKey: null, newBoardKey: null, regionShotKey: null, pastePinKey: null, historyKey: null, quitKey: null, visibilityKey: null };
let menuWin = null;        // 自绘的托盘右键菜单(透明置顶小窗,深色玻璃,自适应内容)
let menuBlurGuard = null;  // 托盘点击会切系统焦点:保护刚打开的菜单,别被同一次点击触发的 blur 关掉
let menuPresenter = null;  // 启动时缓存菜单尺寸;点击时直接显示,不再等 renderer IPC 往返
let menuStateSignature = null; // renderer 已收到的状态;变更时等新帧就绪再显示,避免闪出旧内容
let menuSurface = null;    // 原生透明窗只预热一次;开关菜单仅切透明度,避免 Windows 合成器重建闪帧

const fmtKey = (k) => (k ? formatAccelerator(k) : '—');

// 独立悬浮白板与图片贴图管理器（工厂注入，不在顶层触碰 OS/DOM）
const pinManager = createPinManager({
  BrowserWindow,
  Menu,
  screen,
  clipboard,
  nativeImage,
  canvasStore,
  boardGeom,
  overlayHtmlPath: path.join(__dirname, 'overlay', 'overlay.html'),
  shotsDir,
  notify,
  openShotsFolder,
  onStateChanged: () => {
    refreshTrayState();
    if (historyManager) historyManager.notifyChanged('pin-state');
  },
  onResumeVisibility: () => {
    if (!annotationsHidden) return;
    annotationsHidden = false;
    pinManager.setGlobalHidden(false);
    tick();
    syncReader();
    refreshTrayState();
  },
  isGlobalHidden: () => annotationsHidden,
  getDrawStyle,
  getEraserMode,
  getUiTheme,
});

// 双引擎屏幕抓取器：Windows 正式运行态优先走原生 Win32 GDI BitBlt 彻底规避 DXGI Duplication failed；
// 测试态（WA_TEST=1）保持 desktopCapturer 优先以兼容既有单测/E2E 确定性画面注入，任一引擎异常均自动回退。
const isTestEnv = !!(process && process.env && process.env.WA_TEST === '1');
const screenCapture = createScreenCapture({
  win32,
  desktopCapturer,
  nativeImage,
  screen,
  shotGeom,
  preferGdi: !!(process && process.platform === 'win32' && !isTestEnv),
});

// 收集区域截图窗口吸附过滤句柄：排除预热常驻托盘菜单窗与窗口标注浮层，放行可见非穿透白板/贴图
function getWindowFilterHwnds() {
  const excludeHwnds = [];
  if (menuWin && !menuWin.isDestroyed()) {
    try { excludeHwnds.push(menuWin.getNativeWindowHandle().readBigInt64LE(0)); } catch { /* 忽略 */ }
  }
  for (const o of overlays.values()) {
    if (o && o.overlayHwnd !== null && o.overlayHwnd !== undefined) excludeHwnds.push(o.overlayHwnd);
  }
  return {
    excludeHwnds,
    includeHwnds: pinManager.getVisibleNonClickThroughHwnds(),
  };
}

// 多屏定格区域截图管理器（工厂注入，无顶层 OS/Electron 依赖）
const snipManager = createSnipManager({
  BrowserWindow,
  screen,
  desktopCapturer,
  screenCapture,
  clipboard,
  win32,
  shotGeom,
  snipGeom,
  pinManager,
  snipHtmlPath: path.join(__dirname, 'snip', 'snip.html'),
  saveShotImage,
  notifySavedShot,
  notify,
  getWindowFilterHwnds,
  getUiTheme,
});

// 收集枚举桌面顶层窗时需排除的本应用自建窗句柄（不按 pid 一刀切，确保同进程 E2E 测试窗可被探测）
function getOwnExcludeHwnds() {
  const out = [];
  const pushWin = (w) => {
    if (!w || w.isDestroyed()) return;
    try { out.push(w.getNativeWindowHandle().readBigInt64LE(0)); } catch { /* 忽略 */ }
  };
  pushWin(menuWin);
  pushWin(hotkeysWin);
  for (const o of overlays.values()) {
    if (o && o.overlayHwnd !== null && o.overlayHwnd !== undefined) out.push(o.overlayHwnd);
  }
  for (const b of pinManager.boards.values()) {
    if (b && b.hwnd !== null && b.hwnd !== undefined) out.push(b.hwnd);
  }
  return out;
}

// 历史画布库主进程管理器（构造期零副作用，兼容 unit-shot-notifications vm 沙箱）
const historyManager = createHistoryManager({
  BrowserWindow,
  screen,
  clipboard,
  nativeImage,
  canvasStore,
  store,
  settings,
  pinManager,
  overlays,
  win32,
  historyQuery,
  drawGeom,
  boardGeom,
  historyHtmlPath: path.join(__dirname, 'history', 'history.html'),
  shotsDir,
  showShotNotice,
  onResumeVisibility: () => {
    if (!annotationsHidden) return;
    annotationsHidden = false;
    pinManager.setGlobalHidden(false);
    tick();
    syncReader();
    refreshTrayState();
  },
  isGlobalHidden: () => annotationsHidden,
  createOverlay,
  setDrawMode,
  tick,
  syncReader,
  getOwnExcludeHwnds,
  getHotkeyHints: () => ({
    regionShot: fmtKey(trayKeys.regionShotKey),
    pastePin: fmtKey(trayKeys.pastePinKey),
    newBoard: fmtKey(trayKeys.newBoardKey),
    annotate: fmtKey(trayKeys.annotateKey),
    history: fmtKey(trayKeys.historyKey),
  }),
  onChangedExternal: () => refreshTrayState(),
});

function syncHotkeyBindings() {
  trayKeys = {
    annotateKey: hotkeys.getActiveKey('annotate'),
    newBoardKey: hotkeys.getActiveKey('newBoard'),
    regionShotKey: hotkeys.getActiveKey('regionShot'),
    pastePinKey: hotkeys.getActiveKey('pastePin'),
    historyKey: hotkeys.getActiveKey('history'),
    quitKey: hotkeys.getActiveKey('quit'),
    visibilityKey: hotkeys.getActiveKey('visibility'),
  };
  if (tray) {
    tray.setToolTip(`Window Annotator — 双击打开历史 · 截图:${fmtKey(trayKeys.regionShotKey)} · 贴图:${fmtKey(trayKeys.pastePinKey)} · 白板:${fmtKey(trayKeys.newBoardKey)} · 历史:${fmtKey(trayKeys.historyKey)}`);
  }
  const annotateDisplay = fmtKey(trayKeys.annotateKey);
  for (const o of overlays.values()) {
    if (o.win && !o.win.isDestroyed()) {
      o.win.webContents.send('hotkey-updated', { annotateKey: annotateDisplay });
    }
  }
  refreshTrayState();
}

// 可配置全局快捷键管理器
const hotkeys = createHotkeys({
  settings,
  globalShortcut,
  actions: {
    annotate: toggleAnnotate,
    newBoard: () => { if (snipManager.isActive()) snipManager.cancel(); pinManager.createBoard(); },
    regionShot: () => { void snipManager.start(); },
    pastePin: () => { if (snipManager.isActive()) snipManager.cancel(); pinManager.pasteFromClipboard(); },
    history: () => { if (snipManager.isActive()) snipManager.cancel(); historyManager.openWindow(); },
    visibility: toggleVisibility,
    quit: () => app.quit(),
  },
  onChanged: syncHotkeyBindings,
});

// 打开快捷键配置窗口（单实例聚焦；失焦或关闭时自动兜底恢复热键监听）
function openHotkeysWindow() {
  if (hotkeysWin && !hotkeysWin.isDestroyed()) {
    hotkeysWin.show();
    hotkeysWin.focus();
    return hotkeysWin;
  }
  const w = new BrowserWindow({
    width: 460,
    height: 520,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: '快捷键设置 - Window Annotator',
    autoHideMenuBar: true,
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  w.setMenu(null);
  w.on('blur', () => hotkeys.resume());
  w.on('closed', () => {
    hotkeysWin = null;
    hotkeys.resume();
  });
  w.once('ready-to-show', () => { if (!w.isDestroyed()) { w.show(); w.focus(); } });
  w.loadFile(path.join(__dirname, 'settings', 'hotkeys.html'));
  hotkeysWin = w;
  return w;
}

// 原生菜单只作兜底(自绘菜单没就绪时用);平时走 showTrayMenu 的自绘版
function buildTrayMenu() {
  const { annotateKey, newBoardKey, regionShotKey, pastePinKey, historyKey, quitKey, visibilityKey } = trayKeys;
  const ctCount = pinManager.getClickThroughCount();
  const activeBoardCount = pinManager.getActiveBoardCount();
  const tpl = [
    { label: '区域截图', accelerator: regionShotKey || undefined, click: () => { setTimeout(() => { void snipManager.start(); }, 100); } },
    { label: '剪贴板贴图', accelerator: pastePinKey || undefined, click: () => { if (snipManager.isActive()) snipManager.cancel(); pinManager.pasteFromClipboard(); } },
    { label: '新建悬浮白板', accelerator: newBoardKey || undefined, click: () => { if (snipManager.isActive()) snipManager.cancel(); pinManager.createBoard(); } },
    { label: '历史画布库', accelerator: historyKey || undefined, click: () => { if (snipManager.isActive()) snipManager.cancel(); historyManager.openWindow(); } },
    { label: `标注当前窗口:${annotateKey ? fmtKey(annotateKey) : '全部组合被占用'}`, enabled: false },
    { label: `退出程序:${quitKey ? fmtKey(quitKey) : '—'}`, enabled: false },
    { type: 'separator' },
    { label: annotationsHidden ? '恢复工具栏和标注' : '隐藏工具栏和标注', accelerator: visibilityKey || undefined, click: toggleVisibility },
  ];
  if (ctCount > 0) {
    tpl.push({ label: `解除所有画布穿透 (${ctCount})`, click: () => pinManager.clearAllClickThrough() });
  }
  if (activeBoardCount > 0) {
    tpl.push({ label: `收起全部桌面画布 (${activeBoardCount})`, click: () => { void historyManager.archiveAllDesktop(); } });
  }
  tpl.push(
    { label: '快捷键设置…', click: () => openHotkeysWindow() },
    { label: `界面主题：${getUiTheme() === 'glass' ? '液态玻璃（切换简洁风）' : '简洁风（切换液态玻璃）'}`,
      click: () => setUiTheme(getUiTheme() === 'glass' ? 'simple' : 'glass') },
    { label: '开机自动启动', type: 'checkbox', checked: isAutoStart(),
      click: (mi) => { setAutoStart(mi.checked); } },
    { label: '跟随页面滚动', type: 'checkbox', checked: scrollFollow,
      click: (mi) => {
        scrollFollow = mi.checked;
        settings.set('scrollFollow', mi.checked);
        syncReader();
      } },
    { type: 'separator' },
    { label: '设置截图保存位置…', click: () => pickShotsDir() },
    { label: '打开截图文件夹', click: () => openShotsFolder() },
    { label: '打开标注存档文件夹', click: () => { fs.mkdirSync(dataDir, { recursive: true }); shell.openPath(dataDir); } },
    { type: 'separator' },
    { label: `当前版本 ${APP_VERSION}`, enabled: false },
    { label: updateLabel(), click: () => checkUpdates(true) },
    { label: '打开官方发布页…', click: openRelease },
    { label: '退出', click: () => app.quit() },
  );
  return Menu.buildFromTemplate(tpl);
}

function trayMenuState() {
  return {
    autostart: isAutoStart(), follow: scrollFollow, hidden: annotationsHidden,
    uiTheme: getUiTheme(),
    visibilityKey: fmtKey(trayKeys.visibilityKey), version: APP_VERSION, updateLabel: updateLabel(),
    updateDetail: updateResult && updateResult.status === 'error' ? updateResult.error : '',
    annotateKey: fmtKey(trayKeys.annotateKey), newBoardKey: fmtKey(trayKeys.newBoardKey),
    regionShotKey: fmtKey(trayKeys.regionShotKey), pastePinKey: fmtKey(trayKeys.pastePinKey),
    historyKey: fmtKey(trayKeys.historyKey),
    quitKey: fmtKey(trayKeys.quitKey),
    clickThroughCount: pinManager.getClickThroughCount(),
    activeBoardCount: pinManager.getActiveBoardCount(),
    shotsName: path.basename(shotsDir()), shotsPath: shotsDir(),
  };
}

function presentTrayMenu(w, size, cur) {
  if (w.isDestroyed()) return;
  const wa = screen.getDisplayNearestPoint(cur).workArea;
  const { x, y } = trayPos.menuPosition(cur, size, wa);
  if (menuSurface) menuSurface.open({ x, y, width: size.winW, height: size.winH });
}

// 自绘菜单窗口:透明、无边框、置顶、跳过任务栏;开机就建好(藏着),右键时填状态再弹,避免首弹卡顿
function createTrayMenuWindow() {
  const w = new BrowserWindow({
    ...trayMenuWindow.trayMenuWindowOptions(),
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  menuSurface = trayMenuWindow.createWarmMenuSurface({ win: w });
  menuPresenter = trayMenuWindow.createMenuPresenter({
    present: (size, cur) => presentTrayMenu(w, size, cur),
  });
  menuBlurGuard = trayMenuWindow.createMenuBlurGuard({
    hide: () => {
      if (menuPresenter) menuPresenter.closeRequested();
      if (!w.isDestroyed() && menuSurface) menuSurface.close();
    },
  });
  w.setAlwaysOnTop(true, 'screen-saver');
  w.setMenu(null);
  w.loadFile(path.join(__dirname, 'tray-menu', 'menu.html'));
  w.webContents.on('did-finish-load', () => {
    if (w.isDestroyed()) return;
    if (menuSurface) menuSurface.warm();
    const state = trayMenuState();
    menuStateSignature = JSON.stringify(state);
    w.webContents.send('menu-state', state);
  });
  w.on('blur', () => menuBlurGuard && menuBlurGuard.blurRequested());
  w.on('closed', () => {
    if (menuBlurGuard) menuBlurGuard.dispose();
    menuBlurGuard = null;
    menuPresenter = null;
    menuStateSignature = null;
    menuSurface = null;
    menuWin = null;
  });
  return w;
}

// 弹菜单:记下光标,把当前状态发给菜单;菜单量完尺寸回 'menu-size',那边再定位+显示
function showTrayMenu() {
  if (!menuWin || menuWin.isDestroyed() || !menuWin.webContents || menuWin.webContents.isLoading()) {
    try { tray.popUpContextMenu(buildTrayMenu()); } catch { /* 兜底也失败就算了 */ }
    return;
  }
  if (menuBlurGuard) menuBlurGuard.openRequested();
  const state = trayMenuState();
  const signature = JSON.stringify(state);
  const stateChanged = signature !== menuStateSignature;
  if (menuPresenter) {
    menuPresenter.openRequested(screen.getCursorScreenPoint(), { deferUntilFreshSize: stateChanged });
  }
  if (stateChanged) {
    menuStateSignature = signature;
    menuWin.webContents.send('menu-state', state);
  }
}

ipcMain.on('menu-size', (e, size) => {
  if (!menuWin || menuWin.isDestroyed() || e.sender !== menuWin.webContents) return;
  if (menuPresenter) menuPresenter.sizeReported(size);
});

ipcMain.on('tray-action', (e, action) => {
  if (action !== 'check-updates' && action !== 'toggle-ui-theme' && menuWin && !menuWin.isDestroyed() && e.sender === menuWin.webContents) {
    if (menuPresenter) menuPresenter.closeRequested();
    if (menuSurface) menuSurface.close();
  }
  if (action === 'region-shot') {
    // 关闭自绘托盘菜单后等待 100ms 让 Windows DWM 完成菜单透明归 0 合成，防止把菜单截进定格画面
    setTimeout(() => { void snipManager.start(); }, 100);
  }
  else if (action === 'paste-pin') {
    if (snipManager.isActive()) snipManager.cancel();
    pinManager.pasteFromClipboard();
  }
  else if (action === 'new-board') {
    if (snipManager.isActive()) snipManager.cancel();
    pinManager.createBoard();
  }
  else if (action === 'open-history') {
    if (snipManager.isActive()) snipManager.cancel();
    historyManager.openWindow();
  }
  else if (action === 'archive-all-boards') {
    void historyManager.archiveAllDesktop().then((res) => {
      if (res && res.ok && (res.archived > 0 || res.discarded > 0)) {
        try { notify({ title: '已收起全部桌面画布', body: res.message }).show(); } catch { /* 忽略 */ }
      }
    });
  }
  else if (action === 'clear-click-through') pinManager.clearAllClickThrough();
  else if (action === 'open-hotkeys') openHotkeysWindow();
  else if (action === 'toggle-ui-theme') setUiTheme(getUiTheme() === 'glass' ? 'simple' : 'glass');
  else if (action === 'visibility') toggleVisibility();
  else if (action === 'check-updates') checkUpdates(true);
  else if (action === 'open-release') openRelease();
  else if (action === 'autostart') setAutoStart(!isAutoStart());
  else if (action === 'follow') { scrollFollow = !scrollFollow; settings.set('scrollFollow', scrollFollow); syncReader(); }
  else if (action === 'set-shots-dir') pickShotsDir();
  else if (action === 'open-shots') void openShotsFolder();
  else if (action === 'open') { fs.mkdirSync(dataDir, { recursive: true }); shell.openPath(dataDir); }
  else if (action === 'quit') app.quit();
  // 'close'(按 Esc):已经 hide,别的什么都不做
});

let trayClickHandler = null;

function hideTrayMenu() {
  if (menuPresenter) menuPresenter.closeRequested();
  if (menuWin && !menuWin.isDestroyed() && menuSurface) menuSurface.close();
}

function createTray(keys) {
  trayKeys = { ...trayKeys, ...keys };
  const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'icon.png'));
  tray = new Tray(icon);
  tray.setToolTip(`Window Annotator — 双击打开历史 · 截图:${fmtKey(trayKeys.regionShotKey)} · 贴图:${fmtKey(trayKeys.pastePinKey)} · 白板:${fmtKey(trayKeys.newBoardKey)} · 历史:${fmtKey(trayKeys.historyKey)}`);
  menuWin = createTrayMenuWindow();
  trayClickHandler = trayMenuWindow.createTrayClickHandler({
    onSingleClick: showTrayMenu,
    onRightClick: showTrayMenu,
    onDoubleClick: () => {
      hideTrayMenu();
      if (snipManager.isActive()) snipManager.cancel();
      historyManager.openWindow();
    },
  });
  tray.on('right-click', () => trayClickHandler.handleRightClick());
  tray.on('click', () => trayClickHandler.handleClick());
  tray.on('double-click', () => trayClickHandler.handleDoubleClick());
}

function updateLabel() {
  if (updatePromise) return '正在检查更新…';
  if (updateResult && updateResult.status === 'available') return `发现新版本 ${updateResult.version}…`;
  if (updateResult && updateResult.status === 'error') return '检查失败，点击重试…';
  if (updateResult && updateResult.status === 'current') return '没有更新，点击重新检查';
  return '检查更新…';
}
function refreshTrayState() {
  if (!menuWin || menuWin.isDestroyed()) return;
  const state = trayMenuState();
  menuStateSignature = JSON.stringify(state);
  menuWin.webContents.send('menu-state', state);
}
async function checkUpdates(manual = false) {
  // 同时点击/定时触发只发一个请求;自动检查不弹窗、不打断画笔。
  if (!updatePromise) {
    updatePromise = updates.checkForUpdate({ currentVersion: APP_VERSION, fetchImpl: updateFetch });
    refreshTrayState();
  }
  const pending = updatePromise;
  const result = await pending.catch(err => ({ status: 'error', error: String(err.message || err) }));
  if (updatePromise === pending) {
    updatePromise = null; updateResult = result; refreshTrayState();
    if (!manual && result.status === 'available') {
      const n = notify({ title: `发现 Window Annotator ${result.version}`, body: '点击通知或打开托盘菜单查看更新' });
      n.on('click', () => { showTrayMenu(); checkUpdates(true); }); n.show();
    }
  }
  // Keep results inside the menu: native dialogs can steal focus from the
  // always-on-top toolbar and leave an invisible modal blocking future input.
  return result;
}
async function openRelease() {
  try {
    const url = updateResult && updateResult.status === 'available' ? updateResult.url : updates.RELEASES;
    await shell.openExternal(url);
  } catch (err) {
    updateResult = { status: 'error', error: `无法打开浏览器，请重试：${String(err.message || err)}` };
    refreshTrayState();
  }
}

if (!process.env.WA_TEST && !app.requestSingleInstanceLock()) {
  app.quit(); // 单实例:已有一个在跑就退。测试(WA_TEST=1)放行,便于开着正式版时也能跑集成测试
} else {
  app.on('second-instance', () => {
    notify({ title: 'Window Annotator 已经在运行', body: '看右下角托盘的 ✎ 红色圆点,无需重复启动' }).show();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('Window Annotator');
    fs.mkdirSync(dataDir, { recursive: true });

    hotkeys.registerAll();
    const annotateKey = hotkeys.getActiveKey('annotate');
    const newBoardKey = hotkeys.getActiveKey('newBoard');
    const regionShotKey = hotkeys.getActiveKey('regionShot');
    const pastePinKey = hotkeys.getActiveKey('pastePin');
    const historyKey = hotkeys.getActiveKey('history');
    const quitKey = hotkeys.getActiveKey('quit');
    const visibilityKey = hotkeys.getActiveKey('visibility');
    createTray({ annotateKey, newBoardKey, regionShotKey, pastePinKey, historyKey, quitKey, visibilityKey });

    let body;
    if (!annotateKey) body = '窗口标注快捷键注册失败（可在托盘「快捷键设置…」调整）';
    else body = `截图:${fmtKey(regionShotKey)} · 贴图:${fmtKey(pastePinKey)} · 白板:${fmtKey(newBoardKey)} · 历史:${fmtKey(historyKey)}`;
    body += visibilityKey ? ` · 隐藏:${fmtKey(visibilityKey)}` : ' · 隐藏快捷键未生效';
    notify({ title: `Window Annotator ${APP_VERSION} 正在后台运行`, body }).show();
    if (!process.env.WA_TEST) {
      pinManager.restorePinnedCanvases();
      // 合并为单次启动维护任务：先执行已归档自动淘汰，再紧接安全回收孤立 item_*.png（免除重复扫盘）。
      setTimeout(() => {
        try {
          historyManager.runRetention({ minAgeMs: 0 });
        } catch { /* 忽略启动异步清理异常 */ }
      }, 2000).unref();
      setTimeout(() => checkUpdates(false), 15000).unref();
      setInterval(() => checkUpdates(false), 12 * 60 * 60 * 1000).unref();
    }

    // 不在启动时拉起 UIA 读取器(那会立刻扫前台窗口、拖慢开机);等真有标注浮层再按需启动,见 syncReader
    console.log(`Window Annotator 已启动:截图=${regionShotKey || '未生效'} 贴图=${pastePinKey || '未生效'} 标注=${annotateKey || '未生效'} 白板=${newBoardKey || '未生效'} 历史=${historyKey || '未生效'} 退出=${quitKey || '未生效'} 跟随滚动=${scrollFollow ? 'UIA(按需)' : '关'}`);

    trackLoop();
  });
}

app.on('before-quit', (e) => { snipManager.cancel(); pinManager.handleBeforeQuit(e, () => app.quit()); });
app.on('will-quit', () => {
  if (trayClickHandler) { trayClickHandler.dispose(); trayClickHandler = null; }
  hotkeys.unregisterAll();
  scrollUia.stop();
});
app.on('window-all-closed', () => {}); // 没有覆盖层时也保持后台驻留

module.exports = {
  createOverlay, setDrawMode, toggleAnnotate, overlays, checkTitle, shotsDir, toggleVisibility, trayMenuState,
  pinManager, snipManager, historyManager, canvasStore, hotkeys, openHotkeysWindow,
  getUiTheme, setUiTheme, screenCapture,
};
