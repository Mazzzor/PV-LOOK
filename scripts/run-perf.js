'use strict';
/* 性能基准：隐藏窗口启动 exe，读取 JSON 报告 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const { prepare } = require('./fixtures');
const { findExe, runtimeEnv } = require('./exe-path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
function arg(name, dflt) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
}
const label = arg('--label', 'latest');
const outPath = path.resolve(ROOT, arg('--out', path.join('docs', 'perf-' + label + '.json')));
const dataRoot = path.join(ROOT, 'test', '.data');
const cfg = prepare(dataRoot, { full: true });
cfg.label = label;
const exe = findExe();
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pot-tauri-perf-'));
const outFile = path.join(userData, 'report.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
try { fs.unlinkSync(outFile); } catch (e) { /* ignore */ }
const env = Object.assign({}, process.env, runtimeEnv(userData), {
  POT_HIDE_WINDOW: '1',
  POT_USER_DATA: userData,
  POT_MEDIA_CACHE_DIR: path.join(userData, 'media-cache'),
  POT_PERF_OUT: outFile,
  POT_PERF_LABEL: label,
  POT_PERF_CONFIG: JSON.stringify(cfg),
});
const t0 = Date.now();
const child = cp.spawn(exe, [], { env, stdio: 'ignore', windowsHide: true });
let exited = false;
child.on('exit', () => { exited = true; });
const deadline = Date.now() + 300000;
const timer = setInterval(() => {
  if (fs.existsSync(outFile)) {
    clearInterval(timer);
    const text = fs.readFileSync(outFile, 'utf8');
    if (!text) return;
    let report;
    try { report = JSON.parse(text); } catch (e) { return; }
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log('PERF_RESULT ' + JSON.stringify(report.summary));
    for (const c of report.checks || []) console.log('PERF_CHECK ' + (c.pass ? 'PASS' : 'FAIL') + ' ' + c.name + ' :: ' + JSON.stringify(c.detail));
    console.log('OUT ' + outPath + ' (' + (Date.now() - t0) + 'ms)');
    try { if (!exited) child.kill(); } catch (e) { /* ignore */ }
    try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    process.exit(report.ok ? 0 : 1);
  } else if (Date.now() > deadline || (exited && !fs.existsSync(outFile))) {
    clearInterval(timer);
    console.error('基准超时或未产生报告');
    try { child.kill(); } catch (e) { /* ignore */ }
    process.exit(2);
  }
}, 250);
