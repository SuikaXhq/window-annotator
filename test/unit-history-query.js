// 历史画布库纯逻辑查询、窗口匹配、包围盒归一化与自动淘汰单测（纯 Node）。
// 用法：node test/unit-history-query.js
'use strict';
const assert = require('assert');
const drawGeom = require('../src/draw-geom');
const hq = require('../src/history-query');

let n = 0, fails = 0;
function check(name, fn) {
  n++;
  try { fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + (e.message || e)); }
}

// 1) storeKey 解析与未读计数剥离
check('parseStoreKey 与 normalizeStoreTitle 正确剥离 .exe 与未读计数', () => {
  const p = hq.parseStoreKey('chrome.exe|设计评审 - Google Chrome');
  assert.strictEqual(p.exe, 'chrome.exe');
  assert.strictEqual(p.appName, 'chrome');
  assert.strictEqual(p.windowTitle, '设计评审 - Google Chrome');
  assert.strictEqual(hq.normalizeStoreTitle('(12+) 飞书文档'), '飞书文档');
  assert.strictEqual(hq.normalizeStoreTitle('(3) 收件箱'), '收件箱');
  assert.strictEqual(hq.normalizeStoreTitle('普通标题'), '普通标题');
});

// 2) 在线窗口多实例优先级匹配
check('matchWindowForStoreKey 按已挂 overlay > 非最小化 > 最小化精准匹配且不误串同 exe 异标题', () => {
  const key = 'notepad.exe|需求备忘.txt';
  const windows = [
    { hwnd: 100n, exe: 'notepad.exe', title: '另一个文件.txt', minimized: false },
    { hwnd: 101n, exe: 'NOTEPAD.EXE', title: '(2) 需求备忘.txt', minimized: true },
    { hwnd: 102n, exe: 'notepad.exe', title: '需求备忘.txt', minimized: false },
    { hwnd: 103n, exe: 'notepad.exe', title: '需求备忘.txt', minimized: true },
  ];
  // 无 overlay 时优先非最小化 102n
  const m1 = hq.matchWindowForStoreKey(key, windows, new Set());
  assert.ok(m1 && m1.hwnd === 102n);

  // 若 103n 已挂 overlay，优先 103n
  const m2 = hq.matchWindowForStoreKey(key, windows, new Set(['103']));
  assert.ok(m2 && m2.hwnd === 103n);

  // 仅剩最小化窗口时也能命中
  const m3 = hq.matchWindowForStoreKey(key, [windows[0], windows[1]], new Set());
  assert.ok(m3 && m3.hwnd === 101n);

  // 同 exe 不同标题绝不误匹配
  const m4 = hq.matchWindowForStoreKey(key, [windows[0]], new Set());
  assert.strictEqual(m4, null);
});

// 3) 多关键字筛选、类型/状态筛选统一口径与稳定排序
check('filterAndSort 与 countByKind 统一活跃/已归档口径并支持多词 AND 检索', () => {
  const list = [
    { id: 'b1', kind: 'board', status: 'pinned', isOpenOnDesktop: true, title: '架构草图', textPreview: '登录流程', updatedAt: 200, createdAt: 100 },
    { id: 'b2', kind: 'board', status: 'archived', isOpenOnDesktop: false, title: '接口清单', textPreview: '支付回调 签名', updatedAt: 300, createdAt: 90 },
    { id: 'i1', kind: 'image', status: 'pinned', isOpenOnDesktop: false, title: '未恢复贴图', textPreview: '', updatedAt: 350, createdAt: 80 }, // pinned 但未开，严禁混入 archived
    { id: 'i2', kind: 'image', status: 'archived', isOpenOnDesktop: false, title: '报错截图', textPreview: '502 gateway', updatedAt: 200, createdAt: 150 },
    { id: 'w1', kind: 'window', status: 'pinned', isOpenOnDesktop: false, windowOnline: true, title: '设计文档', appName: 'chrome', windowTitle: '设计文档', storeKey: 'chrome.exe|设计文档', textPreview: '核对字段', updatedAt: 250, createdAt: 70 },
    { id: 'w2', kind: 'window', status: 'pinned', isOpenOnDesktop: false, windowOnline: false, title: '离线代码', appName: 'Code', windowTitle: '离线代码', storeKey: 'Code.exe|离线代码', textPreview: '', updatedAt: 180, createdAt: 60 },
  ];

  const counts = hq.countByKind(list);
  assert.strictEqual(counts.all, 6);
  assert.strictEqual(counts.board, 2);
  assert.strictEqual(counts.image, 2);
  assert.strictEqual(counts.window, 2);
  assert.strictEqual(counts.active, 2); // b1 + w1
  assert.strictEqual(counts.archived, 2); // 仅 b2 + i2（不含未打开的 pinned i1 与 window）

  // 默认按 updatedAt 降序，同 updatedAt 按 createdAt 降序（i2 createdAt=150 > b1 createdAt=100）
  const allSorted = hq.filterAndSort(list, {});
  assert.deepStrictEqual(allSorted.map((x) => x.id), ['i1', 'b2', 'w1', 'i2', 'b1', 'w2']);

  // 已归档筛选与 count 完全一致
  const archivedOnly = hq.filterAndSort(list, { status: 'archived' });
  assert.deepStrictEqual(archivedOnly.map((x) => x.id), ['b2', 'i2']);

  // 活跃中筛选包含在线窗口标注与桌面活跃白板
  const activeOnly = hq.filterAndSort(list, { status: 'active' });
  assert.deepStrictEqual(activeOnly.map((x) => x.id), ['w1', 'b1']);

  // 多关键字 AND 搜索跨字段命中（chrome + 核对）
  const kwRes = hq.filterAndSort(list, { keyword: '  CHROME   核对 ' });
  assert.deepStrictEqual(kwRes.map((x) => x.id), ['w1']);
});

