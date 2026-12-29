'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../../frontend/core');

test('isImageFile / extOf 支持常见图片格式并过滤其他文件', () => {
  for (const name of ['a.jpg', 'b.JPEG', 'c.Png', 'd.gif', 'e.bmp', 'f.webp', 'g.svg', 'h.avif', 'i.ico', 'j.jfif']) {
    assert.equal(core.isImageFile(name), true, name + ' 应为图片');
  }
  for (const name of ['a.txt', 'b.mp4', 'c', '.png', 'note.png.bak', '', null, undefined]) {
    assert.equal(core.isImageFile(name), false, String(name) + ' 不应为图片');
  }
  assert.equal(core.extOf('C:\\dir.with.dots\\file.PNG'), 'png');
});

test('naturalCompare：数字按数值比较，大小写不敏感', () => {
  const names = ['10-numbered.png', 'numbered-10.png', 'numbered-2.png', 'IMG_001.png', 'img_2.png', 'a.png', 'B.png', '01.png', '1.png'];
  const sorted = core.sortByName(names.map((n) => ({ name: n }))).map((x) => x.name);
  assert.ok(sorted.indexOf('numbered-2.png') < sorted.indexOf('numbered-10.png'), 'numbered-2 应在 numbered-10 前');
  assert.ok(sorted.indexOf('IMG_001.png') < sorted.indexOf('img_2.png'), '001 数值为 1，应排在 2 前');
  // 数值：2 < 10 < 100
  assert.ok(core.naturalCompare('file2', 'file10') < 0);
  assert.ok(core.naturalCompare('file010', 'file10') === 0 || core.naturalCompare('file010', 'file10') < 0);
  assert.ok(core.naturalCompare('a1b2', 'a1b10') < 0);
  // 前导零：01 与 1 数值相等，最后由原始字符串决定，保证稳定
  assert.equal(core.naturalCompare('01.png', '1.png') < 0, true);
  // 大小写不敏感且可比较
  assert.ok(core.naturalCompare('B.png', 'a.png') > 0);
  assert.equal(core.naturalCompare('same.png', 'same.png'), 0);
  // 大数不丢精度
  assert.ok(core.naturalCompare('x9007199254740993', 'x9007199254740992') > 0);
});

test('sortByName 不修改原数组', () => {
  const arr = [{ name: 'b' }, { name: 'a' }];
  const out = core.sortByName(arr);
  assert.deepEqual(arr.map((x) => x.name), ['b', 'a']);
  assert.deepEqual(out.map((x) => x.name), ['a', 'b']);
});

test('rotation 归一化与有效尺寸', () => {
  assert.equal(core.rotate(0, 90), 90);
  assert.equal(core.rotate(270, 90), 0);
  assert.equal(core.rotate(0, -90), 270);
  assert.equal(core.rotate(90, -180), 270);
  assert.equal(core.rotate(-90, 0), 270);
  assert.equal(core.normalizeRotation(360), 0);
  assert.equal(core.normalizeRotation(450), 90);
  assert.deepEqual(core.effectiveSize(400, 300, 0), { width: 400, height: 300 });
  assert.deepEqual(core.effectiveSize(400, 300, 90), { width: 300, height: 400 });
  assert.deepEqual(core.effectiveSize(400, 300, 180), { width: 400, height: 300 });
  assert.deepEqual(core.effectiveSize(400, 300, 270), { width: 300, height: 400 });
});

test('fitScale 适应窗口（含旋转）', () => {
  // 横图放进 1000x500：min(1000/800=1.25, 500/400=1.25)=1.25
  assert.equal(core.fitScale(800, 400, 1000, 500, 0), 1.25);
  // 会放大以填满窗口
  assert.equal(core.fitScale(400, 200, 800, 400, 0), 2);
  // 旋转 90 后使用互换尺寸：横图 800x400 旋转后为 400x800
  assert.ok(Math.abs(core.fitScale(800, 400, 1000, 500, 90) - 0.625) < 1e-9);
  assert.ok(Math.abs(core.fitScale(800, 400, 500, 1000, 90) - 1.25) < 1e-9);
  // 未旋转时放进 500x1000：min(500/800, 1000/400) = 0.625
  assert.ok(Math.abs(core.fitScale(800, 400, 500, 1000, 0) - 0.625) < 1e-9);
  // 无效输入返回 1
  assert.equal(core.fitScale(0, 100, 500, 500, 0), 1);
  assert.equal(core.fitScale(100, 100, 0, 500, 0), 1);
  // 限制在 ZOOM_MIN..ZOOM_MAX
  assert.equal(core.fitScale(1, 1, 100000, 100000, 0), core.ZOOM_MAX);
});

test('clampPan 边界：放大后可平移、缩小后居中', () => {
  // 图片 2000x1000，scale=1，视口 1000x800：x 限 (2000-1000)/2=500，y 限 max(0,(1000-800)/2)=100
  assert.deepEqual(core.panLimit(2000, 1000, 1, 1000, 800), { x: 500, y: 100 });
  assert.deepEqual(core.clampPan(9999, -9999, 2000, 1000, 1, 1000, 800), { x: 500, y: -100 });
  // 图片比视口小：不允许平移
  assert.deepEqual(core.clampPan(100, 100, 400, 300, 1, 1000, 800), { x: 0, y: 0 });
});

