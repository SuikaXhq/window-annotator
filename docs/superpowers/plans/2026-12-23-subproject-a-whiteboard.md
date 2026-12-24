# 子项目 A 实施计划：新存储底座 + 纯白独立悬浮白板 + 可配置快捷键

> **For agentic workers:** 按任务逐个执行，遵循严格 TDD（先写失败测试 -> 确认失败 -> 实现最小通过代码 -> 确认通过 -> 提交），全程不破坏既有测试。

**Goal:** 在 `feat/subproject-a-whiteboard` 分支实现分片画布存储底座、纯白独立悬浮白板（共享绘图内核、双态交互、拉边扩纸、滚轮缩放、离屏高清导出、无感保存归档与重启恢复）及可配置全局快捷键。

**Architecture:** 沿用「共享绘图内核 + 主进程独立管理器 + 分片存储」架构。主进程新增 `board-geom`、`canvas-store`、`hotkeys`、`pin-manager` 四个采用工厂依赖注入的轻量模块；渲染侧新增 IIFE 封装的 `export-canvas.js` 与 `board-shell.js`，由 `overlay.js` 单点监听并按 `dataset.surface` 驱动；新增 `settings/hotkeys.html` 快捷键配置窗并接入托盘菜单与 `main.js`。

**Tech Stack:** Electron 43, Node.js CommonJS, Vanilla JS/CSS/SVG/Canvas, Win32 (`koffi`), Node `assert` / `node:test`.

**Spec Reference:** [2026-12-23-subproject-a-whiteboard-design.md](../specs/2026-12-23-subproject-a-whiteboard-design.md)

---

### Task 1: 纯几何模块 `src/board-geom.js`（TDD）
- **Files:** Create `test/unit-board-geom.js`, `src/board-geom.js`
- **Coverage:**
  - `effectiveMinZoom(canvasW, canvasH)`、`clampZoom(zoom, canvasW, canvasH)`、`windowSizeFromCanvas(canvasW, canvasH, zoom)`
  - `clampBoundsToWorkArea(bounds, workArea)`
  - `initialBoardBounds(cursor, workArea, existingBoundsList, canvasSize)`（鼠标所在屏居中、28px 阶梯防重叠、工作区钳制）
  - `computeMoveBounds(startBounds, startCursor, curCursor)`
  - `computeResizeResult({ edge, startBounds, startCanvasSize, zoom, startCursor, curCursor })`（8 边拉边、逻辑下界吸附、W/N 边固定对边与逻辑坐标偏移 `shiftX/shiftY`）
  - `computeZoomBounds({ bounds, canvasSize, currentZoom, nextZoom, workArea })`（围绕窗口中心等比缩放并轻度钳制）
- **Verify:** `node test/unit-board-geom.js`

### Task 2: 分片存储底座 `src/canvas-store.js`（TDD）
- **Files:** Create `test/unit-canvas-store.js`, `src/canvas-store.js`
- **Coverage:**
  - 工厂函数 `createCanvasStore({ baseDir })`
  - 原子写文件封装（tmp + rename）
  - `generateBoardId()`、`defaultBoardTitle(ts)`、`extractTextPreview(items)`、`filterPersistable(items)`
  - `saveBoard(meta, items)`（`persistable.length === 0` 时自动清理删除对应文件与索引；否则写入 `items/<id>.json` 与 `index.json`）
  - `saveBoardMeta(id, patch)`、`loadBoardItems(id)`、`getCanvasMeta(id)`、`listCanvases()`、`listPinnedBoards()`（过滤 `kind==='board' && status==='pinned' && itemCount>0`）
  - `archiveBoard(id, finalPatch)`、`deleteCanvas(id)`（清理 `items/<id>.json`、`thumbs/<id>.png` 与索引）
  - `saveThumb(id, pngBuffer)`、`getThumbPath(id)`
  - `syncWindowMeta(storeKey, items)`（稳定哈希 `win_<sha1前12位>`，空列表自动删索引）
- **Verify:** `node test/unit-canvas-store.js`

### Task 3: 可配置快捷键模块 `src/hotkeys.js`（TDD）
- **Files:** Create `test/unit-hotkeys.js`, `src/hotkeys.js`
- **Coverage:**
  - 工厂函数 `createHotkeys({ settings, globalShortcut, actions, onChanged })`
  - 动作定义表（4 活跃：`annotate`/`newBoard`/`visibility`/`quit`；3 预留：`regionShot`/`pastePin`/`history`）
  - `normalizeAccelerator(input)`、`validateAccelerator(acc)`（拒绝无修饰键字母/数字、裸 F1-F4；允许修饰键+主键、裸 F5-F12、空串禁用）
  - `formatAccelerator(acc)`（`Control` -> `Ctrl`）
  - `registerAll()`（冷启动先注册自定义活跃项，再为未自定义活跃项按回退链跳过已占用键分配）
  - `pause()` / `resume()`（录键挂起与恢复）
  - `setHotkey(id, accelerator)`（自身重录无变更成功、空串禁用不判重、活跃冲突拒绝、活跃自动清空冲突预留项并带 `notice`、OS 注册失败确定性回滚原键不写盘、结束后统一 `resume()`）
  - `resetAll()`、`getState()`、`getActiveKey(id)`、`unregisterAll()`
