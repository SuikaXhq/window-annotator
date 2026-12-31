# 界面主题切换、截图选区操作栏改版与 Win32 GDI 原生抓屏设计规格

- **日期**：2026-12-31
- **分支**：`feat/simple-theme-snip-gdi`
- **基线版本**：v2.0.0（`dev`）

---

## 1. 背景与目标

本轮优化聚焦三项高频使用体验与稳定性痛点：

1. **界面主题切换（简洁风 ↔ 液态玻璃）**：部分用户偏好类似 Snipaste 的清爽扁平界面，希望去除液态玻璃的斜光高光条、重度模糊与果冻横向弹性动画，同时保留原版「液态玻璃」主题可随时切换。
2. **截图选区操作栏改版**：优化选区确认后的悬浮操作栏信息层级与肌肉记忆——「贴图」与「保存」仅保留图标不加文字标签，「复制」移至最右侧改为醒目绿色按钮。
3. **根治 Windows 截图 DXGI 报错**：修复部分 Windows 显卡/驱动/多屏/静态画面场景下 `desktopCapturer` 触发 Chromium WebRTC DXGI Desktop Duplication 报错：
   - `Failed to capture 5 frames within 500 milliseconds.`
   - `DxgiDuplicatorController failed to capture desktop, error code Duplication failed`

---

## 2. 范围边界（含 YAGNI 排除项）

### 本次纳入
- **全局 UI 主题切换**：`simple`（Snipaste 经典浅白简洁风，新默认）与 `glass`（原版液态玻璃），持久化到 `settings.json`，托盘菜单实时一键切换并热更新全部已打开界面（窗口标注、悬浮白板、图片贴图、截图选区栏、托盘自绘菜单）。
- **截图选区操作栏改版**：重构 `snip/snip.html` 与 `snip/snip.css` 操作栏顺序与视觉风格，两套主题均生效，保留全部既有快捷键与双击行为。
- **Win32 GDI 原生抓屏引擎**：基于现有 `koffi` 扩展 `src/win32.js` 并新增 `src/screen-capture.js`，覆盖区域截图（`src/snip-manager.js`）、窗口标注整窗截图、画布内右键框选区域截图与放大镜（`main.js` `captureRegion`），实现 GDI 优先 + `desktopCapturer` 自动兜底双引擎。

### YAGNI 排除项
- 不引入第三方原生抓屏 C++ 插件或新 npm 依赖（仅复用已有 `koffi` 绑定系统 `gdi32.dll` / `user32.dll`）。
- 不做自定义色板编辑器或三套以上皮肤（仅提供「简洁风」与「液态玻璃」两套高完成度主题）。
- 历史画布库（`history/`）与快捷键设置窗（`settings/`）本身已采用跟随系统的现代清爽扁平卡片风，本次不额外改版其独立外观。

---

## 3. 设计详情

### 3.1 界面主题切换（`simple` ↔ `glass`）

#### 数据模型与持久化
- 配置键：`settings.uiTheme`，合法枚举值为 `'simple'` | `'glass'`。
- 默认值：`'simple'`（Snipaste 经典浅白简洁风）。
- 归一化函数：`normalizeUiTheme(v) => (v === 'glass' ? 'glass' : 'simple')`。

#### 零回归兼容约定
- `overlay/overlay.html` 初始静态 `<body>` **不硬编码** `data-theme="simple"`（缺省保持原有液态玻璃规则），从而 100% 保护直接加载 `overlay.html` 而不发 `init` 的渲染测试（如 `test/e2e-toolbaranim.js` 的胶囊压缩 `scaleX` 与 `tool-ink` 落位断言）。
- 主进程在所有画布窗口（窗口标注、悬浮白板、图片贴图）发送 `init`、截图选区窗发送 `snip-init`、托盘菜单发送 `menu-state` 时统一携带 `uiTheme` 字段。
- 切换主题时，主进程通过现有 `ipcMain.on` 通道处理并在持久化后广播 `ui-theme-updated`（载荷 `{ theme: 'simple' | 'glass' }`）至：
  1. 全部窗口标注浮层 `overlays`；
  2. 全部悬浮白板与图片贴图 `pinManager.broadcast('ui-theme-updated', { theme })`；
  3. 活跃中的区域截图选区窗 `snipManager.setTheme(theme)`；
  4. 托盘自绘菜单通过 `refreshTrayState()` 刷新 `menu-state`。

