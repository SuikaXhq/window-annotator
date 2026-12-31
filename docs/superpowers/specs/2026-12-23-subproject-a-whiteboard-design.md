# 子项目 A 设计规格：新存储底座 + 纯白独立悬浮白板 + 可配置快捷键

- **日期**：2026-12-23
- **分支**：`feat/subproject-a-whiteboard`
- **关联路线图**：[docs/ROADMAP.md](../../ROADMAP.md)

## 1. 目标与范围

### 1.1 目标
在完全保持现有 Window Annotator 窗口跟随标注能力与全部既有测试兼容的前提下，完成以下三项核心能力：
1. **统一分片存储底座**：为白板、后续贴图与历史画布库建立分片持久化与自动缩略图机制，同时兼容既有 `data/annotations.json`。
2. **纯白独立悬浮白板**：按快捷键即可在桌面弹出独立置顶的纯白画布（不附着任何窗口），复用现有矢量绘图引擎与响应式工具栏，支持双态交互、拉边扩画纸、滚轮整体缩放、离屏高清导出、无感保存归档与重启自动恢复。
3. **可配置全局快捷键**：默认使用 `Ctrl+Alt+xxx` 组合键，支持托盘打开可视化配置页修改、实时校验冲突并热重载生效，预留子项目 B/C 的快捷键配置项。

### 1.2 明确不做的范围（YAGNI）
- 不提供多种纸张背景预设或网格背景（白板背景固定为纯白 `#ffffff`）。
- 白板不附着/不绑定任何外部应用窗口，不做 UIA 滚动跟随。
- 本阶段不做全屏框选截图与剪贴板贴图（归属子项目 B）。
- 本阶段不做历史画布库浏览器界面（归属子项目 C，但本阶段必须完整产出可供其直接消费的索引、分片 JSON 与缩略图）。
- 本阶段不新增椭圆、序号、选择移动工具等新绘图原语（归属子项目 D）。

---

## 2. 架构设计（方案一：共享绘图内核 + 主进程独立管理器 + 分片存储）

### 2.1 模块拆分与职责边界

| 模块文件 | 所在进程 | 单一职责 | 依赖与构造方式 |
| --- | --- | --- | --- |
| `src/canvas-store.js` | 主进程 | 分片画布 CRUD、索引读写、缩略图保存、原子落盘、空板清理、窗口标注元数据同步 | 工厂函数 `createCanvasStore({ baseDir })`，仅依赖 Node `fs`/`path`/`crypto` |
| `src/board-geom.js` | 主进程 | 纯几何计算：新白板弹出定位、阶梯防重叠、工作区钳制、拉边扩纸吸附与坐标偏移换算、有效缩放边界与中心缩放换算 | 无（纯函数，可直接单测） |
| `src/hotkeys.js` | 主进程 | 快捷键默认方案、配置读写、格式归一化与校验、Electron 全局注册与冲突回退、录键暂停/恢复、热更新 | 工厂函数 `createHotkeys({ settings, globalShortcut, actions })` |
| `src/pin-manager.js` | 主进程 | 独立悬浮白板窗口创建、拖移/拉边几何同步、原生右键菜单、无感归档、关闭/退出冲刷状态机、重启恢复、全局显隐联动、穿透解除 | 工厂函数 `createPinManager({ BrowserWindow, Menu, screen, clipboard, nativeImage, canvasStore, boardGeom, ... })` |
| `overlay/export-canvas.js` | 渲染进程 | 离屏高清 PNG 合成渲染（纯白底 + 含 `multiply` 混合的独立 SVG 层 + DOM 便签/放大镜）与预览缩略图生成 | IIFE 封装，挂载于 `window.WAExportCanvas`，不声明顶层全局变量 |
| `overlay/board-shell.js` | 渲染进程 | 独立白板外壳交互（查看态拖动/四边拉伸/滚轮缩放/`Alt+滚轮`透明/双击切涂鸦/右键菜单、涂鸦态拉边/`Space` 拖动/顶条拖动、关闭前冲刷） | IIFE 封装，挂载于 `window.WABoardShell`，不独立监听 `init`/`mode` |
| `overlay/overlay.js` + `overlay/overlay.html` + `overlay/overlay.css` | 渲染进程 | 共享矢量绘图内核与响应式工具栏，通过 `document.body.dataset.surface`（`'window' \| 'board'`，默认 `'window'`）隔离模式差异 | `<script>` 顺序加载：`export-canvas.js` → `board-shell.js` → `overlay.js` |
| `settings/hotkeys.html` | 渲染进程 | 轻量磨砂玻璃快捷键配置窗口（录键时自动暂停全局热键、冲突反馈、恢复默认） | `electron` IPC |
| `main.js` & `tray-menu/menu.html` | 主进程/托盘 | 组装并依赖注入上述工厂模块；路由共享 IPC；本应用窗口守卫；动态同步快捷键文案；托盘新增「新建白板」「解除所有白板穿透」「快捷键设置…」 | 上述模块 |

