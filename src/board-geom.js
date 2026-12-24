// 独立悬浮白板纯几何计算模块（无 Electron/DOM 依赖，可直接跑 Node 单元测试）。
// 所有坐标与尺寸单位均为屏幕 DIP；逻辑纸面尺寸（canvasSize）与视图缩放倍率（zoom）分离。
'use strict';

const BOARD_PAD = 0;
const DEFAULT_CANVAS = { width: 560, height: 400 };
const MIN_CANVAS = { width: 220, height: 150 };
const MIN_WINDOW = { width: 180, height: 130 };
const IMAGE_MIN_EDGE = 4;
const IMAGE_MIN_WINDOW = { width: 80, height: 60 };
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 2.5;
const IMAGE_MIN_ZOOM = 0.2;
const IMAGE_MAX_ZOOM = 4.0;
const ZOOM_STEP = 0.1;
const CASCADE_STEP = 28;

function clamp(lo, hi, v) {
  return Math.max(lo, Math.min(hi, v));
}

// 有效缩放下界（白板）：确保缩放到最小时窗口宽高仍 >= MIN_WINDOW，避免窗口与纸面脱节出现透明空洞。
function effectiveMinZoom(canvasW, canvasH) {
  const cw = Math.max(MIN_CANVAS.width, Number(canvasW) || DEFAULT_CANVAS.width);
  const ch = Math.max(MIN_CANVAS.height, Number(canvasH) || DEFAULT_CANVAS.height);
  return Math.min(1, Math.max(MIN_ZOOM, MIN_WINDOW.width / cw, MIN_WINDOW.height / ch));
}

function clampZoom(zoom, canvasW, canvasH) {
  const lo = effectiveMinZoom(canvasW, canvasH);
  const z = Number.isFinite(zoom) ? zoom : 1;
  // 保留 4 位小数避免浮点尾数抖动
  return Math.round(clamp(lo, MAX_ZOOM, z) * 10000) / 10000;
}

// 图片贴图有效最小窗口：极小图标保持原尺寸不被强拉变形，大图最多缩到 80x60。
function effectiveImageMinWindow(canvasW, canvasH) {
  const cw = Math.max(IMAGE_MIN_EDGE, Math.round(Number(canvasW) || IMAGE_MIN_EDGE));
  const ch = Math.max(IMAGE_MIN_EDGE, Math.round(Number(canvasH) || IMAGE_MIN_EDGE));
  return {
    width: Math.min(IMAGE_MIN_WINDOW.width, cw),
    height: Math.min(IMAGE_MIN_WINDOW.height, ch),
  };
}

// 图片贴图有效缩放下界（0.2x ~ 4.0x，并保护极小图在 1x 时不被拉大）。
function effectiveImageMinZoom(canvasW, canvasH) {
  const cw = Math.max(IMAGE_MIN_EDGE, Number(canvasW) || IMAGE_MIN_EDGE);
  const ch = Math.max(IMAGE_MIN_EDGE, Number(canvasH) || IMAGE_MIN_EDGE);
  const minWin = effectiveImageMinWindow(cw, ch);
  return Math.min(1, Math.max(IMAGE_MIN_ZOOM, minWin.width / cw, minWin.height / ch));
}

function clampImageZoom(zoom, canvasW, canvasH) {
  const lo = effectiveImageMinZoom(canvasW, canvasH);
  const z = Number.isFinite(zoom) ? zoom : 1;
  return Math.round(clamp(lo, IMAGE_MAX_ZOOM, z) * 10000) / 10000;
}

function windowSizeFromCanvas(canvasW, canvasH, zoom = 1, minWindow = MIN_WINDOW) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const mw = (minWindow && minWindow.width) || MIN_WINDOW.width;
  const mh = (minWindow && minWindow.height) || MIN_WINDOW.height;
  return {
    width: Math.max(mw, Math.round(canvasW * z)),
    height: Math.max(mh, Math.round(canvasH * z)),
  };
}

// 把窗口矩形钳制回目标显示器工作区内（外接屏拔出或分辨率变化时防失联）。
function clampBoundsToWorkArea(bounds, workArea) {
  if (!workArea) return { ...bounds };
  const width = Math.max(MIN_WINDOW.width, Math.min(Math.round(bounds.width), Math.max(MIN_WINDOW.width, workArea.width)));
  const height = Math.max(MIN_WINDOW.height, Math.min(Math.round(bounds.height), Math.max(MIN_WINDOW.height, workArea.height)));
  const minX = workArea.x;
  const maxX = Math.max(minX, workArea.x + workArea.width - width);
  const minY = workArea.y;
  const maxY = Math.max(minY, workArea.y + workArea.height - height);
  return {
    x: Math.round(clamp(minX, maxX, bounds.x)),
    y: Math.round(clamp(minY, maxY, bounds.y)),
    width,
    height,
  };
}

