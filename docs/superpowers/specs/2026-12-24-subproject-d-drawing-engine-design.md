# 子项目 D：共享矢量绘图引擎增强 — 设计规格文档

- **日期**：2026-12-24
- **分支**：`feat/subproject-d-drawing-engine`
- **关联路线图**：[docs/ROADMAP.md](../../ROADMAP.md)
- **前置基线**：已完成子项目 A（纯白独立悬浮白板 + 分片存储 + 快捷键）与子项目 B（多屏定格区域截图 + 独立悬浮图片贴图），均已合入 `dev`。子项目 D 升级三态共享的矢量绘图引擎，不依赖子项目 C，窗口标注 / 悬浮白板 / 图片贴图三种画布形态同步受益。

---

## 1. 目标与范围边界

### 1.1 核心目标

在保留 Window Annotator 原生 SVG + DOM 绘图内核（零第三方重依赖、完整保留 Windows UIA 多区滚动跟随与单对象滚轮缩放）的前提下，补齐对标 Snipaste 的对象级编辑能力、双风格标准几何/手绘图形、完整 Undo/Redo 命令栈、画布内粘贴局部图片及高保真离屏导出。

### 1.2 核心交付范围（In Scope）

1. **对象选择与原地编辑**
   - 新增「选择工具（`select`，快捷键 `V`）」与独立选框控制层（`overlay/selection-layer.js`）。
   - 支持精准点选命中（空心方框/椭圆仅命中边框不挡内部元素、细笔迹/直线按几何线段距离容差命中、计入多区滚动偏移与缩放）。
   - 支持拖拽主体平移、拖拽控制点调整端点与尺寸（按 `Shift` 支持 45° 吸附或等比约束）、键盘方向键微调（`1px` / `Shift` `10px`）、选中后原地改色/改粗细/切风格/调序号、`Delete`/`Backspace` 删除。
2. **双风格与新图形、线条粗细**
   - 新增「规整标准几何风（`clean`）↔ 手绘风（`sketch`）」全局风格切换并持久化记忆（新装默认 `'clean'`；旧存档未带 `style` 字段的对象一律按 `'sketch'` 回退以保持原貌）；**便签字体与倾斜角度跟随风格联动**，单个已绘制对象支持独立互转风格。
   - 新增 3 种标注图形：**直线（`line`，`L`）**、**椭圆/正圆（`ellipse`，`O`）**、**序号气泡（`step`，`N`，①②③ 自动递增）**。
   - 新增 **4 档粗细预设**（`S / M / L / XL`），分别映射至画笔/几何线宽、荧光笔带宽、便签字号、序号气泡半径。
3. **完整 Undo / Redo 与画布内 `Ctrl+V` 贴入图片**
   - 统一可逆命令事务栈（`src/draw-history.js`），补齐 **Redo（`Ctrl+Y` / `Ctrl+Shift+Z`）** 及工具栏重做按钮，支持撤销/重做新增、删除、移动、控点编辑、改色/粗细/风格、便签改字、滚轮缩放以及 **一键救回「清空本画布」**。
   - 支持涂鸦态按 `Ctrl+V` 直接向当前画布粘贴剪贴板局部图片（生成 `stamp` 贴片元素，置于涂鸦图层之下以便在贴片上继续画箭头/圈重点/标序号）或纯文本（生成文字便签）；`stamp` 图片使用 `data/canvases/assets/item_*.png` 独立分片文件持久化，JSON 仅存轻量引用，全画布形态重启/重载均可还原，并支持孤立资产安全回收。
4. **离屏导出保真度升级**
   - [overlay/export-canvas.js](../../../overlay/export-canvas.js) 完整支持全部新对象（`line`、`ellipse`、`'clean'` 实心箭尖 `arrow`、`step`、`stamp`），保证图层叠放与屏幕 100% 一致（底图 → `stamp` 贴片 → 荧光笔 multiply → 矢量笔迹与序号 → 放大镜/便签）。
   - 对齐 `'clean'`/`'sketch'` 便签双字体、异步等待字体就绪、深/浅底图文字柔和描边防糊、高品质抗锯齿与超大画布像素安全钳制。

### 1.3 YAGNI 明确排除项（Out of Scope）

以下能力明确不在子项目 D 范围内，避免工具栏膨胀与越界开发：
- 不新增马赛克 / 高斯模糊打码工具。
- 不新增矩形 / 椭圆实心或半透明填充模式（仍为纯描边轮廓）。
- 不新增多选框选（Marquee Multi-Select）、对象打组（Group）、自由旋转手柄（Rotation Handle）或图层手动 Z-order 排序。
- 不引入 Fabric.js / Konva.js / Excalidraw 等第三方绘图库。
- 不修改现有 `1~8` 数字快捷键工具映射（确保 `test/browser-itemzoom.cjs` 及老用户肌肉记忆零破坏）。

---

## 2. 总体模块架构与红线约束

### 2.1 架构分层与文件职责

为防止已达 1274 行的 [overlay/overlay.js](../../../overlay/overlay.js) 继续膨胀，并保证所有几何、命中测试与历史事务具备 100% 纯 Node 单元测试覆盖，按如下边界拆分：

