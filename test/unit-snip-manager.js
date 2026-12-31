// 多屏定格截图管理器单元测试（纯 Node 依赖注入，覆盖防重入、取消竞态、多屏锁定与无损裁剪分发）。
// 用法：node test/unit-snip-manager.js
'use strict';
const assert = require('assert');
const { EventEmitter } = require('events');
const shotGeom = require('../src/shot-geom');
const snipGeom = require('../src/snip-geom');
const { createSnipManager } = require('../src/snip-manager');

let n = 0, fails = 0;
async function check(name, fn) {
  n++;
  try { await fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + ((e && e.stack) || e)); }
}

function makeFakeImage(width, height, label = 'img') {
  return {
    isEmpty: () => false,
    getSize: () => ({ width, height }),
    toDataURL: () => `data:image/png;base64,${label}`,
    toPNG: () => Buffer.from(label),
    crop(rect) {
      return makeFakeImage(rect.width, rect.height, `${label}_crop_${rect.x}_${rect.y}_${rect.width}_${rect.height}`);
    },
  };
}

function makeEnv({ displays, captureImpl, screenCapture, getUiTheme, winList = [] } = {}) {
  const createdWins = [];
  let hwndSeq = 1000n;
  class FakeBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.bounds = { x: opts.x, y: opts.y, width: opts.width, height: opts.height };
      this.destroyed = false;
      this.shown = false;
      this.focused = false;
      this.minSizeCalls = [];
      this.boundsCalls = [];
      this.sent = [];
      this._hwnd = hwndSeq++;
      this.webContents = new EventEmitter();
      this.webContents.isDestroyed = () => this.destroyed;
      this.webContents.send = (ch, payload) => { this.sent.push([ch, payload]); };
      createdWins.push(this);
    }
    setAlwaysOnTop() {}
    setMenu() {}
    setMinimumSize(w, h) { this.minSizeCalls.push([w, h]); }
    setBounds(b) { this.bounds = { ...b }; this.boundsCalls.push({ ...b }); }
    show() { this.shown = true; }
    showInactive() { this.shown = true; this.focused = false; }
    focus() { this.focused = true; }
    isDestroyed() { return this.destroyed; }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.emit('closed');
    }
    getNativeWindowHandle() {
      const buf = Buffer.alloc(8);
      buf.writeBigInt64LE(this._hwnd, 0);
      return buf;
    }
    loadFile() {
      // 由测试按需触发 did-finish-load
    }
  }

  const allDisplays = displays || [
    { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, size: { width: 1920, height: 1080 }, scaleFactor: 1.5 },
    { id: 2, bounds: { x: 1920, y: 0, width: 1280, height: 720 }, size: { width: 1280, height: 720 }, scaleFactor: 1 },
  ];

  const screen = {
    getAllDisplays: () => allDisplays,
    getCursorScreenPoint: () => ({ x: 200, y: 200 }),
    getDisplayNearestPoint: () => allDisplays[0],
    screenToDipRect: (_win, r) => ({ ...r }),
  };

  let captureCalls = 0;
  const desktopCapturer = {
    getSources: async (opts) => {
      captureCalls++;
      if (captureImpl) return captureImpl(opts);
      return [
        { display_id: '1', thumbnail: makeFakeImage(2880, 1620, 'd1') },
        { display_id: '2', thumbnail: makeFakeImage(1280, 720, 'd2') },
      ];
    },
  };

  const copiedImages = [];
  const copiedTexts = [];
  const savedShots = [];
  const pinCalls = [];
  const notices = [];
  const clipboard = {
    writeImage: (img) => copiedImages.push(img),
    writeText: (tx) => copiedTexts.push(tx),
  };
  const win32 = {
    same: (a, b) => BigInt(a) === BigInt(b),
    enumVisibleWindows: () => winList,
  };
  const pinManager = {
    createImagePin: (opts) => { pinCalls.push(opts); return { id: 'pin1' }; },
  };
  const mgr = createSnipManager({
    BrowserWindow: FakeBrowserWindow,
    screen,
    desktopCapturer,
    screenCapture,
    clipboard,
    win32,
    shotGeom,
    snipGeom,
    pinManager,
    snipHtmlPath: '/fake/snip.html',
    saveShotImage: (img) => { savedShots.push(img); return 'C:\\shots\\WA_1.png'; },
    notifySavedShot: (file, region) => notices.push(['saved', file, region]),
    notify: (opts) => { notices.push(['notify', opts]); return { show() {} }; },
    getWindowFilterHwnds: () => ({ excludeHwnds: [999n], includeHwnds: [888n] }),
    getUiTheme,
  });

  return {
    mgr, createdWins, copiedImages, copiedTexts, savedShots, pinCalls, notices,
    getCaptureCalls: () => captureCalls,
  };
}

