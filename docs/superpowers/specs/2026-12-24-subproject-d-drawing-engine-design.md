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
2. **双模式橡皮擦（对象擦除 ↔ 精确局部擦除）**
   - 橡皮擦支持可选切换 **对象擦除（`object`，默认）** 与 **精确擦除（`precision`）** 并持久化记住偏好（选中橡皮时在二级属性条一键切换，或右键橡皮按钮快切，滚轮仍调橡皮半径）。
   - **对象擦除**：橡皮圆碰中线条或图形轮廓时整对象删除（空心框仅碰边框删，默认保护底层 `stamp` 贴片不误删）。
   - **精确擦除**：对自由画笔（`pen`）、直线（`line`）、直带荧光笔（`hl`）、矩形（`rect`）、椭圆（`ellipse`）与箭头（`arrow`）均按橡皮圆精准截断擦除经过的局部片段，保留剩余纯矢量分段（矩形保留直角折线 `sharp: true` 且闭合回路无缝合并首尾接缝；椭圆保留高密度光滑圆弧；箭头擦尾缩杆、擦中分杆+箭、擦尖剩杆；所有保留段均支持透明窗口、缩放、二次选中编辑与高清导出）；非线框图元（`note`/`step`/`ruler`/`loupe`）碰中主体删除，底层 `stamp` 贴片受保护；整次按住拖擦手势打包为单条原子 Undo/Redo 事务。
3. **双风格与新图形、线条粗细及按需副栏布局**
   - 新增「规整标准几何风（`clean`）↔ 手绘风（`sketch`）」全局风格切换并持久化记忆（新装默认 `'clean'`；旧存档未带 `style` 字段的对象一律按 `'sketch'` 回退以保持原貌）；**便签字体与倾斜角度跟随风格联动**，单个已绘制对象支持独立互转风格。
   - 新增 3 种标注图形：**直线（`line`，`L`）**、**椭圆/正圆（`ellipse`，`O`）**、**序号气泡（`step`，`N`，①②③ 自动递增）**。
   - 新增 **4 档粗细预设**（`S / M / L / XL`），分别映射至画笔/几何线宽、荧光笔带宽、便签字号、序号气泡半径。
   - 工具栏采用 **「紧凑主胶囊 `#toolbar` + 按需上下文副栏 `#sub-toolbar`」** 双条架构：
     - **全部工具收归主栏**：主栏容纳 `select`、`pen`、**线条合并按钮**（默认箭头 `arrow`，鼠标悬停展开 `#arrow-popover` 快捷切换箭头 `2` / 直线 `L`）、**形状合并按钮**（默认方框 `rect`，鼠标悬停展开 `#shape-popover` 快捷切换方框 `3` / 椭圆 `O`）、`hl`、`note`、`step`（序号气泡）、`eraser`、`ruler`、`loupe` 以及动作组（`shot`/`undo`/`redo`/`clear`/`done`）；主栏四档响应式断点 `720/520/340` 极度宽裕零溢出；
     - **色板/吸管迁入按需副栏**：`#colors` 与 `#eyedropper` 迁入 `#sub-toolbar`；副栏**按需显隐**——仅当当前工具或选中对象需要调整粗细/字号/颜色/风格/橡皮模式/序号数值时显现，切至 `loupe`、未选中的 `select` 或选中 `stamp`/`loupe` 时自动收起；窄窗折行时自动剔除每一行行首的多余分隔竖线；
     - **选中删除内置右上角红叉**：选中元素后在其右上角外侧渲染「圆圈红叉」删除按钮，零占副栏空间；
     - **清空画布二次防误触确认**：点击主栏 `#clear` 弹出非阻塞确认气泡 `#clear-confirm`，确认后方执行清空（且仍保留 `Ctrl+Z` 一键救回）。
4. **完整 Undo / Redo 与画布内 `Ctrl+V` 贴入图片**
   - 统一可逆命令事务栈（`src/draw-history.js`），补齐 **Redo（`Ctrl+Y` / `Ctrl+Shift+Z`）** 及工具栏重做按钮，支持撤销/重做新增、删除、移动、控点编辑、改色/粗细/风格、便签改字、滚轮缩放、精确/批量擦除手势以及 **一键救回「清空本画布」**。
   - 支持涂鸦态按 `Ctrl+V` 直接向当前画布粘贴剪贴板局部图片（生成 `stamp` 贴片元素，置于涂鸦图层之下以便在贴片上继续画箭头/圈重点/标序号）或纯文本（生成文字便签）；`stamp` 图片使用 `data/canvases/assets/item_*.png` 独立分片文件持久化，JSON 仅存轻量引用，全画布形态重启/重载均可还原，并支持安全孤立资产回收。
5. **离屏导出保真度升级**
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
| `src/draw-geom.js`（新增） | 双端纯函数模块（Node `module.exports` + 浏览器 `window.WADrawGeom`） | 全图形路径生成（`clean`/`sketch` 双风格）、粗细与配色对比度计算、精准逻辑包围盒、点/圆几何命中测试、精确橡皮圆矢量线段裁剪、平移/控制点几何求解与 `scale` 烘焙、序号递增计算 | 零 Electron、零 DOM、零 Node 原生模块，纯 JS 数学 |
| `src/draw-history.js`（新增） | 双端纯函数模块（Node `module.exports` + 浏览器 `window.WADrawHistory`） | 可逆 Undo/Redo 命令栈（`add`/`del`/`update`/`clear`/`replace`）、400ms 同类微调合并、容量裁剪、白板扩纸 `shiftAll` 坐标联动、状态查询 | 零 Electron、零 DOM，纯 JS 数据结构 |
| `overlay/selection-layer.js`（新增） | 渲染层 IIFE（挂载 `window.WASelectionLayer`） | 顶层选中态覆层渲染（虚线选框、端点/4角/8向手柄）、`select` 模式指针接管与拖拽状态机（平移/控点编辑/Shift 约束/双击编辑）、方向键微调与选框滚动偏移/缩放同步 | 依赖 `window.WADrawGeom` 与宿主回调，不直接访问 IPC |
| `overlay/overlay.html` / `overlay.css` / `overlay.js`（改造） | 共享渲染层宿主 | 集成 `#stamps` 层、`#selection-svg` 层、主条（`select`/`redo`）与 `#sub-toolbar` 二级属性条、统一 `updateItemDom` 原位替换、调用 `WADrawGeom`/`WADrawHistory`/`WASelectionLayer`、处理 `Ctrl+V` 粘贴与 `drawStyle` 同步 | 严禁在 `overlay.js` 新增 `require('../src/...')`（兼容 `browser-itemzoom.cjs` 的 `require` stub）；保留所有既有全局测试契约符号 |
| `overlay/export-canvas.js`（改造） | 离屏导出 IIFE（`window.WAExportCanvas`） | 支持 `stamp` 贴片层、`'clean'` 实心箭尖、`step` 序号气泡、双风格便签字体与描边、高品质抗锯齿与超大分辨率安全上限 | 零 `require('fs')`，所有位图均走内存 `dataURL` 杜绝 Canvas Taint |
| `src/canvas-store.js` / `src/store.js`（改造） | 主进程存储模块（工厂注入） | `canvas-store.js` 新增 `saveItemAsset`、`loadItemAssets`、`extractItemAssetFiles`、`pruneOrphanItemAssets` 并强化 `filterPersistable` 剥离瞬态 `dataURL`；`store.js` 增补导出 `loadAll` 供孤立资产 GC 汇总窗口标注引用 | 零 Electron 依赖 |
| `src/pin-manager.js` / `main.js`（改造） | 主进程协调与 IPC | `createPinManager` 通过注入 `getDrawStyle`、`getEraserMode` 读取偏好；主进程持久化与广播 `drawStyle`/`eraserMode`；提供 `canvas-paste-request` / `canvas-paste-result` 剪贴板粘贴落盘；在 `init` 中自动水合 `itemAssets`、`drawStyle` 与 `eraserMode`；启动完成恢复后异步触发安全资产回收 | 所有新增 IPC 均使用 `ipcMain.on`，严守 `unit-shot-notifications.cjs` `vm` 沙箱红线 |

### 2.2 双端模块 IIFE 导出约定与全局测试契约保护

1. **强制 IIFE + 双端导出**：`src/draw-geom.js` 与 `src/draw-history.js` 由 `overlay/overlay.html` 通过 `<script src="../src/draw-geom.js"></script>` 与 `<script src="../src/draw-history.js"></script>` 加载（置于 `selection-layer.js` 与 `overlay.js` 之前）。两个文件**必须整体封装在独立 IIFE 中**，绝不在全局词法作用域声明任何 `const`/`let`/`function`（防止与 `overlay.js` 既有的 `COLORS`、`mulberry32`、`sketchSegment` 或两文件间辅助名冲突抛出 `SyntaxError`）；且因 Electron 渲染进程开启 `nodeIntegration: true` 存在全局 `module`，IIFE 末尾**必须**同时执行双挂载（绝不用 `if ... else`）：

```js
(function () {
  'use strict';
  // 内部辅助函数与纯逻辑实现……
  const api = { /* ... */ };
  if (typeof window !== 'undefined') window.WADrawGeom = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
```

