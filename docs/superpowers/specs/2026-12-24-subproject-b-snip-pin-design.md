# 子项目 B 设计规格：Snipaste 风格全屏区域截图与剪贴板贴图

- **日期**：2026-12-24
- **分支**：`feat/subproject-b-snip-pin`
- **关联路线图**：[docs/ROADMAP.md](../../ROADMAP.md)
- **前置基线**：[子项目 A 设计规格](2026-12-23-subproject-a-whiteboard-design.md)

---

## 1. 目标与范围

### 1.1 目标
在完全保留 Window Annotator 窗口跟随标注与子项目 A 纯白悬浮白板能力（零回归）的基础上，交付 Snipaste 风格的桌面区域截图与独立图片/文字贴图能力，并与既有矢量绘图引擎和分片持久化底座完全统一：

1. **多屏即时定格区域截图**：按快捷键（默认 `Ctrl+Alt+S`）即时定格所有显示器画面，提供 **Win32 顶层窗口智能吸附**、**自由拉框与 8 向微调**、**11×11 像素放大镜与 RGB/HEX 取色复制**，框选后一键**原地贴图到桌面（Pin）**、**复制到剪贴板**或**保存高清 PNG**。
2. **独立悬浮图片贴图**：直接复用子项目 A 的悬浮画布架构（`pin-manager`、`canvas-store`、`board-shell`、`export-canvas`、`overlay`），以 `kind: 'image'` 承载截图与剪贴板图片。弹出默认进入查看态，支持拖移、**滚轮与 8 向拉边均等比缩放**、`Alt+滚轮` 调透明度、双击随时进入涂鸦态使用全套矢量工具批注、按原图高分辨率离屏合成导出，以及**无论是否涂鸦均无感归档进历史库、退出未关重启自动恢复**。
3. **剪贴板贴图**：按快捷键（默认 `Ctrl+Alt+V`）读取剪贴板——含图片则直接贴出高清图片贴图（超大图自动适配工作区 80% 初始缩放同时保留 100% 原图资产）；无图片但含纯文本则生成尺寸自适应的纯白文字卡片画布；为空则轻通知提示。
4. **激活预留快捷键与托盘入口**：正式激活 `src/hotkeys.js` 中预留的 `regionShot` 与 `pastePin`，并同步加入托盘菜单。

### 1.2 明确不做的范围（YAGNI）
- 不做单次跨两块显示器的拼图框选（按屏独立定格，鼠标移到哪块屏即在该屏选区，规避 Windows 异构 DPI 偏移）。
- 不在截图选区阶段内置一套独立涂鸦工具条（需要涂鸦时在选区按 `Enter`/点击贴图，原地无缝转为贴图后双击即可用共享矢量绘图引擎，避免维护两套工具条）。
- 不做图片贴图向外拉白边扩纸（用户已确认图片贴图滚轮与拉边均为等比缩放，底图 100% 铺满画布）。
- 不做 OCR、长截图、录屏、GIF、马赛克或新绘图原语（新绘图原语归属子项目 D）。
- 不做历史画布库浏览界面（归属子项目 C，但本子项目须完整落盘可供其消费的 `assets/<id>.png`、`items/<id>.json`、`thumbs/<id>.png` 与 `index.json`）。

---

## 2. 架构设计（方案 A：按屏独立定格选区窗 + 统一画布壳承载图片贴图）

### 2.1 模块拆分与职责边界

| 模块文件 | 变更类型 | 所在进程 | 单一职责 | 依赖与构造方式 |
| --- | --- | --- | --- | --- |
| `src/win32.js` | 扩展 | 主进程 | 新增 `enumVisibleWindows({ excludeHwnds })`，沿 Win32 Z 序枚举当前所有可见、非最小化、非 cloaked 顶层窗口的 DWM 物理矩形与类名 | 既有 `koffi`（纯同步 `GetTopWindow` + `GetWindow(GW_HWNDNEXT)`，无 FFI 回调生命周期风险） |
| `src/snip-geom.js` | 新增 | 主进程/渲染共用 | 纯函数几何模块：显示器裁剪与本地窗口列表生成、Z 序窗口命中检测、自由拉框规范化、8 向选区微调与拖动平移、键盘 1px/10px 微调、像素放大镜避让定位、悬浮操作栏智能定位、RGB/HEX 格式化 | 零依赖纯函数，支持直接 Node 单元测试 |
| `src/snip-manager.js` | 新增 | 主进程 | 多屏截图会话生命周期管理：防重入、并发按物理分辨率抓取所有屏幕并保存原始 `nativeImage`、同步采集 Win32 窗口列表换算 DIP、按屏创建定格无边框选区窗、多屏焦点与锁定协同、收到操作后无损裁剪并分发至贴图/剪贴板/存盘 | 工厂函数 `createSnipManager({ BrowserWindow, screen, desktopCapturer, clipboard, win32, shotGeom, snipGeom, pinManager, snipHtmlPath, saveShotImage, notifySavedShot, notify, getWindowFilterHwnds })` |
| `snip/snip.html` + `snip/snip.css` + `snip/snip.js` | 新增 | 渲染进程 | 单屏定格选区交互视图：绘制高清定格底图、暗色遮罩与高亮镂空选区、窗口吸附边界、8 向微调手柄、11×11 像素放大镜与取色、悬浮操作栏、键盘与右键状态机 | `electron` IPC + `../src/snip-geom` |
| `src/canvas-store.js` | 扩展 | 主进程 | 新增 `assets/<id>.png` 资产存储、`generateImageId`、`defaultImageTitle`、`saveImageAsset`、`getAssetPath`、`saveImagePin`、`listPinnedCanvases`；`saveBoardMeta` 保留既有 `bg` 字段；`deleteCanvas` 同步清理资产文件 | 既有工厂 `createCanvasStore({ baseDir })` |
| `src/board-geom.js` | 扩展 | 主进程 | 新增图片贴图专用边界常量与等比缩放纯函数：`effectiveImageMinZoom`、`clampImageZoom`、`computeAspectResizeResult`、`initialImagePinBounds`、`computeTextCardLayout`；扩展 `computeZoomBounds` 支持 `kind: 'image'` | 零依赖纯函数 |
| `src/pin-manager.js` | 扩展 | 主进程 | 统一管理 `kind: 'board'` 与 `kind: 'image'` 独立悬浮画布：新增 `createImagePin`、`pasteFromClipboard`、`restorePinnedCanvases`（保留 `restorePinnedBoards` 兼容入口）；按 `kind` 区分拉边行为（扩纸 vs 等比缩放）、右键菜单文案、导出文件前缀与归档/退出持久化规则 | 既有工厂 `createPinManager(...)` |
| `overlay/export-canvas.js` | 扩展 | 渲染进程 | 支持 `surfaceKind === 'image'` 原图底图渲染：以原图高分辨率为基底绘制底图，再等比叠加荧光笔（`multiply`）、矢量笔迹、放大镜、便签，输出高清 PNG 与 480px 缩略图 | 既有 IIFE（`window.WAExportCanvas`） |
| `overlay/board-shell.js` | 扩展 | 渲染进程 | 支持 `surfaceKind === 'board' \| 'image'` 共用外壳：图片贴图拉边走等比缩放（`previewShift` 恒为 0）、导出文案区分、清空涂鸦后仍刷新底图缩略图 | 既有 IIFE（`window.WABoardShell`） |
| `overlay/overlay.html` + `overlay.css` + `overlay.js` | 扩展 | 渲染进程 | `#board-stage` 底层新增默认隐藏的 `<img id="board-bg-img">`；`surfaceKind` 扩展为 `'window' \| 'board' \| 'image'`（严格保存在 `document.body.dataset.surface`，不被 `mode` 覆盖 `body.className` 影响）；图片贴图清空仅清矢量涂鸦不删底图 | 保持 `window` 模式像素级零回归 |
| `src/hotkeys.js` | 扩展 | 主进程 | 正式激活 `regionShot`（`Control+Alt+S`）与 `pastePin`（`Control+Alt+V`），配置默认回退链 | 既有工厂 `createHotkeys(...)` |
| `main.js` & `tray-menu/menu.html` | 扩展 | 主进程/托盘 | 注入 `snipManager`，注册 `snip-*` IPC（统一 `ipcMain.on`），接入 `regionShot` / `pastePin` 热键动作与托盘菜单入口，`toggleAnnotate()` 守卫补充排除选区窗 | 既有组装方式 |

