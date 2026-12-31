// 子项目 B 全链路端到端测试（真实 Electron 选区窗、图片贴图等比缩放、原图级高清导出、剪贴板贴图、归档与重启恢复）。
// 用法：electron test/e2e-snip-pin.js
'use strict';
process.env.WA_TEST = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-e2e-snip-pin-'));
const canvasDir = path.join(tmpRoot, 'canvases');
const shotsOut = path.join(tmpRoot, 'shots');
fs.mkdirSync(shotsOut, { recursive: true });
process.env.WA_CANVAS_DIR = canvasDir;

const { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, nativeImage, screen } = require('electron');
const settings = require('../src/settings');

const origGet = settings.get.bind(settings);
settings.get = (k, dflt) => (k === 'shotsDir' ? shotsOut : origGet(k, dflt));

const main = require('../main');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RESULT = path.join(process.env.E2E_OUT || __dirname, 'snip-pin-result.txt');
try { fs.writeFileSync(RESULT, 'e2e-snip-pin start\n'); } catch {}
const logf = (s) => { try { fs.appendFileSync(RESULT, s + '\n'); } catch {} console.log(s); };

function cleanupTmp() {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
}

process.on('uncaughtException', (err) => {
  logf('UNCAUGHT: ' + ((err && err.stack) || err));
  cleanupTmp();
  BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.destroy(); });
  app.exit(4);
});
process.on('unhandledRejection', (err) => {
  logf('UNHANDLED: ' + ((err && err.stack) || err));
});

setTimeout(() => {
  logf('TIMEOUT');
  cleanupTmp();
  BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.destroy(); });
  app.exit(2);
}, 50000);

// 构造左红 (#E5484D) 右蓝 (#3A7AFE) 的确定性 BGRA 测试图，零外部依赖且可精准验色与尺寸。
function makeTwoToneImage(width, height) {
  const buf = Buffer.alloc(width * height * 4);
  const half = Math.floor(width / 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (x < half) {
        // BGRA for #E5484D -> R=229, G=72, B=77
        buf[idx] = 77;
        buf[idx + 1] = 72;
        buf[idx + 2] = 229;
        buf[idx + 3] = 255;
      } else {
        // BGRA for #3A7AFE -> R=58, G=122, B=254
        buf[idx] = 254;
        buf[idx + 1] = 122;
        buf[idx + 2] = 58;
        buf[idx + 3] = 255;
      }
    }
  }
  return nativeImage.createFromBitmap(buf, { width, height });
}

async function waitBoardReady(b) {
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(50);
  await sleep(220);
}

