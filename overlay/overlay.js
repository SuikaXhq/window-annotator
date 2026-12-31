// 标注画布:手绘与规整双风格渲染 + 对象选择编辑 + 双模式橡皮擦 + Undo/Redo + 画布内粘贴。
// 坐标全部相对画布左上角,窗口模式下覆盖层跟着窗口走、多区滚动独立缓动;白板/贴图模式下按 zoom 等比缩放。
'use strict';
const { ipcRenderer } = require('electron');
const geo = require('../src/regions'); // 多区跟随:落笔点归哪块区、几何判定(纯逻辑,与主进程共用同一套)

const drawGeom = window.WADrawGeom;
const history = window.WADrawHistory.createHistory({ maxSteps: 100 });

const COLORS = {
  neutral: '#3d3d40', red: '#e5484d', amber: '#ee9d2b',
  green: '#2f9e63', blue: '#0e8fd8', purple: '#8e4ec6', white: '#ffffff',
};
// 数字键 1-8 固定工具顺序（严禁变更，确保 browser-itemzoom 与肌肉记忆零回归）
const TOOLS = ['pen', 'arrow', 'rect', 'hl', 'note', 'eraser', 'ruler', 'loupe'];
// 滚轮切工具循环顺序（覆盖全部绘图工具）
const WHEEL_TOOLS = ['select', 'pen', 'line', 'arrow', 'rect', 'ellipse', 'hl', 'note', 'step', 'eraser', 'ruler', 'loupe'];
const SVG_NS = 'http://www.w3.org/2000/svg';

const boardStage = document.getElementById('board-stage');
const stampsLayer = document.getElementById('stamps');
const svg = document.getElementById('canvas');
const scrollG = document.getElementById('scroll-g');
const inkLayer = document.getElementById('ink-layer');
const hlLayer = document.getElementById('hl-layer');
const notesLayer = document.getElementById('notes');
const selectionSvg = document.getElementById('selection-svg');
const toolbar = document.getElementById('toolbar');
const subToolbar = document.getElementById('sub-toolbar');
const toolInk = document.getElementById('tool-ink');
const bindBadge = document.getElementById('bind-badge');
const moreToggle = document.getElementById('more-toggle');
const morePanel = document.getElementById('more-panel');
const undoBtn = document.getElementById('undo');
const redoBtn = document.getElementById('redo');
const arrowBtn = document.getElementById('arrow-btn');
const arrowBtnIcon = document.getElementById('arrow-btn-icon');
const arrowPopover = document.getElementById('arrow-popover');
const shapeBtn = document.getElementById('shape-btn');
const shapeBtnIcon = document.getElementById('shape-btn-icon');
const shapePopover = document.getElementById('shape-popover');
const subWidthsPart = document.getElementById('sub-widths');
const subColorsPart = document.getElementById('sub-colors');
const subStylePart = document.getElementById('sub-style-part');
const eraserActionsPart = document.getElementById('eraser-actions');
const stepNumCtrlEl = document.getElementById('step-num-ctrl');
const stepNumInput = document.getElementById('step-num-input');
const stepNumDecBtn = document.getElementById('step-num-dec');
const stepNumIncBtn = document.getElementById('step-num-inc');
const clearConfirmEl = document.getElementById('clear-confirm');
const clearConfirmText = document.getElementById('clear-confirm-text');
const clearConfirmCancel = document.getElementById('clear-confirm-cancel');
const clearConfirmOk = document.getElementById('clear-confirm-ok');

const LINE_TOOLS = ['arrow', 'line'];
const SHAPE_TOOLS = ['rect', 'ellipse'];
let activeLineTool = 'arrow'; // 主栏线条合并槽位当前记忆：'arrow' | 'line'
let activeShape = 'rect';     // 主栏形状合并槽位当前记忆：'rect' | 'ellipse'

let mode = 'view';          // view | draw
let surfaceKind = 'window'; // 'window'（透明窗口标注）| 'board'（独立纯白悬浮白板）| 'image'（独立悬浮图片贴图）
let boardZoom = 1;          // 仅 board / image 模式使用：当前视图缩放倍率
let boardShell = null;      // 仅 board / image 模式激活：独立画布外壳控制器
let tool = 'pen';           // select | pen | line | arrow | rect | ellipse | hl | note | step | eraser | ruler | loupe
let color = 'red';
let drawStyle = 'clean';    // 全局新建绘图风格：'clean'（默认规整）| 'sketch'（手绘）
let widthPreset = 'm';      // 粗细 4 档：'s' | 'm' | 'l' | 'xl'
let eraserMode = 'object';  // 橡皮擦模式：'object'（默认对象整删）| 'precision'（精确局部截断）
let items = [];             // 标注对象数组
let nextId = 1;
let selectedId = null;      // 当前选中对象 id（替代旧悬空对象引用 activeNote）
let editingNote = false;    // 是否正在便签内联文字编辑中
let regionShotArm = false;  // 右键 📷 触发的框选区域截图待命状态
let drawing = null;         // 进行中的笔画 / 橡皮手势 / 框选
let eraserGesture = null;   // 橡皮擦单手势快照（mousedown -> mouseup 打包为 1 条原子 replace 事务）

const stampAssetMap = new Map(); // assetFile -> dataURL（内存水合表，不进持久化 JSON）
let initSeq = 0;            // 每次 init 递增，拦截跨标签页过时异步响应
let pasteSeq = 0;
let pendingPasteReq = null; // { requestId, initSeq, pointer, canvasSize }
let lastPointerCanvas = null; // 最近一次画布内鼠标逻辑坐标
let lastPasteAnchorKey = '';
let lastPasteCount = 0;

const isPinSurface = () => surfaceKind === 'board' || surfaceKind === 'image';
const toCanvasPt = (x, y) => (isPinSurface() ? [x / boardZoom, y / boardZoom] : [x, y]);
const scaleFactorForInput = () => (isPinSurface() ? boardZoom : 1);
const isDomItem = (it) => !!(it && (it.type === 'note' || it.type === 'loupe' || it.type === 'stamp'));
const clone = (v) => JSON.parse(JSON.stringify(v));

