// 分片画布存储层单测（纯 Node，隔离临时目录）。用法：node test/unit-canvas-store.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCanvasStore } = require('../src/canvas-store');

let n = 0, fails = 0;
function check(name, fn) {
  n++;
  try { fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + (e.message || e)); }
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-canvas-store-test-'));

try {
  const store = createCanvasStore({ baseDir: tmpRoot });

  // 1) 空板不落盘，不污染索引
  check('空画板保存时不写入文件与索引', () => {
    const id = store.generateBoardId();
    store.saveBoard({
      id,
      title: '白板 测试',
      status: 'pinned',
      canvasSize: { width: 560, height: 400 },
      windowBounds: { x: 100, y: 100, width: 560, height: 400 },
      zoom: 1,
      opacity: 1,
      alwaysOnTop: true,
    }, []);
    assert.strictEqual(store.getCanvasMeta(id), null);
    assert.strictEqual(store.listPinnedBoards().length, 0);
  });

  // 2) 仅包含临时放大镜 loupe 的画板也视为无持久化内容
  check('仅有临时 loupe 对象时不落盘', () => {
    const id = store.generateBoardId();
    store.saveBoard({
      id,
      title: '白板 仅放大镜',
      status: 'pinned',
      canvasSize: { width: 560, height: 400 },
      windowBounds: { x: 100, y: 100, width: 560, height: 400 },
    }, [{ id: 1, type: 'loupe', x: 10, y: 10, w: 50, h: 50, img: 'data:image/png;base64,AAA' }]);
    assert.strictEqual(store.getCanvasMeta(id), null);
  });

  // 3) 有涂鸦与便签时正确分片落盘、提取摘要、重启重新加载可读
  let savedId = null;
  check('有涂鸦与便签时原子落盘索引与分片文件并提取文字摘要', () => {
    savedId = store.generateBoardId();
    const items = [
      { id: 1, type: 'pen', color: 'red', points: [[10, 20], [80, 90]] },
      { id: 2, type: 'note', color: 'neutral', x: 30, y: 40, text: '第一行需求\n第二行补充', size: 19, rot: 0 },
      { id: 3, type: 'loupe', x: 10, y: 10, w: 20, h: 20, img: 'data:image/png;base64,BBB' },
    ];
    store.saveBoard({
      id: savedId,
      title: '白板 12-23 15:10',
      status: 'pinned',
      canvasSize: { width: 640, height: 480 },
      windowBounds: { x: 200, y: 120, width: 640, height: 480 },
      zoom: 1,
      opacity: 0.9,
      alwaysOnTop: true,
    }, items);

    // 模拟冷启动：重新构造 store 实例从磁盘读取
    const reloaded = createCanvasStore({ baseDir: tmpRoot });
    const meta = reloaded.getCanvasMeta(savedId);
    assert.ok(meta);
    assert.strictEqual(meta.kind, 'board');
    assert.strictEqual(meta.bg, '#ffffff');
    assert.strictEqual(meta.status, 'pinned');
    assert.strictEqual(meta.itemCount, 2); // 过滤掉 loupe
    assert.ok(meta.textPreview.includes('第一行需求'));
    assert.deepStrictEqual(meta.canvasSize, { width: 640, height: 480 });

    const loadedItems = reloaded.loadBoardItems(savedId);
    assert.strictEqual(loadedItems.length, 2);
    assert.strictEqual(loadedItems[1].text, '第一行需求\n第二行补充');
    assert.strictEqual(reloaded.listPinnedBoards().length, 1);
  });

  // 4) 缩略图保存与读取
  check('缩略图落盘并更新索引 thumbFile', () => {
    const buf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
    const ok = store.saveThumb(savedId, buf);
    assert.strictEqual(ok, true);
    const meta = store.getCanvasMeta(savedId);
    assert.ok(meta.thumbFile && meta.thumbFile.includes(savedId));
    const thumbAbs = store.getThumbPath(savedId);
    assert.ok(fs.existsSync(thumbAbs));
    assert.deepStrictEqual(fs.readFileSync(thumbAbs), buf);
  });

  // 5) 归档后不再出现在 pinned 恢复列表，但仍保留在历史索引与分片文件
  check('归档白板移出 pinned 恢复列表但保留历史数据与缩略图', () => {
    store.archiveBoard(savedId, { zoom: 0.8 });
    const meta = store.getCanvasMeta(savedId);
    assert.strictEqual(meta.status, 'archived');
    assert.strictEqual(meta.zoom, 0.8);
    assert.strictEqual(store.listPinnedBoards().length, 0);
    assert.strictEqual(store.loadBoardItems(savedId).length, 2);
    assert.ok(fs.existsSync(store.getThumbPath(savedId)));
  });

  // 6) 已存档白板被清空为 0 条时自动清理磁盘文件与索引
  check('清空已存档白板后自动删除分片、缩略图和索引记录', () => {
    const thumbBefore = store.getThumbPath(savedId);
    store.saveBoard({ id: savedId, status: 'pinned' }, []);
    assert.strictEqual(store.getCanvasMeta(savedId), null);
    assert.strictEqual(store.loadBoardItems(savedId).length, 0);
    assert.strictEqual(fs.existsSync(thumbBefore), false);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, 'items', `${savedId}.json`)), false);
  });

  // 7) 窗口标注元数据同步与清空移除
  check('窗口标注元数据同步到统一索引并在清空时移除', () => {
    const key = 'chrome.exe|设计评审文档';
    store.syncWindowMeta(key, [
      { id: 1, type: 'rect', color: 'blue', from: [0, 0], to: [100, 50] },
      { id: 2, type: 'note', color: 'red', x: 10, y: 10, text: '核对接口字段' },
    ]);
    const list = store.listCanvases();
    const winMeta = list.find((c) => c.kind === 'window' && c.storeKey === key);
    assert.ok(winMeta);
    assert.strictEqual(winMeta.bg, 'transparent');
    assert.strictEqual(winMeta.canvasSize, null);
    assert.strictEqual(winMeta.windowBounds, null);
    assert.strictEqual(winMeta.thumbFile, null);
    assert.strictEqual(winMeta.itemCount, 2);
    assert.ok(winMeta.textPreview.includes('核对接口字段'));

    // 清空后移除索引
    store.syncWindowMeta(key, []);
    const after = store.listCanvases().find((c) => c.kind === 'window' && c.storeKey === key);
    assert.strictEqual(after, undefined);
  });

  // 8) 图片贴图资产存取与 0 涂鸦持久化保留
  let imgId = null;
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 8, 7]);
  check('图片贴图落盘资产文件，0 涂鸦仍持久化保留不被删除', () => {
    imgId = store.generateImageId();
    assert.ok(imgId.startsWith('img_'));
    const assetRel = store.saveImageAsset(imgId, fakePng);
    assert.strictEqual(assetRel, `assets/${imgId}.png`);

    store.saveImagePin({
      id: imgId,
      title: '贴图 测试',
      status: 'pinned',
      assetFile: assetRel,
      imageSize: { width: 800, height: 600 },
      canvasSize: { width: 400, height: 300 },
      windowBounds: { x: 50, y: 60, width: 400, height: 300 },
      zoom: 1,
      opacity: 1,
      alwaysOnTop: true,
    }, []);

    const reloaded = createCanvasStore({ baseDir: tmpRoot });
    const meta = reloaded.getCanvasMeta(imgId);
    assert.ok(meta);
    assert.strictEqual(meta.kind, 'image');
    assert.strictEqual(meta.bg, 'image');
    assert.strictEqual(meta.assetFile, `assets/${imgId}.png`);
    assert.deepStrictEqual(meta.imageSize, { width: 800, height: 600 });
    assert.strictEqual(meta.itemCount, 0);
    assert.deepStrictEqual(reloaded.loadBoardItems(imgId), []);

    const absAsset = reloaded.getAssetPath(imgId);
    assert.ok(absAsset && fs.existsSync(absAsset));
    assert.deepStrictEqual(fs.readFileSync(absAsset), fakePng);
  });

  // 9) saveBoardMeta / saveCanvasMeta 更新图片贴图几何时保留 bg='image'
  check('saveBoardMeta 更新图片贴图几何不覆写 bg 字段', () => {
    store.saveBoardMeta(imgId, { zoom: 1.5, windowBounds: { x: 50, y: 60, width: 600, height: 450 } });
    const meta = store.getCanvasMeta(imgId);
    assert.strictEqual(meta.kind, 'image');
    assert.strictEqual(meta.bg, 'image');
    assert.strictEqual(meta.zoom, 1.5);
  });

  // 10) listPinnedCanvases 混合恢复 board + image，跳过磁盘资产缺失项，且兼容 listPinnedBoards
  check('listPinnedCanvases 混合返回活跃白板与有效图片贴图，忽略资产缺失贴图', () => {
    const boardId2 = store.generateBoardId();
    store.saveBoard({ id: boardId2, status: 'pinned', canvasSize: { width: 560, height: 400 } }, [
      { id: 1, type: 'pen', color: 'red', points: [[0, 0], [10, 10]] },
    ]);
    const missingImgId = store.generateImageId();
    store.saveImagePin({
      id: missingImgId,
      status: 'pinned',
      assetFile: `assets/${missingImgId}.png`, // 故意不写磁盘文件
      imageSize: { width: 100, height: 100 },
      canvasSize: { width: 100, height: 100 },
    }, []);

    assert.strictEqual(store.getAssetPath(missingImgId), null);
    assert.strictEqual(store.listPinnedBoards().length, 1);
    const allPinned = store.listPinnedCanvases();
    assert.strictEqual(allPinned.length, 2);
    assert.ok(allPinned.some((c) => c.id === imgId && c.kind === 'image'));
    assert.ok(allPinned.some((c) => c.id === boardId2 && c.kind === 'board'));
    assert.ok(!allPinned.some((c) => c.id === missingImgId));

    store.deleteCanvas(boardId2);
    store.deleteCanvas(missingImgId);
  });

  // 11) deleteCanvas 同步清理 assets / items / thumbs / index
  check('deleteCanvas 同步删除图片贴图的资产文件、分片与缩略图', () => {
    store.saveThumb(imgId, Buffer.from([0x89, 0x50, 0x4e, 0x47, 4, 5]));
    const assetAbs = store.getAssetPath(imgId);
    const thumbAbs = store.getThumbPath(imgId);
    const itemAbs = path.join(tmpRoot, 'items', `${imgId}.json`);
    assert.ok(fs.existsSync(assetAbs) && fs.existsSync(thumbAbs) && fs.existsSync(itemAbs));

    store.deleteCanvas(imgId);
    assert.strictEqual(store.getCanvasMeta(imgId), null);
    assert.strictEqual(fs.existsSync(assetAbs), false);
    assert.strictEqual(fs.existsSync(thumbAbs), false);
    assert.strictEqual(fs.existsSync(itemAbs), false);
  });

  // 12) 画布内粘贴图片贴片（stamp）资产保存、水合、路径穿越拦截与瞬态 dataURL 剥离
  let stampAsset1 = null;
  let stampAsset2 = null;
  const stampPng1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
  const stampPng2 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 5, 6, 7, 8]);
  check('saveItemAsset / loadItemAssets / filterPersistable 完整处理 stamp 资产与防越权', () => {
    stampAsset1 = store.saveItemAsset(stampPng1);
    stampAsset2 = store.saveItemAsset(stampPng2);
    assert.ok(/^assets\/item_.*\.png$/.test(stampAsset1));
    assert.notStrictEqual(stampAsset1, stampAsset2);

    const rawItems = [
      { id: 1, type: 'stamp', x: 10, y: 20, w: 80, h: 60, natW: 80, natH: 60, assetFile: stampAsset1, dataURL: 'data:image/png;base64,SHOULD_STRIP' },
      { id: 2, type: 'stamp', x: 0, y: 0, w: 10, h: 10, assetFile: 'assets/item_missing.png' },
      { id: 3, type: 'stamp', x: 0, y: 0, w: 10, h: 10, assetFile: '../index.json' },
    ];
    const clean = store.filterPersistable(rawItems);
    assert.strictEqual(clean.length, 3);
    assert.strictEqual('dataURL' in clean[0], false);

    const loaded = store.loadItemAssets(clean);
    assert.strictEqual(Object.keys(loaded).length, 1);
    assert.strictEqual(loaded[stampAsset1], 'data:image/png;base64,' + stampPng1.toString('base64'));
    assert.strictEqual(loaded['assets/item_missing.png'], undefined);
    assert.strictEqual(loaded['../index.json'], undefined);

    const extracted = store.extractItemAssetFiles(clean);
    assert.strictEqual(extracted.has(stampAsset1), true);
    assert.strictEqual(extracted.has('../index.json'), false);
  });

  // 13) saveBoard 清空白板时不隐式删 item_*.png；pruneOrphanItemAssets 仅删无引用项且绝不删 img_*.png
  check('saveBoard 清空不删贴片文件，pruneOrphanItemAssets 准确回收孤立贴片且保护 img_*.png', () => {
    const bId = store.generateBoardId();
    store.saveBoard({ id: bId, status: 'pinned', canvasSize: { width: 560, height: 400 } }, [
      { id: 1, type: 'stamp', x: 10, y: 10, w: 50, h: 50, assetFile: stampAsset1 },
    ]);
    // 模拟用户清空画板（350ms 防抖保存）：白板分片删除，但 assets/item_*.png 必须保留以供 Ctrl+Z 救回！
    store.saveBoard({ id: bId, status: 'pinned' }, []);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, stampAsset1)), true);

    // 创建一个独立图片贴图底图 img_*.png 与一个被引用的 item_*.png
    const keepImgId = store.generateImageId();
    const keepImgRel = store.saveImageAsset(keepImgId, fakePng);
    const bKeep = store.generateBoardId();
    store.saveBoard({ id: bKeep, status: 'pinned', canvasSize: { width: 560, height: 400 } }, [
      { id: 2, type: 'stamp', x: 0, y: 0, w: 40, h: 40, assetFile: stampAsset2 },
    ]);

    // 再额外传入窗口标注引用 stampAsset1 -> 两者皆不应删
    const removed0 = store.pruneOrphanItemAssets([stampAsset1]);
    assert.strictEqual(removed0, 0);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, stampAsset1)), true);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, stampAsset2)), true);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, keepImgRel)), true);

    // 不再引用 stampAsset1 -> 精准回收 stampAsset1，保留 stampAsset2 和 img_*.png
    const removed1 = store.pruneOrphanItemAssets([]);
    assert.strictEqual(removed1, 1);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, stampAsset1)), false);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, stampAsset2)), true);
    assert.strictEqual(fs.existsSync(path.join(tmpRoot, keepImgRel)), true);

    // 全新空目录容错（无 assets/items 目录时不抛 ENOENT）
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-canvas-empty-'));
    try {
      const emptyStore = createCanvasStore({ baseDir: emptyDir });
      assert.strictEqual(emptyStore.pruneOrphanItemAssets(), 0);
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });

  // 14) saveThumb 默认不篡改业务 updatedAt，且维护 thumbUpdatedAt
  check('saveThumb 默认不修改 updatedAt 且更新 thumbUpdatedAt', () => {
    const bid = store.generateBoardId();
    store.saveBoard({ id: bid, status: 'archived', canvasSize: { width: 560, height: 400 } }, [
      { id: 1, type: 'pen', color: 'red', points: [[1, 1], [10, 10]] },
    ]);
    // 手工把索引 updatedAt 改到过去，便于严格验证 saveThumb 不覆写
    const idxFile = path.join(tmpRoot, 'index.json');
    const rawIdx = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
    rawIdx.canvases[bid].updatedAt = 1700000000000;
    fs.writeFileSync(idxFile, JSON.stringify(rawIdx, null, 2));

    const freshStore = createCanvasStore({ baseDir: tmpRoot });
    const ok = freshStore.saveThumb(bid, Buffer.from([0x89, 0x50, 0x4e, 0x47, 7, 8]));
    assert.strictEqual(ok, true);
    const meta = freshStore.getCanvasMeta(bid);
    assert.strictEqual(meta.updatedAt, 1700000000000);
    assert.ok(Number.isFinite(meta.thumbUpdatedAt) && meta.thumbUpdatedAt > 1700000000000);
    freshStore.deleteCanvas(bid);
  });

  // 15) renameCanvas 持久化 titleCustomized、空串恢复默认、不修改 updatedAt，且 saveBoard/saveImagePin 保护自定义标题
  check('renameCanvas 持久化自定义标题且活跃画布二次保存不覆盖', () => {
    const bid = store.generateBoardId();
    const rec = store.saveBoard({ id: bid, status: 'pinned', canvasSize: { width: 560, height: 400 } }, [
      { id: 1, type: 'pen', color: 'red', points: [[0, 0], [5, 5]] },
    ]);
    const oldUpdated = rec.updatedAt;
    const renamed = store.renameCanvas(bid, '  系统架构草图  ');
    assert.ok(renamed);
    assert.strictEqual(renamed.title, '系统架构草图');
    assert.strictEqual(renamed.titleCustomized, true);
    assert.strictEqual(renamed.updatedAt, oldUpdated);

    // 模拟活跃白板内存携带旧默认标题触发二次 saveBoard，必须保留自定义标题
    const afterSave = store.saveBoard({ id: bid, title: '白板 旧标题', status: 'pinned', canvasSize: { width: 560, height: 400 } }, [
      { id: 1, type: 'pen', color: 'red', points: [[0, 0], [8, 8]] },
    ]);
    assert.strictEqual(afterSave.title, '系统架构草图');
    assert.strictEqual(afterSave.titleCustomized, true);

    // 清空重命名恢复按 createdAt 生成的默认标题
    const reset = store.renameCanvas(bid, '   ');
    assert.strictEqual(reset.titleCustomized, false);
    assert.ok(reset.title.startsWith('白板 '));
    store.deleteCanvas(bid);
  });

  // 16) syncWindowMeta 升级补写 contentHash 不刷 updatedAt，内容变更失效并删除旧缩略图，清空同步删缩略图
  check('syncWindowMeta 平滑升级 contentHash、保护自定义标题并在变更/清空时清理缩略图', () => {
    const key = 'Code.exe|app.js - Visual Studio Code';
    const itemsA = [{ id: 1, type: 'rect', color: 'red', from: [0, 0], to: [40, 40] }];
    const rec1 = store.syncWindowMeta(key, itemsA, { initialTimestamp: 1700000100000 });
    assert.ok(rec1);
    assert.strictEqual(rec1.createdAt, 1700000100000);
    assert.strictEqual(rec1.updatedAt, 1700000100000);
    assert.ok(typeof rec1.contentHash === 'string' && rec1.contentHash.length === 12);

    store.saveThumb(rec1.id, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]));
    const thumbPath = store.getThumbPath(rec1.id);
    assert.ok(fs.existsSync(thumbPath));
    store.renameCanvas(rec1.id, '代码评审重点');

    // 模拟旧版无 contentHash 索引：删掉 contentHash 重新加载后同步同内容，不得改 updatedAt 或清缩略图
    const idxFile = path.join(tmpRoot, 'index.json');
    const rawIdx = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
    delete rawIdx.canvases[rec1.id].contentHash;
    fs.writeFileSync(idxFile, JSON.stringify(rawIdx, null, 2));

    const upgraded = createCanvasStore({ baseDir: tmpRoot });
    const recSame = upgraded.syncWindowMeta(key, itemsA);
    assert.strictEqual(recSame.updatedAt, 1700000100000);
    assert.strictEqual(recSame.title, '代码评审重点');
    assert.strictEqual(recSame.titleCustomized, true);
    assert.ok(recSame.thumbFile && fs.existsSync(thumbPath));
    assert.ok(typeof recSame.contentHash === 'string' && recSame.contentHash.length === 12);

    // 内容真实变更：更新 contentHash、保留自定义标题、删除旧缩略图文件并置空 thumbFile
    const itemsB = [...itemsA, { id: 2, type: 'note', color: 'blue', x: 10, y: 10, text: '补充说明' }];
    const recChanged = upgraded.syncWindowMeta(key, itemsB);
    assert.notStrictEqual(recChanged.contentHash, recSame.contentHash);
    assert.strictEqual(recChanged.title, '代码评审重点');
    assert.strictEqual(recChanged.thumbFile, null);
    assert.strictEqual(fs.existsSync(thumbPath), false);

    // 再写缩略图后清空窗口标注：应同步清理索引与磁盘缩略图
    upgraded.saveThumb(recChanged.id, Buffer.from([0x89, 0x50, 0x4e, 0x47, 3, 4]));
    assert.ok(fs.existsSync(thumbPath));
    upgraded.syncWindowMeta(key, []);
    assert.strictEqual(upgraded.getCanvasMeta(recChanged.id), null);
    assert.strictEqual(fs.existsSync(thumbPath), false);
  });

  // 17) pruneOrphanItemAssets 支持 minAgeMs 宽限期保护刚粘贴的未落盘贴片
  check('pruneOrphanItemAssets 在 minAgeMs 宽限期内跳过新建未引用贴片', () => {
    const freshRel = store.saveItemAsset(Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9]));
    const freshAbs = path.join(tmpRoot, freshRel);
    assert.strictEqual(fs.existsSync(freshAbs), true);
    // 15 秒宽限期内不删刚写入文件
    const removedWithinGrace = store.pruneOrphanItemAssets([], { minAgeMs: 15000 });
    assert.strictEqual(removedWithinGrace, 0);
    assert.strictEqual(fs.existsSync(freshAbs), true);
    // minAgeMs = 0 时立即回收
    const removedNow = store.pruneOrphanItemAssets([], { minAgeMs: 0 });
    assert.ok(removedNow >= 1);
    assert.strictEqual(fs.existsSync(freshAbs), false);
  });
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
process.exit(fails === 0 ? 0 : 1);
