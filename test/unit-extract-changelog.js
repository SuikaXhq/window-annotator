// 更新日志提取脚本单元测试（纯 Node，验证版本解析、CRLF 兼容、缺失回退与命令行写出）。
// 用法：node test/unit-extract-changelog.js
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const { extractReleaseNotes } = require('../scripts/extract-changelog');

let n = 0;
let fails = 0;
function check(name, fn) {
  n++;
  try { fn(); console.log('PASS - ' + name); }
  catch (e) { fails++; console.log('FAIL - ' + name + ' -> ' + ((e && e.stack) || e)); }
}

const sample = [
  '# 更新日志（CHANGELOG）',
  '',
  '## [Unreleased]',
  '',
  '### 待发布',
  '- 一些草稿内容',
  '',
  '## [2.0.1] - 2026-12-31',
  '',
  '### 新增',
  '- 全局界面主题切换（简洁风 / 液态玻璃）',
  '',
  '### 修复',
  '- 修复 DXGI 截图报错',
  '',
  '## [2.0.0] - 2026-12-28',
  '',
  '### 新增',
  '- 独立悬浮白板与历史画布库',
  '',
].join('\n');

check('按版本号精准截取中间版本章节（兼容 v 前缀）', () => {
  const notes = extractReleaseNotes(sample, 'v2.0.1');
  assert.ok(notes.includes('### 新增'));
  assert.ok(notes.includes('全局界面主题切换'));
  assert.ok(notes.includes('修复 DXGI 截图报错'));
  assert.ok(!notes.includes('一些草稿内容'));
  assert.ok(!notes.includes('独立悬浮白板与历史画布库'));
  assert.ok(!notes.includes('## [2.0.1]'), '正文不包含二级版本标题本身，避免与 Release 标题重复');
});

check('无方括号版本标题与 CRLF 换行均可正常解析', () => {
  const crlf = '# CHANGELOG\r\n\r\n## v2.0.2 - 2027-01-01\r\n\r\n### 优化\r\n- 性能优化\r\n\r\n## 2.0.1\r\n- 旧版\r\n';
  const notes = extractReleaseNotes(crlf, '2.0.2');
  assert.strictEqual(notes, '### 优化\n- 性能优化');
});

check('末尾版本章节正确截取到文件结尾', () => {
  const notes = extractReleaseNotes(sample, '2.0.0');
  assert.strictEqual(notes, '### 新增\n- 独立悬浮白板与历史画布库');
});

check('自动剔除章节末尾的 --- 分隔线', () => {
  const md = '# CHANGELOG\n\n## [2.0.1] - 2026-12-31\n\n### 修复\n- 修复问题\n\n---\n\n## [2.0.0] - 2026-12-28\n- 旧版\n';
  assert.strictEqual(extractReleaseNotes(md, '2.0.1'), '### 修复\n- 修复问题');
});

check('未找到目标版本或章节为空时返回 null（供 CI 自动回退）', () => {
  assert.strictEqual(extractReleaseNotes(sample, '9.9.9'), null);
  assert.strictEqual(extractReleaseNotes('## [1.0.0]\n\n## [0.9.0]\n- init\n', '1.0.0'), null);
  assert.strictEqual(extractReleaseNotes(sample, ''), null);
});

check('避免版本前缀误匹配（例如 2.0.1 不命中 2.0.10）', () => {
  const md = '# CHANGELOG\n\n## [2.0.10] - 2027-01-02\n- 十分\n\n## [2.0.1] - 2026-12-31\n- 一分\n';
  assert.strictEqual(extractReleaseNotes(md, '2.0.1'), '- 一分');
  assert.strictEqual(extractReleaseNotes(md, '2.0.10'), '- 十分');
});

check('CLI 模式正确写出输出文件并报告 found=true/false', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-changelog-'));
  try {
    const mdPath = path.join(tmpDir, 'CHANGELOG.md');
    const outPath = path.join(tmpDir, 'RELEASE_NOTES.md');
    fs.writeFileSync(mdPath, sample, 'utf8');

    const stdoutFound = execFileSync(process.execPath, [
      path.resolve(__dirname, '../scripts/extract-changelog.js'),
      '--version', 'v2.0.1',
      '--file', mdPath,
      '--out', outPath,
    ], { encoding: 'utf8' });
    assert.ok(stdoutFound.includes('FOUND=true'));
    assert.ok(fs.existsSync(outPath));
    assert.ok(fs.readFileSync(outPath, 'utf8').includes('修复 DXGI 截图报错'));

    const missingOut = path.join(tmpDir, 'MISSING_NOTES.md');
    const stdoutMissing = execFileSync(process.execPath, [
      path.resolve(__dirname, '../scripts/extract-changelog.js'),
      '--version', 'v9.9.9',
      '--file', mdPath,
      '--out', missingOut,
    ], { encoding: 'utf8' });
    assert.ok(stdoutMissing.includes('FOUND=false'));
    assert.strictEqual(fs.existsSync(missingOut), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(fails === 0 ? `ALL PASS (${n})` : `${fails}/${n} FAILED`);
process.exit(fails === 0 ? 0 : 1);
