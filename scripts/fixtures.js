'use strict';
/* 测试数据生成（零依赖）：sample / corrupt / longpath / tree / longlist / del（+ 可选 many / huge） */
const fs = require('fs');
const path = require('path');
const { encodePNG, encodeBMP, gradientRow } = require('./pnglib');

const TINY_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
const TINY_JPG = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==', 'base64');
const TINY_WEBP = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=', 'base64');

const SVG = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#15203a"/><stop offset="0.55" stop-color="#3a2450"/><stop offset="1" stop-color="#7a2f3f"/>
  </linearGradient></defs>
  <rect width="640" height="480" fill="url(#bg)"/>
  <circle cx="448" cy="144" r="52" fill="#ffd977"/>
  <polygon points="0,480 0,350 150,250 290,370 390,290 520,390 640,320 640,480" fill="#0c1220"/>
  <g fill="none" stroke="#c9e04a" stroke-width="2" opacity="0.75"><rect x="26" y="26" width="588" height="428" rx="14"/></g>
  <text x="44" y="68" font-family="Segoe UI, sans-serif" font-size="26" font-weight="700" fill="#eef2f7">Pot 看图 · SVG 矢量样张</text>
</svg>
`;

function w(dir, name, buf) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buf);
  return path.join(dir, name);
}

function sampleNames() {
  return ['01-日落山景.png', '02-竖图-海报.png', '03 带 空格 的图片.png', '04-bitmap-位图.bmp', '05-vector-矢量图.svg', '06-tiny.gif', '07-tiny.jpg', '08-tiny.webp', 'large-2400x1600.png', 'numbered-2.png', 'numbered-10.png', 'wide-1920x500.png'];
}

function prepare(root, opts) {
  const o = opts || {};
  fs.mkdirSync(root, { recursive: true });
  const S = path.join(root, 'sample');
  w(S, '01-日落山景.png', encodePNG(1280, 720, gradientRow(1280, 720, 0.1)));
  w(S, '02-竖图-海报.png', encodePNG(720, 1080, gradientRow(720, 1080, 0.4)));
  w(S, '03 带 空格 的图片.png', encodePNG(800, 600, gradientRow(800, 600, 0.7)));
  w(S, '04-bitmap-位图.bmp', encodeBMP(480, 320, (x, y) => {
    const u = x / 479, v = y / 319;
    return [(30 + 180 * u) | 0, (60 + 140 * v) | 0, (90 + 120 * (1 - u)) | 0];
  }));
  w(S, '05-vector-矢量图.svg', SVG);
  w(S, '06-tiny.gif', TINY_GIF);
  w(S, '07-tiny.jpg', TINY_JPG);
  w(S, '08-tiny.webp', TINY_WEBP);
  w(S, 'large-2400x1600.png', encodePNG(2400, 1600, gradientRow(2400, 1600, 0.9)));
  w(S, 'numbered-2.png', encodePNG(480, 360, gradientRow(480, 360, 0.2)));
  w(S, 'numbered-10.png', encodePNG(480, 360, gradientRow(480, 360, 0.6)));
  w(S, 'wide-1920x500.png', encodePNG(1920, 500, gradientRow(1920, 500, 0.3)));
  w(S, 'notes.txt', '非图片文件\n');

  const C = path.join(root, 'corrupt');
  const good1 = encodePNG(320, 240, gradientRow(320, 240, 0.3));
  w(C, '01-broken.png', Buffer.from('garbage bytes, not an image', 'utf8'));
  w(C, '02-zero.png', Buffer.alloc(0));
  w(C, '03-truncated.png', good1.subarray(0, 60));

  let longDir = path.join(root, 'longpath');
  for (const seg of ['第一层-很长的中文目录名称用于测试超长路径处理', '第二层-继续增加路径长度以超过传统260字符上限', '第三层-仍然是很长很长的中文文件夹名称', '第四层-最终目录']) {
    longDir = path.join(longDir, seg);
  }
  w(longDir, '超长路径下的图片.png', encodePNG(640, 480, gradientRow(640, 480, 0.5)));

  const tree = path.join(root, 'tree');
  const rootA = path.join(tree, 'rootA');
  const sub1 = path.join(rootA, 'sub1');
  const sub2 = path.join(rootA, 'sub2');
  w(sub1, 'a1.png', encodePNG(320, 240, gradientRow(320, 240, 0.11)));
  w(sub1, 'a2.png', encodePNG(320, 240, gradientRow(320, 240, 0.22)));
  w(sub2, 'b1.png', encodePNG(320, 240, gradientRow(320, 240, 0.33)));
  const pic1 = w(rootA, 'pic1.png', encodePNG(320, 240, gradientRow(320, 240, 0.44)));
  const pic2 = w(rootA, 'pic2.png', encodePNG(320, 240, gradientRow(320, 240, 0.55)));
  const oldT = new Date(2024, 0, 1, 10, 0, 0);
  const newT = new Date(2025, 5, 1, 10, 0, 0);
  fs.utimesSync(pic1, oldT, oldT);
  fs.utimesSync(pic2, newT, newT);

  const longList = path.join(root, 'longlist');
  const tiny = encodePNG(64, 48, gradientRow(64, 48, 0.05));
  fs.mkdirSync(longList, { recursive: true });
  for (let i = 1; i <= 150; i++) fs.writeFileSync(path.join(longList, 'pic-' + String(i).padStart(3, '0') + '.png'), tiny);

  const del = path.join(root, 'del');
  w(del, 'keep.png', encodePNG(320, 240, gradientRow(320, 240, 0.77)));
  w(del, 'to-delete.png', encodePNG(320, 240, gradientRow(320, 240, 0.88)));

  const cfg = {
    root,
    sampleDir: S,
    expectedNames: sampleNames(),
    corruptDir: C,
    longPathDir: longDir,
    longDir,
    tmpDir: path.join(root, 'tmp'),
    delDir: del,
    tree: { rootA, sub1, sub2, a1: path.join(sub1, 'a1.png'), b1File: path.join(sub2, 'b1.png'), pic1 },
    longList,
    settingsFile: '%APPDATA%\\PotImageViewer\\settings.json',
  };
  fs.mkdirSync(cfg.tmpDir, { recursive: true });

  if (o.full) {
    const many = path.join(root, 'many');
    fs.mkdirSync(many, { recursive: true });
    const small = encodePNG(256, 192, gradientRow(256, 192, 0.02));
    for (let i = 1; i <= 1200; i++) fs.writeFileSync(path.join(many, 'img-' + String(i).padStart(4, '0') + '.png'), small);
    cfg.manyDir = many;
    const huge = path.join(root, 'huge');
    w(huge, 'huge-8000x6000.png', encodePNG(8000, 6000, gradientRow(8000, 6000, 0.1), 1));
    w(huge, 'big-4000x3000.png', encodePNG(4000, 3000, gradientRow(4000, 3000, 0.4), 1));
    w(huge, 'wide-6000x1000.png', encodePNG(6000, 1000, gradientRow(6000, 1000, 0.7), 1));
    w(huge, 'mid-1920x1080-a.png', encodePNG(1920, 1080, gradientRow(1920, 1080, 0.2), 1));
    w(huge, 'broken.png', Buffer.from('not a real png', 'utf8'));
    cfg.hugeDir = huge;
  }
  return cfg;
}

module.exports = { prepare, sampleNames };

if (require.main === module) {
  const root = path.join(__dirname, '..', 'test', '.data');
  const t0 = Date.now();
  const cfg = prepare(root, { full: process.argv.includes('--full') });
  console.log('fixtures ready in', Date.now() - t0, 'ms →', root);
  console.log(JSON.stringify(Object.keys(cfg)));
}
