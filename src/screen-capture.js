// 双引擎屏幕抓取模块（工厂依赖注入，禁止顶层直接 require('electron')）。
// Windows 正式运行态优先使用原生 Win32 GDI BitBlt 彻底规避 Chromium DXGI Duplication failed 报错，
// 失败或非 Windows/测试环境自动回退 Electron desktopCapturer。
'use strict';

function createScreenCapture({
  win32,
  desktopCapturer,
  nativeImage,
  screen,
  shotGeom,
  preferGdi = false,
} = {}) {
  function canUseGdi() {
    return !!(win32 && typeof win32.captureScreenBitmap === 'function'
      && nativeImage && typeof nativeImage.createFromBitmap === 'function');
  }

  function toPhysRect(dipRect, fallbackSf = 1) {
    const r = {
      x: Math.round(dipRect.x),
      y: Math.round(dipRect.y),
      width: Math.max(1, Math.round(dipRect.width)),
      height: Math.max(1, Math.round(dipRect.height)),
    };
    if (screen && typeof screen.dipToScreenRect === 'function') {
      try {
        const p = screen.dipToScreenRect(null, r);
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y) && p.width > 0 && p.height > 0) {
          return {
            x: Math.round(p.x),
            y: Math.round(p.y),
            width: Math.max(1, Math.round(p.width)),
            height: Math.max(1, Math.round(p.height)),
          };
        }
      } catch { /* 换算异常回退比例估算 */ }
    }
    const sf = fallbackSf > 0 ? fallbackSf : 1;
    return {
      x: Math.round(r.x * sf),
      y: Math.round(r.y * sf),
      width: Math.max(1, Math.round(r.width * sf)),
      height: Math.max(1, Math.round(r.height * sf)),
    };
  }

  function capturePhysRectByGdi(physRect) {
    if (!canUseGdi()) throw new Error('GDI capture unavailable');
    const raw = win32.captureScreenBitmap(physRect.x, physRect.y, physRect.width, physRect.height);
    if (!raw || !raw.buffer || raw.width <= 0 || raw.height <= 0) {
      throw new Error('GDI capture returned empty bitmap');
    }
    const img = nativeImage.createFromBitmap(raw.buffer, { width: raw.width, height: raw.height });
    if (!img || (typeof img.isEmpty === 'function' && img.isEmpty())) {
      throw new Error('GDI bitmap conversion returned empty image');
    }
    return img;
  }

  function captureDisplaysByGdi(displays) {
    const out = new Map();
    for (const disp of displays) {
      const phys = toPhysRect(disp.bounds, disp.scaleFactor || 1);
      const image = capturePhysRectByGdi(phys);
      out.set(disp.id, { display: disp, image });
    }
    return out;
  }

  async function captureDisplaysByDesktopCapturer(displays) {
    if (!desktopCapturer || typeof desktopCapturer.getSources !== 'function') {
      throw new Error('desktopCapturer unavailable');
    }
    const maxPhysW = Math.max(1, ...displays.map((d) => Math.round(((d.size && d.size.width) || d.bounds.width) * (d.scaleFactor || 1))));
    const maxPhysH = Math.max(1, ...displays.map((d) => Math.round(((d.size && d.size.height) || d.bounds.height) * (d.scaleFactor || 1))));
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: maxPhysW, height: maxPhysH },
    });
    if (!Array.isArray(sources) || sources.length === 0) {
      throw new Error('拿不到屏幕画面（可能被系统禁止截屏）');
    }
    const out = new Map();
    for (let i = 0; i < displays.length; i++) {
      const disp = displays[i];
      const src = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[i] || sources[0];
      if (!src || !src.thumbnail || src.thumbnail.isEmpty()) {
        throw new Error('拿不到屏幕画面（可能被系统禁止截屏）');
      }
      out.set(disp.id, { display: disp, image: src.thumbnail });
    }
    return out;
  }

  // 多屏全屏抓取：返回 Map<displayId, { display, image }>
  async function captureDisplays(displays) {
    if (!Array.isArray(displays) || displays.length === 0) {
      throw new Error('未检测到可用显示器');
    }
    const tryGdi = () => Promise.resolve().then(() => captureDisplaysByGdi(displays));
    const tryDc = () => captureDisplaysByDesktopCapturer(displays);
    const first = preferGdi ? tryGdi : tryDc;
    const fallback = preferGdi ? tryDc : tryGdi;

    try {
      return await first();
    } catch (firstErr) {
      try {
        return await fallback();
      } catch (secondErr) {
        throw preferGdi ? secondErr : firstErr;
      }
    }
  }

  function captureRegionByGdi(disp, screenRect) {
    const sf = disp.scaleFactor || 1;
    const dispPhys = toPhysRect(disp.bounds, sf);
    const targetPhys = toPhysRect(screenRect, sf);

    // 钳制到目标显示器物理边界，防止窗口部分移出屏幕时越界抓取
    const x1 = Math.max(dispPhys.x, Math.min(dispPhys.x + dispPhys.width - 1, targetPhys.x));
    const y1 = Math.max(dispPhys.y, Math.min(dispPhys.y + dispPhys.height - 1, targetPhys.y));
    const x2 = Math.max(x1 + 1, Math.min(dispPhys.x + dispPhys.width, targetPhys.x + targetPhys.width));
    const y2 = Math.max(y1 + 1, Math.min(dispPhys.y + dispPhys.height, targetPhys.y + targetPhys.height));

    return capturePhysRectByGdi({
      x: x1,
      y: y1,
      width: Math.max(1, x2 - x1),
      height: Math.max(1, y2 - y1),
    });
  }

  async function captureRegionByDesktopCapturer(disp, screenRect, thumbScale) {
    if (!desktopCapturer || typeof desktopCapturer.getSources !== 'function') {
      throw new Error('desktopCapturer unavailable');
    }
    const sf = disp.scaleFactor || 1;
    const scale = thumbScale || sf;
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: {
        width: Math.round(disp.size.width * scale),
        height: Math.round(disp.size.height * scale),
      },
    });
    const src = sources.find((s) => String(s.display_id) === String(disp.id)) || sources[0];
    if (!src || !src.thumbnail || src.thumbnail.isEmpty()) {
      throw new Error('拿不到屏幕画面(可能被系统禁止截屏)');
    }
    const crop = shotGeom.cropRect(screenRect, disp.bounds, disp.size, src.thumbnail.getSize());
    return src.thumbnail.crop(crop);
  }

  // 单区域屏幕抓取：优先按策略直抓局部矩形（GDI 模式下无需抓整屏再裁剪），失败自动回退另一引擎
  async function captureRegionRect(disp, screenRect, thumbScale) {
    const tryGdi = () => Promise.resolve().then(() => captureRegionByGdi(disp, screenRect));
    const tryDc = () => captureRegionByDesktopCapturer(disp, screenRect, thumbScale);
    const first = preferGdi ? tryGdi : tryDc;
    const fallback = preferGdi ? tryDc : tryGdi;

    try {
      return await first();
    } catch (firstErr) {
      try {
        return await fallback();
      } catch (secondErr) {
        throw preferGdi ? secondErr : firstErr;
      }
    }
  }

  return {
    captureDisplays,
    captureRegionRect,
    toPhysRect,
  };
}

module.exports = { createScreenCapture };