- **Verify:** `node test/unit-hotkeys.js`

### Task 4: 离屏高清导出 `overlay/export-canvas.js` 与白板外壳 `overlay/board-shell.js` + 共享渲染层适配
- **Files:**
  - Create `overlay/export-canvas.js`（IIFE，挂载 `window.WAExportCanvas`）
  - Create `overlay/board-shell.js`（IIFE，挂载 `window.WABoardShell`）
  - Modify `overlay/overlay.html`、`overlay/overlay.css`、`overlay/overlay.js`
- **Key Constraints:**
  - 保持 `surface="window"` 默认行为、DOM 结构、工具栏宽度层级与 `items`/`snapRegions` 全局符号 100% 不变；
  - `#board-surface` / `#board-stage` 在 `surface="board"` 下纯白圆角、无外伸阴影、`inset` 1px 描边、`#board-stage` 与 `#canvas` `overflow: visible`；
  - `zoom !== 1` 坐标统一映射（落笔/便签/放大镜拖动除以 `zoom`，`.loupe-band` 乘 `zoom`，橡皮擦走视口坐标，`capture-region`/`capture-loupe` 传逻辑坐标）；
  - 显式 `commitEditingNotes()` 函数供冲刷协议调用；
  - `shiftAllItems(dx, dy)` 同时平移 `items` 与 `undoStack` 中缓存的 `del` 项坐标。

### Task 5: 独立悬浮白板管理器 `src/pin-manager.js` 与快捷键设置页 `settings/hotkeys.html`
- **Files:**
  - Create `src/pin-manager.js`（工厂依赖注入）
  - Create `settings/hotkeys.html`（磨砂玻璃按键录制界面）
- **Coverage:**
  - `createBoard()`、`openBoard(id)`、`restorePinnedBoards()`、`closeOrArchiveBoard(id)`
  - 拖移/拉边会话管理（基于 `startCursor` 绝对差值，`blur` 中断收尾）、滚轮中心缩放、透明调节、原生右键菜单
  - 离屏导出处理（`copy`/`save`/`copy-and-save` + `capturePage` 兜底）、缩略图落盘
  - `before-quit` 状态机（`idle -> flushing -> flushed`）防误归档
  - 全局显隐联动（`setGlobalHidden`）、穿透计数与一键解除（`getClickThroughCount` / `clearAllClickThrough`）、本应用白板句柄识别（`findByHwnd` / `findBySender`）

### Task 6: 集成进 `main.js` 与 `tray-menu/menu.html`
- **Files:**
  - Modify `main.js`
  - Modify `tray-menu/menu.html`
- **Coverage:**
  - 组装 `canvasStore`（含 `WA_CANVAS_DIR` / `WA_TEST` 临时目录隔离）、`hotkeys`、`pinManager`
  - 共享 IPC 按 `sender` 分流（含白板 `capture-region`/`capture-loupe` 乘 `zoom` 换算）
  - `toggleAnnotate()` 本应用自建窗口守卫（白板切模式、菜单/设置窗忽略）
  - `toggleVisibility()` 联动隐藏/恢复所有白板
  - `tray-menu/menu.html` 与原生兜底菜单新增「新建白板」「解除所有白板穿透」「快捷键设置…」，动态快捷键文案同步到托盘、启动通知与 `#chip`

### Task 7: 端到端测试与全量回归验证
- **Files:**
  - Create `test/e2e-board.js`
  - Create `test/e2e-hotkeys-ui.js`
- **Verify:**
  - 全部新旧单元测试（含 `node --expose-gc test/unit-shot-notifications.cjs`）
  - 新旧 Electron E2E 测试（`e2e-board.js`, `e2e-hotkeys-ui.js`, `e2e-main.js`, `e2e-visibility.cjs`, `e2e-menu.js`, `e2e-responsive-toolbar.js`, `e2e-shot-ui.js`, `e2e-eraser.js`, `e2e-loupe.js`, `e2e-regionshot.js`, `e2e-inkopacity.js`, `e2e-keywheel.js`, `e2e-ruler.js`, `browser-itemzoom.cjs`）
  - 清理确认 `git status` 无脏文件，代码清晰提交。
