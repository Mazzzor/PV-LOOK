'use strict';

/*
 * 轻量图片头解析：只读文件头部字节即可得到宽高，避免为拿尺寸而整张解码。
 * 支持 PNG / JPEG / GIF / BMP / WebP(VP8/VP8L/VP8X) / SVG。
 */
const fsp = require('fs').promises;

function dimsFromBuffer(buf) {
  try {
    if (!buf || buf.length < 10) return null;

    /* PNG: 8 字节签名 + IHDR */
    if (buf.length >= 24 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }

    /* GIF */
    if (buf.slice(0, 3).toString('ascii') === 'GIF') {
      return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
    }

    /* BMP */
    if (buf[0] === 0x42 && buf[1] === 0x4d && buf.length >= 26) {
      const w = buf.readInt32LE(18);
      const h = buf.readInt32LE(22);
      return { width: Math.abs(w), height: Math.abs(h) };
    }

    /* JPEG: 扫描标记找到 SOFn */
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let off = 2;
      while (off + 4 <= buf.length) {
        if (buf[off] !== 0xff) { off++; continue; }
        let marker = buf[off + 1];
        if (marker === 0xff) { off++; continue; }
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { off += 2; continue; }
        if (marker === 0xd9 || marker === 0xda) break;
        if (off + 4 > buf.length) break;
        const len = buf.readUInt16BE(off + 2);
        if (len < 2) break;
        const isSOF = (marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7)
          || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf);
        if (isSOF && off + 9 <= buf.length) {
          return { width: buf.readUInt16BE(off + 7), height: buf.readUInt16BE(off + 5) };
        }
        off += 2 + len;
      }
      return null;
    }

    /* WebP */
    if (buf.length >= 30 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') {
      const type = buf.slice(12, 16).toString('ascii');
      if (type === 'VP8 ') {
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
      }
      if (type === 'VP8L') {
        const b0 = buf[21], b1 = buf[22], b2 = buf[23], b3 = buf[24];
        const width = 1 + (((b1 & 0x3f) << 8) | b0);
        const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return { width: width, height: height };
      }
      if (type === 'VP8X') {
        const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        return { width: width, height: height };
      }
    }

    /* SVG：解析 width/height 或 viewBox */
    const head = buf.slice(0, Math.min(buf.length, 4096)).toString('utf8');
    if (/<svg[\s>]/i.test(head)) {
      const tag = /<svg\b[^>]*>/i.exec(head);
      if (tag) {
        const t = tag[0];
        const wm = /\swidth\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(t);
        const hm = /\sheight\s*=\s*["']\s*([\d.]+)(?:px)?\s*["']/i.exec(t);
        if (wm && hm) {
          return { width: Math.round(parseFloat(wm[1])), height: Math.round(parseFloat(hm[1])) };
        }
        const vb = /viewBox\s*=\s*["']\s*[-\d.eE]+\s+[-\d.eE]+\s+([\d.eE]+)\s+([\d.eE]+)\s*["']/i.exec(t);
        if (vb) return { width: Math.round(parseFloat(vb[1])), height: Math.round(parseFloat(vb[2])) };
      }
    }
  } catch (e) { /* 解析失败按未知处理 */ }
  return null;
}

/* filePath 传入时可能已带 \\?\ 长路径前缀，由调用方决定 */
async function probeImageFile(filePath) {
  let fh = null;
  try {
    fh = await fsp.open(filePath, 'r');
    const buf = Buffer.alloc(262144);
    const res = await fh.read(buf, 0, buf.length, 0);
    const dims = dimsFromBuffer(buf.subarray(0, res.bytesRead));
    if (dims && Number.isFinite(dims.width) && Number.isFinite(dims.height) && dims.width > 0 && dims.height > 0) {
      return { width: dims.width, height: dims.height };
    }
    return null;
  } catch (e) {
    return null;
  } finally {
    if (fh) { try { await fh.close(); } catch (e) { /* ignore */ } }
  }
}

module.exports = { dimsFromBuffer, probeImageFile };