function isTextInputActive() {
  const el = document.activeElement;
  return !!(el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'));
}

function getLogicalCanvasSize() {
  if (isPinSurface() && boardShell && typeof boardShell.getCanvasSize === 'function') {
    const s = boardShell.getCanvasSize();
    if (s && s.width > 0 && s.height > 0) return s;
  }
  return { width: Math.max(1, window.innerWidth), height: Math.max(1, window.innerHeight) };
}

// 增量维护受控 body 类（严禁覆写 document.body.className，保护 board-dragging/board-space-drag/shooting）
function syncBodyClasses() {
  const cl = document.body.classList;
  cl.toggle('view', mode === 'view');
  cl.toggle('draw', mode === 'draw');
  cl.toggle('has-items', items.length > 0);
  cl.toggle('tool-select', tool === 'select');
  cl.toggle('tool-note', tool === 'note');
  cl.toggle('tool-eraser', tool === 'eraser');
  cl.toggle('editing-note', editingNote);
  cl.toggle('region-shot-armed', regionShotArm);
}

/* ---------- 多区滚动跟随 ---------- */

let liveRegions = [];
const easedOff = new Map();
let regionRAF = null;
const elCache = new Map();   // item.id -> 渲染出的 DOM/SVG 元素
const bboxCache = new Map(); // item.id -> 逻辑包围盒缓存
const cy = (clientY) => clientY;

function anchorOf(it) {
  if (!it) return [0, 0];
  if (it.type === 'note' || it.type === 'loupe' || it.type === 'stamp' || it.type === 'step') return [it.x, it.y];
  if (it.from) return it.from;
  if (it.points && it.points.length) return it.points[0];
  return [0, 0];
}
function roffAt(x, y) {
  const key = geo.pickRegion(liveRegions, x, y);
  const r = key && liveRegions.find((rr) => rr.key === key);
  return r ? r.off : null;
}
function regionFor(it) {
  if (typeof it.roff0 !== 'number') return null;
  const a = anchorOf(it);
  const key = geo.pickRegion(liveRegions, a[0], a[1]);
  return key ? liveRegions.find((r) => r.key === key) : null;
}
function dyOf(it, reg) {
  reg = reg || regionFor(it);
  if (!reg) return 0;
  const eased = easedOff.has(reg.key) ? easedOff.get(reg.key) : reg.off;
  return -(eased - it.roff0);
}
function bboxOf(it) {
  if (!it) return null;
  if (it.type === 'stamp') {
    return { x: it.x, y: it.y, w: it.w, h: it.h };
  }
  if (it.type === 'step') {
    const r = Number.isFinite(it.radius) ? it.radius : 14;
    return { x: it.x - r, y: it.y - r, w: r * 2, h: r * 2 };
  }
  if (bboxCache.has(it.id)) return bboxCache.get(it.id);
  const el = elCache.get(it.id);
  if (!el) return null;
  let b;
  if (it.type === 'note' || it.type === 'loupe') {
    b = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
  } else {
    try {
      const g = (it.type === 'ruler' ? el.querySelector('rect') : el).getBBox();
      b = { x: g.x, y: g.y, w: g.width, h: g.height };
    } catch { b = null; }
  }
  if (!b || (b.w === 0 && b.h === 0)) return null;
  bboxCache.set(it.id, b);
  return b;
}
function isItemVisible(it) {
  const el = elCache.get(it.id);
  return !!(el && el.style.visibility !== 'hidden');
}
function outsideRegion(it, dy, reg) {
  const b = bboxOf(it);
  if (!b) return false;
  const scale = Number.isFinite(it.scale) ? Math.max(0.4, Math.min(2.6, it.scale)) : 1;
  const rad = it.type === 'note' ? (it.rot || 0) * Math.PI / 180 : 0;
  const w = scale * (Math.abs(Math.cos(rad)) * b.w + Math.abs(Math.sin(rad)) * b.h);
  const h = scale * (Math.abs(Math.sin(rad)) * b.w + Math.abs(Math.cos(rad)) * b.h);
  return geo.outside(b.x + (b.w - w) / 2, b.y + dy + (b.h - h) / 2, w, h, reg.rect);
}
function bindPending() {
  for (const it of items) {
    if (typeof it.roff0 === 'number') continue;
    const a = anchorOf(it);
    const key = geo.pickRegion(liveRegions, a[0], a[1]);
    if (!key) continue;
    const r = liveRegions.find((rr) => rr.key === key);
    if (r) it.roff0 = r.off;
  }
}
function applyItemTransform(it, dy = dyOf(it)) {
  const el = elCache.get(it.id);
  if (!el) return;
  const scale = Number.isFinite(it.scale) ? Math.max(0.4, Math.min(2.6, it.scale)) : 1;
  if (it.type === 'ruler') updateRulerLabel(el, it);
  if (isDomItem(it)) {
    const rot = it.type === 'note' ? (it.rot || 0) : 0;
    el.style.transformOrigin = 'center center';
    el.style.transform = `translateY(${dy}px) rotate(${rot}deg) scale(${scale})`;
  } else {
    if (scale === 1) { el.setAttribute('transform', `translate(0 ${dy})`); return; }
    const b = bboxOf(it);
    const cx = b ? b.x + b.w / 2 : 0;
    const cyB = b ? b.y + b.h / 2 : 0;
    el.setAttribute('transform', `translate(0 ${dy}) translate(${cx} ${cyB}) scale(${scale}) translate(${-cx} ${-cyB})`);
  }
}
function applyRegions() {
  bindPending();
  for (const it of items) {
    const el = elCache.get(it.id);
    if (!el) continue;
    const reg = regionFor(it);
    const dy = dyOf(it, reg);
    applyItemTransform(it, dy);
    el.style.visibility = (reg && outsideRegion(it, dy, reg)) ? 'hidden' : '';
  }
  if (selectionLayer) selectionLayer.refresh();
}
function easeRegions() {
  let moving = false;
  for (const r of liveRegions) {
    const cur = easedOff.has(r.key) ? easedOff.get(r.key) : r.off;
    const d = r.off - cur;
    if (Math.abs(d) < 0.5) easedOff.set(r.key, r.off);
    else { easedOff.set(r.key, cur + d * 0.35); moving = true; }
  }
  applyRegions();
  regionRAF = moving ? requestAnimationFrame(easeRegions) : null;
}
function snapRegions() {
  if (regionRAF) { cancelAnimationFrame(regionRAF); regionRAF = null; }
  for (const r of liveRegions) easedOff.set(r.key, r.off);
  applyRegions();
}

/* ---------- 矢量与 DOM 元素渲染 ---------- */

function resolveColor(c) {
  return COLORS[c] || c || COLORS.red;
}

function makeCleanArrow(item) {
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('class', 'arrow-clean');
  g.dataset.id = item.id;
  const shaft = document.createElementNS(SVG_NS, 'path');
  shaft.setAttribute('class', 'arrow-shaft');
  const head = document.createElementNS(SVG_NS, 'polygon');
  head.setAttribute('class', 'arrow-head');
  head.setAttribute('stroke', 'none');
  g.appendChild(shaft);
  g.appendChild(head);
  updateCleanArrow(g, item);
  return g;
}

function updateCleanArrow(g, item) {
  const col = resolveColor(item.color);
  const sw = drawGeom.strokeWidthOf(item);
  const geoA = drawGeom.cleanArrowGeometry(item);
  const shaft = g.querySelector('.arrow-shaft');
  const head = g.querySelector('.arrow-head');
  if (shaft) {
    shaft.setAttribute('d', geoA.shaftPath);
    shaft.setAttribute('stroke', col);
    shaft.setAttribute('stroke-width', String(sw));
  }
  if (head) {
    head.setAttribute('points', geoA.headPolygonStr);
    head.setAttribute('fill', col);
  }
}

function makeStep(item) {
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('class', 'step-item');
  g.dataset.id = item.id;
  const circle = document.createElementNS(SVG_NS, 'circle');
  circle.setAttribute('class', 'step-circle');
  circle.setAttribute('stroke-width', '2');
  const txt = document.createElementNS(SVG_NS, 'text');
  txt.setAttribute('class', 'step-label');
  txt.setAttribute('text-anchor', 'middle');
  txt.setAttribute('dominant-baseline', 'central');
  txt.setAttribute('font-family', "'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif");
  txt.setAttribute('font-weight', '700');
  txt.setAttribute('stroke', 'none');
  g.appendChild(circle);
  g.appendChild(txt);
  updateStepEl(g, item);
  return g;
}

function updateStepEl(g, item) {
  const col = resolveColor(item.color);
  const contrast = drawGeom.stepContrast(col);
  const r = Number.isFinite(item.radius) ? item.radius : 14;
  const num = Math.max(1, Math.min(999, Math.round(Number(item.number) || 1)));
  const circle = g.querySelector('.step-circle');
  const txt = g.querySelector('.step-label');
  if (circle) {
    circle.setAttribute('cx', String(item.x));
    circle.setAttribute('cy', String(item.y));
    circle.setAttribute('r', String(r));
    circle.setAttribute('fill', col);
    circle.setAttribute('stroke', contrast.ring);
  }
  if (txt) {
    txt.setAttribute('x', String(item.x));
    txt.setAttribute('y', String(item.y));
    txt.setAttribute('font-size', String(drawGeom.stepFontSize(num, r)));
    txt.setAttribute('fill', contrast.text);
    txt.textContent = String(num);
  }
}

function makePath(item) {
  if (item.type === 'arrow' && drawGeom.effectiveStyle(item) === 'clean') {
    return makeCleanArrow(item);
  }
  const p = document.createElementNS(SVG_NS, 'path');
  p.dataset.id = item.id;
  p.setAttribute('stroke', resolveColor(item.color));
  const sw = drawGeom.strokeWidthOf(item);
  p.setAttribute('stroke-width', String(sw));
  if (item.type === 'pen') {
    if (item.sharpMiter) p.setAttribute('class', 'rect-clean');
    p.setAttribute('d', item.sharp ? drawGeom.sharpPath(item.points) : drawGeom.smoothPath(item.points));
  } else if (item.type === 'hl') {
    p.setAttribute('d', item.from ? drawGeom.hlBandPath(item) : drawGeom.smoothPath(item.points));
  } else if (item.type === 'line') {
    p.setAttribute('d', drawGeom.linePath(item));
  } else if (item.type === 'arrow') {
    p.setAttribute('d', drawGeom.arrowSketchPath(item));
  } else if (item.type === 'rect') {
    if (drawGeom.effectiveStyle(item) === 'clean') p.setAttribute('class', 'rect-clean');
    p.setAttribute('d', drawGeom.rectPath(item));
  } else if (item.type === 'ellipse') {
    p.setAttribute('d', drawGeom.ellipsePath(item));
  }
  return p;
}

function makeStamp(item) {
  const div = document.createElement('div');
  div.className = 'stamp';
  div.dataset.id = item.id;
  div.style.left = item.x + 'px';
  div.style.top = item.y + 'px';
  div.style.width = item.w + 'px';
  div.style.height = item.h + 'px';
  const src = item.assetFile ? stampAssetMap.get(item.assetFile) : null;
  if (src) {
    const img = document.createElement('img');
    img.src = src;
    img.alt = '';
    img.draggable = false;
    div.appendChild(img);
  } else {
    div.classList.add('missing');
    div.textContent = '图片已缺失';
  }
  return div;
}

function makeNote(item) {
  const div = document.createElement('div');
  const isClean = drawGeom.effectiveStyle(item) === 'clean';
  div.className = 'note' + (isClean ? ' style-clean' : '') + (String(selectedId) === String(item.id) ? ' sel' : '');
  div.dataset.id = item.id;
  div.style.left = item.x + 'px';
  div.style.top = item.y + 'px';
  div.style.fontSize = (item.size || 19) + 'px';
  if (Number.isFinite(item.maxWidth) && item.maxWidth > 0) {
    div.style.maxWidth = Math.round(item.maxWidth) + 'px';
  }
  div.style.color = resolveColor(item.color);
  div.style.transform = `rotate(${item.rot || 0}deg)`;
  div.title = '拖动移动 · 双击改字 · 滚轮缩放 · 选中后点颜色改色 · 右键删除';
  div.textContent = item.text || '';
  bindNote(div, item);
  return div;
}

function rulerDims(item) {
  const [x1, y1] = item.from, [x2, y2] = item.to;
  const x = Math.min(x1, x2), y = Math.min(y1, y2), w = Math.abs(x2 - x1), h = Math.abs(y2 - y1);
  const dpr = window.devicePixelRatio || 1;
  const scale = Number.isFinite(item.scale) ? Math.max(0.4, Math.min(2.6, item.scale)) : 1;
  return { x, y, w, h, scale, cx: x + w / 2, cy: y + h / 2, pw: Math.round(w * scale * dpr), ph: Math.round(h * scale * dpr) };
}
function makeRuler(item) {
  const g = document.createElementNS(SVG_NS, 'g');
  g.dataset.id = item.id;
  const col = resolveColor(item.color);
  const rect = document.createElementNS(SVG_NS, 'rect');
  rect.setAttribute('fill', 'none'); rect.setAttribute('stroke', col);
  rect.setAttribute('stroke-width', '1.6'); rect.setAttribute('stroke-dasharray', '5 3');
  const txt = document.createElementNS(SVG_NS, 'text');
  txt.setAttribute('text-anchor', 'end'); txt.setAttribute('dominant-baseline', 'central');
  txt.setAttribute('font-family', "'Segoe UI', system-ui, sans-serif");
  txt.setAttribute('font-size', '13'); txt.setAttribute('font-weight', '600');
  txt.setAttribute('fill', '#fff'); txt.setAttribute('stroke', '#18181b');
  txt.setAttribute('stroke-width', '4'); txt.setAttribute('paint-order', 'stroke');
  g.appendChild(rect); g.appendChild(txt);
  updateRuler(g, item);
  return g;
}
function updateRuler(g, item) {
  const d = rulerDims(item);
  const rect = g.querySelector('rect'), txt = g.querySelector('text');
  rect.setAttribute('x', d.x); rect.setAttribute('y', d.y);
  rect.setAttribute('width', d.w); rect.setAttribute('height', d.h);
  txt.setAttribute('x', d.x + d.w); txt.setAttribute('y', d.y + d.h + 12);
  updateRulerLabel(g, item);
}
function updateRulerLabel(g, item) {
  const d = rulerDims(item), txt = g.querySelector('text');
  const label = d.pw + ' × ' + d.ph + ' px';
  if (txt.textContent !== label) txt.textContent = label;
  const x = d.x + d.w, y = d.y + d.h;
  const transform = `translate(${x} ${y}) scale(${1 / d.scale}) translate(${-x} ${-y})`;
  if (txt.getAttribute('transform') !== transform) txt.setAttribute('transform', transform);
}

function makeLoupe(item) {
  const div = document.createElement('div');
  div.className = 'loupe' + (item.shape === 'circle' ? ' circle' : '');
  div.dataset.id = item.id;
  div.style.left = item.x + 'px';
  div.style.top = item.y + 'px';
  const z = item.zoom || 2;
  div.style.width = (item.w * z) + 'px';
  div.style.height = (item.h * z) + 'px';
  div.style.backgroundImage = 'url(' + item.img + ')';
  div.title = '放大镜(那一刻的快照)· 拖动移动 · 右键删除';
  bindLoupe(div, item);
  return div;
}
function bindLoupe(div, item) {
  div.addEventListener('mousedown', (e) => {
    if (mode !== 'draw' || e.button !== 0 || tool === 'select' || tool === 'eraser') return;
    if (boardShell && boardShell.isSpaceDragging()) return;
    e.stopPropagation();
    const before = clone(item);
    const startX = e.clientX, startY = e.clientY;
    const origX = item.x, origY = item.y;
    const z = scaleFactorForInput();
    let moved = false;
    const move = (ev) => {
      moved = true;
      item.x = origX + (ev.clientX - startX) / z;
      item.y = origY + (ev.clientY - startY) / z;
      div.style.left = item.x + 'px';
      div.style.top = item.y + 'px';
      bboxCache.delete(item.id);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (moved) {
        history.push({ op: 'update', id: item.id, before, after: clone(item) });
        syncHistoryButtons();
        save();
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
}

function createDomForItem(item) {
  if (item.type === 'note') return makeNote(item);
  if (item.type === 'loupe') return makeLoupe(item);
  if (item.type === 'stamp') return makeStamp(item);
  if (item.type === 'ruler') return makeRuler(item);
  if (item.type === 'step') return makeStep(item);
  return makePath(item);
}

function layerForItem(item) {
  if (item.type === 'stamp') return stampsLayer;
  if (item.type === 'note' || item.type === 'loupe') return notesLayer;
  if (item.type === 'hl') return hlLayer;
  return inkLayer;
}

function renderItem(item) {
  const el = createDomForItem(item);
  layerForItem(item).appendChild(el);
  elCache.set(item.id, el);
  bboxCache.delete(item.id);
  applyItemTransform(item);
  return el;
}

// 原位刷新单个对象 DOM（支持 clean arrow <g> ↔ sketch arrow <path> 结构切换并严格保持 Z 序）。
function updateItemDom(item) {
  if (!item) return;
  const oldEl = elCache.get(item.id);
  if (!oldEl) { renderItem(item); return; }
  // 正在编辑文字的便签原地更新样式，不重挂 DOM 防失焦丢光标
  if (item.type === 'note' && oldEl.classList.contains('editing')) {
    oldEl.style.left = item.x + 'px';
    oldEl.style.top = item.y + 'px';
    oldEl.style.fontSize = (item.size || 19) + 'px';
    oldEl.style.color = resolveColor(item.color);
    oldEl.classList.toggle('style-clean', drawGeom.effectiveStyle(item) === 'clean');
    if (Number.isFinite(item.maxWidth) && item.maxWidth > 0) oldEl.style.maxWidth = Math.round(item.maxWidth) + 'px';
    else oldEl.style.maxWidth = '';
    bboxCache.delete(item.id);
    applyItemTransform(item);
    return;
  }
  const newEl = createDomForItem(item);
  oldEl.replaceWith(newEl);
  elCache.set(item.id, newEl);
  bboxCache.delete(item.id);
  applyItemTransform(item);
}

function renderAll() {
  if (stampsLayer) stampsLayer.innerHTML = '';
  inkLayer.innerHTML = '';
  hlLayer.innerHTML = '';
  notesLayer.innerHTML = '';
  elCache.clear();
  bboxCache.clear();
  items.forEach(renderItem);
  applyRegions();
  syncBodyClasses();
  syncHistoryButtons();
  syncSubToolbarFromSelection();
}

function removeDom(id) {
  const cached = elCache.get(id);
  if (cached && cached.parentNode) cached.remove();
  document.querySelectorAll(`[data-id="${id}"]`).forEach((el) => el.remove());
  elCache.delete(id);
  bboxCache.delete(id);
}

/* ---------- 数据持久化与历史事务 ---------- */

let saveTimer = null;
function flushPendingSave() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  ipcRenderer.send('annotations-changed', persistableItems());
}
function persistableItems() {
  const out = [];
  for (const it of items) {
    if (!it || it.type === 'loupe') continue;
    if (it.type === 'stamp' && Object.prototype.hasOwnProperty.call(it, 'dataURL')) {
      const copy = { ...it };
      delete copy.dataURL;
      out.push(copy);
    } else {
      out.push(it);
    }
  }
  return out;
}
function saveNow() {
  syncBodyClasses();
  clearTimeout(saveTimer);
  saveTimer = null;
  if (boardShell) boardShell.markDirty();
  ipcRenderer.send('annotations-changed', persistableItems());
}
function save() {
  syncBodyClasses();
  if (boardShell) boardShell.markDirty();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    ipcRenderer.send('annotations-changed', persistableItems());
  }, 350);
}

function syncHistoryButtons() {
  if (undoBtn) undoBtn.disabled = !history.canUndo();
  if (redoBtn) redoBtn.disabled = !history.canRedo();
}

function shiftItemCoords(it, dx, dy) {
  drawGeom.translateItem(it, dx, dy);
}

function shiftAllItems(dx, dy) {
  if (!dx && !dy) return;
  for (const it of items) shiftItemCoords(it, dx, dy);
  history.shiftAll(dx, dy, shiftItemCoords);
  renderAll();
  saveNow();
}

function addItem(item, { recordHistory = true } = {}) {
  const idx = items.length;
  items.push(item);
  renderItem(item);
  if (recordHistory) {
    history.push({ op: 'add', item, index: idx });
    syncHistoryButtons();
  }
  save();
}

function deleteItem(id, { recordHistory = true } = {}) {
  const idx = items.findIndex((it) => String(it.id) === String(id));
  if (idx === -1) return;
  const removed = items[idx];
  if (recordHistory) {
    history.push({ op: 'del', item: removed, index: idx });
    syncHistoryButtons();
  }
  items.splice(idx, 1);
  removeDom(id);
  if (String(selectedId) === String(id)) {
    selectedId = null;
    if (selectionLayer) selectionLayer.clear();
    syncSubToolbarFromSelection();
  }
  save();
}

function undo() {
  finishEraserGesture();
  const res = history.undo(items);
  if (!res.changed) return;
  items = res.items;
  renderAll();
  save();
}

function redo() {
  finishEraserGesture();
  const res = history.redo(items);
  if (!res.changed) return;
  items = res.items;
  renderAll();
  save();
}

/* ---------- 独立选框交互层集成 ---------- */

function getSelectedItem() {
  if (selectedId === null || selectedId === undefined) return null;
  return items.find((it) => String(it.id) === String(selectedId)) || null;
}

const selectionLayer = window.WASelectionLayer ? window.WASelectionLayer.create({
  svgEl: selectionSvg,
  getItems: () => items,
  getMode: () => mode,
  getTool: () => tool,
  getZoom: () => scaleFactorForInput(),
  toCanvasPt: (x, y) => toCanvasPt(x, y),
  isSpaceDragging: () => !!(boardShell && boardShell.isSpaceDragging()),
  getItemOffsetY: (it) => dyOf(it),
  getNoteBox: (it) => bboxOf(it),
  isVisible: (it) => isItemVisible(it),
  onSelectionChange: (id) => {
    selectedId = id;
    notesLayer.querySelectorAll('.note').forEach((n) => n.classList.toggle('sel', String(n.dataset.id) === String(id)));
    syncSubToolbarFromSelection();
  },
  onItemMutated: (item) => {
    updateItemDom(item);
  },
  onCommitUpdate: (id, beforeSnap, afterSnap, mergeKey) => {
    history.push({ op: 'update', id, before: beforeSnap, after: afterSnap, mergeKey: mergeKey || null });
    syncHistoryButtons();
    syncSubToolbarFromSelection();
    save();
  },
  onDblClickNote: (item) => {
    const div = elCache.get(item.id);
    if (div) editNote(div, item, { isNew: false });
  },
  onDblClickStep: (item) => {
    focusStepNumInput(item);
  },
  onDeleteSelected: (id) => {
    deleteItem(id);
  },
}) : null;

function selectNote(item) {
  selectedId = item ? item.id : null;
  notesLayer.querySelectorAll('.note').forEach((n) => n.classList.toggle('sel', item && String(n.dataset.id) === String(item.id)));
  if (selectionLayer && tool === 'select') selectionLayer.select(selectedId);
  else syncSubToolbarFromSelection();
}
function clearNoteSelection() {
  selectedId = null;
  notesLayer.querySelectorAll('.note.sel').forEach((n) => n.classList.remove('sel'));
  if (selectionLayer) selectionLayer.clear();
  else syncSubToolbarFromSelection();
}

/* ---------- 便签编辑与事务分流 ---------- */

function bindNote(div, item) {
  div.addEventListener('mousedown', (e) => {
    if (mode !== 'draw' || div.classList.contains('editing')) return;
    if (tool === 'select' || tool === 'eraser') return;
    if (boardShell && boardShell.isSpaceDragging()) return;
    if (e.button !== 0) return;
    e.stopPropagation();
    selectNote(item);
    const before = clone(item);
    const startX = e.clientX, startY = e.clientY;
    const origX = item.x, origY = item.y;
    const z = scaleFactorForInput();
    let moved = false;
    const move = (ev) => {
      moved = true;
      item.x = origX + (ev.clientX - startX) / z;
      item.y = origY + (ev.clientY - startY) / z;
      div.style.left = item.x + 'px';
      div.style.top = item.y + 'px';
      bboxCache.delete(item.id);
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (moved) {
        history.push({ op: 'update', id: item.id, before, after: clone(item) });
        syncHistoryButtons();
        save();
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  });
  div.addEventListener('wheel', (e) => {
    if (mode !== 'draw') return;
    if (wheelMode === 'zoom' && !div.classList.contains('editing')) return;
    e.preventDefault(); e.stopPropagation();
    const before = clone(item);
    const s = Math.max(10, Math.min(80, (item.size || 19) + (e.deltaY < 0 ? 2 : -2)));
    if (s === item.size) return;
    item.size = s;
    div.style.fontSize = s + 'px';
    bboxCache.delete(item.id);
    selectNote(item);
    history.push({ op: 'update', id: item.id, before, after: clone(item), mergeKey: 'notesize:' + item.id });
    syncHistoryButtons();
    if (selectionLayer) selectionLayer.refresh();
    save();
  }, { passive: false });
  div.addEventListener('dblclick', (e) => {
    if (mode !== 'draw' || tool === 'select' || tool === 'eraser') return;
    e.stopPropagation();
    editNote(div, item, { isNew: false });
  });
}

function commitNoteEl(div, item) {
  if (!div || !div.classList.contains('editing')) return;
  const ctx = div._noteEditCtx || { isNew: false, beforeSnap: null };
  delete div._noteEditCtx;
  div.contentEditable = 'false';
  div.classList.remove('editing');
  editingNote = notesLayer.querySelectorAll('.note.editing').length > 0;
  syncBodyClasses();

  item.text = div.innerText.replace(/\n+$/, '');
  bboxCache.delete(item.id);
  const idx = items.findIndex((it) => String(it.id) === String(item.id));

  if (ctx.isNew) {
    if (!item.text.trim()) {
      if (idx !== -1) items.splice(idx, 1);
      removeDom(item.id);
      if (String(selectedId) === String(item.id)) selectedId = null;
      syncBodyClasses();
    } else {
      history.push({ op: 'add', item: clone(item), index: idx >= 0 ? idx : items.length - 1 });
      syncHistoryButtons();
      save();
    }
  } else {
    if (!item.text.trim()) {
      if (idx !== -1) items.splice(idx, 1);
      removeDom(item.id);
      if (String(selectedId) === String(item.id)) selectedId = null;
      if (ctx.beforeSnap) {
        history.push({ op: 'del', item: ctx.beforeSnap, index: Math.max(0, idx) });
        syncHistoryButtons();
      }
      save();
    } else if (!ctx.beforeSnap || ctx.beforeSnap.text !== item.text) {
      if (ctx.beforeSnap) {
        history.push({ op: 'update', id: item.id, before: ctx.beforeSnap, after: clone(item) });
        syncHistoryButtons();
      }
      save();
    }
  }
  if (selectionLayer) selectionLayer.refresh();
  syncSubToolbarFromSelection();
}

function commitEditingNotes() {
  notesLayer.querySelectorAll('.note.editing').forEach((div) => {
    const it = items.find((x) => String(x.id) === String(div.dataset.id));
    if (it) commitNoteEl(div, it);
  });
  commitStepInput();
}

function editNote(div, item, opts = {}) {
  const isNew = !!(opts && opts.isNew);
  if (!div || !item) return;
  selectNote(item);
  div._noteEditCtx = { isNew, beforeSnap: isNew ? null : clone(item) };
  div.classList.add('editing');
  div.contentEditable = 'true';
  editingNote = true;
  syncBodyClasses();
  requestAnimationFrame(() => {
    if (!div.classList.contains('editing')) return;
    div.focus();
    const r = document.createRange();
    r.selectNodeContents(div);
    r.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  });
  const finish = () => commitNoteEl(div, item);
  div.addEventListener('blur', finish, { once: true });
  div.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
      e.preventDefault(); e.stopPropagation(); div.blur();
    }
  });
}

/* ---------- 序号气泡数字框编辑 ---------- */

let stepInputOrigNum = null;
let stepInputItemId = null;

function focusStepNumInput(item) {
  if (!stepNumInput || !item || item.type !== 'step') return;
  syncSubToolbarFromSelection();
  stepInputOrigNum = item.number;
  stepInputItemId = item.id;
  stepNumInput.value = String(item.number || 1);
  requestAnimationFrame(() => {
    stepNumInput.focus();
    stepNumInput.select();
  });
}

function commitStepInput({ cancel = false } = {}) {
  if (!stepNumInput || stepInputItemId === null) return;
  const targetId = stepInputItemId;
  const origNum = stepInputOrigNum;
  stepInputItemId = null;
  stepInputOrigNum = null;
  const item = items.find((it) => String(it.id) === String(targetId) && it.type === 'step');
  if (!item) return;
  if (cancel) {
    stepNumInput.value = String(origNum || item.number || 1);
    return;
  }
  const parsed = parseInt(String(stepNumInput.value || '').trim(), 10);
  const nextNum = Number.isFinite(parsed) ? drawGeom.clamp(parsed, 1, 999) : (origNum || item.number || 1);
  stepNumInput.value = String(nextNum);
  if (nextNum === item.number) return;
  const before = clone(item);
  item.number = nextNum;
  updateItemDom(item);
  history.push({ op: 'update', id: item.id, before, after: clone(item) });
  syncHistoryButtons();
  if (selectionLayer) selectionLayer.refresh();
  save();
}

function adjustSelectedStep(delta) {
  const item = getSelectedItem();
  if (!item || item.type !== 'step') return;
  const nextNum = drawGeom.clamp((item.number || 1) + delta, 1, 999);
  if (nextNum === item.number) return;
  const before = clone(item);
  item.number = nextNum;
  updateItemDom(item);
  if (stepNumInput) stepNumInput.value = String(nextNum);
  history.push({ op: 'update', id: item.id, before, after: clone(item) });
  syncHistoryButtons();
  if (selectionLayer) selectionLayer.refresh();
  save();
}

if (stepNumInput) {
  stepNumInput.addEventListener('focus', () => {
    const item = getSelectedItem();
    if (item && item.type === 'step') {
      stepInputOrigNum = item.number;
      stepInputItemId = item.id;
    }
  });
  stepNumInput.addEventListener('blur', () => commitStepInput({ cancel: false }));
  stepNumInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      stepNumInput.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation();
      commitStepInput({ cancel: true });
      stepNumInput.blur();
    }
  });
}
if (stepNumDecBtn) stepNumDecBtn.addEventListener('click', () => adjustSelectedStep(-1));
if (stepNumIncBtn) stepNumIncBtn.addEventListener('click', () => adjustSelectedStep(1));