### 2.2 既有工程与测试兼容性红线
1. **工厂注入与 `unit-shot-notifications.cjs` `vm` 沙箱兼容**：
   - `src/snip-manager.js` 禁止在顶层直接 `require('electron')` 或调用 OS API；内部调用 `win32.enumVisibleWindows` 时须防御式判断方法存在（`vm` 测试将 `./src/win32` mock 为 `{}`）。
   - 主进程所有新增 `snip-*` IPC 统一使用 `ipcMain.on`，禁止顶层调用 `ipcMain.handle`。
2. **`overlay/` 渲染层隔离与 `browser-itemzoom.cjs` 兼容**：
   - 底图由主进程在 `init` 载荷中以 `bgImage: 'data:image/png;base64,...'` 直接下发，渲染层**禁止**在 `overlay/` 中 `require('fs')`，同时彻底杜绝跨目录 `file://` URL 在 Canvas 离屏导出时触发 `SecurityError: Tainted canvases may not be exported`。
   - `overlay/overlay.html` 默认保持 `data-surface="window"`；`<img id="board-bg-img">` 默认 `display: none`，对 `window` 与 `board` 模式零可见影响。
3. **测试隔离**：
   - `assets/<id>.png` 位于 `canvasStore.baseDir`（`WA_CANVAS_DIR` 或 `WA_TEST=1` 临时目录）下，严禁向仓库 `data/` 残留测试文件。
4. **Windows 无边框缩窗红线**：
   - 图片贴图在 `setBounds` / `setSize` 变更窗口尺寸（滚轮缩放与 8 向拉边缩放）前一律先调用 `win.setMinimumSize(1, 1)`，防止 Electron `resizable: false` 锁死旧最小尺寸导致无法缩小。

---

## 3. 多屏定格选区器详细设计

### 3.1 Win32 顶层可见窗口枚举（`src/win32.js`）
新增导出函数 `enumVisibleWindows({ excludeHwnds = [], includeHwnds = [] } = {})`：
- 额外绑定 Win32 API（复用既有 `user32.dll` / `dwmapi.dll`）：
  - `GetTopWindow(int64 hwnd) -> int64`
  - `GetWindow(int64 hwnd, uint32 cmd) -> int64`（`GW_HWNDNEXT = 2`）
  - `IsWindowVisible(int64 hwnd) -> bool`
  - `GetWindowLongW(int64 hwnd, int nIndex) -> int32`（`GWL_EXSTYLE = -20`）
  - `GetClassNameW(int64 hwnd, void *buf, int max) -> int`
- 从 `hwnd = GetTopWindow(0)` 开始，使用 `GetWindow(hwnd, 2)` 沿真实 Z 序从顶到底同步遍历（循环安全上限 500 个，防死循环）。
- 精确过滤真值表（按顺序执行，命中跳过规则即 `continue`）：
  1. **显式排除句柄**：若 `hwnd` 命中 `excludeHwnds`（使用 `same(a, b)` 比对），跳过；
  2. **基础可见性**：若 `!IsWindow(hwnd) || !IsWindowVisible(hwnd) || IsIconic(hwnd)`，跳过；
  3. **DWM 遮蔽检查**：查询 `DwmGetWindowAttribute(hwnd, 14 /* DWMWA_CLOAKED */)`，返回 0 且值非 0（挂起 UWP 应用或其它虚拟桌面窗口）则跳过；
  4. **类名黑名单**：读取 `className = GetClassNameW(hwnd)`；若命中桌面背景壳与系统隐形输入遮罩黑名单 `{'Progman', 'WorkerW', 'EdgeUiInputTopWndClass', 'DummyDwmListenerWindow', 'ApplicationFrameInputSinkWindow'}` 则跳过（**明确保留**任务栏 `Shell_TrayWnd` 与副屏任务栏 `Shell_SecondaryTrayWnd`，便于用户直接吸附截取任务栏）；
  5. **扩展样式判定**：读取 `exStyle = GetWindowLongW(hwnd, -20)`：
     - 若含 `WS_EX_TRANSPARENT`（`0x00000020`）：一律跳过（鼠标穿透窗不参与吸附）；
     - 若含 `WS_EX_TOOLWINDOW`（`0x00000080`）：仅当满足以下三者之一时保留，其余无标题系统工具浮窗一律跳过：
       - `className === 'Shell_TrayWnd' || className === 'Shell_SecondaryTrayWnd'`（Windows 主/副屏任务栏本身带 `WS_EX_TOOLWINDOW` 且无标题，必须显式放行）；
       - `hwnd` 命中 `includeHwnds`（本应用当前可见且非穿透的白板/贴图，因它们以 `type: 'toolbar'` 创建必然带 `WS_EX_TOOLWINDOW`）；
       - 该窗口具有非空标题（`GetWindowTextW` 长度 > 0）。
  6. **有效可见矩形**：读取矩形优先 `DwmGetWindowAttribute(hwnd, 9 /* DWMWA_EXTENDED_FRAME_BOUNDS */)`，失败回退 `GetWindowRect`；仅保留 `width >= 20 && height >= 20` 的矩形；
- 返回按 Z 序从前到后排列的数组：`Array<{ hwnd: bigint, rect: { x, y, width, height }, className: string }>`（`rect` 为 Win32 物理像素坐标）。

### 3.2 多屏抓屏与选区会话管理（`src/snip-manager.js`）
1. **并发抓屏与防重入**：
   - 维护单一活跃会话 `activeSession`；调用 `start()` 时若 `activeSession` 已存在直接幂等返回；进入异步抓屏前**立即**创建并占位 `const session = { captures: new Map(), windows: new Map(), lockedDisplayId: null, cancelled: false }; activeSession = session;` 防止连按重入。
   - 获取 `displays = screen.getAllDisplays()`；若为空则清理 `activeSession` 并提示。
   - 计算跨屏最大物理分辨率：
     `maxPhysW = Math.max(...displays.map(d => Math.round(d.size.width * (d.scaleFactor || 1))))`
     `maxPhysH = Math.max(...displays.map(d => Math.round(d.size.height * (d.scaleFactor || 1))))`
   - 在创建任何选区窗**之前**：
     - 构造 Win32 窗口枚举过滤参数（通过 `main.js` 注入的回调 `getWindowFilterHwnds()` 获取）：
       - `excludeHwnds`：包含预热常驻的托盘自绘菜单窗 `menuWin`（它预热后始终 `IsWindowVisible === true` 且 `opacity === 0`，必须显式排除）以及所有窗口标注浮层 `overlays` 的 `overlayHwnd`（防止处于 `draw` 态无 `WS_EX_TRANSPARENT` 的浮层遮挡目标窗自身）；
       - `includeHwnds`：包含 `pinManager` 当前所有 `visible && !clickThrough` 的悬浮白板与图片贴图 `hwnd`（允许用户正常悬停吸附截取桌面贴图/白板）；
     - 调用 `win32.enumVisibleWindows({ excludeHwnds, includeHwnds })` 拍下此刻可见窗口快照；
     - 将每个物理矩形经 `screen.screenToDipRect(null, w.rect)` 换算为虚拟桌面 DIP 矩形；
     - 调用 `await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: maxPhysW, height: maxPhysH } })` 一次性按各屏 1:1 物理分辨率抓下所有显示器定格画面；
     - **`await` 返回后立即校验 `if (activeSession !== session || session.cancelled) return;`**，避免抓屏期间会话已被 `cancel()` / `before-quit` 中止却继续建窗；
     - 按 `String(s.display_id) === String(disp.id)` 匹配各显示器 `nativeImage`（找不到时按序号兜底），缓存于 `session.captures.set(disp.id, { display: disp, image })`。