| 模块文件 | 类型 | 职责 | 依赖边界 |
| --- | --- | --- | --- |
| `src/draw-geom.js`（新增） | 双端纯函数模块（Node `module.exports` + 浏览器 `window.WADrawGeom`） | 全图形路径生成（`clean`/`sketch` 双风格）、粗细与配色对比度计算、精准逻辑包围盒、几何命中测试、平移/控制点几何求解与 `scale` 烘焙、序号递增计算 | 零 Electron、零 DOM、零 Node 原生模块，纯 JS 数学 |
| `src/draw-history.js`（新增） | 双端纯函数模块（Node `module.exports` + 浏览器 `window.WADrawHistory`） | 可逆 Undo/Redo 命令栈（`add`/`del`/`update`/`clear`）、容量裁剪、白板扩纸 `shiftAll` 坐标联动、状态查询 | 零 Electron、零 DOM，纯 JS 数据结构 |
| `overlay/selection-layer.js`（新增） | 渲染层 IIFE（挂载 `window.WASelectionLayer`） | 顶层选中态覆层渲染（虚线选框、端点/4角/8向手柄）、指针拖拽状态机（平移/控点编辑/Shift 约束）、方向键微调与选框滚动偏移同步 | 依赖 `window.WADrawGeom` 与宿主回调，不直接访问 IPC |
| `overlay/overlay.html` / `overlay.css` / `overlay.js`（改造） | 共享渲染层宿主 | 集成 `#stamps` 层、`#selection-svg` 层、主条（`select`/`redo`）与 `#sub-toolbar` 二级属性条、调用 `WADrawGeom`/`WADrawHistory`/`WASelectionLayer`、处理 `Ctrl+V` 粘贴与 `drawStyle` 同步 | 严禁在 `overlay.js` 新增 `require('../src/...')`（兼容 `browser-itemzoom.cjs` 的 `require` stub） |
| `overlay/export-canvas.js`（改造） | 离屏导出 IIFE（`window.WAExportCanvas`） | 支持 `stamp` 贴片层、`'clean'` 实心箭尖、`step` 序号气泡、双风格便签字体与描边、高品质抗锯齿与超大分辨率安全上限 | 零 `require('fs')`，所有位图均走内存 `dataURL` 杜绝 Canvas Taint |
| `src/canvas-store.js`（改造） | 主进程存储模块（工厂注入） | 新增 `saveItemAsset`、`loadItemAssets`、`extractItemAssetFiles`、`pruneOrphanItemAssets`；强化 `filterPersistable` 剥离瞬态 `dataURL` | 零 Electron 依赖 |
| `src/pin-manager.js` / `main.js`（改造） | 主进程协调与 IPC | 持久化与广播 `drawStyle`；提供 `canvas-paste-request` / `canvas-paste-result` 剪贴板粘贴落盘；在 `init` 中自动水合 `itemAssets` 与 `drawStyle`；启动与删画布时触发安全资产回收 | 所有新增 IPC 均使用 `ipcMain.on`，严守 `unit-shot-notifications.cjs` `vm` 沙箱红线 |

### 2.2 双端模块导出约定

`src/draw-geom.js` 与 `src/draw-history.js` 由 `overlay/overlay.html` 通过 `<script src="../src/draw-geom.js"></script>` 与 `<script src="../src/draw-history.js"></script>` 加载（置于 `overlay.js` 之前）。因 Electron 渲染进程开启 `nodeIntegration: true` 且存在全局 `module`，双端模块末尾**必须**同时检查并双挂载，绝不能用 `if ... else` 互斥分支：

```js
if (typeof window !== 'undefined') window.WADrawGeom = api;
if (typeof module !== 'undefined' && module.exports) module.exports = api;
```

---

## 3. 统一对象数据模型与渲染规范

### 3.1 通用字段与老存档兼容策略

所有矢量对象保留原有 `id`、`type`、`color`、`roff0`（窗口滚动区基准）、`scale`（单对象滚轮缩放 `0.4 ~ 2.6`），新增以下可选字段：

| 字段 | 类型 | 适用对象 | 默认/兼容语义 |
| --- | --- | --- | --- |
| `style` | `'clean' \| 'sketch'` | `arrow`、`rect`、`line`、`ellipse`、`note` | **新建对象**显式写入当前全局偏好（新装默认 `'clean'`）；**旧存档缺失此字段**渲染时一律回退 `'sketch'`，保证既有存档与 `browser-itemzoom.cjs` 零视觉变化 |
| `strokeWidth` | `number` | `pen`、`arrow`、`rect`、`line`、`ellipse`、`hl` | 缺失时回退原版默认值：`pen=2.6`, `arrow=2.4`, `rect=2.6`, `line=2.6`, `ellipse=2.6`, `hl=16` |
| `maxWidth` | `number` | `note` | 已有字段（子项目 B 引入），表示便签最大换行宽度（DIP），缺失时默认 `340` |

### 3.2 粗细 4 档映射表（`WIDTH_PRESETS`）

工具栏提供 4 档直观粗细预设 `['s', 'm', 'l', 'xl']`，默认 `'m'`：

| 档位 | `pen`/`line`/`arrow`/`rect`/`ellipse` 线宽 (px) | `hl` 荧光带宽 (px) | `note` 字号 (px) | `step` 气泡半径 (px) |
| --- | :---: | :---: | :---: | :---: |
| `s`（细） | `2` | `12` | `14` | `12` |
| `m`（中，默认） | `3` | `16` | `19` | `14` |
| `l`（粗） | `5` | `22` | `26` | `18` |
| `xl`（特粗） | `8` | `30` | `36` | `22` |

- 选中单个已有对象时，二级条自动反算最接近档位高亮显示；点击新档位立即修改该对象的对应属性（并作为 `update` 事务压入 Undo 栈），同时记住为当前全局粗细档位供后续绘制复用。
- 便签仍完整保留「悬停滚轮 ±2px 细腻调字号」既有交互（并纳入 Undo/Redo 事务）。

### 3.3 对象类型结构与渲染细则

#### (1) `line`（直线 — 新增）
- **结构**：`{ id, type: 'line', style, color, strokeWidth, from: [x1, y1], to: [x2, y2], seed, roff0?, scale? }`
- **渲染**：
  - `clean`：精准 SVG `<path d="M x1 y1 L x2 y2" />`。
  - `sketch`：调用 `sketchSegment(x1, y1, x2, y2, mulberry32(seed), 0.03)` 绘制双遍手绘笔触。
- **绘制约束**：拖动时按住 `Shift` 将终点吸附至以起点为圆心的 45° 倍数射线方向（0°/45°/90°/135°/180°/…）；长度 `< 6px` 视为误触丢弃。

#### (2) `arrow`（箭头 — 增强）
- **结构**：`{ id, type: 'arrow', style, color, strokeWidth, from: [x1, y1], to: [x2, y2], seed, roff0?, scale? }`
- **渲染**：
  - `clean`：使用 `<g data-id="...">` 包含两枚子元素：
    - 箭杆 `<path>`：从 `from` 绘制至 `to` 沿反方向回退 `headLen * 0.72` 处（避免粗线圆头帽戳穿箭尖），线宽为 `strokeWidth`；
    - 实心三角箭尖 `<polygon class="arrow-head" fill="col" stroke="none" />`：顶点位于 `to`，底边中点回退 `headLen`，左右翼宽 `±headWidth / 2`（`headLen = clamp(10 + strokeWidth * 2.4, 12, 28)` 且不超过总长 `0.45 * len`；`headWidth = headLen * 0.68`），视觉锐利饱满对标 Snipaste。
  - `sketch`（及无 `style` 旧存档）：沿用原有手绘双遍抖动 `<path>`，线宽按 `strokeWidth || 2.4`，头翼长随 `strokeWidth` 适度联动。
- **绘制约束**：按住 `Shift` 吸附 45° 方向；长度 `< 8px` 视为误触丢弃。

