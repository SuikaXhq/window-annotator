'use strict';

function trayMenuWindowOptions() {
  return {
    width: 320,
    height: 340,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    opacity: 0,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    fullscreenable: false,
    type: 'toolbar',
  };
}

function createMenuBlurGuard({
  now = Date.now,
  hide,
  protectMs = 180,
} = {}) {
  let protectedUntil = 0;

  return {
    openRequested() {
      protectedUntil = now() + protectMs;
    },
    blurRequested() {
      if (now() < protectedUntil) return;
      hide();
    },
    dispose() {},
  };
}

function sameMenuSize(a, b) {
  return !!a && !!b && a.winW === b.winW && a.winH === b.winH;
}

function createMenuPresenter({ present } = {}) {
  let lastSize = null;
  let cursor = null;
  let open = false;
  let presentedSize = null;

  function presentIfNeeded(size) {
    if (!open || !size || sameMenuSize(size, presentedSize)) return;
    presentedSize = size;
    present(size, cursor);
  }

  return {
    sizeReported(size) {
      lastSize = size;
      presentIfNeeded(size);
    },
    openRequested(nextCursor, { deferUntilFreshSize = false } = {}) {
      open = true;
      cursor = nextCursor;
      presentedSize = null;
      if (deferUntilFreshSize) return;
      presentIfNeeded(lastSize);
    },
    closeRequested() {
      open = false;
      presentedSize = null;
    },
  };
}

function sameBounds(a, b) {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function createWarmMenuSurface({ win } = {}) {
  let warmed = false;
  let open = false;
  let bounds = null;

  return {
    warm() {
      if (warmed) return;
      win.setOpacity(0);
      win.setIgnoreMouseEvents(true);
      win.showInactive();
      warmed = true;
    },
    open(nextBounds) {
      if (!sameBounds(bounds, nextBounds)) {
        // resizable:false 窗口在 Windows Electron 下变更尺寸前重置 minSize(1,1)，防止动态行收起后锁死旧高度。
        if (typeof win.setMinimumSize === 'function') win.setMinimumSize(1, 1);
        win.setBounds(nextBounds);
        bounds = { ...nextBounds };
      }
      if (!warmed) this.warm();
      win.setIgnoreMouseEvents(false);
      win.setOpacity(1);
      open = true;
      win.focus();
    },
    close() {
      if (!warmed || !open) return;
      open = false;
      win.setOpacity(0);
      win.setIgnoreMouseEvents(true);
      if (win.isFocused()) win.blur();
    },
  };
}

// 协调托盘左键单击（延迟弹菜单）、左键双击（取消延迟菜单并直开历史画布库）与右键单击（立即弹菜单），
// 避免 Windows 双击时先触发单击弹窗抢焦点，并抑制双击紧随的尾随 click。
function createTrayClickHandler({
  now = Date.now,
  schedule = setTimeout,
  cancel = clearTimeout,
  delayMs = 240,
  onSingleClick,
  onDoubleClick,
  onRightClick,
} = {}) {
  let clickTimer = null;
  let suppressClickUntil = 0;

  function clearPending() {
    if (clickTimer !== null) {
      cancel(clickTimer);
      clickTimer = null;
    }
  }

  return {
    handleClick() {
      if (now() < suppressClickUntil) return;
      clearPending();
      clickTimer = schedule(() => {
        clickTimer = null;
        if (typeof onSingleClick === 'function') onSingleClick();
      }, delayMs);
    },
    handleDoubleClick() {
      clearPending();
      suppressClickUntil = now() + delayMs;
      if (typeof onDoubleClick === 'function') onDoubleClick();
    },
    handleRightClick() {
      clearPending();
      if (typeof onRightClick === 'function') onRightClick();
    },
    dispose() {
      clearPending();
    },
  };
}

module.exports = {
  trayMenuWindowOptions,
  createMenuBlurGuard,
  createMenuPresenter,
  createWarmMenuSurface,
  createTrayClickHandler,
};
