# 子项目 B（Snipaste 风格区域截图与剪贴板贴图）实施计划

> **For agentic workers:** 按任务顺序严格执行 TDD（先写失败测试 RED → 最小实现 GREEN → 重构与小步提交），每完成一个模块跑通对应测试后再推进下一模块。

**Goal:** 在 Window Annotator 中交付多屏即时定格区域截图（含 Win32 顶层窗口智能吸附、11×11 像素放大镜与取色、8 向微调、原地贴图/复制/保存）、复用现有悬浮画布引擎的独立图片贴图（滚轮与 8 向拉边等比缩放、原图级高清离屏合成、无感归档与重启恢复）以及剪贴板图片/文本贴图，并激活 `Ctrl+Alt+S` / `Ctrl+Alt+V` 全局快捷键。

**Architecture:** 采用按屏独立无边框定格选区窗（`src/snip-geom.js` + `src/snip-manager.js` + `snip/*`）规避 Windows 多屏异构 DPI 偏移，通过 Win32 `GetTopWindow` + `GetWindow(GW_HWNDNEXT)` 沿 Z 序采集可见窗口矩形；图片贴图作为 `kind: 'image'` 深度复用既有 `canvas-store`、`board-geom`、`pin-manager`、`board-shell`、`export-canvas` 与 `overlay` 绘图内核，严格遵守工厂依赖注入、`ipcMain.on`、`data-surface` 隔离与 Windows 无边框缩窗 `setMinimumSize(1, 1)` 红线。

**Tech Stack:** Electron 43, Node.js, Vanilla JavaScript, Win32 FFI (`koffi`), HTML5 Canvas 2D + SVG。

**Spec Reference:** [docs/superpowers/specs/2026-12-24-subproject-b-snip-pin-design.md](../specs/2026-12-24-subproject-b-snip-pin-design.md)

---

## 文件改动清单

- **Create**:
  - `src/snip-geom.js` — 选区器纯函数几何模块（窗口投影、Z 序命中、拉框/平移/8 向微调/方向键微调、放大镜与操作栏定位、色值格式化）
  - `src/snip-manager.js` — 多屏定格抓屏、窗口采集、选区会话防重入、多屏双向锁定、无损裁剪与动作分发
  - `snip/snip.html`、`snip/snip.css`、`snip/snip.js` — 单屏定格选区前端页面与交互状态机
  - `test/unit-snip-geom.js` — `snip-geom.js` 全量单元测试
  - `test/unit-snip-manager.js` — `snip-manager.js` 依赖注入单元测试（防重入、取消竞态、多屏锁定、裁剪分发）
  - `test/e2e-snip-pin.js` — 子项目 B 全链路 Electron 端到端测试
- **Modify**:
  - `src/board-geom.js` — 扩展图片贴图等比拉边、极小图边界保护、`positionBoundsInWorkArea`、可选 `minWindow`、`initialImagePinBounds`、`computeTextCardLayout`
  - `src/canvas-store.js` — 扩展 `assets/<id>.png`、0 涂鸦图片持久保留 `saveImagePin`、修复 `saveBoardMeta` 保留 `prev.bg`、`listPinnedCanvases`、`deleteCanvas` 资产清理
  - `src/hotkeys.js` — 激活 `regionShot`（`Control+Alt+S`）与 `pastePin`（`Control+Alt+V`）
  - `src/win32.js` — 新增 `enumVisibleWindows({ excludeHwnds, includeHwnds })`
  - `src/pin-manager.js` — 统一承载 `board`/`image`、新增 `createImagePin`/`pasteFromClipboard`/`restorePinnedCanvases`、`boardMetaOf`/`saveItems` 按 `kind` 分流、`spawnBoardWindow` 聚焦规则修正、防缩窗锁死
  - `overlay/overlay.html`、`overlay/overlay.css`、`overlay/overlay.js`、`overlay/board-shell.js`、`overlay/export-canvas.js` — 承载 `data-surface="image"` 底图、图片拉边同帧贴合、`noteItem.maxWidth` 支持、`needsInitialThumb` 触发、原图级离屏高清导出与清空保底图
  - `main.js`、`tray-menu/menu.html` — 组装 `snipManager`、注册 `snip-*` IPC、激活热键与托盘菜单入口、100ms 托盘截图延迟、全局热键与退出协调守卫
  - `test/unit-board-geom.js`、`test/unit-canvas-store.js`、`test/unit-hotkeys.js` — 补充/更新单元测试
  - `docs/ROADMAP.md` — 标记子项目 B 完成