app.whenReady().then(async () => {
  let fails = 0;
  const check = (name, ok, detail = '') => {
    logf((ok ? 'PASS' : 'FAIL') + ' - ' + name + (detail ? ' ' + detail : ''));
    if (!ok) fails++;
  };

  try {
    // ------------------------------------------------------------------
    // 1) 选区前端真实渲染与交互测试（窗口吸附、放大镜取色、微调、右键撤销、Enter 贴图）
    // ------------------------------------------------------------------
    const snipEvents = [];
    const onCopyColor = (_e, p) => snipEvents.push(['copy-color', p]);
    const onAction = (_e, p) => snipEvents.push(['action', p]);
    const onUnlock = (_e, p) => snipEvents.push(['unlock', p]);
    const onReady = (_e, p) => snipEvents.push(['ready', p]);
    ipcMain.on('snip-copy-color', onCopyColor);
    ipcMain.on('snip-action', onAction);
    ipcMain.on('snip-unlock-display', onUnlock);
    ipcMain.on('snip-ready', onReady);

    const snipTestWin = new BrowserWindow({
      x: 40, y: 40, width: 600, height: 400,
      frame: false, show: false,
      webPreferences: { nodeIntegration: true, contextIsolation: false },
    });
    await snipTestWin.loadFile(path.join(__dirname, '..', 'snip', 'snip.html'));
    const testScreenImg = makeTwoToneImage(600, 400);
    snipTestWin.webContents.send('snip-init', {
      displayId: 99,
      displayBounds: { x: 0, y: 0, width: 600, height: 400 },
      scaleFactor: 1,
      imageDataURL: testScreenImg.toDataURL(),
      imageSize: { width: 600, height: 400 },
      uiTheme: 'simple',
      windows: [
        { x: 60, y: 50, width: 200, height: 140 },
        { x: 0, y: 0, width: 600, height: 400 },
      ],
    });
    for (let i = 0; i < 60 && !snipEvents.some((e) => e[0] === 'ready' && e[1].displayId === 99); i++) {
      await sleep(50);
    }
    const sjs = (code) => snipTestWin.webContents.executeJavaScript(code);

    check('选区页面加载完成并回报 snip-ready', snipEvents.some((e) => e[0] === 'ready' && e[1].displayId === 99));

    // 悬停到左侧窗口 (120, 100)：应吸附顶层窗口并识别红区色值 #E5484D
    await sjs(`(() => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 120, clientY: 100, bubbles: true }));
      return true;
    })()`);
    await sleep(60);
    const hoverDbg = await sjs('window.__snipDebug()');
    check('选区悬停正确吸附顶层窗口并显示放大镜取色 #E5484D',
      hoverDbg.state === 'idle'
      && hoverDbg.hoveredRect && hoverDbg.hoveredRect.width === 200
      && hoverDbg.magnifierVisible === true
      && hoverDbg.curColorText === '#E5484D',
      JSON.stringify(hoverDbg));

    // 按 Shift 切换为 RGB，按 C 复制色值
    await sjs(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }));
      return window.__snipDebug();
    })()`);
    await sleep(60);
    check('Shift 切换 RGB 且无修饰 C 键触发 snip-copy-color',
      snipEvents.some((e) => e[0] === 'copy-color' && e[1].text === 'rgb(229, 72, 77)'),
      JSON.stringify(snipEvents));

    // 单击吸附窗口进入 selected，验证操作栏出现、放大镜隐藏；方向键微调 1px 与 Shift+10px
    const selectedDbg = await sjs(`(() => {
      window.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 120, clientY: 100, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 120, clientY: 100, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true }));
      return window.__snipDebug();
    })()`);
    check('单击吸附锁定选区、显示操作栏并支持方向键 1px/10px 微调',
      selectedDbg.state === 'selected'
      && selectedDbg.actionBarVisible === true
      && selectedDbg.magnifierVisible === false
      && selectedDbg.selection.x === 61
      && selectedDbg.selection.y === 60,
      JSON.stringify(selectedDbg));

    // 校验改版后的截图操作栏：顺序 [pin, save, cancel, copy]、贴图与保存仅留图标无文字、复制最右绿色按钮及主题热切换
    const barCheck = await sjs(`(() => {
      const bar = document.getElementById('action-bar');
      const btns = Array.from(bar.querySelectorAll('button[data-action]'));
      const order = btns.map((b) => b.dataset.action);
      const pinText = bar.querySelector('[data-action="pin"]').textContent.trim();
      const saveText = bar.querySelector('[data-action="save"]').textContent.trim();
      const copyBtn = bar.querySelector('[data-action="copy"]');
      const copyText = copyBtn.textContent.trim();
      const copyBg = getComputedStyle(copyBtn).backgroundColor;
      const barBgSimple = getComputedStyle(bar).backgroundColor;
      return { order, pinText, saveText, copyText, copyBg, barBgSimple, theme: document.body.dataset.theme };
    })()`);
    check('截图操作栏顺序为 [贴图, 保存, 取消, 复制]，贴图/保存无文字标签且复制最右绿色',
      JSON.stringify(barCheck.order) === JSON.stringify(['pin', 'save', 'cancel', 'copy'])
      && barCheck.pinText === '' && barCheck.saveText === ''
      && barCheck.copyText === '复制' && barCheck.copyBg === 'rgb(22, 163, 74)'
      && barCheck.theme === 'simple' && barCheck.barBgSimple === 'rgb(255, 255, 255)',
      JSON.stringify(barCheck));

    snipTestWin.webContents.send('ui-theme-updated', { theme: 'glass' });
    await sleep(50);
    const barGlass = await sjs(`({ theme: document.body.dataset.theme, bg: getComputedStyle(document.getElementById('action-bar')).backgroundColor })`);
    check('截图操作栏支持 ui-theme-updated 实时热切换液态玻璃主题',
      barGlass.theme === 'glass' && barGlass.bg !== 'rgb(255, 255, 255)',
      JSON.stringify(barGlass));

    // 右键撤销选区回 idle 并通知解锁
    const afterRightClick = await sjs(`(() => {
      window.dispatchEvent(new MouseEvent('mousedown', { button: 2, clientX: 120, clientY: 100, bubbles: true }));
      return window.__snipDebug();
    })()`);
    await sleep(60);
    check('选中态右键撤销回 idle 并派发 snip-unlock-display',
      afterRightClick.state === 'idle' && afterRightClick.selection === null && snipEvents.some((e) => e[0] === 'unlock'),
      JSON.stringify(afterRightClick));

    // 自由拉框选区并按 Enter 派发 snip-action(pin)
    await sjs(`(() => {
      window.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 80, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 340, clientY: 240, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 340, clientY: 240, bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      return true;
    })()`);
    await sleep(80);
    const pinAct = snipEvents.find((e) => e[0] === 'action' && e[1].action === 'pin');
    check('自由拉框并按 Enter 派发精确选区 snip-action(pin)',
      !!pinAct && pinAct[1].rect.x === 100 && pinAct[1].rect.y === 80 && pinAct[1].rect.width === 240 && pinAct[1].rect.height === 160,
      JSON.stringify(pinAct));

    snipTestWin.destroy();
    ipcMain.removeListener('snip-copy-color', onCopyColor);
    ipcMain.removeListener('snip-action', onAction);
    ipcMain.removeListener('snip-unlock-display', onUnlock);
    ipcMain.removeListener('snip-ready', onReady);

    // ------------------------------------------------------------------
    // 2) snipManager 全链路：确定性抓屏 -> 守卫校验 -> copy / save / pin
    // ------------------------------------------------------------------
    const primary = screen.getPrimaryDisplay();
    const fakeFullImg = makeTwoToneImage(primary.size.width, primary.size.height);
    const origGetSources = desktopCapturer.getSources.bind(desktopCapturer);
    desktopCapturer.getSources = async () => screen.getAllDisplays().map((d) => ({
      display_id: String(d.id),
      thumbnail: makeTwoToneImage(Math.round(d.size.width * (d.scaleFactor || 1)), Math.round(d.size.height * (d.scaleFactor || 1))),
    }));

    // copy 路径
    const startedCopy = await main.snipManager.start();
    check('snipManager.start() 激活选区会话', startedCopy === true && main.snipManager.isActive() === true);
    // 选区期间 toggleAnnotate 守卫不创建透明标注浮层
    main.toggleAnnotate();
    check('选区活跃期间 toggleAnnotate 被安全忽略不套透明浮层', main.overlays.size === 0 && main.snipManager.isActive() === true);

    clipboard.clear();
    main.snipManager.handleAction({ displayId: primary.id, action: 'copy', rect: { x: 100, y: 100, width: 220, height: 140 } });
    await sleep(120);
    const copiedShot = clipboard.readImage();
    const expectedCopyW = Math.round(220 * (primary.scaleFactor || 1));
    check('snip-action(copy) 销毁选区窗并将高清裁剪图写入剪贴板',
      main.snipManager.isActive() === false && !copiedShot.isEmpty() && Math.abs(copiedShot.getSize().width - expectedCopyW) <= 1,
      JSON.stringify(copiedShot.getSize()));

    // save 路径
    await main.snipManager.start();
    main.snipManager.handleAction({ displayId: primary.id, action: 'save', rect: { x: 120, y: 120, width: 200, height: 120 } });
    await sleep(120);
    const savedWaFiles = fs.readdirSync(shotsOut).filter((f) => f.startsWith('WA_') && f.endsWith('.png'));
    check('snip-action(save) 落盘 WA_*.png 截图文件', savedWaFiles.length >= 1, JSON.stringify(savedWaFiles));

    // pin 路径：原地生成独立图片贴图
    await main.snipManager.start();
    const pinRect = { x: 180, y: 140, width: 320, height: 200 };
    main.snipManager.handleAction({ displayId: primary.id, action: 'pin', rect: pinRect });
    await sleep(150);
    desktopCapturer.getSources = origGetSources;

    const allPins = Array.from(main.pinManager.boards.values()).filter((b) => b.kind === 'image');
    check('snip-action(pin) 原地创建独立图片贴图',
      allPins.length === 1 && allPins[0].bounds.x === primary.bounds.x + 180 && allPins[0].bounds.y === primary.bounds.y + 140 && allPins[0].bounds.width === 320,
      allPins[0] ? JSON.stringify(allPins[0].bounds) : 'none');

    // ------------------------------------------------------------------
    // 3) 图片贴图渲染、8 向等比拉边与滚轮缩放（真实 OS 窗口宽高）
    // ------------------------------------------------------------------
    const pin1 = allPins[0];
    await waitBoardReady(pin1);
    const pjs = (code) => pin1.win.webContents.executeJavaScript(code);

    const pinInit = await pjs(`(() => {
      const img = document.getElementById('board-bg-img');
      return {
        surface: document.body.dataset.surface,
        mode,
        imgLoaded: !!img && img.complete && img.naturalWidth > 0,
        naturalW: img ? img.naturalWidth : 0,
        naturalH: img ? img.naturalHeight : 0,
      };
    })()`);
    const pinMeta = main.canvasStore.getCanvasMeta(pin1.id);
    const pinAssetPath = main.canvasStore.getAssetPath(pin1.id);
    const pinThumbPath = main.canvasStore.getThumbPath(pin1.id);
    check('图片贴图默认进入查看态且底图、磁盘资产与首版缩略图均就绪',
      pinInit.surface === 'image' && pinInit.mode === 'view' && pinInit.imgLoaded
      && !!pinMeta && pinMeta.kind === 'image' && pinMeta.bg === 'image'
      && !!pinAssetPath && fs.existsSync(pinAssetPath)
      && !!pinThumbPath && fs.existsSync(pinThumbPath),
      JSON.stringify({ pinInit, pinMeta: pinMeta ? { kind: pinMeta.kind, bg: pinMeta.bg } : null }));

    // 8 向拉边等比缩放（拖 se 角放大 1.5x）
    const origGetCursor = screen.getCursorScreenPoint.bind(screen);
    let fakeCursor = { x: pin1.bounds.x + pin1.bounds.width, y: pin1.bounds.y + pin1.bounds.height };
    screen.getCursorScreenPoint = () => fakeCursor;
    main.pinManager.startDrag(pin1, { kind: 'resize', edge: 'se' });
    fakeCursor = { x: fakeCursor.x + 160, y: fakeCursor.y + 100 }; // 320x200 -> 480x300 (1.5x)
    main.pinManager.moveDrag(pin1);
    main.pinManager.endDrag(pin1);
    await sleep(160);
    screen.getCursorScreenPoint = origGetCursor;

    const resizedOs = pin1.win.getBounds();
    const resizedInner = await pjs('({ iw: innerWidth, ih: innerHeight })');
    check('图片贴图拉角等比缩放：canvasSize 保持 320x200 不变，真实 OS 窗口与视口同帧放大为 480x300',
      pin1.canvasSize.width === 320 && pin1.canvasSize.height === 200
      && Math.abs(pin1.zoom - 1.5) < 0.02
      && resizedOs.width === 480 && resizedOs.height === 300
      && resizedInner.iw === 480 && resizedInner.ih === 300,
      JSON.stringify({ canvasSize: pin1.canvasSize, zoom: pin1.zoom, resizedOs, resizedInner }));

    // 滚轮缩小至 0.5x：校验真实 OS 窗口确实缩小不被 minSize 锁死
    main.pinManager.wheelZoom(pin1, { reset: true });
    main.pinManager.wheelZoom(pin1, { factor: 0.5 });
    await sleep(180);
    const halfOs = pin1.win.getBounds();
    const halfInner = await pjs('({ iw: innerWidth, ih: innerHeight })');
    check('图片贴图滚轮缩小至 0.5x：真实 OS 窗口与视口准确缩为 160x100',
      Math.abs(pin1.zoom - 0.5) < 0.01 && halfOs.width === 160 && halfOs.height === 100 && halfInner.iw === 160,
      JSON.stringify({ zoom: pin1.zoom, halfOs, halfInner }));

    // ------------------------------------------------------------------
    // 4) 图片贴图涂鸦、缩小态原图级高清导出与清空保底图
    // ------------------------------------------------------------------
    main.pinManager.setMode(pin1, 'draw');
    await sleep(150);
    await pjs(`(() => {
      addItem({ id: 1, type: 'pen', color: 'green', points: [[20, 20], [180, 120]] });
      addItem({ id: 2, type: 'hl', color: 'amber', from: [30, 80], to: [240, 80], seed: 7 });
      addItem({ id: 3, type: 'note', color: 'neutral', x: 40, y: 120, text: '贴图批注', size: 18, rot: 0 });
    })()`);
    await sleep(450); // 等 350ms 防抖保存，校验 saveItems 不把 kind 覆写成 board

    const metaAfterDraw = main.canvasStore.getCanvasMeta(pin1.id);
    check('图片贴图运行期涂鸦落盘保持 kind=image 且保留底图资产',
      !!metaAfterDraw && metaAfterDraw.kind === 'image' && metaAfterDraw.bg === 'image' && metaAfterDraw.itemCount === 3 && metaAfterDraw.textPreview.includes('贴图批注'),
      JSON.stringify(metaAfterDraw));

    // 在 0.5x 缩小态下触发离屏高清导出：输出宽度必须 >= 原图物理宽度
    clipboard.clear();
    pin1.win.webContents.send('board-request-export', { mode: 'copy-and-save' });
    await sleep(700);
    const exportedClip = clipboard.readImage();
    const pinPngs = fs.readdirSync(shotsOut).filter((f) => f.startsWith('PIN_') && f.endsWith('.png'));
    const exportedFileImg = pinPngs.length ? nativeImage.createFromPath(path.join(shotsOut, pinPngs[0])) : null;
    check('0.5x 缩小态图片贴图离屏导出保持原图级高分辨率并保存 PIN_*.png',
      !exportedClip.isEmpty() && exportedClip.getSize().width >= pin1.imageSize.width
      && !!exportedFileImg && !exportedFileImg.isEmpty() && exportedFileImg.getSize().width >= pin1.imageSize.width,
      JSON.stringify({ clip: exportedClip.getSize(), orig: pin1.imageSize, files: pinPngs }));

    // 点击清空涂鸦按钮并在防误触确认气泡点确认：涂鸦归 0，但图片贴图记录与底图资产必须完整保留！
    await pjs('document.getElementById("clear").click(); document.getElementById("clear-confirm-ok").click(); true;');
    await sleep(500);
    const metaAfterClear = main.canvasStore.getCanvasMeta(pin1.id);
    check('图片贴图清空涂鸦后保留底图与索引记录（不误删整张贴图）',
      !!metaAfterClear && metaAfterClear.kind === 'image' && metaAfterClear.itemCount === 0 && fs.existsSync(pinAssetPath),
      JSON.stringify(metaAfterClear));

    // 0 涂鸦图片贴图关闭归档：应标记为 archived 且底图与缩略图仍存在
    const pin1Id = pin1.id;
    await main.pinManager.closeOrArchiveBoard(pin1Id);
    const archivedPinMeta = main.canvasStore.getCanvasMeta(pin1Id);
    check('0 涂鸦图片贴图关闭后静默归档为 archived 且保留资产与缩略图',
      !!archivedPinMeta && archivedPinMeta.status === 'archived' && fs.existsSync(pinAssetPath) && fs.existsSync(pinThumbPath),
      JSON.stringify(archivedPinMeta));

    // ------------------------------------------------------------------
    // 5) 剪贴板图片贴图（超大图 80% 适配）与宽文本便签卡片（maxWidth + 首版缩略图）
    // ------------------------------------------------------------------
    const hugeClipImg = makeTwoToneImage(3000, 2000);
    clipboard.writeImage(hugeClipImg);
    const clipPin = main.pinManager.pasteFromClipboard();
    await waitBoardReady(clipPin);
    check('剪贴板超大图片自动适配 80% 工作区缩放并保留 3000x2000 原始资产',
      !!clipPin && clipPin.kind === 'image' && clipPin.zoom < 1 && clipPin.imageSize.width === 3000 && clipPin.imageSize.height === 2000,
      clipPin ? JSON.stringify({ zoom: clipPin.zoom, bounds: clipPin.bounds, imageSize: clipPin.imageSize }) : 'null');

    // 剪贴板多行宽纯文本 -> 纯白卡片 + 动态 maxWidth + 首版缩略图自动生成
    clipboard.clear();
    clipboard.writeText('这是一段用于验证剪贴板文本贴图自适应宽度与换行对齐的较长测试文本，宽度超过三百四十像素。\n第二行补充说明内容。');
    const textCard = main.pinManager.pasteFromClipboard();
    await waitBoardReady(textCard);
    await sleep(450); // 等 view 态自动上传首版缩略图
    const cardDom = await textCard.win.webContents.executeJavaScript(`(() => {
      const note = document.querySelector('.note');
      return {
        surface: document.body.dataset.surface,
        mode,
        noteText: note ? note.textContent : '',
        maxWidth: note ? note.style.maxWidth : '',
      };
    })()`);
    const textCardThumb = main.canvasStore.getThumbPath(textCard.id);
    check('剪贴板纯文本生成自适应纯白卡片，透传 maxWidth 且自动生成首版缩略图',
      !!textCard && textCard.kind === 'board' && cardDom.mode === 'view'
      && cardDom.noteText.includes('第二行补充说明内容')
      && parseInt(cardDom.maxWidth, 10) === textCard.canvasSize.width - 36
      && !!textCardThumb && fs.existsSync(textCardThumb),
      JSON.stringify({ canvasSize: textCard.canvasSize, cardDom, hasThumb: !!(textCardThumb && fs.existsSync(textCardThumb)) }));

    // ------------------------------------------------------------------
    // 6) before-quit 冲刷保持 pinned + restorePinnedCanvases 混合重启恢复
    // ------------------------------------------------------------------
    const clipPinId = clipPin.id;
    const textCardId = textCard.id;
    let quitCalled = false;
    const fakeQuitEvt = { prevented: false, preventDefault() { this.prevented = true; } };
    main.pinManager.handleBeforeQuit(fakeQuitEvt, () => { quitCalled = true; });
    for (let i = 0; i < 40 && !quitCalled; i++) await sleep(50);
    check('before-quit 冲刷同时保持桌面图片贴图与文字白板为 pinned',
      fakeQuitEvt.prevented && quitCalled
      && main.canvasStore.getCanvasMeta(clipPinId)?.status === 'pinned'
      && main.canvasStore.getCanvasMeta(textCardId)?.status === 'pinned');

    // 模拟重启：销毁所有窗口并调用 restorePinnedCanvases()
    if (!clipPin.win.isDestroyed()) clipPin.win.destroy();
    if (!textCard.win.isDestroyed()) textCard.win.destroy();
    await sleep(100);
    main.pinManager.resetQuitPhaseForTest();

    const restored = main.pinManager.restorePinnedCanvases();
    const restoredImg = restored.find((c) => c.id === clipPinId);
    const restoredBoard = restored.find((c) => c.id === textCardId);
    check('重启恢复同时还原图片贴图与白板，且忽略已归档贴图',
      restored.length === 2 && !!restoredImg && restoredImg.kind === 'image' && !!restoredBoard && restoredBoard.kind === 'board',
      JSON.stringify(restored.map((r) => ({ id: r.id, kind: r.kind }))));

    await waitBoardReady(restoredImg);
    const restoredImgLoaded = await restoredImg.win.webContents.executeJavaScript('(() => { const i = document.getElementById("board-bg-img"); return !!i && i.complete && i.naturalWidth === 3000; })()');
    check('重启恢复的图片贴图处于安静查看态且原图完整可读',
      restoredImg.mode === 'view' && restoredImg.clickThrough === false && restoredImgLoaded === true);

    // 确保无未用引用
    void fakeFullImg;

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
