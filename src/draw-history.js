// 可逆 Undo / Redo 命令事务栈（双端 IIFE：同时挂载 window.WADrawHistory 与 module.exports，零 Electron/DOM 依赖）。
// 支持 add / del / update / replace / clear 五类原子事务、400ms 同类微调合并与白板扩纸坐标联动。
(function () {
  'use strict';

  function clone(v) {
    return JSON.parse(JSON.stringify(v));
  }

  function createHistory({ maxSteps = 100, mergeWindowMs = 400 } = {}) {
    const limit = Math.max(1, Math.floor(Number(maxSteps) || 100));
    let undoStack = [];
    let redoStack = [];

    function snapshotEntry(entry) {
      if (!entry || !entry.op) return null;
      if (entry.op === 'add' || entry.op === 'del') {
        return { op: entry.op, item: clone(entry.item), index: Math.max(0, Math.floor(Number(entry.index) || 0)) };
      }
      if (entry.op === 'update') {
        return {
          op: 'update',
          id: entry.id,
          before: clone(entry.before),
          after: clone(entry.after),
          mergeKey: entry.mergeKey || null,
          ts: Number.isFinite(entry.ts) ? entry.ts : Date.now(),
        };
      }
      if (entry.op === 'replace') {
        const removed = Array.isArray(entry.removed)
          ? entry.removed.map((r) => ({ item: clone(r.item), index: Math.max(0, Math.floor(Number(r.index) || 0)) }))
            .sort((a, b) => a.index - b.index)
          : [];
        const added = Array.isArray(entry.added)
          ? entry.added.map((a) => ({ item: clone(a.item), index: Math.max(0, Math.floor(Number(a.index) || 0)) }))
            .sort((a, b) => a.index - b.index)
          : [];
        return { op: 'replace', removed, added };
      }
      if (entry.op === 'clear') {
        return { op: 'clear', items: clone(Array.isArray(entry.items) ? entry.items : []) };
      }
      return null;
    }

    function push(rawEntry) {
      const entry = snapshotEntry(rawEntry);
      if (!entry) return;
      redoStack = [];

      if (entry.op === 'update' && entry.mergeKey && undoStack.length > 0) {
        const top = undoStack[undoStack.length - 1];
        if (top.op === 'update' && top.mergeKey === entry.mergeKey && (entry.ts - top.ts) <= mergeWindowMs) {
          top.after = entry.after;
          top.ts = entry.ts;
          return;
        }
      }

      undoStack.push(entry);
      while (undoStack.length > limit) undoStack.shift();
    }

    function applyUndoEntry(list, entry) {
      const next = list.slice();
      let affectedId = null;

      if (entry.op === 'add') {
        const idx = next.findIndex((it) => String(it.id) === String(entry.item.id));
        if (idx !== -1) next.splice(idx, 1);
        affectedId = entry.item.id;
      } else if (entry.op === 'del') {
        const pos = Math.min(entry.index, next.length);
        next.splice(pos, 0, clone(entry.item));
        affectedId = entry.item.id;
      } else if (entry.op === 'update') {
        const idx = next.findIndex((it) => String(it.id) === String(entry.id));
        if (idx !== -1) next[idx] = clone(entry.before);
        affectedId = entry.id;
      } else if (entry.op === 'replace') {
        const addedIds = new Set(entry.added.map((a) => String(a.item.id)));
        const filtered = next.filter((it) => !addedIds.has(String(it.id)));
        for (const r of entry.removed) {
          filtered.splice(Math.min(r.index, filtered.length), 0, clone(r.item));
        }
        return { items: filtered, affectedId: entry.removed[0] ? entry.removed[0].item.id : null };
      } else if (entry.op === 'clear') {
        return { items: clone(entry.items), affectedId: null };
      }
      return { items: next, affectedId };
    }

    function applyRedoEntry(list, entry) {
      const next = list.slice();
      let affectedId = null;

      if (entry.op === 'add') {
        const pos = Math.min(entry.index, next.length);
        next.splice(pos, 0, clone(entry.item));
        affectedId = entry.item.id;
      } else if (entry.op === 'del') {
        const idx = next.findIndex((it) => String(it.id) === String(entry.item.id));
        if (idx !== -1) next.splice(idx, 1);
        affectedId = entry.item.id;
      } else if (entry.op === 'update') {
        const idx = next.findIndex((it) => String(it.id) === String(entry.id));
        if (idx !== -1) next[idx] = clone(entry.after);
        affectedId = entry.id;
      } else if (entry.op === 'replace') {
        const removedIds = new Set(entry.removed.map((r) => String(r.item.id)));
        const filtered = next.filter((it) => !removedIds.has(String(it.id)));
        for (const a of entry.added) {
          filtered.splice(Math.min(a.index, filtered.length), 0, clone(a.item));
        }
        return { items: filtered, affectedId: entry.added[0] ? entry.added[0].item.id : null };
      } else if (entry.op === 'clear') {
        return { items: [], affectedId: null };
      }
      return { items: next, affectedId };
    }

    function undo(items) {
      if (!undoStack.length) return { changed: false, items: Array.isArray(items) ? items : [], affectedId: null, op: null };
      const entry = undoStack.pop();
      redoStack.push(entry);
      const res = applyUndoEntry(Array.isArray(items) ? items : [], entry);
      return { changed: true, items: res.items, affectedId: res.affectedId, op: entry.op };
    }

    function redo(items) {
      if (!redoStack.length) return { changed: false, items: Array.isArray(items) ? items : [], affectedId: null, op: null };
      const entry = redoStack.pop();
      undoStack.push(entry);
      const res = applyRedoEntry(Array.isArray(items) ? items : [], entry);
      return { changed: true, items: res.items, affectedId: res.affectedId, op: entry.op };
    }

    function shiftEntry(entry, dx, dy, shiftFn) {
      if (!entry || typeof shiftFn !== 'function') return;
      if (entry.op === 'add' || entry.op === 'del') {
        if (entry.item) shiftFn(entry.item, dx, dy);
      } else if (entry.op === 'update') {
        if (entry.before) shiftFn(entry.before, dx, dy);
        if (entry.after) shiftFn(entry.after, dx, dy);
      } else if (entry.op === 'replace') {
        for (const r of entry.removed) if (r.item) shiftFn(r.item, dx, dy);
        for (const a of entry.added) if (a.item) shiftFn(a.item, dx, dy);
      } else if (entry.op === 'clear') {
        for (const it of entry.items) if (it) shiftFn(it, dx, dy);
      }
    }

    function shiftAll(dx, dy, shiftFn) {
      if ((!dx && !dy) || typeof shiftFn !== 'function') return;
      for (const e of undoStack) shiftEntry(e, dx, dy, shiftFn);
      for (const e of redoStack) shiftEntry(e, dx, dy, shiftFn);
    }

    function reset() {
      undoStack = [];
      redoStack = [];
    }

    function canUndo() { return undoStack.length > 0; }
    function canRedo() { return redoStack.length > 0; }
    function counts() { return { undo: undoStack.length, redo: redoStack.length }; }

    return { push, undo, redo, shiftAll, reset, canUndo, canRedo, counts };
  }

  const api = { createHistory };
  if (typeof window !== 'undefined') window.WADrawHistory = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
