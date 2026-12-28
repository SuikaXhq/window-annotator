// 纯函数矢量几何内核单测（不依赖 Electron/DOM）。用法：node test/unit-draw-geom.js
'use strict';
const assert = require('assert');
const geom = require('../src/draw-geom');

let n = 0, fails = 0;
function check(name, fn) {
  n++;
  try { fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + (e.message || e)); }
}

const near = (a, b, eps = 0.05) => Math.abs(a - b) <= eps;

// 1) 粗细档位映射与反算
check('WIDTH_PRESETS 按对象类型返回正确默认与档位值', () => {
  assert.strictEqual(geom.widthForPreset('s', 'pen'), 2);
  assert.strictEqual(geom.widthForPreset('m', 'pen'), 3);
  assert.strictEqual(geom.widthForPreset('l', 'pen'), 5);
  assert.strictEqual(geom.widthForPreset('xl', 'pen'), 8);
  assert.strictEqual(geom.widthForPreset('m', 'hl'), 16);
  assert.strictEqual(geom.widthForPreset('xl', 'hl'), 30);
  assert.strictEqual(geom.widthForPreset('m', 'note'), 19);
  assert.strictEqual(geom.widthForPreset('l', 'step'), 18);

  // 老存档缺省回退原版默认值
  assert.strictEqual(geom.strokeWidthOf({ type: 'pen' }), 2.6);
  assert.strictEqual(geom.strokeWidthOf({ type: 'arrow' }), 2.4);
  assert.strictEqual(geom.strokeWidthOf({ type: 'rect' }), 2.6);
  assert.strictEqual(geom.strokeWidthOf({ type: 'hl' }), 16);
  assert.strictEqual(geom.strokeWidthOf({ type: 'pen', strokeWidth: 5 }), 5);

  // 反算最接近档位
  assert.strictEqual(geom.presetForItem({ type: 'pen', strokeWidth: 8 }), 'xl');
  assert.strictEqual(geom.presetForItem({ type: 'note', size: 26 }), 'l');
  assert.strictEqual(geom.presetForItem({ type: 'step', radius: 12 }), 's');
  assert.strictEqual(geom.presetForItem({ type: 'hl', strokeWidth: 16 }), 'm');
});

// 2) 老存档风格回退与双风格路径生成
check('effectiveStyle 缺失字段回退 sketch，显式 clean 保持 clean', () => {
  assert.strictEqual(geom.effectiveStyle({ type: 'rect' }), 'sketch');
  assert.strictEqual(geom.effectiveStyle({ type: 'arrow', style: 'clean' }), 'clean');
  assert.strictEqual(geom.effectiveStyle({ type: 'note', style: 'sketch' }), 'sketch');
});

check('clean 直线/矩形/椭圆与 sketch 路径生成确定且合法', () => {
  const lineClean = geom.linePath({ type: 'line', style: 'clean', from: [10, 20], to: [110, 20] });
  assert.strictEqual(lineClean, 'M10 20 L110 20');
  const lineSketch1 = geom.linePath({ type: 'line', style: 'sketch', from: [10, 20], to: [110, 20], seed: 42 });
  const lineSketch2 = geom.linePath({ type: 'line', style: 'sketch', from: [10, 20], to: [110, 20], seed: 42 });
  assert.strictEqual(lineSketch1, lineSketch2);
  assert.ok(lineSketch1.includes('Q'));

  const rectClean = geom.rectPath({ type: 'rect', style: 'clean', from: [100, 80], to: [20, 10] });
  assert.strictEqual(rectClean, 'M20 10 H100 V80 H20 Z');

  const ellClean = geom.ellipsePath({ type: 'ellipse', style: 'clean', from: [0, 0], to: [100, 60] });
  assert.ok(ellClean.includes('A50 30') && ellClean.endsWith('Z'));
  const ellSketch = geom.ellipsePath({ type: 'ellipse', style: 'sketch', from: [0, 0], to: [100, 60], seed: 7 });
  assert.ok(ellSketch.includes('Q'));
});

