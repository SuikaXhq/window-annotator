// 区域截图选区器纯函数几何单测（纯 Node，无 Electron/DOM 依赖）。用法：node test/unit-snip-geom.js
'use strict';
const assert = require('assert');
const sg = require('../src/snip-geom');

let n = 0, fails = 0;
function check(name, fn) {
  n++;
  try { fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + (e.message || e)); }
}

// 1) projectWindowsToDisplay：多屏裁剪、异构原点平移、过滤极小交集、保持 Z 序
check('projectWindowsToDisplay 正确裁剪跨屏窗口并转换为显示器本地坐标', () => {
  const disp = { x: 1920, y: 0, width: 1280, height: 720 };
  const dipWindows = [
    { x: 1800, y: 100, width: 400, height: 300 }, // 跨屏，右侧落入本屏 [0..280, 100..400]
    { x: 100, y: 100, width: 500, height: 400 },  // 完全在另一屏，应过滤
    { x: 3190, y: 200, width: 100, height: 100 }, // 交集宽度仅 10 < 20，应过滤
    { x: 2100, y: 50, width: 500, height: 800 },  // 底部超屏，裁剪到 height=670
  ];
  const projected = sg.projectWindowsToDisplay(dipWindows, disp);
  assert.strictEqual(projected.length, 2);
  assert.deepStrictEqual(projected[0], { x: 0, y: 100, width: 280, height: 300 });
  assert.deepStrictEqual(projected[1], { x: 180, y: 50, width: 500, height: 670 });
});

// 2) hitTestWindow：Z 序顶层优先
check('hitTestWindow 重叠窗口优先命中 Z 序靠前的顶层窗口', () => {
  const wins = [
    { x: 100, y: 100, width: 200, height: 200 },
    { x: 50, y: 50, width: 400, height: 400 },
  ];
  assert.deepStrictEqual(sg.hitTestWindow(wins, 150, 150), wins[0]);
  assert.deepStrictEqual(sg.hitTestWindow(wins, 60, 60), wins[1]);
  assert.strictEqual(sg.hitTestWindow(wins, 10, 10), null);
});

// 3) normalizeRect：任意拖拽方向与屏内钳制
check('normalizeRect 支持反向拉框并钳制在屏幕边界内', () => {
  const r = sg.normalizeRect(300, 250, -40, 50, { width: 1280, height: 720 });
  assert.deepStrictEqual(r, { x: 0, y: 50, width: 300, height: 200 });
  const r2 = sg.normalizeRect(1000, 600, 1500, 900, { width: 1280, height: 720 });
  assert.deepStrictEqual(r2, { x: 1000, y: 600, width: 280, height: 120 });
});

// 4) moveSelectionRect：平移保持尺寸且钳制屏内
check('moveSelectionRect 平移选区并自动钳制在屏幕边界内', () => {
  const start = { x: 100, y: 100, width: 200, height: 150 };
  assert.deepStrictEqual(sg.moveSelectionRect(start, 50, -30, { width: 800, height: 600 }), { x: 150, y: 70, width: 200, height: 150 });
  assert.deepStrictEqual(sg.moveSelectionRect(start, -300, 800, { width: 800, height: 600 }), { x: 0, y: 450, width: 200, height: 150 });
});

// 5) resizeSelectionRect：8 个手柄微调与最小边钳制
check('resizeSelectionRect 正确处理单边、四角微调与最小尺寸钳制', () => {
  const start = { x: 100, y: 100, width: 200, height: 150 };
  const scr = { width: 800, height: 600 };

  assert.deepStrictEqual(sg.resizeSelectionRect(start, 'e', 50, 20, scr), { x: 100, y: 100, width: 250, height: 150 });
  assert.deepStrictEqual(sg.resizeSelectionRect(start, 'w', -40, 0, scr), { x: 60, y: 100, width: 240, height: 150 });
  assert.deepStrictEqual(sg.resizeSelectionRect(start, 'nw', -30, -20, scr), { x: 70, y: 80, width: 230, height: 170 });
  assert.deepStrictEqual(sg.resizeSelectionRect(start, 'se', 80, 90, scr), { x: 100, y: 100, width: 280, height: 240 });

  // 向右拖 w 超过对边时钳制最小 4px，不反转越界
  const clampedW = sg.resizeSelectionRect(start, 'w', 500, 0, scr, 4);
  assert.deepStrictEqual(clampedW, { x: 296, y: 100, width: 4, height: 150 });

  // 向左拖 w 越过屏幕左边界 0 时钳制在 0
  const clampedScreen = sg.resizeSelectionRect(start, 'nw', -300, -300, scr, 4);
  assert.deepStrictEqual(clampedScreen, { x: 0, y: 0, width: 300, height: 250 });
});