### 2.2 既有测试与加载兼容性硬约束
1. **顶层 `electron` 最小依赖与工厂注入约束**：
   - `test/unit-shot-notifications.cjs` 通过自定义 `vm` fixture 加载 `main.js`，仅拦截 `main.js` 直接 `require('electron')` 与 `require('./src/settings')`（仅提供 `app`、`ipcMain.on`、`nativeImage`、`Notification`、`clipboard`、`screen`、`desktopCapturer`、`shell`，且仅在 vm 内注入 `process.env.WA_TEST = '1'`）。
   - 因此 `src/hotkeys.js`、`src/pin-manager.js`、`src/canvas-store.js` **禁止**在模块顶层直接 `require('electron')` 或执行 OS/磁盘 I/O；一律导出工厂函数，由 `main.js` 将 `electron` API、`settings`、`isTest`、`baseDir` 显式注入。
   - 所有主进程 IPC 统一使用 `ipcMain.on`（禁止在模块顶层调用 `ipcMain.handle`）。
2. **渲染进程脚本隔离与单 Listener 约束**：
   - `test/browser-itemzoom.cjs` 将非 `'electron'` 的 `window.require(...)` 一律重定向到 `src/regions.js`，且其 `ipcRenderer` stub 的 `on(name, fn)` 采用单槽覆盖（`handlers[name] = fn`）且仅实现 `on`/`send`。
   - 因此：
     - `overlay/export-canvas.js` 与 `overlay/board-shell.js` 必须以 IIFE 封装，禁止顶层声明 `ipcRenderer` 等变量（避免与 `overlay.js` 顶层 `const { ipcRenderer }` 冲突）；
     - `overlay/overlay.html` 必须按 `export-canvas.js` → `board-shell.js` → `overlay.js` 顺序加载；
     - `overlay.js` 禁止 `require('./board-shell')` 或 `require('./export-canvas')`，改为防御式调用 `window.WABoardShell` / `window.WAExportCanvas`；
     - `board-shell.js` 禁止独立调用 `ipcRenderer.on('init', ...)` 或 `ipcRenderer.on('mode', ...)`，由 `overlay.js` 单点监听后委托回调，且全渲染层仅使用 `ipcRenderer.on` / `ipcRenderer.send`。
3. **默认 `window` 模式零回归约束**：
   - `document.body.dataset.surface` 默认为 `'window'`，且 `mode` 切换只改 `body.className`（不动 `dataset.surface`），保证不发 `init` 直接发 `mode` 的渲染测试行为完全不变。
   - 白板专属按钮（`#board-close`）、拖拽条与拉伸热区在 `surface="window"` 下全部 `display: none`。
4. **测试数据与启动恢复隔离约束**：
   - `main.js` 构造 `canvasStore` 时按优先级选取 `baseDir`：`process.env.WA_CANVAS_DIR` →（若 `process.env.WA_TEST === '1'` 则为 `path.join(os.tmpdir(), 'wa-test-canvases-' + process.pid)`）→ 默认 `path.join(__dirname, 'data', 'canvases')`。确保既有 E2E 测试（`e2e-main.js`、`e2e-visibility.cjs`）绝不污染仓库 `data/canvases/`。
   - `main.js` 在 `process.env.WA_TEST === '1'` 时跳过启动自动调用 `pinManager.restorePinnedBoards()`，由 `test/e2e-board.js` 显式调用验证。
5. **本应用自建窗口守卫（`toggleAnnotate()`）**：
   - 按窗口标注快捷键时，主进程先检查前台 `fg` 是否属于本应用自建窗口：
     - 若 `fg` 是已有窗口标注浮层：沿用原行为退出其标注模式；
     - 若 `fg` 是独立悬浮白板窗口：直接切换该白板的 `draw`/`view` 模式，**绝不**为其再套一层透明窗口标注浮层；
     - 若 `fg` 是托盘菜单窗或快捷键设置窗：直接忽略返回。

---

## 3. 数据模型与存储设计（`src/canvas-store.js`）

### 3.1 目录结构

```text
data/
  annotations.json          # 保留：既有窗口标注完整存档（100% 向后兼容）
  settings.json             # 保留：应用设置 + 新增 hotkeys 配置段
  canvases/
    index.json              # 统一画布索引（供启动恢复 & 子项目 C 历史库读取）
    items/
      <id>.json             # 单张独立画布的矢量 items 数组
    thumbs/
      <id>.png              # 自动生成的 PNG 预览缩略图（最大边 480px）
```

### 3.2 索引记录结构（`index.json`）

`index.json` 为 `{ version: 1, canvases: Record<string, CanvasMeta> }`，单条 `CanvasMeta`：

