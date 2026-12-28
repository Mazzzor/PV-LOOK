/* PV LOOK —— 音量/静音跨重启持久化测试（仅当 app_init 返回 persist 配置时运行；窗口保持隐藏、自动退出）
 * 由 scripts/run-persist.js 驱动：同一 POT_USER_DATA 目录连续启动 4 个进程：
 *   1) 默认 100% → 打开视频 → 设为 37% → 不等待防抖立刻退出（走与点击关闭按钮相同的 api.quit 路径）
 *   2) 断言恢复 37%（状态/滑条/图标/播放器元素），播放视频中按 M 静音 → 立即退出
 *   3) 断言静音恢复（状态/图标/播放器元素），取消静音仍在 37%；设为 0% → 立即退出
 *   4) 断言 0% 恢复（未静音、滑条 0、图标静音样式、播放器元素 volume=0）→ 恢复 100% 后退出
 */
(function () {
  'use strict';

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitUntil(fn, timeout, label) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeout || 8000)) {
      let v = false;
      try { v = await fn(); } catch (e) { v = false; }
      if (v) return true;
      await sleep(30);
    }
    throw new Error('timeout waiting for ' + (label || 'condition'));
  }

  async function run() {
    const cfg = window.__potEnv.persist;
    if (!cfg) return;
    const phase = cfg.phase;
    const pot = () => window.__pot;
    const api = window.potApi;
    const snap = () => window.__pot.snapshot();
    const checks = [];
    const check = (name, cond, detail) => {
      if (!cond) throw new Error(name + ' :: ' + JSON.stringify(detail === undefined ? null : detail));
      checks.push(name);
    };
    const pick = (s) => ({ vol: s.videoVolume, elVol: s.videoElVolume, elMuted: s.videoElMuted, muted: s.videoMuted, slider: s.volumeSliderValue, iconMuted: s.muteButtonMuted });
    const openVideo = async () => {
      await pot().openFolder(cfg.mediaDir);
      await pot().waitImage();
      pot().loadImage(1);
      const v = await pot().waitVideo(15000);
      check('video_ready', !!(v && v.ok), v);
      return v;
    };

    try {
      await waitUntil(() => window.__potReady, 20000, 'renderer ready');
      await sleep(160);

      if (phase === 1) {
        let s = await snap();
        check('default_100_unmuted', s.videoVolume === 100 && s.videoElVolume === 100 && s.volumeSliderValue === '100' && s.videoMuted === false && s.videoElMuted === false && s.muteButtonMuted === false, pick(s));
        await openVideo();
        pot().videoVolume(37);
        s = await snap();
        check('set_37_applied', s.videoVolume === 37 && s.videoElVolume === 37 && s.volumeSliderValue === '37' && s.videoMuted === false, pick(s));
        /* 改完立刻关闭：与下一次调用同一 tick 发出，不等待 200ms 防抖 */
        api.persistWrite({ ok: true, phase: 1, checks: checks });
        api.quit();
        return;
      }

      if (phase === 2) {
        let s = await snap();
        check('restored_37_state', s.videoVolume === 37 && s.videoElVolume === 37 && s.volumeSliderValue === '37' && s.videoMuted === false && s.videoElMuted === false && s.muteButtonMuted === false, pick(s));
        await openVideo();
        s = await snap();
        check('restored_37_in_playback', s.videoActive === true && s.videoVolume === 37 && s.videoElVolume === 37 && s.videoMuted === false && s.videoElMuted === false, pick(s));
        pot().toggleMute();
        s = await snap();
        check('mute_applied', s.videoMuted === true && s.videoElMuted === true && s.muteButtonMuted === true && s.videoVolume === 37, pick(s));
        api.persistWrite({ ok: true, phase: 2, checks: checks });
        api.quit();
        return;
      }

      if (phase === 3) {
        let s = await snap();
        check('restored_muted_state', s.videoMuted === true && s.videoElMuted === true && s.muteButtonMuted === true && s.videoVolume === 37 && s.videoElVolume === 37 && s.volumeSliderValue === '37', pick(s));
        await openVideo();
        s = await snap();
        check('restored_muted_in_playback', s.videoActive === true && s.videoMuted === true && s.videoElMuted === true && s.videoElVolume === 37 && s.videoVolume === 37, pick(s));
        pot().toggleMute();
        s = await snap();
        check('unmute_keeps_37', s.videoMuted === false && s.videoElMuted === false && s.muteButtonMuted === false && s.videoVolume === 37 && s.videoElVolume === 37, pick(s));
        pot().videoVolume(0);
        s = await snap();
        check('set_0_applied', s.videoVolume === 0 && s.videoElVolume === 0 && s.volumeSliderValue === '0' && s.videoMuted === false, pick(s));
        api.persistWrite({ ok: true, phase: 3, checks: checks });
        api.quit();
        return;
      }

      if (phase === 4) {
        let s = await snap();
        check('restored_zero_state', s.videoVolume === 0 && s.videoElVolume === 0 && s.volumeSliderValue === '0' && s.videoMuted === false && s.videoElMuted === false && s.muteButtonMuted === true, pick(s));
        await openVideo();
        s = await snap();
        check('restored_zero_in_playback', s.videoActive === true && s.videoVolume === 0 && s.videoElVolume === 0 && s.videoMuted === false && s.videoElMuted === false, pick(s));
        pot().videoVolume(100);
        s = await snap();
        check('reset_to_100', s.videoVolume === 100 && s.videoElVolume === 100 && s.volumeSliderValue === '100', pick(s));
        api.persistWrite({ ok: true, phase: 4, checks: checks });
        api.quit();
        return;
      }

      throw new Error('unknown phase ' + phase);
    } catch (err) {
      try { api.persistFail({ ok: false, phase: phase, checks: checks, error: String((err && err.stack) || err) }); } catch (e) { /* ignore */ }
    }
  }

  const boot = setInterval(() => {
    if (window.__potReady && window.__potEnv && window.__potEnv.persist) {
      clearInterval(boot);
      run();
    }
  }, 50);
})();