check('clean arrow 实心箭尖几何正确且粗箭杆回退不戳穿尖端', () => {
  const g = geom.cleanArrowGeometry({ type: 'arrow', style: 'clean', from: [0, 0], to: [100, 0], strokeWidth: 8 });
  assert.strictEqual(g.tip[0], 100);
  assert.strictEqual(g.tip[1], 0);
  // 箭杆终点必须严格在尖端左侧，并至少回退 headLen*0.72 或 strokeWidth*0.55
  assert.ok(g.shaftTo[0] < 100 - 4.4);
  assert.ok(g.headPoints.length === 3);
  assert.ok(g.headPoints[1][1] < 0 && g.headPoints[2][1] > 0);

  // 短粗箭头也不越过起点
  const shortG = geom.cleanArrowGeometry({ type: 'arrow', style: 'clean', from: [0, 0], to: [14, 0], strokeWidth: 8 });
  assert.ok(shortG.shaftTo[0] >= 0 && shortG.shaftTo[0] < 14);
});

// 3) Shift 约束（45° 射线 / 正方形 / 正圆）
check('constrainDrawPoint 支持 Shift 45° 吸附与正方形/正圆锁定', () => {
  const p45 = geom.constrainDrawPoint('line', [0, 0], [100, 90], true);
  assert.ok(near(p45[0], p45[1], 1));
  const p0 = geom.constrainDrawPoint('arrow', [10, 10], [110, 20], true);
  assert.ok(near(p0[1], 10, 0.5));
  const sq = geom.constrainDrawPoint('rect', [10, 20], [60, 40], true);
  assert.strictEqual(sq[0], 60);
  assert.strictEqual(sq[1], 70); // max(50, 20) = 50 -> 20 + 50
  const circNeg = geom.constrainDrawPoint('ellipse', [100, 100], [70, 50], true);
  assert.strictEqual(circNeg[0], 50);
  assert.strictEqual(circNeg[1], 50);
});

// 4) 序号气泡对比色与递增
check('stepContrastColor 浅色底切深字、深色底用白字，nextStepNumber 正确递增与上限钳制', () => {
  const light = geom.stepContrast('#ffffff');
  assert.strictEqual(light.text, '#18181b');
  const dark = geom.stepContrast('#e5484d');
  assert.strictEqual(dark.text, '#ffffff');
  assert.strictEqual(geom.stepContrast('#0e8fd8').text, '#ffffff');

  assert.strictEqual(geom.nextStepNumber([]), 1);
  assert.strictEqual(geom.nextStepNumber([{ type: 'step', number: 1 }, { type: 'step', number: 4 }]), 5);
  assert.strictEqual(geom.nextStepNumber([{ type: 'step', number: 999 }]), 999);
});

// 5) 精准点命中测试（含空心框/扁椭圆/旋转便签/单点笔迹/dy/scale）
check('hitTestItems 空心方框与极扁椭圆仅边框命中，内部不误拦截', () => {
  const rect = { id: 1, type: 'rect', style: 'clean', from: [0, 0], to: [200, 120], strokeWidth: 3 };
  const ell = { id: 2, type: 'ellipse', style: 'clean', from: [300, 100], to: [700, 140], strokeWidth: 3 }; // rx=200, ry=20 扁椭圆
  const items = [rect, ell];

  // 空心方框中心不命中，边框命中
  assert.strictEqual(geom.hitTestItems(items, [100, 60]), null);
  assert.strictEqual(geom.hitTestItems(items, [100, 2]).id, 1);
  assert.strictEqual(geom.hitTestItems(items, [199, 60]).id, 1);

  // 极扁椭圆圆心(500, 120)不命中；斜边上点(500 + 200*cos(45°), 120 + 20*sin(45°))精确命中；长轴外侧 25px 空白不误命中
  assert.strictEqual(geom.hitTestItems(items, [500, 120]), null);
  const bx = 500 + 200 * Math.SQRT1_2;
  const by = 120 + 20 * Math.SQRT1_2;
  assert.strictEqual(geom.hitTestItems(items, [bx, by + 3]).id, 2);
  assert.strictEqual(geom.hitTestItems(items, [725, 120]), null);
});

