/* PV LOOK —— 在线更新自测（仅当 app_init 返回 updateTest 配置时运行；窗口隐藏、自动退出）
 * 由 scripts/run-update-test.js 驱动，配合本地 mock GitHub API 或真实 GitHub API。 */
(function () {
  'use strict';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitUntil(fn, timeout, label) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeout || 8000)) {
      let v = false;
      try { v = await fn(); } catch (e) { v = false; }
      if (v) return true;
      await sleep(40);
    }
    throw new Error('timeout waiting for ' + (label || 'condition'));
  }

  async function run() {
    const cfg = window.__potEnv.updateTest;
    if (!cfg) return;
    const pot = () => window.__pot;
    const api = window.potApi;
    const st = () => window.__pot.updateState();
    const checks = [];
    const check = (name, cond, detail) => {
      if (!cond) throw new Error(name + ' :: ' + JSON.stringify(detail === undefined ? null : detail));
      checks.push(name);
    };
    const click = (id) => {
      const el = document.getElementById(id);
      if (!el) throw new Error('button not found: ' + id);
      el.click();
      return true;
    };
    const openCheck = async () => {
      pot().cmd('checkUpdate');
      await waitUntil(() => { const s = st(); return s.modalOpen === true; }, 20000, 'update modal open');
      return st();
    };
    const phase = cfg.phase;

    try {
      await waitUntil(() => window.__potReady, 20000, 'renderer ready');
      await sleep(120);

      if (phase === 'ui_flow') {
        let s = await openCheck();
        check('status_update', s.status === 'update', s);
        check('title_new_version', s.modalTitle.indexOf('发现新版本') === 0 && s.modalText.indexOf('v0.0.9') !== -1, { title: s.modalTitle });
        check('notes_shown', s.modalText.indexOf('测试更新说明') !== -1, s.modalText.slice(0, 200));
        check('asset_info', s.modalText.indexOf('PVLOOK-Portable-0.0.9.exe') !== -1 && s.modalText.indexOf('SHA256') !== -1, s.modalText.slice(0, 260));
        check('buttons_offer', s.buttons.some((b) => b.id === 'upd-download') && s.buttons.some((b) => b.id === 'upd-release') && s.buttons.some((b) => b.id === 'upd-later'), s.buttons);
        /* 下载 → 取消 */
        click('upd-download');
        await waitUntil(() => { const d = st().download; return d.state === 'running' && d.bytes > 0; }, 20000, 'download started');
        const mid = st().download;
        check('progress_mid', mid.bytes > 0 && mid.total > 0 && mid.bytes < mid.total, mid);
        click('upd-cancel');
        await waitUntil(() => { const x = st(); return x.download.state === 'cancelled' || x.modalPhase === 'offer'; }, 15000, 'download cancelled');
        const c = st();
        check('cancelled_state', c.download.state === 'cancelled' && c.download.jobId === 0 && c.modalPhase === 'offer', c.download);
        /* 重新下载 → 完成校验 */
        click('upd-download');
        await waitUntil(() => st().modalPhase === 'downloaded', 60000, 'download done');
        const d2 = st();
        check('downloaded_ok', d2.download.state === 'done' && d2.download.bytes === d2.download.total && !!d2.download.file, d2.download);
        check('apply_prompt', d2.modalText.indexOf('下载完成并通过校验') !== -1 && d2.buttons.some((b) => b.id === 'upd-apply'), d2.modalText.slice(0, 200));
        /* 不真的替换：稍后关闭 */
        click('upd-later');
        await waitUntil(() => st().modalOpen === false, 5000, 'modal closed');
        await api.updateTestWrite({ ok: true, phase: phase, checks: checks, bytes: d2.download.bytes, total: d2.download.total, file: d2.download.file, sha256: d2.download.sha256 || '' });
        await api.quit();
        return;
      }

      if (phase === 'bad_digest') {
        const s = await openCheck();
        check('status_update', s.status === 'update', s);
        click('upd-download');
        await waitUntil(() => { const x = st(); return x.modalPhase === 'dl-error'; }, 60000, 'digest error');
        const e = st();
        check('verify_failed', e.download.state === 'error' && e.download.error.indexOf('校验') !== -1 && !e.download.file, e.download);
        check('retry_buttons', e.buttons.some((b) => b.id === 'upd-retry-dl') && e.buttons.some((b) => b.id === 'upd-close'), e.buttons);
        click('upd-close');
        await waitUntil(() => st().modalOpen === false, 5000, 'closed');
        await api.updateTestWrite({ ok: true, phase: phase, checks: checks, error: e.download.error });
        await api.quit();
        return;
      }

      if (phase === 'latest' || phase === 'older') {
        const s = await openCheck();
        check('phase_latest', s.modalPhase === 'latest', s);
        check('text_is_latest', s.modalText.indexOf('已是最新版本') !== -1, s.modalText.slice(0, 200));
        check('status_flag', s.status === (phase === 'older' ? 'ahead' : 'latest'), s.status);
        if (cfg.expectLatest) check('latest_value', s.latest === cfg.expectLatest, { latest: s.latest, expect: cfg.expectLatest });
        if (cfg.expectTag) check('release_tag', !!s.release && s.release.tag === cfg.expectTag, s.release);
        click('upd-close');
        await waitUntil(() => st().modalOpen === false, 5000, 'closed');
        await api.updateTestWrite({ ok: true, phase: phase, checks: checks, status: s.status, latest: s.latest, release: s.release });
        await api.quit();
        return;
      }

      if (phase === 'prerelease') {
        const s = await openCheck();
        check('picks_stable', s.status === 'update' && s.latest === '0.0.8', { status: s.status, latest: s.latest });
        check('asset_selected', !!s.asset && s.asset.name === 'PVLOOK-Portable-0.0.8.exe', s.asset);
        click('upd-later');
        await waitUntil(() => st().modalOpen === false, 5000, 'closed');
        await api.updateTestWrite({ ok: true, phase: phase, checks: checks, latest: s.latest, asset: s.asset });
        await api.quit();
        return;
      }

      if (phase === 'net_fail') {
        const s = await openCheck();
        check('error_modal', s.modalPhase === 'error' && s.modalText.indexOf('无法连接') !== -1, s.modalText.slice(0, 200));
        check('retry_button', s.buttons.some((b) => b.id === 'upd-retry'), s.buttons);
        click('upd-close');
        await waitUntil(() => st().modalOpen === false, 5000, 'closed');
        await api.updateTestWrite({ ok: true, phase: phase, checks: checks, error: s.error });
        await api.quit();
        return;
      }

      if (phase === 'startup_silent') {
        /* 不手动触发：等待启动后的后台静默检查 + 后台自动下载更新包完成 */
        await waitUntil(() => {
          const x = st();
          return x.status === 'update' && x.download.state === 'done' && !!x.download.file;
        }, 30000, 'background check + silent download done');
        const s = st();
        check('toast_shown', s.toastVisible === true && s.toastText.indexOf('v0.0.9') !== -1 && s.latest === '0.0.9', s.toastText);
        check('toast_restart_hint', s.toastText.indexOf('已下载') !== -1 && s.toastText.indexOf('重启') !== -1, s.toastText);
        check('download_done', s.download.state === 'done' && s.download.bytes === s.download.total && s.download.bytes > 0, s.download);
        check('menu_badge', s.menuBadge === true, s);
        check('no_modal', s.modalOpen === false, s);
        /* 点击已下载 toast → 直接打开 downloaded 阶段弹窗（立即重启更新 / 稍后 / 前往 Release 页） */
        const toastEl = document.getElementById('update-toast');
        check('toast_clickable', !!toastEl, null);
        toastEl.click();
        await waitUntil(() => { const x = st(); return x.modalOpen === true && x.modalPhase === 'downloaded'; }, 5000, 'downloaded modal from toast');
        const m = st();
        check('modal_apply_buttons', m.buttons.some((b) => b.id === 'upd-apply') && m.buttons.some((b) => b.id === 'upd-later') && m.buttons.some((b) => b.id === 'upd-release'), m.buttons);
        check('modal_downloaded_text', m.modalText.indexOf('下载完成并通过校验') !== -1, m.modalText.slice(0, 200));
        click('upd-later');
        await waitUntil(() => st().modalOpen === false, 5000, 'modal closed');
        await api.updateTestWrite({ ok: true, phase: phase, checks: checks, latest: s.latest, toastText: s.toastText, bytes: s.download.bytes });
        await api.quit();
        return;
      }

      if (phase === 'replace') {
        const r = await api.updateApply(cfg.newFile, cfg.target);
        check('apply_ok', r && r.ok === true && r.noStart === true, r);
        check('apply_sync', r.mode === 'sync' || r.mode === 'script', r);
        await api.updateTestWrite({ ok: true, phase: phase, checks: checks, mode: r.mode, log: r.log || '', script: r.script || '', target: r.target, newFile: cfg.newFile, bytes: r.bytes || 0 });
        await api.quit();
        return;
      }

      if (phase === 'replace_fail') {
        const r = await api.updateApply(cfg.newFile, cfg.badTarget);
        check('apply_denied', r && r.ok === false && (r.code === 'EACCES' || String(r.error || '').indexOf('无法写入') !== -1), r);
        await api.updateTestWrite({ ok: true, phase: phase, checks: checks, code: r.code, error: r.error, dir: r.dir || '' });
        await api.quit();
        return;
      }

      if (phase === 'real_download') {
        /* 真实 GitHub：下载当前最新正式版附件并校验 SHA256（不执行替换） */
        const r = await api.updateCheck('auto');
        check('real_check_ok', r && r.ok === true, r);
        check('real_asset_present', !!r.asset && /PVLOOK-Portable-.*\.exe$/.test(r.asset.name) && r.asset.size > 1000000, r.asset);
        const d = await api.updateDownload(r.asset.url, r.asset.digest || '', r.asset.size || 0, r.asset.name, 'auto');
        check('real_dl_started', d && d.ok === true, d);
        const jobId = d.jobId;
        let last = null;
        const t0 = Date.now();
        while (Date.now() - t0 < 900000) {
          await sleep(500);
          last = await api.updateDownloadStatus(jobId);
          if (last && (last.state === 'done' || last.state === 'error' || last.state === 'cancelled')) break;
        }
        check('real_dl_done', last && last.state === 'done', last);
        const want = String(r.asset.digest || '').replace(/^sha256:/, '').toLowerCase();
        check('real_dl_sha', !want || (last.sha256 || '').toLowerCase() === want, { want: want.slice(0, 16), got: (last.sha256 || '').slice(0, 16) });
        check('real_dl_size', last.bytes === r.asset.size, { bytes: last.bytes, expect: r.asset.size });
        await api.updateTestWrite({ ok: true, phase: phase, checks: checks, file: last.file, bytes: last.bytes, sha256: last.sha256, route: last.route, asset: r.asset, latest: r.latest, status: r.status });
        await api.quit();
        return;
      }

      if (phase === 'real' || phase === 'real_v224') {
        const r = await api.updateCheck('auto');
        check('real_ok', r && r.ok === true, r);
        if (phase === 'real') {
          check('real_latest', r.status === 'latest' || r.status === 'ahead', { status: r.status, latest: r.latest });
        } else {
          check('real_detects_new', r.status === 'update' && r.latest === '2.3.0', { status: r.status, latest: r.latest });
          check('real_asset', !!r.asset && r.asset.name === 'PVLOOK-Portable-2.3.0.exe' && r.asset.size > 1000000, r.asset);
        }
        await api.updateTestWrite({ ok: true, phase: phase, checks: checks, status: r.status, latest: r.latest, current: r.current, route: r.route, asset: r.asset });
        await api.quit();
        return;
      }

      throw new Error('unknown phase ' + phase);
    } catch (err) {
      try { await api.updateTestFail({ ok: false, phase: phase, checks: checks, error: String((err && err.stack) || err) }); } catch (e) { /* ignore */ }
    }
  }

  const boot = setInterval(() => {
    if (window.__potReady && window.__potEnv && window.__potEnv.updateTest) {
      clearInterval(boot);
      run();
    }
  }, 50);
})();
