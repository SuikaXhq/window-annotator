// 独立悬浮白板纯几何计算模块（无 Electron/DOM 依赖，可直接跑 Node 单元测试）。
// 所有坐标与尺寸单位均为屏幕 DIP；逻辑纸面尺寸（canvasSize）与视图缩放倍率（zoom）分离。
'use strict';

const BOARD_PAD = 0;
const DEFAULT_CANVAS = { width: 560, height: 400 };
const MIN_CANVAS = { width: 220, height: 150 };
const MIN_WINDOW = { width: 180, height: 130 };
const MIN_ZOOM = 0.35;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 0.1;
const CASCADE_STEP = 28;

function clamp(lo, hi, v) {
  return Math.max(lo, Math.min(hi, v));
}

// 有效缩放下界：确保缩放到最小时窗口宽高仍 >= MIN_WINDOW，避免窗口与纸面脱节出现透明空洞。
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

function windowSizeFromCanvas(canvasW, canvasH, zoom = 1) {
  const z = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return {
    width: Math.max(MIN_WINDOW.width, Math.round(canvasW * z)),
    height: Math.max(MIN_WINDOW.height, Math.round(canvasH * z)),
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

// 宽松屏内保留（用于滚轮缩放）：避免把靠边/半出屏的白板猛拽回屏内造成跳动，同时确保至少保留一小块可抓区域。
function keepPartiallyInWorkArea(bounds, workArea) {
  if (!workArea) return { ...bounds };
  const width = Math.max(MIN_WINDOW.width, Math.round(bounds.width));
  const height = Math.max(MIN_WINDOW.height, Math.round(bounds.height));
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

// 查看态滚轮缩放：
// - 默认锚定窗口左上角（仅改宽高、不改 x/y，规避 Windows DWM 移动旧帧纹理造成的 1 帧跳动）；
// - 传入 cursor 时，仅当持续缩小导致右/下边逼近光标才最小幅度跟进，避免白板从鼠标底下溜走；
// - 显式传入 anchorCenter 时按指定浮点中心缩放；边界仅做防飞出保护，不强拽靠边白板。
function computeZoomBounds({ bounds, canvasSize, nextZoom, workArea, cursor, anchorCenter }) {
  const z = clampZoom(nextZoom, canvasSize.width, canvasSize.height);
  const nextW = Math.round(canvasSize.width * z);
  const nextH = Math.round(canvasSize.height * z);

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
    bounds: workArea ? keepPartiallyInWorkArea(raw, workArea) : raw,
  };
}

module.exports = {
  BOARD_PAD,
  DEFAULT_CANVAS,
  MIN_CANVAS,
  MIN_WINDOW,
  MIN_ZOOM,
  MAX_ZOOM,
  ZOOM_STEP,
  CASCADE_STEP,
  effectiveMinZoom,
  clampZoom,
  windowSizeFromCanvas,
  clampBoundsToWorkArea,
  keepPartiallyInWorkArea,
  initialBoardBounds,
  computeMoveBounds,
  computeResizeResult,
  computeZoomBounds,
};
