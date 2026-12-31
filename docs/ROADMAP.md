# 桌面画布演进路线图（Window Annotator + Snipaste + 悬浮白板）

本文档记录将 Window Annotator 扩展为「统一桌面标注、贴图与白板工具」的整体规划与 4 个独立子项目拆分，便于分阶段演进、长期追踪与回溯。

## 总体定位

基于 Window Annotator 现有能力（窗口跟随标注、UIA 多区滚动跟随、SVG+DOM 矢量绘图、截图、取色、放大镜），将产品扩展为三种共享同一套绘图引擎的桌面画布形态：

| 画布形态 | 背景 | 空间定位 | 典型用途 |
| --- | --- | --- | --- |
| **窗口标注**（已有） | 透明 | 附着目标窗口并跟随移动/滚动 | 阅读文档/网页/代码时随手画重点 |
| **悬浮白板**（子项目 A） | 纯白 `#ffffff` | 桌面独立悬浮置顶，不附着窗口 | 随时调出草稿板画图、记思路、演示 |
| **截图/剪贴板贴图**（子项目 B） | 截图或剪贴板图片 | 桌面独立悬浮置顶，不附着窗口 | Snipaste 风格置顶参考图 + 随时涂鸦批注 |

核心原则：
1. **一套绘图引擎**：窗口标注、白板、贴图共享同一套矢量对象模型与工具栏，后续增强涂鸦工具全模式受益。
2. **职责边界清晰**：窗口标注专注附着与滚动跟随；白板与贴图仿照 Snipaste 走独立桌面悬浮窗口，不做跨窗口混绑。
3. **无感存档、历史可找**：所有有内容的涂鸦画布均自动静默落盘并维护缩略图索引，随时可以回溯、搜回、继续二次编辑或导出高清图片。

---

## 四个子项目拆分与交付顺序

### 子项目 A：新存储底座 + 纯白独立悬浮白板 + 可配置快捷键（已完成，已合入 `dev`）

- **目标**：建立面向全模式的分片存储底座，实现随时一键唤出的纯白悬浮白板，以及可视化全局快捷键配置。
- **核心交付**：
  1. **分片存储底座**（`src/canvas-store.js`）：`data/canvases/index.json` 统一元数据索引 + `items/<id>.json` 单画布矢量存档 + `thumbs/<id>.png` 自动预览缩略图；兼容原有 `data/annotations.json` 窗口标注存储。
  2. **独立悬浮白板**（`src/pin-manager.js`、`src/board-geom.js`、`overlay/board-shell.js`）：
     - 快捷键直接弹出默认尺寸（`560 × 400`）纯白画布，自动进入涂鸦态；
     - 双态联动：涂鸦态可画图/打字/拉边扩纸，`Esc` 退回安静查看态；查看态支持左键拖动、四边/四角拉伸扩大画纸（涂鸦 1:1 不变形）、滚轮等比平滑缩放（默认锚定左上角防 Windows DWM 跳动，缩小逼近光标时温柔跟进）、`Alt+滚轮` 调透明度、双击重新进入涂鸦态；
     - 右键菜单：涂鸦、复制高清图片、保存 PNG、置顶开关、鼠标穿透开关、重置 100% 缩放、关闭并归档；
     - 离屏高清合成导出（`overlay/export-canvas.js`）：导出不受缩放与出屏影响，复制剪贴板 + 保存 PNG；
     - 无感保存与生命周期：有内容即自动落盘更新缩略图；关闭空画板自动丢弃不留垃圾；关闭有内容画板静默归档进历史库；退出程序时未关的桌面画板下次启动自动恢复原位（安静查看态）。
  3. **可配置全局快捷键**（`src/hotkeys.js`、`settings/hotkeys.html`）：
     - 默认使用 `Ctrl+Alt+xxx` 组合键（避免占用 `F1~F4`），支持托盘打开可视化配置页修改、冲突检测与热重载，并预留子项目 B/C 快捷键槽位。
- **详细设计文档**：[2026-12-23-subproject-a-whiteboard-design.md](superpowers/specs/2026-12-23-subproject-a-whiteboard-design.md)

---

### 子项目 B：Snipaste 风格全屏框选截图与剪贴板贴图（已完成，已合入 `dev`）

