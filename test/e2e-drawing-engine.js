// 子项目 D 共享矢量绘图引擎增强全链路 E2E 测试（隔离 WA_CANVAS_DIR 与内存 settings，零污染用户数据）。
// 用法：electron test/e2e-drawing-engine.js
'use strict';
process.env.WA_TEST = '1';
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-e2e-draw-'));
const canvasDir = path.join(tmpRoot, 'canvases');
const shotsOut = path.join(tmpRoot, 'shots');
fs.mkdirSync(shotsOut, { recursive: true });
process.env.WA_CANVAS_DIR = canvasDir;

const { app, clipboard, nativeImage } = require('electron');
const settings = require('../src/settings');

// 拦截 settings 到进程内临时 Map，防止本机旧配置干扰或污染仓库 data/settings.json
const memSettings = new Map([['shotsDir', shotsOut]]);
settings.get = (k, dflt) => (memSettings.has(k) ? memSettings.get(k) : dflt);
settings.set = (k, v) => { memSettings.set(k, v); };

const main = require('../main');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RESULT = path.join(process.env.E2E_OUT || os.tmpdir(), 'drawing-engine-result.txt');
try { fs.writeFileSync(RESULT, 'e2e-drawing-engine start\n'); } catch {}
const logf = (s) => { try { fs.appendFileSync(RESULT, s + '\n'); } catch {} console.log(s); };

function cleanupTmp() {
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch {}
}

process.on('uncaughtException', (err) => {
  logf('UNCAUGHT: ' + ((err && err.stack) || err));
  cleanupTmp();
  app.exit(4);
});
setTimeout(() => { logf('TIMEOUT'); cleanupTmp(); app.exit(2); }, 45000);

async function waitBoardReady(b) {
  for (let i = 0; i < 100 && !b.ready; i++) await sleep(50);
  await sleep(180);
}

// 生成纯色 80x60 PNG 图像 Buffer（供剪贴板粘贴与导出像素验证使用）
function makeSolidPngImage(w, h, r, g, b, a = 255) {
  const buf = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    // Electron nativeImage.createFromBitmap 在 Windows 上使用 BGRA 像素序
    buf[i * 4] = b;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = r;
    buf[i * 4 + 3] = a;
  }
  return nativeImage.createFromBitmap(buf, { width: w, height: h });
}

