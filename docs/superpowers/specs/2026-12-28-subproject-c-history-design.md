# 子项目 C 设计规格：历史画布库、窗口标注整合与自动内存治理

**日期**：2026-12-28（R2 评审通过版）  
**分支**：`feat/subproject-c-history`（基于 `dev`）  
**状态**：已批准  
**关联路线图**：[docs/ROADMAP.md](../../ROADMAP.md)

---

## 1. 背景与目标

子项目 A、B、D 已经完成：
- 分片存储底座（`data/canvases/index.json`、`assets/<id>.png`、`assets/item_*.png`、`items/<id>.json`、`thumbs/<id>.png`）；
- 独立悬浮纯白白板（`board`）、截图/剪贴板图片贴图（`image`）与透明窗口标注（`window`）；
- 共享矢量绘图引擎与 5 层离屏高清导出（`overlay/export-canvas.js`）；
- 可配置全局快捷键，其中 `history`（默认 `Control+Alt+L`）已预留槽位。

子项目 C 作为路线图最后一个子项目，旨在完成**无感存档的最终闭环**：
1. **可视化找回任意历史画布**：在独立常规窗口中以缩略图卡片网格统一浏览白板、图片贴图与窗口标注（含自动补同步 `data/annotations.json` 历史老存档），支持按类型/状态筛选、实时关键字搜索与时间排序。
2. **无缝还原与无弹窗离屏导出**：
   - 独立白板与图片贴图：单击/双击一键原位钉回桌面继续编辑；
   - 窗口标注：提供矢量缩略图预览；目标窗口在线（含最小化）时一键唤醒原窗口并进入标注；目标窗口未打开或想独立加工时，一键「转为独立白板」打开编辑；
   - 全部类型（含已归档与窗口标注）：支持**在历史库内零弹窗离屏高清合成**（无涂鸦图片贴图直接零拷贝原图输出），一键复制 PNG 到剪贴板或另存 PNG 到截图文件夹，并支持原地重命名与彻底删除。
3. **内存治理与可配置自动淘汰**：
   - 托盘菜单 + 历史库顶栏双入口提供「一键收起全部桌面画布（N）」，静默归档桌面所有白板/贴图并销毁窗口释放内存；
   - 提供可配置、默认开启的**仅限已归档画布**自动淘汰规则（默认保留 30 天 / 最多 200 条），同步安全回收孤立 `assets/item_*.png`。
4. **激活最后一个预留快捷键**：正式激活 `history`（`Control+Alt+L`）全局热键，并与托盘菜单联动。

### YAGNI 范围边界（明确不做）
- 不做多级文件夹、自定义标签体系、收藏夹或云端同步；
- 不做右侧重型详情/属性侧边栏或画布内嵌编辑器（二次编辑统一回到桌面画布完成）；
- 不做回收站/延迟软删除（删除前提供清晰非阻塞二次确认即可）；
- 不引入重型前端框架（React/Vue）或第三方数据库（SQLite），沿用原生 HTML/CSS/JS 与现有分片 JSON/PNG 存储。

---

## 2. 总体架构与模块职责

严格遵守 [AGENTS.md](../../../AGENTS.md) 依赖注入、主进程统一 `ipcMain.on`、`vm` 沙箱零副作用、`WA_TEST=1` 测试隔离、Windows `setMinimumSize(1, 1)` 防缩小锁死及双端共享 IIFE 封装红线。