/* ---------- 双模式橡皮擦与单手势原子撤销 ---------- */

let eraserRadius = 30;
const eraserRing = document.getElementById('eraser-ring');
function updateRing(x, y) {
  if (!eraserRing) return;
  eraserRing.style.left = x + 'px'; eraserRing.style.top = y + 'px';
  eraserRing.style.width = (eraserRadius * 2) + 'px'; eraserRing.style.height = (eraserRadius * 2) + 'px';
}

function startEraserGesture() {
  if (eraserGesture) return;
  const origById = new Map();
  items.forEach((it, idx) => origById.set(String(it.id), { item: clone(it), index: idx }));
  eraserGesture = { origById, touchedOrigIds: new Set(), changed: false };
}

function finishEraserGesture() {
  if (!eraserGesture) return;
  const g = eraserGesture;
  eraserGesture = null;
  if (!g.changed) return;

  const removed = [];
  for (const idKey of g.touchedOrigIds) {
    const orig = g.origById.get(idKey);
    if (orig) removed.push({ item: orig.item, index: orig.index });
  }
  removed.sort((a, b) => a.index - b.index);

  const added = [];
  items.forEach((it, idx) => {
    if (!g.origById.has(String(it.id))) {
      added.push({ item: clone(it), index: idx });
    }
  });

  if (removed.length || added.length) {
    history.push({ op: 'replace', removed, added });
    syncHistoryButtons();
    if (selectionLayer) selectionLayer.refresh();
    syncSubToolbarFromSelection();
    save();
  }
}