test('zoomAt：以光标为锚点缩放且保持光标下的点不动', () => {
  // 视口 1000x800，图片 2000x1000 scale=1，已向右平移 100
  const start = { scale: 1, panX: 100, panY: 0 };
  const cursor = { x: 200, y: 0 }; // 相对视口中心
  const effW = 2000, effH = 1000, vw = 1000, vh = 800;
  const pointBefore = (cursor.x - start.panX) / start.scale; // 图片内坐标 100
  const next = core.zoomAt(start, 2, cursor.x, cursor.y, effW, effH, vw, vh);
  assert.equal(next.scale, 2);
  const pointAfter = (cursor.x - next.panX) / next.scale;
  assert.ok(Math.abs(pointAfter - pointBefore) < 1e-9, '光标下的图片坐标应保持不变');
  assert.ok(next.panX >= -500 && next.panX <= 500);
  assert.ok(next.panY >= -100 && next.panY <= 100);
});

test('zoomAt：缩放上下限 2%~6400%，缩小到居中', () => {
  const start = { scale: 1, panX: 0, panY: 0 };
  const tiny = core.zoomAt(start, 0.0001, 300, 200, 2000, 1000, 1000, 800);
  assert.equal(tiny.scale, core.ZOOM_MIN);
  assert.equal(tiny.panX, 0);
  assert.equal(tiny.panY, 0);
  const huge = core.zoomAt(start, 1000, 100, 100, 2000, 1000, 1000, 800);
  assert.equal(huge.scale, core.ZOOM_MAX);
  assert.ok(huge.panX <= Math.max(0, (2000 * 64 - 1000) / 2));
});

test('nextIndex：循环翻页与边界夹取', () => {
  assert.equal(core.nextIndex(0, 5, 1, true), 1);
  assert.equal(core.nextIndex(4, 5, 1, true), 0);
  assert.equal(core.nextIndex(0, 5, -1, true), 4);
  assert.equal(core.nextIndex(2, 5, 10, true), 2);
  assert.equal(core.nextIndex(4, 5, 1, false), 4);
  assert.equal(core.nextIndex(0, 5, -1, false), 0);
  assert.equal(core.nextIndex(0, 0, 1, true), -1);
});

test('progressFraction / indexFromProgress：普通与幻灯片进度', () => {
  // 普通模式第 2 张 / 共 10 张 -> 0.3
  assert.ok(Math.abs(core.progressFraction({ index: 1, total: 10, slideshow: { active: false } }) - 0.2) < 1e-9);
  assert.ok(Math.abs(core.progressFraction({ index: 2, total: 5, slideshow: { active: false } }) - 0.6) < 1e-9);
  // 幻灯片进行到间隔一半：第 1 张(0-based 0) + 0.5 -> (0.5)/4
  const f = core.progressFraction({ index: 0, total: 4, slideshow: { active: true, elapsedMs: 1500, intervalMs: 3000 } });
  assert.ok(Math.abs(f - 0.125) < 1e-9);
  // 上限 1
  assert.equal(core.progressFraction({ index: 3, total: 4, slideshow: { active: true, elapsedMs: 9999, intervalMs: 3000 } }), 1);
  assert.equal(core.progressFraction({ index: -1, total: 0 }), 0);
  // 反向：点击进度条
  assert.equal(core.indexFromProgress(0, 10), 0);
  assert.equal(core.indexFromProgress(0.31, 10), 3);
  assert.equal(core.indexFromProgress(0.9999, 10), 9);
  assert.equal(core.indexFromProgress(1, 10), 9);
  assert.equal(core.indexFromProgress(0.5, 0), -1);
});

test('validateRename 校验重命名', () => {
  assert.equal(core.validateRename('a.png', 'b.png').ok, true);
  assert.equal(core.validateRename('a.png', '  新名字.JPG ').ok, true);
  assert.equal(core.validateRename('a.png', '').ok, false);
  assert.equal(core.validateRename('a.png', 'a.png').ok, false);
  assert.equal(core.validateRename('a.png', 'b.txt').ok, false, '必须保留图片扩展名');
  assert.equal(core.validateRename('a.png', 'b').ok, false);
  assert.equal(core.validateRename('a.png', 'a/b.png').ok, false);
  assert.equal(core.validateRename('a.png', 'a\\b.png').ok, false);
  assert.equal(core.validateRename('a.png', 'a:b.png').ok, false);
  assert.equal(core.validateRename('a.png', 'a?.png').ok, false);
  assert.equal(core.validateRename('a.png', 'CON.png').ok, false);
  assert.equal(core.validateRename('a.png', 'trail.png ').ok, true, '尾部空格会被 trim');
  assert.equal(core.validateRename('a.png', 'dot.').ok, false);
});

test('isValidSlideshowInterval 只接受 2-5 秒', () => {
  assert.equal(core.isValidSlideshowInterval(2000), true);
  assert.equal(core.isValidSlideshowInterval(3000), true);
  assert.equal(core.isValidSlideshowInterval(5000), true);
  assert.equal(core.isValidSlideshowInterval(1999), false);
  assert.equal(core.isValidSlideshowInterval(5001), false);
  assert.equal(core.isValidSlideshowInterval(NaN), false);
  assert.equal(core.isValidSlideshowInterval('3000'), false);
});

test('formatBytes 与 zoomPercent', () => {
  assert.equal(core.formatBytes(512), '512 B');
  assert.equal(core.formatBytes(2048), '2.0 KB');
  assert.equal(core.formatBytes(1024 * 1024 * 3), '3.00 MB');
  assert.equal(core.formatBytes(-1), '');
  assert.equal(core.zoomPercent(1), 100);
  assert.equal(core.zoomPercent(0.8333), 83);
});

