// 可配置全局快捷键模块单测（纯 Node，注入 mock settings & globalShortcut）。用法：node test/unit-hotkeys.js
'use strict';
const assert = require('assert');
const { createHotkeys, validateAccelerator, normalizeAccelerator } = require('../src/hotkeys');

let n = 0, fails = 0;
function check(name, fn) {
  n++;
  try { fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + (e.message || e)); }
}

function makeEnv({ initialHotkeys = {}, blocked = [] } = {}) {
  const store = { hotkeys: { ...initialHotkeys } };
  const settings = {
    get: (k, dflt) => (store[k] === undefined ? dflt : store[k]),
    set: (k, v) => { store[k] = v; },
  };
  const blockedSet = new Set(blocked);
  const registered = new Map();
  const globalShortcut = {
    register(acc, fn) {
      if (blockedSet.has(acc) || registered.has(acc)) return false;
      registered.set(acc, fn);
      return true;
    },
    unregister(acc) { registered.delete(acc); },
    unregisterAll() { registered.clear(); },
  };
  const triggered = [];
  const actions = {
    annotate: () => triggered.push('annotate'),
    newBoard: () => triggered.push('newBoard'),
    regionShot: () => triggered.push('regionShot'),
    pastePin: () => triggered.push('pastePin'),
    history: () => triggered.push('history'),
    visibility: () => triggered.push('visibility'),
    quit: () => triggered.push('quit'),
  };
  let changeCount = 0;
  const hk = createHotkeys({ settings, globalShortcut, actions, onChanged: () => { changeCount++; } });
  return { hk, store, blockedSet, registered, triggered, getChangeCount: () => changeCount };
}

// 1) 格式归一化与校验
check('格式校验：允许修饰键+主键、允许裸 F5-F12、允许空串禁用', () => {
  assert.strictEqual(normalizeAccelerator('ctrl+alt+n'), 'Control+Alt+N');
  assert.strictEqual(validateAccelerator('Control+Alt+N').ok, true);
  assert.strictEqual(validateAccelerator('F8').ok, true);
  assert.strictEqual(validateAccelerator('').ok, true);
});

check('格式校验：拒绝无修饰键字母/数字以及裸 F1-F4', () => {
  assert.strictEqual(validateAccelerator('A').ok, false);
  assert.strictEqual(validateAccelerator('F1').ok, false);
  assert.strictEqual(validateAccelerator('F2').ok, false);
  assert.strictEqual(validateAccelerator('F3').ok, false);
  assert.strictEqual(validateAccelerator('F4').ok, false);
  assert.strictEqual(validateAccelerator('Control+Alt').ok, false);
});

// 2) 冷启动注册：全部 7 个活跃快捷键均已向 OS 注册（含历史画布库 Control+Alt+L）
check('冷启动注册全部 7 个活跃快捷键（含区域截图、剪贴板贴图与历史画布库）', () => {
  const { hk, registered } = makeEnv();
  hk.registerAll();
  assert.strictEqual(registered.size, 7);
  assert.strictEqual(hk.getActiveKey('annotate'), 'Control+Alt+A');
  assert.strictEqual(hk.getActiveKey('newBoard'), 'Control+Alt+N');
  assert.strictEqual(hk.getActiveKey('regionShot'), 'Control+Alt+S');
  assert.strictEqual(hk.getActiveKey('pastePin'), 'Control+Alt+V');
  assert.strictEqual(hk.getActiveKey('history'), 'Control+Alt+L');
  assert.strictEqual(hk.getActiveKey('visibility'), 'Control+Alt+H');
  assert.strictEqual(hk.getActiveKey('quit'), 'Control+Alt+Q');
});

// 3) 冷启动优先注册自定义项，默认回退链自动跳过已被自定义项占用的键
check('冷启动默认回退链避让用户自定义活跃快捷键', () => {
  // Control+Alt+A 被外部占用；用户又把 newBoard 自定义为 annotate 的第一备用键 Control+Alt+W
  const { hk } = makeEnv({
    initialHotkeys: { newBoard: 'Control+Alt+W' },
    blocked: ['Control+Alt+A'],
  });
  hk.registerAll();
  assert.strictEqual(hk.getActiveKey('newBoard'), 'Control+Alt+W');
  // annotate 应跳过 Control+Alt+A（外部占用）和 Control+Alt+W（被 newBoard 自定义占用），落到 Control+Shift+Alt+A
  assert.strictEqual(hk.getActiveKey('annotate'), 'Control+Shift+Alt+A');
});