app.whenReady().then(async () => {
  let fails = 0;
  const check = (name, ok, detail = '') => {
    logf((ok ? 'PASS' : 'FAIL') + ' - ' + name + (detail ? ' ' + detail : ''));
    if (!ok) fails++;
  };

  try {
    const b1 = main.pinManager.createBoard();
    await waitBoardReady(b1);
    const wc = b1.win.webContents;
    const js = (code) => wc.executeJavaScript(code);

    // 1) 默认风格 clean + 按需副栏（默认 pen 仅展示粗细+颜色）+ 全工具在主栏 + 初始 undo/redo 禁用
    const initState = await js(`(() => ({
      drawStyle,
      eraserMode,
      uiTheme: document.body.dataset.theme || '',
      subVisible: document.getElementById('sub-toolbar').classList.contains('visible'),
      widthsShown: document.getElementById('sub-widths').classList.contains('show'),
      colorsShown: document.getElementById('sub-colors').classList.contains('show'),
      styleShown: document.getElementById('sub-style-part').classList.contains('show'),
      stepInMainOrMore: !!document.querySelector('#toolbar [data-tool="step"], #more-panel [data-tool="step"]'),
      colorsInSub: !!document.querySelector('#sub-toolbar #colors'),
      undoDisabled: document.getElementById('undo').disabled,
      redoDisabled: document.getElementById('redo').disabled,
      stampsBeforeCanvas: (() => {
        const s = document.getElementById('stamps');
        const c = document.getElementById('canvas');
        return !!(s && c && (s.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING));
      })(),
    }))()`);
    check('新装默认 clean/object/simple、pen 仅按需显示粗细+颜色、step 已并入主栏、颜色迁入副栏',
      initState.drawStyle === 'clean' && initState.eraserMode === 'object' && initState.uiTheme === 'simple'
      && initState.subVisible && initState.widthsShown && initState.colorsShown && !initState.styleShown
      && initState.stepInMainOrMore && initState.colorsInSub, JSON.stringify(initState));
    check('初始 undo 与 redo 均处于禁用态，且 #stamps 图层位于 #canvas 之下', initState.undoDisabled && initState.redoDisabled && initState.stampsBeforeCanvas);

    // 1a) 主题切换持久化与热广播至活跃白板
    main.setUiTheme('glass');
    await sleep(80);
    const afterGlass = await js('document.body.dataset.theme');
    main.setUiTheme('simple');
    await sleep(80);
    const afterSimple = await js('document.body.dataset.theme');
    check('setUiTheme 持久化并实时热广播至活跃白板（simple <-> glass）',
      afterGlass === 'glass' && afterSimple === 'simple' && settings.get('uiTheme') === 'simple',
      JSON.stringify({ afterGlass, afterSimple, stored: settings.get('uiTheme') }));

    // 1b) 线条（箭头/直线）与形状（方框/椭圆）悬停展开菜单 & 副栏按需显隐验证
    const uxCheck = await js(`(() => {
      const arrowBtn = document.getElementById('arrow-btn');
      const arrowPop = document.getElementById('arrow-popover');
      const shapeBtn = document.getElementById('shape-btn');
      const shapePop = document.getElementById('shape-popover');

      arrowBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      const arrowPopOpened = arrowPop.classList.contains('open');
      arrowPop.querySelector('[data-line-opt="line"]').click();
      const afterLine = { tool, lineAttr: arrowBtn.dataset.line, popClosed: !arrowPop.classList.contains('open'), optCount: arrowPop.querySelectorAll('[data-line-opt]').length };

      shapeBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      const popOpened = shapePop.classList.contains('open');
      shapePop.querySelector('[data-shape-opt="ellipse"]').click();
      const afterEll = { tool, shapeAttr: shapeBtn.dataset.shape, popClosed: !shapePop.classList.contains('open'), optCount: shapePop.querySelectorAll('[data-shape-opt]').length, subVis: document.getElementById('sub-toolbar').classList.contains('visible'), styleVis: document.getElementById('sub-style-part').classList.contains('show') };

      selectTool('loupe');
      const loupeSubVis = document.getElementById('sub-toolbar').classList.contains('visible');
      selectTool('select');
      const selectEmptySubVis = document.getElementById('sub-toolbar').classList.contains('visible');
      selectTool('eraser');
      const eraserSub = {
        subVis: document.getElementById('sub-toolbar').classList.contains('visible'),
        eraserShown: document.getElementById('eraser-actions').classList.contains('show'),
        colorsShown: document.getElementById('sub-colors').classList.contains('show'),
        widthsShown: document.getElementById('sub-widths').classList.contains('show'),
      };
      selectTool('pen');
      return { arrowPopOpened, afterLine, popOpened, afterEll, loupeSubVis, selectEmptySubVis, eraserSub };
    })()`);
    check('箭头/直线与方框/椭圆分别悬停合并切换同步主图标，且副栏按需显隐正确',
      uxCheck.arrowPopOpened && uxCheck.afterLine.tool === 'line' && uxCheck.afterLine.lineAttr === 'line' && uxCheck.afterLine.popClosed && uxCheck.afterLine.optCount === 2
      && uxCheck.popOpened && uxCheck.afterEll.tool === 'ellipse' && uxCheck.afterEll.shapeAttr === 'ellipse' && uxCheck.afterEll.popClosed && uxCheck.afterEll.optCount === 2 && uxCheck.afterEll.subVis && uxCheck.afterEll.styleVis
      && !uxCheck.loupeSubVis && !uxCheck.selectEmptySubVis
      && uxCheck.eraserSub.subVis && uxCheck.eraserSub.eraserShown && !uxCheck.eraserSub.colorsShown && !uxCheck.eraserSub.widthsShown,
      JSON.stringify(uxCheck));

    // 2) 绘制直线(L)、clean 箭头、clean 矩形、椭圆(O) 与自动递增序号气泡(N: 1->2->3)
    const drawRes = await js(`(() => {
      const svg = document.getElementById('canvas');
      const drag = (x1, y1, x2, y2, shift = false) => {
        svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x1, clientY: y1, button: 0, buttons: 1, shiftKey: shift }));
        window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x2, clientY: y2, button: 0, buttons: 1, shiftKey: shift }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x2, clientY: y2, button: 0, shiftKey: shift }));
      };
      // L 切直线
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
      const tLine = tool;
      drag(40, 60, 180, 60);

      // 2 切箭头（clean 实心箭尖 <g class="arrow-clean">）
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
      drag(40, 110, 200, 110);

      // 3 切方框（clean 直角 .rect-clean）
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
      drag(240, 60, 440, 180);

      // O 切椭圆
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true }));
      const tEll = tool;
      drag(60, 160, 180, 240);

      // N 切序号气泡连点 3 次 -> ① ② ③
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
      const tStep = tool;
      drag(300, 100, 300, 100);
      drag(340, 100, 340, 100);
      drag(380, 100, 380, 100);

      const steps = items.filter((it) => it.type === 'step').map((it) => it.number);
      const arrowClean = !!document.querySelector('#ink-layer g.arrow-clean polygon.arrow-head');
      const rectClean = !!document.querySelector('#ink-layer path.rect-clean');
      const shaftCap = getComputedStyle(document.querySelector('#ink-layer .arrow-shaft')).strokeLinecap;
      const rectJoin = getComputedStyle(document.querySelector('#ink-layer .rect-clean')).strokeLinejoin;
      return { tLine, tEll, tStep, count: items.length, steps, arrowClean, rectClean, shaftCap, rectJoin };
    })()`);
    check('快捷键 L/O/N 切工具并绘制直线/clean箭头/clean矩形/椭圆与序号①②③递增',
      drawRes.tLine === 'line' && drawRes.tEll === 'ellipse' && drawRes.tStep === 'step'
      && drawRes.count === 7 && drawRes.steps.join(',') === '1,2,3', JSON.stringify(drawRes));
    check('clean 箭头实心箭尖+butt端帽、clean 矩形 miter 直角 CSS 优先级生效',
      drawRes.arrowClean && drawRes.rectClean && drawRes.shaftCap === 'butt' && drawRes.rectJoin === 'miter', JSON.stringify(drawRes));

    // 3) 风格切换持久化 + 便签双风格联动 + 老存档无 style 兼容回退 sketch
    await js(`document.querySelector('#sub-toolbar [data-style="sketch"]').click(); true;`);
    await sleep(100);
    check('切换手绘风触发主进程持久化 settings.drawStyle = sketch', settings.get('drawStyle') === 'sketch');

    const noteStyleCheck = await js(`(() => {
      // sketch 风格下新建便签（带非零倾斜、无 style-clean 类）
      addItem({ id: nextId++, type: 'note', style: drawStyle, color: 'neutral', x: 50, y: 280, text: '手绘便签', rot: 2, size: 19 });
      const sketchEl = elCache.get(items[items.length - 1].id);
      const sketchHasClean = sketchEl.classList.contains('style-clean');
      // 切回 clean 并新建便签
      document.querySelector('#sub-toolbar [data-style="clean"]').click();
      addItem({ id: nextId++, type: 'note', style: drawStyle, color: 'neutral', x: 180, y: 280, text: '规整便签', rot: 0, size: 19 });
      const cleanEl = elCache.get(items[items.length - 1].id);
      const cleanHasClean = cleanEl.classList.contains('style-clean');
      // 模拟老存档无 style 字段的 rect -> 必须回退 sketch（不含 .rect-clean）
      addItem({ id: nextId++, type: 'rect', color: 'blue', from: [460, 260], to: [520, 320], seed: 9 });
      const legacyEl = elCache.get(items[items.length - 1].id);
      const legacyIsSketch = !legacyEl.classList.contains('rect-clean');
      return { sketchHasClean, cleanHasClean, legacyIsSketch };
    })()`);
    check('便签双风格联动（clean 挂 .style-clean、sketch 不挂）且老存档缺省 style 回退 sketch',
      !noteStyleCheck.sketchHasClean && noteStyleCheck.cleanHasClean && noteStyleCheck.legacyIsSketch, JSON.stringify(noteStyleCheck));

    // 4) 选择工具(V)：空心框中心不拦截框内气泡、点边框可选中框并平移/调控制点/改色/切风格/方向键微调/删除
    const selRes = await js(`(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', bubbles: true }));
      const selSvg = document.getElementById('selection-svg');
      const clickAt = (x, y) => {
        selSvg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: x, clientY: y, button: 0, buttons: 1 }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y, button: 0 }));
      };
      // 矩形在 [240,60]-[440,180]，内部 (300,100) 有气泡 ① -> 点 (300,100) 必须选中气泡而不是外框！
      clickAt(300, 100);
      const hitInner = items.find((i) => i.id === selectedId);
      // 方向键右移 10px (Shift+ArrowRight)
      const beforeStepX = hitInner.x;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
      const afterStepX = items.find((i) => i.id === selectedId).x;

      // 点空心矩形顶边 (320, 60) -> 选中矩形
      clickAt(320, 60);
      const hitRect = items.find((i) => i.id === selectedId);
      const rectId = hitRect && hitRect.id;
      const origRectW = hitRect ? Math.abs(hitRect.to[0] - hitRect.from[0]) : 0;

      // 拖矩形右边中点柄 (440, 120) -> (490, 120) 拉宽 50px
      selSvg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 440, clientY: 120, button: 0, buttons: 1 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 490, clientY: 120, button: 0, buttons: 1 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 490, clientY: 120, button: 0 }));
      const afterRect = items.find((i) => i.id === rectId);
      const afterRectW = afterRect ? Math.abs(afterRect.to[0] - afterRect.from[0]) : 0;

      // 选中矩形后改色为 green 并切换风格为 sketch
      document.querySelector('.swatch[title="green"]').click();
      document.querySelector('#sub-toolbar [data-style="sketch"]').click();
      const editedRect = items.find((i) => i.id === rectId);
      const rectBecameSketch = !elCache.get(rectId).classList.contains('rect-clean');

      // 验证元素右上角出现「圆圈红叉」删除按钮，点击该红叉直接删除选中矩形
      const delCircle = selSvg.querySelector('.sel-delete .sel-delete-bg');
      const hasCornerDel = !!delCircle;
      const delX = delCircle ? Number(delCircle.getAttribute('cx')) : 0;
      const delY = delCircle ? Number(delCircle.getAttribute('cy')) : 0;
      const countBeforeDel = items.length;
      selSvg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: delX, clientY: delY, button: 0, buttons: 1 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: delX, clientY: delY, button: 0 }));
      const countAfterDel = items.length;

      // Ctrl+Z 撤销删除救回矩形 -> Ctrl+Y 重做删除 -> 再 Ctrl+Z 救回
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      const countAfterUndo = items.length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }));
      const countAfterRedo = items.length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      // 恢复全局风格回 clean
      document.querySelector('#sub-toolbar [data-style="clean"]').click();

      return {
        tool,
        hitInnerType: hitInner && hitInner.type,
        nudgeDelta: afterStepX - beforeStepX,
        hitRectType: hitRect && hitRect.type,
        origRectW,
        afterRectW,
        editedColor: editedRect && editedRect.color,
        rectBecameSketch,
        hasCornerDel,
        countBeforeDel,
        countAfterDel,
        countAfterUndo,
        countAfterRedo,
      };
    })()`);
    check('选择工具命中框内气泡不被空心框遮挡，Shift+方向键微调 10px 准确',
      selRes.tool === 'select' && selRes.hitInnerType === 'step' && selRes.nudgeDelta === 10, JSON.stringify(selRes));
    check('选中空心框后拉控制柄扩宽 50px、原地改色改风格，点击右上角圆圈红叉删除且 Undo/Redo 生效',
      selRes.hitRectType === 'rect' && selRes.afterRectW === selRes.origRectW + 50
      && selRes.editedColor === 'green' && selRes.rectBecameSketch && selRes.hasCornerDel
      && selRes.countAfterDel === selRes.countBeforeDel - 1
      && selRes.countAfterUndo === selRes.countBeforeDel
      && selRes.countAfterRedo === selRes.countBeforeDel - 1, JSON.stringify(selRes));

    // 5) 清空画布防误触二次确认 + 确认清空后 Ctrl+Z 一键救回 + Ctrl+Shift+Z 重做清空 + 再救回
    const clearUndo = await js(`(() => {
      const n0 = items.length;
      const clearBtn = document.getElementById('clear');
      const confirmBox = document.getElementById('clear-confirm');
      // 首次点击仅弹出确认气泡，绝不误清空
      clearBtn.click();
      const confirmOpened = confirmBox.classList.contains('open');
      const stillIntactAfterFirstClick = items.length === n0;
      // 点取消后关闭且保持原内容
      document.getElementById('clear-confirm-cancel').click();
      const closedAfterCancel = !confirmBox.classList.contains('open') && items.length === n0;
      // 再次点击并点「确认清空」才真正清空
      clearBtn.click();
      document.getElementById('clear-confirm-ok').click();
      const nCleared = items.length;
      const closedAfterOk = !confirmBox.classList.contains('open');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      const nRestored = items.length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Z', ctrlKey: true, shiftKey: true, bubbles: true }));
      const nRedoCleared = items.length;
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      return { n0, confirmOpened, stillIntactAfterFirstClick, closedAfterCancel, nCleared, closedAfterOk, nRestored, nRedoCleared, finalN: items.length };
    })()`);
    check('清空画布防误触确认（首次弹窗、取消保留、确认清空）且支持 Ctrl+Z 救回与 Ctrl+Shift+Z 重做',
      clearUndo.n0 > 0 && clearUndo.confirmOpened && clearUndo.stillIntactAfterFirstClick && clearUndo.closedAfterCancel
      && clearUndo.nCleared === 0 && clearUndo.closedAfterOk && clearUndo.nRestored === clearUndo.n0
      && clearUndo.nRedoCleared === 0 && clearUndo.finalN === clearUndo.n0, JSON.stringify(clearUndo));

    // 6) 双模式橡皮擦：切精确模式持久化 + 截断长 pen 为 2 段 + 单次 Ctrl+Z 完整复原 + Ctrl+Y 重做
    const eraserRes = await js(`(() => {
      selectTool('eraser');
      document.querySelector('#sub-toolbar [data-eraser-mode="precision"]').click();
      // 注入一条水平长笔迹 (60, 350) -> (260, 350)
      const penId = nextId++;
      addItem({ id: penId, type: 'pen', color: 'red', strokeWidth: 4, points: [[60, 350], [120, 350], [160, 350], [200, 350], [260, 350]] });
      const countBefore = items.length;

      // 用精确橡皮在 (160, 350) 处擦一笔（r=20）
      eraserRadius = 20;
      const svg = document.getElementById('canvas');
      svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 160, clientY: 350, button: 0, buttons: 1 }));
      window.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 165, clientY: 350, button: 0, buttons: 1 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 165, clientY: 350, button: 0 }));

      const countAfterSplit = items.length; // 原 1 条变 2 段 -> 总数 +1
      const origGone = !items.some((it) => it.id === penId);

      // 仅按 1 次 Ctrl+Z 完整复原回原单条笔迹
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      const countAfterUndo = items.length;
      const origBack = items.some((it) => it.id === penId);

      // 按 1 次 Ctrl+Y 再次恢复切分后的 2 段
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'y', ctrlKey: true, bubbles: true }));
      const countAfterRedo = items.length;

      // 验证精确橡皮擦对矩形局部擦除（只切开底边保留 1 条直角 C 形，不整块删光，且 Ctrl+Z 一步恢复原矩形）
      const rectId = nextId++;
      addItem({ id: rectId, type: 'rect', style: 'clean', color: 'blue', strokeWidth: 3, from: [320, 290], to: [480, 370] });
      const nBeforeRectErase = items.length;
      svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 400, clientY: 370, button: 0, buttons: 1 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 400, clientY: 370, button: 0 }));
      const nAfterRectErase = items.length;
      const cutPiece = items[items.length - 1];
      const cutHasMiter = !!(cutPiece && cutPiece.type === 'pen' && cutPiece.sharp && elCache.get(cutPiece.id).classList.contains('rect-clean'));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }));
      const rectRestored = items.some((it) => it.id === rectId && it.type === 'rect');

      return { eraserMode, countBefore, countAfterSplit, origGone, countAfterUndo, origBack, countAfterRedo, nBeforeRectErase, nAfterRectErase, cutHasMiter, rectRestored };
    })()`);
    await sleep(100);
    check('精确橡皮擦持久化设置、将长笔迹中段截断为 2 段、矩形局部擦除保留直角 C 形且单次 Ctrl+Z/Ctrl+Y 原子复原',
      eraserRes.eraserMode === 'precision' && settings.get('eraserMode') === 'precision'
      && eraserRes.countAfterSplit === eraserRes.countBefore + 1 && eraserRes.origGone
      && eraserRes.countAfterUndo === eraserRes.countBefore && eraserRes.origBack
      && eraserRes.countAfterRedo === eraserRes.countBefore + 1
      && eraserRes.nAfterRectErase === eraserRes.nBeforeRectErase && eraserRes.cutHasMiter && eraserRes.rectRestored,
      JSON.stringify(eraserRes));

    // 7) 画布内 Ctrl+V 粘贴剪贴板图片 -> assets/item_*.png 落盘、JSON 无 base64、自动选中、橡皮擦保护 stamp
    const testStampImg = makeSolidPngImage(80, 60, 20, 180, 90);
    clipboard.writeImage(testStampImg);
    await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true })); true;`);
    await sleep(450);

    const pasteInfo = await js(`(() => {
      const st = items.find((it) => it.type === 'stamp');
      if (!st) return { found: false };
      // 刚粘贴完自动处于 select 并选中 stamp：验证副栏自动隐藏（仅需右上角圆圈红叉）
      const subHiddenOnStamp = !document.getElementById('sub-toolbar').classList.contains('visible');
      const hasStampCornerDel = !!document.querySelector('#selection-svg .sel-delete');
      // 切到橡皮擦（object 与 precision）在 stamp 中心擦一遍，验证 stamp 绝对受保护不误删
      selectTool('eraser');
      const svg = document.getElementById('canvas');
      const cx = Math.round(st.x + st.w / 2), cy = Math.round(st.y + st.h / 2);
      svg.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: cx, clientY: cy, button: 0, buttons: 1 }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: cx, clientY: cy, button: 0 }));
      const stillAlive = items.some((it) => it.id === st.id);
      return {
        found: true,
        id: st.id,
        assetFile: st.assetFile,
        hasInlineDataUrl: 'dataURL' in st,
        domInStamps: !!document.querySelector('#stamps .stamp[data-id="' + st.id + '"] img'),
        subHiddenOnStamp,
        hasStampCornerDel,
        stillAliveAfterEraser: stillAlive,
      };
    })()`);
    await sleep(500); // 等待防抖落盘
    const persistedItems = main.canvasStore.loadBoardItems(b1.id);
    const persistedStamp = persistedItems.find((it) => it.type === 'stamp');
    const diskAssetExists = !!(pasteInfo.assetFile && fs.existsSync(path.join(canvasDir, pasteInfo.assetFile)));
    check('画布内 Ctrl+V 粘贴图片分片落盘 assets/item_*.png，选中 stamp 自动收起副栏仅显红叉，橡皮擦保护不误删',
      pasteInfo.found && diskAssetExists && !pasteInfo.hasInlineDataUrl && pasteInfo.domInStamps
      && pasteInfo.subHiddenOnStamp && pasteInfo.hasStampCornerDel
      && pasteInfo.stillAliveAfterEraser && !!persistedStamp && !('dataURL' in persistedStamp),
      JSON.stringify({ pasteInfo, diskAssetExists }));

    // 8) 离屏 5 层高清导出（含 stamp + clean 箭头 + 椭圆 + 序号气泡 + clean 便签），并校验缺失资产不崩溃
    const exportRes = await js(`(async () => {
      const st = items.find((it) => it.type === 'stamp');
      const pngUrl = await window.WAExportCanvas.renderBoardPng({
        surfaceKind: 'board',
        canvasSize: boardShell.getCanvasSize(),
        items,
        stampAssets: stampAssetMap,
        hlLayer,
        inkLayer,
        colors: COLORS,
        scale: 1,
      });
      // 读取导出画布在 stamp 中心像素，验证绿色贴片像素真实合成进导出图
      const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = pngUrl; });
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0);
      const px = ctx.getImageData(Math.round(st.x + st.w / 2), Math.round(st.y + st.h / 2), 1, 1).data;

      // 缺失 stamp 资产时仍能成功输出非空 PNG 而不抛错
      const fallbackUrl = await window.WAExportCanvas.renderBoardPng({
        surfaceKind: 'board',
        canvasSize: boardShell.getCanvasSize(),
        items: [{ id: 999, type: 'stamp', x: 20, y: 20, w: 80, h: 60, assetFile: 'assets/item_nonexistent.png' }],
        stampAssets: new Map(),
        hlLayer: null,
        inkLayer: null,
        colors: COLORS,
        scale: 1,
      });
      return {
        ok: pngUrl.startsWith('data:image/png;base64,'),
        w: img.width,
        h: img.height,
        stampPixel: [px[0], px[1], px[2], px[3]],
        missingOk: fallbackUrl.startsWith('data:image/png;base64,'),
      };
    })()`);
    check('离屏 5 层高清导出成功合成 stamp 贴片像素与矢量图形，缺失资产优雅降级不抛错',
      exportRes.ok && exportRes.w === 560 && exportRes.h === 400
      && exportRes.stampPixel[1] > 140 && exportRes.missingOk, JSON.stringify(exportRes));

    // 9) 关闭归档后重新打开：验证 stamp 自动从磁盘水合恢复渲染
    const b1Id = b1.id;
    await main.pinManager.closeOrArchiveBoard(b1Id);
    await sleep(200);
    const b2 = main.pinManager.openBoard(b1Id);
    await waitBoardReady(b2);
    const hydrated = await b2.win.webContents.executeJavaScript(`(() => {
      const st = items.find((it) => it.type === 'stamp');
      const img = st && document.querySelector('#stamps .stamp[data-id="' + st.id + '"] img');
      return { hasStamp: !!st, hasImg: !!(img && img.src && img.src.startsWith('data:image/png;base64,')) };
    })()`);
    check('关闭重开白板后 stamp 贴片自动从分片资产文件水合恢复', hydrated.hasStamp && hydrated.hasImg, JSON.stringify(hydrated));

    // 清理窗口
    b2.flushedForClose = true;
    b2.win.destroy();
  } finally {
    cleanupTmp();
  }

  logf(fails === 0 ? 'ALL PASS' : fails + ' FAILED');
  app.exit(fails === 0 ? 0 : 1);
}).catch((err) => {
  logf('ERR: ' + ((err && err.stack) || err));
  cleanupTmp();
  app.exit(3);
});