test('needsProgressivePreview：仅超大像素或超大体积触发渐进预览', () => {
  assert.equal(core.needsProgressivePreview({ width: 1920, height: 1080, bytes: 500 * 1024 }), false);
  assert.equal(core.needsProgressivePreview({ width: 2400, height: 1600, bytes: 800 * 1024 }), false);
  // 8000x6000 = 4800 万像素 > 2000 万
  assert.equal(core.needsProgressivePreview({ width: 8000, height: 6000, bytes: 1024 }), true);
  // 恰好 2000 万像素不触发（严格大于）
  assert.equal(core.needsProgressivePreview({ width: 5000, height: 4000, bytes: 1024 }), false);
  // 体积 > 8MB 触发
  assert.equal(core.needsProgressivePreview({ width: 100, height: 100, bytes: 9 * 1024 * 1024 }), true);
  // 尺寸未知时只按体积判断
  assert.equal(core.needsProgressivePreview({ width: 0, height: 0, bytes: 9 * 1024 * 1024 }), true);
  assert.equal(core.needsProgressivePreview({ width: 0, height: 0, bytes: 1024 }), false);
  assert.equal(core.needsProgressivePreview(null), false);
});

test('virtualWindow：按滚动位置计算渲染窗口（含 overscan 与边界）', () => {
  // 1200 项，行高 31，视口 500，overscan 6
  const w0 = core.virtualWindow({ total: 1200, scrollTop: 0, viewH: 500, rowH: 31, overscan: 6 });
  assert.deepEqual(w0, { start: 0, end: 23 }); // ceil(500/31)=17 + 6 = 23
  const mid = core.virtualWindow({ total: 1200, scrollTop: 310 * 100, viewH: 500, rowH: 31, overscan: 6 });
  assert.ok(mid.start === 994 && mid.end === 1023, 'mid ' + JSON.stringify(mid));
  const bottom = core.virtualWindow({ total: 1200, scrollTop: 31 * 1180, viewH: 500, rowH: 31, overscan: 6 });
  assert.equal(bottom.end, 1200);
  assert.ok(bottom.start >= 1170);
  const tiny = core.virtualWindow({ total: 12, scrollTop: 0, viewH: 500, rowH: 31, overscan: 6 });
  assert.deepEqual(tiny, { start: 0, end: 12 });
  assert.deepEqual(core.virtualWindow({ total: 0, scrollTop: 0, viewH: 500, rowH: 31, overscan: 6 }), { start: 0, end: 0 });
  // 渲染数量远小于总数（虚拟滚动保证）
  assert.ok(bottom.end - bottom.start <= 30);
});

test('scrollTopToShow：让目标行进入可视区', () => {
  const base = { total: 1200, rowH: 31, viewH: 500 };
  // 目标已在可见区：不变
  assert.equal(core.scrollTopToShow(Object.assign({ index: 2, scrollTop: 0 }, base)), 0);
  // 目标在下方：滚动到刚好露出
  const st = core.scrollTopToShow(Object.assign({ index: 100, scrollTop: 0 }, base));
  assert.equal(st, 31 + 31 * 100 - 500);
  // 目标在上方：滚动到行顶
  assert.equal(core.scrollTopToShow(Object.assign({ index: 10, scrollTop: 31 * 50 }, base)), 31 * 10);
  // 不超过最大滚动
  const maxScroll = 31 * 1200 - 500;
  assert.equal(core.scrollTopToShow(Object.assign({ index: 1199, scrollTop: maxScroll }, base)), maxScroll);
  assert.ok(core.scrollTopToShow(Object.assign({ index: 1199, scrollTop: 0 }, base)) <= maxScroll);
  assert.equal(core.scrollTopToShow({ total: 0, rowH: 31, viewH: 500, scrollTop: 100, index: 5 }), 0);
});

test('排序模式：循环 / 标签 / 归一化', () => {
  assert.deepEqual(core.SORT_MODES.map((m) => m.id), ['name-asc', 'name-desc', 'time-desc', 'time-asc']);
  assert.equal(core.normalizeSortMode('time-desc'), 'time-desc');
  assert.equal(core.normalizeSortMode('bogus'), 'name-asc');
  assert.equal(core.normalizeSortMode(null), 'name-asc');
  assert.equal(core.sortModeLabel('name-desc'), '名称 ↓');
  assert.equal(core.sortModeLabel('time-desc'), '时间（新→旧）');
  assert.equal(core.nextSortMode('name-asc'), 'name-desc');
  assert.equal(core.nextSortMode('name-desc'), 'time-desc');
  assert.equal(core.nextSortMode('time-desc'), 'time-asc');
  assert.equal(core.nextSortMode('time-asc'), 'name-asc');
  // 走完一整圈回到起点
  let m = 'name-asc';
  for (let i = 0; i < 4; i++) m = core.nextSortMode(m);
  assert.equal(m, 'name-asc');
});

