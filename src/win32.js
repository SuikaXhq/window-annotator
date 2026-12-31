// Win32 桥:窗口追踪所需的最小 API 集(koffi FFI,无需编译)
'use strict';
const koffi = require('koffi');

const user32 = koffi.load('user32.dll');
const gdi32 = koffi.load('gdi32.dll');
const kernel32 = koffi.load('kernel32.dll');
const dwmapi = koffi.load('dwmapi.dll');

const RECT = koffi.struct('RECT', { left: 'long', top: 'long', right: 'long', bottom: 'long' });
const U32BOX = koffi.struct('U32BOX', { v: 'uint32' });

const GetForegroundWindow = user32.func('int64 GetForegroundWindow()');
const GetTopWindow = user32.func('int64 GetTopWindow(int64 hwnd)');
const GetWindow = user32.func('int64 GetWindow(int64 hwnd, uint32 cmd)');
const IsWindow = user32.func('bool IsWindow(int64 hwnd)');
const IsWindowVisible = user32.func('bool IsWindowVisible(int64 hwnd)');
const IsIconic = user32.func('bool IsIconic(int64 hwnd)');
const GetWindowLongW = user32.func('int32 GetWindowLongW(int64 hwnd, int nIndex)');
const GetClassNameW = user32.func('int GetClassNameW(int64 hwnd, void *buf, int max)');
const GetWindowRect = user32.func('bool GetWindowRect(int64 hwnd, _Out_ RECT *rect)');
const GetWindowTextW = user32.func('int GetWindowTextW(int64 hwnd, void *buf, int max)');
const GetWindowThreadProcessId = user32.func('uint32 GetWindowThreadProcessId(int64 hwnd, _Out_ U32BOX *pid)');
const SetForegroundWindow = user32.func('bool SetForegroundWindow(int64 hwnd)');
const ShowWindow = user32.func('bool ShowWindow(int64 hwnd, int nCmdShow)');
const GetDC = user32.func('int64 GetDC(int64 hwnd)');
const ReleaseDC = user32.func('int ReleaseDC(int64 hwnd, int64 hdc)');
const CreateCompatibleDC = gdi32.func('int64 CreateCompatibleDC(int64 hdc)');
const CreateCompatibleBitmap = gdi32.func('int64 CreateCompatibleBitmap(int64 hdc, int w, int h)');
const SelectObject = gdi32.func('int64 SelectObject(int64 hdc, int64 hobj)');
const BitBlt = gdi32.func('bool BitBlt(int64 hdcDest, int xDest, int yDest, int w, int h, int64 hdcSrc, int xSrc, int ySrc, uint32 rop)');
const GetDIBits = gdi32.func('int GetDIBits(int64 hdc, int64 hbmp, uint32 start, uint32 cLines, void *lpvBits, void *lpbmi, uint32 usage)');
const DeleteObject = gdi32.func('bool DeleteObject(int64 hobj)');
const DeleteDC = gdi32.func('bool DeleteDC(int64 hdc)');
const OpenProcess = kernel32.func('int64 OpenProcess(uint32 access, bool inherit, uint32 pid)');
const CloseHandle = kernel32.func('bool CloseHandle(int64 h)');
const QueryFullProcessImageNameW = kernel32.func('bool QueryFullProcessImageNameW(int64 h, uint32 flags, void *buf, _Inout_ U32BOX *size)');
// attr 9 = DWMWA_EXTENDED_FRAME_BOUNDS(可见边框,物理像素); attr 14 = DWMWA_CLOAKED(仅写 4 字节,借 RECT 当缓冲)
const DwmGetWindowAttribute = dwmapi.func('int DwmGetWindowAttribute(int64 hwnd, uint32 attr, _Out_ RECT *pv, uint32 cb)');

const GW_HWNDNEXT = 2;
const GWL_EXSTYLE = -20;
const WS_EX_TRANSPARENT = 0x00000020;
const WS_EX_TOOLWINDOW = 0x00000080;
const IGNORED_CLASSES = new Set([
  'Progman',
  'WorkerW',
  'EdgeUiInputTopWndClass',
  'DummyDwmListenerWindow',
  'ApplicationFrameInputSinkWindow',
]);
const TASKBAR_CLASSES = new Set(['Shell_TrayWnd', 'Shell_SecondaryTrayWnd']);

