// 独立白板纯几何计算单测（纯 Node，无 Electron 依赖）。用法：node test/unit-board-geom.js
'use strict';
const assert = require('assert');
const geom = require('../src/board-geom');

let n = 0, fails = 0;
function check(name, fn) {
  n++;
  try { fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + (e.message || e)); }
}

const WA = { x: 0, y: 0, width: 1920, height: 1040 };

// 1) 有效缩放下界：保证缩放后窗口宽高绝不小于 MIN_WINDOW
check('默认纸面有效最小缩放 >= MIN_ZOOM 且满足最小窗口约束', () => {
  const minZ = geom.effectiveMinZoom(560, 400);
  assert.strictEqual(minZ, 0.35);
  assert.ok(Math.round(560 * minZ) >= geom.MIN_WINDOW.width);
  assert.ok(Math.round(400 * minZ) >= geom.MIN_WINDOW.height);
});

check('窄纸面自动抬高有效最小缩放，防止出现透明空洞', () => {
  const minZ = geom.effectiveMinZoom(220, 150);
  assert.ok(minZ >= 130 / 150 - 1e-9);
  assert.ok(minZ <= 1);
  const sz = geom.windowSizeFromCanvas(220, 150, minZ);
  assert.ok(sz.width >= geom.MIN_WINDOW.width);
  assert.ok(sz.height >= geom.MIN_WINDOW.height);
});

// 2) 新白板初始位置：居中工作区 + 阶梯防重叠 + 钳制进副屏
check('首次新建白板位于工作区居中', () => {
  const b = geom.initialBoardBounds({ x: 960, y: 520 }, WA, []);
  assert.deepStrictEqual(b, { x: 680, y: 320, width: 560, height: 400 });
});

check('已有同位置白板时按阶梯步长自动错开', () => {
  const first = geom.initialBoardBounds({ x: 960, y: 520 }, WA, []);
  const second = geom.initialBoardBounds({ x: 960, y: 520 }, WA, [first]);
  assert.strictEqual(second.x, first.x + geom.CASCADE_STEP);
  assert.strictEqual(second.y, first.y + geom.CASCADE_STEP);
});

check('超出工作区的旧白板坐标被钳制回可见区域', () => {
  const clamped = geom.clampBoundsToWorkArea({ x: 3200, y: -200, width: 560, height: 400 }, WA);
  assert.strictEqual(clamped.x, WA.width - 560);
  assert.strictEqual(clamped.y, 0);
  assert.strictEqual(clamped.width, 560);
  assert.strictEqual(clamped.height, 400);
});

// 3) 拖动移动：按绝对起点差值计算，不累积漂移
check('拖动移动计算绝对目标矩形', () => {
  const start = { x: 400, y: 200, width: 560, height: 400 };
  const next = geom.computeMoveBounds(start, { x: 450, y: 250 }, { x: 520, y: 310 });
  assert.deepStrictEqual(next, { x: 470, y: 260, width: 560, height: 400 });
});

// 4) 拖边拉伸扩缩纸面：右/下边不产生逻辑偏移，左/上边固定对边并产出偏移量
check('拖右下角放大纸面（zoom=1）：左上角不动，无坐标平移', () => {
  const r = geom.computeResizeResult({
    edge: 'se',
    startBounds: { x: 300, y: 200, width: 560, height: 400 },
    startCanvasSize: { width: 560, height: 400 },
    zoom: 1,
    startCursor: { x: 860, y: 600 },
    curCursor: { x: 960, y: 680 },
  });
  assert.deepStrictEqual(r.bounds, { x: 300, y: 200, width: 660, height: 480 });
  assert.deepStrictEqual(r.canvasSize, { width: 660, height: 480 });
  assert.strictEqual(r.shiftX, 0);
  assert.strictEqual(r.shiftY, 0);
});

check('拖左上角向左/上扩纸：右底边固定，shiftX/shiftY 等于扩大的逻辑纸面量', () => {
  const r = geom.computeResizeResult({
    edge: 'nw',
    startBounds: { x: 300, y: 200, width: 560, height: 400 },
    startCanvasSize: { width: 560, height: 400 },
    zoom: 1,
    startCursor: { x: 300, y: 200 },
    curCursor: { x: 220, y: 150 },
  });
  assert.strictEqual(r.bounds.x + r.bounds.width, 300 + 560);
  assert.strictEqual(r.bounds.y + r.bounds.height, 200 + 400);
  assert.deepStrictEqual(r.canvasSize, { width: 640, height: 450 });
  assert.strictEqual(r.shiftX, 80);
  assert.strictEqual(r.shiftY, 50);
});

