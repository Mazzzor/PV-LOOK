#!/usr/bin/env node
'use strict';

/*
 * 确保 Electron 二进制就绪（postinstall 兜底）。
 * 背景：部分环境里 npm 11 的 allowScripts 会拦截 electron 包的 postinstall；
 * 或 Node 26 下旧版 extract-zip 解压不完整导致 dist/electron.exe 缺失。
 * 这里先运行 electron 自带的 install.js，仍缺失时复用本地缓存 zip 手动解压。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

const root = path.join(__dirname, '..');
const electronDir = path.join(root, 'node_modules', 'electron');

if (!fs.existsSync(electronDir)) {
  console.log('[ensure-electron] 未找到 node_modules/electron，跳过（请先 npm install）');
  process.exit(0);
}

const version = require(path.join(electronDir, 'package.json')).version;
const platform = process.platform;
const arch = process.arch;
const exeRel = platform === 'win32' ? 'electron.exe' : platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron';
const distDir = path.join(electronDir, 'dist');
const binPath = path.join(distDir, exeRel);

function isReady() {
  return fs.existsSync(binPath) && fs.existsSync(path.join(distDir, 'version'));
}

function findCacheZip() {
  const artifact = 'electron-v' + version + '-' + platform + '-' + arch + '.zip';
  const roots = [
    process.env.electron_config_cache,
    process.env.ELECTRON_CACHE,
    platform === 'win32' ? path.join(os.homedir(), 'AppData', 'Local', 'electron', 'Cache') : null,
    path.join(os.homedir(), '.cache', 'electron'),
    path.join(os.homedir(), 'Library', 'Caches', 'electron'),
  ].filter(Boolean);
  for (const r of roots) {
    if (!fs.existsSync(r)) continue;
    let dirs = [];
    try { dirs = fs.readdirSync(r); } catch (e) { continue; }
    for (const d of dirs) {
      const p = path.join(r, d, artifact);
      try {
        if (fs.existsSync(p) && fs.statSync(p).size > 10 * 1024 * 1024) return p;
      } catch (e) { /* ignore */ }
    }
  }
  return null;
}

function finish() {
  const pathTxt = path.join(electronDir, 'path.txt');
  const want = platform === 'win32' ? 'electron.exe' : exeRel;
  try { fs.writeFileSync(pathTxt, want); } catch (e) { /* ignore */ }
  console.log('[ensure-electron] Electron ' + version + ' 已就绪：' + binPath);
  process.exit(0);
}

if (isReady()) finish();

/* 1) 先试 electron 自带安装脚本（有缓存/网络时最直接） */
try {
  cp.execFileSync(process.execPath, [path.join(electronDir, 'install.js')], { cwd: electronDir, timeout: 240000, stdio: 'inherit' });
} catch (e) {
  console.warn('[ensure-electron] install.js 执行失败：' + (e && e.message));
}
if (isReady()) finish();

/* 2) 从本地缓存 zip 手动解压 */
const zip = findCacheZip();
if (!zip) {
  console.warn('[ensure-electron] 未找到 Electron 缓存包。请联网后重试 npm install，或手动执行：node node_modules/electron/install.js');
  process.exit(0);
}
console.log('[ensure-electron] 从缓存解压：' + zip);
try {
  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(distDir, { recursive: true });
  if (platform === 'win32') {
    const q = (s) => "'" + String(s).replace(/'/g, "''") + "'";
    cp.execFileSync('powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Expand-Archive -LiteralPath ' + q(zip) + ' -DestinationPath ' + q(distDir) + ' -Force'],
      { stdio: 'inherit', timeout: 300000 });
  } else {
    try {
      cp.execFileSync('unzip', ['-q', '-o', zip, '-d', distDir], { stdio: 'inherit', timeout: 300000 });
    } catch (e) {
      cp.execFileSync('python3', ['-c', 'import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', zip, distDir], { stdio: 'inherit', timeout: 300000 });
    }
  }
} catch (e) {
  console.warn('[ensure-electron] 手动解压失败：' + (e && e.message));
}
if (!isReady()) {
  console.warn('[ensure-electron] 仍未找到 ' + binPath + '，请在联网环境重新运行 npm install。');
  process.exit(0);
}
const dts = path.join(distDir, 'electron.d.ts');
if (fs.existsSync(dts)) {
  try { fs.renameSync(dts, path.join(electronDir, 'electron.d.ts')); } catch (e) { /* ignore */ }
}
finish();