```
main.js（组装、IPC 路由与导出 historyManager）
 ├── src/history-query.js        [新增 · 纯逻辑双端 IIFE，同时挂载 window.WAHistoryQuery 与 module.exports]
 │     ├── 搜索过滤 / 类型与状态筛选 / 排序 / 计数统计
 │     ├── storeKey 解析与在线顶层窗口多实例优先级匹配
 │     ├── 全图元包围盒估算与「紧凑预览 / 转独立白板」统一坐标归一化（含超大尺寸等比烘焙缩放）
 │     └── 自动淘汰策略标准化、预计清理预览与待淘汰 ID 集合求解
 ├── src/history-manager.js      [新增 · 工厂依赖注入，构造期零副作用]
 │     ├── 单实例历史库 BrowserWindow 生命周期（常规可缩放窗口，默认 920×640，防误套标注）
 │     ├── 老 annotations.json ↔ index.json 双向同步（平滑补写 contentHash，保留自定义标题与旧时间戳）
 │     ├── 列表快照组装（合并实时桌面活跃态、按需窗口在线探测、pathToFileURL 缩略图与资产校验）
 │     ├── 业务动作：钉回桌面、唤醒原窗口标注（40ms×9 轮询）、窗口标注转独立白板、重命名、
 │     │            彻底删除（防异步回写竞态）、清空已归档、一键收起桌面
 │     ├── 离屏导出落盘/写剪贴板（无涂鸦图片贴图直出原图；复用 showShotNotice 与不撞名保存）
 │     ├── 缩略图缓存回写（touchUpdatedAt: false，绝不触发 history:changed）
 │     └── 自动淘汰调度 + 带宽限期的孤立 item_*.png 安全回收
 ├── src/canvas-store.js         [定向扩展]
 │     ├── saveThumb(id, pngBuffer, { touchUpdatedAt = false } = {})：记录 thumbUpdatedAt，不篡改业务 updatedAt
 │     ├── renameCanvas(id, title)：持久化 titleCustomized 标记（空串按 createdAt 恢复默认标题，不篡改 updatedAt）
 │     ├── saveBoard / saveImagePin：保留 prev.titleCustomized 与 prev.title（防活跃画布保存冲掉自定义名）
 │     ├── syncWindowMeta(storeKey, items, { initialTimestamp })：引入 contentHash、尊重 titleCustomized、
 │     │   首次升级平滑补写不刷 updatedAt、内容变则删旧缩略图、清空改调 deleteCanvas
 │     └── pruneOrphanItemAssets(extraRefs, { minAgeMs = 0 } = {})：支持最小文件年龄宽限防误杀在途贴片
 ├── src/pin-manager.js          [定向扩展]
 │     ├── getActiveBoardCount()：返回当前活跃桌面独立画布数
 │     ├── updateBoardTitle(id, title)：重命名活跃画布时同步内存 b.title
 │     ├── destroyBoardWithoutArchive(id)：置 b.deleted=true 并立删 Map 销毁窗，阻断在途 flush/IPC 复活
 │     ├── archiveAllBoards()：若 quitPhase==='idle' 并发静默归档全部非 archiving/deleted 画布并统计 { archived, discarded }
 │     ├── createBoard(opts)：独立保留 opts.canvasSize 与 opts.zoom，改用 positionBoundsInWorkArea 防单边压扁
 │     └── openBoard(id, opts)：!opts.inactive 且全局隐藏时先触发 onResumeVisibility()，解穿透落盘并 moveTop()，白板改用 positionBoundsInWorkArea
 ├── src/store.js & src/settings.js [最小测试隔离扩展]
 │     └── 支持显式环境变量 WA_ANNOTATIONS_FILE / WA_SETTINGS_FILE 覆盖存储路径并暴露 reload()（不改变 WA_TEST=1 默认路径，零破坏既有 e2e-tabswitch / e2e-main）
 ├── src/tray-menu-window.js     [红线补齐]
 │     └── createWarmMenuSurface.open 调用 setBounds 前执行 setMinimumSize(1, 1)（动态行增减防 Windows 缩小锁死）
 ├── src/win32.js                [定向扩展]
 │     ├── enumTopWindows({ excludeHwnds })：含最小化顶层窗，先判标题非空 + pid->exe 单次缓存提速
 │     └── restoreAndFocusWindow(hwnd)：ShowWindow(SW_RESTORE=9) + SetForegroundWindow
 ├── src/hotkeys.js              [激活最后槽位]
 │     └── 激活 history（Control+Alt+L，备用 Control+Shift+Alt+L），移除 reservedHint
 ├── overlay/vector-render.js    [新增 · IIFE 挂载 window.WAVectorRender]
 │     └── 导出 DEFAULT_COLORS 与 buildLayersFromItems(items, colors, dpr)，精确还原每条图元 scale 中心变换
 ├── overlay/export-canvas.js    [定向扩展]
 │     ├── renderBoardPng 新增 bgColor = '#ffffff'（暗底自动将荧光笔混合切为 source-over 防黑化）
 │     └── 新增 renderItemsPng(opts)：调用 WAVectorRender 直接离屏合成，不依赖 overlay.js 或 history-query.js
 └── history/                    [新增 · 历史画布库独立窗口界面]
       ├── history.html          语义结构（顶栏、筛选胶囊、自动清理浮层、卡片网格、空态、确认浮层、Toast）
       ├── history.css           浅/深色跟随系统（对齐 settings/hotkeys.html 与 tray-menu/menu.html 视觉语言）
       └── history.js            交互、防抖搜索、增量补缩略图队列、离线高清复制/导出、重命名保护与滚动位置保持
```

---

## 3. 数据模型与存储兼容

### 3.1 `index.json` 元数据字段扩展（完全向后兼容）

现有 `data/canvases/index.json` 单条记录结构保留全部字段，仅新增 3 个可选字段（老存档缺失自动兼容）：
- `titleCustomized?: boolean`：用户手动重命名过标题时置为 `true`；清空重命名输入框恢复默认标题时置为 `false`；
- `thumbUpdatedAt?: number | null`：缩略图写入时间戳，仅用于渲染层 `<img>` 缓存穿透参数 `?t=...`，与业务修改时间 `updatedAt` 彻底解耦；
- `contentHash?: string | null`：仅 `kind === 'window'` 使用，持久化条目 JSON 的 SHA-1 前 12 位，用于精确判定窗口标注是否真实发生变更。

### 3.2 `canvas-store.js` 写盘一致性规则

1. **`saveThumb(id, pngBuffer, { touchUpdatedAt = false } = {})`**：
   - 原子写入 `thumbs/<id>.png`，更新 `thumbFile = 'thumbs/' + id + '.png'` 与 `thumbUpdatedAt = Date.now()`；
   - **默认不改写 `updatedAt`**（仅当显式传入 `{ touchUpdatedAt: true }` 时才更新），防止历史库补渲染老缩略图时篡改排序、将相对时间刷成「刚刚」或错误推迟过期淘汰。
2. **`renameCanvas(id, rawTitle)`**：
   - 去除首尾空白，长度上限 120 字；
   - 若非空：写入 `title = trimmed`、`titleCustomized = true`；
   - 若为空：置 `titleCustomized = false`，按 `kind` 恢复默认标题——`board` 用 `defaultBoardTitle(rec.createdAt)`、`image` 用 `defaultImageTitle(rec.createdAt)`、`window` 从 `storeKey` 右侧解析原窗口标题；
   - **不改写 `updatedAt`**，重命名后卡片留在原地不跳动，也不意外延长过期时间。
3. **`saveBoard` / `saveImagePin` 保护自定义标题**：
   - 每次写入持久化保留 `prev.titleCustomized`；
   - 当 `prev && prev.titleCustomized && meta.titleCustomized === undefined` 时，强制保留 `prev.title` 与 `titleCustomized: true`，防止活跃画布的内存 `b.title` 冲掉用户在历史库里改好的标题；
   - 同理保留 `prev.thumbUpdatedAt`。
