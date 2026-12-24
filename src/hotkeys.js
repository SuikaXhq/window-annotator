// 可配置全局快捷键模块（工厂注入 settings 与 globalShortcut，支持单元测试、冲突校验、录键挂起与热重载）。
'use strict';

// 快捷键动作注册表：active=true 立即注册系统热键；active=false 仅作为后续版本配置预留。
const ACTION_DEFS = [
  {
    id: 'annotate',
    label: '标注当前窗口',
    defaultKey: 'Control+Alt+A',
    fallbacks: ['Control+Alt+A', 'Control+Alt+W', 'Control+Shift+Alt+A'],
    active: true,
  },
  {
    id: 'newBoard',
    label: '新建悬浮白板',
    defaultKey: 'Control+Alt+N',
    fallbacks: ['Control+Alt+N', 'Control+Alt+B', 'Control+Shift+Alt+N'],
    active: true,
  },
  {
    id: 'visibility',
    label: '隐藏/恢复全部标注与白板',
    defaultKey: 'Control+Alt+H',
    fallbacks: ['Control+Alt+H', 'Control+Shift+Alt+H'],
    active: true,
  },
  {
    id: 'quit',
    label: '退出程序',
    defaultKey: 'Control+Alt+Q',
    fallbacks: ['Control+Alt+Q', 'Control+Shift+Alt+Q'],
    active: true,
  },
  {
    id: 'regionShot',
    label: '区域截图',
    defaultKey: 'Control+Alt+S',
    fallbacks: ['Control+Alt+S'],
    active: false,
    reservedHint: '子项目 B 生效',
  },
  {
    id: 'pastePin',
    label: '剪贴板贴图',
    defaultKey: 'Control+Alt+V',
    fallbacks: ['Control+Alt+V'],
    active: false,
    reservedHint: '子项目 B 生效',
  },
  {
    id: 'history',
    label: '历史画布库',
    defaultKey: 'Control+Alt+L',
    fallbacks: ['Control+Alt+L'],
    active: false,
    reservedHint: '子项目 C 生效',
  },
];

const MOD_ORDER = ['Control', 'Shift', 'Alt', 'Super'];
const MOD_ALIASES = {
  ctrl: 'Control',
  control: 'Control',
  shift: 'Shift',
  alt: 'Alt',
  option: 'Alt',
  meta: 'Super',
  cmd: 'Super',
  command: 'Super',
  super: 'Super',
  win: 'Super',
};
const SPECIAL_KEYS = {
  space: 'Space',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  insert: 'Insert',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  plus: 'Plus',
  minus: '-',
  equal: '=',
  comma: ',',
  period: '.',
  slash: '/',
  backslash: '\\',
  semicolon: ';',
  quote: "'",
  bracketleft: '[',
  bracketright: ']',
  backquote: '`',
};
const VALID_SYMBOLS = new Set(['-', '=', ',', '.', '/', '\\', ';', "'", '[', ']', '`', 'Plus']);
const BARE_FORBIDDEN_FN = new Set(['F1', 'F2', 'F3', 'F4']);

// 归一化快捷键字符串（如 "ctrl + alt + n" -> "Control+Alt+N"）。
function normalizeAccelerator(raw) {
  if (raw === null || raw === undefined) return '';
  const text = String(raw).trim();
  if (!text) return '';

  const tokens = text.split('+').map((s) => s.trim()).filter(Boolean);
  const mods = new Set();
  let mainKey = '';

  for (const tok of tokens) {
    const low = tok.toLowerCase();
    if (MOD_ALIASES[low]) {
      mods.add(MOD_ALIASES[low]);
      continue;
    }
    if (mainKey) return ''; // 多个非修饰键非法
    if (/^[a-z]$/i.test(tok)) mainKey = tok.toUpperCase();
    else if (/^[0-9]$/.test(tok)) mainKey = tok;
    else if (/^f([1-9]|1[0-2])$/i.test(tok)) mainKey = tok.toUpperCase();
    else if (SPECIAL_KEYS[low]) mainKey = SPECIAL_KEYS[low];
    else if (VALID_SYMBOLS.has(tok)) mainKey = tok;
    else return '';
  }

  if (!mainKey) return '';
  const orderedMods = MOD_ORDER.filter((m) => mods.has(m));
  return orderedMods.length ? `${orderedMods.join('+')}+${mainKey}` : mainKey;
}