2. **每屏定格选区窗创建**：
   - 对每块显示器调用 `snipGeom.projectWindowsToDisplay(dipWindows, disp.bounds)` 生成裁剪到该显示器内的本地 DIP 窗口吸附列表（并在末尾追加一个代表整块屏幕的兜底矩形 `{ x: 0, y: 0, width: disp.bounds.width, height: disp.bounds.height }`）。
   - 为每块显示器创建一个独立无边框选区窗：
     ```js
     {
       x: disp.bounds.x, y: disp.bounds.y,
       width: disp.bounds.width, height: disp.bounds.height,
       minWidth: 1, minHeight: 1,
       frame: false, transparent: false, backgroundColor: '#000000',
       resizable: false, movable: false, minimizable: false, maximizable: false,
       skipTaskbar: true, hasShadow: false, fullscreenable: false,
       enableLargerThanScreen: true, type: 'toolbar', show: false,
       webPreferences: { nodeIntegration: true, contextIsolation: false },
     }
     ```
   - `win.setAlwaysOnTop(true, 'screen-saver')`；加载 `snip/snip.html`。
   - `did-finish-load` 时下发 `snip-init`：`{ displayId, displayBounds: disp.bounds, scaleFactor: disp.scaleFactor || 1, imageDataURL, imageSize: image.getSize(), windows }`。
   - **渲染就绪后同步展示**：渲染端绘制完定格底图后回发 `snip-ready`；主进程收到后先调 `win.setMinimumSize(1, 1)` 再调 `win.setBounds(disp.bounds)` 锁准位置与尺寸（防异构 DPI 屏 `resizable: false` 锁死旧 `minSize` 偏移），光标所在屏调 `win.show(); win.focus()`，其余屏调 `win.showInactive()`。
   - **多屏协同与双向锁定规则**：
     - 鼠标进入另一块屏时，该屏渲染端发 `snip-hover-display`，若 `session.lockedDisplayId === null`，主进程将焦点切至该屏并向其它屏发 `snip-clear-hover`；
     - 某屏进入 `dragging` 或 `selected` 时发 `snip-lock-display`：主进程置 `session.lockedDisplayId = displayId`，并向**其余所有屏**广播 `snip-lock-state` `{ locked: true }`（副屏收到后立即清除悬停框与放大镜进入安静暗遮罩态，忽略 `mousemove`/`mousedown` 严防并发第二个选区，仅保留 `Esc` 可退出整次截图）；
     - 锁定屏右键撤销回到 `idle` 时发 `snip-unlock-display`：主进程置 `session.lockedDisplayId = null`，并向**其余所有屏**广播 `snip-lock-state` `{ locked: false }`，恢复多屏自由悬停切换。
3. **完成裁剪与清理**：
   - 收到 `snip-action`（`{ displayId, action: 'pin' | 'copy' | 'save', rect }`）：
     1. 校验 `rect.width >= 4 && rect.height >= 4`（与前端最小选区下限统一为 4px）；
     2. 先取出 `capture = session.captures.get(displayId)`，立刻调用 `closeSession()` 销毁全部选区窗并清空内存中的全屏大图引用；
     3. 计算虚拟桌面 DIP 矩形 `screenRect = { x: disp.bounds.x + rect.x, y: disp.bounds.y + rect.y, width: rect.width, height: rect.height }`；
     4. 调用 `shotGeom.cropRect(screenRect, disp.bounds, disp.size, capture.image.getSize())` 算精确物理像素裁剪框，再调用 `cropped = capture.image.crop(crop)` 得到无损高清 `nativeImage`；
     5. 按 `action` 分发：
        - `'pin'`：调用 `pinManager.createImagePin({ image: cropped, canvasSize: { width: Math.round(rect.width), height: Math.round(rect.height) }, preferredBounds: { x: Math.round(screenRect.x), y: Math.round(screenRect.y), width: Math.round(rect.width), height: Math.round(rect.height) }, initialMode: 'view', inactive: false })`，原地无缝钉在原选区位置；
        - `'copy'`：`clipboard.writeImage(cropped)`，发轻通知「已复制截图到剪贴板」；
        - `'save'`：复用 `saveShotImage(cropped)`（同时写入剪贴板并保存 `WA_YYYYMMDD_HHMMSS.png` 到 `shotsDir()`）与 `notifySavedShot(file, true)`。
   - 收到 `snip-copy-color`（`{ text }`）：写入 `clipboard.writeText(text)`（不退出截图，用户可继续选区或按 `Esc` 退出）。
   - 收到 `snip-cancel`（或任一选区窗异常关闭）：统一 `closeSession()` 销毁所有选区窗并释放全屏截图缓存。
   - 提供 `isOwnWindow(hwnd)` 供 `main.js` 守卫调用；提供 `isActive()` 与 `cancel()` 供全局热键协调、`before-quit` 清理与测试断言使用。

### 3.3 纯函数几何规范（`src/snip-geom.js`）
所有选区计算抽离为纯函数，便于 Node 单元测试 100% 覆盖：
1. `projectWindowsToDisplay(dipWindows, displayBounds)`：
   - 将虚拟桌面 DIP 窗口列表与 `displayBounds` 求交集，平移为显示器本地坐标 `{ x, y, width, height }`，丢弃交集宽高 `< 20` 的项，保持原有 Z 序。
2. `hitTestWindow(windows, x, y)`：
   - 从前到后（Z 序顶层优先）返回首个包含点 `(x, y)` 的窗口矩形；无命中返回 `null`。
3. `normalizeRect(x0, y0, x1, y1, boundsSize)`：
   - 将任意方向拖拽起点/终点规范化为 `{ x, y, width, height }` 并钳制在 `[0, boundsSize.width] × [0, boundsSize.height]` 内。
4. `moveSelectionRect(startRect, dx, dy, boundsSize)`：
   - 拖动选区整体平移并钳制在屏幕边界内（保持宽高不变）。
5. `resizeSelectionRect(startRect, handle, dx, dy, boundsSize, minSize = 4)`：
   - 支持 8 个手柄（`n/s/e/w/nw/ne/sw/se`）自由拉伸微调（允许跨过对边反向翻转或钳制最小边 `minSize = 4`，采用钳制防意外翻转），并约束在屏幕边界内。
6. `nudgeSelectionRect(rect, key, step, boundsSize)`：
   - 方向键平移选区 `1px`（按住 `Shift` 为 `10px`），钳制在屏内。
7. `placeMagnifier(cursor, panelSize, screenSize, gap = 18)`：
   - 默认放光标右下方 `(cursor.x + gap, cursor.y + gap)`；右越界翻左侧 `cursor.x - gap - panelSize.width`，下越界翻上方 `cursor.y - gap - panelSize.height`，并最终钳制在屏内留 8px 边距。
8. `placeActionBar(selectionRect, barSize, screenSize, gap = 8)`：
   - 优先贴选区右下角下方（`y = sel.y + sel.height + gap`，`x = sel.x + sel.width - barSize.width`）；
   - 下方越界则翻至选区上方（`y = sel.y - barSize.height - gap`）；
   - 上下均放不下（如全屏选区）则置入选区内部右下角（`x = sel.x + sel.width - barSize.width - 10`, `y = sel.y + sel.height - barSize.height - 10`）；
   - 水平方向统一钳制在 `[8, Math.max(8, screenSize.width - barSize.width - 8)]`。