---

### Task 1: 选区器纯函数几何模块（`src/snip-geom.js`）

**Files:**
- Create: `test/unit-snip-geom.js`
- Create: `src/snip-geom.js`

- [ ] **Step 1 (RED):** 编写 `test/unit-snip-geom.js`，覆盖 `projectWindowsToDisplay`、`hitTestWindow`、`normalizeRect`、`moveSelectionRect`、`resizeSelectionRect`（8 手柄与钳制）、`nudgeSelectionRect`、`placeMagnifier`、`placeActionBar`（下→上→内三级回退）、`formatColor`。
- [ ] **Step 2 (Verify RED):** 运行 `node test/unit-snip-geom.js`，确认因缺少 `src/snip-geom.js` 失败。
- [ ] **Step 3 (GREEN):** 实现 `src/snip-geom.js` 全部纯函数。
- [ ] **Step 4 (Verify GREEN):** 运行 `node test/unit-snip-geom.js`，确认全部 PASS。
- [ ] **Step 5 (Commit):** 提交 `feat: add snip-geom pure geometry module and unit tests`。

---

### Task 2: 图片贴图几何与文字卡片布局扩展（`src/board-geom.js`）

**Files:**
- Modify: `test/unit-board-geom.js`
- Modify: `src/board-geom.js`

- [ ] **Step 1 (RED):** 在 `test/unit-board-geom.js` 追加测试用例：
  - `effectiveImageMinWindow` / `effectiveImageMinZoom` / `clampImageZoom`（常规图与极小图标 `40×30`、`6×6`）；
  - `windowSizeFromCanvas` 与 `keepPartiallyInWorkArea` 传入自定义 `minWindow`；
  - `positionBoundsInWorkArea`（常规位置钳制 & 极端长图不单边压扁）；
  - `computeAspectResizeResult`（单边居中锚定、四角对角线正交投影与严格对角锚定、`canvasSize` 不变）；
  - `computeZoomBounds(..., kind: 'image')`（支持 `0.2~4.0` 与小图不被强拉成 `180×130`）；
  - `initialImagePinBounds`（原地贴图保持坐标、剪贴板超大图自动缩至 80% 工作区且阶梯防重叠）；
  - `computeTextCardLayout`（短文本、多行中文、超 2000 字截断及 `noteItem.maxWidth === canvasSize.width - 36`）。
- [ ] **Step 2 (Verify RED):** 运行 `node test/unit-board-geom.js`，确认新增断言失败。
- [ ] **Step 3 (GREEN):** 实现 `src/board-geom.js` 扩展并确保原有白板行为 100% 兼容。
- [ ] **Step 4 (Verify GREEN):** 运行 `node test/unit-board-geom.js`，确认全部 PASS。
- [ ] **Step 5 (Commit):** 提交 `feat: extend board-geom for aspect-ratio image pins and text cards`。

---

### Task 3: 分片存储扩展支持图片资产与混合恢复（`src/canvas-store.js`）

**Files:**
- Modify: `test/unit-canvas-store.js`
- Modify: `src/canvas-store.js`

