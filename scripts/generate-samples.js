'use strict';

/*
 * 生成自测样张（纯 Node，零依赖）：
 *   node scripts/generate-samples.js
 * 输出到 sample-images/、sample-images-corrupt/ 以及 renderer/icon.png
 */
const fs = require('fs');
const path = require('path');
const { encodePNG, encodeBMP } = require('./png-lib');

const ROOT = path.join(__dirname, '..');
const SAMPLES = path.join(ROOT, 'sample-images');
const CORRUPT = path.join(ROOT, 'sample-images-corrupt');

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
function lerp(a, b, t) { return a + (b - a) * t; }

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

function makeLut(hueA, hueB, sat, lightA, lightB) {
  const lut = [];
  const n = 256;
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    lut.push(hslToRgb(lerp(hueA, hueB, t), sat, lerp(lightA, lightB, t)));
  }
  return lut;
}

function lutColor(lut, t) {
  return lut[clamp(Math.floor(t * (lut.length - 1)), 0, lut.length - 1)];
}

function vignette(x, y, w, h, strength) {
  const vx = (x / w - 0.5) * 2;
  const vy = (y / h - 0.5) * 2;
  return 1 - strength * Math.min(1, vx * vx + vy * vy);
}

/* 1. 日落山景 */
function artSunset(x, y, w, h, lut) {
  const t = clamp((x / w * 0.55 + y / h * 0.45), 0, 1);
  let [r, g, b] = lutColor(lut, t);
  const cx = w * 0.68;
  const cy = h * 0.36;
  const rad = Math.min(w, h) * 0.15;
  const d = Math.hypot(x - cx, y - cy);
  if (d < rad) {
    const k = 1 - 0.25 * (d / rad);
    r = lerp(r, 255, 0.9 * k);
    g = lerp(g, 236, 0.9 * k);
    b = lerp(b, 190, 0.8 * k);
  } else if (d < rad * 1.5) {
    const glow = 1 - (d - rad) / (rad * 0.5);
    r = lerp(r, 255, 0.25 * glow);
    g = lerp(g, 210, 0.2 * glow);
  }
  const horizon = h * 0.7;
  const mx = x / w;
  const ridge = horizon - Math.sin(mx * Math.PI * 2.15 + 0.5) * h * 0.085 - Math.sin(mx * 7.3 + 1.1) * h * 0.022;
  if (y > ridge) {
    const depth = clamp((y - ridge) / (h - ridge + 1e-6), 0, 1);
    r = lerp(26, 8, depth);
    g = lerp(32, 10, depth);
    b = lerp(52, 18, depth);
  }
  const v = vignette(x, y, w, h, 0.16);
  return [Math.round(r * v), Math.round(g * v), Math.round(b * v)];
}

/* 2. 竖图：竖条纹 + 圆环 */
function artPortrait(x, y, w, h, lut) {
  const t = clamp(y / h, 0, 1);
  let [r, g, b] = lutColor(lut, t);
  if (Math.floor(x / 60) % 2 === 0) {
    r = lerp(r, 255, 0.05);
    g = lerp(g, 255, 0.05);
    b = lerp(b, 255, 0.05);
  }
  const cx = w / 2;
  const cy = h * 0.42;
  const d = Math.hypot(x - cx, y - cy);
  const ring = Math.min(w, h) * 0.26;
  if (Math.abs(d - ring) < 14) {
    r = 250; g = 244; b = 220;
  } else if (d < ring) {
    r = lerp(r, 12, 0.55);
    g = lerp(g, 16, 0.55);
    b = lerp(b, 24, 0.55);
  }
  if (Math.abs(x - w / 2) < 3 || Math.abs(y - h / 2) < 3) {
    r = lerp(r, 255, 0.35); g = lerp(g, 255, 0.35); b = lerp(b, 255, 0.35);
  }
  const v = vignette(x, y, w, h, 0.14);
  return [Math.round(r * v), Math.round(g * v), Math.round(b * v)];
}

/* 3. 棋盘格 */
function artChecker(x, y, w, h, lut) {
  const cell = 48;
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  const even = (cx + cy) % 2 === 0;
  const t = clamp((x / w + y / h) / 2, 0, 1);
  const base = lutColor(lut, t);
  const r = even ? base[0] : 24, g = even ? base[1] : 26, b = even ? base[2] : 34;
  const border = 16;
  if (x < border || y < border || x >= w - border || y >= h - border) {
    const v = vignette(x, y, w, h, 0.1);
    return [Math.round(r * v), Math.round(g * v), Math.round(b * v)];
  }
  return [r, g, b];
}