```js
{
  id: 'board_1734937000000_a1b2', // 唯一 ID（窗口标注使用稳定哈希 win_<sha1前12位>）
  kind: 'board',                  // 'board' | 'image' | 'window'
  title: '白板 12-23 15:10',      // 固定初始标题，不随编辑跳动；窗口标注取 storeKey 标题
  status: 'pinned',               // 'pinned'（留在桌面）| 'archived'（已关闭归档进历史）
  createdAt: 1734937000000,
  updatedAt: 1734937050000,
  bg: '#ffffff',                  // 固定纯白；window 类型为 'transparent'
  canvasSize: { width: 560, height: 400 }, // 逻辑纸面尺寸（DIP）；window 类型为 null
  windowBounds: { x: 400, y: 260, width: 560, height: 400 }, // 屏幕窗口矩形（DIP）；window 类型为 null
  zoom: 1,                        // 视图缩放倍率；window 类型为 1
  opacity: 1,                     // 窗口不透明度（0.25 ~ 1）
  alwaysOnTop: true,              // 独立置顶状态
  clickThrough: false,            // 鼠标穿透（重启恢复时强制重置为 false）
  itemCount: 3,                   // 可持久化涂鸦对象数量
  textPreview: '第一条便签内容',   // 提取自 note 对象的纯文本摘要（上限 160 字）
  thumbFile: 'thumbs/board_1734937000000_a1b2.png', // 相对 canvases/ 路径；window 或尚未生成为 null
  storeKey: null                  // 仅 kind='window' 时存放原 "exe|title" 键
}
```

### 3.3 持久化、冲刷状态机与清理规则
1. **原子写入**：写 `index.json`、`items/<id>.json`、`thumbs/<id>.png` 均先写同目录临时文件 `<target>.tmp.<pid>.<rand>` 再 `fs.renameSync` 原子替换。
2. **空板不落盘 / 清空即清理**：
   - 可持久化对象：`persistable = items.filter(it => it && it.type !== 'loupe')`。
   - 新建白板在内存生成 `id`，仅当 `persistable.length > 0` 时写入分片与索引。
   - 若已有存档的白板被清空为 0 条，或空板关闭：立即删除其 `items/<id>.json`、`thumbs/<id>.png` 与 `index.json` 对应项。
3. **无感落盘与缩略图刷新**：
   - 涂鸦变化 350ms 防抖发送 `annotations-changed` 落盘 `items/<id>.json` 并更新 `index.json`。
   - 切回查看态、窗口失焦、或关闭/退出冲刷时，若内容或纸面尺寸相对上次缩略图有变化且有持久化内容，静默生成缩略图（最大边 480px）并落盘。
4. **关闭/退出冲刷状态机（防 350ms 防抖丢数据 & 防退出误归档）**：
   - `pinManager` 维护退出状态机 `quitPhase: 'idle' | 'flushing' | 'flushed'`：
     - **单板关闭（工具栏 × / 右键关闭 / `Ctrl+W` / `Alt+F4`）**：`win.on('close', e)` 在 `quitPhase === 'idle'` 且尚未冲刷完成时 `e.preventDefault()`，转为执行 `archiveBoard(id)`；当 `quitPhase !== 'idle'` 时直接放行（绝不把退出的白板误标为 `'archived'`！）。
     - **`app.on('before-quit', e)`**：
       - 若 `quitPhase === 'flushed'` 或无存活白板：直接放行；
       - 若 `quitPhase === 'flushing'`：幂等 `e.preventDefault()` 等待已有冲刷完成；
       - 若 `quitPhase === 'idle'` 且存在存活白板：`e.preventDefault()`，置 `quitPhase = 'flushing'`，并发对所有未销毁白板执行 `flushBoard(id, 'quit')`（单板 800ms 超时兜底），全部落盘后保持有内容白板 `status === 'pinned'`（空板清理），置 `quitPhase = 'flushed'` 再调用 `app.quit()`。
   - **渲染端冲刷容错**：收到 `board-flush` 后：
     1. 显式调用便签提交函数（直接将所有 `.note.editing` 的 `innerText` 落回 `item.text`、删空便签并移除编辑态，不依赖失焦窗口上的 `div.blur()` 是否触发事件）；
     2. `clearTimeout(saveTimer)` 取消滞后防抖；
     3. 用 `try/catch` 离屏生成缩略图（失败时 `thumbDataURL = null`，绝不阻塞）；
     4. 立即发送 `board-flushed` 回传最终持久化 `items` 与 `thumbDataURL`。
5. **重启恢复**：
   - `pinManager.restorePinnedBoards()` 读取 `kind === 'board' && status === 'pinned' && itemCount > 0` 的条目；
   - 经 `board-geom.clampBoundsToWorkArea` 钳制进当前有效显示器工作区，以安静 `view` 查看态恢复（`showInactive()` 不抢焦点，`clickThrough` 复位为 `false`）。
6. **窗口标注向后兼容**：
   - `main.js` 保持读写 `src/store.js`（`data/annotations.json`），同时调用 `canvasStore.syncWindowMeta(storeKey, items)` 同步轻量元数据到 `index.json`。

---

## 4. 独立悬浮白板几何与交互设计

### 4.1 严格闭合的几何模型（`src/board-geom.js`）
核心原则：**无透明外边距（`BOARD_PAD = 0`）**，白板卡片 100% 填满窗口，外框描边采用纯内阴影（`box-shadow: inset 0 0 0 1px rgba(0,0,0,0.14)`，不用会缩减内容区 1px 的 `border`），逻辑纸面与窗口屏幕像素始终严丝合缝。

