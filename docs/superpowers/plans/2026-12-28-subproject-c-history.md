# 子项目 C（历史画布库、窗口标注整合与自动内存治理）实施计划

> **执行说明**：严格按照 TDD（先写失败测试 RED → 最小实现 GREEN → 重构）与小步提交推进，合并前跑通全部纯 Node 单测与核心 Electron E2E 回归，并同步更新 `docs/ROADMAP.md` 与 `AGENTS.md`。

**目标**：构建独立常规窗口历史画布库（`Ctrl+Alt+L` / 托盘入口），统一管理白板、图片贴图与窗口标注，支持实时筛选检索、原地重命名、无弹窗离屏高清导出与缩略图补渲染、原窗在线唤醒/离线转独立白板、双入口「一键收起全部桌面画布」以及可配置自动淘汰与安全孤立贴片回收。

**架构**：分层隔离纯逻辑（`src/history-query.js` 双端 IIFE）、工厂依赖注入业务管理器（`src/history-manager.js`）、共享无交互离屏矢量渲染（`overlay/vector-render.js` + `overlay/export-canvas.js` 扩展）与独立窗口界面（`history/*`），全部新增主进程 IPC 走 `ipcMain.on`，完全兼容 `unit-shot-notifications.cjs` `vm` 沙箱与 `e2e-visibility.cjs` 最小 stub。

**技术栈**：Electron 43 + Vanilla JS + Win32 `koffi` + 原生 HTML/CSS/SVG/Canvas 2D。

**设计规格**：[2026-12-28-subproject-c-history-design.md](../specs/2026-12-28-subproject-c-history-design.md)

---

## 任务分解

### Task 1：基础模块定向扩展（`canvas-store`、`store`、`settings`、`tray-menu-window`、`hotkeys`、`pin-manager`、`win32`）

**涉及文件**：
- 修改：`src/canvas-store.js`
- 修改：`src/store.js`、`src/settings.js`
- 修改：`src/tray-menu-window.js`
- 修改：`src/hotkeys.js`
- 修改：`src/pin-manager.js`
- 修改：`src/win32.js`
- 测试：`test/unit-canvas-store.js`、`test/unit-tray-menu-window.js`、`test/unit-hotkeys.js`

**核心防坑点（吸收 R2 评审建议）**：
1. `canvas-store.js`：
   - `saveThumb(id, pngBuffer, { touchUpdatedAt = false } = {})` 写入 `thumbUpdatedAt`，默认不动 `updatedAt`；
   - `renameCanvas(id, rawTitle)` 设 `titleCustomized`（空串按 `createdAt`/`storeKey` 恢复默认，不动 `updatedAt`）；
   - `saveBoard` / `saveImagePin` 保护 `prev.titleCustomized` 与 `prev.thumbUpdatedAt`；
   - `syncWindowMeta(storeKey, items, { initialTimestamp })` 引入 `contentHash`，首次升级补写不刷 `updatedAt`，内容变删旧缩略图，清空调 `deleteCanvas`；
   - `pruneOrphanItemAssets(extraRefs, { minAgeMs = 0 })` 宽限保护刚粘贴贴片。
2. `store.js` & `settings.js`：
   - 仅当 `process.env.WA_ANNOTATIONS_FILE` / `process.env.WA_SETTINGS_FILE` 显式设置时覆盖路径，不改变 `WA_TEST=1` 默认行为，暴露 `reload()` 与 `getFilePath()`。
3. `tray-menu-window.js`：
   - `createWarmMenuSurface.open` 在 `setBounds` 前执行 `if (typeof win.setMinimumSize === 'function') win.setMinimumSize(1, 1);`。
4. `hotkeys.js`：
   - 激活 `history`（`Control+Alt+L`，回退 `Control+Shift+Alt+L`），同步更新 `test/unit-hotkeys.js`。
5. `pin-manager.js`：
   - `createBoard(opts)` 独立保留 `canvasSize` 与 `zoom`，用 `winSize` + `positionBoundsInWorkArea` 避免单边压扁；
   - `openBoard(id, opts)` 先解析 `const inactive = opts.inactive !== undefined ? !!opts.inactive : true;`，若 `!inactive && isGlobalHidden()` 在顶部先调 `onResumeVisibility()`；已存在窗口解穿透落盘并 `typeof existing.win.moveTop === 'function' && existing.win.moveTop()`；白板恢复用 `positionBoundsInWorkArea`；
   - `boardState.deleted = false`；`destroyBoardWithoutArchive(id)` 置 `b.deleted = true; b.archiving = true; b.flushedForClose = true; b.drag = null; clearBoardTimers(b); boards.delete(id); win.destroy(); emitStateChanged();`；在 `closeOrArchiveBoard` / `handleBeforeQuit` / `endDrag` / `saveItems` / `saveThumb` / `scheduleMetaSave` 守卫 `b.deleted`；
   - `archiveAllBoards()` 守卫 `quitPhase !== 'idle'`，返回 `{ archived, discarded }`；新增 `getActiveBoardCount()` 与 `updateBoardTitle(id, title)`。
