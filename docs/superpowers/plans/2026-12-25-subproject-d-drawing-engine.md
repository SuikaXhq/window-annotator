# 子项目 D：共享矢量绘图引擎增强 — 实施计划

> **For agentic workers:** 按任务逐项执行严格 TDD（先写失败测试 → 确认 RED → 最小实现 → 确认 GREEN → 小步提交）。每项任务均基于已审定规格 [2026-12-24-subproject-d-drawing-engine-design.md](../specs/2026-12-24-subproject-d-drawing-engine-design.md) 执行。

**Goal:** 升级三态共享（窗口标注 / 纯白悬浮白板 / 图片贴图）的原生 SVG + DOM 矢量绘图内核，交付对象选择与控制点编辑、双模式橡皮擦（对象擦除 ↔ 精确局部擦除）、规整/手绘双风格与直线/椭圆/序号气泡/4 档粗细、完整 Undo/Redo 事务栈、画布内 `Ctrl+V` 分片图片粘贴与高保真离屏导出。

**Architecture:** 将纯几何数学与历史事务抽出为 2 个 IIFE 双端模块（`src/draw-geom.js`、`src/draw-history.js`，同时导出 `window.WA*` 与 `module.exports`），选框交互抽出为 `overlay/selection-layer.js`（IIFE），主进程通过 `ipcMain.on` 与工厂注入提供偏好同步与 `assets/item_*.png` 分片粘贴资产存取，渲染层以「主胶囊 `#toolbar` + 二级属性条 `#sub-toolbar`」承载全部新能力并严格守住既有测试契约。

**Tech Stack:** Electron 43, Vanilla JS (CommonJS + IIFE), SVG + HTML/CSS, Node `assert` 单元测试, Electron E2E 测试。

---

## 文件结构与职责清单

| 文件路径 | 操作 | 职责 |
| --- | --- | --- |
| `src/draw-geom.js` | 新增 | 双端 IIFE 纯几何模块（`window.WADrawGeom` / `module.exports`）：双风格路径、`Shift` 约束、粗细/配色对比、包围盒、`hitTestItems`、`hitTestCircle`、`eraseItemWithCircle`、`bakeItemScale`、平移/手柄编辑、序号递增 |
| `src/draw-history.js` | 新增 | 双端 IIFE 历史栈模块（`window.WADrawHistory` / `module.exports`）：`add`/`del`/`update`/`replace`/`clear`、400ms 合并、`shiftAll` 坐标联动、容量上限 |
| `src/store.js` | 修改 | 增补导出 `loadAll()` 返回内部缓存浅拷贝，供孤立资产 GC 汇总窗口标注引用 |
| `src/canvas-store.js` | 修改 | 新增 `saveItemAsset`、`loadItemAssets`、`extractItemAssetFiles`、`pruneOrphanItemAssets`，强化 `filterPersistable` 剥离 `stamp.dataURL` |
| `src/pin-manager.js` | 修改 | `createPinManager` 注入 `getDrawStyle`/`getEraserMode`；`init` 下发 `drawStyle`/`eraserMode`/`itemAssets`；提供 `broadcastPreference` 与活跃引用汇总接口 |
| `main.js` | 修改 | 持久化与广播 `drawStyle`/`eraserMode`；注册 `canvas-paste-request` 剪贴板粘贴落盘；窗口标注保存走 `filterPersistable` 与 `init` 水合 `itemAssets`；启动恢复后异步执行安全孤立资产 GC |
| `overlay/selection-layer.js` | 新增 | 渲染层 IIFE（`window.WASelectionLayer`）：`#selection-svg` 选框与端点/4角/8向手柄渲染、`select` 指针状态机、拖拽平移/控点编辑/双击编辑与缩放同步 |
| `overlay/overlay.html` | 修改 | 接入 `#stamps`、`#selection-svg`、主条 `select`/`redo` 按钮、`#sub-toolbar` 二级属性条与脚本引入顺序 |
| `overlay/overlay.css` | 修改 | 图层定位与 `overflow: visible`、`.arrow-shaft`/`.rect-clean` CSS 优先级、`select`/`eraser` 指针与高特异性覆盖、禁用按钮禁 `pointer-events: none`、四档响应式断点 `860/595/355`、`#sub-toolbar` 与 `.stamp`/`.note.style-clean` 样式 |
| `overlay/board-shell.js` | 修改 | 排除 `#sub-toolbar`、`Space` 抓手改用统一输入态守卫、`getState()` 透传 `stampAssets` 至离屏导出与缩略图 |
| `overlay/overlay.js` | 修改 | 接入 `WADrawGeom`/`WADrawHistory`/`WASelectionLayer`、统一 `updateItemDom`/`syncBodyClasses`/`#board-stage` 右键删除、双模式橡皮手势结算、`Ctrl+V` 异步竞态守卫、二级条与快捷键、保留全部既有测试全局符号 |
| `overlay/export-canvas.js` | 修改 | 5 层离屏合成（含 `stamp` 贴片与缺失降级）、SVG 内联样式补齐、异步等字体就绪、便签双风格字体与对比描边、高品质抗锯齿与超大尺寸钳制 |
| `test/unit-draw-geom.js` | 新增 | 纯 Node 几何/命中/双模式橡皮擦/烘焙单测 |
| `test/unit-draw-history.js` | 新增 | 纯 Node Undo/Redo 事务栈（含 `replace` 与 `shiftAll`）单测 |
| `test/unit-canvas-store.js` | 修改 | 扩展 `stamp` 分片资产存取、过滤与安全 GC 单测 |
| `test/e2e-drawing-engine.js` | 新增 | 子项目 D 端到端全流程 E2E 测试（隔离 `WA_CANVAS_DIR` 与内存 `settings`） |
| `test/e2e-keywheel.js` | 修改 | 同步更新 `wheelMode === 'tool'` 扩充工具循环顺序断言 |
| `docs/ROADMAP.md` & `AGENTS.md` | 修改 | 标记子项目 D 完成并更新 §5 测试基线 |