check('hitTestItems 遵循顶层优先（note > ink > stamp），支持单点笔迹、滚动偏移 dy 与 scale', () => {
  const stamp = { id: 1, type: 'stamp', x: 50, y: 50, w: 200, h: 150, natW: 200, natH: 150 };
  const dot = { id: 2, type: 'pen', points: [[100, 100]], strokeWidth: 3 };
  const step = { id: 3, type: 'step', x: 160, y: 120, radius: 14, number: 1 };
  const note = { id: 4, type: 'note', x: 80, y: 80, text: 'hi', rot: 0, size: 19 };
  const items = [stamp, dot, step, note];
  const opts = {
    getNoteBox: (it) => (it.id === 4 ? { x: 80, y: 80, w: 60, h: 30 } : null),
  };

  // note 盖在 stamp 之上
  assert.strictEqual(geom.hitTestItems(items, [100, 95], opts).id, 4);
  // 点单点笔迹（位于 note 外）命中 pen 而不是底层 stamp
  assert.strictEqual(geom.hitTestItems([stamp, dot], [102, 100]).id, 2);
  // 点 step 实心圆命中 step
  assert.strictEqual(geom.hitTestItems(items, [160, 120], opts).id, 3);
  // 点贴片空白区命中 stamp
  assert.strictEqual(geom.hitTestItems(items, [230, 180], opts).id, 1);

  // 带滚动偏移 dy = -40 与 scale = 2 的直线命中
  const scaledLine = { id: 5, type: 'line', style: 'clean', from: [180, 160], to: [220, 160], scale: 2, strokeWidth: 3 };
  // 中心 (200, 160)，放大 2x 后水平延伸到 [160, 240]，再上移 dy=-40 -> y=120
  assert.strictEqual(geom.hitTestItems([scaledLine], [165, 120], { getItemOffsetY: () => -40 }).id, 5);
  assert.strictEqual(geom.hitTestItems([scaledLine], [165, 160], { getItemOffsetY: () => -40 }), null);
});

// 6) 双模式橡皮擦：hitTestCircle + eraseItemWithCircle
check('hitTestCircle 保护 stamp 与空心框内部，且兼容放大笔迹精确边缘判定', () => {
  const stamp = { id: 1, type: 'stamp', x: 0, y: 0, w: 300, h: 300 };
  const rect = { id: 2, type: 'rect', style: 'clean', from: [0, 0], to: [200, 200], strokeWidth: 3 };
  const pen = { id: 3, type: 'pen', points: [[180, 160], [220, 160]], scale: 1.8 }; // 中心200，延伸至 200 ± 36 -> [164, 236]

  assert.strictEqual(geom.hitTestCircle(stamp, [150, 150], 30), false);
  assert.strictEqual(geom.hitTestCircle(rect, [100, 100], 30), false);
  assert.strictEqual(geom.hitTestCircle(rect, [10, 100], 15), true);
  // 模拟 browser-itemzoom：半径 10，(165,160) 命中，(145,160) 不命中
  assert.strictEqual(geom.hitTestCircle(pen, [165, 160], 10), true);
  assert.strictEqual(geom.hitTestCircle(pen, [145, 160], 10), false);
});

