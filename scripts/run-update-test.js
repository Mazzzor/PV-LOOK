'use strict';
/* 在线更新自测：本地 mock GitHub API（假 release JSON + 限速假 exe 附件带 sha256）驱动隐藏窗口应用，
 * 覆盖：检测到新版/相同/更旧/预发布忽略、弹窗内容、下载进度、取消、校验失败不替换、启动静默检查、替换脚本演练、真实 GitHub 检查。
 * 用法：node scripts/run-update-test.js            # 仅 mock 阶段
 *       node scripts/run-update-test.js --real     # 追加真实 GitHub API 检查（当前版本 + 伪装 v2.2.4）
 *       node scripts/run-update-test.js --all      # mock + real
 * 环境变量 POT_TAURI_EXE 可指定被测 exe（默认取构建产物）。 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const cp = require('child_process');
const crypto = require('crypto');
const { findExe, runtimeEnv } = require('./exe-path');

const ROOT = path.join(__dirname, '..');
const argv = process.argv.slice(2);
const wantReal = argv.includes('--real') || argv.includes('--all');
const mockOnly = !wantReal;
const outPath = path.resolve(ROOT, argVal('--out', path.join('docs', 'update-test-report.json')));
function argVal(name, dflt) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : dflt;
}

const REPO = 'Mazzzor/PV-LOOK';
/* 读取当前版本，供“已是最新”场景动态构造 tag */
function currentAppVersion() {
  try {
    const t = fs.readFileSync(path.join(ROOT, 'src-tauri', 'Cargo.toml'), 'utf8');
    const m = t.match(/^version\s*=\s*"([^"]+)"/m);
    if (m) return m[1];
  } catch (e) { /* ignore */ }
  return '2.3.1';
}
const APP_VERSION = process.env.POT_EXPECT_APP_VERSION || currentAppVersion();
const ASSET_MB = 3;
const assetBytes = Buffer.alloc(ASSET_MB * 1024 * 1024);
for (let i = 0; i < assetBytes.length; i++) assetBytes[i] = (i * 31 + 7) & 0xff;
const assetSha = crypto.createHash('sha256').update(assetBytes).digest('hex');

/* 新方案（0.x）：应用版本取附件 PVLOOK-Portable-<ver>.exe；release tag 可与应用版本不同（桥接 tag v3.0.1 携带 0.0.1 附件） */
const mkRel = (tag, ver, extra) => Object.assign({
  tag_name: tag, name: tag, prerelease: false, draft: false, body: '', published_at: '2026-12-28T10:00:00Z',
  html_url: 'https://github.com/' + REPO + '/releases/tag/' + tag,
  assets: ver ? [{ name: 'PVLOOK-Portable-' + ver + '.exe', size: assetBytes.length, digest: 'sha256:' + assetSha, browser_download_url: '__BASE__/assets/PVLOOK-Portable-' + ver + '.exe' }] : [],
}, extra || {});
const scenarios = {
  new: {
    list: [mkRel('v0.0.9', '0.0.9', { body: '测试更新说明\n- 新增在线更新\n- 修复若干问题' })],
  },
  badsha: {
    list: [mkRel('v0.0.10', '0.0.10', { body: '坏校验测试', assets: [{ name: 'PVLOOK-Portable-0.0.10.exe', size: assetBytes.length, digest: 'sha256:' + '0'.repeat(64), browser_download_url: '__BASE__/assets/PVLOOK-Portable-0.0.10.exe' }] })],
  },
  /* 桥接发布：tag v3.0.1 携带 0.0.1 附件 → 当前 0.0.1 判定 latest；列表里的旧 3.0.0 / 2.12.3 release 必须被忽略 */
  same: {
    list: [
      mkRel('v3.0.1', APP_VERSION, { body: 'same version' }),
      mkRel('v3.0.0', '3.0.0', { body: '旧方案 3.0.0', published_at: '2026-01-01T00:00:00Z' }),
      mkRel('v2.12.3', '2.12.3', { body: '旧方案 2.12.3', published_at: '2025-12-31T00:00:00Z' }),
    ],
  },
  /* 更旧的候选：v0.0.0 附件 → ahead */
  older: {
    list: [
      mkRel('v0.0.0', '0.0.0', { body: '旧版本', published_at: '2026-01-01T00:00:00Z' }),
      mkRel('v2.0.0', '2.0.0', { body: '旧方案 2.0.0', published_at: '2026-01-01T00:00:00Z' }),
    ],
  },
  /* 预发布/草稿忽略；旧方案 v9.9.8（major 9）忽略；稳定候选 v0.0.8 */
  prerelease: {
    latest404: true,
    list: [
      mkRel('v0.0.9-rc1', null, { prerelease: true, body: 'rc', published_at: '2026-12-27T00:00:00Z', html_url: '' }),
      mkRel('v0.0.10', '0.0.10', { draft: true, body: 'draft', published_at: '2026-12-27T00:00:00Z', html_url: '' }),
      mkRel('v9.9.8', '9.9.8', { body: '旧方案稳定版' }),
      mkRel('v0.0.8', '0.0.8', { body: '稳定版', published_at: '2026-12-26T00:00:00Z' }),
    ],
  },
  fail500: { error500: true },
};

function startMockServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const url = req.url || '/';
      const m = url.match(/^\/scenario\/([a-z0-9]+)(\/.*)?$/);
      if (!m) { res.writeHead(404); res.end('nf'); return; }
      const name = m[1];
      const rest = m[2] || '';
      const sc = scenarios[name];
      if (!sc) { res.writeHead(404); res.end('no scenario'); return; }
      const base = 'http://127.0.0.1:' + srv.address().port + '/scenario/' + name;
      const fill = (obj) => JSON.parse(JSON.stringify(obj).replace(/__BASE__/g, base));
      if (sc.error500) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end('{"message":"boom"}'); return; }
      if (rest.startsWith('/assets/')) {
        const fname = decodeURIComponent(rest.slice('/assets/'.length));
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(assetBytes.length) });
        let off = 0;
        const chunk = 64 * 1024;
        const timer = setInterval(() => {
          if (off >= assetBytes.length) { clearInterval(timer); res.end(); return; }
          try { res.write(assetBytes.subarray(off, off + chunk)); } catch (e) { clearInterval(timer); return; }
          off += chunk;
        }, 25);
        req.on('close', () => { clearInterval(timer); try { res.destroy(); } catch (e) {} });
        void fname;
        return;
      }
      if (rest.includes('/releases/latest')) {
        if (sc.latest404) { res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{"message":"Not Found"}'); return; }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(fill(sc.latest)));
        return;
      }
      if (rest.includes('/releases')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(fill(sc.list || [])));
        return;
      }
      res.writeHead(404); res.end('nf2');
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });
}

function runPhase(exe, opts) {
  const { scenario, phase, cfg, extraEnv } = opts;
  return new Promise((resolve) => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'pvupd-user-'));
    const outFile = path.join(userData, 'report.json');
    const env = Object.assign({}, process.env, runtimeEnv(userData), {
      POT_HIDE_WINDOW: '1',
      POT_USER_DATA: userData,
      POT_MEDIA_CACHE_DIR: path.join(userData, 'media-cache'),
      POT_UPDATE_OUT: outFile,
      POT_UPDATE_TEST_CONFIG: JSON.stringify(Object.assign({ phase: phase }, cfg || {})),
    }, extraEnv || {});
    if (scenario) env.POT_UPDATE_API_BASE = 'http://127.0.0.1:' + opts.port + '/scenario/' + scenario;
    else delete env.POT_UPDATE_API_BASE;
    const t0 = Date.now();
    const child = cp.spawn(exe, [], { env, stdio: 'ignore', windowsHide: true });
    let exited = false;
    let exitCode = null;
    child.on('exit', (c) => { exited = true; exitCode = c; });
    const deadline = Date.now() + (phase === 'real_download' ? 1020000 : 120000);
    let killAt = 0;
    const timer = setInterval(() => {
      let report = null;
      if (fs.existsSync(outFile)) {
        try { const txt = fs.readFileSync(outFile, 'utf8'); if (txt) report = JSON.parse(txt); } catch (e) { report = null; }
      }
      const finish = (r) => {
        clearInterval(timer);
        try { if (!exited) child.kill(); } catch (e) { /* ignore */ }
        setTimeout(() => { try { fs.rmSync(userData, { recursive: true, force: true }); } catch (e) { /* ignore */ } }, 300);
        resolve(Object.assign({ phase: phase, scenario: scenario || 'real', ms: Date.now() - t0, exitCode: exitCode }, r));
      };
      if (report && exited) { finish({ ok: report.ok === true, report: report }); return; }
      if (report && report.ok === false) {
        if (!killAt) killAt = Date.now() + 1500;
        if (exited || Date.now() > killAt) finish({ ok: false, report: report });
        return;
      }
      if (Date.now() > deadline) finish({ ok: false, error: 'timeout', report: report });
    }, 120);
  });
}

function shaOf(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(file);
    s.on('data', (d) => h.update(d));
    s.on('end', () => resolve(h.digest('hex')));
    s.on('error', reject);
  });
}

