'use strict';
/* 启动耗时基准（隐藏窗口）：spawn exe N 次，读取 app:ready 探针写出的 elapsedMs 与墙钟耗时 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const { findExe, runtimeEnv } = require('./exe-path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
function arg(name, dflt) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
}
const runs = parseInt(arg('--runs', '5'), 10);
const label = arg('--label', 'latest');
const out = path.resolve(ROOT, arg('--out', path.join('docs', 'startup-' + label + '.json')));
const exe = findExe();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };

(async () => {
  const results = [];
  for (let i = 0; i < runs; i++) {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pot-startup-'));
    /* 预置上次目录，模拟真实“恢复”启动 */
    const sampleDir = path.join(ROOT, 'test', '.data', 'sample');
    fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({
      window: { x: null, y: null, width: 1280, height: 820, maximized: false },
      alwaysOnTop: false,
      prefs: { lastFolder: sampleDir, lastFile: null, slideshowIntervalMs: 3000, sidebarVisible: true, wheelMode: 'zoom', sortMode: 'name-asc', treeRoots: [sampleDir], hiddenFolders: [] },
    }));
    const outFile = path.join(userData, 'ready.json');
    const env = Object.assign({}, process.env, runtimeEnv(userData), { POT_HIDE_WINDOW: '1', POT_USER_DATA: userData, POT_STARTUP_OUT: outFile });
    const t0 = Date.now();
    const child = cp.spawn(exe, [], { env, stdio: 'ignore', windowsHide: true });
    let wall = null;
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (fs.existsSync(outFile)) {
        const txt = fs.readFileSync(outFile, 'utf8');
        if (txt) {
          wall = Date.now() - t0;
          break;
        }
      }
      await sleep(5);
    }
    let data = null;
    try { data = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch (e) { /* ignore */ }
    try { child.kill(); } catch (e) { /* ignore */ }
    await sleep(250);
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    if (wall == null || !data) {
      results.push({ error: 'timeout' });
      console.log('run ' + (i + 1) + '/' + runs + ': TIMEOUT');
    } else {
      results.push({ wallMs: wall, elapsedMs: data.elapsedMs });
      console.log('run ' + (i + 1) + '/' + runs + ': wall=' + wall + 'ms ready=' + data.elapsedMs + 'ms');
    }
  }
  const ok = results.filter((r) => !r.error);
  const summary = {
    label: label,
    time: new Date().toISOString(),
    exe: path.relative(ROOT, exe),
    runs: results,
    wallMedianMs: ok.length ? med(ok.map((r) => r.wallMs)) : null,
    wallMinMs: ok.length ? Math.min.apply(null, ok.map((r) => r.wallMs)) : null,
    elapsedMedianMs: ok.length ? med(ok.map((r) => r.elapsedMs)) : null,
    elapsedMinMs: ok.length ? Math.min.apply(null, ok.map((r) => r.elapsedMs)) : null,
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(summary, null, 2));
  console.log('SUMMARY ' + JSON.stringify({ wallMedianMs: summary.wallMedianMs, wallMinMs: summary.wallMinMs, elapsedMedianMs: summary.elapsedMedianMs, elapsedMinMs: summary.elapsedMinMs }));
  console.log('OUT ' + out);
})();
