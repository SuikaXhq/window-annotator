// 快捷键设置页面（settings/hotkeys.html）渲染与 IPC 交互 E2E 测试。
// 用法：electron test/e2e-hotkeys-ui.js
'use strict';
process.env.WA_TEST = '1';
const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

const RESULT = path.join(process.env.E2E_OUT || __dirname, 'hotkeys-ui-result.txt');
try { fs.writeFileSync(RESULT, 'hotkeys-ui start\n'); } catch {}
const logf = (s) => { try { fs.appendFileSync(RESULT, s + '\n'); } catch {} console.log(s); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { logf('TIMEOUT'); app.exit(2); }, 20000);

app.whenReady().then(async () => {
  let fails = 0;
  const check = (name, ok, detail = '') => {
    logf((ok ? 'PASS' : 'FAIL') + ' - ' + name + (detail ? ' ' + detail : ''));
    if (!ok) fails++;
  };

  const events = [];
  const sampleItems = [
    { id: 'annotate', label: '标注当前窗口', active: true, displayKey: 'Ctrl+Alt+A', status: 'ok', reservedHint: '' },
    { id: 'newBoard', label: '新建悬浮白板', active: true, displayKey: 'Ctrl+Alt+N', status: 'ok', reservedHint: '' },
    { id: 'visibility', label: '隐藏/恢复全部标注与白板', active: true, displayKey: 'Ctrl+Alt+H', status: 'ok', reservedHint: '' },
    { id: 'quit', label: '退出程序', active: true, displayKey: 'Ctrl+Alt+Q', status: 'ok', reservedHint: '' },
    { id: 'regionShot', label: '区域截图', active: false, displayKey: 'Ctrl+Alt+S', status: 'reserved', reservedHint: '子项目 B 生效' },
    { id: 'pastePin', label: '剪贴板贴图', active: false, displayKey: 'Ctrl+Alt+V', status: 'reserved', reservedHint: '子项目 B 生效' },
    { id: 'history', label: '历史画布库', active: false, displayKey: 'Ctrl+Alt+L', status: 'reserved', reservedHint: '子项目 C 生效' },
  ];

  ipcMain.on('hotkeys:get', (e) => {
    events.push(['get']);
    e.sender.send('hotkeys:state', { items: sampleItems });
  });
  ipcMain.on('hotkeys:pause', () => events.push(['pause']));
  ipcMain.on('hotkeys:resume', () => events.push(['resume']));
  ipcMain.on('hotkeys:set', (e, payload) => {
    events.push(['set', payload]);
    if (payload.accelerator === 'Control+Alt+K') {
      e.sender.send('hotkeys:set-result', { ok: false, error: '已被其他软件占用', items: sampleItems });
    } else {
      const updated = sampleItems.map((it) => (it.id === payload.id ? { ...it, displayKey: 'Ctrl+Alt+P' } : it));
      e.sender.send('hotkeys:set-result', { ok: true, items: updated });
    }
  });
  ipcMain.on('hotkeys:reset', (e) => {
    events.push(['reset']);
    e.sender.send('hotkeys:set-result', { ok: true, items: sampleItems });
  });

  const w = new BrowserWindow({
    width: 460, height: 520, show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  await w.loadFile(path.join(__dirname, '..', 'settings', 'hotkeys.html'));
  await sleep(200);
  const js = (code) => w.webContents.executeJavaScript(code);

  const rowCount = await js('document.querySelectorAll(".row").length');
  check('渲染全部 7 条快捷键行（4 活跃 + 3 预留）', rowCount === 7, `rows=${rowCount}`);

  // 点击录键 -> 触发 pause -> 按 Esc -> 触发 resume
  await js('document.querySelector("[data-record=\\"newBoard\\"]").click(); true;');
  await sleep(60);
  check('点击录键发送 hotkeys:pause 并进入录键样式', events.some((e) => e[0] === 'pause') && await js('document.querySelector("[data-record=\\"newBoard\\"]").classList.contains("recording")'));

  await js('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })); true;');
  await sleep(60);
  check('按 Esc 取消录键并发送 hotkeys:resume', events.some((e) => e[0] === 'resume') && !(await js('document.querySelector("[data-record=\\"newBoard\\"]").classList.contains("recording")')));

  // 录键发送 Ctrl+Alt+K（模拟冲突）-> 显示错误横幅
  await js('document.querySelector("[data-record=\\"newBoard\\"]").click(); true;');
  await sleep(40);
  await js('window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", code: "KeyK", ctrlKey: true, altKey: true, bubbles: true })); true;');
  await sleep(80);
  const errBanner = await js('({ cls: document.getElementById("banner").className, text: document.getElementById("banner").textContent })');
  check('冲突反馈正确渲染红色错误横幅', errBanner.cls.includes('error') && errBanner.text.includes('占用'), JSON.stringify(errBanner));

  // 录键发送 Ctrl+Alt+P（成功）-> 更新显示
  await js('document.querySelector("[data-record=\\"newBoard\\"]").click(); true;');
  await sleep(40);
  await js('window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP", ctrlKey: true, altKey: true, bubbles: true })); true;');
  await sleep(80);
  const updatedText = await js('document.querySelector("[data-record=\\"newBoard\\"]").textContent');
  check('录入成功更新按钮快捷键文案', updatedText === 'Ctrl+Alt+P', updatedText);

  // 点击恢复默认
  await js('document.getElementById("btn-reset").click(); true;');
  await sleep(80);
  check('点击恢复默认发送 hotkeys:reset 并恢复显示', events.some((e) => e[0] === 'reset') && (await js('document.querySelector("[data-record=\\"newBoard\\"]").textContent')) === 'Ctrl+Alt+N');

  logf(fails === 0 ? 'ALL PASS' : fails + ' FAILED');
  BrowserWindow.getAllWindows().forEach((win) => { if (!win.isDestroyed()) win.destroy(); });
  app.exit(fails === 0 ? 0 : 1);
}).catch((err) => {
  logf('ERR ' + ((err && err.stack) || err));
  BrowserWindow.getAllWindows().forEach((win) => { if (!win.isDestroyed()) win.destroy(); });
  app.exit(3);
});