4. **`syncWindowMeta(storeKey, items, { initialTimestamp = null } = {})`**：
   - `persistable = filterPersistable(items)`；若 `persistable.length === 0`，直接调用 `deleteCanvas(id)` 同步清理索引与磁盘 `thumbs/<id>.png`；
   - 计算 `nextHash = sha1(JSON.stringify(persistable)).slice(0, 12)` 与 `nextPreview = extractTextPreview(persistable)`；
   - **平滑升级兼容**：
     - 若 `prev` 已存在且 `prev.contentHash === undefined` 且 `prev.itemCount === persistable.length && prev.textPreview === nextPreview`：判定内容未变，仅静默补写 `contentHash = nextHash`，**完整保留 `prev.updatedAt`、`prev.thumbFile`、`prev.thumbUpdatedAt`、`prev.title`、`prev.titleCustomized`**；
     - 若 `prev` 已存在且 `prev.contentHash === nextHash`：内容无变化，直接返回 `{ ...prev }` 不写盘、不刷 `updatedAt`；
     - 若 `prev` 已存在且内容确实变更（`prev.contentHash !== nextHash`）：更新 `itemCount`、`textPreview`、`contentHash`、`updatedAt = Date.now()`，并失效旧缩略图（`unlinkSafe(thumbFileOf(id))`，`thumbFile = null`，`thumbUpdatedAt = null`）；若 `prev.titleCustomized` 为真则保留 `prev.title`；
     - 若 `prev` 不存在（新窗口标注或首次从老 `annotations.json` 导入）：使用 `ts = (Number.isFinite(initialTimestamp) && initialTimestamp > 0) ? initialTimestamp : Date.now()` 作为初始 `createdAt` 与 `updatedAt`，避免老存档导入时全部顶到列表首位。
5. **`pruneOrphanItemAssets(extraReferencedFiles = [], { minAgeMs = 0 } = {})`**：
   - 保持现有仅清理无引用 `item_*.png`、绝不触碰 `img_*.png`、空目录容错等约束；
   - 新增宽限保护：当 `minAgeMs > 0` 时，检查 `fs.statSync(abs).mtimeMs`，若 `Date.now() - mtimeMs < minAgeMs` 则跳过本次删除，避免活跃画布刚 `Ctrl+V` 粘贴、尚在 `350ms` 防抖期未落盘的贴片被并发清理误杀。运行时删除/自动淘汰统一传入 `minAgeMs: 15000`；应用启动 2 秒后的冷清与单测默认 `minAgeMs: 0`。

### 3.3 `store.js` 与 `settings.js` 的显式隔离支持

- `src/store.js`：`resolveFile()` 优先读取 `process.env.WA_ANNOTATIONS_FILE`，缺省保持 `path.join(__dirname, '..', 'data', 'annotations.json')`（绝不在 `WA_TEST=1` 时自动变更默认路径，保证既有 `e2e-tabswitch.js` 与 `e2e-main.js` 零退化）；暴露 `getFilePath()` 与 `reload()`（清空内存缓存，写盘改为原子写入）。
- `src/settings.js`：`resolveFile()` 优先读取 `process.env.WA_SETTINGS_FILE`，缺省保持 `path.join(__dirname, '..', 'data', 'settings.json')`；暴露 `reload()`。

### 3.4 `settings.json` 自动淘汰配置结构

新增键 `historyRetention`（缺省值）：
```json
{
  "enabled": true,
  "maxDays": 30,
  "maxCount": 200
}
```
由 `historyQuery.normalizeRetention(raw)` 严格白名单兜底：
- `enabled`：布尔值，缺省 `true`；
- `maxDays`：允许值 `0`（不限天数）、`7`、`30`（默认）、`90`；非法值回退 `30`；
- `maxCount`：允许值 `0`（不限条数）、`50`、`100`、`200`（默认）；非法值回退 `200`。

---

## 4. 核心算法与边界契约

### 4.1 统一状态口径、筛选、检索与排序（`src/history-query.js`）

历史列表视图模型 `HistoryCardItem` 附加只读实时字段：
- `id`、`kind`（`'board' | 'image' | 'window'`）、`title`、`titleCustomized`、`status`（`'pinned' | 'archived'`）
- `isOpenOnDesktop`：`board`/`image` 严格以 `pinManager.boards.has(id)` 为准；`window` 以是否存在任意活跃 `overlay` 满足 `o.storeKey === rec.storeKey` 为准；
- `windowOnline`：仅 `window` 有效，是否存在匹配的在线系统顶层窗口（含最小化）；
- `appName` / `windowTitle`：仅 `window` 有效，由 `parseStoreKey(storeKey)` 解析（`appName` 剥离 `.exe` 后缀）；
- `itemCount`、`textPreview`、`createdAt`、`updatedAt`、`thumbUpdatedAt`、`canvasSize`、`imageSize`；
- `thumbUrl`：磁盘缩略图真实存在时，由主进程使用 `url.pathToFileURL(absPath).href + '?t=' + (rec.thumbUpdatedAt || rec.updatedAt || 0)` 生成（彻底规避路径含 `#`/`%`/`?`/空格/中文导致的裂图）；否则为 `null`；
- `assetMissing`：仅 `image` 有效，`canvasStore.getAssetPath(id) === null` 时为 `true`。

**统一状态与筛选口径（确保 UI、预计清理预览、自动淘汰、清空已归档 100% 等价）**：
- `kind`：`'all' | 'board' | 'image' | 'window'`；
- `status`：`'all' | 'active' | 'archived'`：
  - `'active'`：
    - `board`/`image`：`isOpenOnDesktop === true`；
    - `window`：`isOpenOnDesktop === true || windowOnline === true`；
  - `'archived'`：**严格定义为 `kind !== 'window' && rec.status === 'archived' && !isOpenOnDesktop`**（与自动淘汰和一键清空已归档完全同一谓词；磁盘 `status === 'pinned'` 但当前未打开的异常/测试项仅在 `'all'` 可见，避免出现在「已归档」页签却清不掉的分裂感）。
- `keyword`：去首尾空白转小写，按空白符拆分为多关键字 AND 匹配；每个词须命中 `title`、`textPreview`、`appName`、`windowTitle`、`storeKey` 之一；
- **稳定排序**：按 `updatedAt` 降序 → `createdAt` 降序 → `id` 降序。

### 4.2 窗口标注在线探测、多实例优先级与稳健唤醒

