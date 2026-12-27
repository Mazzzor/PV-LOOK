'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const meta = require('../src/image-meta');
const fileService = require('../src/file-service');

const SAMPLES = path.join(__dirname, '..', 'sample-images');

test('probeImage：从文件头解析 PNG / BMP / SVG / GIF / WebP 尺寸', async () => {
  const cases = [
    ['01-日落山景.png', 1280, 720],
    ['02-竖图-海报.png', 720, 1080],
    ['03 带 空格 的图片.png', 800, 600],
    ['04-bitmap-位图.bmp', 480, 320],
    ['05-vector-矢量图.svg', 640, 480],
    ['large-2400x1600.png', 2400, 1600],
    ['wide-1920x500.png', 1920, 500],
  ];
  for (const [name, w, h] of cases) {
    const dims = await meta.probeImageFile(path.join(SAMPLES, name));
    assert.deepEqual(dims, { width: w, height: h }, name + ' -> ' + JSON.stringify(dims));
  }
  // 1x1 小图（gif/webp）也能从头解析
  const gif = await meta.probeImageFile(path.join(SAMPLES, '06-tiny.gif'));
  assert.deepEqual(gif, { width: 1, height: 1 });
  const webp = await meta.probeImageFile(path.join(SAMPLES, '08-tiny.webp'));
  assert.ok(webp && webp.width === 1 && webp.height === 1, 'webp ' + JSON.stringify(webp));
});

test('probeImage：损坏 / 非图片 / 不存在文件返回 null（不抛错）', async () => {
  assert.equal(await meta.probeImageFile(path.join(SAMPLES, 'notes.txt')), null);
  assert.equal(await meta.probeImageFile(path.join(SAMPLES, 'no-such-file.png')), null);
  assert.equal(await meta.probeImageFile(path.join(__dirname, '..', 'sample-images-corrupt', '损坏的图片.png')), null);
  assert.equal(meta.dimsFromBuffer(Buffer.from('garbage')), null);
  assert.equal(meta.dimsFromBuffer(Buffer.alloc(0)), null);
  assert.equal(meta.dimsFromBuffer(null), null);
  // 截断的 PNG 若头部完整仍能读出宽高，头部不完整则 null
  const png = fs.readFileSync(path.join(SAMPLES, '01-日落山景.png'));
  assert.deepEqual(meta.dimsFromBuffer(png.subarray(0, 24)), { width: 1280, height: 720 });
  assert.equal(meta.dimsFromBuffer(png.subarray(0, 10)), null);
});

test('fileService.probeImage：非图片或不存在返回 null', async () => {
  assert.deepEqual(await fileService.probeImage(path.join(SAMPLES, '01-日落山景.png')), { width: 1280, height: 720 });
  assert.equal(await fileService.probeImage(path.join(SAMPLES, 'notes.txt')), null);
  assert.equal(await fileService.probeImage(path.join(SAMPLES, 'missing.png')), null);
});
