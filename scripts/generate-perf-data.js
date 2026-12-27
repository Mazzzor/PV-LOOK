'use strict';

/*
 * 性能/稳定性测试数据生成器（零依赖）：
 *   node scripts/generate-perf-data.js
 * 输出到 test/.perf-data（可用 POT_PERF_DIR 覆盖）：
 *   many/      1200 张 256x192 PNG（大目录 / 大网格 / 幻灯片压力）
 *   large/     多张超大图（8000x6000 / 4000x3000 / 6000x1000 / 1920x1080）+ 损坏图片
 *   corrupt/   good1.png / broken.png(乱码) / zero.png(0 字节) / truncated.png(截断) / good2.png
 *   empty/     空目录
 *   longpath/  超过 300 字符的超长中文路径，内含 1 张图片
 * 已存在且 manifest 匹配时跳过，可用 --force 强制重建。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { encodePNG, crc32 } = require('./png-lib');

const ROOT = path.join(__dirname, '..');
const DATA_ROOT = process.env.POT_PERF_DIR ? path.resolve(process.env.POT_PERF_DIR) : path.join(ROOT, 'test', '.perf-data');
const MANIFEST_VERSION = 4;

/* Windows 长路径前缀（>240 字符时启用） */
function lp(p) {
  const abs = path.resolve(p);
  if (process.platform === 'win32' && abs.length >= 240 && !abs.startsWith('\\\\?\\')) return '\\\\?\\' + abs;
  return abs;
}

/* 高速 PNG 编码：直接写行缓冲（行内像素函数），避免给 4800 万像素分配逐像素数组 */
function encodePNGFast(width, height, rowPixelFn) {
  const stride = width * 4 + 1;
  const raw = Buffer.allocUnsafe(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    rowPixelFn(y, raw, rowStart + 1, width);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 3 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* 300 张不同色相的 256x192 小图：竖向渐变 + 斜色块，压缩率高、解码快，便于造 1200 张规模 */
function smallRowFn(hue, seed) {
  return function (y, buf, offset, width) {
    const t = y / 192;
    for (let x = 0; x < width; x++) {
      const o = offset + x * 4;
      let r = 30 + hue * 180;
      let g = 40 + t * 190;
      let b = 70 + ((x + seed * 13) % 64) * 2;
      const bx = (x - ((seed * 37) % 180)) | 0;
      const by = (y - ((seed * 53) % 130)) | 0;
      if (bx >= 0 && bx < 46 && by >= 0 && by < 30) {
        r = 235; g = 205; b = 70;
      }
      buf[o] = r & 255; buf[o + 1] = g & 255; buf[o + 2] = b & 255; buf[o + 3] = 255;
    }
  };
}

function rowGradientRowFn(w, h, seed, gridEvery) {
  return function (y, buf, offset, width) {
    const t = y / (h - 1);
    for (let x = 0; x < width; x++) {
      const o = offset + x * 4;
      const u = x / (w - 1);
      let r = 30 + 150 * u + 40 * Math.sin((t + seed) * 6.28);
      let g = 50 + 140 * t + 30 * Math.cos((u + seed) * 6.28);
      let b = 90 + 120 * (1 - u) * t;
      if (gridEvery && (x % gridEvery < 2 || y % gridEvery < 2)) {
        r = 240; g = 238; b = 210;
      }
      buf[o] = r & 255; buf[o + 1] = g & 255; buf[o + 2] = b & 255; buf[o + 3] = 255;
    }
  };
}

function sumSize(dir) {
  let total = 0;
  for (const name of fs.readdirSync(dir)) {
    try { total += fs.statSync(path.join(dir, name)).size; } catch (e) { /* ignore */ }
  }
  return total;
}

function manifestOk() {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, '.manifest.json'), 'utf8'));
    return m.version === MANIFEST_VERSION && fs.existsSync(m.paths.many) && fs.readdirSync(m.paths.many).length >= 1200
      && fs.existsSync(m.paths.large) && fs.existsSync(m.paths.longDir) && fs.existsSync(m.paths.corrupt) && fs.existsSync(m.paths.empty);
  } catch (e) {
    return false;
  }
}

