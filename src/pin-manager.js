// 独立悬浮白板（及后续贴图）生命周期管理器（工厂依赖注入，不在顶层直接 require('electron')）。
// 负责白板窗口创建、拖移/拉边几何同步、中心缩放、原生右键菜单、离屏高清导出、无感归档与退出冲刷状态机。
'use strict';
const fs = require('fs');
const path = require('path');

function p2(n) {
  return String(n).padStart(2, '0');
}

function decodeDataUrlPng(dataURL) {
  if (typeof dataURL !== 'string') return null;
  const m = dataURL.match(/^data:image\/png;base64,(.+)$/);
  if (!m) return null;
  try {
    const buf = Buffer.from(m[1], 'base64');
    return buf.length > 0 ? buf : null;
  } catch {
    return null;
  }
}

function createPinManager({
  BrowserWindow,
  Menu,
  screen,
  clipboard,
  nativeImage,
  canvasStore,
  boardGeom,
  overlayHtmlPath,
  shotsDir,
  notify,
  openShotsFolder,
  onStateChanged,
  onResumeVisibility,
  isGlobalHidden,
} = {}) {
  const boards = new Map(); // id -> boardState
  const pendingFlushes = new Map(); // requestId -> { resolve, timer }
  let flushSeq = 1;
  let quitPhase = 'idle'; // 'idle' | 'flushing' | 'flushed'

  function emitStateChanged() {
    if (typeof onStateChanged === 'function') {
      try { onStateChanged(); } catch { /* 忽略 */ }
    }
  }

  function safeNotify(title, body, clickDir) {
    if (typeof notify !== 'function') return;
    try {
      const n = notify({ title, body });
      if (clickDir && typeof openShotsFolder === 'function' && n && typeof n.once === 'function') {
        n.once('click', () => { void openShotsFolder(clickDir); });
      }
      if (n && typeof n.show === 'function') n.show();
    } catch { /* 系统关闭通知时静默忽略 */ }
  }

  function boardMetaOf(b, override = {}) {
    return {
      id: b.id,
      title: b.title,
      status: override.status || 'pinned',
      createdAt: b.createdAt,
      canvasSize: { ...b.canvasSize },
      windowBounds: { ...b.bounds },
      zoom: b.zoom,
      opacity: b.opacity,
      alwaysOnTop: b.alwaysOnTop,
      clickThrough: override.clickThrough !== undefined ? override.clickThrough : b.clickThrough,
    };
  }

  function findBySender(sender) {
    for (const b of boards.values()) {
      if (b.win && !b.win.isDestroyed() && b.win.webContents === sender) return b;
    }
    return null;
  }

  function findByHwnd(hwnd, sameFn) {
    if (!sameFn) return null;
    for (const b of boards.values()) {
      if (b.hwnd !== null && b.hwnd !== undefined && sameFn(b.hwnd, hwnd)) return b;
    }
    return null;
  }

  function workAreaForBounds(bounds) {
    try {
      const disp = screen.getDisplayMatching(bounds);
      return disp && disp.workArea ? disp.workArea : screen.getPrimaryDisplay().workArea;
    } catch {
      return { x: 0, y: 0, width: 1280, height: 800 };
    }
  }

  function workAreaAtCursor() {
    try {
      const cur = screen.getCursorScreenPoint();
      const disp = screen.getDisplayNearestPoint(cur);
      return { cursor: cur, workArea: (disp && disp.workArea) || screen.getPrimaryDisplay().workArea };
    } catch {
      return { cursor: { x: 640, y: 400 }, workArea: { x: 0, y: 0, width: 1280, height: 800 } };
    }
  }

  function applyAlwaysOnTop(b) {
    if (!b.win || b.win.isDestroyed()) return;
    if (b.alwaysOnTop) b.win.setAlwaysOnTop(true, 'screen-saver');
    else b.win.setAlwaysOnTop(false);
  }

  function setMode(b, nextMode) {
    if (!b || !b.win || b.win.isDestroyed()) return;
    const m = nextMode === 'draw' ? 'draw' : 'view';
    if (m === 'draw' && b.clickThrough) {
      b.clickThrough = false;
      b.win.setIgnoreMouseEvents(false);
      emitStateChanged();
    }
    b.mode = m;
    b.win.webContents.send('mode', m);
    if (m === 'draw') b.win.focus();
  }

  function toggleMode(b) {
    if (!b) return;
    setMode(b, b.mode === 'draw' ? 'view' : 'draw');
  }

  function saveItems(b, items) {
    if (!b) return;
    const persistable = canvasStore.filterPersistable(items);
    b.items = persistable;
    canvasStore.saveBoard(boardMetaOf(b), persistable);
  }

  function saveThumb(b, dataURL) {
    if (!b || !dataURL) return false;
    const buf = decodeDataUrlPng(dataURL);
    if (!buf) return false;
    return canvasStore.saveThumb(b.id, buf);
  }

  // 启动白板窗口实例（新建与重启恢复共用）
  function spawnBoardWindow({
    id,
    title,
    createdAt,
    canvasSize,
    bounds,
    zoom = 1,
    opacity = 1,
    alwaysOnTop = true,
    clickThrough = false,
    items = [],
    initialMode = 'draw',
    inactive = false,
  }) {
    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      minWidth: 1,
      minHeight: 1,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      hasShadow: false,
      fullscreenable: false,
      type: 'toolbar',
      show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    win.setMenu(null);

    let hwnd = null;
    try { hwnd = win.getNativeWindowHandle().readBigInt64LE(0); } catch { hwnd = null; }

    const b = {
      id,
      win,
      hwnd,
      title,
      createdAt,
      canvasSize: { ...canvasSize },
      bounds: { ...bounds },
      zoom,
      opacity,
      alwaysOnTop,
      clickThrough: !!clickThrough,
      mode: initialMode,
      visible: false,
      items: canvasStore.filterPersistable(items),
      drag: null,
      zoomSessionTimer: null,
      metaSaveTimer: null,    // 滚轮缩放/透明防抖落盘定时器，避免高频同步写盘卡顿
      archiving: false,
      flushedForClose: false,
      ready: false,
    };
    boards.set(id, b);
    applyAlwaysOnTop(b);
    win.setOpacity(opacity);

    win.webContents.on('did-finish-load', () => {
      if (win.isDestroyed()) return;
      b.ready = true;
      win.webContents.send('init', {
        surfaceKind: 'board',
        boardId: b.id,
        items: b.items,
        canvasSize: b.canvasSize,
        zoom: b.zoom,
        opacity: b.opacity,
        alwaysOnTop: b.alwaysOnTop,
        clickThrough: b.clickThrough,
      });
      win.webContents.send('mode', b.mode);

      const hidden = typeof isGlobalHidden === 'function' && isGlobalHidden();
      if (!hidden) {
        if (inactive || b.mode === 'view') {
          win.showInactive();
        } else {
          win.show();
          win.focus();
        }
        b.visible = true;
      }
      if (b.clickThrough) win.setIgnoreMouseEvents(true);
    });

    win.on('blur', () => {
      if (b.drag) endDrag(b);
    });

    // 拦截系统级关闭（如 Alt+F4）：仅在非退出阶段（quitPhase === 'idle'）转为无感归档/空板清理；
    // 在应用退出阶段（quitPhase !== 'idle'）直接放行，绝不把未关桌面画板误标为 archived。
    win.on('close', (e) => {
      if (quitPhase !== 'idle' || b.flushedForClose) return;
      e.preventDefault();
      void closeOrArchiveBoard(b.id);
    });

    win.on('closed', () => {
      clearBoardTimers(b);
      boards.delete(b.id);
      emitStateChanged();
    });

    win.loadFile(overlayHtmlPath);
    emitStateChanged();
    return b;
  }

  function createBoard(opts = {}) {
    if (typeof isGlobalHidden === 'function' && isGlobalHidden() && typeof onResumeVisibility === 'function') {
      onResumeVisibility();
    }
    const { cursor, workArea } = workAreaAtCursor();
    const existingBounds = Array.from(boards.values())
      .filter((b) => b.win && !b.win.isDestroyed())
      .map((b) => b.bounds);
    const canvasSize = opts.canvasSize ? { ...opts.canvasSize } : { ...boardGeom.DEFAULT_CANVAS };
    const bounds = opts.bounds
      ? boardGeom.clampBoundsToWorkArea(opts.bounds, workArea)
      : boardGeom.initialBoardBounds(cursor, workArea, existingBounds, canvasSize);
    const now = Date.now();
    return spawnBoardWindow({
      id: canvasStore.generateBoardId(),
      title: opts.title || canvasStore.defaultBoardTitle(now),
      createdAt: now,
      canvasSize: { width: bounds.width, height: bounds.height },
      bounds,
      zoom: 1,
      opacity: 1,
      alwaysOnTop: true,
      clickThrough: false,
      items: [],
      initialMode: opts.initialMode || 'draw',
      inactive: !!opts.inactive,
    });
  }

  // 从存储恢复/重新打开指定历史白板（既供重启恢复，也直接为子项目 C 历史库复用）。
  function openBoard(id, opts = {}) {
    const existing = boards.get(id);
    if (existing && existing.win && !existing.win.isDestroyed()) {
      if (existing.clickThrough) {
        existing.clickThrough = false;
        existing.win.setIgnoreMouseEvents(false);
      }
      existing.win.show();
      existing.visible = true;
      existing.win.focus();
      emitStateChanged();
      return existing;
    }

    const meta = canvasStore.getCanvasMeta(id);
    if (!meta || meta.kind !== 'board') return null;
    const items = canvasStore.loadBoardItems(id);
    const canvasSize = meta.canvasSize || { ...boardGeom.DEFAULT_CANVAS };
    const zoom = boardGeom.clampZoom(meta.zoom || 1, canvasSize.width, canvasSize.height);
    const winSize = boardGeom.windowSizeFromCanvas(canvasSize.width, canvasSize.height, zoom);
    const rawBounds = meta.windowBounds
      ? { x: meta.windowBounds.x, y: meta.windowBounds.y, width: winSize.width, height: winSize.height }
      : { x: 200, y: 150, width: winSize.width, height: winSize.height };
    const workArea = workAreaForBounds(rawBounds);
    const bounds = boardGeom.clampBoundsToWorkArea(rawBounds, workArea);

    if (meta.status !== 'pinned') {
      canvasStore.saveBoardMeta(id, { status: 'pinned', windowBounds: bounds, clickThrough: false });
    }

    return spawnBoardWindow({
      id: meta.id,
      title: meta.title,
      createdAt: meta.createdAt,
      canvasSize,
      bounds,
      zoom,
      opacity: Number.isFinite(meta.opacity) ? meta.opacity : 1,
      alwaysOnTop: meta.alwaysOnTop !== false,
      clickThrough: opts.resetClickThrough ? false : !!meta.clickThrough,
      items,
      initialMode: opts.initialMode || 'view',
      inactive: opts.inactive !== undefined ? opts.inactive : true,
    });
  }

  function restorePinnedBoards() {
    const list = canvasStore.listPinnedBoards();
    const restored = [];
    for (const meta of list) {
      const b = openBoard(meta.id, { initialMode: 'view', inactive: true, resetClickThrough: true });
      if (b) restored.push(b);
    }
    return restored;
  }

  // 清理白板关联的防抖定时器与缩放会话锁
  function clearZoomSession(b) {
    if (!b) return;
    if (b.zoomSessionTimer) { clearTimeout(b.zoomSessionTimer); b.zoomSessionTimer = null; }
  }

  function clearBoardTimers(b) {
    if (!b) return;
    clearZoomSession(b);
    if (b.metaSaveTimer) { clearTimeout(b.metaSaveTimer); b.metaSaveTimer = null; }
  }

  // 防抖写盘元数据：避免滚轮高频触发同步 fs.writeFileSync + renameSync 阻塞主进程造成缩放顿挫。
  function scheduleMetaSave(b, delay = 400) {
    if (!b) return;
    if (b.metaSaveTimer) clearTimeout(b.metaSaveTimer);
    b.metaSaveTimer = setTimeout(() => {
      b.metaSaveTimer = null;
      if (!boards.has(b.id)) return;
      canvasStore.saveBoardMeta(b.id, {
        windowBounds: b.bounds,
        canvasSize: b.canvasSize,
        zoom: b.zoom,
        opacity: b.opacity,
      });
    }, delay);
  }

  function sameRect(a, c) {
    return !!a && !!c && a.x === c.x && a.y === c.y && a.width === c.width && a.height === c.height;
  }

  // ---------- 拖移与八方向拉伸（绝对起点差值，无逐帧漂移） ----------

  function startDrag(b, { kind, edge } = {}) {
    if (!b || !b.win || b.win.isDestroyed()) return;
    clearZoomSession(b);
    b.drag = {
      kind: kind === 'resize' ? 'resize' : 'move',
      edge: edge || '',
      startCursor: screen.getCursorScreenPoint(),
      startBounds: b.win.getBounds(),
      startCanvasSize: { ...b.canvasSize },
      lastShiftX: 0,
      lastShiftY: 0,
    };
  }

  function moveDrag(b) {
    if (!b || !b.drag || !b.win || b.win.isDestroyed()) return;
    const curCursor = screen.getCursorScreenPoint();
    if (b.drag.kind === 'move') {
      const nextBounds = boardGeom.computeMoveBounds(b.drag.startBounds, b.drag.startCursor, curCursor);
      b.bounds = nextBounds;
      b.win.setBounds(nextBounds);
      return;
    }
    const res = boardGeom.computeResizeResult({
      edge: b.drag.edge,
      startBounds: b.drag.startBounds,
      startCanvasSize: b.drag.startCanvasSize,
      zoom: b.zoom,
      startCursor: b.drag.startCursor,
      curCursor,
    });
    b.bounds = res.bounds;
    b.canvasSize = res.canvasSize;
    b.drag.lastShiftX = res.shiftX;
    b.drag.lastShiftY = res.shiftY;
    b.win.setBounds(res.bounds);
    b.win.webContents.send('board-geometry', {
      canvasSize: b.canvasSize,
      zoom: b.zoom,
      previewShiftX: res.shiftX,
      previewShiftY: res.shiftY,
      showHud: false,
    });
  }

  function endDrag(b) {
    if (!b || !b.drag) return;
    const d = b.drag;
    b.drag = null;
    if (b.win && !b.win.isDestroyed()) {
      b.bounds = b.win.getBounds();
      if (d.kind === 'resize') {
        b.win.webContents.send('board-commit-shift', {
          shiftX: d.lastShiftX,
          shiftY: d.lastShiftY,
          canvasSize: b.canvasSize,
          zoom: b.zoom,
        });
      }
    }
    canvasStore.saveBoardMeta(b.id, {
      windowBounds: b.bounds,
      canvasSize: b.canvasSize,
      zoom: b.zoom,
    });
  }

  // ---------- 视图缩放、透明度、置顶与鼠标穿透 ----------

  function wheelZoom(b, { delta = 0, factor = null, reset = false } = {}) {
    if (!b || !b.win || b.win.isDestroyed()) return;
    // 连续缩放会话内以内存记录的精确 bounds 为准，不反复读受取整抖动的 getBounds。
    if (!b.zoomSessionTimer) {
      b.bounds = b.win.getBounds();
    }
    if (b.zoomSessionTimer) clearTimeout(b.zoomSessionTimer);
    b.zoomSessionTimer = setTimeout(() => {
      b.zoomSessionTimer = null;
    }, 450);

    let targetZoom;
    if (reset) targetZoom = 1;
    else if (Number.isFinite(factor) && factor > 0) targetZoom = b.zoom * factor;
    else targetZoom = b.zoom + delta;

    let cursor = null;
    if (!reset) {
      try { cursor = screen.getCursorScreenPoint(); } catch { cursor = null; }
    }

    const res = boardGeom.computeZoomBounds({
      bounds: b.bounds,
      canvasSize: b.canvasSize,
      nextZoom: targetZoom,
      workArea: workAreaForBounds(b.bounds),
      cursor,
    });
    const moved = res.bounds.x !== b.bounds.x || res.bounds.y !== b.bounds.y;
    const resized = res.bounds.width !== b.bounds.width || res.bounds.height !== b.bounds.height;
    const zoomChanged = Math.abs(b.zoom - res.zoom) > 1e-5;
    b.zoom = res.zoom;
    b.bounds = res.bounds;
    if (moved) {
      b.win.setBounds(res.bounds);
    } else if (resized) {
      // Electron Windows 下 resizable:false 时，setSize 会把内部 minSize 锁到旧尺寸导致拒绝缩小；
      // 先重置 minSize(1,1) 再调用 setSize（Win32 SWP_NOMOVE），既能自由缩大缩小又保持左上角零跳动。
      b.win.setMinimumSize(1, 1);
      b.win.setSize(res.bounds.width, res.bounds.height);
    }
    if (moved || resized || zoomChanged || reset) {
      b.win.webContents.send('board-geometry', {
        canvasSize: b.canvasSize,
        zoom: b.zoom,
        previewShiftX: 0,
        previewShiftY: 0,
        showHud: true,
      });
      scheduleMetaSave(b, 400);
    }
  }

  function wheelOpacity(b, { delta = 0 } = {}) {
    if (!b || !b.win || b.win.isDestroyed()) return;
    b.opacity = Math.max(0.25, Math.min(1, Math.round((b.opacity + delta) * 100) / 100));
    b.win.setOpacity(b.opacity);
    b.win.webContents.send('board-state', {
      opacity: b.opacity,
      alwaysOnTop: b.alwaysOnTop,
      clickThrough: b.clickThrough,
      showHud: 'opacity',
    });
    scheduleMetaSave(b, 400);
  }

  function setAlwaysOnTop(b, on) {
    if (!b || !b.win || b.win.isDestroyed()) return;
    b.alwaysOnTop = !!on;
    applyAlwaysOnTop(b);
    b.win.webContents.send('board-state', {
      opacity: b.opacity,
      alwaysOnTop: b.alwaysOnTop,
      clickThrough: b.clickThrough,
      showHud: b.alwaysOnTop ? '已置顶' : '已取消置顶',
    });
    canvasStore.saveBoardMeta(b.id, { alwaysOnTop: b.alwaysOnTop });
  }

  function setClickThrough(b, on) {
    if (!b || !b.win || b.win.isDestroyed()) return;
    b.clickThrough = !!on;
    if (b.clickThrough && b.mode === 'draw') setMode(b, 'view');
    b.win.setIgnoreMouseEvents(b.clickThrough);
    if (b.clickThrough) {
      safeNotify('白板已开启鼠标穿透', '需要再次操作时，点击右下角托盘菜单「解除所有白板穿透」即可恢复');
    }
    canvasStore.saveBoardMeta(b.id, { clickThrough: b.clickThrough });
    emitStateChanged();
  }

  function getClickThroughCount() {
    let count = 0;
    for (const b of boards.values()) {
      if (b.win && !b.win.isDestroyed() && b.clickThrough) count++;
    }
    return count;
  }

  function clearAllClickThrough() {
    let cleared = 0;
    for (const b of boards.values()) {
      if (b.win && !b.win.isDestroyed() && b.clickThrough) {
        b.clickThrough = false;
        b.win.setIgnoreMouseEvents(false);
        canvasStore.saveBoardMeta(b.id, { clickThrough: false });
        cleared++;
      }
    }
    if (cleared > 0) emitStateChanged();
    return cleared;
  }

  // ---------- 原生右键菜单 ----------

  function showContextMenu(b) {
    if (!b || !b.win || b.win.isDestroyed() || !Menu) return;
    const menu = Menu.buildFromTemplate([
      { label: '进入涂鸦', click: () => setMode(b, 'draw') },
      { label: '复制图片到剪贴板', click: () => b.win.webContents.send('board-request-export', { mode: 'copy' }) },
      { label: '保存图片到文件夹', click: () => b.win.webContents.send('board-request-export', { mode: 'save' }) },
      {
        label: '还原 100% 缩放',
        enabled: Math.abs(b.zoom - 1) > 0.001,
        click: () => wheelZoom(b, { reset: true }),
      },
      { type: 'separator' },
      { label: '窗口置顶', type: 'checkbox', checked: b.alwaysOnTop, click: (mi) => setAlwaysOnTop(b, mi.checked) },
      { label: '鼠标穿透', type: 'checkbox', checked: b.clickThrough, click: (mi) => setClickThrough(b, mi.checked) },
      { type: 'separator' },
      { label: '关闭并归档', accelerator: 'Ctrl+W', click: () => { void closeOrArchiveBoard(b.id); } },
    ]);
    menu.popup({ window: b.win });
  }

  // ---------- 高清导出（copy / save / copy-and-save + capturePage 兜底） ----------

  function saveBoardPngFile(pngBuffer) {
    const dir = typeof shotsDir === 'function' ? shotsDir() : '.';
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const file = path.join(
      dir,
      `WB_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.png`
    );
    fs.writeFileSync(file, pngBuffer);
    return file;
  }

  async function handleExport(b, { mode = 'copy-and-save', dataURL = null, fallback = false } = {}) {
    if (!b || !b.win || b.win.isDestroyed()) return;
    let usedFallback = !!fallback;
    try {
      let img = null;
      let pngBuf = null;
      if (!usedFallback && dataURL) {
        pngBuf = decodeDataUrlPng(dataURL);
        if (pngBuf && nativeImage && typeof nativeImage.createFromBuffer === 'function') {
          img = nativeImage.createFromBuffer(pngBuf);
        }
      }
      if (!img || img.isEmpty()) {
        usedFallback = true;
        img = await b.win.webContents.capturePage();
        pngBuf = img.toPNG();
      }

      if ((mode === 'copy' || mode === 'copy-and-save') && clipboard && typeof clipboard.writeImage === 'function') {
        clipboard.writeImage(img);
      }

      let file = null;
      if (mode === 'save' || mode === 'copy-and-save') {
        file = saveBoardPngFile(pngBuf);
        const dir = path.dirname(file);
        safeNotify(
          mode === 'save' ? '已保存白板图片' : '已复制高清白板图片并保存 PNG',
          `已保存到：${dir}\n点击打开所在文件夹`,
          dir
        );
      }

      if (!b.win.isDestroyed()) {
        b.win.webContents.send('board-export-result', { ok: true, mode, file, fallback: usedFallback });
      }
    } catch (err) {
      if (!b.win.isDestroyed()) {
        b.win.webContents.send('board-export-result', {
          ok: false,
          mode,
          fallback: usedFallback,
          error: String((err && err.message) || err),
        });
      }
    }
  }

  // ---------- 关闭/退出冲刷状态机（800ms 超时兜底 + 防误归档） ----------

  function resolveFlush(payload) {
    if (!payload || !payload.requestId) return;
    const entry = pendingFlushes.get(payload.requestId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pendingFlushes.delete(payload.requestId);
    entry.resolve(payload);
  }

  function flushBoard(b, reason) {
    if (!b || !b.win || b.win.isDestroyed() || !b.ready) {
      return Promise.resolve({ items: b ? b.items : [], thumbDataURL: null });
    }
    return new Promise((resolve) => {
      const requestId = `flush_${flushSeq++}`;
      const timer = setTimeout(() => {
        pendingFlushes.delete(requestId);
        resolve({ items: b.items, thumbDataURL: null, timedOut: true });
      }, 800);
      pendingFlushes.set(requestId, { resolve, timer });
      try {
        b.win.webContents.send('board-flush', { requestId, reason });
      } catch {
        clearTimeout(timer);
        pendingFlushes.delete(requestId);
        resolve({ items: b.items, thumbDataURL: null });
      }
    });
  }

  async function closeOrArchiveBoard(id) {
    const b = boards.get(id);
    if (!b || b.archiving) return;
    b.archiving = true;
    clearBoardTimers(b);
    try {
      if (b.win && !b.win.isDestroyed()) {
        b.bounds = b.win.getBounds();
      }
      const flushed = await flushBoard(b, 'archive');
      const persistable = canvasStore.filterPersistable(flushed.items);
      b.items = persistable;
      if (persistable.length === 0) {
        canvasStore.deleteCanvas(b.id);
      } else {
        canvasStore.saveBoard(boardMetaOf(b, { status: 'archived', clickThrough: false }), persistable);
        if (flushed.thumbDataURL) saveThumb(b, flushed.thumbDataURL);
      }
    } finally {
      b.flushedForClose = true;
      if (b.win && !b.win.isDestroyed()) b.win.destroy();
      boards.delete(id);
      emitStateChanged();
    }
  }

  // 在 app.on('before-quit', e) 中调用：同步检查状态机，异步冲刷全部活跃白板并保持 pinned。
  function handleBeforeQuit(event, quitFn) {
    if (quitPhase === 'flushed') return false;
    const alive = Array.from(boards.values()).filter((b) => b.win && !b.win.isDestroyed());
    if (alive.length === 0) {
      quitPhase = 'flushed';
      return false;
    }
    if (event && typeof event.preventDefault === 'function') event.preventDefault();
    if (quitPhase === 'flushing') return true;

    quitPhase = 'flushing';
    Promise.all(alive.map(async (b) => {
      clearBoardTimers(b);
      try {
        if (b.win && !b.win.isDestroyed()) b.bounds = b.win.getBounds();
        const flushed = await flushBoard(b, 'quit');
        const persistable = canvasStore.filterPersistable(flushed.items);
        b.items = persistable;
        if (persistable.length === 0) {
          canvasStore.deleteCanvas(b.id);
        } else {
          canvasStore.saveBoard(boardMetaOf(b, { status: 'pinned', clickThrough: false }), persistable);
          if (flushed.thumbDataURL) saveThumb(b, flushed.thumbDataURL);
        }
      } catch { /* 单板冲刷异常不阻断应用退出 */ }
    })).finally(() => {
      quitPhase = 'flushed';
      if (typeof quitFn === 'function') quitFn();
    });
    return true;
  }

  // ---------- 全局显隐联动 ----------

  function setGlobalHidden(hidden) {
    for (const b of boards.values()) {
      if (!b.win || b.win.isDestroyed()) continue;
      if (hidden) {
        b.win.hide();
        b.visible = false;
      } else {
        b.win.showInactive();
        b.visible = true;
        b.win.setIgnoreMouseEvents(b.clickThrough);
        applyAlwaysOnTop(b);
      }
    }
  }

  return {
    boards,
    createBoard,
    openBoard,
    restorePinnedBoards,
    findBySender,
    findByHwnd,
    setMode,
    toggleMode,
    saveItems,
    saveThumb,
    startDrag,
    moveDrag,
    endDrag,
    wheelZoom,
    wheelOpacity,
    setAlwaysOnTop,
    setClickThrough,
    getClickThroughCount,
    clearAllClickThrough,
    showContextMenu,
    handleExport,
    resolveFlush,
    closeOrArchiveBoard,
    handleBeforeQuit,
    setGlobalHidden,
    getQuitPhase: () => quitPhase,
    resetQuitPhaseForTest: () => { quitPhase = 'idle'; },
  };
}

module.exports = { createPinManager, decodeDataUrlPng };
