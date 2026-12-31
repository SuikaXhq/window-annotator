// 从 CHANGELOG.md 中按版本号提取对应章节正文，供 GitHub Actions 发布 Release 自动填充说明。
// 用法：node scripts/extract-changelog.js --version v2.0.1 --file CHANGELOG.md --out dist/RELEASE_NOTES.md
'use strict';
const fs = require('fs');
const path = require('path');

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeVersion(version) {
  return String(version || '').trim().replace(/^v/i, '');
}

/**
 * 从更新日志 Markdown 文本中提取指定版本的正文（不包含 `## [x.y.z]` 标题行本身）。
 * 未找到对应版本或章节正文为空时返回 null，便于 CI 自动回退。
 */
function extractReleaseNotes(markdown, version) {
  const cleanVer = normalizeVersion(version);
  if (!markdown || !cleanVer) return null;

  const lines = String(markdown).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  // 支持 `## [2.0.1] - 2026-12-31`、`## v2.0.1 - ...`、`## 2.0.1` 等常见二级标题格式，避免前缀误匹配（如 2.0.1 命中 2.0.10）。
  const startRe = new RegExp(`^##\\s+(?:\\[v?${escapeRegExp(cleanVer)}\\]|v?${escapeRegExp(cleanVer)})(?:\\s|$)`);

  let startIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (startRe.test(lines[i].trim())) {
      startIdx = i + 1;
      break;
    }
  }
  if (startIdx === -1) return null;

  let endIdx = lines.length;
  for (let i = startIdx; i < lines.length; i++) {
    if (/^##\s+/.test(lines[i].trim())) {
      endIdx = i;
      break;
    }
  }

  const sectionLines = lines.slice(startIdx, endIdx);
  // 去掉章节末尾用于分隔相邻版本的空行或 --- 分隔线，保持 Release 正文整洁。
  while (sectionLines.length > 0 && (sectionLines[sectionLines.length - 1].trim() === '' || /^-{3,}$/.test(sectionLines[sectionLines.length - 1].trim()))) {
    sectionLines.pop();
  }
  const body = sectionLines.join('\n').trim();
  return body ? body : null;
}

function parseArgs(argv) {
  const args = { version: '', file: 'CHANGELOG.md', out: '' };
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur === '--version' && argv[i + 1] !== undefined) args.version = argv[++i];
    else if (cur === '--file' && argv[i + 1] !== undefined) args.file = argv[++i];
    else if (cur === '--out' && argv[i + 1] !== undefined) args.out = argv[++i];
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const version = args.version || process.env.RELEASE_VERSION || process.env.GITHUB_REF_NAME || '';
  const filePath = path.resolve(args.file);
  const markdown = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  const notes = extractReleaseNotes(markdown, version);

  if (!notes) {
    process.stdout.write('FOUND=false\n');
    return;
  }

  if (args.out) {
    const outPath = path.resolve(args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, notes + '\n', 'utf8');
  } else {
    process.stdout.write(notes + '\n');
  }
  process.stdout.write('FOUND=true\n');
}

if (require.main === module) {
  main();
}

module.exports = { extractReleaseNotes, normalizeVersion };