(async () => {
  // 1) 并发防重入 + 多屏创建 + snip-ready 设 minSize(1,1) 与精确 setBounds
  await check('start() 并发防重入，按屏创建定格窗并在 snip-ready 时安全聚焦光标屏', async () => {
    let releaseCapture;
    const captureGate = new Promise((r) => { releaseCapture = r; });
    const env = makeEnv({
      captureImpl: async (opts) => {
        // 应取跨屏最大物理分辨率 2880x1620
        assert.strictEqual(opts.thumbnailSize.width, 2880);
        assert.strictEqual(opts.thumbnailSize.height, 1620);
        await captureGate;
        return [
          { display_id: '1', thumbnail: makeFakeImage(2880, 1620, 'd1') },
          { display_id: '2', thumbnail: makeFakeImage(1280, 720, 'd2') },
        ];
      },
      winList: [{ hwnd: 55n, rect: { x: 100, y: 100, width: 600, height: 400 }, className: 'Chrome' }],
    });

    const p1 = env.mgr.start();
    const p2 = env.mgr.start(); // 重入应立即被忽略
    assert.strictEqual(env.mgr.isActive(), true);
    releaseCapture();
    await Promise.all([p1, p2]);

    assert.strictEqual(env.getCaptureCalls(), 1);
    assert.strictEqual(env.createdWins.length, 2);
    assert.strictEqual(env.mgr.isOwnWindow(env.createdWins[0]._hwnd), true);

    // 模拟加载完成并发送 snip-ready
    env.createdWins.forEach((w) => w.webContents.emit('did-finish-load'));
    const init1 = env.createdWins[0].sent.find((s) => s[0] === 'snip-init');
    assert.ok(init1 && init1[1].displayId === 1 && init1[1].windows.length >= 2); // 1 窗口 + 1 整屏兜底

    env.mgr.handleReady(env.createdWins[0].webContents, { displayId: 1 });
    env.mgr.handleReady(env.createdWins[1].webContents, { displayId: 2 });
    assert.deepStrictEqual(env.createdWins[0].minSizeCalls[0], [1, 1]);
    assert.strictEqual(env.createdWins[0].shown, true);
    assert.strictEqual(env.createdWins[0].focused, true);
    assert.strictEqual(env.createdWins[1].shown, true);
    assert.strictEqual(env.createdWins[1].focused, false);

    env.mgr.cancel();
    assert.strictEqual(env.mgr.isActive(), false);
    assert.ok(env.createdWins.every((w) => w.isDestroyed()));
  });

  // 2) 异步抓屏期间被 cancel()：返回后不建窗、不留孤儿窗
  await check('异步抓屏期间调用 cancel() 时竞态中止且绝不建窗', async () => {
    let releaseCapture;
    const captureGate = new Promise((r) => { releaseCapture = r; });
    const env = makeEnv({
      captureImpl: async () => {
        await captureGate;
        return [{ display_id: '1', thumbnail: makeFakeImage(2880, 1620, 'd1') }];
      },
    });
    const p = env.mgr.start();
    env.mgr.cancel();
    releaseCapture();
    await p;
    assert.strictEqual(env.mgr.isActive(), false);
    assert.strictEqual(env.createdWins.length, 0);
  });

  // 3) 多屏悬停焦点切换 + 双向锁定/解锁广播
  await check('多屏锁定广播 snip-lock-state 给其余屏，解锁后恢复自由悬停', async () => {
    const env = makeEnv();
    await env.mgr.start();
    env.createdWins.forEach((w) => w.webContents.emit('did-finish-load'));

    // 悬停到屏 2 -> 焦点切至屏 2，屏 1 收到 clear-hover
    env.mgr.handleHoverDisplay(env.createdWins[1].webContents, { displayId: 2 });
    assert.strictEqual(env.createdWins[1].focused, true);
    assert.ok(env.createdWins[0].sent.some((s) => s[0] === 'snip-clear-hover'));

    // 屏 2 进入拉框锁定 -> 屏 1 收到 snip-lock-state { locked: true }
    env.mgr.handleLockDisplay(env.createdWins[1].webContents, { displayId: 2 });
    assert.ok(env.createdWins[0].sent.some((s) => s[0] === 'snip-lock-state' && s[1].locked === true));

    // 锁定期间屏 1 悬停应被忽略
    env.createdWins[0].focused = false;
    env.mgr.handleHoverDisplay(env.createdWins[0].webContents, { displayId: 1 });
    assert.strictEqual(env.createdWins[0].focused, false);

    // 屏 2 解锁 -> 屏 1 收到 snip-lock-state { locked: false }
    env.mgr.handleUnlockDisplay(env.createdWins[1].webContents, { displayId: 2 });
    assert.ok(env.createdWins[0].sent.some((s) => s[0] === 'snip-lock-state' && s[1].locked === false));

    env.mgr.cancel();
  });

  // 4) snip-copy-color 写剪贴板不退出；snip-action 分别执行 pin / copy / save 并无损裁剪
  await check('snip-copy-color 不退出选区；snip-action(pin/copy/save) 正确无损裁剪与分发', async () => {
    const env = makeEnv();
    await env.mgr.start();
    env.mgr.handleCopyColor({ text: '#3A7AFE' });
    assert.deepStrictEqual(env.copiedTexts, ['#3A7AFE']);
    assert.strictEqual(env.mgr.isActive(), true);

    // 过小选区 (< 4px) 忽略
    env.mgr.handleAction({ displayId: 1, action: 'pin', rect: { x: 10, y: 10, width: 3, height: 10 } });
    assert.strictEqual(env.mgr.isActive(), true);
    assert.strictEqual(env.pinCalls.length, 0);

    // 在 1.5x DPI 屏 1 选 200x100 DIP -> 物理应裁 300x150，且先关闭所有选区窗再调 createImagePin
    env.mgr.handleAction({ displayId: 1, action: 'pin', rect: { x: 100, y: 200, width: 200, height: 100 } });
    assert.strictEqual(env.mgr.isActive(), false);
    assert.ok(env.createdWins.every((w) => w.isDestroyed()));
    assert.strictEqual(env.pinCalls.length, 1);
    assert.deepStrictEqual(env.pinCalls[0].image.getSize(), { width: 300, height: 150 });
    assert.deepStrictEqual(env.pinCalls[0].preferredBounds, { x: 100, y: 200, width: 200, height: 100 });
    assert.strictEqual(env.pinCalls[0].inactive, false);

    // copy 路径
    await env.mgr.start();
    env.mgr.handleAction({ displayId: 2, action: 'copy', rect: { x: 20, y: 30, width: 100, height: 80 } });
    assert.strictEqual(env.copiedImages.length, 1);
    assert.deepStrictEqual(env.copiedImages[0].getSize(), { width: 100, height: 80 });

    // save 路径
    await env.mgr.start();
    env.mgr.handleAction({ displayId: 2, action: 'save', rect: { x: 20, y: 30, width: 120, height: 60 } });
    assert.strictEqual(env.savedShots.length, 1);
    assert.deepStrictEqual(env.savedShots[0].getSize(), { width: 120, height: 60 });
    assert.ok(env.notices.some((it) => it[0] === 'saved' && it[2] === true));
  });

  // 5) 抓屏异常安全清理并通知
  await check('desktopCapturer 异常时释放会话且发错误通知', async () => {
    const env = makeEnv({
      captureImpl: async () => { throw new Error('系统拒绝截屏'); },
    });
    await env.mgr.start();
    assert.strictEqual(env.mgr.isActive(), false);
    assert.strictEqual(env.createdWins.length, 0);
    assert.ok(env.notices.some((it) => it[0] === 'notify' && /截屏/.test(it[1].body)));
  });

  // 6) 注入 screenCapture 优先接管抓屏，并透传 uiTheme 与热广播 setTheme
  await check('注入 screenCapture 接管抓屏，snip-init 携带 uiTheme 且 setTheme 实时广播', async () => {
    let scCalls = 0;
    const env = makeEnv({
      getUiTheme: () => 'simple',
      screenCapture: {
        async captureDisplays(displays) {
          scCalls++;
          const m = new Map();
          for (const d of displays) m.set(d.id, { display: d, image: makeFakeImage(1280, 720, 'gdi_' + d.id) });
          return m;
        },
      },
    });
    await env.mgr.start();
    assert.strictEqual(scCalls, 1);
    assert.strictEqual(env.getCaptureCalls(), 0);
    env.createdWins.forEach((w) => w.webContents.emit('did-finish-load'));
    const init1 = env.createdWins[0].sent.find((s) => s[0] === 'snip-init');
    assert.strictEqual(init1[1].uiTheme, 'simple');

    env.mgr.setTheme('glass');
    assert.ok(env.createdWins.every((w) => w.sent.some((s) => s[0] === 'ui-theme-updated' && s[1].theme === 'glass')));
    env.mgr.cancel();
  });

  console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
  process.exit(fails === 0 ? 0 : 1);
})();