#### 切换入口
- **托盘自绘菜单**（`tray-menu/menu.html`）：在「快捷键设置…」下方增加「界面主题」行（`data-action="toggle-ui-theme"`），右侧副标实时显示当前主题名称（`简洁风` / `液态玻璃`）。点击该行时**不立即隐藏托盘菜单**，以便用户即时预览菜单本身与桌面工具栏的热切换效果。
- **托盘原生兜底菜单**（`main.js` `buildTrayMenu()`）：同步提供「界面主题：简洁风（点击切换液态玻璃）」/「界面主题：液态玻璃（点击切换简洁风）」切换项。

#### 「简洁风（`data-theme="simple"`）」视觉规格
- **设计语言**：对标 Snipaste 经典浅白扁平工具栏——高对比、利落方圆角、清爽克制、无毛玻璃模糊、无斜光折射、无果冻横向过冲弹性变形。
- **主工具栏 (`#toolbar`)**：
  - 纯净浅白底 `#ffffff`、`1px solid #d4d7de`、圆角 `6px`、单层轻阴影 `0 3px 12px rgba(0,0,0,.14), 0 1px 3px rgba(0,0,0,.08)`、禁用 `backdrop-filter`；
  - 工具按钮深灰图标 `#333842`、方圆角 `4px`、悬停 `#ebedf2`；
  - 选中态 `#tool-ink` 为清爽浅蓝底 `rgba(22, 119, 255, .13)` + `1px solid rgba(22, 119, 255, .28)`、`border-radius: 5px`，选中按钮文字/图标高亮 `#1677ff`；
  - 「完成」按钮 `#done` 采用清爽绿色主按钮（`#16a34a`，悬停 `#15803d`，白字，圆角 `4px`），保持横排单行 `white-space: nowrap`；
  - 入场/退场动画替换为 120ms 轻淡入微位移（`simple-toolbar-in` / `simple-toolbar-out`，仅 `opacity` 与 `translateY(-4px -> 0)`，无 `scaleX` 拉伸），`animationend` 正常触发后对齐 `#tool-ink`；主题热切换时下一帧自动重算 `placeInk(false)` 与 `syncSubToolbarSeps()`。
- **上下文副栏 (`#sub-toolbar`)、线条/形状悬停菜单 (`.tool-popover`)、清空确认 (`#clear-confirm`)、更多面板 (`#more-panel`)**：
  - 统一浅白面板 `#ffffff` + `1px solid #d4d7de` + `border-radius: 6px` + 轻投影；
  - 粗细圆点深灰 `#333842`（激活态蓝底蓝点），分段控件浅灰槽 `#eef0f4` 配白底蓝字激活块，白色/浅色色块内描暗边保证浅底可见。
- **轻量提示胶囊与入口 (`#bind-badge`、`#ink-badge`、`#shot-toast`、`#board-hud`、`#chip`)**：
  - 统一切换为浅白底深字细边框样式，保持与工具栏一致的清爽视觉。
- **托盘自绘菜单 (`tray-menu/menu.html`)**：
  - `body[data-theme="simple"] .menu` 去除 `::before` 磨砂颗粒与多层渐变，改为纯白实底 `#ffffff`、`1px solid #d4d7de`、`border-radius: 6px`，严格保持 `body { padding: 0 }` 与无外伸 `box-shadow`（满足 `test/e2e-menu.js` 无裁切底板校验）。
- **截图选区界面 (`snip/snip.css`)**：
  - `body[data-theme="simple"] #action-bar` 改为浅白扁平卡片（`#ffffff`、`1px solid #cfd4dd`、`border-radius: 5px`、无 `backdrop-filter`），图标深灰 `#333842`，悬停 `#e8ecf2`，分隔线 `#e2e5ec`；`#size-badge` 与 `#magnifier` 收敛圆角保持高对比深底白字（兼顾亮色与暗色桌面背景可读性）。

---