- **常量**：
  - `BOARD_PAD = 0`
  - `DEFAULT_CANVAS = { width: 560, height: 400 }`
  - `MIN_CANVAS = { width: 220, height: 150 }`
  - `MIN_WINDOW = { width: 180, height: 130 }`
  - `MIN_ZOOM = 0.35`, `MAX_ZOOM = 2.5`, `ZOOM_STEP = 0.1`
  - `CASCADE_STEP = 28`
- **不变量与闭合公式**：
  1. **有效缩放下界**：
     `effectiveMinZoom(canvasW, canvasH) = Math.min(1, Math.max(MIN_ZOOM, MIN_WINDOW.width / canvasW, MIN_WINDOW.height / canvasH))`
  2. **窗口尺寸换算**：
     `windowSizeFromCanvas(canvasW, canvasH, zoom) = { width: Math.round(canvasW * zoom), height: Math.round(canvasH * zoom) }`
  3. **拖拽移动与四边/四角拉伸（防高 DPI 漂移 & 防舍入跳变）**：
     - 拖拽开始时，主进程记录 `startCursor`、`startBounds`、`startCanvasSize`、`zoom`、`edge`。全程按当前光标与 `startCursor` 的绝对差值 `(dx, dy)` 计算，不逐帧累加。
     - **拉边吸附公式**（同时保障 `windowBounds === round(canvasSize * zoom)`、`zoom >= effectiveMinZoom`、零抖动三大不变量）：
       - 逻辑纸面下界：`minCanvasW = Math.max(MIN_CANVAS.width, Math.ceil(MIN_WINDOW.width / zoom))`，`minCanvasH = Math.max(MIN_CANVAS.height, Math.ceil(MIN_WINDOW.height / zoom))`；
       - 先由光标偏移算出原始目标宽高 `(rawW, rawH)`，再求逻辑纸面：`nextCanvasW = Math.max(minCanvasW, Math.round(rawW / zoom))`、`nextCanvasH = Math.max(minCanvasH, Math.round(rawH / zoom))`；
       - 将最终窗口尺寸吸附回精确值：`snappedW = Math.round(nextCanvasW * zoom)`、`snappedH = Math.round(nextCanvasH * zoom)`；
       - 含左边界（`w`/`nw`/`sw`）时固定右边：`nextX = (startBounds.x + startBounds.width) - snappedW`，逻辑偏移 `shiftX = nextCanvasW - startCanvasW`；含右边界时 `nextX = startBounds.x`、`shiftX = 0`；
       - 含上边界（`n`/`nw`/`ne`）时固定底边：`nextY = (startBounds.y + startBounds.height) - snappedH`，逻辑偏移 `shiftY = nextCanvasH - startCanvasH`；含下边界时 `nextY = startBounds.y`、`shiftY = 0`。
     - **左/上边扩缩预览与提交**：
       - 拖拽中通过 `board-geometry` 下发 `{ canvasSize, zoom, previewShiftX: shiftX, previewShiftY: shiftY }`，渲染层仅视觉平移 `#board-stage`（不改持久化坐标、不高频落盘）；
       - 松手结束（或窗口 `blur` 意外中断）时，主进程必须终止 drag session 并下发 `board-commit-shift`（即使 `shiftX === 0 && shiftY === 0` 也通知渲染端将 `previewShift` 复位为 `0`）；若 `shiftX !== 0 || shiftY !== 0`，渲染端一次性将 `(shiftX, shiftY)` 叠加到所有 `items`（`points`、`from`/`to`、`note.x/y`、`loupe.x/y`）以及 `undoStack` 中缓存的 `del` 项坐标并保存。允许缩纸时坐标临时为负，不裁切删除，拉回即可复原。
  4. **查看态滚轮零跳动缩放**：
     - 渲染端将 `wheel` 事件按标准滚轮格数归一化（兼容普通鼠标与高精度平滑滚轮/触控板），并在 `requestAnimationFrame` 内合并同帧事件，发送等比因子 `{ factor: Math.pow(1.08, steps) }`（同时兼容旧 `{ delta }` 与 `{ reset: true }`）。
     - 默认**锚定窗口左上角**（保持 `x, y` 不变，先 `setMinimumSize(1, 1)` 防止 Electron Windows 下 `resizable: false` 锁死最小尺寸，再调 `win.setSize(nextW, nextH)` 走 `SWP_NOMOVE`，彻底消除 DWM 移动旧纹理导致的 1 帧跳动）；仅当持续缩小导致右/下边界逼近光标（20px 内）时才最小幅度跟进 `x/y`，防止白板从鼠标底下溜走。
     - 缩放边界改用宽松保留 `keepPartiallyInWorkArea`（至少保留 `min(80, w) × min(60, h)` 在工作区内，不强拽靠边白板）；连续缩放元数据落盘走 400ms 防抖，避免同步写盘阻塞主进程；`canvasSize` 保持不变。
     - 渲染层通过 `ResizeObserver` + `window.resize` 在 layout 后、paint 前同帧按实时 `innerWidth / canvasW` 对齐 `#board-stage`（并启用 `will-change: transform`），彻底消灭跨进程 IPC 错帧撕裂。