1. **`src/win32.js` 扩展**：
   - 绑定 `ShowWindow = user32.func('bool ShowWindow(int64 hwnd, int nCmdShow)')`；
   - 新增 `restoreAndFocusWindow(hwnd)`：校验 `IsWindow(hwnd)`，若 `IsIconic(hwnd)` 先调 `ShowWindow(hwnd, 9 /* SW_RESTORE */)`，再调 `SetForegroundWindow(hwnd)`，返回最终布尔值；
   - 新增 `enumTopWindows({ excludeHwnds = [] } = {})`：
     - 沿 `GetTopWindow(0)` / `GetWindow(GW_HWNDNEXT)` 枚举最多 500 个顶层窗；
     - 排除 `excludeHwnds`、`!IsWindow`、`!IsWindowVisible`、cloaked、`IGNORED_CLASSES`、无标题窗口（**先判 `GetWindowTextW` 长度 > 0，显著减少无效 `OpenProcess` 开销**）以及带 `WS_EX_TRANSPARENT` 的透明窗；
     - **明确保留 `IsIconic` 最小化窗口**；
     - 单次枚举内维护 `pidExeCache = new Map()` 缓存 `pid -> exe`，避免同进程多窗重复内核调用；
     - 返回 `{ hwnd: BigInt(cur), exe, title, minimized }` 数组。
   - **性能守卫**：`historyManager.listHistory()` 仅当索引中至少存在 1 条 `kind === 'window'` 记录时才调用 `win32.enumTopWindows(...)`；无窗口标注记录时零 Win32 枚举开销。
   - **`excludeHwnds` 构成**：排除本应用全部自建窗口句柄（`overlays` + `pinManager.boards` + `menuWin` + `hotkeysWin` + `historyWin` + `snip` 窗），**不按 `pid === process.pid` 一刀切**，确保同进程 E2E 测试窗口可被正常探测。
2. **多实例匹配优先级（`historyQuery.matchWindowForStoreKey(storeKey, topWindows, overlayHwndKeys)`）**：
   - 按 `normalizeStoreTitle(title) = title.replace(/^\(\d+\+?\)\s*/, '')` 与 `exe.toLowerCase()` 精确比对；
   - 若命中多个同名窗口，按优先级选取：① 已挂 `overlay` 的 `hwnd`（在 `overlayHwndKeys` 中） > ② Z 序最靠前的非最小化窗口 > ③ Z 序最靠前的最小化窗口；
   - 仅同 `exe` 不同标题绝不误匹配（避免把别的标签页标注串到当前页）。
3. **短轮询唤醒流程（`activateWindowAnnotation(id)`）**：
   - 若全局处于 `annotationsHidden`，先调用 `onResumeVisibility()` 恢复显隐；
   - 调用 `win32.restoreAndFocusWindow(target.hwnd)`；
   - **轮询等待恢复就绪**：每 `40ms` 检测一次、最多 9 次（总计 `360ms`），直到 `state = win32.getWindowState(hwnd)` 非空且 `!state.minimized && state.rect && state.rect.width > 20 && state.rect.height > 20`；
   - 若该 `hwnd` 已存在 `overlay`：调用 `tick()` 并 `setDrawMode(o, true)`；否则获取最新 `info = win32.getWindowInfo(hwnd)`，校验 `storeKeyOf(info) === rec.storeKey` 后调用 `createOverlay(hwnd, info)`；
   - 若激活失败（窗口刚关闭、管理员权限 UIPI 拦截或被前台锁阻挡）：不创建幽灵浮层，返回 `{ ok: false, error: '原窗口已关闭或无法自动激活（可能为管理员窗口），可点击「转为独立白板」继续查看或编辑' }` 并推送刷新。

### 4.3 全图元精确包围盒与「紧凑预览 / 转白板」统一归一化

`src/history-query.js` 提供 `computeItemsBounds(items, drawGeom)` 与 `normalizeItemsForCanvas(items, opts)`：

1. **图元包围盒精度规则**（均结合 `item.scale`，绕各对象自身中心缩放后再并入联合包围盒）：
   - `pen` / `hl`（自由点列）：遍历 `points` 取极值，外扩 `sw / 2`；
   - `line` / `rect` / `ellipse` / `hl`（直带）：取 `from`/`to` 极值，外扩 `sw / 2`；若为 `sketch` 风格再额外扩 `8px` 覆盖手绘 `bow` 弯曲抖动；
   - `arrow`：取 `from`/`to` 极值，再按 `Math.max(14, sw * 2.4)`（或直接合并 `cleanArrowGeometry(item).headPoints`）外扩覆盖 XL 档大箭尖与手绘双翼；
   - `ruler`：基于 `rect`（`minX..maxX, minY..maxY`），底边外扩 `24px`（容纳尺寸文字高度），左边至少预留 `minX = Math.min(rect.x, rect.x + rect.w - 96)`（容纳右对齐尺寸文字在窄标尺上的向左伸展）；
   - `step`：`[x - (r + 2), y - (r + 2), x + (r + 2), y + (r + 2)]`（含 `2px` 对比外环）；
   - `stamp`：`[x, y, x + w, y + h]`；
   - `note`：按 `size`（默认 `19`）、`maxWidth`（默认 `340`）与文本逐行宽度/换行估算基准盒子 `(w, h)`，先乘 `scale` 再按 `rot` 旋转角展开外接 AABB（与 `overlay.js:198` `rotate(rot) scale(scale)` 一致）。
2. **`roff0` 多区滚动偏移架构决策**：
   - `data/annotations.json` 仅持久化数值 `roff0` 而不持久化多滚动区 `regionKey` 及容器边界，且长网页/PDF 的 `roff0` 可达数万像素。因此窗口标注在**历史预览、离线导出与转为独立白板**时，统一按保存时的视口坐标系聚合渲染，并在深拷贝产物中剥离 `roff0` 字段。此为明确的设计取舍。
