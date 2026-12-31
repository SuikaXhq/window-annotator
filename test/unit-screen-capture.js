// 双引擎屏幕抓取模块单元测试（纯 Node 依赖注入 + Windows 真实 GDI 抓屏冒烟验证）。
// 用法：node test/unit-screen-capture.js
'use strict';
const assert = require('assert');
const shotGeom = require('../src/shot-geom');
const win32 = require('../src/win32');
const { createScreenCapture } = require('../src/screen-capture');

let n = 0, fails = 0;
async function check(name, fn) {
  n++;
  try { await fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + ((e && e.stack) || e)); }
}

function makeFakeImage(width, height, label = 'img') {
  return {
    label,
    isEmpty: () => width <= 0 || height <= 0,
    getSize: () => ({ width, height }),
    crop(r) {
      return makeFakeImage(r.width, r.height, `${label}_crop_${r.x}_${r.y}_${r.width}_${r.height}`);
    },
  };
}

function makeNativeImageMock() {
  return {
    createFromBitmap(buf, { width, height }) {
      assert.ok(Buffer.isBuffer(buf), 'bitmap 应为 Buffer');
      assert.strictEqual(buf.length, width * height * 4, 'bitmap 字节长度应为 w*h*4');
      return makeFakeImage(width, height, `gdi_${width}x${height}`);
    },
  };
}