/* 4. 带网格线的渐变（检验大图 100% 与平移） */
function artGrid(x, y, w, h, lut) {
  const t = clamp((x / w * 0.5 + y / h * 0.5), 0, 1);
  let [r, g, b] = lutColor(lut, t);
  const cell = 160;
  if (x % cell < 2 || y % cell < 2) {
    r = lerp(r, 255, 0.22); g = lerp(g, 255, 0.22); b = lerp(b, 255, 0.22);
  }
  const cx = w / 2, cy = h / 2;
  const d = Math.hypot(x - cx, y - cy);
  if (d < 120) { r = 250; g = 248; b = 235; }
  else if (d < 150) { r = 20; g = 22; b = 28; }
  else if (d < 190) { r = lerp(r, 255, 0.25); g = lerp(g, 255, 0.25); b = lerp(b, 255, 0.25); }
  const v = vignette(x, y, w, h, 0.12);
  return [Math.round(r * v), Math.round(g * v), Math.round(b * v)];
}

/* 5. 宽幅：横向色带 */
function artWide(x, y, w, h, lut) {
  const t = clamp(x / w, 0, 1);
  let [r, g, b] = lutColor(lut, t);
  const band = Math.floor(y / (h / 6));
  if (band % 2 === 0) {
    r = lerp(r, 0, 0.12); g = lerp(g, 0, 0.12); b = lerp(b, 0, 0.12);
  }
  const sh = Math.abs(y - h / 2);
  if (sh < 5) { r = 250; g = 250; b = 240; }
  const d = Math.hypot(x - w / 2, y - h / 2);
  if (d < 110) { r = 20; g = 22; b = 30; }
  else if (d < 140) { r = 240; g = 236; b = 200; }
  return [r, g, b];
}

/* 6. 斜条纹（自然排序测试用） */
function artStripes(x, y, w, h, lut) {
  const t = clamp((x + y) / (w + h), 0, 1);
  const [r, g, b] = lutColor(lut, t);
  const stripe = Math.floor((x + y) / 26) % 2 === 0;
  if (stripe) return [r, g, b];
  return [Math.round(r * 0.45 + 18), Math.round(g * 0.45 + 18), Math.round(b * 0.45 + 22)];
}

/* 7. 应用图标：圆角方块 + 播放三角 */
function artIcon(x, y, w, h, lut) {
  const radius = 26;
  const pad = 4;
  const inRoundRect = (() => {
    const lx = x - pad, ly = y - pad, rw = w - pad * 2, rh = h - pad * 2;
    if (lx < 0 || ly < 0 || lx >= rw || ly >= rh) return false;
    const rx = clamp(lx, radius, rw - radius);
    const ry = clamp(ly, radius, rh - radius);
    return Math.hypot(lx - rx, ly - ry) <= radius;
  })();
  if (!inRoundRect) return [0, 0, 0, 0];
  const t = clamp((x + y) / (w + h), 0, 1);
  let [r, g, b] = lutColor(lut, t);
  // 内层深色相框
  const p2 = 16;
  if (x < p2 || y < p2 || x >= w - p2 || y >= h - p2) return [r, g, b, 255];
  r = 16; g = 19; b = 24;
  // 播放三角
  const nx = (x - 44) / 44;
  const ny = (y - 64) / 34;
  if (nx >= 0 && nx <= 1 && Math.abs(ny) <= 1 - nx) {
    return [201, 224, 74, 255];
  }
  // 左上角小圆点
  if (Math.hypot(x - 34, y - 34) < 5) return [201, 224, 74, 255];
  return [r, g, b, 255];
}

function writeFile(dir, name, data) {
  const full = path.join(dir, name);
  fs.writeFileSync(full, data);
  return full;
}