// 4) 全图元包围盒（含窄标尺左扩、XL 箭头、旋转缩放便签、step 外环、sketch 抖动）
check('computeItemsBounds 精确涵盖窄 ruler 文字、大箭尖、step 与旋转缩放 note', () => {
  const items = [
    { id: 1, type: 'ruler', color: 'red', from: [100, 100], to: [120, 110], scale: 1 }, // 宽 20 < 96 -> 左侧应外扩至 120 - 96 = 24，底部扩至 110 + 24 = 134
    { id: 2, type: 'arrow', color: 'blue', style: 'clean', width: 8, from: [200, 100], to: [300, 100] },
    { id: 3, type: 'step', color: 'green', x: 50, y: 200, radius: 14, number: 1 },
    { id: 4, type: 'note', color: 'neutral', x: 150, y: 150, text: '测试便签文字', size: 20, rot: 45, scale: 1.5 },
  ];
  const b = hq.computeItemsBounds(items, drawGeom);
  assert.ok(b);
  assert.ok(b.minX <= 24, `窄标尺左侧应预留尺寸标签空间，实际 minX=${b.minX}`);
  assert.ok(b.maxX >= 314, `XL 箭头右侧应包含箭尖余量，实际 maxX=${b.maxX}`);
  assert.ok(b.maxY >= 216, `step 底部应含半径+描边，实际 maxY=${b.maxY}`);
});

// 5) 窗口标注背景自动对比判定（解析 'white' 键名、排除 stamp、空集不误触深底）
check('detectWindowPreviewBg 仅在全纯白彩色笔迹时切深炭底，排除 stamp 与空集', () => {
  assert.strictEqual(hq.detectWindowPreviewBg([], drawGeom), '#ffffff');
  assert.strictEqual(hq.detectWindowPreviewBg([
    { id: 1, type: 'stamp', x: 0, y: 0, w: 50, h: 50, assetFile: 'assets/item_1.png' },
  ], drawGeom), '#ffffff');
  assert.strictEqual(hq.detectWindowPreviewBg([
    { id: 1, type: 'pen', color: 'white', points: [[0, 0], [50, 50]] },
    { id: 2, type: 'note', color: '#ffffff', x: 10, y: 10, text: '白字' },
    { id: 3, type: 'stamp', x: 0, y: 0, w: 30, h: 30, assetFile: 'assets/item_1.png' },
  ], drawGeom), '#1f2024');
  assert.strictEqual(hq.detectWindowPreviewBg([
    { id: 1, type: 'pen', color: 'white', points: [[0, 0], [50, 50]] },
    { id: 2, type: 'rect', color: 'red', from: [0, 0], to: [40, 40] },
  ], drawGeom), '#ffffff');
});