// 校验快捷键：空串表示禁用（合法）；否则必须带修饰键，或为裸 F5-F12（禁止裸 F1-F4 和无修饰字母/数字）。
function validateAccelerator(raw) {
  const text = raw === null || raw === undefined ? '' : String(raw).trim();
  if (!text) return { ok: true, normalized: '' };

  const normalized = normalizeAccelerator(text);
  if (!normalized) {
    return { ok: false, error: '无效的快捷键格式，请使用修饰键（如 Ctrl+Alt）搭配按键' };
  }

  const parts = normalized.split('+');
  const mainKey = parts[parts.length - 1];
  const hasMod = parts.length > 1;

  if (!hasMod) {
    if (BARE_FORBIDDEN_FN.has(mainKey)) {
      return { ok: false, error: `不建议使用单独的 ${mainKey}（易与系统或办公软件冲突），请搭配 Ctrl/Alt/Shift` };
    }
    if (/^F([5-9]|1[0-2])$/.test(mainKey)) {
      return { ok: true, normalized };
    }
    return { ok: false, error: '请至少搭配一个修饰键（Ctrl / Alt / Shift）' };
  }

  return { ok: true, normalized };
}

function formatAccelerator(acc) {
  if (!acc) return '—';
  return String(acc).replace(/Control/g, 'Ctrl').replace(/Super/g, 'Win');
}