### 4.2 渲染分层、溢出裁剪与 `zoom !== 1` 坐标统一
- **DOM 分层**：
  ```html
  <div id="board-surface">
    <div id="board-stage">
      <svg id="canvas">...</svg>
      <div id="notes"></div>
    </div>
    <!-- 以下 UI 均在 #board-stage 外部，不受 zoom 缩放变形 -->
    <div id="frame"></div>
    <div id="eraser-ring"></div>
    <button id="chip" ...>✎</button>
    <div id="bind-badge"></div>
    <div id="ink-badge"></div>
    <div id="board-hud"></div>
    <div id="shot-toast"></div>
    <div id="toolbar">...</div>
    <div id="more-panel">...</div>
    <div id="board-drag-bar"></div>
    <div id="board-resize-handles">...</div>
  </div>
  ```
- **溢出裁剪规则（防止拖左/上边缩纸预览时 `<svg>` 误裁可见笔迹）**：
  - `surface="window"`：`#board-surface`、`#board-stage` 透明铺满视口，无变换，与现有样式完全等价。
  - `surface="board"`：
    - `#board-surface`：`position: fixed; inset: 0; background: #ffffff; border-radius: 10px; overflow: hidden; box-shadow: inset 0 0 0 1px rgba(0,0,0,0.14);`
    - `#board-stage`：`position: absolute; left: 0; top: 0; overflow: visible; transform-origin: 0 0; transform: scale(zoom) translate(previewShiftX, previewShiftY);`
    - `#canvas` 与 `#notes`：`position: absolute; inset: 0; overflow: visible;`（确保预览平移期间任意仍在窗口可见区内的笔迹不被 `<svg>` 默认 `overflow: hidden` 裁掉）。
- **坐标空间统一**：
  - 落笔、便签/放大镜拖动、框选计算：使用 `toCanvas(clientX, clientY) = [clientX / zoom, clientY / zoom]`，增量位移除以 `zoom`。
  - `.loupe-band` 框选橡皮筋（位于 `#board-stage` 外，视口坐标系）：其 `left/top/width/height` 显式使用逻辑选区 × `zoom` 换算回视口坐标，确保任意缩放倍率下虚线框紧贴光标。
  - 橡皮擦命中（`eraseInCircle`）：统一使用视口坐标（原始 `e.clientX/Y` + `eraserRadius` 对比 `el.getBoundingClientRect()`）。
  - 放大镜（`capture-loupe`）与框选截图（`capture-region`）：**渲染层一律发送逻辑坐标 `{x, y, w, h}`；主进程对白板先乘以 `zoom` 转为窗口屏幕 DIP 区域后抓屏，且 `capture-loupe` 原样回传逻辑 `region` 供渲染层放置镜片**（杜绝双重乘 `zoom`）。
  - 标尺（`rulerDims`）：按逻辑尺寸 `w * scale * dpr` 显示白板 1:1 物理读数。

### 4.3 白板双态交互（`overlay/board-shell.js`）
1. **窗口选项**：`frame: false, transparent: true, backgroundColor: '#00000000', minWidth: 1, minHeight: 1, resizable: false, movable: false, skipTaskbar: true, hasShadow: false, fullscreenable: false, type: 'toolbar'`，默认 `alwaysOnTop: true`（`'screen-saver'`）。
2. **涂鸦态（新建白板默认进入）**：
   - 共用液态玻璃工具栏（隐藏 `#app-name`，`#done` 右侧显示白板专属 `#board-close`「×」按钮；窄窗折叠正常工作）。
   - 工具栏 📷 点击触发 `copy-and-save`（离屏高清复制剪贴板 + 保存 PNG）；右键 📷 框选局部截图。
   - 顶部保留 10px 隐形拖拽条（`#board-drag-bar`），支持按住 `Space` + 左键拖动移动窗口（若 `document.activeElement?.isContentEditable` 正在打字则放行空格）；四边/四角 6px 隐形拉伸热区随时扩纸。
   - 按 `Esc` 或点击「完成」退回查看态；`Ctrl+W` 触发关闭归档。
