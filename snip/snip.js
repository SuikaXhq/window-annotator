// 单屏定格区域截图交互脚本（支持窗口智能吸附、11x11 像素放大镜取色、8 向微调与多屏协同）。
'use strict';
const { ipcRenderer } = require('electron');
const sg = require('../src/snip-geom');

const viewCanvas = document.getElementById('view-canvas');
const viewCtx = viewCanvas.getContext('2d');
const sizeBadge = document.getElementById('size-badge');
const magEl = document.getElementById('magnifier');
const magCanvas = document.getElementById('mag-canvas');
const magCtx = magCanvas.getContext('2d');
const magDimEl = document.getElementById('mag-dim');
const magSwatchEl = document.getElementById('mag-swatch');
const magColorEl = document.getElementById('mag-color');
const magHintEl = document.getElementById('mag-hint');
const actionBar = document.getElementById('action-bar');

// 离屏源码画布：按真实物理分辨率存储定格图像与像素缓存，供放大镜零延迟采样
const srcCanvas = document.createElement('canvas');
const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });

let displayId = null;
let displaySize = { width: window.innerWidth, height: window.innerHeight };
let scaleFactor = window.devicePixelRatio || 1;
let imageSize = { width: 1, height: 1 };
let srcImg = null;
let srcPixels = null; // ImageData
let snapWindows = [];

// 状态机：'idle' | 'dragging' | 'selected'
let state = 'idle';
let lockedByOther = false;
let hoveredRect = null;
let selection = null; // { x, y, width, height }（显示器本地 DIP）

let pointer = { x: -1, y: -1, inside: false };
let colorMode = 'hex'; // 'hex' | 'rgb'
let curColorText = '#000000';
let copiedTimer = null;

// 指针操作上下文：点击区分吸附 vs 拉框、拖动平移选区、8 向手柄微调
let op = null; // { kind: 'pending' | 'draw' | 'move' | 'resize', startX, startY, startRect, snapRect, handle }

const HANDLE_CURSORS = {
  nw: 'nwse-resize', se: 'nwse-resize',
  ne: 'nesw-resize', sw: 'nesw-resize',
  n: 'ns-resize', s: 'ns-resize',
  e: 'ew-resize', w: 'ew-resize',
};

function handlePoints(r) {
  const mx = r.x + r.width / 2;
  const my = r.y + r.height / 2;
  return [
    { id: 'nw', x: r.x, y: r.y },
    { id: 'n', x: mx, y: r.y },
    { id: 'ne', x: r.x + r.width, y: r.y },
    { id: 'e', x: r.x + r.width, y: my },
    { id: 'se', x: r.x + r.width, y: r.y + r.height },
    { id: 's', x: mx, y: r.y + r.height },
    { id: 'sw', x: r.x, y: r.y + r.height },
    { id: 'w', x: r.x, y: my },
  ];
}

function hitTestHandle(r, x, y, radius = 8) {
  if (!r) return null;
  for (const pt of handlePoints(r)) {
    if (Math.abs(x - pt.x) <= radius && Math.abs(y - pt.y) <= radius) return pt.id;
  }
  return null;
}

function pointInRect(r, x, y) {
  return !!r && x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
}

function isMagnifierVisible() {
  if (lockedByOther || !pointer.inside) return false;
  if (state === 'idle' || state === 'dragging') return true;
  if (state === 'selected' && op && op.kind === 'resize') return true;
  return false;
}

function dipToPhysical(val, axis) {
  const dispLen = axis === 'x' ? displaySize.width : displaySize.height;
  const imgLen = axis === 'x' ? imageSize.width : imageSize.height;
  if (!dispLen) return Math.round(val);
  return Math.round((val / dispLen) * imgLen);
}

function samplePixel(dipX, dipY) {
  if (!srcPixels) return { r: 0, g: 0, b: 0, px: 0, py: 0 };
  const px = Math.max(0, Math.min(imageSize.width - 1, dipToPhysical(dipX, 'x')));
  const py = Math.max(0, Math.min(imageSize.height - 1, dipToPhysical(dipY, 'y')));
  const idx = (py * imageSize.width + px) * 4;
  return {
    r: srcPixels.data[idx] || 0,
    g: srcPixels.data[idx + 1] || 0,
    b: srcPixels.data[idx + 2] || 0,
    px,
    py,
  };
}