const hkey = (hwnd) => BigInt(hwnd).toString();
const same = (a, b) => BigInt(a) === BigInt(b);

function getForegroundWindow() {
  return GetForegroundWindow();
}

function getWindowState(hwnd) {
  if (!IsWindow(hwnd)) return null;
  const state = { minimized: IsIconic(hwnd), cloaked: false, rect: null };

  const cloak = {};
  if (DwmGetWindowAttribute(hwnd, 14, cloak, 4) === 0) state.cloaked = (cloak.left | 0) !== 0;

  const r = {};
  let ok = DwmGetWindowAttribute(hwnd, 9, r, koffi.sizeof(RECT)) === 0;
  if (!ok) ok = GetWindowRect(hwnd, r);
  if (ok) state.rect = { x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top };
  return state;
}

function getWindowInfo(hwnd) {
  if (!IsWindow(hwnd)) return null;
  const tbuf = Buffer.alloc(1024);
  const n = GetWindowTextW(hwnd, tbuf, 512);
  const title = tbuf.toString('utf16le', 0, n * 2);

  let exe = '';
  const pid = {};
  GetWindowThreadProcessId(hwnd, pid);
  if (pid.v) {
    const h = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid.v);
    if (BigInt(h) !== 0n) {
      const pbuf = Buffer.alloc(2080);
      const size = { v: 1040 };
      if (QueryFullProcessImageNameW(h, 0, pbuf, size)) {
        exe = pbuf.toString('utf16le', 0, size.v * 2).split('\\').pop();
      }
      CloseHandle(h);
    }
  }
  return { title, exe, pid: pid.v || 0 };
}

const SW_RESTORE = 9;

function setForegroundWindow(hwnd) {
  return SetForegroundWindow(hwnd);
}

// 唤醒指定窗口并置前：若处于最小化态先 ShowWindow(SW_RESTORE)，再 SetForegroundWindow。
function restoreAndFocusWindow(hwnd) {
  if (!IsWindow(hwnd)) return false;
  if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
  return !!SetForegroundWindow(hwnd);
}

function queryExeNameByPid(pid) {
  if (!pid) return '';
  const h = OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, false, pid);
  if (BigInt(h) === 0n) return '';
  let exe = '';
  try {
    const pbuf = Buffer.alloc(2080);
    const size = { v: 1040 };
    if (QueryFullProcessImageNameW(h, 0, pbuf, size)) {
      exe = pbuf.toString('utf16le', 0, size.v * 2).split('\\').pop() || '';
    }
  } finally {
    CloseHandle(h);
  }
  return exe;
}

// 枚举当前桌面顶层业务窗口（包含最小化窗口，供历史库探测窗口标注目标程序是否在线）。
// 先过滤无标题窗并通过 pidExeCache 避免重复 OpenProcess 开销；titleBuf 采用 1024 字节对齐 getWindowInfo。
function enumTopWindows({ excludeHwnds = [] } = {}) {
  const excludeSet = new Set(
    (Array.isArray(excludeHwnds) ? excludeHwnds : [])
      .filter((h) => h !== null && h !== undefined)
      .map((h) => hkey(h))
  );
  const out = [];
  const pidExeCache = new Map();
  const classBuf = Buffer.alloc(512);
  const titleBuf = Buffer.alloc(1024);
  let hwnd = GetTopWindow(0);
  let steps = 0;

  while (hwnd && BigInt(hwnd) !== 0n && steps < 500) {
    steps++;
    const cur = hwnd;
    hwnd = GetWindow(cur, GW_HWNDNEXT);

    const key = hkey(cur);
    if (excludeSet.has(key)) continue;
    if (!IsWindow(cur) || !IsWindowVisible(cur)) continue;

    // 过滤 UWP 挂起窗或位于其它虚拟桌面的窗口
    const cloak = {};
    if (DwmGetWindowAttribute(cur, 14, cloak, 4) === 0 && (cloak.left | 0) !== 0) continue;

    // 先检查标题长度，无标题系统辅助窗直接跳过以省掉 OpenProcess
    const tn = GetWindowTextW(cur, titleBuf, 512);
    if (tn <= 0) continue;

    const exStyle = GetWindowLongW(cur, GWL_EXSTYLE);
    if ((exStyle & WS_EX_TRANSPARENT) !== 0) continue;

    const cn = GetClassNameW(cur, classBuf, 256);
    const className = cn > 0 ? classBuf.toString('utf16le', 0, cn * 2) : '';
    if (IGNORED_CLASSES.has(className) || TASKBAR_CLASSES.has(className)) continue;

    const pid = {};
    GetWindowThreadProcessId(cur, pid);
    if (!pid.v) continue;
    let exe;
    if (pidExeCache.has(pid.v)) {
      exe = pidExeCache.get(pid.v);
    } else {
      exe = queryExeNameByPid(pid.v);
      pidExeCache.set(pid.v, exe);
    }
    if (!exe) continue;

    const title = titleBuf.toString('utf16le', 0, tn * 2);
    out.push({
      hwnd: BigInt(cur),
      exe,
      title,
      minimized: !!IsIconic(cur),
    });
  }

  return out;
}