function eraseInCircle(cx, cy) {
  startEraserGesture();
  const [lx, ly] = toCanvasPt(cx, cy);
  const lr = eraserRadius / scaleFactorForInput();
  let mutated = false;

  for (const it of [...items]) {
    if (!it || it.type === 'stamp') continue;
    if (!isItemVisible(it)) continue;
    const res = drawGeom.eraseItemWithCircle(it, [lx, ly], lr, {
      mode: eraserMode,
      getItemOffsetY: dyOf,
      getNoteBox: bboxOf,
      isVisible: isItemVisible,
      allocId: () => nextId++,
    });
    if (res.action === 'unchanged') continue;
    const idx = items.findIndex((x) => String(x.id) === String(it.id));
    if (idx === -1) continue;

    if (eraserGesture && eraserGesture.origById.has(String(it.id))) {
      eraserGesture.touchedOrigIds.add(String(it.id));
    }

    if (res.action === 'delete') {
      items.splice(idx, 1);
      removeDom(it.id);
      if (String(selectedId) === String(it.id)) {
        selectedId = null;
        if (selectionLayer) selectionLayer.clear();
      }
      mutated = true;
    } else if (res.action === 'split' && Array.isArray(res.items) && res.items.length) {
      const oldEl = elCache.get(it.id);
      items.splice(idx, 1, ...res.items);
      const frag = document.createDocumentFragment();
      for (const piece of res.items) {
        const pieceEl = createDomForItem(piece);
        elCache.set(piece.id, pieceEl);
        bboxCache.delete(piece.id);
        applyItemTransform(piece);
        frag.appendChild(pieceEl);
      }
      if (oldEl && oldEl.parentNode) {
        oldEl.replaceWith(frag);
      } else {
        layerForItem(res.items[0]).appendChild(frag);
      }
      elCache.delete(it.id);
      bboxCache.delete(it.id);
      if (String(selectedId) === String(it.id)) {
        selectedId = null;
        if (selectionLayer) selectionLayer.clear();
      }
      mutated = true;
    }
  }

  if (mutated) {
    if (eraserGesture) eraserGesture.changed = true;
    save();
  }
}

/* ---------- 画布绘画交互 ---------- */

svg.addEventListener('mousedown', (e) => {
  if (mode !== 'draw' || e.button !== 0) return;
  if (boardShell && boardShell.isSpaceDragging()) return;
  const [x, rawY] = toCanvasPt(e.clientX, e.clientY);
  const y = cy(rawY);
  lastPointerCanvas = [x, y];

  if (regionShotArm) {
    const band = document.createElement('div');
    band.className = 'loupe-band';
    band.style.left = e.clientX + 'px'; band.style.top = e.clientY + 'px'; band.style.width = '0'; band.style.height = '0';
    document.body.appendChild(band);
    drawing = { type: 'regionshot', from: [x, y], band, region: null };
    return;
  }

  // select 工具由 selection-layer 接管，严禁穿透到此处误建对象
  if (tool === 'select') return;

  clearNoteSelection();

  if (tool === 'eraser') {
    startEraserGesture();
    eraseInCircle(e.clientX, e.clientY);
    drawing = { type: 'eraser' };
    return;
  }
  if (tool === 'note') {
    const isClean = drawStyle === 'clean';
    const item = {
      id: nextId++,
      type: 'note',
      style: drawStyle,
      color,
      x,
      y: y - 12,
      text: '',
      rot: isClean ? 0 : (Math.random() * 5 - 2.5),
      size: drawGeom.widthForPreset(widthPreset, 'note'),
    };
    addItem(item, { recordHistory: false });
    const div = elCache.get(item.id);
    editNote(div, item, { isNew: true });
    return;
  }
  if (tool === 'step') {
    const item = {
      id: nextId++,
      type: 'step',
      color,
      number: drawGeom.nextStepNumber(items),
      x,
      y,
      radius: drawGeom.widthForPreset(widthPreset, 'step'),
    };
    drawing = { type: 'step', item, el: makeStep(item) };
    inkLayer.appendChild(drawing.el);
    return;
  }
  if (tool === 'ruler') {
    drawing = { type: 'ruler', item: { id: nextId++, type: 'ruler', color, from: [x, y], to: [x, y] } };
    drawing.el = makeRuler(drawing.item);
    inkLayer.appendChild(drawing.el);
    return;
  }
  if (tool === 'loupe') {
    const band = document.createElement('div');
    band.className = 'loupe-band';
    band.style.left = e.clientX + 'px'; band.style.top = e.clientY + 'px'; band.style.width = '0'; band.style.height = '0';
    document.body.appendChild(band);
    drawing = { type: 'loupe', from: [x, y], band, region: null };
    return;
  }
  if (tool === 'line' || tool === 'arrow' || tool === 'rect' || tool === 'ellipse' || tool === 'hl') {
    const item = {
      id: nextId++,
      type: tool,
      color,
      strokeWidth: drawGeom.widthForPreset(widthPreset, tool),
      from: [x, y],
      to: [x, y],
      seed: (Math.random() * 1e9) | 0,
    };
    if (tool !== 'hl') item.style = drawStyle;
    drawing = { type: tool, item, el: makePath(item) };
    (tool === 'hl' ? hlLayer : inkLayer).appendChild(drawing.el);
    return;
  }
  if (tool === 'pen') {
    const item = {
      id: nextId++,
      type: 'pen',
      color,
      strokeWidth: drawGeom.widthForPreset(widthPreset, 'pen'),
      points: [[x, y]],
    };
    drawing = { type: 'pen', item, el: makePath(item) };
    inkLayer.appendChild(drawing.el);
  }
});

window.addEventListener('mousemove', (e) => {
  if (mode === 'draw') {
    const pt = toCanvasPt(e.clientX, e.clientY);
    lastPointerCanvas = [pt[0], cy(pt[1])];
    if (tool === 'eraser') updateRing(e.clientX, e.clientY);
  }
  if (!drawing) return;
  if (drawing.type === 'eraser') {
    if (e.buttons & 1) eraseInCircle(e.clientX, e.clientY);
    return;
  }
  const [x, rawY] = toCanvasPt(e.clientX, e.clientY);
  const y = cy(rawY);

  if (drawing.type === 'step') {
    drawing.item.x = x;
    drawing.item.y = y;
    updateStepEl(drawing.el, drawing.item);
    return;
  }
  if (drawing.type === 'ruler') {
    drawing.item.to = drawGeom.constrainDrawPoint('ruler', drawing.item.from, [x, y], e.shiftKey);
    updateRuler(drawing.el, drawing.item);
    return;
  }
  if (drawing.type === 'loupe' || drawing.type === 'regionshot') {
    const [x1, y1] = drawing.from;
    const bx = Math.min(x1, x), by = Math.min(y1, y), bw = Math.abs(x - x1), bh = Math.abs(y - y1);
    drawing.region = { x: bx, y: by, w: bw, h: bh };
    const z = scaleFactorForInput();
    const b = drawing.band;
    b.style.left = (bx * z) + 'px'; b.style.top = (by * z) + 'px'; b.style.width = (bw * z) + 'px'; b.style.height = (bh * z) + 'px';
    return;
  }
  if (drawing.type === 'line') {
    drawing.item.to = drawGeom.constrainDrawPoint('line', drawing.item.from, [x, y], e.shiftKey);
    drawing.el.setAttribute('d', drawGeom.linePath(drawing.item));
  } else if (drawing.type === 'arrow') {
    drawing.item.to = drawGeom.constrainDrawPoint('arrow', drawing.item.from, [x, y], e.shiftKey);
    if (drawGeom.effectiveStyle(drawing.item) === 'clean') updateCleanArrow(drawing.el, drawing.item);
    else drawing.el.setAttribute('d', drawGeom.arrowSketchPath(drawing.item));
  } else if (drawing.type === 'rect') {
    drawing.item.to = drawGeom.constrainDrawPoint('rect', drawing.item.from, [x, y], e.shiftKey);
    drawing.el.setAttribute('d', drawGeom.rectPath(drawing.item));
  } else if (drawing.type === 'ellipse') {
    drawing.item.to = drawGeom.constrainDrawPoint('ellipse', drawing.item.from, [x, y], e.shiftKey);
    drawing.el.setAttribute('d', drawGeom.ellipsePath(drawing.item));
  } else if (drawing.type === 'hl') {
    const [x1, y1] = drawing.item.from;
    const y2 = Math.abs(y - y1) < Math.abs(x - x1) * 0.35 ? y1 : y;
    drawing.item.to = [x, y2];
    drawing.el.setAttribute('d', drawGeom.hlBandPath(drawing.item));
  } else if (drawing.type === 'pen') {
    const pts = drawing.item.points;
    const last = pts[pts.length - 1];
    if (Math.hypot(x - last[0], y - last[1]) > 2.5) {
      pts.push([x, y]);
      drawing.el.setAttribute('d', drawGeom.smoothPath(pts));
    }
  }
});

window.addEventListener('mouseup', () => {
  if (!drawing) return;
  const d = drawing;
  drawing = null;
  if (d.type === 'eraser') {
    finishEraserGesture();
    return;
  }
  if (d.type === 'loupe') {
    if (d.band) d.band.remove();
    const r = d.region;
    if (r && r.w >= 10 && r.h >= 10) requestLoupe(r);
    return;
  }
  if (d.type === 'regionshot') {
    if (d.band) d.band.remove();
    regionShotArm = false;
    syncBodyClasses();
    svg.style.cursor = CURSORS[tool] || 'crosshair';
    const r = d.region;
    if (r && r.w >= 8 && r.h >= 8) requestRegionShot(r);
    return;
  }
  d.el.remove();
  if (d.type === 'line') {
    const [x1, y1] = d.item.from, [x2, y2] = d.item.to;
    if (Math.hypot(x2 - x1, y2 - y1) < 6) return;
  }
  if (d.type === 'arrow' || d.type === 'hl') {
    const [x1, y1] = d.item.from, [x2, y2] = d.item.to;
    if (Math.hypot(x2 - x1, y2 - y1) < 8) return;
  }
  if (d.type === 'rect' || d.type === 'ellipse' || d.type === 'ruler') {
    const [x1, y1] = d.item.from, [x2, y2] = d.item.to;
    if (Math.abs(x2 - x1) < 8 && Math.abs(y2 - y1) < 8) return;
  }
  addItem(d.item);
});