check('eraseItemWithCircle 精确模式将 pen 中段截断为 2 段、端点截短为 1 段、全擦删除、跳过 stamp', () => {
  let seq = 100;
  const allocId = () => seq++;
  const longPen = { id: 1, type: 'pen', color: 'red', strokeWidth: 4, points: [[0, 0], [50, 0], [100, 0], [150, 0], [200, 0]] };

  // 擦中段 (100, 0) 半径 20 -> 裂成 2 段：[0..~79] 和 [~121..200]
  const split = geom.eraseItemWithCircle(longPen, [100, 0], 20, { mode: 'precision', allocId });
  assert.strictEqual(split.action, 'split');
  assert.strictEqual(split.items.length, 2);
  assert.strictEqual(split.items[0].color, 'red');
  assert.strictEqual(split.items[0].strokeWidth, 4);
  assert.ok(split.items[0].points[split.items[0].points.length - 1][0] < 81);
  assert.ok(split.items[1].points[0][0] > 119);

  // 擦左端 (0, 0) 半径 30 -> 截短为 1 段
  const trim = geom.eraseItemWithCircle(longPen, [0, 0], 30, { mode: 'precision', allocId });
  assert.strictEqual(trim.action, 'split');
  assert.strictEqual(trim.items.length, 1);
  assert.ok(trim.items[0].points[0][0] > 28);

  // 整条覆盖 -> 删除
  const gone = geom.eraseItemWithCircle(longPen, [100, 0], 150, { mode: 'precision', allocId });
  assert.strictEqual(gone.action, 'delete');

  // 单点笔迹精确擦除
  const dot = { id: 2, type: 'pen', color: 'blue', points: [[50, 50]] };
  assert.strictEqual(geom.eraseItemWithCircle(dot, [55, 50], 10, { mode: 'precision', allocId }).action, 'delete');
  assert.strictEqual(geom.eraseItemWithCircle(dot, [80, 50], 10, { mode: 'precision', allocId }).action, 'unchanged');

  // line 精确截断为 2 段
  const line = { id: 3, type: 'line', style: 'clean', color: 'green', strokeWidth: 3, from: [0, 50], to: [200, 50] };
  const lineSplit = geom.eraseItemWithCircle(line, [100, 50], 25, { mode: 'precision', allocId });
  assert.strictEqual(lineSplit.action, 'split');
  assert.strictEqual(lineSplit.items.length, 2);
  assert.strictEqual(lineSplit.items[0].type, 'line');
  assert.ok(lineSplit.items[0].to[0] < 76 && lineSplit.items[1].from[0] > 124);

  // 带 scale 的 pen 精确擦除同步烘焙线宽
  const scaledPen = { id: 4, type: 'pen', color: 'red', strokeWidth: 4, points: [[50, 0], [150, 0]], scale: 2 };
  // 中心 (100, 0)，放大 2x 后变成 [0, 0] -> [200, 0]，线宽烘焙为 8
  const sp = geom.eraseItemWithCircle(scaledPen, [100, 0], 20, { mode: 'precision', allocId });
  assert.strictEqual(sp.action, 'split');
  assert.strictEqual(sp.items.length, 2);
  assert.strictEqual(sp.items[0].scale, 1);
  assert.strictEqual(sp.items[0].strokeWidth, 8);

  // stamp 保护
  const stamp = { id: 5, type: 'stamp', x: 0, y: 0, w: 200, h: 200 };
  assert.strictEqual(geom.eraseItemWithCircle(stamp, [100, 100], 30, { mode: 'precision', allocId }).action, 'unchanged');
  assert.strictEqual(geom.eraseItemWithCircle(stamp, [100, 100], 30, { mode: 'object', allocId }).action, 'unchanged');
});

// 7) bakeItemScale（含 note 同步 maxWidth）与控制点编辑
check('bakeItemScale 烘焙图形坐标与 note 的 size + maxWidth 并复位 scale=1', () => {
  const note = { id: 1, type: 'note', x: 100, y: 100, text: 'hello', size: 20, maxWidth: 200, rot: 0, scale: 1.5 };
  geom.bakeItemScale(note, { x: 100, y: 100, w: 100, h: 40 });
  assert.strictEqual(note.scale, 1);
  assert.strictEqual(note.size, 30);
  assert.strictEqual(note.maxWidth, 300);
  assert.ok(near(note.x, 75) && near(note.y, 90));

  const rect = { id: 2, type: 'rect', from: [100, 100], to: [200, 200], scale: 2 };
  geom.bakeItemScale(rect);
  assert.strictEqual(rect.scale, 1);
  assert.deepStrictEqual(rect.from, [50, 50]);
  assert.deepStrictEqual(rect.to, [250, 250]);

  const step = { id: 3, type: 'step', x: 100, y: 100, radius: 14, number: 1, scale: 1.5 };
  geom.bakeItemScale(step);
  assert.strictEqual(step.scale, 1);
  assert.strictEqual(step.radius, 21);
});