test('compareBySortMode / sortByMode：名称与时间，自然排序 + 稳定兜底', () => {
  const items = [
    { name: 'img10.png', mtimeMs: 100 },
    { name: 'img2.png', mtimeMs: 300 },
    { name: 'img1.png', mtimeMs: 200 },
    { name: 'IMG3.webp', mtimeMs: 200 },
  ];
  // 名称升序（自然排序，数值比较）
  assert.deepEqual(core.sortByMode(items, 'name-asc').map((x) => x.name), ['img1.png', 'img2.png', 'IMG3.webp', 'img10.png']);
  // 名称降序
  assert.deepEqual(core.sortByMode(items, 'name-desc').map((x) => x.name), ['img10.png', 'IMG3.webp', 'img2.png', 'img1.png']);
  // 时间新→旧
  const td = core.sortByMode(items, 'time-desc');
  assert.equal(td[0].name, 'img2.png');
  assert.equal(td[td.length - 1].name, 'img10.png');
  // 时间相同时用名称兜底（img1 vs IMG3: 'img1.png' < 'IMG3.webp' 自然排序按字符 1 < 3）
  assert.deepEqual(td.slice(1, 3).map((x) => x.name), ['img1.png', 'IMG3.webp']);
  // 时间旧→新
  const ta = core.sortByMode(items, 'time-asc');
  assert.equal(ta[0].name, 'img10.png');
  assert.equal(ta[ta.length - 1].name, 'img2.png');
  // 不修改原数组
  assert.equal(items[0].name, 'img10.png');
  // 缺少 mtimeMs 时按 0 处理不报错
  assert.equal(core.compareBySortMode({ name: 'a' }, { name: 'b' }, 'time-desc') < 0, true);
  // 无效模式退回名称升序
  assert.equal(core.compareBySortMode({ name: 'b' }, { name: 'a' }, 'weird'), 1);
});

test('nameMatches：大小写不敏感的名称包含匹配（用于播放列表搜索）', () => {
  assert.equal(core.nameMatches('01-日落山景.png', '日落'), true);
  assert.equal(core.nameMatches('Photo_2024.JPG', 'photo'), true);
  assert.equal(core.nameMatches('Photo_2024.JPG', '2024'), true);
  assert.equal(core.nameMatches('Photo_2024.JPG', 'xyz'), false);
  assert.equal(core.nameMatches('anything.png', ''), true);
  assert.equal(core.nameMatches(null, 'a'), false);
  assert.equal(core.nameMatches(null, ''), true);
});

test('scrollTopToShow：长列表点击可视区内的第 90 项不应改变滚动位置（不跳回顶部）', () => {
  const base = { total: 1201, rowH: 28, viewH: 634 }; // 1200 张图片 + 1 行根目录
  const row90Top = 89 * 28;
  const scrolled = 2300; // 用户已滚到第 90 项位于视口中部
  assert.ok(row90Top >= scrolled && row90Top + 28 <= scrolled + 634, '前提：第 90 项在可视区内');
  assert.equal(core.scrollTopToShow(Object.assign({ index: 89, scrollTop: scrolled }, base)), scrolled);
  // 点可视区外的第 106 项（index 105，rowTop=2940 超出视口底部 2934）：只滚动让目标刚好露出底部
  assert.equal(core.scrollTopToShow(Object.assign({ index: 105, scrollTop: scrolled }, base)), 105 * 28 + 28 - 634);
  // 键盘 End 到最后一项（index 1200）：滚动到底部但不超出最大滚动
  const maxScroll = 1201 * 28 - 634;
  assert.equal(core.scrollTopToShow(Object.assign({ index: 1200, scrollTop: scrolled }, base)), maxScroll);
  // Home 回第一项：只滚到行首（不越界）
  assert.equal(core.scrollTopToShow(Object.assign({ index: 0, scrollTop: maxScroll }, base)), 0);
  // 视口内任意项都不应触发滚动
  for (let i = 83; i <= 103; i++) {
    const top = i * 28;
    if (top >= scrolled && top + 28 <= scrolled + 634) {
      assert.equal(core.scrollTopToShow(Object.assign({ index: i, scrollTop: scrolled }, base)), scrolled, 'row ' + i);
    }
  }
});

test('isVideoFile / isMediaFile / isDirectVideo：视频与图片混排判定', () => {
  for (const name of ['a.mp4', 'B.MKV', 'c.avi', 'd.flv', 'e.mov', 'f.webm', 'g.wmv', 'h.ts', 'i.mpg', 'j.rmvb']) {
    assert.equal(core.isVideoFile(name), true, name + ' 应为视频');
    assert.equal(core.isMediaFile(name), true, name + ' 应为媒体');
  }
  for (const name of ['a.png', 'notes.txt', 'noext', '.mp4', '']) {
    assert.equal(core.isVideoFile(name), false, String(name) + ' 不应为视频');
  }
  assert.equal(core.isMediaFile('pic.jpg'), true);
  assert.equal(core.isMediaFile('readme.md'), false);
  assert.equal(core.isDirectVideo('clip.MP4'), true);
  assert.equal(core.isDirectVideo('clip.webm'), true);
  assert.equal(core.isDirectVideo('clip.mkv'), false);
  assert.equal(core.isDirectVideo('clip.avi'), false);
  assert.equal(core.isDirectVideo('clip.flv'), false);
  assert.equal(core.isDirectVideo('clip.mov'), true);
});

test('formatTime：mm:ss 与 h:mm:ss', () => {
  assert.equal(core.formatTime(0), '0:00');
  assert.equal(core.formatTime(8), '0:08');
  assert.equal(core.formatTime(65.7), '1:05');
  assert.equal(core.formatTime(3599), '59:59');
  assert.equal(core.formatTime(3600), '1:00:00');
  assert.equal(core.formatTime(3725), '1:02:05');
  assert.equal(core.formatTime(-5), '0:00');
  assert.equal(core.formatTime(NaN), '0:00');
});

