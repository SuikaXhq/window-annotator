// 历史画布库主进程管理器（工厂依赖注入，构造期零副作用，无顶层 Electron 依赖）。
// 职责：单实例历史库窗口、annotations.json 双向同步、窗口在线探测与唤醒、窗口转独立白板、
//      防竞态彻底删除/批量清空/一键收起桌面、离屏渲染数据供给与不撞名高清导出、可配置自动淘汰与孤立贴片安全回收。
'use strict';
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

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

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function createHistoryManager({
  BrowserWindow = null,
  screen = null,
  clipboard = null,
  nativeImage = null,
  canvasStore,
  store = null,
  settings = null,
  pinManager = null,
  overlays = null,
  win32 = null,
  historyQuery,
  drawGeom = null,
  boardGeom = null,
  historyHtmlPath = '',
  shotsDir = null,
  showShotNotice = null,
  onResumeVisibility = null,
  isGlobalHidden = null,
  createOverlay = null,
  setDrawMode = null,
  tick = null,
  syncReader = null,
  getOwnExcludeHwnds = null,
  getHotkeyHints = null,
  onChangedExternal = null,
} = {}) {
  let historyWin = null;
  let historyHwnd = null;
  let historyReady = false;
  let changeTimer = null;
  let retentionTimer = null;

  function safeCursorWorkArea() {
    try {
      if (screen && typeof screen.getCursorScreenPoint === 'function') {
        const cur = screen.getCursorScreenPoint();
        const disp = typeof screen.getDisplayNearestPoint === 'function'
          ? screen.getDisplayNearestPoint(cur)
          : (typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null);
        if (disp && disp.workArea) return disp.workArea;
      }
    } catch { /* 回退 */ }
    return { x: 0, y: 0, width: 1280, height: 800 };
  }

  function safeStoreLoadAll() {
    if (!store || typeof store.loadAll !== 'function') return null;
    try {
      const all = store.loadAll();
      return (all && typeof all === 'object') ? all : {};
    } catch {
      return {};
    }
  }

  function safeAnnotationsMtimeMs() {
    if (!store || typeof store.getFilePath !== 'function') return null;
    try {
      const p = store.getFilePath();
      if (p && fs.existsSync(p)) {
        const st = fs.statSync(p);
        if (Number.isFinite(st.mtimeMs) && st.mtimeMs > 0) return Math.round(st.mtimeMs);
      }
    } catch { /* 忽略 */ }
    return null;
  }

  function activeBoardIds() {
    const ids = new Set();
    if (!pinManager || !pinManager.boards) return ids;
    for (const [id, b] of pinManager.boards.entries()) {
      if (b && !b.deleted && (!b.win || !b.win.isDestroyed())) ids.add(id);
    }
    return ids;
  }

  function activeOverlayStoreKeys() {
    const keys = new Set();
    if (!overlays) return keys;
    for (const o of overlays.values()) {
      if (o && o.storeKey && (!o.win || !o.win.isDestroyed())) keys.add(o.storeKey);
    }
    return keys;
  }

  function activeOverlayHwndKeys() {
    const keys = new Set();
    if (!overlays) return keys;
    for (const k of overlays.keys()) keys.add(String(k));
    return keys;
  }

  // 汇总全部活跃白板/贴图与全部窗口标注引用的 item_*.png，防止孤立回收误伤窗口贴片。
  function collectAllReferencedItemAssets() {
    const refs = new Set();
    if (pinManager && typeof pinManager.getReferencedItemAssets === 'function') {
      for (const rel of pinManager.getReferencedItemAssets()) refs.add(rel);
    }
    const allWin = safeStoreLoadAll();
    if (allWin && typeof canvasStore.extractItemAssetFiles === 'function') {
      for (const list of Object.values(allWin)) {
        for (const rel of canvasStore.extractItemAssetFiles(list)) refs.add(rel);
      }
    }
    return refs;
  }

  function pruneOrphanAssetsSafely({ minAgeMs = 15000 } = {}) {
    if (!canvasStore || typeof canvasStore.pruneOrphanItemAssets !== 'function') return 0;
    try {
      const extraRefs = collectAllReferencedItemAssets();
      return canvasStore.pruneOrphanItemAssets(extraRefs, { minAgeMs });
    } catch {
      return 0;
    }
  }

  // 双向同步 data/annotations.json <-> data/canvases/index.json：
  // 1) 将老版本或新写入 annotations.json 中的窗口标注补建/同步到统一索引（首次导入沿用文件 mtimeMs）；
  // 2) 反向清理 annotations.json 中已不存在的死窗口索引记录。
  function syncWindowAnnotations() {
    const allWin = safeStoreLoadAll();
    if (!allWin || !canvasStore) return;
    const mtimeMs = safeAnnotationsMtimeMs();
    const liveIds = new Set();

    for (const [storeKey, items] of Object.entries(allWin)) {
      if (!storeKey) continue;
      const clean = canvasStore.filterPersistable(items);
      if (clean.length === 0) continue;
      const rec = canvasStore.syncWindowMeta(storeKey, clean, { initialTimestamp: mtimeMs });
      if (rec && rec.id) liveIds.add(rec.id);
    }

    const indexed = canvasStore.listCanvases();
    for (const rec of indexed) {
      if (rec && rec.kind === 'window' && !liveIds.has(rec.id)) {
        canvasStore.deleteCanvas(rec.id);
      }
    }
  }

  function getRetention() {
    const raw = settings && typeof settings.get === 'function' ? settings.get('historyRetention', null) : null;
    return historyQuery.normalizeRetention(raw);
  }

  function runRetention({ minAgeMs = 15000, now = Date.now() } = {}) {
    if (!canvasStore) return { prunedCount: 0, prunedOrphans: 0 };
    const retention = getRetention();
    const canvases = canvasStore.listCanvases();
    const expiredIds = historyQuery.selectExpiredArchivedIds(canvases, retention, {
      now,
      activeIds: activeBoardIds(),
    });
    let prunedCount = 0;
    for (const id of expiredIds) {
      canvasStore.deleteCanvas(id);
      prunedCount++;
    }
    const prunedOrphans = pruneOrphanAssetsSafely({ minAgeMs });
    if (prunedCount > 0) notifyChanged('retention');
    return { prunedCount, prunedOrphans };
  }

  function scheduleRetention(delay = 500) {
    if (retentionTimer) clearTimeout(retentionTimer);
    retentionTimer = setTimeout(() => {
      retentionTimer = null;
      try { runRetention({ minAgeMs: 15000 }); } catch { /* 忽略 */ }
    }, delay);
    if (typeof retentionTimer.unref === 'function') retentionTimer.unref();
  }

  function setRetention(rawRetention, { applyNow = false } = {}) {
    const normalized = historyQuery.normalizeRetention(rawRetention);
    if (settings && typeof settings.set === 'function') {
      settings.set('historyRetention', normalized);
    }
    let prunedCount = 0;
    if (applyNow) {
      const res = runRetention({ minAgeMs: 15000 });
      prunedCount = res.prunedCount;
    }
    notifyChanged('retention-config');
    return { ok: true, action: 'set-retention', retention: normalized, prunedCount };
  }

  function enumerateTopWindowsSafe() {
    if (!win32 || typeof win32.enumTopWindows !== 'function') return [];
    const excludeHwnds = [];
    if (typeof getOwnExcludeHwnds === 'function') {
      try {
        const list = getOwnExcludeHwnds();
        if (Array.isArray(list)) excludeHwnds.push(...list);
      } catch { /* 忽略 */ }
    }
    if (historyHwnd !== null && historyHwnd !== undefined) excludeHwnds.push(historyHwnd);
    try {
      return win32.enumTopWindows({ excludeHwnds }) || [];
    } catch {
      return [];
    }
  }

  function buildThumbUrl(rec) {
    if (!rec || !rec.thumbFile) return null;
    const abs = canvasStore.getThumbPath(rec.id);
    if (!abs || !fs.existsSync(abs)) return null;
    const stamp = rec.thumbUpdatedAt || rec.updatedAt || 0;
    return `${pathToFileURL(abs).href}?t=${stamp}`;
  }

  function listHistory() {
    syncWindowAnnotations();
    const rawList = canvasStore.listCanvases();
    const openBoards = activeBoardIds();
    const openWinKeys = activeOverlayStoreKeys();
    const ovHwndKeys = activeOverlayHwndKeys();

    // 仅存在窗口标注记录时才调用 Win32 枚举顶层窗，避免无窗口记录时的不必要系统开销
    const hasWindowRecs = rawList.some((r) => r && r.kind === 'window');
    const topWindows = hasWindowRecs ? enumerateTopWindowsSafe() : [];

    return rawList.map((rec) => {
      const thumbUrl = buildThumbUrl(rec);
      if (rec.kind === 'window') {
        const parsed = historyQuery.parseStoreKey(rec.storeKey);
        const matched = historyQuery.matchWindowForStoreKey(rec.storeKey, topWindows, ovHwndKeys);
        const isOpen = openWinKeys.has(rec.storeKey);
        return {
          ...rec,
          appName: parsed.appName,
          windowTitle: parsed.windowTitle,
          isOpenOnDesktop: isOpen,
          windowOnline: !!matched || isOpen,
          assetMissing: false,
          thumbUrl,
        };
      }
      const isOpen = openBoards.has(rec.id);
      const assetMissing = rec.kind === 'image' ? (canvasStore.getAssetPath(rec.id) === null) : false;
      return {
        ...rec,
        appName: '',
        windowTitle: '',
        isOpenOnDesktop: isOpen,
        windowOnline: false,
        assetMissing,
        thumbUrl,
      };
    });
  }

  function getState() {
    const items = listHistory();
    const activeBoardCount = pinManager && typeof pinManager.getActiveBoardCount === 'function'
      ? pinManager.getActiveBoardCount()
      : activeBoardIds().size;
    const hotkeys = typeof getHotkeyHints === 'function' ? getHotkeyHints() : {};
    return {
      items,
      activeBoardCount,
      retention: getRetention(),
      hotkeys,
    };
  }

  function notifyChanged(reason = 'update') {
    if (typeof onChangedExternal === 'function') {
      try { onChangedExternal(); } catch { /* 忽略 */ }
    }
    if (!historyWin || historyWin.isDestroyed() || !historyReady) return;
    if (changeTimer) clearTimeout(changeTimer);
    changeTimer = setTimeout(() => {
      changeTimer = null;
      if (historyWin && !historyWin.isDestroyed() && historyReady) {
        try { historyWin.webContents.send('history:changed', { reason }); } catch { /* 忽略 */ }
      }
    }, 250);
  }

  function isOwnWindow(hwnd) {
    if (historyHwnd === null || historyHwnd === undefined || !win32 || typeof win32.same !== 'function') return false;
    if (!historyWin || historyWin.isDestroyed()) return false;
    try { return !!win32.same(historyHwnd, hwnd); } catch { return false; }
  }

  function openWindow() {
    if (!BrowserWindow || !historyHtmlPath) return null;
    if (historyWin && !historyWin.isDestroyed()) {
      if (typeof historyWin.isMinimized === 'function' && historyWin.isMinimized()) historyWin.restore();
      historyWin.show();
      historyWin.focus();
      notifyChanged('focus');
      return historyWin;
    }

    const wa = safeCursorWorkArea();
    const width = Math.max(680, Math.min(920, Math.max(680, wa.width - 40)));
    const height = Math.max(460, Math.min(640, Math.max(460, wa.height - 40)));
    const x = Math.round(wa.x + Math.max(0, (wa.width - width) / 2));
    const y = Math.round(wa.y + Math.max(0, (wa.height - height) / 2));

    const w = new BrowserWindow({
      x,
      y,
      width,
      height,
      minWidth: 680,
      minHeight: 460,
      title: '历史画布库 - Window Annotator',
      autoHideMenuBar: true,
      show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    w.setMenu(null);
    try { historyHwnd = w.getNativeWindowHandle().readBigInt64LE(0); } catch { historyHwnd = null; }
    historyWin = w;
    historyReady = false;

    w.webContents.on('did-finish-load', () => {
      if (w.isDestroyed()) return;
      historyReady = true;
    });
    w.once('ready-to-show', () => {
      if (!w.isDestroyed()) { w.show(); w.focus(); }
    });
    w.on('closed', () => {
      if (changeTimer) { clearTimeout(changeTimer); changeTimer = null; }
      historyWin = null;
      historyHwnd = null;
      historyReady = false;
    });
    w.loadFile(historyHtmlPath);
    return w;
  }

  // 唤醒窗口标注目标窗口并进入标注态：短轮询 40ms × 9 = 360ms 覆盖最小化还原动画与 UIPI 校验。
  async function activateWindowAnnotation(rec) {
    if (!win32 || typeof win32.restoreAndFocusWindow !== 'function' || typeof win32.getWindowState !== 'function') {
      return { ok: false, action: 'open', error: '当前环境不支持自动定位原窗口，可点击「转为独立白板」继续编辑' };
    }
    const topWindows = enumerateTopWindowsSafe();
    const target = historyQuery.matchWindowForStoreKey(rec.storeKey, topWindows, activeOverlayHwndKeys());
    if (!target) {
      notifyChanged('window-offline');
      return { ok: false, action: 'open', error: '原窗口当前未打开，可点击「转为独立白板」继续查看或编辑' };
    }

    if (typeof isGlobalHidden === 'function' && isGlobalHidden() && typeof onResumeVisibility === 'function') {
      onResumeVisibility();
    }

    let restoreOk = false;
    try { restoreOk = !!win32.restoreAndFocusWindow(target.hwnd); } catch { restoreOk = false; }

    let readyState = null;
    for (let attempt = 0; attempt < 9; attempt++) {
      let st = null;
      try { st = win32.getWindowState(target.hwnd); } catch { st = null; }
      if (st && !st.minimized && !st.cloaked && st.rect && st.rect.width > 20 && st.rect.height > 20) {
        if (!restoreOk && typeof win32.setForegroundWindow === 'function') {
          try { restoreOk = !!win32.setForegroundWindow(target.hwnd); } catch { restoreOk = false; }
        }
        let isFg = false;
        if (typeof win32.getForegroundWindow === 'function' && typeof win32.same === 'function') {
          try { isFg = !!win32.same(win32.getForegroundWindow(), target.hwnd); } catch { isFg = false; }
        }
        if (restoreOk || isFg) {
          readyState = st;
          break;
        }
      }
      await sleep(40);
    }

    if (!readyState) {
      notifyChanged('window-activate-failed');
      return {
        ok: false,
        action: 'open',
        error: '原窗口已关闭或无法自动激活（可能为管理员窗口），可点击「转为独立白板」继续查看或编辑',
      };
    }

    const hKey = typeof win32.hkey === 'function' ? win32.hkey(target.hwnd) : String(target.hwnd);
    const existing = overlays ? overlays.get(hKey) : null;
    if (existing && existing.win && !existing.win.isDestroyed()) {
      if (typeof tick === 'function') tick();
      if (typeof setDrawMode === 'function') setDrawMode(existing, true);
      return { ok: true, action: 'open', message: '已切换到原窗口并进入标注模式' };
    }

    const info = typeof win32.getWindowInfo === 'function'
      ? win32.getWindowInfo(target.hwnd)
      : { exe: target.exe, title: target.title };
    if (!info || !info.exe) {
      return { ok: false, action: 'open', error: '原窗口已关闭，可点击「转为独立白板」继续查看或编辑' };
    }
    const liveKey = `${info.exe}|${historyQuery.normalizeStoreTitle(info.title)}`;
    if (liveKey.toLowerCase() !== String(rec.storeKey).toLowerCase() && liveKey !== rec.storeKey) {
      notifyChanged('window-title-changed');
      return { ok: false, action: 'open', error: '原窗口已切换页面或标题，可点击「转为独立白板」查看原标注' };
    }
    if (typeof createOverlay === 'function') {
      createOverlay(target.hwnd, info);
      return { ok: true, action: 'open', message: '已唤醒原窗口并打开标注' };
    }
    return { ok: false, action: 'open', error: '无法创建窗口标注浮层' };
  }

  async function openCanvas(id) {
    const rec = canvasStore.getCanvasMeta(id);
    if (!rec) return { ok: false, action: 'open', error: '未找到该画布记录' };

    if (rec.kind === 'window') {
      return activateWindowAnnotation(rec);
    }

    if (rec.kind === 'image' && canvasStore.getAssetPath(id) === null) {
      return { ok: false, action: 'open', error: '该贴图的原图文件已丢失，无法恢复到桌面' };
    }

    if (!pinManager || typeof pinManager.openBoard !== 'function') {
      return { ok: false, action: 'open', error: '桌面画布管理器不可用' };
    }
    const opened = pinManager.openBoard(id, { inactive: false, resetClickThrough: true });
    if (!opened) return { ok: false, action: 'open', error: '无法打开该画布' };
    notifyChanged('open');
    return {
      ok: true,
      action: 'open',
      message: rec.kind === 'image' ? '已将贴图恢复到桌面' : '已将白板恢复到桌面',
    };
  }

  // 将窗口标注归一化并转为独立纯白悬浮白板（保留原窗口标注不删除）。
  function convertWindowToBoard(id) {
    const rec = canvasStore.getCanvasMeta(id);
    if (!rec || rec.kind !== 'window') {
      return { ok: false, action: 'window-to-board', error: '仅窗口标注支持转为独立白板' };
    }
    const rawItems = store && typeof store.load === 'function' ? store.load(rec.storeKey) : [];
    const persistable = canvasStore.filterPersistable(rawItems);
    if (persistable.length === 0) {
      return { ok: false, action: 'window-to-board', error: '该窗口标注已无有效内容' };
    }
    if (!pinManager || typeof pinManager.createBoard !== 'function') {
      return { ok: false, action: 'window-to-board', error: '桌面白板管理器不可用' };
    }

    const workArea = safeCursorWorkArea();
    const minZoom = (boardGeom && boardGeom.MIN_ZOOM) || 0.35;
    const norm = historyQuery.normalizeItemsForCanvas(persistable, {
      pad: 36,
      minWidth: 560,
      minHeight: 400,
      maxWidth: 2400,
      maxHeight: 1800,
      workArea,
      minZoom,
      isWindowPreview: false,
      drawGeom,
    });
    const parsed = historyQuery.parseStoreKey(rec.storeKey);
    const baseTitle = rec.title || parsed.windowTitle || parsed.appName || '窗口标注';
    const created = pinManager.createBoard({
      canvasSize: norm.canvasSize,
      zoom: norm.zoom,
      items: norm.items,
      title: `${baseTitle}（白板副本）`,
      initialMode: 'view',
      inactive: false,
      needsInitialThumb: true,
    });
    if (!created) return { ok: false, action: 'window-to-board', error: '创建独立白板失败' };
    notifyChanged('window-to-board');
    return { ok: true, action: 'window-to-board', boardId: created.id, message: '已转为独立白板打开（原窗口标注已保留）' };
  }

  function renameCanvas(id, rawTitle) {
    const updated = canvasStore.renameCanvas(id, rawTitle);
    if (!updated) return { ok: false, action: 'rename', error: '未找到要重命名的画布' };
    if ((updated.kind === 'board' || updated.kind === 'image') && pinManager && typeof pinManager.updateBoardTitle === 'function') {
      pinManager.updateBoardTitle(id, updated.title);
    }
    notifyChanged('rename');
    return { ok: true, action: 'rename', item: updated, message: '标题已更新' };
  }

  function deleteCanvas(id) {
    const rec = canvasStore.getCanvasMeta(id);
    if (!rec) return { ok: false, action: 'delete', error: '未找到要删除的画布' };

    if (rec.kind === 'window') {
      // 遍历所有匹配 storeKey 的活跃 overlay：先移出 Map 阻断在途 annotations-changed，再销毁窗口
      if (overlays) {
        const toDestroy = [];
        for (const [k, o] of Array.from(overlays.entries())) {
          if (o && o.storeKey === rec.storeKey) {
            overlays.delete(k);
            toDestroy.push(o);
          }
        }
        for (const o of toDestroy) {
          if (o.win && !o.win.isDestroyed()) o.win.destroy();
        }
        if (toDestroy.length > 0 && typeof syncReader === 'function') syncReader();
      }
      if (store && typeof store.save === 'function') {
        store.save(rec.storeKey, []);
      }
      canvasStore.deleteCanvas(id);
      pruneOrphanAssetsSafely({ minAgeMs: 15000 });
      notifyChanged('delete');
      return { ok: true, action: 'delete', message: '已彻底删除窗口标注' };
    }

    if (pinManager && typeof pinManager.destroyBoardWithoutArchive === 'function') {
      pinManager.destroyBoardWithoutArchive(id);
    }
    canvasStore.deleteCanvas(id);
    pruneOrphanAssetsSafely({ minAgeMs: 15000 });
    notifyChanged('delete');
    return { ok: true, action: 'delete', message: '已彻底删除画布' };
  }

  function clearArchived() {
    const canvases = canvasStore.listCanvases();
    const activeIds = activeBoardIds();
    const targets = canvases.filter((rec) => historyQuery.isArchivedRecord(rec, activeIds));
    for (const rec of targets) {
      canvasStore.deleteCanvas(rec.id);
    }
    pruneOrphanAssetsSafely({ minAgeMs: 15000 });
    if (targets.length > 0) notifyChanged('clear-archived');
    return {
      ok: true,
      action: 'clear-archived',
      deletedCount: targets.length,
      message: targets.length > 0 ? `已清空 ${targets.length} 条已归档画布` : '当前没有可清理的已归档画布',
    };
  }

  async function archiveAllDesktop() {
    if (!pinManager || typeof pinManager.archiveAllBoards !== 'function') {
      return { ok: false, action: 'archive-all-desktop', error: '桌面画布管理器不可用' };
    }
    const res = await pinManager.archiveAllBoards();
    const archived = (res && res.archived) || 0;
    const discarded = (res && res.discarded) || 0;
    scheduleRetention(500);
    notifyChanged('archive-all');
    const parts = [];
    if (archived > 0) parts.push(`已归档 ${archived} 个桌面画布`);
    if (discarded > 0) parts.push(`已清理 ${discarded} 个空白板`);
    return {
      ok: true,
      action: 'archive-all-desktop',
      archived,
      discarded,
      message: parts.length ? `${parts.join('，')}，已释放窗口内存` : '当前桌面没有已打开的白板或贴图',
    };
  }

  function loadRenderData(id) {
    const rec = canvasStore.getCanvasMeta(id);
    if (!rec) return { ok: false, error: '未找到画布记录' };

    if (rec.kind === 'window') {
      const rawItems = store && typeof store.load === 'function' ? store.load(rec.storeKey) : [];
      const persistable = canvasStore.filterPersistable(rawItems);
      if (persistable.length === 0) return { ok: false, error: '该窗口标注无有效内容' };
      const norm = historyQuery.normalizeItemsForCanvas(persistable, {
        pad: 28,
        minWidth: 240,
        minHeight: 150,
        maxWidth: 1600,
        maxHeight: 1200,
        isWindowPreview: true,
        drawGeom,
      });
      const stampAssets = canvasStore.loadItemAssets(norm.items);
      return {
        ok: true,
        data: {
          id: rec.id,
          kind: 'window',
          surfaceKind: 'board',
          bgImage: null,
          bgColor: norm.bgColor,
          imageSize: null,
          canvasSize: norm.canvasSize,
          items: norm.items,
          stampAssets,
        },
      };
    }

    const items = canvasStore.loadBoardItems(id);
    const stampAssets = canvasStore.loadItemAssets(items);

    if (rec.kind === 'image') {
      const assetPath = canvasStore.getAssetPath(id);
      if (!assetPath) return { ok: false, error: '原图文件已丢失' };
      let pngBuf;
      try { pngBuf = fs.readFileSync(assetPath); } catch { return { ok: false, error: '无法读取原图文件' }; }
      if (!pngBuf || pngBuf.length === 0) return { ok: false, error: '原图文件为空' };
      return {
        ok: true,
        data: {
          id: rec.id,
          kind: 'image',
          surfaceKind: 'image',
          bgImage: 'data:image/png;base64,' + pngBuf.toString('base64'),
          bgColor: '#ffffff',
          imageSize: rec.imageSize || null,
          canvasSize: rec.canvasSize || { width: 320, height: 240 },
          items,
          stampAssets,
        },
      };
    }

    return {
      ok: true,
      data: {
        id: rec.id,
        kind: 'board',
        surfaceKind: 'board',
        bgImage: null,
        bgColor: '#ffffff',
        imageSize: null,
        canvasSize: rec.canvasSize || { width: 560, height: 400 },
        items,
        stampAssets,
      },
    };
  }

  // 渲染层补生成缩略图静默回存：严禁修改 updatedAt，也绝不触发 history:changed 全量重刷。
  function saveThumbFromRenderer(id, dataURL) {
    const buf = decodeDataUrlPng(dataURL);
    if (!id || !buf) return false;
    return canvasStore.saveThumb(id, buf, { touchUpdatedAt: false });
  }

  function saveUniquePngFile(pngBuffer, kind = 'board') {
    const dir = typeof shotsDir === 'function' ? shotsDir() : '.';
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const prefix = kind === 'image' ? 'PIN' : (kind === 'window' ? 'WIN' : 'WB');
    const base = `${prefix}_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}_${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
    let file = path.join(dir, `${base}.png`);
    let suffix = 1;
    while (fs.existsSync(file) && suffix < 1000) {
      file = path.join(dir, `${base}_${suffix}.png`);
      suffix++;
    }
    fs.writeFileSync(file, pngBuffer);
    return file;
  }

  function emitExportBuffer({ pngBuf, kind, mode }) {
    if (!pngBuf || pngBuf.length === 0) {
      return { ok: false, action: 'export', error: '导出图像数据无效' };
    }
    const label = kind === 'image' ? '贴图' : (kind === 'window' ? '窗口标注' : '白板');
    if (mode === 'copy' || mode === 'copy-and-save') {
      if (!clipboard || !nativeImage || typeof nativeImage.createFromBuffer !== 'function') {
        return { ok: false, action: 'export', error: '剪贴板服务不可用' };
      }
      const img = nativeImage.createFromBuffer(pngBuf);
      if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) {
        return { ok: false, action: 'export', error: '图片解码失败' };
      }
      clipboard.writeImage(img);
    }
    let file = null;
    if (mode === 'save' || mode === 'copy-and-save') {
      file = saveUniquePngFile(pngBuf, kind);
      const dir = path.dirname(file);
      if (typeof showShotNotice === 'function') {
        try {
          showShotNotice(
            mode === 'save' ? `已保存${label}图片` : `已复制${label}图片并保存 PNG`,
            `已保存到：${dir}\n点击打开所在文件夹`,
            dir
          );
        } catch { /* 系统禁用通知时忽略 */ }
      }
    }
    return {
      ok: true,
      action: 'export',
      mode,
      file,
      message: mode === 'copy' ? `已复制高清${label}图片到剪贴板` : `已保存${label} PNG 到截图文件夹`,
    };
  }

  // 无涂鸦纯图片贴图快捷直出：直接读原图磁盘 PNG，零解码编码损耗。
  function exportDirect(id, mode = 'copy') {
    const rec = canvasStore.getCanvasMeta(id);
    if (!rec || rec.kind !== 'image') {
      return { ok: false, action: 'export', error: '仅图片贴图支持原图直出' };
    }
    const assetPath = canvasStore.getAssetPath(id);
    if (!assetPath) return { ok: false, action: 'export', error: '原图文件已丢失' };
    let pngBuf;
    try { pngBuf = fs.readFileSync(assetPath); } catch { return { ok: false, action: 'export', error: '无法读取原图文件' }; }
    return emitExportBuffer({ pngBuf, kind: 'image', mode });
  }

  function exportDataUrl({ kind = 'board', mode = 'copy', dataURL = '' } = {}) {
    const pngBuf = decodeDataUrlPng(dataURL);
    if (!pngBuf) return { ok: false, action: 'export', error: '离屏导出数据无效' };
    return emitExportBuffer({ pngBuf, kind, mode });
  }

  function getWindow() {
    return historyWin && !historyWin.isDestroyed() ? historyWin : null;
  }

  return {
    openWindow,
    getWindow,
    isOwnWindow,
    syncWindowAnnotations,
    listHistory,
    getState,
    notifyChanged,
    getRetention,
    setRetention,
    runRetention,
    scheduleRetention,
    pruneOrphanAssetsSafely,
    collectAllReferencedItemAssets,
    openCanvas,
    convertWindowToBoard,
    renameCanvas,
    deleteCanvas,
    clearArchived,
    archiveAllDesktop,
    loadRenderData,
    saveThumbFromRenderer,
    exportDirect,
    exportDataUrl,
  };
}

module.exports = { createHistoryManager };