// 沿 Win32 Z 序从顶到底枚举当前可见、非最小化、非 cloaked 的顶层窗口矩形（物理像素）。
// 使用纯同步 GetTopWindow + GetWindow(GW_HWNDNEXT)，无需注册 FFI 回调，无生命周期泄漏风险。
function enumVisibleWindows({ excludeHwnds = [], includeHwnds = [] } = {}) {
  const excludeSet = new Set(
    (Array.isArray(excludeHwnds) ? excludeHwnds : [])
      .filter((h) => h !== null && h !== undefined)
      .map((h) => hkey(h))
  );
  const includeSet = new Set(
    (Array.isArray(includeHwnds) ? includeHwnds : [])
      .filter((h) => h !== null && h !== undefined)
      .map((h) => hkey(h))
  );

  const out = [];
  const classBuf = Buffer.alloc(512);
  const titleBuf = Buffer.alloc(512);
  let hwnd = GetTopWindow(0);
  let steps = 0;

  while (hwnd && BigInt(hwnd) !== 0n && steps < 500) {
    steps++;
    const cur = hwnd;
    hwnd = GetWindow(cur, GW_HWNDNEXT);

    const key = hkey(cur);
    if (excludeSet.has(key)) continue;
    if (!IsWindow(cur) || !IsWindowVisible(cur) || IsIconic(cur)) continue;

    // 过滤 UWP 挂起窗或位于其它虚拟桌面的窗口
    const cloak = {};
    if (DwmGetWindowAttribute(cur, 14, cloak, 4) === 0 && (cloak.left | 0) !== 0) continue;

    // 过滤桌面背景壳与系统隐形输入遮罩类（明确保留主/副屏任务栏）
    const cn = GetClassNameW(cur, classBuf, 256);
    const className = cn > 0 ? classBuf.toString('utf16le', 0, cn * 2) : '';
    if (IGNORED_CLASSES.has(className)) continue;

    const exStyle = GetWindowLongW(cur, GWL_EXSTYLE);
    if ((exStyle & WS_EX_TRANSPARENT) !== 0) continue;
    if ((exStyle & WS_EX_TOOLWINDOW) !== 0) {
      // 任务栏、本应用可见悬浮画布（includeHwnds）或带非空标题的工具窗放行，其余无标题系统浮窗跳过
      const isTaskbar = TASKBAR_CLASSES.has(className);
      const isIncluded = includeSet.has(key);
      if (!isTaskbar && !isIncluded) {
        const tn = GetWindowTextW(cur, titleBuf, 256);
        if (tn <= 0) continue;
      }
    }

    const r = {};
    let ok = DwmGetWindowAttribute(cur, 9, r, koffi.sizeof(RECT)) === 0;
    if (!ok) ok = GetWindowRect(cur, r);
    if (!ok) continue;

    const width = r.right - r.left;
    const height = r.bottom - r.top;
    if (width < 20 || height < 20) continue;

    out.push({
      hwnd: BigInt(cur),
      rect: { x: r.left, y: r.top, width, height },
      className,
    });
  }

  return out;
}

const SRCCOPY = 0x00CC0020;
const CAPTUREBLT = 0x40000000;
const DIB_RGB_COLORS = 0;