function generate() {
  fs.mkdirSync(SAMPLES, { recursive: true });
  fs.mkdirSync(CORRUPT, { recursive: true });

  const made = [];

  // 1) 1280x720 日落风景
  made.push(writeFile(SAMPLES, '01-日落山景.png',
    encodePNG(1280, 720, (x, y) => artSunset(x, y, 1280, 720, makeLut(215, 322, 0.72, 0.42, 0.36)))));

  // 2) 720x1080 竖图
  made.push(writeFile(SAMPLES, '02-竖图-海报.png',
    encodePNG(720, 1080, (x, y) => artPortrait(x, y, 720, 1080, makeLut(18, 285, 0.62, 0.5, 0.3)))));

  // 3) 800x600 带空格中文文件名 + 棋盘格
  made.push(writeFile(SAMPLES, '03 带 空格 的图片.png',
    encodePNG(800, 600, (x, y) => artChecker(x, y, 800, 600, makeLut(160, 205, 0.6, 0.5, 0.42)))));

  // 4) 480x320 BMP
  made.push(writeFile(SAMPLES, '04-bitmap-位图.bmp',
    encodeBMP(480, 320, (x, y) => artChecker(x + 20, y + 10, 480, 320, makeLut(12, 52, 0.78, 0.55, 0.45)))));

  // 5) SVG 矢量图
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#15203a"/>
      <stop offset="0.55" stop-color="#3a2450"/>
      <stop offset="1" stop-color="#7a2f3f"/>
    </linearGradient>
    <radialGradient id="glow" cx="70%" cy="30%" r="45%">
      <stop offset="0" stop-color="#ffe9a8" stop-opacity="0.95"/>
      <stop offset="1" stop-color="#ffe9a8" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="640" height="480" fill="url(#bg)"/>
  <rect width="640" height="480" fill="url(#glow)"/>
  <circle cx="448" cy="144" r="52" fill="#ffd977"/>
  <polygon points="0,480 0,350 150,250 290,370 390,290 520,390 640,320 640,480" fill="#0c1220"/>
  <polygon points="0,480 0,400 180,330 330,420 470,360 640,430 640,480" fill="#070a12"/>
  <g fill="none" stroke="#c9e04a" stroke-width="2" opacity="0.75">
    <rect x="26" y="26" width="588" height="428" rx="14"/>
    <path d="M26 92h588M26 388h588"/>
  </g>
  <text x="44" y="68" font-family="Segoe UI, Microsoft YaHei, sans-serif" font-size="26" font-weight="700" fill="#eef2f7">Pot 看图 · SVG 矢量样张</text>
  <text x="44" y="420" font-family="Segoe UI, sans-serif" font-size="15" fill="#aeb8c8">vector · scalable · 640 x 480</text>
</svg>
`;
  made.push(writeFile(SAMPLES, '05-vector-矢量图.svg', svg));

  // 6) GIF（1x1 静态，格式覆盖）
  made.push(writeFile(SAMPLES, '06-tiny.gif',
    Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')));

  // 7) JPEG（1x1，格式覆盖）
  made.push(writeFile(SAMPLES, '07-tiny.jpg',
    Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==', 'base64')));

  // 8) WebP（1x1，格式覆盖）
  made.push(writeFile(SAMPLES, '08-tiny.webp',
    Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=', 'base64')));

  // 9) 自然排序测试：numbered-2 应排在 numbered-10 前
  made.push(writeFile(SAMPLES, 'numbered-2.png',
    encodePNG(480, 360, (x, y) => artStripes(x, y, 480, 360, makeLut(140, 175, 0.62, 0.52, 0.42)))));
  made.push(writeFile(SAMPLES, 'numbered-10.png',
    encodePNG(480, 360, (x, y) => artStripes(x, y, 480, 360, makeLut(330, 20, 0.68, 0.52, 0.45)))));

  // 10) 2400x1600 大图
  made.push(writeFile(SAMPLES, 'large-2400x1600.png',
    encodePNG(2400, 1600, (x, y) => artGrid(x, y, 2400, 1600, makeLut(170, 275, 0.58, 0.5, 0.36)))));

  // 11) 1920x500 宽幅
  made.push(writeFile(SAMPLES, 'wide-1920x500.png',
    encodePNG(1920, 500, (x, y) => artWide(x, y, 1920, 500, makeLut(40, 300, 0.66, 0.52, 0.4)))));

  // 非图片文件（验证列表过滤）
  made.push(writeFile(SAMPLES, 'notes.txt', '这是说明文件，不应出现在图片列表中。\n'));

  // 损坏的图片（验证错误占位）
  made.push(writeFile(CORRUPT, '损坏的图片.png', 'this is not a valid png file'));

  // 应用图标（128 png + 256 ico，ico 内嵌 256x256 PNG，供 electron-builder 打包用）
  const iconDir = path.join(ROOT, 'renderer');
  fs.mkdirSync(iconDir, { recursive: true });
  made.push(writeFile(iconDir, 'icon.png',
    encodePNG(128, 128, (x, y) => artIcon(x, y, 128, 128, makeLut(72, 96, 0.72, 0.58, 0.48)))));
  const big = encodePNG(256, 256, (x, y) => artIcon(x / 2, y / 2, 128, 128, makeLut(72, 96, 0.72, 0.58, 0.48)));
  const icoHeader = Buffer.alloc(22);
  icoHeader.writeUInt16LE(0, 0);   // reserved
  icoHeader.writeUInt16LE(1, 2);   // type: icon
  icoHeader.writeUInt16LE(1, 4);   // count
  icoHeader[6] = 0;                // width 256 -> 0
  icoHeader[7] = 0;                // height 256 -> 0
  icoHeader[8] = 0;                // colors
  icoHeader[9] = 0;                // reserved
  icoHeader.writeUInt16LE(1, 10);  // planes
  icoHeader.writeUInt16LE(32, 12); // bit count
  icoHeader.writeUInt32LE(big.length, 14);
  icoHeader.writeUInt32LE(22, 18); // offset
  made.push(writeFile(iconDir, 'icon.ico', Buffer.concat([icoHeader, big])));

  return made;
}

if (require.main === module) {
  const files = generate();
  console.log('生成完成，共 ' + files.length + ' 个文件：');
  files.forEach((f) => console.log('  ' + path.relative(ROOT, f)));
}

module.exports = { generate };
