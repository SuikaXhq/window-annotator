// 历史画布库窗口渲染逻辑（零框架原生 DOM，全程 textContent 防 XSS，支持离线补缩略图与零弹窗高清导出）。
'use strict';
const { ipcRenderer } = require('electron');

const hq = window.WAHistoryQuery;
const exportCanvas = window.WAExportCanvas;

const searchInput = document.getElementById('search-input');
const searchClear = document.getElementById('search-clear');
const kindTabs = document.getElementById('kind-tabs');
const statusTabs = document.getElementById('status-tabs');
const btnArchiveAll = document.getElementById('btn-archive-all');
const archiveAllCountEl = document.getElementById('archive-all-count');
const btnRetention = document.getElementById('btn-retention');
const retentionPopover = document.getElementById('retention-popover');
const retEnabledEl = document.getElementById('ret-enabled');
const retDaysEl = document.getElementById('ret-days');
const retCountEl = document.getElementById('ret-count');
const retPreviewEl = document.getElementById('ret-preview');
const btnRetCancel = document.getElementById('btn-ret-cancel');
const btnRetSave = document.getElementById('btn-ret-save');
const btnClearArchived = document.getElementById('btn-clear-archived');
const clearArchivedCountEl = document.getElementById('clear-archived-count');
const gridScroll = document.getElementById('grid-scroll');
const cardGrid = document.getElementById('card-grid');
const emptyState = document.getElementById('empty-state');
const emptyTitle = document.getElementById('empty-title');
const emptyDesc = document.getElementById('empty-desc');
const btnResetFilter = document.getElementById('btn-reset-filter');
const confirmBackdrop = document.getElementById('confirm-backdrop');
const confirmTitle = document.getElementById('confirm-title');
const confirmDesc = document.getElementById('confirm-desc');
const confirmCancel = document.getElementById('confirm-cancel');
const confirmOk = document.getElementById('confirm-ok');
const toastEl = document.getElementById('toast');

let allItems = [];
let activeBoardCount = 0;
let retentionCfg = { enabled: true, maxDays: 30, maxCount: 200 };
let hotkeyHints = {};

const query = { kind: 'all', status: 'all', keyword: '' };
let editingId = null;          // 正在原地重命名的卡片 id
let pendingRefresh = false;    // 重命名编辑期间收到后台变更信号，提交/取消后立即补刷
let confirmAction = null;      // 当前确认弹窗回调
let toastTimer = null;
let searchTimer = null;

// 请求-响应关联表（主进程 IPC 全部使用 ipcMain.on）
let reqSeq = 1;
const pendingActionReqs = new Map();
const pendingRenderReqs = new Map();

// 缩略图串行按需补渲染队列（并发 = 1，最多排队 20 条，滚屏补齐）
const thumbQueue = [];
const thumbInFlight = new Set();
const thumbFailed = new Set();
let thumbWorkerRunning = false;

const ICON_COPY = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="5" width="8" height="8" rx="1.5"/><path d="M3 10.5V4a1 1 0 0 1 1-1h6.5"/></svg>';
const ICON_SAVE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2.5v7.5m0 0-2.8-2.8M8 10l2.8-2.8"/><path d="M3 12.5h10"/></svg>';
const ICON_BOARD = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="3" width="11" height="10" rx="1.8"/><path d="M6 8h4M8 6v4"/></svg>';
const ICON_RENAME = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.8 2.8l2.4 2.4-7.4 7.4-2.8.4.4-2.8 7.4-7.4z"/></svg>';
const ICON_DEL = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 4.5h9M6 4.5V3h4v1.5M5 4.5l.6 8.5h4.8l.6-8.5"/></svg>';

function showToast(text, isError = false) {
  if (!text) return;
  toastEl.textContent = text;
  toastEl.classList.toggle('error', !!isError);
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
    toastTimer = null;
  }, 2600);
}

function sendAction(channel, payload = {}) {
  return new Promise((resolve) => {
    const requestId = `act_${reqSeq++}`;
    const timer = setTimeout(() => {
      pendingActionReqs.delete(requestId);
      resolve({ ok: false, error: '操作超时，请重试' });
    }, 15000);
    pendingActionReqs.set(requestId, { resolve, timer });
    ipcRenderer.send(channel, Object.assign({}, payload, { requestId }));
  });
}