#### (3) `rect`（矩形/方框 — 增强）
- **结构**：`{ id, type: 'rect', style, color, strokeWidth, from: [x1, y1], to: [x2, y2], seed, roff0?, scale? }`
- **渲染**：
  - `clean`：标准直角矩形闭合路径 `M ax ay H bx V by H ax Z`（`stroke-linejoin: miter` 或 `round`，无抖动）。
  - `sketch`（及无 `style` 旧存档）：沿用原有四边手绘抖动路径，线宽按 `strokeWidth || 2.6`。
- **绘制约束**：按住 `Shift` 以 `from` 为锚点强制锁定为正方形（取 `max(|dx|, |dy|)` 并保留拖动象限符号）；宽且高均 `< 8px` 视为误触丢弃。

#### (4) `ellipse`（椭圆/正圆 — 新增）
- **结构**：`{ id, type: 'ellipse', style, color, strokeWidth, from: [x1, y1], to: [x2, y2], seed, roff0?, scale? }`
- **渲染**：外接框 `ax = min(x1, x2), ay = min(y1, y2), bx = max(x1, x2), by = max(y1, y2)`，圆心 `(cx, cy)`，半轴 `rx = max(0.5, (bx - ax) / 2)`、`ry = max(0.5, (by - ay) / 2)`。
  - `clean`：精准闭合双半弧 `<path d="M (cx-rx) cy A rx ry 0 1 0 (cx+rx) cy A rx ry 0 1 0 (cx-rx) cy Z" />`。
  - `sketch`：基于 `mulberry32(seed)` 在 24 段圆周采样点上施加与半径成比例的微小径向/角度抖动，生成两遍自然收尾的平滑二次贝塞尔曲线（模拟手画圆圈），与手绘方框视觉统一。
- **绘制约束**：按住 `Shift` 以 `from` 为锚点锁定为正圆；宽且高均 `< 8px` 视为误触丢弃。

#### (5) `step`（序号气泡 — 新增）
- **结构**：`{ id, type: 'step', color, number: 1, x, y, radius: 14, roff0?, scale? }`（`(x, y)` 为逻辑圆心）
- **编号递增规则**：
  - `nextStepNumber(items)` 扫描当前画布所有 `type === 'step'` 对象，返回 `max(number) + 1`（无则 `1`，上限 `999`）。
  - 删除/撤销最后一枚气泡后，下一次落笔自动续接最新最大编号 + 1；清空画布后从 `1` 重新起算。
- **渲染**：SVG `<g class="step-item" data-id="...">` 置于 `inkLayer`：
  - 外圈实心圆 `<circle class="step-circle" cx=x cy=y r=radius fill=col stroke="#ffffff" stroke-width="2" />`；
  - 居中数字 `<text class="step-label" x=x y=y text-anchor="middle" dominant-baseline="central" font-weight="700" />`：
    - 字号按位数自适应：1 位数 `radius * 1.05`、2 位数 `radius * 0.88`、3 位数 `radius * 0.72`；
    - 文字高对比度自动切换：按 sRGB 相对亮度计算底色 `col`，亮度 `> 0.72`（如 `white` 或浅色吸管色）时文字切深灰 `#18181b` 且圆环外描边改 `rgba(24,24,27,0.45)`，其余颜色文字为纯白 `#ffffff`。
- **交互**：单击画布即落一枚气泡；按住拖动可在落手前预览位置；在选中态双击气泡或使用二级条 `− / +` 按钮可随时调整该气泡数字（范围 `1 ~ 999`）。

#### (6) `note`（文字便签 — 增强）
- **结构**：`{ id, type: 'note', style?, color, x, y, text, rot, size, maxWidth?, roff0?, scale? }`
- **双风格联动**：
  - `style === 'clean'`：DOM 添加 `.style-clean` 类，字体为 `'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif`，新建时 `rot = 0`（正体无倾斜）。
  - `style === 'sketch'` 或缺失 `style`（老存档兼容）：保持原手写字体 `'Ink Free', 'Segoe Print', 'Microsoft YaHei', cursive`，新建时 `rot = (Math.random() * 5 - 2.5)`，老存档原样保留既有 `rot`。
- **单对象风格互转**：在二级条将单条便签从 `sketch` 切 `clean` 时记下原倾斜角并将 `rot` 归 `0`；由 `clean` 切 `sketch` 时赋予轻微手写倾斜（如原 `rot === 0` 则取 `-1.8°` 或基于 `id` 的确定性小角度）。

#### (7) `stamp`（画布内粘贴局部图片元素 — 新增）
- **结构**：`{ id, type: 'stamp', x, y, w, h, natW, natH, assetFile: 'assets/item_<ts>_<hex>.png', roff0?, scale? }`
  - 磁盘 JSON 仅保存上述轻量结构，**绝不写入 `dataURL`**。
- **图层位置**：渲染至 `<div id="stamps"></div>`（位于 `#board-bg-img` 之上、`#canvas` SVG 之下），**允许用户在粘贴进画布的图片贴片上直接用荧光笔、画笔、箭头、方框、序号气泡和便签进行二次涂鸦标注**。
- **资产缺失降级**：若 `stampAssetMap` 中未命中该 `assetFile`（如用户手工删除了磁盘文件），渲染虚线占位块（`图片已缺失`），保持画布加载零报错且允许用户选中删除。

#### (8) 既有类型保留兼容
- `pen`、`hl`：新增 `strokeWidth` 读取支持（缺失回退旧默认值），原有平滑贝塞尔与水平拉平行为不变。
- `ruler`、`loupe`：完整保留原有物理像素测距、单条滚轮缩放、`test/browser-itemzoom.cjs` 全部契约；并开放给选择工具支持点击选中、拖移、控点编辑与删除。

---

## 4. 图层叠放与坐标一致性

### 4.1 `#board-stage` 内部图层顺序（自底向上）

```
1. #board-bg-img      （图片贴图原图底图，仅 image 模式可见）
2. #stamps            （新增：画布内粘贴的 stamp 局部图片贴片层）
3. #canvas            （SVG 矢量层）
   ├── #hl-layer      （荧光笔，mix-blend-mode: multiply，可透出底图与 stamp 内容）
   └── #ink-layer     （pen / line / arrow / rect / ellipse / ruler / step）
4. #notes             （.loupe 放大镜 + .note 文字便签）
5. #selection-svg     （新增：选中虚线框 + 端点/角点控制柄，仅 draw 模式可见，body.shooting 时隐藏）
```