3. **查看态（安静悬浮桌面）**：
   - 隐藏工具栏与虚线边框；禁用原版 `mousemove -> set-ignore` 自动穿透。
   - 左键拖动任意画布区域移动窗口；四边/四角 8px 热区拉伸扩缩纸面；滚轮围绕中心等比缩放（`#board-hud` 提示如 `80%`）；`Alt + 滚轮` 调不透明度（`25%~100%`，`#board-hud` 提示如 `透明度 75%`）；左键双击进入涂鸦态；`Ctrl+W` 关闭归档。
   - 右键弹出 Electron 原生菜单（`Menu.buildFromTemplate(...).popup({ window })`）：
     - 进入涂鸦
     - 分隔线
     - 复制图片到剪贴板（`Ctrl+C`）
     - 保存图片到文件夹（`Ctrl+S`）
     - 分隔线
     - 还原 100% 缩放（`zoom !== 1` 时可用）
     - 分隔线
     - 窗口置顶（checkbox）
     - 鼠标穿透（checkbox；开启后系统通知提示可在托盘「解除所有白板穿透」恢复）
     - 分隔线
     - 关闭并归档（`Ctrl+W`）
   - 快捷键：非文本编辑态（查看态与涂鸦态通用）支持 `Ctrl+C` 直接离屏高清复制、`Ctrl+S` 直接保存 PNG。

---

## 5. 离屏高清导出与缩略图（`overlay/export-canvas.js`）

### 5.1 合成管线
1. 计算目标像素尺寸：
   - 高清导出：`exportScale = Math.max(window.devicePixelRatio || 1, 2)`，`outW = Math.round(canvasW * exportScale)`，`outH = Math.round(canvasH * exportScale)`。
   - 缩略图：`exportScale = Math.min(1, 480 / Math.max(canvasW, canvasH))`，`outW = Math.max(1, Math.round(canvasW * exportScale))`，`outH = Math.max(1, Math.round(canvasH * exportScale))`。
2. 创建 `<canvas width="outW" height="outH">`，铺满纯白底 `#ffffff`。
3. **矢量层高清合成（保留荧光笔 `multiply` 与同层叠色）**：
   - 构造独立荧光笔 SVG（`xmlns="http://www.w3.org/2000/svg" width="${outW}" height="${outH}" viewBox="0 0 ${canvasW} ${canvasH}"`，内联样式 `path { fill: none; stroke-linecap: butt; opacity: 0.38; mix-blend-mode: multiply; }`），以 `ctx.globalCompositeOperation = 'multiply'` 直接按 `outW × outH` 绘制到 Canvas；
   - 构造独立笔迹 SVG（`width="${outW}" height="${outH}" viewBox="0 0 ${canvasW} ${canvasH}"`，内联样式 `path { fill: none; stroke-linecap: round; stroke-linejoin: round; }`），恢复 `ctx.globalCompositeOperation = 'source-over'` 绘制在荧光笔之上。
4. **DOM 层合成（不依赖 `foreignObject`）**：
   - `ctx.save(); ctx.scale(exportScale, exportScale);`
   - 绘制 `loupe`：加载 `item.img`，应用 `item.scale`（与 `overlay.js` 单对象缩放中心一致），按圆角 `14px` 或椭圆 clip 绘制快照与白色外框；
   - 绘制 `note`：按逻辑坐标 `x, y`、中心旋转 `rot`、缩放 `scale`、字号 `size`、颜色、字体 `'Ink Free', 'Segoe Print', sans-serif` 与自动换行逐行绘制文字。
5. 输出 `canvas.toDataURL('image/png')`。

### 5.2 三种导出模式与兜底
- `copy`（右键「复制图片到剪贴板」）：仅写入剪贴板 + 白板 Toast「已复制高清图片到剪贴板」。
- `save`（右键「保存图片到文件夹」）：保存 `WB_YYYYMMDD_HHMMSS.png` 到 `shotsDir()` + 系统通知 + Toast。
- `copy-and-save`（工具栏 📷 点击）：写入剪贴板 + 保存 `WB_YYYYMMDD_HHMMSS.png` + 系统通知 + Toast。
- **异常兜底**：若离屏合成抛错，渲染端在 `draw` 模式下先加 `body.shooting` 等两帧藏掉工具栏与描边，再发送 `board-export`（`{ mode, fallback: true }`）由主进程降级调用 `win.webContents.capturePage()` 抓取，并在收到 `board-export-result` 后撤掉 `body.shooting` 恢复工具栏与提示（若处于半透明则注明“已使用屏幕快照导出”）。

---

## 6. 可配置全局快捷键（`src/hotkeys.js` + `settings/hotkeys.html`）

### 6.1 动作注册表与默认组合键

| 动作 ID | 显示名称 | 默认值 | 默认回退链（仅未自定义时） | 注册状态 |
| --- | --- | --- | --- | --- |
| `annotate` | 标注当前窗口 | `Control+Alt+A` | `Control+Alt+W`, `Control+Shift+Alt+A` | 活跃 |
| `newBoard` | 新建悬浮白板 | `Control+Alt+N` | `Control+Alt+B`, `Control+Shift+Alt+N` | 活跃（新增） |
| `visibility` | 隐藏/恢复全部标注与白板 | `Control+Alt+H` | `Control+Shift+Alt+H` | 活跃（含白板） |
| `quit` | 退出程序 | `Control+Alt+Q` | `Control+Shift+Alt+Q` | 活跃 |
| `regionShot` | 区域截图（后续版本生效） | `Control+Alt+S` | — | 预留（不注册 OS 热键） |
| `pastePin` | 剪贴板贴图（后续版本生效） | `Control+Alt+V` | — | 预留（不注册 OS 热键） |
| `history` | 历史画布库（后续版本生效） | `Control+Alt+L` | — | 预留（不注册 OS 热键） |