function requestRenderData(id) {
  return new Promise((resolve) => {
    const requestId = `rnd_${reqSeq++}`;
    const timer = setTimeout(() => {
      pendingRenderReqs.delete(requestId);
      resolve({ ok: false, error: '加载渲染数据超时' });
    }, 12000);
    pendingRenderReqs.set(requestId, { resolve, timer });
    ipcRenderer.send('history:load-render-data', { requestId, id });
  });
}

function requestState() {
  ipcRenderer.send('history:get-state', {});
}

function p2(n) {
  return String(n).padStart(2, '0');
}

function formatRelativeTime(ts) {
  if (!Number.isFinite(ts) || ts <= 0) return '未知时间';
  const now = Date.now();
  const diff = Math.max(0, now - ts);
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`;
  const d = new Date(ts);
  const today = new Date(now);
  const isToday = d.getFullYear() === today.getFullYear()
    && d.getMonth() === today.getMonth()
    && d.getDate() === today.getDate();
  if (isToday) return `今天 ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  const yest = new Date(now - 86400000);
  const isYest = d.getFullYear() === yest.getFullYear()
    && d.getMonth() === yest.getMonth()
    && d.getDate() === yest.getDate();
  if (isYest) return `昨天 ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  if (d.getFullYear() === today.getFullYear()) {
    return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
  }
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}

function formatDetailMeta(rec) {
  if (rec.kind === 'image') {
    const sz = rec.imageSize || rec.canvasSize;
    const dim = sz && sz.width && sz.height ? `${sz.width}×${sz.height}` : '';
    if (rec.itemCount > 0) return dim ? `${dim} · ${rec.itemCount} 处涂鸦` : `${rec.itemCount} 处涂鸦`;
    return dim || '原图贴图';
  }
  return `${rec.itemCount || 0} 处涂鸦`;
}

// 安全高亮搜索关键字：纯文本节点 + DOM <mark>，严禁 innerHTML 拼接用户数据。
function fillHighlightedText(el, text, keyword) {
  el.textContent = '';
  const str = String(text || '');
  const tokens = String(keyword || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!str || tokens.length === 0) {
    el.textContent = str;
    return;
  }
  const low = str.toLowerCase();
  let pos = 0;
  while (pos < str.length) {
    let bestIdx = -1;
    let bestLen = 0;
    for (const tok of tokens) {
      const idx = low.indexOf(tok, pos);
      if (idx !== -1 && (bestIdx === -1 || idx < bestIdx || (idx === bestIdx && tok.length > bestLen))) {
        bestIdx = idx;
        bestLen = tok.length;
      }
    }
    if (bestIdx === -1) {
      el.appendChild(document.createTextNode(str.slice(pos)));
      break;
    }
    if (bestIdx > pos) {
      el.appendChild(document.createTextNode(str.slice(pos, bestIdx)));
    }
    const mark = document.createElement('mark');
    mark.textContent = str.slice(bestIdx, bestIdx + bestLen);
    el.appendChild(mark);
    pos = bestIdx + bestLen;
  }
}

function openConfirm({ title, desc, okText = '彻底删除', onConfirm }) {
  confirmTitle.textContent = title;
  confirmDesc.textContent = desc;
  confirmOk.textContent = okText;
  confirmAction = onConfirm;
  confirmBackdrop.hidden = false;
  confirmCancel.focus();
}

function closeConfirm() {
  confirmBackdrop.hidden = true;
  confirmAction = null;
}

function syncCountsAndToolbar() {
  const counts = hq.countByKind(allItems);
  for (const key of Object.keys(counts)) {
    const el = document.querySelector(`[data-cnt="${key}"]`);
    if (el) el.textContent = String(counts[key]);
  }
  archiveAllCountEl.textContent = String(activeBoardCount);
  btnArchiveAll.disabled = activeBoardCount <= 0;
  clearArchivedCountEl.textContent = String(counts.archived);
  btnClearArchived.disabled = counts.archived <= 0;
}

function updateRetentionPreview() {
  const draft = {
    enabled: !!retEnabledEl.checked,
    maxDays: Number(retDaysEl.value),
    maxCount: Number(retCountEl.value),
  };
  retDaysEl.disabled = !draft.enabled;
  retCountEl.disabled = !draft.enabled;

  if (!draft.enabled || (draft.maxDays === 0 && draft.maxCount === 0)) {
    retPreviewEl.className = 'ret-preview';
    retPreviewEl.textContent = '已关闭自动淘汰，历史记录将永久保留。';
    return;
  }
  const activeIds = new Set(allItems.filter((it) => it.isOpenOnDesktop).map((it) => it.id));
  const willPrune = hq.selectExpiredArchivedIds(allItems, draft, { activeIds });
  if (willPrune.length > 0) {
    retPreviewEl.className = 'ret-preview warn';
    retPreviewEl.textContent = `按当前规则保存后，将立即清理 ${willPrune.length} 条过期/超限已归档画布。`;
  } else {
    retPreviewEl.className = 'ret-preview';
    retPreviewEl.textContent = '当前没有符合清理条件的已归档画布。';
  }
}

function openRetentionPopover() {
  retEnabledEl.checked = !!retentionCfg.enabled;
  retDaysEl.value = String(retentionCfg.maxDays);
  retCountEl.value = String(retentionCfg.maxCount);
  updateRetentionPreview();
  retentionPopover.hidden = false;
}

function closeRetentionPopover() {
  retentionPopover.hidden = true;
}

function primaryActionOf(rec) {
  if (rec.kind === 'window') {
    if (rec.windowOnline) return { type: 'open', label: '定位原窗口' };
    return { type: 'window-to-board', label: '转为白板' };
  }
  if (rec.assetMissing) return { type: 'none', label: '原图丢失', disabled: true };
  if (rec.isOpenOnDesktop) return { type: 'open', label: '切到窗口' };
  return { type: 'open', label: '钉回桌面' };
}

async function runPrimaryAction(rec) {
  const act = primaryActionOf(rec);
  if (act.disabled || act.type === 'none') return;
  if (act.type === 'window-to-board') {
    const res = await sendAction('history:window-to-board', { id: rec.id });
    if (res.ok) showToast(res.message || '已转为独立白板打开');
    else showToast(res.error || '转换失败', true);
    requestState();
    return;
  }
  const res = await sendAction('history:open', { id: rec.id });
  if (res.ok) showToast(res.message || '已打开画布');
  else showToast(res.error || '打开失败', true);
  requestState();
}

async function runExport(rec, mode) {
  if (rec.assetMissing) {
    showToast('原图文件已丢失，无法导出', true);
    return;
  }
  // 无涂鸦纯图片贴图直接走主进程零损耗原图直出
  if (rec.kind === 'image' && (rec.itemCount || 0) === 0) {
    const res = await sendAction('history:export-direct', { id: rec.id, mode });
    if (res.ok) showToast(res.message || '导出成功');
    else showToast(res.error || '导出失败', true);
    return;
  }

  const loaded = await requestRenderData(rec.id);
  if (!loaded.ok || !loaded.data) {
    showToast(loaded.error || '读取画布数据失败', true);
    return;
  }
  try {
    const d = loaded.data;
    const dataURL = await exportCanvas.renderItemsPng({
      surfaceKind: d.surfaceKind,
      bgImage: d.bgImage,
      bgColor: d.bgColor,
      imageSize: d.imageSize,
      canvasSize: d.canvasSize,
      items: d.items,
      stampAssets: d.stampAssets,
    });
    const res = await sendAction('history:export-result', {
      id: rec.id,
      kind: rec.kind,
      mode,
      dataURL,
    });
    if (res.ok) showToast(res.message || '导出成功');
    else showToast(res.error || '导出失败', true);
  } catch (err) {
    showToast(`离屏导出失败：${(err && err.message) || err}`, true);
  }
}

function startInlineRename(rec, cardEl) {
  if (editingId && editingId !== rec.id) {
    editingId = null;
  }
  editingId = rec.id;
  const titleRow = cardEl.querySelector('.card-title-row');
  if (!titleRow) return;
  titleRow.textContent = '';

  const input = document.createElement('input');
  input.className = 'rename-input';
  input.type = 'text';
  input.maxLength = 120;
  input.value = rec.title || '';
  input.placeholder = '留空恢复默认标题';
  titleRow.appendChild(input);
  input.focus();
  input.select();

  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const nextVal = input.value;
    editingId = null;
    if (save && nextVal.trim() !== (rec.title || '').trim()) {
      const res = await sendAction('history:rename', { id: rec.id, title: nextVal });
      if (res.ok) showToast(res.message || '标题已更新');
      else showToast(res.error || '重命名失败', true);
      pendingRefresh = false;
      requestState();
    } else if (pendingRefresh) {
      pendingRefresh = false;
      requestState();
    } else {
      renderGrid();
    }
  };

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); void finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); void finish(false); }
  });
  input.addEventListener('blur', () => { void finish(true); });
}

function makeIconBtn(svgHtml, title, extraCls, disabled, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'act-ico' + (extraCls ? ' ' + extraCls : '');
  btn.title = title;
  btn.disabled = !!disabled;
  btn.innerHTML = svgHtml; // 仅使用静态内置常量 SVG 图标，不涉及任何用户输入
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    onClick(e);
  });
  return btn;
}

function buildCardElement(rec) {
  const card = document.createElement('article');
  card.className = 'card';
  card.dataset.id = rec.id;
  card.dataset.kind = rec.kind;

  // 预览区
  const preview = document.createElement('div');
  preview.className = 'card-preview';
  preview.addEventListener('dblclick', () => { void runPrimaryAction(rec); });

  if (rec.assetMissing) {
    const ph = document.createElement('div');
    ph.className = 'card-placeholder missing';
    ph.textContent = '原图文件已丢失';
    preview.appendChild(ph);
  } else if (rec.thumbUrl) {
    const img = document.createElement('img');
    img.src = rec.thumbUrl;
    img.alt = rec.title || '';
    img.draggable = false;
    preview.appendChild(img);
  } else {
    const ph = document.createElement('div');
    ph.className = 'card-placeholder';
    ph.textContent = '正在生成预览…';
    preview.appendChild(ph);
  }

  // 左上类型标签
  const kindTag = document.createElement('span');
  kindTag.className = `tag-kind ${rec.kind}`;
  kindTag.textContent = rec.kind === 'board'
    ? '白板'
    : (rec.kind === 'image' ? '贴图' : (rec.appName ? `窗口 · ${rec.appName}` : '窗口标注'));
  preview.appendChild(kindTag);

  // 右上实时状态
  if (rec.isOpenOnDesktop) {
    const live = document.createElement('span');
    live.className = 'tag-live';
    live.textContent = '桌面中';
    preview.appendChild(live);
  } else if (rec.kind === 'window' && rec.windowOnline) {
    const live = document.createElement('span');
    live.className = 'tag-live online';
    live.textContent = '原窗在线';
    preview.appendChild(live);
  }

  // 悬停快捷操作栏
  const overlay = document.createElement('div');
  overlay.className = 'card-overlay';

  const prim = primaryActionOf(rec);
  const primBtn = document.createElement('button');
  primBtn.type = 'button';
  primBtn.className = 'act-primary';
  primBtn.dataset.action = prim.type;
  primBtn.textContent = prim.label;
  primBtn.disabled = !!prim.disabled;
  primBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    void runPrimaryAction(rec);
  });
  overlay.appendChild(primBtn);

  const icons = document.createElement('div');
  icons.className = 'act-icons';
  if (rec.kind === 'window' && rec.windowOnline) {
    icons.appendChild(makeIconBtn(ICON_BOARD, '转为独立白板打开', 'act-to-board', false, async () => {
      const res = await sendAction('history:window-to-board', { id: rec.id });
      if (res.ok) showToast(res.message || '已转为独立白板打开');
      else showToast(res.error || '转换失败', true);
      requestState();
    }));
  }
  icons.appendChild(makeIconBtn(ICON_COPY, '复制高清图片到剪贴板', 'act-copy', rec.assetMissing, () => {
    void runExport(rec, 'copy');
  }));
  icons.appendChild(makeIconBtn(ICON_SAVE, '保存高清 PNG 到截图文件夹', 'act-save', rec.assetMissing, () => {
    void runExport(rec, 'save');
  }));
  icons.appendChild(makeIconBtn(ICON_RENAME, '重命名标题', 'act-rename', false, () => {
    startInlineRename(rec, card);
  }));
  icons.appendChild(makeIconBtn(ICON_DEL, '彻底删除', 'del act-del', false, () => {
    const warn = rec.isOpenOnDesktop ? '该画布正在桌面打开，删除会同时关闭桌面窗口且无法恢复。' : '删除后将永久移除记录、缩略图与原图且无法恢复。';
    openConfirm({
      title: `彻底删除「${rec.title || '未命名'}」？`,
      desc: warn,
      okText: '彻底删除',
      onConfirm: async () => {
        const res = await sendAction('history:delete', { id: rec.id });
        if (res.ok) showToast(res.message || '已彻底删除');
        else showToast(res.error || '删除失败', true);
        requestState();
      },
    });
  }));
  overlay.appendChild(icons);
  preview.appendChild(overlay);
  card.appendChild(preview);

  // 底部文字信息区
  const body = document.createElement('div');
  body.className = 'card-body';

  const titleRow = document.createElement('div');
  titleRow.className = 'card-title-row';
  const titleEl = document.createElement('div');
  titleEl.className = 'card-title';
  titleEl.title = rec.title || '';
  fillHighlightedText(titleEl, rec.title || '未命名画布', query.keyword);
  titleRow.appendChild(titleEl);
  body.appendChild(titleRow);

  const meta = document.createElement('div');
  meta.className = 'card-meta';
  const timeEl = document.createElement('span');
  timeEl.textContent = formatRelativeTime(rec.updatedAt || rec.createdAt);
  const detailEl = document.createElement('span');
  detailEl.textContent = formatDetailMeta(rec);
  meta.appendChild(timeEl);
  meta.appendChild(detailEl);
  body.appendChild(meta);

  if (rec.textPreview) {
    const excerpt = document.createElement('div');
    excerpt.className = 'card-excerpt';
    excerpt.title = rec.textPreview;
    fillHighlightedText(excerpt, rec.textPreview, query.keyword);
    body.appendChild(excerpt);
  }

  card.appendChild(body);
  return card;
}

// 串行按需补生成缺失缩略图（单次最多排队 20 条，避免大量老存档一次阻塞渲染线程）
function enqueueMissingThumbs(visibleList) {
  let queued = thumbQueue.length;
  for (const rec of visibleList) {
    if (queued >= 20) break;
    if (!rec || rec.thumbUrl || rec.assetMissing) continue;
    if (thumbInFlight.has(rec.id) || thumbFailed.has(rec.id) || thumbQueue.includes(rec.id)) continue;
    thumbQueue.push(rec.id);
    queued++;
  }
  if (!thumbWorkerRunning && thumbQueue.length > 0) {
    void runThumbWorker();
  }
}

async function runThumbWorker() {
  if (thumbWorkerRunning) return;
  thumbWorkerRunning = true;
  try {
    while (thumbQueue.length > 0) {
      const id = thumbQueue.shift();
      if (!id || thumbInFlight.has(id)) continue;
      thumbInFlight.add(id);
      try {
        const loaded = await requestRenderData(id);
        if (!loaded.ok || !loaded.data) {
          thumbFailed.add(id);
          continue;
        }
        const d = loaded.data;
        const dataURL = await exportCanvas.renderItemsPng({
          surfaceKind: d.surfaceKind,
          bgImage: d.bgImage,
          bgColor: d.bgColor,
          imageSize: d.imageSize,
          canvasSize: d.canvasSize,
          items: d.items,
          stampAssets: d.stampAssets,
          maxEdge: 480,
        });
        // 原地更新卡片预览图并静默回写磁盘缓存（不触碰 updatedAt、不重刷列表）
        const rec = allItems.find((x) => x.id === id);
        if (rec) rec.thumbUrl = dataURL;
        const cardEl = cardGrid.querySelector(`.card[data-id="${CSS.escape(id)}"]`);
        if (cardEl) {
          const preview = cardEl.querySelector('.card-preview');
          const oldPh = preview && preview.querySelector('.card-placeholder');
          if (preview && oldPh) {
            const img = document.createElement('img');
            img.src = dataURL;
            img.alt = (rec && rec.title) || '';
            img.draggable = false;
            preview.replaceChild(img, oldPh);
          }
        }
        ipcRenderer.send('history:save-thumb', { id, dataURL });
      } catch {
        thumbFailed.add(id);
      } finally {
        thumbInFlight.delete(id);
      }
      // 每张之间让出 1 帧保证滚动和点击丝滑
      await new Promise((r) => requestAnimationFrame(() => r()));
    }
  } finally {
    thumbWorkerRunning = false;
  }
}

function renderGrid() {
  const prevScrollTop = gridScroll.scrollTop;
  const filtered = hq.filterAndSort(allItems, query);
  cardGrid.textContent = '';

  const hasFilter = query.kind !== 'all' || query.status !== 'all' || !!query.keyword.trim();
  if (filtered.length === 0) {
    emptyState.hidden = false;
    if (allItems.length === 0) {
      emptyTitle.textContent = '还没有历史画布';
      const hkShot = hotkeyHints.regionShot || 'Ctrl+Alt+S';
      const hkBoard = hotkeyHints.newBoard || 'Ctrl+Alt+N';
      const hkAnn = hotkeyHints.annotate || 'Ctrl+Alt+A';
      emptyDesc.textContent = `按 ${hkShot} 区域截图贴图、${hkBoard} 新建悬浮白板或 ${hkAnn} 标注当前窗口，涂鸦与贴图都会自动沉淀在这里。`;
      btnResetFilter.hidden = true;
    } else {
      emptyTitle.textContent = '没有匹配的画布';
      emptyDesc.textContent = '试试调整搜索词或切换类型与状态筛选。';
      btnResetFilter.hidden = !hasFilter;
    }
  } else {
    emptyState.hidden = true;
    const frag = document.createDocumentFragment();
    for (const rec of filtered) {
      frag.appendChild(buildCardElement(rec));
    }
    cardGrid.appendChild(frag);
    enqueueMissingThumbs(filtered);
  }

  gridScroll.scrollTop = prevScrollTop;
}

/* ---------- 事件绑定 ---------- */

searchInput.addEventListener('input', () => {
  searchClear.hidden = !searchInput.value;
  if (searchTimer) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    query.keyword = searchInput.value;
    renderGrid();
  }, 150);
});

searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchClear.hidden = true;
  query.keyword = '';
  renderGrid();
  searchInput.focus();
});

kindTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-kind]');
  if (!btn) return;
  query.kind = btn.dataset.kind;
  kindTabs.querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p === btn));
  renderGrid();
});

statusTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-status]');
  if (!btn) return;
  query.status = btn.dataset.status;
  statusTabs.querySelectorAll('.seg').forEach((s) => s.classList.toggle('active', s === btn));
  renderGrid();
});

btnResetFilter.addEventListener('click', () => {
  query.kind = 'all';
  query.status = 'all';
  query.keyword = '';
  searchInput.value = '';
  searchClear.hidden = true;
  kindTabs.querySelectorAll('.pill').forEach((p) => p.classList.toggle('active', p.dataset.kind === 'all'));
  statusTabs.querySelectorAll('.seg').forEach((s) => s.classList.toggle('active', s.dataset.status === 'all'));
  renderGrid();
});

btnArchiveAll.addEventListener('click', async () => {
  if (btnArchiveAll.disabled) return;
  btnArchiveAll.disabled = true;
  const res = await sendAction('history:archive-all-desktop');
  if (res.ok) showToast(res.message || '已收起桌面画布');
  else showToast(res.error || '操作失败', true);
  requestState();
});

btnRetention.addEventListener('click', (e) => {
  e.stopPropagation();
  if (retentionPopover.hidden) openRetentionPopover();
  else closeRetentionPopover();
});
retEnabledEl.addEventListener('change', updateRetentionPreview);
retDaysEl.addEventListener('change', updateRetentionPreview);
retCountEl.addEventListener('change', updateRetentionPreview);
btnRetCancel.addEventListener('click', closeRetentionPopover);

btnRetSave.addEventListener('click', async () => {
  const nextRetention = {
    enabled: !!retEnabledEl.checked,
    maxDays: Number(retDaysEl.value),
    maxCount: Number(retCountEl.value),
  };
  const res = await sendAction('history:set-retention', { retention: nextRetention, applyNow: true });
  closeRetentionPopover();
  if (res.ok) {
    if (res.retention) retentionCfg = res.retention;
    const msg = res.prunedCount > 0
      ? `清理规则已保存，已自动清理 ${res.prunedCount} 条过期/超限归档`
      : '清理规则已保存';
    showToast(msg);
  } else {
    showToast(res.error || '保存清理规则失败', true);
  }
  requestState();
});

btnClearArchived.addEventListener('click', () => {
  const archivedCnt = hq.countByKind(allItems).archived;
  if (archivedCnt <= 0) return;
  closeRetentionPopover();
  openConfirm({
    title: `清空全部 ${archivedCnt} 条已归档画布？`,
    desc: '将永久删除所有已归档的白板与贴图（不会影响桌面上正打开的画布与窗口标注），此操作无法恢复。',
    okText: '确认清空',
    onConfirm: async () => {
      const res = await sendAction('history:clear-archived');
      if (res.ok) showToast(res.message || '已清空全部已归档画布');
      else showToast(res.error || '清空失败', true);
      requestState();
    },
  });
});

confirmCancel.addEventListener('click', closeConfirm);
confirmBackdrop.addEventListener('click', (e) => {
  if (e.target === confirmBackdrop) closeConfirm();
});
confirmOk.addEventListener('click', async () => {
  const fn = confirmAction;
  closeConfirm();
  if (typeof fn === 'function') await fn();
});

document.addEventListener('click', (e) => {
  if (!retentionPopover.hidden && !retentionPopover.contains(e.target) && e.target !== btnRetention) {
    closeRetentionPopover();
  }
});

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    searchInput.focus();
    searchInput.select();
    return;
  }
  if (e.key === 'Escape') {
    if (!confirmBackdrop.hidden) { e.preventDefault(); closeConfirm(); return; }
    if (!retentionPopover.hidden) { e.preventDefault(); closeRetentionPopover(); return; }
    if (editingId) return; // 由重命名输入框自身处理 Esc
    if (searchInput === document.activeElement && searchInput.value) {
      e.preventDefault();
      searchInput.value = '';
      searchClear.hidden = true;
      query.keyword = '';
      renderGrid();
      return;
    }
    window.close();
  }
});

/* ---------- IPC 监听 ---------- */

ipcRenderer.on('history:state', (_e, payload) => {
  if (!payload) return;
  allItems = Array.isArray(payload.items) ? payload.items : [];
  activeBoardCount = Number(payload.activeBoardCount) || 0;
  if (payload.retention) retentionCfg = payload.retention;
  if (payload.hotkeys) hotkeyHints = payload.hotkeys;
  thumbFailed.clear();
  syncCountsAndToolbar();
  if (!editingId) renderGrid();
  else pendingRefresh = true;
  if (!retentionPopover.hidden) updateRetentionPreview();
});

ipcRenderer.on('history:changed', () => {
  if (editingId) {
    pendingRefresh = true;
    return;
  }
  requestState();
});

ipcRenderer.on('history:action-result', (_e, res) => {
  if (!res || !res.requestId) return;
  const entry = pendingActionReqs.get(res.requestId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingActionReqs.delete(res.requestId);
  entry.resolve(res);
});

ipcRenderer.on('history:render-data', (_e, res) => {
  if (!res || !res.requestId) return;
  const entry = pendingRenderReqs.get(res.requestId);
  if (!entry) return;
  clearTimeout(entry.timer);
  pendingRenderReqs.delete(res.requestId);
  entry.resolve(res);
});

requestState();