---

## 分步执行任务

### Task 1: 纯函数几何内核 `src/draw-geom.js`（TDD）

**Files:**
- Create: `test/unit-draw-geom.js`
- Create: `src/draw-geom.js`

- [ ] **Step 1 (RED):** 编写 `test/unit-draw-geom.js`，覆盖：
  - `WIDTH_PRESETS` 粗细/字号/半径映射与反算；
  - `clean`/`sketch` 双风格路径生成（`line`、`arrow` 含短粗箭杆不戳穿回退与实心三角、`rect`、`ellipse`、`pen`、`hl`、`step` 亮度对比度）；
  - `constrainPoint`（`Shift` 45° 吸附与正方形/正圆锁定）；
  - `hitTestItems`（空心 `rect`/`ellipse` 仅边框命中含极扁椭圆斜边、`line`/`arrow`/`pen` 含单点笔迹、`step`、`note` 旋转反变换、`stamp`、带 `dy` 滚动偏移与 `scale`）；
  - `hitTestCircle` 与 `eraseItemWithCircle`（`stamp` 保护、空心框保护、放大笔迹外沿精确命中、`precision` 模式 `pen` 中段截断 2 段/端点截短 1 段/全擦删除/单点笔迹/极短残渣清理/`line` 截断/带 `scale` 笔迹烘焙线宽后裁剪）；
  - `bakeItemScale`（含 `note` 同步缩放 `size` 与 `maxWidth`、`pen`、`rect`、`step`、`stamp`）、`translateItem`、`resizeItemByHandle`（端点、8 向、反向翻转最小边、`stamp` 4 角恒等比、`step` 半径、`note` 宽度/字号）、`nextStepNumber`（含 999 上限）。
- [ ] **Step 2:** 运行 `node test/unit-draw-geom.js`，确认因缺少 `src/draw-geom.js` 失败（RED）。
- [ ] **Step 3 (GREEN):** 以严格 IIFE + 双端挂载（`window.WADrawGeom` + `module.exports`）实现 `src/draw-geom.js`。
- [ ] **Step 4:** 运行 `node test/unit-draw-geom.js`，确认全部断言通过（GREEN）。
- [ ] **Step 5:** 提交 `feat: add dual-mode draw geometry engine with unit tests`。

---

### Task 2: 可逆 Undo / Redo 命令事务栈 `src/draw-history.js`（TDD）

**Files:**
- Create: `test/unit-draw-history.js`
- Create: `src/draw-history.js`

- [ ] **Step 1 (RED):** 编写 `test/unit-draw-history.js`，覆盖：
  - `add` / `del` / `update` / `replace` / `clear` 的连续 Undo → Redo 往返幂等性（含复杂跨位置 `replace` 索引双射还原）；
  - 新操作清空 `redoStack`；
  - `mergeKey` 400ms 窗口合并与无 `mergeKey`（如滚轮单对象缩放）逐级独立入栈；
  - `shiftAll(dx, dy, shiftFn)` 同步平移 `undoStack` 与 `redoStack`（含 `replace`）坐标；
  - 超出 `maxSteps` 容量裁剪与 `reset()`。
- [ ] **Step 2:** 运行 `node test/unit-draw-history.js`，确认失败（RED）。
- [ ] **Step 3 (GREEN):** 以严格 IIFE + 双端挂载（`window.WADrawHistory` + `module.exports`）实现 `src/draw-history.js`。
- [ ] **Step 4:** 运行 `node test/unit-draw-history.js`，确认全绿（GREEN）。
- [ ] **Step 5:** 提交 `feat: add undo/redo command history stack with unit tests`。

