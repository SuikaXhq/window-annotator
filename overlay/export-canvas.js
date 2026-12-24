// 独立白板离屏高清合成渲染器（IIFE 封装，挂载 window.WAExportCanvas，不污染全局作用域）。
// 负责将纯白底 + 荧光笔 multiply 矢量层 + 笔迹/箭头/方框/标尺矢量层 + DOM 便签/放大镜合成为高清 PNG 或缩略图。
(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('离屏图像解码失败'));
      img.src = src;
    });
  }

  // 把指定 SVG 分组序列化为独立高清 SVG Data URL（显式带 xmlns、outW/outH 与逻辑 viewBox）。
  function buildSvgLayerUrl(layerEl, canvasW, canvasH, outW, outH, cssText) {
    if (!layerEl || !layerEl.childNodes || layerEl.childNodes.length === 0) return null;
    const svgEl = document.createElementNS(SVG_NS, 'svg');
    svgEl.setAttribute('xmlns', SVG_NS);
    svgEl.setAttribute('width', String(outW));
    svgEl.setAttribute('height', String(outH));
    svgEl.setAttribute('viewBox', `0 0 ${canvasW} ${canvasH}`);
    // 防止异构 DPI 下 outW/outH 1px 取整差导致矢量层微偏移
    svgEl.setAttribute('preserveAspectRatio', 'none');

    const styleEl = document.createElementNS(SVG_NS, 'style');
    styleEl.textContent = cssText;
    svgEl.appendChild(styleEl);

    const groupClone = layerEl.cloneNode(true);
    // 确保隐藏元素不参与导出
    if (groupClone.querySelectorAll) {
      groupClone.querySelectorAll('[style*="visibility: hidden"]').forEach((node) => node.remove());
    }
    svgEl.appendChild(groupClone);

    const xml = new XMLSerializer().serializeToString(svgEl);
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml);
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

  // 在 Canvas 2D 上绘制手写便签文字（保持与 DOM .note 一致的字号、最大宽度、旋转、单对象缩放与换行）。
  function drawNote(ctx, item, colors) {
    if (!item || !item.text) return;
    const fontSize = item.size || 19;
    const lineHeight = fontSize * 1.3;
    const padX = 6;
    const padY = 2;
    const maxTextW = (Number.isFinite(item.maxWidth) && item.maxWidth > 0)
      ? Math.max(48, Math.round(item.maxWidth) - padX * 2)
      : 328; // 默认对应 CSS max-width: 340px - 2*6px
    const color = (colors && colors[item.color]) || item.color || '#3d3d40';
    const scale = Number.isFinite(item.scale) ? Math.max(0.4, Math.min(2.6, item.scale)) : 1;
    const rad = ((item.rot || 0) * Math.PI) / 180;

    ctx.save();
    ctx.font = `600 ${fontSize}px "Ink Free", "Segoe Print", "Microsoft YaHei", cursive, sans-serif`;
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

    ctx.fillStyle = color;
    for (let i = 0; i < lines.length; i++) {
      ctx.fillText(lines[i], padX, padY + i * lineHeight);
    }
    ctx.restore();
  }

  async function renderBoardPng({ surfaceKind = 'board', bgImage = null, imageSize = null, canvasSize, items, hlLayer, inkLayer, colors, scale, maxEdge }) {
    const canvasW = Math.max(1, Math.round((canvasSize && canvasSize.width) || 560));
    const canvasH = Math.max(1, Math.round((canvasSize && canvasSize.height) || 400));
    const isImage = surfaceKind === 'image' && !!bgImage;

    let baseImg = null;
    let outW;
    let outH;

    if (isImage) {
      baseImg = await loadImage(bgImage);
      const baseW = Math.max(1, Math.round((imageSize && imageSize.width) || baseImg.naturalWidth || canvasW));
      const baseH = Math.max(1, Math.round((imageSize && imageSize.height) || baseImg.naturalHeight || canvasH));
      if (maxEdge) {
        const ratio = Math.min(1, maxEdge / Math.max(baseW, baseH));
        outW = Math.max(1, Math.round(baseW * ratio));
        outH = Math.max(1, Math.round(baseH * ratio));
      } else {
        // 至少达到原图 100% 物理分辨率，绝不因贴图被缩小而降采样变糊
        const targetScale = Number.isFinite(scale) && scale > 0
          ? scale
          : Math.max(baseW / canvasW, baseH / canvasH, window.devicePixelRatio || 1);
        outW = Math.max(baseW, Math.round(canvasW * targetScale));
        outH = Math.max(baseH, Math.round(canvasH * targetScale));
      }
    } else {
      let exportScale = scale;
      if (maxEdge) {
        exportScale = Math.min(1, maxEdge / Math.max(canvasW, canvasH));
      } else if (!Number.isFinite(exportScale) || exportScale <= 0) {
        exportScale = Math.max(window.devicePixelRatio || 1, 2);
      }
      outW = Math.max(1, Math.round(canvasW * exportScale));
      outH = Math.max(1, Math.round(canvasH * exportScale));
    }

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');

    // 1) 底图：图片贴图绘入无损原图（保留透明 PNG 通道）；白板铺纯白底
    if (baseImg) {
      ctx.drawImage(baseImg, 0, 0, outW, outH);
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, outW, outH);
    }

    // 2) 荧光笔层（multiply 混合，保留同层叠加与底图透色）
    const hlUrl = buildSvgLayerUrl(
      hlLayer,
      canvasW,
      canvasH,
      outW,
      outH,
      'path { fill: none; stroke-linecap: butt; stroke-linejoin: round; opacity: 0.38; mix-blend-mode: multiply; }'
    );
    if (hlUrl) {
      const hlImg = await loadImage(hlUrl);
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.drawImage(hlImg, 0, 0, outW, outH);
      ctx.restore();
    }

    // 3) 笔迹、箭头、方框、标尺层
    const inkUrl = buildSvgLayerUrl(
      inkLayer,
      canvasW,
      canvasH,
      outW,
      outH,
      'path { fill: none; stroke-linecap: round; stroke-linejoin: round; }'
    );
    if (inkUrl) {
      const inkImg = await loadImage(inkUrl);
      ctx.drawImage(inkImg, 0, 0, outW, outH);
    }

    // 4) 放大镜与手写便签层（按 outW/canvasW 与 outH/canvasH 映射，精确对齐原图）
    const list = Array.isArray(items) ? items : [];
    ctx.save();
    ctx.scale(outW / canvasW, outH / canvasH);
    for (const it of list) {
      if (!it) continue;
      if (it.type === 'loupe') {
        try { await drawLoupe(ctx, it); } catch { /* 单张放大镜解码失败不阻断整体导出 */ }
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

  window.WAExportCanvas = {
    renderBoardPng,
    renderThumbnail,
  };
})();