### 3.2 截图选区操作栏改版（`snip/snip.html` & `snip/snip.css`）

#### 按钮排布与标签
从左到右固定顺序：
1. **贴图按钮**（`data-action="pin"`）：仅保留图钉 SVG 图标，**不显示文字 label**；`title="贴图到桌面 (Enter / 双击选区)"`，`aria-label="贴图到桌面"`；紧凑纯图标按钮（`28×28px`）。
2. **保存按钮**（`data-action="save"`）：仅保留软盘 SVG 图标，**不显示文字 label**；`title="保存 PNG 并复制 (Ctrl+S)"`，`aria-label="保存 PNG"`；紧凑纯图标按钮（`28×28px`）。
3. **分隔竖线**（`.act-sep`）。
4. **取消按钮**（`data-action="cancel"`）：仅保留叉号 SVG 图标；`title="取消截图 (Esc)"`，悬停变红 `#e5484d` 白字。
5. **复制按钮**（`data-action="copy"`，**位于最右侧**）：醒目绿色主按钮（`#16a34a`，悬停 `#15803d`，白色复制图标 + 白色「复制」文字），`title="复制到剪贴板 (Ctrl+C)"`。

#### 交互兼容性
- 保持原有 `data-action`（`pin` / `save` / `cancel` / `copy`）与全部键盘/鼠标快捷键不变：`Enter` 或双击选区贴图、`Ctrl+S` 保存、`Ctrl+C` 复制、`Esc` 或右键取消。

---

### 3.3 Win32 GDI 原生抓屏与双引擎回退

#### 根因与架构
Chromium `desktopCapturer.getSources` 在 Windows 上默认启用 DXGI Desktop Duplication，遇到双显卡切换、外接副屏路由、硬件视频/游戏叠加或静止屏幕无新帧提交时易超时返回 `Failed to capture 5 frames within 500 milliseconds / Duplication failed`。

本次采用「**原生 Win32 GDI `BitBlt` 优先 + `desktopCapturer` 自动兜底**」双引擎架构：

1. **`src/win32.js` 新增 `captureScreenBitmap(physX, physY, physW, physH)`**：
   - 使用已有 `koffi` 绑定 `user32.dll` (`GetDC` / `ReleaseDC`) 与 `gdi32.dll` (`CreateCompatibleDC` / `CreateCompatibleBitmap` / `SelectObject` / `BitBlt` / `GetDIBits` / `DeleteObject` / `DeleteDC`)。
   - 调用 `BitBlt(..., SRCCOPY | CAPTUREBLT)`（`0x40CC0020`），确保一并抓取 `WS_EX_LAYERED` 分层透明窗口（窗口标注浮层、悬浮白板与图片贴图均所见即所得）。
   - 使用 40 字节 `BITMAPINFOHEADER`（`biBitCount = 32`、`biCompression = BI_RGB`、**`biHeight = -h` 负值 top-down 扫描行**）配合 `GetDIBits` 读取 32-bit BGRA 像素缓冲。
   - **Alpha 通道归一化**：将所有像素的 Alpha 字节（索引 `3, 7, 11, ...`）强制置为 `0xFF`，修复 GDI 输出 Alpha=0 导致 `nativeImage.createFromBitmap` 全透明变黑的问题。
   - **`finally` 严格句柄释放**：逆序还原 `SelectObject` 并释放 `hBmp`、`memDC`、`screenDC`，保证零 GDI 句柄泄漏。
   - 返回 `{ buffer, width, height }`，异常或参数非法返回 `null` 或抛错。