---

### Task 3: 分片粘贴图片资产存储与主进程协同（TDD）

**Files:**
- Modify: `test/unit-canvas-store.js`
- Modify: `src/canvas-store.js`
- Modify: `src/store.js`
- Modify: `src/pin-manager.js`
- Modify: `main.js`

- [ ] **Step 1 (RED):** 在 `test/unit-canvas-store.js` 追加测试用例：
  - `saveItemAsset` 原子落盘 `assets/item_*.png`；
  - `loadItemAssets` 正常水合、缺失跳过、路径穿越拦截；
  - `filterPersistable` 自动剥离 `stamp.dataURL`；
  - `pruneOrphanItemAssets` 仅删无引用 `item_*.png`、保留活跃/窗口引用、绝不删 `img_*.png`、空目录容错；
  - `saveBoard` 清空白板删分片时**绝不隐式删除** `assets/item_*.png`。
- [ ] **Step 2:** 运行 `node test/unit-canvas-store.js`，确认新增用例失败（RED）。
- [ ] **Step 3 (GREEN):** 实现 `src/canvas-store.js` 与 `src/store.js`（导出浅拷贝 `loadAll`），运行 `node test/unit-canvas-store.js` 确认全绿。
- [ ] **Step 4:** 改造 `src/pin-manager.js` 与 `main.js`：
  - `createPinManager` 注入 `getDrawStyle`、`getEraserMode`；`init` 下发 `drawStyle`、`eraserMode`、`itemAssets`；提供 `broadcastChannel(ch, payload)` 与 `getReferencedItemAssets()`；
  - `main.js` 新增 `draw-style-changed`、`eraser-mode-changed`、`canvas-paste-request`（全部 `ipcMain.on`）；`annotations-changed` 窗口标注先经 `canvasStore.filterPersistable` 清洗；`createOverlay`/`checkTitle` 的 `init` 水合 `drawStyle`/`eraserMode`/`itemAssets`；启动完成 `restorePinnedCanvases()` 后非测试模式异步调用 `pruneOrphanItemAssets`。
- [ ] **Step 5:** 运行 `node --expose-gc test/unit-shot-notifications.cjs` 及全量 `test/unit-*`，确认 0 失败（保护最小 `vm` 沙箱红线）。
- [ ] **Step 6:** 提交 `feat: add sharded stamp asset storage and main-process paste/preference IPC`。

---

### Task 4: 独立选框交互层 `overlay/selection-layer.js` 与渲染宿主全量集成

**Files:**
- Create: `overlay/selection-layer.js`
- Modify: `overlay/overlay.html`
- Modify: `overlay/overlay.css`
- Modify: `overlay/board-shell.js`
- Modify: `overlay/overlay.js`

- [ ] **Step 1:** 编写 `overlay/selection-layer.js`（IIFE，挂载 `window.WASelectionLayer`）：
  - 渲染 `#selection-svg` 蓝色虚线选框与端点/4角/8向手柄（尺寸按 `1 / zoom` 抵消缩放，计入滚动偏移 `dy`）；
  - 处理 `select` 模式下的点选、悬停光标、拖拽主体平移、拖拽控制柄编辑（自动 `bakeItemScale` + `Shift` 约束）、双击便签进文字编辑、双击序号气泡聚焦 `#step-num-input`；
  - 暴露 `select(id)`、`clear()`、`getSelectedId()`、`refresh()`、`nudge(dx, dy)`。
- [ ] **Step 2:** 更新 `overlay/overlay.html` 与 `overlay/overlay.css`：
  - 增加 `#stamps`、`#selection-svg`、主条 `select`/`redo` 按钮、`#sub-toolbar` 二级属性条（直线/椭圆/序号、4 档粗细、规整/手绘、橡皮对象/精确、`#sel-actions` 含 `#step-num-input` 与删除）；
  - CSS 落实图层定位与 `overflow: visible`、`#selection-svg` 层级上限、`#canvas .arrow-shaft`/`.rect-clean` 样式表覆盖、`.arrow-head`/`.step-item` `pointer-events: all`、高特异性 `body.draw.tool-select.editing-note #selection-svg` / `region-shot-armed`、`body.draw.tool-eraser .note/.loupe { pointer-events: none }`、禁用按钮禁 `pointer-events: none`、四档响应式断点 `860/595/355` 样式、`#step-num-input` `user-select: text`、`#sub-toolbar` 与 `.stamp`/`.note.style-clean` 样式。
- [ ] **Step 3:** 更新 `overlay/board-shell.js`：
  - `surfaceEl` 排除 `#sub-toolbar`；
  - `Space` 抓手键盘监听改用统一 `isTextInputActive` 守卫（检查 `isContentEditable || INPUT || TEXTAREA`）；
  - `renderBoardPng`/`renderThumbnail` 调用透传 `state.stampAssets`。
