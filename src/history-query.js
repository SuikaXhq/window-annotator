// 历史画布库纯逻辑查询、窗口在线匹配、全图元包围盒归一化与自动淘汰求解模块。
// 双端 IIFE 封装：同时挂载 window.WAHistoryQuery（供历史库渲染层复用）与 module.exports（供主进程与纯 Node 单测使用）。
(function () {
  'use strict';

  const DEFAULT_COLORS = {
    neutral: '#3d3d40',
    red: '#e5484d',
    amber: '#ee9d2b',
    green: '#2f9e63',
    blue: '#0e8fd8',
    purple: '#8e4ec6',
    white: '#ffffff',
  };

  const DEFAULT_RETENTION = {
    enabled: true,
    maxDays: 30,
    maxCount: 200,
  };
  const ALLOWED_MAX_DAYS = [0, 7, 30, 90];
  const ALLOWED_MAX_COUNT = [0, 50, 100, 200];
  const DAY_MS = 86400000;

  function resolveColor(c, colors = DEFAULT_COLORS) {
    if (!c) return DEFAULT_COLORS.red;
    if (colors && colors[c]) return colors[c];
    if (DEFAULT_COLORS[c]) return DEFAULT_COLORS[c];
    return String(c);
  }

  function colorLuminance(cssColor, drawGeom) {
    const resolved = resolveColor(cssColor);
    if (drawGeom && typeof drawGeom.colorLuminance === 'function') {
      return drawGeom.colorLuminance(resolved);
    }
    const hex = resolved.trim().toLowerCase();
    let r = 61, g = 61, b = 64;
    const m3 = hex.match(/^#([0-9a-f]{3})$/);
    const m6 = hex.match(/^#([0-9a-f]{6})$/);
    if (m3) {
      r = parseInt(m3[1][0] + m3[1][0], 16);
      g = parseInt(m3[1][1] + m3[1][1], 16);
      b = parseInt(m3[1][2] + m3[1][2], 16);
    } else if (m6) {
      r = parseInt(m6[1].slice(0, 2), 16);
      g = parseInt(m6[1].slice(2, 4), 16);
      b = parseInt(m6[1].slice(4, 6), 16);
    } else if (hex === 'white') {
      r = 255; g = 255; b = 255;
    }
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  }

  // 与 main.js storeKeyOf 完全同源：剥离标题开头的未读计数如 "(3) " / "(99+) "。
  function normalizeStoreTitle(title) {
    return String(title || '').replace(/^\(\d+\+?\)\s*/, '');
  }

  function parseStoreKey(storeKey) {
    const raw = String(storeKey || '');
    const sep = raw.indexOf('|');
    if (sep < 0) {
      return { exe: '', appName: '', windowTitle: raw };
    }
    const exe = raw.slice(0, sep);
    const windowTitle = raw.slice(sep + 1);
    const appName = exe.replace(/\.exe$/i, '');
    return { exe, appName, windowTitle };
  }

  function hwndKeyOf(hwnd) {
    if (hwnd === null || hwnd === undefined) return '';
    try { return BigInt(hwnd).toString(); } catch { return String(hwnd); }
  }

  // 在线窗口多实例优先级匹配：已挂载 overlay 的 hwnd > 非最小化顶层窗口 > 最小化窗口。
  // 严格要求 exe（忽略大小写）与剥离未读计数后的窗口标题双一致，绝不误串同 exe 异标题窗口。
  function matchWindowForStoreKey(storeKey, topWindows, overlayHwndKeys) {
    if (!storeKey || !Array.isArray(topWindows) || topWindows.length === 0) return null;
    const { exe, windowTitle } = parseStoreKey(storeKey);
    if (!exe) return null;
    const targetExeLow = exe.toLowerCase();
    const targetNormTitle = normalizeStoreTitle(windowTitle);
    const ovSet = overlayHwndKeys instanceof Set
      ? overlayHwndKeys
      : new Set(Array.isArray(overlayHwndKeys) ? overlayHwndKeys.map(hwndKeyOf) : []);

    let firstNormal = null;
    let firstMinimized = null;

    for (const w of topWindows) {
      if (!w || !w.exe) continue;
      if (String(w.exe).toLowerCase() !== targetExeLow) continue;
      if (normalizeStoreTitle(w.title) !== targetNormTitle) continue;

      if (ovSet.has(hwndKeyOf(w.hwnd))) return w;
      if (!w.minimized && !firstNormal) firstNormal = w;
      else if (w.minimized && !firstMinimized) firstMinimized = w;
    }

    return firstNormal || firstMinimized || null;
  }

  // 统一严格“已归档”谓词：UI 筛选、预计淘汰预览、自动淘汰、清空全部已归档 100% 等价。
  function isArchivedRecord(rec, activeIds) {
    if (!rec) return false;
    if (rec.kind !== 'board' && rec.kind !== 'image') return false;
    if (rec.status !== 'archived') return false;
    if (rec.isOpenOnDesktop) return false;
    if (activeIds && activeIds.has(rec.id)) return false;
    return true;
  }

  function isActiveRecord(rec) {
    if (!rec) return false;
    if (rec.kind === 'window') return !!(rec.isOpenOnDesktop || rec.windowOnline);
    return !!rec.isOpenOnDesktop;
  }

  function compareCanvasDesc(a, b) {
    const ua = Number.isFinite(a && a.updatedAt) ? a.updatedAt : 0;
    const ub = Number.isFinite(b && b.updatedAt) ? b.updatedAt : 0;
    if (ub !== ua) return ub - ua;
    const ca = Number.isFinite(a && a.createdAt) ? a.createdAt : 0;
    const cb = Number.isFinite(b && b.createdAt) ? b.createdAt : 0;
    if (cb !== ca) return cb - ca;
    return String((b && b.id) || '').localeCompare(String((a && a.id) || ''));
  }

  function matchesKeyword(rec, tokens) {
    if (!tokens || tokens.length === 0) return true;
    const haystack = [
      rec.title || '',
      rec.textPreview || '',
      rec.appName || '',
      rec.windowTitle || '',
      rec.storeKey || '',
    ].join('\n').toLowerCase();
    for (const tok of tokens) {
      if (!haystack.includes(tok)) return false;
    }
    return true;
  }

  function filterAndSort(items, query = {}) {
    const list = Array.isArray(items) ? items : [];
    const kind = query.kind || 'all';
    const status = query.status || 'all';
    const rawKw = String(query.keyword || '').trim().toLowerCase();
    const tokens = rawKw ? rawKw.split(/\s+/).filter(Boolean) : [];

    const out = [];
    for (const rec of list) {
      if (!rec) continue;
      if (kind !== 'all' && rec.kind !== kind) continue;
      if (status === 'active' && !isActiveRecord(rec)) continue;
      if (status === 'archived' && !isArchivedRecord(rec)) continue;
      if (!matchesKeyword(rec, tokens)) continue;
      out.push(rec);
    }
    out.sort(compareCanvasDesc);
    return out;
  }

  function countByKind(items) {
    const counts = { all: 0, board: 0, image: 0, window: 0, active: 0, archived: 0 };
    if (!Array.isArray(items)) return counts;
    for (const rec of items) {
      if (!rec) continue;
      counts.all++;
      if (rec.kind === 'board') counts.board++;
      else if (rec.kind === 'image') counts.image++;
      else if (rec.kind === 'window') counts.window++;
      if (isActiveRecord(rec)) counts.active++;
      if (isArchivedRecord(rec)) counts.archived++;
    }
    return counts;
  }

  function strokeWidthOf(item, drawGeom) {
    if (drawGeom && typeof drawGeom.strokeWidthOf === 'function') {
      return drawGeom.strokeWidthOf(item);
    }
    if (Number.isFinite(item && item.width) && item.width > 0) return item.width;
    if (item && item.type === 'hl') return 18;
    return 3.5;
  }

  function effectiveStyle(item, drawGeom) {
    if (drawGeom && typeof drawGeom.effectiveStyle === 'function') {
      return drawGeom.effectiveStyle(item);
    }
    return item && item.style === 'clean' ? 'clean' : 'sketch';
  }

  // 估算便签未缩放未旋转的基准盒子尺寸（与 overlay/export-canvas.js 的 wrapNoteLines 近似对齐）。
  function estimateNoteBox(item) {
    const fontSize = Number.isFinite(item.size) && item.size > 0 ? item.size : 19;
    const lineHeight = fontSize * 1.3;
    const padX = 6;
    const padY = 2;
    const maxTextW = (Number.isFinite(item.maxWidth) && item.maxWidth > 0)
      ? Math.max(48, Math.round(item.maxWidth) - padX * 2)
      : 328;
    const rawLines = String(item.text || '').split(/\r?\n/);
    let totalLines = 0;
    let maxLineW = 24;

    for (const raw of rawLines) {
      if (!raw) {
        totalLines += 1;
        continue;
      }
      let curW = 0;
      let linesForRaw = 1;
      for (const ch of raw) {
        const cw = ch.charCodeAt(0) > 127 ? fontSize * 1.02 : fontSize * 0.6;
        if (curW > 0 && curW + cw > maxTextW) {
          maxLineW = Math.max(maxLineW, curW);
          linesForRaw += 1;
          curW = cw;
        } else {
          curW += cw;
        }
      }
      maxLineW = Math.max(maxLineW, curW);
      totalLines += linesForRaw;
    }

    const w = Math.max(24, Math.min(maxTextW, maxLineW) + padX * 2);
    const h = Math.max(lineHeight, totalLines * lineHeight) + padY * 2;
    return { w, h };
  }

  // 计算单个图元的精确视觉包围盒（已考虑 scale、旋转、窄标尺左扩、大箭尖、step 外环与 sketch 抖动）。
  function itemBoundsOf(item, drawGeom) {
    if (!item || item.type === 'loupe') return null;
    const scale = Number.isFinite(item.scale) ? Math.max(0.4, Math.min(2.6, item.scale)) : 1;
    const sw = strokeWidthOf(item, drawGeom);
    const isSketch = effectiveStyle(item, drawGeom) === 'sketch';

    if (item.type === 'note') {
      const box = estimateNoteBox(item);
      const x = Number(item.x) || 0;
      const y = Number(item.y) || 0;
      const cx = x + box.w / 2;
      const cy = y + box.h / 2;
      const rad = ((Number(item.rot) || 0) * Math.PI) / 180;
      const c = Math.abs(Math.cos(rad));
      const s = Math.abs(Math.sin(rad));
      const swW = box.w * scale;
      const swH = box.h * scale;
      const rotW = c * swW + s * swH + 4;
      const rotH = s * swW + c * swH + 4;
      return { minX: cx - rotW / 2, minY: cy - rotH / 2, maxX: cx + rotW / 2, maxY: cy + rotH / 2 };
    }

    if (item.type === 'stamp') {
      const x = Number(item.x) || 0;
      const y = Number(item.y) || 0;
      const w = Math.max(1, Number(item.w) || 40);
      const h = Math.max(1, Number(item.h) || 40);
      const cx = x + w / 2;
      const cy = y + h / 2;
      return {
        minX: cx - (w * scale) / 2,
        minY: cy - (h * scale) / 2,
        maxX: cx + (w * scale) / 2,
        maxY: cy + (h * scale) / 2,
      };
    }

    if (item.type === 'step') {
      const x = Number(item.x) || 0;
      const y = Number(item.y) || 0;
      const r = (Number.isFinite(item.radius) ? item.radius : 14) + 2;
      return {
        minX: x - r * scale,
        minY: y - r * scale,
        maxX: x + r * scale,
        maxY: y + r * scale,
      };
    }

    if (item.type === 'ruler' && Array.isArray(item.from) && Array.isArray(item.to)) {
      const rx1 = Math.min(item.from[0], item.to[0]);
      const ry1 = Math.min(item.from[1], item.to[1]);
      const rx2 = Math.max(item.from[0], item.to[0]);
      const ry2 = Math.max(item.from[1], item.to[1]);
      const cx = (rx1 + rx2) / 2;
      const cy = (ry1 + ry2) / 2;
      const sx1 = cx - ((rx2 - rx1) * scale) / 2;
      const sy1 = cy - ((ry2 - ry1) * scale) / 2;
      const sx2 = cx + ((rx2 - rx1) * scale) / 2;
      const sy2 = cy + ((ry2 - ry1) * scale) / 2;
      // ruler 尺寸文字反向 scale(1/s) 恒定 13px 且右对齐在右下角向左伸展，需在缩放后外扩左 96px 与底 24px
      return {
        minX: Math.min(sx1 - 2, sx2 - 96),
        minY: sy1 - 2,
        maxX: sx2 + 4,
        maxY: sy2 + 24,
      };
    }

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const addPt = (px, py) => {
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
    };

    if ((item.type === 'pen' || item.type === 'hl') && Array.isArray(item.points) && item.points.length > 0) {
      for (const p of item.points) {
        if (Array.isArray(p) && p.length >= 2) addPt(p[0], p[1]);
      }
    } else if (Array.isArray(item.from) && Array.isArray(item.to)) {
      addPt(item.from[0], item.from[1]);
      addPt(item.to[0], item.to[1]);
      if (item.type === 'arrow' && drawGeom && typeof drawGeom.cleanArrowGeometry === 'function') {
        const g = drawGeom.cleanArrowGeometry(item);
        if (g && Array.isArray(g.headPoints)) {
          for (const hp of g.headPoints) addPt(hp[0], hp[1]);
        }
      }
    }

    if (!Number.isFinite(minX)) return null;

    let pad = sw / 2 + 1;
    if (item.type === 'arrow') pad = Math.max(pad, Math.max(14, sw * 2.4));
    else if (isSketch && (item.type === 'rect' || item.type === 'ellipse' || item.type === 'line')) pad += 8;

    minX -= pad;
    minY -= pad;
    maxX += pad;
    maxY += pad;

    if (scale !== 1) {
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const hw = ((maxX - minX) * scale) / 2;
      const hh = ((maxY - minY) * scale) / 2;
      return { minX: cx - hw, minY: cy - hh, maxX: cx + hw, maxY: cy + hh };
    }
    return { minX, minY, maxX, maxY };
  }

  function computeItemsBounds(items, drawGeom) {
    if (!Array.isArray(items) || items.length === 0) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const it of items) {
      const b = itemBoundsOf(it, drawGeom);
      if (!b) continue;
      if (b.minX < minX) minX = b.minX;
      if (b.minY < minY) minY = b.minY;
      if (b.maxX > maxX) maxX = b.maxX;
      if (b.maxY > maxY) maxY = b.maxY;
    }
    if (!Number.isFinite(minX)) return null;
    return {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };
  }

  // 窗口标注预览背景判定：排除无 color 的 stamp/loupe；仅当至少有 1 条彩色对象且全为高亮度白笔迹时切深炭底。
  function detectWindowPreviewBg(items, drawGeom) {
    if (!Array.isArray(items) || items.length === 0) return '#ffffff';
    const colored = items.filter((it) => it && it.type !== 'stamp' && it.type !== 'loupe');
    if (colored.length === 0) return '#ffffff';
    const allVeryLight = colored.every((it) => colorLuminance(it.color, drawGeom) > 0.85);
    return allVeryLight ? '#1f2024' : '#ffffff';
  }

  function transformItemCoords(item, scaleFactor, dx, dy) {
    const copy = JSON.parse(JSON.stringify(item));
    // 窗口标注按视口坐标系聚合渲染/转白板，剥离多区滚动锚点 roff0
    delete copy.roff0;
    const s = scaleFactor;
    const mapX = (x) => Math.round((x * s + dx) * 100) / 100;
    const mapY = (y) => Math.round((y * s + dy) * 100) / 100;

    if (Array.isArray(copy.points)) {
      copy.points = copy.points.map((p) => [mapX(p[0]), mapY(p[1])]);
    }
    if (Array.isArray(copy.from)) {
      copy.from = [mapX(copy.from[0]), mapY(copy.from[1])];
    }
    if (Array.isArray(copy.to)) {
      copy.to = [mapX(copy.to[0]), mapY(copy.to[1])];
    }
    if (typeof copy.x === 'number') copy.x = mapX(copy.x);
    if (typeof copy.y === 'number') copy.y = mapY(copy.y);

    if (s !== 1) {
      if (copy.type === 'stamp') {
        copy.w = Math.max(8, Math.round((copy.w || 40) * s * 100) / 100);
        copy.h = Math.max(8, Math.round((copy.h || 40) * s * 100) / 100);
      } else if (copy.type === 'note') {
        copy.size = Math.max(11, Math.round((copy.size || 19) * s * 10) / 10);
        if (Number.isFinite(copy.maxWidth) && copy.maxWidth > 0) {
          copy.maxWidth = Math.max(72, Math.round(copy.maxWidth * s));
        }
      } else if (copy.type === 'step') {
        copy.radius = Math.max(8, Math.round((copy.radius || 14) * s * 10) / 10);
      } else if (Number.isFinite(copy.width) && copy.width > 0) {
        copy.width = Math.max(1.2, Math.round(copy.width * s * 100) / 100);
      }
    }
    return copy;
  }

  // 统一归一化（窗口紧凑预览 / 窗口转独立白板共用）：
  // 1) 超出最大画布上限或矮屏 minZoom 可容纳上限时，等比烘焙缩放全部条目绝不裁边、不压扁；
  // 2) 平移至目标画布居中并剥离 roff0；
  // 3) 仅 isWindowPreview=true 时启用纯白笔迹自动深炭底，独立白板始终保持 #ffffff。
  function normalizeItemsForCanvas(items, opts = {}) {
    const pad = Number.isFinite(opts.pad) ? opts.pad : 36;
    const minWidth = Number.isFinite(opts.minWidth) ? opts.minWidth : 560;
    const minHeight = Number.isFinite(opts.minHeight) ? opts.minHeight : 400;
    let effMaxW = Number.isFinite(opts.maxWidth) ? opts.maxWidth : 2400;
    let effMaxH = Number.isFinite(opts.maxHeight) ? opts.maxHeight : 1800;
    const minZoom = Number.isFinite(opts.minZoom) && opts.minZoom > 0 ? opts.minZoom : 0.35;
    const workArea = opts.workArea || null;
    const drawGeom = opts.drawGeom || (typeof window !== 'undefined' ? window.WADrawGeom : null);
    const isWindowPreview = !!opts.isWindowPreview;

    // 矮/窄工作区保护：确保 canvasSize * minZoom 也能舒适装进工作区 85%，防止后续被单边压扁
    if (workArea && workArea.width > 0 && workArea.height > 0) {
      const maxFitW = Math.max(minWidth, Math.floor((workArea.width * 0.85) / minZoom));
      const maxFitH = Math.max(minHeight, Math.floor((workArea.height * 0.85) / minZoom));
      effMaxW = Math.min(effMaxW, maxFitW);
      effMaxH = Math.min(effMaxH, maxFitH);
    }

    const persistable = (Array.isArray(items) ? items : []).filter((it) => it && it.type !== 'loupe');
    const bgColor = isWindowPreview ? detectWindowPreviewBg(persistable, drawGeom) : '#ffffff';

    const bounds = computeItemsBounds(persistable, drawGeom);
    if (!bounds) {
      return {
        items: [],
        canvasSize: { width: minWidth, height: minHeight },
        zoom: 1,
        fitScale: 1,
        bgColor,
      };
    }

    const availW = Math.max(40, effMaxW - 2 * pad);
    const availH = Math.max(40, effMaxH - 2 * pad);
    let fitScale = 1;
    if (bounds.width > availW || bounds.height > availH) {
      fitScale = Math.min(availW / bounds.width, availH / bounds.height);
      fitScale = Math.max(0.05, Math.min(1, fitScale));
    }

    const scaledW = bounds.width * fitScale;
    const scaledH = bounds.height * fitScale;
    const canvasW = Math.min(effMaxW, Math.max(minWidth, Math.ceil(scaledW + 2 * pad)));
    const canvasH = Math.min(effMaxH, Math.max(minHeight, Math.ceil(scaledH + 2 * pad)));

    const dx = (canvasW - scaledW) / 2 - bounds.minX * fitScale;
    const dy = (canvasH - scaledH) / 2 - bounds.minY * fitScale;
    const normalized = persistable.map((it) => transformItemCoords(it, fitScale, dx, dy));

    let zoom = 1;
    if (workArea && workArea.width > 0 && workArea.height > 0) {
      const targetW = workArea.width * 0.85;
      const targetH = workArea.height * 0.85;
      if (canvasW > targetW || canvasH > targetH) {
        const rawZ = Math.min(targetW / canvasW, targetH / canvasH);
        zoom = Math.round(Math.max(minZoom, Math.min(1, rawZ)) * 10000) / 10000;
      }
    }

    return {
      items: normalized,
      canvasSize: { width: canvasW, height: canvasH },
      zoom,
      fitScale,
      bgColor,
    };
  }

  function normalizeRetention(raw) {
    if (!raw || typeof raw !== 'object') return { ...DEFAULT_RETENTION };
    const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_RETENTION.enabled;
    const maxDays = ALLOWED_MAX_DAYS.includes(Number(raw.maxDays)) ? Number(raw.maxDays) : DEFAULT_RETENTION.maxDays;
    const maxCount = ALLOWED_MAX_COUNT.includes(Number(raw.maxCount)) ? Number(raw.maxCount) : DEFAULT_RETENTION.maxCount;
    return { enabled, maxDays, maxCount };
  }

  // 求解自动淘汰待删除 ID 列表：仅限已归档白板/图片贴图，绝不触碰 pinned、活跃桌面画布与 window 标注。
  // 支持任意非负整数 maxDays/maxCount（设置页仍通过 normalizeRetention 约束标准档位）。
  function selectExpiredArchivedIds(canvases, retention, opts = {}) {
    const raw = retention && typeof retention === 'object' ? retention : DEFAULT_RETENTION;
    const enabled = typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_RETENTION.enabled;
    const maxDays = (Number.isFinite(Number(raw.maxDays)) && Number(raw.maxDays) >= 0)
      ? Math.floor(Number(raw.maxDays))
      : DEFAULT_RETENTION.maxDays;
    const maxCount = (Number.isFinite(Number(raw.maxCount)) && Number(raw.maxCount) >= 0)
      ? Math.floor(Number(raw.maxCount))
      : DEFAULT_RETENTION.maxCount;
    if (!enabled || (maxDays <= 0 && maxCount <= 0)) return [];
    if (!Array.isArray(canvases) || canvases.length === 0) return [];

    const now = Number.isFinite(opts.now) ? opts.now : Date.now();
    const activeIds = opts.activeIds instanceof Set
      ? opts.activeIds
      : new Set(Array.isArray(opts.activeIds) ? opts.activeIds : []);

    const candidates = canvases.filter((rec) => isArchivedRecord(rec, activeIds));
    if (candidates.length === 0) return [];

    const expired = new Set();
    const remaining = [];

    // 阶段一：按保留天数淘汰（缺时间戳不按天误杀）
    if (maxDays > 0) {
      const cutoffMs = maxDays * DAY_MS;
      for (const rec of candidates) {
        const ts = Number.isFinite(rec.updatedAt) && rec.updatedAt > 0
          ? rec.updatedAt
          : (Number.isFinite(rec.createdAt) && rec.createdAt > 0 ? rec.createdAt : null);
        if (ts !== null && (now - ts) > cutoffMs) {
          expired.add(rec.id);
        } else {
          remaining.push(rec);
        }
      }
    } else {
      remaining.push(...candidates);
    }

    // 阶段二：按条数上限淘汰最老记录（缺时间戳排在最末）
    if (maxCount > 0 && remaining.length > maxCount) {
      remaining.sort(compareCanvasDesc);
      for (let i = maxCount; i < remaining.length; i++) {
        expired.add(remaining[i].id);
      }
    }

    return Array.from(expired);
  }

  const api = {
    DEFAULT_COLORS,
    DEFAULT_RETENTION,
    ALLOWED_MAX_DAYS,
    ALLOWED_MAX_COUNT,
    resolveColor,
    colorLuminance,
    normalizeStoreTitle,
    parseStoreKey,
    matchWindowForStoreKey,
    isArchivedRecord,
    isActiveRecord,
    compareCanvasDesc,
    filterAndSort,
    countByKind,
    computeItemsBounds,
    detectWindowPreviewBg,
    normalizeItemsForCanvas,
    normalizeRetention,
    selectExpiredArchivedIds,
  };

  if (typeof window !== 'undefined') window.WAHistoryQuery = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