function drawMagnifier() {
  if (!isMagnifierVisible() || !srcPixels) {
    magEl.hidden = true;
    return;
  }
  magEl.hidden = false;

  const { r, g, b, px, py } = samplePixel(pointer.x, pointer.y);
  const grid = 11;
  const half = 5;
  const cell = 12; // 11 * 12 = 132px

  magCtx.imageSmoothingEnabled = false;
  magCtx.fillStyle = '#111';
  magCtx.fillRect(0, 0, 132, 132);

  for (let gy = -half; gy <= half; gy++) {
    const sy = py + gy;
    if (sy < 0 || sy >= imageSize.height) continue;
    for (let gx = -half; gx <= half; gx++) {
      const sx = px + gx;
      if (sx < 0 || sx >= imageSize.width) continue;
      const idx = (sy * imageSize.width + sx) * 4;
      magCtx.fillStyle = `rgb(${srcPixels.data[idx]},${srcPixels.data[idx + 1]},${srcPixels.data[idx + 2]})`;
      magCtx.fillRect((gx + half) * cell, (gy + half) * cell, cell, cell);
    }
  }

  // 淡十字辅助线与中心像素亮框
  const centerPos = half * cell;
  magCtx.fillStyle = 'rgba(30, 136, 255, 0.22)';
  magCtx.fillRect(centerPos, 0, cell, 132);
  magCtx.fillRect(0, centerPos, 132, cell);

  magCtx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  magCtx.lineWidth = 1.5;
  magCtx.strokeRect(centerPos + 0.75, centerPos + 0.75, cell - 1.5, cell - 1.5);
  magCtx.strokeStyle = 'rgba(0, 0, 0, 0.65)';
  magCtx.lineWidth = 1;
  magCtx.strokeRect(centerPos - 0.5, centerPos - 0.5, cell + 1, cell + 1);

  const activeRect = selection || hoveredRect;
  if (activeRect && activeRect.width > 0 && activeRect.height > 0) {
    const pw = Math.max(1, dipToPhysical(activeRect.width, 'x'));
    const ph = Math.max(1, dipToPhysical(activeRect.height, 'y'));
    magDimEl.textContent = `${pw} × ${ph}`;
  } else {
    magDimEl.textContent = `${px}, ${py}`;
  }

  curColorText = sg.formatColor(r, g, b, colorMode);
  magSwatchEl.style.background = `rgb(${r}, ${g}, ${b})`;
  magColorEl.textContent = curColorText;

  const panelW = magEl.offsetWidth || 136;
  const panelH = magEl.offsetHeight || 192;
  const pos = sg.placeMagnifier(pointer, { width: panelW, height: panelH }, displaySize, 18);
  magEl.style.left = pos.x + 'px';
  magEl.style.top = pos.y + 'px';
}

function updateBadgesAndBar() {
  const activeRect = state === 'idle' ? hoveredRect : selection;
  if (!lockedByOther && activeRect && activeRect.width >= 2 && activeRect.height >= 2) {
    const pw = Math.max(1, dipToPhysical(activeRect.width, 'x'));
    const ph = Math.max(1, dipToPhysical(activeRect.height, 'y'));
    sizeBadge.textContent = `${pw} × ${ph}`;
    sizeBadge.hidden = false;
    const bw = sizeBadge.offsetWidth || 72;
    const bh = sizeBadge.offsetHeight || 22;
    const bx = Math.max(6, Math.min(displaySize.width - bw - 6, Math.round(activeRect.x)));
    const by = activeRect.y >= bh + 8 ? Math.round(activeRect.y - bh - 6) : Math.round(activeRect.y + 8);
    sizeBadge.style.left = bx + 'px';
    sizeBadge.style.top = by + 'px';
  } else {
    sizeBadge.hidden = true;
  }

  const showBar = !lockedByOther && state === 'selected' && selection && (!op || (op.kind !== 'move' && op.kind !== 'resize'));
  if (showBar) {
    actionBar.hidden = false;
    const bw = actionBar.offsetWidth || 184;
    const bh = actionBar.offsetHeight || 36;
    const pos = sg.placeActionBar(selection, { width: bw, height: bh }, displaySize, 8);
    actionBar.style.left = pos.x + 'px';
    actionBar.style.top = pos.y + 'px';
  } else {
    actionBar.hidden = true;
  }
}

