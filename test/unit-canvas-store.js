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
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}

console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
process.exit(fails === 0 ? 0 : 1);