2. **既有渲染测试契约保护**：`overlay.js` 必须保留既有全局符号的名称与外部可调用语义，确保 `test/browser-itemzoom.cjs`、`test/e2e-board.js`、`test/e2e-eraser.js`、`test/e2e-keywheel.js`、`test/e2e-tabswitch.js` 零回归：
   - 保留全局绑定：`items`、`addItem`、`editNote`、`selectTool`、`setWheelMode`、`wheelMode`、`elCache`、`eraserRadius`、`updateRing`、`tool`、`color`、`COLORS`、`drawing`、`regionShotArm`、`loupeZoom`、`loupeShape`、`colorsBox`、`customSwatch`、`geo`、`liveRegions`、`easedOff`、`applyRegions`、`snapRegions`；
   - 选中对象引用一律使用 `selectedId`（按需从 `items` 实时查表，替代旧易悬空的对象引用 `activeNote`），防止 Undo/Redo 替换 `items[idx]` 实例后编辑改到旧对象；
   - `init` 收到缺省 `drawStyle` / `eraserMode` / `itemAssets` 的最小测试载荷时，安全回退为 `'clean'` / `'object'` / `{}`。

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

- 选中支持粗细的对象时，二级条自动反算最接近档位高亮显示；点击新档位立即修改该对象的对应属性（作为 `update` 事务压入 Undo 栈），同时记住为当前全局粗细档位供后续绘制复用。
- 若当前选中对象不支持某属性（如选中 `stamp`/`loupe` 时点击颜色/粗细/风格，或选中 `pen`/`hl`/`ruler`/`step` 时点击风格），则**仅更新全局默认偏好**、不修改该对象且不产生无效 `update` 事务。
- 便签仍完整保留「悬停滚轮 ±2px 细腻调字号」既有交互（并纳入 Undo/Redo 事务，带 `mergeKey` 400ms 合并）。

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
  - `clean`：使用 `<g class="arrow-clean" data-id="...">` 包含两枚子元素：
    - 箭杆 `<path class="arrow-shaft" />`：从 `from` 绘制至 `to` 沿反方向回退 `Math.min(len * 0.9, Math.max(headLen * 0.72, strokeWidth * 0.55))` 处；在 `overlay.css`（`#canvas .arrow-shaft`）与 `export-canvas.js` 导出 `<style>`（`.arrow-shaft`）中**均以 CSS 规则**显式声明 `stroke-linecap: butt;`（CSS 优先级高于 SVG presentation attribute，确保真正覆盖 `#canvas path { stroke-linecap: round; }`，即使 `strokeWidth = 8` 且短箭身也绝不戳穿箭尖）；
    - 实心三角箭尖 `<polygon class="arrow-head" fill="col" stroke="none" />`：顶点位于 `to`，底边中点回退 `headLen`，左右翼宽 `±headWidth / 2`（`headLen = clamp(10 + strokeWidth * 2.4, 12, 28)` 且不超过 `0.45 * len`；`headWidth = headLen * 0.68`），视觉锐利饱满对标 Snipaste。
  - `sketch`（及无 `style` 旧存档）：沿用原有手绘双遍抖动 `<path>`，线宽按 `strokeWidth || 2.4`。
- **预览与动态 DOM 更新**：因 `clean arrow` 为 `<g>` 而 `sketch arrow` 为 `<path>`，禁止在 `mousemove` 预览或属性编辑时直接假设 `el.setAttribute('d', ...)`；统一提供 `updateItemDom(item)` 与 `updateDrawingArrow(el, item)`——标签结构相同时原地更新子属性，标签结构变化（如 `clean ↔ sketch` 风格互转、Undo/Redo 切换）时执行 `oldEl.replaceWith(newEl)` 保持 Z 序，并同步刷新 `elCache`、`bboxCache` 与 `applyItemTransform(item)`。
- **绘制约束**：按住 `Shift` 吸附 45° 方向；长度 `< 8px` 视为误触丢弃。

#### (3) `rect`（矩形/方框 — 增强）
- **结构**：`{ id, type: 'rect', style, color, strokeWidth, from: [x1, y1], to: [x2, y2], seed, roff0?, scale? }`
- **渲染**：
  - `clean`：标准直角矩形闭合路径 `<path class="rect-clean" d="M ax ay H bx V by H ax Z" />`，在 `overlay.css`（`#canvas .rect-clean`）与 `export-canvas.js` 导出 `<style>`（`.rect-clean`）中**均以 CSS 规则**声明 `stroke-linejoin: miter;`（避免被 `#canvas path { stroke-linejoin: round; }` 样式表规则覆盖），保证屏幕与导出图均为利落直角。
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
  - `nextStepNumber(items)` 扫描当前画布所有 `type === 'step'` 对象，返回 `Math.min(999, maxNumber + 1)`（无则 `1`）。
  - 删除/撤销最后一枚气泡后，下一次落笔自动续接最新最大编号 + 1；清空画布后从 `1` 重新起算。
- **渲染（SVG 自包含属性，确保离屏导出零样式丢失）**：SVG `<g class="step-item" data-id="...">` 置于 `inkLayer`：
  - 外圈实心圆 `<circle class="step-circle" cx=x cy=y r=radius fill=col stroke=ringStroke stroke-width="2" />`；
  - 居中数字 `<text class="step-label" x=x y=y text-anchor="middle" dominant-baseline="central" font-family="'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif" font-weight="700" font-size=fontSize fill=textColor stroke="none">`：
    - 字号按位数自适应：1 位数 `radius * 1.05`、2 位数 `radius * 0.88`、3 位数 `radius * 0.72`；
    - 高对比度自动配色：按 sRGB 相对亮度计算底色 `col`，亮度 `> 0.72`（如 `white` 或浅色吸管色）时 `textColor = '#18181b'`、`ringStroke = 'rgba(24,24,27,0.45)'`；其余颜色 `textColor = '#ffffff'`、`ringStroke = '#ffffff'`。
- **交互**：单击画布即落一枚气泡；按住拖动可在松手前微调圆心位置；选中态使用二级条 `#sel-actions` 的 `−` / `<input id="step-num-input">` / `+` 控件调整该气泡数字（范围 `1 ~ 999`）；在 `select` 模式下双击画布上的气泡会直接聚焦并全选 `#step-num-input`（严禁使用 Electron 不支持的 `window.prompt()`）。因 `overlay.css` 全局声明了 `* { user-select: none; }`，`#step-num-input` 必须显式设置 `user-select: text;`；按 `Enter` 或失焦提交变更（非数字回退原值，变更压入 `update` 事务），按 `Esc` 须 `e.stopPropagation()` 放弃本次数字修改并 `blur()`；切回 `view` 模式或白板 `onForceFlush` 冲刷前须先触发失焦提交正在编辑中的 `#step-num-input`。

#### (6) `note`（文字便签 — 增强）
- **结构**：`{ id, type: 'note', style?, color, x, y, text, rot, size, maxWidth?, roff0?, scale? }`
- **双风格联动**：
  - `style === 'clean'`：DOM 添加 `.style-clean` 类，字体为 `'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif`，新建时 `rot = 0`（正体无倾斜）。
  - `style === 'sketch'` 或缺失 `style`（老存档兼容）：保持原手写字体 `'Ink Free', 'Segoe Print', 'Microsoft YaHei', cursive`，新建时 `rot = (Math.random() * 5 - 2.5)`，老存档原样保留既有 `rot`。
- **单对象风格互转**：单条便签从 `sketch` 切 `clean` 时置 `style = 'clean'` 且 `rot = 0`；从 `clean` 切 `sketch` 时置 `style = 'sketch'`，若原 `rot === 0` 则赋予确定性轻微倾斜（如 `((id % 2 === 0 ? 1 : -1) * 1.8)`），全程作为单条 `update` 事务可撤销/重做。

#### (7) `stamp`（画布内粘贴局部图片元素 — 新增）
- **结构**：`{ id, type: 'stamp', x, y, w, h, natW, natH, assetFile: 'assets/item_<ts>_<hex>.png', roff0?, scale? }`
  - 磁盘 JSON 仅保存上述轻量结构，**绝不写入 `dataURL`**。
- **图层位置**：渲染为 `<div class="stamp" data-id="...">`（内嵌 `<img draggable="false" />`）挂载于 `<div id="stamps"></div>`（位于 `#board-bg-img` 之上、`#canvas` SVG 之下），**允许用户在粘贴进画布的图片贴片上直接用荧光笔、画笔、箭头、方框、序号气泡和便签进行二次涂鸦标注**。
- **资产缺失降级**：若 `stampAssetMap` 中未命中该 `assetFile`（如用户手工删除了磁盘文件），渲染虚线占位块（`.stamp.missing`，文字 `图片已缺失`），保持画布加载零报错且允许用户选中删除。

#### (8) 既有类型与引擎辅助函数全量适配
- `pen`、`hl`：新增 `strokeWidth` 读取支持（缺失回退旧默认值），原有平滑贝塞尔与水平拉平行为不变。
- `ruler`、`loupe`：完整保留原有物理像素测距、单条滚轮缩放、`test/browser-itemzoom.cjs` 全部契约；并开放给选择工具支持点击选中、拖移、控点编辑与删除。
- **核心辅助函数必须同步适配 `step` 与 `stamp`**（避免 `window` 模式滚动与 `board` 模式扩纸失效）：
  1. `isDomItem(it)`：`it.type === 'note' || it.type === 'loupe' || it.type === 'stamp'`；
  2. `anchorOf(it)`：对 `note`、`loupe`、`stamp`、`step` 返回 `[it.x, it.y]`；其余优先 `it.from`，其次 `it.points[0]`；
  3. `bboxOf(it)`：
     - `isDomItem(it)` → 返回 `{ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight }`（对 `stamp` 亦可直接用 `{ x: it.x, y: it.y, w: it.w, h: it.h }`，零回流且永不为 0）；
     - `it.type === 'step'` → 直接返回逻辑圆外接框 `{ x: it.x - r, y: it.y - r, w: 2 * r, h: 2 * r }`（避免 `<text>` 字体度量导致滚轮缩放圆心微偏）；
     - 其余 SVG 元素沿用 `getBBox()`（`ruler` 仍取 `el.querySelector('rect').getBBox()`）；
  4. `applyItemTransform(it, dy)`：`isDomItem(it)` 走 CSS `transform: translateY(${dy}px) rotate(${rot}deg) scale(${scale})`（`stamp`/`loupe` 的 `rot = 0`），确保 `stamp` 同样完整支持 `window` 模式多区滚动跟随、滚出区域隐藏裁剪（`outsideRegion`）与单对象滚轮缩放；
  5. `shiftItemCoords(it, dx, dy)`：对 `note`、`loupe`、`stamp`、`step` 均执行 `it.x += dx; it.y += dy`，其余按 `from`/`to`/`points` 平移；
  6. `renderAll()`：同步清空 `#stamps`、`#ink-layer`、`#hl-layer`、`#notes` 并同步刷新选框；
  7. `applyInk()`：同步将 `inkOpacity` 应用于 `#stamps`、`#canvas`、`#notes`。

