// 打包态与开发态路径解析、asar 解包路径映射、以及开机自启参数纯逻辑模块（无顶层 Electron 依赖）。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 探测指定目录是否实际可写（用于便携版 exe 放在只读目录时安全回退到 userData）。
function defaultCanWriteDir(dir) {
  if (!dir) return false;
  const probe = path.join(dir, `.wa-write-probe-${process.pid || 0}-${crypto.randomBytes(3).toString('hex')}`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, '');
    fs.unlinkSync(probe);
    return true;
  } catch {
    try { if (fs.existsSync(probe)) fs.unlinkSync(probe); } catch { /* 忽略 */ }
    return false;
  }
}

// 解析可写数据目录：
// 1) 开发态（!isPackaged）保持仓库根目录下 data/，确保既有测试与本地调试零变动；
// 2) 打包便携态（isPackaged && portableDir 可写）优先落到便携 exe 同目录 data/，不可写自动回退 userData/data；
// 3) 打包安装态（isPackaged && !portableDir）落到标准用户目录 userData/data，升级重装不丢历史。
function resolveDataDir({
  isPackaged = false,
  appRoot = '',
  userDataDir = '',
  portableDir = '',
  canWriteDir = defaultCanWriteDir,
} = {}) {
  if (!isPackaged) {
    return path.join(appRoot || path.resolve(__dirname, '..'), 'data');
  }
  const pDir = String(portableDir || '').trim();
  if (pDir && typeof canWriteDir === 'function' && canWriteDir(pDir)) {
    return path.join(pDir, 'data');
  }
  if (userDataDir) {
    return path.join(userDataDir, 'data');
  }
  return path.join(appRoot || process.cwd(), 'data');
}

// 将 app.asar 虚拟路径段精确替换为 app.asar.unpacked，供 PowerShell 等外部子进程读取脚本文件。
function resolveUnpackedPath(filePath) {
  const raw = String(filePath || '');
  if (!raw) return raw;
  return raw.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
}

// 解析 Windows 开机自启注册表写入参数：
// - 开发态：electron.exe + [项目目录]
// - 便携单文件版：优先使用 PORTABLE_EXECUTABLE_FILE（外层持久路径，而非退出即删的 %TEMP% 解压路径）+ []
// - 安装版：安装后的 .exe 本体 + []
function resolveLoginItemOptions({
  isPackaged = false,
  appRoot = '',
  execPath = '',
  portableExecFile = '',
} = {}) {
  if (!isPackaged) {
    return {
      path: execPath,
      args: [path.resolve(appRoot || path.resolve(__dirname, '..'))],
    };
  }
  const pFile = String(portableExecFile || '').trim();
  return {
    path: pFile || execPath,
    args: [],
  };
}

module.exports = {
  defaultCanWriteDir,
  resolveDataDir,
  resolveUnpackedPath,
  resolveLoginItemOptions,
};