check('拖左边向右缩纸：产生负 shiftX 且不低于最小纸面', () => {
  const r = geom.computeResizeResult({
    edge: 'w',
    startBounds: { x: 300, y: 200, width: 560, height: 400 },
    startCanvasSize: { width: 560, height: 400 },
    zoom: 1,
    startCursor: { x: 300, y: 300 },
    curCursor: { x: 900, y: 300 },
  });
  assert.strictEqual(r.canvasSize.width, geom.MIN_CANVAS.width);
  assert.strictEqual(r.bounds.x + r.bounds.width, 860);
  assert.strictEqual(r.shiftX, geom.MIN_CANVAS.width - 560);
  assert.strictEqual(r.shiftY, 0);
});

// 5) 关键不变量回归：低 zoom（0.35）缩纸到极限 & 高 zoom（2.5）拖边吸附
check('zoom=0.35 缩纸到底仍严格满足 bounds===round(canvas*zoom) 与 zoom>=effectiveMinZoom', () => {
  const zoom = 0.35;
  const startCanvas = { width: 600, height: 450 };
  const startW = Math.round(startCanvas.width * zoom);
  const startH = Math.round(startCanvas.height * zoom);
  const r = geom.computeResizeResult({
    edge: 'se',
    startBounds: { x: 100, y: 100, width: startW, height: startH },
    startCanvasSize: startCanvas,
    zoom,
    startCursor: { x: 100 + startW, y: 100 + startH },
    curCursor: { x: 110, y: 110 },
  });
  assert.strictEqual(r.bounds.width, Math.round(r.canvasSize.width * zoom));
  assert.strictEqual(r.bounds.height, Math.round(r.canvasSize.height * zoom));
  assert.ok(r.bounds.width >= geom.MIN_WINDOW.width);
  assert.ok(r.bounds.height >= geom.MIN_WINDOW.height);
  assert.ok(zoom >= geom.effectiveMinZoom(r.canvasSize.width, r.canvasSize.height) - 1e-9);
});

check('zoom=2.5 拖左边微移吸附回 round(canvas*zoom)，右边界严格锚定', () => {
  const zoom = 2.5;
  const startCanvas = { width: 300, height: 200 };
  const startBounds = { x: 100, y: 100, width: 750, height: 500 };
  const r = geom.computeResizeResult({
    edge: 'w',
    startBounds,
    startCanvasSize: startCanvas,
    zoom,
    startCursor: { x: 100, y: 200 },
    curCursor: { x: 96, y: 200 }, // 仅移 4px
  });
  assert.strictEqual(r.bounds.width, Math.round(r.canvasSize.width * zoom));
  assert.strictEqual(r.bounds.x + r.bounds.width, startBounds.x + startBounds.width);
  assert.strictEqual(r.shiftX, r.canvasSize.width - startCanvas.width);
});

// 6) 查看态滚轮缩放：默认锚定左上角零跳动，缩小逼近光标时防溜走，传 anchorCenter 时支持中心缩放
check('滚轮缩放默认锚定左上角不移动 x/y（消除 Windows DWM 1 帧跳动）', () => {
  const res = geom.computeZoomBounds({
    bounds: { x: 500, y: 300, width: 560, height: 400 },
    canvasSize: { width: 560, height: 400 },
    nextZoom: 1.2,
    workArea: WA,
    cursor: { x: 700, y: 450 },
  });
  assert.strictEqual(res.zoom, 1.2);
  assert.strictEqual(res.bounds.x, 500);
  assert.strictEqual(res.bounds.y, 300);
  assert.strictEqual(res.bounds.width, 672);
  assert.strictEqual(res.bounds.height, 480);
});

check('持续缩小逼近鼠标光标时温柔跟进，防止白板从鼠标底下溜走', () => {
  const res = geom.computeZoomBounds({
    bounds: { x: 500, y: 300, width: 560, height: 400 },
    canvasSize: { width: 560, height: 400 },
    nextZoom: 0.5,
    workArea: WA,
    cursor: { x: 900, y: 600 }, // 光标在右下区域，缩小到 280x200 时若不动左上角会溜走
  });
  assert.strictEqual(res.bounds.width, 280);
  assert.strictEqual(res.bounds.height, 200);
  assert.ok(res.bounds.x + res.bounds.width > 900, 'right edge should still cover cursor');
  assert.ok(res.bounds.y + res.bounds.height > 600, 'bottom edge should still cover cursor');
});