---

## 4. 图层叠放、样式边界与指针事件流

### 4.1 `#board-stage` 内部图层顺序（自底向上）

```
1. #board-bg-img      （图片贴图原图底图，仅 image 模式可见）
2. #stamps            （新增：画布内粘贴的 stamp 局部图片贴片层）
3. #canvas            （SVG 矢量层）
   ├── #hl-layer      （荧光笔，mix-blend-mode: multiply，可透出底图与 stamp 内容）
   └── #ink-layer     （pen / line / arrow / rect / ellipse / ruler / step）
4. #notes             （.loupe 放大镜 + .note 文字便签）
5. #selection-svg     （新增：选中虚线框 + 控制点手柄，仅 draw 模式可见，body.shooting 时隐藏）
```

**CSS 定位与层叠一致性约束**：
- 默认 `window` 模式：`#stamps`、`#canvas`、`#notes`、`#selection-svg` 均为 `position: fixed; inset: 0; width: 100%; height: 100%;`。
- `board` 与 `image` 模式：`#stamps`、`#canvas`、`#notes`、`#selection-svg` 均覆写为 `position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible;`——必须设 `overflow: visible` 以防画布边缘选中控制柄被 SVG 默认 `overflow: hidden` 裁切。
- **`#selection-svg` 层级上限**：`#selection-svg` 仅依靠 `#board-stage` 内部 DOM 顺序位于 `#notes` 之上（或设置 `z-index <= 3`），**严禁高于 `#board-drag-bar`（`z-index: 10`）与 `#board-resize-handles`（`z-index: 12`）**，避免 `select` 模式下 `pointer-events: auto` 遮挡白板/贴图的 8 向拉边与顶部拖动条。

### 4.2 指针事件流与 CSS 防冲突约定

1. **SVG 实心子元素可命中**：
   - `overlay.css` 保留 `body.draw #canvas [data-id] { pointer-events: stroke; }`，同时补充 `body.draw #canvas .arrow-head, body.draw #canvas .step-item, body.draw #canvas .step-item * { pointer-events: all; }`，防止 `stroke="none"` 的实心箭尖和序号气泡圆盘/数字无法接收悬停高亮或 `zoomItemAt` 直接命中。
2. **分工具指针接管机制（杜绝与 `.note`/`.loupe` 抢事件或出现红蓝双框）**：
   - **普通绘制工具（非 `select` 且非 `eraser`，如 `pen`/`arrow`/`rect`/`note` 等）**：
     - `#stamps` 保持 `pointer-events: none`（允许直接在贴片上落笔涂鸦）；
     - `#selection-svg` 保持 `pointer-events: none`（即使没有选框也不阻挡下层）；
     - `.note` 与 `.loupe` 保持既有 `pointer-events: auto` 与直接拖移/双击改字/滚轮调字号行为（100% 兼容 `browser-itemzoom.cjs`）。
   - **橡皮擦工具（`body.draw.tool-eraser`）**：
     - 显式设置 `body.draw.tool-eraser .note, body.draw.tool-eraser .loupe { pointer-events: none; }`，并移除原 `bindNote`、`bindLoupe` 内的 `if (tool === 'eraser') { deleteItem(item.id); return; }` 短路分支；
     - 确保在便签或放大镜上按下起笔拖擦时，事件直达 `#canvas` 正常启动橡皮拖擦手势，统一走 `hitTestCircle` 圆形判定与单手势 `replace` 原子事务，且滑过便签/放大镜时不露出 `cursor: grab` 遮挡橡皮圆圈。
   - **`select` 工具（`body.draw.tool-select`）**：
     - `#selection-svg` 启用 `pointer-events: auto` 并置于 `#notes` 之上，由 `WASelectionLayer` 统一接管左键点选、拖移、控制柄拖拽、双击（双击便签进编辑态、双击序号气泡聚焦 `#step-num-input`）与悬停动态光标（`move` / `nwse-resize` / `nesw-resize` / `ns-resize` / `ew-resize` / `default`）；
     - `body.draw.tool-select .note:not(.editing), body.draw.tool-select .loupe` 设为 `pointer-events: none`，并隐藏旧红框 `.note.sel` 样式（统一由蓝色 `#selection-svg` 选框呈现，彻底消灭红蓝双选框打架）；
     - 当进入便签内联文字编辑态（`body.editing-note`）或激活框选区域截图（`body.region-shot-armed`，右键 📷 触发，松手/取消移除）时，**必须使用高特异性选择器** `body.draw.tool-select.editing-note #selection-svg, body.draw.tool-select.region-shot-armed #selection-svg { pointer-events: none; }`（确保特异性 `(1,4,1)` 严格高于 `body.draw.tool-select #selection-svg` 的 `(1,3,1)`，不被覆盖），保证便签光标选字与右键 📷 框选截图畅通无阻；
     - **`svg`（`#canvas`）`mousedown` 工具显式分发防误建**：在 `svg` 的 `mousedown` 监听中，先处理 `regionShotArm`，随后若 `tool === 'select'` 直接 `return`，并仅在 `tool === 'pen'` 时进入自由笔迹创建分支（严禁无条件 `else` 兜底），彻底杜绝 `body.editing-note` 时点击画布空白处失焦穿透创建非法 `type: 'select'` 对象。
   - **Space 抓手拖动白板兼容**：当 `boardShell.isSpaceDragging()` 为真时，`WASelectionLayer` 与 `svg` 均立即放行不拦截，让捕获阶段的 `surfaceEl` 顺利拖移白板/贴图；`overlay.css` 的 `.board-dragging` 与 `.board-space-drag` 光标规则同步包含 `#selection-svg` 以保持 `grab`/`grabbing` 视觉一致。
3. **统一右键快捷删除**：
   - 将画布 `contextmenu` 监听统一挂在 `#stamps`/`#canvas`/`#notes`/`#selection-svg` 的共同父容器 `#board-stage` 上，同时移除原 `bindNote`、`bindLoupe`、`svg` 上分散的 `contextmenu` 监听；
   - 在 `mode === 'draw'` 且当前未在文本输入编辑态（非 `.note.editing` 且非 `INPUT`/`TEXTAREA`）下触发时，直接调用 `WADrawGeom.hitTestItems` 按鼠标逻辑坐标判定顶层命中对象（覆盖 `pointer-events: none` 的 `stamp`、`select` 模式下的 `#selection-svg` 以及 `step`/`clean arrow`/`note`/`loupe` 全部类型）；命中即删除并压入 `del` 事务。
4. **`mode` 切换增量维护 `body` 类（绝不整串覆写）**：
   - 改造 `overlay.js` 的 `ipcRenderer.on('mode', ...)`：严禁再执行 `document.body.className = ...` 整串覆写（以免抹掉 `board-shell.js` 维护的 `board-dragging`/`board-space-drag` 或 `shooting`），改由 `syncBodyClasses()` 使用 `document.body.classList.toggle(...)` 增量维护受控类（`view`、`draw`、`has-items`、`tool-select`、`tool-note`、`tool-eraser`、`editing-note`、`region-shot-armed`）；
   - 切回 `view` 模式时同步重置 `regionShotArm = false`（移除 `region-shot-armed` 并复原光标）、提交并失焦编辑中的便签与 `#step-num-input`、清空 `selectionLayer.clear()` 并关闭二级条选中区。

### 4.3 坐标系与滚动偏移一致性

- 独立白板与图片贴图（`surfaceKind === 'board' | 'image'`）：逻辑画布坐标 `[cx, cy] = [clientX / boardZoom, clientY / boardZoom]`，`dy = 0`。
- 窗口标注（`surfaceKind === 'window'`）：`boardZoom = 1`，进入 `draw` 模式时已执行 `snapRegions()`，每条标注拥有稳定的区滚动偏移 `dy = dyOf(it)`。
  - `WADrawGeom` 的 `hitTestItems` / `hitTestCircle` 与 `WASelectionLayer` 绘制选框/控制点时，均通过注入的 `getItemOffsetY(item)` 叠加 `dy`，保证窗口已滚动后依然能 100% 精准点中、擦除并编辑任意滚动区内的对象。

---

## 5. 选择、编辑与精确橡皮擦算法（`src/draw-geom.js` + `overlay/selection-layer.js`）

### 5.1 精准点命中测试（`WADrawGeom.hitTestItems`）

输入：`items`、逻辑坐标点 `pt = [x, y]`、辅助回调 `{ getItemOffsetY, getNoteBox, isVisible, zoom }`。
单条命中容差：`tol = Math.max(8, ((strokeWidthOf(item)) / 2) + 5) / zoom`。

