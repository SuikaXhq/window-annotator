// 独立白板与贴图离屏高清合成渲染器（IIFE 封装，挂载 window.WAExportCanvas，不污染全局作用域）。
// 严格遵循 5 层视觉顺序：底图 -> stamp 粘贴贴片 -> 荧光笔 multiply 矢量层 -> 笔迹/直线/箭头/方框/椭圆/标尺/序号气泡 -> 放大镜与双风格便签。
(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAX_EXPORT_EDGE = 8192;
  const MAX_EXPORT_PIXELS = 33554432; // 约 33.5M px，4K (3840x2160 = 8.3M) 远低于此上限，完整无损保留

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('离屏图像解码失败'));
      img.src = src;
    });
  }

  function lookupStampSrc(stampAssets, assetFile) {
    if (!stampAssets || !assetFile) return null;
    if (typeof stampAssets.get === 'function') return stampAssets.get(assetFile) || null;
    return typeof stampAssets[assetFile] === 'string' ? stampAssets[assetFile] : null;
  }

  function clampExportDims(outW, outH) {
    let w = Math.max(1, Math.round(outW));
    let h = Math.max(1, Math.round(outH));
    let ratio = 1;
    const maxDim = Math.max(w, h);
    if (maxDim > MAX_EXPORT_EDGE) ratio = Math.min(ratio, MAX_EXPORT_EDGE / maxDim);
    const pixels = w * h * ratio * ratio;
    if (pixels > MAX_EXPORT_PIXELS) ratio *= Math.sqrt(MAX_EXPORT_PIXELS / pixels);
    if (ratio < 1) {
      w = Math.max(1, Math.round(w * ratio));
      h = Math.max(1, Math.round(h * ratio));
    }
    return { outW: w, outH: h };
  }

  function colorLuminance(cssColor) {
    if (window.WADrawGeom && typeof window.WADrawGeom.colorLuminance === 'function') {
      return window.WADrawGeom.colorLuminance(cssColor);
    }
    const s = String(cssColor || '').trim().toLowerCase();
    return (s === '#ffffff' || s === '#fff' || s === 'white') ? 1 : 0.2;
  }

  // 把指定 SVG 分组序列化为独立高清 SVG Data URL（显式带 xmlns、outW/outH 与逻辑 viewBox）。
  function buildSvgLayerUrl(layerEl, canvasW, canvasH, outW, outH, cssText) {
    if (!layerEl || !layerEl.childNodes || layerEl.childNodes.length === 0) return null;
    const svgEl = document.createElementNS(SVG_NS, 'svg');
    svgEl.setAttribute('xmlns', SVG_NS);
    svgEl.setAttribute('width', String(outW));
    svgEl.setAttribute('height', String(outH));
    svgEl.setAttribute('viewBox', `0 0 ${canvasW} ${canvasH}`);
    svgEl.setAttribute('preserveAspectRatio', 'none');

    const styleEl = document.createElementNS(SVG_NS, 'style');
    styleEl.textContent = cssText;
    svgEl.appendChild(styleEl);

    const groupClone = layerEl.cloneNode(true);
    if (groupClone.querySelectorAll) {
      groupClone.querySelectorAll('[style*="visibility: hidden"]').forEach((node) => node.remove());
    }
    svgEl.appendChild(groupClone);

    const xml = new XMLSerializer().serializeToString(svgEl);
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
  }

  // 在 Canvas 2D 上绘制画布内粘贴的局部图片贴片（位于底图之上、荧光笔与涂鸦之下；缺失时优雅绘制虚线占位框不抛错）。
  async function drawStamp(ctx, item, stampAssets) {
    if (!item) return;
    const w = Math.max(1, Number(item.w) || 40);
    const h = Math.max(1, Number(item.h) || 40);
    const scale = Number.isFinite(item.scale) ? Math.max(0.4, Math.min(2.6, item.scale)) : 1;
    const cx = (item.x || 0) + w / 2;
    const cy = (item.y || 0) + h / 2;
    const src = lookupStampSrc(stampAssets, item.assetFile);

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.translate(-w / 2, -h / 2);

    let drew = false;
    if (src) {
      try {
        const img = await loadImage(src);
        ctx.drawImage(img, 0, 0, w, h);
        drew = true;
      } catch {
        drew = false;
      }
    }
    if (!drew) {
      ctx.fillStyle = 'rgba(244, 244, 245, 0.85)';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = 'rgba(113, 113, 122, 0.72)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.strokeRect(0.75, 0.75, Math.max(1, w - 1.5), Math.max(1, h - 1.5));
      ctx.setLineDash([]);
      ctx.fillStyle = '#52525b';
      ctx.font = '600 12px "Segoe UI", "Microsoft YaHei", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('图片已缺失', w / 2, h / 2);
    }
    ctx.restore();
  }

  // 在 Canvas 2D 上绘制带圆角/圆形裁剪的放大镜快照（尊重 item.scale）。
  async function drawLoupe(ctx, item) {
    if (!item || !item.img) return;
    const img = await loadImage(item.img);
    const z = item.zoom || 2;
    const w = item.w * z;
    const h = item.h * z;
    const scale = Number.isFinite(item.scale) ? Math.max(0.4, Math.min(2.6, item.scale)) : 1;
    const cx = item.x + w / 2;
    const cy = item.y + h / 2;

    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);
    ctx.translate(-w / 2, -h / 2);

    ctx.beginPath();
    if (item.shape === 'circle') {
      ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    } else {
      const r = Math.min(14, w / 2, h / 2);
      ctx.moveTo(r, 0);
      ctx.lineTo(w - r, 0);
      ctx.quadraticCurveTo(w, 0, w, r);
      ctx.lineTo(w, h - r);
      ctx.quadraticCurveTo(w, h, w - r, h);
      ctx.lineTo(r, h);
      ctx.quadraticCurveTo(0, h, 0, h - r);
      ctx.lineTo(0, r);
      ctx.quadraticCurveTo(0, 0, r, 0);
    }
    ctx.closePath();

    ctx.save();
    ctx.clip();
    ctx.drawImage(img, 0, 0, w, h);
    ctx.restore();

    ctx.lineWidth = 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.92)';
    ctx.stroke();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,0,0,0.2)';
    ctx.stroke();
    ctx.restore();
  }

  // 按给定最大宽度对多行文字进行软换行（兼容中英文混排）。
  function wrapNoteLines(ctx, text, maxWidth) {
    const rawLines = String(text || '').split(/\r?\n/);
    const out = [];
    for (const raw of rawLines) {
      if (!raw) {
        out.push('');
        continue;
      }
      let cur = '';
      for (const ch of raw) {
        const test = cur + ch;
        if (cur && ctx.measureText(test).width > maxWidth) {
          out.push(cur);
          cur = ch;
        } else {
          cur = test;
        }
      }
      out.push(cur);
    }
    return out;
  }

  // 在 Canvas 2D 上绘制双风格文字便签（对齐 clean/sketch 字体、最大宽度、旋转、缩放与深/浅对比描边）。
  function drawNote(ctx, item, colors) {
    if (!item || !item.text) return;
    const fontSize = item.size || 19;
    const lineHeight = fontSize * 1.3;
    const padX = 6;
    const padY = 2;
    const maxTextW = (Number.isFinite(item.maxWidth) && item.maxWidth > 0)
      ? Math.max(48, Math.round(item.maxWidth) - padX * 2)
      : 328;
    const color = (colors && colors[item.color]) || item.color || '#3d3d40';
    const scale = Number.isFinite(item.scale) ? Math.max(0.4, Math.min(2.6, item.scale)) : 1;
    const rad = ((item.rot || 0) * Math.PI) / 180;
    const isClean = item.style === 'clean';

    ctx.save();
    ctx.font = isClean
      ? `600 ${fontSize}px "Segoe UI", "Microsoft YaHei", system-ui, sans-serif`
      : `600 ${fontSize}px "Ink Free", "Segoe Print", "Microsoft YaHei", cursive, sans-serif`;
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';

    const lines = wrapNoteLines(ctx, item.text, maxTextW);
    let boxW = 24;
    for (const line of lines) {
      boxW = Math.max(boxW, Math.min(maxTextW, ctx.measureText(line).width) + padX * 2);
    }
    const boxH = Math.max(lineHeight, lines.length * lineHeight) + padY * 2;

    const cx = item.x + boxW / 2;
    const cy = item.y + boxH / 2;
    ctx.translate(cx, cy);
    ctx.rotate(rad);
    ctx.scale(scale, scale);
    ctx.translate(-boxW / 2, -boxH / 2);

    // 对比色柔和外描边：确保在复杂深/浅色底图上文字依然锐利可读
    const isLightText = colorLuminance(color) > 0.72;
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    ctx.lineWidth = Math.max(2, fontSize * 0.14);
    ctx.strokeStyle = isLightText ? 'rgba(24, 24, 27, 0.48)' : 'rgba(255, 255, 255, 0.68)';
    ctx.fillStyle = color;

    for (let i = 0; i < lines.length; i++) {
      const ly = padY + i * lineHeight;
      ctx.strokeText(lines[i], padX, ly);
      ctx.fillText(lines[i], padX, ly);
    }
    ctx.restore();
  }

  async function renderBoardPng({
    surfaceKind = 'board',
    bgImage = null,
    bgColor = '#ffffff',
    imageSize = null,
    canvasSize,
    items,
    stampAssets = null,
    hlLayer,
    inkLayer,
    colors,
    scale,
    maxEdge,
  }) {
    if (document.fonts && document.fonts.ready) {
      try { await document.fonts.ready; } catch { /* 字体就绪异常不阻断导出 */ }
    }

    const canvasW = Math.max(1, Math.round((canvasSize && canvasSize.width) || 560));
    const canvasH = Math.max(1, Math.round((canvasSize && canvasSize.height) || 400));
    const isImage = surfaceKind === 'image' && !!bgImage;

    let baseImg = null;
    let rawOutW;
    let rawOutH;

    if (isImage) {
      baseImg = await loadImage(bgImage);
      const baseW = Math.max(1, Math.round((imageSize && imageSize.width) || baseImg.naturalWidth || canvasW));
      const baseH = Math.max(1, Math.round((imageSize && imageSize.height) || baseImg.naturalHeight || canvasH));
      if (maxEdge) {
        const ratio = Math.min(1, maxEdge / Math.max(baseW, baseH));
        rawOutW = Math.max(1, Math.round(baseW * ratio));
        rawOutH = Math.max(1, Math.round(baseH * ratio));
      } else {
        const targetScale = Number.isFinite(scale) && scale > 0
          ? scale
          : Math.max(baseW / canvasW, baseH / canvasH, window.devicePixelRatio || 1);
        rawOutW = Math.max(baseW, Math.round(canvasW * targetScale));
        rawOutH = Math.max(baseH, Math.round(canvasH * targetScale));
      }
    } else {
      let exportScale = scale;
      if (maxEdge) {
        exportScale = Math.min(1, maxEdge / Math.max(canvasW, canvasH));
      } else if (!Number.isFinite(exportScale) || exportScale <= 0) {
        exportScale = Math.max(window.devicePixelRatio || 1, 2);
      }
      rawOutW = Math.max(1, Math.round(canvasW * exportScale));
      rawOutH = Math.max(1, Math.round(canvasH * exportScale));
    }

    const { outW, outH } = clampExportDims(rawOutW, rawOutH);
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    const list = Array.isArray(items) ? items : [];

    // 第 1 层：底图（图片贴图原图 / 纯色底）
    const resolvedBgColor = bgColor || '#ffffff';
    if (baseImg) {
      ctx.drawImage(baseImg, 0, 0, outW, outH);
    } else {
      ctx.fillStyle = resolvedBgColor;
      ctx.fillRect(0, 0, outW, outH);
    }

    // 第 2 层：画布内粘贴的 stamp 局部图片贴片（位于底图之上、荧光笔与涂鸦之下）
    ctx.save();
    ctx.scale(outW / canvasW, outH / canvasH);
    for (const it of list) {
      if (it && it.type === 'stamp') {
        await drawStamp(ctx, it, stampAssets);
      }
    }
    ctx.restore();

    // 第 3 层：荧光笔层（常规亮底/图底走 multiply 混合；深炭底自动切 source-over + normal 避免变黑隐身）
    const isDarkSolidBg = !baseImg && colorLuminance(resolvedBgColor) < 0.3;
    const hlCss = isDarkSolidBg
      ? 'path { fill: none; stroke-linecap: butt; stroke-linejoin: round; opacity: 0.48; mix-blend-mode: normal; }'
      : 'path { fill: none; stroke-linecap: butt; stroke-linejoin: round; opacity: 0.38; mix-blend-mode: multiply; }';
    const hlUrl = buildSvgLayerUrl(hlLayer, canvasW, canvasH, outW, outH, hlCss);
    if (hlUrl) {
      const hlImg = await loadImage(hlUrl);
      ctx.save();
      ctx.globalCompositeOperation = isDarkSolidBg ? 'source-over' : 'multiply';
      ctx.drawImage(hlImg, 0, 0, outW, outH);
      ctx.restore();
    }

    // 第 4 层：笔迹、直线、箭头（含实心箭尖）、矩形（含直角 .rect-clean）、椭圆、标尺、序号气泡
    const inkUrl = buildSvgLayerUrl(
      inkLayer,
      canvasW,
      canvasH,
      outW,
      outH,
      [
        'path { fill: none; stroke-linecap: round; stroke-linejoin: round; }',
        '.arrow-shaft { stroke-linecap: butt; }',
        '.arrow-head { stroke: none; }',
        '.rect-clean { stroke-linejoin: miter; }',
        '.step-label { stroke: none; font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; }',
        'text { font-family: "Segoe UI", "Microsoft YaHei", system-ui, sans-serif; }',
      ].join(' ')
    );
    if (inkUrl) {
      const inkImg = await loadImage(inkUrl);
      ctx.drawImage(inkImg, 0, 0, outW, outH);
    }

    // 第 5 层：放大镜与双风格手写/正体便签
    ctx.save();
    ctx.scale(outW / canvasW, outH / canvasH);
    for (const it of list) {
      if (!it) continue;
      if (it.type === 'loupe') {
        try { await drawLoupe(ctx, it); } catch { /* 单张放大镜解码失败不阻断导出 */ }
      } else if (it.type === 'note') {
        drawNote(ctx, it, colors);
      }
    }
    ctx.restore();

    return canvas.toDataURL('image/png');
  }

  async function renderThumbnail(opts) {
    return renderBoardPng(Object.assign({}, opts, { maxEdge: 480 }));
  }

  // 直接从 items 数组离屏合成高清 PNG（不依赖 overlay.js DOM，专供历史画布库补缩略图与零弹窗高清导出）。
  async function renderItemsPng(opts = {}) {
    const vr = window.WAVectorRender;
    const colors = opts.colors || (vr && vr.DEFAULT_COLORS) || null;
    const built = vr && typeof vr.buildLayersFromItems === 'function'
      ? vr.buildLayersFromItems(opts.items, colors, window.devicePixelRatio || 1)
      : { hlLayer: null, inkLayer: null };
    return renderBoardPng(Object.assign({}, opts, {
      colors,
      hlLayer: built.hlLayer,
      inkLayer: built.inkLayer,
    }));
  }

  window.WAExportCanvas = {
    renderBoardPng,
    renderThumbnail,
    renderItemsPng,
    clampExportDims,
    MAX_EXPORT_EDGE,
    MAX_EXPORT_PIXELS,
  };
})();