- [ ] **Step 1 (RED):** 在 `test/unit-canvas-store.js` 追加测试用例：
  - `saveImageAsset` / `getAssetPath`（存在返回绝对路径，删除后返回 `null`）；
  - `saveImagePin`：0 涂鸦仍持久化保留，`kind: 'image'`、`bg: 'image'`、`assetFile`、`imageSize` 正确落盘；
  - `saveBoardMeta` / `saveCanvasMeta` 更新图片贴图位置缩放后保留 `bg: 'image'` 不被覆写成 `'#ffffff'`；
  - `listPinnedCanvases()` 混合返回活跃白板与活跃图片贴图、跳过磁盘资产丢失的条目，同时原 `listPinnedBoards()` 仍仅返回 `kind === 'board'`；
  - `deleteCanvas(id)` 同步清理 `assets/<id>.png`、`items/<id>.json`、`thumbs/<id>.png` 与索引记录。
- [ ] **Step 2 (Verify RED):** 运行 `node test/unit-canvas-store.js`，确认新增断言失败。
- [ ] **Step 3 (GREEN):** 扩展 `src/canvas-store.js`。
- [ ] **Step 4 (Verify GREEN):** 运行 `node test/unit-canvas-store.js`，确认全部 PASS。
- [ ] **Step 5 (Commit):** 提交 `feat: extend canvas-store for image pin assets and mixed restore`。

---

### Task 4: 激活区域截图与剪贴板贴图全局快捷键（`src/hotkeys.js`）

**Files:**
- Modify: `test/unit-hotkeys.js`
- Modify: `src/hotkeys.js`

- [ ] **Step 1 (RED):** 更新 `test/unit-hotkeys.js`：验证冷启动注册 6 个活跃快捷键（含 `regionShot = Control+Alt+S`、`pastePin = Control+Alt+V`），仅 `history = Control+Alt+L` 为预留槽位；预留让位改测撞上 `Control+Alt+L`（历史画布库）。
- [ ] **Step 2 (Verify RED):** 运行 `node test/unit-hotkeys.js`，确认失败。
- [ ] **Step 3 (GREEN):** 更新 `src/hotkeys.js` 中 `regionShot` 与 `pastePin` 为 `active: true` 并配置回退链。
- [ ] **Step 4 (Verify GREEN):** 运行 `node test/unit-hotkeys.js`，确认全部 PASS。
- [ ] **Step 5 (Commit):** 提交 `feat: activate regionShot and pastePin global hotkeys`。

---

### Task 5: Win32 Z 序窗口枚举与多屏选区管理器（`src/win32.js` + `src/snip-manager.js`）

**Files:**
- Modify: `src/win32.js`
- Create: `test/unit-snip-manager.js`
- Create: `src/snip-manager.js`

- [ ] **Step 1 (RED):** 编写 `test/unit-snip-manager.js`，通过依赖注入 mock 验证：
  - `start()` 并发防重入与异步抓屏期间 `cancel()` 竞态中止不建窗；
  - `snip-ready` 竞态校验（已取消会话不再展示）与 `setMinimumSize(1, 1) + setBounds`；
  - 多屏悬停切焦、锁定广播 `snip-lock-state { locked: true }` 与解锁广播 `{ locked: false }`；
  - `snip-action`（`pin` / `copy` / `save`）先关闭选区窗再用原始物理抓图无损裁剪并正确分发，`< 4px` 忽略；
  - `snip-copy-color` 写剪贴板不退出选区；抓屏失败安全清理并通知。
- [ ] **Step 2 (Verify RED):** 运行 `node test/unit-snip-manager.js`，确认失败。
- [ ] **Step 3 (GREEN):** 扩展 `src/win32.js` 实现 `enumVisibleWindows`（严格遵循规格 3.1 真值表，含任务栏 `Shell_TrayWnd`/`Shell_SecondaryTrayWnd` 与 `includeHwnds` 放行），并实现 `src/snip-manager.js`。
- [ ] **Step 4 (Verify GREEN):** 运行 `node test/unit-snip-manager.js`，确认全部 PASS，并做一次真实 Node 调用验证 `win32.enumVisibleWindows()` 在当前 Windows 环境正常返回窗口数组且不崩溃。
- [ ] **Step 5 (Commit):** 提交 `feat: add Win32 visible window enumeration and multi-display snip-manager`。