- **目标**：补齐桌面级区域截图与剪贴板贴图能力，直接复用子项目 A 的独立悬浮画布与矢量涂鸦引擎。
- **核心交付**：
  1. **多屏即时定格选区器**（`src/win32.js`、`src/snip-geom.js`、`src/snip-manager.js`、`snip/*`）：按 `screen.getAllDisplays()` 逐屏创建无边框定格选区窗规避 Windows 异构 DPI 偏移，支持 Win32 Z 序顶层窗口智能吸附（含主/副屏任务栏与桌面白板/贴图）、自由拉框与 8 向手柄/方向键微调、11×11 物理像素放大镜与 RGB/HEX 取色复制（`Shift` 切格式、`C` 复制）、多屏焦点切换与双向锁定协同。
  2. **截图后操作栏**：框选完成一键「贴图到桌面（`Enter`/双击）」「复制到剪贴板（`Ctrl+C`）」「保存 PNG（`Ctrl+S`）」或「取消（`Esc`/右键退回）」，主进程直接基于原始物理抓图无损裁剪。
  3. **独立图片贴图与剪贴板贴图**（扩展 `src/canvas-store.js`、`src/board-geom.js`、`src/pin-manager.js`、`overlay/*`）：
     - 剪贴板含图片直接生成独立图片贴图（超大图自动适配工作区 80% 初始缩放并保留 100% 原图资产至 `data/canvases/assets/<id>.png`）；含纯文本自动生成带 `maxWidth` 自适应纯白便签卡片；为空轻通知提示；
     - 图片贴图弹出默认进入查看态（主动聚焦可立即 `Ctrl+W` 关闭），左键拖移、滚轮与 8 向拉边均支持等比缩放（`0.2×~4.0×`、极小图标与极端长图比例保护、`ResizeObserver` 同帧贴合防闪烁）、`Alt+滚轮` 调透明度、右键穿透/置顶/还原 100%/导出/归档；
     - 双击进入涂鸦态使用全套矢量工具批注（清空仅清涂鸦保留底图），离屏导出按原图高分辨率无损合成底图 + 矢量标注；
     - 无感保存：无论是否涂鸦，关闭均静默归档进历史库，退出软件时未关闭的贴图与白板下次启动自动原位恢复。
  4. **快捷键与托盘入口**：正式激活 `src/hotkeys.js` 预留的 `regionShot`（`Ctrl+Alt+S`）与 `pastePin`（`Ctrl+Alt+V`），并在托盘菜单新增「区域截图」「剪贴板贴图」入口（托盘触发截图延迟 100ms 避让 DWM 菜单淡出）。
- **详细设计文档**：[2026-12-24-subproject-b-snip-pin-design.md](superpowers/specs/2026-12-24-subproject-b-snip-pin-design.md)

---

### 子项目 C：历史画布库（已完成，已合入 `dev`）

- **目标**：把子项目 A/B/D 无感保存下来的全部白板、贴图与窗口标注可视化呈现，实现「随时找回任意历史画布」。
- **核心交付**：
  1. **独立常规历史画布库窗口**（`src/history-query.js`、`src/history-manager.js`、`history/*`）：正式激活最后一个预留全局快捷键 `history`（`Ctrl+Alt+L`，托盘同步入口），以浅/深色跟随系统的缩略图卡片网格统一展示白板、图片贴图与窗口标注，自动双向同步 `data/annotations.json` 历史老存档（沿用文件时间，补缩略图绝不篡改 `updatedAt` 排序）。
  2. **实时筛选、多词检索与原地重命名**：支持按类型（全部 / 白板 / 贴图 / 窗口标注）、按统一口径状态（活跃中 / 已归档）与多关键字跨字段实时搜索（标题 / 便签摘要 / 关联软件名 / 窗口标题，安全 `<mark>` 高亮），支持原地重命名并保护活跃画布二次保存不被旧标题覆盖。
  3. **无缝还原与无弹窗离屏高清导出**（`overlay/vector-render.js`、`overlay/export-canvas.js`、`src/win32.js`）：
     - 白板/贴图双击或点击一键原位钉回桌面（全局隐藏态自动恢复可见）；
     - 窗口标注支持在线探测（含最小化窗口，多实例按已挂浮层 > 非最小化 > 最小化精准匹配），在线一键短轮询唤醒原窗口进入标注，离线或需独立加工时一键「转为独立白板」（自动等比烘焙防裁边、保留原窗口标注）；纯白笔迹窗口标注自动切换深炭底保障预览可读；
     - 全部类型均可在历史库内**零弹窗离屏高清合成**复制剪贴板或去重不撞名保存 PNG（无涂鸦纯图片贴图走原图直出零损耗）。
  4. **内存治理与可配置自动淘汰**：托盘菜单与历史库顶栏双入口提供「一键收起全部桌面画布（N）」静默归档并释放渲染进程内存；支持可配置自动清理规则（默认保留 30 天 / 最多 200 条，实时预览预计清理数，严格仅清已归档画布、永不触碰桌面活跃画布与窗口标注）与页内非阻塞确认删除，并带宽限期安全回收孤立贴片资产 `assets/item_*.png`。
- **详细设计文档**：[2026-12-28-subproject-c-history-design.md](superpowers/specs/2026-12-28-subproject-c-history-design.md)

