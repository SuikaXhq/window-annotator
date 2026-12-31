'use strict';
process.env.WA_TEST = '1';
const { app, BrowserWindow } = require('electron');
const path = require('path');

let fails = 0;
const check = (name, ok, detail = '') => {
  console.log((ok ? 'PASS' : 'FAIL') + ' - ' + name + (detail ? ' ' + detail : ''));
  if (!ok) fails++;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function inspectAt(w, width) {
  w.setMinimumSize(1, 1);
  w.setContentSize(width, 420);
  await sleep(160);
  return w.webContents.executeJavaScript(`(() => {
    const toolbar = document.getElementById('toolbar');
    const sub = document.getElementById('sub-toolbar');
    const more = document.getElementById('more-toggle');
    const panel = document.getElementById('more-panel');
    const appName = document.getElementById('app-name');
    const rect = toolbar.getBoundingClientRect();
    const subRect = sub ? sub.getBoundingClientRect() : { left: 0, right: 0 };
    const visible = (el) => !!el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
    return {
      width: innerWidth,
      tier: document.body.dataset.toolbarTier || '',
      fits: rect.left >= -0.5 && rect.right <= innerWidth + 0.5,
      subFits: !visible(sub) || (subRect.left >= -0.5 && subRect.right <= innerWidth + 0.5),
      toolbarLeft: Math.round(rect.left),
      toolbarRight: Math.round(rect.right),
      appNameVisible: visible(appName),
      moreVisible: visible(more),
      panelExists: !!panel,
      advancedInPanel: !!panel && !!panel.querySelector('[data-tool="ruler"]') && !!panel.querySelector('[data-tool="loupe"]') && !!panel.querySelector('[data-tool="step"]'),
      colorsInSubbar: !!sub && !!sub.querySelector('#colors'),
      coreVisible: ['pen','arrow','rect','hl','note','eraser'].every((tool) => visible(document.querySelector('[data-tool="' + tool + '"]'))),
      doneVisible: visible(document.getElementById('done')),
      doneSingleLine: (() => {
        const d = document.getElementById('done');
        if (!d || !d.firstChild) return false;
        const r = document.createRange();
        r.selectNodeContents(d.firstChild);
        return r.getClientRects().length === 1 && d.getBoundingClientRect().height <= 30;
      })(),
      subHeight: Math.round(subRect.height || 0),
      undoVisible: visible(document.getElementById('undo')),
    };
  })()`);
}

app.whenReady().then(async () => {
  const w = new BrowserWindow({
    width: 900, height: 420, show: false, frame: false, transparent: true,
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  await w.loadFile(path.join(__dirname, '..', 'overlay', 'overlay.html'));
  w.webContents.send('mode', 'draw');
  await sleep(750);

  const wide = await inspectAt(w, 900);
  check('900px keeps the full toolbar', wide.tier === 'wide' && wide.appNameVisible && !wide.moreVisible && wide.doneSingleLine, JSON.stringify(wide));
  check('900px toolbar stays inside the target window', wide.fits, JSON.stringify(wide));

  const medium = await inspectAt(w, 600);
  check('600px enters medium compaction and hides the app name', medium.tier === 'medium' && !medium.appNameVisible, JSON.stringify(medium));
  check('600px toolbar stays inside the target window', medium.fits, JSON.stringify(medium));
  check('600px done button stays single-line horizontal', medium.doneSingleLine, JSON.stringify(medium));

  const boardDefault = await inspectAt(w, 560);
  check('560px default whiteboard keeps done horizontal and pen subbar single-row',
    boardDefault.fits && boardDefault.doneSingleLine && boardDefault.subFits && boardDefault.subHeight <= 42,
    JSON.stringify(boardDefault));

  const narrow = await inspectAt(w, 420);
  check('420px moves secondary controls into More and keeps colors in on-demand subbar', narrow.tier === 'narrow' && narrow.moreVisible && narrow.panelExists && narrow.advancedInPanel && narrow.colorsInSubbar && narrow.subFits, JSON.stringify(narrow));
  check('420px keeps core drawing, undo and done visible', narrow.coreVisible && narrow.undoVisible && narrow.doneVisible && narrow.doneSingleLine, JSON.stringify(narrow));
  check('420px toolbar stays inside the target window', narrow.fits, JSON.stringify(narrow));

  const tiny = await inspectAt(w, 320);
  check('320px enters tiny compaction', tiny.tier === 'tiny' && tiny.subFits, JSON.stringify(tiny));
  check('320px keeps core drawing, undo and done visible', tiny.coreVisible && tiny.undoVisible && tiny.doneVisible && tiny.doneSingleLine, JSON.stringify(tiny));
  check('320px toolbar stays inside the target window', tiny.fits, JSON.stringify(tiny));

  // 验证窄窗下副栏折行时，每一行最左侧可见分区均无多余分隔竖线 (.has-sep)
  const wrapSepClean = await w.webContents.executeJavaScript(`(async () => {
    selectTool('arrow'); // 展示 粗细 + 颜色 + 风格 三个分区，在 320px 下触发折行
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const parts = Array.from(document.querySelectorAll('#sub-toolbar .sub-part.show'));
    if (parts.length < 2) return { ok: false, reason: 'too few parts' };
    const rowFirsts = [];
    let lastTop = -999;
    for (const p of parts) {
      if (Math.abs(p.offsetTop - lastTop) > 6) {
        rowFirsts.push({ id: p.id, top: p.offsetTop, hasSep: p.classList.contains('has-sep') });
        lastTop = p.offsetTop;
      }
    }
    return { ok: rowFirsts.length >= 2 && rowFirsts.every((r) => !r.hasSep), rowFirsts };
  })()`);
  check('320px wrapped subbar removes leading separator on every wrapped row', wrapSepClean.ok, JSON.stringify(wrapSepClean));

  const moreWorks = await w.webContents.executeJavaScript(`(() => {
    const btn = document.getElementById('more-toggle');
    const panel = document.getElementById('more-panel');
    if (!btn || !panel) return false;
    btn.click();
    return panel.classList.contains('open') && getComputedStyle(panel).visibility !== 'hidden';
  })()`);
  check('More opens the compact secondary controls', moreWorks);

  // 验证简洁风主题热切换与 560px/320px 响应式适配及 tool-ink 对齐
  w.webContents.send('ui-theme-updated', { theme: 'simple' });
  await sleep(160);
  const simple560 = await inspectAt(w, 560);
  const simpleVisual = await w.webContents.executeJavaScript(`(() => {
    const tb = document.getElementById('toolbar');
    const done = document.getElementById('done');
    const ink = document.getElementById('tool-ink');
    const act = document.querySelector('#toolbar [data-tool].active');
    const ir = ink.getBoundingClientRect();
    const ar = act ? act.getBoundingClientRect() : null;
    return {
      theme: document.body.dataset.theme,
      tbBg: getComputedStyle(tb).backgroundColor,
      tbBackdrop: getComputedStyle(tb).backdropFilter,
      doneBg: getComputedStyle(done).backgroundColor,
      inkDelta: ar ? Math.round(Math.abs(ir.left - ar.left)) : 99,
    };
  })()`);
  check('simple theme renders flat white toolbar, green done button, aligned tool-ink, and fits 560px',
    simpleVisual.theme === 'simple'
    && simpleVisual.tbBg === 'rgb(255, 255, 255)'
    && simpleVisual.tbBackdrop === 'none'
    && simpleVisual.doneBg === 'rgb(22, 163, 74)'
    && simpleVisual.inkDelta <= 3
    && simple560.fits && simple560.doneSingleLine && simple560.subFits,
    JSON.stringify({ simpleVisual, simple560 }));
  const simple320 = await inspectAt(w, 320);
  check('simple theme stays inside 320px tiny viewport with horizontal done button',
    simple320.fits && simple320.doneSingleLine && simple320.subFits,
    JSON.stringify(simple320));

  console.log(fails === 0 ? 'ALL PASS' : fails + ' FAILED');
  app.exit(fails === 0 ? 0 : 1);
}).catch((error) => {
  console.error(error.stack || error);
  app.exit(2);
});