> **设计校验**：`#stamps` 放在 `#canvas` 之下，在非 `select` 工具绘画时 `#stamps` 为 `pointer-events: none`，因此用户把鼠标落在贴片上画箭头/方框/画笔/标序号时事件直接穿透给 `#canvas`，不会误拖贴片；切换到 `select` 工具（或 `eraser` 工具命中检测）时，由统一几何命中引擎 `hitTestItems` 按从顶到底的视觉顺序（`note`/`loupe` → `ink`/`hl` → `stamp`）精准命中，**既能在贴片上自由画涂鸦，也能在贴片空白处点中并拖移/缩放贴片**！

### 4.2 坐标系与滚动偏移一致性

- 独立白板与图片贴图（`surfaceKind === 'board' | 'image'`）：逻辑画布坐标 `[cx, cy] = [clientX / boardZoom, clientY / boardZoom]`，`dy = 0`。
- 窗口标注（`surfaceKind === 'window'`）：`boardZoom = 1`，进入 `draw` 模式时已执行 `snapRegions()`，每条标注拥有稳定的区滚动偏移 `dy = dyOf(it)`。
  - `WADrawGeom` 的 `hitTestItems` 与 `WASelectionLayer` 绘制选框/控制点时，均通过注入的 `getItemOffsetY(item)` 叠加 `dy`，保证窗口已滚动后依然能 100% 精准点中并编辑任意滚动区内的对象！

---

## 5. 选择与编辑交互设计（`select` + `overlay/selection-layer.js`）

### 5.1 精准命中测试算法（`WADrawGeom.hitTestItems`）

输入：`items`、逻辑坐标点 `pt = [x, y]`、辅助回调 `{ getItemOffsetY, getNoteBox, isVisible, zoom }`。
命中容差：`tol = Math.max(8, ((item.strokeWidth || 3) / 2) + 5) / zoom`。

查找优先级：按视觉层级从高到低、同层按 `items` 倒序（后画优先）：
1. **顶层 DOM 对象**（`note`、`loupe`）：按渲染包围盒（`note` 需将测试点绕中心逆旋转 `-rot` 并除以 `scale` 后判定矩形命中）。
2. **矢量图形层**（`step`、`arrow`、`line`、`rect`、`ellipse`、`ruler`、`pen`、`hl`）：先对测试点减去 `(0, dy)`，若 `item.scale !== 1` 则绕对象逻辑中心按 `1 / scale` 逆缩放后按几何类型精确判定：
   - `step`：到圆心距离 `<= radius + 4 / zoom`。
   - `line` / `arrow` / 新版 `hl`：点到线段 `from → to` 最短距离 `<= tol`（`hl` 取 `Math.max(tol, (strokeWidth || 16) / 2 + 4 / zoom)`；`arrow` 同时检查实心箭尖三角区域）。
   - `rect` / `ruler`：**仅判定四条边框线段**的最短距离 `<= tol`（空心内部不拦截点击，确保框内对象随时可选！）。
   - `ellipse`：**仅判定椭圆轮廓线**距离：令归一化半径 $u = \sqrt{\left(\frac{x-cx}{rx}\right)^2 + \left(\frac{y-cy}{ry}\right)^2}$，近似像素边界距 $d \approx |u - 1| \cdot \frac{rx \cdot ry}{\sqrt{(ry\cos\theta)^2 + (rx\sin\theta)^2}}$（简化安全下界：$|u - 1| \cdot \min(rx, ry) \le \text{tol}$ 配合椭圆法向精确估计），空心内部绝不误拦！
   - `pen` / 老版 `hl`：点到折线所有相邻点线段的最短距离 `<= tol`。
3. **底层贴片层**（`stamp`）：点落入 `[x, x+w] × [y, y+h]`（含 `scale` 逆变换）即命中。

### 5.2 控制点形态与拖拽规则

当某对象被选中时，`#selection-svg` 渲染蓝色主选框（`#2589ff`，线宽按 `1.5 / zoom` 抵消画布缩放保持屏幕视觉恒定清晰）与白色圆心蓝边控制柄（半径 `4.5 / zoom`，点击热区 `9 / zoom`）：

| 对象类型 | 选框形态 | 控制点配置 | 拖拽控制点行为 |
| --- | --- | --- | --- |
| `line`、`arrow`、新版 `hl` | 无冗余外框（仅高亮细指引线） | **2 个端点柄**（`start`、`end`） | 拖哪端改哪端坐标；`line`/`arrow` 按 `Shift` 吸附 45°；`hl` 保持近水平自动拉平 |
| `rect`、`ellipse`、`ruler` | 虚线外框 | **8 向控制点**（`nw,n,ne,e,se,s,sw,w`） | 拖边单轴调整，拖角双轴调整；按 `Shift` 锁正方形/正圆；支持反向越过对边翻转（最小边保护 `8px`） |
| `pen`、老版 `hl` | 虚线包围盒 | **8 向控制点** | 按新旧包围盒比例映射重算所有 `points`（最小尺寸保护 `8px`）；拖角按 `Shift` 等比缩放 |
| `step` | 紧贴圆周虚线框 | **4 角等比控制点** | 按鼠标到圆心距离调整 `radius`（范围 `10 ~ 36px`） |
| `stamp`、`loupe` | 虚线外框 | **4 角恒等比控制点** | 始终保持 `natW / natH`（或 `w / h`）等比缩放，对角锚定防跳动，最小边 `16px` |
| `note` | 跟随旋转角的虚线框 | **4 角等比字号柄 + 右中（`e`）宽度柄** | 拖四角按比例调节 `size`（`10 ~ 80px`）；拖右中柄调节 `maxWidth`（`80 ~ 960px`）自由控换行；双击便签立即进入文字编辑态 |

### 5.3 带 `scale !== 1` 对象的编辑烘焙规则

用户可能先用滚轮缩放模式（`wheelMode === 'zoom'`）给某对象设置了 `scale = 1.6`，之后又切到选择工具拖拽控制点：
- **纯拖拽平移（Move）**：不烘焙 `scale`，直接给对象坐标加 `(dx, dy)`，与 `test/browser-itemzoom.cjs` 行为完全一致。
- **拖拽控制点调整几何（Handle Resize）**：
  - 鼠标按下开始拖拽前，记录对象完整 `beforeSnapshot`（含原 `scale`）；
  - 若 `item.scale` 存在且 `Math.abs(item.scale - 1) > 1e-4`，调用 `WADrawGeom.bakeItemScale(item, measuredBox)` 将中心缩放一次性烘焙进真实逻辑坐标（`from/to`、`points`、`x/y/w/h`、`radius`、`size`），并将 `item.scale` 复位为 `1`；
  - 随后的手柄拖拽完全在无倍率偏差的真实坐标上运行，手柄 100% 紧贴鼠标指针；
  - 鼠标松开时把 `{ op: 'update', id, before: beforeSnapshot, after: clone(item) }` 压入 Undo 栈，`Ctrl+Z` 一键完整还原烘焙前的坐标与 `scale`。

