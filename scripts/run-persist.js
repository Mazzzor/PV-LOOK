'use strict';
/* 音量/静音跨重启持久化测试：同一用户数据目录连续启动 4 个隐藏窗口进程（自动退出）。
 * 用法：node scripts/run-persist.js [--out docs/persist-report.json]
 * 环境变量 POT_TAURI_EXE 可指定被测 exe（默认取构建产物）。 */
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
const outPath = path.resolve(ROOT, arg('--out', path.join('docs', 'persist-report.json')));
const dataRoot = path.join(ROOT, 'test', '.data');
const cfg = prepare(dataRoot, { full: false });
const exe = findExe();
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pvlook-persist-'));

function runPhase(phase) {
  return new Promise((resolve) => {
    const outFile = path.join(userData, 'phase-' + phase + '.json');
    try { fs.unlinkSync(outFile); } catch (e) { /* ignore */ }
    const env = Object.assign({}, process.env, runtimeEnv(userData), {
      POT_HIDE_WINDOW: '1',
      POT_USER_DATA: userData,
      POT_MEDIA_CACHE_DIR: path.join(userData, 'media-cache'),
      POT_PERSIST_OUT: outFile,
      POT_PERSIST_CONFIG: JSON.stringify({ phase: phase, mediaDir: cfg.mediaDir }),
    });
    const t0 = Date.now();
    const child = cp.spawn(exe, [], { env, stdio: 'ignore', windowsHide: true });
    let exited = false;
    let exitCode = null;
    child.on('exit', (code) => { exited = true; exitCode = code; });
    const deadline = Date.now() + 45000;
    let killAt = 0;
    const timer = setInterval(() => {
      let report = null;
      if (fs.existsSync(outFile)) {
        try {
          const txt = fs.readFileSync(outFile, 'utf8');
          if (txt) report = JSON.parse(txt);
        } catch (e) { report = null; }
      }
      const finish = (r) => {
        clearInterval(timer);
        try { if (!exited) child.kill(); } catch (e) { /* ignore */ }
        resolve(Object.assign({ phase: phase, ms: Date.now() - t0, exitCode: exitCode }, r));
      };
      if (report && exited) {
        finish({ ok: report.ok === true && (exitCode === 0 || exitCode === null), report: report, exitCode: exitCode });
        return;
      }
      if (report && report.ok === false) {
        if (!killAt) killAt = Date.now() + 1500;
        if (exited || Date.now() > killAt) finish({ ok: false, report: report, exitCode: exitCode });
        return;
      }
      if (Date.now() > deadline) {
        finish({ ok: false, error: 'timeout waiting for phase ' + phase, report: report });
      }
    }, 100);
  });
}

(async () => {
  console.log('exe: ' + exe);
  console.log('userData: ' + userData);
  const results = [];
  for (const phase of [1, 2, 3, 4]) {
    const r = await runPhase(phase);
    results.push(r);
    const rep = r.report || {};
    const checks = (rep.checks || []).join(', ');
    if (r.ok) {
      console.log('PERSIST phase ' + phase + ' PASS (' + r.ms + 'ms) checks=[' + checks + ']');
    } else {
      console.log('PERSIST phase ' + phase + ' FAIL (' + r.ms + 'ms) exit=' + r.exitCode + ' error=' + String(rep.error || r.error || '').split('\n').slice(0, 4).join(' | '));
    }
    await new Promise((res) => setTimeout(res, 250));
  }
  const ok = results.every((r) => r.ok);
  const report = {
    time: new Date().toISOString(),
    exe: exe,
    ok: ok,
    total: results.length,
    passed: results.filter((r) => r.ok).length,
    phases: results.map((r) => ({ phase: r.phase, ok: r.ok, ms: r.ms, exitCode: r.exitCode, checks: (r.report && r.report.checks) || [], error: r.ok ? undefined : String((r.report && r.report.error) || r.error || '') })),
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log('PERSIST_SUMMARY ' + JSON.stringify({ ok: ok, passed: report.passed, total: report.total }));
  console.log('OUT ' + outPath);
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  process.exit(ok ? 0 : 1);
})();