function render() {
  if (!srcImg) return;
  const w = displaySize.width;
  const h = displaySize.height;
  const dpr = window.devicePixelRatio || scaleFactor || 1;
  const targetW = Math.max(1, Math.round(w * dpr));
  const targetH = Math.max(1, Math.round(h * dpr));
  if (viewCanvas.width !== targetW || viewCanvas.height !== targetH) {
    viewCanvas.width = targetW;
    viewCanvas.height = targetH;
  }

  viewCtx.save();
  viewCtx.setTransform(dpr, 0, 0, dpr, 0, 0);

  // 1) 定格底图
  viewCtx.drawImage(srcImg, 0, 0, w, h);

  // 2) 全屏暗色遮罩
  viewCtx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  viewCtx.fillRect(0, 0, w, h);

  // 3) 镂空亮出当前选区或悬停吸附窗口
  const activeRect = lockedByOther ? null : (state === 'idle' ? hoveredRect : selection);
  if (activeRect && activeRect.width > 0 && activeRect.height > 0) {
    viewCtx.save();
    viewCtx.beginPath();
    viewCtx.rect(activeRect.x, activeRect.y, activeRect.width, activeRect.height);
    viewCtx.clip();
    viewCtx.drawImage(srcImg, 0, 0, w, h);
    viewCtx.restore();

    // 高亮边框
    viewCtx.save();
    viewCtx.strokeStyle = state === 'idle' ? '#29a3ff' : '#1e88ff';
    viewCtx.lineWidth = state === 'idle' ? 2.5 : 2;
    viewCtx.strokeRect(activeRect.x + 0.5, activeRect.y + 0.5, Math.max(0, activeRect.width - 1), Math.max(0, activeRect.height - 1));
    viewCtx.restore();

    // 选中态绘制八方向微调圆点手柄
    if (state === 'selected') {
      for (const pt of handlePoints(activeRect)) {
        viewCtx.beginPath();
        viewCtx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
        viewCtx.fillStyle = '#ffffff';
        viewCtx.fill();
        viewCtx.lineWidth = 1.6;
        viewCtx.strokeStyle = '#1e88ff';
        viewCtx.stroke();
      }
    }
  }

  viewCtx.restore();
  updateBadgesAndBar();
  drawMagnifier();
}

function updateCursor() {
  if (lockedByOther) {
    document.body.style.cursor = 'default';
    return;
  }
  if (state === 'selected' && selection) {
    if (op && op.kind === 'move') {
      document.body.style.cursor = 'move';
      return;
    }
    if (op && op.kind === 'resize') {
      document.body.style.cursor = HANDLE_CURSORS[op.handle] || 'crosshair';
      return;
    }
    const h = hitTestHandle(selection, pointer.x, pointer.y);
    if (h) {
      document.body.style.cursor = HANDLE_CURSORS[h];
      return;
    }
    if (pointInRect(selection, pointer.x, pointer.y)) {
      document.body.style.cursor = 'move';
      return;
    }
  }
  document.body.style.cursor = 'crosshair';
}

function emitAction(action) {
  if (action === 'cancel') {
    ipcRenderer.send('snip-cancel');
    return;
  }
  if (!selection || selection.width < 4 || selection.height < 4) return;
  ipcRenderer.send('snip-action', {
    displayId,
    action,
    rect: {
      x: Math.round(selection.x),
      y: Math.round(selection.y),
      width: Math.round(selection.width),
      height: Math.round(selection.height),
    },
  });
}

function resetToIdle() {
  const wasLocked = state !== 'idle';
  state = 'idle';
  selection = null;
  op = null;
  if (wasLocked) ipcRenderer.send('snip-unlock-display', { displayId });
  if (pointer.inside) hoveredRect = sg.hitTestWindow(snapWindows, pointer.x, pointer.y);
  updateCursor();
  render();
}

// ---------- IPC 接收 ----------