查找顺序按视觉层级从高到低、同层按 `items` 倒序（后画优先）：
1. **顶层 DOM 对象**（`note`、`loupe`）：减去 `(0, dy)`，以中心为原点逆旋转 `-rot` 并按 `1 / scale` 逆缩放后判定矩形命中。
2. **矢量图形层**（`step`、`arrow`、`line`、`rect`、`ellipse`、`ruler`、`pen`、`hl`）：先减去 `(0, dy)`，若 `item.scale !== 1` 则绕对象逻辑中心按 `1 / scale` 逆缩放（同时将有效容差换算为 `tol / scale`）后按几何类型精确判定：
   - `step`：到圆心距离 `<= radius + 4 / zoom`。
   - `line` / `arrow` / 新版 `hl`：点到线段 `from → to` 最短距离 `<= lineTol`（`hl` 取 `Math.max(tol, strokeWidth / 2 + 4 / zoom)`；`clean arrow` 同时检查点是否在实心箭尖三角形内）。
   - `rect` / `ruler`：**仅判定四条边框线段**的最短距离 `<= tol`（空心内部不拦截点击，确保框内文字或箭头随时可选）。
   - `ellipse`：**仅判定椭圆轮廓线**，采用精确无三角函数的一阶梯度法向距公式：
     $$u^2 = \frac{(x - cx)^2}{rx^2} + \frac{(y - cy)^2}{ry^2}, \quad g = 2\sqrt{\frac{(x - cx)^2}{rx^4} + \frac{(y - cy)^2}{ry^4}}, \quad d = \begin{cases} \min(rx, ry), & g < 10^{-9} \\ \frac{|u^2 - 1|}{g}, & \text{otherwise} \end{cases}$$
     判定 $d \le \text{tol}$（空心内部绝不误拦，极扁椭圆斜边也精准不漏点）。
   - `pen` / 老版 `hl`：点到折线所有相邻点线段的最短距离 `<= tol`；当 `points.length === 1`（单点落笔或测试注入单点笔迹）时退化为点到 `points[0]` 的欧氏距离 `<= tol`。
3. **底层贴片层**（`stamp`）：减去 `(0, dy)` 并按 `1 / scale` 绕中心逆缩放后，点落入 `[x, x+w] × [y, y+h]` 即命中。

### 5.2 双模式橡皮擦与 `stamp` 保护（`object` 对象擦除 ↔ `precision` 精确局部擦除）

橡皮擦工具提供两种可随时切换的模式（全局偏好持久化至 `settings.json` 的 `eraserMode`，默认 `'object'` 以保持原有直觉与 `test/browser-itemzoom.cjs` 完全兼容），保留滚轮调整橡皮圆半径（`10 ~ 120px`）：

- **切换入口**：
  1. 选中 `eraser` 工具时，二级属性条 `#sub-toolbar` 动态显示 **橡皮模式分段切换胶囊**（`对象` / `精确`）；
  2. 右键点击主工具条上的橡皮图标按钮（`[data-tool="eraser"]`）可像放大镜切形状一样快捷循环切换，并弹出轻提示（`橡皮模式：精确局部擦除` / `橡皮模式：对象整笔擦除`）。
- **通用保护规则（双模式一致）**：
  - **`stamp` 保护**：默认跳过底层 `stamp` 粘贴图片贴片，确保用户在贴片上用橡皮擦掉画错的涂鸦时绝不误删整张贴片（删除 `stamp` 通过右键快捷删除或 `select` 工具选中按 `Delete`）。
  - **空心图形保护**：`rect` / `ellipse` / `ruler` 仅当橡皮圆与四条边框或椭圆轮廓相交时触发，在空心框内部擦笔迹绝不误删外框。
  - **多区滚动与 `scale` 精确对齐**：橡皮圆心先转为逻辑坐标 `[lx, ly] = toCanvasPt(clientX, clientY)`、逻辑半径 `lr = eraserRadius / scaleFactorForInput()`，并计入每条标注的 `dy = getItemOffsetY(item)` 与 `scale` 中心缩放因子（100% 通过 `test/browser-itemzoom.cjs` 放大后 10px 橡皮擦命中可见边缘、远端不命中的断言）。
- **模式 1：`object`（对象擦除 — 默认）**：
  - 对每个可见对象调用 `WADrawGeom.hitTestCircle(item, [lx, ly], lr, opts)`，命中即整对象移除。
- **模式 2：`precision`（精确局部擦除 — `WADrawGeom.eraseItemWithCircle`）**：
  - **自由画笔 `pen` 与老版 `points` 型 `hl`**：先对 `scale !== 1` 的笔迹副本烘焙 `scale`（**同时将 `strokeWidth` 乘以 `scale` 烘焙并用于 `effR`**，防止已放大过的粗笔迹被擦断后剩余两段突然变细），随后以有效半径 `effR = lr + bakedStrokeWidth / 4` 进行裁剪：
    - 若 `points.length === 1`（单点笔迹）：点到圆心距离 `<= effR` 则删除，否则保持不变；
    - 常规折线：对每段 $P_i \to P_{i+1}$ 与橡皮圆求解精确交点参数 $t \in [0, 1]$（标准二次方程），剔除落入圆内的子段、在交点处精确断开并保留圆外剩余子折线（丢弃总弧长 `< 2px` 的极短残渣点）；剩余的 $k \ge 1$ 段原位替换为独立纯矢量 `pen`（或老版 `hl`）对象，继承原 `color`、`bakedStrokeWidth`、`sharp`、`roff0` 并分配新唯一 `id`；若全段均被擦除则删除原对象。
  - **直线 `line` 与直带荧光笔 `hl`**：先对 `scale !== 1` 副本烘焙坐标与线宽，再按精确直线-圆交点裁剪为剩余 0 / 1 / 2 段子 `line` 或直带 `hl`（丢弃长度 `< 4px` 的残渣段，继承 `style`、`color`、`bakedStrokeWidth`、`seed`、`roff0`）。
  - **矩形 `rect`**：先烘焙 `scale` 与线宽，将四条边框展开为闭合折线 `[tl, tr, br, bl, tl]` 并执行精确圆裁剪；若闭合回路接缝（`tl`）未落入圆内且首尾两段端点重合，则无缝拼接为连续单段（擦开一条边仅产出 1 个完整 C 形而非裂成两段）；切出的剩余轮廓作为 `pen` 对象并标记 `sharp: true`（渲染时走尖锐折线 `M..L..` 配合 `.rect-clean` 保持 90° 直角不圆化）。
  - **椭圆 `ellipse`**：先烘焙 `scale` 与线宽，按椭圆周长每 `~3px` 高密度采样（`64 ~ 180` 段）展开为闭合折线并执行精确圆裁剪与首尾接缝无缝拼接，保留下来的光滑矢量弧段作为 `pen`（`sharp: true`）对象，依然支持后续任意次再擦除、选择平移缩放与无损导出。
  - **箭头 `arrow`**：先烘焙 `scale` 与线宽，拆分处理箭尖与箭杆：
    - 判定箭尖（实心三角或手绘两翼尖端）是否与橡皮圆相交：
      - 若**未碰到箭尖**而仅截断箭杆：若靠近箭尖一侧仍留有箭杆残段，则该残段继续作为完整 `arrow`（仅起点 `from` 缩短至断点），远离箭尖的尾段则转为 `line`；若箭杆全被擦光但箭尖未碰，按有效残长保留或移除；
      - 若**擦到了箭尖**：箭尖消失，箭杆经圆裁剪后保留下来的有效残段转为 `line`（擦掉箭头尖端只剩箭杆直线）。
  - **其余非线框整体语义图元（`step`、`note`、`ruler`、`loupe`）**：按 `hitTestCircle` 精确碰撞移除。
- **单手势原子撤销事务（`replace`）**：
  - 从橡皮擦 `mousedown` 开始至 `mouseup` 结束记为一次擦除手势（记录手势开始前画布初始对象快照表 `origById`）；
  - **全路径前置幂等结算**：除正常 `mouseup` 外，凡在手势进行中触发 `window.blur`、切回 `view` 模式、`undo()`、`redo()`、`clear` 或 `selectTool()`，均须先幂等调用 `finishEraserGesture()` 结算提交当前手势，杜绝 `origById` 快照与变更后的 `items` 错位破坏历史栈；
  - 手势期间无论连续拖擦多少帧、擦除多个对象或把一条笔迹多次切段，均只在手势结束时汇总本次净变化：`removed`（本次被删除或被切分的原始对象及其手势前原始索引，按原 `index` 升序排列）与 `added`（松手时画布中最终保留的新增切分片段及其最终索引，按最终 `index` 升序排列），提交 **1 条原子 `replace` 事务**（无变化则不入栈）；
  - 单次按 `Ctrl+Z` 即完整复原整次拖擦手势前的全部原始笔迹，按 `Ctrl+Y` 一键重做整次擦除，且不拷贝画布上未受影响的无关对象或大 `loupe` 快照。

### 5.3 控制点形态、右上角圆圈红叉与拖拽规则

当某对象被选中时，`#selection-svg` 渲染蓝色主选框（`#2589ff`，线宽 `1.5 / zoom` 抵消画布缩放）、白色圆心蓝边控制柄（视觉半径 `4.5 / zoom`，点击热区 `9 / zoom`），以及**位于元素右上角外侧的「圆圈红叉（`.sel-delete`）」删除按钮**：
- **圆圈红叉样式与定位（`WADrawGeom.getSelectionSpec` 统一求解）**：
  - 实心红圆（`#e5484d`，悬停 `#dc2626`，白色细外描边，视觉半径 `9 / zoom`，点击热区 `11 / zoom`）配居中白色交叉 `×`；
  - 框型对象定位在右上角顶点外侧偏移 `(+14 / zoom, -14 / zoom)`（旋转便签基于旋转后右上顶点外移），两点线型对象定位在包围盒右上角外侧偏移 `(+14 / zoom, -14 / zoom)`（若与某端点距离过近则沿右上方向额外外推，绝不与控制柄重叠）；
  - 点击红叉按钮立即删除该选中对象并压入 `del` 事务，阻止触发平移或手柄拖拽。

