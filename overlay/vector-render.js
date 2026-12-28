// 共享无交互离屏矢量图层构建器（IIFE 封装，挂载 window.WAVectorRender）。
// 供历史画布库离线补缩略图、零弹窗高清复制/保存 PNG 复用，公式与 overlay.js 100% 同源（均基于 window.WADrawGeom）。
(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const DEFAULT_COLORS = {
    neutral: '#3d3d40',
    red: '#e5484d',
    amber: '#ee9d2b',
    green: '#2f9e63',
    blue: '#0e8fd8',
    purple: '#8e4ec6',
    white: '#ffffff',
  };

  function resolveColor(c, colors) {
    if (colors && colors[c]) return colors[c];
    if (DEFAULT_COLORS[c]) return DEFAULT_COLORS[c];
    return c || DEFAULT_COLORS.red;
  }

  // 计算矢量图元的纯逻辑中心点（无需挂到活 DOM 调用 getBBox），用于准确还原 item.scale 中心变换。
  function logicCenterOf(item) {
    if (!item) return null;
    if (item.type === 'step') {
      return { cx: Number(item.x) || 0, cy: Number(item.y) || 0 };
    }
    if (Array.isArray(item.from) && Array.isArray(item.to)) {
      return {
        cx: (item.from[0] + item.to[0]) / 2,
        cy: (item.from[1] + item.to[1]) / 2,
      };
    }
    if (Array.isArray(item.points) && item.points.length > 0) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of item.points) {
        if (!Array.isArray(p) || p.length < 2) continue;
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
      if (Number.isFinite(minX)) {
        return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2 };
      }
    }
    return null;
  }

  function applyScaleTransform(el, item) {
    const scale = Number.isFinite(item && item.scale) ? Math.max(0.4, Math.min(2.6, item.scale)) : 1;
    if (Math.abs(scale - 1) < 1e-4) return;
    const c = logicCenterOf(item);
    if (!c) return;
    el.setAttribute('transform', `translate(${c.cx} ${c.cy}) scale(${scale}) translate(${-c.cx} ${-c.cy})`);
  }

  function makeCleanArrow(item, colors, drawGeom) {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'arrow-clean');
    const col = resolveColor(item.color, colors);
    const sw = drawGeom.strokeWidthOf(item);
    const geoA = drawGeom.cleanArrowGeometry(item);

    const shaft = document.createElementNS(SVG_NS, 'path');
    shaft.setAttribute('class', 'arrow-shaft');
    shaft.setAttribute('d', geoA.shaftPath);
    shaft.setAttribute('stroke', col);
    shaft.setAttribute('stroke-width', String(sw));

    const head = document.createElementNS(SVG_NS, 'polygon');
    head.setAttribute('class', 'arrow-head');
    head.setAttribute('points', geoA.headPolygonStr);
    head.setAttribute('fill', col);
    head.setAttribute('stroke', 'none');

    g.appendChild(shaft);
    g.appendChild(head);
    return g;
  }

  function makeStep(item, colors, drawGeom) {
    const g = document.createElementNS(SVG_NS, 'g');
    g.setAttribute('class', 'step-item');
    const col = resolveColor(item.color, colors);
    const contrast = drawGeom.stepContrast(col);
    const r = Number.isFinite(item.radius) ? item.radius : 14;
    const num = Math.max(1, Math.min(999, Math.round(Number(item.number) || 1)));

    const circle = document.createElementNS(SVG_NS, 'circle');
    circle.setAttribute('class', 'step-circle');
    circle.setAttribute('cx', String(item.x));
    circle.setAttribute('cy', String(item.y));
    circle.setAttribute('r', String(r));
    circle.setAttribute('fill', col);
    circle.setAttribute('stroke', contrast.ring);
    circle.setAttribute('stroke-width', '2');

    const txt = document.createElementNS(SVG_NS, 'text');
    txt.setAttribute('class', 'step-label');
    txt.setAttribute('x', String(item.x));
    txt.setAttribute('y', String(item.y));
    txt.setAttribute('text-anchor', 'middle');
    txt.setAttribute('dominant-baseline', 'central');
    txt.setAttribute('font-family', "'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif");
    txt.setAttribute('font-weight', '700');
    txt.setAttribute('font-size', String(drawGeom.stepFontSize(num, r)));
    txt.setAttribute('fill', contrast.text);
    txt.setAttribute('stroke', 'none');
    txt.textContent = String(num);

    g.appendChild(circle);
    g.appendChild(txt);
    return g;
  }

  function makeRuler(item, colors, dpr) {
    if (!Array.isArray(item.from) || !Array.isArray(item.to)) return null;
    const [x1, y1] = item.from;
    const [x2, y2] = item.to;
    const x = Math.min(x1, x2);
    const y = Math.min(y1, y2);
    const w = Math.abs(x2 - x1);
    const h = Math.abs(y2 - y1);
    const scale = Number.isFinite(item.scale) ? Math.max(0.4, Math.min(2.6, item.scale)) : 1;
    const col = resolveColor(item.color, colors);

    const g = document.createElementNS(SVG_NS, 'g');
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', String(x));
    rect.setAttribute('y', String(y));
    rect.setAttribute('width', String(w));
    rect.setAttribute('height', String(h));
    rect.setAttribute('fill', 'none');
    rect.setAttribute('stroke', col);
    rect.setAttribute('stroke-width', '1.6');
    rect.setAttribute('stroke-dasharray', '5 3');

    const txt = document.createElementNS(SVG_NS, 'text');
    txt.setAttribute('x', String(x + w));
    txt.setAttribute('y', String(y + h + 12));
    txt.setAttribute('text-anchor', 'end');
    txt.setAttribute('dominant-baseline', 'central');
    txt.setAttribute('font-family', "'Segoe UI', system-ui, sans-serif");
    txt.setAttribute('font-size', '13');
    txt.setAttribute('font-weight', '600');
    txt.setAttribute('fill', '#fff');
    txt.setAttribute('stroke', '#18181b');
    txt.setAttribute('stroke-width', '4');
    txt.setAttribute('paint-order', 'stroke');
    const pw = Math.round(w * scale * (dpr || 1));
    const ph = Math.round(h * scale * (dpr || 1));
    txt.textContent = `${pw} × ${ph} px`;
    if (Math.abs(scale - 1) > 1e-4) {
      const rx = x + w;
      const ry = y + h;
      txt.setAttribute('transform', `translate(${rx} ${ry}) scale(${1 / scale}) translate(${-rx} ${-ry})`);
    }

    g.appendChild(rect);
    g.appendChild(txt);
    return g;
  }

  function makePathItem(item, colors, drawGeom) {
    if (item.type === 'arrow' && drawGeom.effectiveStyle(item) === 'clean') {
      return makeCleanArrow(item, colors, drawGeom);
    }
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('stroke', resolveColor(item.color, colors));
    p.setAttribute('stroke-width', String(drawGeom.strokeWidthOf(item)));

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
    } else {
      return null;
    }
    return p;
  }

  // 构建离屏荧光笔与矢量笔迹两个 SVG <g> 分组，直接交给 WAExportCanvas.renderBoardPng 合成。
  function buildLayersFromItems(items, colors = DEFAULT_COLORS, dpr = 1) {
    const drawGeom = window.WADrawGeom;
    const hlLayer = document.createElementNS(SVG_NS, 'g');
    const inkLayer = document.createElementNS(SVG_NS, 'g');
    if (!drawGeom || !Array.isArray(items)) return { hlLayer, inkLayer };

    for (const item of items) {
      if (!item || item.type === 'note' || item.type === 'loupe' || item.type === 'stamp') continue;
      let el = null;
      if (item.type === 'step') el = makeStep(item, colors, drawGeom);
      else if (item.type === 'ruler') el = makeRuler(item, colors, dpr);
      else el = makePathItem(item, colors, drawGeom);

      if (!el) continue;
      applyScaleTransform(el, item);
      if (item.type === 'hl') hlLayer.appendChild(el);
      else inkLayer.appendChild(el);
    }

    return { hlLayer, inkLayer };
  }

  window.WAVectorRender = {
    DEFAULT_COLORS,
    buildLayersFromItems,
  };
})();