// 4) 录键暂停与恢复协议
check('pause 临时卸载所有热键，resume 恢复全部活跃热键', () => {
  const { hk, registered } = makeEnv();
  hk.registerAll();
  assert.strictEqual(registered.size, 7);
  hk.pause();
  assert.strictEqual(registered.size, 0);
  hk.resume();
  assert.strictEqual(registered.size, 7);
});

// 5) 自身重录、禁用空串、活跃冲突
check('重录自身相同热键视为成功且恢复全局监听', () => {
  const { hk, registered } = makeEnv();
  hk.registerAll();
  hk.pause();
  const res = hk.setHotkey('newBoard', 'Control+Alt+N');
  assert.strictEqual(res.ok, true);
  assert.strictEqual(registered.size, 7);
});

check('空字符串禁用多个动作不触发内部冲突', () => {
  const { hk, registered } = makeEnv();
  hk.registerAll();
  assert.strictEqual(hk.setHotkey('newBoard', '').ok, true);
  assert.strictEqual(hk.setHotkey('visibility', '').ok, true);
  assert.strictEqual(hk.getActiveKey('newBoard'), null);
  assert.strictEqual(hk.getActiveKey('visibility'), null);
  assert.strictEqual(registered.size, 5);
});

check('活跃动作与另一活跃动作冲突时拒绝修改且保持原绑定', () => {
  const { hk, registered, store } = makeEnv();
  hk.registerAll();
  hk.pause();
  const res = hk.setHotkey('newBoard', 'Control+Alt+A');
  assert.strictEqual(res.ok, false);
  assert.ok(/标注当前窗口/.test(res.error));
  assert.strictEqual(hk.getActiveKey('newBoard'), 'Control+Alt+N');
  assert.strictEqual(store.hotkeys.newBoard, undefined);
  assert.strictEqual(registered.size, 7); // 处理完已 resume
});

check('history 正式激活后与其他动作冲突会拒绝修改并保留历史画布库绑定', () => {
  const { hk, store } = makeEnv();
  hk.registerAll();
  hk.pause();
  const res = hk.setHotkey('newBoard', 'Control+Alt+L');
  assert.strictEqual(res.ok, false);
  assert.ok(/历史画布库/.test(res.error));
  assert.strictEqual(hk.getActiveKey('history'), 'Control+Alt+L');
  assert.strictEqual(store.hotkeys.history, undefined);
});

// 6) OS 外部占用：确定性回滚原绑定、不写入磁盘，并恢复全部热键
check('外部占用导致注册失败时确定性回滚旧热键且不写盘', () => {
  const { hk, registered, store, blockedSet } = makeEnv();
  hk.registerAll();
  blockedSet.add('Control+Alt+K');
  hk.pause();
  const res = hk.setHotkey('newBoard', 'Control+Alt+K');
  assert.strictEqual(res.ok, false);
  assert.ok(/占用/.test(res.error));
  assert.strictEqual(hk.getActiveKey('newBoard'), 'Control+Alt+N');
  assert.strictEqual(store.hotkeys.newBoard, undefined);
  assert.strictEqual(registered.has('Control+Alt+N'), true);
  assert.strictEqual(registered.size, 7);
});

// 7) 一键恢复默认
check('resetAll 清空自定义配置并恢复默认绑定', () => {
  const { hk, store } = makeEnv({ initialHotkeys: { newBoard: 'Control+Alt+P' } });
  hk.registerAll();
  assert.strictEqual(hk.getActiveKey('newBoard'), 'Control+Alt+P');
  const res = hk.resetAll();
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(store.hotkeys, {});
  assert.strictEqual(hk.getActiveKey('newBoard'), 'Control+Alt+N');
});

console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
process.exit(fails === 0 ? 0 : 1);