| 对象类型 | 选框形态 | 控制点配置 | 拖拽控制点行为 |
| --- | --- | --- | --- |
| `line`、`arrow`、新版 `hl` | 仅高亮细指引线（无冗余外框） | **2 个端点柄**（`start`、`end`） | 拖哪端改哪端坐标；`line`/`arrow` 按 `Shift` 吸附 45°；`hl` 保持近水平自动拉平 |
| `rect`、`ellipse`、`ruler` | 虚线外框 | **8 向控制点**（`nw,n,ne,e,se,s,sw,w`） | 拖边单轴调整，拖角双轴调整；按 `Shift` 锁正方形/正圆；支持反向越过对边翻转（最小边保护 `8px`） |
| `pen`、老版 `hl` | 虚线包围盒 | **8 向控制点** | 按新旧包围盒比例重算所有 `points`（最小尺寸保护 `8px`）；拖角按 `Shift` 等比缩放 |
| `step` | 紧贴圆周虚线框 | **4 角等比控制点** | 按鼠标到圆心距离调整 `radius`（范围 `10 ~ 36px`） |
| `stamp`、`loupe` | 虚线外框 | **4 角恒等比控制点** | 始终保持 `natW / natH`（或 `w / h`）等比缩放，对角锚定防跳动，最小边 `16px` |
| `note` | 跟随旋转角的虚线框 | **4 角等比字号柄 + 右中（`e`）宽度柄** | 拖四角按比例调节 `size`（`10 ~ 80px`）并同步缩放 `maxWidth`；拖右中柄调节 `maxWidth`（`80 ~ 960px`）自由控换行；双击便签立即进入文字编辑态 |

### 5.4 带 `scale !== 1` 对象的编辑烘焙规则（`WADrawGeom.bakeItemScale`）

- **纯拖拽平移（Move）**：不烘焙 `scale`，直接给对象坐标加 `(dx, dy)`，与 `test/browser-itemzoom.cjs` 行为完全一致。
- **拖拽控制点调整几何（Handle Resize）**：
  - 按下控制柄瞬间记录对象完整 `beforeSnapshot`（含原 `scale`）；
  - 若 `item.scale` 存在且 `Math.abs(item.scale - 1) > 1e-4`，调用 `bakeItemScale(item, measuredBox)` 将中心缩放一次性烘焙进真实逻辑坐标并将 `item.scale = 1`：
    - `from`/`to` 类（`line`/`arrow`/`rect`/`ellipse`/`hl`/`ruler`）：绕 `(from+to)/2` 缩放两端点；
    - `points` 类（`pen`/老 `hl`）：绕点集包围盒中心缩放所有点；
    - `step`：`radius = clamp(radius * scale, 10, 36)`（圆心不变）；
    - `stamp` / `loupe`：绕中心缩放 `w, h` 并更新左上角 `(x, y)`（`loupe` 换算回 `w, h`）；
    - `note`：同步缩放 `size = clamp(Math.round((item.size || 19) * scale), 10, 80)` **与** `maxWidth = clamp(Math.round((item.maxWidth || 340) * scale), 80, 960)`，并按实测包围盒中心与缩放比例更新 `(x, y)`，避免放大型便签首次拉角烘焙时撞上默认 `340px` 宽度突然折行跳动！
  - 松开手柄时把 `{ op: 'update', id, before: beforeSnapshot, after: clone(item) }` 压入 Undo 栈，`Ctrl+Z` 一键完整还原烘焙前的坐标与 `scale`。

### 5.5 选中态快捷交互与同步刷新

- **方向键微调**：选中态（非编辑便签）按 `↑ ↓ ← →` 平移 `1px`，按 `Shift + 方向键` 平移 `10px`，压入带 `mergeKey: 'nudge:' + id` 的 `update` 事务（400ms 内同对象连续微调自动合并为 1 条撤销步）。
- **删除**：点击选中元素右上角「圆圈红叉」或按 `Delete` / `Backspace`（非编辑便签），删除选中对象并清除选中态。
- **退出层次（`Esc`）**：编辑便签或 `#step-num-input` 中 → 退出本次编辑；打开了清空确认气泡（`#clear-confirm`）→ 关闭确认气泡；`regionShotArm === true` → 取消框选截图并移除 `region-shot-armed` 复原光标；存在选中对象 → 首次 `Esc` 清除选中态（保留涂鸦模式）；无选中对象 → 正常发送 `exit-draw` 退出涂鸦模式。（注：普通绘图工具画完图形后**不自动选中**，保持单次 `Esc` 即可退出涂鸦的原有直觉与测试兼容。）
- **选框与按钮联动刷新**：凡触发 Undo、Redo、白板扩纸（`shiftAllItems`）、白板/贴图缩放（`onZoomChanged`）、窗口 `applyRegions`、`wheelMode === 'zoom'` 单对象滚轮缩放、便签悬停滚轮改字号或对象被删除时，必须同步调用 `selectionLayer.refresh()`（若选中对象已不存在则自动清除）与 `syncHistoryButtons()`。

---

## 6. 工具栏布局与响应式宽度预算

### 6.1 布局结构：「全工具主胶囊 `#toolbar` + 按需上下文副栏 `#sub-toolbar`」

将全部绘图工具整合至主条并将 `#colors`/`#eyedropper` 迁入按需副栏后，主条大幅瘦身且四档响应式余量充裕：

1. **主胶囊条 `#toolbar`（顶部 `top: 10px` 居中）**：
   - 工具区容纳完整工具：`select`（`V`）、`pen`（`1`）、**线条合并槽位**（保留 `data-tool="arrow"` 兼容旧测试与点击切回当前线条工具，鼠标悬停展开 `#arrow-popover` 浮层快速切换 `箭头 (2)` / `直线 (L)`，切换后主槽位图标同步显示当前工具并承接 `#tool-ink`）、**形状合并槽位**（保留 `data-tool="rect"` 兼容旧测试与点击切回当前形状，鼠标悬停展开 `#shape-popover` 浮层快速切换 `方框 (3)` / `椭圆 (O)`，切换后主槽位图标同步显示当前形状并承接 `#tool-ink`）、`hl`（`4`）、`note`（`5`）、`step`（序号气泡 `N`）、`eraser`（`6`）、`ruler`（`7`）、`loupe`（`8`）。
   - 动作区容纳：`shot`、`undo`、`redo`、`clear`（点击非空画布在按钮正下方弹出非阻塞二次确认气泡 `#clear-confirm`，含「取消」与红色「确认清空」）、`more-toggle`、`done`、`board-close`。
   - **禁用态样式红线（兼容 `test/e2e-toolbaranim.js`）**：`#undo`、`#redo` 等按钮在禁用态（`:disabled`）仅设置 `opacity: .36; cursor: default;` 并将悬浮/按压动效限定在 `:not(:disabled):hover` / `:not(:disabled):active`，**严禁对 `:disabled` 按钮设置 `pointer-events: none`**。
   - **分档阈值与像素核算**：`applyToolbarTier()` 使用 **`720 / 520 / 340`** 断点（`width >= 720 ? 'wide' : width >= 520 ? 'medium' : width >= 340 ? 'narrow' : 'tiny'`），并在 `init` 更新完 `surfaceKind` 后主动补调一次 `applyToolbarTier()`：

| 档位 | 视口宽度 | 主条可见项 | 按钮规格 | 实算最大主条宽（`window` / 含 `×` 白板） | `e2e-responsive-toolbar.js` 校验 |
| --- | --- | --- | --- | :---: | --- |
| `wide` | `≥ 720px` | 全部主条工具（含 `appName`、`select`、形状合并、`step`、`ruler`、`loupe`、`shot`、`undo`、`redo`、`clear`、`done`） | 按钮 `28px`，`gap: 2px`，`#app-name` `max-width: 96px` | `~540~634px` / `~570px` | 900px `fits = true`，`appNameVisible = true`，`!moreVisible` |
| `medium` | `520 ~ 719px` | 隐藏 `appName`，保留全部工具与动作按钮 | 按钮 `26px`，`gap: 1px` | `~478px` / `~505px`（`< 520px`） | 600px `fits = true`，`!appNameVisible` |
| `narrow` | `340 ~ 519px` | `wheel-mode` + `select` + 6 核心工具(`pen,arrow,rect(形状),hl,note,eraser`) + `undo` + `more-toggle` + `done`（`step`、`ruler`、`loupe`、`shot`、`redo`、`clear` 收进 `#more-panel`） | 按钮 `25px` | `~310px` / `~336px`（`< 340px`） | 420px `fits = true`，`moreVisible = true`，`coreVisible & undo & done` 全绿 |
| `tiny` | `< 340px` | 同 `narrow`（独立白板/贴图在 `tiny` 档将 `wheel-mode` 收入 `#more-panel` 给 `#board-close` 腾出空间） | 按钮 `24px`，`done` padding `0 6px`、`font-size: 12px` | `~292px` / `~292px`（`< 320px`） | 320px `fits = true`，`coreVisible & undo & done` 全绿 |