// 计算新白板的初始弹出矩形：默认在鼠标所在显示器工作区居中，若有同位置白板则按阶梯错开。
function initialBoardBounds(_cursor, workArea, existingBoundsList = [], canvasSize = DEFAULT_CANVAS) {
  const wa = workArea || { x: 0, y: 0, width: 1280, height: 800 };
  const width = Math.min(canvasSize.width, Math.max(MIN_WINDOW.width, wa.width));
  const height = Math.min(canvasSize.height, Math.max(MIN_WINDOW.height, wa.height));
  let x = Math.round(wa.x + (wa.width - width) / 2);
  let y = Math.round(wa.y + (wa.height - height) / 2);

  const list = Array.isArray(existingBoundsList) ? existingBoundsList : [];
  for (let step = 0; step < 12; step++) {
    const collided = list.some((b) => b && Math.abs(b.x - x) < 12 && Math.abs(b.y - y) < 12);
    if (!collided) break;
    x += CASCADE_STEP;
    y += CASCADE_STEP;
    if (x + width > wa.x + wa.width || y + height > wa.y + wa.height) {
      x = wa.x + 32 + ((step * CASCADE_STEP) % Math.max(1, wa.width - width - 32));
      y = wa.y + 32 + ((step * CASCADE_STEP) % Math.max(1, wa.height - height - 32));
    }
  }
  return clampBoundsToWorkArea({ x, y, width, height }, wa);
}

// 拖动移动：基于起点光标与当前光标的绝对差值计算目标矩形，杜绝逐帧误差累加。
function computeMoveBounds(startBounds, startCursor, curCursor) {
  const dx = Math.round((curCursor.x || 0) - (startCursor.x || 0));
  const dy = Math.round((curCursor.y || 0) - (startCursor.y || 0));
  return {
    x: Math.round(startBounds.x + dx),
    y: Math.round(startBounds.y + dy),
    width: Math.round(startBounds.width),
    height: Math.round(startBounds.height),
  };
}

// 拖边拉伸扩缩纸面：
// - 以逻辑下界 minCanvas = max(MIN_CANVAS, ceil(MIN_WINDOW / zoom)) 反算新逻辑纸面，再把窗口吸附到 round(canvas * zoom)，
//   严格保证 bounds === round(canvasSize * zoom) 且 zoom >= effectiveMinZoom。
// - 拖左/上边时锚定右/底边，同时产出逻辑坐标平移量 shiftX / shiftY，保证原涂鸦在屏幕原地不动。
function computeResizeResult({ edge, startBounds, startCanvasSize, zoom = 1, startCursor, curCursor }) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const dx = (curCursor.x || 0) - (startCursor.x || 0);
  const dy = (curCursor.y || 0) - (startCursor.y || 0);
  const e = String(edge || '');

  const hasW = e.includes('w');
  const hasE = e.includes('e');
  const hasN = e.includes('n');
  const hasS = e.includes('s');

  const minCanvasW = Math.max(MIN_CANVAS.width, Math.ceil(MIN_WINDOW.width / z));
  const minCanvasH = Math.max(MIN_CANVAS.height, Math.ceil(MIN_WINDOW.height / z));

  let nextCanvasW = startCanvasSize.width;
  let nextCanvasH = startCanvasSize.height;
  let nextX = Math.round(startBounds.x);
  let nextY = Math.round(startBounds.y);
  let nextW = Math.round(startBounds.width);
  let nextH = Math.round(startBounds.height);
  let shiftX = 0;
  let shiftY = 0;

  if (hasW || hasE) {
    const rawW = hasW ? (startBounds.width - dx) : (startBounds.width + dx);
    nextCanvasW = Math.max(minCanvasW, Math.round(rawW / z));
    nextW = Math.round(nextCanvasW * z);
    if (hasW) {
      nextX = Math.round(startBounds.x + startBounds.width) - nextW;
      shiftX = nextCanvasW - startCanvasSize.width;
    }
  }

  if (hasN || hasS) {
    const rawH = hasN ? (startBounds.height - dy) : (startBounds.height + dy);
    nextCanvasH = Math.max(minCanvasH, Math.round(rawH / z));
    nextH = Math.round(nextCanvasH * z);
    if (hasN) {
      nextY = Math.round(startBounds.y + startBounds.height) - nextH;
      shiftY = nextCanvasH - startCanvasSize.height;
    }
  }

  return {
    bounds: { x: nextX, y: nextY, width: nextW, height: nextH },
    canvasSize: { width: nextCanvasW, height: nextCanvasH },
    shiftX,
    shiftY,
  };
}

