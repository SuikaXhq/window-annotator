// 区域截图选区器纯函数几何模块（无 Electron/DOM 依赖，主进程与渲染进程均可直接引用与单测）。
'use strict';

function clamp(lo, hi, v) {
  return Math.max(lo, Math.min(hi, v));
}

// 将虚拟桌面 DIP 顶层窗口列表裁剪并平移为指定显示器的本地 DIP 坐标，保留原有 Z 序。
function projectWindowsToDisplay(dipWindows, displayBounds, minEdge = 20) {
  if (!Array.isArray(dipWindows) || !displayBounds) return [];
  const dx = displayBounds.x || 0;
  const dy = displayBounds.y || 0;
  const dw = Math.max(0, displayBounds.width || 0);
  const dh = Math.max(0, displayBounds.height || 0);
  const out = [];

  for (const w of dipWindows) {
    if (!w) continue;
    const x0 = clamp(0, dw, Math.round((w.x || 0) - dx));
    const y0 = clamp(0, dh, Math.round((w.y || 0) - dy));
    const x1 = clamp(0, dw, Math.round((w.x || 0) + (w.width || 0) - dx));
    const y1 = clamp(0, dh, Math.round((w.y || 0) + (w.height || 0) - dy));
    const width = x1 - x0;
    const height = y1 - y0;
    if (width >= minEdge && height >= minEdge) {
      out.push({ x: x0, y: y0, width, height });
    }
  }
  return out;
}

// Z 序顶层优先命中检测：返回第一个包含点 (x, y) 的窗口矩形，无命中返回 null。
function hitTestWindow(windows, x, y) {
  if (!Array.isArray(windows)) return null;
  for (const w of windows) {
    if (!w) continue;
    if (x >= w.x && x < w.x + w.width && y >= w.y && y < w.y + w.height) {
      return { x: w.x, y: w.y, width: w.width, height: w.height };
    }
  }
  return null;
}

// 将任意方向拉框的起终点规范化为屏内合法矩形。
function normalizeRect(x0, y0, x1, y1, boundsSize) {
  const maxW = Math.max(0, (boundsSize && boundsSize.width) || 0);
  const maxH = Math.max(0, (boundsSize && boundsSize.height) || 0);
  const ax = clamp(0, maxW, Math.round(Math.min(x0, x1)));
  const ay = clamp(0, maxH, Math.round(Math.min(y0, y1)));
  const bx = clamp(0, maxW, Math.round(Math.max(x0, x1)));
  const by = clamp(0, maxH, Math.round(Math.max(y0, y1)));
  return { x: ax, y: ay, width: Math.max(0, bx - ax), height: Math.max(0, by - ay) };
}

// 平移选区矩形（保持宽高不变并钳制在屏幕边界内）。
function moveSelectionRect(startRect, dx, dy, boundsSize) {
  const maxW = Math.max(0, (boundsSize && boundsSize.width) || 0);
  const maxH = Math.max(0, (boundsSize && boundsSize.height) || 0);
  const width = clamp(0, maxW, Math.round(startRect.width));
  const height = clamp(0, maxH, Math.round(startRect.height));
  const x = clamp(0, Math.max(0, maxW - width), Math.round(startRect.x + dx));
  const y = clamp(0, Math.max(0, maxH - height), Math.round(startRect.y + dy));
  return { x, y, width, height };
}

// 八方向手柄微调选区（n/s/e/w/nw/ne/sw/se），钳制最小边长与屏幕边界防止翻转出屏。
function resizeSelectionRect(startRect, handle, dx, dy, boundsSize, minSize = 4) {
  const maxW = Math.max(minSize, (boundsSize && boundsSize.width) || 0);
  const maxH = Math.max(minSize, (boundsSize && boundsSize.height) || 0);
  const h = String(handle || '');

  let left = Math.round(startRect.x);
  let top = Math.round(startRect.y);
  let right = Math.round(startRect.x + startRect.width);
  let bottom = Math.round(startRect.y + startRect.height);

  if (h.includes('w')) left = clamp(0, right - minSize, Math.round(left + dx));
  if (h.includes('e')) right = clamp(left + minSize, maxW, Math.round(right + dx));
  if (h.includes('n')) top = clamp(0, bottom - minSize, Math.round(top + dy));
  if (h.includes('s')) bottom = clamp(top + minSize, maxH, Math.round(bottom + dy));

  return { x: left, y: top, width: right - left, height: bottom - top };
}

