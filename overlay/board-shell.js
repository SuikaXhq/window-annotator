// 独立纯白悬浮白板的外壳交互控制器（IIFE 封装，挂载 window.WABoardShell）。
// 不独立监听 init/mode，由 overlay.js 单点接收后委托调用；仅在 surfaceKind === 'board' 时激活。
(function () {
  'use strict';

  function create(host) {
    const ipc = host.ipcRenderer;
    const stageEl = document.getElementById('board-stage');
    const surfaceEl = document.getElementById('board-surface');
    const hudEl = document.getElementById('board-hud');
    const dragBarEl = document.getElementById('board-drag-bar');
    const handlesEl = document.getElementById('board-resize-handles');
    const closeBtnEl = document.getElementById('board-close');

    let active = false;
    let ipcBound = false;
    let domBound = false;

    let canvasSize = { width: 560, height: 400 };
    let zoom = 1;
    let previewShiftX = 0;
    let previewShiftY = 0;
    let opacity = 1;

    let dragging = null; // { kind: 'move' | 'resize', edge?: string }
    let dragMoveRAF = null;
    let wheelRAF = null;
    let wheelZoomSteps = 0;
    let wheelOpacitySteps = 0;
    let resizeObserver = null;
    let spaceHeld = false;
    let hudTimer = null;
    let thumbDirty = false;
    let thumbBusy = false;

    function showHud(text) {
      if (!hudEl) return;
      hudEl.textContent = text;
      hudEl.classList.add('show');
      clearTimeout(hudTimer);
      hudTimer = setTimeout(() => hudEl.classList.remove('show'), 950);
    }

    // 同帧贴合视口缩放：非拉边拖拽时，直接按当前真实视口宽高 / 逻辑纸面宽高计算 CSS scale。
    // 这样当主进程 setBounds 改变 OS 窗口尺寸时，ResizeObserver 在该帧 paint 前瞬间同步对齐，
    // 彻底消除“IPC 早到或晚到 1 帧导致的先缩内容后缩窗口（或反向）双帧跳动”。
    function applyStageTransform() {
      if (!stageEl) return;
      const cw = Math.max(1, canvasSize.width || 560);
      const ch = Math.max(1, canvasSize.height || 400);
      stageEl.style.width = cw + 'px';
      stageEl.style.height = ch + 'px';

      const isResizing = (dragging && dragging.kind === 'resize') || previewShiftX !== 0 || previewShiftY !== 0;
      if (isResizing) {
        stageEl.style.transform = `scale(${zoom}) translate(${previewShiftX}px, ${previewShiftY}px)`;
      } else {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const sx = vw > 0 ? vw / cw : zoom;
        const sy = vh > 0 ? vh / ch : zoom;
        stageEl.style.transform = `scale(${sx}, ${sy})`;
      }
      if (typeof host.onZoomChanged === 'function') host.onZoomChanged(zoom, canvasSize);
    }

    function normalizeWheelStep(e) {
      // 普通鼠标滚轮每格约 deltaY=100~120，触控板/高精度平滑滚轮为较小数值；统一按标准格数折算并限幅防暴冲。
      const raw = e.deltaMode === 1 ? (-e.deltaY / 3) : (-e.deltaY / 100);
      return Math.max(-1.5, Math.min(1.5, raw));
    }

    function flushWheelFrame() {
      wheelRAF = null;
      if (!active) { wheelZoomSteps = 0; wheelOpacitySteps = 0; return; }
      if (wheelZoomSteps !== 0) {
        const steps = wheelZoomSteps;
        wheelZoomSteps = 0;
        ipc.send('board-wheel-zoom', { factor: Math.pow(1.08, steps) });
      }
      if (wheelOpacitySteps !== 0) {
        const steps = wheelOpacitySteps;
        wheelOpacitySteps = 0;
        ipc.send('board-wheel-opacity', { delta: steps * 0.08 });
      }
    }

    function startDrag(kind, edge) {
      if (!active || dragging) return;
      dragging = { kind, edge: edge || '' };
      document.body.classList.add('board-dragging');
      ipc.send('board-drag-start', { kind, edge: edge || '' });
    }

    function scheduleDragMove() {
      if (!dragging || dragMoveRAF) return;
      dragMoveRAF = requestAnimationFrame(() => {
        dragMoveRAF = null;
        if (dragging) ipc.send('board-drag-move');
      });
    }

    function endDrag() {
      if (!dragging) return;
      dragging = null;
      if (dragMoveRAF) { cancelAnimationFrame(dragMoveRAF); dragMoveRAF = null; }
      document.body.classList.remove('board-dragging');
      ipc.send('board-drag-end');
    }

    function persistableCount() {
      const state = host.getState();
      return (state.items || []).filter((it) => it && it.type !== 'loupe').length;
    }

    async function buildThumbDataURL() {
      if (!window.WAExportCanvas || persistableCount() === 0) return null;
      const state = host.getState();
      return window.WAExportCanvas.renderThumbnail({
        canvasSize,
        items: state.items,
        hlLayer: state.hlLayer,
        inkLayer: state.inkLayer,
        colors: state.colors,
      });
    }

    async function refreshThumbIfDirty() {
      if (!active || !thumbDirty || thumbBusy) return;
      if (persistableCount() === 0) {
        thumbDirty = false;
        return;
      }
      thumbBusy = true;
      thumbDirty = false;
      try {
        const dataURL = await buildThumbDataURL();
        if (dataURL) ipc.send('board-thumb', { dataURL });
      } catch {
        /* 缩略图生成异常不阻断主流程 */
      } finally {
        thumbBusy = false;
      }
    }

    async function exportBoard(exportMode) {
      if (!active) return;
      const state = host.getState();
      try {
        if (!window.WAExportCanvas) throw new Error('导出模块未加载');
        const dataURL = await window.WAExportCanvas.renderBoardPng({
          canvasSize,
          items: state.items,
          hlLayer: state.hlLayer,
          inkLayer: state.inkLayer,
          colors: state.colors,
        });
        ipc.send('board-export', { mode: exportMode, dataURL, fallback: false });
      } catch (_) {
        // 离屏合成异常兜底：涂鸦态先隐藏工具栏/描边等两帧，再让主进程 capturePage
        if (state.mode === 'draw') {
          document.body.classList.add('shooting');
          requestAnimationFrame(() => requestAnimationFrame(() => {
            setTimeout(() => ipc.send('board-export', { mode: exportMode, fallback: true }), 40);
          }));
        } else {
          ipc.send('board-export', { mode: exportMode, fallback: true });
        }
      }
    }

    function bindIpcOnce() {
      if (ipcBound) return;
      ipcBound = true;

      ipc.on('board-geometry', (_e, payload) => {
        if (!active || !payload) return;
        if (payload.canvasSize) canvasSize = { ...payload.canvasSize };
        if (Number.isFinite(payload.zoom)) zoom = payload.zoom;
        previewShiftX = Number.isFinite(payload.previewShiftX) ? payload.previewShiftX : 0;
        previewShiftY = Number.isFinite(payload.previewShiftY) ? payload.previewShiftY : 0;
        applyStageTransform();
        if (payload.showHud) showHud('缩放 ' + Math.round(zoom * 100) + '%');
      });

      ipc.on('board-commit-shift', (_e, payload) => {
        if (!active || !payload) return;
        if (payload.canvasSize) canvasSize = { ...payload.canvasSize };
        if (Number.isFinite(payload.zoom)) zoom = payload.zoom;
        previewShiftX = 0;
        previewShiftY = 0;
        applyStageTransform();
        const sx = Number(payload.shiftX) || 0;
        const sy = Number(payload.shiftY) || 0;
        if ((sx !== 0 || sy !== 0) && typeof host.onCommitShift === 'function') {
          host.onCommitShift(sx, sy);
        }
        thumbDirty = true;
      });

      ipc.on('board-state', (_e, payload) => {
        if (!active || !payload) return;
        if (Number.isFinite(payload.opacity)) opacity = payload.opacity;
        if (payload.showHud === 'opacity') showHud('透明度 ' + Math.round(opacity * 100) + '%');
        else if (typeof payload.showHud === 'string' && payload.showHud) showHud(payload.showHud);
      });

      ipc.on('board-request-export', (_e, payload) => {
        if (!active) return;
        exportBoard((payload && payload.mode) || 'copy');
      });

      ipc.on('board-export-result', (_e, res) => {
        if (!active) return;
        const wasShooting = document.body.classList.contains('shooting');
        let msg = '';
        if (res && res.ok) {
          const suffix = res.fallback ? '（屏幕快照）' : '';
          if (res.mode === 'copy') msg = '已复制高清图片到剪贴板' + suffix;
          else if (res.mode === 'save') msg = '已保存白板图片' + suffix;
          else msg = '已复制到剪贴板并保存 PNG' + suffix;
        } else {
          msg = '导出失败' + (res && res.error ? '：' + res.error : '');
        }
        if (wasShooting && typeof host.onRestoreToolbar === 'function') {
          host.onRestoreToolbar(msg);
        } else if (typeof host.onShowToast === 'function') {
          host.onShowToast(msg);
        }
      });

      ipc.on('board-flush', async (_e, payload) => {
        if (!active || !payload) return;
        const flushedItems = typeof host.onForceFlush === 'function' ? host.onForceFlush() : [];
        let thumbDataURL = null;
        if (Array.isArray(flushedItems) && flushedItems.length > 0 && window.WAExportCanvas) {
          try {
            const state = host.getState();
            thumbDataURL = await window.WAExportCanvas.renderThumbnail({
              canvasSize,
              items: flushedItems,
              hlLayer: state.hlLayer,
              inkLayer: state.inkLayer,
              colors: state.colors,
            });
          } catch {
            thumbDataURL = null;
          }
        }
        ipc.send('board-flushed', {
          requestId: payload.requestId,
          items: flushedItems,
          thumbDataURL,
        });
      });
    }

    function bindDomOnce() {
      if (domBound) return;
      domBound = true;

      if (closeBtnEl) {
        closeBtnEl.addEventListener('click', (e) => {
          e.stopPropagation();
          if (active) ipc.send('board-close-request');
        });
      }

      if (dragBarEl) {
        dragBarEl.addEventListener('mousedown', (e) => {
          if (!active || e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          startDrag('move');
        });
      }

      if (handlesEl) {
        handlesEl.addEventListener('mousedown', (e) => {
          if (!active || e.button !== 0) return;
          const h = e.target.closest && e.target.closest('[data-edge]');
          if (!h) return;
          e.preventDefault();
          e.stopPropagation();
          startDrag('resize', h.dataset.edge);
        });
      }

      if (surfaceEl) {
        surfaceEl.addEventListener('mousedown', (e) => {
          if (!active || e.button !== 0) return;
          if (e.target.closest && e.target.closest('#toolbar, #more-panel, #chip, #board-resize-handles, #board-drag-bar')) return;
          const state = host.getState();
          if (state.mode === 'view') {
            e.preventDefault();
            startDrag('move');
          } else if (state.mode === 'draw' && spaceHeld) {
            e.preventDefault();
            e.stopPropagation();
            startDrag('move');
          }
        }, true); // 捕获阶段，保证 Space 拖动在涂鸦态优先于画笔 mousedown

        surfaceEl.addEventListener('dblclick', (e) => {
          if (!active) return;
          if (e.target.closest && e.target.closest('#toolbar, #more-panel, #chip, #board-resize-handles')) return;
          const state = host.getState();
          if (state.mode === 'view') {
            e.preventDefault();
            ipc.send('enter-draw');
          }
        });

        surfaceEl.addEventListener('contextmenu', (e) => {
          if (!active) return;
          const state = host.getState();
          if (state.mode === 'view') {
            e.preventDefault();
            e.stopPropagation();
            ipc.send('board-context-menu');
          }
        });
      }

      window.addEventListener('mousemove', () => {
        if (active && dragging) scheduleDragMove();
      });

      window.addEventListener('mouseup', () => {
        if (active && dragging) endDrag();
      });

      window.addEventListener('blur', () => {
        if (!active) return;
        spaceHeld = false;
        document.body.classList.remove('board-space-drag');
        endDrag();
        void refreshThumbIfDirty();
      });

      window.addEventListener('wheel', (e) => {
        if (!active) return;
        const state = host.getState();
        if (state.mode !== 'view') return;
        e.preventDefault();
        if (!e.deltaY) return;
        const step = normalizeWheelStep(e);
        if (!step) return;
        if (e.altKey) wheelOpacitySteps += step;
        else wheelZoomSteps += step;
        if (!wheelRAF) wheelRAF = requestAnimationFrame(flushWheelFrame);
      }, { passive: false });

      // 视口尺寸变化时在 paint 前同帧同步白板缩放，消灭跨进程缩放撕裂跳动。
      window.addEventListener('resize', () => {
        if (active) applyStageTransform();
      });
      if (typeof window.ResizeObserver === 'function') {
        resizeObserver = new window.ResizeObserver(() => {
          if (active) applyStageTransform();
        });
        resizeObserver.observe(document.documentElement);
      }

      window.addEventListener('keydown', (e) => {
        if (!active) return;
        const editing = !!(document.activeElement && document.activeElement.isContentEditable);
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'w') {
          e.preventDefault();
          ipc.send('board-close-request');
          return;
        }
        if (e.code === 'Space' && !editing && host.getState().mode === 'draw') {
          e.preventDefault();
          if (!spaceHeld) {
            spaceHeld = true;
            document.body.classList.add('board-space-drag');
          }
        }
      });

      window.addEventListener('keyup', (e) => {
        if (!active) return;
        if (e.code === 'Space' && spaceHeld) {
          spaceHeld = false;
          document.body.classList.remove('board-space-drag');
        }
      });
    }

    function init(data) {
      active = true;
      if (data && data.canvasSize) canvasSize = { ...data.canvasSize };
      if (data && Number.isFinite(data.zoom)) zoom = data.zoom;
      if (data && Number.isFinite(data.opacity)) opacity = data.opacity;
      previewShiftX = 0;
      previewShiftY = 0;
      bindIpcOnce();
      bindDomOnce();
      applyStageTransform();
    }

    function onModeChanged(nextMode) {
      if (!active) return;
      if (nextMode === 'view') {
        spaceHeld = false;
        document.body.classList.remove('board-space-drag');
        void refreshThumbIfDirty();
      }
    }

    function markDirty() {
      if (active) thumbDirty = true;
    }

    return {
      init,
      onModeChanged,
      markDirty,
      exportBoard,
      isSpaceDragging: () => active && spaceHeld,
      getZoom: () => zoom,
      getCanvasSize: () => ({ ...canvasSize }),
    };
  }

  window.WABoardShell = { create };
})();