3. **统一归一化函数 `normalizeItemsForCanvas(items, { pad, minWidth, minHeight, maxWidth, maxHeight, workArea, minZoom })`**：
   - 算出内容联合包围盒 `(minX, minY, maxX, maxY)`（空内容回退 `[0, 0, minWidth, minHeight]`）；
   - 若内容所需画布尺寸 `(contentW + 2 * pad, contentH + 2 * pad)` 超过最大逻辑画布上限（`maxWidth × maxHeight`，或超矮工作区下按 `minZoom` 换算出的最大容许画布上限 `floor(workArea * 0.85 / minZoom)`），计算等比缩放系数 `fitScale < 1` 对所有对象坐标、线宽、`size`/`maxWidth`/`radius`/`w`/`h` 进行统一烘焙缩小，**保证绝对不裁边、也绝不压扁变形**；
   - 逻辑画布尺寸取 `canvasW = Math.max(minWidth, Math.ceil(scaledContentW + 2 * pad))`、`canvasH = Math.max(minHeight, Math.ceil(scaledContentH + 2 * pad))`，内容居中摆放；
   - 返回 `{ items: normalizedItems, canvasSize: { width: canvasW, height: canvasH }, zoom, bgColor }`：
     - **窗口标注预览/导出模式**：`pad: 28, minWidth: 240, minHeight: 150, maxWidth: 1600, maxHeight: 1200`（小标注不被大片空白淹没，缩略图清晰饱满）；
     - **窗口标注转独立白板模式**：`pad: 36, minWidth: 560, minHeight: 400, maxWidth: 2400, maxHeight: 1800`，并结合当前显示器 `workArea` 与 `boardGeom.MIN_ZOOM` 计算初始 `zoom`（不超过 `1`，使初始窗口完整落在工作区 85% 以内）；
     - **`bgColor` 自动对比度判定**：仅从具备颜色属性的矢量与便签对象（排除 `stamp`/`loupe`）计算亮度；当 `coloredItems.length > 0` 且全部对象颜色亮度 `> 0.85` 时返回 `'#1f2024'`（深炭底防纯白笔迹隐身），否则返回 `'#ffffff'`。

### 4.4 `pinManager` 几何与生命周期改造契约

1. **`createBoard(opts)` 改造**：
   - 独立保留 `canvasSize = opts.canvasSize ? { ...opts.canvasSize } : { ...boardGeom.DEFAULT_CANVAS }`（不再用 `bounds` 反写 `canvasSize`）；
   - `zoom = boardGeom.clampZoom(Number.isFinite(opts.zoom) ? opts.zoom : 1, canvasSize.width, canvasSize.height)`；
   - `winSize = boardGeom.windowSizeFromCanvas(canvasSize.width, canvasSize.height, zoom)`；
   - 若未显式传 `opts.bounds`：基于光标所在 `workArea` 与 `existingBounds` 偏移错开，用 `boardGeom.positionBoundsInWorkArea(rawBounds, workArea)` 定位（不再调用会单边截断压扁的 `clampBoundsToWorkArea`）；
   - `openBoard(id, opts)` 恢复白板时同理改用 `boardGeom.positionBoundsInWorkArea` 保护等比不压扁，且当 `!opts.inactive && isGlobalHidden()` 时先调用 `onResumeVisibility()`；对已打开的窗口解除穿透时同步 `canvasStore.saveBoardMeta(id, { clickThrough: false })` 并调用 `existing.win.moveTop()`。
2. **防竞态生命周期方法**：
   - `boardState` 新增 `deleted: false`；
   - `destroyBoardWithoutArchive(id)` 严格按序执行：
     `b.deleted = true; b.archiving = true; b.flushedForClose = true; clearBoardTimers(b); boards.delete(id); if (b.win && !b.win.isDestroyed()) b.win.destroy(); emitStateChanged();`
   - `closeOrArchiveBoard(id)` 与 `handleBeforeQuit` 在 `await flushBoard(...)` 返回后写盘前均校验 `if (b.deleted) return;`；
   - `handleBeforeQuit` 跳过 `b.archiving || b.deleted` 的画布；
   - `archiveAllBoards()`：若 `quitPhase !== 'idle'` 直接返回 `{ archived: 0, discarded: 0 }`；否则快照所有活跃且 `!b.archiving && !b.deleted` 的画布，逐个执行 `closeOrArchiveBoard` 并统计实际归档数与丢弃空板数；
   - `updateBoardTitle(id, title)`：同步活跃白板/贴图内存 `b.title`；
   - `getActiveBoardCount()`：返回 `boards` 中未销毁、未删除的活跃窗口数量。

### 4.5 自动淘汰规则（仅限已归档独立画布）

`historyQuery.selectExpiredArchivedIds(canvases, retention, { now = Date.now(), activeIds = new Set() } = {})`：
1. 若 `!retention.enabled` 或（`maxDays <= 0 && maxCount <= 0`），返回 `[]`；
2. 仅筛取安全候选集：`rec && (rec.kind === 'board' || rec.kind === 'image') && rec.status === 'archived' && !activeIds.has(rec.id)`（永不触碰活跃 `pinned` 画布与 `window` 窗口标注）；
3. **阶段一（按天数）**：若 `maxDays > 0`，取 `ts = rec.updatedAt || rec.createdAt`；**仅当 `Number.isFinite(ts) && ts > 0` 且 `now - ts > maxDays * 86400000`** 时加入待删集合；
4. **阶段二（按条数上限）**：剩余候选按 `updatedAt` 降序 → `createdAt` 降序 → `id` 降序排序（缺时间戳的记录自然排在最末）；若 `maxCount > 0` 且剩余数量 `> maxCount`，将索引 `>= maxCount` 的记录加入待删集合；
5. 返回去重后的待删 `id[]`。

