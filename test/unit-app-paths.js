// 打包态路径解析、asar 解包与开机自启配置单测（纯 Node，无 Electron 依赖）。
// 用法：node test/unit-app-paths.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const appPaths = require('../src/app-paths');

let n = 0, fails = 0;
function check(name, fn) {
  n++;
  try { fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + (e.message || e)); }
}

check('开发态数据目录保持为仓库根目录下的 data/', () => {
  const dir = appPaths.resolveDataDir({
    isPackaged: false,
    appRoot: 'D:\\WorkSpace\\window-annotator',
    userDataDir: 'C:\\Users\\demo\\AppData\\Roaming\\window-annotator',
    portableDir: 'E:\\Portable',
  });
  assert.strictEqual(dir, path.join('D:\\WorkSpace\\window-annotator', 'data'));
});

check('打包安装态数据目录落到 userData/data', () => {
  const dir = appPaths.resolveDataDir({
    isPackaged: true,
    appRoot: 'C:\\Program Files\\Window Annotator\\resources\\app.asar',
    userDataDir: 'C:\\Users\\demo\\AppData\\Roaming\\window-annotator',
    portableDir: '',
  });
  assert.strictEqual(dir, path.join('C:\\Users\\demo\\AppData\\Roaming\\window-annotator', 'data'));
});

check('打包便携态优先使用可写的 PORTABLE_EXECUTABLE_DIR/data，不可写则回退 userData/data', () => {
  const okDir = appPaths.resolveDataDir({
    isPackaged: true,
    appRoot: 'C:\\Temp\\app.asar',
    userDataDir: 'C:\\Users\\demo\\AppData\\Roaming\\window-annotator',
    portableDir: 'D:\\Tools\\WindowAnnotator',
    canWriteDir: () => true,
  });
  assert.strictEqual(okDir, path.join('D:\\Tools\\WindowAnnotator', 'data'));

  const fallbackDir = appPaths.resolveDataDir({
    isPackaged: true,
    appRoot: 'C:\\Temp\\app.asar',
    userDataDir: 'C:\\Users\\demo\\AppData\\Roaming\\window-annotator',
    portableDir: 'C:\\Program Files\\ReadOnly',
    canWriteDir: () => false,
  });
  assert.strictEqual(fallbackDir, path.join('C:\\Users\\demo\\AppData\\Roaming\\window-annotator', 'data'));
});

check('默认 canWriteDir 对真实临时目录探测返回 true 并清理探测文件', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-app-paths-'));
  try {
    const dir = appPaths.resolveDataDir({
      isPackaged: true,
      appRoot: 'C:\\Temp\\app.asar',
      userDataDir: path.join(tmp, 'userdata'),
      portableDir: tmp,
    });
    assert.strictEqual(dir, path.join(tmp, 'data'));
    assert.strictEqual(fs.readdirSync(tmp).length, 0, '探测后不得残留临时测试文件');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

check('resolveUnpackedPath 仅将 app.asar 段精确映射为 app.asar.unpacked', () => {
  assert.strictEqual(
    appPaths.resolveUnpackedPath('C:\\App\\resources\\app.asar\\src\\scroll-reader.ps1'),
    'C:\\App\\resources\\app.asar.unpacked\\src\\scroll-reader.ps1'
  );
  assert.strictEqual(
    appPaths.resolveUnpackedPath('/opt/app/resources/app.asar/src/scroll-reader.ps1'),
    '/opt/app/resources/app.asar.unpacked/src/scroll-reader.ps1'
  );
  // 已经解包过的路径与开发态普通路径原样保留
  assert.strictEqual(
    appPaths.resolveUnpackedPath('C:\\App\\resources\\app.asar.unpacked\\src\\scroll-reader.ps1'),
    'C:\\App\\resources\\app.asar.unpacked\\src\\scroll-reader.ps1'
  );
  assert.strictEqual(
    appPaths.resolveUnpackedPath('D:\\WorkSpace\\window-annotator\\src\\scroll-reader.ps1'),
    'D:\\WorkSpace\\window-annotator\\src\\scroll-reader.ps1'
  );
});

check('resolveLoginItemOptions 正确区分开发态、安装版与便携单文件版开机自启参数', () => {
  const devOpt = appPaths.resolveLoginItemOptions({
    isPackaged: false,
    appRoot: 'D:\\WorkSpace\\window-annotator',
    execPath: 'D:\\WorkSpace\\window-annotator\\node_modules\\electron\\dist\\electron.exe',
  });
  assert.strictEqual(devOpt.path, 'D:\\WorkSpace\\window-annotator\\node_modules\\electron\\dist\\electron.exe');
  assert.deepStrictEqual(devOpt.args, [path.resolve('D:\\WorkSpace\\window-annotator')]);

  const nsisOpt = appPaths.resolveLoginItemOptions({
    isPackaged: true,
    appRoot: 'C:\\App\\resources\\app.asar',
    execPath: 'C:\\App\\Window Annotator.exe',
    portableExecFile: '',
  });
  assert.strictEqual(nsisOpt.path, 'C:\\App\\Window Annotator.exe');
  assert.deepStrictEqual(nsisOpt.args, []);

  const portOpt = appPaths.resolveLoginItemOptions({
    isPackaged: true,
    appRoot: 'C:\\Temp\\2abc\\resources\\app.asar',
    execPath: 'C:\\Temp\\2abc\\Window Annotator.exe',
    portableExecFile: 'D:\\Tools\\Window-Annotator-2.0.0-portable.exe',
  });
  assert.strictEqual(portOpt.path, 'D:\\Tools\\Window-Annotator-2.0.0-portable.exe');
  assert.deepStrictEqual(portOpt.args, []);
});

console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
process.exit(fails === 0 ? 0 : 1);