test('parseSubtitles：SRT 解析与时间轴查找', () => {
  const srt = '1\r\n00:00:01,000 --> 00:00:02,500\r\nHello <i>world</i>\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n第二句\r\n换行\r\n\r\n3\r\n00:01:05,250 --> 00:01:07,000\r\n{\\an8}late cue\r\n';
  const r = core.parseSubtitles(srt, 'srt');
  assert.equal(r.format, 'srt');
  assert.equal(r.cues.length, 3);
  assert.equal(r.cues[0].start, 1);
  assert.equal(r.cues[0].end, 2.5);
  assert.equal(r.cues[0].text, 'Hello world');
  assert.equal(r.cues[1].text, '第二句\n换行');
  assert.equal(r.cues[2].start, 65.25);
  assert.equal(core.cueAt(r.cues, 0.5), null);
  assert.equal(core.cueAt(r.cues, 1.5).text, 'Hello world');
  assert.equal(core.cueAt(r.cues, 2.6), null);
  assert.equal(core.cueAt(r.cues, 3.2).text, '第二句\n换行');
  assert.equal(core.cueAt(r.cues, 66).text, 'late cue');
  assert.equal(core.cueAt(r.cues, 999), null);
});

test('parseSubtitles：ASS / SSA 与 WebVTT 自动识别', () => {
  const ass = '[Script Info]\nTitle: t\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:01.00,0:00:03.50,Default,,0,0,0,,{\\pos(10,20)}Hi\\Nthere\nDialogue: 0,0:00:04.00,0:00:05.00,Default,,0,0,0,,Second, with comma\n';
  const a = core.parseSubtitles(ass);
  assert.equal(a.format, 'ass');
  assert.equal(a.cues.length, 2);
  assert.equal(a.cues[0].text, 'Hi\nthere');
  assert.equal(a.cues[0].start, 1);
  assert.equal(a.cues[0].end, 3.5);
  assert.equal(a.cues[1].text, 'Second, with comma');
  const vtt = 'WEBVTT\n\n00:00:00.500 --> 00:00:01.500\n<v Speaker>VTT line</v>\n\n00:01:00.000 --> 00:01:02.000\nminute\n';
  const v = core.parseSubtitles(vtt);
  assert.equal(v.format, 'vtt');
  assert.equal(v.cues.length, 2);
  assert.equal(v.cues[0].start, 0.5);
  assert.equal(v.cues[0].text, 'VTT line');
  assert.equal(v.cues[1].start, 60);
});

test('validateRename：允许图片或视频扩展名，拒绝其它', () => {
  assert.equal(core.validateRename('a.png', 'b.mp4').ok, true);
  assert.equal(core.validateRename('movie.mkv', 'movie2.mkv').ok, true);
  assert.equal(core.validateRename('movie.mkv', 'movie2.avi').ok, true);
  const bad = core.validateRename('a.png', 'b.txt');
  assert.equal(bad.ok, false);
  assert.ok(bad.error.indexOf('扩展名') !== -1);
});

test('音频扩展名与直连判定（mp3/flac/wav/m4a/aac/ogg/opus/wma…）', () => {
  for (const name of ['song.MP3', 'a.flac', 'b.wav', 'c.m4a', 'd.aac', 'e.ogg', 'f.oga', 'g.opus', 'h.wma', 'i.ape', 'j.mka']) {
    assert.equal(core.isAudioFile(name), true, name + ' 应为音频');
    assert.equal(core.isMediaFile(name), true, name + ' 应为媒体');
  }
  for (const name of ['pic.png', 'clip.mp4', 'notes.txt', 'noext', '']) {
    assert.equal(core.isAudioFile(name), false, String(name) + ' 不应为音频');
  }
  for (const name of ['a.mp3', 'b.flac', 'c.wav', 'd.ogg', 'e.oga', 'f.opus', 'g.m4a', 'h.weba']) {
    assert.equal(core.isDirectAudio(name), true, name + ' 应直连');
  }
  for (const name of ['x.aac', 'y.wma', 'z.ape', 'w.mka', 'v.mp4']) {
    assert.equal(core.isDirectAudio(name), false, name + ' 需内置解码或不是音频');
  }
  assert.equal(core.validateRename('a.png', 'b.mp3').ok, true);
  assert.equal(core.validateRename('song.mp3', 'song2.flac').ok, true);
  assert.equal(core.validateRename('a.png', 'b.txt').ok, false);
});

test('编码 fourcc 直连判定：HEVC（hvc1/hev1）必须转码，H.264/VP9/AV1 可直连', () => {
  for (const vc of ['avc1', 'avc3', 'vp09', 'av01', 'AVC1']) assert.equal(core.videoCodecIsDirect(vc), true, vc);
  for (const vc of ['hvc1', 'hev1', 'HVC1', 'mp4v', 'encv', 'dvh1', 'dvhe', '']) assert.equal(core.videoCodecIsDirect(vc), false, String(vc));
  for (const ac of ['mp4a', '.mp3', 'Opus', 'fLaC']) assert.equal(core.audioCodecIsDirect(ac), true, ac);
  for (const ac of ['alac', 'ac-3', 'ec-3', 'sowt', '']) assert.equal(core.audioCodecIsDirect(ac), false, String(ac));
});