### 5.4 选中态键盘与鼠标快捷交互

- **拖拽主体平移**：在已选中对象本体（或任意可选对象上按下并拖移）即可平滑移动；拖拽结束仅推入 1 条 `update` 事务。
- **方向键微调**：选中对象时（非编辑便签态）按 `↑ ↓ ← →` 平移 `1px`，按住 `Shift + 方向键` 平移 `10px`（连续方向键防抖合并或每次压入可撤销事务；为简单清晰且可预测，每次独立微调压栈，若 400ms 内同方向键微调同一对象可合并为 1 条 `update` 事务，避免按 10 下箭头占满撤销栈！）。
- **删除**：按 `Delete` 或 `Backspace`（非编辑便签态）或点击二级条删除按钮，立即删除选中对象并取消选中。
- **退出层次（`Esc`）**：
  - 编辑便签中 → 提交并退出文字编辑；
  - 存在选中对象时 → 首次按 `Esc` 清除选中态（保留涂鸦模式）；
  - 无选中对象时 → 正常发送 `exit-draw` 退出涂鸦模式（完全不破坏既有单次 `Esc` 退出用例，因为普通绘图工具画完图形后**不自动选中**；只有主动使用选择工具点选或粘贴 `stamp` 后才存在选中对象）。
- **右键快捷键保留**：任何绘图工具下右键单个对象（包括 `stamp`、`step`、`line`、`ellipse`）继续支持一键快捷删除（纳入 Undo 栈）。
- **便签兼容保护**：保留便签在非 `select` 工具下（除 `eraser` 外）左键直接拖动、双击改字、滚轮调字号的既有交互（确保 `test/browser-itemzoom.cjs` 全绿）。

---

## 6. 工具栏布局与响应式宽度预算

### 6.1 布局结构：「主胶囊条 `#toolbar` + 二级属性条 `#sub-toolbar`」

严格遵守 `test/e2e-responsive-toolbar.js` 对 `900px / 600px / 420px / 320px` 四档宽度的硬断言：

1. **主胶囊条 `#toolbar`（顶部 `top: 10px` 居中）**：
   - 新增 **2 个高频入口**：
     - `select`（选择工具，位于 `#wheel-mode` 之后、`pen` 之前，线性指针 SVG 图标，`title="选择与编辑 (V)"`）；
     - `redo`（重做按钮，位于 `#undo` 右侧，线性向右弯箭头 SVG 图标，`title="重做 (Ctrl+Y / Ctrl+Shift+Z)"`）。
   - 四档响应式像素预算（以实测最大宽度计，留足余量绝不溢出）：

| 档位 | 视口宽度 | 主条可见项 | 按钮/色块规格 | 预估主条总宽 | `e2e-responsive-toolbar.js` 校验 |
| --- | --- | --- | --- | :---: | --- |
| `wide` | `≥ 720px` | 全部主条项（含 `appName`、`select`、原 8 工具、`colors`、`eyedropper`、`shot`、`undo`、`redo`、`clear`、`done`） | 按钮 `30px`，色块 `16px` | ~`655px` | 900px 稳健 `fits = true`，`appNameVisible = true`，`!moreVisible` |
| `medium` | `520 ~ 719px` | 隐藏 `appName`，保留 `select` + 原 8 工具 + `colors` + `eyedropper` + `shot` + `undo` + `redo` + `clear` + `done` | 按钮收紧为 `25px`，色块 `13px`，gap `1px` | ~`558px` | 600px 稳健 `fits = true`（余量 > 40px），`!appNameVisible` |
| `narrow` | `340 ~ 519px` | `wheel-mode` + `select` + 6 核心工具(`pen,arrow,rect,hl,note,eraser`) + `undo` + `more-toggle` + `done`（`redo`、`ruler`、`loupe`、`colors`、`eyedropper`、`shot`、`clear` 收进 `#more-panel`） | 按钮 `26px` | ~`318px` | 420px 稳健 `fits = true`，`moreVisible = true`，`coreVisible & undo & done` 全绿 |
| `tiny` | `< 340px` | 同 `narrow` | 按钮 `24px`，`done` 紧凑内边距 `0 6px` | ~`292px` | 320px 稳健 `fits = true`（余量 > 25px），`coreVisible & undo & done` 全绿 |

   > 额外注意：白板/贴图模式下主条右侧还显示 `#board-close`（`×`），在 `tiny (320px)` 下多 `24px` 后总宽约 `316px < 320px`（贴图极窄时也可将 `wheel-mode` 在 `surfaceKind !== 'window' && tier === 'tiny'` 时收入 `#more-panel` 留出额外 25px 安全余量！）。

2. **二级属性条 `#sub-toolbar`（紧贴主条下方 `top: 52px` 居中，独立胶囊，不影响 `#toolbar` 宽度）**：
   - 采用与 `#toolbar` 一致的暗色液态玻璃质感（高 `32px`，圆角胶囊，`z-index: 17`，当 `#more-panel` 打开时 `#more-panel` `z-index: 20` 位于其上不互挡）。
   - 仅在 `mode === 'draw'` 时随主条同步显现；`body.shooting` 截图时强制 `visibility: hidden !important`；`mode === 'view'` 隐藏。
   - **固定分区（自左向右）**：
     1. **扩展图形快切组**：`直线 (L)`（`data-tool="line"`）、`椭圆 (O)`（`data-tool="ellipse"`）、`序号气泡 ① (N)`（`data-tool="step"`）；
     2. 分隔线；
     3. **线条粗细 4 档**：4 枚大小递增圆点按钮（`data-width="s|m|l|xl"`），点击切粗细/字号/气泡尺寸；
     4. 分隔线；
     5. **风格切换分段胶囊**：`规整` / `手绘`（`data-style="clean|sketch"`），默认高亮 `'clean'`；
     6. **选中上下文动态区（`#sel-actions`，仅当 `selectedId !== null` 时显示）**：
        - 若选中对象为 `step`：显示编号步进控件 `−` / 当前数字 / `+`；
        - 选中任意对象：显示 `删除 (Del)` 图标按钮。
   - **窄窗适应**：`max-width: calc(100vw - 12px); flex-wrap: wrap;` —— 在 320px 极窄贴图上自然折成两行紧凑居中，绝不溢出裁切。
   - **徽标位置避让**：`#ink-badge` 在 `draw` 模式下移至 `top: 90px`（避开 `#sub-toolbar` 不重叠）。