function createHotkeys({ settings, globalShortcut, actions = {}, onChanged = null } = {}) {
  // 运行态记录每个动作的实际状态：{ configured, activeKey, status: 'ok'|'fallback'|'conflict'|'disabled'|'reserved' }
  const runtime = new Map();
  let paused = false;

  function readSavedMap() {
    if (!settings || typeof settings.get !== 'function') return {};
    const v = settings.get('hotkeys', {});
    return (v && typeof v === 'object' && !Array.isArray(v)) ? { ...v } : {};
  }

  function writeSavedMap(map) {
    if (!settings || typeof settings.set !== 'function') return;
    settings.set('hotkeys', { ...map });
  }

  function hasCustom(saved, id) {
    return Object.prototype.hasOwnProperty.call(saved, id);
  }

  function configuredOf(saved, def) {
    if (!hasCustom(saved, def.id)) return def.defaultKey;
    const raw = saved[def.id];
    if (raw === '' || raw === null) return '';
    const v = validateAccelerator(raw);
    return v.ok ? v.normalized : def.defaultKey;
  }

  function safeUnregisterAll() {
    if (globalShortcut && typeof globalShortcut.unregisterAll === 'function') {
      try { globalShortcut.unregisterAll(); } catch { /* 忽略 */ }
    }
  }

  function safeRegister(acc, fn) {
    if (!globalShortcut || typeof globalShortcut.register !== 'function') return false;
    try { return !!globalShortcut.register(acc, fn); } catch { return false; }
  }

  function emitChanged() {
    if (typeof onChanged === 'function') {
      try { onChanged(getState()); } catch { /* 忽略回调异常 */ }
    }
  }

  // 冷启动或恢复注册：优先注册用户自定义的活跃项，再对未自定义活跃项按回退链避让已占用键分配。
  function registerAll() {
    paused = false;
    safeUnregisterAll();
    runtime.clear();

    const saved = readSavedMap();
    const usedActiveKeys = new Set();

    // 先处理预留槽位（不注册 OS 全局热键）
    for (const def of ACTION_DEFS) {
      if (def.active) continue;
      const cfg = configuredOf(saved, def);
      runtime.set(def.id, {
        configured: cfg,
        activeKey: null,
        status: cfg ? 'reserved' : 'disabled',
      });
    }

    const activeDefs = ACTION_DEFS.filter((d) => d.active);
    const customDefs = activeDefs.filter((d) => hasCustom(saved, d.id));
    const defaultDefs = activeDefs.filter((d) => !hasCustom(saved, d.id));

    // 第一批：用户自定义项
    for (const def of customDefs) {
      const cfg = configuredOf(saved, def);
      if (!cfg) {
        runtime.set(def.id, { configured: '', activeKey: null, status: 'disabled' });
        continue;
      }
      const fn = actions[def.id] || (() => {});
      if (!usedActiveKeys.has(cfg) && safeRegister(cfg, fn)) {
        usedActiveKeys.add(cfg);
        runtime.set(def.id, { configured: cfg, activeKey: cfg, status: 'ok' });
      } else {
        runtime.set(def.id, { configured: cfg, activeKey: null, status: 'conflict' });
      }
    }

    // 第二批：默认回退链项（自动跳过已被第一批占用的键）
    for (const def of defaultDefs) {
      const fn = actions[def.id] || (() => {});
      let chosen = null;
      for (const candidate of def.fallbacks) {
        if (usedActiveKeys.has(candidate)) continue;
        if (safeRegister(candidate, fn)) {
          chosen = candidate;
          usedActiveKeys.add(candidate);
          break;
        }
      }
      if (chosen) {
        runtime.set(def.id, {
          configured: def.defaultKey,
          activeKey: chosen,
          status: chosen === def.defaultKey ? 'ok' : 'fallback',
        });
      } else {
        runtime.set(def.id, { configured: def.defaultKey, activeKey: null, status: 'conflict' });
      }
    }

    return getState();
  }

  function pause() {
    if (paused) return;
    paused = true;
    safeUnregisterAll();
  }

  function resume() {
    if (!paused) return;
    registerAll();
  }

  function getActiveKey(id) {
    const r = runtime.get(id);
    return r ? r.activeKey : null;
  }

  function getState() {
    const saved = readSavedMap();
    return ACTION_DEFS.map((def) => {
      const r = runtime.get(def.id) || {
        configured: configuredOf(saved, def),
        activeKey: null,
        status: def.active ? 'disabled' : 'reserved',
      };
      return {
        id: def.id,
        label: def.label,
        active: def.active,
        reservedHint: def.reservedHint || '',
        defaultKey: def.defaultKey,
        configured: r.configured,
        activeKey: r.activeKey,
        displayKey: formatAccelerator(r.activeKey || r.configured),
        status: r.status,
      };
    });
  }

  // 修改单个快捷键：遵循确定性冲突处理、OS 占用回滚与结束后统一 resume()。
  function setHotkey(id, rawAccelerator) {
    const def = ACTION_DEFS.find((d) => d.id === id);
    if (!def) {
      registerAll();
      return { ok: false, error: '未知的快捷键动作', items: getState() };
    }

    const v = validateAccelerator(rawAccelerator);
    if (!v.ok) {
      registerAll();
      return { ok: false, error: v.error, items: getState() };
    }
    const nextAcc = v.normalized;
    const saved = readSavedMap();
    const curEffective = def.active
      ? (getActiveKey(id) || configuredOf(saved, def))
      : configuredOf(saved, def);

    // 重录自身相同键视为无变更成功
    if (nextAcc && nextAcc === curEffective) {
      registerAll();
      return { ok: true, items: getState() };
    }

    let notice = '';
    const nextSaved = { ...saved };

    // 内部判重（空串禁用不参与判重）
    if (nextAcc) {
      for (const other of ACTION_DEFS) {
        if (other.id === id) continue;
        const otherKey = other.active
          ? (getActiveKey(other.id) || configuredOf(saved, other))
          : configuredOf(saved, other);
        if (!otherKey || otherKey !== nextAcc) continue;

        if (def.active && !other.active) {
          // 活跃动作撞上未上线预留槽位：自动清空预留槽位并轻提示
          nextSaved[other.id] = '';
          notice = `已自动清空预留快捷键「${other.label}」`;
        } else {
          registerAll();
          return {
            ok: false,
            error: `快捷键 ${formatAccelerator(nextAcc)} 已分配给「${other.label}」`,
            items: getState(),
          };
        }
      }
    }

    // 活跃且非禁用项：在落盘前向 OS 试探注册；若被外部软件占用则确定性回滚、不写盘
    if (def.active && nextAcc) {
      safeUnregisterAll();
      const ok = safeRegister(nextAcc, actions[id] || (() => {}));
      if (!ok) {
        registerAll(); // 回滚并恢复全部原热键
        return {
          ok: false,
          error: `快捷键 ${formatAccelerator(nextAcc)} 已被其他软件占用，已保留原设置`,
          items: getState(),
        };
      }
    }

    nextSaved[id] = nextAcc;
    writeSavedMap(nextSaved);
    registerAll();
    emitChanged();
    return { ok: true, notice, items: getState() };
  }

  function resetAll() {
    writeSavedMap({});
    registerAll();
    emitChanged();
    return { ok: true, items: getState() };
  }

  function unregisterAll() {
    paused = false;
    safeUnregisterAll();
  }

  return {
    ACTION_DEFS,
    registerAll,
    pause,
    resume,
    setHotkey,
    resetAll,
    getState,
    getActiveKey,
    unregisterAll,
    formatAccelerator,
  };
}

module.exports = {
  ACTION_DEFS,
  normalizeAccelerator,
  validateAccelerator,
  formatAccelerator,
  createHotkeys,
};