**触发时机**：
- 非测试启动后 `2000ms` 执行**单次串联维护任务**：先执行自动淘汰，再紧接执行 `pruneOrphanItemAssets(extraRefs, { minAgeMs: 0 })`（合并替换原 `main.js:1049` 单独的 1500ms 定时器，避免启动扫盘两次）；
- 单个画布归档或「一键收起全部桌面画布」完成后防抖 `500ms` 调度一次自动淘汰 + 宽限期回收（`minAgeMs: 15000`）；
- 用户在历史库「自动清理设置」浮层修改规则时，前端调用 `WAHistoryQuery.selectExpiredArchivedIds(...)` 实时预览「保存后将立即清理 N 条已归档画布」；点击「保存并应用」后执行清理并弹 Toast 反馈结果。

---

## 5. 共享离屏矢量渲染与无弹窗高清导出

### 5.1 新增 `overlay/vector-render.js`（IIFE 挂载 `window.WAVectorRender`）

- 与 `overlay.js` 共用 `window.WADrawGeom`，避免公式漂移；
- 导出 `DEFAULT_COLORS`（与 `overlay.js` 7 色字典完全一致：`neutral`/`red`/`amber`/`green`/`blue`/`purple`/`white`）与 `buildLayersFromItems(items, colors, dpr)`；
- 离线生成 `<g>` `hlLayer` 与 `inkLayer`，100% 还原 `pen`（含 `sharp`/`sharpMiter`）、`hl`（直带/自由）、`line`、`arrow`（`clean` 实心三角 + `sketch` 手绘）、`rect`（`clean` `.rect-clean` + `sketch`）、`ellipse`、`ruler`（含反向 `scale` 保持字号一致）、`step`（含对比外环与居中数字）；
- **精确还原 `item.scale`**：使用纯逻辑包围盒（不依赖 DOM `getBBox()`）求得元素中心 `(cx, cy)`，对 `scale !== 1` 的矢量节点设置 `transform="translate(cx cy) scale(s) translate(-cx -cy)"`。

### 5.2 扩展 `overlay/export-canvas.js`

- `renderBoardPng` 新增可选参数 `bgColor = '#ffffff'`：
  - 第 1 层底色使用 `bgColor`（图片贴图仍铺底图）；
  - 第 3 层荧光笔混合模式：当 `!baseImg && colorLuminance(bgColor) < 0.3` 时使用 `source-over`（避免在 `#1f2024` 深炭底上 `multiply` 变黑隐身），其余场景维持 `multiply`。
- 新增 `renderItemsPng({ surfaceKind, bgImage, bgColor, imageSize, canvasSize, items, stampAssets, colors, scale, maxEdge })`：
  - 内部调用 `window.WAVectorRender.buildLayersFromItems(items, colors || window.WAVectorRender.DEFAULT_COLORS, window.devicePixelRatio || 1)` 生成 `hlLayer` / `inkLayer`，委托 `renderBoardPng` 输出高清 PNG `dataURL`；
  - 零耦合 `overlay.js` 与 `history-query.js`。

### 5.3 历史库导出快捷通道与按需补缩略图

1. **无涂鸦图片贴图直出优化**：
   - 当用户对 `kind === 'image'` 且 `itemCount === 0` 的纯底图贴图点击「复制图片」或「保存 PNG」时，主进程收到 `history:export-direct` 直接读取 `assets/<id>.png` 原图写剪贴板/存盘，零解码编码耗时、100% 无损；
   - 其余所有情况（有涂鸦贴图、白板、窗口标注）走历史库页内 `WAExportCanvas.renderItemsPng` 零弹窗高清合成后发 `history:export-result` 给主进程落地。
2. **文件命名与通知防 GC**：
   - 主进程保存目录复用 `shotsDir()`，文件名前缀：`WB_`（白板）/ `PIN_`（贴图）/ `WIN_`（窗口标注）+ `YYYYMMDD_HHmmss.png`，同秒文件已存在时自动追加 `_1`、`_2` 防覆写；
   - 系统通知统一复用 `main.js` 的 `showShotNotice`（受 `shotNotifications` Set 强引用保护，点击直达文件夹不因 GC 失效）。
3. **按需缩略图补渲染队列**：
   - 仅对 `thumbUrl === null && !assetMissing` 的卡片排入串行队列（并发 = 1，单次会话优先补渲染视口附近最多 20 条，滚动自动补齐）；
   - 向主进程请求 `history:load-render-data` → 调用 `renderItemsPng({ ..., maxEdge: 480 })` → 更新对应卡片 `<img>` 并发送 `history:save-thumb`（主进程 `touchUpdatedAt: false` 静默落盘，绝不广播 `history:changed`）。

---

## 6. 界面设计与系统入口整合

### 6.1 独立历史库窗口（`history/history.html`）

- 常规独立 `BrowserWindow`（`920 × 640`，最小 `680 × 460`，居中于鼠标所在显示器工作区，单实例聚焦/还原最小化）；
- 浅色默认 `#f5f6fa` + 白色卡片，深色跟随 `@media (prefers-color-scheme: dark)` 切换 `#1c1c20` + `#27272d`；
- **顶栏**：
  - 搜索框（`Ctrl+F` 快捷聚焦、`150ms` 防抖、清除按钮）；
  - 类型胶囊（`全部` / `白板` / `贴图` / `窗口标注`，带实时计数）+ 状态切换（`全部状态` / `活跃中` / `已归档`）；
  - 操作按钮：「收起桌面 (N)」（`N=0` 置灰）+「自动清理」规则配置气泡（开关 + 保留天数 + 条数上限 + 实时预计清理提示 + 「保存并应用」+ 危险区「清空全部已归档」）。
