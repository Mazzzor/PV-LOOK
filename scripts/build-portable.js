'use strict';
/* 产出便携版单文件 exe：cargo build --release 后把可执行文件复制到 dist/ 并输出体积与 sha256 */
const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const version = pkg.version;
const target = process.env.CARGO_TARGET_DIR || path.join(ROOT, 'src-tauri', 'target');
const outDir = path.join(ROOT, 'dist');
fs.mkdirSync(outDir, { recursive: true });

if (!process.argv.includes('--no-build')) {
  console.log('[1/2] cargo build --release ...');
  const r = cp.spawnSync(process.env.CARGO || 'cargo', ['build', '--release', '--manifest-path', path.join('src-tauri', 'Cargo.toml')], {
    cwd: ROOT,
    stdio: 'inherit',
    env: Object.assign({}, process.env, { CARGO_TARGET_DIR: target }),
  });
  if (r.status !== 0) throw new Error('cargo build 失败');
}
console.log('[2/2] 复制便携版 exe ...');
const candidates = ['pv-look.exe', 'PV LOOK.exe', 'PVLOOK.exe', 'PotImageViewer.exe', 'Pot看图.exe', 'pot-image-viewer.exe'].map((n) => path.join(target, 'release', n));
const src = candidates.find((p) => fs.existsSync(p));
if (!src) throw new Error('未找到 release 产物：' + candidates.join(', '));
const dst = path.join(outDir, 'PVLOOK-Portable-' + version + '.exe');
fs.copyFileSync(src, dst);
const st = fs.statSync(dst);
const sha = crypto.createHash('sha256').update(fs.readFileSync(dst)).digest('hex');
console.log('');
console.log('便携版已生成：' + path.relative(ROOT, dst));
console.log('  大小：' + st.size + ' 字节（' + (st.size / 1048576).toFixed(2) + ' MB）');
console.log('  sha256：' + sha);
console.log('  依赖：Windows 10/11 自带 WebView2 Runtime（无需安装任何东西，双击即用）');
