'use strict';
/* 端到端自测：准备测试数据 → 隐藏窗口启动 exe → 读取 JSON 报告 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const cp = require('child_process');
const { prepare } = require('./fixtures');
const { findExe } = require('./exe-path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
function arg(name, dflt) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : dflt;
}
const outPath = path.resolve(ROOT, arg('--out', path.join('docs', 'selftest-report.json')));
const full = args.includes('--full');
const dataRoot = path.join(ROOT, 'test', '.data');
const cfg = prepare(dataRoot, { full: full });
const exe = findExe();
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pot-tauri-st-'));
const outFile = path.join(userData, 'report.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
try { fs.unlinkSync(outFile); } catch (e) { /* ignore */ }
const env = Object.assign({}, process.env, {
  POT_HIDE_WINDOW: '1',
  POT_USER_DATA: userData,
  POT_SELFTEST_OUT: outFile,
  POT_SELFTEST_CONFIG: JSON.stringify(cfg),
});
const t0 = Date.now();
const child = cp.spawn(exe, [], { env, stdio: 'ignore', windowsHide: true });
let exited = false;
child.on('exit', () => { exited = true; });
const deadline = Date.now() + 180000;
function finish(code) {
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  process.exit(code);
}
const timer = setInterval(() => {
  if (fs.existsSync(outFile)) {
    clearInterval(timer);
    let text = '';
    try { text = fs.readFileSync(outFile, 'utf8'); } catch (e) { /* retry */ return; }
    if (!text) return;
    let report;
    try { report = JSON.parse(text); } catch (e) { return; }
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    for (const r of report.results || []) {
      console.log('SELFTEST ' + (r.pass ? 'PASS' : 'FAIL') + ' ' + r.name + ' (' + r.ms + 'ms)');
      if (!r.pass) console.log('  ' + String(r.error || '').split('\n').slice(0, 3).join('\n  '));
    }
    console.log('SELFTEST_SUMMARY ' + JSON.stringify({ total: report.total, passed: report.passed, failed: report.failed, consoleErrors: (report.consoleErrors || []).length }));
    if ((report.consoleErrors || []).length) console.log('SELFTEST_CONSOLE_ERRORS ' + JSON.stringify(report.consoleErrors.slice(0, 6)));
    console.log('OUT ' + outPath + '  (' + (Date.now() - t0) + 'ms)');
    try { if (!exited) child.kill(); } catch (e) { /* ignore */ }
    finish(report.ok ? 0 : 1);
  } else if (Date.now() > deadline || (exited && !fs.existsSync(outFile))) {
    clearInterval(timer);
    console.error('自测超时或未产生报告');
    try { child.kill(); } catch (e) { /* ignore */ }
    finish(2);
  }
}, 200);