function generate(force) {
  if (!force && manifestOk()) {
    const m = JSON.parse(fs.readFileSync(path.join(DATA_ROOT, '.manifest.json'), 'utf8'));
    console.log('测试数据已存在，跳过生成：' + DATA_ROOT);
    return m;
  }
  const t0 = Date.now();
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  const many = path.join(DATA_ROOT, 'many');
  const large = path.join(DATA_ROOT, 'large');
  const corrupt = path.join(DATA_ROOT, 'corrupt');
  const empty = path.join(DATA_ROOT, 'empty');
  const longRoot = path.join(DATA_ROOT, 'longpath');
  for (const d of [many, large, corrupt, empty, longRoot]) fs.rmSync(d, { recursive: true, force: true });
  for (const d of [many, large, corrupt, empty, longRoot]) fs.mkdirSync(lp(d), { recursive: true });

  /* 1) many: 1200 张小图 */
  const MANY_N = 1200;
  const tMany = Date.now();
  for (let i = 0; i < MANY_N; i++) {
    const hue = (i % 300) / 300;
    const png = encodePNGFast(256, 192, smallRowFn(hue, i + 1));
    fs.writeFileSync(lp(path.join(many, 'img-' + String(i + 1).padStart(4, '0') + '.png')), png);
  }
  const manyMs = Date.now() - tMany;

  /* 2) large: 大图 + 损坏图 */
  const tLarge = Date.now();
  // 8000x6000（4800 万像素，解压后 RGBA 约 192MB）
  fs.writeFileSync(path.join(large, 'huge-8000x6000.png'), encodePNGFast(8000, 6000, rowGradientRowFn(8000, 6000, 0.1, 250)));
  fs.writeFileSync(path.join(large, 'big-4000x3000.png'), encodePNGFast(4000, 3000, rowGradientRowFn(4000, 3000, 0.4, 0)));
  fs.writeFileSync(path.join(large, 'wide-6000x1000.png'), encodePNGFast(6000, 1000, rowGradientRowFn(6000, 1000, 0.7, 300)));
  for (const [name, seed] of [['mid-1920x1080-a.png', 0.2], ['mid-1920x1080-b.png', 0.5], ['mid-1920x1080-c.png', 0.8]]) {
    fs.writeFileSync(path.join(large, name), encodePNGFast(1920, 1080, rowGradientRowFn(1920, 1080, seed, 0)));
  }
  fs.writeFileSync(path.join(large, 'zz-broken.png'), Buffer.from('not a real png - corrupt file for stability test', 'utf8'));
  fs.writeFileSync(path.join(large, 'notes.txt'), '非图片文件，不应出现在列表中\n');
  const largeMs = Date.now() - tLarge;

  /* 3) corrupt: 混合好坏图 */
  const good1 = encodePNGFast(320, 240, rowGradientRowFn(320, 240, 0.3, 0));
  const good2 = encodePNGFast(320, 240, rowGradientRowFn(320, 240, 0.6, 0));
  fs.writeFileSync(path.join(corrupt, '01-good1.png'), good1);
  fs.writeFileSync(path.join(corrupt, '02-broken.png'), Buffer.from('garbage bytes, not an image', 'utf8'));
  fs.writeFileSync(path.join(corrupt, '03-zero.png'), Buffer.alloc(0));
  fs.writeFileSync(path.join(corrupt, '04-truncated.png'), good1.subarray(0, 60)); // 截断在 PNG 头部之后、像素数据之前，确保无法解码
  fs.writeFileSync(path.join(corrupt, '05-good2.png'), good2);

  /* 4) longpath: 超过 300 字符的中文路径 */
  let longDir = longRoot;
  const segments = ['第一层-很长的中文目录名称用于测试超长路径处理', '第二层-继续增加路径长度以超过传统260字符上限', '第三层-仍然是很长很长的中文文件夹名称', '第四层-最终存放图片的目录'];
  for (const seg of segments) longDir = path.join(longDir, seg);
  fs.mkdirSync(lp(longDir), { recursive: true });
  const longImgName = '超长路径下的测试图片-最终文件.png';
  fs.writeFileSync(lp(path.join(longDir, longImgName)), encodePNGFast(640, 480, rowGradientRowFn(640, 480, 0.9, 80)));
  const longPathLen = path.join(longDir, longImgName).length;

  const manifest = {
    version: MANIFEST_VERSION,
    generatedAt: new Date().toISOString(),
    generationMs: Date.now() - t0,
    paths: { root: DATA_ROOT, many, large, corrupt, empty, longDir, longImg: path.join(longDir, longImgName) },
    manyCount: MANY_N,
    manyTotalBytes: sumSize(many),
    largeFiles: fs.readdirSync(large).map((n) => ({ name: n, size: fs.statSync(path.join(large, n)).size })),
    corruptFiles: fs.readdirSync(corrupt).map((n) => ({ name: n, size: fs.statSync(path.join(corrupt, n)).size })),
    longPath: { dir: longDir, file: path.join(longDir, longImgName), length: longPathLen },
    stats: { manyMs, largeMs },
  };
  fs.writeFileSync(path.join(DATA_ROOT, '.manifest.json'), JSON.stringify(manifest, null, 2));
  console.log('测试数据生成完成（' + (Date.now() - t0) + 'ms）：' + DATA_ROOT);
  console.log('  many: ' + MANY_N + ' 张，' + (manifest.manyTotalBytes / 1024 / 1024).toFixed(1) + ' MB，生成 ' + manyMs + 'ms');
  console.log('  large: ' + manifest.largeFiles.map((f) => f.name + '=' + (f.size / 1024 / 1024).toFixed(2) + 'MB').join(', ') + '，生成 ' + largeMs + 'ms');
  console.log('  corrupt: ' + manifest.corruptFiles.length + ' 个文件；longPath 长度 = ' + longPathLen);
  return manifest;
}

if (require.main === module) {
  generate(process.argv.includes('--force'));
}

module.exports = { generate, DATA_ROOT };