test('stickyFolderRows：吸顶目录链计算（无吸顶/一级/二级/三级/图片行/note/搜索/边界）', () => {
  const R = 'C:\\r', A = 'C:\\r\\a', B = 'C:\\r\\a\\b', C = 'C:\\r\\a\\b\\c', O = 'D:\\x';
  const flat = [
    { kind: 'folder', key: R, depth: 0, name: 'root' },                 // 0
    { kind: 'image', key: 'img:1', folderKey: R, depth: 1, name: 'r1' },  // 1
    { kind: 'image', key: 'img:2', folderKey: R, depth: 1, name: 'r2' },  // 2
    { kind: 'folder', key: A, depth: 1, name: 'A' },                     // 3
    { kind: 'image', key: 'img:3', folderKey: A, depth: 2, name: 'a1' },  // 4
    { kind: 'folder', key: B, depth: 2, name: 'B' },                     // 5
    { kind: 'image', key: 'img:4', folderKey: B, depth: 3, name: 'b1' },  // 6
    { kind: 'image', key: 'img:5', folderKey: B, depth: 3, name: 'b2' },  // 7
    { kind: 'note', key: B + '|loading', depth: 3, name: '正在加载…' },   // 8
    { kind: 'folder', key: C, depth: 3, name: 'C' },                     // 9
    { kind: 'image', key: 'img:6', folderKey: C, depth: 4, name: 'c1' },  // 10
    { kind: 'folder', key: O, depth: 0, name: 'z-other' },               // 11
    { kind: 'image', key: 'img:7', folderKey: O, depth: 1, name: 'z1' },  // 12
  ];
  const nodes = new Map([
    [R, { key: R, parentKey: null }],
    [A, { key: A, parentKey: R }],
    [B, { key: B, parentKey: A }],
    [C, { key: C, parentKey: B }],
    [O, { key: O, parentKey: null }],
  ]);
  const calc = (topIndex, extra) => core.stickyFolderRows(Object.assign({
    flat: flat, nodes: nodes, scrollTop: 4 + topIndex * 28, padTop: 4, rowH: 28, viewH: 400,
  }, extra || {}));

  assert.deepEqual(calc(0), [], '顶层目录行本身可见时不吸顶');
  assert.deepEqual(calc(1), [0], '根目录图片行：根目录吸顶');
  assert.deepEqual(calc(2), [0], '同一目录内继续滚动：仍只有根目录');
  assert.deepEqual(calc(3), [0], '子目录行本身在顶部时：只吸顶根目录');
  assert.deepEqual(calc(4), [0, 3], '二级目录图片行：根→A');
  assert.deepEqual(calc(5), [0, 3], 'B 目录行本身在顶部时：根→A 吸顶');
  assert.deepEqual(calc(6), [0, 3, 5], '三级目录图片行：根→A→B');
  assert.deepEqual(calc(8), [0, 3, 5], 'note 行取 | 前目录 key');
  assert.deepEqual(calc(9), [0, 3, 5], 'C 目录行自身可见时不吸顶');
  assert.deepEqual(calc(10), [0, 3, 5, 9], '四级目录图片行：根→A→B→C');
  assert.deepEqual(calc(11), [], '另一个根目录行本身可见时不吸顶');
  assert.deepEqual(calc(12), [11], '滚到其他根目录区域：吸顶链切换为新根');
  assert.deepEqual(calc(999), [11], 'scrollTop 超界夹到最后一行');
  assert.deepEqual(core.stickyFolderRows({ flat: flat, nodes: nodes, scrollTop: -100, padTop: 4, rowH: 28, viewH: 400 }), [], '负 scrollTop 视为顶部');
  assert.deepEqual(core.stickyFolderRows({ flat: [], nodes: nodes, scrollTop: 0, padTop: 4, rowH: 28, viewH: 400 }), [], '空列表');
  /* nomatch note 不吸顶 */
  const nomatch = [{ kind: 'note', key: 'nomatch', depth: 0, name: '没有匹配' }];
  assert.deepEqual(core.stickyFolderRows({ flat: nomatch, nodes: nodes, scrollTop: 200, padTop: 4, rowH: 28, viewH: 400 }), []);
  /* 搜索过滤后的 flat：仅匹配分支仍正确 */
  const searchFlat = [
    { kind: 'folder', key: R, depth: 0, name: 'root' },
    { kind: 'folder', key: A, depth: 1, name: 'A' },
    { kind: 'image', key: 'img:3', folderKey: A, depth: 2, name: 'a1' },
  ];
  assert.deepEqual(core.stickyFolderRows({ flat: searchFlat, nodes: nodes, scrollTop: 4 + 2 * 28, padTop: 4, rowH: 28, viewH: 400 }), [0, 1], '搜索模式使用过滤后的 flat');
  /* nodes 传普通对象也可用；缺失节点时链安全终止 */
  const plainNodes = { [A]: { parentKey: R } };
  assert.deepEqual(core.stickyFolderRows({ flat: flat, nodes: plainNodes, scrollTop: 4 + 4 * 28, padTop: 4, rowH: 28, viewH: 400 }), [0, 3], 'nodes 可为普通对象');
  const orphanFlat = [
    { kind: 'folder', key: R, depth: 0, name: 'root' },
    { kind: 'folder', key: A, depth: 1, name: 'A' },
    { kind: 'image', key: 'img:3', folderKey: A, depth: 2, name: 'a1' },
  ];
  assert.deepEqual(core.stickyFolderRows({ flat: orphanFlat, nodes: {}, scrollTop: 4 + 2 * 28, padTop: 4, rowH: 28, viewH: 400 }), [1], '缺失 parentKey 时链安全终止');
});