(async () => {
  const exe = findExe();
  console.log('exe: ' + exe);
  const results = [];

  if (!argv.includes('--only-real')) {
    const srv = await startMockServer();
    const port = srv.address().port;
    console.log('mock server: http://127.0.0.1:' + port);

    const push = async (promise) => { const r = await promise; results.push(r); console.log('phase ' + r.phase + ' -> ' + (r.ok ? 'PASS' : 'FAIL') + ' (' + r.ms + 'ms)'); return r; };
    await push(runPhase(exe, { port, scenario: 'new', phase: 'ui_flow' }));
    await push(runPhase(exe, { port, scenario: 'badsha', phase: 'bad_digest' }));
    await push(runPhase(exe, { port, scenario: 'same', phase: 'latest', cfg: { expectLatest: APP_VERSION, expectTag: 'v3.0.1' } }));
    await push(runPhase(exe, { port, scenario: 'older', phase: 'older', cfg: { expectLatest: '0.0.0' } }));
    await push(runPhase(exe, { port, scenario: 'prerelease', phase: 'prerelease' }));
    await push(runPhase(exe, { port, scenario: 'fail500', phase: 'net_fail' }));
    await push(runPhase(exe, { port, scenario: 'new', phase: 'startup_silent', cfg: { allowStartupCheck: true, startupDelayMs: 300 } }));

    /* 替换流程演练：临时目录里的假 exe（-NoStart，不启动新进程） */
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'pvupd-replace-'));
    const target = path.join(work, 'PVLOOK.exe');
    const newFile = path.join(work, 'new.exe');
    fs.writeFileSync(target, Buffer.concat([Buffer.from('OLD-EXE-CONTENT'), Buffer.alloc(4096, 3)]));
    fs.writeFileSync(newFile, Buffer.concat([Buffer.from('NEW-EXE-CONTENT'), Buffer.alloc(8192, 9)]));
    const newFile2 = path.join(work, 'new2.exe');
    fs.writeFileSync(newFile2, Buffer.concat([Buffer.from('NEW2-EXE-CONTENT'), Buffer.alloc(6144, 5)]));
    const newSha = await shaOf(newFile);
    await push(runPhase(exe, { phase: 'replace', cfg: { target: target, newFile: newFile } }));
    /* 应用退出后等待替换脚本完成 */
    let replaced = false;
    const tEnd = Date.now() + 20000;
    while (Date.now() < tEnd) {
      try {
        if (fs.existsSync(newFile)) { await new Promise((r) => setTimeout(r, 250)); continue; }
        const got = await shaOf(target);
        if (got === newSha) { replaced = true; break; }
      } catch (e) { /* retry */ }
      await new Promise((r) => setTimeout(r, 250));
    }
    const last = results[results.length - 1];
    last.replaceVerified = replaced;
    last.oldRemoved = !fs.existsSync(target + '.old');
    let logText = '';
    if (last.report && last.report.log && fs.existsSync(last.report.log)) logText = fs.readFileSync(last.report.log, 'utf8');
    last.logOk = logText.indexOf('OK') !== -1 || (last.report && last.report.mode === 'sync');
    last.ok = !!(last.ok && replaced && last.logOk);
    console.log('replace verify: replaced=' + replaced + ' oldRemoved=' + last.oldRemoved + ' mode=' + (last.report && last.report.mode) + ' logOk=' + last.logOk);

    await push(runPhase(exe, { phase: 'replace_fail', cfg: { newFile: newFile2, badTarget: 'Q:\\pvupd-no-such-dir\\PVLOOK.exe' } }));
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) { /* ignore */ }

    srv.close();
  }

  if (wantReal) {
    results.push(await runPhase(exe, { phase: 'real' }));
    results.push(await runPhase(exe, { phase: 'real_v224', extraEnv: { POT_UPDATE_CURRENT_VERSION: '2.2.4' } }));
    if (!argv.includes('--skip-download')) results.push(await runPhase(exe, { phase: 'real_download' }));
  }

  for (const r of results) {
    const rep = r.report || {};
    if (r.ok) {
      console.log('UPDATE ' + r.phase + ' PASS (' + r.ms + 'ms) checks=' + ((rep.checks || []).length) + (r.replaceVerified === undefined ? '' : ' replaced=' + r.replaceVerified));
    } else {
      console.log('UPDATE ' + r.phase + ' FAIL (' + r.ms + 'ms) exit=' + r.exitCode + ' ' + String(rep.error || r.error || '').split('\n').slice(0, 3).join(' | '));
    }
  }
  const ok = results.every((r) => r.ok);
  const report = {
    time: new Date().toISOString(),
    exe: exe,
    ok: ok,
    total: results.length,
    passed: results.filter((r) => r.ok).length,
    phases: results.map((r) => ({ phase: r.phase, scenario: r.scenario, ok: r.ok, ms: r.ms, exitCode: r.exitCode, checks: (r.report && r.report.checks) || [], detail: r.report || null, error: r.ok ? undefined : String((r.report && r.report.error) || r.error || '') })),
  };
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log('UPDATE_SUMMARY ' + JSON.stringify({ ok: ok, passed: report.passed, total: report.total }));
  console.log('OUT ' + outPath);
  process.exit(ok ? 0 : 1);
})();
