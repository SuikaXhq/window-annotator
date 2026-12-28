// 子项目 C（历史画布库）完整 Electron E2E 测试（全路径隔离至临时目录，零污染仓库 data/）。
// 用法：$env:E2E_OUT=$env:TEMP; .\node_modules\.bin\electron.cmd test\e2e-history.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

// 在 require('../main') 之前注入全套测试隔离环境变量
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-e2e-history-'));
const CANVAS_DIR = path.join(TMP_ROOT, 'canvases');
const ANN_FILE = path.join(TMP_ROOT, 'annotations.json');
const SETTINGS_FILE = path.join(TMP_ROOT, 'settings.json');
const SHOTS_DIR = path.join(TMP_ROOT, 'shots');

process.env.WA_TEST = '1';
process.env.WA_CANVAS_DIR = CANVAS_DIR;
process.env.WA_ANNOTATIONS_FILE = ANN_FILE;
process.env.WA_SETTINGS_FILE = SETTINGS_FILE;

// 预写隔离 settings，指定独立截图保存目录并禁用默认启动自动清理以便精确测试手动保存触发
fs.writeFileSync(SETTINGS_FILE, JSON.stringify({
  shotsDir: SHOTS_DIR,
  historyRetention: { enabled: false, maxDays: 30, maxCount: 200 },
}, null, 2), 'utf8');

// 在 require('../main') 之前预置 1 条 45 天前的过期已归档白板（冷启动读入内存索引）
const { createCanvasStore } = require('../src/canvas-store');
const preStore = createCanvasStore({ baseDir: CANVAS_DIR });
const boardExpired = preStore.generateBoardId();
preStore.saveBoard({
  id: boardExpired,
  title: '45天前过期草稿',
  status: 'archived',
  canvasSize: { width: 560, height: 400 },
}, [{ id: 1, type: 'pen', color: 'red', points: [[10, 10], [60, 50]] }]);
{
  const idxPath = path.join(CANVAS_DIR, 'index.json');
  const rawIdx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  rawIdx.canvases[boardExpired].updatedAt = Date.now() - 45 * 86400000;
  fs.writeFileSync(idxPath, JSON.stringify(rawIdx, null, 2), 'utf8');
}

const { app, BrowserWindow, clipboard, nativeImage } = require('electron');

const RESULT = path.join(process.env.E2E_OUT || __dirname, 'history-result.txt');
try { fs.writeFileSync(RESULT, 'e2e-history start\n'); } catch {}
const logf = (s) => { try { fs.appendFileSync(RESULT, s + '\n'); } catch {} console.log(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { logf('TIMEOUT'); cleanupTmp(); app.exit(2); }, 45000);

function cleanupTmp() {
  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch {}
}

// 生成指定宽高的纯色测试 PNG Buffer
function makeSolidPng(width, height, r, g, b) {
  const buf = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    // BGRA 顺序（Electron nativeImage.createFromBitmap 在 Windows 为 BGRA）
    buf[i * 4] = b;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = r;
    buf[i * 4 + 3] = 255;
  }
  return nativeImage.createFromBitmap(buf, { width, height }).toPNG();
}

const main = require('../main');