test('默认专辑纯函数：去重合并 / 文件夹整目录 / 单文件只加一项 / 过滤 / 排序 / 移除 / 重命名', () => {
  const dirA = 'C:\\media\\A';
  const dirB = 'C:\\media\\B';
  const a = [
    { path: dirA + '\\01.png', name: '01.png', mtimeMs: 100 },
    { path: dirA + '\\02.mp4', name: '02.mp4', mtimeMs: 200 },
  ];
  const b = [
    { path: dirB + '\\song.mp3', name: 'song.mp3', mtimeMs: 300 },
    { path: dirB + '\\z.png', name: 'z.png', mtimeMs: 50 },
  ];
  /* 规范化 key：斜杠/大小写/尾斜杠 */
  assert.equal(core.albumKey('C:/Media/A/01.PNG'), core.albumKey('c:\\media\\a\\01.png\\'));
  /* 文件夹整目录追加：顺序保留，已存在不重复，新条目追加到末尾，带 folder */
  let album = core.albumCollect([], { mode: 'folder', folder: dirA, items: a });
  assert.deepEqual(album.map((x) => x.name), ['01.png', '02.mp4']);
  assert.equal(album[0].folder, dirA);
  album = core.albumCollect(album, { mode: 'folder', folder: dirB, items: b });
  assert.deepEqual(album.map((x) => x.name), ['01.png', '02.mp4', 'song.mp3', 'z.png']);
  assert.equal(album[2].folder, dirB);
  /* 重复打开同一目录：位置不变、不重复追加 */
  const again = core.albumCollect(album, { mode: 'folder', folder: dirA, items: a });
  assert.deepEqual(again.map((x) => x.name), ['01.png', '02.mp4', 'song.mp3', 'z.png']);
  /* 重复路径不同大小写/斜杠也不重复 */
  const dup = core.albumCollect(album, { mode: 'folder', folder: 'c:/media/a', items: [{ path: 'c:/media/a/01.PNG', name: '01.PNG' }] });
  assert.equal(dup.length, 4);
  /* 单文件模式：只追加该文件这一项（同目录其他文件不收录） */
  const single = core.albumCollect([], { mode: 'file', folder: dirA, file: { path: dirA + '\\02.mp4', name: '02.mp4', mtimeMs: 200 } });
  assert.deepEqual(single.map((x) => x.name), ['02.mp4']);
  assert.equal(single[0].folder, dirA);
  const singleDup = core.albumCollect(album, { mode: 'file', folder: dirA, file: { path: dirA + '\\01.png', name: '01.png' } });
  assert.equal(singleDup.length, 4, '已存在单文件不重复追加');
  /* 过滤：按文件名匹配（不区分大小写），空查询返回副本 */
  assert.deepEqual(core.albumFilter(album, 'SONG').map((x) => x.name), ['song.mp3']);
  assert.deepEqual(core.albumFilter(album, '.png').map((x) => x.name), ['01.png', 'z.png']);
  assert.deepEqual(core.albumFilter(album, '').map((x) => x.name), ['01.png', '02.mp4', 'song.mp3', 'z.png']);
  assert.deepEqual(core.albumFilter(album, 'nomatch'), []);
  /* 排序：名称升/降序，不修改原数组 */
  const asc = core.albumSort(album, 'name-asc').map((x) => x.name);
  assert.deepEqual(asc, ['01.png', '02.mp4', 'song.mp3', 'z.png']);
  const desc = core.albumSort(album, 'name-desc').map((x) => x.name);
  assert.deepEqual(desc, ['z.png', 'song.mp3', '02.mp4', '01.png']);
  assert.deepEqual(album.map((x) => x.name), ['01.png', '02.mp4', 'song.mp3', 'z.png'], '原数组不变');
  /* 移除：按规范路径匹配，返回新数组 */
  const removed = core.albumRemove(album, 'c:/MEDIA/B/song.mp3');
  assert.deepEqual(removed.map((x) => x.name), ['01.png', '02.mp4', 'z.png']);
  assert.equal(album.length, 4);
  /* 重命名同步：替换匹配项 path/name，保留 folder */
  const renamed = core.albumUpdatePath(album, dirA + '\\01.png', { path: dirA + '\\01-new.png', name: '01-new.png', mtimeMs: 999 });
  assert.equal(renamed[0].name, '01-new.png');
  assert.equal(renamed[0].path, dirA + '\\01-new.png');
  assert.equal(renamed[0].folder, dirA);
  assert.equal(renamed[0].mtimeMs, 999);
  assert.equal(renamed.length, 4);
  assert.equal(renamed[1].name, '02.mp4');
});


test('默认专辑上限 albumTrim：超限丢弃最旧、未超限返回副本', () => {
  const list = [1, 2, 3, 4, 5].map((n) => ({ path: 'C:\\a\\' + n + '.png', name: n + '.png' }));
  const r = core.albumTrim(list, 3);
  assert.deepEqual(r.list.map((x) => x.name), ['3.png', '4.png', '5.png']);
  assert.equal(r.dropped, 2);
  assert.equal(list.length, 5, '原数组不变');
  const r2 = core.albumTrim(list, 5);
  assert.equal(r2.dropped, 0);
  assert.deepEqual(r2.list.map((x) => x.name), list.map((x) => x.name));
  assert.notEqual(r2.list, list, '返回副本');
  const r3 = core.albumTrim([], 5);
  assert.deepEqual(r3, { list: [], dropped: 0 });
  const r4 = core.albumTrim(list, 1);
  assert.deepEqual(r4.list.map((x) => x.name), ['5.png']);
  assert.equal(r4.dropped, 4);
});