---

### Task 6: 多屏定格选区前端界面（`snip/snip.html|css|js`）

**Files:**
- Create: `snip/snip.html`
- Create: `snip/snip.css`
- Create: `snip/snip.js`

- [ ] **Step 1:** 实现 `snip/snip.html`、`snip/snip.css`、`snip/snip.js`：
  - 离屏源码 `<canvas>` + 前景高分交互 `<canvas>`；
  - 状态机：`idle`（Z 序窗口悬停吸附 + 单击锁定 / ≥4px 转自由拉框）→ `dragging` → `selected`（拖选区平移、8 手柄微调、方向键 `1px`/`10px` 微调、双击/`Enter` 贴图、`Ctrl+C` 复制、`Ctrl+S` 保存、右键撤销回 `idle`→再右键退出、`Esc` 退出）；
  - 11×11 物理像素放大镜面板（`imageSmoothingEnabled = false`、中心亮框十字、物理尺寸、色块 + `HEX`/`RGB`、`Shift` 切换格式、无修饰键 `C` 复制色值与 800ms 轻提示，靠边自动翻转）；
  - 悬浮操作栏（贴图 / 复制 / 保存 / 取消，下→上→内智能定位）；
  - 完整接入 `snip-ready`、`snip-hover-display`、`snip-clear-hover`、`snip-lock-display`、`snip-unlock-display`、`snip-lock-state`。
- [ ] **Step 2 (Commit):** 提交 `feat: add Snipaste-style frozen screen region selector UI`。

---

### Task 7: 图片贴图承载、原图级高清导出与剪贴板贴图（`src/pin-manager.js` + `overlay/*`）

**Files:**
- Modify: `src/pin-manager.js`
- Modify: `overlay/overlay.html`
- Modify: `overlay/overlay.css`
- Modify: `overlay/overlay.js`
- Modify: `overlay/board-shell.js`
- Modify: `overlay/export-canvas.js`

- [ ] **Step 1:** 升级 `src/pin-manager.js`：
  - `boardMetaOf` 与 `saveItems` 按 `kind` 分流；
  - `spawnBoardWindow` 仅按 `inactive` 控制 `showInactive()` vs `show()+focus()`；
  - `createBoard(opts)` 支持初始 `items` 与 `needsInitialThumb`；
  - 新增 `createImagePin`（落盘原图资产、主进程 480px 首版缩略图、`preferredBounds` 优先 `workAreaForBounds`、`bgImage` Data URL 下发）；
  - 新增 `pasteFromClipboard()`（图片优先按当前屏 DPR 换算逻辑尺寸，纯文本生成自适应白板卡片，空剪贴板轻通知）；
  - 泛化 `openBoard` / `restorePinnedCanvases`（保留 `restorePinnedBoards` 兼容）按 `meta.kind` 分流边界；
  - `moveDrag` 与 `wheelZoom` 统一前置 `win.setMinimumSize(1, 1)`，图片贴图拉边走 `computeAspectResizeResult`；
  - 归档/退出冲刷保证图片贴图 0 涂鸦不删；右键菜单、穿透通知（统一「解除所有画布穿透」）与导出文件名/通知按 `kind` 区分（`PIN_` vs `WB_`）。
- [ ] **Step 2:** 升级 `overlay/overlay.html`、`overlay.css`、`overlay.js`、`board-shell.js`、`export-canvas.js`：
  - 新增默认隐藏 `<img id="board-bg-img">` 与 `data-surface="image"` 样式（含 `::after` 双层内描边防融屏）；
  - `overlay.js` 泛化 `isPinSurface()`、支持 `noteItem.maxWidth`、图片贴图清空仅清涂鸦不删底图并触发 350ms 缩略图刷新；
  - `board-shell.js` 支持 `image` 同帧贴合（拉边不进白板 `previewShift` 分支）、`needsInitialThumb` 首版缩略图必触发、图片 0 涂鸦仍生成缩略图；
  - `export-canvas.js` 尊重 `note.maxWidth`、图片底图原图级高分辨率合成、独立 SVG 层加 `preserveAspectRatio="none"`。
