'use strict';
/* 零依赖 PNG/BMP 编码器（自 Electron 版移植，供测试数据生成使用） */
const zlib = require('zlib');
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function encodePNG(width, height, rowFn, level) {
  const stride = width * 4 + 1;
  const raw = Buffer.allocUnsafe(stride * height);
  for (let y = 0; y < height; y++) {
    const o = y * stride;
    raw[o] = 0;
    rowFn(y, raw, o + 1, width);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: level == null ? 3 : level })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function encodeBMP(width, height, pixelFn) {
  const rowSize = Math.ceil((width * 3) / 4) * 4;
  const data = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y++) {
    const srcY = height - 1 - y;
    for (let x = 0; x < width; x++) {
      const px = pixelFn(x, srcY);
      const o = y * rowSize + x * 3;
      data[o] = px[2]; data[o + 1] = px[1]; data[o + 2] = px[0];
    }
  }
  const h = Buffer.alloc(54);
  h.write('BM', 0, 'ascii');
  h.writeUInt32LE(54 + data.length, 2);
  h.writeUInt32LE(54, 10);
  h.writeUInt32LE(40, 14);
  h.writeInt32LE(width, 18);
  h.writeInt32LE(height, 22);
  h.writeUInt16LE(1, 26);
  h.writeUInt16LE(24, 28);
  h.writeUInt32LE(data.length, 34);
  h.writeInt32LE(2835, 38);
  h.writeInt32LE(2835, 42);
  return Buffer.concat([h, data]);
}
function gradientRow(w, h, seed) {
  return function (y, buf, offset, width) {
    const t = y / Math.max(1, h - 1);
    for (let x = 0; x < width; x++) {
      const o = offset + x * 4;
      const u = x / Math.max(1, w - 1);
      let r = 30 + 150 * u + 40 * Math.sin((t + seed) * 6.28);
      let g = 50 + 140 * t + 30 * Math.cos((u + seed) * 6.28);
      let b = 90 + 120 * (1 - u) * t;
      buf[o] = r & 255; buf[o + 1] = g & 255; buf[o + 2] = b & 255; buf[o + 3] = 255;
    }
  };
}
module.exports = { encodePNG, encodeBMP, gradientRow, crc32 };