// 宽松屏内保留（用于滚轮缩放）：避免把靠边/半出屏的画布猛拽回屏内造成跳动，同时确保至少保留一小块可抓区域。
function keepPartiallyInWorkArea(bounds, workArea, minWindow = MIN_WINDOW) {
  if (!workArea) return { ...bounds };
  const mw = (minWindow && minWindow.width) || MIN_WINDOW.width;
  const mh = (minWindow && minWindow.height) || MIN_WINDOW.height;
  const width = Math.max(mw, Math.round(bounds.width));
  const height = Math.max(mh, Math.round(bounds.height));
  const keepW = Math.min(80, width);
  const keepH = Math.min(60, height);
  const minX = workArea.x + keepW - width;
  const maxX = workArea.x + workArea.width - keepW;
  const minY = workArea.y + keepH - height;
  const maxY = workArea.y + workArea.height - keepH;
  return {
    x: Math.round(clamp(minX, maxX, bounds.x)),
    y: Math.round(clamp(minY, maxY, bounds.y)),
    width,
    height,
  };
}

// 纯位置钳制（专用于图片贴图重启恢复与定位）：保持等比宽高绝不单边压扁；
// 窗口小于工作区时钳入工作区内，极端长图单边超出工作区时退化为保留最小可抓区。
function positionBoundsInWorkArea(bounds, workArea) {
  if (!workArea) return { ...bounds };
  const width = Math.max(IMAGE_MIN_EDGE, Math.round(bounds.width));
  const height = Math.max(IMAGE_MIN_EDGE, Math.round(bounds.height));
  let x;
  if (width <= workArea.width) {
    x = clamp(workArea.x, workArea.x + workArea.width - width, bounds.x);
  } else {
    const keepW = Math.min(80, width);
    x = clamp(workArea.x + keepW - width, workArea.x + workArea.width - keepW, bounds.x);
  }
  let y;
  if (height <= workArea.height) {
    y = clamp(workArea.y, workArea.y + workArea.height - height, bounds.y);
  } else {
    const keepH = Math.min(60, height);
    y = clamp(workArea.y + keepH - height, workArea.y + workArea.height - keepH, bounds.y);
  }
  return { x: Math.round(x), y: Math.round(y), width, height };
}

// 图片贴图八方向拉边等比缩放：
// - canvasSize 始终固定不变，shiftX/shiftY 恒为 0；
// - 单边拉动按该轴算 zoom 并锚定对边、另一轴居中锚定；
// - 四角拉动按对角线向量正交投影算 zoom 并严格锚定对角，连续平滑无突变。
function computeAspectResizeResult({ edge, startBounds, canvasSize, startZoom = 1, startCursor, curCursor }) {
  const cw = Math.max(IMAGE_MIN_EDGE, Number(canvasSize && canvasSize.width) || startBounds.width);
  const ch = Math.max(IMAGE_MIN_EDGE, Number(canvasSize && canvasSize.height) || startBounds.height);
  const dx = (curCursor.x || 0) - (startCursor.x || 0);
  const dy = (curCursor.y || 0) - (startCursor.y || 0);
  const e = String(edge || '');

  const hasW = e.includes('w');
  const hasE = e.includes('e');
  const hasN = e.includes('n');
  const hasS = e.includes('s');
  const hasH = hasW || hasE;
  const hasV = hasN || hasS;

  const rawW = hasW ? (startBounds.width - dx) : (hasE ? (startBounds.width + dx) : startBounds.width);
  const rawH = hasN ? (startBounds.height - dy) : (hasS ? (startBounds.height + dy) : startBounds.height);

  let rawZoom = startZoom;
  if (hasH && !hasV) {
    rawZoom = rawW / cw;
  } else if (hasV && !hasH) {
    rawZoom = rawH / ch;
  } else if (hasH && hasV) {
    rawZoom = (rawW * cw + rawH * ch) / (cw * cw + ch * ch);
  }

  const zoom = clampImageZoom(rawZoom, cw, ch);
  const nextW = Math.max(IMAGE_MIN_EDGE, Math.round(cw * zoom));
  const nextH = Math.max(IMAGE_MIN_EDGE, Math.round(ch * zoom));

  let nextX;
  if (hasW) nextX = Math.round(startBounds.x + startBounds.width) - nextW;
  else if (hasE) nextX = Math.round(startBounds.x);
  else nextX = Math.round(startBounds.x + (startBounds.width - nextW) / 2);

  let nextY;
  if (hasN) nextY = Math.round(startBounds.y + startBounds.height) - nextH;
  else if (hasS) nextY = Math.round(startBounds.y);
  else nextY = Math.round(startBounds.y + (startBounds.height - nextH) / 2);

  return {
    bounds: { x: nextX, y: nextY, width: nextW, height: nextH },
    canvasSize: { width: cw, height: ch },
    zoom,
    shiftX: 0,
    shiftY: 0,
  };
}