2. **新增 `src/screen-capture.js`（工厂依赖注入，严禁顶层 `require('electron')`）**：
   - `createScreenCapture({ win32, desktopCapturer, nativeImage, screen, shotGeom, preferGdi })`
   - **物理坐标换算**：优先使用 `screen.dipToScreenRect(null, dipRect)` 精确应对 Windows 异构多屏 DPI 起点偏移，不可用时按 `scaleFactor` 折算。
   - **策略路由**：
     - Windows 正式运行态（`process.platform === 'win32' && !isTest`）：`preferGdi = true`，优先走 GDI 抓屏（整屏 ~15ms、局部选区/放大镜 ~2ms，完全规避 DXGI 报错与日志刷屏）；若 GDI 不可用或抛错/空图，自动无感回退 `desktopCapturer`。
     - 测试态（`WA_TEST === '1'`）或显式 `preferGdi = false`：优先走 `desktopCapturer`（兼容既有测试通过 mock `desktopCapturer.getSources` 注入确定性图像）；若 `desktopCapturer` 抛错或返回空图，自动回退 GDI。
   - **统一对外接口**：
     - `captureDisplays(displays)` -> `Promise<Map<displayId, { display, image }>>`（供 `src/snip-manager.js` 多屏区域截图使用）。
     - `captureRegionRect(disp, screenRect, thumbScale)` -> `Promise<NativeImage>`（供 `main.js` `captureRegion` 使用，直接 `BitBlt` 目标矩形做显示器物理边界钳制，免全屏抓图再裁剪，大幅提速放大镜与局部截图）。

3. **主进程与管理器集成**：
   - `main.js` 创建 `screenCapture` 实例并传入 `createSnipManager` 与 `captureRegion()`；
   - `src/snip-manager.js` 支持可选参数 `screenCapture` 与 `getUiTheme`；若未传 `screenCapture`（如既有单测只传 `desktopCapturer`），保持既有 `desktopCapturer` 路径零退化；提供 `setTheme(theme)` 实时通知活跃选区窗。

---

## 4. IPC 通道与配置变更汇总

| 类型 | 名称 | 载荷 / 说明 |
| --- | --- | --- |
| 配置项 | `settings.uiTheme` | `'simple'`（默认）\| `'glass'` |
| 主 → 渲染 | `init`（增量字段） | 新增 `uiTheme: 'simple' \| 'glass'` |
| 主 → 渲染 | `snip-init`（增量字段） | 新增 `uiTheme: 'simple' \| 'glass'` |
| 主 → 渲染 | `menu-state`（增量字段） | 新增 `uiTheme: 'simple' \| 'glass'` |
| 主 → 渲染 | `ui-theme-updated` | `{ theme: 'simple' \| 'glass' }`，热更新所有画布与选区窗 |
| 渲染 → 主 | `tray-action`（新增动作） | `'toggle-ui-theme'`，切换主题并持久化广播 |

---

## 5. 测试与验证计划

1. **新增单元测试 `test/unit-screen-capture.js`**（严格 TDD 先红后绿）：
   - `preferGdi: true` 时优先调用 `win32.captureScreenBitmap`、完全不触发 `desktopCapturer`；
   - GDI 失败或返回空时自动回退 `desktopCapturer`；
   - `preferGdi: false` 且 `desktopCapturer` 抛出 DXGI `Duplication failed` 时自动回退 GDI；
   - `captureRegionRect` 物理坐标钳制与 `dipToScreenRect` 异构 DPI 换算正确；
   - 真实 Windows 桌面调用 `win32.captureScreenBitmap(0, 0, 64, 64)` 返回非空 32-bit BGRA 缓冲且所有像素 Alpha 为 `255`、连续调用不抛错无泄漏。
2. **扩展既有测试**：
   - `test/unit-snip-manager.js`：补充 `screenCapture` 注入与 `uiTheme` 透传/`setTheme` 热广播用例；
   - `test/e2e-snip-pin.js`：验证截图操作栏按钮顺序 `[pin, save, cancel, copy]`、贴图与保存仅含图标无文字标签、复制位于最右侧且为绿色主按钮、主题切换热更新生效；
   - `test/e2e-menu.js`：验证托盘菜单新增「界面主题」行、显示当前主题、点击派发 `toggle-ui-theme`、`data-theme="simple"` 仍满足无外伸阴影与无透明外边距约束；
   - `test/e2e-responsive-toolbar.js`：补充 `data-theme="simple"` 下 900/600/560/420/320px 响应式适配与「完成」按钮横排不溢出校验；
   - `test/e2e-toolbaranim.js`：确认零退化通过。
3. **全量基线回归**：运行 `AGENTS.md` §5 规定的全部 `test/unit-*` 与全部 12 项核心 Electron E2E 测试。