check('translateItem 与 resizeItemByHandle 正确处理端点、8 向、stamp 恒等比与 step 半径', () => {
  const arrow = { id: 1, type: 'arrow', from: [10, 10], to: [60, 10] };
  geom.translateItem(arrow, 15, -5);
  assert.deepStrictEqual(arrow.from, [25, 5]);
  assert.deepStrictEqual(arrow.to, [75, 5]);
  geom.resizeItemByHandle(arrow, 'end', [125, 15], { shiftKey: true, origItem: arrow });
  assert.ok(near(arrow.to[1], 5, 0.5)); // Shift 吸附 0°

  // stamp 恒等比缩放（2:1）
  const stamp = { id: 2, type: 'stamp', x: 100, y: 100, w: 200, h: 100, natW: 400, natH: 200 };
  const stampOrig = JSON.parse(JSON.stringify(stamp));
  geom.resizeItemByHandle(stamp, 'se', [200, 250], { origItem: stampOrig });
  assert.ok(near(stamp.w / stamp.h, 2, 0.02));
  assert.strictEqual(stamp.x, 100);
  assert.strictEqual(stamp.y, 100);

  // step 半径调整带 [10, 36] 钳制
  const step = { id: 3, type: 'step', x: 100, y: 100, radius: 14, number: 1 };
  geom.resizeItemByHandle(step, 'se', [200, 100], { origItem: step });
  assert.strictEqual(step.radius, 36);

  // pen 折线按新包围盒比例缩放
  const pen = { id: 4, type: 'pen', points: [[0, 0], [50, 25], [100, 50]] };
  const penOrig = JSON.parse(JSON.stringify(pen));
  geom.resizeItemByHandle(pen, 'se', [200, 100], { origItem: penOrig });
  assert.ok(near(pen.points[1][0], 100) && near(pen.points[1][1], 50));
  assert.ok(near(pen.points[2][0], 200) && near(pen.points[2][1], 100));
});

// 8) 选中态右上角圆圈红叉删除按钮定位（不与控制柄重叠、支持缩放抵消与旋转便签）
check('getSelectionSpec 返回右上角外侧 deleteBtn 且不与任何控制柄重叠', () => {
  const rect = { id: 1, type: 'rect', style: 'clean', from: [100, 80], to: [260, 180] };
  const rSpec = geom.getSelectionSpec(rect, { zoom: 1 });
  assert.ok(rSpec && rSpec.deleteBtn && Number.isFinite(rSpec.deleteBtn.x) && Number.isFinite(rSpec.deleteBtn.y));
  // 应落在右上角 (260, 80) 外侧
  assert.ok(rSpec.deleteBtn.x > 260 && rSpec.deleteBtn.y < 80);
  for (const h of rSpec.handles) {
    assert.ok(Math.hypot(rSpec.deleteBtn.x - h.x, rSpec.deleteBtn.y - h.y) >= 14);
  }

  // 两点线型对象同样不压住 start/end 端点控制柄
  const arrow = { id: 2, type: 'arrow', style: 'clean', from: [50, 120], to: [200, 60] };
  const aSpec = geom.getSelectionSpec(arrow, { zoom: 1 });
  assert.ok(aSpec && aSpec.deleteBtn);
  for (const h of aSpec.handles) {
    assert.ok(Math.hypot(aSpec.deleteBtn.x - h.x, aSpec.deleteBtn.y - h.y) >= 14);
  }

  // zoom=2 时逻辑偏移减半保持屏幕视觉距离恒定
  const zSpec = geom.getSelectionSpec(rect, { zoom: 2 });
  assert.ok(zSpec.deleteBtn.x - 260 < rSpec.deleteBtn.x - 260);
});

