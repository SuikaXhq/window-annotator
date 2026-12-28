// 零外部 npm 依赖多尺寸 Windows ICO 图标合成脚本：
// 从高清正方形 assets/icon-512.png（768x768）高质量双三次缩放出标准 16/24/32/48/64/128/256 七帧 PNG-in-ICO。
// 用法：node scripts/build-icon.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ASSETS_DIR = path.join(__dirname, '..', 'assets');
const SRC_PNG = path.join(ASSETS_DIR, 'icon-512.png');
const OUT_ICO = path.join(ASSETS_DIR, 'icon.ico');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

function readPngDims(buf) {
  if (!buf || buf.length < 24) throw new Error('无效 PNG 数据');
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('PNG 文件头校验失败');
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

function buildIcoBuffer(pngEntries) {
  const count = pngEntries.length;
  const headerSize = 6;
  const dirEntrySize = 16;
  const dataStart = headerSize + count * dirEntrySize;

  const header = Buffer.alloc(headerSize);
  header.writeUInt16LE(0, 0);     // Reserved
  header.writeUInt16LE(1, 2);     // Type: 1 = ICO
  header.writeUInt16LE(count, 4); // Image count

  const dirEntries = [];
  let offset = dataStart;

  for (const { width, height, data } of pngEntries) {
    const entry = Buffer.alloc(dirEntrySize);
    entry.writeUInt8(width >= 256 ? 0 : width, 0);
    entry.writeUInt8(height >= 256 ? 0 : height, 1);
    entry.writeUInt8(0, 2);           // Color palette
    entry.writeUInt8(0, 3);           // Reserved
    entry.writeUInt16LE(1, 4);        // Color planes
    entry.writeUInt16LE(32, 6);       // Bits per pixel
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.data)]);
}

function renderResizedPngsWindows(srcPng, outDir, sizes) {
  const ps = [
    'Add-Type -AssemblyName System.Drawing;',
    `$src = [System.Drawing.Image]::FromFile('${srcPng.replace(/'/g, "''")}');`,
    'try {',
    `  foreach ($sz in @(${sizes.join(',')})) {`,
    '    $bmp = New-Object System.Drawing.Bitmap($sz, $sz);',
    '    $g = [System.Drawing.Graphics]::FromImage($bmp);',
    '    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic;',
    '    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality;',
    '    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality;',
    '    $g.Clear([System.Drawing.Color]::Transparent);',
    '    $g.DrawImage($src, 0, 0, $sz, $sz);',
    `    $bmp.Save((Join-Path '${outDir.replace(/'/g, "''")}' ("frame_" + $sz + ".png")), [System.Drawing.Imaging.ImageFormat]::Png);`,
    '    $g.Dispose(); $bmp.Dispose();',
    '  }',
    '} finally { $src.Dispose(); }',
  ].join(' ');
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], { stdio: 'inherit' });
}

function main() {
  if (!fs.existsSync(SRC_PNG)) {
    throw new Error(`找不到源图标：${SRC_PNG}`);
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-icon-'));
  try {
    renderResizedPngsWindows(SRC_PNG, tmpDir, SIZES);
    const entries = SIZES.map((sz) => {
      const data = fs.readFileSync(path.join(tmpDir, `frame_${sz}.png`));
      const { width, height } = readPngDims(data);
      if (width !== sz || height !== sz) {
        throw new Error(`生成帧尺寸异常：期望 ${sz}x${sz}，实际 ${width}x${height}`);
      }
      return { width, height, data };
    });
    const ico = buildIcoBuffer(entries);
    fs.writeFileSync(OUT_ICO, ico);
    console.log(`已生成 ${OUT_ICO}（共 ${entries.length} 帧：${entries.map((e) => `${e.width}x${e.height}`).join(', ')}，${ico.length} bytes）`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (require.main === module) main();
module.exports = { buildIcoBuffer, readPngDims };