check('显式传入锁定 anchorCenter 时连续往返缩放中心零漂移', () => {
  const canvasSize = { width: 560, height: 400 };
  const startBounds = { x: 401, y: 201, width: 560, height: 400 };
  const anchorCenter = { x: startBounds.x + startBounds.width / 2, y: startBounds.y + startBounds.height / 2 };
  let b = startBounds;
  let z = 1;
  for (let i = 0; i < 6; i++) {
    z *= 1.08;
    const r = geom.computeZoomBounds({ bounds: b, canvasSize, nextZoom: z, workArea: WA, anchorCenter });
    b = r.bounds;
    z = r.zoom;
  }
  for (let i = 0; i < 6; i++) {
    z /= 1.08;
    const r = geom.computeZoomBounds({ bounds: b, canvasSize, nextZoom: z, workArea: WA, anchorCenter });
    b = r.bounds;
    z = r.zoom;
  }
  // 回到近似 1.0 时位置应精准回到起点，无累积漂移
  assert.ok(Math.abs(b.x - startBounds.x) <= 1, `x drifted: ${b.x} vs ${startBounds.x}`);
  assert.ok(Math.abs(b.y - startBounds.y) <= 1, `y drifted: ${b.y} vs ${startBounds.y}`);
});

check('靠边白板缩放时不被猛拽回屏内，且始终保留最小可见区', () => {
  // 白板故意伸出屏幕左边 100px
  const edgeBounds = { x: -100, y: 200, width: 560, height: 400 };
  const r = geom.computeZoomBounds({
    bounds: edgeBounds,
    canvasSize: { width: 560, height: 400 },
    nextZoom: 1.08,
    workArea: WA,
  });
  // 左上角原地不动（x=-100），绝不强拽回 x=0 造成猛跳
  assert.strictEqual(r.bounds.x, -100);
  assert.ok(r.bounds.x + r.bounds.width >= 80, 'must stay partially visible');
});

// 7) 图片贴图等比缩放、小图保护、纯位置钳制、初始定位与文字卡片布局
check('图片贴图极小图标（40x30 / 6x6）不被强行拉大成 180x130', () => {
  const min40 = geom.effectiveImageMinWindow(40, 30);
  assert.deepStrictEqual(min40, { width: 40, height: 30 });
  const min6 = geom.effectiveImageMinWindow(6, 6);
  assert.deepStrictEqual(min6, { width: 6, height: 6 });
  const z40 = geom.clampImageZoom(0.5, 40, 30);
  assert.strictEqual(z40, 1);
  const sz = geom.windowSizeFromCanvas(40, 30, 1, min40);
  assert.deepStrictEqual(sz, { width: 40, height: 30 });
});

check('图片贴图滚轮缩放支持 0.2x ~ 4.0x 且小图不被 keepPartiallyInWorkArea 拉大', () => {
  const small = geom.computeZoomBounds({
    bounds: { x: 200, y: 200, width: 40, height: 30 },
    canvasSize: { width: 40, height: 30 },
    nextZoom: 3.5,
    workArea: WA,
    kind: 'image',
  });
  assert.strictEqual(small.zoom, 3.5);
  assert.strictEqual(small.bounds.width, 140);
  assert.strictEqual(small.bounds.height, 105);

  const bigDown = geom.computeZoomBounds({
    bounds: { x: 200, y: 200, width: 1000, height: 500 },
    canvasSize: { width: 1000, height: 500 },
    nextZoom: 0.2,
    workArea: WA,
    kind: 'image',
  });
  assert.strictEqual(bigDown.zoom, 0.2);
  assert.strictEqual(bigDown.bounds.width, 200);
  assert.strictEqual(bigDown.bounds.height, 100);
});

check('positionBoundsInWorkArea 保持极端长图宽高比不被单边压扁', () => {
  const tall = geom.positionBoundsInWorkArea({ x: 2500, y: -50, width: 300, height: 1400 }, WA);
  assert.strictEqual(tall.width, 300);
  assert.strictEqual(tall.height, 1400);
  assert.ok(tall.x + tall.width <= WA.x + WA.width);

  const normal = geom.positionBoundsInWorkArea({ x: -100, y: 900, width: 400, height: 300 }, WA);
  assert.deepStrictEqual(normal, { x: 0, y: WA.height - 300, width: 400, height: 300 });
});

