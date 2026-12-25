// 可逆 Undo/Redo 命令事务栈单测（纯 Node）。用法：node test/unit-draw-history.js
'use strict';
const assert = require('assert');
const { createHistory } = require('../src/draw-history');

let n = 0, fails = 0;
function check(name, fn) {
  n++;
  try { fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + (e.message || e)); }
}

// 1) add / del / update / clear 往返幂等性
check('add/update/del/clear 支持完整 Undo 与 Redo 往返幂等', () => {
  const h = createHistory({ maxSteps: 50 });
  let items = [];

  const a = { id: 1, type: 'line', style: 'clean', color: 'red', from: [0, 0], to: [100, 0] };
  items.push(JSON.parse(JSON.stringify(a)));
  h.push({ op: 'add', item: a, index: 0 });
  assert.strictEqual(h.canUndo(), true);
  assert.strictEqual(h.canRedo(), false);

  const b = { id: 2, type: 'step', color: 'blue', x: 50, y: 50, radius: 14, number: 1 };
  items.push(JSON.parse(JSON.stringify(b)));
  h.push({ op: 'add', item: b, index: 1 });

  // update a
  const aBefore = JSON.parse(JSON.stringify(items[0]));
  items[0].color = 'green';
  items[0].to = [150, 0];
  h.push({ op: 'update', id: 1, before: aBefore, after: items[0] });

  // del b (index 1)
  const bRemoved = items.splice(1, 1)[0];
  h.push({ op: 'del', item: bRemoved, index: 1 });

  // clear
  const beforeClear = JSON.parse(JSON.stringify(items));
  items = [];
  h.push({ op: 'clear', items: beforeClear });

  // Undo clear -> 救回 [a(green)]
  let r = h.undo(items);
  assert.strictEqual(r.changed, true);
  items = r.items;
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].color, 'green');
  assert.strictEqual(h.canRedo(), true);

  // Undo del -> 救回 b 到 index 1
  items = h.undo(items).items;
  assert.strictEqual(items.length, 2);
  assert.strictEqual(items[1].id, 2);

  // Undo update -> a 变回 red, to=[100,0]
  items = h.undo(items).items;
  assert.strictEqual(items[0].color, 'red');
  assert.deepStrictEqual(items[0].to, [100, 0]);

  // Redo update -> del -> clear 完整复现
  items = h.redo(items).items;
  assert.strictEqual(items[0].color, 'green');
  items = h.redo(items).items;
  assert.strictEqual(items.length, 1);
  items = h.redo(items).items;
  assert.strictEqual(items.length, 0);
  assert.strictEqual(h.canRedo(), false);
});

// 2) 新操作清空 redoStack
check('Undo 后压入新操作自动清空 redoStack', () => {
  const h = createHistory();
  let items = [{ id: 1, type: 'pen', points: [[0, 0], [10, 10]] }];
  h.push({ op: 'add', item: items[0], index: 0 });
  items = h.undo(items).items;
  assert.strictEqual(h.canRedo(), true);

  const c = { id: 2, type: 'pen', points: [[5, 5], [20, 20]] };
  items.push(c);
  h.push({ op: 'add', item: c, index: 0 });
  assert.strictEqual(h.canRedo(), false);
});

// 3) mergeKey 400ms 窗口合并与无 mergeKey 逐级入栈（兼容单条滚轮缩放）
check('mergeKey 在 400ms 内合并 update，超窗或无 mergeKey 独立入栈', () => {
  const h = createHistory();
  let items = [{ id: 1, type: 'note', x: 10, y: 10, size: 19, text: 'a', scale: 1 }];

  // 400ms 内同 mergeKey 连续微调合并成 1 条
  h.push({ op: 'update', id: 1, before: { ...items[0], x: 10 }, after: { ...items[0], x: 11 }, mergeKey: 'nudge:1', ts: 1000 });
  h.push({ op: 'update', id: 1, before: { ...items[0], x: 11 }, after: { ...items[0], x: 12 }, mergeKey: 'nudge:1', ts: 1200 });
  h.push({ op: 'update', id: 1, before: { ...items[0], x: 12 }, after: { ...items[0], x: 13 }, mergeKey: 'nudge:1', ts: 1350 });
  assert.strictEqual(h.counts().undo, 1);
  items[0].x = 13;
  items = h.undo(items).items;
  assert.strictEqual(items[0].x, 10);

  // 无 mergeKey（滚轮缩放）连续 2 次必须独立入栈，2 次 Undo 逐级回退
  h.push({ op: 'update', id: 1, before: { ...items[0], scale: 1 }, after: { ...items[0], scale: 1.08 } });
  h.push({ op: 'update', id: 1, before: { ...items[0], scale: 1.08 }, after: { ...items[0], scale: 1.16 } });
  assert.strictEqual(h.counts().undo, 2);
  items[0].scale = 1.16;
  items = h.undo(items).items;
  assert.strictEqual(items[0].scale, 1.08);
  items = h.undo(items).items;
  assert.strictEqual(items[0].scale, 1);
});