- **缩略图卡片网格**（`repeat(auto-fill, minmax(228px, 1fr))`）：
  - 16:10 预览画框（浅灰棋盘/柔和底、`object-fit: contain`）、左上类型角标、右上状态指示点（`桌面中` 绿 / `原窗在线` 蓝）、缺失原图警告态；
  - 悬停半透明操作栏：主操作（钉回桌面 / 切到窗口 / 定位原窗口 / 转为白板）+ 快捷图标（复制 PNG、保存 PNG、重命名、窗口标注在线时的「转为白板」、红色彻底删除）；
  - 双击卡片直接执行主操作（钉回白板/贴图时传 `{ inactive: false, resetClickThrough: true }` 并使新窗口置前，不强制最小化历史库方便连续操作）；
  - 底部单行标题（原地 `<input>` 重命名：回车/失焦保存、`Esc` 取消）+ 相对时间与元素数/尺寸 + 单行便签摘要（搜索词高亮）；
  - **编辑防打断**：正在原地重命名 `<input>` 时收到 `history:changed` 暂缓全量重绘（置 `pendingRefresh = true`），提交或取消后再刷新并保持原 `scrollTop`。
- **非阻塞交互**：单条删除与「清空全部已归档」统一走页内轻量确认浮层（`Esc` 取消，严禁 `window.confirm`/`window.prompt`），底部居中 Toast 提示操作结果。

### 6.2 托盘菜单与快捷键整合

- **`src/hotkeys.js`**：激活 `history`（`Control+Alt+L`，回退 `Control+Shift+Alt+L`）；按热键唤起历史库前若 `snipManager.isActive()` 先 `snipManager.cancel()`；
- **`main.js`**：
  - `trayKeys`、`syncHotkeyBindings`、`createTray`、启动通知与日志、`trayMenuState()` 同步纳入 `historyKey` 与 `activeBoardCount`；
  - `isOwnUtilityWindow(hwnd)` 纳入 `historyManager.isOwnWindow(hwnd)` 防止对历史库窗口自身套标注浮层；
  - 在 `pinManager.onStateChanged`、`annotations-changed`、`board-thumb`、`overlays` 生命周期与 `checkTitle` 接入 `historyManager.notifyChanged(...)`（250ms 防抖推送）；
  - `module.exports` 新增导出 `historyManager`。
- **`tray-menu/menu.html` & `buildTrayMenu()` & `tray-menu-window.js`**：
  - 主动作区新增「历史画布库」行（显示 `historyKey || '—'`，点击 `tray-action: 'open-history'`）；
  - 操作区紧随「解除所有画布穿透 (N)」之后新增条件行「收起全部桌面画布 (N)」（`activeBoardCount > 0` 时显示，点击 `tray-action: 'archive-all-boards'`）；
  - `createWarmMenuSurface.open` 调用 `setBounds` 前执行 `if (typeof win.setMinimumSize === 'function') win.setMinimumSize(1, 1);`，彻底杜绝动态行收起后 Windows 锁死高度残留透明底边。

---

## 7. IPC 通道契约（全部使用 `ipcMain.on`）

严格遵循主进程 `ipcMain.on` 规范，禁止 `ipcMain.handle`：

| 方向 | 通道名 | 载荷 | 说明 |
| --- | --- | --- | --- |
| R → M | `history:get-state` | `{ requestId? }` | 同步老窗口存档并拉取最新列表、活跃桌面数、清理规则与快捷键提示 |
| M → R | `history:state` | `{ requestId?, items, activeBoardCount, retention, hotkeys }` | 返回最新状态快照 |
| M → R | `history:changed` | `{ reason }` | 主进程防抖（250ms）推送变更刷新信号（缩略图补写不触发） |
| R → M | `history:open` | `{ requestId, id }` | 白板/贴图：钉回或聚焦；窗口标注：轮询唤醒原窗口并进入标注 |
| R → M | `history:window-to-board` | `{ requestId, id }` | 将窗口标注归一化并转为独立悬浮白板打开（保留原窗口标注） |
| R → M | `history:rename` | `{ requestId, id, title }` | 重命名画布标题（同步活跃内存 `b.title`，不改 `updatedAt`） |
| R → M | `history:delete` | `{ requestId, id }` | 彻底删除（先无归档销毁活跃白板或移出并销毁活跃 overlay，删盘 + 宽限期贴片 GC） |
| R → M | `history:clear-archived` | `{ requestId }` | 批量彻底删除全部已归档白板/贴图 + 宽限期贴片 GC |
| R → M | `history:archive-all-desktop` | `{ requestId }` | 一键静默归档全部桌面活跃白板/贴图并释放内存 |
| R → M | `history:set-retention` | `{ requestId, retention, applyNow }` | 保存自动淘汰规则，可选立即执行并返回实际清理数 |
| R → M | `history:load-render-data` | `{ requestId, id }` | 读取指定画布完整渲染载荷（`window` 已在主进程完成紧凑归一化与 `bgColor` 判定） |
| M → R | `history:render-data` | `{ requestId, ok, data?, error? }` | 回传离线合成所需数据 |
| R → M | `history:save-thumb` | `{ id, dataURL }` | 渲染层回传 480px 补生成缩略图（`touchUpdatedAt: false`，不广播变更） |
| R → M | `history:export-direct` | `{ requestId, id, mode }` | 无涂鸦纯图片贴图直出原图剪贴板/保存 PNG 快捷通道 |
| R → M | `history:export-result` | `{ requestId, id, kind, mode, dataURL }` | 渲染层回传离屏高清 PNG，主进程写剪贴板/不撞名落盘并复用 `showShotNotice` |
| M → R | `history:action-result` | `{ requestId, ok, action, message?, error?, data? }` | 统一回传写操作/导出结果 |

---

## 8. 健壮性、兼容性与红线防护

1. **`vm` 沙箱与最小 stub 零破坏**（`unit-shot-notifications.cjs`、`e2e-visibility.cjs`）：
   - `createHistoryManager` 构造阶段不触碰 `BrowserWindow`/`win32`/`store`/`settings.set`/`process.pid`；
   - 所有对 `store.loadAll`/`win32.enumTopWindows`/`win32.restoreAndFocusWindow` 的访问均先判 `typeof ... === 'function'`。
