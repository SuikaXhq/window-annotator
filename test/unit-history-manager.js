// 历史画布库主进程管理器单测（纯 Node，全量依赖注入 + 临时目录隔离）。
// 用法：node test/unit-history-manager.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createCanvasStore } = require('../src/canvas-store');
const historyQuery = require('../src/history-query');
const drawGeom = require('../src/draw-geom');
const boardGeom = require('../src/board-geom');
const { createHistoryManager } = require('../src/history-manager');

let n = 0, fails = 0;
async function check(name, fn) {
  n++;
  try { await fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + (e.stack || e.message || e)); }
}

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
  0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89, 0, 0, 0, 10,
  0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0, 1, 0, 0, 5, 0, 1, 0x0d, 0x0a, 0x2d, 0xb4,
  0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

function makeEnv(tmpRoot) {
  const canvasDir = path.join(tmpRoot, 'canvases');
  const shotsDir = path.join(tmpRoot, 'shots');
  const annFile = path.join(tmpRoot, 'annotations.json');
  const canvasStore = createCanvasStore({ baseDir: canvasDir });

  const settingsMap = {};
  const settings = {
    get: (k, d) => (settingsMap[k] === undefined ? d : settingsMap[k]),
    set: (k, v) => { settingsMap[k] = v; },
  };

  let annData = {};
  const writeAnn = (mtimeMs) => {
    fs.mkdirSync(path.dirname(annFile), { recursive: true });
    fs.writeFileSync(annFile, JSON.stringify(annData, null, 1), 'utf8');
    if (mtimeMs) {
      const sec = mtimeMs / 1000;
      fs.utimesSync(annFile, sec, sec);
    }
  };
  const store = {
    getFilePath: () => annFile,
    loadAll: () => ({ ...annData }),
    load: (k) => annData[k] || [],
    save: (k, items) => {
      if (items && items.length) annData[k] = items;
      else delete annData[k];
      writeAnn();
    },
  };

  const boards = new Map();
  const createdBoards = [];
  const destroyedWithoutArchive = [];
  const openedBoards = [];
  const titleUpdates = [];
  const pinManager = {
    boards,
    getActiveBoardCount: () => boards.size,
    getReferencedItemAssets: () => {
      const refs = new Set();
      for (const b of boards.values()) {
        for (const r of canvasStore.extractItemAssetFiles(b.items)) refs.add(r);
      }
      return refs;
    },
    openBoard: (id, opts) => {
      openedBoards.push({ id, opts });
      return { id };
    },
    createBoard: (opts) => {
      const id = canvasStore.generateBoardId();
      createdBoards.push({ id, opts });
      return { id };
    },
    updateBoardTitle: (id, title) => { titleUpdates.push({ id, title }); },
    destroyBoardWithoutArchive: (id) => {
      destroyedWithoutArchive.push(id);
      boards.delete(id);
      return true;
    },
    archiveAllBoards: async () => {
      let archived = 0;
      let discarded = 0;
      for (const [id, b] of Array.from(boards.entries())) {
        boards.delete(id);
        if (b.items && b.items.length > 0) {
          canvasStore.archiveBoard(id);
          archived++;
        } else {
          canvasStore.deleteCanvas(id);
          discarded++;
        }
      }
      return { archived, discarded };
    },
  };

  const overlays = new Map();
  let syncReaderCalls = 0;
  let enumTopCalls = 0;
  let topWindows = [];
  let fgHwnd = 0n;
  let winStates = new Map();
  let winInfos = new Map();
  let restoreResult = true;
  const createdOverlays = [];
  const drawModeCalls = [];
  const notices = [];
  const clipboardWrites = [];

  const win32 = {
    hkey: (h) => BigInt(h).toString(),
    same: (a, b) => BigInt(a) === BigInt(b),
    enumTopWindows: () => { enumTopCalls++; return topWindows; },
    restoreAndFocusWindow: (hwnd) => {
      if (restoreResult) {
        fgHwnd = BigInt(hwnd);
        const st = winStates.get(BigInt(hwnd).toString());
        if (st) st.minimized = false;
      }
      return restoreResult;
    },
    getForegroundWindow: () => fgHwnd,
    getWindowState: (hwnd) => winStates.get(BigInt(hwnd).toString()) || null,
    getWindowInfo: (hwnd) => winInfos.get(BigInt(hwnd).toString()) || null,
  };

  const hm = createHistoryManager({
    BrowserWindow: null, // 验证构造期零副作用（与 unit-shot-notifications 沙箱一致）
    screen: {
      getCursorScreenPoint: () => ({ x: 500, y: 400 }),
      getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }),
    },
    clipboard: { writeImage: (img) => clipboardWrites.push(img) },
    nativeImage: { createFromBuffer: (buf) => ({ isEmpty: () => !buf || !buf.length, buf }) },
    canvasStore,
    store,
    settings,
    pinManager,
    overlays,
    win32,
    historyQuery,
    drawGeom,
    boardGeom,
    historyHtmlPath: path.join(__dirname, '..', 'history', 'history.html'),
    shotsDir: () => shotsDir,
    showShotNotice: (t, b, d) => notices.push({ t, b, d }),
    onResumeVisibility: () => {},
    isGlobalHidden: () => false,
    createOverlay: (hwnd, info) => { createdOverlays.push({ hwnd, info }); },
    setDrawMode: (o, on) => { drawModeCalls.push({ o, on }); },
    tick: () => {},
    syncReader: () => { syncReaderCalls++; },
    getOwnExcludeHwnds: () => [],
    getHotkeyHints: () => ({ history: 'Ctrl+Alt+L' }),
  });

  return {
    hm, canvasStore, store, settings, settingsMap, boards, overlays,
    shotsDir, annData, writeAnn,
    setTopWindows: (w) => { topWindows = w; },
    setWinState: (h, st) => winStates.set(BigInt(h).toString(), st),
    setWinInfo: (h, inf) => winInfos.set(BigInt(h).toString(), inf),
    setRestoreResult: (v) => { restoreResult = v; },
    setFgHwnd: (h) => { fgHwnd = BigInt(h); },
    getEnumTopCalls: () => enumTopCalls,
    getSyncReaderCalls: () => syncReaderCalls,
    createdBoards, destroyedWithoutArchive, openedBoards, titleUpdates,
    createdOverlays, drawModeCalls, notices, clipboardWrites,
  };
}