9. `formatColor(r, g, b, mode = 'hex')`：
   - `mode === 'hex'` 输出 `#RRGGBB`（大写）；`mode === 'rgb'` 输出 `rgb(R, G, B)`。

### 3.4 选区前端交互状态机（`snip/snip.html` + `snip.css` + `snip.js`）
- **双 Canvas 架构（高性能不掉帧）**：
  - 离屏源码 `<canvas id="src-canvas">`：按 `imageSize` 物理分辨率一次性画入定格图像，并预提取 `ImageData`（或按需 `getImageData`）供 11×11 放大镜 60fps 零分配取样；
  - 前景交互 `<canvas id="view-canvas">`：铺满屏幕（按 `devicePixelRatio` 缩放），绘制：定格底图 → 48% 暗色遮罩 → 高亮镂空当前选区（或悬停吸附窗口）→ 2px 主题蓝实线框（`#1e88ff`）+ 选中态 8 个白色带蓝边圆点手柄 → 左上角实时尺寸胶囊（如 `640 × 420`，显示物理像素尺寸，选区靠顶时自动内移）。
- **状态转换**：
  - `idle`：悬停实时跑 `hitTestWindow(windows, x, y)`，显示高亮窗口框与放大镜。
    - `mousedown`（左键）：记录起点 `(x0, y0)` 与当前 `hoveredRect`；
    - 移动距离 `>= 4px`：转入 `dragging`，通知主进程锁定当前屏，以 `(x0, y0) -> (curX, curY)` 自由拉框；
    - 移动 `< 4px` 即 `mouseup`：若存在 `hoveredRect` 则直接将选区设为 `hoveredRect` 进入 `selected` 并锁定当前屏；
    - 右键 / `Esc`：发 `snip-cancel` 退出截图。
  - `dragging`：实时绘制选区、尺寸胶囊与像素放大镜；`mouseup` 时若选区宽高 `>= 4px` 转入 `selected` 显示 8 手柄与悬浮操作栏，否则回到 `idle` 并解锁多屏；右键撤销回 `idle`。
  - `selected`：隐藏放大镜（拉动 8 手柄微调期间临时重新显示放大镜方便像素对齐，松手再藏）；
    - 拖选区内部：平移选区；拖 8 手柄：微调尺寸；
    - 双击选区内部 / 按 `Enter` / 点「📌 贴图」：发 `snip-action(pin)`；
    - 按 `Ctrl+C` / 点「📋 复制」：发 `snip-action(copy)`；
    - 按 `Ctrl+S` / 点「💾 保存」：发 `snip-action(save)`；
    - 方向键：`1px` 微调选区位置（`Shift+方向键` 为 `10px`）；
    - 右键：撤销选区回到 `idle`（再按一次右键退出截图，完全符合 Snipaste 肌肉记忆）；
    - 按 `Esc` / 点「✕」：发 `snip-cancel` 直接退出截图。
- **像素放大镜面板**：
  - 在 `idle`、`dragging`、以及拉手柄微调时显示；
  - 上半区 `132 × 132` 网格：以光标对应物理像素为中心取 `11 × 11` 物理像素，`imageSmoothingEnabled = false` 逐格放大 12 倍绘制，中心格描高对比度亮框与淡十字辅助线；
  - 下半区深色磨砂信息条：第一行显示当前尺寸或坐标（`W × H` / `X, Y`），第二行显示色块 + `HEX` / `RGB` 色值（按 `Shift` 瞬时切换；仅当放大镜处于显示状态且无修饰键 `!e.ctrlKey && !e.metaKey && !e.altKey` 时按 `C` 发 `snip-copy-color` 复制并在信息条闪现「已复制」800ms，严防与 `selected` 态 `Ctrl+C` 复制截图冲突）。

---

## 4. 图片贴图与剪贴板贴图详细设计

### 4.1 统一分片存储升级（`src/canvas-store.js`）
目录布局扩展如下（完全向后兼容子项目 A）：
```text
data/canvases/
  index.json          # version: 1，统一记录 board / image / window
  assets/
    <id>.png          # 新增：kind='image' 的原始高清 PNG 底图
  items/
    <id>.json         # 单画布矢量涂鸦数组（image 允许为 []）
  thumbs/
    <id>.png          # 最大边 480px 的自动预览缩略图（原图或原图+涂鸦合成）
```

新增 `kind: 'image'` 索引记录结构：
```js
{
  id: 'img_1735012000000_a1b2c3',
  kind: 'image',
  title: '贴图 12-24 11:30',
  status: 'pinned',                 // 'pinned' | 'archived'
  createdAt: 1735012000000,
  updatedAt: 1735012005000,
  bg: 'image',
  assetFile: 'assets/img_1735012000000_a1b2c3.png',
  imageSize: { width: 960, height: 600 },  // 原图物理像素宽高
  canvasSize: { width: 640, height: 400 }, // 逻辑画布 DIP 宽高（固定不变）
  windowBounds: { x: 300, y: 200, width: 640, height: 400 },
  zoom: 1,                          // 视图缩放倍率（0.2~4.0，受小图边界保护）
  opacity: 1,
  alwaysOnTop: true,
  clickThrough: false,
  itemCount: 0,                     // 矢量涂鸦对象数量（允许为 0）
  textPreview: '',                  // 涂鸦便签文本摘要
  thumbFile: 'thumbs/img_1735012000000_a1b2c3.png',
  storeKey: null,
}
```

关键规则：
1. `saveImageAsset(id, pngBuffer)`：原子写入 `assets/<id>.png`，返回 `'assets/<id>.png'`。
2. `getAssetPath(id)`：根据 `index.json` 的 `assetFile` 拼出绝对路径并校验 `fs.existsSync(fullPath)`；文件存在才返回绝对路径，否则返回 `null`。
3. `saveImagePin(meta, items)`：原子写入 `items/<id>.json`（允许空数组 `[]`）与 `index.json`；**无论 `persistable.length` 是否为 0，均绝不删除记录**。
4. `saveBoardMeta(id, patch)`（并导出更通用的别名 `saveCanvasMeta`）：**修正为保留 `prev.bg`**，避免修改图片贴图几何/状态时将 `bg: 'image'` 覆盖回 `'#ffffff'`。
5. `listPinnedCanvases()`：返回所有 `status === 'pinned'` 的可恢复独立画布——对 `kind === 'board'` 要求 `(itemCount || 0) > 0`，对 `kind === 'image'` 要求 `getAssetPath(rec.id) !== null`（资产文件在磁盘真实存在），按 `createdAt` 升序返回。原有 `listPinnedBoards()` 保持仅返回 `kind === 'board'`，兼容子项目 A 既有单测。
6. `deleteCanvas(id)`：同步安全删除 `index.json` 记录、`items/<id>.json`、`thumbs/<id>.png` 与 `assets/<id>.png`。