---

### 发布工程：Windows `.exe` 打包与自动发布（v2.0.0，已完成）

- **目标**：提供开箱即用的 Windows 安装包与免安装绿色便携版 `.exe`，支持本地一键打包与 GitHub Tag 自动 Release。
- **核心交付**：
  1. **打包态运行时适配**（`src/app-paths.js`、`src/store.js`、`src/settings.js`、`src/scroll-uia.js`、`main.js`）：开发态保持仓库 `data/` 零变动；安装版写入 `%APPDATA%\window-annotator\data` 升级不丢历史；绿色便携版优先写入 `.exe` 同目录 `data/`（不可写自动回退 `%APPDATA%`）；`scroll-reader.ps1` 与 `koffi` 自动解包至 `app.asar.unpacked`；打包态开机自启正确识别安装版与 `PORTABLE_EXECUTABLE_FILE`。
  2. **双形态构建与多尺寸图标**（`scripts/build-icon.js`、`assets/icon.ico`、`package.json`）：合成 `16~256px` 标准七帧 `.ico`，配置 `electron-builder` 输出 `Window-Annotator-Setup-2.0.0.exe`（NSIS 中文安装向导）与 `Window-Annotator-2.0.0-portable.exe`（免安装单文件），并切换检查更新源至 `SuikaXhq/window-annotator`。
  3. **自动发布工作流**（`.github/workflows/release.yml`）：推送 `v*` 标签或手动触发即在 Windows Runner 执行全量单测、构建 `.exe` 并附带 `SHA256SUMS.txt` 发布至 GitHub Release。
- **详细设计文档**：[2026-12-28-windows-exe-packaging-design.md](superpowers/specs/2026-12-28-windows-exe-packaging-design.md)

---

### 子项目 D：绘图引擎增强（已完成，已合入 `dev`）

- **目标**：升级共享矢量绘图内核，补齐对标 Snipaste 的精细对象编辑、双模式橡皮擦与多样化标注图形（窗口标注 / 悬浮白板 / 图片贴图全模式同步获得）。
- **核心交付**：
  1. **三层解耦内核与对象选择编辑**（`src/draw-geom.js`、`overlay/selection-layer.js`）：
     - 新增选择工具（`V`）与顶层选框控制层，支持空心框/扁椭圆仅命中轮廓不挡内部元素、拖拽平移、端点/4角/8向控制点缩放（按 `Shift` 吸附 45° 或锁正方形/正圆，带 `scale` 对象自动烘焙坐标防跳动）、方向键 `1px`/`10px` 微调、选中后原地改色/改粗细/切风格/改序号，以及**选中元素右上角外侧「圆圈红叉」一键删除**。
  2. **双模式橡皮擦（对象擦除 ↔ 精确局部擦除）**：
     - 可在按需副栏或右键橡皮图标一键切换并记住偏好；对象模式按几何轮廓整笔移除；精确模式支持对自由画笔（`pen`）、直线（`line`）、直带荧光笔（`hl`）、矩形（`rect`，保留直角与闭合无缝拼接）、椭圆（`ellipse`，光滑圆弧）与箭头（`arrow`，擦尾缩杆/擦中分杆+箭/擦尖剩杆）全线框几何精确局部截断（同步烘焙放大线宽），双模式均保护底层粘贴图片贴片与空心图形内部，连续拖擦打包为单步原子撤销事务。
  3. **双风格图形、全工具主栏与按需上下文副栏**：
     - 全部工具收归主条：主条整合 `select`、**线条合并按钮**（箭头默认，鼠标悬停切换箭头/直线）、**形状合并按钮**（方框默认，鼠标悬停切换方框/椭圆）、`step` 序号气泡、`redo` 与**带防误触二次确认气泡的清空画布按钮**，四档响应式断点（`720/520/340`）全宽零溢出并保留 `1~8` 原数字键顺序；
     - 颜色色板与吸管迁入按需副栏：仅当前工具或选中对象需要粗细/大小/颜色/风格/橡皮模式/序号微调时浮出（切至 `loupe`、`select` 空选或选中 `stamp` 时自动收起，窄窗折行自动去除每行行首多余分隔竖线）；新装默认规整标准几何风（`clean`），一键切手绘风（`sketch`）并持久化广播，老存档无 `style` 字段自动回退手绘保持原貌。
  4. **完整 Undo/Redo、画布内 `Ctrl+V` 贴片与 5 层高保真导出**（`src/draw-history.js`、`src/canvas-store.js`、`overlay/export-canvas.js`）：
     - 补齐 Redo（`Ctrl+Y` / `Ctrl+Shift+Z`）与清空本画布一键救回；涂鸦态 `Ctrl+V` 粘贴图片以 `data/canvases/assets/item_*.png` 独立分片落盘并置于 `#stamps` 底层（支持直接在贴片上涂鸦标注），启动恢复后安全回收孤立贴片；离屏导出按 5 层视觉顺序高清合成，升级双风格便签字体、对比描边、高品质抗锯齿与超大尺寸安全钳制。