window.addEventListener('blur', () => {
  finishEraserGesture();
});

// 统一右键快捷删除：挂载在共同父容器 #board-stage，覆盖所有图层（含 stamp、select 态、step、clean arrow、note、loupe）
if (boardStage) {
  boardStage.addEventListener('contextmenu', (e) => {
    if (mode !== 'draw' || isTextInputActive()) return;
    const pt = toCanvasPt(e.clientX, e.clientY);
    const hit = drawGeom.hitTestItems(items, pt, {
      zoom: scaleFactorForInput(),
      getItemOffsetY: dyOf,
      getNoteBox: bboxOf,
      isVisible: isItemVisible,
    });
    if (hit) {
      e.preventDefault();
      e.stopPropagation();
      finishEraserGesture();
      deleteItem(hit.id);
    }
  });
}

/* ---------- 键盘快捷键（统一输入态守卫 + 防误触） ---------- */

window.addEventListener('keydown', (e) => {
  if (mode !== 'draw') return;
  const editingText = isTextInputActive();

  if (e.key === 'Escape') {
    if (editingText) return; // 便签与数字框有各自 Esc 处理
    if (clearConfirmEl && clearConfirmEl.classList.contains('open')) {
      closeClearConfirm();
      return;
    }
    if ((arrowPopover && arrowPopover.classList.contains('open')) || (shapePopover && shapePopover.classList.contains('open'))) {
      closeAllToolPopovers();
      return;
    }
    if (regionShotArm) {
      regionShotArm = false;
      syncBodyClasses();
      svg.style.cursor = CURSORS[tool] || 'crosshair';
      showShotToast('已取消区域截图');
      return;
    }
    if (selectedId !== null) {
      clearNoteSelection();
      return;
    }
    finishEraserGesture();
    ipcRenderer.send('exit-draw');
    return;
  }

  if (editingText) return;

  const ctrl = e.ctrlKey || e.metaKey;
  const keyLow = e.key.toLowerCase();

  // Ctrl+Shift+Z / Ctrl+Y 重做（必须排在 Ctrl+Z 之前）
  if (ctrl && !e.altKey && ((e.shiftKey && keyLow === 'z') || (!e.shiftKey && keyLow === 'y'))) {
    e.preventDefault();
    redo();
    return;
  }
  // Ctrl+Z 撤销
  if (ctrl && !e.shiftKey && !e.altKey && keyLow === 'z') {
    e.preventDefault();
    undo();
    return;
  }
  // Ctrl+V 画布内粘贴图片贴片或文本便签
  if (ctrl && !e.altKey && keyLow === 'v') {
    if (e.repeat) { e.preventDefault(); return; }
    e.preventDefault();
    requestCanvasPaste();
    return;
  }

  // Delete / Backspace 删除选中对象
  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId !== null) {
    e.preventDefault();
    deleteItem(selectedId);
    return;
  }

  // 方向键微调选中对象（1px / Shift 10px）
  if (selectedId !== null && selectionLayer && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : 1;
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
    selectionLayer.nudge(dx, dy);
    return;
  }

  // 无修饰键数字键 1-8 与新工具单字母快捷键 V/L/O/N
  if (!ctrl && !e.altKey) {
    if (/^[1-8]$/.test(e.key)) {
      selectTool(TOOLS[Number(e.key) - 1]);
      return;
    }
    if (keyLow === 'v') { selectTool('select'); return; }
    if (keyLow === 'l') { selectTool('line'); return; }
    if (keyLow === 'o') { selectTool('ellipse'); return; }
    if (keyLow === 'n') { selectTool('step'); return; }
  }
});

/* ---------- 画布内 Ctrl+V 粘贴（含异步竞态守卫） ---------- */

function requestCanvasPaste() {
  if (mode !== 'draw') return;
  const reqId = ++pasteSeq;
  const cs = getLogicalCanvasSize();
  const ptr = lastPointerCanvas && lastPointerCanvas[0] >= 0 && lastPointerCanvas[0] <= cs.width
    && lastPointerCanvas[1] >= 0 && lastPointerCanvas[1] <= cs.height
    ? { x: lastPointerCanvas[0], y: lastPointerCanvas[1] }
    : null;
  pendingPasteReq = { requestId: reqId, initSeq, pointer: ptr, canvasSize: cs };
  ipcRenderer.send('canvas-paste-request', { requestId: reqId, pointer: ptr, canvasSize: cs });
}

ipcRenderer.on('canvas-paste-result', (_e, res) => {
  if (!res || !pendingPasteReq || res.requestId !== pendingPasteReq.requestId) return;
  const req = pendingPasteReq;
  pendingPasteReq = null;
  if (mode !== 'draw' || req.initSeq !== initSeq) return; // 已退出涂鸦或切标签页，丢弃过时响应

  if (res.kind === 'empty') {
    showShotToast('剪贴板为空，无法粘贴');
    return;
  }

  const cs = req.canvasSize || getLogicalCanvasSize();
  const anchorX = req.pointer ? req.pointer.x : cs.width / 2;
  const anchorY = req.pointer ? req.pointer.y : cs.height / 2;
  const anchorKey = `${Math.round(anchorX / 8)},${Math.round(anchorY / 8)}`;
  if (anchorKey === lastPasteAnchorKey) lastPasteCount = (lastPasteCount + 1) % 6;
  else { lastPasteAnchorKey = anchorKey; lastPasteCount = 0; }
  const cascade = lastPasteCount * 16;

  if (res.kind === 'image' && res.assetFile && res.dataURL) {
    stampAssetMap.set(res.assetFile, res.dataURL);
    let w = Math.max(16, Number(res.logicalW) || 120);
    let h = Math.max(16, Number(res.logicalH) || 90);
    const maxW = Math.max(48, cs.width * 0.6);
    const maxH = Math.max(48, cs.height * 0.6);
    const ratio = Math.min(1, maxW / w, maxH / h);
    if (ratio < 1) {
      w = Math.max(16, Math.round(w * ratio));
      h = Math.max(16, Math.round(h * ratio));
    }
    const x = drawGeom.clamp(Math.round(anchorX - w / 2 + cascade), 0, Math.max(0, cs.width - w));
    const y = drawGeom.clamp(Math.round(anchorY - h / 2 + cascade), 0, Math.max(0, cs.height - h));
    const item = {
      id: nextId++,
      type: 'stamp',
      x,
      y,
      w,
      h,
      natW: Number(res.natW) || w,
      natH: Number(res.natH) || h,
      assetFile: res.assetFile,
    };
    addItem(item);
    selectTool('select');
    if (selectionLayer) selectionLayer.select(item.id);
    showShotToast('已粘贴图片 · 可拖移或拉角缩放');
    return;
  }

  if (res.kind === 'text' && res.text) {
    const isClean = drawStyle === 'clean';
    const maxW = Math.min(480, Math.max(220, Math.round(cs.width * 0.72)));
    const x = drawGeom.clamp(Math.round(anchorX - 80 + cascade), 8, Math.max(8, cs.width - 120));
    const y = drawGeom.clamp(Math.round(anchorY - 24 + cascade), 8, Math.max(8, cs.height - 48));
    const item = {
      id: nextId++,
      type: 'note',
      style: drawStyle,
      color,
      x,
      y,
      text: res.text,
      rot: isClean ? 0 : (Math.random() * 5 - 2.5),
      size: drawGeom.widthForPreset(widthPreset, 'note'),
      maxWidth: maxW,
    };
    addItem(item);
    selectTool('select');
    if (selectionLayer) selectionLayer.select(item.id);
    showShotToast('已粘贴文字便签');
  }
});

/* ---------- 滚轮三态与橡皮半径 ---------- */

const WHEEL_MODES = ['opacity', 'zoom', 'tool'];
let inkOpacity = 1;
let wheelMode = 'opacity';
let inkBadgeTimer = null;
const inkBadge = document.getElementById('ink-badge');
const wheelModeBtn = document.getElementById('wheel-mode');

function showInkBadge(text) {
  if (!inkBadge) return;
  inkBadge.textContent = text;
  inkBadge.classList.add('show');
  clearTimeout(inkBadgeTimer);
  inkBadgeTimer = setTimeout(() => inkBadge.classList.remove('show'), 900);
}
function applyInk(showBadge) {
  if (stampsLayer) stampsLayer.style.opacity = inkOpacity;
  svg.style.opacity = inkOpacity;
  notesLayer.style.opacity = inkOpacity;
  if (showBadge) showInkBadge('标注 ' + Math.round(inkOpacity * 100) + '%');
}
function setWheelMode(m) {
  wheelMode = m;
  if (!wheelModeBtn) return;
  wheelModeBtn.textContent = m === 'zoom' ? '🔍' : m === 'tool' ? '✎' : '◧';
  wheelModeBtn.title =
    (m === 'zoom' ? '滚轮 = 缩放鼠标指向的标注' : m === 'tool' ? '滚轮 = 切换工具' : '滚轮 = 标注透明度')
    + '(点击 / 中键 / 右键循环切换)';
}
function cycleWheelMode() {
  setWheelMode(WHEEL_MODES[(WHEEL_MODES.indexOf(wheelMode) + 1) % WHEEL_MODES.length]);
  showInkBadge(wheelMode === 'zoom' ? '🔍 滚轮 = 缩放鼠标指向的标注'
    : wheelMode === 'tool' ? '✎ 滚轮 = 切换工具'
    : '◧ 滚轮 = 标注透明度');
}
if (wheelModeBtn) {
  const cyc = (e) => { if (e) e.preventDefault(); cycleWheelMode(); };
  wheelModeBtn.addEventListener('click', cyc);
  wheelModeBtn.addEventListener('contextmenu', cyc);
  setWheelMode('opacity');
}

function zoomItemAt(e) {
  const target = e.target.closest && e.target.closest('[data-id]');
  const direct = target && items.find((it) => String(it.id) === target.dataset.id);
  if (direct) return direct;
  let nearest = null, distance = Infinity;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i], el = elCache.get(it.id);
    if (!el || el.style.visibility === 'hidden') continue;
    const b = el.getBoundingClientRect();
    const dx = Math.max(b.left - e.clientX, 0, e.clientX - b.right);
    const dy = Math.max(b.top - e.clientY, 0, e.clientY - b.bottom);
    const d = dx * dx + dy * dy;
    if (d <= 100 && d < distance) { nearest = it; distance = d; }
  }
  return nearest;
}

window.addEventListener('wheel', (e) => {
  if (mode !== 'draw') return;
  e.preventDefault();
  if (tool === 'eraser') {
    eraserRadius = Math.max(10, Math.min(120, eraserRadius + (e.deltaY > 0 ? -6 : 6)));
    updateRing(e.clientX, e.clientY);
    showInkBadge('橡皮 ' + (eraserRadius * 2) + 'px');
    return;
  }
  if (wheelMode === 'tool') {
    const i = WHEEL_TOOLS.indexOf(tool);
    const cur = i >= 0 ? i : 0;
    selectTool(WHEEL_TOOLS[(cur + (e.deltaY > 0 ? 1 : WHEEL_TOOLS.length - 1)) % WHEEL_TOOLS.length]);
    return;
  }
  if (wheelMode === 'zoom') {
    if (e.target.closest && e.target.closest('#toolbar, #sub-toolbar, #arrow-popover, #shape-popover, #clear-confirm, #more-panel, .editing')) return;
    if (!e.deltaY) return;
    const it = zoomItemAt(e);
    if (!it) { showInkBadge('请将鼠标移到要缩放的标注上或附近'); return; }
    const before = clone(it);
    const prevScale = Number.isFinite(it.scale) ? it.scale : 1;
    const scale = Math.max(0.4, Math.min(2.6, prevScale + (e.deltaY > 0 ? -0.08 : 0.08)));
    if (scale === prevScale) return;
    it.scale = scale;
    applyItemTransform(it);
    // 滚轮单对象缩放不设 mergeKey，严格保持逐级独立撤销（兼容 browser-itemzoom）
    history.push({ op: 'update', id: it.id, before, after: clone(it) });
    syncHistoryButtons();
    if (selectionLayer) selectionLayer.refresh();
    showInkBadge('缩放 ' + Math.round(scale * 100) + '%');
    save();
    return;
  }
  inkOpacity = Math.max(0.12, Math.min(1, inkOpacity + (e.deltaY > 0 ? 0.08 : -0.08)));
  applyInk(true);
}, { passive: false });