### 4.2 图片贴图等比缩放与剪贴板卡片几何（`src/board-geom.js`）
1. **图片贴图缩放常量、小图保护与既有几何函数兼容**：
   - `IMAGE_MIN_WINDOW = { width: 80, height: 60 }`，`IMAGE_MIN_ZOOM = 0.2`，`IMAGE_MAX_ZOOM = 4.0`，极小有效边下限统一为 `4`（与选区最小边长 `4px` 保持一致）。
   - 对极小截图（如 `48 × 32` 图标或 `6 × 6` 色块）：
     `effectiveImageMinWindow(canvasW, canvasH) = { width: Math.min(IMAGE_MIN_WINDOW.width, Math.max(4, Math.round(canvasW))), height: Math.min(IMAGE_MIN_WINDOW.height, Math.max(4, Math.round(canvasH))) }`
   - `effectiveImageMinZoom(canvasW, canvasH) = Math.min(1, Math.max(IMAGE_MIN_ZOOM, minWin.width / cw, minWin.height / ch))`
   - `clampImageZoom(zoom, canvasW, canvasH)`：将 `zoom` 钳制在 `[effectiveImageMinZoom, IMAGE_MAX_ZOOM]` 并保留 4 位小数。
   - **既有公共函数扩展可选 `minWindow` 参数（向后兼容白板默认值 `MIN_WINDOW`）**：
     - `windowSizeFromCanvas(canvasW, canvasH, zoom = 1, minWindow = MIN_WINDOW)`：图片贴图调用时传入 `effectiveImageMinWindow(canvasW, canvasH)`，防止极小图被拉大为 `180×130`；
     - `keepPartiallyInWorkArea(bounds, workArea, minWindow = MIN_WINDOW)`：图片贴图缩放调用时传入 `effectiveImageMinWindow(canvasW, canvasH)`，彻底避免滚轮缩放小图被硬拉回 `180×130`；
     - 新增 `positionBoundsInWorkArea(bounds, workArea)`（**纯位置钳制、绝不截断单边宽高**）：专用于图片贴图重启恢复与原地/剪贴板定位——保持等比算出的 `(width, height)` 原样不变，当窗口小于工作区时钳回 `[workArea.x, workArea.x + workArea.width - width]`；当极端纵横比长图在 `zoom` 下单边超过工作区时退化为 `keepPartiallyInWorkArea`，既防飞出屏幕又绝不把图片单边压扁变形！原有 `clampBoundsToWorkArea` 继续服务白板（白板支持自由宽高比）。
2. **8 向拉边等比缩放公式 `computeAspectResizeResult({ edge, startBounds, canvasSize, startZoom, startCursor, curCursor })`**：
   - `canvasSize` 始终不变，`shiftX = 0, shiftY = 0`；
   - 由光标偏移算原始目标边长：
     - `rawW = hasW ? (startBounds.width - dx) : (hasE ? startBounds.width + dx : startBounds.width)`
     - `rawH = hasN ? (startBounds.height - dy) : (hasS ? startBounds.height + dy : startBounds.height)`
   - 计算等比目标倍率 `rawZoom`：
     - 仅水平边（`e`/`w`）：`rawZoom = rawW / cw`；
     - 仅垂直边（`n`/`s`）：`rawZoom = rawH / ch`；
     - 四角（`nw`/`ne`/`sw`/`se`）：使用对角线向量正交投影 `rawZoom = (rawW * cw + rawH * ch) / (cw * cw + ch * ch)`（连续平滑、无轴切换突变、沿对角线拖 100% 跟手）；
   - 经 `zoom = clampImageZoom(rawZoom, cw, ch)` 钳制，算精确窗口尺寸：
     `nextW = Math.max(4, Math.round(cw * zoom))`，`nextH = Math.max(4, Math.round(ch * zoom))`；
   - 锚点规则：
     - 拉 `e`/`w` 单边：水平锚定对边，垂直保持中心不变；
     - 拉 `n`/`s` 单边：垂直锚定对边，水平保持中心不变；
     - 拉四角：严格锚定对角（如拉 `nw` 锚定右下角 `startBounds.x + startBounds.width` 与 `startBounds.y + startBounds.height`）。
3. **滚轮缩放兼容图片贴图**：
   - `computeZoomBounds({ bounds, canvasSize, nextZoom, workArea, cursor, anchorCenter, kind = 'board' })`：当 `kind === 'image'` 时改用 `clampImageZoom` 与 `minWin = effectiveImageMinWindow(cw, ch)`，并将 `minWin` 传入 `keepPartiallyInWorkArea(raw, workArea, minWin)`，仍保持「左上角锚定 + 光标逼近 20px 内温柔跟进」零跳动算法。
4. **图片贴图初始定位 `initialImagePinBounds({ canvasSize, workArea, existingBoundsList, preferredBounds })`**：
   - 若传入 `preferredBounds`（区域截图原地贴图）：采用 `zoom = 1` 与原选区坐标（经 `keepPartiallyInWorkArea(..., minWin)` 防飞出，绝不单边压扁），视觉原地无缝接管；
   - 若未传 `preferredBounds`（剪贴板图片贴图）：计算不超过 `workArea` 80% 宽高的初始倍率 `fitZoom = Math.min(1, (workArea.width * 0.8) / cw, (workArea.height * 0.8) / ch)`，经 `clampImageZoom` 钳制算出等比宽高 `(width, height)` 后，在光标所在显示器工作区居中弹出、按 `CASCADE_STEP = 28` 阶梯错开已有贴图/白板，并经 `positionBoundsInWorkArea` 保持原比例不压扁。
5. **剪贴板文本卡片布局 `computeTextCardLayout(rawText, workArea)`**：
   - 规范化换行并去除首尾空行，截取前 2000 字符防止极端大文本卡顿；
   - 按中英文字符视觉宽度估算最长行宽与折行后总行数，计算逻辑画布尺寸：宽钳制在 `[300, Math.min(640, workArea.width - 80)]`，高钳制在 `[150, Math.min(460, workArea.height - 80)]`；
   - 返回 `{ canvasSize, noteItem: { id: 1, type: 'note', color: 'neutral', x: 18, y: 16, text, size: 17, rot: 0, scale: 1, maxWidth: canvasSize.width - 36 } }`（通过 `noteItem.maxWidth` 透传卡片可用文本宽度，确保宽卡片与渲染/导出折行宽度严格一致，不出现右侧大片留白或纵向溢出裁切）。

### 4.3 贴图生命周期与剪贴板入口（`src/pin-manager.js`）
1. **统一 `boards` 集合管理、元数据与实时保存分流**：
   - 每个实例新增 `kind: 'board' | 'image'`、`assetFile`、`imageSize`、`bgImage`（仅 `image` 供 `init` 下发）字段。
   - **扩展 `boardMetaOf(b, override)`**：完整包含 `kind: b.kind`、`assetFile: b.assetFile || null`、`imageSize: b.imageSize ? { ...b.imageSize } : null`（以及既有 `id/title/status/createdAt/canvasSize/windowBounds/zoom/opacity/alwaysOnTop/clickThrough`）。
   - **扩展运行期 `saveItems(b, items)` 按 `b.kind` 分流**：
     - `b.kind === 'image'` → 调用 `canvasStore.saveImagePin(boardMetaOf(b), persistable)`（确保运行期 350ms 防抖保存与点击清空涂鸦后**绝不覆写 `kind`/`bg`、绝不因 0 涂鸦删除图片贴图及底图**）；
     - `b.kind === 'board'` → 沿用 `canvasStore.saveBoard(boardMetaOf(b), persistable)`。
   - **修正 `spawnBoardWindow` 聚焦策略**：
     - 窗口显示逻辑由原 `if (inactive || b.mode === 'view')` 改为**仅按 `if (inactive)` 判定**：重启恢复等静默场景显式传 `inactive: true` 走 `win.showInactive()` 不抢焦点；用户主动触发的新建白板、区域截图贴图、剪贴板图片/文字贴图均传 `inactive: false` 走 `win.show(); win.focus()`，确保新建贴图弹出后立即按 `Ctrl+W` 精准关闭贴图而非误关原背景应用！
   - **扩展 `createBoard(opts)`**：支持可选传入 `opts.items`（非空数组时创建后立即落盘 `saveItems` 并置 `needsInitialThumb: true` 下发给 `init`，供剪贴板文字卡片复用）。
   - **`createImagePin({ image, pngBuffer, canvasSize, preferredBounds, title, initialMode = 'view', inactive = false })`**：
     - 若处于全局隐藏状态，先调用 `onResumeVisibility()`；
     - 编码 `pngBuf = pngBuffer || image.toPNG()`，取原图尺寸 `imageSize`；
     - 调用 `canvasStore.saveImageAsset(id, pngBuf)` 落盘原图；
     - 通过 `boardGeom.initialImagePinBounds(...)` 计算初始 `{ bounds, zoom }`；
     - 立即调用 `canvasStore.saveImagePin(...)` 写入索引与空涂鸦 `[]`；
     - 主进程立即用 `nativeImage` 等比缩放到最大边 480px 生成首版缩略图并调用 `canvasStore.saveThumb(id, thumbBuf)`（确保未涂鸦直接关闭归档也有缩略图）；
     - 构造 `bgImage = 'data:image/png;base64,' + pngBuf.toString('base64')` 并在 `did-finish-load` 的 `init` 中发给渲染端。