function applyTheme(theme) {
  document.body.dataset.theme = theme === 'glass' ? 'glass' : 'simple';
}

ipcRenderer.on('snip-init', (_e, data) => {
  if (!data) return;
  applyTheme(data.uiTheme);
  displayId = data.displayId;
  displaySize = {
    width: (data.displayBounds && data.displayBounds.width) || window.innerWidth,
    height: (data.displayBounds && data.displayBounds.height) || window.innerHeight,
  };
  scaleFactor = data.scaleFactor || window.devicePixelRatio || 1;
  snapWindows = Array.isArray(data.windows) ? data.windows : [];
  state = 'idle';
  lockedByOther = false;
  hoveredRect = null;
  selection = null;
  op = null;

  const img = new Image();
  img.onload = () => {
    srcImg = img;
    imageSize = {
      width: (data.imageSize && data.imageSize.width) || img.naturalWidth || displaySize.width,
      height: (data.imageSize && data.imageSize.height) || img.naturalHeight || displaySize.height,
    };
    srcCanvas.width = imageSize.width;
    srcCanvas.height = imageSize.height;
    srcCtx.drawImage(img, 0, 0, imageSize.width, imageSize.height);
    try {
      srcPixels = srcCtx.getImageData(0, 0, imageSize.width, imageSize.height);
    } catch {
      srcPixels = null;
    }
    render();
    ipcRenderer.send('snip-ready', { displayId });
  };
  img.src = data.imageDataURL;
});

ipcRenderer.on('snip-clear-hover', () => {
  if (state === 'idle') {
    pointer.inside = false;
    hoveredRect = null;
    render();
  }
});

ipcRenderer.on('snip-lock-state', (_e, payload) => {
  lockedByOther = !!(payload && payload.locked);
  if (lockedByOther) {
    hoveredRect = null;
    selection = null;
    state = 'idle';
    op = null;
  }
  updateCursor();
  render();
});

ipcRenderer.on('ui-theme-updated', (_e, payload) => {
  if (payload && payload.theme) applyTheme(payload.theme);
});

// ---------- 鼠标交互 ----------

window.addEventListener('mouseenter', () => {
  pointer.inside = true;
  if (!lockedByOther && state === 'idle') {
    ipcRenderer.send('snip-hover-display', { displayId });
  }
});

window.addEventListener('mouseleave', () => {
  pointer.inside = false;
  if (state === 'idle' && !op) {
    hoveredRect = null;
    render();
  }
});

window.addEventListener('mousedown', (e) => {
  if (lockedByOther) return;
  if (e.target && e.target.closest && e.target.closest('#action-bar')) return;

  // 右键：已有选区/拉框中则撤销回 idle，idle 态直接退出截图（对标 Snipaste）
  if (e.button === 2) {
    e.preventDefault();
    if (state === 'selected' || state === 'dragging' || op) {
      resetToIdle();
    } else {
      ipcRenderer.send('snip-cancel');
    }
    return;
  }
  if (e.button !== 0) return;

  const x = e.clientX;
  const y = e.clientY;
  pointer = { x, y, inside: true };

  if (state === 'idle') {
    const snap = hoveredRect || sg.hitTestWindow(snapWindows, x, y);
    op = { kind: 'pending', startX: x, startY: y, snapRect: snap };
    return;
  }

  if (state === 'selected' && selection) {
    const h = hitTestHandle(selection, x, y);
    if (h) {
      op = { kind: 'resize', handle: h, startX: x, startY: y, startRect: { ...selection } };
      updateCursor();
      render();
      return;
    }
    if (pointInRect(selection, x, y)) {
      op = { kind: 'move', startX: x, startY: y, startRect: { ...selection } };
      updateCursor();
      render();
      return;
    }
    // 在选区外部按下左键：直接开始新一轮拉框
    op = { kind: 'pending', startX: x, startY: y, snapRect: null };
  }
});