2. **按需上下文副栏 `#sub-toolbar`（位于主条下方 `top: 58px` 居中，独立胶囊）**：
   - **按需显隐规则**（`body.draw` 下仅当副栏包含至少 1 个可见属性分区时才添加 `.visible` 显示；否则自动收起保持画布清爽）：
     - `pen` / `hl` / `step`：显示「粗细/大小 4 档」+「颜色色板 `#colors` & 吸管 `#eyedropper`」；
     - `arrow` / `rect` / `ellipse` / `line` / `note`：显示「粗细/字号 4 档」+「颜色 & 吸管」+「规整/手绘风格」；
     - `eraser`：仅显示「对象 / 精确」橡皮模式切换；
     - `ruler`：仅显示「颜色 & 吸管」；
     - `loupe`：**隐藏副栏**；
     - `select`：**未选中对象时隐藏副栏**；选中对象后仅显示该对象支持的属性分区（选中 `stamp`/`loupe` 隐藏副栏；选中 `step` 额外显示序号微调 `−` / `#step-num-input` / `+`）。
   - **重要显示与穿透边界**：`#sub-toolbar`、`#shape-popover`、`#clear-confirm` 均**不加 `.hoverable` 类**；`body.view` 强制隐藏且 `pointer-events: none`；`body.shooting` 截图时全部强制 `visibility: hidden !important`。
   - **宿主事件排除清单同步**：`overlay/board-shell.js` 的 `surfaceEl` `mousedown`/`dblclick` 排除列表以及 `overlay/overlay.js` 的 `wheelMode === 'zoom'` 排除列表**必须**包含 `#sub-toolbar`、`#arrow-popover`、`#shape-popover`、`#clear-confirm`。
   - **窄窗折行自动去行首竖线**：`max-width: calc(100vw - 12px); flex-wrap: wrap;` —— 在 `320px` 等窄窗自然折行居中不溢出，并由 `syncSubToolbarSeps()`（联动 `ResizeObserver` 与 `window.resize`）检测折行后每行可见分区的 `offsetTop`，自动移除每行首个可见分区的 `.has-sep` 左侧分隔竖线，彻底杜绝换行开头多出孤立竖线。
   - **线条/形状悬停菜单 `#arrow-popover` & `#shape-popover`**：鼠标分别悬停主栏箭头按钮（`[data-tool="arrow"]`）与形状按钮（`[data-tool="rect"]`）时在按钮正下方展开（含 160ms 移出宽限防闪烁、两浮层互斥展开），分别提供 `箭头 (2)`/`直线 (L)` 与 `方框 (3)`/`椭圆 (O)` 快切；点击选项立即切换工具、更新对应主槽位图标与提示并关闭浮层。
   - **清空画布二次确认气泡 `#clear-confirm`**：点击非空画布的 `#clear` 按钮（无论在主条还是 `#more-panel` 中）时在按钮正下方（或视口顶部安全位置）浮出，含「取消」与红色「确认清空」两按钮；点击空白、按 `Esc`、切工具或退回 `view` 自动关闭。

### 6.2 快捷键映射与统一文本输入态防误触规则

定义统一输入态守卫 `isTextInputActive()`（`overlay.js` 与 `board-shell.js` 的 `Space` 抓手监听均同步使用）：
```js
const el = document.activeElement;
const editingText = !!(el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'));
```
以下快捷键仅在 `mode === 'draw'` 且 `!editingText` 时生效（在便签编辑或 `#step-num-input` 输入数字时，放行系统原生输入、删除、粘贴与文本撤销，不误切工具或误删对象）：

| 快捷键 | 行为 | 兼容与防误触要求 |
| --- | --- | --- |
| `1` ~ `8` | `pen`, `arrow`, `rect`, `hl`, `note`, `eraser`, `ruler`, `loupe` | **100% 保持原顺序**（`7` 必须为 `ruler`，兼容 `browser-itemzoom.cjs`）；需校验 `!e.ctrlKey && !e.metaKey && !e.altKey` |
| `V` / `L` / `O` / `N` | `select` / `line` / `ellipse` / `step` | 必须校验 `!e.ctrlKey && !e.metaKey && !e.altKey`（不拦截 `Ctrl+V` 等组合键） |
| `Ctrl+Shift+Z` / `Ctrl+Y` | 重做（Redo） | 需校验 `!e.altKey`，**`Ctrl+Shift+Z` 必须排在 `Ctrl+Z` 之前判断**，执行 `e.preventDefault()` |
| `Ctrl+Z` | 撤销（Undo） | 仅 `!e.shiftKey && !e.altKey` 时生效，执行 `e.preventDefault()`；编辑便签或数字框放行原生撤销 |
| `Ctrl+V` | 画布内粘贴图片贴片或文本便签 | 需校验 `!e.altKey` 并忽略 `e.repeat`（防长按连续写盘或与全局 `Ctrl+Alt+V` 串扰），执行 `e.preventDefault()`；文本输入态放行原生粘贴 |
| `Delete` / `Backspace` | 删除当前选中对象 | 仅选中态且 `!editingText` 生效 |
| `↑ ↓ ← →` / `Shift+方向键` | 选中对象微调 `1px` / `10px` | 仅选中态且 `!editingText` 生效，执行 `e.preventDefault()` |
| `Esc` | 退出文本编辑 → 取消框选截图 → 取消对象选中 → 退出涂鸦模式 | 逐级递进 |

> 注：滚轮切工具模式（`wheelMode === 'tool'`）按扩充工具序 `WHEEL_TOOLS = ['select', 'pen', 'line', 'arrow', 'rect', 'ellipse', 'hl', 'note', 'step', 'eraser', 'ruler', 'loupe']` 循环（实施时同步更新 `test/e2e-keywheel.js` 的工具循环顺序断言，详见 §10.3）；数字键 `1~8` 走独立常量 `NUMBER_TOOLS = ['pen', 'arrow', 'rect', 'hl', 'note', 'eraser', 'ruler', 'loupe']` 永不偏移。

---

## 7. Undo / Redo 命令栈（`src/draw-history.js`）

### 7.1 数据结构与 API

```js
const history = createHistory({ maxSteps: 100 });
```

每条历史记录（`entry`）均为深拷贝隔离的不可变纯数据快照：
- `{ op: 'add', item, index }`
- `{ op: 'del', item, index }`
- `{ op: 'update', id, before, after, mergeKey?, ts? }`
- `{ op: 'replace', removed: [{ item, index }], added: [{ item, index }] }`（用于精确/连续橡皮擦单手势原子回退与重做：Undo 时先移除 `added` 各 `id` 再按 `removed` 原 `index` 升序还原；Redo 时先移除 `removed` 各 `id` 再按 `added` 索引升序插回）
- `{ op: 'clear', items }`

核心方法：
- `push(entry)`：压入 `undoStack` 并清空 `redoStack`；若 `entry.mergeKey` 与栈顶 `update` 的 `mergeKey` 相同且 `entry.ts - top.ts <= 400`（如方向键微调或滚轮改便签字号），则仅合并更新栈顶 `after` 与 `ts`；超出 `maxSteps` 时丢弃最旧记录。
  - **兼容红线**：单条标注滚轮缩放（`wheelMode === 'zoom'`）**不设 `mergeKey`**，每次滚轮缩放独立入栈，完全匹配 `test/browser-itemzoom.cjs` 逐级 `Ctrl+Z` 还原断言。
- `undo(items)` → 返回 `{ changed, items, affectedId, op }`，并将记录移入 `redoStack`。
- `redo(items)` → 返回 `{ changed, items, affectedId, op }`，并移回 `undoStack`。
- `shiftAll(dx, dy, shiftFn)` → 白板拉左/上边扩纸平移所有坐标时，同步对 `undoStack` 与 `redoStack` 中全部事务（含 `replace` 的 `removed`/`added`）的快照坐标调用 `shiftFn(item, dx, dy)`。
- `reset()` / `canUndo()` / `canRedo()` / `counts()`。
  - 每次收到 `init`（含 `checkTitle` 窗口切换标签页、测试重载 fixture）必须调用 `history.reset()` 并清空 `selectedId`，彻底杜绝跨标签页串栈。

### 7.2 便签编辑与全操作历史事务分流规则

- **便签 `editNote(div, item, { isNew = false } = {})` 事务分流**：
  - `isNew === true`（用户刚点击画布新建空便签，尚未入历史栈）：提交时若 `text.trim()` 为空，静默移除 DOM 与 `items`、**不入栈也不标脏**；若非空，压入 `{ op: 'add', item: clone(item), index }` 并保存。
  - `isNew === false`（双击或调用 `editNote` 编辑已有便签，保持 `test/e2e-board.js` 直接调用 `editNote(div, item)` 兼容）：进入编辑前记录 `beforeSnapshot = clone(item)`；提交时若 `text.trim()` 为空，从 `items` 移除并压入 `{ op: 'del', item: beforeSnapshot, index }`；若文字有变动，压入 `{ op: 'update', id: item.id, before: beforeSnapshot, after: clone(item) }`；未变动则不入栈。
- **其余操作**：
  - 新画任意对象 / 粘贴贴片 / 粘贴文本便签 → `add`；
  - 右键删除 / `Delete` 删除 / 二级条删除 → `del`（保留原 `index`）；
  - 橡皮擦手势（对象擦除或精确局部擦除，从 `mousedown` 至 `mouseup` 合并为单步）→ `replace`（手势内未改变任何对象时不入栈）；
  - 选择拖移 / 非 `select` 模式下直接拖移 `.note` 或 `.loupe` / 控制点改几何（含 `scale` 烘焙）/ 改色 / 改粗细 / 切风格 / 改序号 / 便签滚轮改字号 / 单条滚轮缩放 → `update`；
  - 点击「清空」按钮 → `clear`（`Ctrl+Z` 完整救回全部对象，`Ctrl+Y` 重做清空）。

---

## 8. 画布内 `Ctrl+V` 粘贴图片与分片资产持久化

### 8.1 存储目录与命名约定

复用既有分片存储目录 `data/canvases/assets/`（测试模式下受 `WA_CANVAS_DIR` / `WA_TEST=1` 临时目录完全隔离，绝不污染仓库 `data/`）：
- 独立图片贴图底图：`assets/img_<ts>_<hex>.png`（已有，子项目 B）
- **画布内粘贴局部图片贴片（新增）**：`assets/item_<ts>_<hex>.png`