2. **重启恢复与 `openBoard(id)` 按 `meta.kind` 分流**：
   - `openBoard(id, opts)`（同时导出别名 `openCanvas`）根据 `meta.kind` 自动识别 `'board'` 与 `'image'`：
     - 当 `meta.kind === 'image'` 时：先校验 `assetPath = canvasStore.getAssetPath(id)`（磁盘文件丢失则返回 `null` 安全跳过），读取原图 PNG 转 `bgImage`；使用 `boardGeom.clampImageZoom(meta.zoom || 1, canvasSize.width, canvasSize.height)`、`minWin = boardGeom.effectiveImageMinWindow(canvasSize.width, canvasSize.height)`、`boardGeom.windowSizeFromCanvas(canvasSize.width, canvasSize.height, zoom, minWin)` 与 `boardGeom.positionBoundsInWorkArea(rawBounds, workArea)`（完整保留 `0.2~4.0` 缩放、极小图尺寸与极端长图原比例）；
     - 当 `meta.kind === 'board'` 时：保持原 `clampZoom` / `windowSizeFromCanvas` / `clampBoundsToWorkArea` 逻辑不变。
   - `restorePinnedCanvases()`（`restorePinnedBoards()` 指向同一逻辑，向后兼容）调用 `canvasStore.listPinnedCanvases()`，以 `initialMode: 'view', inactive: true, resetClickThrough: true` 同时恢复上次退出时未关闭的所有白板与图片贴图。
3. **关闭归档与退出冲刷差异**：
   - `closeOrArchiveBoard(id)` 与 `handleBeforeQuit`：
     - `kind === 'board'`：保持子项目 A 规则（0 条可持久化对象自动删除，有内容归档 / 保持 `pinned`）；
     - `kind === 'image'`：**永不因 0 涂鸦删除**，始终调用 `canvasStore.saveImagePin(boardMetaOf(b, { status: 'archived' | 'pinned', clickThrough: false }), persistable)`；若渲染端返回新缩略图则更新，否则保留已有原图缩略图。
4. **拖边缩放与滚轮缩放（全面防 Windows `minSize` 锁死）**：
   - `moveDrag(b)`：
     - `kind === 'image'` 时调用 `boardGeom.computeAspectResizeResult(...)`，在 `b.win.setBounds(res.bounds)` **之前**先调 `b.win.setMinimumSize(1, 1)`，并下发 `board-geometry`（`previewShiftX: 0, previewShiftY: 0, showHud: true`）；`endDrag(b)` 落盘 `windowBounds` 与 `zoom`（无需 `board-commit-shift` 偏移坐标）；
     - `kind === 'board'` 时在拉边 `setBounds` 前同样补齐 `b.win.setMinimumSize(1, 1)`。
   - `wheelZoom(b, payload)`：传入 `kind: b.kind`；无论走 `if (moved) setBounds` 还是 `else if (resized) setSize`，调用前**一律**先调 `b.win.setMinimumSize(1, 1)`，彻底消除逼近光标微移并缩小时被锁死的风险。
5. **右键菜单与导出**：
   - 图片贴图右键菜单：
     - 进入涂鸦
     - 分隔线
     - 复制图片到剪贴板（`Ctrl+C`）
     - 保存图片到文件夹（`Ctrl+S`）
     - 分隔线
     - 还原 100% 原始尺寸（`Math.abs(b.zoom - 1) > 0.001` 时可用）
     - 分隔线
     - 窗口置顶（checkbox）
     - 鼠标穿透（checkbox；通知文案：「贴图已开启鼠标穿透」）
     - 分隔线
     - 关闭并归档（`Ctrl+W`）
   - 导出文件名前缀：白板用 `WB_YYYYMMDD_HHMMSS.png`，图片贴图用 `PIN_YYYYMMDD_HHMMSS.png`，均保存至 `shotsDir()`。
6. **剪贴板贴图 `pasteFromClipboard()`**：
   - 优先检查 `clipboard.readImage()`：若非空，按光标所在显示器 `scaleFactor` 将物理像素转为逻辑 `canvasSize = { width: Math.max(4, Math.round(sz.width / sf)), height: Math.max(4, Math.round(sz.height / sf)) }`，调用 `createImagePin({ image: clipImg, canvasSize })`；
   - 否则检查 `clipboard.readText()`：若 `trim()` 非空，调用 `boardGeom.computeTextCardLayout(text, workArea)`，调用 `createBoard({ canvasSize, items: [noteItem], title: '便签 ' + 时间, initialMode: 'view', inactive: false, needsInitialThumb: true })`，创建后立即落盘 `items`，并在渲染端收到 `init`（含 `needsInitialThumb: true`）→ `mode: 'view'` 时自动生成并上传首版缩略图；
   - 若两者皆空：发送温和系统通知「剪贴板为空，无法贴图」「请先复制图片或文字后再使用剪贴板贴图」。

### 4.4 渲染壳、底图承载与原图级高清导出（`overlay/*`）
1. **`overlay/overlay.html` & `overlay.css`**：
   - `#board-stage` 内在 `<svg id="canvas">` 之前加入 `<img id="board-bg-img" alt="" draggable="false">`，默认 `display: none`。
   - 所有白板壳层样式选择器同时匹配 `body[data-surface="board"]` 与 `body[data-surface="image"]`。
   - 图片贴图专属样式：
     - `body[data-surface="image"] #board-surface`：`background: transparent; border-radius: 0; overflow: hidden;`；
     - `body[data-surface="image"] #board-surface::after`：浮在底图之上（`pointer-events: none; z-index: 11;`）的 1px 双层内描边 `box-shadow: inset 0 0 0 1px rgba(0,0,0,0.28), inset 0 0 0 2px rgba(255,255,255,0.18)`，保证任意亮/暗壁纸与白/黑截图边缘都清晰可辨且不吞占像素；
     - `body[data-surface="image"] #board-bg-img`：`display: block; position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; object-fit: fill;`。