### 6.2 快捷键映射（完全兼容旧测试）

仅在 `mode === 'draw'` 且当前焦点不在 `contentEditable` 便签内时生效：

| 快捷键 | 行为 | 兼容说明 |
| --- | --- | --- |
| `1` ~ `8` | `pen`, `arrow`, `rect`, `hl`, `note`, `eraser`, `ruler`, `loupe` | **100% 保持原顺序**（`7` 必须为 `ruler`，兼容 `browser-itemzoom.cjs`） |
| `V` | 切换「选择与编辑（`select`）」 | 对标 Snipaste / Figma |
| `L` | 切换「直线（`line`）」 | — |
| `O` | 切换「椭圆（`ellipse`）」 | — |
| `N` | 切换「序号气泡（`step`）」 | — |
| `Ctrl+Z` | 撤销（Undo） | 编辑便签时放行原生文本撤销 |
| `Ctrl+Y` / `Ctrl+Shift+Z` | 重做（Redo） | 编辑便签时放行原生文本重做 |
| `Ctrl+V` | 画布内粘贴图片贴片或文本便签 | 编辑便签时放行原生文本粘贴 |
| `Delete` / `Backspace` | 删除当前选中对象 | 无选中对象或编辑便签时忽略 |
| `↑ ↓ ← →` / `Shift+方向键` | 选中对象微调 `1px` / `10px` | 仅选中态生效 |
| `Esc` | 退出便签编辑 → 取消对象选中 → 退出涂鸦模式 | 逐级递进 |

> 注：滚轮切工具模式（`wheelMode === 'tool'`）按扩充工具序 `['select', 'pen', 'line', 'arrow', 'rect', 'ellipse', 'hl', 'note', 'step', 'eraser', 'ruler', 'loupe']` 循环；数字键 `1~8` 走独立常量 `NUMBER_TOOLS = ['pen', 'arrow', 'rect', 'hl', 'note', 'eraser', 'ruler', 'loupe']` 永不偏移。

---

## 7. Undo / Redo 命令栈（`src/draw-history.js`）

### 7.1 数据结构与 API

```js
const history = createHistory({ maxSteps: 100 });
```

每条历史记录（`entry`）均为不可变纯数据快照（通过深拷贝隔离后续就地修改）：
- `{ op: 'add', item, index }`
- `{ op: 'del', item, index }`
- `{ op: 'update', id, before, after, mergeKey?, ts? }`
- `{ op: 'clear', items }`

核心方法：
- `push(entry)`：压入 `undoStack` 并清空 `redoStack`；若 `entry.mergeKey` 与栈顶 `update` 的 `mergeKey` 相同且 `entry.ts - top.ts <= 400`（如连续按方向键微调或连续滚轮改便签字号），则仅更新栈顶 `after` 与 `ts`；超出 `maxSteps` 时丢弃最旧记录。
  - **关键兼容说明**：单条标注滚轮缩放（`wheelMode === 'zoom'`）**不设置 `mergeKey`**，确保每次滚轮缩放独立入栈，完全符合 `test/browser-itemzoom.cjs` 中「连续滚动两次、连续按两次 `Ctrl+Z` 逐级还原」的精确断言！
- `undo(items)` → 返回 `{ changed, items, affectedId, op }`，并把逆向/正向事务移入 `redoStack`。
- `redo(items)` → 返回 `{ changed, items, affectedId, op }`，并移回 `undoStack`。
- `shiftAll(dx, dy, shiftFn)` → 白板拉左/上边扩纸平移所有坐标时，同步对 `undoStack` 与 `redoStack` 中的所有快照坐标调用 `shiftFn(item, dx, dy)`，保证扩纸后的 Undo/Redo 坐标严丝合缝。
- `reset()` / `canUndo()` / `canRedo()` / `counts()`。

### 7.2 各类编辑事务与 Undo/Redo 覆盖矩阵

| 操作 | 事务类型 | 备注 |
| --- | --- | --- |
| 新画笔迹 / 直线 / 箭头 / 矩形 / 椭圆 / 荧光笔 / 标尺 / 气泡 / 放大镜 / 粘贴贴片 / 新建非空便签 | `add` | 便签创建时若编辑完为空则不入栈；编辑出非空文字时提交 `add` |
| 右键删除 / 橡皮擦除 / `Delete` 删除 / 二级条删除 | `del` | 保留原 `index`，Undo 后恢复原始 Z 序位置 |
| 选择拖移 / 控制点改几何（含 `scale` 烘焙）/ 改色 / 改粗细 / 切风格 / 改序号 / 便签改字 / 便签滚轮改字号 / 单条滚轮缩放 | `update` | 完整保存 `before` 与 `after` 快照 |
| 点击「清空」按钮 | `clear` | 保存清空前全部 `items`，`Ctrl+Z` 完整救回 |

---

## 8. 画布内 `Ctrl+V` 粘贴图片与分片资产持久化

### 8.1 存储目录与命名约定

复用既有分片存储目录 `data/canvases/assets/`（测试模式下受 `WA_CANVAS_DIR` / `WA_TEST=1` 临时目录完全隔离，绝不污染仓库 `data/`）：
- 独立图片贴图底图：`assets/img_<ts>_<hex>.png`（已有，子项目 B）
- **画布内粘贴局部图片贴片（新增）**：`assets/item_<ts>_<hex>.png`

两类文件通过命名前缀 `img_` vs `item_` 清晰隔离，避免回收逻辑误删贴图底图。

### 8.2 `src/canvas-store.js` 新增 API

1. **`saveItemAsset(pngBuffer)`**：
   - 生成唯一文件名 `item_${Date.now()}_${randomBytes(3).toString('hex')}.png`，原子写入 `assets/<name>`，返回相对路径 `'assets/item_....png'`。
2. **`loadItemAssets(items)`**：
   - 遍历 `items`，收集所有 `type === 'stamp' && typeof it.assetFile === 'string'` 的唯一 `assetFile`（校验路径规范，拒绝 `..` 路径穿越，仅允许 `assets/item_*.png`），读取磁盘 PNG 并编码为 `data:image/png;base64,...`，返回 `{ [assetFile]: dataURL }` 映射表；磁盘文件不存在时跳过该 key（供渲染层优雅展示占位）。
3. **`extractItemAssetFiles(items)`**：
   - 纯函数，从任意 `items` 数组中提取全部引用的 `stamp.assetFile` 集合（`Set<string>`）。