(async () => {
  const disp1 = {
    id: 1,
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    size: { width: 1920, height: 1080 },
    scaleFactor: 1.5,
  };
  const disp2 = {
    id: 2,
    bounds: { x: 1920, y: 0, width: 1280, height: 720 },
    size: { width: 1280, height: 720 },
    scaleFactor: 1,
  };

  // 1) preferGdi: true 时优先走 GDI，完全不调用 desktopCapturer，且正确走 dipToScreenRect 物理换算
  await check('preferGdi=true 优先走 GDI 抓屏且零调用 desktopCapturer', async () => {
    const gdiCalls = [];
    let dcCalls = 0;
    const sc = createScreenCapture({
      preferGdi: true,
      shotGeom,
      nativeImage: makeNativeImageMock(),
      screen: {
        dipToScreenRect: (_w, r) => {
          if (r.x === 0) return { x: 0, y: 0, width: 2880, height: 1620 };
          return { x: 2880, y: 0, width: 1280, height: 720 };
        },
      },
      win32: {
        captureScreenBitmap(x, y, w, h) {
          gdiCalls.push([x, y, w, h]);
          return { buffer: Buffer.alloc(w * h * 4, 255), width: w, height: h };
        },
      },
      desktopCapturer: {
        async getSources() { dcCalls++; return []; },
      },
    });

    const map = await sc.captureDisplays([disp1, disp2]);
    assert.strictEqual(dcCalls, 0);
    assert.deepStrictEqual(gdiCalls, [[0, 0, 2880, 1620], [2880, 0, 1280, 720]]);
    assert.deepStrictEqual(map.get(1).image.getSize(), { width: 2880, height: 1620 });
    assert.deepStrictEqual(map.get(2).image.getSize(), { width: 1280, height: 720 });
  });

  // 2) preferGdi: true 下 GDI 异常或返回 null 时无感回退 desktopCapturer
  await check('GDI 抓屏失败时自动无感回退 desktopCapturer', async () => {
    let dcCalls = 0;
    const sc = createScreenCapture({
      preferGdi: true,
      shotGeom,
      nativeImage: makeNativeImageMock(),
      screen: { dipToScreenRect: (_w, r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }) },
      win32: {
        captureScreenBitmap() { throw new Error('BitBlt failed'); },
      },
      desktopCapturer: {
        async getSources() {
          dcCalls++;
          return [{ display_id: '2', thumbnail: makeFakeImage(1280, 720, 'dc2') }];
        },
      },
    });

    const map = await sc.captureDisplays([disp2]);
    assert.strictEqual(dcCalls, 1);
    assert.strictEqual(map.get(2).image.label, 'dc2');
  });

  // 3) preferGdi: false 下 desktopCapturer 抛出 DXGI Duplication failed 时自动回退 GDI
  await check('desktopCapturer 抛出 DXGI Duplication failed 时自动回退 GDI', async () => {
    let gdiCalls = 0;
    const sc = createScreenCapture({
      preferGdi: false,
      shotGeom,
      nativeImage: makeNativeImageMock(),
      screen: { dipToScreenRect: (_w, r) => ({ x: r.x, y: r.y, width: r.width, height: r.height }) },
      win32: {
        captureScreenBitmap(x, y, w, h) {
          gdiCalls++;
          return { buffer: Buffer.alloc(w * h * 4, 255), width: w, height: h };
        },
      },
      desktopCapturer: {
        async getSources() { throw new Error('DxgiDuplicatorController failed to capture desktop, error code Duplication failed'); },
      },
    });

    const img = await sc.captureRegionRect(disp2, { x: 2020, y: 100, width: 300, height: 200 });
    assert.strictEqual(gdiCalls, 1);
    assert.deepStrictEqual(img.getSize(), { width: 300, height: 200 });
  });

  // 4) captureRegionRect 在 GDI 模式下直接抓取局部区域并安全钳制越界矩形
  await check('captureRegionRect 直接 GDI 局部抓取并对越出屏幕的边界进行安全钳制', async () => {
    const gdiCalls = [];
    const sc = createScreenCapture({
      preferGdi: true,
      shotGeom,
      nativeImage: makeNativeImageMock(),
      screen: {
        // 模拟 1.5x 屏幕，screenRect 含左侧 -20 越界
        dipToScreenRect: (_w, r) => ({
          x: Math.round(r.x * 1.5),
          y: Math.round(r.y * 1.5),
          width: Math.round(r.width * 1.5),
          height: Math.round(r.height * 1.5),
        }),
      },
      win32: {
        captureScreenBitmap(x, y, w, h) {
          gdiCalls.push([x, y, w, h]);
          return { buffer: Buffer.alloc(w * h * 4, 255), width: w, height: h };
        },
      },
      desktopCapturer: { async getSources() { throw new Error('should not call'); } },
    });

    const img = await sc.captureRegionRect(disp1, { x: -20, y: 100, width: 220, height: 100 });
    // 原物理 [-30, 150, 330, 150] 钳制到显示器 [0, 0, 2880, 1620] -> [0, 150, 300, 150]
    assert.deepStrictEqual(gdiCalls, [[0, 150, 300, 150]]);
    assert.deepStrictEqual(img.getSize(), { width: 300, height: 150 });
  });

  // 5) 真实 Windows GDI 原生抓屏校验：返回有效 32-bit BGRA 且全部 Alpha 字节强制为 255，连续抓取无报错
  if (process.platform === 'win32') {
    await check('真实 Win32 GDI captureScreenBitmap 返回有效 BGRA 且全像素 Alpha=255（连续 10 次稳定）', async () => {
      assert.strictEqual(typeof win32.captureScreenBitmap, 'function', 'win32.captureScreenBitmap 必须导出');
      for (let round = 0; round < 10; round++) {
        const res = win32.captureScreenBitmap(0, 0, 64, 48);
        assert.ok(res && Buffer.isBuffer(res.buffer), '应返回含 Buffer 的结果');
        assert.strictEqual(res.width, 64);
        assert.strictEqual(res.height, 48);
        assert.strictEqual(res.buffer.length, 64 * 48 * 4);
        for (let i = 3; i < res.buffer.length; i += 4) {
          assert.strictEqual(res.buffer[i], 255, `像素 Alpha 必须置 255（offset=${i}）`);
        }
      }
    });
  }

  console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
  process.exit(fails === 0 ? 0 : 1);
})();
