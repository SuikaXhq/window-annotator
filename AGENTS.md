# 项目开发规范（AGENTS.md）

本文件放置于仓库根目录，Antigravity 与其他兼容 Coding Agent 会自动加载并全程遵循。

---

## 1. 文档驱动开发（Doc-Driven Development）

1. **先读文档再动手**：开始任何需求或修改前，先阅读 [docs/ROADMAP.md](docs/ROADMAP.md) 及对应子项目的设计规格（`docs/superpowers/specs/*.md`）和实施计划（`docs/superpowers/plans/*.md`），严格按照文档中约定的目标、范围边界（含 YAGNI 排除项）、数据模型与接口契约实现。
2. **新功能先写规格**：启动新子项目或较大功能模块前，必须先补充并确认对应的设计规格与实施计划，再进入编码阶段。
3. **禁止无依据越界改动**：未经需求确认与文档约定，不擅自引入重型依赖或提前实现后续子项目范围的内容。

---

## 2. 功能与接口变更必须同步更新文档

凡涉及以下任一变化（包括修 Bug 引起的设计/行为调整），**必须在同一分支提交前同步更新对应文档，禁止代码与文档漂移**：

- **子项目状态、功能增删或路线调整** → 更新 [docs/ROADMAP.md](docs/ROADMAP.md)
- **交互行为、几何公式、存储格式/目录布局、模块职责、IPC 通道及载荷、快捷键定义** → 更新对应 `docs/superpowers/specs/*.md`
- **新增或变更的测试命令与验证项** → 同步反映在规格文档的测试章节
- **发版打 Tag 前** → 在 [CHANGELOG.md](CHANGELOG.md) 顶部补充对应版本章节 `## [x.y.z] - YYYY-MM-DD`，CI 会自动提取作为 GitHub Release 正文

---

## 3. Git 分支与合并流程

1. **一功能一分支**：
   - 禁止直接在 `main` 或 `dev` 分支上进行功能开发。
   - `dev` 为日常开发集成分支，`main` 为稳定发布主支。每个独立功能或子项目均需从最新 `dev` 切出新分支开发，分支命名遵循：
     - 功能开发：`feat/<subproject-or-topic>`（如 `feat/subproject-a-whiteboard`、`feat/subproject-b-snip-pin`）
     - 问题修复：`fix/<topic>`
     - 纯文档维护：`docs/<topic>`
2. **测试通过后合入 `dev`**：
   - 分支开发完成后，必须先跑通对应单元测试、Electron E2E 测试及既有核心回归测试，确认无退化且工作区无测试临时产物残留，方可合并回 `dev` 分支并同步推送远程。
   - 未经完整测试验证的分支不得合并到 `dev` 或 `main`；阶段性稳定后再由 `dev` 合并至 `main`。
3. **小步清晰提交**：按「文档 / 核心逻辑与单测 / 界面集成 / E2E 测试 / 修复」拆分提交，提交信息清晰说明目的。

---

## 4. 工程架构与兼容性红线

1. **语言与注释**：所有文档、回复以及新增/修改的代码注释一律使用简体中文；代码标识符、文件路径、CLI 参数与技术术语保持原文。
2. **主进程模块依赖注入**：
   - `src/` 下业务模块禁止在顶层直接 `require('electron')` 或执行 OS/磁盘 I/O，统一通过工厂函数注入依赖（如 `createCanvasStore`、`createHotkeys`、`createPinManager`）。
   - 主进程 IPC 统一使用 `ipcMain.on`（禁止在模块顶层调用 `ipcMain.handle`），保证 `test/unit-shot-notifications.cjs` 的最小 `vm` 沙箱可稳定加载 `main.js`。
3. **渲染层共享与零回归**：
   - `overlay/` 辅助模块使用 IIFE 封装并挂载全局命名空间（如 `window.WAExportCanvas`、`window.WABoardShell`），禁止在全局作用域声明与 `overlay.js` 同名的变量，禁止独立重复监听 `init`/`mode`。
   - `overlay.html` 默认保持 `data-surface="window"`，白板/贴图专属控件在 `window` 模式下必须完全隐藏，避免破坏既有渲染测试（如 `test/browser-itemzoom.cjs`、`test/e2e-responsive-toolbar.js`）。
4. **测试数据隔离**：
   - `WA_TEST=1` 下必须隔离分片存储目录（支持 `WA_CANVAS_DIR` 覆盖，默认落到进程临时目录）并跳过启动自动恢复桌面画布，严禁测试向仓库 `data/` 残留脏数据。
5. **Windows Electron 透明无边框窗口经验红线**：
   - 卡片填满窗口（`PAD = 0`），用 `inset` 阴影代替外伸阴影与占用内容区的 `border`。
   - `resizable: false` 窗口在调用 `win.setSize(w, h)` 前必须先调用 `win.setMinimumSize(1, 1)`，防止 Electron 内部将 `minSize` 锁死在旧尺寸导致无法缩小。
   - 滚轮缩放优先固定左上角走 `setSize`（`SWP_NOMOVE`）并由渲染层 `ResizeObserver` 在 paint 前同帧贴合，高频几何变更一律防抖写盘，避免 Windows DWM 1 帧跳动与同步 I/O 顿挫。

---

## 5. 测试与验证基线

合并分支或宣告任务完成前，必须实际运行并确认最新测试全部通过：

```powershell
# 1. 全量纯 Node 单元测试（unit-shot-notifications.cjs 需带 --expose-gc）
Get-ChildItem test\unit-* | Sort-Object Name | ForEach-Object {
  if ($_.Name -eq 'unit-shot-notifications.cjs') { node --expose-gc $_.FullName } else { node $_.FullName }
}

# 2. 核心 Electron E2E 测试
$env:E2E_OUT = $env:TEMP
.\node_modules\.bin\electron.cmd test\e2e-history.js
.\node_modules\.bin\electron.cmd test\e2e-drawing-engine.js
.\node_modules\.bin\electron.cmd test\e2e-snip-pin.js
.\node_modules\.bin\electron.cmd test\e2e-board.js
.\node_modules\.bin\electron.cmd test\e2e-hotkeys-ui.js
.\node_modules\.bin\electron.cmd test\e2e-menu.js
.\node_modules\.bin\electron.cmd test\e2e-responsive-toolbar.js
.\node_modules\.bin\electron.cmd test\e2e-shot-ui.js
.\node_modules\.bin\electron.cmd test\e2e-keywheel.js
.\node_modules\.bin\electron.cmd test\e2e-eraser.js
.\node_modules\.bin\electron.cmd test\e2e-toolbaranim.js
.\node_modules\.bin\electron.cmd test\e2e-tabswitch.js
```