// 使用原生 Win32 GDI BitBlt 抓取指定物理虚拟桌面矩形的 32-bit top-down BGRA 像素缓冲。
// 绕开 Chromium DXGI Desktop Duplication 超时/Duplication failed，同时带 CAPTUREBLT 包含透明分层浮层。
function captureScreenBitmap(physX, physY, physW, physH) {
  const x = Math.round(physX);
  const y = Math.round(physY);
  const w = Math.round(physW);
  const h = Math.round(physH);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return null;
  }

  let screenDC = 0;
  let memDC = 0;
  let hBmp = 0;
  let prevObj = 0;
  try {
    screenDC = GetDC(0);
    if (!screenDC || BigInt(screenDC) === 0n) throw new Error('GetDC(0) failed');

    memDC = CreateCompatibleDC(screenDC);
    if (!memDC || BigInt(memDC) === 0n) throw new Error('CreateCompatibleDC failed');

    hBmp = CreateCompatibleBitmap(screenDC, w, h);
    if (!hBmp || BigInt(hBmp) === 0n) throw new Error('CreateCompatibleBitmap failed');

    prevObj = SelectObject(memDC, hBmp);
    if (!prevObj || BigInt(prevObj) === 0n) throw new Error('SelectObject failed');

    // CAPTUREBLT 确保捕获 WS_EX_LAYERED 透明标注浮层；若个别驱动拒绝该标志则回退纯 SRCCOPY。
    let ok = BitBlt(memDC, 0, 0, w, h, screenDC, x, y, (SRCCOPY | CAPTUREBLT) >>> 0);
    if (!ok) ok = BitBlt(memDC, 0, 0, w, h, screenDC, x, y, SRCCOPY);
    if (!ok) throw new Error('BitBlt failed');

    // 按 Win32 规范先将位图从 DC 解除选中再调用 GetDIBits
    SelectObject(memDC, prevObj);
    prevObj = 0;

    // 构造 40 字节 BITMAPINFOHEADER（biHeight 为负表示自顶向下扫描，直接匹配 Electron nativeImage.createFromBitmap）
    const bmi = Buffer.alloc(44);
    bmi.writeUInt32LE(40, 0);    // biSize
    bmi.writeInt32LE(w, 4);      // biWidth
    bmi.writeInt32LE(-h, 8);     // biHeight (top-down)
    bmi.writeUInt16LE(1, 12);    // biPlanes
    bmi.writeUInt16LE(32, 14);   // biBitCount (BGRA)
    bmi.writeUInt32LE(0, 16);    // biCompression = BI_RGB

    const pixelBuf = Buffer.allocUnsafe(w * h * 4);
    const lines = GetDIBits(memDC, hBmp, 0, h, pixelBuf, bmi, DIB_RGB_COLORS);
    if (!lines || lines <= 0) throw new Error('GetDIBits failed');

    // GDI BitBlt 生成的 32-bit DIB 常将 Alpha 字节留为 0x00，需强制置 0xFF 防止 nativeImage 渲染为全透明。
    for (let i = 3, len = pixelBuf.length; i < len; i += 4) {
      pixelBuf[i] = 255;
    }

    return { buffer: pixelBuf, width: w, height: h };
  } finally {
    if (memDC && BigInt(memDC) !== 0n && prevObj && BigInt(prevObj) !== 0n) {
      try { SelectObject(memDC, prevObj); } catch { /* 忽略 */ }
    }
    if (hBmp && BigInt(hBmp) !== 0n) {
      try { DeleteObject(hBmp); } catch { /* 忽略 */ }
    }
    if (memDC && BigInt(memDC) !== 0n) {
      try { DeleteDC(memDC); } catch { /* 忽略 */ }
    }
    if (screenDC && BigInt(screenDC) !== 0n) {
      try { ReleaseDC(0, screenDC); } catch { /* 忽略 */ }
    }
  }
}

// 注:曾用 WH_MOUSE_LL 低级鼠标钩子截滚轮来"估算"目标滚动量,但外挂读不到目标内部真实滚动,
// 估算常对不齐甚至乱动(用户实测确认)。现改由 src/scroll-uia.js 走系统无障碍读"真实滚动百分比",
// 全局滚轮钩子已废弃移除,少挂一个系统级 hook,后台更轻。

module.exports = {
  getForegroundWindow, getWindowState, getWindowInfo, setForegroundWindow,
  restoreAndFocusWindow, enumVisibleWindows, enumTopWindows, captureScreenBitmap, hkey, same,
};