app.whenReady().then(async () => {
  await sleep(400);
  let fails = 0;
  const check = (name, ok, detail = '') => {
    logf((ok ? 'PASS' : 'FAIL') + ' - ' + name + (detail ? ' ' + detail : ''));
    if (!ok) fails++;
  };

  const { canvasStore, pinManager, historyManager } = main;

  // ---------- 1. 预置丰富历史数据 ----------
  // 1.1 已归档白板 A（含全类型矢量对象 + 放大元素 + stamp 贴片 + 便签）
  const stampPng = makeSolidPng(48, 32, 46, 160, 90);
  const stampRelA = canvasStore.saveItemAsset(stampPng);
  const orphanRel = canvasStore.saveItemAsset(makeSolidPng(24, 24, 200, 50, 50));
  const pastSec = (Date.now() - 60000) / 1000;
  fs.utimesSync(path.join(CANVAS_DIR, orphanRel), pastSec, pastSec);

  const boardA = canvasStore.generateBoardId();
  canvasStore.saveBoard({
    id: boardA,
    title: '架构复盘白板',
    titleCustomized: true,
    status: 'archived',
    canvasSize: { width: 560, height: 400 },
    windowBounds: { x: 120, y: 120, width: 560, height: 400 },
  }, [
    { id: 1, type: 'stamp', x: 30, y: 30, w: 60, h: 40, natW: 48, natH: 32, assetFile: stampRelA },
    { id: 2, type: 'rect', style: 'clean', color: 'blue', width: 3, from: [120, 40], to: [260, 140], scale: 1.2 },
    { id: 3, type: 'arrow', style: 'clean', color: 'red', width: 4, from: [100, 200], to: [320, 240] },
    { id: 4, type: 'step', color: 'green', x: 380, y: 90, radius: 14, number: 1 },
    { id: 5, type: 'note', style: 'clean', color: 'neutral', x: 140, y: 270, text: '架构复盘要点 同步校验', size: 19, rot: 0 },
  ]);

  // 1.2 已归档待手删白板 B（用于测页内二次确认彻底删除）
  const boardOld = canvasStore.generateBoardId();
  canvasStore.saveBoard({
    id: boardOld,
    title: '待手删旧草稿',
    status: 'archived',
    canvasSize: { width: 560, height: 400 },
  }, [{ id: 1, type: 'pen', color: 'red', points: [[10, 10], [80, 60]] }]);

  // 1.3 纯底图图片贴图 C（0 涂鸦，160x100 红色 PNG）
  const imgPure = canvasStore.generateImageId();
  const imgPurePng = makeSolidPng(160, 100, 220, 60, 60);
  const imgPureRel = canvasStore.saveImageAsset(imgPure, imgPurePng);
  canvasStore.saveImagePin({
    id: imgPure,
    title: '纯底图贴图',
    status: 'archived',
    assetFile: imgPureRel,
    imageSize: { width: 160, height: 100 },
    canvasSize: { width: 160, height: 100 },
  }, []);

  // 1.4 带涂鸦图片贴图 D（200x120 蓝色 PNG + 1 条箭头）
  const imgDraw = canvasStore.generateImageId();
  const imgDrawPng = makeSolidPng(200, 120, 40, 110, 210);
  const imgDrawRel = canvasStore.saveImageAsset(imgDraw, imgDrawPng);
  canvasStore.saveImagePin({
    id: imgDraw,
    title: '带批注贴图',
    status: 'archived',
    assetFile: imgDrawRel,
    imageSize: { width: 200, height: 120 },
    canvasSize: { width: 200, height: 120 },
  }, [{ id: 1, type: 'arrow', style: 'clean', color: 'amber', width: 4, from: [20, 20], to: [160, 90] }]);

  // 1.5 老窗口标注 E（仅存 annotations.json，带历史 mtimeMs）与纯白笔迹窗口标注 F
  const oldWinMtime = Date.now() - 3 * 86400000;
  fs.writeFileSync(ANN_FILE, JSON.stringify({
    'chrome.exe|产品设计评审': [
      { id: 1, type: 'rect', style: 'clean', color: 'red', width: 3, from: [80, 60], to: [280, 180], roff0: 150 },
      { id: 2, type: 'note', style: 'clean', color: 'blue', x: 90, y: 200, text: '核对登录协议', size: 18, roff0: 150 },
    ],
    'notepad.exe|纯白涂鸦备忘': [
      { id: 1, type: 'pen', style: 'clean', color: 'white', width: 4, points: [[30, 30], [180, 90]] },
      { id: 2, type: 'note', style: 'clean', color: 'white', x: 40, y: 110, text: '暗底可见白字', size: 18 },
    ],
  }, null, 2), 'utf8');
  fs.utimesSync(ANN_FILE, oldWinMtime / 1000, oldWinMtime / 1000);
  require('../src/store').reload();

  // 1.6 打开 1 个真实桌面活跃白板 G（带 1 条笔迹）
  const liveBoard = pinManager.createBoard({
    title: '桌面活跃白板',
    items: [{ id: 1, type: 'pen', color: 'red', points: [[20, 20], [120, 90]] }],
    initialMode: 'view',
    inactive: true,
  });
  await sleep(350);

  // ---------- 2. 打开真实历史画布库窗口 ----------
  const hWin = historyManager.openWindow();
  check('historyManager.openWindow 成功创建历史画布库窗口', !!hWin && !hWin.isDestroyed());
  const js = (code) => hWin.webContents.executeJavaScript(code);

  // 等待页面加载、列表渲染与按需缩略图补生成完成（含预置 45 天前过期草稿共 8 张）
  let cardsLoaded = 0;
  for (let i = 0; i < 35; i++) {
    await sleep(150);
    cardsLoaded = await js('document.querySelectorAll(".card").length').catch(() => 0);
    const pendingPh = await js('document.querySelectorAll(".card-placeholder").length').catch(() => 1);
    if (cardsLoaded === 8 && pendingPh === 0) break;
  }
  check('历史库渲染全部 8 张卡片（含老 annotations.json 自动同步与 45 天前归档）', cardsLoaded === 8, `cards=${cardsLoaded}`);

  // 校验老窗口标注 E 与纯白笔迹窗口标注 F 均已自动补生成缩略图并落盘，且 E 的 updatedAt 未被篡改
  const winIdE = canvasStore.windowIdOf('chrome.exe|产品设计评审');
  const winIdF = canvasStore.windowIdOf('notepad.exe|纯白涂鸦备忘');
  await sleep(250);
  const metaE = canvasStore.getCanvasMeta(winIdE);
  const thumbPathE = canvasStore.getThumbPath(winIdE);
  const thumbPathF = canvasStore.getThumbPath(winIdF);
  check('老窗口标注自动补生成缩略图落盘且保留历史 updatedAt',
    !!metaE && !!thumbPathE && fs.existsSync(thumbPathE) && Math.abs(metaE.updatedAt - oldWinMtime) < 3000,
    `updatedAtDiff=${metaE ? Math.abs(metaE.updatedAt - oldWinMtime) : 'null'}`);

  let darkBgOk = false;
  if (thumbPathF && fs.existsSync(thumbPathF)) {
    const imgF = nativeImage.createFromPath(thumbPathF);
    const szF = imgF.getSize();
    const bmp = imgF.toBitmap();
    // 采样左上角 (2,2) 背景像素，确认自动切换为深炭底 #1f2024 (R≈31, G≈32, B≈36)
    const idx = (2 * szF.width + 2) * 4;
    const b = bmp[idx], g = bmp[idx + 1], r = bmp[idx + 2];
    darkBgOk = r < 60 && g < 60 && b < 60;
  }
  check('纯白笔迹窗口标注缩略图自动切深炭底清晰可见', darkBgOk);

  // ---------- 3. 验证类型筛选、状态筛选与搜索高亮 ----------
  await js('document.querySelector(\'[data-kind="window"]\').click(); true;');
  await sleep(60);
  const winCards = await js('document.querySelectorAll(".card").length');
  check('按类型筛选「窗口标注」准确显示 2 条', winCards === 2, `winCards=${winCards}`);

  await js('document.querySelector(\'[data-kind="all"]\').click(); document.querySelector(\'[data-status="archived"]\').click(); true;');
  await sleep(60);
  const archCards = await js('document.querySelectorAll(".card").length');
  check('按状态筛选「已归档」准确显示 5 条（不含活跃白板与窗口标注）', archCards === 5, `archCards=${archCards}`);

  await js('document.querySelector(\'[data-status="all"]\').click(); true;');
  await js(`(function(){
    const inp = document.getElementById('search-input');
    inp.value = 'chrome 核对';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await sleep(220);
  const searchRes = await js('({ count: document.querySelectorAll(".card").length, marks: document.querySelectorAll("mark").length })');
  check('多关键字跨字段搜索精准命中并渲染安全 <mark> 高亮', searchRes.count === 1 && searchRes.marks >= 1, JSON.stringify(searchRes));

  await js('document.getElementById("search-clear").click(); true;');
  await sleep(80);

  // ---------- 4. 验证原地重命名活跃白板且二次保存不覆盖 ----------
  await js(`document.querySelector('.card[data-id="${liveBoard.id}"] .act-rename').click(); true;`);
  await sleep(80);
  await js(`(function(){
    const inp = document.querySelector('.card[data-id="${liveBoard.id}"] .rename-input');
    inp.value = '自定义重点白板';
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  })()`);
  await sleep(220);
  // 模拟活跃白板继续画一笔触发 saveItems
  pinManager.saveItems(liveBoard, [
    { id: 1, type: 'pen', color: 'red', points: [[20, 20], [120, 90]] },
    { id: 2, type: 'rect', style: 'clean', color: 'blue', from: [50, 50], to: [140, 120] },
  ]);
  const liveMeta = canvasStore.getCanvasMeta(liveBoard.id);
  check('原地重命名持久化且活跃白板二次涂鸦保存不覆盖新标题',
    liveMeta && liveMeta.title === '自定义重点白板' && liveMeta.titleCustomized === true,
    liveMeta ? liveMeta.title : 'null');

  // ---------- 5. 验证零弹窗离屏复制与不撞名保存 PNG ----------
  // 5.1 纯底图贴图 C 原图直出复制 + 连续保存两次
  clipboard.clear();
  await js(`document.querySelector('.card[data-id="${imgPure}"] .act-copy').click(); true;`);
  await sleep(250);
  const clipPureSz = clipboard.readImage().getSize();
  check('无涂鸦纯图片贴图原图直出复制到剪贴板保持 160x100 无损', clipPureSz.width === 160 && clipPureSz.height === 100, JSON.stringify(clipPureSz));

  await js(`document.querySelector('.card[data-id="${imgPure}"] .act-save').click(); true;`);
  await sleep(120);
  await js(`document.querySelector('.card[data-id="${imgPure}"] .act-save').click(); true;`);
  await sleep(250);
  const pinFiles = fs.existsSync(SHOTS_DIR) ? fs.readdirSync(SHOTS_DIR).filter((f) => f.startsWith('PIN_')) : [];
  check('纯图片贴图连续同秒保存自动去重不覆盖（生成 2 个 PIN_ 文件）', pinFiles.length === 2, JSON.stringify(pinFiles));

  // 5.2 已归档白板 A 离屏合成复制 + 保存
  clipboard.clear();
  await js(`document.querySelector('.card[data-id="${boardA}"] .act-copy').click(); true;`);
  await sleep(500);
  const clipBoardASz = clipboard.readImage().getSize();
  check('已归档白板零弹窗离屏高清合成复制到剪贴板成功', clipBoardASz.width >= 560 && clipBoardASz.height >= 400, JSON.stringify(clipBoardASz));

  await js(`document.querySelector('.card[data-id="${winIdE}"] .act-save').click(); true;`);
  await sleep(500);
  const winFiles = fs.existsSync(SHOTS_DIR) ? fs.readdirSync(SHOTS_DIR).filter((f) => f.startsWith('WIN_')) : [];
  check('窗口标注零弹窗离屏高清导出保存 WIN_ PNG 成功', winFiles.length === 1, JSON.stringify(winFiles));

  // ---------- 6. 窗口标注转为独立白板 ----------
  const boardsBeforeConvert = pinManager.getActiveBoardCount();
  await js(`document.querySelector('.card[data-id="${winIdE}"] .act-primary').click(); true;`);
  await sleep(350);
  const boardsAfterConvert = pinManager.getActiveBoardCount();
  check('离线窗口标注一键转为独立白板打开且保留原窗口标注',
    boardsAfterConvert === boardsBeforeConvert + 1 && !!canvasStore.getCanvasMeta(winIdE),
    `before=${boardsBeforeConvert}, after=${boardsAfterConvert}`);

  // ---------- 7. 全局隐藏态下双击已归档白板 A 自动恢复可见并钉回桌面 ----------
  main.toggleVisibility(); // 置为隐藏
  await sleep(100);
  await js(`document.querySelector('.card[data-id="${boardA}"] .card-preview').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); true;`);
  await sleep(400);
  const boardAOpen = pinManager.boards.has(boardA);
  const hiddenAfterOpen = main.trayMenuState().hidden;
  check('全局隐藏态下双击已归档白板自动解除隐藏并原位钉回桌面', boardAOpen && !hiddenAfterOpen, `open=${boardAOpen}, hidden=${hiddenAfterOpen}`);

  // ---------- 8. 一键收起全部桌面画布释放内存 ----------
  await sleep(250);
  const countBeforeArchiveAll = pinManager.getActiveBoardCount();
  await js('document.getElementById("btn-archive-all").click(); true;');
  await sleep(600);
  const countAfterArchiveAll = pinManager.getActiveBoardCount();
  check('一键收起全部桌面画布将活跃窗口全部归档销毁（活跃数归零）',
    countBeforeArchiveAll >= 3 && countAfterArchiveAll === 0,
    `before=${countBeforeArchiveAll}, after=${countAfterArchiveAll}`);

  // ---------- 9. 页内非阻塞二次确认彻底删除单条并回收孤立贴片 ----------
  await js(`document.querySelector('.card[data-id="${boardOld}"] .act-del').click(); true;`);
  await sleep(80);
  const confirmShown = await js('!document.getElementById("confirm-backdrop").hidden');
  await js('document.getElementById("confirm-ok").click(); true;');
  await sleep(300);
  check('彻底删除通过页内非阻塞确认弹窗执行，同步删盘并回收超宽限孤立贴片',
    confirmShown && canvasStore.getCanvasMeta(boardOld) === null && !fs.existsSync(path.join(CANVAS_DIR, orphanRel)),
    `confirm=${confirmShown}`);

  // ---------- 10. 自动清理规则面板实时预览与保存立即淘汰 45 天前归档 ----------
  await js('document.getElementById("btn-retention").click(); true;');
  await sleep(80);
  const previewText = await js(`(function(){
    document.getElementById('ret-enabled').checked = true;
    document.getElementById('ret-enabled').dispatchEvent(new Event('change'));
    document.getElementById('ret-days').value = '30';
    document.getElementById('ret-days').dispatchEvent(new Event('change'));
    return { cls: document.getElementById('ret-preview').className, text: document.getElementById('ret-preview').textContent };
  })()`);
  check('清理规则面板实时预警预计清理 1 条过期已归档画布',
    previewText.cls.includes('warn') && previewText.text.includes('1 条'),
    JSON.stringify(previewText));

  await js('document.getElementById("btn-ret-save").click(); true;');
  await sleep(300);
  const savedRet = historyManager.getRetention();
  check('清理规则保存并应用后精准删除 45 天前归档，保留近期归档与窗口标注',
    savedRet.enabled === true && savedRet.maxDays === 30
      && canvasStore.getCanvasMeta(boardExpired) === null
      && !!canvasStore.getCanvasMeta(boardA)
      && !!canvasStore.getCanvasMeta(winIdE),
    JSON.stringify(savedRet));

  // 清空全部已归档：清空全部已归档白板与贴图，但完整保留窗口标注 E / F
  await js('document.getElementById("btn-retention").click(); true;');
  await sleep(80);
  await js('document.getElementById("btn-clear-archived").click(); true;');
  await sleep(80);
  await js('document.getElementById("confirm-ok").click(); true;');
  await sleep(350);
  const remList = canvasStore.listCanvases();
  check('清空全部已归档彻底移除所有已归档白板/贴图，完整保护窗口标注',
    remList.every((r) => r.kind === 'window') && remList.length === 2,
    `remaining=${JSON.stringify(remList.map((r) => r.kind))}`);

  // 确认托盘状态字段暴露正确（含 historyKey 与 activeBoardCount）
  const tmState = main.trayMenuState();
  check('trayMenuState 暴露 historyKey 与 activeBoardCount',
    typeof tmState.historyKey === 'string' && tmState.activeBoardCount === 0,
    JSON.stringify({ historyKey: tmState.historyKey, activeBoardCount: tmState.activeBoardCount }));

  logf(fails === 0 ? 'ALL PASS' : fails + ' FAILED');
  BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.destroy(); });
  cleanupTmp();
  app.exit(fails === 0 ? 0 : 1);
}).catch((err) => {
  logf('ERR ' + ((err && err.stack) || err));
  BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.destroy(); });
  cleanupTmp();
  app.exit(3);
});