2. **`overlay/overlay.js` & `overlay/board-shell.js`**：
   - `surfaceKind` 支持 `'window' | 'board' | 'image'`，辅助判断 `const isPinSurface = () => surfaceKind === 'board' || surfaceKind === 'image'`。
   - **便签动态最大宽度支持（剪贴板宽文字卡片对齐）**：`overlay/overlay.js` 的 `makeNote(item)` 在 `Number.isFinite(item.maxWidth) && item.maxWidth > 0` 时设置 `div.style.maxWidth = Math.round(item.maxWidth) + 'px'`（未设置时保持 CSS 默认 `340px`，零影响既有便签）。
   - **同帧贴合防拉边闪烁**：`board-shell.js` 的 `applyStageTransform()` 中，仅当 `surfaceKind === 'board'` 且处于拉边扩纸（`(dragging && dragging.kind === 'resize') || previewShiftX !== 0 || previewShiftY !== 0`）时走 `scale(zoom) translate(previewShiftX, previewShiftY)`；`surfaceKind === 'image'` 的拉边与滚轮缩放因 `canvasSize` 恒定、`previewShift` 恒为 0，**一律走 `ResizeObserver` 驱动的同帧贴合 `scale(vw / cw, vh / ch)`**，消除拉边跨帧黑边/裁切闪烁。
   - **首版缩略图必触发**：`board-shell.js` 在 `init(data)` 时若 `data.needsInitialThumb === true`，立刻置 `thumbDirty = true`，紧接着收到的 `mode: 'view'` 触发 `onModeChanged('view') -> refreshThumbIfDirty()` 必然生成并上传首版缩略图。
   - **图片贴图清空与缩略图刷新时机**：收到 `init` 且 `surfaceKind === 'image'` 时，设置 `#board-bg-img.src = data.bgImage`，工具栏 📷 提示「导出高清贴图（底图+涂鸦，复制剪贴板并保存 PNG）· 右键=框选局部截图」，清空按钮提示「清空贴图上的涂鸦（保留原图）」；点击清空按钮清零 `items` 后立即 `save()`，并置 `thumbDirty = true` 且在 350ms 防抖后异步刷新一次纯净底图缩略图（切回 `view`/失焦/归档时亦会兜底刷新）。
   - `board-shell.js` 的 `buildThumbDataURL()` 与 `board-flush`：对 `image` 画布，**即使 `persistableCount() === 0` 也正常生成缩略图**（合成纯净底图）。
3. **`overlay/export-canvas.js`**：
   - `drawNote(ctx, item, colors)` 同步尊重 `item.maxWidth`：若 `Number.isFinite(item.maxWidth) && item.maxWidth > 0`，取 `maxTextW = Math.max(48, Math.round(item.maxWidth) - padX * 2)`，否则保持原默认值 `328`（确保宽文字卡片的离屏 PNG 与缩略图折行与页面 DOM 像素级一致）。
   - `renderBoardPng` 新增可选参数 `surfaceKind`、`bgImage`、`imageSize`：
     - 当 `surfaceKind === 'image' && bgImage` 时：
       - 先加载原始底图 `baseImg = await loadImage(bgImage)`；
       - 高清导出分辨率取：`baseW = (imageSize && imageSize.width) || baseImg.naturalWidth || canvasW`，`baseH = (imageSize && imageSize.height) || baseImg.naturalHeight || canvasH`；若未设 `maxEdge`，取 `scaleX = Math.max(baseW / canvasW, window.devicePixelRatio || 1)`（确保**至少达到原图 100% 物理像素分辨率，绝不降采样糊图**），输出 `outW = Math.max(baseW, Math.round(canvasW * scaleX))`、`outH = Math.max(baseH, Math.round(canvasH * scaleX))`；
       - 若设了 `maxEdge`（缩略图 480px），按 `Math.min(1, maxEdge / Math.max(baseW, baseH))` 算出清晰缩略图尺寸；
       - 第一步不再涂白底，而是 `ctx.drawImage(baseImg, 0, 0, outW, outH)` 绘入无损原图（保留透明 PNG 通道）；
       - 后续步骤与白板一致：荧光笔独立 SVG 层以 `multiply` 叠加在原图之上 → 笔迹/箭头/方框/标尺 SVG 层 → 按 `outW / canvasW` 与 `outH / canvasH` 缩放绘制 `loupe` 与 `note`。

---

## 5. 快捷键激活与托盘菜单改动

### 5.1 快捷键（`src/hotkeys.js`）
将原预留的 2 个动作激活为正式活跃动作（活跃热键变为 6 个，仅 `history` 保留预留）：

| 动作 ID | 显示名称 | 默认值 | 回退链 | 状态 |
| --- | --- | --- | --- | --- |
| `regionShot` | 区域截图 | `Control+Alt+S` | `['Control+Alt+S', 'Control+Shift+Alt+S']` | **活跃（子项目 B 启用）** |
| `pastePin` | 剪贴板贴图 | `Control+Alt+V` | `['Control+Alt+V', 'Control+Shift+Alt+V']` | **活跃（子项目 B 启用）** |
| `history` | 历史画布库 | `Control+Alt+L` | `['Control+Alt+L']` | 预留（子项目 C 生效） |

说明：`main.js` 的冷启动 `app.whenReady()` 传给 `createTray(...)` 的初始键位对象、原生兜底菜单 `buildTrayMenu()` 以及运行期热更新回调 `syncHotkeyBindings()` 均需同步纳入 `regionShotKey` 与 `pastePinKey`（避免冷启动首次展开托盘菜单显示 `—`），并同步更新托盘 `tooltip`。

### 5.2 托盘菜单（`tray-menu/menu.html` & `main.js`）
在顶部快捷操作区（紧邻「新建悬浮白板」）新增 2 项：
- **区域截图**（`data-action="region-shot"`，右侧显示当前 `regionShotKey`；主进程收到 `tray-action: 'region-shot'` 时在 `menuSurface.close()` 后延迟 `100ms` 再启动 `snipManager.start()`，等待 Windows DWM 完成托盘菜单透明度归 0 的画面合成，避免把刚关闭的托盘菜单截进定格图）
- **剪贴板贴图**（`data-action="paste-pin"`，右侧显示当前 `pastePinKey`）
- 点击「解除所有白板穿透」文案升级为「解除所有画布穿透 (N)」（同时覆盖白板与图片贴图；`menu-state` 仍沿用 `clickThroughCount` 字段完全兼容）。
- `tray-menu/menu.html` 对缺省的 `regionShotKey`/`pastePinKey` 安全回退 `'—'`，确保既有 `test/e2e-menu.js` 全绿。

---

## 6. 完整 IPC 契约表

### 6.1 选区器专用通道（`snip-*`，全部使用 `ipcMain.on`）
| 通道 | 方向 | Payload | 行为 |
| --- | --- | --- | --- |
| `snip-init` | M → R | `{ displayId, displayBounds, scaleFactor, imageDataURL, imageSize, windows }` | 下发本屏定格图像、分辨率及本地 DIP 可吸附窗口列表 |
| `snip-ready` | R → M | `{ displayId }` | 渲染首帧绘制完成，通知主进程展示选区窗并聚焦光标所在屏 |
| `snip-hover-display` | R → M | `{ displayId }` | 未锁定选区时鼠标移入该屏，主进程切换焦点并清除他屏悬停框 |
| `snip-clear-hover` | M → R | 无 | 清除当前屏的窗口吸附高亮框与放大镜 |
| `snip-lock-display` | R → M | `{ displayId }` | 该屏进入拉框/选中态，主进程记录 `lockedDisplayId` 并向其余屏广播 `snip-lock-state { locked: true }` |
| `snip-unlock-display` | R → M | `{ displayId }` | 该屏右键撤销回到 `idle`，主进程清空 `lockedDisplayId` 并向其余屏广播 `snip-lock-state { locked: false }` |
| `snip-lock-state` | M → R | `{ locked: boolean }` | 通知非锁定屏进入或退出安静锁定遮罩态（`locked: true` 时清空悬停框/放大镜并忽略鼠标拉框，仅保留 `Esc` 退出） |
| `snip-copy-color` | R → M | `{ text }` | 将光标像素 `HEX`/`RGB` 色值写入剪贴板（不退出截图） |
| `snip-action` | R → M | `{ displayId, action: 'pin' \| 'copy' \| 'save', rect: { x, y, width, height } }` | 销毁选区窗，按原物理截图无损裁剪并执行贴图/复制/保存 |
| `snip-cancel` | R → M | 无 | 取消截图，销毁全部选区窗并释放内存抓图 |

