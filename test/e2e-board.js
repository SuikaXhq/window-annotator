// 独立纯白悬浮白板全链路 E2E 测试（真实 Electron 窗口、真实离屏导出、剪贴板与分片磁盘持久化）。
// 用法：electron test/e2e-board.js
'use strict';
process.env.WA_TEST = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-e2e-board-'));
const canvasDir = path.join(tmpRoot, 'canvases');
const shotsOut = path.join(tmpRoot, 'shots');
fs.mkdirSync(shotsOut, { recursive: true });
process.env.WA_CANVAS_DIR = canvasDir;

const { app, BrowserWindow, clipboard, screen, nativeImage } = require('electron');
const settings = require('../src/settings');
const win32 = require('../src/win32');

// 拦截 shotsDir 指向临时目录，避免污染用户图片目录与原 settings.json
const origGet = settings.get.bind(settings);
settings.get = (k, dflt) => (k === 'shotsDir' ? shotsOut : origGet(k, dflt));

const main = require('../main');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RESULT = path.join(process.env.E2E_OUT || __dirname, 'board-result.txt');
try { fs.writeFileSync(RESULT, 'e2e-board start\n'); } catch {}
const logf = (s) => { try { fs.appendFileSync(RESULT, s + '\n'); } catch {} console.log(s); };
process.on('uncaughtException', (err) => {
  logf('UNCAUGHT: ' + ((err && err.stack) || err));
  cleanupTmp();
  app.exit(4);
});
process.on('unhandledRejection', (err) => {
  logf('UNHANDLED: ' + ((err && err.stack) || err));
});

setTimeout(() => { logf('TIMEOUT'); app.exit(2); }, 45000);

function cleanupTmp() {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
}

async function waitBoardReady(b) {
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(50);
  await sleep(180);
}

