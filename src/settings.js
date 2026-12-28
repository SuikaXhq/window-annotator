// 轻量设置项(滚动灵敏度、快捷键、历史清理规则等),存 data/settings.json。
// 支持通过环境变量 WA_SETTINGS_FILE 显式隔离测试路径（不改动 WA_TEST=1 默认路径）。
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let defaultDataDir = path.join(__dirname, '..', 'data');
let cache = null;
let cachedFile = null;

function setDefaultDataDir(dir) {
  if (!dir) return;
  defaultDataDir = String(dir);
  cache = null;
  cachedFile = null;
}

function getFilePath() {
  const custom = process.env.WA_SETTINGS_FILE;
  return (custom && String(custom).trim()) ? String(custom).trim() : path.join(defaultDataDir, 'settings.json');
}

function reload() {
  cache = null;
  cachedFile = null;
}

function all() {
  const file = getFilePath();
  if (cache && cachedFile === file) return cache;
  cachedFile = file;
  try { cache = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { cache = {}; }
  return cache;
}

function get(key, dflt) {
  const v = all()[key];
  return v === undefined ? dflt : v;
}

function set(key, value) {
  const file = getFilePath();
  const c = all();
  c[key] = value;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid || 0}.${crypto.randomBytes(3).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(c, null, 1), 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
    throw err;
  }
}

module.exports = { get, set, getFilePath, setDefaultDataDir, reload };
