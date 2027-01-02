'use strict';
/* 产出运行时资源包（0.0.4 起主 exe 不再内嵌 mpv / ffmpeg）：
 * 从最新一次 release 构建的 OUT_DIR 取出 mpv/mpv_dll/mpv_fonts/ffmpeg 的 zst 压缩产物，
 * 复制到 dist/runtime/ 并按内容哈希命名，同时生成 manifest.json（schema:1）供应用按需下载校验。
 * 用法：node scripts/build-runtime.js */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const target = process.env.CARGO_TARGET_DIR || path.join(ROOT, 'src-tauri', 'target');
const buildDir = path.join(target, 'release', 'build');
const outRoot = path.join(ROOT, 'dist', 'runtime');

function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

/* 兼容两种 build 目录布局：pv-look-<hash>/out（新版 cargo）与 pv-look/<hash>/out */
function findOutDirs() {
  const dirs = [];
  if (!fs.existsSync(buildDir)) return dirs;
  for (const ent of fs.readdirSync(buildDir, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const name = ent.name;
    if (/^pv-look-[0-9a-f]+$/.test(name)) {
      const out = path.join(buildDir, name, 'out');
      if (fs.existsSync(out)) dirs.push(out);
    } else if (name === 'pv-look') {
      const sub = path.join(buildDir, name);
      for (const h of fs.readdirSync(sub, { withFileTypes: true })) {
        if (!h.isDirectory()) continue;
        const out = path.join(sub, h.name, 'out');
        if (fs.existsSync(out)) dirs.push(out);
      }
    }
  }
  return dirs;
}

function newestWithAssets(dirs) {
  const need = ['mpv.zst', 'mpv_dll.zst', 'mpv_fonts.zst', 'ffmpeg.zst'];
  let best = null;
  for (const d of dirs) {
    if (!need.every((n) => { try { return fs.statSync(path.join(d, n)).size > 0; } catch (e) { return false; } })) continue;
    const mtime = Math.max.apply(null, need.map((n) => fs.statSync(path.join(d, n)).mtimeMs));
    if (!best || mtime > best.mtime) best = { dir: d, mtime: mtime };
  }
  return best ? best.dir : null;
}

function readTrim(file, dflt) {
  try { return fs.readFileSync(file, 'utf8').trim() || dflt; } catch (e) { return dflt; }
}

const outDir = newestWithAssets(findOutDirs());
if (!outDir) throw new Error('未找到含 4 个 zst 的 release OUT_DIR，请先运行 cargo build --release');

const mpvHash = readTrim(path.join(outDir, 'mpv.hash'), '');
const ffmpegHash = readTrim(path.join(outDir, 'ffmpeg.hash'), '');
if (!mpvHash || !ffmpegHash) throw new Error('OUT_DIR 缺少 mpv.hash / ffmpeg.hash（请用新版 build.rs 重新 cargo build --release）：' + outDir);

const vendorRoot = path.join(ROOT, 'vendor');
const rawFallback = {
  mpv: path.join(vendorRoot, 'mpv', 'mpv.exe'),
  mpvDll: path.join(vendorRoot, 'mpv', 'd3dcompiler_43.dll'),
  mpvFonts: path.join(vendorRoot, 'mpv', 'mpv', 'fonts.conf'),
  ffmpeg: path.join(vendorRoot, 'ffmpeg', 'ffmpeg.exe'),
};
function rawSizeOf(sizeFile, fallback) {
  const s = Number(readTrim(sizeFile, ''));
  if (s > 0) return s;
  try { return fs.statSync(fallback).size; } catch (e) { return 0; }
}

const assets = [
  { key: 'mpv', src: path.join(outDir, 'mpv.zst'), name: 'pvlook-runtime-mpv-' + mpvHash + '.zst', rawSize: rawSizeOf(path.join(outDir, 'mpv.size'), rawFallback.mpv) },
  { key: 'mpvDll', src: path.join(outDir, 'mpv_dll.zst'), name: 'pvlook-runtime-mpv-dll-' + mpvHash + '.zst', rawSize: rawSizeOf(path.join(outDir, 'mpv_dll.size'), rawFallback.mpvDll) },
  { key: 'mpvFonts', src: path.join(outDir, 'mpv_fonts.zst'), name: 'pvlook-runtime-mpv-fonts-' + mpvHash + '.zst', rawSize: rawSizeOf(path.join(outDir, 'mpv_fonts.size'), rawFallback.mpvFonts) },
  { key: 'ffmpeg', src: path.join(outDir, 'ffmpeg.zst'), name: 'pvlook-runtime-ffmpeg-' + ffmpegHash + '.zst', rawSize: rawSizeOf(path.join(outDir, 'ffmpeg.size'), rawFallback.ffmpeg) },
];

fs.rmSync(outRoot, { recursive: true, force: true });
fs.mkdirSync(outRoot, { recursive: true });
const manifest = { schema: 1, assets: {} };
console.log('OUT_DIR: ' + outDir);
for (const a of assets) {
  const dst = path.join(outRoot, a.name);
  fs.copyFileSync(a.src, dst);
  const size = fs.statSync(dst).size;
  manifest.assets[a.key] = { name: a.name, sha256: sha256File(dst), size: size, rawSize: a.rawSize };
  console.log(a.key.padEnd(8) + ' ' + a.name + '  ' + size + ' 字节  rawSize=' + a.rawSize);
}
const manifestPath = path.join(outRoot, 'manifest.json');
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log('manifest: ' + path.relative(ROOT, manifestPath));
console.log('sha256(manifest.json): ' + sha256File(manifestPath));