2. **异步删除/归档/退出竞态彻底隔离**：
   - `b.deleted` 标记阻断在途 `flushBoard` 与 `handleBeforeQuit` 回写；`boards.delete(id)` / `overlays.delete(k)` 先于 `win.destroy()` 阻断在途防抖 IPC 复活。
3. **测试数据隔离（`WA_TEST=1`）**：
   - 启动自动淘汰串联定时任务仅在 `!process.env.WA_TEST` 下执行；
   - `e2e-history.js` 显式设置 `WA_CANVAS_DIR`、`WA_ANNOTATIONS_FILE`、`WA_SETTINGS_FILE` 指向 `os.tmpdir()` 临时目录，不留脏数据。
4. **文档同步清单**：
   - 合入 `dev` 前同步更新 [docs/ROADMAP.md](../../ROADMAP.md)（标记子项目 C 完成并附交付摘要与规格链接）以及 [AGENTS.md](../../../AGENTS.md) §5（加入 `e2e-history.js` 到 E2E 基线）。

---

## 9. 测试与验证计划

### 9.1 纯 Node 单元测试
1. **`test/unit-history-query.js`（新增）**：
   - 多关键字搜索（标题、便签文字、软件名、窗口标题）、类型筛选、统一口径活跃/已归档筛选、稳定排序；
   - `storeKey` 解析、未读计数剥离与多实例优先级匹配（已挂 overlay > 非最小化 > 最小化；不同标题不误匹配）；
   - 全图元包围盒（含 `ruler` 窄框左扩、`arrow` XL 箭尖、`step` 外环、`sketch` 抖动、旋转缩放 `note`）、紧凑预览 vs 转白板归一化、超大尺寸等比烘焙防裁边、深炭底自动判定（排除 `stamp` 且空集不误触发）；
   - 自动淘汰规则校验、安全保护（`pinned` / `activeIds` / `window` / 缺时间戳不按天误杀）、天数+条数联合淘汰。
2. **`test/unit-canvas-store.js`（扩展）**：
   - `saveThumb` 默认不改 `updatedAt` 且写入 `thumbUpdatedAt`；
   - `renameCanvas` 持久化 `titleCustomized`、空串按 `createdAt` 恢复默认、不改 `updatedAt`，以及 `saveBoard`/`saveImagePin` 保护已自定义标题；
   - `syncWindowMeta` 升级平滑补写 `contentHash` 不刷 `updatedAt`、内容变更删旧缩略图、清空改调 `deleteCanvas`；
   - `pruneOrphanItemAssets` `minAgeMs` 宽限保护。
3. **`test/unit-hotkeys.js`（更新）**：
   - 适配 `history`（`Control+Alt+L`）正式激活（冷启动注册 7 个活跃热键，更新计数断言与失效的预留槽位让位用例为活跃冲突回归）。
4. **`test/unit-tray-menu-window.js`（扩展）**：
   - 验证 `createWarmMenuSurface.open` 在 `setBounds` 前调用 `setMinimumSize(1, 1)`，同时保持无该方法 mock 的兼容。
5. **`test/unit-history-manager.js`（新增，纯 Node 注入 mock 依赖）**：
   - `annotations.json` 老存档导入（保留 `mtimeMs` 时间戳）与死索引清理；
   - 彻底删除活跃白板时先阻断在途 `flushBoard` 不回写；彻底删除活跃窗口标注同步移出 `overlays` 并清 `store`；
   - 一键收起全部桌面画布（统计归档数与丢弃空板数，`quitPhase !== 'idle'` 守卫）；
   - 自动淘汰执行 + `minAgeMs` 宽限孤立贴片回收；
   - 窗口标注唤醒短轮询（成功唤醒与关闭/权限拒绝回退提示）。
6. **全量既有 `test/unit-*` 回归**（含 `node --expose-gc test/unit-shot-notifications.cjs`）。

### 9.2 Electron E2E 测试
1. **`test/e2e-history.js`（新增，完全隔离 `WA_CANVAS_DIR` / `WA_ANNOTATIONS_FILE` / `WA_SETTINGS_FILE`）**：
   - 预置已归档白板（含 `pen`/`rect`/`arrow`/`step`/`note`/`stamp` 及缩放元素）、图片贴图（含纯底图与带涂鸦两种）、老窗口标注（仅存 `annotations.json` 无缩略图）、纯白笔迹窗口标注与活跃桌面画布；
   - 打开真实 `history/history.html` 验证：
     - 老窗口标注自动同步并离屏补生成缩略图回存 `thumbs/<id>.png`，且**不篡改原 `updatedAt` 排序**；
     - 纯白笔迹窗口标注自动切深炭底生成可读预览；
     - 搜索、类型胶囊、状态筛选准确生效；
     - 原地重命名并持久化，且活跃白板再次保存不覆盖新标题；
     - 零弹窗离屏复制高清图 / 不撞名保存 PNG（覆盖归档白板、无涂鸦直出贴图、带涂鸦贴图、窗口标注）；
     - 窗口标注「转为独立白板」成功创建完整不裁边、不压扁的新白板窗口且保留原窗口标注；
     - 双击已归档白板重新钉回桌面并置前聚焦（含全局隐藏态自动恢复验证）；
     - 「一键收起全部桌面画布」归档并销毁全部活跃窗口，托盘计数归零；
     - 自动清理规则实时预览与保存生效（精准清除过期/超限已归档，保护 `pinned` 与 `window`）；
     - 页内非阻塞二次确认删除单条，同步清理分片、缩略图与孤立贴片。
2. **全量既有核心 Electron E2E 回归**（`$env:E2E_OUT = $env:TEMP`）：
   - `e2e-drawing-engine.js`、`e2e-snip-pin.js`、`e2e-board.js`、`e2e-hotkeys-ui.js`、`e2e-menu.js`、`e2e-responsive-toolbar.js`、`e2e-shot-ui.js`、`e2e-keywheel.js`、`e2e-eraser.js`、`e2e-toolbaranim.js`、`e2e-tabswitch.js`、`e2e-visibility.cjs`。