check('computeAspectResizeResult 单边拉动居中锚定且 canvasSize 保持不变', () => {
  const startBounds = { x: 300, y: 200, width: 400, height: 200 };
  const canvasSize = { width: 400, height: 200 };
  const r = geom.computeAspectResizeResult({
    edge: 'e',
    startBounds,
    canvasSize,
    startZoom: 1,
    startCursor: { x: 700, y: 300 },
    curCursor: { x: 900, y: 300 }, // 宽拉到 600 -> 1.5x -> 高变 300
  });
  assert.strictEqual(r.zoom, 1.5);
  assert.deepStrictEqual(r.canvasSize, canvasSize);
  assert.strictEqual(r.shiftX, 0);
  assert.strictEqual(r.shiftY, 0);
  assert.strictEqual(r.bounds.x, 300);
  assert.strictEqual(r.bounds.width, 600);
  assert.strictEqual(r.bounds.height, 300);
  // 垂直中心应锚定在 200 + 100 = 300 -> 新 y = 150
  assert.strictEqual(r.bounds.y, 150);
});

check('computeAspectResizeResult 四角拉动沿对角线正交投影等比缩放并严格锚定对角', () => {
  const startBounds = { x: 300, y: 200, width: 400, height: 200 };
  const canvasSize = { width: 400, height: 200 };
  const r = geom.computeAspectResizeResult({
    edge: 'nw',
    startBounds,
    canvasSize,
    startZoom: 1,
    startCursor: { x: 300, y: 200 },
    curCursor: { x: 100, y: 100 }, // 沿对角线放大 1.5x -> 600x300
  });
  assert.strictEqual(r.zoom, 1.5);
  assert.strictEqual(r.bounds.width, 600);
  assert.strictEqual(r.bounds.height, 300);
  assert.strictEqual(r.bounds.x + r.bounds.width, 300 + 400);
  assert.strictEqual(r.bounds.y + r.bounds.height, 200 + 200);
});

check('initialImagePinBounds 区分原地贴图与剪贴板超大图自动 80% 适配', () => {
  const pinned = geom.initialImagePinBounds({
    canvasSize: { width: 320, height: 240 },
    workArea: WA,
    preferredBounds: { x: 120, y: 80, width: 320, height: 240 },
  });
  assert.strictEqual(pinned.zoom, 1);
  assert.deepStrictEqual(pinned.bounds, { x: 120, y: 80, width: 320, height: 240 });

  const huge = geom.initialImagePinBounds({
    canvasSize: { width: 3840, height: 2160 },
    workArea: WA,
    existingBoundsList: [],
  });
  assert.ok(huge.zoom < 1 && huge.zoom >= geom.IMAGE_MIN_ZOOM);
  assert.ok(huge.bounds.width <= Math.ceil(WA.width * 0.8) + 1);
  assert.ok(huge.bounds.height <= Math.ceil(WA.height * 0.8) + 1);
});

check('computeTextCardLayout 自适应尺寸、截断超长文本并透传 noteItem.maxWidth', () => {
  const shortCard = geom.computeTextCardLayout('  你好世界  ', WA);
  assert.ok(shortCard.canvasSize.width >= 300 && shortCard.canvasSize.width <= 640);
  assert.ok(shortCard.canvasSize.height >= 150 && shortCard.canvasSize.height <= 460);
  assert.strictEqual(shortCard.noteItem.text, '你好世界');
  assert.strictEqual(shortCard.noteItem.rot, 0);
  assert.strictEqual(shortCard.noteItem.maxWidth, shortCard.canvasSize.width - 36);

  const longText = '测试文本行一二三四五六七八九十'.repeat(300);
  const longCard = geom.computeTextCardLayout(longText, WA);
  assert.ok(longCard.noteItem.text.length <= 2000);
  assert.strictEqual(longCard.canvasSize.width, 640);
  assert.strictEqual(longCard.canvasSize.height, 460);
  assert.strictEqual(longCard.noteItem.maxWidth, 640 - 36);
});

console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
process.exit(fails === 0 ? 0 : 1);