### 6.2 录键挂起、回退链避让与确定性冲突策略
1. **持久化**：仅通过注入的 `settings.get('hotkeys', {})` / `settings.set('hotkeys', obj)` 存取。`""`（空字符串）表示用户明确禁用，不参与冲突判重。
2. **格式校验**：允许 `Control/Alt/Shift/Super` 至少 1 个修饰键 + 有效主键（`A-Z`、`0-9`、`F1-F12`、`Space`、方向键、常见符号），或裸 `F5-F12`；拒绝无修饰键字母/数字及裸 `F1-F4`。
3. **冷启动注册顺序（防回退链自撞自定义键）**：
   - 先收集并注册所有**用户已自定义**的活跃动作；
   - 再对未自定义（走默认回退链）的活跃动作依次尝试候选键，自动跳过已被其他活跃动作占用的组合键；仍全部失败时标记运行态 `status: 'conflict'`。
4. **录键挂起与恢复**：
   - 设置窗点击某行开始录键发 `hotkeys:pause` → 主进程 `unregisterAll()` 暂停全部应用全局热键；
   - 无论 `hotkeys:set` 成功、内部冲突或外部占用回滚，主进程处理结束均自动调用 `resume()` 恢复全部活跃热键（前端同步结束录键态）；按 Esc 取消、设置窗 `blur` 或 `closed` 时也强制 `resume()` 兜底。
5. **修改冲突规则（零二义性）**：
   - 重录当前动作自身相同快捷键 → 直接视为无变更成功（`ok: true`）；
   - 与其他活跃动作重复 → 拒绝修改、不写盘、标红提示冲突项名称；
   - 活跃动作与未上线预留槽位重复 → 自动清空该预留槽位并附带轻提示 `notice`，允许保存；
   - 预留槽位与任意动作重复 → 拒绝修改并提示；
   - OS 注册返回 `false`（外部软件占用）→ **确定性回滚并重新注册原热键，不写入磁盘**，前端标红提示“已被其他软件占用”。
6. **动态文案同步**：变更成功后同步更新托盘菜单、托盘 `setToolTip`、以及向全部已打开窗口标注广播 `hotkey-updated` 更新 `#chip` title。

---

## 7. IPC 契约表

### 7.1 共享通道（主进程按 `e.sender` 分流给 `overlays` 或 `pinManager`）
| 通道 | 方向 | Payload | 行为 |
| --- | --- | --- | --- |
| `annotations-changed` | R → M | `items[]` | 窗口标注走 `store.save + syncWindowMeta`；白板走 `pinManager.saveItems` |
| `exit-draw` / `enter-draw` | R → M | 无 | 切换对应浮层或白板的 `draw`/`view` 模式 |
| `capture-window` | R → M | 无 | 窗口标注走屏幕抓窗；白板走 `capturePage` 兜底兼容 |
| `capture-region` | R → M | `{ x, y, w, h }`（逻辑坐标） | 窗口标注直接裁；白板乘 `zoom` 转屏幕 DIP 抓屏 |
| `capture-loupe` | R → M | `{ x, y, w, h }`（逻辑坐标） | 窗口标注直接裁；白板乘 `zoom` 抓屏并原样回传逻辑 `region` |
| `eyedropper-active` | R → M | `boolean` | 窗口标注置 `picking`；白板保持置顶稳定 |
| `init` | M → R | `{ surfaceKind, items, appName?, boardId?, canvasSize?, zoom?, opacity?, alwaysOnTop?, clickThrough?, annotateKey? }` | 初始化窗口标注或白板 |
| `mode` | M → R | `'draw' \| 'view'` | 切换编辑/查看态 |
| `hotkey-updated` | M → R | `{ annotateKey }` | 运行期热更新 `#chip` title（不重载画布） |