test('路径规范化 albumKey 与 nameMatches 边界', () => {
  assert.equal(core.albumKey('C:/A/B.PNG'), core.albumKey('c:\\a\\b.png'));
  assert.equal(core.albumKey('C:\\a\\b.png\\'), core.albumKey('c:/a/b.png'));
  assert.equal(core.albumKey(null), '');
  assert.equal(core.albumKey(''), '');
  assert.equal(core.albumKey('D:\\x\\y\\z.mp4'), 'd:\\x\\y\\z.mp4');
  assert.equal(core.nameMatches('01-日落山景.png', '日落'), true);
  assert.equal(core.nameMatches(null, 'x'), false);
  assert.equal(core.nameMatches('anything', ''), true);
});

test('validateRename 保留名/结尾点空格/长度边界', () => {
  for (const bad of ['CON.png', 'NUL.mp4', 'COM1.png', 'LPT9.mkv', 'PRN.wav', 'AUX.mp3', 'x.png.', 'a<b.png', 'a|b.png', 'a*b.png', 'a?b.png', 'name.txt']) {
    assert.equal(core.validateRename('old.png', bad).ok, false, bad + ' 应拒绝');
  }
  assert.equal(core.validateRename('old.png', '  new name.png  ').ok, true);
  assert.equal(core.validateRename('old.png', 'x'.repeat(196) + '.png').ok, true);
  assert.equal(core.validateRename('old.png', 'x'.repeat(197) + '.png').ok, false);
  assert.equal(core.validateRename('old.mp4', '新名字.mp4').ok, true);
});

test('cueAt 边界：空列表/首尾/负时间/紧邻', () => {
  const cues = [
    { start: 0, end: 1, text: 'a' },
    { start: 1, end: 2, text: 'b' },
    { start: 2, end: 2.5, text: 'c' },
  ];
  assert.equal(core.cueAt([], 0), null);
  assert.equal(core.cueAt(cues, -1), null);
  assert.equal(core.cueAt(cues, 0).text, 'a');
  assert.equal(core.cueAt(cues, 0.999).text, 'a');
  assert.equal(core.cueAt(cues, 1).text, 'b');
  assert.equal(core.cueAt(cues, 2.5).text, 'c');
  assert.equal(core.cueAt(cues, 2.51), null);
  assert.equal(core.cueAt(cues, 999), null);
});


test('计划防抖标签隔离与缩略图重试判定', () => {
  assert.equal(core.sideSearchShouldApply('album', 'album'), true);
  assert.equal(core.sideSearchShouldApply('album', 'tree'), false);
  assert.equal(core.sideSearchShouldApply(null, 'album'), false);
  assert.equal(core.sideSearchShouldApply('tree', 'album'), false);
  assert.equal(core.thumbShouldRetry(0, false, false), true);
  assert.equal(core.thumbShouldRetry(0, true, false), false, 'abort 不重试');
  assert.equal(core.thumbShouldRetry(0, false, true), false, 'cancel 不重试');
  assert.equal(core.thumbShouldRetry(1, false, false), false, '仅重试一次');
});

test('目录树数据清理 planTreeDataPrune：只回收折叠非根非当前链，按最久未访问优先', () => {
  const entries = [
    { key: 'root', loaded: true, expanded: true, isRoot: true, inCurrentChain: true, lastAccessTick: 0 },
    { key: 'a', loaded: true, expanded: false, isRoot: false, inCurrentChain: false, lastAccessTick: 5 },
    { key: 'b', loaded: true, expanded: true, isRoot: false, inCurrentChain: false, lastAccessTick: 1 },
    { key: 'c', loaded: true, expanded: false, isRoot: false, inCurrentChain: false, lastAccessTick: 2 },
    { key: 'chain', loaded: true, expanded: false, isRoot: false, inCurrentChain: true, lastAccessTick: 0 },
    { key: 'd', loaded: true, expanded: false, isRoot: false, inCurrentChain: false, lastAccessTick: 9 },
    { key: 'unloaded', loaded: false, expanded: false, isRoot: false, inCurrentChain: false, lastAccessTick: 0 },
  ];
  assert.deepEqual(core.planTreeDataPrune(entries, 5), [], '可回收数 3 ≤ 5 不清理');
  assert.deepEqual(core.planTreeDataPrune(entries, 2), ['c'], '最旧的 c 被清理；a(5)/d(9) 保留；展开/当前链/根/未加载不参与');
  assert.deepEqual(core.planTreeDataPrune(entries, 1), ['c', 'a']);
  assert.deepEqual(core.planTreeDataPrune(entries, 0), ['c', 'a', 'd']);
  assert.deepEqual(core.planTreeDataPrune([], 1), []);
  assert.deepEqual(core.planTreeDataPrune(entries, -1), ['c', 'a', 'd'], '负上限视为 0');
});


test('planTreeDataPrune：受保护节点永不清理，同 tick 按输入顺序稳定淘汰', () => {
  const entries = [
    { key: 'x1', loaded: true, expanded: false, isRoot: false, inCurrentChain: false, lastAccessTick: 0 },
    { key: 'x2', loaded: true, expanded: false, isRoot: false, inCurrentChain: false, lastAccessTick: 0 },
    { key: 'prot', loaded: true, expanded: true, isRoot: false, inCurrentChain: false, lastAccessTick: 0 },
    { key: 'root2', loaded: true, expanded: false, isRoot: true, inCurrentChain: false, lastAccessTick: 0 },
  ];
  assert.deepEqual(core.planTreeDataPrune(entries, 1), ['x1']);
  assert.deepEqual(core.planTreeDataPrune(entries, 0), ['x1', 'x2']);
  assert.ok(core.planTreeDataPrune(entries, 0).indexOf('prot') === -1);
  assert.ok(core.planTreeDataPrune(entries, 0).indexOf('root2') === -1);
});
