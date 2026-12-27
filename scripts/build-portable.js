'use strict';

/*
 * 构建免安装便携版单文件 exe（v1.3.0 起）：
 *   1) electron-builder --win dir --x64 产出精简后的应用程序目录（仅保留 zh-CN/en-US 语言包）
 *   2) 7za 把应用目录打成 zip 载荷
 *   3) 用 .NET csc 编译一个带内嵌载荷的自解压启动器：
 *      首次运行解压到 %LOCALAPPDATA%\PotImageViewer\app\<版本>-<载荷哈希>\，之后启动直接运行（不再重复解压）
 * 输出：dist/PotImageViewer-Portable-<version>.exe
 *
 * 旧的每次启动都重新解压的 NSIS portable 目标保留为：npm run pack:portable-nsis
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const UNPACKED = path.join(DIST, 'win-unpacked');
const BUILD_TMP = path.join(DIST, '.launcher-build');
const OUT_EXE = path.join(DIST, 'PotImageViewer-Portable-' + VERSION + '.exe');

function run(cmd, args, opts) {
  const r = cp.spawnSync(cmd, args, Object.assign({ stdio: 'inherit', cwd: ROOT }, opts || {}));
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(cmd + ' 退出码 ' + r.status);
}

function find7za() {
  const cache = path.join(os.homedir(), 'AppData', 'Local', 'electron-builder', 'Cache');
  const found = [];
  function walk(dir, depth) {
    if (depth > 5 || !fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (name.toLowerCase() === '7za.exe') { found.push(p); continue; }
      let st;
      try { st = fs.statSync(p); } catch (e) { continue; }
      if (st.isDirectory()) walk(p, depth + 1);
    }
  }
  walk(cache, 0);
  if (found.length) return found[0];
  for (const c of ['7za', '7z']) {
    try { cp.execFileSync(c, ['-h'], { stdio: 'ignore' }); return c; } catch (e) { /* next */ }
  }
  throw new Error('未找到 7za.exe（需要 electron-builder 的 7zip 缓存或系统 7-Zip）');
}

function sha256File(file) {
  return require('crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function findAppExe(unpackedDir) {
  const names = fs.readdirSync(unpackedDir).filter((n) => n.toLowerCase().endsWith('.exe') && n.toLowerCase() !== 'elevate.exe');
  if (names.indexOf('PotImageViewer.exe') >= 0) return 'PotImageViewer.exe';
  if (names.length === 1) return names[0];
  throw new Error('无法确定应用主 exe：' + JSON.stringify(names));
}

function main() {
  fs.mkdirSync(DIST, { recursive: true });
  /* 1) electron-builder dir */
  console.log('[1/4] electron-builder --win dir --x64 ...');
  run(process.execPath, [path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js'), '--win', 'dir', '--x64']);
  if (!fs.existsSync(UNPACKED)) throw new Error('未生成 dist/win-unpacked');
  const appExe = findAppExe(UNPACKED);
  let unpackedBytes = 0;
  (function sizeWalk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      const st = fs.statSync(p);
      if (st.isDirectory()) sizeWalk(p); else unpackedBytes += st.size;
    }
  })(UNPACKED);
  console.log('    应用目录 ' + (unpackedBytes / 1048576).toFixed(1) + ' MB，主程序 ' + appExe);

  /* 2) zip 载荷 */
  console.log('[2/4] 打包 zip 载荷 ...');
  fs.rmSync(BUILD_TMP, { recursive: true, force: true });
  fs.mkdirSync(BUILD_TMP, { recursive: true });
  const payloadZip = path.join(BUILD_TMP, 'payload.zip');
  const sevenZip = find7za();
  run(sevenZip, ['a', '-tzip', '-mx=5', '-mmt=on', '-y', payloadZip, '*'], { cwd: UNPACKED, stdio: 'ignore' });
  if (!fs.existsSync(payloadZip)) throw new Error('7za 未生成 payload.zip');
  const payloadHash = sha256File(payloadZip);
  const payloadBytes = fs.statSync(payloadZip).size;
  console.log('    载荷 ' + (payloadBytes / 1048576).toFixed(2) + ' MB，sha256 ' + payloadHash.slice(0, 16) + '...');

  /* 3) 生成并编译启动器 */
  console.log('[3/4] 编译自解压启动器 ...');
  let cs = fs.readFileSync(path.join(ROOT, 'scripts', 'launcher-template.cs'), 'utf8');
  cs = cs.split('__VERSION__').join(VERSION)
    .split('__PAYLOAD_HASH__').join(payloadHash)
    .split('__APP_EXE_NAME__').join(appExe.replace(/\\/g, '\\\\'));
  const csFile = path.join(BUILD_TMP, 'launcher.cs');
  fs.writeFileSync(csFile, cs, 'utf8');
  const fw = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const csc = path.join(fw, 'csc.exe');
  if (!fs.existsSync(csc)) throw new Error('未找到 .NET Framework csc.exe：' + csc);
  run(csc, [
    '/nologo', '/target:winexe', '/platform:anycpu', '/optimize+',
    '/win32icon:' + path.join(ROOT, 'renderer', 'icon.ico'),
    '/resource:' + payloadZip + ',PotPayload.zip',
    '/r:' + path.join(fw, 'System.dll'),
    '/r:' + path.join(fw, 'System.Windows.Forms.dll'),
    '/r:' + path.join(fw, 'System.IO.Compression.dll'),
    '/r:' + path.join(fw, 'System.IO.Compression.FileSystem.dll'),
    '/out:' + OUT_EXE,
    csFile,
  ]);
  if (!fs.existsSync(OUT_EXE)) throw new Error('csc 未生成 ' + OUT_EXE);
  const exeBytes = fs.statSync(OUT_EXE).size;
  const exeHash = sha256File(OUT_EXE);

  /* 4) 清理中间产物 */
  console.log('[4/4] 清理中间产物 ...');
  fs.rmSync(BUILD_TMP, { recursive: true, force: true });
  fs.rmSync(UNPACKED, { recursive: true, force: true });
  fs.rmSync(path.join(DIST, 'builder-debug.yml'), { force: true });
  fs.rmSync(path.join(DIST, 'builder-effective-config.yaml'), { force: true });

  console.log('');
  console.log('便携版已生成：' + path.relative(ROOT, OUT_EXE));
  console.log('  大小：' + exeBytes + ' 字节（' + (exeBytes / 1048576).toFixed(2) + ' MB）');
  console.log('  sha256：' + exeHash);
  console.log('  载荷：' + payloadBytes + ' 字节（zip 内嵌，首次运行解压到 %LOCALAPPDATA%\\PotImageViewer\\app\\' + VERSION + '-' + payloadHash.slice(0, 8) + '）');
}

main();