app.whenReady().then(async () => {
  let fails = 0;
  const check = (name, ok, detail = '') => {
    logf((ok ? 'PASS' : 'FAIL') + ' - ' + name + (detail ? ' ' + detail : ''));
    if (!ok) fails++;
  };

  try {
    // 1) 新建纯白悬浮白板：自动进入涂鸦态、纯白底、显示关闭按钮、SVG overflow:visible
    const b1 = main.pinManager.createBoard();
    await waitBoardReady(b1);
    const wc = b1.win.webContents;
    const js = (code) => wc.executeJavaScript(code);

    const initInfo = await js(`(() => ({
      surface: document.body.dataset.surface,
      mode,
      bg: getComputedStyle(document.getElementById('board-surface')).backgroundColor,
      surfaceOverflow: getComputedStyle(document.getElementById('board-surface')).overflow,
      svgOverflow: getComputedStyle(document.getElementById('canvas')).overflow,
      closeVisible: getComputedStyle(document.getElementById('board-close')).display !== 'none',
      appNameHidden: getComputedStyle(document.getElementById('app-name')).display === 'none',
    }))()`);
    check('白板新建自动进入涂鸦态且纯白背景', initInfo.surface === 'board' && initInfo.mode === 'draw' && initInfo.bg === 'rgb(255, 255, 255)', JSON.stringify(initInfo));
    check('白板裁剪规则：外层 hidden，SVG visible 防止缩纸预览裁切', initInfo.surfaceOverflow === 'hidden' && initInfo.svgOverflow === 'visible');
    check('白板显示关闭按钮且隐藏窗口程序名', initInfo.closeVisible && initInfo.appNameHidden);
    check('默认纸面尺寸为 560x400', b1.canvasSize.width === 560 && b1.canvasSize.height === 400);

    // 2) 绘制多种对象（画笔、箭头、方框、荧光笔、便签）并校验无感分片落盘
    await js(`(() => {
      addItem({ id: 1, type: 'pen', color: 'red', points: [[40, 60], [180, 120]] });
      addItem({ id: 2, type: 'arrow', color: 'blue', from: [80, 180], to: [240, 200], seed: 101 });
      addItem({ id: 3, type: 'rect', color: 'green', from: [260, 80], to: [380, 160], seed: 202 });
      addItem({ id: 4, type: 'hl', color: 'amber', from: [60, 260], to: [320, 260], seed: 303 });
      addItem({ id: 5, type: 'note', color: 'neutral', x: 100, y: 300, text: '测试白板草稿', size: 19, rot: 0 });
    })()`);
    await sleep(500); // 等 350ms 防抖落盘

    const meta1 = main.canvasStore.getCanvasMeta(b1.id);
    const savedItems1 = main.canvasStore.loadBoardItems(b1.id);
    check('白板涂鸦自动分片落盘并提取便签摘要', !!meta1 && meta1.kind === 'board' && meta1.status === 'pinned' && meta1.itemCount === 5 && meta1.textPreview.includes('测试白板草稿') && savedItems1.length === 5);

    // 3) 切回查看态自动生成预览缩略图 PNG
    main.pinManager.setMode(b1, 'view');
    await sleep(500);
    const thumbPath = main.canvasStore.getThumbPath(b1.id);
    const thumbBuf = thumbPath && fs.existsSync(thumbPath) ? fs.readFileSync(thumbPath) : null;
    check('切回查看态自动生成有效 PNG 缩略图', !!thumbBuf && thumbBuf.length > 100 && thumbBuf[0] === 0x89 && thumbBuf[1] === 0x50);

    // 4) 拖右边扩纸：纸面加宽 100px，涂鸦逻辑坐标不变
    const origGetCursor = screen.getCursorScreenPoint.bind(screen);
    let fakeCursor = { x: b1.bounds.x + b1.bounds.width, y: b1.bounds.y + 100 };
    screen.getCursorScreenPoint = () => fakeCursor;
    main.pinManager.startDrag(b1, { kind: 'resize', edge: 'e' });
    fakeCursor = { x: fakeCursor.x + 100, y: fakeCursor.y };
    main.pinManager.moveDrag(b1);
    main.pinManager.endDrag(b1);
    await sleep(200);
    const penAfterRight = await js('items.find(i => i.id === 1).points[0][0]');
    check('拖右边扩纸 100px 后逻辑纸面变为 660 且原涂鸦坐标不变', b1.canvasSize.width === 660 && penAfterRight === 40, `w=${b1.canvasSize.width}, penX=${penAfterRight}`);

    // 5) 拖左边扩纸 60px：纸面加宽至 720 且原有笔迹坐标整体 +60
    fakeCursor = { x: b1.bounds.x, y: b1.bounds.y + 100 };
    main.pinManager.startDrag(b1, { kind: 'resize', edge: 'w' });
    fakeCursor = { x: fakeCursor.x - 60, y: fakeCursor.y };
    main.pinManager.moveDrag(b1);
    main.pinManager.endDrag(b1);
    await sleep(250);
    screen.getCursorScreenPoint = origGetCursor;
    const penAfterLeft = await js('items.find(i => i.id === 1).points[0][0]');
    const noteAfterLeft = await js('items.find(i => i.id === 5).x');
    check('拖左边扩纸 60px 后逻辑纸面变为 720 且所有涂鸦坐标平移 +60', b1.canvasSize.width === 720 && penAfterLeft === 100 && noteAfterLeft === 160, `w=${b1.canvasSize.width}, penX=${penAfterLeft}, noteX=${noteAfterLeft}`);

    // 6) 查看态滚轮等比放大与缩小：校验真实 OS 窗口尺寸（win.getBounds）与渲染视口（innerWidth）确实同步变大与变小
    const beforeZoomBounds = b1.win.getBounds();
    main.pinManager.wheelZoom(b1, { factor: 1.08 });
    main.pinManager.wheelZoom(b1, { factor: 1.08 });
    await sleep(160);
    const grownOs = b1.win.getBounds();
    const zoomedState = await js('({ iw: innerWidth, ih: innerHeight, tf: document.getElementById("board-stage").style.transform })');
    check('查看态连续等比放大：左上角零位移且真实窗口与视口同帧严丝合缝',
      grownOs.x === beforeZoomBounds.x && grownOs.y === beforeZoomBounds.y && grownOs.width === b1.bounds.width && grownOs.width > beforeZoomBounds.width && zoomedState.iw === grownOs.width && zoomedState.tf.startsWith('scale('),
      JSON.stringify({ before: beforeZoomBounds, grownOs, zoomedState }));

    // 连续等比缩小回归：确认 Electron resizable:false 下 setSize 不会被 minSize 锁死，真实窗口与视口确实缩小
    main.pinManager.wheelZoom(b1, { factor: 1 / 1.08 });
    main.pinManager.wheelZoom(b1, { factor: 1 / 1.08 });
    main.pinManager.wheelZoom(b1, { factor: 1 / 1.08 });
    await sleep(160);
    const shrunkOs = b1.win.getBounds();
    const shrunkInner = await js('({ iw: innerWidth, ih: innerHeight })');
    check('查看态连续等比缩小：真实 OS 窗口与视口确实缩小（不被 minSize 锁死）',
      shrunkOs.width === b1.bounds.width && shrunkOs.width < beforeZoomBounds.width && shrunkInner.iw === shrunkOs.width,
      JSON.stringify({ before: beforeZoomBounds.width, grown: grownOs.width, shrunkOs, shrunkInner }));

    // 再缩放到 0.5x：真实窗口缩小、canvasSize 保持 720x400 不变；高清离屏导出不受缩小变糊
    main.pinManager.wheelZoom(b1, { reset: true });
    main.pinManager.wheelZoom(b1, { delta: -0.5 });
    await sleep(200);
    const halfOs = b1.win.getBounds();
    check('查看态缩放 0.5x：真实窗口宽度减半为 360，逻辑纸面保持 720x400',
      Math.abs(b1.zoom - 0.5) < 0.01 && halfOs.width === 360 && b1.bounds.width === 360 && b1.canvasSize.width === 720,
      JSON.stringify({ halfOs, zoom: b1.zoom }));

    // 7) 缩小态下触发离屏高清导出（copy-and-save），验证剪贴板非空且 PNG 为高清（>= 720*2 或 720*dpr）
    clipboard.clear();
    wc.send('board-request-export', { mode: 'copy-and-save' });
    await sleep(700);
    const clipImg = clipboard.readImage();
    const savedPngs = fs.readdirSync(shotsOut).filter((f) => f.startsWith('WB_') && f.endsWith('.png'));
    const exportedImg = savedPngs.length ? nativeImage.createFromPath(path.join(shotsOut, savedPngs[0])) : null;
    check('缩小态离屏高清导出写入剪贴板且分辨率不受 0.5x 窗口缩放变糊', !clipImg.isEmpty() && clipImg.getSize().width >= 720, JSON.stringify(clipImg.getSize()));
    check('离屏导出保存 WB_*.png 文件且尺寸高清', !!exportedImg && !exportedImg.isEmpty() && exportedImg.getSize().width >= 720);

    // 7b) 验证右键菜单分隔分组与 Ctrl+C / Ctrl+S 快捷键
    const { Menu } = require('electron');
    const origBuildMenu = Menu.buildFromTemplate.bind(Menu);
    let capturedTpl = null;
    Menu.buildFromTemplate = (tpl) => {
      capturedTpl = tpl;
      return { popup() {} };
    };
    main.pinManager.showContextMenu(b1);
    Menu.buildFromTemplate = origBuildMenu;
    const menuSummary = (capturedTpl || []).map((it) => (it.type === 'separator' ? '---' : `${it.label}${it.accelerator ? `(${it.accelerator})` : ''}`));
    const copyIdx = capturedTpl ? capturedTpl.findIndex((it) => it.label === '复制图片到剪贴板') : -1;
    const saveIdx = capturedTpl ? capturedTpl.findIndex((it) => it.label === '保存图片到文件夹') : -1;
    check('画布右键菜单将复制/保存独立分组并标注 Ctrl+C / Ctrl+S',
      copyIdx > 0 && saveIdx === copyIdx + 1
      && capturedTpl[copyIdx - 1].type === 'separator'
      && capturedTpl[saveIdx + 1].type === 'separator'
      && capturedTpl[copyIdx].accelerator === 'Ctrl+C'
      && capturedTpl[saveIdx].accelerator === 'Ctrl+S',
      JSON.stringify(menuSummary));

    // 查看态按 Ctrl+C 直接复制高清图片到剪贴板；按 Ctrl+S 直接保存 PNG 文件（避开与上一步同秒撞名）
    clipboard.clear();
    await sleep(1100);
    const beforeSaveCount = fs.readdirSync(shotsOut).filter((f) => f.startsWith('WB_') && f.endsWith('.png')).length;
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true })); true;`);
    await sleep(600);
    const shortcutClip = clipboard.readImage();
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })); true;`);
    await sleep(600);
    const afterSaveCount = fs.readdirSync(shotsOut).filter((f) => f.startsWith('WB_') && f.endsWith('.png')).length;
    check('查看态 Ctrl+C 复制高清图片且 Ctrl+S 保存新 WB_*.png 文件',
      !shortcutClip.isEmpty() && shortcutClip.getSize().width >= 720 && afterSaveCount === beforeSaveCount + 1,
      JSON.stringify({ clip: shortcutClip.getSize(), beforeSaveCount, afterSaveCount }));

    // 文本编辑态按 Ctrl+C / Ctrl+S 不应误触发整板图片导出
    main.pinManager.setMode(b1, 'draw');
    await sleep(120);
    clipboard.clear();
    await js(`(() => {
      const it = { id: 98, type: 'note', color: 'red', x: 30, y: 30, text: '编辑守卫', rot: 0, size: 19 };
      addItem(it);
      const div = document.querySelector('.note[data-id="98"]');
      editNote(div, it);
      div.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    })()`);
    await sleep(400);
    const editGuardSaveCount = fs.readdirSync(shotsOut).filter((f) => f.startsWith('WB_') && f.endsWith('.png')).length;
    check('文本编辑态按 Ctrl+C / Ctrl+S 不误触发整板导出',
      clipboard.readImage().isEmpty() && editGuardSaveCount === afterSaveCount,
      JSON.stringify({ clipEmpty: clipboard.readImage().isEmpty(), editGuardSaveCount, afterSaveCount }));
    // 删除守卫临时便签并退出涂鸦态，保持后续测试状态一致
    await js(`(() => { commitEditingNotes(); deleteItem(98); })()`);
    main.pinManager.setMode(b1, 'view');
    await sleep(120);

    // 还原 100% 缩放 & 透明度调节
    main.pinManager.wheelZoom(b1, { reset: true });
    main.pinManager.wheelOpacity(b1, { delta: -0.2 });
    await sleep(100);
    check('还原 100% 缩放与透明度调节生效', b1.zoom === 1 && Math.abs(b1.opacity - 0.8) < 0.01);

    // 8) 鼠标穿透与托盘一键解除
    main.pinManager.setClickThrough(b1, true);
    check('开启穿透后托盘统计为 1', main.trayMenuState().clickThroughCount === 1);
    main.pinManager.clearAllClickThrough();
    check('一键解除穿透后统计归 0', main.trayMenuState().clickThroughCount === 0 && b1.clickThrough === false);

    // 9) 全局隐藏/恢复联动
    main.toggleVisibility();
    await sleep(100);
    check('全局隐藏同时隐藏白板', b1.win.isVisible() === false);
    main.toggleVisibility();
    await sleep(120);
    check('全局恢复同时恢复白板', b1.win.isVisible() === true);

    // 10) toggleAnnotate() 前台落焦在白板时直接切换白板模式，绝不创建透明窗口浮层
    const origGetFg = win32.getForegroundWindow;
    win32.getForegroundWindow = () => b1.hwnd;
    const modeBefore = b1.mode;
    main.toggleAnnotate();
    await sleep(100);
    win32.getForegroundWindow = origGetFg;
    check('toggleAnnotate 落焦在白板时仅切换白板模式，不套透明浮层', b1.mode !== modeBefore && main.overlays.size === 0);

    // 11) 空画板关闭自动丢弃，不污染历史索引
    const emptyBoard = main.pinManager.createBoard();
    await waitBoardReady(emptyBoard);
    const emptyId = emptyBoard.id;
    await main.pinManager.closeOrArchiveBoard(emptyId);
    check('空白未涂鸦白板关闭后自动清理，不写入索引', main.canvasStore.getCanvasMeta(emptyId) === null);

    // 12) 正在编辑中的便签（未 blur）关闭归档时冲刷不丢字
    main.pinManager.setMode(b1, 'draw');
    await sleep(120);
    await js(`(() => {
      const it = { id: 99, type: 'note', color: 'red', x: 40, y: 40, text: '', rot: 0, size: 19 };
      addItem(it);
      const div = document.querySelector('.note[data-id="99"]');
      editNote(div, it);
      div.innerText = '冲刷防丢字';
    })()`);
    const b1Id = b1.id;
    await main.pinManager.closeOrArchiveBoard(b1Id);
    const archivedMeta = main.canvasStore.getCanvasMeta(b1Id);
    const archivedItems = main.canvasStore.loadBoardItems(b1Id);
    check('关闭归档冲刷自动提交编辑中便签并标记 archived',
      !!archivedMeta && archivedMeta.status === 'archived' && archivedItems.some((it) => it.text === '冲刷防丢字') && main.canvasStore.listPinnedBoards().length === 0);

    // 13) before-quit 状态机保持 pinned 不误归档 + restorePinnedBoards() 重启恢复
    const b2 = main.pinManager.createBoard();
    await waitBoardReady(b2);
    const b2Id = b2.id;
    await b2.win.webContents.executeJavaScript(`addItem({ id: 1, type: 'pen', color: 'blue', points: [[20, 20], [160, 90]] })`);
    // 故意不等 350ms 防抖，直接触发 before-quit 冲刷
    let quitCalled = false;
    const fakeEvent = { prevented: false, preventDefault() { this.prevented = true; } };
    main.pinManager.handleBeforeQuit(fakeEvent, () => { quitCalled = true; });
    for (let i = 0; i < 40 && !quitCalled; i++) await sleep(50);
    check('before-quit 拦截并冲刷未防抖笔迹，保持 pinned 不误归档',
      fakeEvent.prevented && quitCalled && main.canvasStore.getCanvasMeta(b2Id)?.status === 'pinned' && main.canvasStore.loadBoardItems(b2Id).length === 1);

    // 模拟重启：销毁旧窗口，重置状态并恢复
    if (!b2.win.isDestroyed()) b2.win.destroy();
    await sleep(100);
    main.pinManager.resetQuitPhaseForTest();
    const restored = main.pinManager.restorePinnedBoards();
    check('重启恢复列出未关闭白板并重建窗口', restored.length === 1 && restored[0].id === b2Id);
    await waitBoardReady(restored[0]);
    const restoredCount = await restored[0].win.webContents.executeJavaScript('items.length');
    check('重启恢复白板处于安静查看态且涂鸦完整', restored[0].mode === 'view' && restored[0].clickThrough === false && restoredCount === 1);
    restored[0].win.destroy();

    logf(fails === 0 ? 'ALL PASS' : fails + ' FAILED');
    cleanupTmp();
    BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.destroy(); });
    app.exit(fails === 0 ? 0 : 1);
  } catch (err) {
    logf('ERR ' + ((err && err.stack) || err));
    cleanupTmp();
    BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.destroy(); });
    app.exit(3);
  }
});
