'use strict';
/* 生成 Windows 资源用 ICO（32bpp BMP 条目，含 alpha），尺寸 16/24/32/48/64/128/256 */
const fs = require('fs');
const path = require('path');

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; } else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; } else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
function lerp(a, b, t) { return a + (b - a) * t; }

/* 在 128 设计空间绘制：圆角方块 + 深色相框 + 播放三角 + 圆点 */
function pixel(x, y, size) {
  const s = size / 128;
  const X = x / s, Y = y / s;
  const pad = 4, radius = 26;
  const inRound = (() => {
    const lx = X - pad, ly = Y - pad, rw = 128 - pad * 2, rh = 128 - pad * 2;
    if (lx < 0 || ly < 0 || lx >= rw || ly >= rh) return false;
    const rx = Math.min(Math.max(lx, radius), rw - radius);
    const ry = Math.min(Math.max(ly, radius), rh - radius);
    return Math.hypot(lx - rx, ly - ry) <= radius;
  })();
  if (!inRound) return [0, 0, 0, 0];
  const t = Math.min(1, Math.max(0, (X + Y) / 256));
  let [r, g, b] = hslToRgb(lerp(72, 96, t), 0.72, lerp(0.58, 0.48, t));
  const p2 = 16;
  if (X < p2 || Y < p2 || X >= 128 - p2 || Y >= 128 - p2) return [r, g, b, 255];
  r = 16; g = 19; b = 24;
  const nx = (X - 44) / 44, ny = (Y - 64) / 34;
  if (nx >= 0 && nx <= 1 && Math.abs(ny) <= 1 - nx) return [201, 224, 74, 255];
  if (Math.hypot(X - 34, Y - 34) < 5) return [201, 224, 74, 255];
  return [r, g, b, 255];
}

function bmpEntry(size) {
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y, size);
      const o = (y * size + x) * 4;
      px[o] = b; px[o + 1] = g; px[o + 2] = r; px[o + 3] = a;
    }
  }
  const rowBytes = Math.ceil(size / 32) * 4;
  const mask = Buffer.alloc(rowBytes * size); // AND mask（全 0：使用 alpha 通道）
  const ih = Buffer.alloc(40);
  ih.writeUInt32LE(40, 0);
  ih.writeInt32LE(size, 4);
  ih.writeInt32LE(size * 2, 8); // 高度为图像+掩码
  ih.writeUInt16LE(1, 12);
  ih.writeUInt16LE(32, 14);
  ih.writeUInt32LE(0, 16);
  ih.writeUInt32LE(px.length + mask.length, 20);
  return Buffer.concat([ih, px, mask]);
}

const sizes = [16, 24, 32, 48, 64, 128, 256];
const entries = sizes.map((s) => ({ size: s, data: bmpEntry(s) }));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(entries.length, 4);
let offset = 6 + entries.length * 16;
const dir = Buffer.alloc(entries.length * 16);
entries.forEach((e, i) => {
  const o = i * 16;
  dir[o] = e.size >= 256 ? 0 : e.size;
  dir[o + 1] = e.size >= 256 ? 0 : e.size;
  dir.writeUInt16LE(1, o + 4);
  dir.writeUInt16LE(32, o + 6);
  dir.writeUInt32LE(e.data.length, o + 8);
  dir.writeUInt32LE(offset, o + 12);
  offset += e.data.length;
});
const ico = Buffer.concat([header, dir, ...entries.map((e) => e.data)]);
const out = path.join(__dirname, '..', 'src-tauri', 'icons', 'icon.ico');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, ico);
console.log('icon.ico', ico.length, 'bytes, sizes', sizes.join('/'));
