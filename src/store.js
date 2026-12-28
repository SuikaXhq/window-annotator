// 标注存档:按 "程序名|窗口标题" 存 JSON,窗口关了再开自动恢复。
// 支持通过环境变量 WA_ANNOTATIONS_FILE 显式隔离测试路径（不改动 WA_TEST=1 默认路径，保持既有 E2E 兼容）。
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
  const custom = process.env.WA_ANNOTATIONS_FILE;
  return (custom && String(custom).trim()) ? String(custom).trim() : path.join(defaultDataDir, 'annotations.json');
}

function reload() {
  cache = null;
  cachedFile = null;
}

function loadAll() {
  const file = getFilePath();
  if (cache && cachedFile === file) return cache;
  cachedFile = file;
  try { cache = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { cache = {}; }
  return cache;
}

function load(key) {
  return loadAll()[key] || [];
}

function save(key, items) {
  const file = getFilePath();
  const all = loadAll();
  if (items && items.length) all[key] = items;
  else delete all[key];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp.${process.pid || 0}.${crypto.randomBytes(3).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(all, null, 1), 'utf8');
    fs.renameSync(tmp, file);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
    throw err;
  }
}

module.exports = {
  load,
  save,
  loadAll: () => ({ ...loadAll() }),
  getFilePath,
  setDefaultDataDir,
  reload,
};