两类文件通过命名前缀 `img_` vs `item_` 清晰隔离，避免回收逻辑误删贴图底图。

### 8.2 `src/canvas-store.js` & `src/store.js` 新增 API 与回收安全边界

1. **`src/store.js`**：在原有 `{ load, save }` 基础上增补导出 `loadAll`（返回内部缓存的浅拷贝 `{ ...loadAllInternal() }` 防止调用方意外篡改），供启动资产 GC 汇总窗口标注引用的 `stamp.assetFile`（`main.js` 调用时须带 `typeof store.loadAll === 'function'` 守卫，兼容 `unit-shot-notifications.cjs` 的 `{}` stub）。
2. **`canvasStore.saveItemAsset(pngBuffer)`**：
   - 生成唯一文件名 `item_${Date.now()}_${randomBytes(3).toString('hex')}.png`，原子写入 `assets/<name>`，返回相对路径 `'assets/item_....png'`。
3. **`canvasStore.loadItemAssets(items)`**：
   - 遍历 `items`，收集所有 `type === 'stamp' && typeof it.assetFile === 'string'` 的唯一 `assetFile`（严格校验正则 `/^assets\/item_[a-zA-Z0-9_-]+\.png$/`，拒绝任何 `..` 或越权路径），读取磁盘 PNG 转 `data:image/png;base64,...`，返回 `{ [assetFile]: dataURL }`；磁盘文件不存在时跳过该 key（渲染层展示缺失占位）。
4. **`canvasStore.extractItemAssetFiles(items)`**：
   - 纯函数，从任意 `items` 数组中提取全部引用的合法 `stamp.assetFile` 集合（`Set<string>`）。
5. **`canvasStore.filterPersistable(items)` 增强**：
   - 保持过滤 `type === 'loupe'`；
   - 对 `type === 'stamp'` 对象拷贝并剥离任何瞬态 `dataURL` 字段，确保磁盘 JSON 永不写入大块 base64；
   - `main.js` 的 `annotations-changed` 窗口标注分支同步改为先经 `canvasStore.filterPersistable(items)` 清洗后再传给 `store.save(o.storeKey, clean)`，杜绝 `loupe` 或瞬态字段渗入 `data/annotations.json`。
6. **`canvasStore.pruneOrphanItemAssets(extraReferencedFiles = [])` 与安全回收时机**：
   - 先校验 `assetsDir` 是否存在（首次启动尚无目录时直接安全返回 `0`，`itemsDir` 不存在时按空集合处理，绝不抛 `ENOENT`）；扫描 `assets/` 下所有匹配 `/^item_.*\.png$/` 的文件；
   - 汇总全部活跃引用集合：磁盘 `data/canvases/items/*.json` 中所有画布的 `stamp.assetFile` + 调用方传入的 `extraReferencedFiles`（包括 `store.loadAll()` 全部窗口标注的引用 + 所有当前打开中的 `boards` 和 `overlays` 内存 items 引用）；
   - 仅删除完全无引用的孤立 `assets/item_*.png`，绝不触碰任何 `assets/img_*.png` 底图。
   - **强数据安全红线**：**禁止**在 `saveBoard` 因白板被清空而自动调用 `deleteCanvas(id)` 时隐式触发 `pruneOrphanItemAssets`（否则用户清空含 `stamp` 的白板 350ms 后，按 `Ctrl+Z` 救回并在重启后会丢失图片！）。`pruneOrphanItemAssets` 仅在以下两个绝对安全时机执行：
     1. 应用启动完成 `restorePinnedCanvases()` 后异步执行一次（非 `WA_TEST` 模式，且带全部窗口标注与刚恢复的画布引用）；
     2. 未来子项目 C 用户显式点击「彻底删除历史画布」并关闭对应窗口后执行。

### 8.3 主进程与渲染层协同协议（统一 `ipcMain.on` + 依赖注入）

1. **样式与橡皮模式偏好同步及依赖注入**：
   - `settings.json` 新增键 `drawStyle`（`'clean' | 'sketch'`，默认 `'clean'`）与 `eraserMode`（`'object' | 'precision'`，默认 `'object'`）。
   - `createPinManager` 新增依赖注入选项 `getDrawStyle`（默认返回 `'clean'`）与 `getEraserMode`（默认返回 `'object'`），严守 `AGENTS.md` §4.2 不在 `src/` 顶层直接 `require('./settings')`。
   - `init` 载荷（`main.js` 的 `createOverlay`/`checkTitle` 与 `pinManager` 的 `spawnBoardWindow`）新增可选字段：
     - `drawStyle: getDrawStyle()`
     - `eraserMode: getEraserMode()`
     - `itemAssets: canvasStore.loadItemAssets(items)`
   - R → M：`draw-style-changed` `{ style }` → 校验为 `'clean' | 'sketch'` 后调用 `settings.set('drawStyle', style)`，并向所有已加载的 `overlays` 与 `boards` 广播 M → R `draw-style-updated` `{ style }`。
   - R → M：`eraser-mode-changed` `{ mode }` → 校验为 `'object' | 'precision'` 后调用 `settings.set('eraserMode', mode)`，并向所有已加载的 `overlays` 与 `boards` 广播 M → R `eraser-mode-updated` `{ mode }`。
2. **画布内粘贴（`Ctrl+V`）**：
   - R → M：`canvas-paste-request` `{ requestId, pointer, canvasSize }`
     - 渲染层仅在 `mode === 'draw'`、非 `e.repeat`、`!e.altKey` 且 `!isTextInputActive()`（对齐 §6.2 统一输入守卫，避免聚焦 `#step-num-input` 或编辑便签时被劫持）时拦截 `Ctrl+V` 并发送请求；
     - `pointer`（最近一次画布内鼠标位置，未记录则为 `null`）与 `canvasSize` **均统一为逻辑画布坐标**（独立白板/贴图先经 `toCanvasPt` 转换并取 `boardShell.getCanvasSize()`；窗口标注取视口坐标与 `{ width: innerWidth, height: innerHeight }`）。
   - M 处理（`handleCanvasPaste(sender, payload)`）：
     - 识别发送者窗口（`overlayOf(sender)` 或 `pinManager.findBySender(sender)`），取该窗口所在显示器的 `scaleFactor`（默认 `1`）；
     - 读 `clipboard.readImage()`：
       - 若非空：取物理像素 `sz = img.getSize()`，编码 `pngBuf = img.toPNG()`，调用 `canvasStore.saveItemAsset(pngBuf)` 写盘，换算逻辑尺寸 `logicalW = Math.max(16, Math.round(sz.width / dpr))`、`logicalH = Math.max(16, Math.round(sz.height / dpr))`，回传：
         `canvas-paste-result` `{ requestId, kind: 'image', assetFile, dataURL: 'data:image/png;base64,' + pngBuf.toString('base64'), natW: sz.width, natH: sz.height, logicalW, logicalH }`
       - 否则读 `clipboard.readText()`：
         - 若 `text.trim()` 非空：按最大 `2000` 字截断（对齐 `board-geom.js` 纯文本便签限制），回传 `canvas-paste-result` `{ requestId, kind: 'text', text: truncated }`
         - 否则回传 `canvas-paste-result` `{ requestId, kind: 'empty' }`
   - 渲染层收到 `canvas-paste-result`（须先做异步竞态守卫：校验 `requestId` 匹配当前待处理请求、仍处于 `mode === 'draw'` 且 `initSeq` 未变更，过时响应一律丢弃避免跨标签页或退出后错贴）：
     - **`kind === 'image'`**：
       - 将 `stampAssetMap.set(assetFile, dataURL)` 写入内存表；
       - 计算初始逻辑尺寸：若 `logicalW` 或 `logicalH` 超过当前逻辑画布的 `60%`，按原比例等比缩小至不超过 `60%`（且当原图本身大于 `24px` 时保证短边不低于 `24px`，极端长图保留原比例不拉扁）；
       - 计算落点：若 `pointer` 落在逻辑画布范围内则以 `pointer` 为中心，否则居中于逻辑画布，并钳制在画布可见范围内（连续多次在同一位置粘贴追加 `+16, +16` 阶梯错位）；
       - 创建 `stamp` 对象压入 `items` 与 Undo 栈，触发保存与缩略图标脏，**自动切到 `select` 工具并选中该新贴片**，底部提示 `已粘贴图片 · 可拖移或拉角缩放`。
     - **`kind === 'text'`**：
       - 在指针/画布中心创建采用当前 `drawStyle`、`color` 与当前字号档位的 `note`（设合理 `maxWidth = Math.min(480, Math.max(220, Math.round(canvasW * 0.72)))`），压入 Undo 栈并触发保存，**自动切到 `select` 工具并选中该新便签**方便用户立即拖移摆位或改色，底部提示 `已粘贴文字便签`。
     - **`kind === 'empty'`**：
       - 底部提示 `剪贴板为空，无法粘贴`。

---

## 9. 离屏导出保真度升级（`overlay/export-canvas.js`）

`WAExportCanvas.renderBoardPng(opts)` 新增可选参数 `stampAssets`（普通对象或 `Map`：`assetFile -> dataURL`），并按以下规则全面升级导出保真度：