(async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-history-mgr-test-'));
  try {
    await check('无窗口标注记录时 listHistory 零 Win32 枚举开销；老 annotations.json 自动补同步保留文件时间戳并清理死索引', async () => {
      const env = makeEnv(path.join(tmpRoot, 'c1'));
      const bId = env.canvasStore.generateBoardId();
      env.canvasStore.saveBoard({ id: bId, status: 'archived', canvasSize: { width: 560, height: 400 } }, [
        { id: 1, type: 'pen', color: 'red', points: [[1, 1], [10, 10]] },
      ]);
      const list0 = env.hm.listHistory();
      assert.strictEqual(list0.length, 1);
      assert.strictEqual(env.getEnumTopCalls(), 0, '无 window 记录不应调用 enumTopWindows');

      // 模拟老版本 annotations.json 存在但 index.json 尚无记录
      const oldMtime = Date.now() - 5 * 86400000;
      env.annData['chrome.exe|老文档'] = [{ id: 1, type: 'rect', color: 'red', from: [10, 10], to: [120, 80] }];
      env.writeAnn(oldMtime);

      const list1 = env.hm.listHistory();
      const winRec = list1.find((x) => x.kind === 'window');
      assert.ok(winRec);
      assert.strictEqual(winRec.appName, 'chrome');
      assert.strictEqual(winRec.windowTitle, '老文档');
      assert.ok(Math.abs(winRec.updatedAt - oldMtime) < 2500, '应沿用 annotations.json mtimeMs 而非 Date.now()');
      assert.strictEqual(env.getEnumTopCalls(), 1);

      // 外部清空 annotations.json 后反向清理死索引
      delete env.annData['chrome.exe|老文档'];
      env.writeAnn();
      const list2 = env.hm.listHistory();
      assert.strictEqual(list2.find((x) => x.kind === 'window'), undefined);
    });

    await check('彻底删除活跃白板先无归档毁窗；彻底删除活跃窗口标注先移出 overlays 再毁窗清盘且保护窗口贴片引用', async () => {
      const env = makeEnv(path.join(tmpRoot, 'c2'));
      const keepStamp = env.canvasStore.saveItemAsset(PNG_BYTES);
      const orphanStamp = env.canvasStore.saveItemAsset(PNG_BYTES);
      // 把孤立贴片 mtime 回拨 60 秒以过 15s 宽限期
      const oldSec = (Date.now() - 60000) / 1000;
      fs.utimesSync(path.join(env.canvasStore.baseDir, orphanStamp), oldSec, oldSec);

      // 活跃白板
      const bId = env.canvasStore.generateBoardId();
      const bItems = [{ id: 1, type: 'pen', color: 'red', points: [[0, 0], [50, 50]] }];
      env.canvasStore.saveBoard({ id: bId, status: 'pinned', canvasSize: { width: 560, height: 400 } }, bItems);
      env.boards.set(bId, { id: bId, items: bItems });

      // 两个窗口标注：其中一个带有 keepStamp（必须被孤立回收保护！），另一个带活跃 overlay 被删
      env.annData['notepad.exe|保留贴片窗口'] = [{ id: 1, type: 'stamp', x: 0, y: 0, w: 30, h: 30, assetFile: keepStamp }];
      env.annData['chrome.exe|待删活跃窗'] = [{ id: 2, type: 'pen', color: 'blue', points: [[0, 0], [20, 20]] }];
      env.writeAnn();
      env.hm.syncWindowAnnotations();

      let overlayDestroyed = false;
      env.overlays.set('888', {
        storeKey: 'chrome.exe|待删活跃窗',
        win: {
          isDestroyed: () => overlayDestroyed,
          destroy: () => {
            // 断言销毁窗口前 overlays 中已先移除，阻断在途 IPC
            assert.strictEqual(env.overlays.has('888'), false);
            overlayDestroyed = true;
          },
        },
      });

      const delBoardRes = env.hm.deleteCanvas(bId);
      assert.strictEqual(delBoardRes.ok, true);
      assert.deepStrictEqual(env.destroyedWithoutArchive, [bId]);
      assert.strictEqual(env.canvasStore.getCanvasMeta(bId), null);
      // 超过宽限期的 orphanStamp 已被回收，而窗口标注引用的 keepStamp 完好无损！
      assert.strictEqual(fs.existsSync(path.join(env.canvasStore.baseDir, orphanStamp)), false);
      assert.strictEqual(fs.existsSync(path.join(env.canvasStore.baseDir, keepStamp)), true);

      const winId = env.canvasStore.windowIdOf('chrome.exe|待删活跃窗');
      const delWinRes = env.hm.deleteCanvas(winId);
      assert.strictEqual(delWinRes.ok, true);
      assert.strictEqual(overlayDestroyed, true);
      assert.ok(env.getSyncReaderCalls() >= 1);
      assert.strictEqual(env.store.load('chrome.exe|待删活跃窗').length, 0);
      assert.strictEqual(env.canvasStore.getCanvasMeta(winId), null);
    });

    await check('窗口标注在线唤醒短轮询（含最小化恢复成功与 UIPI 管理员窗拦截提示）', async () => {
      const env = makeEnv(path.join(tmpRoot, 'c3'));
      const key = 'Code.exe|main.js';
      env.annData[key] = [{ id: 1, type: 'rect', color: 'red', from: [0, 0], to: [80, 40] }];
      env.writeAnn();
      env.hm.syncWindowAnnotations();
      const winId = env.canvasStore.windowIdOf(key);

      // 场景 1：最小化窗口唤醒成功 -> 还原并创建 overlay
      env.setTopWindows([{ hwnd: 500n, exe: 'Code.exe', title: 'main.js', minimized: true }]);
      env.setWinState(500n, { minimized: true, cloaked: false, rect: { x: 100, y: 100, width: 1000, height: 700 } });
      env.setWinInfo(500n, { exe: 'Code.exe', title: 'main.js', pid: 1234 });
      env.setRestoreResult(true);

      const okRes = await env.hm.openCanvas(winId);
      assert.strictEqual(okRes.ok, true);
      assert.strictEqual(env.createdOverlays.length, 1);
      assert.strictEqual(env.createdOverlays[0].hwnd, 500n);

      // 场景 2：未最小化管理员窗 UIPI 拦截（restoreAndFocusWindow 返回 false 且前台非目标窗）-> 不建幽灵浮层，返回友好引导
      env.setTopWindows([{ hwnd: 600n, exe: 'Code.exe', title: 'main.js', minimized: false }]);
      env.setWinState(600n, { minimized: false, cloaked: false, rect: { x: 100, y: 100, width: 1000, height: 700 } });
      env.setWinInfo(600n, { exe: 'Code.exe', title: 'main.js', pid: 1235 });
      env.setFgHwnd(999n);
      env.setRestoreResult(false);

      const failRes = await env.hm.openCanvas(winId);
      assert.strictEqual(failRes.ok, false);
      assert.ok(/独立白板/.test(failRes.error));
      assert.strictEqual(env.createdOverlays.length, 1, 'UIPI 失败不得误建幽灵浮层');
    });

    await check('窗口标注转为独立白板、一键收起桌面、自动淘汰保护活跃与窗口标注，以及无涂鸦贴图直出与不撞名保存', async () => {
      const env = makeEnv(path.join(tmpRoot, 'c4'));
      // 1) 窗口标注转独立白板
      const key = 'chrome.exe|参考页面';
      env.annData[key] = [{ id: 1, type: 'note', color: 'red', x: 50, y: 60, text: '关键结论', roff0: 200 }];
      env.writeAnn();
      env.hm.syncWindowAnnotations();
      const winId = env.canvasStore.windowIdOf(key);
      const convRes = env.hm.convertWindowToBoard(winId);
      assert.strictEqual(convRes.ok, true);
      assert.strictEqual(env.createdBoards.length, 1);
      assert.ok(env.createdBoards[0].opts.title.includes('白板副本'));
      assert.strictEqual('roff0' in env.createdBoards[0].opts.items[0], false);
      assert.ok(env.canvasStore.getCanvasMeta(winId), '转白板后应保留原窗口标注');

      // 2) 一键收起全部桌面画布（1 有内容归档 + 1 空板丢弃）
      const bFull = env.canvasStore.generateBoardId();
      env.canvasStore.saveBoard({ id: bFull, status: 'pinned', canvasSize: { width: 560, height: 400 } }, [
        { id: 1, type: 'pen', color: 'red', points: [[0, 0], [10, 10]] },
      ]);
      env.boards.set(bFull, { id: bFull, items: [{ id: 1, type: 'pen', color: 'red', points: [[0, 0], [10, 10]] }] });
      const bEmpty = env.canvasStore.generateBoardId();
      env.boards.set(bEmpty, { id: bEmpty, items: [] });

      const archRes = await env.hm.archiveAllDesktop();
      assert.strictEqual(archRes.ok, true);
      assert.strictEqual(archRes.archived, 1);
      assert.strictEqual(archRes.discarded, 1);
      assert.strictEqual(env.canvasStore.getCanvasMeta(bFull).status, 'archived');

      // 3) 自动淘汰规则仅清理过期已归档，不删窗口标注与 pinned
      const oldBoard = env.canvasStore.generateBoardId();
      env.canvasStore.saveBoard({ id: oldBoard, status: 'archived', canvasSize: { width: 560, height: 400 } }, [
        { id: 1, type: 'pen', color: 'red', points: [[0, 0], [10, 10]] },
      ]);
      const idxPath = path.join(env.canvasStore.baseDir, 'index.json');
      const idxRaw = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
      idxRaw.canvases[oldBoard].updatedAt = Date.now() - 45 * 86400000;
      fs.writeFileSync(idxPath, JSON.stringify(idxRaw, null, 2));
      // 用新 store 重读验证
      const env2Store = createCanvasStore({ baseDir: env.canvasStore.baseDir });
      assert.ok(env2Store.getCanvasMeta(oldBoard).updatedAt < Date.now() - 40 * 86400000);

      // 通过重设 index 模拟旧时间戳直接调用 setRetention({ applyNow: true })
      const bOldMeta = env.canvasStore.getCanvasMeta(oldBoard);
      // 由于 canvasStore 内存缓存，改走 saveBoardMeta 无法回拨时间，直接用新 manager 测冷启动淘汰
      const hmCold = createHistoryManager({
        canvasStore: env2Store,
        store: env.store,
        settings: env.settings,
        pinManager: env.pinManager,
        overlays: env.overlays,
        win32: env.win32,
        historyQuery,
        drawGeom,
        boardGeom,
      });
      const retRes = hmCold.setRetention({ enabled: true, maxDays: 30, maxCount: 200 }, { applyNow: true });
      assert.strictEqual(retRes.ok, true);
      assert.strictEqual(retRes.prunedCount, 1);
      assert.strictEqual(env2Store.getCanvasMeta(oldBoard), null);
      assert.ok(env2Store.getCanvasMeta(bFull), '近期归档保留');
      assert.ok(env2Store.getCanvasMeta(winId), '窗口标注永不自动淘汰');

      // 4) 无涂鸦纯图片贴图直出原图 + 同秒不撞名保存
      const imgId = env.canvasStore.generateImageId();
      const assetRel = env.canvasStore.saveImageAsset(imgId, PNG_BYTES);
      env.canvasStore.saveImagePin({ id: imgId, status: 'archived', assetFile: assetRel, imageSize: { width: 1, height: 1 }, canvasSize: { width: 100, height: 100 } }, []);
      const exp1 = env.hm.exportDirect(imgId, 'save');
      const exp2 = env.hm.exportDirect(imgId, 'save');
      assert.strictEqual(exp1.ok, true);
      assert.strictEqual(exp2.ok, true);
      assert.notStrictEqual(exp1.file, exp2.file, '同秒连续保存不应覆盖前一个文件');
      assert.strictEqual(fs.existsSync(exp1.file), true);
      assert.strictEqual(fs.existsSync(exp2.file), true);
      assert.strictEqual(env.notices.length, 2);
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
  process.exit(fails === 0 ? 0 : 1);
})();