- **详细设计文档**：[2026-12-24-subproject-d-drawing-engine-design.md](superpowers/specs/2026-12-24-subproject-d-drawing-engine-design.md)

---

### 体验与稳定性优化：界面主题切换、截图栏改版与 Win32 GDI 抓屏（已完成）

- **目标**：提供类似 Snipaste 的清爽浅白简洁主题并支持随时切回液态玻璃、精简截图选区操作栏、彻底解决 Windows DXGI 抓屏超时报错。
- **核心交付**：
  1. **全局界面主题切换**（`settings.uiTheme`，默认 `simple` 简洁风，支持托盘一键热切换 `glass` 液态玻璃）：同步覆盖窗口标注/白板/贴图主副工具栏与浮层、截图选区操作栏与托盘自绘菜单，简洁风去除毛玻璃模糊与果冻横向过冲动效，改用 120ms 轻淡入并保留 `overlay.html` 缺省玻璃态确保既有动画回归零破坏。
  2. **截图选区操作栏改版**（`snip/snip.{html,css,js}`）：按钮调整为 `[贴图图标] [保存图标] | [× 取消] [复制（最右绿色主按钮）]`，贴图与保存仅留图标不加文字标签。
  3. **Win32 GDI 双引擎抓屏**（`src/win32.js`、`src/screen-capture.js`、`src/snip-manager.js`、`main.js`）：基于 `koffi` 实现原生 Win32 GDI `BitBlt(SRCCOPY | CAPTUREBLT)` + `GetDIBits` top-down BGRA 抓屏（自动 Alpha 归一化与严格句柄释放），Windows 正式运行态优先走 GDI 规避 Chromium DXGI `Duplication failed`，失败自动回退 `desktopCapturer`。
- **详细设计文档**：[2026-12-31-ui-theme-snip-bar-gdi-capture-design.md](superpowers/specs/2026-12-31-ui-theme-snip-bar-gdi-capture-design.md)

---

### 交互细节优化：托盘双击开历史库与画布右键菜单分组（已完成）

- **核心交付**：
  1. **托盘双击直开历史画布库**（`src/tray-menu-window.js`、`main.js`）：新增 `createTrayClickHandler` 协调托盘单击（240ms 防抖弹菜单）、双击（取消挂起菜单并直接打开历史画布库，抑制尾随 `click`）与右键（立即弹菜单），同步更新托盘 Tooltip 提示。
  2. **画布右键菜单分组与快捷键**（`src/pin-manager.js`、`overlay/board-shell.js`）：白板与图片贴图右键菜单将「复制图片到剪贴板（`Ctrl+C`）」与「保存图片到文件夹（`Ctrl+S`）」独立成组并标明快捷键；渲染层在查看态与涂鸦态（非文本编辑时）均支持 `Ctrl+C` / `Ctrl+S` 直接离屏高清复制与保存 PNG。

---

## 需求池（待规划）

### macOS 平台适配（计划中）

- **可行性评估**：当前约 80%+ 核心代码（共享绘图引擎 `overlay/*`、独立白板与图片贴图、截图选区交互、历史画布库、分片存储、快捷键与主题切换、双引擎抓屏 `desktopCapturer` 路径）本身已是跨平台纯 Electron + Vanilla JS。
- **需适配范围**：
  1. 抽离平台适配层（`src/platform/`），替换 Windows 专有的 `src/win32.js`（可用轻量 Swift 辅助工具调 `CGWindowListCopyWindowInfo` / `NSWorkspace`）与 `src/scroll-uia.js` + `src/scroll-reader.ps1`（可用 `AXUIElement` 读 `AXScrollBar`）。
  2. 适配 macOS 体验与系统权限：Screen Recording / Accessibility 权限引导、`app.dock.hide()`、跨全屏 Space 悬浮（`setVisibleOnAllWorkspaces`）、默认热键切至 `Command+Option+xxx`。
  3. 打包与发布：利用 GitHub Actions `macos-latest` 自动构建 `.dmg` / `.zip`。
- **推荐分阶段路线**：
  - **阶段 1（MVP）**：空窗口追踪兜底 + `desktopCapturer`，先跑通白板、区域截图、剪贴板贴图、绘图引擎与历史库并产出首版 `.dmg`；
  - **阶段 2**：引入轻量 Swift 辅助工具补齐窗口吸附、窗口跟随标注与在线窗口唤醒；
  - **阶段 3**：按需接入 `AXUIElement` 滚动跟随。