// 键盘方向键微调选区位置（1px 或 Shift 10px）。
function nudgeSelectionRect(rect, key, step, boundsSize) {
  const s = Math.max(1, Math.round(step || 1));
  if (key === 'ArrowLeft') return moveSelectionRect(rect, -s, 0, boundsSize);
  if (key === 'ArrowRight') return moveSelectionRect(rect, s, 0, boundsSize);
  if (key === 'ArrowUp') return moveSelectionRect(rect, 0, -s, boundsSize);
  if (key === 'ArrowDown') return moveSelectionRect(rect, 0, s, boundsSize);
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}

// 像素放大镜定位：默认放光标右下方，靠右/靠下自动翻转避让，并钳制留 8px 边距。
function placeMagnifier(cursor, panelSize, screenSize, gap = 18) {
  const margin = 8;
  const sw = (screenSize && screenSize.width) || 1280;
  const sh = (screenSize && screenSize.height) || 720;
  const pw = (panelSize && panelSize.width) || 140;
  const ph = (panelSize && panelSize.height) || 184;

  let x = Math.round(cursor.x + gap);
  let y = Math.round(cursor.y + gap);
  if (x + pw > sw - margin) x = Math.round(cursor.x - gap - pw);
  if (y + ph > sh - margin) y = Math.round(cursor.y - gap - ph);

  x = clamp(margin, Math.max(margin, sw - pw - margin), x);
  y = clamp(margin, Math.max(margin, sh - ph - margin), y);
  return { x, y };
}

// 悬浮操作栏定位：选区右下角下方 -> 选区右上角上方 -> 选区内部右下角（全屏兜底）。
function placeActionBar(selectionRect, barSize, screenSize, gap = 8) {
  const margin = 8;
  const sw = (screenSize && screenSize.width) || 1280;
  const sh = (screenSize && screenSize.height) || 720;
  const bw = (barSize && barSize.width) || 200;
  const bh = (barSize && barSize.height) || 36;

  const belowY = Math.round(selectionRect.y + selectionRect.height + gap);
  const aboveY = Math.round(selectionRect.y - bh - gap);
  let x = Math.round(selectionRect.x + selectionRect.width - bw);
  let y;

  if (belowY + bh <= sh - margin) {
    y = belowY;
  } else if (aboveY >= margin) {
    y = aboveY;
  } else {
    // 上下空间均不足（如全屏选区）时内嵌在选区右下角，内缩 10px
    x = Math.round(selectionRect.x + selectionRect.width - bw - 10);
    y = Math.round(selectionRect.y + selectionRect.height - bh - 10);
  }

  x = clamp(margin, Math.max(margin, sw - bw - margin), x);
  y = clamp(margin, Math.max(margin, sh - bh - margin), y);
  return { x, y };
}

// RGB/HEX 像素色值格式化（HEX 输出大写 #RRGGBB）。
function formatColor(r, g, b, mode = 'hex') {
  const rr = clamp(0, 255, Math.round(r || 0));
  const gg = clamp(0, 255, Math.round(g || 0));
  const bb = clamp(0, 255, Math.round(b || 0));
  if (mode === 'rgb') return `rgb(${rr}, ${gg}, ${bb})`;
  const h = (v) => v.toString(16).padStart(2, '0').toUpperCase();
  return `#${h(rr)}${h(gg)}${h(bb)}`;
}

module.exports = {
  projectWindowsToDisplay,
  hitTestWindow,
  normalizeRect,
  moveSelectionRect,
  resizeSelectionRect,
  nudgeSelectionRect,
  placeMagnifier,
  placeActionBar,
  formatColor,
};