// 6) nudgeSelectionRect：方向键 1px / 10px 移动与钳制
check('nudgeSelectionRect 支持方向键 1px 与 Shift 10px 移动并防出屏', () => {
  const scr = { width: 800, height: 600 };
  assert.deepStrictEqual(sg.nudgeSelectionRect({ x: 10, y: 20, width: 100, height: 80 }, 'ArrowRight', 1, scr), { x: 11, y: 20, width: 100, height: 80 });
  assert.deepStrictEqual(sg.nudgeSelectionRect({ x: 5, y: 20, width: 100, height: 80 }, 'ArrowLeft', 10, scr), { x: 0, y: 20, width: 100, height: 80 });
  assert.deepStrictEqual(sg.nudgeSelectionRect({ x: 10, y: 515, width: 100, height: 80 }, 'ArrowDown', 10, scr), { x: 10, y: 520, width: 100, height: 80 });
  assert.deepStrictEqual(sg.nudgeSelectionRect({ x: 10, y: 20, width: 100, height: 80 }, 'ArrowUp', 1, scr), { x: 10, y: 19, width: 100, height: 80 });
});

// 7) placeMagnifier：四边越界自动翻转
check('placeMagnifier 默认右下，靠右靠下自动翻转避让', () => {
  const scr = { width: 1280, height: 720 };
  const panel = { width: 140, height: 184 };
  const normal = sg.placeMagnifier({ x: 200, y: 200 }, panel, scr, 18);
  assert.deepStrictEqual(normal, { x: 218, y: 218 });

  const bottomRight = sg.placeMagnifier({ x: 1240, y: 690 }, panel, scr, 18);
  assert.ok(bottomRight.x + panel.width <= scr.width - 8);
  assert.ok(bottomRight.y + panel.height <= scr.height - 8);
  assert.ok(bottomRight.x < 1240 - panel.width);
  assert.ok(bottomRight.y < 690 - panel.height);
});

// 8) placeActionBar：下方 -> 上方 -> 全屏内部右下角三级回退
check('placeActionBar 按下方、上方、选区内部右下角三级智能定位', () => {
  const scr = { width: 1280, height: 720 };
  const bar = { width: 220, height: 36 };

  // 常规：贴选区右下角下方
  const below = sg.placeActionBar({ x: 300, y: 200, width: 300, height: 200 }, bar, scr, 8);
  assert.deepStrictEqual(below, { x: 380, y: 408 });

  // 靠底：翻到选区上方
  const above = sg.placeActionBar({ x: 300, y: 480, width: 300, height: 220 }, bar, scr, 8);
  assert.deepStrictEqual(above, { x: 380, y: 436 });

  // 全屏选区：落入选区内部右下角
  const inside = sg.placeActionBar({ x: 0, y: 0, width: 1280, height: 720 }, bar, scr, 8);
  assert.deepStrictEqual(inside, { x: 1280 - 220 - 10, y: 720 - 36 - 10 });

  // 靠左窄选区：水平钳制不越出左边界 8px
  const leftClamp = sg.placeActionBar({ x: 10, y: 100, width: 60, height: 80 }, bar, scr, 8);
  assert.strictEqual(leftClamp.x, 8);
  assert.strictEqual(leftClamp.y, 188);
});

// 9) formatColor：HEX 大写与 RGB 格式
check('formatColor 正确输出大写 HEX 与标准 RGB 字符串', () => {
  assert.strictEqual(sg.formatColor(58, 122, 254, 'hex'), '#3A7AFE');
  assert.strictEqual(sg.formatColor(0, 15, 255, 'hex'), '#000FFF');
  assert.strictEqual(sg.formatColor(58, 122, 254, 'rgb'), 'rgb(58, 122, 254)');
});

console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
process.exit(fails === 0 ? 0 : 1);
