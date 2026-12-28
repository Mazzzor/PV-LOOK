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
module.exports = { findExe };