window.addEventListener('mousedown', (e) => {
  if (mode !== 'draw' || e.button !== 1) return;
  e.preventDefault();
  if (tool === 'loupe') cycleLoupeZoom();
  else cycleWheelMode();
});

/* ---------- 工具条、二级属性条与偏好同步 ---------- */

const CURSORS = { select: 'default', note: 'text', eraser: 'cell' };

function placeInk(animate) {
  const btn = document.querySelector('[data-tool].active');
  const inMore = !!(btn && btn.closest('#more-panel'));
  const inToolbar = !!(btn && btn.closest('#toolbar'));
  if (moreToggle) moreToggle.classList.toggle('active', inMore);
  if (!btn || !btn.offsetParent || !inToolbar) { toolInk.style.opacity = '0'; return; }
  if (!animate) toolInk.style.transition = 'none';
  const br = btn.getBoundingClientRect(), tr = toolbar.getBoundingClientRect();
  toolInk.style.width = br.width + 'px';
  toolInk.style.height = br.height + 'px';
  toolInk.style.transform = `translate(${br.left - tr.left}px, ${br.top - tr.top}px)`;
  toolInk.style.opacity = '1';
  if (!animate) { void toolInk.offsetWidth; toolInk.style.transition = ''; }
}

let hideTimer = null;
function showToolbar() {
  clearTimeout(hideTimer);
  toolbar.classList.remove('hiding', 'shown');
  void toolbar.offsetWidth;
  toolbar.classList.add('shown');
}
function hideToolbar() {
  closeAllToolPopovers();
  closeClearConfirm();
  if (!toolbar.classList.contains('shown')) return;
  closeMorePanel();
  toolbar.classList.remove('shown');
  toolbar.classList.add('hiding');
  clearTimeout(hideTimer);
  const done = () => { clearTimeout(hideTimer); toolbar.removeEventListener('animationend', done); toolbar.classList.remove('hiding'); };
  toolbar.addEventListener('animationend', done);
  hideTimer = setTimeout(done, 340);
}

let placeInkTimer = null;
function placeInkAfterPop() {
  clearTimeout(placeInkTimer);
  let done = false;
  const go = () => { if (done) return; done = true; clearTimeout(placeInkTimer); toolbar.removeEventListener('animationend', go); placeInk(false); };
  toolbar.addEventListener('animationend', go);
  placeInkTimer = setTimeout(go, 620);
}

/* ---------- 线条（箭头/直线）与形状（方框/椭圆）合并槽位及悬停展开菜单 ---------- */

const LINE_ICONS = {
  arrow: '↗',
  line: '<svg class="ic" viewBox="0 0 24 24"><path d="M5 19L19 5"/></svg>',
};
const LINE_TITLES = {
  arrow: '线条：箭头 (2) · 悬停切换直线',
  line: '线条：直线 (L) · 悬停切换箭头',
};
const SHAPE_ICONS = {
  rect: '▭',
  ellipse: '<svg class="ic" viewBox="0 0 24 24"><ellipse cx="12" cy="12" rx="8" ry="6"/></svg>',
};
const SHAPE_TITLES = {
  rect: '形状：方框 (3) · 悬停切换椭圆',
  ellipse: '形状：椭圆/正圆 (O) · 悬停切换方框',
};

function syncLineBtn() {
  if (arrowBtn) {
    arrowBtn.dataset.line = activeLineTool;
    arrowBtn.title = LINE_TITLES[activeLineTool] || LINE_TITLES.arrow;
  }
  if (arrowBtnIcon) arrowBtnIcon.innerHTML = LINE_ICONS[activeLineTool] || LINE_ICONS.arrow;
  if (arrowPopover) {
    arrowPopover.querySelectorAll('[data-line-opt]').forEach((b) => {
      b.classList.toggle('active', b.dataset.lineOpt === activeLineTool);
    });
  }
}

function syncShapeBtn() {
  if (shapeBtn) {
    shapeBtn.dataset.shape = activeShape;
    shapeBtn.title = SHAPE_TITLES[activeShape] || SHAPE_TITLES.rect;
  }
  if (shapeBtnIcon) shapeBtnIcon.innerHTML = SHAPE_ICONS[activeShape] || SHAPE_ICONS.rect;
  if (shapePopover) {
    shapePopover.querySelectorAll('[data-shape-opt]').forEach((b) => {
      b.classList.toggle('active', b.dataset.shapeOpt === activeShape);
    });
  }
}

const popoverCloseTimers = new Map();

function closeToolPopover(pop) {
  if (!pop) return;
  clearTimeout(popoverCloseTimers.get(pop));
  popoverCloseTimers.delete(pop);
  pop.classList.remove('open');
  pop.setAttribute('aria-hidden', 'true');
}

function closeAllToolPopovers(except) {
  for (const pop of [arrowPopover, shapePopover]) {
    if (pop && pop !== except) closeToolPopover(pop);
  }
}

function openToolPopover(trigger, pop) {
  if (!trigger || !pop || mode !== 'draw') return;
  clearTimeout(popoverCloseTimers.get(pop));
  closeAllToolPopovers(pop);
  closeClearConfirm();
  const br = trigger.getBoundingClientRect();
  const half = Math.max(58, (pop.offsetWidth || 130) / 2);
  const left = Math.max(half + 8, Math.min(window.innerWidth - half - 8, br.left + br.width / 2));
  pop.style.left = Math.round(left) + 'px';
  pop.style.top = Math.round(br.bottom + 6) + 'px';
  pop.classList.add('open');
  pop.setAttribute('aria-hidden', 'false');
}

function scheduleCloseToolPopover(pop) {
  if (!pop) return;
  clearTimeout(popoverCloseTimers.get(pop));
  popoverCloseTimers.set(pop, setTimeout(() => closeToolPopover(pop), 160));
}

function bindHoverPopover(trigger, pop, optAttr, validList, onPick) {
  if (!trigger || !pop) return;
  trigger.addEventListener('mouseenter', () => openToolPopover(trigger, pop));
  trigger.addEventListener('mouseleave', () => scheduleCloseToolPopover(pop));
  pop.addEventListener('mouseenter', () => clearTimeout(popoverCloseTimers.get(pop)));
  pop.addEventListener('mouseleave', () => scheduleCloseToolPopover(pop));
  pop.querySelectorAll(`[${optAttr}]`).forEach((opt) => {
    opt.addEventListener('click', (e) => {
      e.stopPropagation();
      const val = opt.getAttribute(optAttr);
      if (validList.includes(val)) onPick(val);
      closeToolPopover(pop);
    });
  });
}

bindHoverPopover(arrowBtn, arrowPopover, 'data-line-opt', LINE_TOOLS, (val) => {
  activeLineTool = val;
  syncLineBtn();
  selectTool(val);
});
bindHoverPopover(shapeBtn, shapePopover, 'data-shape-opt', SHAPE_TOOLS, (val) => {
  activeShape = val;
  syncShapeBtn();
  selectTool(val);
});
document.addEventListener('pointerdown', (e) => {
  if (arrowPopover && arrowPopover.classList.contains('open') && !e.target.closest('#arrow-popover, #arrow-btn')) {
    closeToolPopover(arrowPopover);
  }
  if (shapePopover && shapePopover.classList.contains('open') && !e.target.closest('#shape-popover, #shape-btn')) {
    closeToolPopover(shapePopover);
  }
});

function selectTool(name) {
  finishEraserGesture();
  closeClearConfirm();
  tool = name;
  if (LINE_TOOLS.includes(name)) {
    activeLineTool = name;
    syncLineBtn();
  } else if (SHAPE_TOOLS.includes(name)) {
    activeShape = name;
    syncShapeBtn();
  }
  if (name !== 'select' && name !== 'note') clearNoteSelection();
  const activeKey = LINE_TOOLS.includes(name) ? 'arrow' : SHAPE_TOOLS.includes(name) ? 'rect' : name;
  document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === activeKey));
  svg.style.cursor = CURSORS[name] || 'crosshair';
  syncBodyClasses();
  if (selectionLayer) selectionLayer.refresh();
  syncSubToolbarFromSelection();
  placeInk(true);
}
document.querySelectorAll('#toolbar [data-tool]').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn === arrowBtn) { selectTool(activeLineTool); return; }
    if (btn === shapeBtn) { selectTool(activeShape); return; }
    selectTool(btn.dataset.tool);
  });
});

// 橡皮擦模式 UI 同步与右键快切
function syncEraserModeUI() {
  if (!subToolbar) return;
  subToolbar.querySelectorAll('[data-eraser-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.eraserMode === eraserMode);
  });
  const eBtn = document.querySelector('[data-tool="eraser"]');
  if (eBtn) {
    eBtn.title = `橡皮 (6) · 当前：${eraserMode === 'precision' ? '精确局部擦除' : '对象整笔擦除'}（右键切换）· 滚轮调大小`;
  }
}
function setEraserMode(nextMode, { persist = true, toast = false } = {}) {
  const m = nextMode === 'precision' ? 'precision' : 'object';
  eraserMode = m;
  syncEraserModeUI();
  if (persist) ipcRenderer.send('eraser-mode-changed', { mode: m });
  if (toast) showShotToast(m === 'precision' ? '橡皮模式：精确局部擦除' : '橡皮模式：对象整笔擦除');
}
if (subToolbar) {
  subToolbar.querySelectorAll('[data-eraser-mode]').forEach((b) => {
    b.addEventListener('click', () => setEraserMode(b.dataset.eraserMode, { persist: true, toast: false }));
  });
}
const eraserToolBtn = document.querySelector('[data-tool="eraser"]');
if (eraserToolBtn) {
  eraserToolBtn.addEventListener('contextmenu', (e) => {
    e.preventDefault(); e.stopPropagation();
    setEraserMode(eraserMode === 'object' ? 'precision' : 'object', { persist: true, toast: true });
  });
}

// 粗细档位、绘图风格与按需上下文副栏显隐控制
function syncStyleAndWidthUI(selItem) {
  if (!subToolbar) return;
  const activeStyle = (selItem && drawGeom.itemSupportsStyle(selItem))
    ? drawGeom.effectiveStyle(selItem)
    : drawStyle;
  const activeWidth = (selItem && drawGeom.itemSupportsWidth(selItem))
    ? (drawGeom.presetForItem(selItem) || widthPreset)
    : widthPreset;
  subToolbar.querySelectorAll('[data-style]').forEach((b) => b.classList.toggle('active', b.dataset.style === activeStyle));
  subToolbar.querySelectorAll('[data-width]').forEach((b) => b.classList.toggle('active', b.dataset.width === activeWidth));
}

function syncSubToolbarFromSelection() {
  const selItem = getSelectedItem();
  syncStyleAndWidthUI(selItem);
  syncEraserModeUI();
  if (!subToolbar) return;

  let showWidths = false;
  let showColors = false;
  let showStyle = false;
  let showEraser = false;
  let showStepNum = false;

  if (tool === 'select') {
    if (selItem) {
      showWidths = drawGeom.itemSupportsWidth(selItem);
      showColors = drawGeom.itemSupportsColor(selItem);
      showStyle = drawGeom.itemSupportsStyle(selItem);
      showStepNum = selItem.type === 'step';
    }
  } else {
    showWidths = ['pen', 'arrow', 'rect', 'ellipse', 'line', 'hl', 'note', 'step'].includes(tool);
    showColors = ['pen', 'arrow', 'rect', 'ellipse', 'line', 'hl', 'note', 'step', 'ruler'].includes(tool);
    showStyle = ['arrow', 'rect', 'ellipse', 'line', 'note'].includes(tool);
    showEraser = tool === 'eraser';
  }

  if (showStepNum && selItem && stepNumInput && document.activeElement !== stepNumInput) {
    stepNumInput.value = String(selItem.number || 1);
  }

  const parts = [
    [subWidthsPart, showWidths],
    [subColorsPart, showColors],
    [subStylePart, showStyle],
    [eraserActionsPart, showEraser],
    [stepNumCtrlEl, showStepNum],
  ];
  let visibleCount = 0;
  for (const [el, show] of parts) {
    if (!el) continue;
    el.classList.toggle('show', show);
    el.classList.toggle('has-sep', show && visibleCount > 0);
    if (show) visibleCount++;
  }
  subToolbar.classList.toggle('visible', mode === 'draw' && visibleCount > 0);
  syncSubToolbarSeps();
  requestAnimationFrame(syncSubToolbarSeps);
}