4. **`filterPersistable(items)` 增强**：
   - 保持过滤 `type === 'loupe'`；
   - 对 `type === 'stamp'` 对象拷贝并剥离任何瞬态 `dataURL` 字段（如果存在），确保磁盘 JSON 永不写入大块 base64。
5. **`pruneOrphanItemAssets(extraReferencedFiles = [])`**：
   - 扫描 `assets/` 下所有匹配 `/^item_.*\.png$/` 的文件；
   - 收集所有仍在引用的 `assetFile` 集合：
     1. 磁盘 `data/canvases/items/*.json` 中所有画布的 `stamp.assetFile`；
     2. 调用方传入的 `extraReferencedFiles`（包括 `store.loadAll()` 全部窗口标注的引用 + 所有当前打开中的 `boards` 和 `overlays` 内存 items 引用）。
   - 删除不在引用集合中的孤立 `assets/item_*.png`，返回删除计数。
   - **安全原则**：会话内删除或清空某 `stamp` 后**不立即删磁盘文件**（确保用户随时可用 `Ctrl+Z` 秒撤销找回）；仅在 **应用启动恢复完成后异步执行一次** 及 **`deleteCanvas(id)` 彻底删除画布后（带上全部活跃与窗口引用表）** 执行安全回收。

### 8.3 主进程与渲染层粘贴协同协议（统一 `ipcMain.on`）

1. **样式偏好同步**：
   - `settings.json` 新增键 `drawStyle`（`'clean' | 'sketch'`，默认 `'clean'`）。
   - `init` 载荷（`main.js` 的 `createOverlay`/`checkTitle` 与 `pinManager` 的 `spawnBoardWindow`）新增两个可选字段：
     - `drawStyle: settings.get('drawStyle', 'clean')`
     - `itemAssets: canvasStore.loadItemAssets(items)`
   - R → M：`draw-style-changed` `{ style }` → 校验为 `'clean' | 'sketch'` 后调用 `settings.set('drawStyle', style)`，并向所有已加载的 `overlays` 与 `boards` 广播 M → R `draw-style-updated` `{ style }`。
2. **画布内粘贴（`Ctrl+V`）**：
   - R → M：`canvas-paste-request` `{ requestId, pointer, canvasSize }`
     - 渲染层仅在 `mode === 'draw'` 且焦点不在 `isContentEditable` 便签内时拦截 `Ctrl+V` 并发送请求。
   - M 处理（复用辅助函数 `handleCanvasPaste(sender, payload)`）：
     - 查找发送者所属窗口（`overlayOf(sender)` 或 `pinManager.findBySender(sender)`），读取该窗口所在显示器的 `scaleFactor`（默认 `1`）；
     - 读 `clipboard.readImage()`：
       - 若非空：取物理像素 `sz = img.getSize()`，编码 `pngBuf = img.toPNG()`，调用 `canvasStore.saveItemAsset(pngBuf)` 写盘，换算逻辑尺寸 `logicalW = Math.max(16, Math.round(sz.width / dpr))`、`logicalH = Math.max(16, Math.round(sz.height / dpr))`，返回：
         `canvas-paste-result` `{ requestId, kind: 'image', assetFile, dataURL: 'data:image/png;base64,' + pngBuf.toString('base64'), natW: sz.width, natH: sz.height, logicalW, logicalH }`
       - 否则读 `clipboard.readText()`：
         - 若 `text.trim()` 非空：返回 `canvas-paste-result` `{ requestId, kind: 'text', text }`
         - 否则返回 `canvas-paste-result` `{ requestId, kind: 'empty' }`
   - 渲染层收到 `canvas-paste-result`：
     - **`kind === 'image'`**：
       - 将 `stampAssetMap.set(assetFile, dataURL)` 写入内存表；
       - 计算初始放置尺寸：若 `logicalW` 或 `logicalH` 超过当前逻辑画布的 `60%`，按比例等比缩小至不超过 `60%`（且短边不小于 `24px`，极端细长图按原比例防拉扁）；
       - 计算落点：若最近鼠标指针落在当前画布内则以指针为中心放置，否则居中于画布，并钳制在画布可见范围内（连续多次在同一位置粘贴追加 `+16, +16` 阶梯错位）；
       - 创建 `stamp` 对象压入 `items` 与 Undo 栈，触发自动保存与缩略图标脏，并**自动切到 `select` 工具且选中该新贴片**，底部提示 `已粘贴图片 · 可拖移或拉角缩放`。
     - **`kind === 'text'`**：
       - 在指针/画布中心创建采用当前 `drawStyle`、`color` 与当前字号档位的 `note`（长文本自动设合理 `maxWidth = Math.min(480, Math.max(220, Math.round(canvasW * 0.72)))`），压入 Undo 栈并触发保存，底部提示 `已粘贴文字便签`。
     - **`kind === 'empty'`**：
       - 底部提示 `剪贴板为空，无法粘贴`。

> **沙箱兼容确认**：`main.js` 中对 `store.loadAll`（`src/store.js` 新增导出 `loadAll`）调用前须做 `typeof store.loadAll === 'function'` 守卫，因为 `test/unit-shot-notifications.cjs` 的 `vm` 沙箱将 `./src/store` stub 为 `{}`。

---

## 9. 离屏导出保真度升级（`overlay/export-canvas.js`）

`WAExportCanvas.renderBoardPng(opts)` 新增可选参数 `stampAssets`（普通对象或 `Map`：`assetFile -> dataURL`），并按以下 5 项升级导出质量：

1. **严格 5 层视觉对齐顺序**：
   - 第 1 层：底图（纯白 `#ffffff` 或 `bgImage` 无损原图）；
   - 第 2 层：`stamp` 局部图片贴片（从 `stampAssets` 读取原始高分辨率 `dataURL` 绘制，完整支持 `item.scale` 绕中心缩放，开启 `imageSmoothingEnabled = true`、`imageSmoothingQuality = 'high'`）；
   - 第 3 层：`hlLayer` 荧光笔 SVG（`globalCompositeOperation = 'multiply'`，确保划在贴片上的荧光笔与屏幕一致透出下方文字）；
   - 第 4 层：`inkLayer` SVG（含 `pen`/`line`/`arrow`/`rect`/`ellipse`/`ruler`/`step`）：
     - SVG 内联 `<style>` 补充 `.arrow-head { stroke: none; }`、`.step-label { font-family: 'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif; }` 与 `text { font-family: 'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif; }`，确保实心箭尖与序号气泡导出零变形；
   - 第 5 层：`loupe` 放大镜与 `note` 文字便签。
