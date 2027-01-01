'use strict';
/* 测试数据生成（零依赖）：sample / corrupt / longpath / tree / longlist / del（+ 可选 many / huge） */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const { encodePNG, encodeBMP, gradientRow } = require('./pnglib');

function findFfmpeg() {
  const cands = [
    process.env.POT_FFMPEG_PATH,
    path.join(__dirname, '..', 'vendor', 'ffmpeg', 'ffmpeg.exe'),
    path.join(__dirname, '..', '..', 'vendor', 'ffmpeg', 'ffmpeg.exe'),
  ].filter(Boolean);
  for (const c of cands) { try { if (fs.existsSync(c)) return c; } catch (e) { /* ignore */ } }
  return null;
}

const SUB_SRT = '1\n00:00:00,100 --> 00:00:01,400\n第一句字幕 First line\n\n2\n00:00:01,600 --> 00:00:03,200\n第二句字幕 Second line\n';
const SUB_EMB_SRT = '1\n00:00:00,200 --> 00:00:02,800\n内嵌字幕 Embedded subtitle\n';

/* 用 ffmpeg 生成小体积测试视频（320x180 2~3 秒），覆盖直连 / 转封装 / 转码三条播放路径与字幕 */
function prepareVideos(root, cfg) {
  const ff = findFfmpeg();
  cfg.hasVideos = false;
  if (!ff) return;
  const M = path.join(root, 'media');
  fs.mkdirSync(M, { recursive: true });
  w(M, '01-photo.png', encodePNG(320, 240, gradientRow(320, 240, 0.15)));
  w(M, '03-photo.png', encodePNG(320, 240, gradientRow(320, 240, 0.35)));
  w(M, '09-last.png', encodePNG(320, 240, gradientRow(320, 240, 0.55)));
  w(M, '02-clip.srt', SUB_SRT);
  w(M, '08-hevc.srt', SUB_SRT);
  const embSrt = path.join(root, 'tmp', 'embedded.srt');
  fs.mkdirSync(path.dirname(embSrt), { recursive: true });
  fs.writeFileSync(embSrt, SUB_EMB_SRT);
  const run = (args, what) => {
    const r = cp.spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin'].concat(args), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, timeout: 120000 });
    if (r.status !== 0) throw new Error('fixture video ' + what + ' failed: ' + String(r.stderr || '').slice(0, 400));
  };
  const src = (dur) => ['-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25:duration=' + dur, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=' + dur];
  // 02: 原生直连 mp4 (h264 + aac)
  run([].concat(src(8), ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '10', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', '-shortest', path.join(M, '02-clip.mp4')]), 'mp4');
  // 04: mkv (h264 + aac + 内嵌 subrip 字幕) → 转封装
  run([].concat(src(3), ['-i', embSrt, '-map', '0:v:0', '-map', '1:a:0', '-map', '2:s:0', '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '10', '-c:a', 'aac', '-b:a', '64k', '-c:s', 'srt', '-metadata:s:s:0', 'language=chi', '-metadata:s:s:0', 'title=中文', '-shortest', path.join(M, '04-remux.mkv')]), 'mkv');
  // 05: webm (vp9 + opus) 原生直连
  run([].concat(src(2), ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '150k', '-g', '10', '-c:a', 'libopus', '-b:a', '48k', '-shortest', path.join(M, '05-clip.webm')]), 'webm');
  // 06: avi (mpeg4 + mp3) → 转码
  run([].concat(src(2), ['-c:v', 'mpeg4', '-q:v', '5', '-g', '10', '-c:a', 'libmp3lame', '-b:a', '64k', '-shortest', path.join(M, '06-legacy.avi')]), 'avi');
  // 07: flv (flv1 + mp3) → 转码
  run([].concat(src(2), ['-c:v', 'flv', '-q:v', '5', '-g', '10', '-c:a', 'libmp3lame', '-b:a', '64k', '-shortest', path.join(M, '07-clip.flv')]), 'flv');
  // 08: mkv (hevc + aac) → 转码
  run([].concat(src(2), ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error', '-pix_fmt', 'yuv420p', '-g', '10', '-c:a', 'aac', '-b:a', '64k', '-shortest', path.join(M, '08-hevc.mkv')]), 'hevc');
  cfg.mediaDir = M;
  cfg.mediaExpected = ['01-photo.png', '02-clip.mp4', '03-photo.png', '04-remux.mkv', '05-clip.webm', '06-legacy.avi', '07-clip.flv', '08-hevc.mkv', '09-last.png'];
  cfg.videoFiles = {
    mp4: path.join(M, '02-clip.mp4'),
    mkvRemux: path.join(M, '04-remux.mkv'),
    webm: path.join(M, '05-clip.webm'),
    avi: path.join(M, '06-legacy.avi'),
    flv: path.join(M, '07-clip.flv'),
    mkvHevc: path.join(M, '08-hevc.mkv'),
    mp4Sub: path.join(M, '02-clip.srt'),
    hevcSub: path.join(M, '08-hevc.srt'),
  };
  cfg.hasVideos = true;
}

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
  <text x="44" y="68" font-family="Segoe UI, sans-serif" font-size="26" font-weight="700" fill="#eef2f7">PV LOOK · SVG 矢量样张</text>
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

  /* 多级目录吸顶测试数据（v2.4.0）：root(20 图) / A(12 图) / B(60 图) / C(3 图) + 另一个根 z-other(30 图) */
  const stickyBase = path.join(root, 'sticky');
  const stickyRoot = path.join(stickyBase, 'root');
  const stickyA = path.join(stickyRoot, 'A');
  const stickyB = path.join(stickyA, 'B');
  const stickyC = path.join(stickyB, 'C');
  const stickyOther = path.join(stickyBase, 'z-other');
  const sTiny = encodePNG(64, 48, gradientRow(64, 48, 0.15));
  for (let i = 1; i <= 20; i++) w(stickyRoot, 'r-' + String(i).padStart(2, '0') + '.png', sTiny);
  for (let i = 1; i <= 12; i++) w(stickyA, 'a-' + String(i).padStart(2, '0') + '.png', sTiny);
  for (let i = 1; i <= 60; i++) w(stickyB, 'b-' + String(i).padStart(3, '0') + '.png', sTiny);
  for (let i = 1; i <= 3; i++) w(stickyC, 'c-' + String(i).padStart(2, '0') + '.png', sTiny);
  for (let i = 1; i <= 30; i++) w(stickyOther, 'z-' + String(i).padStart(2, '0') + '.png', sTiny);
  /* 默认专辑上限测试（v2.7.0）：独立的 12 张小图目录，避免与既有目录路径重复 */
  const capDir = path.join(root, 'cap');
  const capExpected = [];
  for (let i = 1; i <= 12; i++) {
    const name = 'cap-' + String(i).padStart(2, '0') + '.png';
    w(capDir, name, encodePNG(64, 48, gradientRow(64, 48, 0.1 + i * 0.03)));
    capExpected.push(name);
  }

  /* 目录树数据内存上限测试（v2.8.0）：root 下 8 个子目录，每个 2 图 */
  const treeCapRoot = path.join(root, 'treecap');
  const treeCapDirs = [];
  w(treeCapRoot, 'root.png', encodePNG(64, 48, gradientRow(64, 48, 0.18)));
  for (let i = 1; i <= 8; i++) {
    const d = path.join(treeCapRoot, 'd' + i);
    w(d, 'img1.png', encodePNG(64, 48, gradientRow(64, 48, 0.2 + i * 0.02)));
    w(d, 'img2.png', encodePNG(64, 48, gradientRow(64, 48, 0.3 + i * 0.02)));
    treeCapDirs.push(d);
  }

  /* 白名单测试：从未在会话中列出的图片路径（/img 应返回 403） */
  const strayDir = path.join(root, 'stray');
  const strayFile = w(strayDir, 'secret.png', encodePNG(64, 48, gradientRow(64, 48, 0.33)));

  /* 默认专辑失效条目测试数据（v2.6.0）：两个小图，其中一个会被 e2e 删除 */
  const missingDir = path.join(root, 'missing');
  const missingM1 = w(missingDir, 'm1.png', encodePNG(64, 48, gradientRow(64, 48, 0.25)));
  const missingM2 = w(missingDir, 'm2.png', encodePNG(64, 48, gradientRow(64, 48, 0.65)));
  const missing = { dir: missingDir, m1: missingM1, m2: missingM2 };

  const sticky = {
    base: stickyBase, root: stickyRoot, a: stickyA, b: stickyB, c: stickyC, other: stickyOther,
    b1: path.join(stickyB, 'b-001.png'), b60: path.join(stickyB, 'b-060.png'),
    c1: path.join(stickyC, 'c-01.png'), c3: path.join(stickyC, 'c-03.png'),
    a1: path.join(stickyA, 'a-01.png'), other1: path.join(stickyOther, 'z-01.png'), other30: path.join(stickyOther, 'z-30.png'),
  };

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
    sticky,
    missing,
    stray: { dir: strayDir, file: strayFile },
    cap: { dir: capDir, expected: capExpected },
    treeCap: { root: treeCapRoot, dirs: treeCapDirs },
    longList,
    settingsFile: '%APPDATA%\\PVLOOK\\settings.json',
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
  try { prepareVideos(root, cfg); } catch (e) { cfg.hasVideos = false; cfg.videoError = String(e && e.message || e); }
  try { prepareAudio(root, cfg); } catch (e) { cfg.hasAudio = false; cfg.audioError = String(e && e.message || e); }
  try { prepareHevc(root, cfg); } catch (e) { cfg.hasHevc = false; cfg.hevcError = String(e && e.message || e); }
  try { prepareBench(root, cfg); } catch (e) { cfg.hasBench = false; cfg.benchError = String(e && e.message || e); }
  try { prepareTs(root, cfg); } catch (e) { cfg.hasTs = false; cfg.tsError = String(e && e.message || e); }
  try { prepareMpv4k(root, cfg); } catch (e) { cfg.hasMpv4k = false; cfg.mpv4kError = String(e && e.message || e); }
  return cfg;
}

/* MPEG-TS 变体样片（用户反馈“ts 也要支持”）：AVC/H.264 + AAC(ADTS)、H.264+MP2、H.264+AC3、HEVC+AAC、
   MPEG-2+MP2、MPEG-2+AC3(1080i)、AVCHD 的 .m2ts/.mts、起始 PTS 偏移 120s、时间戳不连续（两段拼接）、损坏 TS。
   已存在则复用（不入库，仅 test/.data/ts）。 */
function prepareTs(root, cfg) {
  const ff = findFfmpeg();
  cfg.hasTs = false;
  if (!ff) return;
  const D = path.join(root, 'ts');
  fs.mkdirSync(D, { recursive: true });
  /* 清理测试遗留的重命名文件，保证目录内容可预期 */
  try {
    for (const f of fs.readdirSync(D)) { if (/^\d\d-renamed\./i.test(f)) fs.rmSync(path.join(D, f), { force: true }); }
  } catch (e) { /* ignore */ }
  w(D, '01-photo.png', encodePNG(320, 240, gradientRow(320, 240, 0.5)));
  const run = (args, what) => {
    const r = cp.spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin'].concat(args), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, timeout: 180000 });
    if (r.status !== 0) throw new Error('fixture ts ' + what + ' failed: ' + String(r.stderr || '').slice(0, 300));
  };
  const mk = (file, args, what) => {
    const f = path.join(D, file);
    if (fs.existsSync(f) && fs.statSync(f).size > 20000) return;
    run(args.concat([f]), what);
  };
  const v = (size, rate, dur) => ['-f', 'lavfi', '-i', 'testsrc2=size=' + size + ':rate=' + rate + ':duration=' + dur];
  const a = (freq, dur) => ['-f', 'lavfi', '-i', 'sine=frequency=' + freq + ':duration=' + dur];
  // 用户文件同规格：720x960 竖屏 H.264 High + AAC ADTS 立体声（含 -67ms 音频偏移），50s 太长这里用 12s
  mk('02-userlike.ts', v('720x960', 25, 12).concat(a(440, 12), ['-c:v', 'libx264', '-preset', 'veryfast', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-b:a', '96k']), 'userlike h264+aac');
  mk('03-hevc.ts', v('1280x720', 25, 2).concat(a(440, 2), ['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-b:a', '96k']), 'hevc+aac');
  mk('04-mpeg2-ac3.ts', v('1280x720', 25, 2).concat(a(440, 2), ['-c:v', 'mpeg2video', '-q:v', 8, '-g', 15, '-c:a', 'ac3', '-b:a', '192k']), 'mpeg2+ac3');
  mk('05-h264-mp2.ts', v('1280x720', 25, 2).concat(a(440, 2), ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'mp2', '-b:a', '128k']), 'h264+mp2');
  mk('06-h264-ac3.ts', v('1280x720', 25, 2).concat(a(440, 2), ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'ac3', '-b:a', '192k']), 'h264+ac3');
  mk('07-avchd.m2ts', v('1280x720', 25, 2).concat(a(440, 2), ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'ac3', '-b:a', '192k', '-f', 'mpegts']), 'avchd m2ts');
  mk('08-avchd.mts', v('1280x720', 25, 2).concat(a(440, 2), ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-b:a', '96k', '-f', 'mpegts']), 'avchd mts');
  mk('09-offset.ts', v('1280x720', 25, 3).concat(a(440, 3), ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-b:a', '96k', '-output_ts_offset', '120']), 'pts offset');
  const seg1 = path.join(D, '_seg1.ts');
  const seg2 = path.join(D, '_seg2.ts');
  if (!fs.existsSync(path.join(D, '10-discont.ts'))) {
    run(v('1280x720', 25, 2).concat(a(440, 2), ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-b:a', '96k', '-f', 'mpegts', seg1]), 'seg1');
    run(v('1280x720', 25, 2).concat(a(880, 2), ['-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-g', '25', '-c:a', 'aac', '-b:a', '96k', '-output_ts_offset', '60', '-f', 'mpegts', seg2]), 'seg2');
    const b1 = fs.readFileSync(seg1);
    const b2 = fs.readFileSync(seg2);
    fs.writeFileSync(path.join(D, '10-discont.ts'), Buffer.concat([b1, b2]));
  }
  const broken = path.join(D, '11-broken.ts');
  if (!fs.existsSync(broken)) {
    const buf = Buffer.alloc(200000);
    for (let i = 0; i < buf.length; i++) buf[i] = (i * 7 + 13) & 0xff;
    fs.writeFileSync(broken, buf);
  }
  try { fs.rmSync(seg1, { force: true }); fs.rmSync(seg2, { force: true }); } catch (e) { /* ignore */ }
  cfg.tsDir = D;
  cfg.tsExpected = ['01-photo.png', '02-userlike.ts', '03-hevc.ts', '04-mpeg2-ac3.ts', '05-h264-mp2.ts', '06-h264-ac3.ts', '07-avchd.m2ts', '08-avchd.mts', '09-offset.ts', '10-discont.ts', '11-broken.ts'];
  cfg.tsFiles = {
    userlike: path.join(D, '02-userlike.ts'),
    hevc: path.join(D, '03-hevc.ts'),
    mpeg2ac3: path.join(D, '04-mpeg2-ac3.ts'),
    h264mp2: path.join(D, '05-h264-mp2.ts'),
    h264ac3: path.join(D, '06-h264-ac3.ts'),
    m2ts: path.join(D, '07-avchd.m2ts'),
    mts: path.join(D, '08-avchd.mts'),
    offset: path.join(D, '09-offset.ts'),
    discont: path.join(D, '10-discont.ts'),
    broken: path.join(D, '11-broken.ts'),
  };
  cfg.hasTs = true;
}

/* 转码基准样片：与用户反馈文件同规格的 88 秒 720p30 HEVC hvc1 MP4（~80MB，仅放 test/.data/bench，不入库；已存在则复用不再重新编码） */
function prepareBench(root, cfg) {
  const ff = findFfmpeg();
  cfg.hasBench = false;
  if (!ff) return;
  const B = path.join(root, 'bench');
  fs.mkdirSync(B, { recursive: true });
  w(B, '01-photo.png', encodePNG(320, 240, gradientRow(320, 240, 0.45)));
  const f = path.join(B, 'hevc-88s.mp4');
  const reuse = fs.existsSync(f) && fs.statSync(f).size > 50 * 1024 * 1024;
  if (!reuse) {
    const r = cp.spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=88',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=88',
      '-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error:level-idc=4.0',
      '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-b:v', '7000k', '-maxrate', '9000k', '-bufsize', '14000k',
      '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', f], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, timeout: 300000 });
    if (r.status !== 0) throw new Error('fixture bench hevc-88s failed: ' + String(r.stderr || '').slice(0, 300));
  }
  cfg.benchDir = B;
  cfg.benchHevc = f;
  cfg.benchExpected = ['01-photo.png', 'hevc-88s.mp4'];
  cfg.hasBench = true;
}

/* HEVC / H.265 样张（用户反馈的 MP4：hvc1、1280x720、30fps、yuv420p、Main@L4 + AAC 音轨；另含 10-bit Main10 与 hev1 mov） */
function prepareHevc(root, cfg) {
  const ff = findFfmpeg();
  cfg.hasHevc = false;
  if (!ff) return;
  const H = path.join(root, 'hevc');
  fs.mkdirSync(H, { recursive: true });
  w(H, '01-photo.png', encodePNG(320, 240, gradientRow(320, 240, 0.25)));
  w(H, '05-photo.png', encodePNG(320, 240, gradientRow(320, 240, 0.65)));
  const run = (args, what) => {
    const r = cp.spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin'].concat(args), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, timeout: 180000 });
    if (r.status !== 0) throw new Error('fixture hevc ' + what + ' failed: ' + String(r.stderr || '').slice(0, 300));
  };
  const src = (dur) => ['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=' + dur, '-f', 'lavfi', '-i', 'sine=frequency=440:duration=' + dur];
  // 02：用户反馈规格 —— MPEG-4 容器 + HEVC Main@L4（hvc1）+ 1280x720 30fps yuv420p + AAC
  run(src(3).concat(['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error:level-idc=4.0', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p', '-b:v', '800k', '-c:a', 'aac', '-b:a', '96k', '-shortest', '-movflags', '+faststart', path.join(H, '02-hevc-hvc1.mp4')]), 'hvc1 mp4');
  // 03：10-bit HEVC Main10（hvc1，带音轨）
  run(src(2).concat(['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p10le', '-b:v', '600k', '-c:a', 'aac', '-b:a', '96k', '-shortest', '-movflags', '+faststart', path.join(H, '03-hevc-main10.mp4')]), 'main10 mp4');
  // 04：QuickTime .mov + HEVC hev1 标签（2 秒）
  run(src(2).concat(['-c:v', 'libx265', '-preset', 'ultrafast', '-x265-params', 'log-level=error', '-tag:v', 'hev1', '-pix_fmt', 'yuv420p', '-b:v', '600k', '-c:a', 'aac', '-b:a', '96k', '-shortest', path.join(H, '04-hevc-hev1.mov')]), 'hev1 mov');
  cfg.hevcDir = H;
  cfg.hevcExpected = ['01-photo.png', '02-hevc-hvc1.mp4', '03-hevc-main10.mp4', '04-hevc-hev1.mov', '05-photo.png'];
  cfg.hevcFiles = { hvc1: path.join(H, '02-hevc-hvc1.mp4'), main10: path.join(H, '03-hevc-main10.mp4'), hev1: path.join(H, '04-hevc-hev1.mov') };
  cfg.hasHevc = true;
}

/* 音频样张：mp3(ID3+封面) / flac / wav / 原始 aac / m4a / ogg / opus / wma(需转码) / alac(需转码)，与图片混排 */
function prepareAudio(root, cfg) {
  const ff = findFfmpeg();
  cfg.hasAudio = false;
  if (!ff) return;
  const A = path.join(root, 'audio');
  fs.mkdirSync(A, { recursive: true });
  w(A, '01-pic.png', encodePNG(320, 240, gradientRow(320, 240, 0.2)));
  w(A, '11-end.png', encodePNG(320, 240, gradientRow(320, 240, 0.6)));
  const cover = path.join(root, 'tmp', 'cover.png');
  fs.mkdirSync(path.dirname(cover), { recursive: true });
  fs.writeFileSync(cover, encodePNG(160, 160, gradientRow(160, 160, 0.3)));
  const run = (args, what) => {
    const r = cp.spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin'].concat(args), { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, timeout: 120000 });
    if (r.status !== 0) throw new Error('fixture audio ' + what + ' failed: ' + String(r.stderr || '').slice(0, 300));
  };
  const sine = (freq, dur) => ['-f', 'lavfi', '-i', 'sine=frequency=' + freq + ':duration=' + dur];
  run(sine(440, 6).concat(['-i', cover, '-map', '0:a', '-map', '1:v', '-c:a', 'libmp3lame', '-b:a', '192k', '-c:v', 'png', '-disposition:v', 'attached_pic', '-id3v2_version', '3',
    '-metadata', 'title=夜曲测试', '-metadata', 'artist=歌手A', '-metadata', 'album=专辑X', '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)', path.join(A, '02-song.mp3')]), 'mp3');
  run(sine(330, 2).concat(['-c:a', 'flac', path.join(A, '03-voice.flac')]), 'flac');
  run(sine(550, 2).concat(['-c:a', 'pcm_s16le', path.join(A, '04-tone.wav')]), 'wav');
  run(sine(660, 2).concat(['-c:a', 'aac', '-b:a', '64k', '-f', 'adts', path.join(A, '05-raw.aac')]), 'aac');
  run(sine(770, 2).concat(['-c:a', 'aac', '-b:a', '64k', path.join(A, '06-track.m4a')]), 'm4a');
  run(sine(880, 2).concat(['-c:a', 'libvorbis', '-q:a', '3', path.join(A, '07-loop.ogg')]), 'ogg');
  run(sine(990, 2).concat(['-c:a', 'libopus', '-b:a', '48k', path.join(A, '08-voice.opus')]), 'opus');
  run(sine(220, 2).concat(['-c:a', 'wmav2', '-b:a', '96k', path.join(A, '09-legacy.wma')]), 'wma');
  run(sine(123, 2).concat(['-c:a', 'alac', path.join(A, '10-alac.m4a')]), 'alac');
  cfg.audioDir = A;
  cfg.audioExpected = ['01-pic.png', '02-song.mp3', '03-voice.flac', '04-tone.wav', '05-raw.aac', '06-track.m4a', '07-loop.ogg', '08-voice.opus', '09-legacy.wma', '10-alac.m4a', '11-end.png'];
  cfg.audioFiles = {
    mp3: path.join(A, '02-song.mp3'), flac: path.join(A, '03-voice.flac'), wav: path.join(A, '04-tone.wav'), aac: path.join(A, '05-raw.aac'),
    m4a: path.join(A, '06-track.m4a'), ogg: path.join(A, '07-loop.ogg'), opus: path.join(A, '08-voice.opus'), wma: path.join(A, '09-legacy.wma'), alac: path.join(A, '10-alac.m4a'),
  };
  cfg.hasAudio = true;
}


/* v3.0.0：4K HEVC Main10 10bit 样片（1920? 3840x2160，24fps，1.2s，无音轨，hvc1），只读验证 mpv d3d11va 硬解 */
function prepareMpv4k(root, cfg) {
  const ff = findFfmpeg();
  cfg.hasMpv4k = false;
  if (!ff) return;
  const dir = path.join(root, 'mpv4k');
  const file = path.join(dir, 'sample-4k-hevc10.mp4');
  if (fs.existsSync(file) && fs.statSync(file).size > 100000) { cfg.mpv4kDir = dir; cfg.mpv4k = file; cfg.hasMpv4k = true; return; }
  fs.mkdirSync(dir, { recursive: true });
  const r = cp.spawnSync(ff, ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=24:duration=1.2', '-c:v', 'libx265', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le', '-x265-params', 'log-level=error:repeat-headers=1', '-tag:v', 'hvc1', '-an', file], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, timeout: 120000 });
  if (r.status !== 0) throw new Error('mpv4k fixture failed: ' + String(r.stderr || '').slice(0, 300));
  cfg.mpv4kDir = dir; cfg.mpv4k = file; cfg.hasMpv4k = true;
}

module.exports = { prepare, sampleNames, findFfmpeg };

if (require.main === module) {
  const root = path.join(__dirname, '..', 'test', '.data');
  const t0 = Date.now();
  const cfg = prepare(root, { full: process.argv.includes('--full') });
  console.log('fixtures ready in', Date.now() - t0, 'ms →', root);
  console.log(JSON.stringify(Object.keys(cfg)));
}