6. `win32.js`：
   - 绑定 `ShowWindow`，新增 `restoreAndFocusWindow(hwnd)` 与 `enumTopWindows({ excludeHwnds })`（`titleBuf` 1024 字节/512 字符、先判标题非空、`pidExeCache`、`exe === ''` 跳过、保留最小化窗）。

**验证**：先扩展单测确认 RED，实现后跑通 `unit-canvas-store.js`、`unit-tray-menu-window.js`、`unit-hotkeys.js` 及既有全部 `unit-*`，提交。

---

### Task 2：纯逻辑历史查询、归一化与自动淘汰模块（`src/history-query.js`）

**涉及文件**：
- 新建：`src/history-query.js`（双端 IIFE，同时挂载 `window.WAHistoryQuery` 与 `module.exports`）
- 新建：`test/unit-history-query.js`

**核心要点**：
- `DEFAULT_COLORS` 7 色字典（用于 `colorLuminance` 正确解析 `'white'` 键名）；
- `parseStoreKey`、`normalizeStoreTitle`、`matchWindowForStoreKey(storeKey, topWindows, overlayHwndKeys)`（多实例优先级：已有 overlay > 非最小化 > 最小化）；
- `filterAndSort(items, query)` 与 `countByKind(items)`（严格统一 `archived` 口径：`kind !== 'window' && status === 'archived' && !isOpenOnDesktop`）；
- `computeItemsBounds(items, drawGeom)`（含 `ruler` 缩放后再左扩 `96px`/底扩 `24px`、`arrow` XL 箭尖、`step` 外环、`sketch` 8px 余量、旋转缩放 `note`）；
- `normalizeItemsForCanvas(items, opts)`（支持紧凑预览与转白板双套参数、超限 `fitScale` 按 `(effMax - 2*pad)/content` 烘焙缩放绝不裁边、剥离 `roff0`、窗口标注纯白笔迹排除 `stamp`/`loupe` 判定 `#1f2024` 深炭底，白板始终 `#ffffff`）；
- `normalizeRetention`、`selectExpiredArchivedIds`（保护 `pinned`/`activeIds`/`window`、缺时间戳不按天误杀）。

**验证**：TDD 先写 `test/unit-history-query.js` RED → 实现 `src/history-query.js` GREEN → 提交。

---

### Task 3：历史画布库主进程管理器（`src/history-manager.js`）

**涉及文件**：
- 新建：`src/history-manager.js`（工厂依赖注入，构造期零副作用）
- 新建：`test/unit-history-manager.js`

**核心要点**：
- `syncWindowAnnotations()`：`annotations.json` 双向同步（首次导入用文件 `mtimeMs`；反向删死索引；`typeof store.loadAll === 'function'` 守卫）；
- `listHistory()`：无窗口标注记录零 Win32 枚举、`pathToFileURL` + `?t=${thumbUpdatedAt || updatedAt}`、`assetMissing` 校验；
- `openWindow` / `isOwnWindow`：单实例 `920 × 640`（钳制在鼠标所在显示器工作区内），关闭清理句柄；
- 业务动作：`openCanvas`（含窗口标注 40ms×9 轮询唤醒与 UIPI/前台锁校验）、`convertWindowToBoard`、`renameCanvas`、`deleteCanvas`（活跃白板先无归档销毁；活跃窗口先遍历移除所有匹配 `overlays` 并 `syncReader()` 再毁窗清盘）、`clearArchived`、`archiveAllDesktop`、`setRetention`、`runRetention`（串联安全 `pruneOrphanItemAssets` 并合并 `pinManager` 与 `store.loadAll()` 引用 + `minAgeMs: 15000`）；
- 离线渲染载荷读取 `loadRenderData(id)`（含 `stampAssets` 与窗口紧凑归一化）；无涂鸦贴图直出 `exportDirect`；高清导出落盘 `exportDataUrl`（同秒 `_1`/`_2` 去重 + 复用 `showShotNotice`）；`saveThumb` 显式 `{ touchUpdatedAt: false }` 且不广播 `history:changed`；
- `notifyChanged(reason)` 250ms 防抖推送 `history:changed`。