// 窄窗折行自适应去除每行行首的多余分隔竖线（仅摘除折到新行最左侧分区的 .has-sep，零回弹抖动）。
function syncSubToolbarSeps() {
  if (!subToolbar || !subToolbar.classList.contains('visible')) return;
  const visibleParts = Array.from(subToolbar.querySelectorAll('.sub-part.show'));
  if (!visibleParts.length) return;
  // 先为除首个外的可见项置上分隔线完成自然折行布局，再精确剔除每一新行行首的分隔线
  visibleParts.forEach((el, i) => el.classList.toggle('has-sep', i > 0));
  let prevTop = visibleParts[0].offsetTop;
  for (let i = 1; i < visibleParts.length; i++) {
    const curTop = visibleParts[i].offsetTop;
    if (Math.abs(curTop - prevTop) > 6) {
      visibleParts[i].classList.remove('has-sep');
      prevTop = curTop;
    }
  }
}

if (subToolbar && typeof window.ResizeObserver === 'function') {
  new window.ResizeObserver(() => syncSubToolbarSeps()).observe(subToolbar);
}

function setWidthPreset(preset) {
  if (!drawGeom.WIDTH_PRESETS[preset]) return;
  widthPreset = preset;
  const selItem = getSelectedItem();
  if (selItem && drawGeom.itemSupportsWidth(selItem)) {
    const before = clone(selItem);
    const val = drawGeom.widthForPreset(preset, selItem.type);
    let changed = false;
    if (selItem.type === 'note') {
      if (selItem.size !== val) { selItem.size = val; changed = true; }
    } else if (selItem.type === 'step') {
      if (selItem.radius !== val) { selItem.radius = val; changed = true; }
    } else {
      if (selItem.strokeWidth !== val) { selItem.strokeWidth = val; changed = true; }
    }
    if (changed) {
      updateItemDom(selItem);
      history.push({ op: 'update', id: selItem.id, before, after: clone(selItem) });
      syncHistoryButtons();
      if (selectionLayer) selectionLayer.refresh();
      save();
    }
  }
  syncStyleAndWidthUI(selItem);
}

function setDrawStyle(nextStyle, { persist = true, applyToSelected = true } = {}) {
  const st = nextStyle === 'sketch' ? 'sketch' : 'clean';
  drawStyle = st;
  if (persist) ipcRenderer.send('draw-style-changed', { style: st });

  const selItem = applyToSelected ? getSelectedItem() : null;
  if (selItem && drawGeom.itemSupportsStyle(selItem)) {
    const prevStyle = drawGeom.effectiveStyle(selItem);
    if (prevStyle !== st) {
      const before = clone(selItem);
      selItem.style = st;
      if (selItem.type === 'note') {
        selItem.rot = st === 'clean' ? 0 : (selItem.rot || ((selItem.id % 2 === 0 ? 1 : -1) * 1.8));
      } else if (st === 'sketch' && !selItem.seed) {
        selItem.seed = (Math.random() * 1e9) | 0;
      }
      updateItemDom(selItem);
      history.push({ op: 'update', id: selItem.id, before, after: clone(selItem) });
      syncHistoryButtons();
      if (selectionLayer) selectionLayer.refresh();
      save();
    }
  }
  syncStyleAndWidthUI(getSelectedItem());
}

if (subToolbar) {
  subToolbar.querySelectorAll('[data-width]').forEach((b) => {
    b.addEventListener('click', () => setWidthPreset(b.dataset.width));
  });
  subToolbar.querySelectorAll('[data-style]').forEach((b) => {
    b.addEventListener('click', () => setDrawStyle(b.dataset.style, { persist: true, applyToSelected: true }));
  });
}

/* ---------- 调色板与吸管 ---------- */

const colorsBox = document.getElementById('colors');
function selectColorEl(el, value) {
  color = value;
  document.body.style.setProperty('--accent', COLORS[value] || value);
  colorsBox.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('active', s === el));
  const selItem = getSelectedItem();
  if (selItem && drawGeom.itemSupportsColor(selItem) && selItem.color !== value) {
    const before = clone(selItem);
    selItem.color = value;
    updateItemDom(selItem);
    history.push({ op: 'update', id: selItem.id, before, after: clone(selItem) });
    syncHistoryButtons();
    if (selectionLayer) selectionLayer.refresh();
    save();
  }
}
for (const name of Object.keys(COLORS)) {
  const s = document.createElement('span');
  s.className = 'swatch' + (name === color ? ' active' : '') + (name === 'white' ? ' light' : '');
  s.style.background = COLORS[name];
  s.title = name;
  s.addEventListener('click', () => selectColorEl(s, name));
  colorsBox.appendChild(s);
}
const customSwatch = document.createElement('span');
customSwatch.className = 'swatch custom';
customSwatch.style.display = 'none';
customSwatch.addEventListener('click', () => { if (customSwatch.dataset.hex) selectColorEl(customSwatch, customSwatch.dataset.hex); });
colorsBox.appendChild(customSwatch);
document.body.style.setProperty('--accent', COLORS[color]);

const eyedropperBtn = document.getElementById('eyedropper');
function setPickedColor(hex) {
  hex = String(hex).toUpperCase();
  customSwatch.style.background = hex;
  customSwatch.dataset.hex = hex;
  customSwatch.style.display = '';
  customSwatch.title = '取到的颜色 ' + hex + ' · 点此回到此色';
  selectColorEl(customSwatch, hex);
}
async function pickScreenColor() {
  if (mode !== 'draw') return;
  if (typeof window.EyeDropper !== 'function') { showShotToast('当前系统内核不支持屏幕取色'); return; }
  ipcRenderer.send('eyedropper-active', true);
  try {
    const res = await new window.EyeDropper().open();
    if (res && res.sRGBHex) { setPickedColor(res.sRGBHex); showShotToast('🎨 已取色 ' + res.sRGBHex.toUpperCase() + ' · 已设为画笔颜色'); }
  } catch (_) {
    /* 取消静默 */
  } finally {
    ipcRenderer.send('eyedropper-active', false);
  }
}
if (eyedropperBtn) eyedropperBtn.addEventListener('click', pickScreenColor);

/* ---------- 清空画布二次确认防误触 ---------- */

const clearBtn = document.getElementById('clear');

function closeClearConfirm() {
  if (!clearConfirmEl) return;
  clearConfirmEl.classList.remove('open');
  clearConfirmEl.setAttribute('aria-hidden', 'true');
}

function performClearCanvas() {
  finishEraserGesture();
  closeClearConfirm();
  if (!items.length) return;
  const snapshot = clone(items);
  items = [];
  selectedId = null;
  if (selectionLayer) selectionLayer.clear();
  history.push({ op: 'clear', items: snapshot });
  renderAll();
  save();
  if (surfaceKind === 'image' && boardShell && typeof boardShell.scheduleThumbRefresh === 'function') {
    boardShell.scheduleThumbRefresh(350);
  }
}

function openClearConfirm() {
  if (!clearConfirmEl) { performClearCanvas(); return; }
  if (!items.length) {
    showShotToast('当前画布没有可清空的内容');
    return;
  }
  closeAllToolPopovers();
  const inMore = !!(clearBtn && clearBtn.closest('#more-panel'));
  if (inMore) closeMorePanel();
  if (clearConfirmText) {
    clearConfirmText.textContent = surfaceKind === 'image' ? '清空贴图上的涂鸦？' : '清空当前画布标注？';
  }
  const anchorEl = (!inMore && clearBtn && clearBtn.offsetParent) ? clearBtn : toolbar;
  const br = anchorEl.getBoundingClientRect();
  const estHalf = Math.max(118, (clearConfirmEl.offsetWidth || 236) / 2);
  const left = Math.max(estHalf + 8, Math.min(window.innerWidth - estHalf - 8, br.left + br.width / 2));
  clearConfirmEl.style.left = Math.round(left) + 'px';
  clearConfirmEl.style.top = Math.round(br.bottom + 6) + 'px';
  clearConfirmEl.classList.add('open');
  clearConfirmEl.setAttribute('aria-hidden', 'false');
}

if (undoBtn) undoBtn.addEventListener('click', undo);
if (redoBtn) redoBtn.addEventListener('click', redo);
if (clearBtn) clearBtn.addEventListener('click', (e) => {
  e.stopPropagation();
  if (clearConfirmEl && clearConfirmEl.classList.contains('open')) closeClearConfirm();
  else openClearConfirm();
});
if (clearConfirmCancel) clearConfirmCancel.addEventListener('click', closeClearConfirm);
if (clearConfirmOk) clearConfirmOk.addEventListener('click', performClearCanvas);
document.addEventListener('pointerdown', (e) => {
  if (!clearConfirmEl || !clearConfirmEl.classList.contains('open')) return;
  if (!e.target.closest('#clear-confirm, #clear')) closeClearConfirm();
});
document.getElementById('done').addEventListener('click', () => {
  finishEraserGesture();
  ipcRenderer.send('exit-draw');
});
document.getElementById('chip').addEventListener('click', () => ipcRenderer.send('enter-draw'));

/* ---------- 截图当前窗口(含标注) ---------- */

const shotBtn = document.getElementById('shot');
const shotToast = document.getElementById('shot-toast');
let shotToastTimer = null;
function showShotToast(text) {
  if (!shotToast) return;
  shotToast.textContent = text;
  shotToast.classList.add('show');
  clearTimeout(shotToastTimer);
  shotToastTimer = setTimeout(() => shotToast.classList.remove('show'), 2600);
}
let shotFailSafe = null;
function restoreToolbar(toast) {
  clearTimeout(shotFailSafe);
  document.body.classList.remove('shooting');
  if (mode === 'draw') {
    showToolbar();
    toolInk.style.opacity = '0';
    placeInkAfterPop();
  }
  if (toast) showShotToast(toast);
}
function requestRegionShot(region) {
  if (document.body.classList.contains('shooting')) return;
  document.body.classList.add('shooting');
  clearTimeout(shotFailSafe);
  shotFailSafe = setTimeout(() => { if (document.body.classList.contains('shooting')) restoreToolbar('截图没有响应,请重试'); }, 4000);
  requestAnimationFrame(() => { setTimeout(() => ipcRenderer.send('capture-region', region), 40); });
}
if (shotBtn) {
  shotBtn.addEventListener('click', () => {
    if (mode !== 'draw' || document.body.classList.contains('shooting')) return;
    if (isPinSurface() && boardShell) {
      commitEditingNotes();
      void boardShell.exportBoard('copy-and-save');
      return;
    }
    document.body.classList.add('shooting');
    clearTimeout(shotFailSafe);
    shotFailSafe = setTimeout(() => {
      if (document.body.classList.contains('shooting')) restoreToolbar('截图没有响应,请重试');
    }, 2500);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      setTimeout(() => ipcRenderer.send('capture-window'), 60);
    }));
  });
  shotBtn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (mode !== 'draw' || document.body.classList.contains('shooting')) return;
    regionShotArm = true;
    syncBodyClasses();
    svg.style.cursor = 'crosshair';
    showShotToast('框选要截图的区域(松手即截)');
  });
}
ipcRenderer.on('capture-result', (e, res) => {
  restoreToolbar(res && res.ok ? '📷 已复制到剪贴板 · 已存到「图片\\Window Annotator」' : ('截图失败' + (res && res.error ? ':' + res.error : '')));
});

/* ---------- 放大镜 ---------- */