### 7.2 白板专用通道（`board-*`）
| 通道 | 方向 | Payload | 行为 |
| --- | --- | --- | --- |
| `board-drag-start` | R → M | `{ kind: 'move' \| 'resize', edge? }` | 记录起点光标、窗口矩形与逻辑纸面尺寸 |
| `board-drag-move` | R → M | 无 | 主进程读取最新光标算绝对 bounds 并 `setBounds`，拉边时下发 `board-geometry` |
| `board-drag-end` | R → M | 无 | 终止 drag session 并下发 `board-commit-shift`（窗口 `blur` 亦自动触发） |
| `board-geometry` | M → R | `{ canvasSize, zoom, previewShiftX, previewShiftY, showHud? }` | 更新白板逻辑尺寸、视图缩放、预览平移与 HUD |
| `board-commit-shift` | M → R | `{ shiftX, shiftY, canvasSize, zoom }` | 复位预览平移；非零偏移时永久平移 `items` 与 `undoStack` 并保存 |
| `board-wheel-zoom` | R → M | `{ factor?: number, delta?: number, reset?: boolean }` | 按等比因子/增量缩放窗口（默认左上角锚定 `setSize`，逼近光标时跟进）并下发 `board-geometry` |
| `board-wheel-opacity` | R → M | `{ delta: number }` | 调整窗口透明度（`0.25~1`）并下发 `board-state` |
| `board-state` | M → R | `{ opacity, alwaysOnTop, clickThrough, showHud? }` | 同步白板窗口状态与 HUD 提示 |
| `board-context-menu` | R → M | 无 | 弹出 Electron 原生右键菜单 |
| `board-request-export` | M → R | `{ mode: 'copy' \| 'save' \| 'copy-and-save' }` | 主进程（右键菜单）通知渲染端执行离屏高清合成并回传 `board-export` |
| `board-export` | R → M | `{ mode, dataURL?, fallback? }` | 主进程执行剪贴板写入/保存 PNG（或 `capturePage` 兜底）并回发结果 |
| `board-export-result` | M → R | `{ ok, mode, file?, fallback?, error? }` | 渲染端撤回 `shooting` 并展示 Toast |
| `board-thumb` | R → M | `{ dataURL }` | 主进程落盘缩略图 PNG |
| `board-close-request` | R → M | 无 | 请求冲刷后归档/清理并销毁窗口 |
| `board-flush` | M → R | `{ requestId, reason: 'archive' \| 'quit' }` | 通知渲染端立即提交编辑态便签、取消防抖并回传最终数据与缩略图 |
| `board-flushed` | R → M | `{ requestId, items, thumbDataURL }` | 主进程落盘最终数据后执行归档或继续退出 |

### 7.3 快捷键配置通道（`hotkeys:*`）
- `hotkeys:get` (`R → M`) ↔ `hotkeys:state` (`M → R`, `{ items }`)
- `hotkeys:pause` / `hotkeys:resume` (`R → M`)
- `hotkeys:set` (`R → M`, `{ id, accelerator }`) ↔ `hotkeys:set-result` (`M → R`, `{ ok, error?, notice?, items }`)
- `hotkeys:reset` (`R → M`) ↔ `hotkeys:set-result`

---

## 8. 托盘菜单改动

在 `tray-menu/menu.html` 与 `main.js` 原生兜底菜单新增：
- **新建白板**（顶部操作区，显示当前 `newBoardKey`，点击调用 `pinManager.createBoard()`）
- **解除所有白板穿透**（仅 `clickThroughCount > 0` 时显示，点击恢复全部穿透白板）
- **快捷键设置…**（打开/聚焦 `settings/hotkeys.html`）
- `menu-state` 保留全部既有字段且对缺省新字段安全回退，保证 `test/e2e-menu.js` 与 `test/e2e-visibility.cjs` 全绿。

---

## 9. 测试与验证计划

1. **纯 Node 单元测试（严格 TDD）**：
   - `test/unit-board-geom.js`：定位、阶梯防重叠、出屏钳制、有效最小缩放下界、8 边拉边吸附不变量（验证 `windowBounds === round(canvasSize * zoom)` 与 `zoom >= effectiveMinZoom` 恒成立）、W/N 边逻辑偏移、中心滚轮缩放。
   - `test/unit-canvas-store.js`：原子读写、空板不写盘与清空自动删除、归档/恢复、`pinned` 恢复忽略空板、缩略图写入/删除、窗口标注元数据同步与清空移除。
   - `test/unit-hotkeys.js`：格式校验、冷启动自定义优先 + 回退链避让、录键 pause/resume、自身重录成功、禁用空串不判重、活跃冲突拒绝、预留让位、外部占用确定性回滚保留原热键。
2. **Electron 端到端测试**：
   - `test/e2e-board.js`：新建纯白白板（自动涂鸦态）→ 绘制画笔/箭头/方框/荧光笔/便签 → 验证分片索引/JSON/缩略图落盘 → 拉右边扩纸与拉左边扩纸（验证逻辑纸面扩大、左边扩纸涂鸦坐标永久平移且预览不被裁切）→ 切查看态滚轮缩放（`zoom` 变、`canvasSize` 不变）→ 离屏高清 `copy` / `save` / `copy-and-save`（验证剪贴板与高清 PNG 尺寸）→ 鼠标穿透与一键解除 → 空板关闭清理、有内容板关闭归档、`before-quit` 冲刷不误归档、`restorePinnedBoards()` 重启恢复与 `toggleVisibility()` 联动 → `toggleAnnotate()` 落焦在白板时不套透明浮层。
   - `test/e2e-hotkeys-ui.js`：加载 `settings/hotkeys.html`，验证状态渲染、录键 pause/resume IPC、修改与恢复默认交互。
3. **全量回归**：
   - 运行全部既有单元测试（含 `node --expose-gc test/unit-shot-notifications.cjs`）及既有 Electron E2E 测试（`e2e-main.js`、`e2e-visibility.cjs`、`e2e-menu.js`、`e2e-responsive-toolbar.js`、`e2e-shot-ui.js`、`browser-itemzoom.cjs` 等）。