### 6.2 画布初始化与既有通道扩展
| 通道 | 方向 | 新增/变更字段 | 行为 |
| --- | --- | --- | --- |
| `init` | M → R | `surfaceKind: 'window' \| 'board' \| 'image'`，新增 `bgImage?`、`imageSize?`、`needsInitialThumb?` | `image` 模式加载原图底图并启用等比缩放外壳；`needsInitialThumb` 置脏后自动上传首版缩略图 |
| `tray-action` | R → M | 新增 `'region-shot'`、`'paste-pin'` | 触发区域截图或剪贴板贴图 |
| `menu-state` | M → R | 新增 `regionShotKey`、`pastePinKey` | 托盘展示最新区域截图与剪贴板贴图快捷键 |

---

## 7. 边界与异常处理

1. **抓屏失败 / 系统权限限制**：`desktopCapturer.getSources` 抛错或某屏缩略图为空时，中止并清理已建窗，弹系统通知说明原因，绝不残留黑屏顶层窗。
2. **选区过程中触发其它操作**：
   - 再次按区域截图快捷键：幂等忽略防重入；
   - 按窗口标注快捷键：`toggleAnnotate()` 在入口最前面（修改 `annotationsHidden` 之前）检查 `if (snipManager.isActive()) return;` 直接忽略，且 `isOwnUtilityWindow()` 同步覆盖 `snipManager.isOwnWindow(fg)`，绝不给选区窗套透明标注浮层；
   - 触发新建白板 / 剪贴板贴图 / 全局显隐切换：若 `snipManager.isActive()` 先调 `snipManager.cancel()` 关闭选区再执行目标动作；
   - 按 `Esc` 或 `app.on('before-quit')` 开头：强制调用 `snipManager.cancel()` 释放选区窗与内存截图缓存。
3. **极小截图与超大图**：
   - 截图宽高 `< 4px` 视为误点击，不进入选区完成态；
   - 小图（如 `40×30` 图标）贴图保持 `40×30` 原尺寸不被强拉变形，且允许放大到 `4.0×` 方便查看与标注；
   - 超大剪贴板图片（如 4K 壁纸）自动缩至当前显示器工作区 80% 展示，保留 100% 原始 PNG 资产，右键可还原 100% 原始尺寸，导出永远保持 4K 原图分辨率。
4. **磁盘资产文件缺失容错**：若用户手动删除了 `assets/<id>.png`，`listPinnedCanvases()` 与 `openBoard(id)` 会校验文件存在性并安全跳过，不崩溃、不弹出破损空白窗。
5. **剪贴板文本安全限制**：仅提取纯文本，去除首尾空行，截断超 2000 字避免超大日志卡顿渲染，生成 `rot: 0` 的规整便签纯白卡片。

---

## 8. 测试与验证计划

### 8.1 纯 Node 单元测试（TDD）
1. **新增 `test/unit-snip-geom.js`**：
   - `projectWindowsToDisplay`（跨屏裁剪、异构原点平移、过滤极小交集、保持 Z 序）；
   - `hitTestWindow`（重叠窗口优先命中顶层、空白处返回 `null`）；
   - `normalizeRect`、`moveSelectionRect`、`resizeSelectionRect`（8 个手柄及边界钳制）、`nudgeSelectionRect`（1px / 10px 与边角钳制）；
   - `placeMagnifier`（四边越界翻转）；
   - `placeActionBar`（下方→上方→全屏内部右下角三级回退）；
   - `formatColor`（HEX 大写 / RGB 格式）。
2. **扩展 `test/unit-board-geom.js`**：
   - `effectiveImageMinZoom` / `clampImageZoom`（常规图与极小图标 `40×30` 不强行拉大）；
   - `computeAspectResizeResult`（单边居中锚定、四角对角线投影等比缩放与对角严格锚定、`canvasSize` 不变）；
   - `computeZoomBounds(..., kind: 'image')`；
   - `initialImagePinBounds`（原地贴图保持坐标 vs 剪贴板超大图自动缩至 80% 工作区）；
   - `computeTextCardLayout`（短文本/多行中文/超长文本截断与尺寸边界）。
3. **扩展 `test/unit-canvas-store.js`**：
   - `saveImageAsset` / `getAssetPath` / `saveImagePin`（0 涂鸦仍持久化不删）；
   - `saveBoardMeta` 不覆盖 `bg: 'image'`；
   - `listPinnedCanvases`（混合恢复 `board` + `image`，资产文件缺失时安全跳过，且 `listPinnedBoards` 仍仅返 `board`）；
   - `deleteCanvas` 同步清理 `assets/<id>.png`、`items/<id>.json`、`thumbs/<id>.png`。
4. **更新 `test/unit-hotkeys.js`**：
   - 验证冷启动注册 6 个活跃快捷键（含 `regionShot`、`pastePin`），仅 `history`（`Control+Alt+L`）为预留槽位；
   - 验证活跃动作撞预留槽位 `Control+Alt+L` 自动让位。

### 8.2 Electron 端到端测试
- **新增 `test/e2e-snip-pin.js`**：
  1. **选区视图渲染与交互**：加载真实 `snip/snip.html` 喂入构造的高清棋盘/纯色测试图与模拟窗口列表，验证窗口悬停吸附命中、单击选中窗口、8 手柄微调、方向键 1px 移动、像素放大镜取色（HEX/RGB 切换与 `C` 键派发 `snip-copy-color`）、右键撤销选区、`Enter` 派发 `snip-action(pin)`；
  2. **选区裁剪与贴图/复制/保存全链路**：通过 `snipManager` 注入确定性抓屏图，执行 `pin` / `copy` / `save` 三条路径，校验原地坐标精确贴出图片贴图、剪贴板图像尺寸准确、`WA_*.png` 落盘；
  3. **图片贴图等比缩放与真实 OS 窗口尺寸校验**：验证默认进入查看态、`data-surface="image"`、底图渲染、8 向拉边等比缩放（`canvasSize` 不变、`bounds` 与 `innerWidth/innerHeight` 等比变化且锚点准确）、滚轮放大与缩小（校验 `win.getBounds()` 真实变大与缩小不被 `minSize` 锁死）；
  4. **图片贴图涂鸦、清空保底图与原图级高清导出**：进入涂鸦态绘制笔迹/荧光笔/便签 → 缩小到 0.5× → 离屏导出 `copy-and-save` 验证输出 PNG 分辨率 ≥ 原图分辨率且含涂鸦像素 → 点击清空按钮验证矢量涂鸦归零但底图仍在、索引记录未被删除；
  5. **剪贴板贴图**：写入图片到剪贴板触发 `pasteFromClipboard()` 验证自动生成图片贴图（超大图自动适配 80% 工作区缩放）；写入多行纯文本触发 `pasteFromClipboard()` 验证生成带便签的纯白卡片画布；
  6. **无感归档与重启恢复**：0 涂鸦图片贴图关闭后验证变为 `archived` 且底图与缩略图仍存在；桌面留存图片贴图经 `before-quit` 冲刷后保持 `pinned`，`restorePinnedCanvases()` 重启后安静查看态原位恢复。

### 8.3 全量回归验证基线（合并前必须全部通过）
```powershell
# 1. 全量纯 Node 单元测试
Get-ChildItem test\unit-* | Sort-Object Name | ForEach-Object {
  if ($_.Name -eq 'unit-shot-notifications.cjs') { node --expose-gc $_.FullName } else { node $_.FullName }
}

# 2. 核心 Electron E2E 测试（含新增 e2e-snip-pin.js）
.\node_modules\.bin\electron.cmd test\e2e-snip-pin.js
.\node_modules\.bin\electron.cmd test\e2e-board.js
.\node_modules\.bin\electron.cmd test\e2e-hotkeys-ui.js
.\node_modules\.bin\electron.cmd test\e2e-menu.js
.\node_modules\.bin\electron.cmd test\e2e-responsive-toolbar.js
.\node_modules\.bin\electron.cmd test\e2e-shot-ui.js
```