// 图片贴图初始弹出定位：
// - 区域截图原地贴图（传 preferredBounds）：zoom=1 贴回原位，防飞出但不单边压扁；
// - 剪贴板图片贴图：按工作区 80% 自动计算适配缩放，居中并按阶梯步长避让已有窗口。
function initialImagePinBounds({ canvasSize, workArea, existingBoundsList = [], preferredBounds = null }) {
  const wa = workArea || { x: 0, y: 0, width: 1280, height: 800 };
  const cw = Math.max(IMAGE_MIN_EDGE, Math.round((canvasSize && canvasSize.width) || 320));
  const ch = Math.max(IMAGE_MIN_EDGE, Math.round((canvasSize && canvasSize.height) || 240));
  const minWin = effectiveImageMinWindow(cw, ch);

  if (preferredBounds) {
    const raw = {
      x: Math.round(preferredBounds.x),
      y: Math.round(preferredBounds.y),
      width: Math.max(minWin.width, Math.round(preferredBounds.width || cw)),
      height: Math.max(minWin.height, Math.round(preferredBounds.height || ch)),
    };
    return {
      zoom: 1,
      bounds: keepPartiallyInWorkArea(raw, wa, minWin),
    };
  }

  const fitZoom = Math.min(1, (wa.width * 0.8) / cw, (wa.height * 0.8) / ch);
  const zoom = clampImageZoom(fitZoom, cw, ch);
  const width = Math.max(minWin.width, Math.round(cw * zoom));
  const height = Math.max(minWin.height, Math.round(ch * zoom));

  let x = Math.round(wa.x + (wa.width - width) / 2);
  let y = Math.round(wa.y + (wa.height - height) / 2);
  const list = Array.isArray(existingBoundsList) ? existingBoundsList : [];
  for (let step = 0; step < 12; step++) {
    const collided = list.some((b) => b && Math.abs(b.x - x) < 12 && Math.abs(b.y - y) < 12);
    if (!collided) break;
    x += CASCADE_STEP;
    y += CASCADE_STEP;
    if (x + width > wa.x + wa.width || y + height > wa.y + wa.height) {
      x = wa.x + 32 + ((step * CASCADE_STEP) % Math.max(1, wa.width - width - 32));
      y = wa.y + 32 + ((step * CASCADE_STEP) % Math.max(1, wa.height - height - 32));
    }
  }
  return {
    zoom,
    bounds: positionBoundsInWorkArea({ x, y, width, height }, wa),
  };
}