**验证**：TDD 先写 `test/unit-history-manager.js` RED → 实现 `src/history-manager.js` GREEN → 提交。

---

### Task 4：共享离屏矢量渲染与导出扩展（`overlay/vector-render.js` & `overlay/export-canvas.js`）

**涉及文件**：
- 新建：`overlay/vector-render.js`（IIFE 挂载 `window.WAVectorRender`）
- 修改：`overlay/export-canvas.js`

**核心要点**：
- `vector-render.js`：导出 `DEFAULT_COLORS` 与 `buildLayersFromItems(items, colors, dpr)`，复刻 `overlay.js` 全部矢量图元并用纯逻辑包围盒精确应用 `item.scale` 中心变换；
- `export-canvas.js`：`renderBoardPng` 支持 `bgColor = '#ffffff'`，暗底（`luminance < 0.3`）同步把荧光笔层混合改为 `source-over` 并将注入 `<style>` 的 `mix-blend-mode` 改为 `normal`；新增 `renderItemsPng(opts)`。

---

### Task 5：历史画布库独立窗口界面（`history/history.html`、`history.css`、`history.js`）

**涉及文件**：
- 新建：`history/history.html`
- 新建：`history/history.css`
- 新建：`history/history.js`

**核心要点**：
- 加载顺序：`../src/draw-geom.js` → `../src/history-query.js` → `../overlay/vector-render.js` → `../overlay/export-canvas.js` → `./history.js`；
- 浅/深色跟随系统主题，顶栏（搜索 + 类型胶囊 + 状态切换 + 收起桌面按钮 + 自动清理配置浮层含实时预计清理预览与清空全部已归档）；
- 响应式卡片网格、状态徽标、缺失原图提示、悬停快捷操作栏、双击主操作、原地重命名（编辑态暂缓 `history:changed` 重绘并保 `scrollTop`）；
- 全程 `textContent` + DOM `<mark>` 禁止 `innerHTML` 拼接用户文本；非阻塞页内二次确认浮层与 Toast；
- 串行轻量补缩略图队列（并发 1，每批最多 20 条，滚动补齐）。

---

### Task 6：主进程、托盘菜单与快捷键全链路集成

**涉及文件**：
- 修改：`main.js`
- 修改：`tray-menu/menu.html`

**核心要点**：
- `main.js`：
  - 构造 `historyManager`（全部依赖通过 getter/函数注入，保证构造期零副作用，稳定通过 `unit-shot-notifications.cjs` `vm` 沙箱）；
  - 绑定全部 `history:*` `ipcMain.on` 通道；
  - `hotkeys` 注册 `history` 动作（先 `if (snipManager.isActive()) snipManager.cancel();` 再 `historyManager.openWindow()`）；
  - `trayKeys`、`syncHotkeyBindings`、`createTray`、启动通知与日志、`trayMenuState()`、`buildTrayMenu()`、`tray-action` 完整补齐 `historyKey` / `open-history` / `activeBoardCount` / `archive-all-boards`；
  - `isOwnUtilityWindow` 纳入 `historyManager.isOwnWindow(hwnd)`；
  - `onStateChanged` / `annotations-changed` / `board-thumb` / `overlays` 增删与 `checkTitle` 接入 `historyManager.notifyChanged`；
  - 合并启动异步任务：非测试启动 2000ms 后单次串联执行自动淘汰 + 孤立 `item_*.png` 回收；
  - `module.exports` 导出 `historyManager`。
- `tray-menu/menu.html`：新增「历史画布库」行与条件显隐「收起全部桌面画布 (N)」行（缺省值容错，保 `e2e-menu.js` 零退化）。

---

### Task 7：新增 `test/e2e-history.js`、跑通全量单测与 E2E、同步文档并合入 `dev`

**涉及文件**：
- 新建：`test/e2e-history.js`
- 修改：`docs/ROADMAP.md`
- 修改：`AGENTS.md`

**验证基线（必须全部新鲜实跑通过）**：
- 全量 `test/unit-*`（含 `node --expose-gc test/unit-shot-notifications.cjs`、新增 `unit-history-query.js`、`unit-history-manager.js`）；
- 新增 `test/e2e-history.js` + 全部 12 组既有 Electron E2E（`$env:E2E_OUT = $env:TEMP`）；
- 核对 `git status` 干净、无测试产物残留仓库 `data/` 或 `test/`。
