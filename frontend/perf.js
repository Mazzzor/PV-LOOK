/* PV LOOK —— Tauri 版性能基准（仅在 app_init 返回 perf 配置时运行；窗口隐藏） */
(function () {
  'use strict';

  function run() {
    const cfg = window.__potEnv.perf;
    const api = window.potApi;
    const pot = () => window.__pot;
    const snap = () => window.__pot.snapshot();
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
    const waitImage = (t) => Promise.race([
      pot().waitImage(),
      sleep(t || 20000).then(() => { throw new Error('waitImage timeout'); }),
    ]);
    const metrics = {};
    const checks = [];
    const check = (name, pass, detail) => checks.push({ name: name, pass: !!pass, detail: detail == null ? null : detail });
    const consoleErrors = [];
    const origErr = console.error;
    console.error = function () { consoleErrors.push(Array.prototype.slice.call(arguments).map(String).join(' ')); origErr.apply(console, arguments); };

    async function main() {
      metrics.startup = { toReadyMs: (window.__potEnv.initElapsedMs || 0) || Math.round(performance.now()) };
      /* 性能基准在目录树标签下测量虚拟滚动/长列表定位（默认标签为默认专辑） */
      if (pot().setSideTab) { pot().setSideTab('tree'); await sleep(120); }

      /* 打开 1200 张目录（3 次中位数） */
      const manyRuns = [];
      for (let i = 0; i < 3; i++) {
        const t0 = Date.now();
        await pot().openFolder(cfg.manyDir);
        await waitImage();
        manyRuns.push(Date.now() - t0);
        await sleep(120);
      }
      /* v2.10.0：外部打开不自动加根；显式用目录树测试钩子加根，保证播放列表虚拟滚动在目录树标签下测量 */
      await pot().treeAdd(cfg.manyDir);
      await sleep(120);
      let s = await snap();
      metrics.open_many = {
        openMs: med(manyRuns), openMsRuns: manyRuns, count: s.count,
        playlistRenderedRows: s.playlistCount, domNodes: document.getElementsByTagName('*').length,
      };
      check('playlist_virtualized', s.playlistCount < s.count / 2 && s.count === 1200, { rows: s.playlistCount, count: s.count });

      /* IPC 目录读取（5 次） */
      const ipc = [];
      for (let i = 0; i < 5; i++) { const t0 = performance.now(); await api.listImages(cfg.manyDir); ipc.push(+(performance.now() - t0).toFixed(2)); }
      const children = [];
      for (let i = 0; i < 3; i++) { const t0 = performance.now(); await api.listChildren(cfg.manyDir); children.push(+(performance.now() - t0).toFixed(2)); }
      metrics.ipc = { listImagesMs: ipc, listImagesMedian: med(ipc), listChildrenMs: children, listChildrenMedian: med(children) };

      /* 顺序切换 */
      async function switchSeq(n) {
        pot().loadImage(0); await waitImage();
        let sum = 0, worst = 0;
        for (let k = 0; k < n; k++) {
          const t = performance.now();
          pot().cmd('next');
          await waitImage();
          const d = performance.now() - t;
          sum += d; if (d > worst) worst = d;
        }
        return { avgMs: +(sum / n).toFixed(2), worstMs: +worst.toFixed(1) };
      }
      const cold = [await switchSeq(60), await switchSeq(60), await switchSeq(60)];
      metrics.switch_seq_cold = { avgMs: med(cold.map((x) => x.avgMs)), runs: cold.map((x) => x.avgMs) };

      /* 随机切换 */
      async function rand(n) {
        let seed = 42;
        const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        const N = (await snap()).count;
        let sum = 0, worst = 0;
        for (let k = 0; k < n; k++) {
          const t = performance.now();
          pot().loadImage(Math.floor(rnd() * N));
          await waitImage();
          const d = performance.now() - t;
          sum += d; if (d > worst) worst = d;
        }
        return { avgMs: +(sum / n).toFixed(2), worstMs: +worst.toFixed(1) };
      }
      const rr = [await rand(40), await rand(40), await rand(40)];
      metrics.switch_random = { avgMs: med(rr.map((x) => x.avgMs)), worstMs: Math.max.apply(null, rr.map((x) => x.worstMs)) };

      /* 大图 */
      await pot().openFolder(cfg.hugeDir);
      await waitImage();
      const hugeIdx = (await snap()).items.indexOf('huge-8000x6000.png');
      async function measureHuge() {
        pot().loadImage(0); await waitImage();
        const t0 = performance.now();
        pot().loadImage(hugeIdx);
        let first = null;
        if (pot().waitContent) { await pot().waitContent(); first = performance.now() - t0; }
        const img = await waitImage();
        const full = performance.now() - t0;
        return { firstMs: +((first == null ? full : first)).toFixed(1), fullMs: +full.toFixed(1), ok: !!img.ok, w: img.width };
      }
      const coldH = await measureHuge();
      const warmH = await measureHuge();
      metrics.large_image = {
        coldFirstContentMs: coldH.firstMs, coldFullMs: coldH.fullMs,
        warmFirstContentMs: warmH.firstMs, warmFullMs: warmH.fullMs,
        ok: coldH.ok && warmH.ok, dims: coldH.w + 'x6000',
      };

      /* 缩放操作 */
      pot().cmd('actual');
      const zt = performance.now();
      for (let i = 0; i < 20; i++) { pot().cmd('zoomIn'); pot().cmd('zoomOut'); }
      metrics.zoom_pan = { zoom40OpsMs: +(performance.now() - zt).toFixed(2) };
      pot().cmd('fit');

      /* 网格 */
      await pot().openFolder(cfg.manyDir);
      await waitImage();
      const grid = document.getElementById('grid-list');
      const gt = performance.now();
      pot().cmd('toggleGrid');
      const renderMs = performance.now() - gt;
      const cells = grid.querySelectorAll('.grid-cell').length;
      async function waitThumbs(min, timeout) {
        const t0 = Date.now();
        while (Date.now() - t0 < timeout) {
          const imgs = grid.querySelectorAll('img');
          let done = 0;
          imgs.forEach((im) => { if (im.complete && im.naturalWidth > 0) done++; });
          if (done >= Math.min(min, imgs.length) && imgs.length > 0) return +(performance.now() - gt).toFixed(1);
          await sleep(40);
        }
        return null;
      }
      const thumbsMs = await waitThumbs(12, 6000);
      const stops = [];
      for (const frac of [0.25, 0.5, 0.75, 1]) {
        const t1 = performance.now();
        grid.scrollTop = Math.floor((grid.scrollHeight - grid.clientHeight) * frac);
        grid.dispatchEvent(new Event('scroll'));
        await sleep(90);
        stops.push(+(performance.now() - t1).toFixed(1));
      }
      pot().cmd('toggleGrid');
      await sleep(150);
      metrics.grid_many = { renderMs: +renderMs.toFixed(1), firstThumbsMs: thumbsMs, cellsInitial: cells, scrollStopsMs: stops, domNodes: document.getElementsByTagName('*').length };
      check('grid_virtualized', cells < 400, { cells: cells });

      /* 长列表滚动定位 */
      const wrap = document.getElementById('playlist-wrap');
      wrap.scrollTop = (1 + 89) * 28 - 220;
      wrap.dispatchEvent(new Event('scroll'));
      await sleep(220);
      const beforeScroll = wrap.scrollTop;
      const row = document.querySelector('#playlist .pl-item[data-index="89"]');
      if (row) row.click();
      await waitImage();
      await sleep(260);
      const cur = wrap.querySelector('.pl-item.current');
      const rect = wrap.getBoundingClientRect();
      const cr = cur ? cur.getBoundingClientRect() : null;
      const afterScroll = Math.round(wrap.scrollTop);
      const visible = !!(cr && cr.top >= rect.top - 1 && cr.bottom <= rect.bottom + 1);
      metrics.long_list_scroll = { beforeScrollTop: Math.round(beforeScroll), afterScrollTop: afterScroll, currentVisible: visible };
      check('long_list_scroll_anchor', visible && afterScroll >= beforeScroll - 60, { before: Math.round(beforeScroll), after: afterScroll, visible: visible });

      /* 视频能力（v3.0.0：全部走原生 mpv 内核，无转码/无媒体缓存） */
      if (cfg.hasVideos) {
        try {
          const vt = {};
          await pot().openFolder(cfg.mediaDir);
          await waitImage();
          let t0 = Date.now();
          pot().loadImage(1);
          let vv = await pot().waitVideo(15000);
          vt.mp4Ms = Date.now() - t0;
          vt.mp4Ok = !!(vv && vv.ok && vv.mode === 'native');
          let sx = await snap();
          vt.mp4Hwdec = sx.videoHwdec; vt.mp4Engine = sx.videoEngine;
          t0 = Date.now();
          pot().loadImage(3);
          vv = await pot().waitVideo(15000);
          vt.mkvMs = Date.now() - t0;
          vt.mkvOk = !!(vv && vv.ok && vv.mode === 'native');
          t0 = Date.now();
          pot().loadImage(7);
          vv = await pot().waitVideo(15000);
          vt.hevcMs = Date.now() - t0;
          vt.hevcOk = !!(vv && vv.ok && vv.mode === 'native');
          pot().loadImage(0);
          await waitImage();
          t0 = Date.now();
          pot().loadImage(7);
          vv = await pot().waitVideo(15000);
          vt.reopenMs = Date.now() - t0;
          vt.reopenOk = !!(vv && vv.ok);
          sx = await snap();
          vt.hwdec = sx.videoHwdec;
          vt.engine = sx.videoEngine;
          metrics.video = vt;
          const needHw = (vt.hwdec || '').indexOf('d3d11') !== -1;
          check('video_playable', vt.mp4Ok && vt.mkvOk && vt.hevcOk && vt.reopenOk && vt.engine === 'mpv' && needHw, vt);
        } catch (e) {
          check('video_playable', false, { error: String(e && e.message || e) });
        }
        await pot().openFolder(cfg.manyDir);
        await waitImage();
      }

      /* 音频能力（同样懒加载：直连格式零解码器；wma/aac/alac 等走内置 ffmpeg 转码缓存） */
      if (cfg.hasAudio) {
        try {
          const at = {};
          await pot().openFolder(cfg.audioDir);
          await waitImage();
          let t0 = Date.now();
          pot().loadImage(1);
          let av = await pot().waitVideo(15000);
          at.mp3DirectMs = Date.now() - t0;
          at.mp3Ok = !!(av && av.ok && av.mode === 'direct');
          t0 = Date.now();
          pot().loadImage(8);
          av = await pot().waitVideo(30000);
          at.wmaTranscodeMs = Date.now() - t0;
          at.wmaOk = !!(av && av.ok && av.mode === 'audio');
          pot().loadImage(0);
          await waitImage();
          t0 = Date.now();
          pot().loadImage(8);
          av = await pot().waitVideo(15000);
          at.wmaCachedMs = Date.now() - t0;
          at.wmaCachedOk = !!(av && av.ok);
          metrics.audio = at;
          check('audio_playable', at.mp3Ok && at.wmaOk && at.wmaCachedOk, at);
        } catch (e) {
          check('audio_playable', false, { error: String(e && e.message || e) });
        }
        await pot().openFolder(cfg.manyDir);
        await waitImage();
      }

      /* v3.0.0 mpv 基准：88 秒 720p HEVC 首帧/seek/无缓存 + 4K HEVC Main10 硬解首帧/CPU */
      if (cfg.hasBench) {
        try {
          const bt = {};
          if (api.clearMediaCache) await api.clearMediaCache();
          await pot().openFolder(cfg.benchDir);
          await waitImage();
          const t0 = Date.now();
          pot().loadImage(1);
          let bv = await pot().waitVideo(15000);
          bt.firstFrameMs = Date.now() - t0;
          const bs = await snap();
          bt.engine = bs.videoEngine; bt.hwdec = bs.videoHwdec; bt.firstOk = !!(bv && bv.ok && bv.mode === 'native' && bs.videoEngine === 'mpv');
          bt.streamingAtReady = !!(bs.videoStreaming || bs.videoConverting);
          bt.doneOk = bs.videoStreaming === false && bs.videoConverting === false;
          bt.transcodeDoneMs = Date.now() - t0;
          if (!bs.videoPaused) pot().togglePlay();
          await sleep(80);
          pot().loadImage(0); await waitImage();
          const t1 = Date.now();
          pot().loadImage(1);
          bv = await pot().waitVideo(15000);
          bt.reopenMs = Date.now() - t1;
          bt.reopenOk = !!(bv && bv.ok && bv.mode === 'native');
          const bs2 = await snap();
          if (!bs2.videoPaused) pot().togglePlay();
          await sleep(80);
          /* 4K HEVC Main10 样片 */
          if (cfg.hasMpv4k) {
            const k0 = Date.now();
            await pot().openFolder(cfg.mpv4kDir);
            await waitImage();
            pot().loadImage(0);
            const kv = await pot().waitVideo(15000);
            bt.mp4kFirstFrameMs = Date.now() - k0;
            let ks = null;
            for (let i = 0; i < 160; i++) {
              ks = await snap();
              if (ks.videoEngine === 'mpv' && ks.videoWidth === 3840 && ks.videoHeight === 2160 && ks.videoHwdec && ks.videoHwdec.indexOf('d3d11') !== -1) break;
              await sleep(50);
            }
            bt.mp4k = { firstFrameMs: bt.mp4kFirstFrameMs, ok: !!(kv && kv.ok), engine: ks.videoEngine, hwdec: ks.videoHwdec, w: ks.videoWidth, h: ks.videoHeight };
            const kst = await api.mpvGetState();
            bt.mp4kCpuSec = kst && kst.cpuSec != null ? kst.cpuSec : null;
            bt.mp4kWsMB = kst && kst.workingSetMB != null ? kst.workingSetMB : null;
            if (!ks.videoPaused) pot().togglePlay();
            await sleep(100);
            bt.cacheFiles = api.clearMediaCache ? await api.clearMediaCache() : 0;
            await pot().openFolder(cfg.manyDir); await waitImage();
          }
          metrics.mpv_bench = bt;
          check('hevc_stream_fast_start', bt.firstOk && bt.firstFrameMs <= 1500 && bt.doneOk && bt.reopenOk && bt.reopenMs <= 1500 && !bt.streamingAtReady && (bt.mp4k ? (bt.mp4k.ok && bt.mp4k.firstFrameMs <= 1500 && bt.cacheFiles === 0) : true), bt);
        } catch (e) {
          check('hevc_stream_fast_start', false, { error: String(e && e.message || e) });
        }
        await pot().openFolder(cfg.manyDir);
        await waitImage();
      }

      /* 内存压力 */
      const memBefore = await api.memory();
      const rounds = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        await pot().openFolder(cfg.manyDir); await waitImage();
        await pot().openFolder(cfg.hugeDir); await waitImage();
        await pot().openFolder(cfg.manyDir); await waitImage();
        let sw = 0;
        for (let k = 0; k < 80; k++) {
          const t = performance.now();
          pot().loadImage((k * 37 + i * 11) % 1200);
          await waitImage();
          sw += performance.now() - t;
        }
        const m = await api.memory();
        rounds.push({ round: i + 1, switchesMs: Math.round(sw), totalMs: Math.round(performance.now() - t0), workingSetMB: m && m.workingSetMB });
      }
      const memAfter = await api.memory();
      metrics.memory_stress = {
        rounds: rounds, memBefore: memBefore, memAfter: memAfter,
        workingSetGrowthRound1to3MB: (rounds[2] && rounds[0] && rounds[2].workingSetMB != null && rounds[0].workingSetMB != null) ? +(rounds[2].workingSetMB - rounds[0].workingSetMB).toFixed(1) : null,
      };
      const growth = metrics.memory_stress.workingSetGrowthRound1to3MB;
      check('memory_growth_bounded', growth == null || growth < 160, { growthMB: growth });

      /* 缓存上限 */
      const st = pot().stats ? pot().stats() : null;
      if (st) {
        metrics.stats = st;
        check('blob_cache_bounded', st.blobCacheBytes <= st.blobCacheLimitBytes, { bytes: st.blobCacheBytes, limit: st.blobCacheLimitBytes });
        check('thumb_cache_bounded', st.thumbCacheBytes <= st.thumbCacheLimitBytes, { bytes: st.thumbCacheBytes, limit: st.thumbCacheLimitBytes });
      }

      /* 稳定性 */
      const p1 = pot().openFolder(cfg.manyDir);
      const p2 = pot().openFolder(cfg.hugeDir);
      await Promise.all([p1, p2]);
      await sleep(250);
      const raceFolder = (await snap()).folder;
      check('rapid_open_latest_wins', raceFolder.toLowerCase() === cfg.hugeDir.toLowerCase(), { folder: raceFolder });
      const missing = await pot().openFolder(cfg.tmpDir + '\\no-such-dir-xyz');
      const s2 = await snap();
      check('missing_folder_friendly', missing === false && /无法|不存在|没有权限/.test(s2.toast), { toast: s2.toast });
      const lp = await pot().openFolder(cfg.longPathDir);
      const lpImg = await waitImage();
      const s3 = await snap();
      check('long_path_ok', lp === true && lpImg.ok && s3.naturalW === 640, { ok: lpImg.ok, w: s3.naturalW });
      await pot().openFolder(cfg.sampleDir);
      await waitImage();

      const summary = {
        startupMs: metrics.startup.toReadyMs,
        openManyMs: metrics.open_many.openMs,
        listIpcMedianMs: metrics.ipc.listImagesMedian,
        listChildrenMedianMs: metrics.ipc.listChildrenMedian,
        switchColdAvgMs: metrics.switch_seq_cold.avgMs,
        switchRandomAvgMs: metrics.switch_random.avgMs,
        hugeFirstContentMs: metrics.large_image.coldFirstContentMs,
        hugeWarmMs: metrics.large_image.warmFirstContentMs,
        gridRenderMs: metrics.grid_many.renderMs,
        gridFirstThumbsMs: metrics.grid_many.firstThumbsMs,
        workingSetMB: memAfter && memAfter.workingSetMB,
        privateMB: memAfter && memAfter.privateMB,
        longScroll: metrics.long_list_scroll,
        checksPassed: checks.filter((c) => c.pass).length,
        checksTotal: checks.length,
        consoleErrors: consoleErrors.length,
      };
      const report = {
        time: new Date().toISOString(),
        backend: 'tauri',
        meta: Object.assign({ label: cfg.label || 'after' }, (window.__potEnv && { initElapsedMs: window.__potEnv.initElapsedMs }) || {}),
        metrics: metrics,
        checks: checks,
        summary: summary,
        consoleErrors: consoleErrors,
        ok: checks.every((c) => c.pass) && consoleErrors.length === 0,
      };
      console.error = origErr;
      await api.perfDone(report);
    }

    const iv = setInterval(() => {
      if (window.__potReady) {
        clearInterval(iv);
        main().catch(async (err) => {
          await api.perfDone({ ok: false, error: String((err && err.stack) || err), metrics: {}, checks: [], summary: {} });
        });
      }
    }, 40);
  }

  const boot = setInterval(() => {
    if (window.__potEnv && window.__potEnv.perf) {
      clearInterval(boot);
      run();
    }
  }, 50);
})();