1. **严格 5 层视觉对齐顺序**：
   - 第 1 层：底图（纯白 `#ffffff` 或 `bgImage` 无损原图）；
   - 第 2 层：`stamp` 局部图片贴片（从 `stampAssets` 读取原始高分辨率 `dataURL` 绘制，完整支持 `item.scale` 绕中心缩放，开启 `imageSmoothingEnabled = true`、`imageSmoothingQuality = 'high'`）；
     - **缺失容错**：若某 `stamp` 在 `stampAssets` 中缺失或解码失败，绘制轻量虚线灰色占位框后继续渲染其余图层，**绝不抛出异常导致整图退化为低清 `capturePage`**；
   - 第 3 层：`hlLayer` 荧光笔 SVG（`globalCompositeOperation = 'multiply'`，确保划在贴片上的荧光笔与屏幕一致透出下方文字）；
   - 第 4 层：`inkLayer` SVG（含 `pen`/`line`/`arrow`/`rect`/`ellipse`/`ruler`/`step`）：
     - SVG 内联 `<style>` 补充 `.arrow-head { stroke: none; }`、`.arrow-shaft { stroke-linecap: butt; }`、`.rect-clean { stroke-linejoin: miter; }`、`.step-label { stroke: none; font-family: 'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif; }` 与 `text { font-family: 'Segoe UI', 'Microsoft YaHei', system-ui, sans-serif; }`，结合 DOM 内联属性保证独立 SVG 100% 自包含；
   - 第 5 层：`loupe` 放大镜与 `note` 文字便签。
2. **自定义与双风格便签字体对齐**：
   - 导出前执行 `if (document.fonts && document.fonts.ready) await document.fonts.ready;` 确保字体度量准确；
   - `drawNote` 按 `item.style === 'clean'` 区分清晰无衬线体（`600 ${fontSize}px "Segoe UI", "Microsoft YaHei", system-ui, sans-serif`）与手写体（`600 ${fontSize}px "Ink Free", "Segoe Print", "Microsoft YaHei", cursive, sans-serif`）；
   - **深浅底图清晰度增强**：绘制文字前先做柔和对比色外描边（常规深色字配 `rgba(255,255,255,0.68)` 描边，亮度 `> 0.72` 的白/浅色字配 `rgba(24,24,27,0.48)` 描边，`lineWidth = Math.max(2, fontSize * 0.14)`，`lineJoin = 'round'`），再填充主体文字，还原屏幕 `.note` 的高可读性。
3. **高品质抗锯齿与超大尺寸安全保护**：
   - 全流程开启 `ctx.imageSmoothingEnabled = true` 与 `ctx.imageSmoothingQuality = 'high'`；
   - 引入导出像素上限常量 `MAX_EXPORT_EDGE = 8192`、`MAX_EXPORT_PIXELS = 33554432`（约 33.5M 像素，4K 为 8.3M 远低于上限），当极端超大原图或高倍缩放超出 Chromium Canvas 安全分配阈值时，自动按统一比例钳制 `outW`/`outH`，避免静默输出空白 PNG。
4. **缩略图与高清导出一致接入**：
   - `overlay.js` 的 `ensureBoardShell` 宿主 `getState()` 返回 `stampAssets`（内存表快照），`board-shell.js` 在调用 `renderBoardPng` 与 `renderThumbnail` 时自动透传，确保历史库缩略图与导出 PNG 均完整呈现粘贴贴片。

---

## 10. 测试与验证计划

严格遵循 TDD 与 `AGENTS.md` §5 回归基线要求：

### 10.1 新增纯 Node 单元测试

1. **`test/unit-draw-geom.js`**（纯 Node，直接 `require('../src/draw-geom')`）：
   - `clean` / `sketch` 双风格路径生成：`line`、`arrow`（实心箭尖坐标校验与短粗箭杆不戳穿缩进）、`rect`、`ellipse`、`step` 对比度配色、`Shift` 45° 吸附与正方形/正圆锁定；
   - 精准点命中（`hitTestItems`）：空心 `rect` 与 `ellipse` 仅边框命中（含扁椭圆斜边验证）、内部中心点不误命中；`line`/`arrow`/`pen`/`hl` 线段距离命中与容差缩放；`step` 实心圆命中；`note` 旋转反变换命中；带 `dy` 滚动偏移与 `scale` 对象的精准命中；
   - 双模式橡皮擦（`hitTestCircle` & `eraseItemWithCircle`）：空心框内部不误擦外框、`stamp` 受保护不被擦除、放大后笔迹外沿精确命中；精确模式下 `pen` 中段截断为 2 段、端点截短为 1 段、整段全擦删除、极短残渣清理、`line` 精确截断、带 `scale` 笔迹烘焙后精确裁剪；
   - 几何编辑：平移、端点拖移、8 向包围盒缩放（含反向翻转与最小边保护）、`pen` 折线比例缩放、`stamp` 四角恒等比缩放、`bakeItemScale` 对 `note`（同步 `size` + `maxWidth`）与图形的烘焙精度；
   - 序号递增 `nextStepNumber`（空画布、乱序、删尾、上限 `999` 边界）。
2. **`test/unit-draw-history.js`**（纯 Node，直接 `require('../src/draw-history')`）：
   - `add` / `del` / `update` / `replace` / `clear` 的连续 Undo → Redo 往返幂等性（含精确橡皮擦 1 笔拆成多段后单次 Undo 完整复原原笔、Redo 复现切分片段）；
   - 新操作压栈自动清空 `redoStack`；
   - `mergeKey` 400ms 窗口合并与无 `mergeKey` 滚轮缩放逐级独立入栈；
   - `shiftAll(dx, dy)` 同步修正 `undoStack` 与 `redoStack` 坐标（含 `replace` 事务）；
   - 超出 `maxSteps` 容量裁剪策略。
3. **扩展 `test/unit-canvas-store.js`**：
   - `saveItemAsset` 原子写盘与唯一命名；
   - `loadItemAssets` 正常水合、缺失文件降级、路径穿越拦截；
   - `filterPersistable` 自动剥离 `stamp.dataURL`；
   - `pruneOrphanItemAssets` 准确删除孤立 `item_*.png`、完整保留仍在画布/窗口标注引用的 `item_*.png` 且绝不误删 `img_*.png` 贴图底图；
   - 验证 `saveBoard` 清空白板删除分片时**不隐式删除** `assets/item_*.png`（保障清空后 `Ctrl+Z` 救回）。

### 10.2 新增 Electron E2E 测试

4. **`test/e2e-drawing-engine.js`**（`WA_TEST=1` + 独立 `WA_CANVAS_DIR`，并在 `require('../main')` 前参照 `test/e2e-board.js` 将 `settings.get`/`settings.set` 拦截至进程内临时 Map，杜绝本机旧配置干扰及污染仓库 `data/settings.json`）：
   - 白板进入涂鸦态：默认 `drawStyle === 'clean'`，验证二级属性条可见、直线(`L`)/椭圆(`O`)/序号(`N`)绘制与序号自动递增 ①→②→③；
   - 风格切换：`clean` ↔ `sketch` 切换触发持久化与广播；新建便签验证正体无倾斜 vs 手写体带倾斜；老存档无 `style` 字段保持 `sketch` 渲染；
   - 对象选择与编辑：切 `select` (`V`) 选中空心方框边框（验证点框中心不误中框而能点中框内元素）、拖移平移、拖控制点改尺寸/端点（含带 `scale` 烘焙）、选中后改色/改粗细/切风格、方向键微调、`Delete` 删除；
   - 双模式橡皮擦：默认 `object` 模式擦除整条笔迹；切 `precision` 模式（验证持久化与广播）擦过长 `pen` 中段将其切分为 2 段保留两端，且单次 `Ctrl+Z` 完整还原回原单条笔迹、`Ctrl+Y` 再次恢复 2 段；两种模式均保护底层 `stamp` 不被擦除；
   - 完整 Undo / Redo：验证新建/编辑/删除/清空的 `Ctrl+Z` 撤销与 `Ctrl+Y` / `Ctrl+Shift+Z` 重做，及 `#undo`/`#redo` 按钮禁用状态同步；
   - 画布内 `Ctrl+V` 粘贴图片：向系统剪贴板写入测试 PNG，在涂鸦态发送 `Ctrl+V`，验证 `assets/item_*.png` 落盘、`items` 仅存轻量 `assetFile`（无 base64）、`#stamps` 位于 `#canvas` 之下、自动选中新贴片、橡皮擦不误删 `stamp`、关闭重载后贴片完整水合恢复；
   - 离屏高清导出：在含 `stamp` 贴片 + 荧光笔 + `clean` 箭头 + `ellipse` + `step` 序号 + `clean` 便签的白板上触发 `WAExportCanvas.renderBoardPng`，校验导出 PNG 非空且尺寸/关键区域像素正确绘制（贴片像素、荧光笔叠加、实心箭头与气泡色块可见）；并验证缺失 `stamp` 资产时导出优雅降级不报错。

### 10.3 全量回归基线（合入 `dev` 前必全绿）

- 全部纯 Node 单元测试：`test/unit-*`（含 `node --expose-gc test/unit-shot-notifications.cjs`，确保 `main.js` 最小 `vm` 沙箱零报错）
- 全部既有 + 新增 Electron E2E 测试：
  - `test/e2e-drawing-engine.js`（新增）
  - `test/e2e-responsive-toolbar.js`（关键校验：900/600/420/320px 四档工具条零溢出）
  - `test/e2e-keywheel.js`（同步更新 `wheelMode === 'tool'` 扩充工具循环断言并验证通过）
  - `test/e2e-eraser.js`、`test/e2e-toolbaranim.js`、`test/e2e-tabswitch.js`（专项回归：双模式橡皮擦、`#undo` 禁用态命中、切标签页历史栈重置与单点笔迹）
  - `test/e2e-snip-pin.js`
  - `test/e2e-board.js`
  - `test/e2e-hotkeys-ui.js`
  - `test/e2e-menu.js`
  - `test/e2e-shot-ui.js`
- 并在合入 `dev` 前同步更新 [docs/ROADMAP.md](../../ROADMAP.md) 与 [AGENTS.md](../../../AGENTS.md) §5 测试基线。
