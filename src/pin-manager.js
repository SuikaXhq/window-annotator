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
  getDrawStyle,
  getEraserMode,
  getUiTheme,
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
      kind: b.kind || 'board',
      title: b.title,
      status: override.status || 'pinned',
      createdAt: b.createdAt,
      assetFile: b.assetFile || null,
      imageSize: b.imageSize ? { ...b.imageSize } : null,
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
    if (!b || b.deleted) return;
    const persistable = canvasStore.filterPersistable(items);
    b.items = persistable;
    if (b.kind === 'image') {
      canvasStore.saveImagePin(boardMetaOf(b), persistable);
    } else {
      canvasStore.saveBoard(boardMetaOf(b), persistable);
    }
  }

  function saveThumb(b, dataURL) {
    if (!b || b.deleted || !dataURL) return false;
    const buf = decodeDataUrlPng(dataURL);
    if (!buf) return false;
    return canvasStore.saveThumb(b.id, buf);
  }

  // 主进程使用 nativeImage 快速生成 480px 首版图片贴图缩略图，确保未涂鸦直接关闭归档也有预览图。
  function buildInitialImageThumb(img) {
    if (!img || typeof img.getSize !== 'function' || typeof img.resize !== 'function') return null;
    try {
      const sz = img.getSize();
      if (!sz || !sz.width || !sz.height) return null;
      const maxEdge = Math.max(sz.width, sz.height);
      if (maxEdge <= 480) return img.toPNG();
      const ratio = 480 / maxEdge;
      const resized = img.resize({
        width: Math.max(1, Math.round(sz.width * ratio)),
        height: Math.max(1, Math.round(sz.height * ratio)),
        quality: 'good',
      });
      return resized && !resized.isEmpty() ? resized.toPNG() : img.toPNG();
    } catch {
      return null;
    }
  }

  function defaultTextCardTitle(ts = Date.now()) {
    const d = new Date(ts);
    return `便签 ${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }

  // 启动独立悬浮画布窗口实例（白板与图片贴图的新建与重启恢复共用）
  function spawnBoardWindow({
    id,
    kind = 'board',
    title,
    createdAt,
    assetFile = null,
    imageSize = null,
    bgImage = null,
    canvasSize,
    bounds,
    zoom = 1,
    opacity = 1,
    alwaysOnTop = true,
    clickThrough = false,
    items = [],
    initialMode = 'draw',
    inactive = false,
    needsInitialThumb = false,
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
      kind: kind === 'image' ? 'image' : 'board',
      win,
      hwnd,
      title,
      createdAt,
      assetFile,
      imageSize: imageSize ? { ...imageSize } : null,
      bgImage,
      canvasSize: { ...canvasSize },
      bounds: { ...bounds },
      zoom,
      opacity,
      alwaysOnTop,
      clickThrough: !!clickThrough,
      mode: initialMode,
      visible: false,
      items: canvasStore.filterPersistable(items),
      needsInitialThumb: !!needsInitialThumb,
      drag: null,
      zoomSessionTimer: null,
      metaSaveTimer: null,    // 滚轮缩放/透明防抖落盘定时器，避免高频同步写盘卡顿
      archiving: false,
      deleted: false,
      flushedForClose: false,
      ready: false,
    };
    boards.set(id, b);
    applyAlwaysOnTop(b);
    win.setOpacity(opacity);

    win.webContents.on('did-finish-load', () => {
      if (win.isDestroyed()) return;
      b.ready = true;
      const drawStyle = typeof getDrawStyle === 'function' ? getDrawStyle() : 'clean';
      const eraserMode = typeof getEraserMode === 'function' ? getEraserMode() : 'object';
      const uiTheme = typeof getUiTheme === 'function' ? getUiTheme() : 'simple';
      const itemAssets = typeof canvasStore.loadItemAssets === 'function' ? canvasStore.loadItemAssets(b.items) : {};
      win.webContents.send('init', {
        surfaceKind: b.kind,
        boardId: b.id,
        items: b.items,
        itemAssets,
        drawStyle,
        eraserMode,
        uiTheme,
        canvasSize: b.canvasSize,
        zoom: b.zoom,
        opacity: b.opacity,
        alwaysOnTop: b.alwaysOnTop,
        clickThrough: b.clickThrough,
        bgImage: b.bgImage,
        imageSize: b.imageSize,
        needsInitialThumb: b.needsInitialThumb,
      });
      win.webContents.send('mode', b.mode);

      const hidden = typeof isGlobalHidden === 'function' && isGlobalHidden();
      if (!hidden) {
        // 仅按 inactive 控制聚焦：重启恢复静默展示不抢焦点；用户主动新建白板/贴图均聚焦，立即可按 Ctrl+W 关闭
        if (inactive) {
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
    const { workArea } = workAreaAtCursor();
    const existingBounds = Array.from(boards.values())
      .filter((b) => b.win && !b.win.isDestroyed() && !b.deleted)
      .map((b) => b.bounds);
    const canvasSize = opts.canvasSize
      ? {
          width: Math.max(boardGeom.MIN_CANVAS.width, Math.round(opts.canvasSize.width)),
          height: Math.max(boardGeom.MIN_CANVAS.height, Math.round(opts.canvasSize.height)),
        }
      : { ...boardGeom.DEFAULT_CANVAS };
    const zoom = boardGeom.clampZoom(Number.isFinite(opts.zoom) ? opts.zoom : 1, canvasSize.width, canvasSize.height);
    const winSize = boardGeom.windowSizeFromCanvas(canvasSize.width, canvasSize.height, zoom);

    let bounds;
    if (opts.bounds) {
      bounds = boardGeom.positionBoundsInWorkArea({
        x: Math.round(opts.bounds.x),
        y: Math.round(opts.bounds.y),
        width: opts.bounds.width ? Math.round(opts.bounds.width) : winSize.width,
        height: opts.bounds.height ? Math.round(opts.bounds.height) : winSize.height,
      }, workArea);
    } else {
      // 按 winSize 在光标所在工作区居中并按阶梯错开，走纯位置钳制防单边压扁变形
      let x = Math.round(workArea.x + (workArea.width - winSize.width) / 2);
      let y = Math.round(workArea.y + (workArea.height - winSize.height) / 2);
      for (let step = 0; step < 12; step++) {
        const collided = existingBounds.some((eb) => eb && Math.abs(eb.x - x) < 12 && Math.abs(eb.y - y) < 12);
        if (!collided) break;
        x += boardGeom.CASCADE_STEP;
        y += boardGeom.CASCADE_STEP;
        if (x + winSize.width > workArea.x + workArea.width || y + winSize.height > workArea.y + workArea.height) {
          x = workArea.x + 32 + ((step * boardGeom.CASCADE_STEP) % Math.max(1, workArea.width - winSize.width - 32));
          y = workArea.y + 32 + ((step * boardGeom.CASCADE_STEP) % Math.max(1, workArea.height - winSize.height - 32));
        }
      }
      bounds = boardGeom.positionBoundsInWorkArea({ x, y, width: winSize.width, height: winSize.height }, workArea);
    }

    const now = Date.now();
    const initialItems = Array.isArray(opts.items) ? canvasStore.filterPersistable(opts.items) : [];
    const b = spawnBoardWindow({
      id: canvasStore.generateBoardId(),
      kind: 'board',
      title: opts.title || canvasStore.defaultBoardTitle(now),
      createdAt: now,
      canvasSize,
      bounds,
      zoom,
      opacity: 1,
      alwaysOnTop: true,
      clickThrough: false,
      items: initialItems,
      initialMode: opts.initialMode || 'draw',
      inactive: !!opts.inactive,
      needsInitialThumb: !!opts.needsInitialThumb || initialItems.length > 0,
    });
    if (initialItems.length > 0) saveItems(b, initialItems);
    return b;
  }

  // 创建独立悬浮图片贴图（供区域截图原地贴图与剪贴板图片贴图共用）。
  function createImagePin({
    image = null,
    pngBuffer = null,
    canvasSize = null,
    preferredBounds = null,
    title = null,
    initialMode = 'view',
    inactive = false,
  } = {}) {
    if (typeof isGlobalHidden === 'function' && isGlobalHidden() && typeof onResumeVisibility === 'function') {
      onResumeVisibility();
    }
    let img = image;
    let pngBuf = pngBuffer;
    if (!pngBuf && img && typeof img.toPNG === 'function') pngBuf = img.toPNG();
    if (!img && pngBuf && nativeImage && typeof nativeImage.createFromBuffer === 'function') {
      img = nativeImage.createFromBuffer(pngBuf);
    }
    if (!pngBuf || pngBuf.length === 0) return null;

    const rawSz = img && typeof img.getSize === 'function' ? img.getSize() : null;
    const imageSize = {
      width: Math.max(boardGeom.IMAGE_MIN_EDGE, Math.round((rawSz && rawSz.width) || (canvasSize && canvasSize.width) || 320)),
      height: Math.max(boardGeom.IMAGE_MIN_EDGE, Math.round((rawSz && rawSz.height) || (canvasSize && canvasSize.height) || 240)),
    };
    const logicSize = {
      width: Math.max(boardGeom.IMAGE_MIN_EDGE, Math.round((canvasSize && canvasSize.width) || imageSize.width)),
      height: Math.max(boardGeom.IMAGE_MIN_EDGE, Math.round((canvasSize && canvasSize.height) || imageSize.height)),
    };

    const workArea = preferredBounds ? workAreaForBounds(preferredBounds) : workAreaAtCursor().workArea;
    const existingBounds = Array.from(boards.values())
      .filter((b) => b.win && !b.win.isDestroyed())
      .map((b) => b.bounds);
    const { bounds, zoom } = boardGeom.initialImagePinBounds({
      canvasSize: logicSize,
      workArea,
      existingBoundsList: existingBounds,
      preferredBounds,
    });

    const now = Date.now();
    const id = canvasStore.generateImageId();
    const assetFile = canvasStore.saveImageAsset(id, pngBuf);
    if (!assetFile) return null;

    const pinTitle = title || canvasStore.defaultImageTitle(now);
    const bgImage = 'data:image/png;base64,' + pngBuf.toString('base64');

    // 图片贴图创建即持久化落盘元数据、空涂鸦与 480px 首版缩略图
    canvasStore.saveImagePin({
      id,
      title: pinTitle,
      status: 'pinned',
      createdAt: now,
      assetFile,
      imageSize,
      canvasSize: logicSize,
      windowBounds: bounds,
      zoom,
      opacity: 1,
      alwaysOnTop: true,
      clickThrough: false,
    }, []);
    const initialThumb = buildInitialImageThumb(img);
    if (initialThumb) canvasStore.saveThumb(id, initialThumb);

    return spawnBoardWindow({
      id,
      kind: 'image',
      title: pinTitle,
      createdAt: now,
      assetFile,
      imageSize,
      bgImage,
      canvasSize: logicSize,
      bounds,
      zoom,
      opacity: 1,
      alwaysOnTop: true,
      clickThrough: false,
      items: [],
      initialMode,
      inactive,
      needsInitialThumb: !initialThumb,
    });
  }

  // 剪贴板贴图：图片优先转独立图片贴图；纯文本转自适应纯白便签卡片；为空轻通知提示。
  function pasteFromClipboard() {
    if (!clipboard) return null;
    let clipImg = null;
    try {
      if (typeof clipboard.readImage === 'function') clipImg = clipboard.readImage();
    } catch { clipImg = null; }

    if (clipImg && typeof clipImg.isEmpty === 'function' && !clipImg.isEmpty()) {
      const sz = clipImg.getSize();
      const { cursor } = workAreaAtCursor();
      let sf = 1;
      try {
        const disp = screen.getDisplayNearestPoint(cursor);
        sf = (disp && disp.scaleFactor) || 1;
      } catch { sf = 1; }
      const canvasSize = {
        width: Math.max(boardGeom.IMAGE_MIN_EDGE, Math.round(sz.width / sf)),
        height: Math.max(boardGeom.IMAGE_MIN_EDGE, Math.round(sz.height / sf)),
      };
      return createImagePin({ image: clipImg, canvasSize, initialMode: 'view', inactive: false });
    }

    let rawText = '';
    try {
      if (typeof clipboard.readText === 'function') rawText = clipboard.readText() || '';
    } catch { rawText = ''; }

    if (rawText.trim()) {
      const { workArea } = workAreaAtCursor();
      const layout = boardGeom.computeTextCardLayout(rawText, workArea);
      return createBoard({
        canvasSize: layout.canvasSize,
        items: [layout.noteItem],
        title: defaultTextCardTitle(),
        initialMode: 'view',
        inactive: false,
        needsInitialThumb: true,
      });
    }

    safeNotify('剪贴板为空，无法贴图', '请先复制图片或文字后再使用剪贴板贴图');
    return null;
  }

  // 从存储恢复/重新打开指定历史画布（支持 board 与 image，兼供重启恢复与子项目 C 历史库复用）。
  function openBoard(id, opts = {}) {
    const inactive = opts.inactive !== undefined ? !!opts.inactive : true;
    // 用户主动钉回/切回（inactive=false）时若处于全局隐藏态，先恢复全部可见，避免点完看不见。
    if (!inactive && typeof isGlobalHidden === 'function' && isGlobalHidden() && typeof onResumeVisibility === 'function') {
      onResumeVisibility();
    }

    const existing = boards.get(id);
    if (existing && !existing.deleted && existing.win && !existing.win.isDestroyed()) {
      if (existing.clickThrough) {
        existing.clickThrough = false;
        existing.win.setIgnoreMouseEvents(false);
        canvasStore.saveBoardMeta(id, { clickThrough: false });
      }
      existing.win.show();
      existing.visible = true;
      if (typeof existing.win.moveTop === 'function') existing.win.moveTop();
      existing.win.focus();
      emitStateChanged();
      return existing;
    }

    const meta = canvasStore.getCanvasMeta(id);
    if (!meta || (meta.kind !== 'board' && meta.kind !== 'image')) return null;

    if (meta.kind === 'image') {
      const assetPath = canvasStore.getAssetPath(id);
      if (!assetPath) return null;
      let pngBuf;
      try { pngBuf = fs.readFileSync(assetPath); } catch { return null; }
      if (!pngBuf || pngBuf.length === 0) return null;

      const items = canvasStore.loadBoardItems(id);
      const canvasSize = meta.canvasSize || { width: 320, height: 240 };
      const zoom = boardGeom.clampImageZoom(meta.zoom || 1, canvasSize.width, canvasSize.height);
      const minWin = boardGeom.effectiveImageMinWindow(canvasSize.width, canvasSize.height);
      const winSize = boardGeom.windowSizeFromCanvas(canvasSize.width, canvasSize.height, zoom, minWin);
      const rawBounds = meta.windowBounds
        ? { x: meta.windowBounds.x, y: meta.windowBounds.y, width: winSize.width, height: winSize.height }
        : { x: 200, y: 150, width: winSize.width, height: winSize.height };
      const workArea = workAreaForBounds(rawBounds);
      const bounds = boardGeom.positionBoundsInWorkArea(rawBounds, workArea);

      if (meta.status !== 'pinned') {
        canvasStore.saveBoardMeta(id, { status: 'pinned', windowBounds: bounds, clickThrough: false });
      }

      return spawnBoardWindow({
        id: meta.id,
        kind: 'image',
        title: meta.title,
        createdAt: meta.createdAt,
        assetFile: meta.assetFile,
        imageSize: meta.imageSize,
        bgImage: 'data:image/png;base64,' + pngBuf.toString('base64'),
        canvasSize,
        bounds,
        zoom,
        opacity: Number.isFinite(meta.opacity) ? meta.opacity : 1,
        alwaysOnTop: meta.alwaysOnTop !== false,
        clickThrough: opts.resetClickThrough ? false : !!meta.clickThrough,
        items,
        initialMode: opts.initialMode || 'view',
        inactive,
      });
    }

    const items = canvasStore.loadBoardItems(id);
    const canvasSize = meta.canvasSize || { ...boardGeom.DEFAULT_CANVAS };
    const zoom = boardGeom.clampZoom(meta.zoom || 1, canvasSize.width, canvasSize.height);
    const winSize = boardGeom.windowSizeFromCanvas(canvasSize.width, canvasSize.height, zoom);
    const rawBounds = meta.windowBounds
      ? { x: meta.windowBounds.x, y: meta.windowBounds.y, width: winSize.width, height: winSize.height }
      : { x: 200, y: 150, width: winSize.width, height: winSize.height };
    const workArea = workAreaForBounds(rawBounds);
    const bounds = boardGeom.positionBoundsInWorkArea(rawBounds, workArea);

    if (meta.status !== 'pinned') {
      canvasStore.saveBoardMeta(id, { status: 'pinned', windowBounds: bounds, clickThrough: false });
    }

    return spawnBoardWindow({
      id: meta.id,
      kind: 'board',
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
      inactive,
    });
  }

  function restorePinnedCanvases() {
    const list = canvasStore.listPinnedCanvases();
    const restored = [];
    for (const meta of list) {
      const b = openBoard(meta.id, { initialMode: 'view', inactive: true, resetClickThrough: true });
      if (b) restored.push(b);
    }
    return restored;
  }

  function getVisibleNonClickThroughHwnds() {
    const out = [];
    for (const b of boards.values()) {
      if (b.win && !b.win.isDestroyed() && b.visible && !b.clickThrough && b.hwnd !== null && b.hwnd !== undefined) {
        out.push(b.hwnd);
      }
    }
    return out;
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
    if (!b || b.deleted) return;
    if (b.metaSaveTimer) clearTimeout(b.metaSaveTimer);
    b.metaSaveTimer = setTimeout(() => {
      b.metaSaveTimer = null;
      if (b.deleted || !boards.has(b.id)) return;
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
      startZoom: b.zoom,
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

    // 图片贴图拉边走固定宽高比等比缩放；白板拉边走逻辑扩缩纸面
    if (b.kind === 'image') {
      const res = boardGeom.computeAspectResizeResult({
        edge: b.drag.edge,
        startBounds: b.drag.startBounds,
        canvasSize: b.canvasSize,
        startZoom: b.drag.startZoom,
        startCursor: b.drag.startCursor,
        curCursor,
      });
      b.bounds = res.bounds;
      b.zoom = res.zoom;
      b.win.setMinimumSize(1, 1);
      b.win.setBounds(res.bounds);
      b.win.webContents.send('board-geometry', {
        canvasSize: b.canvasSize,
        zoom: b.zoom,
        previewShiftX: 0,
        previewShiftY: 0,
        showHud: true,
      });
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
    b.win.setMinimumSize(1, 1);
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
    if (!b || !b.drag || b.deleted) return;
    const d = b.drag;
    b.drag = null;
    if (b.win && !b.win.isDestroyed()) {
      b.bounds = b.win.getBounds();
      if (d.kind === 'resize' && b.kind !== 'image') {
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
      kind: b.kind,
    });
    const moved = res.bounds.x !== b.bounds.x || res.bounds.y !== b.bounds.y;
    const resized = res.bounds.width !== b.bounds.width || res.bounds.height !== b.bounds.height;
    const zoomChanged = Math.abs(b.zoom - res.zoom) > 1e-5;
    b.zoom = res.zoom;
    b.bounds = res.bounds;
    if (moved) {
      // 无论 setBounds 还是 setSize，变更前统一重置 minSize(1,1) 防 Electron Windows 锁死缩小
      b.win.setMinimumSize(1, 1);
      b.win.setBounds(res.bounds);
    } else if (resized) {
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
      const label = b.kind === 'image' ? '贴图' : '白板';
      safeNotify(`${label}已开启鼠标穿透`, '需要再次操作时，点击右下角托盘菜单「解除所有画布穿透」即可恢复');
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
    const isImg = b.kind === 'image';
    const menu = Menu.buildFromTemplate([
      { label: '进入涂鸦', click: () => setMode(b, 'draw') },
      { type: 'separator' },
      { label: '复制图片到剪贴板', accelerator: 'Ctrl+C', click: () => b.win.webContents.send('board-request-export', { mode: 'copy' }) },
      { label: '保存图片到文件夹', accelerator: 'Ctrl+S', click: () => b.win.webContents.send('board-request-export', { mode: 'save' }) },
      { type: 'separator' },
      {
        label: isImg ? '还原 100% 原始尺寸' : '还原 100% 缩放',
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

  function saveBoardPngFile(pngBuffer, kind = 'board') {
    const dir = typeof shotsDir === 'function' ? shotsDir() : '.';
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const prefix = kind === 'image' ? 'PIN' : 'WB';
    const file = path.join(
      dir,
      `${prefix}_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.png`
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
        file = saveBoardPngFile(pngBuf, b.kind);
        const dir = path.dirname(file);
        const label = b.kind === 'image' ? '贴图' : '白板';
        safeNotify(
          mode === 'save' ? `已保存${label}图片` : `已复制高清${label}图片并保存 PNG`,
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
    if (!b || b.archiving || b.deleted) return;
    b.archiving = true;
    clearBoardTimers(b);
    try {
      if (b.win && !b.win.isDestroyed()) {
        b.bounds = b.win.getBounds();
      }
      const flushed = await flushBoard(b, 'archive');
      // 彻底删除竞态防护：若等待 flush 期间已触发 destroyBoardWithoutArchive，绝不回写磁盘。
      if (b.deleted) return;
      const persistable = canvasStore.filterPersistable(flushed.items);
      b.items = persistable;
      if (b.kind === 'image') {
        // 图片贴图无论是否涂鸦均静默归档保留底图资产与缩略图
        canvasStore.saveImagePin(boardMetaOf(b, { status: 'archived', clickThrough: false }), persistable);
        if (flushed.thumbDataURL) saveThumb(b, flushed.thumbDataURL);
      } else if (persistable.length === 0) {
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

  // 无归档直接销毁活跃桌面画布（专供历史库「彻底删除」调用，彻底阻断在途 flush/blur/IPC 写回复活）。
  function destroyBoardWithoutArchive(id) {
    const b = boards.get(id);
    if (!b) return false;
    b.deleted = true;
    b.archiving = true;
    b.flushedForClose = true;
    b.drag = null;
    clearBoardTimers(b);
    boards.delete(id);
    if (b.win && !b.win.isDestroyed()) b.win.destroy();
    emitStateChanged();
    return true;
  }

  // 一键静默归档并销毁全部当前活跃桌面画布（释放渲染进程内存，空画板自动丢弃）。
  async function archiveAllBoards() {
    if (quitPhase !== 'idle') return { archived: 0, discarded: 0 };
    const targets = Array.from(boards.values())
      .filter((b) => b && !b.archiving && !b.deleted && b.win && !b.win.isDestroyed());
    if (targets.length === 0) return { archived: 0, discarded: 0 };
    let archived = 0;
    let discarded = 0;
    await Promise.all(targets.map(async (b) => {
      await closeOrArchiveBoard(b.id);
      if (b.deleted) return;
      if (canvasStore.getCanvasMeta(b.id)) archived++;
      else discarded++;
    }));
    return { archived, discarded };
  }

  function updateBoardTitle(id, title) {
    const b = boards.get(id);
    if (!b || b.deleted) return false;
    b.title = title;
    return true;
  }

  function getActiveBoardCount() {
    let count = 0;
    for (const b of boards.values()) {
      if (b && !b.deleted && b.win && !b.win.isDestroyed()) count++;
    }
    return count;
  }

  // 在 app.on('before-quit', e) 中调用：同步检查状态机，异步冲刷全部活跃白板与贴图并保持 pinned。
  function handleBeforeQuit(event, quitFn) {
    if (quitPhase === 'flushed') return false;
    const alive = Array.from(boards.values()).filter((b) => b && !b.archiving && !b.deleted && b.win && !b.win.isDestroyed());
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
        if (b.deleted) return;
        const persistable = canvasStore.filterPersistable(flushed.items);
        b.items = persistable;
        if (b.kind === 'image') {
          canvasStore.saveImagePin(boardMetaOf(b, { status: 'pinned', clickThrough: false }), persistable);
          if (flushed.thumbDataURL) saveThumb(b, flushed.thumbDataURL);
        } else if (persistable.length === 0) {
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

  function broadcast(channel, payload) {
    for (const b of boards.values()) {
      if (b.win && !b.win.isDestroyed() && b.ready) {
        try { b.win.webContents.send(channel, payload); } catch { /* 忽略 */ }
      }
    }
  }

  function getReferencedItemAssets() {
    const refs = new Set();
    if (typeof canvasStore.extractItemAssetFiles !== 'function') return refs;
    for (const b of boards.values()) {
      for (const rel of canvasStore.extractItemAssetFiles(b.items)) refs.add(rel);
    }
    return refs;
  }

  return {
    boards,
    createBoard,
    createImagePin,
    pasteFromClipboard,
    openBoard,
    openCanvas: openBoard,
    restorePinnedBoards: restorePinnedCanvases,
    restorePinnedCanvases,
    getVisibleNonClickThroughHwnds,
    broadcast,
    getReferencedItemAssets,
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
    destroyBoardWithoutArchive,
    archiveAllBoards,
    updateBoardTitle,
    getActiveBoardCount,
    handleBeforeQuit,
    setGlobalHidden,
    getQuitPhase: () => quitPhase,
    resetQuitPhaseForTest: () => { quitPhase = 'idle'; },
  };
}

module.exports = { createPinManager, decodeDataUrlPng };