// 4) replace 原子事务（精确橡皮擦 1 笔切段 + 跨位置删除的精确索引双射可逆）
check('replace 事务精确还原跨位置删除与切分片段的 Z 序及数据', () => {
  const h = createHistory();
  const A = { id: 1, type: 'pen', points: [[0, 0], [100, 0]] };
  const B = { id: 2, type: 'rect', from: [10, 10], to: [40, 40] };
  const C = { id: 3, type: 'step', x: 60, y: 60, radius: 14, number: 1 };
  const D = { id: 4, type: 'note', x: 80, y: 80, text: 'keep' };
  const A1 = { id: 10, type: 'pen', points: [[0, 0], [30, 0]] };
  const A2 = { id: 11, type: 'pen', points: [[70, 0], [100, 0]] };

  // 原序 [A(0), B(1), C(2), D(3)] -> 切分 A 为 A1,A2 并删 C -> [A1(0), A2(1), B(2), D(3)]
  let items = [A1, A2, B, D].map((x) => JSON.parse(JSON.stringify(x)));
  h.push({
    op: 'replace',
    removed: [{ item: A, index: 0 }, { item: C, index: 2 }],
    added: [{ item: A1, index: 0 }, { item: A2, index: 1 }],
  });

  // 1 次 Undo 完整恢复 [A, B, C, D]
  items = h.undo(items).items;
  assert.deepStrictEqual(items.map((x) => x.id), [1, 2, 3, 4]);

  // 1 次 Redo 完整复现 [A1, A2, B, D]
  items = h.redo(items).items;
  assert.deepStrictEqual(items.map((x) => x.id), [10, 11, 2, 4]);
});

// 5) shiftAll 同步平移 undoStack 和 redoStack 中所有事务坐标（含 replace）
check('shiftAll 同步平移 undoStack 与 redoStack（含 replace）全部坐标', () => {
  const h = createHistory();
  const shift = (it, dx, dy) => {
    if (it.from) it.from = [it.from[0] + dx, it.from[1] + dy];
    if (it.to) it.to = [it.to[0] + dx, it.to[1] + dy];
    if (it.points) it.points = it.points.map(([x, y]) => [x + dx, y + dy]);
    if (typeof it.x === 'number') { it.x += dx; it.y += dy; }
  };

  let items = [{ id: 1, type: 'step', x: 10, y: 20, radius: 14, number: 1 }];
  h.push({ op: 'add', item: items[0], index: 0 });
  const p = { id: 2, type: 'pen', points: [[0, 0], [50, 0]] };
  const p1 = { id: 3, type: 'pen', points: [[0, 0], [15, 0]] };
  items.push(p1);
  h.push({ op: 'replace', removed: [{ item: p, index: 1 }], added: [{ item: p1, index: 1 }] });

  // 先撤销一次使 redoStack 非空
  items = h.undo(items).items;
  // 扩纸平移 (+30, +40)
  items.forEach((it) => shift(it, 30, 40));
  h.shiftAll(30, 40, shift);

  // Redo 应拿到平移后的 p1: [30,40]->[45,40]
  items = h.redo(items).items;
  assert.deepStrictEqual(items[1].points, [[30, 40], [45, 40]]);

  // 再 Undo 两次：撤销 replace 还原 p(2)，再撤销 add(1) 剩下原本未入栈的 p(2)（坐标同样平移）
  items = h.undo(items).items;
  items = h.undo(items).items;
  assert.strictEqual(items.length, 1);
  assert.strictEqual(items[0].id, 2);
  assert.deepStrictEqual(items[0].points, [[30, 40], [80, 40]]);
  items = h.redo(items).items;
  assert.strictEqual(items[0].x, 40);
  assert.strictEqual(items[0].y, 60);
});

// 6) maxSteps 容量裁剪与 reset
check('超出 maxSteps 丢弃最旧记录，reset 清空双栈', () => {
  const h = createHistory({ maxSteps: 3 });
  for (let i = 1; i <= 5; i++) {
    h.push({ op: 'add', item: { id: i, type: 'step', x: i, y: i, radius: 14, number: i }, index: i - 1 });
  }
  assert.strictEqual(h.counts().undo, 3);
  h.reset();
  assert.strictEqual(h.canUndo(), false);
  assert.strictEqual(h.canRedo(), false);
});

console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
process.exit(fails === 0 ? 0 : 1);
