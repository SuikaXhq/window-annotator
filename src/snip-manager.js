// 多屏定格区域截图会话管理器（工厂依赖注入，禁止顶层直接 require('electron')）。
// 负责防重入并发抓屏、Win32 顶层窗口采集与 DIP 换算、按屏无边框选区窗生命周期、多屏双向锁定及无损裁剪分发。
'use strict';

function createSnipManager({
  BrowserWindow,
  screen,
  desktopCapturer,
  screenCapture,
  clipboard,
  win32,
  shotGeom,
  snipGeom,
  pinManager,
  snipHtmlPath,
  saveShotImage,
  notifySavedShot,
  notify,
  getWindowFilterHwnds,
  getUiTheme,
} = {}) {
  let activeSession = null;

  function safeNotify(title, body) {
    if (typeof notify !== 'function') return;
    try {
      const n = notify({ title, body });
      if (n && typeof n.show === 'function') n.show();
    } catch { /* 系统通知被关闭时静默忽略 */ }
  }

  function closeSession(session = activeSession) {
    if (!session) return;
    session.cancelled = true;
    if (activeSession === session) activeSession = null;
    for (const entry of session.windows.values()) {
      if (entry && entry.win && !entry.win.isDestroyed()) {
        try { entry.win.destroy(); } catch { /* 忽略销毁异常 */ }
      }
    }
    session.windows.clear();
    session.captures.clear();
  }

  function collectDipWindows() {
    if (!win32 || typeof win32.enumVisibleWindows !== 'function') return [];
    let filter = { excludeHwnds: [], includeHwnds: [] };
    if (typeof getWindowFilterHwnds === 'function') {
      try { filter = getWindowFilterHwnds() || filter; } catch { /* 忽略 */ }
    }
    let raw = [];
    try {
      raw = win32.enumVisibleWindows(filter) || [];
    } catch {
      raw = [];
    }
    const out = [];
    for (const item of raw) {
      if (!item || !item.rect) continue;
      let dipRect = item.rect;
      if (screen && typeof screen.screenToDipRect === 'function') {
        try {
          const d = screen.screenToDipRect(null, item.rect);
          if (d && Number.isFinite(d.width) && Number.isFinite(d.height)) dipRect = d;
        } catch { /* 换算失败回退原值 */ }
      }
      out.push({
        x: Math.round(dipRect.x),
        y: Math.round(dipRect.y),
        width: Math.round(dipRect.width),
        height: Math.round(dipRect.height),
      });
    }
    return out;
  }

  async function start() {
    if (activeSession) return false;
    if (!BrowserWindow || !screen || (!screenCapture && !desktopCapturer)) return false;

    const displays = screen.getAllDisplays();
    if (!Array.isArray(displays) || displays.length === 0) {
      safeNotify('无法开始截图', '未检测到可用显示器');
      return false;
    }

    // 在异步抓屏前立即占位，防止用户连按快捷键重入或中途取消产生竞态
    const session = {
      captures: new Map(), // displayId -> { display, image }
      windows: new Map(),  // displayId -> { win, hwnd, display }
      lockedDisplayId: null,
      primaryFocusId: null,
      cancelled: false,
    };
    activeSession = session;

    try {
      const curPoint = screen.getCursorScreenPoint();
      const cursorDisp = screen.getDisplayNearestPoint(curPoint) || displays[0];
      session.primaryFocusId = cursorDisp.id;

      // 创建选区窗前先采集此刻真实可见窗口，避免把选区窗自己计入吸附列表
      const dipWindows = collectDipWindows();

      let capturedMap = null;
      if (screenCapture && typeof screenCapture.captureDisplays === 'function') {
        capturedMap = await screenCapture.captureDisplays(displays);
      } else {
        const maxPhysW = Math.max(1, ...displays.map((d) => Math.round((d.size.width || d.bounds.width) * (d.scaleFactor || 1))));
        const maxPhysH = Math.max(1, ...displays.map((d) => Math.round((d.size.height || d.bounds.height) * (d.scaleFactor || 1))));
        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: maxPhysW, height: maxPhysH },
        });
        if (!Array.isArray(sources) || sources.length === 0) {
          throw new Error('拿不到屏幕画面（可能被系统禁止截屏）');
        }
        capturedMap = new Map();
        for (let i = 0; i < displays.length; i++) {
          const disp = displays[i];
          const src = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[i] || sources[0];
          if (!src || !src.thumbnail || src.thumbnail.isEmpty()) {
            throw new Error('拿不到屏幕画面（可能被系统禁止截屏）');
          }
          capturedMap.set(disp.id, { display: disp, image: src.thumbnail });
        }
      }

      // 异步抓屏期间若会话已被取消（如 Esc / before-quit / 其它快捷键），直接安全中止
      if (activeSession !== session || session.cancelled) return false;

      for (const disp of displays) {
        const cap = capturedMap && capturedMap.get(disp.id);
        if (!cap || !cap.image || (typeof cap.image.isEmpty === 'function' && cap.image.isEmpty())) {
          throw new Error('拿不到屏幕画面（可能被系统禁止截屏）');
        }
        session.captures.set(disp.id, { display: disp, image: cap.image });
      }

      for (const disp of displays) {
        const cap = session.captures.get(disp.id);
        const localWindows = snipGeom.projectWindowsToDisplay(dipWindows, disp.bounds);
        // 末尾追加整屏兜底矩形，确保空白桌面区域悬停可一键选整屏
        localWindows.push({ x: 0, y: 0, width: disp.bounds.width, height: disp.bounds.height });

        const win = new BrowserWindow({
          x: disp.bounds.x,
          y: disp.bounds.y,
          width: disp.bounds.width,
          height: disp.bounds.height,
          minWidth: 1,
          minHeight: 1,
          frame: false,
          transparent: false,
          backgroundColor: '#000000',
          resizable: false,
          movable: false,
          minimizable: false,
          maximizable: false,
          skipTaskbar: true,
          hasShadow: false,
          fullscreenable: false,
          enableLargerThanScreen: true,
          type: 'toolbar',
          show: false,
          webPreferences: { nodeIntegration: true, contextIsolation: false },
        });
        win.setAlwaysOnTop(true, 'screen-saver');
        win.setMenu(null);

        let hwnd = null;
        try { hwnd = win.getNativeWindowHandle().readBigInt64LE(0); } catch { hwnd = null; }

        const entry = { win, hwnd, display: disp };
        session.windows.set(disp.id, entry);

        win.webContents.on('did-finish-load', () => {
          if (activeSession !== session || session.cancelled || win.isDestroyed()) return;
          const uiTheme = typeof getUiTheme === 'function' ? getUiTheme() : 'simple';
          win.webContents.send('snip-init', {
            displayId: disp.id,
            displayBounds: { ...disp.bounds },
            scaleFactor: disp.scaleFactor || 1,
            imageDataURL: cap.image.toDataURL(),
            imageSize: cap.image.getSize(),
            windows: localWindows,
            uiTheme,
          });
        });

        win.on('closed', () => {
          if (activeSession === session && !session.cancelled) {
            closeSession(session);
          }
        });

        win.loadFile(snipHtmlPath);
      }

      return true;
    } catch (err) {
      closeSession(session);
      safeNotify('无法开始区域截图', String((err && err.message) || err));
      return false;
    }
  }

  function findEntryBySender(sender) {
    if (!activeSession || !sender) return null;
    for (const [displayId, entry] of activeSession.windows.entries()) {
      if (entry.win && !entry.win.isDestroyed() && entry.win.webContents === sender) {
        return { displayId, entry };
      }
    }
    return null;
  }

  function handleReady(sender, payload) {
    const session = activeSession;
    if (!session || session.cancelled) return;
    const displayId = payload && payload.displayId !== undefined ? payload.displayId : null;
    const entry = displayId !== null ? session.windows.get(displayId) : (findEntryBySender(sender) || {}).entry;
    if (!entry || !entry.win || entry.win.isDestroyed()) return;

    // 防止 Windows 异构 DPI 屏下 resizable:false 锁死旧 minSize 导致副屏选区窗尺寸偏移
    entry.win.setMinimumSize(1, 1);
    entry.win.setBounds(entry.display.bounds);
    if (entry.display.id === session.primaryFocusId) {
      entry.win.show();
      entry.win.focus();
    } else {
      entry.win.showInactive();
    }
  }

  function handleHoverDisplay(sender, payload) {
    const session = activeSession;
    if (!session || session.cancelled || session.lockedDisplayId !== null) return;
    const found = findEntryBySender(sender);
    const displayId = (payload && payload.displayId !== undefined) ? payload.displayId : (found && found.displayId);
    if (displayId === null || displayId === undefined) return;
    const target = session.windows.get(displayId);
    if (!target || !target.win || target.win.isDestroyed()) return;

    target.win.focus();
    for (const [id, other] of session.windows.entries()) {
      if (id !== displayId && other.win && !other.win.isDestroyed()) {
        other.win.webContents.send('snip-clear-hover');
      }
    }
  }

  function handleLockDisplay(sender, payload) {
    const session = activeSession;
    if (!session || session.cancelled) return;
    const found = findEntryBySender(sender);
    const displayId = (payload && payload.displayId !== undefined) ? payload.displayId : (found && found.displayId);
    if (displayId === null || displayId === undefined) return;
    session.lockedDisplayId = displayId;
    for (const [id, other] of session.windows.entries()) {
      if (id !== displayId && other.win && !other.win.isDestroyed()) {
        other.win.webContents.send('snip-lock-state', { locked: true });
      }
    }
  }

  function handleUnlockDisplay(sender, payload) {
    const session = activeSession;
    if (!session || session.cancelled) return;
    const found = findEntryBySender(sender);
    const displayId = (payload && payload.displayId !== undefined) ? payload.displayId : (found && found.displayId);
    if (session.lockedDisplayId !== null && displayId !== null && session.lockedDisplayId !== displayId) return;
    session.lockedDisplayId = null;
    for (const [id, other] of session.windows.entries()) {
      if (id !== displayId && other.win && !other.win.isDestroyed()) {
        other.win.webContents.send('snip-lock-state', { locked: false });
      }
    }
  }

  function handleCopyColor(payload) {
    if (!payload || !payload.text) return;
    if (clipboard && typeof clipboard.writeText === 'function') {
      clipboard.writeText(String(payload.text));
    }
  }

  function handleAction(payload) {
    const session = activeSession;
    if (!session || session.cancelled || !payload || !payload.rect) return;
    const { displayId, action, rect } = payload;
    if (!rect || rect.width < 4 || rect.height < 4) return;

    const capture = session.captures.get(displayId);
    if (!capture || !capture.image) {
      closeSession(session);
      return;
    }

    const disp = capture.display;
    const fullImg = capture.image;
    // 先销毁全部选区窗并释放全屏缓存，避免选区窗遮挡新贴图或残留占用内存
    closeSession(session);

    try {
      const screenRect = {
        x: disp.bounds.x + rect.x,
        y: disp.bounds.y + rect.y,
        width: rect.width,
        height: rect.height,
      };
      const crop = shotGeom.cropRect(screenRect, disp.bounds, disp.size, fullImg.getSize());
      const cropped = fullImg.crop(crop);
      if (!cropped || cropped.isEmpty()) throw new Error('裁剪结果为空');

      if (action === 'pin') {
        if (pinManager && typeof pinManager.createImagePin === 'function') {
          pinManager.createImagePin({
            image: cropped,
            canvasSize: { width: Math.round(rect.width), height: Math.round(rect.height) },
            preferredBounds: {
              x: Math.round(screenRect.x),
              y: Math.round(screenRect.y),
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            },
            initialMode: 'view',
            inactive: false,
          });
        }
      } else if (action === 'copy') {
        if (clipboard && typeof clipboard.writeImage === 'function') {
          clipboard.writeImage(cropped);
        }
        safeNotify('已复制截图到剪贴板', `${Math.round(crop.width)} × ${Math.round(crop.height)} px`);
      } else if (action === 'save') {
        if (typeof saveShotImage === 'function') {
          const file = saveShotImage(cropped);
          if (typeof notifySavedShot === 'function') notifySavedShot(file, true);
        }
      }
    } catch (err) {
      safeNotify('截图处理失败', String((err && err.message) || err));
    }
  }

  function cancel() {
    closeSession(activeSession);
  }

  function isActive() {
    return !!activeSession && !activeSession.cancelled;
  }

  function isOwnWindow(hwnd) {
    if (!activeSession || hwnd === null || hwnd === undefined) return false;
    const sameFn = (win32 && typeof win32.same === 'function') ? win32.same : ((a, b) => BigInt(a) === BigInt(b));
    for (const entry of activeSession.windows.values()) {
      if (entry.hwnd !== null && entry.hwnd !== undefined && sameFn(entry.hwnd, hwnd)) return true;
    }
    return false;
  }

  function setTheme(theme) {
    if (!activeSession || activeSession.cancelled) return;
    const normalized = theme === 'glass' ? 'glass' : 'simple';
    for (const entry of activeSession.windows.values()) {
      if (entry && entry.win && !entry.win.isDestroyed()) {
        try { entry.win.webContents.send('ui-theme-updated', { theme: normalized }); } catch { /* 忽略 */ }
      }
    }
  }

  return {
    start,
    cancel,
    isActive,
    isOwnWindow,
    setTheme,
    handleReady,
    handleHoverDisplay,
    handleLockDisplay,
    handleUnlockDisplay,
    handleCopyColor,
    handleAction,
  };
}

module.exports = { createSnipManager };