// 剪贴板纯文本卡片自适应布局：规范化换行与 2000 字上限，按字符宽估算画布尺寸并透传 noteItem.maxWidth。
function computeTextCardLayout(rawText, workArea) {
  const wa = workArea || { x: 0, y: 0, width: 1280, height: 800 };
  const cleaned = String(rawText || '')
    .replace(/\r\n?/g, '\n')
    .replace(/^\s*\n+|\n+\s*$/g, '')
    .trim();
  const text = cleaned.length > 2000 ? cleaned.slice(0, 2000) : cleaned;

  const fontSize = 17;
  const lineHeight = Math.ceil(fontSize * 1.38);
  const maxCardW = Math.max(300, Math.min(640, wa.width - 80));
  const maxCardH = Math.max(150, Math.min(460, wa.height - 80));

  const lines = text.split('\n');
  let longestPx = 0;
  for (const line of lines) {
    let w = 0;
    for (const ch of line) {
      // 中日韩等宽字符按 1.02*fontSize，ASCII 半角字符按 0.58*fontSize 估算
      w += ch.charCodeAt(0) > 127 ? fontSize * 1.02 : fontSize * 0.58;
    }
    if (w > longestPx) longestPx = w;
  }

  const cardW = Math.round(clamp(300, maxCardW, longestPx + 56));
  const noteMaxWidth = Math.max(120, cardW - 36);
  const innerTextW = Math.max(80, noteMaxWidth - 12);

  let wrappedLines = 0;
  for (const line of lines) {
    if (!line) {
      wrappedLines += 1;
      continue;
    }
    let curW = 0;
    let count = 1;
    for (const ch of line) {
      const cw = ch.charCodeAt(0) > 127 ? fontSize * 1.02 : fontSize * 0.58;
      if (curW > 0 && curW + cw > innerTextW) {
        count += 1;
        curW = cw;
      } else {
        curW += cw;
      }
    }
    wrappedLines += count;
  }

  const cardH = Math.round(clamp(150, maxCardH, wrappedLines * lineHeight + 48));
  return {
    canvasSize: { width: cardW, height: cardH },
    noteItem: {
      id: 1,
      type: 'note',
      color: 'neutral',
      x: 18,
      y: 16,
      text,
      size: fontSize,
      rot: 0,
      scale: 1,
      maxWidth: noteMaxWidth,
    },
  };
}

// 查看态滚轮缩放（同时支持白板与图片贴图）：
// - 默认锚定窗口左上角（仅改宽高、不改 x/y，规避 Windows DWM 移动旧帧纹理造成的 1 帧跳动）；
// - 传入 cursor 时，仅当持续缩小导致右/下边逼近光标才最小幅度跟进，避免画布从鼠标底下溜走；
// - 显式传入 anchorCenter 时按指定浮点中心缩放；边界仅做防飞出保护，不强拽靠边画布。
function computeZoomBounds({ bounds, canvasSize, nextZoom, workArea, cursor, anchorCenter, kind = 'board' }) {
  const isImage = kind === 'image';
  const z = isImage
    ? clampImageZoom(nextZoom, canvasSize.width, canvasSize.height)
    : clampZoom(nextZoom, canvasSize.width, canvasSize.height);
  const minWin = isImage ? effectiveImageMinWindow(canvasSize.width, canvasSize.height) : MIN_WINDOW;
  const nextW = Math.max(minWin.width, Math.round(canvasSize.width * z));
  const nextH = Math.max(minWin.height, Math.round(canvasSize.height * z));

  let nextX = Math.round(bounds.x);
  let nextY = Math.round(bounds.y);

  if (anchorCenter && Number.isFinite(anchorCenter.x) && Number.isFinite(anchorCenter.y)) {
    nextX = Math.round(anchorCenter.x - nextW / 2);
    nextY = Math.round(anchorCenter.y - nextH / 2);
  } else if (cursor && Number.isFinite(cursor.x) && Number.isFinite(cursor.y)) {
    const padX = Math.min(20, Math.floor(nextW / 4));
    const padY = Math.min(20, Math.floor(nextH / 4));
    if (cursor.x >= bounds.x && cursor.x <= bounds.x + bounds.width && cursor.x > nextX + nextW - padX) {
      nextX = Math.round(cursor.x - nextW + padX);
    }
    if (cursor.y >= bounds.y && cursor.y <= bounds.y + bounds.height && cursor.y > nextY + nextH - padY) {
      nextY = Math.round(cursor.y - nextH + padY);
    }
  }

  const raw = { x: nextX, y: nextY, width: nextW, height: nextH };
  return {
    zoom: z,
    bounds: workArea ? keepPartiallyInWorkArea(raw, workArea, minWin) : raw,
  };
}

module.exports = {
  BOARD_PAD,
  DEFAULT_CANVAS,
  MIN_CANVAS,
  MIN_WINDOW,
  IMAGE_MIN_EDGE,
  IMAGE_MIN_WINDOW,
  MIN_ZOOM,
  MAX_ZOOM,
  IMAGE_MIN_ZOOM,
  IMAGE_MAX_ZOOM,
  ZOOM_STEP,
  CASCADE_STEP,
  effectiveMinZoom,
  clampZoom,
  effectiveImageMinWindow,
  effectiveImageMinZoom,
  clampImageZoom,
  windowSizeFromCanvas,
  clampBoundsToWorkArea,
  keepPartiallyInWorkArea,
  positionBoundsInWorkArea,
  initialBoardBounds,
  initialImagePinBounds,
  computeTextCardLayout,
  computeMoveBounds,
  computeResizeResult,
  computeAspectResizeResult,
  computeZoomBounds,
};
