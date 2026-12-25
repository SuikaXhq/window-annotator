// 顶层选中态虚线框与控制点交互层（IIFE 封装，挂载 window.WASelectionLayer，不直接访问 IPC）。
// 仅在 select 工具下接管指针事件，支持精准点选、平移、端点/4角/8向手柄拖拽（含 scale 自动烘焙）、双击编辑与键盘微调。
(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function create(host) {
    const svgEl = host.svgEl;
    const geom = window.WADrawGeom;
    let selectedId = null;
    let drag = null;

    function getZoom() {
      const z = typeof host.getZoom === 'function' ? host.getZoom() : 1;
      return Number.isFinite(z) && z > 0 ? z : 1;
    }

    function hitOpts() {
      return {
        zoom: getZoom(),
        getItemOffsetY: host.getItemOffsetY,
        getNoteBox: host.getNoteBox,
        isVisible: host.isVisible,
      };
    }

    function findItem(id) {
      if (id === null || id === undefined) return null;
      const list = host.getItems() || [];
      return list.find((it) => String(it.id) === String(id)) || null;
    }

    function notifyChange() {
      if (typeof host.onSelectionChange === 'function') {
        host.onSelectionChange(selectedId, findItem(selectedId));
      }
    }

    function renderOverlay() {
      if (!svgEl) return;
      svgEl.innerHTML = '';
      if (host.getMode() !== 'draw') return;
      const item = findItem(selectedId);
      if (!item) {
        if (selectedId !== null) {
          selectedId = null;
          notifyChange();
        }
        return;
      }
      if (host.isVisible && !host.isVisible(item)) return;

      const opts = hitOpts();
      const spec = geom.getSelectionSpec(item, opts);
      if (!spec) return;

      const z = getZoom();
      const sw = 1.5 / z;
      const dash = `${4 / z} ${3 / z}`;
      const rVis = 4.5 / z;

      if (spec.kind === 'endpoints') {
        const line = document.createElementNS(SVG_NS, 'line');
        line.setAttribute('class', 'sel-guide');
        line.setAttribute('x1', spec.line[0][0]);
        line.setAttribute('y1', spec.line[0][1]);
        line.setAttribute('x2', spec.line[1][0]);
        line.setAttribute('y2', spec.line[1][1]);
        line.setAttribute('stroke', '#2589ff');
        line.setAttribute('stroke-width', String(sw));
        line.setAttribute('stroke-dasharray', dash);
        svgEl.appendChild(line);
      } else if (spec.kind === 'box') {
        const rect = document.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('class', 'sel-box');
        rect.setAttribute('x', spec.box.x);
        rect.setAttribute('y', spec.box.y);
        rect.setAttribute('width', Math.max(1, spec.box.w));
        rect.setAttribute('height', Math.max(1, spec.box.h));
        rect.setAttribute('fill', 'none');
        rect.setAttribute('stroke', '#2589ff');
        rect.setAttribute('stroke-width', String(sw));
        rect.setAttribute('stroke-dasharray', dash);
        if (spec.rot) {
          rect.setAttribute('transform', `rotate(${spec.rot} ${spec.center[0]} ${spec.center[1]})`);
        }
        svgEl.appendChild(rect);
      }

      for (const h of spec.handles) {
        const c = document.createElementNS(SVG_NS, 'circle');
        c.setAttribute('class', 'sel-handle');
        c.dataset.handle = h.id;
        c.setAttribute('cx', h.x);
        c.setAttribute('cy', h.y);
        c.setAttribute('r', String(rVis));
        c.setAttribute('fill', '#ffffff');
        c.setAttribute('stroke', '#2589ff');
        c.setAttribute('stroke-width', String(1.6 / z));
        svgEl.appendChild(c);
      }

      // 选中元素右上角外侧「圆圈红叉」快捷删除按钮
      if (spec.deleteBtn) {
        const dx = spec.deleteBtn.x;
        const dyBtn = spec.deleteBtn.y;
        const rDel = 9 / z;
        const arm = 3.5 / z;
        const g = document.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'sel-delete');
        g.dataset.action = 'delete';
        const bg = document.createElementNS(SVG_NS, 'circle');
        bg.setAttribute('class', 'sel-delete-bg');
        bg.setAttribute('cx', String(dx));
        bg.setAttribute('cy', String(dyBtn));
        bg.setAttribute('r', String(rDel));
        bg.setAttribute('fill', '#e5484d');
        bg.setAttribute('stroke', '#ffffff');
        bg.setAttribute('stroke-width', String(1.5 / z));
        const xMark = document.createElementNS(SVG_NS, 'path');
        xMark.setAttribute('class', 'sel-delete-x');
        xMark.setAttribute('d', `M${dx - arm} ${dyBtn - arm} L${dx + arm} ${dyBtn + arm} M${dx + arm} ${dyBtn - arm} L${dx - arm} ${dyBtn + arm}`);
        xMark.setAttribute('stroke', '#ffffff');
        xMark.setAttribute('stroke-width', String(1.8 / z));
        xMark.setAttribute('stroke-linecap', 'round');
        xMark.setAttribute('fill', 'none');
        g.appendChild(bg);
        g.appendChild(xMark);
        svgEl.appendChild(g);
      }
    }

    function hitDeleteBtn(item, pt) {
      if (!item) return false;
      const spec = geom.getSelectionSpec(item, hitOpts());
      if (!spec || !spec.deleteBtn) return false;
      const rHit = 11 / getZoom();
      return Math.hypot(pt[0] - spec.deleteBtn.x, pt[1] - spec.deleteBtn.y) <= rHit;
    }

    function hitHandle(item, pt) {
      if (!item) return null;
      const spec = geom.getSelectionSpec(item, hitOpts());
      if (!spec || !spec.handles) return null;
      const rHit = 9 / getZoom();
      for (const h of spec.handles) {
        if (Math.hypot(pt[0] - h.x, pt[1] - h.y) <= rHit) return h;
      }
      return null;
    }

    function select(id) {
      const target = findItem(id);
      const nextId = target ? target.id : null;
      const changed = String(selectedId) !== String(nextId);
      selectedId = nextId;
      renderOverlay();
      if (changed) notifyChange();
    }

    function clear() {
      drag = null;
      const changed = selectedId !== null;
      selectedId = null;
      if (svgEl) {
        svgEl.innerHTML = '';
        svgEl.style.cursor = '';
      }
      if (changed) notifyChange();
    }

    function refresh() {
      if (selectedId !== null && !findItem(selectedId)) {
        selectedId = null;
        if (svgEl) svgEl.innerHTML = '';
        notifyChange();
        return;
      }
      renderOverlay();
    }

    function nudge(dx, dy) {
      const item = findItem(selectedId);
      if (!item || (!dx && !dy)) return false;
      const before = clone(item);
      geom.translateItem(item, dx, dy);
      if (typeof host.onItemMutated === 'function') host.onItemMutated(item, { preview: false });
      renderOverlay();
      if (typeof host.onCommitUpdate === 'function') {
        host.onCommitUpdate(item.id, before, clone(item), 'nudge:' + item.id);
      }
      return true;
    }

    function applyOrigState(item, snap) {
      for (const k of Object.keys(item)) {
        if (!Object.prototype.hasOwnProperty.call(snap, k)) delete item[k];
      }
      Object.assign(item, clone(snap));
    }

    function finishDrag() {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (!d.moved) return;
      const item = findItem(d.id);
      if (!item) return;
      if (typeof host.onItemMutated === 'function') host.onItemMutated(item, { preview: false });
      renderOverlay();
      if (typeof host.onCommitUpdate === 'function') {
        host.onCommitUpdate(item.id, d.beforeSnap, clone(item), null);
      }
    }

    if (svgEl) {
      svgEl.addEventListener('mousedown', (e) => {
        if (host.getMode() !== 'draw' || host.getTool() !== 'select' || e.button !== 0) return;
        if (host.isSpaceDragging && host.isSpaceDragging()) return;
        const pt = host.toCanvasPt(e.clientX, e.clientY);

        // 0) 最优先检测右上角圆圈红叉删除按钮
        const curItem = findItem(selectedId);
        if (curItem && hitDeleteBtn(curItem, pt)) {
          e.stopPropagation();
          e.preventDefault();
          if (typeof host.onDeleteSelected === 'function') host.onDeleteSelected(curItem.id);
          return;
        }

        // 1) 优先检查当前选中对象的控制柄
        const h = hitHandle(curItem, pt);
        if (curItem && h) {
          e.stopPropagation();
          drag = {
            kind: 'handle',
            id: curItem.id,
            handle: h.id,
            beforeSnap: clone(curItem),
            baked: false,
            origItem: null,
            origBox: null,
            startPt: pt,
            moved: false,
          };
          return;
        }

        // 2) 点选画布对象（含顶层 note/loupe → 矢量图形 → 底层 stamp）
        const hit = geom.hitTestItems(host.getItems(), pt, hitOpts());
        if (hit) {
          e.stopPropagation();
          select(hit.id);
          drag = {
            kind: 'move',
            id: hit.id,
            beforeSnap: clone(hit),
            origItem: clone(hit),
            startPt: pt,
            moved: false,
          };
          return;
        }

        // 3) 点空白处取消选中
        clear();
      });

      svgEl.addEventListener('dblclick', (e) => {
        if (host.getMode() !== 'draw' || host.getTool() !== 'select') return;
        if (host.isSpaceDragging && host.isSpaceDragging()) return;
        const pt = host.toCanvasPt(e.clientX, e.clientY);
        const hit = geom.hitTestItems(host.getItems(), pt, hitOpts());
        if (!hit) return;
        e.stopPropagation();
        select(hit.id);
        if (hit.type === 'note' && typeof host.onDblClickNote === 'function') {
          host.onDblClickNote(hit);
        } else if (hit.type === 'step' && typeof host.onDblClickStep === 'function') {
          host.onDblClickStep(hit);
        }
      });
    }

    window.addEventListener('mousemove', (e) => {
      if (host.getMode() !== 'draw') return;
      if (drag) {
        const item = findItem(drag.id);
        if (!item) { drag = null; return; }
        const pt = host.toCanvasPt(e.clientX, e.clientY);
        const moveThresh = 1 / getZoom();
        if (!drag.moved && Math.hypot(pt[0] - drag.startPt[0], pt[1] - drag.startPt[1]) < moveThresh) return;
        drag.moved = true;

        if (drag.kind === 'move') {
          const dx = pt[0] - drag.startPt[0];
          const dy = pt[1] - drag.startPt[1];
          applyOrigState(item, drag.origItem);
          geom.translateItem(item, dx, dy);
        } else if (drag.kind === 'handle') {
          if (!drag.baked) {
            // 首次真正拖动控制柄时烘焙 scale，确保未拖动的轻点不污染对象。
            const measured = item.type === 'note' && host.getNoteBox ? host.getNoteBox(item) : null;
            if (Math.abs(geom.itemScaleOf(item) - 1) > 1e-4) {
              geom.bakeItemScale(item, measured);
              if (typeof host.onItemMutated === 'function') host.onItemMutated(item, { preview: true });
            }
            drag.origItem = clone(item);
            drag.origBox = item.type === 'note' && host.getNoteBox
              ? (host.getNoteBox(item) || geom.logicalBoundsOf(item, hitOpts()))
              : geom.logicalBoundsOf(item, hitOpts());
            drag.baked = true;
          }
          const itemDy = host.getItemOffsetY ? (host.getItemOffsetY(item) || 0) : 0;
          const adjPt = [pt[0], pt[1] - itemDy];
          applyOrigState(item, drag.origItem);
          geom.resizeItemByHandle(item, drag.handle, adjPt, {
            shiftKey: e.shiftKey,
            origItem: drag.origItem,
            origBox: drag.origBox,
            getNoteBox: host.getNoteBox,
          });
        }
        if (typeof host.onItemMutated === 'function') host.onItemMutated(item, { preview: true });
        renderOverlay();
        return;
      }

      // 非拖拽态：select 工具下根据悬停位置动态更新指针光标与红叉高亮
      if (host.getTool() !== 'select' || !svgEl) return;
      if (host.isSpaceDragging && host.isSpaceDragging()) return;
      const pt = host.toCanvasPt(e.clientX, e.clientY);
      const curItem = findItem(selectedId);
      const delGroup = svgEl.querySelector('.sel-delete');
      const overDel = !!(curItem && hitDeleteBtn(curItem, pt));
      if (delGroup) delGroup.classList.toggle('hover', overDel);
      if (overDel) {
        svgEl.style.cursor = 'pointer';
        return;
      }
      const h = hitHandle(curItem, pt);
      if (h) {
        svgEl.style.cursor = h.cursor || 'pointer';
        return;
      }
      const hit = geom.hitTestItems(host.getItems(), pt, hitOpts());
      svgEl.style.cursor = hit ? 'move' : 'default';
    });

    window.addEventListener('mouseup', () => {
      if (drag) finishDrag();
    });
    window.addEventListener('blur', () => {
      if (drag) finishDrag();
    });

    return {
      select,
      clear,
      refresh,
      nudge,
      getSelectedId: () => selectedId,
      isDragging: () => !!drag,
    };
  }

  window.WASelectionLayer = { create };
})();
