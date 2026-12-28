// 统一分片画布存储底座（工厂函数，无 Electron 依赖，支持测试目录隔离与原子写盘）。
// 目录布局：
//   <baseDir>/index.json         全量画布轻量元数据索引（board / image / window）
//   <baseDir>/assets/<id>.png    图片贴图的原始高清底图 PNG
//   <baseDir>/items/<id>.json    单画布完整矢量对象数组
//   <baseDir>/thumbs/<id>.png    单画布自动预览缩略图
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const INDEX_VERSION = 1;

function p2(n) {
  return String(n).padStart(2, '0');
}

function defaultBoardTitle(ts = Date.now()) {
  const d = new Date(ts);
  return `白板 ${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function defaultImageTitle(ts = Date.now()) {
  const d = new Date(ts);
  return `贴图 ${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function generateBoardId() {
  return `board_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

function generateImageId() {
  return `img_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
}

function windowIdOf(storeKey) {
  const hash = crypto.createHash('sha1').update(String(storeKey || '')).digest('hex').slice(0, 12);
  return `win_${hash}`;
}

function defaultWindowTitle(storeKey) {
  const text = String(storeKey || '');
  const sep = text.indexOf('|');
  return sep >= 0 ? (text.slice(sep + 1) || text.slice(0, sep)) : text;
}

const ITEM_ASSET_RE = /^assets\/item_[a-zA-Z0-9_-]+\.png$/;

function isValidItemAssetFile(rel) {
  return typeof rel === 'string' && ITEM_ASSET_RE.test(rel);
}

// 过滤掉临时放大镜快照（loupe 为会话级大截图，不落盘），并剥离 stamp 上任何瞬态 dataURL。
function filterPersistable(items) {
  if (!Array.isArray(items)) return [];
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

// 从任意 items 列表中提取所有合法的画布内粘贴图片相对路径集合。
function extractItemAssetFiles(items) {
  const refs = new Set();
  if (!Array.isArray(items)) return refs;
  for (const it of items) {
    if (it && it.type === 'stamp' && isValidItemAssetFile(it.assetFile)) {
      refs.add(it.assetFile);
    }
  }
  return refs;
}

// 从便签文字中提取检索用摘要（最多 160 字）。
function extractTextPreview(items) {
  const parts = [];
  for (const it of filterPersistable(items)) {
    if (it.type === 'note' && typeof it.text === 'string') {
      const cleaned = it.text.replace(/\s+/g, ' ').trim();
      if (cleaned) parts.push(cleaned);
    }
  }
  return parts.join(' / ').slice(0, 160);
}

// 原子写入文件：先写同目录临时文件再 rename 替换，防止半写损坏。
function writeFileAtomic(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.tmp.${process.pid || 0}.${crypto.randomBytes(3).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* 清理临时文件失败忽略 */ }
    throw err;
  }
}

function unlinkSafe(filePath) {
  try { if (fs.existsSync(filePath)) fs.unlinkSync(filePath); } catch { /* 忽略清理错误 */ }
}

function createCanvasStore({ baseDir } = {}) {
  if (!baseDir) throw new Error('createCanvasStore requires baseDir');
  const indexFile = path.join(baseDir, 'index.json');
  const assetsDir = path.join(baseDir, 'assets');
  const itemsDir = path.join(baseDir, 'items');
  const thumbsDir = path.join(baseDir, 'thumbs');

  let indexCache = null;

  function loadIndex() {
    if (indexCache) return indexCache;
    try {
      const parsed = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
      if (parsed && typeof parsed === 'object' && parsed.canvases && typeof parsed.canvases === 'object') {
        indexCache = { version: INDEX_VERSION, canvases: parsed.canvases };
        return indexCache;
      }
    } catch { /* 首次启动或损坏时以空索引重建 */ }
    indexCache = { version: INDEX_VERSION, canvases: {} };
    return indexCache;
  }

  function flushIndex() {
    const idx = loadIndex();
    writeFileAtomic(indexFile, JSON.stringify(idx, null, 2));
  }

  function assetFileOf(id) {
    return path.join(assetsDir, `${id}.png`);
  }

  function itemFileOf(id) {
    return path.join(itemsDir, `${id}.json`);
  }

  function thumbFileOf(id) {
    return path.join(thumbsDir, `${id}.png`);
  }

  function deleteCanvas(id) {
    if (!id) return;
    const idx = loadIndex();
    const prev = idx.canvases[id];
    const had = Object.prototype.hasOwnProperty.call(idx.canvases, id);
    if (had) {
      delete idx.canvases[id];
      flushIndex();
    }
    unlinkSafe(itemFileOf(id));
    unlinkSafe(thumbFileOf(id));
    if (prev && prev.assetFile) unlinkSafe(path.join(baseDir, prev.assetFile));
    unlinkSafe(assetFileOf(id));
  }

  function saveImageAsset(id, pngBuffer) {
    if (!id || !Buffer.isBuffer(pngBuffer) || pngBuffer.length === 0) return null;
    writeFileAtomic(assetFileOf(id), pngBuffer);
    return `assets/${id}.png`;
  }

  // 保存画布内 Ctrl+V 粘贴的局部图片贴片为独立分片文件（assets/item_*.png）。
  function saveItemAsset(pngBuffer) {
    if (!Buffer.isBuffer(pngBuffer) || pngBuffer.length === 0) return null;
    const name = `item_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.png`;
    writeFileAtomic(path.join(assetsDir, name), pngBuffer);
    return `assets/${name}`;
  }

  // 水合给定 items 中所有合法 stamp 贴片资产为 dataURL 映射（防路径穿越、缺失文件跳过）。
  function loadItemAssets(items) {
    const out = {};
    const refs = extractItemAssetFiles(items);
    for (const rel of refs) {
      const abs = path.join(baseDir, rel);
      try {
        if (!fs.existsSync(abs)) continue;
        const buf = fs.readFileSync(abs);
        if (buf && buf.length > 0) {
          out[rel] = 'data:image/png;base64,' + buf.toString('base64');
        }
      } catch { /* 读取单张失败跳过，由渲染层展示占位 */ }
    }
    return out;
  }

  // 安全清理无任何画布/窗口引用的孤立 item_*.png（绝不触碰 img_*.png 底图，空目录不抛错，支持 minAgeMs 宽限期）。
  function pruneOrphanItemAssets(extraReferencedFiles = [], opts = {}) {
    if (!fs.existsSync(assetsDir)) return 0;
    const minAgeMs = Number.isFinite(opts && opts.minAgeMs) && opts.minAgeMs > 0 ? opts.minAgeMs : 0;
    const now = Date.now();
    const refs = new Set();
    if (extraReferencedFiles && typeof extraReferencedFiles[Symbol.iterator] === 'function') {
      for (const rel of extraReferencedFiles) {
        if (isValidItemAssetFile(rel)) refs.add(rel);
      }
    }
    if (fs.existsSync(itemsDir)) {
      try {
        for (const f of fs.readdirSync(itemsDir)) {
          if (!f.endsWith('.json')) continue;
          try {
            const parsed = JSON.parse(fs.readFileSync(path.join(itemsDir, f), 'utf8'));
            for (const rel of extractItemAssetFiles(parsed)) refs.add(rel);
          } catch { /* 单分片损坏跳过 */ }
        }
      } catch { /* 忽略目录读取错误 */ }
    }
    let removed = 0;
    try {
      for (const f of fs.readdirSync(assetsDir)) {
        if (!/^item_[a-zA-Z0-9_-]+\.png$/.test(f)) continue;
        const rel = `assets/${f}`;
        if (refs.has(rel)) continue;
        const abs = path.join(assetsDir, f);
        if (minAgeMs > 0) {
          try {
            const st = fs.statSync(abs);
            if (now - st.mtimeMs < minAgeMs) continue;
          } catch { continue; }
        }
        unlinkSafe(abs);
        removed++;
      }
    } catch { /* 忽略 */ }
    return removed;
  }

  // 校验磁盘资产文件真实存在后返回绝对路径，否则返回 null（防用户手动删图导致异常）。
  function getAssetPath(id) {
    const meta = getCanvasMeta(id);
    if (!meta || !meta.assetFile) return null;
    const full = path.join(baseDir, meta.assetFile);
    return fs.existsSync(full) ? full : null;
  }

  function getCanvasMeta(id) {
    const idx = loadIndex();
    const rec = idx.canvases[id];
    return rec ? { ...rec } : null;
  }

  function listCanvases() {
    const idx = loadIndex();
    return Object.values(idx.canvases)
      .map((rec) => ({ ...rec }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  // 仅返回上次未关闭且确实有内容的悬浮白板，按创建时间顺序恢复（向后兼容）。
  function listPinnedBoards() {
    const idx = loadIndex();
    return Object.values(idx.canvases)
      .filter((rec) => rec && rec.kind === 'board' && rec.status === 'pinned' && (rec.itemCount || 0) > 0)
      .map((rec) => ({ ...rec }))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  // 返回上次未关闭的全部独立画布（含白板与资产文件完整的图片贴图），按创建时间顺序恢复。
  function listPinnedCanvases() {
    const idx = loadIndex();
    return Object.values(idx.canvases)
      .filter((rec) => {
        if (!rec || rec.status !== 'pinned') return false;
        if (rec.kind === 'board') return (rec.itemCount || 0) > 0;
        if (rec.kind === 'image') return getAssetPath(rec.id) !== null;
        return false;
      })
      .map((rec) => ({ ...rec }))
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  function loadBoardItems(id) {
    try {
      const parsed = JSON.parse(fs.readFileSync(itemFileOf(id), 'utf8'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  // 保存独立白板（同时写分片与索引）；若持久化条目为 0，自动清理不污染历史库。
  function saveBoard(meta, items) {
    if (!meta || !meta.id) return null;
    const persistable = filterPersistable(items);
    if (persistable.length === 0) {
      deleteCanvas(meta.id);
      return null;
    }

    const idx = loadIndex();
    const prev = idx.canvases[meta.id] || null;
    const now = Date.now();
    const keepCustomTitle = !!(prev && prev.titleCustomized && meta.titleCustomized === undefined);
    const title = keepCustomTitle
      ? prev.title
      : (meta.title || (prev && prev.title) || defaultBoardTitle(now));
    const titleCustomized = keepCustomTitle
      ? true
      : (typeof meta.titleCustomized === 'boolean' ? meta.titleCustomized : !!(prev && prev.titleCustomized));
    const record = {
      id: meta.id,
      kind: 'board',
      title,
      titleCustomized,
      status: meta.status || (prev && prev.status) || 'pinned',
      createdAt: (prev && prev.createdAt) || meta.createdAt || now,
      updatedAt: now,
      bg: '#ffffff',
      canvasSize: meta.canvasSize ? { ...meta.canvasSize } : (prev && prev.canvasSize ? { ...prev.canvasSize } : { width: 560, height: 400 }),
      windowBounds: meta.windowBounds ? { ...meta.windowBounds } : (prev && prev.windowBounds ? { ...prev.windowBounds } : null),
      zoom: Number.isFinite(meta.zoom) ? meta.zoom : (prev && Number.isFinite(prev.zoom) ? prev.zoom : 1),
      opacity: Number.isFinite(meta.opacity) ? meta.opacity : (prev && Number.isFinite(prev.opacity) ? prev.opacity : 1),
      alwaysOnTop: typeof meta.alwaysOnTop === 'boolean' ? meta.alwaysOnTop : (prev ? prev.alwaysOnTop !== false : true),
      clickThrough: typeof meta.clickThrough === 'boolean' ? meta.clickThrough : (prev ? !!prev.clickThrough : false),
      itemCount: persistable.length,
      textPreview: extractTextPreview(persistable),
      thumbFile: meta.thumbFile !== undefined ? meta.thumbFile : (prev ? prev.thumbFile : null),
      thumbUpdatedAt: prev && Number.isFinite(prev.thumbUpdatedAt) ? prev.thumbUpdatedAt : null,
      storeKey: null,
    };

    writeFileAtomic(itemFileOf(meta.id), JSON.stringify(persistable, null, 1));
    idx.canvases[meta.id] = record;
    flushIndex();
    return { ...record };
  }

  // 保存图片贴图：底图本身即有效内容，无论可持久化涂鸦条数是否为 0 均完整保留记录与分片。
  function saveImagePin(meta, items = []) {
    if (!meta || !meta.id) return null;
    const persistable = filterPersistable(items);
    const idx = loadIndex();
    const prev = idx.canvases[meta.id] || null;
    const now = Date.now();
    const keepCustomTitle = !!(prev && prev.titleCustomized && meta.titleCustomized === undefined);
    const title = keepCustomTitle
      ? prev.title
      : (meta.title || (prev && prev.title) || defaultImageTitle(now));
    const titleCustomized = keepCustomTitle
      ? true
      : (typeof meta.titleCustomized === 'boolean' ? meta.titleCustomized : !!(prev && prev.titleCustomized));
    const record = {
      id: meta.id,
      kind: 'image',
      title,
      titleCustomized,
      status: meta.status || (prev && prev.status) || 'pinned',
      createdAt: (prev && prev.createdAt) || meta.createdAt || now,
      updatedAt: now,
      bg: 'image',
      assetFile: meta.assetFile || (prev && prev.assetFile) || `assets/${meta.id}.png`,
      imageSize: meta.imageSize ? { ...meta.imageSize } : (prev && prev.imageSize ? { ...prev.imageSize } : null),
      canvasSize: meta.canvasSize ? { ...meta.canvasSize } : (prev && prev.canvasSize ? { ...prev.canvasSize } : { width: 320, height: 240 }),
      windowBounds: meta.windowBounds ? { ...meta.windowBounds } : (prev && prev.windowBounds ? { ...prev.windowBounds } : null),
      zoom: Number.isFinite(meta.zoom) ? meta.zoom : (prev && Number.isFinite(prev.zoom) ? prev.zoom : 1),
      opacity: Number.isFinite(meta.opacity) ? meta.opacity : (prev && Number.isFinite(prev.opacity) ? prev.opacity : 1),
      alwaysOnTop: typeof meta.alwaysOnTop === 'boolean' ? meta.alwaysOnTop : (prev ? prev.alwaysOnTop !== false : true),
      clickThrough: typeof meta.clickThrough === 'boolean' ? meta.clickThrough : (prev ? !!prev.clickThrough : false),
      itemCount: persistable.length,
      textPreview: extractTextPreview(persistable),
      thumbFile: meta.thumbFile !== undefined ? meta.thumbFile : (prev ? prev.thumbFile : null),
      thumbUpdatedAt: prev && Number.isFinite(prev.thumbUpdatedAt) ? prev.thumbUpdatedAt : null,
      storeKey: null,
    };

    writeFileAtomic(itemFileOf(meta.id), JSON.stringify(persistable, null, 1));
    idx.canvases[meta.id] = record;
    flushIndex();
    return { ...record };
  }

  // 仅更新已存档独立画布（白板或图片贴图）的元数据；保留既有 kind 与 bg，未落盘空板不触发创建索引。
  function saveBoardMeta(id, patch) {
    if (!id || !patch) return null;
    const idx = loadIndex();
    const prev = idx.canvases[id];
    if (!prev) return null;
    const next = {
      ...prev,
      ...patch,
      id: prev.id,
      kind: prev.kind,
      bg: prev.bg,
      updatedAt: Date.now(),
    };
    if (patch.canvasSize) next.canvasSize = { ...patch.canvasSize };
    if (patch.windowBounds) next.windowBounds = { ...patch.windowBounds };
    if (patch.imageSize) next.imageSize = { ...patch.imageSize };
    idx.canvases[id] = next;
    flushIndex();
    return { ...next };
  }

  function archiveBoard(id, finalPatch = {}) {
    return saveBoardMeta(id, { ...finalPatch, status: 'archived', clickThrough: false });
  }

  // 重命名画布标题：空串按 createdAt / storeKey 恢复默认标题；不篡改业务 updatedAt。
  function renameCanvas(id, rawTitle) {
    if (!id) return null;
    const idx = loadIndex();
    const prev = idx.canvases[id];
    if (!prev) return null;
    const trimmed = String(rawTitle === null || rawTitle === undefined ? '' : rawTitle).trim().slice(0, 120);
    let nextTitle;
    let nextCustomized;
    if (trimmed) {
      nextTitle = trimmed;
      nextCustomized = true;
    } else {
      nextCustomized = false;
      if (prev.kind === 'image') nextTitle = defaultImageTitle(prev.createdAt || Date.now());
      else if (prev.kind === 'window') nextTitle = defaultWindowTitle(prev.storeKey);
      else nextTitle = defaultBoardTitle(prev.createdAt || Date.now());
    }
    const next = {
      ...prev,
      title: nextTitle,
      titleCustomized: nextCustomized,
    };
    idx.canvases[id] = next;
    flushIndex();
    return { ...next };
  }

  function saveThumb(id, pngBuffer, opts = {}) {
    if (!id || !Buffer.isBuffer(pngBuffer) || pngBuffer.length === 0) return false;
    const idx = loadIndex();
    if (!idx.canvases[id]) return false;
    writeFileAtomic(thumbFileOf(id), pngBuffer);
    const now = Date.now();
    idx.canvases[id].thumbFile = `thumbs/${id}.png`;
    idx.canvases[id].thumbUpdatedAt = now;
    if (opts && opts.touchUpdatedAt === true) {
      idx.canvases[id].updatedAt = now;
    }
    flushIndex();
    return true;
  }

  function getThumbPath(id) {
    const meta = getCanvasMeta(id);
    if (!meta || !meta.thumbFile) return null;
    return path.join(baseDir, meta.thumbFile);
  }

  // 同步既有窗口标注的轻量元数据到统一索引（原完整标注继续保留在 data/annotations.json）。
  // 引入 contentHash 平滑判定变更：未变不刷 updatedAt/不清缩略图，真变更失效并清理旧缩略图，清空调用 deleteCanvas。
  function syncWindowMeta(storeKey, items, opts = {}) {
    if (!storeKey) return null;
    const id = windowIdOf(storeKey);
    const persistable = filterPersistable(items);
    const idx = loadIndex();
    if (persistable.length === 0) {
      deleteCanvas(id);
      return null;
    }
    const prev = idx.canvases[id] || null;
    const nextHash = crypto.createHash('sha1').update(JSON.stringify(persistable)).digest('hex').slice(0, 12);
    const nextPreview = extractTextPreview(persistable);

    if (prev && prev.contentHash === nextHash) {
      return { ...prev };
    }
    if (
      prev
      && prev.contentHash === undefined
      && prev.itemCount === persistable.length
      && (prev.textPreview || '') === nextPreview
    ) {
      // 旧版索引升级平滑补写 contentHash，保留原 updatedAt / thumbFile / titleCustomized
      idx.canvases[id] = { ...prev, contentHash: nextHash };
      flushIndex();
      return { ...idx.canvases[id] };
    }

    const now = Date.now();
    const initTs = Number.isFinite(opts && opts.initialTimestamp) && opts.initialTimestamp > 0
      ? opts.initialTimestamp
      : now;
    const contentChanged = !!prev;
    if (contentChanged) {
      unlinkSafe(thumbFileOf(id));
    }
    const title = (prev && prev.titleCustomized && prev.title) ? prev.title : defaultWindowTitle(storeKey);
    const record = {
      id,
      kind: 'window',
      title,
      titleCustomized: !!(prev && prev.titleCustomized),
      status: 'pinned',
      createdAt: (prev && prev.createdAt) || initTs,
      updatedAt: prev ? now : initTs,
      bg: 'transparent',
      canvasSize: null,
      windowBounds: null,
      zoom: 1,
      opacity: 1,
      alwaysOnTop: true,
      clickThrough: false,
      itemCount: persistable.length,
      textPreview: nextPreview,
      contentHash: nextHash,
      thumbFile: null,
      thumbUpdatedAt: null,
      storeKey: String(storeKey),
    };
    idx.canvases[id] = record;
    flushIndex();
    return { ...record };
  }

  return {
    baseDir,
    generateBoardId,
    generateImageId,
    windowIdOf,
    defaultBoardTitle,
    defaultImageTitle,
    defaultWindowTitle,
    filterPersistable,
    extractTextPreview,
    getCanvasMeta,
    listCanvases,
    listPinnedBoards,
    listPinnedCanvases,
    loadBoardItems,
    saveBoard,
    saveImageAsset,
    saveItemAsset,
    loadItemAssets,
    extractItemAssetFiles,
    pruneOrphanItemAssets,
    getAssetPath,
    saveImagePin,
    saveBoardMeta,
    saveCanvasMeta: saveBoardMeta,
    renameCanvas,
    archiveBoard,
    deleteCanvas,
    saveThumb,
    getThumbPath,
    syncWindowMeta,
  };
}

module.exports = {
  createCanvasStore,
  defaultBoardTitle,
  defaultImageTitle,
  defaultWindowTitle,
  generateBoardId,
  generateImageId,
  windowIdOf,
  filterPersistable,
  extractItemAssetFiles,
  extractTextPreview,
};