- [ ] **Step 4:** 改造 `overlay/overlay.js`：
  - 接入 `WADrawGeom`、`WADrawHistory`、`WASelectionLayer`，以 `selectedId` 替代 `activeNote`，保留全部既有全局测试符号；
  - 适配 `step`/`stamp`/`line`/`ellipse`/`clean arrow` 的渲染、原位替换 `updateItemDom`、`anchorOf`/`bboxOf`/`applyItemTransform`/`shiftItemCoords`/`renderAll`/`applyInk`；
  - 落地增量 `syncBodyClasses()`、`#board-stage` 统一右键删除、`svg` `mousedown` 白名单分发、双模式橡皮手势（`finishEraserGesture` 全路径幂等结算）、便签 `editNote(..., { isNew })` 事务分流、快捷键防误触、`Ctrl+V` 粘贴与 `initSeq` 竞态守卫、二级条与禁用态同步、`init` 重置历史并补调 `applyToolbarTier()`。
- [ ] **Step 5:** 立即试跑 `test/e2e-responsive-toolbar.js`、`test/e2e-toolbaranim.js`、`test/e2e-eraser.js`、`test/e2e-board.js`，快速验证无基础回归。
- [ ] **Step 6:** 提交 `feat: integrate selection layer, new shapes, dual-mode eraser, and sub-toolbar`。

---

### Task 5: 离屏导出保真度升级与 E2E 测试套件（TDD）

**Files:**
- Modify: `overlay/export-canvas.js`
- Modify: `test/e2e-keywheel.js`
- Create: `test/e2e-drawing-engine.js`

- [ ] **Step 1:** 升级 `overlay/export-canvas.js`：
  - 5 层合成顺序（底图 → `stamp` 贴片含缺失占位容错 → `hlLayer` multiply → `inkLayer` 含 `.arrow-head`/`.arrow-shaft`/`.rect-clean`/`.step-label` 样式 → `loupe` & 双风格 `note` 含对比外描边）；
  - 异步等待 `document.fonts.ready`、开启 `imageSmoothingQuality = 'high'`、加入 `MAX_EXPORT_EDGE = 8192` / `MAX_EXPORT_PIXELS = 33554432` 安全钳制。
- [ ] **Step 2:** 更新 `test/e2e-keywheel.js` 滚轮工具循环顺序断言以对齐扩充后的 `WHEEL_TOOLS`。
- [ ] **Step 3:** 编写全面端到端测试 `test/e2e-drawing-engine.js`（隔离 `WA_CANVAS_DIR` 与内存 `settings`），验证默认 `clean`、直线/椭圆/序号自动递增、双风格便签与老存档兼容、选择命中空心框与控制点编辑（含 `scale` 烘焙）、双模式橡皮擦（含精确截断与单次 `Ctrl+Z` 复原 + 保护 `stamp`）、完整 Undo/Redo 与清空救回、画布内 `Ctrl+V` 贴片落盘与重载水合、以及离屏 5 层高清导出与缺失贴片降级。
- [ ] **Step 4:** 运行 `test/e2e-drawing-engine.js` 与 `test/e2e-keywheel.js`，确认全绿。
- [ ] **Step 5:** 提交 `feat: upgrade offscreen export fidelity and add Subproject D E2E tests`。

---

### Task 6: 全量回归验证、同步文档与合并回 `dev`

**Files:**
- Modify: `docs/ROADMAP.md`
- Modify: `AGENTS.md`

- [ ] **Step 1:** 同步更新 `docs/ROADMAP.md`（将子项目 D 标记已完成并概述实际交付能力）与 `AGENTS.md` §5 测试验证基线（补充 `test\e2e-drawing-engine.js`）。
- [ ] **Step 2:** 实跑全量纯 Node 单元测试（所有 `test/unit-*`，`unit-shot-notifications.cjs` 带 `--expose-gc`）及全部核心与专项 Electron E2E 测试（`e2e-drawing-engine`、`e2e-responsive-toolbar`、`e2e-keywheel`、`e2e-eraser`、`e2e-toolbaranim`、`e2e-tabswitch`、`e2e-snip-pin`、`e2e-board`、`e2e-hotkeys-ui`、`e2e-menu`、`e2e-shot-ui`，将 `E2E_OUT` 指向临时目录避免污染工作区）。
- [ ] **Step 3:** 检查 `git status` 确保工作区无临时文件残留，提交文档更新。
- [ ] **Step 4:** 将 `feat/subproject-d-drawing-engine` 以 `--no-ff` 合并回 `dev`，重跑验证确认无误后推送 `feat/subproject-d-drawing-engine` 与 `dev` 至 `origin`。
