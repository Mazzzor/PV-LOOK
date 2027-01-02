'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');

function findExe() {
  const cands = [];
  if (process.env.POT_TAURI_EXE) cands.push(process.env.POT_TAURI_EXE);
  const target = process.env.CARGO_TARGET_DIR || path.join(__dirname, '..', 'src-tauri', 'target');
  for (const profile of ['release', 'debug']) {
    for (const name of ['pv-look.exe', 'PV LOOK.exe', 'PVLOOK.exe', 'PotImageViewer.exe', 'Pot看图.exe', 'pot-image-viewer.exe']) {
      cands.push(path.join(target, profile, name));
    }
  }
  for (const c of cands) {
    try { if (fs.existsSync(c)) return path.resolve(c); } catch (e) { /* ignore */ }
  }
  throw new Error('找不到 Tauri 构建产物，请先 cargo build --release（或设置 POT_TAURI_EXE）');
}
/* 0.0.4 起主 exe 不再内嵌 mpv/ffmpeg：测试默认用 vendor 文件覆盖（POT_MPV_PATH / POT_FFMPEG_PATH），
 * 并把运行时缓存目录隔离到临时目录（POT_RUNTIME_DIR），避免依赖或污染全局 %LOCALAPPDATA%\PVLOOK\bin。 */
function runtimeEnv(userData) {
  const root = path.join(__dirname, '..');
  const env = {};
  if (!process.env.POT_MPV_PATH) { const p = path.join(root, 'vendor', 'mpv', 'mpv.exe'); if (fs.existsSync(p)) env.POT_MPV_PATH = p; }
  if (!process.env.POT_FFMPEG_PATH) { const p = path.join(root, 'vendor', 'ffmpeg', 'ffmpeg.exe'); if (fs.existsSync(p)) env.POT_FFMPEG_PATH = p; }
  if (!process.env.POT_RUNTIME_DIR && userData) env.POT_RUNTIME_DIR = path.join(userData, 'bin');
  return env;
}
module.exports = { findExe, runtimeEnv };