2. **自定义与双风格便签字体对齐**：
   - 导出前执行 `if (document.fonts && document.fonts.ready) await document.fonts.ready;` 确保字体度量准确；
   - `drawNote` 按 `item.style === 'clean'` 区分清晰无衬线体与手写体；
   - **深浅底图清晰度增强**：绘制文字前先做柔和对比色外描边（常规深色字配 `rgba(255,255,255,0.68)` 描边，白色/极浅字配 `rgba(24,24,27,0.48)` 描边，`lineWidth = Math.max(2, fontSize * 0.14)`，`lineJoin = 'round'`），再填充主体文字，还原屏幕 `.note` 的高可读性。
3. **高品质抗锯齿与超大尺寸安全保护**：
   - 全流程开启 `ctx.imageSmoothingEnabled = true` 与 `ctx.imageSmoothingQuality = 'high'`；
   - 引入导出像素上限常量 `MAX_EXPORT_EDGE = 8192`、`MAX_EXPORT_PIXELS = 33554432`（约 33.5M 像素，4K 为 8.3M 远低于上限），当极端超大原图或高倍缩放超出 Chromium Canvas 安全分配阈值时，自动按统一比例钳制 `outW`/`outH`，避免静默输出空白 PNG。
4. **单边渲染一致性校验**：
   - `board-shell.js` 在调用 `renderBoardPng` 与 `renderThumbnail` 时自动通过 `host.getState()` 传入 `stampAssets`，确保历史库缩略图与高清导出均包含已粘贴的局部图片贴片。

---

## 10. 测试与验证计划

严格遵循 TDD 与 `AGENTS.md` §5 回归基线要求：

### 10.1 新增纯 Node 单元测试

1. **`test/unit-draw-geom.js`**（纯 Node，直接 `require('../src/draw-geom')`）：
   - `clean` / `sketch` 双风格路径生成：`line`、`arrow`（含实心箭尖坐标校验与不戳穿缩进）、`rect`、`ellipse`、`step` 对比度配色、`Shift` 45° 吸附与正方形/正圆锁定；
   - 精准命中测试：空心 `rect` 与 `ellipse` 仅边框命中、内部中心点不误命中；`line`/`arrow`/`pen`/`hl` 线段距离命中与容差缩放；`step` 实心圆命中；`note` 旋转反变换命中；带 `dy` 滚动偏移与 `scale` 对象的精准命中；
   - 几何编辑：平移、端点拖移、8 向包围盒缩放（含反向翻转与最小边保护）、`pen` 折线比例缩放、`stamp` 四角恒等比缩放、`bakeItemScale` 烘焙精度；
   - 序号递增 `nextStepNumber`（空画布、乱序、删尾、上限边界）。
2. **`test/unit-draw-history.js`**（纯 Node，直接 `require('../src/draw-history')`）：
   - `add` / `del` / `update` / `clear` 的连续 Undo → Redo 往返幂等性；
   - 新操作压栈自动清空 `redoStack`；
   - `mergeKey` 400ms 窗口合并与无 `mergeKey` 滚轮缩放逐级独立入栈；
   - `shiftAll(dx, dy)` 同步修正 `undoStack` 与 `redoStack` 坐标；
   - 超出 `maxSteps` 容量裁剪策略。
3. **扩展 `test/unit-canvas-store.js`**：
   - `saveItemAsset` 原子写盘与唯一命名；
   - `loadItemAssets` 正常水合、缺失文件降级、路径穿越拦截；
   - `filterPersistable` 自动剥离 `stamp.dataURL`；
   - `pruneOrphanItemAssets` 准确删除孤立 `item_*.png`、完整保留仍在画布/窗口标注引用的 `item_*.png` 且绝不误删 `img_*.png` 贴图底图。

### 10.2 新增 Electron E2E 测试

4. **`test/e2e-drawing-engine.js`**（`WA_TEST=1` + 独立 `WA_CANVAS_DIR`，零数据污染）：
   - 白板进入涂鸦态：默认 `drawStyle === 'clean'`，验证二级属性条可见、直线(`L`)/椭圆(`O`)/序号(`N`)绘制与序号自动递增 ①→②→③；
   - 风格切换：`clean` ↔ `sketch` 切换触发持久化与广播；新建便签验证正体无倾斜 vs 手写体带倾斜；老存档无 `style` 字段保持 `sketch` 渲染；
   - 对象选择与编辑：切 `select` (`V`) 选中空心方框边框（验证点框中心不误中框而能点中框内元素）、拖移平移、拖控制点改尺寸/端点、选中后改色/改粗细/切风格、方向键微调、`Delete` 删除；
   - 完整 Undo / Redo：验证新建/编辑/删除/清空的 `Ctrl+Z` 撤销与 `Ctrl+Y` / `Ctrl+Shift+Z` 重做，及 `#undo`/`#redo` 按钮禁用状态同步；
   - 画布内 `Ctrl+V` 粘贴图片：向系统剪贴板写入测试 PNG，在涂鸦态发送 `Ctrl+V`，验证 `assets/item_*.png` 落盘、`items` 仅存轻量 `assetFile`（无 base64）、`#stamps` 位于 `#canvas` 之下、自动选中新贴片、关闭重载后贴片完整水合恢复；
   - 离屏高清导出：在含 `stamp` 贴片 + 荧光笔 + `clean` 箭头 + `ellipse` + `step` 序号 + `clean` 便签的白板上触发 `WAExportCanvas.renderBoardPng`，校验导出 PNG 非空且尺寸/关键区域像素正确绘制（贴片像素、荧光笔叠加、箭头与气泡色块可见）。

### 10.3 全量回归基线（合入 `dev` 前必全绿）

- 全部纯 Node 单元测试：`test/unit-*`（含 `node --expose-gc test/unit-shot-notifications.cjs`，确保 `main.js` 最小 `vm` 沙箱零报错）
- 全部既有 + 新增 Electron E2E 测试：
  - `test/e2e-drawing-engine.js`（新增）
  - `test/e2e-responsive-toolbar.js`（关键校验：900/600/420/320px 四档工具条零溢出！）
  - `test/e2e-snip-pin.js`
  - `test/e2e-board.js`
  - `test/e2e-hotkeys-ui.js`
  - `test/e2e-menu.js`
  - `test/e2e-shot-ui.js`
- 并在合入 `dev` 前同步更新 [docs/ROADMAP.md](../../ROADMAP.md) 与 [AGENTS.md](../../../AGENTS.md) §5 测试基线。