// 9) 全形状精确局部擦除（rect 无缝 C 形保留直角、ellipse 光滑弧段、arrow 擦尾/擦中/擦尖、直带 hl 截断）
check('eraseItemWithCircle 精确模式支持 rect/ellipse/arrow/直带 hl 局部截断而不整块消失', () => {
  let seq = 200;
  const allocId = () => seq++;

  // 9a) rect：擦底边中段 (100, 100) 半径 20 -> 闭合接缝无缝合并为 1 条连续 C 形 sharp pen，且不会整个消失
  const rect = { id: 1, type: 'rect', style: 'clean', color: 'blue', strokeWidth: 3, from: [0, 0], to: [200, 100] };
  const rRes = geom.eraseItemWithCircle(rect, [100, 100], 20, { mode: 'precision', allocId });
  assert.strictEqual(rRes.action, 'split');
  assert.strictEqual(rRes.items.length, 1);
  assert.strictEqual(rRes.items[0].type, 'pen');
  assert.strictEqual(rRes.items[0].sharp, true);
  assert.strictEqual(rRes.items[0].color, 'blue');
  assert.ok(geom.sharpPath(rRes.items[0].points).includes('L') && !geom.sharpPath(rRes.items[0].points).includes('Q'));

  // 9b) rect：擦左右两条边中段连续两下 -> 拆成上下 2 段
  const rLeft = geom.eraseItemWithCircle(rect, [0, 50], 15, { mode: 'precision', allocId });
  assert.strictEqual(rLeft.action, 'split');
  assert.strictEqual(rLeft.items.length, 1);
  const rBoth = geom.eraseItemWithCircle(rLeft.items[0], [200, 50], 15, { mode: 'precision', allocId });
  assert.strictEqual(rBoth.action, 'split');
  assert.strictEqual(rBoth.items.length, 2);

  // 9c) ellipse：擦顶部中段 (100, 0) 半径 18 -> 保留 1 条光滑开口弧段（sharp pen）
  const ell = { id: 2, type: 'ellipse', style: 'clean', color: 'green', strokeWidth: 3, from: [0, 0], to: [200, 100] };
  const eRes = geom.eraseItemWithCircle(ell, [100, 0], 18, { mode: 'precision', allocId });
  assert.strictEqual(eRes.action, 'split');
  assert.strictEqual(eRes.items.length, 1);
  assert.strictEqual(eRes.items[0].type, 'pen');
  assert.ok(eRes.items[0].points.length >= 20);

  // 9d) arrow 擦尾 -> 缩短为更短的完整 arrow（保留箭尖）
  const arrow = { id: 3, type: 'arrow', style: 'clean', color: 'red', strokeWidth: 4, from: [0, 50], to: [200, 50] };
  const aTail = geom.eraseItemWithCircle(arrow, [10, 50], 25, { mode: 'precision', allocId });
  assert.strictEqual(aTail.action, 'split');
  assert.strictEqual(aTail.items.length, 1);
  assert.strictEqual(aTail.items[0].type, 'arrow');
  assert.ok(aTail.items[0].from[0] > 30 && aTail.items[0].to[0] === 200);

  // 9e) arrow 擦中段 -> 尾段变 line，前段保留为带尖 arrow
  const aMid = geom.eraseItemWithCircle(arrow, [100, 50], 20, { mode: 'precision', allocId });
  assert.strictEqual(aMid.action, 'split');
  assert.strictEqual(aMid.items.length, 2);
  assert.ok(aMid.items.some((x) => x.type === 'line') && aMid.items.some((x) => x.type === 'arrow'));

  // 9f) arrow 擦箭尖 (200, 50) -> 箭尖消失，剩箭杆 line
  const aTip = geom.eraseItemWithCircle(arrow, [200, 50], 25, { mode: 'precision', allocId });
  assert.strictEqual(aTip.action, 'split');
  assert.strictEqual(aTip.items.length, 1);
  assert.strictEqual(aTip.items[0].type, 'line');
  assert.ok(aTip.items[0].to[0] < 180);

  // 9g) 直带 hl 擦中段 -> 拆为 2 条较短的直带 hl
  const hl = { id: 4, type: 'hl', color: 'amber', strokeWidth: 16, from: [0, 80], to: [200, 80] };
  const hMid = geom.eraseItemWithCircle(hl, [100, 80], 20, { mode: 'precision', allocId });
  assert.strictEqual(hMid.action, 'split');
  assert.strictEqual(hMid.items.length, 2);
  assert.strictEqual(hMid.items[0].type, 'hl');
  assert.strictEqual(hMid.items[1].type, 'hl');
});

console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
process.exit(fails === 0 ? 0 : 1);