// 6) normalizeItemsForCanvas 紧凑预览 vs 转独立白板：剥离 roff0、超大内容烘焙等比不裁边、防矮工作区压扁
check('normalizeItemsForCanvas 剥离 roff0、超大内容等比烘焙不裁边并适配工作区初始 zoom', () => {
  // 模拟 4K 跨度窗口标注（3600 x 2000）转换至 1366x768 工作区（高 680）白板
  const hugeItems = [
    { id: 1, type: 'rect', style: 'clean', color: 'red', width: 4, from: [100, 100], to: [3700, 2100], roff0: 420 },
    { id: 2, type: 'note', style: 'clean', color: 'blue', x: 200, y: 200, text: '远端标注', size: 20, maxWidth: 320, roff0: 420 },
    { id: 3, type: 'step', color: 'green', x: 3650, y: 2050, radius: 14, number: 2, roff0: 100 },
  ];
  const res = hq.normalizeItemsForCanvas(hugeItems, {
    pad: 36,
    minWidth: 560,
    minHeight: 400,
    maxWidth: 2400,
    maxHeight: 1800,
    workArea: { x: 0, y: 0, width: 1280, height: 680 },
    minZoom: 0.35,
    isWindowPreview: false,
    drawGeom,
  });

  // 原输入不被原地篡改
  assert.strictEqual(hugeItems[0].roff0, 420);
  assert.strictEqual(hugeItems[0].from[0], 100);

  // 结果无 roff0，白板底色恒为纯白
  assert.strictEqual(res.bgColor, '#ffffff');
  assert.ok(res.items.every((it) => !('roff0' in it)));
  assert.ok(res.fitScale < 1, `超大内容应触发等比烘焙缩小，fitScale=${res.fitScale}`);

  // 归一化后所有对象严格落在 [0, canvasSize] 内绝不裁边
  const afterBounds = hq.computeItemsBounds(res.items, drawGeom);
  assert.ok(afterBounds.minX >= 0 && afterBounds.minY >= 0, `不得越过左上边界: ${JSON.stringify(afterBounds)}`);
  assert.ok(afterBounds.maxX <= res.canvasSize.width + 1 && afterBounds.maxY <= res.canvasSize.height + 1,
    `不得越过右下边界: bounds=${JSON.stringify(afterBounds)}, canvas=${JSON.stringify(res.canvasSize)}`);

  // 初始窗口尺寸严格适配工作区且不低于 minZoom
  assert.ok(res.zoom >= 0.35 && res.zoom <= 1);
  assert.ok(Math.round(res.canvasSize.width * res.zoom) <= 1280);
  assert.ok(Math.round(res.canvasSize.height * res.zoom) <= 680);

  // 紧凑预览模式：小标注不撑大到 560x400
  const tiny = [{ id: 1, type: 'rect', style: 'clean', color: 'red', from: [500, 300], to: [580, 350], roff0: 80 }];
  const preview = hq.normalizeItemsForCanvas(tiny, {
    pad: 28, minWidth: 240, minHeight: 150, maxWidth: 1600, maxHeight: 1200,
    isWindowPreview: true, drawGeom,
  });
  assert.strictEqual(preview.canvasSize.width, 240);
  assert.strictEqual(preview.canvasSize.height, 150);
  assert.strictEqual('roff0' in preview.items[0], false);
});

// 7) 自动淘汰策略标准化与安全边界求解
check('normalizeRetention 与 selectExpiredArchivedIds 严格保护 pinned/active/window 与缺时间戳项', () => {
  assert.deepStrictEqual(hq.normalizeRetention(null), { enabled: true, maxDays: 30, maxCount: 200 });
  assert.deepStrictEqual(hq.normalizeRetention({ enabled: false, maxDays: 999, maxCount: -5 }), { enabled: false, maxDays: 30, maxCount: 200 });
  assert.deepStrictEqual(hq.normalizeRetention({ enabled: true, maxDays: 7, maxCount: 50 }), { enabled: true, maxDays: 7, maxCount: 50 });

  const DAY = 86400000;
  const now = 1800000000000;
  const canvases = [
    { id: 'win_1', kind: 'window', status: 'pinned', updatedAt: now - 100 * DAY },        // 窗口标注绝不自动删
    { id: 'pin_1', kind: 'board', status: 'pinned', updatedAt: now - 100 * DAY },         // pinned 绝不自动删
    { id: 'act_1', kind: 'image', status: 'archived', updatedAt: now - 100 * DAY },       // activeIds 内绝不自动删
    { id: 'old_1', kind: 'board', status: 'archived', updatedAt: now - 40 * DAY },        // 超 30 天 -> 淘汰
    { id: 'new_1', kind: 'board', status: 'archived', updatedAt: now - 1 * DAY },         // 保留 (#1)
    { id: 'new_2', kind: 'image', status: 'archived', updatedAt: now - 2 * DAY },         // 保留 (#2)
    { id: 'new_3', kind: 'board', status: 'archived', updatedAt: now - 3 * DAY },         // 超 maxCount=2 -> 淘汰
    { id: 'nots_1', kind: 'board', status: 'archived' },                                  // 缺时间戳：阶段一不误判过期，但阶段二排最末被 maxCount=2 淘汰
  ];

  // 仅按天数（maxCount=0）：old_1 被删，nots_1 缺时间戳不被天数误杀
  const byDaysOnly = hq.selectExpiredArchivedIds(canvases, { enabled: true, maxDays: 30, maxCount: 0 }, { now, activeIds: new Set(['act_1']) });
  assert.deepStrictEqual(byDaysOnly, ['old_1']);

  // 天数 + 条数联合（maxDays=30, maxCount=2）
  const combined = hq.selectExpiredArchivedIds(canvases, { enabled: true, maxDays: 30, maxCount: 2 }, { now, activeIds: new Set(['act_1']) });
  assert.deepStrictEqual(combined.sort(), ['new_3', 'nots_1', 'old_1']);

  // 总开关关闭不删任何项
  assert.deepStrictEqual(hq.selectExpiredArchivedIds(canvases, { enabled: false, maxDays: 7, maxCount: 1 }, { now }), []);
});

console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
process.exit(fails === 0 ? 0 : 1);