- [ ] **Step 3 (Commit):** 提交 `feat: support image pins, clipboard pins, and full-res offscreen export`。

---

### Task 8: 主进程组装、IPC 路由与托盘菜单集成（`main.js` + `tray-menu/menu.html`）

**Files:**
- Modify: `main.js`
- Modify: `tray-menu/menu.html`

- [ ] **Step 1:** 在 `main.js` 组装 `snipManager`（注入 `getWindowFilterHwnds` 等依赖）并导出 `snipManager`；注册全部 `snip-*` IPC（统一 `ipcMain.on`）；接入 `regionShot` / `pastePin` 热键动作；在 `toggleAnnotate()` 入口最前检查 `snipManager.isActive()`，在 `newBoard` / `pastePin` / `visibility` / `before-quit` 协调调用 `snipManager.cancel()`；在冷启动 `createTray`、原生兜底 `buildTrayMenu`、`trayMenuState`、`syncHotkeyBindings` 中补齐 `regionShotKey` 与 `pastePinKey`；托盘点击 `region-shot` 在关闭菜单后延迟 100ms 启动 `snipManager.start()`。
- [ ] **Step 2:** 在 `tray-menu/menu.html` 顶部操作区增加「区域截图」「剪贴板贴图」，将「解除所有白板穿透」升级为「解除所有画布穿透」，并保持缺省字段回退 `'—'`。
- [ ] **Step 3 (Verify unit-shot-notifications vm sandbox):** 运行 `node --expose-gc test/unit-shot-notifications.cjs`，确保最小 `vm` 沙箱 4/4 通过。
- [ ] **Step 4 (Commit):** 提交 `feat: wire snip-manager, hotkeys, and tray menu in main process`。

---

### Task 9: 端到端测试与全量回归验证（`test/e2e-snip-pin.js`）

**Files:**
- Create: `test/e2e-snip-pin.js`

- [ ] **Step 1:** 编写 `test/e2e-snip-pin.js`，完整验证规格 8.2 节列出的 6 大场景（真实 `snip/snip.html` 窗口吸附/单击/微调/放大镜取色/右键撤销/`Enter`、`snipManager` 无损裁剪 `pin`/`copy`/`save`、图片贴图默认查看态/聚焦/8 向等比拉边与滚轮放大缩小真实 OS 窗口宽高校验、图片涂鸦/缩小态原图级高清合成导出/清空保底图、剪贴板图片与多行宽文本卡片贴图与首版缩略图、0 涂鸦归档与 `before-quit` + `restorePinnedCanvases` 原位重启恢复）。
- [ ] **Step 2:** 运行 `AGENTS.md` §5 全量纯 Node 单测 + 全部核心 Electron E2E 测试（含 `e2e-snip-pin.js`），核对全部退出码为 0 且输出全绿，无仓库 `data/` 脏文件残留。
- [ ] **Step 3 (Commit):** 提交 `test: add Subproject B E2E test suite`。

---

### Task 10: 更新路线图与分支收尾合并

**Files:**
- Modify: `docs/ROADMAP.md`
- Modify: `docs/superpowers/specs/2026-12-24-subproject-b-snip-pin-design.md`（若实现中有任何契约同步调整）

- [ ] **Step 1:** 更新 `docs/ROADMAP.md` 将子项目 B 标记为已完成并附规格文档链接，提交 `docs: mark Subproject B completed in roadmap`。
- [ ] **Step 2:** 再次确认工作区干净与全量测试结果新鲜有效。
- [ ] **Step 3:** 切回 `dev` 分支以 `--no-ff` 合并 `feat/subproject-b-snip-pin`，推送 `dev` 与 `feat/subproject-b-snip-pin` 至 `origin`。
