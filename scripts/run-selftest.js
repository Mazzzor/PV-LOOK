'use strict';
/* 端到端自测：准备测试数据 → 隐藏窗口启动 exe → 读取 JSON 报告 → 同 userData 重启校验（专辑重启清空） */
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
fs.mkdirSync(path.dirname(outPath), { recursive: true });
const t0 = Date.now();

function runPhase(phase, extraCfg, waitMs, extraEnv, extraArgs) {
  return new Promise((resolve) => {
    const outFile = path.join(userData, 'report-' + phase + '.json');
    try { fs.unlinkSync(outFile); } catch (e) { /* ignore */ }
    const env = Object.assign({}, process.env, {
      POT_HIDE_WINDOW: '1',
      POT_USER_DATA: userData,
      POT_MEDIA_CACHE_DIR: path.join(userData, 'media-cache'),
      POT_SELFTEST_OUT: outFile,
      POT_SELFTEST_CONFIG: JSON.stringify(Object.assign({}, cfg, extraCfg || {})),
    }, extraEnv || {});
    const child = cp.spawn(exe, Array.isArray(extraArgs) ? extraArgs : [], { env, stdio: 'ignore', windowsHide: true });
    let exited = false;
    let settled = false;
    child.on('exit', () => { exited = true; });
    const deadline = Date.now() + waitMs;
    const settle = (report) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      try { if (!exited) child.kill(); } catch (e) { /* ignore */ }
      if (exited) { resolve({ report: report }); return; }
      let waited = false;
      const done = () => { if (waited) return; waited = true; resolve({ report: report }); };
      child.once('exit', done);
      setTimeout(done, 3000);
    };
    const timer = setInterval(() => {
      if (fs.existsSync(outFile)) {
        let text = '';
        try { text = fs.readFileSync(outFile, 'utf8'); } catch (e) { return; }
        if (!text) return;
        let report;
        try { report = JSON.parse(text); } catch (e) { return; }
        settle(report);
      } else if (Date.now() > deadline || (exited && !fs.existsSync(outFile))) {
        settle(null);
      }
    }, 200);
  });
}

function cleanup() {
  try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ }
}

(async () => {
  const main = await runPhase('main', {}, 360000);
  const report = main.report;
  if (!report) {
    console.error('自测超时或未产生报告');
    cleanup();
    process.exit(2);
  }
  const mergePhase = (phase, extraCfg, waitMs, extraEnv, stepName, extraArgs) => runPhase(phase, extraCfg, waitMs, extraEnv, extraArgs).then((res) => {
    if (res.report && Array.isArray(res.report.results)) {
      for (const r of res.report.results) report.results.push(r);
      if (Array.isArray(res.report.consoleErrors) && res.report.consoleErrors.length) {
        report.consoleErrors = (report.consoleErrors || []).concat(res.report.consoleErrors);
      }
    } else {
      report.results.push({ name: stepName, pass: false, ms: 0, error: phase + ' phase produced no report' });
    }
  });
  /* 重启校验：同一 userData 再启动一次，验证默认专辑纯内存（重启清空）且启动恢复不写入专辑 */
  if (report.ok) {
    await mergePhase('restart', { restartCheckOnly: true }, 90000, null, 'album_restart_clear');
    /* 带命令行启动参数（文件关联/命令行路径）仍正常打开并播放视频；同一 userData 保留已保存树根作为对照 */
    if (cfg.hasVideos && cfg.videoFiles && cfg.videoFiles.mp4) {
      await mergePhase('startup_args', { initialPathsCheckOnly: true }, 90000, null, 'startup_with_args', [cfg.videoFiles.mp4]);
    }
    /* 大目录截断：独立进程用低上限 POT_FOLDER_ITEM_LIMIT=20 验证 truncated 标记与 toast */
    if (cfg.longList) {
      await mergePhase('truncation', { truncationCheckOnly: true }, 120000, { POT_FOLDER_ITEM_LIMIT: '20', POT_TREE_DATA_MAX_NODES: '5' }, 'huge_folder_truncated');
    }
    /* 强制软解 phase：POT_HWDEC=0，验证 videoHwdec === 'software' 且播放正常 */
    if (cfg.hasHevc) {
      await mergePhase('hwdec_off', { hwdecOffCheckOnly: true }, 120000, { POT_USE_MPV: '0', POT_HWDEC: '0' }, 'ffmpeg_fallback_transcode');
    }
    {
      let mpvCount = 0;
      try {
        const out = cp.execSync('tasklist /FI "IMAGENAME eq mpv.exe" /FO CSV /NH', { encoding: 'utf8', windowsHide: true, timeout: 5000 });
        mpvCount = (String(out).match(/mpv\.exe/gi) || []).length;
      } catch (e) { mpvCount = 0; }
      report.results.push({ name: 'mpv_no_residual', pass: mpvCount === 0, ms: 0, detail: { mpvProcesses: mpvCount } });
    }
    report.total = report.results.length;
    report.passed = report.results.filter((r) => r.pass).length;
    report.failed = report.total - report.passed;
    report.ok = report.failed === 0 && (report.consoleErrors || []).length === 0;
  }
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  for (const r of report.results || []) {
    console.log('SELFTEST ' + (r.pass ? 'PASS' : 'FAIL') + ' ' + r.name + ' (' + r.ms + 'ms)');
    if (!r.pass) console.log('  ' + String(r.error || '').split('\n').slice(0, 3).join('\n  '));
  }
  console.log('SELFTEST_SUMMARY ' + JSON.stringify({ total: report.total, passed: report.passed, failed: report.failed, consoleErrors: (report.consoleErrors || []).length }));
  if ((report.consoleErrors || []).length) console.log('SELFTEST_CONSOLE_ERRORS ' + JSON.stringify(report.consoleErrors.slice(0, 6)));
  console.log('OUT ' + outPath + '  (' + (Date.now() - t0) + 'ms)');
  cleanup();
  process.exit(report.ok ? 0 : 1);
})();
