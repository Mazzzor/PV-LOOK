'use strict';

/*
 * 启动耗时基准：分别测「开发模式 electron .」或「打包便携版 exe」从进程启动到界面可交互的耗时。
 *   node scripts/bench-startup.js --mode dev --runs 5 --folder sample-images --label dev-before
 *   node scripts/bench-startup.js --mode exe --exe dist/PotImageViewer-Portable-1.3.0.exe --runs 5 --label exe-after
 *
 * 原理：
 *   - 启动前在临时 userData 写入 settings.json（lastFolder / treeRoots 指向 --folder 指定目录），模拟真实“恢复上次目录”启动；
 *   - 通过环境变量 POT_STARTUP_OUT 让主进程在渲染进程发出 app:ready（首屏可交互）时写出 elapsedMs 并退出；
 *   - 脚本记录从 spawn 到文件出现的墙钟耗时 wallMs（对 exe 而言包含 NSIS 自解压 / 启动器解压缓存检查等全部开销）与内部 elapsedMs。
 * 输出 JSON：每次运行的 wallMs / elapsedMs，及 median / min / max。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');

const ROOT = path.join(__dirname, '..');

function parseArgs(argv) {
  const out = { mode: 'dev', runs: 5, folder: 'sample-images', exe: '', appDir: '', label: '', out: '', smokeMs: 0, timeout: 90000 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mode') out.mode = argv[++i];
    else if (a === '--runs') out.runs = parseInt(argv[++i], 10);
    else if (a === '--folder') out.folder = argv[++i];
    else if (a === '--exe') out.exe = argv[++i];
    else if (a === '--app-dir') out.appDir = argv[++i];
    else if (a === '--label') out.label = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--timeout') out.timeout = parseInt(argv[++i], 10);
    else if (a === '--smoke-ms') out.smokeMs = parseInt(argv[++i], 10);
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const median = (arr) => {
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

async function runOnce(cmd, args, env, outFile, timeoutMs) {
  try { fs.unlinkSync(outFile); } catch (e) { /* ignore */ }
  const t0 = performance.now();
  const child = cp.spawn(cmd, args, { cwd: ROOT, env: Object.assign({}, process.env, env), stdio: 'ignore', windowsHide: true });
  let exited = false;
  child.on('exit', () => { exited = true; });
  let wallMs = null;
  let data = null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(outFile)) {
      try {
        data = JSON.parse(fs.readFileSync(outFile, 'utf8'));
        wallMs = +(performance.now() - t0).toFixed(0);
        break;
      } catch (e) { /* 文件写入中，稍后重试 */ }
    }
    /* 注意：便携版启动器会在拉起子进程后立即退出，不能因为 launcher 退出就提前结束等待 */
    await sleep(4);
  }
  /* 等子进程退出（app:ready 后主进程 30ms 内自行退出）；超时则结束 */
  const exitDeadline = Date.now() + 8000;
  while (!exited && Date.now() < exitDeadline) await sleep(20);
  if (!exited) { try { child.kill(); } catch (e) { /* ignore */ } }
  if (!data || wallMs == null) throw new Error('启动超时或未收到就绪信号（' + cmd + '）');
  return { wallMs: wallMs, elapsedMs: data.elapsedMs, packaged: data.packaged, version: data.version };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const folder = path.resolve(ROOT, args.folder);
  if (!fs.existsSync(folder)) throw new Error('folder not found: ' + folder);
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pot-startup-bench-'));
  const userData = path.join(workDir, 'userdata');
  fs.mkdirSync(userData, { recursive: true });
  const settings = {
    window: { x: null, y: null, width: 1280, height: 820, maximized: false },
    alwaysOnTop: false,
    prefs: {
      lastFolder: folder,
      lastFile: null,
      slideshowIntervalMs: 3000,
      sidebarVisible: true,
      wheelMode: 'zoom',
      sortMode: 'name-asc',
      treeRoots: [folder],
      hiddenFolders: [],
    },
  };
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify(settings, null, 2));

  const outFile = path.join(workDir, 'ready.json');
  let cmd;
  let cmdArgs;
  if (args.mode === 'exe') {
    const exe = path.resolve(ROOT, args.exe || 'dist/PotImageViewer-Portable-1.3.0.exe');
    if (!fs.existsSync(exe)) throw new Error('exe not found: ' + exe);
    cmd = exe;
    cmdArgs = [];
  } else {
    cmd = path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
    if (!fs.existsSync(cmd)) cmd = path.join(ROOT, 'node_modules', 'electron', 'dist', process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron');
    cmdArgs = [args.appDir ? path.resolve(ROOT, args.appDir) : '.'];
  }
  const smokeMs = args.smokeMs || 0;
  /* 默认用 app:ready 探针（精确到渲染进程首屏可交互）；--smoke-ms 则改用打包版通用的 POT_SMOKE_* 冒烟自退（用于旧版 exe 对照） */
  /* POT_HIDE_WINDOW=1：被测窗口保持隐藏（不弹前台、不抢焦点；旧版 v1.2 及更早 exe 不识别该变量） */
  const env = smokeMs > 0
    ? { POT_USER_DATA: userData, POT_SMOKE_FILE: outFile, POT_SMOKE_EXIT_MS: String(smokeMs), POT_HIDE_WINDOW: '1' }
    : { POT_USER_DATA: userData, POT_STARTUP_OUT: outFile, POT_HIDE_WINDOW: '1' };
  const runs = [];
  for (let i = 0; i < args.runs; i++) {
    try {
      const r = await runOnce(cmd, cmdArgs, env, outFile, args.timeout);
      if (smokeMs > 0) {
        r.launchOverheadMs = r.wallMs - smokeMs;
        r.extractOrStartupMs = r.wallMs - r.elapsedMs;
      }
      runs.push(r);
      console.log('run ' + (i + 1) + '/' + args.runs + ': wall=' + r.wallMs + 'ms  ready=' + r.elapsedMs + 'ms' + (smokeMs > 0 ? '  wall-' + smokeMs + '=' + r.launchOverheadMs + 'ms' : '') + '  (packaged=' + r.packaged + ', v' + r.version + ')');
    } catch (e) {
      runs.push({ error: String(e && e.message || e) });
      console.log('run ' + (i + 1) + '/' + args.runs + ': ERROR ' + (e && e.message));
    }
    await sleep(250);
  }
  try { fs.rmSync(workDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }

  const ok = runs.filter((r) => !r.error);
  const summary = {
    mode: args.mode,
    label: args.label || ('startup-' + args.mode),
    time: new Date().toISOString(),
    cmd: path.relative(ROOT, cmd) || cmd,
    folder: path.relative(ROOT, folder) || folder,
    smokeMs: smokeMs || undefined,
    runs: runs,
    okCount: ok.length,
    launchOverheadMedianMs: ok.length && smokeMs > 0 ? +median(ok.map((r) => r.wallMs - smokeMs)).toFixed(0) : undefined,
    extractOrStartupMedianMs: ok.length && smokeMs > 0 ? +median(ok.map((r) => r.wallMs - r.elapsedMs)).toFixed(0) : undefined,
    wallMedianMs: ok.length ? +median(ok.map((r) => r.wallMs)).toFixed(0) : null,
    wallMinMs: ok.length ? Math.min.apply(null, ok.map((r) => r.wallMs)) : null,
    elapsedMedianMs: ok.length ? +median(ok.map((r) => r.elapsedMs)).toFixed(0) : null,
    elapsedMinMs: ok.length ? Math.min.apply(null, ok.map((r) => r.elapsedMs)) : null,
  };
  console.log('SUMMARY ' + JSON.stringify({ label: summary.label, mode: summary.mode, wallMedianMs: summary.wallMedianMs, wallMinMs: summary.wallMinMs, elapsedMedianMs: summary.elapsedMedianMs, elapsedMinMs: summary.elapsedMinMs }));
  const outPath = args.out ? path.resolve(ROOT, args.out) : path.join(ROOT, 'docs', 'startup-' + summary.label + '.json');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(summary, null, 2));
  console.log('OUT ' + outPath);
}

main().catch((err) => { console.error(err && err.stack || err); process.exit(1); });