const LOUPE_ZOOMS = [2, 3, 4];
let loupeZoom = 2;
function cycleLoupeZoom() {
  loupeZoom = LOUPE_ZOOMS[(LOUPE_ZOOMS.indexOf(loupeZoom) + 1) % LOUPE_ZOOMS.length];
  showShotToast('放大镜倍率:' + loupeZoom + '×');
}
let loupeShape = 'rect';
(function () {
  const btn = document.querySelector('[data-tool="loupe"]');
  if (!btn) return;
  const upd = () => { btn.title = '放大镜(框一块放大)· 形状:' + (loupeShape === 'circle' ? '圆形' : '矩形') + '(右键切)· 中键切倍率(2/3/4×)'; };
  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault(); e.stopPropagation();
    loupeShape = loupeShape === 'rect' ? 'circle' : 'rect';
    upd(); showShotToast('放大镜形状:' + (loupeShape === 'circle' ? '圆形' : '矩形'));
  });
  upd();
})();

/* ---------- 窄窗口分级收缩（色板移至副栏后，断点恢复宽裕 720 / 520 / 340） ---------- */

const compactNodes = [
  document.querySelector('[data-tool="step"]'),
  document.querySelector('[data-tool="ruler"]'),
  document.querySelector('[data-tool="loupe"]'),
  shotBtn,
  redoBtn,
  clearBtn,
].filter(Boolean);
const compactHomes = compactNodes.map((node) => {
  const anchor = document.createComment('compact-home:' + (node.id || node.dataset.tool || node.tagName));
  node.parentNode.insertBefore(anchor, node);
  return { node, anchor };
});
// 独立白板/贴图在 tiny 档额外将 wheel-mode 收入 more-panel，给 #board-close 留出宽裕空间
const wheelModeAnchor = wheelModeBtn ? document.createComment('compact-home:wheel-mode') : null;
if (wheelModeBtn && wheelModeAnchor) wheelModeBtn.parentNode.insertBefore(wheelModeAnchor, wheelModeBtn);

function closeMorePanel() {
  if (!morePanel || !moreToggle) return;
  morePanel.classList.remove('open');
  morePanel.setAttribute('aria-hidden', 'true');
  moreToggle.setAttribute('aria-expanded', 'false');
}

function moveCompactNodes(intoPanel, moveWheelMode) {
  if (!morePanel) return;
  if (intoPanel) {
    compactHomes.forEach(({ node }) => morePanel.appendChild(node));
  } else {
    compactHomes.forEach(({ node, anchor }) => anchor.parentNode.insertBefore(node, anchor.nextSibling));
  }
  if (wheelModeBtn && wheelModeAnchor) {
    if (moveWheelMode) morePanel.appendChild(wheelModeBtn);
    else wheelModeAnchor.parentNode.insertBefore(wheelModeBtn, wheelModeAnchor.nextSibling);
  }
}

function applyToolbarTier() {
  const width = window.innerWidth;
  const tier = width >= 720 ? 'wide' : width >= 520 ? 'medium' : width >= 340 ? 'narrow' : 'tiny';
  const compact = tier === 'narrow' || tier === 'tiny';
  const moveWheel = tier === 'tiny' && isPinSurface();
  document.body.dataset.toolbarTier = tier;
  moveCompactNodes(compact, moveWheel);
  if (!compact) closeMorePanel();
  requestAnimationFrame(() => placeInk(false));
}

if (moreToggle && morePanel) {
  moreToggle.addEventListener('click', (event) => {
    event.stopPropagation();
    const open = !morePanel.classList.contains('open');
    morePanel.classList.toggle('open', open);
    morePanel.setAttribute('aria-hidden', String(!open));
    moreToggle.setAttribute('aria-expanded', String(open));
  });
  morePanel.addEventListener('click', (event) => {
    if (event.target.closest('button, .swatch')) closeMorePanel();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!morePanel.classList.contains('open')) return;
    if (!event.target.closest('#more-panel, #more-toggle')) closeMorePanel();
  });
}
window.addEventListener('resize', () => {
  applyToolbarTier();
  syncSubToolbarSeps();
});
applyToolbarTier();

let loupeFailSafe = null;
function requestLoupe(region) {
  if (mode !== 'draw' || document.body.classList.contains('shooting')) return;
  document.body.classList.add('shooting');
  clearTimeout(loupeFailSafe);
  loupeFailSafe = setTimeout(() => { if (document.body.classList.contains('shooting')) restoreToolbar('放大镜没有响应,请重试'); }, 4000);
  requestAnimationFrame(() => { setTimeout(() => ipcRenderer.send('capture-loupe', region), 40); });
}
ipcRenderer.on('loupe-result', (e, res) => {
  clearTimeout(loupeFailSafe);
  if (res && res.ok) {
    restoreToolbar('🔍 放大镜已放置 · 拖动可移位');
    addItem({ id: nextId++, type: 'loupe', color, shape: loupeShape, zoom: loupeZoom, x: res.region.x, y: res.region.y, w: res.region.w, h: res.region.h, img: res.dataURL });
  } else {
    restoreToolbar('放大镜失败' + (res && res.error ? ':' + res.error : ''));
  }
});

/* ---------- 与主进程协作 ---------- */

function ensureBoardShell() {
  if (boardShell || !window.WABoardShell) return boardShell;
  boardShell = window.WABoardShell.create({
    ipcRenderer,
    getState: () => ({ mode, items, colors: COLORS, hlLayer, inkLayer, stampAssets: stampAssetMap }),
    onCommitShift: (dx, dy) => shiftAllItems(dx, dy),
    onForceFlush: () => {
      finishEraserGesture();
      commitEditingNotes();
      clearTimeout(saveTimer);
      return persistableItems();
    },
    onShowToast: (text) => showShotToast(text),
    onRestoreToolbar: (toast) => restoreToolbar(toast),
    onZoomChanged: (z) => {
      boardZoom = z || 1;
      if (selectionLayer) selectionLayer.refresh();
    },
  });
  return boardShell;
}

function updateChipTitle(annotateKey) {
  const chip = document.getElementById('chip');
  if (!chip) return;
  if (surfaceKind === 'image') chip.title = '进入涂鸦模式（或双击贴图）';
  else if (surfaceKind === 'board') chip.title = '进入涂鸦模式（或双击白板）';
  else chip.title = annotateKey ? `标注这个窗口 (${annotateKey})` : '标注这个窗口';
}

function applyUiTheme(theme) {
  const normalized = theme === 'glass' ? 'glass' : 'simple';
  document.body.dataset.theme = normalized;
  requestAnimationFrame(() => {
    if (mode === 'draw') placeInk(false);
    syncSubToolbarSeps();
  });
}

ipcRenderer.on('init', (e, data) => {
  data = data || {};
  initSeq++;
  pendingPasteReq = null;
  finishEraserGesture();
  closeAllToolPopovers();
  closeClearConfirm();
  history.reset();
  selectedId = null;
  if (selectionLayer) selectionLayer.clear();
  editingNote = false;
  regionShotArm = false;

  surfaceKind = (data.surfaceKind === 'board' || data.surfaceKind === 'image') ? data.surfaceKind : 'window';
  document.body.dataset.surface = surfaceKind;
  if (data.uiTheme === 'simple' || data.uiTheme === 'glass') applyUiTheme(data.uiTheme);
  if (data.drawStyle === 'clean' || data.drawStyle === 'sketch') drawStyle = data.drawStyle;
  else drawStyle = 'clean';
  if (data.eraserMode === 'object' || data.eraserMode === 'precision') eraserMode = data.eraserMode;
  else eraserMode = 'object';

  stampAssetMap.clear();
  if (data.itemAssets && typeof data.itemAssets === 'object') {
    for (const [k, v] of Object.entries(data.itemAssets)) {
      if (k && typeof v === 'string') stampAssetMap.set(k, v);
    }
  }

  items = Array.isArray(data.items) ? data.items : [];
  nextId = items.reduce((m, it) => Math.max(m, Number(it.id) || 0), 0) + 1;
  document.getElementById('app-name').textContent = data.appName || '';
  liveRegions = []; easedOff.clear();

  const bgImgEl = document.getElementById('board-bg-img');
  if (bgImgEl) {
    if (surfaceKind === 'image' && data.bgImage) bgImgEl.src = data.bgImage;
    else bgImgEl.removeAttribute('src');
  }

  if (isPinSurface()) {
    if (shotBtn) {
      shotBtn.title = surfaceKind === 'image'
        ? '导出高清贴图（底图+涂鸦，复制剪贴板并保存 PNG）· 右键=框选局部截图'
        : '导出高清白板图片（复制剪贴板并保存 PNG）· 右键=框选局部截图';
    }
    const clearBtn = document.getElementById('clear');
    if (clearBtn) {
      clearBtn.title = surfaceKind === 'image' ? '清空贴图上的涂鸦（保留原图）' : '清空白板涂鸦';
    }
    const shell = ensureBoardShell();
    if (shell) shell.init(data);
  } else {
    boardZoom = 1;
  }
  updateChipTitle(data.annotateKey);
  applyToolbarTier(); // 按更新后的 surfaceKind 重排响应式断点（确保 <355px 小贴图首载即收敛）
  renderAll();
});

ipcRenderer.on('hotkey-updated', (e, data) => {
  if (data && typeof data.annotateKey === 'string') updateChipTitle(data.annotateKey);
});

ipcRenderer.on('draw-style-updated', (_e, data) => {
  if (data && (data.style === 'clean' || data.style === 'sketch')) {
    drawStyle = data.style;
    syncStyleAndWidthUI(getSelectedItem());
  }
});

ipcRenderer.on('eraser-mode-updated', (_e, data) => {
  if (data && (data.mode === 'object' || data.mode === 'precision')) {
    eraserMode = data.mode;
    syncEraserModeUI();
  }
});

ipcRenderer.on('ui-theme-updated', (_e, data) => {
  if (data && (data.theme === 'simple' || data.theme === 'glass')) {
    applyUiTheme(data.theme);
  }
});

ipcRenderer.on('mode', (e, m) => {
  mode = m;
  if (m === 'view') {
    finishEraserGesture();
    commitEditingNotes();
    flushPendingSave(); // 退出画笔前立即冲刷未落盘防抖保存，避免切窗隐藏触发后台节流丢笔
    regionShotArm = false;
    if (drawing) {
      if (drawing.band) drawing.band.remove();
      if (drawing.el) drawing.el.remove();
      drawing = null;
    }
    clearNoteSelection();
  }
  syncBodyClasses();
  inkOpacity = 1; applyInk(false);
  if (m !== 'view') { clearTimeout(bindPendingTimer); clearTimeout(bindHideTimer); bindBadge.classList.remove('show'); }
  if (m === 'draw') {
    showToolbar();
    snapRegions();
    toolInk.style.opacity = '0';
    placeInkAfterPop();
    syncSubToolbarFromSelection();
  } else {
    hideToolbar();
  }
  if (boardShell) boardShell.onModeChanged(m);
});

ipcRenderer.on('regions', (e, list) => {
  if (mode !== 'view' || isPinSurface()) return;
  liveRegions = list || [];
  for (const k of [...easedOff.keys()]) if (!liveRegions.some((r) => r.key === k)) easedOff.delete(k);
  if (!regionRAF) regionRAF = requestAnimationFrame(easeRegions);
});

let bindHideTimer = null, bindPendingTimer = null;
function showBind(state) {
  if (isPinSurface()) return;
  bindBadge.textContent = state === 'scroll' ? '跟随滚动中' : '钉在窗口 · 读不到滚动';
  bindBadge.classList.remove('scroll', 'window');
  bindBadge.classList.add(state, 'show');
  clearTimeout(bindHideTimer);
  bindHideTimer = setTimeout(() => bindBadge.classList.remove('show'), 2600);
}
ipcRenderer.on('bind-state', (e, state) => {
  if (mode !== 'view' || isPinSurface()) return;
  clearTimeout(bindPendingTimer);
  if (state === 'scroll') showBind('scroll');
  else bindPendingTimer = setTimeout(() => { if (mode === 'view') showBind('window'); }, 1200);
});

let ignoring = true;
window.addEventListener('mousemove', (e) => {
  if (mode !== 'view' || surfaceKind !== 'window') return;
  const over = !!(e.target && e.target.closest && e.target.closest('.hoverable'));
  if (over === ignoring) {
    ignoring = !over;
    ipcRenderer.send('set-ignore', !over);
  }
});

// 初始化线条/形状槽位、二级属性条基态与历史按钮
syncLineBtn();
syncShapeBtn();
syncSubToolbarFromSelection();
syncHistoryButtons();
