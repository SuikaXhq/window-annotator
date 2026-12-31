# Windows `.exe` 打包发布设计规格（v2.0.0）

**日期**：2026-12-28  
**分支**：`feat/windows-exe-packaging`（基于 `dev`）  
**状态**：已批准  
**关联路线图**：[docs/ROADMAP.md](../../ROADMAP.md)

---

## 1. 目标与范围

将完成子项目 A / B / C / D 后的 **Window Annotator 2.0.0** 打包为可直接分发的 Windows 可执行产物，支持两种目标形态：
1. **NSIS 安装包**：`Window-Annotator-Setup-2.0.0.exe`（支持自定义安装目录、开始菜单与桌面快捷方式、干净卸载、稳定开机自启）；
2. **免安装绿色便携版**：`Window-Annotator-2.0.0-portable.exe`（单文件即下即用，优先在 `.exe` 同目录保存数据）。

同时提供 `.github/workflows/release.yml`，后续向 `SuikaXhq/window-annotator` 推送 `v*` 标签或手动触发即可自动构建并发布 GitHub Release。

---

## 2. 打包态核心运行时适配

### 2.1 可写数据目录解析（新增 `src/app-paths.js`，纯函数无顶层 Electron 依赖）

- `resolveDataDir({ isPackaged, appRoot, userDataDir, portableDir, canWriteDir })`：
  1. **开发态**（`!isPackaged`）：保持 `path.join(appRoot, 'data')`，确保开发调试与全部既有测试（含 `e2e-tabswitch.js`、`e2e-main.js`、`unit-shot-notifications.cjs`）零行为变化；
  2. **打包绿色便携态**（`isPackaged && portableDir`）：读取 `electron-builder` 便携启动器注入的 `process.env.PORTABLE_EXECUTABLE_DIR`，校验目录可写（`canWriteDir`）；若可写返回 `path.join(portableDir, 'data')`，不可写（例如用户放在只读盘或 Program Files）自动回退 `path.join(userDataDir, 'data')`；
  3. **打包安装态**（`isPackaged && !portableDir`）：返回 `path.join(userDataDir, 'data')`（即 `%APPDATA%\window-annotator\data`），升级/重装不丢失历史画布、快捷键设置与窗口标注存档。
- **模块接入**：
  - `src/store.js` & `src/settings.js`：新增 `setDefaultDataDir(dir)`（仍严格保持显式环境变量 `WA_ANNOTATIONS_FILE` / `WA_SETTINGS_FILE` 为最高优先级）；
  - `main.js`：顶部通过 `appPaths.resolveDataDir(...)` 解析 `dataDir`（仅 `app && app.isPackaged` 时才调用 `app.getPath('userData')`，100% 兼容 `unit-shot-notifications.cjs` 的 `vm` 沙箱）；`canvasBaseDir` 非测试模式指向 `path.join(dataDir, 'canvases')`；托盘菜单「打开标注存档文件夹」改为打开 `dataDir`。

### 2.2 `asar` 解包路径与外部子进程脚本

- `src/app-paths.js` 提供 `resolveUnpackedPath(filePath)`：将路径中的 `app.asar`（后跟 `/` 或 `\`）精确替换为 `app.asar.unpacked`，非 asar 路径原样返回；
- `src/scroll-uia.js`：`start()` 启动 `powershell.exe -File` 时改为传入 `resolveUnpackedPath(path.join(__dirname, 'scroll-reader.ps1'))`，解决 PowerShell 无法直接读取 `app.asar` 内部脚本的问题；
- `electron-builder` 配置 `asar: true` 且 `asarUnpack` 显式解出 `src/scroll-reader.ps1` 与 `koffi` 原生 `.node` 模块。

### 2.3 打包态开机自启修正

- `src/app-paths.js` 提供 `resolveLoginItemOptions({ isPackaged, appRoot, execPath, portableExecFile })`：
  1. **开发态**（`!isPackaged`）：`{ path: execPath, args: [path.resolve(appRoot)] }`（保持与原逻辑一致）；
  2. **便携版**（`isPackaged && portableExecFile`）：`{ path: portableExecFile, args: [] }`（使用 `process.env.PORTABLE_EXECUTABLE_FILE` 指向真实外层便携 `.exe`，而非退出即销毁的 `%TEMP%` 临时解压路径）；
  3. **安装版**（`isPackaged && !portableExecFile`）：`{ path: execPath, args: [] }`。

### 2.4 多分辨率 `.ico` 图标

- 新增零依赖构建脚本 `scripts/build-icon.js`：读取 `assets/icon-{16,24,32,48,64,128}.png` 以及由 `icon-512.png`（若无 256 则含 `icon-128.png` / 标准 256 槽位）拼装标准 Windows 多尺寸 PNG-in-ICO `assets/icon.ico`（Windows Vista/10/11 原生支持无损透明通道），并在打包配置中设为 `win.icon`。

### 2.5 版本号与更新检查源

- `package.json` 版本号升级为 `2.0.0`，`productName: "Window Annotator"`，`author: "SuikaXhq"`；
- `src/updates.js` 中 `RELEASES`、`API` 与正则匹配由 `yunmin311/window-annotator` 切换为 `SuikaXhq/window-annotator`，并同步更新 `test/unit-updates.cjs`。

---

## 3. `electron-builder` 与 GitHub Actions 配置

- 依赖：`electron-builder` 加入 `devDependencies`；
- 打包白名单仅包含运行时必需文件：`main.js`、`package.json`、`src/**/*`、`overlay/**/*`、`snip/**/*`、`history/**/*`、`settings/**/*`、`tray-menu/**/*`、`assets/**/*`、`node_modules/**/*`（显式排除 `test/**`、`docs/**`、`data/**`、`scripts/**`、非 `win32_x64` 的 `koffi` 预编译二进制、`.github/**`、`dist/**`）；
- 输出目录 `dist/` 加入 `.gitignore`；
- 新增 `.github/workflows/release.yml`：支持推送 `v*` 标签或手动 `workflow_dispatch`，在 `windows-latest` 执行纯 Node 单测 → `npx electron-builder --win nsis portable --publish never`（避开 Electron 43 无 `postinstall` 导致的 `electronDist` 缺失与隐式 tag 发布）→ 由 `scripts/extract-changelog.js` 从根目录 `CHANGELOG.md` 提取对应版本正文写入 `dist/RELEASE_NOTES.md`（若缺失对应版本章节则自动回退 `generate_release_notes: true`）→ 上传 NSIS 与 Portable `.exe` 及 `SHA256SUMS.txt` 至 GitHub Release。

---

## 4. 验证计划

1. **纯 Node 单测**：新增 `test/unit-app-paths.js`（TDD），同步通过全量 `test/unit-*`（含 `unit-updates.cjs` 与 `node --expose-gc test/unit-shot-notifications.cjs`）；
2. **核心 Electron E2E**：全量核心 E2E 通过，无退化；
3. **真实构建与产物实机冒烟校验**：
   - 本地执行 `npm run dist:win`，确认产出 `dist/Window-Annotator-Setup-2.0.0.exe`、`dist/Window-Annotator-2.0.0-portable.exe` 与 `dist/win-unpacked/Window Annotator.exe`；
   - 核验 `dist/win-unpacked/resources/app.asar.unpacked` 下真实存在 `src/scroll-reader.ps1` 与 Windows `koffi.node`；
   - 以隔离环境实际启动 `dist/win-unpacked/Window Annotator.exe` 检验冷启动成功、在正确可写数据目录建档、零崩溃报错并可干净退出。
