// 共享矢量绘图纯函数几何内核（双端 IIFE：同时挂载 window.WADrawGeom 与 module.exports，零 Electron/DOM 依赖）。
// 职责：双风格路径生成、粗细与对比配色、Shift 约束、精准点/圆命中、精确橡皮裁剪、scale 烘焙、控制点编辑与序号递增。
(function () {
  'use strict';

  const WIDTH_PRESETS = {
    s: { stroke: 2, hl: 12, note: 14, step: 12 },
    m: { stroke: 3, hl: 16, note: 19, step: 14 },
    l: { stroke: 5, hl: 22, note: 26, step: 18 },
    xl: { stroke: 8, hl: 30, note: 36, step: 22 },
  };
  const PRESET_ORDER = ['s', 'm', 'l', 'xl'];

  const LEGACY_STROKE_WIDTHS = {
    pen: 2.6,
    arrow: 2.4,
    rect: 2.6,
    line: 2.6,
    ellipse: 2.6,
    hl: 16,
    ruler: 1.6,
  };

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function effectiveStyle(item) {
    return item && item.style === 'clean' ? 'clean' : 'sketch';
  }

  function strokeWidthOf(item) {
    if (item && Number.isFinite(item.strokeWidth) && item.strokeWidth > 0) return item.strokeWidth;
    const t = item && item.type;
    return LEGACY_STROKE_WIDTHS[t] || 2.6;
  }

  function widthForPreset(preset, type) {
    const p = WIDTH_PRESETS[preset] || WIDTH_PRESETS.m;
    if (type === 'hl') return p.hl;
    if (type === 'note') return p.note;
    if (type === 'step') return p.step;
    return p.stroke;
  }

  function presetForItem(item) {
    if (!item) return 'm';
    const type = item.type;
    let val;
    let field;
    if (type === 'hl') { val = strokeWidthOf(item); field = 'hl'; }
    else if (type === 'note') { val = Number.isFinite(item.size) ? item.size : 19; field = 'note'; }
    else if (type === 'step') { val = Number.isFinite(item.radius) ? item.radius : 14; field = 'step'; }
    else if (type === 'pen' || type === 'line' || type === 'arrow' || type === 'rect' || type === 'ellipse') {
      val = strokeWidthOf(item);
      field = 'stroke';
    } else {
      return null;
    }
    let best = 'm';
    let bestDiff = Infinity;
    for (const k of PRESET_ORDER) {
      const diff = Math.abs(WIDTH_PRESETS[k][field] - val);
      if (diff < bestDiff) { bestDiff = diff; best = k; }
    }
    return best;
  }

  function itemSupportsColor(item) {
    if (!item) return false;
    return item.type !== 'stamp' && item.type !== 'loupe';
  }

  function itemSupportsStyle(item) {
    if (!item) return false;
    return item.type === 'line' || item.type === 'arrow' || item.type === 'rect' || item.type === 'ellipse' || item.type === 'note';
  }

  function itemSupportsWidth(item) {
    if (!item) return false;
    return item.type === 'pen' || item.type === 'line' || item.type === 'arrow'
      || item.type === 'rect' || item.type === 'ellipse' || item.type === 'hl'
      || item.type === 'note' || item.type === 'step';
  }

  // 解析 HEX/RGB 颜色并返回相对亮度（0..1），用于自动切换序号气泡文字与描边对比色。
  function colorLuminance(cssColor) {
    const s = String(cssColor || '').trim();
    let r = 61, g = 61, b = 64;
    const hex6 = s.match(/^#([0-9a-f]{6})$/i);
    const hex3 = s.match(/^#([0-9a-f]{3})$/i);
    const rgb = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (hex6) {
      const n = parseInt(hex6[1], 16);
      r = (n >> 16) & 255; g = (n >> 8) & 255; b = n & 255;
    } else if (hex3) {
      r = parseInt(hex3[1][0] + hex3[1][0], 16);
      g = parseInt(hex3[1][1] + hex3[1][1], 16);
      b = parseInt(hex3[1][2] + hex3[1][2], 16);
    } else if (rgb) {
      r = Number(rgb[1]); g = Number(rgb[2]); b = Number(rgb[3]);
    }
    const lin = (c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function stepContrast(cssColor) {
    const isLight = colorLuminance(cssColor) > 0.72;
    return isLight
      ? { text: '#18181b', ring: 'rgba(24,24,27,0.45)', isLight: true }
      : { text: '#ffffff', ring: '#ffffff', isLight: false };
  }

  function stepFontSize(number, radius) {
    const r = Number.isFinite(radius) && radius > 0 ? radius : 14;
    const digits = String(Math.max(1, Math.round(Number(number) || 1))).length;
    if (digits >= 3) return +(r * 0.72).toFixed(2);
    if (digits === 2) return +(r * 0.88).toFixed(2);
    return +(r * 1.05).toFixed(2);
  }

  function nextStepNumber(items) {
    let maxNum = 0;
    if (Array.isArray(items)) {
      for (const it of items) {
        if (it && it.type === 'step' && Number.isFinite(it.number)) {
          maxNum = Math.max(maxNum, Math.floor(it.number));
        }
      }
    }
    return clamp(maxNum + 1, 1, 999);
  }

  /* ---------- 手绘与标准几何路径生成 ---------- */

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sketchSegment(x1, y1, x2, y2, rnd, bowScale = 0.045) {
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const parts = [];
    for (let pass = 0; pass < 2; pass++) {
      const bow = (rnd() - 0.5) * 2 * Math.min(9, len * bowScale);
      const j = () => (rnd() - 0.5) * 2.4;
      const mx = x1 + dx * (0.4 + rnd() * 0.2) + nx * bow + j();
      const my = y1 + dy * (0.4 + rnd() * 0.2) + ny * bow + j();
      parts.push(`M${x1 + j()} ${y1 + j()} Q${mx} ${my} ${x2 + j()} ${y2 + j()}`);
    }
    return parts.join(' ');
  }

  function smoothPath(pts) {
    if (!pts || !pts.length) return '';
    if (pts.length < 2) {
      const [x, y] = pts[0];
      return `M${x} ${y} l0.01 0`;
    }
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      d += ` Q${pts[i][0]} ${pts[i][1]} ${mx} ${my}`;
    }
    const last = pts[pts.length - 1];
    d += ` L${last[0]} ${last[1]}`;
    return d;
  }

  // 尖角直连折线路径（精确橡皮擦截断矩形/椭圆后保留精确直角与弧度，不产生圆角失真）。
  function sharpPath(pts) {
    if (!pts || !pts.length) return '';
    if (pts.length < 2) {
      const [x, y] = pts[0];
      return `M${x} ${y} l0.01 0`;
    }
    let d = `M${pts[0][0]} ${pts[0][1]}`;
    for (let i = 1; i < pts.length; i++) {
      d += ` L${pts[i][0]} ${pts[i][1]}`;
    }
    return d;
  }

  function hlBandPath(item) {
    const [x1, y1] = item.from, [x2, y2] = item.to;
    return `M${x1} ${y1} L${x2} ${y2}`;
  }

  function linePath(item) {
    const [x1, y1] = item.from, [x2, y2] = item.to;
    if (effectiveStyle(item) === 'clean') {
      return `M${x1} ${y1} L${x2} ${y2}`;
    }
    const rnd = mulberry32(item.seed || 1);
    return sketchSegment(x1, y1, x2, y2, rnd, 0.03);
  }

  function cleanArrowGeometry(item) {
    const [x1, y1] = item.from, [x2, y2] = item.to;
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len, uy = dy / len;
    const sw = strokeWidthOf(item);
    const headLen = Math.min(len * 0.45, clamp(10 + sw * 2.4, 12, 28));
    const headWidth = headLen * 0.68;
    const pullback = Math.min(len * 0.9, Math.max(headLen * 0.72, sw * 0.55));
    const shaftTo = [x2 - ux * pullback, y2 - uy * pullback];
    const baseX = x2 - ux * headLen, baseY = y2 - uy * headLen;
    const nx = -uy, ny = ux;
    const left = [baseX - nx * (headWidth / 2), baseY - ny * (headWidth / 2)];
    const right = [baseX + nx * (headWidth / 2), baseY + ny * (headWidth / 2)];
    return {
      shaftPath: `M${x1} ${y1} L${shaftTo[0]} ${shaftTo[1]}`,
      shaftFrom: [x1, y1],
      shaftTo,
      tip: [x2, y2],
      headPoints: [[x2, y2], left, right],
      headPolygonStr: `${x2},${y2} ${left[0]},${left[1]} ${right[0]},${right[1]}`,
      headLen,
      headWidth,
    };
  }

  function arrowSketchPath(item) {
    const [x1, y1] = item.from, [x2, y2] = item.to;
    const rnd = mulberry32(item.seed || 1);
    const dx = x2 - x1, dy = y2 - y1;
    const len = Math.hypot(dx, dy) || 1;
    const ang = Math.atan2(dy, dx);
    const sw = strokeWidthOf(item);
    const headLen = Math.min(22, 8 + sw * 1.1 + len * 0.12);
    let d = sketchSegment(x1, y1, x2, y2, rnd);
    for (const side of [-1, 1]) {
      const a = ang + Math.PI + side * 0.46 + (rnd() - 0.5) * 0.1;
      d += ' ' + sketchSegment(x2, y2, x2 + Math.cos(a) * headLen, y2 + Math.sin(a) * headLen, rnd, 0.1);
    }
    return d;
  }

  function rectPath(item) {
    const [x1, y1] = item.from, [x2, y2] = item.to;
    const ax = Math.min(x1, x2), ay = Math.min(y1, y2);
    const bx = Math.max(x1, x2), by = Math.max(y1, y2);
    if (effectiveStyle(item) === 'clean') {
      return `M${ax} ${ay} H${bx} V${by} H${ax} Z`;
    }
    const rnd = mulberry32(item.seed || 1);
    const seg = (a, b, c, d) => sketchSegment(a, b, c, d, rnd, 0.02);
    return [seg(ax, ay, bx, ay), seg(bx, ay, bx, by), seg(bx, by, ax, by), seg(ax, by, ax, ay)].join(' ');
  }

  function ellipsePath(item) {
    const [x1, y1] = item.from, [x2, y2] = item.to;
    const ax = Math.min(x1, x2), ay = Math.min(y1, y2);
    const bx = Math.max(x1, x2), by = Math.max(y1, y2);
    const cx = (ax + bx) / 2, cy = (ay + by) / 2;
    const rx = Math.max(0.5, (bx - ax) / 2);
    const ry = Math.max(0.5, (by - ay) / 2);
    if (effectiveStyle(item) === 'clean') {
      return `M${cx - rx} ${cy} A${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z`;
    }
    const rnd = mulberry32(item.seed || 1);
    const segs = 24;
    const jitter = Math.min(3.2, Math.max(0.6, Math.min(rx, ry) * 0.045));
    const parts = [];
    for (let pass = 0; pass < 2; pass++) {
      const startAng = rnd() * Math.PI * 2;
      const pts = [];
      for (let i = 0; i <= segs + 1; i++) {
        const t = startAng + (i / segs) * Math.PI * 2;
        const jx = (rnd() - 0.5) * 2 * jitter;
        const jy = (rnd() - 0.5) * 2 * jitter;
        pts.push([cx + Math.cos(t) * rx + jx, cy + Math.sin(t) * ry + jy]);
      }
      parts.push(smoothPath(pts));
    }
    return parts.join(' ');
  }

  /* ---------- 绘制约束（Shift 45° / 正方形 / 正圆） ---------- */

  function constrainDrawPoint(type, from, rawTo, shiftKey) {
    if (!shiftKey || !from || !rawTo) return [rawTo[0], rawTo[1]];
    const dx = rawTo[0] - from[0];
    const dy = rawTo[1] - from[1];
    if (type === 'line' || type === 'arrow') {
      const len = Math.hypot(dx, dy);
      if (len < 1e-6) return [from[0], from[1]];
      const snapAng = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      return [from[0] + Math.cos(snapAng) * len, from[1] + Math.sin(snapAng) * len];
    }
    if (type === 'rect' || type === 'ellipse' || type === 'ruler') {
      const side = Math.max(Math.abs(dx), Math.abs(dy));
      const sx = dx < 0 ? -1 : 1;
      const sy = dy < 0 ? -1 : 1;
      return [from[0] + sx * side, from[1] + sy * side];
    }
    return [rawTo[0], rawTo[1]];
  }

  /* ---------- 逻辑包围盒与几何距离 ---------- */

  function itemScaleOf(item) {
    return item && Number.isFinite(item.scale) ? clamp(item.scale, 0.4, 2.6) : 1;
  }

  function logicalBoundsOf(item, opts = {}) {
    if (!item) return null;
    if (item.type === 'note') {
      const b = opts.getNoteBox ? opts.getNoteBox(item) : null;
      if (b && b.w > 0 && b.h > 0) return { x: b.x, y: b.y, w: b.w, h: b.h };
      const sz = item.size || 19;
      return { x: item.x || 0, y: item.y || 0, w: Math.max(40, sz * 3), h: Math.max(24, sz * 1.4) };
    }
    if (item.type === 'loupe') {
      const z = item.zoom || 2;
      return { x: item.x || 0, y: item.y || 0, w: (item.w || 20) * z, h: (item.h || 20) * z };
    }
    if (item.type === 'stamp') {
      return { x: item.x || 0, y: item.y || 0, w: item.w || 40, h: item.h || 40 };
    }
    if (item.type === 'step') {
      const r = Number.isFinite(item.radius) ? item.radius : 14;
      return { x: item.x - r, y: item.y - r, w: r * 2, h: r * 2 };
    }
    if (item.from && item.to) {
      const ax = Math.min(item.from[0], item.to[0]);
      const ay = Math.min(item.from[1], item.to[1]);
      const bx = Math.max(item.from[0], item.to[0]);
      const by = Math.max(item.from[1], item.to[1]);
      return { x: ax, y: ay, w: bx - ax, h: by - ay };
    }
    if (Array.isArray(item.points) && item.points.length) {
      let ax = Infinity, ay = Infinity, bx = -Infinity, by = -Infinity;
      for (const p of item.points) {
        if (p[0] < ax) ax = p[0];
        if (p[1] < ay) ay = p[1];
        if (p[0] > bx) bx = p[0];
        if (p[1] > by) by = p[1];
      }
      return { x: ax, y: ay, w: bx - ax, h: by - ay };
    }
    return null;
  }

  function distPointToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx * dx + dy * dy;
    if (len2 < 1e-9) return Math.hypot(px - x1, py - y1);
    const t = clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1);
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function pointInTriangle(px, py, a, b, c) {
    const sign = (p1, p2, p3) => (p1[0] - p3[0]) * (p2[1] - p3[1]) - (p2[0] - p3[0]) * (p1[1] - p3[1]);
    const d1 = sign([px, py], a, b);
    const d2 = sign([px, py], b, c);
    const d3 = sign([px, py], c, a);
    const hasNeg = (d1 < 0) || (d2 < 0) || (d3 < 0);
    const hasPos = (d1 > 0) || (d2 > 0) || (d3 > 0);
    return !(hasNeg && hasPos);
  }

  function distPointToEllipseBorder(px, py, cx, cy, rx, ry) {
    const arx = Math.max(0.5, rx);
    const ary = Math.max(0.5, ry);
    const dx = px - cx;
    const dy = py - cy;
    const u2 = (dx * dx) / (arx * arx) + (dy * dy) / (ary * ary);
    const g = 2 * Math.sqrt((dx * dx) / Math.pow(arx, 4) + (dy * dy) / Math.pow(ary, 4));
    if (g < 1e-9) return Math.min(arx, ary);
    return Math.abs(u2 - 1) / g;
  }

  function distPointToRectBorder(px, py, ax, ay, bx, by) {
    return Math.min(
      distPointToSegment(px, py, ax, ay, bx, ay),
      distPointToSegment(px, py, bx, ay, bx, by),
      distPointToSegment(px, py, bx, by, ax, by),
      distPointToSegment(px, py, ax, by, ax, ay)
    );
  }

  function distPointToPolyline(px, py, points) {
    if (!points || !points.length) return Infinity;
    if (points.length === 1) return Math.hypot(px - points[0][0], py - points[0][1]);
    let best = Infinity;
    for (let i = 0; i < points.length - 1; i++) {
      const d = distPointToSegment(px, py, points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]);
      if (d < best) best = d;
    }
    return best;
  }

  // 把逻辑测试点逆变换到对象自身未缩放、未旋转的本地坐标系（同时处理滚动 dy）。
  function toLocalPoint(item, pt, opts = {}) {
    const dy = opts.getItemOffsetY ? (opts.getItemOffsetY(item) || 0) : 0;
    let x = pt[0];
    let y = pt[1] - dy;
    const scale = itemScaleOf(item);
    const box = logicalBoundsOf(item, opts);
    if (!box) return { x, y, scale, box: null };
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    let dx = x - cx;
    let dyLocal = y - cy;
    if (item.type === 'note' && item.rot) {
      const rad = -(item.rot * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);
      const rx = dx * cos - dyLocal * sin;
      const ry = dx * sin + dyLocal * cos;
      dx = rx; dyLocal = ry;
    }
    if (scale !== 1) {
      dx /= scale;
      dyLocal /= scale;
    }
    return { x: cx + dx, y: cy + dyLocal, scale, box };
  }

  /* ---------- 精准点命中测试 ---------- */

  function hitTestSingleItem(item, pt, opts = {}) {
    if (!item) return false;
    if (opts.isVisible && !opts.isVisible(item)) return false;
    const zoom = Number.isFinite(opts.zoom) && opts.zoom > 0 ? opts.zoom : 1;
    const sw = strokeWidthOf(item);
    const baseTol = Math.max(8, sw / 2 + 5) / zoom;
    const loc = toLocalPoint(item, pt, opts);
    if (!loc.box) return false;
    const tol = baseTol / loc.scale;
    const { x, y, box } = loc;

    if (item.type === 'note' || item.type === 'loupe' || item.type === 'stamp') {
      const pad = 2 / (zoom * loc.scale);
      return x >= box.x - pad && x <= box.x + box.w + pad && y >= box.y - pad && y <= box.y + box.h + pad;
    }
    if (item.type === 'step') {
      const r = Number.isFinite(item.radius) ? item.radius : 14;
      return Math.hypot(x - item.x, y - item.y) <= r + 4 / (zoom * loc.scale);
    }
    if (item.type === 'line') {
      return distPointToSegment(x, y, item.from[0], item.from[1], item.to[0], item.to[1]) <= tol;
    }
    if (item.type === 'arrow') {
      if (distPointToSegment(x, y, item.from[0], item.from[1], item.to[0], item.to[1]) <= tol) return true;
      if (effectiveStyle(item) === 'clean') {
        const g = cleanArrowGeometry(item);
        if (pointInTriangle(x, y, g.headPoints[0], g.headPoints[1], g.headPoints[2])) return true;
      }
      return false;
    }
    if (item.type === 'hl') {
      const hlTol = Math.max(tol, (sw / 2 + 4 / zoom) / loc.scale);
      if (item.from && item.to) {
        return distPointToSegment(x, y, item.from[0], item.from[1], item.to[0], item.to[1]) <= hlTol;
      }
      return distPointToPolyline(x, y, item.points) <= hlTol;
    }
    if (item.type === 'rect' || item.type === 'ruler') {
      const ax = Math.min(item.from[0], item.to[0]), ay = Math.min(item.from[1], item.to[1]);
      const bx = Math.max(item.from[0], item.to[0]), by = Math.max(item.from[1], item.to[1]);
      return distPointToRectBorder(x, y, ax, ay, bx, by) <= tol;
    }
    if (item.type === 'ellipse') {
      const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
      return distPointToEllipseBorder(x, y, cx, cy, box.w / 2, box.h / 2) <= tol;
    }
    if (item.type === 'pen') {
      return distPointToPolyline(x, y, item.points) <= tol;
    }
    return false;
  }

  function layerRank(type) {
    if (type === 'note' || type === 'loupe') return 3;
    if (type === 'stamp') return 1;
    return 2;
  }

  function hitTestItems(items, pt, opts = {}) {
    if (!Array.isArray(items) || !items.length) return null;
    for (const rank of [3, 2, 1]) {
      for (let i = items.length - 1; i >= 0; i--) {
        const it = items[i];
        if (!it || layerRank(it.type) !== rank) continue;
        if (hitTestSingleItem(it, pt, opts)) return it;
      }
    }
    return null;
  }

  /* ---------- 双模式橡皮擦：几何圆碰撞 & 精确线段圆裁剪 ---------- */

  function hitTestCircle(item, center, radius, opts = {}) {
    if (!item || item.type === 'stamp') return false; // 始终保护底层 stamp 贴片不误擦
    if (opts.isVisible && !opts.isVisible(item)) return false;
    const loc = toLocalPoint(item, center, opts);
    if (!loc.box) return false;
    const r = Math.max(0.5, radius / loc.scale);
    const swHalf = strokeWidthOf(item) / 2;
    const { x, y, box } = loc;

    if (item.type === 'note' || item.type === 'loupe') {
      const nx = clamp(x, box.x, box.x + box.w);
      const ny = clamp(y, box.y, box.y + box.h);
      return Math.hypot(x - nx, y - ny) <= r;
    }
    if (item.type === 'step') {
      const sr = Number.isFinite(item.radius) ? item.radius : 14;
      return Math.hypot(x - item.x, y - item.y) <= r + sr;
    }
    if (item.type === 'rect' || item.type === 'ruler') {
      const ax = Math.min(item.from[0], item.to[0]), ay = Math.min(item.from[1], item.to[1]);
      const bx = Math.max(item.from[0], item.to[0]), by = Math.max(item.from[1], item.to[1]);
      return distPointToRectBorder(x, y, ax, ay, bx, by) <= r + swHalf;
    }
    if (item.type === 'ellipse') {
      const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
      return distPointToEllipseBorder(x, y, cx, cy, box.w / 2, box.h / 2) <= r + swHalf;
    }
    if (item.type === 'line' || item.type === 'arrow') {
      if (distPointToSegment(x, y, item.from[0], item.from[1], item.to[0], item.to[1]) <= r + swHalf) return true;
      if (item.type === 'arrow' && effectiveStyle(item) === 'clean') {
        const g = cleanArrowGeometry(item);
        const [a, b, c] = g.headPoints;
        if (pointInTriangle(x, y, a, b, c)) return true;
        if (Math.min(
          distPointToSegment(x, y, a[0], a[1], b[0], b[1]),
          distPointToSegment(x, y, b[0], b[1], c[0], c[1]),
          distPointToSegment(x, y, c[0], c[1], a[0], a[1])
        ) <= r) return true;
      }
      return false;
    }
    if (item.type === 'hl') {
      if (item.from && item.to) {
        return distPointToSegment(x, y, item.from[0], item.from[1], item.to[0], item.to[1]) <= r + swHalf;
      }
      return distPointToPolyline(x, y, item.points) <= r + swHalf;
    }
    if (item.type === 'pen') {
      return distPointToPolyline(x, y, item.points) <= r + swHalf;
    }
    return false;
  }

  function lerpPt(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  }

  // 求解线段 p1->p2 在圆 (cx, cy, r) 之外的保留子段（0 / 1 / 2 段）。
  function clipSegmentOutsideCircle(p1, p2, cx, cy, r) {
    const dx = p2[0] - p1[0];
    const dy = p2[1] - p1[1];
    const fx = p1[0] - cx;
    const fy = p1[1] - cy;
    const a = dx * dx + dy * dy;
    const r2 = r * r;
    if (a < 1e-9) {
      return (fx * fx + fy * fy > r2) ? [[p1, p2]] : [];
    }
    const b = 2 * (fx * dx + fy * dy);
    const c = fx * fx + fy * fy - r2;
    const disc = b * b - 4 * a * c;
    if (disc <= 0) return [[p1, p2]];
    const sq = Math.sqrt(disc);
    const t1 = (-b - sq) / (2 * a);
    const t2 = (-b + sq) / (2 * a);
    if (t2 <= 0 || t1 >= 1) return [[p1, p2]];
    const out = [];
    if (t1 > 1e-5) out.push([p1, lerpPt(p1, p2, t1)]);
    if (t2 < 1 - 1e-5) out.push([lerpPt(p1, p2, t2), p2]);
    return out;
  }

  function polylineLength(pts) {
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      total += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    }
    return total;
  }

  function clipPolylineOutsideCircle(points, cx, cy, r) {
    if (!points || !points.length) return { changed: false, pieces: [] };
    if (points.length === 1) {
      const inside = Math.hypot(points[0][0] - cx, points[0][1] - cy) <= r;
      return inside ? { changed: true, pieces: [] } : { changed: false, pieces: [[points[0]]] };
    }
    let changed = false;
    const pieces = [];
    let cur = null;

    const pushSeg = (s, e) => {
      if (!cur) {
        cur = [s, e];
      } else {
        const last = cur[cur.length - 1];
        if (Math.hypot(last[0] - s[0], last[1] - s[1]) <= 1e-3) cur.push(e);
        else {
          if (cur.length >= 2) pieces.push(cur);
          cur = [s, e];
        }
      }
    };

    for (let i = 0; i < points.length - 1; i++) {
      const p1 = points[i], p2 = points[i + 1];
      const kept = clipSegmentOutsideCircle(p1, p2, cx, cy, r);
      const untouched = kept.length === 1
        && Math.hypot(kept[0][0][0] - p1[0], kept[0][0][1] - p1[1]) <= 1e-4
        && Math.hypot(kept[0][1][0] - p2[0], kept[0][1][1] - p2[1]) <= 1e-4;
      if (!untouched) changed = true;

      if (kept.length === 0) {
        if (cur && cur.length >= 2) pieces.push(cur);
        cur = null;
      } else {
        for (const seg of kept) pushSeg(seg[0], seg[1]);
        // 若被截断在终点前，闭合当前段
        const lastEnd = kept[kept.length - 1][1];
        if (Math.hypot(lastEnd[0] - p2[0], lastEnd[1] - p2[1]) > 1e-3) {
          if (cur && cur.length >= 2) pieces.push(cur);
          cur = null;
        }
      }
    }
    if (cur && cur.length >= 2) pieces.push(cur);
    const cleaned = pieces.filter((pts) => pts.length >= 2 && polylineLength(pts) >= 2);
    if (!changed && cleaned.length === 1) return { changed: false, pieces: cleaned };
    return { changed: true, pieces: cleaned };
  }

  // 闭合回路（矩形/椭圆）圆裁剪后若接缝处未断开，将末段与首段无缝拼回一整条连续折线。
  function mergeClosedPieces(pieces) {
    if (!Array.isArray(pieces) || pieces.length < 2) return pieces || [];
    const first = pieces[0];
    const last = pieces[pieces.length - 1];
    if (!first.length || !last.length) return pieces;
    const f0 = first[0];
    const ln = last[last.length - 1];
    if (Math.hypot(f0[0] - ln[0], f0[1] - ln[1]) <= 1e-2) {
      const merged = last.concat(first.slice(1));
      return [merged, ...pieces.slice(1, -1)];
    }
    return pieces;
  }

  function circleHitsTriangle(cx, cy, r, a, b, c) {
    if (pointInTriangle(cx, cy, a, b, c)) return true;
    return Math.min(
      distPointToSegment(cx, cy, a[0], a[1], b[0], b[1]),
      distPointToSegment(cx, cy, b[0], b[1], c[0], c[1]),
      distPointToSegment(cx, cy, c[0], c[1], a[0], a[1])
    ) <= r;
  }

  function eraseItemWithCircle(item, center, radius, opts = {}) {
    if (!item || item.type === 'stamp') return { action: 'unchanged' };
    if (opts.isVisible && !opts.isVisible(item)) return { action: 'unchanged' };
    const mode = opts.mode === 'precision' ? 'precision' : 'object';

    if (mode === 'object') {
      return hitTestCircle(item, center, radius, opts) ? { action: 'delete' } : { action: 'unchanged' };
    }

    // 精确局部擦除模式：对 pen / hl / line / rect / ellipse / arrow 全线框几何实施精确圆裁剪
    const dy = opts.getItemOffsetY ? (opts.getItemOffsetY(item) || 0) : 0;
    const cx = center[0];
    const cy = center[1] - dy;
    const allocId = typeof opts.allocId === 'function' ? opts.allocId : (() => Math.floor(Math.random() * 1e9));

    const prepareWork = () => {
      const work = clone(item);
      if (Math.abs(itemScaleOf(work) - 1) > 1e-4) {
        bakeItemScale(work, null, { bakeStrokeWidth: true });
      }
      return work;
    };

    if (item.type === 'pen' || (item.type === 'hl' && !item.from && Array.isArray(item.points))) {
      const work = prepareWork();
      const sw = strokeWidthOf(work);
      const effR = radius + sw * 0.25;
      const res = clipPolylineOutsideCircle(work.points, cx, cy, effR);
      if (!res.changed) return { action: 'unchanged' };
      if (!res.pieces.length) return { action: 'delete' };
      const nextItems = res.pieces.map((pts) => {
        const seg = clone(work);
        seg.id = allocId();
        seg.points = pts;
        seg.scale = 1;
        return seg;
      });
      return { action: 'split', items: nextItems };
    }

    if (item.type === 'line' || (item.type === 'hl' && item.from && item.to)) {
      const work = prepareWork();
      const sw = strokeWidthOf(work);
      const effR = radius + sw * 0.25;
      const kept = clipSegmentOutsideCircle(work.from, work.to, cx, cy, effR);
      const untouched = kept.length === 1
        && Math.hypot(kept[0][0][0] - work.from[0], kept[0][0][1] - work.from[1]) <= 1e-4
        && Math.hypot(kept[0][1][0] - work.to[0], kept[0][1][1] - work.to[1]) <= 1e-4;
      if (untouched) return { action: 'unchanged' };
      const valid = kept.filter(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]) >= 4);
      if (!valid.length) return { action: 'delete' };
      const nextItems = valid.map(([a, b]) => {
        const seg = clone(work);
        seg.id = allocId();
        seg.from = a;
        seg.to = b;
        seg.scale = 1;
        return seg;
      });
      return { action: 'split', items: nextItems };
    }

    if (item.type === 'rect') {
      const work = prepareWork();
      const sw = strokeWidthOf(work);
      const effR = radius + sw * 0.25;
      const ax = Math.min(work.from[0], work.to[0]);
      const ay = Math.min(work.from[1], work.to[1]);
      const bx = Math.max(work.from[0], work.to[0]);
      const by = Math.max(work.from[1], work.to[1]);
      const loop = [[ax, ay], [bx, ay], [bx, by], [ax, by], [ax, ay]];
      const res = clipPolylineOutsideCircle(loop, cx, cy, effR);
      if (!res.changed) return { action: 'unchanged' };
      const pieces = mergeClosedPieces(res.pieces).filter((pts) => pts.length >= 2 && polylineLength(pts) >= 2);
      if (!pieces.length) return { action: 'delete' };
      const isClean = effectiveStyle(work) === 'clean';
      const nextItems = pieces.map((pts) => {
        const seg = {
          id: allocId(),
          type: 'pen',
          color: work.color,
          strokeWidth: sw,
          sharp: true,
          sharpMiter: isClean,
          points: pts,
          scale: 1,
        };
        if (typeof work.roff0 === 'number') seg.roff0 = work.roff0;
        return seg;
      });
      return { action: 'split', items: nextItems };
    }

    if (item.type === 'ellipse') {
      const work = prepareWork();
      const sw = strokeWidthOf(work);
      const effR = radius + sw * 0.25;
      const ax = Math.min(work.from[0], work.to[0]);
      const ay = Math.min(work.from[1], work.to[1]);
      const bx = Math.max(work.from[0], work.to[0]);
      const by = Math.max(work.from[1], work.to[1]);
      const ecx = (ax + bx) / 2;
      const ecy = (ay + by) / 2;
      const rx = Math.max(0.5, (bx - ax) / 2);
      const ry = Math.max(0.5, (by - ay) / 2);
      // Ramanujan 近似周长按 ~3px 步长高密采样，保证任意位置截断均呈光滑矢量圆弧
      const perim = Math.PI * (3 * (rx + ry) - Math.sqrt(Math.max(1, (3 * rx + ry) * (rx + 3 * ry))));
      const steps = clamp(Math.ceil(perim / 3), 64, 180);
      const loop = [];
      for (let i = 0; i <= steps; i++) {
        const ang = (i / steps) * Math.PI * 2;
        loop.push([ecx + Math.cos(ang) * rx, ecy + Math.sin(ang) * ry]);
      }
      const res = clipPolylineOutsideCircle(loop, cx, cy, effR);
      if (!res.changed) return { action: 'unchanged' };
      const pieces = mergeClosedPieces(res.pieces).filter((pts) => pts.length >= 2 && polylineLength(pts) >= 2);
      if (!pieces.length) return { action: 'delete' };
      const nextItems = pieces.map((pts) => {
        const seg = {
          id: allocId(),
          type: 'pen',
          color: work.color,
          strokeWidth: sw,
          sharp: true,
          points: pts,
          scale: 1,
        };
        if (typeof work.roff0 === 'number') seg.roff0 = work.roff0;
        return seg;
      });
      return { action: 'split', items: nextItems };
    }

    if (item.type === 'arrow') {
      const work = prepareWork();
      const sw = strokeWidthOf(work);
      const effR = radius + sw * 0.25;
      const style = effectiveStyle(work);
      const g = cleanArrowGeometry(work);
      const hitHead = circleHitsTriangle(cx, cy, radius, g.headPoints[0], g.headPoints[1], g.headPoints[2]);
      const kept = clipSegmentOutsideCircle(work.from, work.to, cx, cy, effR);
      const shaftUntouched = kept.length === 1
        && Math.hypot(kept[0][0][0] - work.from[0], kept[0][0][1] - work.from[1]) <= 1e-4
        && Math.hypot(kept[0][1][0] - work.to[0], kept[0][1][1] - work.to[1]) <= 1e-4;
      if (!hitHead && shaftUntouched) return { action: 'unchanged' };

      const nextItems = [];
      for (const [a, b] of kept) {
        const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const touchesTip = Math.hypot(b[0] - work.to[0], b[1] - work.to[1]) <= 1e-2;
        if (!hitHead && touchesTip) {
          if (segLen >= 6) {
            const subArrow = clone(work);
            subArrow.id = allocId();
            subArrow.from = a;
            subArrow.to = b;
            subArrow.scale = 1;
            nextItems.push(subArrow);
          }
        } else if (segLen >= 4) {
          const subLine = {
            id: allocId(),
            type: 'line',
            style,
            color: work.color,
            strokeWidth: sw,
            from: a,
            to: b,
            seed: work.seed || 1,
            scale: 1,
          };
          if (typeof work.roff0 === 'number') subLine.roff0 = work.roff0;
          nextItems.push(subLine);
        }
      }
      if (!nextItems.length) return { action: 'delete' };
      return { action: 'split', items: nextItems };
    }

    // 其余非线框整体语义图元（step/note/ruler/loupe）按精确几何碰撞移除
    return hitTestCircle(item, center, radius, opts) ? { action: 'delete' } : { action: 'unchanged' };
  }

  /* ---------- 平移、scale 烘焙与控制点编辑 ---------- */

  function translateItem(item, dx, dy) {
    if (!item || (!dx && !dy)) return item;
    if (item.type === 'note' || item.type === 'loupe' || item.type === 'stamp' || item.type === 'step') {
      item.x += dx;
      item.y += dy;
    } else {
      if (Array.isArray(item.from)) item.from = [item.from[0] + dx, item.from[1] + dy];
      if (Array.isArray(item.to)) item.to = [item.to[0] + dx, item.to[1] + dy];
      if (Array.isArray(item.points)) item.points = item.points.map(([px, py]) => [px + dx, py + dy]);
    }
    return item;
  }

  function bakeItemScale(item, measuredBox, opts = {}) {
    if (!item) return item;
    const scale = itemScaleOf(item);
    if (Math.abs(scale - 1) <= 1e-4) {
      if (item.scale !== undefined) item.scale = 1;
      return item;
    }
    const box = measuredBox || logicalBoundsOf(item);
    if (!box) { item.scale = 1; return item; }
    const cx = box.x + box.w / 2;
    const cy = box.y + box.h / 2;
    const scalePt = (p) => [cx + (p[0] - cx) * scale, cy + (p[1] - cy) * scale];

    if (item.type === 'note') {
      const newSize = clamp(Math.round((item.size || 19) * scale), 10, 80);
      const baseMax = Number.isFinite(item.maxWidth) && item.maxWidth > 0 ? item.maxWidth : 340;
      const newMaxW = clamp(Math.round(baseMax * scale), 80, 960);
      const newW = box.w * scale;
      const newH = box.h * scale;
      item.size = newSize;
      item.maxWidth = newMaxW;
      item.x = cx - newW / 2;
      item.y = cy - newH / 2;
    } else if (item.type === 'stamp') {
      const newW = Math.max(16, box.w * scale);
      const newH = Math.max(16, box.h * scale);
      item.x = cx - newW / 2;
      item.y = cy - newH / 2;
      item.w = newW;
      item.h = newH;
    } else if (item.type === 'loupe') {
      const z = item.zoom || 2;
      const newDispW = Math.max(16, box.w * scale);
      const newDispH = Math.max(16, box.h * scale);
      item.x = cx - newDispW / 2;
      item.y = cy - newDispH / 2;
      item.w = newDispW / z;
      item.h = newDispH / z;
    } else if (item.type === 'step') {
      item.radius = clamp(Math.round((item.radius || 14) * scale), 10, 36);
    } else {
      if (Array.isArray(item.from)) item.from = scalePt(item.from);
      if (Array.isArray(item.to)) item.to = scalePt(item.to);
      if (Array.isArray(item.points)) item.points = item.points.map(scalePt);
      if (opts.bakeStrokeWidth && (item.type === 'pen' || item.type === 'line' || item.type === 'hl' || item.type === 'rect' || item.type === 'ellipse' || item.type === 'arrow')) {
        item.strokeWidth = +(strokeWidthOf(item) * scale).toFixed(2);
      }
    }
    item.scale = 1;
    return item;
  }

  // 计算对象选中态的选框与控制柄几何（供 selection-layer.js 渲染与热区判定共享）。
  function getSelectionSpec(item, opts = {}) {
    if (!item) return null;
    const dy = opts.getItemOffsetY ? (opts.getItemOffsetY(item) || 0) : 0;
    const scale = itemScaleOf(item);
    const rawBox = logicalBoundsOf(item, opts);
    if (!rawBox) return null;
    const cx = rawBox.x + rawBox.w / 2;
    const cy = rawBox.y + rawBox.h / 2;

    const mapPt = (px, py) => [
      cx + (px - cx) * scale,
      cy + (py - cy) * scale + dy,
    ];

    const z = Number.isFinite(opts.zoom) && opts.zoom > 0 ? opts.zoom : 1;
    const delOff = 14 / z;

    // 两点线型：仅展示 2 个端点柄 + 细指引线 + 右上角外侧圆圈红叉
    if (item.type === 'line' || item.type === 'arrow' || (item.type === 'hl' && item.from && item.to)) {
      const p1 = mapPt(item.from[0], item.from[1]);
      const p2 = mapPt(item.to[0], item.to[1]);
      const topRightX = Math.max(p1[0], p2[0]);
      const topRightY = Math.min(p1[1], p2[1]);
      return {
        kind: 'endpoints',
        line: [p1, p2],
        handles: [
          { id: 'start', x: p1[0], y: p1[1], cursor: 'pointer' },
          { id: 'end', x: p2[0], y: p2[1], cursor: 'pointer' },
        ],
        deleteBtn: { x: topRightX + delOff, y: topRightY - delOff },
      };
    }

    const sw = rawBox.w * scale;
    const sh = rawBox.h * scale;
    const bx = cx - sw / 2;
    const by = cy - sh / 2 + dy;
    const rot = item.type === 'note' ? (item.rot || 0) : 0;

    const cornerHandles = [
      { id: 'nw', x: bx, y: by, cursor: 'nwse-resize' },
      { id: 'ne', x: bx + sw, y: by, cursor: 'nesw-resize' },
      { id: 'se', x: bx + sw, y: by + sh, cursor: 'nwse-resize' },
      { id: 'sw', x: bx, y: by + sh, cursor: 'nesw-resize' },
    ];
    const edgeHandles = [
      { id: 'n', x: bx + sw / 2, y: by, cursor: 'ns-resize' },
      { id: 'e', x: bx + sw, y: by + sh / 2, cursor: 'ew-resize' },
      { id: 's', x: bx + sw / 2, y: by + sh, cursor: 'ns-resize' },
      { id: 'w', x: bx, y: by + sh / 2, cursor: 'ew-resize' },
    ];

    let handles;
    if (item.type === 'stamp' || item.type === 'loupe' || item.type === 'step') {
      handles = cornerHandles;
    } else if (item.type === 'note') {
      handles = [...cornerHandles, { id: 'e', x: bx + sw, y: by + sh / 2, cursor: 'ew-resize' }];
    } else {
      handles = [...cornerHandles, ...edgeHandles];
    }

    let deleteBtn = { x: bx + sw + delOff, y: by - delOff };
    if (rot) {
      const rad = (rot * Math.PI) / 180;
      const cos = Math.cos(rad), sin = Math.sin(rad);
      const rcx = bx + sw / 2, rcy = by + sh / 2;
      const rotPt = (px, py) => {
        const dx = px - rcx, dyh = py - rcy;
        return [rcx + dx * cos - dyh * sin, rcy + dx * sin + dyh * cos];
      };
      handles = handles.map((h) => {
        const [rx, ry] = rotPt(h.x, h.y);
        return { ...h, x: rx, y: ry };
      });
      const [dx, dyBtn] = rotPt(bx + sw + delOff, by - delOff);
      deleteBtn = { x: dx, y: dyBtn };
    }

    return {
      kind: 'box',
      box: { x: bx, y: by, w: sw, h: sh },
      rot,
      center: [bx + sw / 2, by + sh / 2],
      handles,
      deleteBtn,
    };
  }

  function resizeBox(origBox, handle, pt, { shiftKey = false, minSize = 8, lockAspect = false, aspect = 1 } = {}) {
    let x1 = origBox.x;
    let y1 = origBox.y;
    let x2 = origBox.x + origBox.w;
    let y2 = origBox.y + origBox.h;

    if (lockAspect && (handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw')) {
      const ax = (handle === 'nw' || handle === 'sw') ? x2 : x1;
      const ay = (handle === 'nw' || handle === 'ne') ? y2 : y1;
      const sx = (handle === 'nw' || handle === 'sw') ? -1 : 1;
      const sy = (handle === 'nw' || handle === 'ne') ? -1 : 1;
      const rawW = Math.max(minSize, (pt[0] - ax) * sx);
      const rawH = Math.max(minSize, (pt[1] - ay) * sy);
      const ratio = aspect > 0 ? aspect : 1;
      let w, h;
      if (rawW / ratio >= rawH) { w = rawW; h = w / ratio; }
      else { h = rawH; w = h * ratio; }
      if (w < minSize) { w = minSize; h = w / ratio; }
      if (h < minSize) { h = minSize; w = h * ratio; }
      const nx1 = sx > 0 ? ax : ax - w;
      const ny1 = sy > 0 ? ay : ay - h;
      return { x: nx1, y: ny1, w, h };
    }

    if (handle.includes('w')) x1 = pt[0];
    if (handle.includes('e')) x2 = pt[0];
    if (handle.includes('n')) y1 = pt[1];
    if (handle.includes('s')) y2 = pt[1];

    if (shiftKey && (handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw')) {
      const ax = handle.includes('w') ? (origBox.x + origBox.w) : origBox.x;
      const ay = handle.includes('n') ? (origBox.y + origBox.h) : origBox.y;
      const dx = pt[0] - ax;
      const dy = pt[1] - ay;
      const side = Math.max(minSize, Math.abs(dx), Math.abs(dy));
      const sx = dx < 0 ? -1 : 1;
      const sy = dy < 0 ? -1 : 1;
      x1 = Math.min(ax, ax + sx * side);
      x2 = Math.max(ax, ax + sx * side);
      y1 = Math.min(ay, ay + sy * side);
      y2 = Math.max(ay, ay + sy * side);
      return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }

    const nx = Math.min(x1, x2);
    const ny = Math.min(y1, y2);
    let nw = Math.abs(x2 - x1);
    let nh = Math.abs(y2 - y1);
    if (nw < minSize) {
      nw = minSize;
      if (handle.includes('w')) x1 = x2 - minSize;
    }
    if (nh < minSize) {
      nh = minSize;
      if (handle.includes('n')) y1 = y2 - minSize;
    }
    return {
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      w: Math.max(minSize, Math.abs(x2 - x1)),
      h: Math.max(minSize, Math.abs(y2 - y1)),
    };
  }

  function resizeItemByHandle(item, handle, pt, opts = {}) {
    if (!item || !handle || !pt) return item;
    const orig = opts.origItem || item;
    const shiftKey = !!opts.shiftKey;

    if (item.type === 'line' || item.type === 'arrow' || (item.type === 'hl' && item.from && item.to)) {
      if (handle === 'start') {
        let nextFrom = [pt[0], pt[1]];
        if (item.type === 'hl') {
          const [tx, ty] = orig.to;
          const ny = Math.abs(pt[1] - ty) < Math.abs(pt[0] - tx) * 0.35 ? ty : pt[1];
          nextFrom = [pt[0], ny];
        } else {
          nextFrom = constrainDrawPoint(item.type, orig.to, pt, shiftKey);
        }
        item.from = nextFrom;
        item.to = [orig.to[0], orig.to[1]];
      } else if (handle === 'end') {
        let nextTo = [pt[0], pt[1]];
        if (item.type === 'hl') {
          const [fx, fy] = orig.from;
          const ny = Math.abs(pt[1] - fy) < Math.abs(pt[0] - fx) * 0.35 ? fy : pt[1];
          nextTo = [pt[0], ny];
        } else {
          nextTo = constrainDrawPoint(item.type, orig.from, pt, shiftKey);
        }
        item.from = [orig.from[0], orig.from[1]];
        item.to = nextTo;
      }
      return item;
    }

    if (item.type === 'step') {
      const dist = Math.hypot(pt[0] - orig.x, pt[1] - orig.y);
      item.radius = clamp(Math.round(dist / Math.SQRT2), 10, 36);
      return item;
    }

    if (item.type === 'stamp') {
      const origBox = { x: orig.x, y: orig.y, w: orig.w, h: orig.h };
      const ratio = (orig.natW > 0 && orig.natH > 0) ? (orig.natW / orig.natH) : (orig.w / Math.max(1, orig.h));
      const nb = resizeBox(origBox, handle, pt, { lockAspect: true, aspect: ratio, minSize: 16 });
      item.x = nb.x; item.y = nb.y; item.w = nb.w; item.h = nb.h;
      return item;
    }

    if (item.type === 'loupe') {
      const z = orig.zoom || 2;
      const origBox = { x: orig.x, y: orig.y, w: orig.w * z, h: orig.h * z };
      const ratio = origBox.w / Math.max(1, origBox.h);
      const nb = resizeBox(origBox, handle, pt, { lockAspect: true, aspect: ratio, minSize: 16 });
      item.x = nb.x; item.y = nb.y; item.w = nb.w / z; item.h = nb.h / z;
      return item;
    }

    if (item.type === 'note') {
      const origBox = opts.origBox || logicalBoundsOf(orig, opts);
      if (!origBox) return item;
      if (handle === 'e') {
        const rad = -((orig.rot || 0) * Math.PI) / 180;
        const dx = pt[0] - origBox.x;
        const dy = pt[1] - (origBox.y + origBox.h / 2);
        const projW = dx * Math.cos(rad) - dy * Math.sin(rad);
        item.maxWidth = clamp(Math.round(projW), 80, 960);
        return item;
      }
      const cx = origBox.x + origBox.w / 2;
      const cy = origBox.y + origBox.h / 2;
      const origR = Math.max(12, Math.hypot(origBox.w / 2, origBox.h / 2));
      const curR = Math.max(10, Math.hypot(pt[0] - cx, pt[1] - cy));
      const factor = clamp(curR / origR, 0.35, 3.5);
      const nextSize = clamp(Math.round((orig.size || 19) * factor), 10, 80);
      const realFactor = nextSize / Math.max(1, orig.size || 19);
      item.size = nextSize;
      const baseMax = Number.isFinite(orig.maxWidth) && orig.maxWidth > 0 ? orig.maxWidth : 340;
      item.maxWidth = clamp(Math.round(baseMax * realFactor), 80, 960);
      item.x = cx - (origBox.w * realFactor) / 2;
      item.y = cy - (origBox.h * realFactor) / 2;
      return item;
    }

    if (item.type === 'rect' || item.type === 'ellipse' || item.type === 'ruler') {
      const origBox = logicalBoundsOf(orig);
      const nb = resizeBox(origBox, handle, pt, { shiftKey, minSize: 8 });
      item.from = [nb.x, nb.y];
      item.to = [nb.x + nb.w, nb.y + nb.h];
      return item;
    }

    if (Array.isArray(orig.points) && orig.points.length) {
      const origBox = logicalBoundsOf(orig);
      const nb = resizeBox(origBox, handle, pt, {
        shiftKey,
        minSize: 8,
        lockAspect: shiftKey && (handle === 'nw' || handle === 'ne' || handle === 'se' || handle === 'sw'),
        aspect: Math.max(1, origBox.w) / Math.max(1, origBox.h),
      });
      const ow = Math.max(1, origBox.w);
      const oh = Math.max(1, origBox.h);
      item.points = orig.points.map(([px, py]) => [
        nb.x + ((px - origBox.x) / ow) * nb.w,
        nb.y + ((py - origBox.y) / oh) * nb.h,
      ]);
      return item;
    }
    return item;
  }

  const api = {
    WIDTH_PRESETS,
    PRESET_ORDER,
    LEGACY_STROKE_WIDTHS,
    clamp,
    effectiveStyle,
    strokeWidthOf,
    widthForPreset,
    presetForItem,
    itemSupportsColor,
    itemSupportsStyle,
    itemSupportsWidth,
    colorLuminance,
    stepContrast,
    stepFontSize,
    nextStepNumber,
    mulberry32,
    sketchSegment,
    smoothPath,
    sharpPath,
    hlBandPath,
    linePath,
    cleanArrowGeometry,
    arrowSketchPath,
    rectPath,
    ellipsePath,
    constrainDrawPoint,
    itemScaleOf,
    logicalBoundsOf,
    distPointToSegment,
    distPointToEllipseBorder,
    hitTestSingleItem,
    hitTestItems,
    hitTestCircle,
    clipSegmentOutsideCircle,
    eraseItemWithCircle,
    translateItem,
    bakeItemScale,
    getSelectionSpec,
    resizeItemByHandle,
  };

  if (typeof window !== 'undefined') window.WADrawGeom = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