window.addEventListener('mousemove', (e) => {
  if (lockedByOther) return;
  const x = e.clientX;
  const y = e.clientY;
  pointer = { x, y, inside: true };

  if (!op) {
    if (state === 'idle') {
      hoveredRect = sg.hitTestWindow(snapWindows, x, y);
      render();
    } else {
      updateCursor();
    }
    return;
  }

  if (op.kind === 'pending') {
    const dist = Math.hypot(x - op.startX, y - op.startY);
    if (dist >= 4) {
      op.kind = 'draw';
      state = 'dragging';
      ipcRenderer.send('snip-lock-display', { displayId });
      selection = sg.normalizeRect(op.startX, op.startY, x, y, displaySize);
      render();
    }
    return;
  }

  if (op.kind === 'draw') {
    selection = sg.normalizeRect(op.startX, op.startY, x, y, displaySize);
    render();
    return;
  }

  if (op.kind === 'move') {
    selection = sg.moveSelectionRect(op.startRect, x - op.startX, y - op.startY, displaySize);
    render();
    return;
  }

  if (op.kind === 'resize') {
    selection = sg.resizeSelectionRect(op.startRect, op.handle, x - op.startX, y - op.startY, displaySize, 4);
    render();
  }
});

window.addEventListener('mouseup', (e) => {
  if (lockedByOther || e.button !== 0 || !op) return;
  const curOp = op;
  op = null;

  if (curOp.kind === 'pending') {
    if (curOp.snapRect && curOp.snapRect.width >= 4 && curOp.snapRect.height >= 4) {
      selection = { ...curOp.snapRect };
      state = 'selected';
      ipcRenderer.send('snip-lock-display', { displayId });
    }
    updateCursor();
    render();
    return;
  }

  if (curOp.kind === 'draw') {
    if (selection && selection.width >= 4 && selection.height >= 4) {
      state = 'selected';
    } else {
      resetToIdle();
      return;
    }
    updateCursor();
    render();
    return;
  }

  if (curOp.kind === 'move' || curOp.kind === 'resize') {
    updateCursor();
    render();
  }
});

window.addEventListener('dblclick', (e) => {
  if (lockedByOther) return;
  if (e.target && e.target.closest && e.target.closest('#action-bar')) return;
  if (state === 'selected' && selection && pointInRect(selection, e.clientX, e.clientY)) {
    emitAction('pin');
  }
});

window.addEventListener('contextmenu', (e) => {
  e.preventDefault();
});

actionBar.addEventListener('click', (e) => {
  const btn = e.target && e.target.closest && e.target.closest('[data-action]');
  if (!btn) return;
  e.stopPropagation();
  emitAction(btn.dataset.action);
});

// ---------- 键盘交互 ----------

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.preventDefault();
    ipcRenderer.send('snip-cancel');
    return;
  }
  if (lockedByOther) return;

  // 仅在放大镜显示期间响应 Shift 切换色值格式与无修饰 C 键复制色值，避免与 selected 态 Ctrl+C / Shift+方向键冲突
  if (e.key === 'Shift' && !e.repeat && isMagnifierVisible()) {
    colorMode = colorMode === 'hex' ? 'rgb' : 'hex';
    drawMagnifier();
    return;
  }
  if (e.key.toLowerCase() === 'c' && !e.ctrlKey && !e.metaKey && !e.altKey && isMagnifierVisible()) {
    e.preventDefault();
    ipcRenderer.send('snip-copy-color', { text: curColorText });
    magHintEl.textContent = '已复制 ' + curColorText;
    magHintEl.classList.add('copied');
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
      magHintEl.textContent = 'C 复制 · Shift 切格式';
      magHintEl.classList.remove('copied');
    }, 800);
    return;
  }

  if (state === 'selected' && selection) {
    if (e.key === 'Enter') {
      e.preventDefault();
      emitAction('pin');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      emitAction('copy');
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      emitAction('save');
      return;
    }
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      selection = sg.nudgeSelectionRect(selection, e.key, e.shiftKey ? 10 : 1, displaySize);
      render();
    }
  }
});

// 暴露只读测试检查辅助（供 e2e-snip-pin 精准验证状态）
window.__snipDebug = () => ({
  state,
  lockedByOther,
  hoveredRect,
  selection,
  colorMode,
  curColorText,
  uiTheme: document.body.dataset.theme || '',
  magnifierVisible: !magEl.hidden,
  actionBarVisible: !actionBar.hidden,
});
