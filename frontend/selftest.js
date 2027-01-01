/* PV LOOK —— Tauri 版端到端自测（仅在 app_init 返回 selftest 配置时运行；窗口保持隐藏） */
(function () {
  'use strict';

  async function waitUntil(fn, timeout, label) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeout || 6000)) {
      let v = false;
      try { v = await fn(); } catch (e) { v = false; }
      if (v) return true;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error('timeout waiting for ' + (label || 'condition'));
  }

  async function run() {
    const env = window.__potEnv || {};
    const cfg = env.selftest;
    if (!cfg) return;
    const results = [];
    const consoleErrors = [];
    const origError = console.error;
    console.error = function () {
      consoleErrors.push(Array.prototype.slice.call(arguments).map(String).join(' '));
      origError.apply(console, arguments);
    };
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const pot = () => window.__pot;
    const snap = () => window.__pot.snapshot();
    const waitImage = (t) => Promise.race([
      window.__pot.waitImage(),
      sleep(t || 12000).then(() => { throw new Error('waitImage timeout'); }),
    ]);
    const assert = (cond, msg) => { if (!cond) throw new Error(msg || 'assert failed'); };
    async function frameStats(tag) {
      const s = await snap();
      if (s.videoEngine === 'mpv') {
        return await pot().mpvScreenshotStats((cfg.tmpDir || '') + '\\v3-' + (tag || 'f') + '-' + Date.now() + '.png');
      }
      return await frameStats();
    }

    async function step(name, fn) {
      const t0 = Date.now();
      try {
        const detail = await fn();
        results.push({ name: name, pass: true, ms: Date.now() - t0, detail: detail === undefined ? null : detail });
      } catch (err) {
        results.push({ name: name, pass: false, ms: Date.now() - t0, error: (err && err.stack) ? err.stack : String(err) });
      }
    }

    await waitUntil(() => window.__potReady, 20000, 'renderer ready');

    if (cfg.real4kCheckOnly) {
      await step('real4k_readonly', async () => {
        const file = cfg.real4kFile;
        await window.potApi.clearMediaCache();
        const t0 = Date.now();
        await pot().openPaths([file]);
        const v = await pot().waitVideo(15000);
        const firstMs = Date.now() - t0;
        assert(v.ok && v.mode === 'native', 'real4k ready ' + JSON.stringify(v));
        await waitUntil(async () => { const x = await snap(); return x.videoEngine === 'mpv' && x.videoHwdec && x.videoHwdec.indexOf('d3d11') !== -1 && x.videoWidth === 3840 && x.videoHeight >= 1600 && x.videoDuration > 5000; }, 8000, 'real4k state');
        let s = await snap();
        if (!s.videoMuted) pot().toggleMute();
        s = await snap();
        if (s.videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoCurrentTime > 1.5, 10000, 'real4k play');
        pot().videoSeek(3600);
        await waitUntil(async () => { const x = await snap(); return Math.abs(x.videoCurrentTime - 3600) < 4; }, 12000, 'real4k seek 3600');
        await sleep(1200);
        s = await snap();
        assert(s.videoCurrentTime >= 3595 && s.videoCurrentTime < 3620, 'real4k after seek progress ' + s.videoCurrentTime);
        const cacheFiles = await window.potApi.clearMediaCache();
        assert(cacheFiles === 0, 'real4k no media cache files, got ' + cacheFiles);
        const detail = { firstMs, engine: s.videoEngine, hwdec: s.videoHwdec, w: s.videoWidth, h: s.videoHeight, duration: s.videoDuration, posAfterSeek: s.videoCurrentTime, cacheFiles, status: s.statusVideo, codec: s.statusVideo };
        if (!s.videoPaused) pot().togglePlay();
        await sleep(100);
        return detail;
      });
      const passed = results.filter((r) => r.pass).length;
      const report = { time: new Date().toISOString(), backend: 'tauri', total: results.length, passed, failed: results.length - passed, consoleErrors, results, ok: passed === results.length && consoleErrors.length === 0 };
      console.error = origError;
      await window.potApi.selftestDone(report);
      return;
    }

    if (cfg.mpvSmokeOnly) {
      await step('mpv_smoke', async () => {
        const detail = {};
        await window.potApi.clearMediaCache();
        await pot().openFolder(cfg.mediaDir);
        await waitImage();
        pot().loadImage(1);
        const v = await pot().waitVideo(15000);
        assert(v.ok, 'mpv ready ' + JSON.stringify(v));
        await waitUntil(async () => { const x = await snap(); return x.videoActive && x.videoEngine === 'mpv' && x.videoWidth === 320 && x.videoHeight === 180 && x.videoDuration > 7; }, 8000, 'mpv state ready');
        let s = await snap();
        detail.engine = s.videoEngine; detail.hwdec = s.videoHwdec; detail.dur = s.videoDuration; detail.status = s.statusVideo;
        assert(s.videoEngine === 'mpv', 'engine mpv ' + s.videoEngine);
        assert(s.videoHwdec.indexOf('d3d11') !== -1, 'hwdec d3d11 ' + s.videoHwdec);
        if (s.videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoCurrentTime > 0.35, 10000, 'mpv playing');
        await sleep(200);
        const shot1 = await pot().mpvScreenshotStats(cfg.tmpDir + '\\mpv-shot1.png');
        assert(shot1 && shot1.ok && shot1.avgLuma > 8, 'mpv frame1 nonblack ' + JSON.stringify(shot1));
        pot().videoSeek(2.5);
        await waitUntil(async () => { const x = await snap(); return x.videoReady === true && Math.abs(x.videoCurrentTime - 2.5) < 0.7; }, 8000, 'mpv seek 2.5');
        await sleep(250);
        const shot2 = await pot().mpvScreenshotStats(cfg.tmpDir + '\\mpv-shot2.png');
        assert(shot2 && shot2.ok && shot2.avgLuma > 8, 'mpv frame2 nonblack ' + JSON.stringify(shot2));
        /* pause freeze */
        pot().togglePlay(); await sleep(300);
        s = await snap(); assert(s.videoPaused === true, 'mpv paused');
        const p1 = s.videoCurrentTime; await sleep(400); s = await snap();
        assert(Math.abs(s.videoCurrentTime - p1) < 0.08, 'mpv pause frozen ' + p1 + '->' + s.videoCurrentTime);
        /* volume/mute/speed via snapshot + reload persistence */
        pot().togglePlay(); await sleep(100);
        pot().videoVolume(60); await sleep(150); s = await snap(); assert(Math.abs(s.videoVolume - 60) <= 2, 'mpv volume ' + s.videoVolume);
        pot().toggleMute(); await sleep(150); s = await snap(); assert(s.videoMuted === true, 'mpv muted');
        pot().toggleMute(); pot().videoSpeed(2); await sleep(150); s = await snap(); assert(s.videoSpeed === 2, 'mpv speed ' + s.videoSpeed);
        pot().videoSpeed(1); pot().videoVolume(100);
        /* subtitle auto external */
        await waitUntil(async () => { const x = await snap(); return x.subtitleLabel === '02-clip.srt'; }, 5000, 'mpv subtitle label');
        s = await snap();
        detail.subLabel = s.subtitleLabel; detail.subItems = s.subtitleItems;
        assert(s.subtitleItems.indexOf('02-clip.srt') !== -1, 'mpv sub items ' + JSON.stringify(s.subtitleItems));
        pot().videoSeek(0.5);
        await waitUntil(async () => { const x = await snap(); return x.subtitleVisible === true && x.subtitleText.indexOf('第一句字幕') !== -1; }, 4000, 'mpv subtitle text');
        /* resume position saved */
        pot().videoSeek(4.5); await sleep(400);
        pot().loadImage(0); await waitImage(); await sleep(150);
        s = await snap(); assert(s.videoActive === false && s.videoEngine !== 'mpv', 'mpv stopped on image');
        pot().loadImage(1); const v2 = await pot().waitVideo(15000); assert(v2.ok, 'mpv reopen');
        await waitUntil(async () => { const x = await snap(); return Math.abs(x.videoCurrentTime - 4.5) < 1.2; }, 5000, 'mpv resume position');
        s = await snap(); detail.resume = s.videoCurrentTime;
        /* cleanup */
        const pr = await window.potApi.mpvSetPaused(true).then((r) => r).catch((e) => ({ err: String(e) }));
        await sleep(300);
        const stp = await window.potApi.mpvGetState();
        detail.pauseRes = pr; detail.stPaused = stp.paused; detail.snapPaused = (await snap()).videoPaused;
        if (!s.videoPaused) pot().togglePlay();
        pot().loadImage(0); await waitImage(); await sleep(150);
        await sleep(500);
        return detail;
      });
      const passed = results.filter((r) => r.pass).length;
      const report = { time: new Date().toISOString(), backend: 'tauri', total: results.length, passed, failed: results.length - passed, consoleErrors, results, ok: passed === results.length && consoleErrors.length === 0 };
      console.error = origError;
      await window.potApi.selftestDone(report);
      return;
    }

    if (cfg.hwdecBenchOnly) {
      await step('hevc_88s_hwdec_bench', async () => {
        if (!cfg.hasBench) return { skipped: true };
        await window.__pot.videoApi.clearMediaCache();
        await pot().openFolder(cfg.benchDir);
        await waitImage();
        await sleep(2500);
        const t0 = Date.now();
        pot().loadImage(1);
        const v = await pot().waitVideo(30000);
        const firstMs = Date.now() - t0;
        assert(v.ok && v.mode === 'transcode', 'bench ready ' + JSON.stringify(v));
        await waitUntil(async () => { const x = await snap(); return x.videoStreaming === false && x.videoConverting === false; }, 30000, 'bench transcode done');
        const doneMs = Date.now() - t0;
        let s = await snap();
        const hwdec = s.videoHwdec;
        const firstFrame = s.videoWidth + 'x' + s.videoHeight;
        if (!s.videoPaused) pot().togglePlay();
        await sleep(120);
        pot().loadImage(0);
        await waitImage();
        const t1 = Date.now();
        pot().loadImage(1);
        const v2 = await pot().waitVideo(15000);
        const reopenMs = Date.now() - t1;
        assert(v2.ok && v2.mode === 'transcode', 'bench reopen ok');
        s = await snap();
        if (!s.videoPaused) pot().togglePlay();
        await sleep(100);
        return { firstMs: firstMs, doneMs: doneMs, reopenMs: reopenMs, hwdec: hwdec, dims: firstFrame };
      });
      const passed = results.filter((r) => r.pass).length;
      const report = {
        time: new Date().toISOString(),
        backend: 'tauri',
        total: results.length,
        passed: passed,
        failed: results.length - passed,
        consoleErrors: consoleErrors,
        results: results,
        ok: passed === results.length && consoleErrors.length === 0,
      };
      console.error = origError;
      await window.potApi.selftestDone(report);
      return;
    }

    if (cfg.hwdecOffCheckOnly) {
      await step('ffmpeg_fallback_transcode', async () => {
        if (!cfg.hasHevc) return { skipped: true };
        await window.__pot.videoApi.clearMediaCache();
        await pot().openFolder(cfg.hevcDir);
        await waitImage();
        pot().loadImage(1);
        const v = await pot().waitVideo(45000);
        assert(v.ok && v.mode === 'transcode', 'POT_USE_MPV=0 fallback ready ' + JSON.stringify(v));
        await waitUntil(async () => { const x = await snap(); return x.videoEngine !== 'mpv' && x.videoEngine === 'html' && x.videoHwdec === 'software' && x.videoConverting === false && x.videoStreaming === false; }, 30000, 'fallback transcode done software');
        let s = await snap();
        assert(s.videoEngine === 'html' && s.videoMode === 'transcode', 'fallback engine/mode ' + s.videoEngine + '/' + s.videoMode);
        assert(s.videoHwdec === 'software', 'fallback software decode: ' + s.videoHwdec);
        assert(s.statusVideo.indexOf('转码') !== -1 && s.statusVideo.indexOf('硬解') === -1, 'fallback status text: ' + s.statusVideo);
        if (!s.videoMuted) pot().toggleMute();
        s = await snap();
        if (s.videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoCurrentTime > 0.3, 15000, 'fallback playback');
        let frame = null;
        for (let i = 0; i < 30; i++) {
          frame = window.__pot.videoFrameStats();
          if (frame && !frame.error && frame.avgLuma > 8 && frame.nonBlackRatio > 0.2) break;
          await sleep(100);
        }
        assert(frame && !frame.error && frame.avgLuma > 8 && frame.nonBlackRatio > 0.2, 'fallback frame non-black ' + JSON.stringify(frame));
        if (!(await snap()).videoPaused) pot().togglePlay();
        await sleep(100);
        return { engine: s.videoEngine, mode: s.videoMode, hwdec: s.videoHwdec, frameLuma: frame.avgLuma, status: s.statusVideo };
      });
      const passed = results.filter((r) => r.pass).length;
      const report = {
        time: new Date().toISOString(),
        backend: 'tauri',
        total: results.length,
        passed: passed,
        failed: results.length - passed,
        consoleErrors: consoleErrors,
        results: results,
        ok: passed === results.length && consoleErrors.length === 0,
      };
      console.error = origError;
      await window.potApi.selftestDone(report);
      return;
    }

    if (cfg.truncationCheckOnly) {
      await step('huge_folder_truncated', async () => {
        const okOpen = await pot().openFolder(cfg.longList, { source: 'external', collectAlbum: 'folder' });
        const img = await waitImage(15000).catch(() => ({ ok: false }));
        await sleep(220);
        const s = await snap();
        assert(okOpen === true && img.ok, 'long list opened');
        assert(s.count === 20, 'folder items truncated to limit 20: ' + s.count);
        assert(s.toastTruncated === true, 'truncated flag recorded');
        assert(s.toast.indexOf('媒体文件过多') !== -1 && s.toast.indexOf('前 20 项') !== -1, 'truncated toast: ' + s.toast);
        assert(s.items.length === 20, 'items length 20');
        return { count: s.count, toast: s.toast };
      });
      await step('truncated_select', async () => {
        let s = await snap();
        const beforeCount = s.count, beforeIndex = s.index, beforeName = s.name, beforeAlbum = s.albumCount;
        assert(beforeCount === 20 && beforeName === 'pic-001.png', 'baseline truncated view ' + JSON.stringify({ c: beforeCount, n: beforeName }));
        const target = cfg.longList + '\\pic-021.png';
        assert(await window.potApi.exists(target), 'pic-021 exists on disk');
        const opened = await pot().openPaths([target]);
        await sleep(260);
        s = await snap();
        assert(opened === false, 'truncated target open returns false: ' + opened);
        assert(s.toast.indexOf('显示上限') !== -1 && s.toast.indexOf('20') !== -1, 'truncated target toast: ' + s.toast);
        assert(s.toast.indexOf('不存在') === -1, 'must not misreport missing: ' + s.toast);
        assert(s.count === beforeCount && s.index === beforeIndex && s.name === beforeName && s.folder.toLowerCase() === cfg.longList.toLowerCase(), 'current view unchanged after truncated select ' + JSON.stringify({ c: s.count, i: s.index, n: s.name }));
        assert(s.albumCount === beforeAlbum, 'album count unchanged on truncated select: ' + s.albumCount + ' vs ' + beforeAlbum);
        assert(s.albumNames.indexOf('pic-001.png') !== -1 && s.albumNames.indexOf('pic-021.png') === -1, 'album entries retained, truncated target not added');
        return { toast: s.toast, count: s.count };
      });
      await step('tree_data_cap', async () => {
        const cap = (await snap()).treeDataMaxNodes;
        assert(cap === 5, 'tree data cap env applied: ' + cap);
        await pot().resetTreeRoots([cfg.treeCap.root]);
        await waitImage();
        await sleep(180);
        let s = await snap();
        assert(s.folder.toLowerCase() === cfg.treeCap.root.toLowerCase(), 'treecap root opened ' + s.folder);
        let t = pot().tree();
        assert(t.roots.some((r) => r.name === 'treecap'), 'root in tree');
        const dirs = cfg.treeCap.dirs.slice();
        for (let i = 0; i < dirs.length; i++) {
          await pot().treeToggleArrow(dirs[i]);
          await sleep(90);
          t = pot().tree();
          const name = 'd' + (i + 1);
          assert(t.flat.some((r) => r.kind === 'folder' && r.name === name && r.expanded === true), 'expanded ' + name);
          await pot().treeToggleArrow(dirs[i]);
          await sleep(90);
        }
        s = await snap();
        assert(s.treeCollapsedLoadedNodes <= 5, 'collapsed loaded nodes bounded by cap: ' + s.treeCollapsedLoadedNodes);
        assert(s.treeDataPurged >= 3, 'loaded nodes purged: ' + s.treeDataPurged);
        /* 被清空数据的目录重新展开走懒加载恢复内容 */
        await pot().treeToggleArrow(dirs[0]);
        await sleep(220);
        t = pot().tree();
        assert(t.flat.some((r) => r.kind === 'image' && r.name === 'img1.png'), 'purged dir reloads lazily after re-expand');
        s = await snap();
        assert(s.treeCollapsedLoadedNodes <= 5, 'cap holds after re-expand: ' + s.treeCollapsedLoadedNodes);
        /* 继续切换目录/打开文件夹正常 */
        await pot().openFolder(dirs[1]);
        await waitImage();
        await sleep(160);
        s = await snap();
        assert(s.folder.toLowerCase() === dirs[1].toLowerCase() && s.name === 'img1.png', 'open dir after purge works ' + JSON.stringify({ f: s.folder, n: s.name }));
        assert(s.treeCollapsedLoadedNodes <= 5, 'cap holds while navigating: ' + s.treeCollapsedLoadedNodes);
        await pot().treeToggleArrow(dirs[1]);
        await sleep(120);
        s = await snap();
        assert(s.treeCollapsedLoadedNodes <= 5, 'cap holds after collapse: ' + s.treeCollapsedLoadedNodes);
        return { cap: cap, purged: s.treeDataPurged, bounded: s.treeCollapsedLoadedNodes };
      });
      const passed = results.filter((r) => r.pass).length;
      const report = {
        time: new Date().toISOString(),
        backend: 'tauri',
        total: results.length,
        passed: passed,
        failed: results.length - passed,
        consoleErrors: consoleErrors,
        results: results,
        ok: passed === results.length && consoleErrors.length === 0,
      };
      console.error = origError;
      await window.potApi.selftestDone(report);
      return;
    }

    if (cfg.initialPathsCheckOnly) {
      await step('startup_with_args', async () => {
        const v = await pot().waitVideo(15000);
        assert(v.ok, 'initialPaths video ready ' + JSON.stringify(v));
        let s = await snap();
        assert(s.folder && s.folder.toLowerCase() === cfg.mediaDir.toLowerCase() && s.name === '02-clip.mp4', 'initialPaths opened passed media file ' + JSON.stringify({ f: s.folder, n: s.name }));
        assert(s.videoActive === true && s.videoReady === true, 'initialPaths video active/ready');
        assert(s.albumCount === 1 && s.albumNames[0] === '02-clip.mp4', 'initialPaths single file collected only itself ' + JSON.stringify(s.albumNames));
        assert(s.treeRootCount === 2 && s.treeNodes.every((n) => n.loaded === false && n.expanded === false), 'saved roots remain collapsed on args startup ' + JSON.stringify(s.treeNodes));
        const autoPlaying = s.videoPaused === false;
        if (s.videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoCurrentTime > 0.25, 10000, 'initialPaths video plays');
        let frame = null;
        for (let i = 0; i < 25; i++) {
          frame = await frameStats();
          if (frame && !frame.error && frame.avgLuma > 8 && frame.nonBlackRatio > 0.2) break;
          await sleep(100);
        }
        assert(frame && !frame.error && frame.avgLuma > 8 && frame.nonBlackRatio > 0.2, 'initialPaths video frame non-black ' + JSON.stringify(frame));
        s = await snap();
        assert(s.videoActive === true && s.videoPaused === false, 'initialPaths video playing');
        pot().videoSeek(1.5);
        await waitUntil(async () => { const x = await snap(); return x.videoReady === true && Math.abs(x.videoCurrentTime - 1.5) < 0.8; }, 10000, 'initialPaths seek 1.5s');
        return { folder: s.folder, name: s.name, autoPlaying: autoPlaying, frameLuma: frame.avgLuma, treeRoots: s.treeRoots, album: s.albumNames };
      });
      const passed = results.filter((r) => r.pass).length;
      const report = {
        time: new Date().toISOString(),
        backend: 'tauri',
        total: results.length,
        passed: passed,
        failed: results.length - passed,
        consoleErrors: consoleErrors,
        results: results,
        ok: passed === results.length && consoleErrors.length === 0,
      };
      console.error = origError;
      await window.potApi.selftestDone(report);
      return;
    }

    if (cfg.restartCheckOnly) {
      await step('source_isolation_restart', async () => {
        const s = await snap();
        /* v2.12.0：正常启动停在空状态，不自动恢复 lastFolder/lastFile、不自动打开历史根，也不自动写专辑 */
        assert(s.folder == null || s.folder === '', 'startup must not auto-open folder: ' + JSON.stringify(s.folder));
        assert(s.count === 0 && s.index === -1 && !s.name && !s.path, 'startup empty items/index ' + JSON.stringify({ c: s.count, i: s.index, n: s.name, p: s.path }));
        assert(s.emptyVisible === true && s.emptyTitle.indexOf('打开图片或文件夹') !== -1, 'startup empty state visible ' + JSON.stringify({ v: s.emptyVisible, t: s.emptyTitle }));
        assert(s.statusName === '未打开图片', 'startup statusName ' + s.statusName);
        assert(s.videoActive === false && s.audioActive === false && s.videoReady === false, 'startup no media active');
        assert(s.albumCount === 0 && s.sideTab === 'album', 'startup album empty + default album tab ' + JSON.stringify({ a: s.albumCount, t: s.sideTab }));
        /* 上次保存的 lastFolder/lastFile 仍可有效存在（cleanup 保存了视频），并已记录到 prefs，但不会被自动打开 */
        assert(s.savedLastFolder && s.savedLastFolder.toLowerCase() === cfg.mediaDir.toLowerCase(), 'saved lastFolder kept ' + s.savedLastFolder);
        assert(s.savedLastFile && s.savedLastFile.toLowerCase() === cfg.videoFiles.mp4.toLowerCase(), 'saved lastFile video kept ' + s.savedLastFile);
        assert(await window.potApi.exists(s.savedLastFile), 'saved lastFile exists on disk');
        /* 已保存 treeRoots 恢复到树标签：只展示根，未展开/未加载，不设为当前目录 */
        const expectRoots = [cfg.sampleDir.toLowerCase(), cfg.mediaDir.toLowerCase()].sort();
        const gotRoots = (s.treeRoots || []).map((x) => String(x).toLowerCase()).sort();
        assert(s.treeRootCount === 2 && JSON.stringify(gotRoots) === JSON.stringify(expectRoots), 'saved treeRoots restored ' + JSON.stringify({ got: s.treeRoots, expect: expectRoots }));
        assert(Array.isArray(s.treeNodes) && s.treeNodes.length === 2, 'only saved roots nodes created ' + JSON.stringify(s.treeNodes));
        assert(s.treeNodes.every((n) => n.isRoot === true && n.loaded === false && n.expanded === false), 'saved roots not auto-expanded/loaded ' + JSON.stringify(s.treeNodes));
        assert(s.treeRowCount === 2, 'tree renders roots only ' + s.treeRowCount);
        return { folder: s.folder, roots: s.treeRoots, nodes: s.treeNodes, album: s.albumCount, savedLastFile: s.savedLastFile };
      });
      await step('startup_no_autoplay', async () => {
        await sleep(450);
        const s = await snap();
        assert(s.folder == null || s.folder === '', 'no folder opened after delay: ' + JSON.stringify(s.folder));
        assert(s.count === 0 && s.index === -1 && !s.name && !s.path && s.imageSrc === '', 'no item/image shown ' + JSON.stringify({ c: s.count, i: s.index, n: s.name, src: s.imageSrc }));
        assert(s.emptyVisible === true && s.statusName === '未打开图片', 'still empty state ' + JSON.stringify({ e: s.emptyVisible, st: s.statusName }));
        assert(s.videoActive === false && s.audioActive === false && s.videoReady === false && s.videoCurrentTime === 0, 'no video/audio playback ' + JSON.stringify({ va: s.videoActive, aa: s.audioActive, vr: s.videoReady, t: s.videoCurrentTime }));
        assert(s.albumCount === 0 && s.albumBadge === '0', 'album stays empty ' + s.albumCount);
        assert(s.savedLastFile && s.savedLastFile.toLowerCase() === cfg.videoFiles.mp4.toLowerCase() && await window.potApi.exists(s.savedLastFile), 'last saved video still recorded + exists');
        const v = document.getElementById('video');
        assert(v && v.paused === true && !v.getAttribute('src') && !v.currentSrc, 'video element has no source and is paused ' + JSON.stringify({ paused: v && v.paused, src: v && v.getAttribute('src'), cur: v && v.currentSrc }));
        const layer = document.getElementById('video-layer');
        assert(layer && layer.hidden === true && getComputedStyle(layer).display === 'none', 'video layer hidden on startup');
        return { autoOpened: false, videoActive: s.videoActive, album: s.albumCount, statusName: s.statusName, savedLastFile: s.savedLastFile };
      });
      await step('album_restart_clear', async () => {
        const s = await snap();
        assert(s.sideTab === 'album', 'restart default tab album ' + s.sideTab);
        assert(s.albumCount === 0 && s.albumBadge === '0', 'album cleared after restart ' + s.albumCount + ' badge ' + s.albumBadge);
        assert(s.albumEmptyVisible === true && s.albumEmptyText.indexOf('打开图片或视频') !== -1, 'album empty hint after restart ' + s.albumEmptyText);
        assert(s.count === 0 && (s.folder == null || s.folder === '') && s.emptyVisible === true && s.statusName === '未打开图片', 'startup empty state ' + JSON.stringify({ c: s.count, f: s.folder, e: s.emptyVisible, st: s.statusName }));
        assert(s.albumCount === 0, 'startup restore did not write album');
        return { restoredFolder: s.folder, restoredCount: s.count, albumCount: s.albumCount, statusName: s.statusName };
      });
      const passed = results.filter((r) => r.pass).length;
      const report = {
        time: new Date().toISOString(),
        backend: 'tauri',
        total: results.length,
        passed: passed,
        failed: results.length - passed,
        consoleErrors: consoleErrors,
        results: results,
        ok: passed === results.length && consoleErrors.length === 0,
      };
      console.error = origError;
      await window.potApi.selftestDone(report);
      return;
    }

    const sampleDir = cfg.sampleDir;
    const tmpDir = cfg.tmpDir;
    const corruptDir = cfg.corruptDir;
    const api = window.potApi;
    const join = (a, b) => a.replace(/[\\/]+$/, '') + '\\' + b;
    const N = cfg.expectedNames.length;
    const expectedNames = cfg.expectedNames;
    async function videoCleanup() {
      try {
        const st = await snap();
        if (st.slideshowActive || st.videoActive) {
          if (st.slideshowActive) pot().cmd('toggleSlideshow');
          await sleep(80);
          await pot().openFolder(cfg.longList);
          await waitImage();
          if ((await snap()).slideshowActive) pot().cmd('toggleSlideshow');
        }
      } catch (e) { /* ignore */ }
    }

    await step('app_ready', async () => {
      const s = await snap();
      assert(s.ready === true, 'ready flag');
      assert(s.count === 0 && s.emptyVisible === true, 'initial empty state');
      assert(s.statusName === '未打开图片', 'initial tb-info name ' + s.statusName);
      /* v2.5.0：默认激活「默认专辑」标签，空状态提示 + 数量 0；无「新建专辑」按钮 */
      assert(s.sideTab === 'album' && s.albumPaneVisible === true && s.treePaneVisible === false, 'default album tab active');
      assert(s.albumCount === 0 && s.albumBadge === '0', 'album initial empty badge ' + s.albumBadge);
      assert(s.albumEmptyVisible === true && s.albumEmptyText.indexOf('打开图片或视频') !== -1, 'album empty hint ' + s.albumEmptyText);
      const tabs = Array.from(document.querySelectorAll('#side-tabs .side-tab'));
      assert(tabs.length === 2, 'two side tabs ' + tabs.length);
      assert(tabs[0].textContent.indexOf('默认专辑') !== -1 && tabs[0].querySelector('#album-badge'), 'album tab with badge');
      assert(tabs[1].textContent.indexOf('目录树') !== -1, 'tree tab');
      assert(document.getElementById('sidebar').textContent.indexOf('新建专辑') === -1, 'no new album button');
      return { title: document.title, panel: s.panelTitle, tab: s.sideTab };
    });

    await step('open_folder', async () => {
      /* v2.10.0：目录树加根与外部打开分离；先用目录树显式加根，再走外部打开收集默认专辑 */
      await pot().treeAdd(sampleDir);
      await waitImage();
      await pot().openFolder(sampleDir, { source: 'external', collectAlbum: 'folder' });
      const img = await waitImage();
      const s = await snap();
      assert(s.count === N, 'count ' + s.count);
      assert(JSON.stringify(s.items) === JSON.stringify(expectedNames), 'order ' + JSON.stringify(s.items));
      assert(img.ok && s.naturalW === 1280 && s.naturalH === 720, 'first image ' + JSON.stringify(img));
      assert(s.playlistCurrent === 0 && s.playlistCurrentName === expectedNames[0], 'highlight');
      assert(s.treeRootCount >= 1 && s.panelTitle === '播放列表', 'tree panel');
      assert(s.sidebarVisible && s.sidebarWidth > 200, 'sidebar visible');
      assert(Math.abs(s.scale - core().fitScale(1280, 720, s.stageW, s.stageH, 0)) < 1e-6, 'fit scale');
      /* 打开文件夹会整目录收录到默认专辑（顺序与打开后默认排序一致） */
      assert(s.albumCount === N && s.albumBadge === String(N), 'album collected folder ' + s.albumCount + ' badge ' + s.albumBadge);
      assert(JSON.stringify(s.albumNames) === JSON.stringify(expectedNames), 'album folder order ' + JSON.stringify(s.albumNames));
      return { count: s.count, stage: s.stageW + 'x' + s.stageH, album: s.albumCount };
    });

    function core() { return window.PlayerCore; }

    await step('album_temp_list', async () => {
      if (api.windowSetSize) { await api.windowSetSize(1280, 820); await sleep(420); }
      const input = document.getElementById('tree-search');
      const setSearch = async (q) => { input.value = q; input.dispatchEvent(new Event('input', { bubbles: true })); await sleep(200); };
      const keyInput = (key) => { input.dispatchEvent(new KeyboardEvent('keydown', { key: key, bubbles: true, cancelable: true })); };
      const clickTab = async (id) => { document.getElementById(id).click(); await sleep(200); };
      const albumProbe = () => pot().albumProbe();
      clickTab('tab-album');
      let s = await snap();
      assert(s.sideTab === 'album' && s.albumPaneVisible === true && s.treePaneVisible === false, 'album tab active');
      assert(s.albumCount === cfg.expectedNames.length, 'baseline album count ' + s.albumCount);
      assert(JSON.stringify(s.albumNames) === JSON.stringify(cfg.expectedNames), 'baseline album order');
      assert(s.albumBadge === String(cfg.expectedNames.length), 'badge equals count ' + s.albumBadge);
      const baseCount = s.albumCount;
      let p = albumProbe();
      assert(p.rowsRendered > 0 && p.rows.length > 0, 'album rows rendered');
      assert(p.rows.every((r) => r.title && r.title.indexOf(':') !== -1), 'album rows title full path');
      assert(p.rows.some((r) => r.icon.indexOf('image') !== -1), 'album image icon');
      assert(p.rows.some((r) => r.current === true), 'current item highlighted in album');
      /* 外部打开文件夹：整目录按顺序追加到末尾（不进目录树） */
      await pot().openFolder(cfg.tree.rootA, { source: 'external', collectAlbum: 'folder' });
      await waitImage();
      await pot().treeAdd(cfg.tree.rootA);
      await sleep(160);
      s = await snap();
      assert(s.albumCount === baseCount + 2, 'folder open appends all media ' + s.albumCount);
      assert(s.albumNames.slice(-2).join(',') === 'pic1.png,pic2.png', 'appended order ' + JSON.stringify(s.albumNames.slice(-4)));
      assert(s.albumBadge === String(s.albumCount), 'badge updated ' + s.albumBadge);
      const afterRootA = s.albumCount;
      await pot().openFolder(cfg.tree.rootA, { source: 'external', collectAlbum: 'folder' });
      await waitImage();
      await sleep(140);
      s = await snap();
      assert(s.albumCount === afterRootA, 'reopen folder no duplicate ' + s.albumCount);
      /* 打开单个文件：只追加该文件，不收录同目录其他文件 */
      await pot().openPaths([cfg.tree.a1]);
      await waitImage();
      await sleep(180);
      s = await snap();
      assert(s.folder.toLowerCase() === cfg.tree.sub1.toLowerCase(), 'single file view folder ' + s.folder);
      assert(s.name === 'a1.png', 'single file selected ' + s.name);
      assert(s.albumCount === afterRootA + 1, 'single file adds only 1: ' + s.albumCount);
      assert(s.albumNames[s.albumNames.length - 1] === 'a1.png', 'single appended a1');
      assert(s.albumNames.indexOf('a2.png') === -1, 'sibling a2 not collected');
      const afterSingle = s.albumCount;
      await pot().openPaths([cfg.tree.a1]);
      await waitImage();
      await sleep(140);
      s = await snap();
      assert(s.albumCount === afterSingle, 'repeat single no duplicate ' + s.albumCount);
      assert(s.sideTab === 'album', 'still album tab');
      /* 点击跨目录专辑项：切换文件夹并高亮，不重复收录 */
      assert(pot().albumClick(cfg.expectedNames[0]) === true, 'albumClick sample item');
      await waitUntil(async () => { const x = await snap(); return x.folder && x.folder.toLowerCase() === cfg.sampleDir.toLowerCase() && x.name === cfg.expectedNames[0]; }, 8000, 'album click cross-folder');
      await waitImage();
      await sleep(160);
      s = await snap();
      assert(s.folder.toLowerCase() === cfg.sampleDir.toLowerCase() && s.name === cfg.expectedNames[0], 'album click cross-folder ' + JSON.stringify({ f: s.folder, n: s.name }));
      assert(s.albumCount === afterSingle, 'album click does not re-collect');
      p = albumProbe();
      assert(p.rows.some((r) => r.name === cfg.expectedNames[0] && r.current === true), 'clicked album item current');
      /* 搜索过滤（按文件名）+ Enter 打开首个匹配 + Esc 清空 */
      await setSearch('numbered');
      p = albumProbe();
      assert(JSON.stringify(p.viewNames) === JSON.stringify(['numbered-2.png', 'numbered-10.png']), 'album search filter ' + JSON.stringify(p.viewNames));
      assert(p.badge === String(afterSingle), 'badge is unfiltered count ' + p.badge);
      assert(p.rows.length === 2, 'filtered rows rendered ' + p.rows.length);
      keyInput('Enter');
      await waitImage();
      await sleep(180);
      s = await snap();
      assert(s.name === 'numbered-2.png', 'Enter opens first match ' + s.name);
      assert(s.albumCount === afterSingle, 'search open does not collect');
      keyInput('Escape');
      await sleep(140);
      p = albumProbe();
      assert(input.value === '' && p.searchQuery === '' && p.viewNames.length === afterSingle, 'Esc clears album search ' + JSON.stringify({ v: input.value, q: p.searchQuery, n: p.viewNames.length }));
      /* 搜索防抖（~120ms）：连续输入只触发一次重建，最终查询生效 */
      const rb0 = (await snap()).searchRebuilds;
      input.value = 'num'; input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(30);
      input.value = 'wide'; input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(30);
      input.value = 'numbered'; input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(30);
      let pdbg = albumProbe();
      let sdbg = await snap();
      assert(pdbg.searchQuery === '' && sdbg.searchRebuilds === rb0, 'debounce not applied immediately ' + JSON.stringify({ q: pdbg.searchQuery, rb: sdbg.searchRebuilds, rb0: rb0 }));
      await sleep(220);
      pdbg = albumProbe();
      sdbg = await snap();
      assert(pdbg.searchQuery === 'numbered' && JSON.stringify(pdbg.viewNames) === JSON.stringify(['numbered-2.png', 'numbered-10.png']), 'debounce applies final query ' + JSON.stringify(pdbg.viewNames));
      assert(sdbg.searchRebuilds === rb0 + 1, 'debounce single rebuild ' + sdbg.searchRebuilds + ' vs ' + (rb0 + 1));
      input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(220);
      /* 排序：按当前 sortMode 重排专辑 */
      const sortBtn = document.getElementById('btn-tree-sort');
      const mode0 = (await snap()).sortMode;
      sortBtn.click();
      await sleep(180);
      s = await snap();
      const mode1 = s.sortMode;
      assert(mode1 !== mode0, 'sort mode changed ' + mode0 + ' -> ' + mode1);
      const ascNames = core().sortByMode(s.albumNames.map((n) => ({ name: n })), 'name-asc').map((x) => x.name);
      const descNames = core().sortByMode(s.albumNames.map((n) => ({ name: n })), 'name-desc').map((x) => x.name);
      assert(JSON.stringify(s.albumNames) === JSON.stringify(mode1 === 'name-desc' ? descNames : ascNames), 'album sorted by ' + mode1);
      assert(s.albumCount === afterSingle, 'sort keeps count');
      sortBtn.click(); await sleep(90); sortBtn.click(); await sleep(90); sortBtn.click(); await sleep(160);
      s = await snap();
      assert(s.sortMode === 'name-asc', 'sort restored ' + s.sortMode);
      /* 删除（专辑）：无选中时移除当前项，不删磁盘 */
      await pot().openFolder(cfg.sampleDir, { source: 'external', collectAlbum: 'folder' });
      await waitImage();
      await sleep(140);
      s = await snap();
      assert(s.name === cfg.expectedNames[0], 'sample reopened current first ' + s.name);
      const beforeDel = s.albumCount;
      document.getElementById('btn-tree-remove').click();
      await sleep(160);
      s = await snap();
      assert(s.albumCount === beforeDel - 1, 'album remove current count ' + s.albumCount);
      assert(s.albumNames.indexOf(cfg.expectedNames[0]) === -1, 'current removed from album');
      assert(await api.exists(join(cfg.sampleDir, cfg.expectedNames[0])), 'disk file kept after album remove');
      assert(s.toast.indexOf('默认专辑') !== -1 && s.toast.indexOf('未删除磁盘文件') !== -1, 'remove toast ' + s.toast);
      /* 删除（专辑）：选中项优先 */
      assert(pot().albumClick('pic1.png') === true, 'albumClick pic1');
      await waitUntil(async () => { const x = await snap(); return x.name === 'pic1.png'; }, 8000, 'album click pic1');
      await waitImage();
      await sleep(160);
      s = await snap();
      assert(s.name === 'pic1.png', 'clicked pic1 ' + s.name);
      const beforeDel2 = s.albumCount;
      document.getElementById('btn-tree-remove').click();
      await sleep(160);
      s = await snap();
      assert(s.albumCount === beforeDel2 - 1 && s.albumNames.indexOf('pic1.png') === -1, 'selected removed from album');
      assert(await api.exists(cfg.tree.pic1), 'disk pic1 kept');
      /* 切到目录树：原功能正常（搜索/行渲染），再切回专辑内容保留 */
      const albumBeforeTree = (await snap()).albumNames.slice();
      clickTab('tab-tree');
      s = await snap();
      assert(s.sideTab === 'tree' && s.treePaneVisible === true && s.albumPaneVisible === false, 'tree tab active');
      assert(document.querySelectorAll('#playlist .pl-item').length > 0, 'tree rows rendered');
      pot().treeSetSearch('pic');
      await sleep(220);
      let t = pot().tree();
      assert(t.flat.some((r) => r.kind === 'image' && r.name.indexOf('pic') === 0), 'tree search still works');
      pot().treeSetSearch('');
      await sleep(160);
      clickTab('tab-album');
      s = await snap();
      assert(s.sideTab === 'album' && s.albumPaneVisible === true && s.treePaneVisible === false, 'album tab back');
      assert(JSON.stringify(s.albumNames) === JSON.stringify(albumBeforeTree), 'album preserved across tab switch');
      assert(s.albumBadge === String(albumBeforeTree.length), 'badge preserved ' + s.albumBadge);
      /* 长列表虚拟滚动：打开 150 张目录，专辑追加 150；滚到底部渲染行数仍受控 */
      const beforeLong = s.albumCount;
      await pot().openFolder(cfg.longList, { source: 'external', collectAlbum: 'folder' });
      await waitImage();
      await sleep(180);
      s = await snap();
      assert(s.albumCount === beforeLong + 150, 'longList appended 150: ' + s.albumCount);
      assert(s.albumBadge === String(s.albumCount), 'badge long count');
      const wrap = document.getElementById('album-wrap');
      wrap.scrollTop = wrap.scrollHeight;
      wrap.dispatchEvent(new Event('scroll'));
      await sleep(240);
      p = albumProbe();
      assert(p.rowsRendered <= 40 && p.rows.length <= 40, 'album virtual rows bounded ' + p.rowsRendered);
      assert(p.scrollTop > 1000, 'album scrolled ' + p.scrollTop);
      /* 恢复测试环境：当前目录回到 sampleDir、目录树只保留 sampleDir 根，标签回到目录树 */
      await pot().resetTreeRoots([cfg.sampleDir]);
      await waitImage();
      pot().setSideTab('tree');
      await sleep(180);
      return { baseCount: baseCount, afterRootA: afterRootA, afterSingle: afterSingle, longCount: s.albumCount };
    });

    await step('search_tab_isolation', async () => {
      if (api.windowSetSize) { await api.windowSetSize(1280, 820); await sleep(420); }
      const input = document.getElementById('tree-search');
      const clickTab = async (id) => { document.getElementById(id).click(); await sleep(200); };
      await pot().resetTreeRoots([cfg.sampleDir]);
      await waitImage();
      await sleep(140);
      pot().setSideTab('album');
      await sleep(140);
      pot().treeSetSearch('');
      await sleep(140);
      input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(200);
      let s = await snap();
      const total = s.albumCount;
      assert(s.sideTab === 'album' && s.searchQuery === '' && s.albumSearchQuery === '', 'clean search baseline');
      /* 专辑输入未满 120ms 立即切目录树：旧标签输入落到专辑，目录树不被串扰 */
      input.value = 'numbered'; input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(30);
      await clickTab('tab-tree');
      s = await snap();
      assert(s.sideTab === 'tree', 'switched to tree');
      assert(s.searchQuery === '', 'tree searchQuery not polluted: ' + s.searchQuery);
      assert(input.value === '', 'tree input restored: ' + input.value);
      assert(pot().tree().query === '', 'tree hook query empty');
      await clickTab('tab-album');
      s = await snap();
      let p = pot().albumProbe();
      assert(s.albumSearchQuery === 'numbered' && p.searchQuery === 'numbered', 'album pending input flushed to album: ' + JSON.stringify({ a: s.albumSearchQuery, q: p.searchQuery }));
      assert(JSON.stringify(p.viewNames) === JSON.stringify(['numbered-2.png', 'numbered-10.png']), 'album filtered by own query ' + JSON.stringify(p.viewNames));
      assert(input.value === 'numbered', 'album input restored');
      /* 目录树输入未满 120ms 切回专辑：目录树输入落到树，专辑不被串扰 */
      input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(200);
      await clickTab('tab-tree');
      input.value = 'pic'; input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(30);
      await clickTab('tab-album');
      s = await snap();
      assert(s.sideTab === 'album' && s.searchQuery === 'pic', 'tree pending input flushed to tree: ' + s.searchQuery);
      p = pot().albumProbe();
      assert(p.searchQuery === '' && p.viewNames.length === total, 'album query not polluted by tree input ' + JSON.stringify({ q: p.searchQuery, n: p.viewNames.length, total: total }));
      assert(input.value === '', 'album input still empty: ' + input.value);
      await clickTab('tab-tree');
      s = await snap();
      assert(input.value === 'pic' && s.searchQuery === 'pic', 'tree input/query restored: ' + JSON.stringify({ v: input.value, q: s.searchQuery }));
      /* Enter 立即生效（先 flush 未满 120ms 的输入）并打开首个匹配 */
      input.value = 'numbered'; input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await waitImage();
      await sleep(180);
      s = await snap();
      assert(s.searchQuery === 'numbered' && s.name === 'numbered-2.png', 'Enter flush+open immediate ' + JSON.stringify({ q: s.searchQuery, n: s.name }));
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await sleep(140);
      s = await snap();
      assert(input.value === '' && s.searchQuery === '', 'Esc clears immediately ' + JSON.stringify({ v: input.value, q: s.searchQuery }));
      await pot().resetTreeRoots([cfg.sampleDir]);
      await waitImage();
      await sleep(140);
      return { ok: true, total: total };
    });

    await step('album_missing_item', async () => {
      pot().setSideTab('album');
      await sleep(160);
      await pot().openFolder(cfg.missing.dir, { source: 'external', collectAlbum: 'folder' });
      await waitImage();
      await sleep(160);
      let s = await snap();
      assert(s.albumNames.indexOf('m1.png') !== -1 && s.albumNames.indexOf('m2.png') !== -1, 'missing fixture collected ' + JSON.stringify(s.albumNames.slice(-4)));
      await pot().openFolder(cfg.sampleDir, { source: 'external', collectAlbum: 'folder' });
      await waitImage();
      await sleep(140);
      s = await snap();
      const curFolder = s.folder, curName = s.name, beforeCount = s.albumCount;
      assert(curFolder.toLowerCase() === cfg.sampleDir.toLowerCase(), 'current folder sample before missing click');
      /* 删除磁盘文件（永久删除测试临时文件，不经过回收站） */
      await api.removeTree(cfg.missing.m1);
      assert(!(await api.exists(cfg.missing.m1)), 'm1 removed from disk');
      assert(pot().albumClick('m1.png') === true, 'albumClick missing m1');
      await waitUntil(async () => { const x = await snap(); return x.albumNames.indexOf('m1.png') === -1 && x.toast.indexOf('文件不存在或已被移动') !== -1; }, 5000, 'missing album item removed + toast');
      await sleep(160);
      s = await snap();
      assert(s.folder.toLowerCase() === curFolder.toLowerCase() && s.name === curName, 'current view unchanged after missing click ' + JSON.stringify({ f: s.folder, n: s.name }));
      assert(s.albumCount === beforeCount - 1, 'missing item removed count ' + s.albumCount + ' vs ' + beforeCount);
      assert(s.toast.indexOf('m1.png') !== -1, 'toast names missing file: ' + s.toast);
      assert(s.albumNames.indexOf('m2.png') !== -1, 'm2 still in album');
      /* 其他正常条目仍可点击打开 */
      assert(pot().albumClick('m2.png') === true, 'albumClick m2');
      await waitUntil(async () => { const x = await snap(); return x.folder && x.folder.toLowerCase() === cfg.missing.dir.toLowerCase() && x.name === 'm2.png'; }, 8000, 'album click m2');
      await waitImage();
      await sleep(160);
      s = await snap();
      assert(s.folder.toLowerCase() === cfg.missing.dir.toLowerCase() && s.name === 'm2.png', 'm2 clickable after invalid item ' + JSON.stringify({ f: s.folder, n: s.name }));
      await pot().resetTreeRoots([cfg.sampleDir]);
      await waitImage();
      pot().setSideTab('tree');
      await sleep(160);
      return { remaining: s.albumCount, toast: '文件不存在或已被移动：m1.png' };
    });

    await step('all_formats_load', async () => {
      const detail = [];
      for (let i = 0; i < N; i++) {
        pot().loadImage(i);
        const img = await waitImage();
        const s = await snap();
        detail.push({ name: s.name, ok: !!img.ok, dims: s.naturalW + 'x' + s.naturalH });
        assert(img.ok, 'load failed ' + s.name);
      }
      return detail;
    });

    await step('navigation', async () => {
      pot().loadImage(0); await waitImage();
      let s;
      pot().cmd('next'); await waitImage(); s = await snap(); assert(s.index === 1, 'next');
      pot().cmd('prev'); await waitImage(); s = await snap(); assert(s.index === 0, 'prev');
      pot().cmd('prev'); await waitImage(); s = await snap(); assert(s.index === N - 1, 'wrap prev');
      pot().cmd('next'); await waitImage(); s = await snap(); assert(s.index === 0, 'wrap next');
      pot().key('End'); await waitImage(); s = await snap(); assert(s.index === N - 1, 'End');
      pot().key('Home'); await waitImage(); s = await snap(); assert(s.index === 0, 'Home');
      pot().clickPlaylist(3); await waitImage(); s = await snap();
      assert(s.index === 3 && s.playlistCurrent === 3, 'playlist click');
      return { ok: true };
    });

    await step('zoom_pan_rotate', async () => {
      pot().loadImage(0); await waitImage();
      pot().cmd('actual');
      let s = await snap();
      assert(s.scale === 1 && s.zoomMode === 'manual', 'actual');
      pot().cmd('zoomIn'); pot().cmd('zoomIn');
      s = await snap();
      assert(Math.abs(s.scale - 1.5625) < 1e-9, 'zoomIn');
      const w = pot().wheel(-120, {});
      assert(w.defaultPrevented === true, 'wheel prevented');
      s = await snap();
      assert(s.scale > 1.5625, 'wheel zoom');
      await pot().drag(50, 30);
      s = await snap();
      assert(Math.abs(s.panX - 50) < 3 && Math.abs(s.panY - 30) < 3, 'drag pan ' + s.panX + ',' + s.panY);
      pot().cmd('fit');
      s = await snap();
      assert(s.zoomMode === 'fit', 'fit');
      pot().cmd('rotateRight'); s = await snap(); assert(s.rotation === 90, 'rotate right');
      pot().cmd('rotateLeft'); pot().cmd('rotateLeft'); s = await snap(); assert(s.rotation === 270, 'rotate left');
      pot().cmd('rotateRight'); s = await snap(); assert(s.rotation === 0, 'rotate back');
      return { ok: true };
    });

    await step('tree_panel', async () => {
      pot().setSideTab('tree');
      await sleep(180);
      const ui = await (async () => {
        const title = document.getElementById('side-title');
        const add = document.getElementById('btn-tree-add');
        const rem = document.getElementById('btn-tree-remove');
        const sort = document.getElementById('btn-tree-sort');
        const search = document.getElementById('tree-search');
        const rootRow = document.querySelector('#playlist .pl-item.pl-folder');
        return {
          title: title ? title.textContent : null,
          add: add ? add.textContent : null,
          rem: rem ? rem.textContent : null,
          sort: sort ? sort.textContent : null,
          search: search ? search.placeholder : null,
          rootIcon: !!(rootRow && rootRow.querySelector('.pl-icon.folder svg')),
          rootArrow: !!(rootRow && rootRow.querySelector('.pl-arrow svg')),
          imgIcon: !!document.querySelector('#playlist .pl-item.pl-image .pl-icon.image svg'),
          tabs: !!document.querySelector('.album-tab, #album-tabs'),
        };
      })();
      assert(ui.title === '播放列表', 'panel title ' + ui.title);
      assert(ui.add === '添加' && ui.rem === '删除' && ui.sort === '排序', 'toolbar ' + JSON.stringify(ui));
      assert(ui.search === '搜索', 'search placeholder');
      assert(ui.rootIcon && ui.rootArrow && ui.imgIcon, 'icons');
      assert(!ui.tabs, 'no album tabs');

      /* 构造 rootA/{sub1/{a1,a2},sub2/{b1},pic1,pic2} */
      const tree = cfg.tree;
      await pot().treeAdd(tree.rootA);
      await pot().openFolder(tree.rootA, { source: 'tree', collectAlbum: false });
      await waitImage();
      let t = pot().tree();
      assert(t.roots.some((r) => r.name === 'rootA'), 'rootA added');
      const idx = t.flat.findIndex((r) => r.kind === 'folder' && r.name === 'rootA');
      assert(idx >= 0 && t.flat[idx].expanded === true, 'rootA expanded');
      const names = t.flat.slice(idx + 1, idx + 5).map((r) => r.kind + ':' + r.name);
      assert(JSON.stringify(names) === JSON.stringify(['folder:sub1', 'folder:sub2', 'image:pic1.png', 'image:pic2.png']), 'folders first ' + JSON.stringify(names));
      await pot().treeToggleArrow(tree.sub1);
      await sleep(150);
      t = pot().tree();
      assert(t.flat.some((r) => r.name === 'a1.png'), 'sub1 lazy expanded');
      let s = await snap();
      assert(s.folder === tree.rootA, 'arrow keeps folder');
      await pot().treeClickImage(tree.a1);
      await waitImage();
      s = await snap();
      assert(s.folder === tree.sub1 && s.name === 'a1.png' && s.index === 0, 'click image enters sub1');
      t = pot().tree();
      assert(t.flat.some((r) => r.current === true && r.name === 'a1.png'), 'a1 highlighted');
      await pot().treeClickFolder(tree.rootA);
      await waitImage();
      s = await snap();
      assert(s.folder === tree.rootA && s.name === 'pic1.png', 'folder click enters rootA');
      pot().treeSetSearch('b1');
      await waitUntil(() => pot().tree().flat.some((r) => r.name === 'b1.png'), 6000, 'search auto-load sub2');
      t = pot().tree();
      assert(!t.flat.some((r) => r.kind === 'image' && r.name === 'a1.png'), 'search filters');
      pot().treeSetSearch('');
      await sleep(80);
      t = pot().tree();
      assert(t.flat.some((r) => r.name === 'sub1'), 'search cleared');
      pot().treeClickSort();
      await sleep(80);
      t = pot().tree();
      assert(t.sortMode === 'name-desc', 'sort name-desc');
      const ord = t.flat.filter((r) => r.kind === 'image' && r.name.indexOf('pic') === 0).map((r) => r.name);
      assert(ord[0] === 'pic2.png', 'desc order ' + JSON.stringify(ord));
      pot().treeClickSort(); pot().treeClickSort(); pot().treeClickSort();
      await sleep(120);
      t = pot().tree();
      assert(t.sortMode === 'name-asc', 'sort restored');
      await pot().treeClickFolder(tree.sub2);
      await waitImage();
      s = await snap();
      assert(s.folder === tree.sub2 && s.name === 'b1.png', 'enter sub2');
      await pot().treeClickRemove();
      await waitImage();
      await sleep(120);
      t = pot().tree();
      assert(!t.flat.some((r) => r.kind === 'folder' && r.name === 'sub2'), 'sub2 removed from tree');
      assert(t.hidden.length > 0, 'hidden recorded');
      s = await snap();
      assert(s.folder === tree.rootA, 'fallback to parent ' + s.folder);
      assert(await api.exists(tree.b1File), 'disk file kept');
      await pot().treeClickRemove();
      await waitImage();
      await sleep(120);
      t = pot().tree();
      assert(!t.roots.some((r) => r.name === 'rootA'), 'rootA removed');
      s = await snap();
      assert(s.folder && s.folder.toLowerCase().indexOf('roota') === -1, 'fallback root');
      assert(await api.exists(tree.pic1), 'rootA disk kept');
      return { roots: pot().tree().roots.length };
    });

    await step('long_list_scroll', async () => {
      const listDir = cfg.longList;
      await pot().resetTreeRoots([listDir]);
      await waitImage();
      await sleep(120);
      const view = () => {
        const wrap = document.getElementById('playlist-wrap');
        const rect = wrap.getBoundingClientRect();
        const cur = wrap.querySelector('.pl-item.current');
        const cr = cur ? cur.getBoundingClientRect() : null;
        return {
          scrollTop: Math.round(wrap.scrollTop),
          currentIndex: cur ? Number(cur.dataset.index) : -1,
          currentVisible: !!(cr && cr.top >= rect.top - 1 && cr.bottom <= rect.bottom + 1),
          rows: wrap.querySelectorAll('.pl-item').length,
        };
      };
      let s = await snap();
      assert(s.count === 150, 'list size ' + s.count);
      document.getElementById('playlist-wrap').scrollTop = (1 + 89) * 28 - 220;
      document.getElementById('playlist-wrap').dispatchEvent(new Event('scroll'));
      await sleep(180);
      const before = view();
      assert(before.scrollTop > 1500, 'scrolled ' + before.scrollTop);
      const el = document.querySelector('#playlist .pl-item[data-index="89"]');
      assert(!!el, 'row 90 rendered');
      el.click();
      await waitImage();
      await sleep(220);
      s = await snap();
      const after = view();
      assert(s.index === 89, 'index 89');
      assert(after.currentIndex === 89 && after.currentVisible === true, 'row visible ' + JSON.stringify(after));
      assert(after.scrollTop >= before.scrollTop - 60, 'no jump to top ' + before.scrollTop + '->' + after.scrollTop);
      pot().key('End'); await waitImage(); await sleep(200);
      const vEnd = view();
      assert(vEnd.currentIndex === 149 && vEnd.currentVisible === true, 'End visible ' + JSON.stringify(vEnd));
      pot().key('Home'); await waitImage(); await sleep(200);
      const vHome = view();
      assert(vHome.currentIndex === 0 && vHome.currentVisible === true && vHome.scrollTop < 60, 'Home ' + JSON.stringify(vHome));
      return { before: before.scrollTop, after: after.scrollTop };
    });

    await step('playlist_sticky_folder', async () => {
      const wrap = document.getElementById('playlist-wrap');
      const probe = () => window.__pot.stickyProbe();
      const setScroll = async (top) => { wrap.scrollTop = top; wrap.dispatchEvent(new Event('scroll')); await sleep(180); };
      const assertSticky = (p, names, depths, tag) => {
        assert(p && p.exists === true, tag + ': sticky host exists');
        assert(p.hidden === false, tag + ': sticky visible ' + JSON.stringify({ hidden: p.hidden, rows: p.rows.map((r) => r.name) }));
        assert(p.rows.length === names.length, tag + ': sticky count ' + p.rows.length + ' expected ' + names.length + ' got ' + JSON.stringify(p.rows.map((r) => r.name)));
        assert(JSON.stringify(p.rows.map((r) => r.name)) === JSON.stringify(names), tag + ': sticky names ' + JSON.stringify(p.rows.map((r) => r.name)));
        assert(JSON.stringify(p.rows.map((r) => r.depth)) === JSON.stringify(depths), tag + ': sticky depths ' + JSON.stringify(p.rows.map((r) => r.depth)));
        assert(Math.abs(p.top - p.wrapTop) <= 1, tag + ': sticky top at wrap top ' + JSON.stringify({ top: p.top, wrapTop: p.wrapTop }));
        assert(p.height === names.length * 28, tag + ': sticky height ' + p.height);
        p.rows.forEach((r, k) => {
          assert(Math.abs(r.top - (p.wrapTop + k * 28)) <= 1, tag + ': row ' + k + ' stacked ' + JSON.stringify(r));
          assert(r.height === 28, tag + ': row height ' + r.height);
          assert(r.hasArrow === true, tag + ': sticky row has arrow ' + r.name);
          assert(r.bg && r.bg !== 'rgba(0, 0, 0, 0)' && r.bg !== 'transparent', tag + ': sticky row opaque bg ' + r.bg);
        });
        assert(p.rows.length <= 5, tag + ': sticky dom bounded ' + p.rows.length);
        assert(p.playlistRowsRendered <= 40, tag + ': virtual rows bounded ' + p.playlistRowsRendered);
        assert(p.normalDomRows === p.playlistRowsRendered, tag + ': normal dom rows match ' + JSON.stringify({ d: p.normalDomRows, r: p.playlistRowsRendered }));
      };
      const stickyRow = (name) => Array.prototype.find.call(document.querySelectorAll('#pl-sticky .pl-sticky-row'), (li) => li.querySelector('.pl-name').textContent === name);
      const flatNames = () => pot().tree().flat;
      const rowOf = (name, kind) => flatNames().findIndex((r) => r.kind === (kind || 'image') && r.name === name);
      const visibleNormalNames = () => Array.prototype.map.call(document.querySelectorAll('#playlist .pl-item .pl-name'), (el) => el.textContent);
      const detail = {};

      if (api.windowSetSize) { await api.windowSetSize(1280, 820); await sleep(420); }
      await pot().resetTreeRoots([cfg.sticky.root]);
      await waitImage();
      await sleep(180);
      let t = pot().tree();
      assert(t.roots.some((r) => r.name === 'root'), 'sticky root in tree');
      /* 打开 B 中图片（通过目录树「添加」定位并展开 root → A → B，再树内打开） */
      await pot().treeAdd(cfg.sticky.b);
      await pot().openFolder(cfg.sticky.b, { source: 'tree', collectAlbum: false });
      await waitImage();
      /* 回到列表顶部（树定位可能使滚动位置变化） */
      wrap.scrollTop = 0; wrap.dispatchEvent(new Event('scroll'));
      await sleep(180);
      let p = probe();
      assert(p.hidden === true && p.rows.length === 0, 'no sticky at list top ' + JSON.stringify(p));
      t = pot().tree();
      assert(t.flat.some((r) => r.kind === 'folder' && r.name === 'A' && r.expanded), 'A expanded');
      assert(t.flat.some((r) => r.kind === 'folder' && r.name === 'B' && r.expanded), 'B expanded');
      /* 1) 二级/三级链：滚到 B 深处 → root, A, B 依次吸顶 */
      const b30 = rowOf('b-030.png');
      assert(b30 > 0, 'b-030 row index ' + b30);
      await setScroll(4 + b30 * 28);
      p = probe();
      assertSticky(p, ['root', 'A', 'B'], [0, 1, 2], 'B-deep');
      const expectH = 4 + t.flat.length * 28 + 6;
      assert(Math.abs(p.wrapScrollHeight - expectH) <= 2, 'sticky overlay does not change scrollHeight: ' + JSON.stringify({ sh: p.wrapScrollHeight, expectH }));
      detail.level3 = { rows: p.rows.map((r) => r.name), top: p.top, wrapTop: p.wrapTop, height: p.height, rendered: p.playlistRowsRendered, scrollHeight: p.wrapScrollHeight };
      const namesAt1 = visibleNormalNames();
      const scroll1 = p.wrapScrollTop;
      /* 2) 继续滚动：吸顶链不变，下方普通行内容在变，scrollTop 正常变化 */
      await setScroll(4 + (b30 + 12) * 28);
      const p2 = probe();
      assertSticky(p2, ['root', 'A', 'B'], [0, 1, 2], 'B-deeper');
      assert(p2.wrapScrollTop > scroll1, 'scrollTop advanced ' + scroll1 + ' -> ' + p2.wrapScrollTop);
      const namesAt2 = visibleNormalNames();
      assert(JSON.stringify(namesAt1) !== JSON.stringify(namesAt2), 'normal rows changed while sticky stays');
      /* 3) 展开 C（root → A → B → C）：四级链堆叠 */
      await pot().treeAdd(cfg.sticky.c);
      await pot().openFolder(cfg.sticky.c, { source: 'tree', collectAlbum: false });
      await waitImage();
      await sleep(180);
      t = pot().tree();
      assert(t.flat.some((r) => r.kind === 'folder' && r.name === 'C' && r.expanded), 'C expanded');
      const c3 = rowOf('c-03.png');
      assert(c3 > 0, 'c-03 row ' + c3);
      await setScroll(4 + c3 * 28);
      p = probe();
      assertSticky(p, ['root', 'A', 'B', 'C'], [0, 1, 2, 3], 'C-deep');
      detail.level4 = { rows: p.rows.map((r) => r.name), depth: p.rows.map((r) => r.depth), height: p.height, rendered: p.playlistRowsRendered };
      /* 4) 另一个根区域：吸顶链切换；回到顶部消失 */
      await pot().treeAdd(cfg.sticky.other);
      await pot().openFolder(cfg.sticky.other, { source: 'tree', collectAlbum: false });
      await waitImage();
      await sleep(180);
      const z20 = rowOf('z-20.png');
      assert(z20 > 0, 'z-20 row ' + z20);
      await setScroll(4 + z20 * 28);
      p = probe();
      assertSticky(p, ['z-other'], [0], 'other-root');
      await setScroll(0);
      p = probe();
      assert(p.hidden === true && p.rows.length === 0, 'sticky hidden at top after switching root ' + JSON.stringify({ hidden: p.hidden, rows: p.rows.map((r) => r.name) }));
      detail.otherRoot = { rows: ['z-other'] };
      /* 5) 回到 C 深处：四级链恢复 */
      await setScroll(4 + c3 * 28);
      p = probe();
      assertSticky(p, ['root', 'A', 'B', 'C'], [0, 1, 2, 3], 'C-deep-again');
      /* 6) 搜索模式：使用过滤后的 flat，吸顶仍正确 */
      pot().treeSetSearch('b-');
      await sleep(260);
      t = pot().tree();
      assert(t.flat.filter((r) => r.kind === 'image').length >= 50, 'search matched B images ' + t.flat.length);
      await setScroll(4 + 30 * 28);
      p = probe();
      assertSticky(p, ['root', 'A', 'B'], [0, 1, 2], 'search');
      detail.search = { rows: p.rows.map((r) => r.name) };
      pot().treeSetSearch('');
      await sleep(260);
      await setScroll(4 + c3 * 28);
      p = probe();
      assertSticky(p, ['root', 'A', 'B', 'C'], [0, 1, 2, 3], 'after-clear-search');
      /* 7) 点击吸顶行名称进入目录（A） */
      const rowA = stickyRow('A');
      assert(rowA, 'sticky row A exists for click');
      rowA.querySelector('.pl-name').click();
      await waitUntil(async () => { const x = await snap(); return x.folder && x.folder.toLowerCase() === cfg.sticky.a.toLowerCase(); }, 6000, 'click sticky A enters folder');
      await waitImage();
      await sleep(180);
      let s = await snap();
      assert(s.folder.toLowerCase() === cfg.sticky.a.toLowerCase(), 'entered A from sticky: ' + s.folder);
      /* 8) 点击吸顶行箭头折叠 B：expanded 变化，吸顶链更新，滚动不跳回顶部 */
      await setScroll(4 + c3 * 28);
      p = probe();
      assertSticky(p, ['root', 'A', 'B', 'C'], [0, 1, 2, 3], 'before-collapse');
      const rowB = stickyRow('B');
      assert(rowB, 'sticky row B exists for collapse');
      rowB.querySelector('.pl-arrow').click();
      await sleep(320);
      t = pot().tree();
      const bRow = t.flat.find((r) => r.kind === 'folder' && r.name === 'B');
      assert(bRow && bRow.expanded === false, 'B collapsed via sticky arrow ' + JSON.stringify(bRow));
      assert(!t.flat.some((r) => r.kind === 'folder' && r.name === 'C'), 'C hidden after collapsing B');
      p = probe();
      assert(p.rows.every((r) => r.name !== 'B' && r.name !== 'C'), 'B/C removed from sticky after collapse ' + JSON.stringify(p.rows.map((r) => r.name)));
      assert(p.wrapScrollTop > 0, 'collapse keeps scroll position (not jump to top): ' + p.wrapScrollTop);
      detail.afterCollapse = { sticky: p.rows.map((r) => r.name), scrollTop: p.wrapScrollTop };
      /* 9) 恢复测试环境 */
      await pot().resetTreeRoots([cfg.sampleDir]);
      await waitImage();
      await sleep(120);
      return detail;
    });

    await step('video_mixed_list', async () => {
      if (!cfg.hasVideos) return { skipped: true, reason: cfg.videoError || 'no ffmpeg' };
      const M = cfg.mediaDir;
      await pot().resetTreeRoots([M]);
      await waitImage();
      let s = await snap();
      assert(s.count === 9, 'mixed count ' + s.count);
      assert(JSON.stringify(s.items) === JSON.stringify(cfg.mediaExpected), 'mixed order ' + JSON.stringify(s.items));
      assert(s.videoActive === false && s.treeRowCount >= 10, 'tree rows ' + s.treeRowCount);
      assert(s.name === '01-photo.png', 'first item image ' + s.name);
      /* 点击播放列表里的视频项（索引 1 = 02-clip.mp4） */
      pot().clickPlaylist(1);
      const v = await pot().waitVideo(15000);
      assert(v.ok && v.mode === 'native', 'mpv video ready ' + JSON.stringify(v));
      s = await snap();
      assert(s.videoEngine === 'mpv', 'video engine mpv ' + s.videoEngine);
      assert(s.videoActive && s.name === '02-clip.mp4' && s.videoWidth === 320 && s.videoHeight === 180, 'video meta ' + JSON.stringify({ name: s.name, w: s.videoWidth, h: s.videoHeight }));
      assert(s.videoDuration > 7.5 && s.videoDuration < 8.5, 'duration ' + s.videoDuration);
      assert(s.statusDims === '320×180' && s.statusVideo.indexOf('MP4') !== -1 && s.statusVideo.indexOf('硬解') !== -1, 'status ' + s.statusDims + ' | ' + s.statusVideo);
      assert(s.playlistCurrent === 1, 'playlist current ' + s.playlistCurrent);
      assert(s.bodyClasses.indexOf('video-mode') !== -1, 'video-mode class');
      await waitUntil(async () => (await snap()).subtitleCueCount > 0, 5000, 'external subtitle');
      s = await snap();
      assert(s.subtitleItems.indexOf('02-clip.srt') !== -1 && s.subtitleEnabled === true, 'subtitle item ' + JSON.stringify(s.subtitleItems));
      assert(s.subtitleLabel === '02-clip.srt', 'subtitle label ' + s.subtitleLabel);
      return { count: s.count, duration: s.videoDuration, subtitle: s.subtitleLabel };
    });

    await step('video_playback_controls', async () => {
      if (!cfg.hasVideos) return { skipped: true };
      /* 视频打开后会自动播放；若环境拦截了自动播放则按空格开始 */
      let s = await snap();
      if (!s.videoMuted) pot().toggleMute();
      s = await snap();
      assert(s.videoMuted === true, 'muted');
      if (s.videoPaused) pot().togglePlay();
      await sleep(300);
      try {
        await waitUntil(async () => (await snap()).videoCurrentTime > 0.35, 10000, 'playback progress');
      } catch (e) {
        throw new Error('playback progress; ' + JSON.stringify(window.__pot.videoState()) + ' snap=' + JSON.stringify({ paused: (await snap()).videoPaused, slideshow: (await snap()).slideshowActive }));
      }
      s = await snap();
      assert(s.videoPaused === false, 'playing');
      assert(s.progressText.indexOf(' / 0:08') !== -1, 'progress text ' + s.progressText);
      /* 暂停后时间不再前进 */
      pot().togglePlay();
      await waitUntil(async () => (await snap()).videoPaused === true, 3000, 'paused');
      await sleep(150);
      s = await snap();
      assert(s.videoPaused === true, 'paused');
      const p1 = s.videoCurrentTime;
      await sleep(500);
      s = await snap();
      assert(Math.abs(s.videoCurrentTime - p1) < 0.08, 'paused stays ' + p1 + '->' + s.videoCurrentTime);
      /* seek + 字幕随播放时间切换 */
      pot().videoSeek(4.2);
      await waitUntil(async () => { const x = await snap(); return Math.abs(x.videoCurrentTime - 4.2) < 0.45; }, 5000, 'seek 4.2');
      await sleep(150);
      s = await snap();
      assert(Math.abs(s.videoCurrentTime - 4.2) < 0.45, 'seek ' + s.videoCurrentTime);
      assert(s.subtitleVisible === false, 'no cue at 4.2s');
      pot().videoSeek(0.5);
      await waitUntil(async () => { const x = await snap(); return x.subtitleVisible === true && x.subtitleText.indexOf('第一句字幕') !== -1; }, 5000, 'cue1');
      s = await snap();
      assert(s.subtitleVisible === true && s.subtitleText.indexOf('第一句字幕') !== -1, 'cue1 ' + JSON.stringify(s.subtitleText));
      pot().videoSeek(2.2);
      await waitUntil(async () => { const x = await snap(); return x.subtitleVisible === true && x.subtitleText.indexOf('第二句') !== -1; }, 5000, 'cue2');
      s = await snap();
      assert(s.subtitleVisible === true && s.subtitleText.indexOf('第二句') !== -1, 'cue2 ' + JSON.stringify(s.subtitleText));
      /* 倍速 / 音量 / 静音 / 字幕开关 */
      pot().videoSpeed(2);
      s = await snap();
      assert(s.videoSpeed === 2, 'speed ' + s.videoSpeed);
      pot().videoSpeed(1);
      pot().videoVolume(60);
      s = await snap();
      assert(Math.abs(s.videoVolume - 60) <= 1, 'volume ' + s.videoVolume);
      pot().videoVolume(100);
      pot().toggleSubtitle();
      await sleep(150);
      s = await snap();
      assert(s.subtitleEnabled === false && s.subtitleVisible === false, 'sub off');
      pot().toggleSubtitle();
      await sleep(150);
      s = await snap();
      assert(s.subtitleEnabled === true, 'sub on');
      /* 续播记忆：停在 4.5s 切到图片再切回，应自动定位 */
      pot().videoSeek(4.5);
      await waitUntil(async () => { const x = await snap(); return Math.abs(x.videoCurrentTime - 4.5) < 0.5; }, 5000, 'seek 4.5');
      pot().loadImage(0);
      await waitImage();
      s = await snap();
      assert(s.videoActive === false, 'left video');
      pot().loadImage(1);
      const v = await pot().waitVideo(15000);
      assert(v.ok, 'reopen video');
      await waitUntil(async () => { const x = await snap(); return Math.abs(x.videoCurrentTime - 4.5) < 1.2; }, 6000, 'resume position');
      s = await snap();
      assert(Math.abs(s.videoCurrentTime - 4.5) < 1.2, 'resume position ' + s.videoCurrentTime);
      /* 播到结尾自动切到下一个（03-photo.png） */
      pot().videoSeek(7.85);
      s = await snap();
      if (s.videoPaused) pot().togglePlay();
      await waitUntil(async () => { const x = await snap(); return !x.videoActive && x.name === '03-photo.png'; }, 10000, 'auto next to image');
      s = await snap();
      if (s.slideshowActive) pot().cmd('toggleSlideshow');
      await sleep(120);
      s = await snap();
      assert(s.name === '03-photo.png' && s.slideshowActive === false, 'next image & slideshow off');
      return { ok: true };
    });

    await step('video_fit_window', async () => {
      if (!cfg.hasVideos) return { skipped: true };
      if (!api.windowSetSize) return { skipped: true };
      await api.windowSetSize(1280, 820);
      await sleep(420);
      if (!(await snap()).sidebarVisible) { pot().cmd('toggleSidebar'); await sleep(280); }
      await pot().openFolder(cfg.mediaDir);
      await waitImage();
      pot().loadImage(1);
      const v = await pot().waitVideo(15000);
      assert(v.ok && (v.mode === 'native' || v.mode === 'direct'), 'fit video ready ' + JSON.stringify(v));
      await waitUntil(async () => { const x = await snap(); return x.videoActive && x.videoWidth === 320 && x.videoHeight === 180; }, 6000, 'fit video 320x180 active');
      let s = await snap();
      if (!s.videoMuted) pot().toggleMute();
      s = await snap();
      if (s.videoPaused) pot().togglePlay();
      await waitUntil(async () => (await snap()).videoCurrentTime > 0.35, 10000, 'fit video playing');
      const frameOk = async (tag) => {
        let f = null;
        for (let i = 0; i < 30; i++) {
          f = await frameStats();
          if (f && !f.error && f.avgLuma > 8 && f.nonBlackRatio > 0.2) return f;
          await sleep(100);
        }
        throw new Error(tag + ' frame non-black ' + JSON.stringify(f));
      };
      const frame1 = await frameOk('fit');
      /* 点击视频区域（铺满后含黑边）仍切换播放/暂停 */
      let c0 = await snap();
      const paused0 = c0.videoPaused;
      document.getElementById('video').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      try { await waitUntil(async () => (await snap()).videoPaused !== paused0, 2500, 'click toggles pause'); } catch (e) { /* fallthrough to assertion */ }
      let c1 = await snap();
      assert(c1.videoPaused !== paused0, 'video click toggles playback ' + paused0 + '->' + c1.videoPaused);
      document.getElementById('video').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      try { await waitUntil(async () => (await snap()).videoPaused === paused0, 2500, 'click toggles back'); } catch (e) { /* fallthrough */ }
      let c2 = await snap();
      assert(c2.videoPaused === paused0, 'video click toggles back');
      if ((await snap()).videoPaused) { pot().togglePlay(); await sleep(200); }
      /* seek 后仍可播放且画面非黑 */
      pot().videoSeek(1.5);
      await waitUntil(async () => { const x = await snap(); return x.videoReady === true && Math.abs(x.videoCurrentTime - 1.5) < 0.8; }, 10000, 'fit video seek 1.5s');
      await sleep(180);
      const frameSeek = await frameOk('fit-seek');

      const fit = () => {
        const el = document.getElementById('video');
        const layer = document.getElementById('video-layer');
        const stage = document.getElementById('stage');
        const vr = el.getBoundingClientRect();
        const lr = layer.getBoundingClientRect();
        const sr = stage.getBoundingClientRect();
        const cs = getComputedStyle(el);
        const lcs = getComputedStyle(layer);
        const vw = el.videoWidth || 320;
        const vh = el.videoHeight || 180;
        const sc = Math.min(vr.width / vw, vr.height / vh);
        const cw = vw * sc;
        const ch = vh * sc;
        return {
          box: { x: +vr.left.toFixed(2), y: +vr.top.toFixed(2), w: +vr.width.toFixed(2), h: +vr.height.toFixed(2) },
          layer: { x: +lr.left.toFixed(2), y: +lr.top.toFixed(2), w: +lr.width.toFixed(2), h: +lr.height.toFixed(2) },
          stage: { x: +sr.left.toFixed(2), y: +sr.top.toFixed(2), w: +sr.width.toFixed(2), h: +sr.height.toFixed(2) },
          content: { x: +(vr.left + (vr.width - cw) / 2).toFixed(2), y: +(vr.top + (vr.height - ch) / 2).toFixed(2), w: +cw.toFixed(2), h: +ch.toFixed(2) },
          vw: vw, vh: vh, objectFit: cs.objectFit, display: cs.display, bg: cs.backgroundColor, layerBg: lcs.backgroundColor,
          innerW: window.innerWidth, innerH: window.innerHeight,
        };
      };
      const checkFit = (tag, info, opts) => {
        const o = opts || {};
        assert(info.objectFit === 'contain' && info.display === 'block', tag + ' object-fit/display ' + JSON.stringify({ f: info.objectFit, d: info.display }));
        assert(info.bg === 'rgb(0, 0, 0)' && info.layerBg === 'rgb(0, 0, 0)', tag + ' black bars/background ' + JSON.stringify({ bg: info.bg, lb: info.layerBg }));
        assert(info.vw === 320 && info.vh === 180, tag + ' intrinsic 320x180 ' + info.vw + 'x' + info.vh);
        assert(Math.abs(info.box.w - info.layer.w) <= 1.5 && Math.abs(info.box.h - info.layer.h) <= 1.5, tag + ' video box fills layer ' + JSON.stringify({ box: info.box, layer: info.layer }));
        assert(Math.abs(info.box.x - info.stage.x) <= 1.5 && Math.abs(info.box.y - info.stage.y) <= 1.5 && Math.abs(info.box.w - info.stage.w) <= 1.5 && Math.abs(info.box.h - info.stage.h) <= 1.5, tag + ' video box fills stage ' + JSON.stringify({ box: info.box, stage: info.stage }));
        assert(info.box.x >= -0.5 && info.box.y >= -0.5 && info.box.x + info.box.w <= info.innerW + 0.5 && info.box.y + info.box.h <= info.innerH + 0.5, tag + ' stage within window ' + JSON.stringify({ box: info.box, w: info.innerW, h: info.innerH }));
        const c = info.content, b = info.box;
        assert(Math.abs(c.w - c.h * info.vw / info.vh) <= 2, tag + ' content ratio 16:9 ' + JSON.stringify(c));
        assert(Math.abs(c.x - b.x - (b.x + b.w - (c.x + c.w))) <= 2 && Math.abs(c.y - b.y - (b.y + b.h - (c.y + c.h))) <= 2, tag + ' content centered ' + JSON.stringify({ c: c, b: b }));
        assert(c.w <= b.w + 0.5 && c.h <= b.h + 0.5, tag + ' content no overflow ' + JSON.stringify({ c: c, b: b }));
        assert(Math.abs(c.w - b.w) <= 2 || Math.abs(c.h - b.h) <= 2, tag + ' content hugs one axis (contain) ' + JSON.stringify({ c: c, b: b }));
        assert(c.x >= b.x - 0.5 && c.y >= b.y - 0.5 && c.x + c.w <= b.x + b.w + 0.5 && c.y + c.h <= b.y + b.h + 0.5, tag + ' content within box ' + JSON.stringify({ c: c, b: b }));
        if (o.minW) assert(c.w > 320 && c.h > 180 && c.w >= 480 && c.h >= 270, tag + ' content upscaled beyond intrinsic ' + JSON.stringify(c));
        if (o.within) assert(c.w <= o.within.w + 0.5 && c.h <= o.within.h + 0.5, tag + ' content within expected ' + JSON.stringify({ c: c, w: o.within }));
      };
      /* 几何验证阶段暂停播放，避免慢机器上 8 秒样片播放完毕自动切图导致布局测量失效 */
      if (!(await snap()).videoPaused) pot().togglePlay();
      await waitUntil(async () => (await snap()).videoPaused === true, 3000, 'fit geometry paused');
      const info1280 = fit();
      checkFit('1280x820', info1280, { minW: true });
      assert(info1280.innerW >= 1200, 'window 1280 applied ' + info1280.innerW);
      /* 放大窗口：画面随之变大，比例保持 */
      await api.windowSetSize(1600, 900);
      await sleep(450);
      let large = fit();
      if (large.innerW < 1400) {
        await api.windowSetSize(1366, 768);
        await sleep(450);
        large = fit();
      }
      checkFit('large', large, { minW: true });
      assert(large.content.w >= info1280.content.w + 20 || large.content.h >= info1280.content.h + 20, 'content grows with window ' + JSON.stringify({ a: info1280.content, b: large.content }));
      /* 缩小窗口：不溢出，比例保持 */
      await api.windowSetSize(400, 300);
      await sleep(420);
      const info400 = fit();
      checkFit('400x300', info400, {});
      assert(info400.innerW <= 460 && info400.innerH <= 360, 'window 400x300 applied ' + JSON.stringify({ w: info400.innerW, h: info400.innerH }));
      await api.windowSetSize(320, 200);
      await sleep(420);
      const info320 = fit();
      checkFit('320x200', info320, {});
      assert(info320.innerW <= 380 && info320.innerH <= 260, 'window 320x200 applied ' + JSON.stringify({ w: info320.innerW, h: info320.innerH }));
      assert(info320.content.w <= info400.content.w + 0.5 && info320.content.h <= info400.content.h + 0.5, 'content shrinks with window');
      /* 恢复 1280 后全屏适配 */
      await api.windowSetSize(1280, 820);
      await sleep(450);
      pot().setFullscreenUi(true);
      await sleep(420);
      let fs = await snap();
      assert(fs.bodyClasses.indexOf('fullscreen') !== -1, 'fullscreen class set');
      const infoFs = fit();
      checkFit('fullscreen', infoFs, { minW: true });
      assert(infoFs.content.w > info1280.content.w || infoFs.content.h > info1280.content.h, 'fullscreen content >= normal ' + JSON.stringify({ n: info1280.content, f: infoFs.content }));
      pot().setFullscreenUi(false);
      await sleep(420);
      const infoBack = fit();
      checkFit('after-fullscreen', infoBack, { minW: true });
      assert(Math.abs(infoBack.content.w - info1280.content.w) <= 2 && Math.abs(infoBack.content.h - info1280.content.h) <= 2, 'restore same fit ' + JSON.stringify({ a: info1280.content, b: infoBack.content }));
      /* 开关侧栏：宽度变化实时跟随 */
      let sb = await snap();
      if (!sb.sidebarVisible) { pot().cmd('toggleSidebar'); await sleep(320); }
      const infoSbOn = fit();
      checkFit('sidebar-on', infoSbOn, { minW: true });
      pot().cmd('toggleSidebar');
      await sleep(320);
      sb = await snap();
      assert(sb.sidebarVisible === false, 'sidebar hidden for fit test');
      const infoSbOff = fit();
      checkFit('sidebar-off', infoSbOff, { minW: true });
      assert(infoSbOff.content.w > infoSbOn.content.w || infoSbOff.content.h > infoSbOn.content.h, 'sidebar hide grows content ' + JSON.stringify({ on: infoSbOn.content, off: infoSbOff.content }));
      pot().cmd('toggleSidebar');
      await sleep(320);
      assert((await snap()).sidebarVisible === true, 'sidebar restored');
      const infoSbBack = fit();
      checkFit('sidebar-restored', infoSbBack, { minW: true });
      assert(Math.abs(infoSbBack.content.w - info1280.content.w) <= 2 && Math.abs(infoSbBack.content.h - info1280.content.h) <= 2, 'sidebar restored same fit ' + JSON.stringify({ a: info1280.content, b: infoSbBack.content }));
      /* 网格/图片切走再回视频：尺寸正确 */
      pot().cmd('toggleGrid');
      await sleep(320);
      const sg = await snap();
      assert(sg.view === 'grid' && getComputedStyle(document.getElementById('video-layer')).display === 'none', 'grid hides video layer');
      pot().cmd('toggleGrid');
      await sleep(320);
      assert((await snap()).view === 'single', 'grid off single');
      pot().loadImage(1);
      const v2 = await pot().waitVideo(15000);
      assert(v2.ok, 'video after grid ready');
      await sleep(200);
      const infoGrid = fit();
      checkFit('after-grid', infoGrid, { minW: true });
      assert(Math.abs(infoGrid.content.w - info1280.content.w) <= 2 && Math.abs(infoGrid.content.h - info1280.content.h) <= 2, 'after grid same fit ' + JSON.stringify({ a: info1280.content, b: infoGrid.content }));
      pot().loadImage(0);
      await waitImage();
      await sleep(160);
      const si = await snap();
      assert(si.videoActive === false && si.bodyClasses.indexOf('video-mode') === -1 && getComputedStyle(document.getElementById('video-layer')).display === 'none', 'image mode hides video layer');
      pot().loadImage(1);
      const v3 = await pot().waitVideo(15000);
      assert(v3.ok, 'video after image ready');
      await sleep(200);
      const infoImg = fit();
      checkFit('after-image', infoImg, { minW: true });
      assert(Math.abs(infoImg.content.w - info1280.content.w) <= 2 && Math.abs(infoImg.content.h - info1280.content.h) <= 2, 'after image same fit ' + JSON.stringify({ a: info1280.content, b: infoImg.content }));
      /* 清理：暂停并清除续播位置后回到图片，避免影响后续步骤的自动播放/海报/字幕 toast */
      if (!(await snap()).videoPaused) pot().togglePlay();
      pot().videoSeek(0);
      await waitUntil(async () => (await snap()).videoCurrentTime < 0.25, 3000, 'fit cleanup seek 0');
      await sleep(80);
      pot().loadImage(0);
      await waitImage();
      await pot().savePrefsNow();
      await sleep(120);
      return {
        intrinsic: '320x180', at1280: info1280.content, large: large.content, at400: info400.content, at320: info320.content,
        fullscreen: infoFs.content, sidebarOn: infoSbOn.content, sidebarOff: infoSbOff.content,
        frameLuma: frame1.avgLuma, seekLuma: frameSeek.avgLuma, innerLarge: [large.innerW, large.innerH],
      };
    });

    await step('wheel_volume_step', async () => {
      if (!cfg.hasVideos) return { skipped: true };
      try {
        await pot().openFolder(cfg.mediaDir);
        await waitImage();
        pot().loadImage(1);
        const v = await pot().waitVideo(15000);
        assert(v.ok, 'video ready for wheel volume');
        /* 等待外挂字幕自动加载及其 toast 完成，避免其晚于音量 HUD toast 覆盖断言 */
        await waitUntil(async () => {
          const x = await snap();
          return x.subtitleLabel === '02-clip.srt' && x.subtitleCueCount > 0 && x.toast.indexOf('已加载字幕') !== -1;
        }, 6000, 'subtitle auto-loaded toast before volume test');
        let s = await snap();
        if (s.videoMuted) pot().toggleMute();
        pot().videoVolume(50);
        await sleep(120);
        s = await snap();
        assert(Math.abs(s.videoVolume - 50) <= 1, 'base volume ' + s.videoVolume);
        /* 向上滚（deltaY<0）每次 +2%；向下滚每次 -2% */
        pot().wheel(-100);
        await sleep(90);
        s = await snap();
        assert(s.videoVolume === 52, 'wheel up +2 -> ' + s.videoVolume);
        assert(s.toast.indexOf('52%') !== -1, 'toast shows 52% -> ' + s.toast);
        pot().wheel(-100);
        await sleep(90);
        s = await snap();
        assert(s.videoVolume === 54, 'wheel up again -> ' + s.videoVolume);
        pot().wheel(100);
        await sleep(90);
        s = await snap();
        assert(s.videoVolume === 52, 'wheel down -2 -> ' + s.videoVolume);
        assert(s.toast.indexOf('52%') !== -1, 'toast shows 52% -> ' + s.toast);
        /* 上限 100 限制 */
        pot().videoVolume(99);
        await sleep(80);
        pot().wheel(-100);
        await sleep(90);
        s = await snap();
        assert(s.videoVolume === 100, 'upper clamp 100 -> ' + s.videoVolume);
        pot().wheel(-100);
        await sleep(90);
        s = await snap();
        assert(s.videoVolume === 100, 'stays 100 -> ' + s.videoVolume);
        /* 下限 0 限制 */
        pot().videoVolume(1);
        await sleep(80);
        pot().wheel(100);
        await sleep(90);
        s = await snap();
        assert(s.videoVolume === 0, 'lower clamp 0 -> ' + s.videoVolume);
        /* 静音时滚轮：从 0 起 +2% 并取消静音 */
        pot().toggleMute();
        await sleep(80);
        s = await snap();
        assert(s.videoMuted === true && s.videoVolume === 0, 'muted at 0');
        pot().wheel(-100);
        await sleep(90);
        s = await snap();
        assert(s.videoMuted === false && s.videoVolume === 2, 'muted wheel up unmutes to 2% -> ' + JSON.stringify({ muted: s.videoMuted, vol: s.videoVolume }));
        pot().videoVolume(100);
        await sleep(80);
        if (!(await snap()).videoPaused) pot().togglePlay();
        await sleep(120);
        pot().loadImage(0);
        await waitImage();
        return { step: 2, ok: true };
      } finally { await videoCleanup(); }
    });

    await step('video_remux_embedded_sub', async () => {
      if (!cfg.hasVideos) return { skipped: true };
      pot().loadImage(3);
      const v = await pot().waitVideo(30000);
      assert(v.ok && v.mode === 'native', 'mpv embedded ready ' + JSON.stringify(v));
      let s = await snap();
      assert(s.name === '04-remux.mkv' && s.videoEngine === 'mpv' && s.videoWidth === 320 && s.videoHeight === 180 && s.videoDuration > 2, 'embedded meta ' + JSON.stringify({ e: s.videoEngine, w: s.videoWidth, d: s.videoDuration }));
      await waitUntil(async () => (await snap()).subtitleItems.length >= 1, 5000, 'embedded subtitle track listed');
      assert(await pot().pickSubtitle('emb:0') === true, 'select embedded subtitle');
      await waitUntil(async () => { const x = await snap(); return x.subtitleLabel.length > 0 && x.subtitleCueCount >= 1; }, 5000, 'embedded subtitle selected');
      pot().videoSeek(0.5);
      await waitUntil(async () => { const x = await snap(); return x.subtitleVisible === true && x.subtitleText.indexOf('内嵌字幕') !== -1; }, 6000, 'embedded cue visible after seek');
      s = await snap();
      assert(s.subtitleVisible === true && s.subtitleText.indexOf('内嵌字幕') !== -1, 'embedded cue visible ' + JSON.stringify(s.subtitleText));
      pot().loadImage(0); await waitImage();
      const t0 = Date.now();
      pot().loadImage(3);
      const v2 = await pot().waitVideo(15000);
      const reopenMs = Date.now() - t0;
      assert(v2.ok && v2.mode === 'native', 'mpv reopen ' + JSON.stringify(v2));
      return { mode: v.mode, reopenMs: reopenMs, label: s.subtitleLabel };
    });

    await step('video_formats_transcode', async () => {
      if (!cfg.hasVideos) return { skipped: true };
      const detail = {};
      const items = [[4, '05-clip.webm'], [5, '06-legacy.avi'], [6, '07-clip.flv'], [7, '08-hevc.mkv']];
      for (const pair of items) {
        pot().loadImage(pair[0]);
        const v = await pot().waitVideo(30000);
        assert(v.ok && v.mode === 'native', pair[1] + ' mpv ready ' + JSON.stringify(v));
        let s = await snap();
        assert(s.name === pair[1] && s.videoEngine === 'mpv' && s.videoWidth > 0 && s.videoHeight > 0 && s.videoDuration > 1, pair[1] + ' meta ' + JSON.stringify({ e: s.videoEngine, w: s.videoWidth, d: s.videoDuration }));
        await waitUntil(async () => { const x = await snap(); return x.videoWidth > 0 && x.videoHwdec && x.videoHwdec !== 'pending'; }, 5000, pair[1] + ' hwdec');
        s = await snap();
        detail[pair[1]] = { engine: s.videoEngine, hwdec: s.videoHwdec };
        if (pair[0] === 7) {
          await waitUntil(async () => (await snap()).subtitleItems.some((n) => String(n).indexOf('08-hevc.srt') !== -1), 5000, 'hevc subtitle found');
        }
      }
      let s = await snap();
      if (!s.videoMuted) pot().toggleMute();
      s = await snap();
      if (s.videoPaused) pot().togglePlay();
      await waitUntil(async () => (await snap()).videoCurrentTime > 0.25, 10000, 'mpv mixed playback');
      s = await snap();
      detail.hevc = { d7: s.videoHwdec, sub: s.subtitleItems };
      if (!s.videoPaused) pot().togglePlay();
      await sleep(100);
      pot().key('ArrowDown');
      await waitImage();
      s = await snap();
      assert(!s.videoActive && s.name === '09-last.png', 'down key switches to next image ' + s.name);
      pot().key('ArrowUp');
      let v = await pot().waitVideo(15000);
      assert(v.ok && v.mode === 'native', 'up key back to video ' + JSON.stringify(v));
      pot().cmd('toggleGrid');
      await sleep(250);
      s = await snap();
      assert(s.view === 'grid' && s.gridCells > 0, 'grid with videos');
      const vcells = document.querySelectorAll('#grid-list .grid-thumb.video-thumb').length;
      assert(vcells >= 1, 'video grid placeholders ' + vcells);
      pot().cmd('toggleGrid');
      await sleep(180);
      pot().loadImage(0);
      await waitImage();
      s = await snap();
      assert(s.videoActive === false && s.name === '01-photo.png' && s.imageState === 'ready', 'back to image');
      await pot().openFolder(cfg.longList);
      await waitImage();
      return detail;
    });

    await step('hevc_mp4_transcode', async () => {
      if (!cfg.hasHevc) return { skipped: true, reason: cfg.hevcError || 'no ffmpeg' };
      try {
        await pot().openFolder(cfg.hevcDir);
        await waitImage();
        let s = await snap();
        assert(s.count === 5 && JSON.stringify(s.items) === JSON.stringify(cfg.hevcExpected), 'hevc dir items ' + JSON.stringify(s.items));
        const detail = {};
        const checkClip = async (idx, name) => {
          pot().loadImage(idx);
          const v = await pot().waitVideo(25000);
          assert(v.ok && v.mode === 'native', name + ' ready ' + JSON.stringify(v));
          await waitUntil(async () => { const x = await snap(); return x.name === name && x.videoEngine === 'mpv' && x.videoWidth === 1280 && x.videoHeight > 0 && x.videoDuration > 1 && x.videoHwdec && x.videoHwdec.indexOf('d3d11') !== -1; }, 8000, name + ' state/hwdec');
          let x = await snap();
          if (!x.videoMuted) pot().toggleMute();
          x = await snap();
          if (x.videoPaused) pot().togglePlay();
          await waitUntil(async () => (await snap()).videoCurrentTime > 0.3, 10000, name + ' playback');
          let f = null;
          for (let i = 0; i < 25; i++) {
            f = await frameStats(name);
            if (f && f.ok && f.avgLuma > 8 && f.nonBlackRatio > 0.2) break;
            await sleep(100);
          }
          assert(f && f.ok && f.avgLuma > 8 && f.nonBlackRatio > 0.2, name + ' frame not black ' + JSON.stringify(f));
          pot().videoSeek(1.2);
          await waitUntil(async () => { const y = await snap(); return Math.abs(y.videoCurrentTime - 1.2) < 0.8; }, 6000, name + ' seek');
          let f2 = null;
          for (let i = 0; i < 20; i++) {
            f2 = await frameStats(name + 's');
            if (f2 && f2.ok && f2.avgLuma > 8) break;
            await sleep(100);
          }
          assert(f2 && f2.ok && f2.avgLuma > 8, name + ' frame after seek not black ' + JSON.stringify(f2));
          if (!(await snap()).videoPaused) pot().togglePlay();
          await sleep(80);
          return { engine: x.videoEngine, hwdec: x.videoHwdec, luma: f.avgLuma, seekLuma: f2.avgLuma };
        };
        detail.hvc1 = await checkClip(1, '02-hevc-hvc1.mp4');
        detail.main10 = await checkClip(2, '03-hevc-main10.mp4');
        detail.hev1 = await checkClip(3, '04-hevc-hev1.mov');
        pot().loadImage(0);
        await waitImage();
        s = await snap();
        assert(!s.videoActive && s.name === '01-photo.png', 'back to image');
        return detail;
      } finally { await videoCleanup(); }
    });

    await step('hevc_hwdec', async () => {
      if (!cfg.hasHevc) return { skipped: true, reason: cfg.hevcError || 'no ffmpeg' };
      try {
        await window.__pot.videoApi.clearMediaCache();
        await pot().openFolder(cfg.hevcDir);
        await waitImage();
        pot().loadImage(1);
        const t0 = Date.now();
        const v = await pot().waitVideo(25000);
        assert(v.ok && v.mode === 'native', 'hevc_hwdec ready ' + JSON.stringify(v));
        await waitUntil(async () => { const x = await snap(); return x.videoEngine === 'mpv' && x.videoHwdec && x.videoHwdec.indexOf('d3d11') !== -1 && x.videoWidth === 1280 && x.videoHeight === 720 && x.videoDuration > 2.5 && x.videoDuration < 3.5; }, 8000, 'hevc hwdec state');
        let s = await snap();
        assert(s.statusVideo.indexOf('硬解 ' + s.videoHwdec) !== -1 && s.statusVideo.indexOf('转码') === -1, 'native status shows 硬解: ' + s.statusVideo);
        assert(document.getElementById('st-video').title.indexOf('硬解 ' + s.videoHwdec) !== -1, 'status title shows 硬解 name');
        if (!s.videoMuted) pot().toggleMute();
        s = await snap();
        if (s.videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoCurrentTime > 0.3, 10000, 'hevc_hwdec playback progress');
        let frame = null;
        for (let i = 0; i < 25; i++) {
          frame = await frameStats('hevc');
          if (frame && frame.ok && frame.avgLuma > 8 && frame.nonBlackRatio > 0.2) break;
          await sleep(100);
        }
        assert(frame && frame.ok && frame.avgLuma > 8 && frame.nonBlackRatio > 0.2, 'hevc_hwdec frame non-black ' + JSON.stringify(frame));
        pot().videoSeek(1.5);
        await waitUntil(async () => { const x = await snap(); return Math.abs(x.videoCurrentTime - 1.5) < 0.8; }, 8000, 'hevc_hwdec seek 1.5s');
        let frame2 = null;
        for (let i = 0; i < 20; i++) {
          frame2 = await frameStats('hevc-s');
          if (frame2 && frame2.ok && frame2.avgLuma > 8) break;
          await sleep(100);
        }
        assert(frame2 && frame2.ok && frame2.avgLuma > 8, 'hevc_hwdec seek frame non-black ' + JSON.stringify(frame2));
        s = await snap();
        return { engine: s.videoEngine, hwdec: s.videoHwdec, firstMs: Date.now() - t0, frameLuma: frame.avgLuma, seekLuma: frame2.avgLuma, status: s.statusVideo };
      } finally { await videoCleanup(); }
    });

    await step('mpv_native_4k', async () => {
      if (!cfg.hasMpv4k) return { skipped: true, reason: cfg.mpv4kError || 'no 4k fixture' };
      try {
        await window.__pot.videoApi.clearMediaCache();
        await pot().openFolder(cfg.mpv4kDir);
        await waitImage();
        const t0 = Date.now();
        pot().loadImage(0);
        const v = await pot().waitVideo(15000);
        const firstMs = Date.now() - t0;
        assert(v.ok && v.mode === 'native', '4k mpv ready ' + JSON.stringify(v));
        await waitUntil(async () => { const x = await snap(); return x.videoEngine === 'mpv' && x.videoWidth === 3840 && x.videoHeight === 2160 && x.videoDuration > 0.9 && x.videoDuration < 1.6 && x.videoHwdec && x.videoHwdec.indexOf('d3d11') !== -1; }, 8000, '4k state/hwdec');
        let s = await snap();
        const hwdec = s.videoHwdec;
        assert(firstMs <= 1500, '4k first frame <=1500ms, got ' + firstMs);
        assert(s.videoMode === 'native' && s.videoStreaming === false && s.videoConverting === false, '4k native no transcode');
        assert(/HEVC|H\.26[45]/i.test(s.statusVideo) && s.statusVideo.indexOf('硬解 ' + hwdec) !== -1 && s.statusVideo.indexOf('转码') === -1, '4k status ' + s.statusVideo);
        if (!s.videoMuted) pot().toggleMute();
        s = await snap();
        if (s.videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoCurrentTime > 0.2, 8000, '4k playback');
        let f = null;
        for (let i = 0; i < 25; i++) {
          f = await frameStats('4k');
          if (f && f.ok && f.avgLuma > 8 && f.nonBlackRatio > 0.2) break;
          await sleep(100);
        }
        assert(f && f.ok && f.avgLuma > 8 && f.nonBlackRatio > 0.2, '4k frame nonblack ' + JSON.stringify(f));
        pot().togglePlay();
        await sleep(120);
        pot().videoSeek(0.5);
        await waitUntil(async () => { const x = await snap(); return Math.abs(x.videoCurrentTime - 0.5) < 0.5; }, 6000, '4k seek');
        let f2 = null;
        for (let i = 0; i < 20; i++) {
          f2 = await frameStats('4k-s');
          if (f2 && f2.ok && f2.avgLuma > 8) break;
          await sleep(100);
        }
        assert(f2 && f2.ok && f2.avgLuma > 8, '4k seek frame nonblack ' + JSON.stringify(f2));
        const cacheFiles = await window.__pot.videoApi.clearMediaCache();
        assert(cacheFiles === 0, 'mpv 4k must not write media-cache files, got ' + cacheFiles);
        if (!(await snap()).videoPaused) pot().togglePlay();
        await sleep(100);
        pot().loadImage(0);
        await waitImage();
        return { firstMs, hwdec, w: s.videoWidth, h: s.videoHeight, duration: s.videoDuration, frameLuma: f.avgLuma, seekLuma: f2.avgLuma, cacheFiles, status: s.statusVideo };
      } finally { await videoCleanup(); }
    });

    await step('hevc_88s_stream_bench', async () => {
      if (!cfg.hasBench) return { skipped: true, reason: cfg.benchError || 'no bench fixture' };
      try {
        await window.__pot.videoApi.clearMediaCache();
        await pot().openFolder(cfg.benchDir);
        await waitImage();
        let s = await snap();
        assert(s.count === 2 && s.items[1] === 'hevc-88s.mp4', 'bench dir ' + JSON.stringify(s.items));
        const t0 = Date.now();
        pot().loadImage(1);
        const v = await pot().waitVideo(20000);
        const firstMs = Date.now() - t0;
        assert(v.ok && v.mode === 'native', 'hevc88 mpv ready ' + JSON.stringify(v));
        await waitUntil(async () => { const x = await snap(); return x.videoEngine === 'mpv' && x.videoWidth === 1280 && x.videoHeight === 720 && x.videoDuration > 85 && x.videoDuration < 91 && x.videoHwdec && x.videoHwdec.indexOf('d3d11') !== -1; }, 6000, 'hevc88 state');
        s = await snap();
        const hwdec = s.videoHwdec;
        assert(firstMs <= 1500, 'hevc88 first frame must be <=1500ms, got ' + firstMs);
        assert(s.videoStreaming === false && s.videoConverting === false, 'mpv does not transcode/stream');
        if (!s.videoMuted) pot().toggleMute();
        s = await snap();
        if (s.videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoCurrentTime > 0.3, 10000, 'hevc88 playback progress');
        let frame = null;
        for (let i = 0; i < 25; i++) {
          frame = await frameStats('hevc88');
          if (frame && frame.ok && frame.avgLuma > 8 && frame.nonBlackRatio > 0.2) break;
          await sleep(100);
        }
        assert(frame && frame.ok && frame.avgLuma > 8 && frame.nonBlackRatio > 0.2, 'hevc88 frame not black ' + JSON.stringify(frame));
        /* 暂停冻结 */
        pot().togglePlay();
        await waitUntil(async () => (await snap()).videoPaused === true, 3000, 'hevc88 paused');
        await sleep(120);
        s = await snap();
        assert(s.videoPaused === true, 'hevc88 paused');
        const p1 = s.videoCurrentTime;
        await sleep(350);
        s = await snap();
        assert(Math.abs(s.videoCurrentTime - p1) < 0.15, 'hevc88 paused frozen ' + p1 + '->' + s.videoCurrentTime);
        /* seek 5s */
        pot().videoSeek(5.0);
        await waitUntil(async () => { const x = await snap(); return Math.abs(x.videoCurrentTime - 5.0) < 0.8; }, 8000, 'hevc88 seek 5s');
        let frame2 = null;
        for (let i = 0; i < 20; i++) {
          frame2 = await frameStats('hevc88-5');
          if (frame2 && frame2.ok && frame2.avgLuma > 8) break;
          await sleep(80);
        }
        assert(frame2 && frame2.ok && frame2.avgLuma > 8, 'hevc88 seek frame not black ' + JSON.stringify(frame2));
        /* seek 40s / 60s */
        if (s.videoPaused === false) { /* already paused */ }
        pot().videoSeek(40);
        await waitUntil(async () => { const x = await snap(); return Math.abs(x.videoCurrentTime - 40) < 1.2; }, 8000, 'hevc88 seek 40s');
        let frame3 = null;
        for (let i = 0; i < 20; i++) {
          frame3 = await frameStats('hevc88-40');
          if (frame3 && frame3.ok && frame3.avgLuma > 8) break;
          await sleep(80);
        }
        assert(frame3 && frame3.ok && frame3.avgLuma > 8, 'hevc88 frame at 40s not black ' + JSON.stringify(frame3));
        /* 再次打开（mpv 秒开） */
        pot().loadImage(0);
        await waitImage();
        const t1 = Date.now();
        pot().loadImage(1);
        const v2 = await pot().waitVideo(10000);
        const reopenMs = Date.now() - t1;
        assert(v2.ok && v2.mode === 'native', 'hevc88 reopen ' + JSON.stringify(v2));
        await waitUntil(async () => { const x = await snap(); return x.videoDuration > 85; }, 4000, 'hevc88 reopen duration');
        pot().videoSeek(60);
        await waitUntil(async () => { const x = await snap(); return Math.abs(x.videoCurrentTime - 60) < 1.2; }, 8000, 'hevc88 seek 60s');
        if (!(await snap()).videoPaused) pot().togglePlay();
        await sleep(100);
        pot().loadImage(0);
        await waitImage();
        const cacheFiles = await window.__pot.videoApi.clearMediaCache();
        assert(cacheFiles === 0, 'mpv must not write media cache files, got ' + cacheFiles);
        return { firstMs, hwdec, doneMs: 0, reopenMs, frameLuma: frame.avgLuma, seek5Luma: frame2.avgLuma, seek40Luma: frame3.avgLuma, cacheFiles };
      } finally { await videoCleanup(); }
    });

    await step('ts_variants', async () => {
      if (!cfg.hasTs) return { skipped: true, reason: cfg.tsError || 'no ffmpeg' };
      try {
        await pot().resetTreeRoots([cfg.tsDir]);
        await waitImage();
        let s = await snap();
        assert(s.count === 11, 'ts dir count ' + s.count);
        await sleep(150);
        const videoIcons = document.querySelectorAll('#playlist .pl-icon.video').length;
        assert(videoIcons >= 5, 'ts icons in tree ' + videoIcons);
        const detail = {};
        const play = async (idx, expectMode, name, maxDur, minDur) => {
          expectMode = null; /* v3.0.0: mpv native path, no transcode/remux modes */
          pot().loadImage(idx);
          const v = await pot().waitVideo(60000);
          assert(v.ok, name + ' ready ' + JSON.stringify(v));
          let x = await snap();
          assert(x.name === name, name + ' name ' + x.name);
          assert(x.videoWidth > 0 && x.videoHeight > 0, name + ' dims ' + x.videoWidth + 'x' + x.videoHeight);
          assert(x.videoEngine === 'mpv' && x.videoMode === 'native', name + ' engine mpv ' + x.videoEngine + '/' + x.videoMode);
          if (maxDur) assert(x.videoDuration <= maxDur, name + ' duration too long ' + x.videoDuration);
          if (minDur) assert(x.videoDuration >= minDur, name + ' duration too short ' + x.videoDuration);
          if (!x.videoMuted) pot().toggleMute();
          x = await snap();
          if (x.videoPaused) pot().togglePlay();
          await waitUntil(async () => (await snap()).videoCurrentTime > 0.5, 12000, name + ' progress');
          let f = null;
          for (let k = 0; k < 20; k++) {
            f = await frameStats();
            if (f && !f.error && f.avgLuma > 8 && f.nonBlackRatio > 0.2) break;
            await sleep(120);
          }
          assert(f && !f.error && f.avgLuma > 8 && f.nonBlackRatio > 0.2, name + ' not black ' + JSON.stringify(f));
          detail[name] = { mode: x.videoMode, w: x.videoWidth, h: x.videoHeight, dur: x.videoDuration, luma: f.avgLuma };
          x = await snap();
          if (!x.videoPaused) pot().togglePlay();
          await sleep(120);
          return x;
        };
        /* 用户文件同规格：720x960 竖屏 H.264 High + AAC(ADTS)，时长应≈12s（起始 PTS 偏移已归一化） */
        await play(1, null, '02-userlike.ts', 14, 10);
        let s2 = await snap();
        assert(Math.abs(s2.videoDuration - 12) <= 1.5, 'userlike duration ' + s2.videoDuration);
        pot().videoSeek(5.0);
        await waitUntil(async () => { const x = await snap(); return x.videoReady === true && Math.abs(x.videoCurrentTime - 5.0) < 0.9; }, 9000, 'userlike seek 5s');
        s2 = await snap();
        detail.userlikeSeek = s2.videoCurrentTime;
        /* HEVC TS → 转码 */
        await play(2, 'transcode', '03-hevc.ts', 5, 1.5);
        /* MPEG-2 + AC3 → 转码 */
        await play(3, 'transcode', '04-mpeg2-ac3.ts', 5, 1.5);
        /* H.264 + MP2 → 流拷贝视频 + 音频重编码 */
        await play(4, null, '05-h264-mp2.ts', 5, 1.5);
        /* H.264 + AC3 → 转码 */
        await play(5, 'transcode', '06-h264-ac3.ts', 5, 1.5);
        /* AVCHD .m2ts / .mts */
        await play(6, null, '07-avchd.m2ts', 5, 1.5);
        await play(7, null, '08-avchd.mts', 5, 1.5);
        /* 起始 PTS 偏移 120s：时长应≈3s 而不是 123s */
        await play(8, null, '09-offset.ts', 6, 2);
        const so = await snap();
        assert(so.videoDuration <= 6, 'offset ts duration must be normalized, got ' + so.videoDuration);
        detail.offsetDuration = so.videoDuration;
        /* 时间戳不连续（两段拼接）TS：可播放且画面非黑 */
        await play(9, null, '10-discont.ts', 70, 1.5);
        /* 损坏 TS：给出错误提示且不崩溃 */
        pot().loadImage(10);
        const vb = await pot().waitVideo(12000);
        assert(vb.ok === false, 'broken ts should fail: ' + JSON.stringify(vb));
        await waitUntil(async () => !!(await snap()).videoError, 5000, 'broken ts error message');
        const sb = await snap();
        assert(!!sb.videoError, 'broken ts error message missing');
        detail.broken = sb.videoError;
        /* 重命名 / 搜索 对 .ts 生效 */
        pot().loadImage(1);
        await pot().waitVideo(30000);
        /* 通过重命名弹窗改 .ts 文件名（走 UI 路径，状态会同步刷新） */
        pot().cmd('rename');
        await waitUntil(async () => (await snap()).modalVisible === true, 4000, 'rename modal');
        window.__pot.setRenameValue('02-renamed.ts');
        window.__pot.clickModalButton('rename-ok');
        await waitUntil(async () => (await snap()).name === '02-renamed.ts', 8000, 'ts renamed');
        let s3 = await snap();
        assert(s3.name === '02-renamed.ts', 'renamed name ' + s3.name);
        assert(s3.videoActive === true || s3.imageState !== 'error', 'ts still playable after rename ' + s3.imageState);
        pot().cmd('rename');
        await waitUntil(async () => (await snap()).modalVisible === true, 4000, 'rename modal 2');
        window.__pot.setRenameValue('02-userlike.ts');
        window.__pot.clickModalButton('rename-ok');
        await waitUntil(async () => (await snap()).name === '02-userlike.ts', 8000, 'ts renamed back');
        pot().treeSetSearch('hevc');
        await sleep(300);
        s3 = await snap();
        assert(s3.searchQuery === 'hevc' && s3.treeRowCount >= 2, 'ts search rows ' + s3.treeRowCount);
        pot().treeSetSearch('');
        await sleep(220);
        pot().loadImage(0);
        await waitImage();
        s3 = await snap();
        assert(!s3.videoActive && s3.name === '01-photo.png', 'back to image');
        return detail;
      } finally { await videoCleanup(); }
    });

    async function audioCleanup() {
      try {
        const st = await snap();
        if (st.videoActive || st.slideshowActive) {
          if (st.slideshowActive) pot().cmd('toggleSlideshow');
          await sleep(80);
          await pot().openFolder(cfg.longList);
          await waitImage();
          const st2 = await snap();
          if (st2.slideshowActive) pot().cmd('toggleSlideshow');
        }
      } catch (e) { /* ignore */ }
    }

    await step('audio_mixed_list', async () => {
      if (!cfg.hasAudio) return { skipped: true, reason: cfg.audioError || 'no ffmpeg' };
      try {
        await pot().resetTreeRoots([cfg.audioDir]);
        await waitImage();
        let s = await snap();
        assert(s.count === 11, 'audio mixed count ' + s.count);
        assert(JSON.stringify(s.items) === JSON.stringify(cfg.audioExpected), 'audio mixed order ' + JSON.stringify(s.items));
        assert(s.name === '01-pic.png' && !s.audioActive, 'first is image');
        const audioIcons = document.querySelectorAll('#playlist .pl-icon.audio svg').length;
        assert(audioIcons >= 1, 'audio icon in playlist ' + audioIcons);
        /* 点击列表中的 mp3（索引 1） */
        pot().clickPlaylist(1);
        const v = await pot().waitVideo(15000);
        assert(v.ok && v.mode === 'direct', 'mp3 direct ' + JSON.stringify(v));
        await waitUntil(async () => (await snap()).audioTitle.length > 0, 4000, 'id3 meta loaded');
        s = await snap();
        assert(s.audioActive && s.audioLayerVisible && s.mediaKind === 'audio' && s.name === '02-song.mp3', 'audio active ' + JSON.stringify({ a: s.audioActive, l: s.audioLayerVisible, k: s.mediaKind, n: s.name }));
        assert(s.audioTitle === '夜曲测试' && s.audioArtist === '歌手A' && s.audioAlbum === '专辑X', 'id3 text ' + JSON.stringify({ t: s.audioTitle, ar: s.audioArtist, al: s.audioAlbum }));
        assert(s.audioCover === true, 'id3 cover art');
        assert(s.audioFormat === 'MP3' && s.audioSampleRate === 44100 && s.audioBitrateKbps >= 128, 'audio params ' + JSON.stringify({ f: s.audioFormat, sr: s.audioSampleRate, br: s.audioBitrateKbps }));
        assert(s.statusVideo.indexOf('MP3') !== -1 && s.statusVideo.indexOf('44.1kHz') !== -1 && s.statusVideo.indexOf('kbps') !== -1 && s.statusVideo.indexOf('音频') === -1, 'audio status simplified ' + s.statusVideo);
        assert(s.playlistCurrent === 1, 'playlist current ' + s.playlistCurrent);
        assert(s.videoDuration > 5.5 && s.videoDuration < 6.5, 'audio duration ' + s.videoDuration);
        assert(s.bodyClasses.indexOf('audio-mode') !== -1, 'audio-mode class');
        return { count: s.count, title: s.audioTitle, cover: s.audioCover };
      } finally { await audioCleanup(); }
    });

    await step('audio_playback_controls', async () => {
      if (!cfg.hasAudio) return { skipped: true };
      try {
        await pot().openFolder(cfg.audioDir);
        await waitImage();
        pot().loadImage(1);
        let v = await pot().waitVideo(15000);
        assert(v.ok, 'mp3 ready');
        let s = await snap();
        if (!s.videoMuted) pot().toggleMute();
        s = await snap();
        assert(s.videoMuted === true, 'muted');
        if (s.videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoCurrentTime > 0.4, 10000, 'audio playback progress');
        s = await snap();
        assert(s.videoPaused === false, 'audio playing');
        assert(s.progressText.indexOf(' / 0:06') !== -1, 'audio progress text ' + s.progressText);
        /* 暂停冻结 */
        pot().togglePlay();
        await sleep(200);
        s = await snap();
        assert(s.videoPaused === true, 'audio paused');
        const p1 = s.videoCurrentTime;
        await sleep(500);
        s = await snap();
        assert(Math.abs(s.videoCurrentTime - p1) < 0.06, 'paused stays ' + p1 + '->' + s.videoCurrentTime);
        /* seek */
        pot().videoSeek(4.0);
        await sleep(350);
        s = await snap();
        assert(Math.abs(s.videoCurrentTime - 4.0) < 0.5, 'audio seek ' + s.videoCurrentTime);
        /* 倍速 / 音量 */
        pot().videoSpeed(2);
        s = await snap();
        assert(s.videoSpeed === 2, 'audio speed ' + s.videoSpeed);
        pot().videoSpeed(1);
        pot().videoVolume(60);
        s = await snap();
        assert(Math.abs(s.videoVolume - 60) <= 1, 'audio volume ' + s.videoVolume);
        pot().videoVolume(100);
        /* 续播记忆：停在 3.6s 切到图片再回来 */
        pot().videoSeek(3.6);
        await sleep(300);
        pot().loadImage(0);
        await waitImage();
        s = await snap();
        assert(s.videoActive === false && s.name === '01-pic.png', 'left audio');
        pot().loadImage(1);
        v = await pot().waitVideo(15000);
        assert(v.ok, 'reopen mp3');
        await sleep(450);
        s = await snap();
        assert(Math.abs(s.videoCurrentTime - 3.6) < 1.3, 'audio resume ' + s.videoCurrentTime);
        /* 播完自动下一首（03-voice.flac） */
        pot().videoSeek(Math.max(0, s.videoDuration - 0.15));
        s = await snap();
        if (s.videoPaused) pot().togglePlay();
        await waitUntil(async () => { const x = await snap(); return x.audioActive && x.name === '03-voice.flac'; }, 10000, 'auto next audio');
        v = await pot().waitVideo(10000);
        assert(v.ok, 'next audio ready');
        await waitUntil(async () => { const x = await snap(); return x.audioFormat === 'FLAC'; }, 4000, 'flac meta');
        s = await snap();
        assert(s.audioFormat === 'FLAC' && s.statusVideo.indexOf('FLAC') !== -1, 'flac next ' + s.statusVideo);
        return { ok: true };
      } finally { await audioCleanup(); }
    });

    await step('audio_formats_transcode', async () => {
      if (!cfg.hasAudio) return { skipped: true };
      try {
        await pot().openFolder(cfg.audioDir);
        await waitImage();
        const detail = {};
        /* 04 wav 直连 */
        pot().loadImage(3);
        let v = await pot().waitVideo(15000);
        assert(v.ok && v.mode === 'direct', 'wav direct ' + JSON.stringify(v));
        detail.wav = v.mode;
        /* 05 原始 aac → 内置 ffmpeg 转码为 mp3 */
        pot().loadImage(4);
        v = await pot().waitVideo(30000);
        assert(v.ok && v.mode === 'audio', 'aac transcode ' + JSON.stringify(v));
        let s = await snap();
        assert(s.name === '05-raw.aac' && s.statusVideo.indexOf('转码') !== -1, 'aac status ' + s.statusVideo);
        detail.aac = v.mode;
        /* 06 m4a 直连 */
        pot().loadImage(5);
        v = await pot().waitVideo(15000);
        assert(v.ok && v.mode === 'direct' && v.mode === 'direct', 'm4a direct ' + JSON.stringify(v));
        detail.m4a = v.mode;
        /* 05 转码产物再次打开命中缓存 */
        pot().loadImage(4);
        v = await pot().waitVideo(10000);
        assert(v.ok && v.mode === 'audio', 'aac reopen cached');
        detail.aacCached = true;
        /* 07 ogg 直连 */
        pot().loadImage(6);
        v = await pot().waitVideo(15000);
        assert(v.ok && v.mode === 'direct', 'ogg direct ' + JSON.stringify(v));
        detail.ogg = v.mode;
        /* 08 opus 直连 */
        pot().loadImage(7);
        v = await pot().waitVideo(15000);
        assert(v.ok && v.mode === 'direct', 'opus direct ' + JSON.stringify(v));
        detail.opus = v.mode;
        /* 09 wma → 转码为 mp3 并实际播放 */
        pot().loadImage(8);
        v = await pot().waitVideo(30000);
        assert(v.ok && v.mode === 'audio', 'wma transcode ' + JSON.stringify(v));
        s = await snap();
        assert(s.name === '09-legacy.wma' && s.statusVideo.indexOf('转码') !== -1, 'wma status ' + s.statusVideo);
        if (!s.videoMuted) pot().toggleMute();
        s = await snap();
        if (s.videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoCurrentTime > 0.3, 10000, 'wma transcoded playback');
        s = await snap();
        if (!s.videoPaused || s.slideshowActive) pot().togglePlay();
        await sleep(180);
        s = await snap();
        if (!s.videoPaused) pot().togglePlay();
        if (s.slideshowActive) pot().cmd('toggleSlideshow');
        await sleep(100);
        detail.wma = v.mode;
        /* 10 alac m4a → 转码（Chromium 不支持 ALAC） */
        pot().loadImage(9);
        v = await pot().waitVideo(30000);
        assert(v.ok && v.mode === 'audio', 'alac transcode ' + JSON.stringify(v));
        detail.alac = v.mode;
        /* 网格视图中的音频占位卡 */
        pot().cmd('toggleGrid');
        await sleep(260);
        s = await snap();
        assert(s.view === 'grid' && s.gridCells > 0, 'grid with audio');
        const acells = document.querySelectorAll('#grid-list .grid-thumb.audio-thumb').length;
        assert(acells >= 1, 'audio grid placeholders ' + acells);
        pot().cmd('toggleGrid');
        await sleep(200);
        /* ↓ 切到下一项图片 11-end.png */
        pot().loadImage(9);
        await pot().waitVideo(15000);
        pot().key('ArrowDown');
        await waitImage();
        s = await snap();
        assert(!s.videoActive && s.name === '11-end.png', 'down key to next image ' + s.name);
        await pot().openFolder(cfg.longList);
        await waitImage();
        return detail;
      } finally { await audioCleanup(); }
    });

    await step('grid_view', async () => {
      pot().cmd('toggleGrid');
      await sleep(250);
      let s = await snap();
      assert(s.view === 'grid' && s.gridCells > 0 && s.gridCells < 120, 'virtual grid cells ' + s.gridCells);
      const imgs = Array.from(document.querySelectorAll('#grid-list img'));
      await waitUntil(() => imgs.every((im) => im.getAttribute('src') && im.complete && im.naturalWidth > 0), 8000, 'thumbs');
      pot().key('ArrowRight');
      s = await snap();
      assert(s.gridSelected === 1, 'grid arrow');
      pot().key('Enter');
      await waitImage();
      s = await snap();
      assert(s.view === 'single' && s.index === 1, 'grid enter opens');
      pot().cmd('toggleGrid');
      await sleep(150);
      pot().clickGrid(5);
      await waitImage();
      s = await snap();
      assert(s.index === 5 && s.view === 'single', 'grid click');
      return { cells: s.gridCells };
    });

    await step('slideshow', async () => {
      pot().loadImage(0); await waitImage();
      pot().cmd('setInterval:2000');
      pot().key(' ');
      await sleep(300);
      let s = await snap();
      assert(s.slideshowActive === true, 'started');
      assert(parseFloat(s.progressWidth) > 0, 'progress moving ' + s.progressWidth);
      await sleep(1800);
      s = await snap();
      assert(s.index >= 1, 'auto advanced ' + s.index);
      pot().key(' ');
      s = await snap();
      assert(s.slideshowActive === false, 'paused');
      const frozen = s.progressWidth;
      await sleep(1200);
      s = await snap();
      assert(s.progressWidth === frozen && s.slideshowActive === false, 'frozen while paused');
      pot().cmd('setInterval:3000');
      return { advancedTo: s.index };
    });

    await step('rename_delete', async () => {
      await pot().openFolder(sampleDir, { source: 'external', collectAlbum: 'folder' });
      await waitImage();
      pot().loadImage(0); await waitImage();
      let s = await snap();
      const oldName = s.name;
      const target = 'renamed-测试.png';
      pot().cmd('rename');
      await sleep(80);
      s = await snap();
      assert(s.modalVisible && s.modalTitle === '重命名', 'rename modal');
      pot().setRenameValue('bad.txt');
      s = await snap();
      assert(s.modalError.indexOf('扩展名') !== -1 && s.modalButtons.find((b) => b.id === 'rename-ok').disabled, 'ext validation');
      pot().setRenameValue(target);
      await sleep(30);
      s = await snap();
      assert(!s.modalButtons.find((b) => b.id === 'rename-ok').disabled, 'valid enabled');
      pot().clickModalButton('rename-ok');
      await waitUntil(async () => { const x = await snap(); return !x.modalVisible && x.name === target; }, 6000, 'rename applied');
      await waitImage();
      s = await snap();
      assert(s.name === target && s.path.toLowerCase().endsWith(target.toLowerCase()), 'renamed state');
      assert((await api.exists(join(sampleDir, target))) && !(await api.exists(join(sampleDir, oldName))), 'disk renamed');
      assert(s.albumNames.indexOf(target) !== -1 && s.albumNames.indexOf(oldName) === -1, 'album renamed sync ' + JSON.stringify(s.albumNames.slice(0, 4)));
      pot().cmd('rename');
      await sleep(80);
      pot().setRenameValue(oldName);
      pot().clickModalButton('rename-ok');
      await waitUntil(async () => { const x = await snap(); return !x.modalVisible && x.name === oldName; }, 6000, 'renamed back');
      await waitImage();
      s = await snap();
      assert(s.albumNames.indexOf(oldName) !== -1 && s.albumNames.indexOf(target) === -1, 'album rename-back sync');

      /* 删除：取消保留 → 确认进回收站 */
      const delDir = cfg.delDir;
      await pot().openFolder(delDir, { source: 'external', collectAlbum: 'folder' });
      await waitImage();
      s = await snap();
      assert(s.count === 2, 'del fixture ' + s.count);
      const firstItem = s.name;
      const otherItem = s.items.find((n) => n !== firstItem);
      assert(s.albumNames.indexOf(firstItem) !== -1 && s.albumNames.indexOf(otherItem) !== -1, 'album collected del dir');
      pot().cmd('delete');
      await sleep(80);
      s = await snap();
      assert(s.modalVisible && s.modalTitle === '删除图片', 'confirm modal');
      pot().clickModalButton('modal-cancel');
      await sleep(120);
      s = await snap();
      assert(!s.modalVisible && s.count === 2 && (await api.exists(join(delDir, firstItem))), 'cancel keeps file');
      pot().cmd('delete');
      await sleep(80);
      pot().clickModalButton('modal-ok');
      await waitUntil(async () => { const x = await snap(); return x.count === 1; }, 10000, 'deleted');
      await waitImage();
      s = await snap();
      assert(!(await api.exists(join(delDir, firstItem))), 'file moved to recycle bin');
      assert(s.items[0] === otherItem && s.toast.indexOf('回收站') !== -1, 'list & toast');
      assert(s.albumNames.indexOf(firstItem) === -1 && s.albumNames.indexOf(otherItem) !== -1, 'album delete sync removed ' + firstItem);
      pot().cmd('delete');
      await sleep(80);
      pot().clickModalButton('modal-ok');
      await waitUntil(async () => { const x = await snap(); return x.count === 0; }, 10000, 'last deleted');
      s = await snap();
      assert(s.emptyVisible && s.emptyTitle === '该文件夹中没有图片', 'empty state');
      assert(s.albumNames.indexOf(otherItem) === -1, 'album delete sync removed last ' + otherItem);
      return { ok: true };
    });

    await step('album_cap', async () => {
      pot().setSideTab('album');
      await sleep(160);
      pot().setAlbumCap(8);
      await pot().openFolder(cfg.cap.dir, { source: 'external', collectAlbum: 'folder' });
      await waitImage();
      await sleep(180);
      let s = await snap();
      assert(s.albumCap === 8, 'album cap set ' + s.albumCap);
      assert(s.albumCount === 8 && s.albumBadge === '8', 'album capped to 8: ' + s.albumCount + ' badge ' + s.albumBadge);
      assert(s.toast.indexOf('最多保留 8 项') !== -1, 'cap toast ' + s.toast);
      assert(JSON.stringify(s.albumNames) === JSON.stringify(cfg.cap.expected.slice(4)), 'newest 8 kept ' + JSON.stringify(s.albumNames));
      assert(s.albumNames.indexOf('cap-01.png') === -1, 'oldest dropped');
      /* 再次访问同一目录不重复、不改变计数 */
      await pot().openFolder(cfg.cap.dir, { source: 'external', collectAlbum: 'folder' });
      await waitImage();
      await sleep(140);
      s = await snap();
      assert(s.albumCount === 8 && s.albumBadge === '8', 'reopen keeps cap ' + s.albumCount);
      const input = document.getElementById('tree-search');
      input.value = 'cap-12'; input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(220);
      const p = pot().albumProbe();
      assert(p.viewNames.length === 1 && p.viewNames[0] === 'cap-12.png', 'search on capped album ' + JSON.stringify(p.viewNames));
      input.value = ''; input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(220);
      pot().setAlbumCap(5000);
      pot().setSideTab('tree');
      await sleep(160);
      await pot().resetTreeRoots([cfg.sampleDir]);
      await waitImage();
      await sleep(120);
      return { capped: 8 };
    });

    await step('robustness', async () => {
      await pot().openFolder(corruptDir);
      const img = await waitImage().catch(() => ({ ok: false }));
      let s = await snap();
      assert(img.ok === false && s.imageState === 'error' && s.errorVisible === true, 'corrupt error state');
      const missing = await pot().openFolder(join(tmpDir, 'no-such-dir-xyz'));
      s = await snap();
      assert(missing === false && /无法|不存在|没有权限/.test(s.toast), 'missing folder toast ' + s.toast);
      const lp = await pot().openFolder(cfg.longPathDir);
      const lpImg = await waitImage();
      s = await snap();
      assert(lp === true && lpImg.ok && s.naturalW === 640 && s.naturalH === 480, 'long path open ' + JSON.stringify({ ok: lpImg.ok, w: s.naturalW }));
      /* 并发打开：后发起者胜出 */
      const race = await (async () => {
        const p1 = pot().openFolder(cfg.longPathDir);
        const p2 = pot().openFolder(sampleDir);
        await Promise.all([p1, p2]);
        await pot().waitImage().catch(() => {});
        const x = await snap();
        return x.folder;
      })();
      assert(race.toLowerCase() === sampleDir.toLowerCase(), 'latest wins ' + race);
      await pot().openFolder(sampleDir);
      await waitImage();
      return { ok: true };
    });

    await step('menus_dialogs', async () => {
      pot().openMenu('file');
      let items = pot().menuItems();
      assert(items.some((i) => i.label.indexOf('打开图片') === 0 && !i.disabled), 'file menu');
      pot().openMenu('view');
      items = pot().menuItems();
      assert(items.some((i) => i.label === '播放列表' && i.checked === '✓'), 'view menu');
      pot().openMenu('play');
      items = pot().menuItems();
      assert(items.some((i) => i.label === '3 秒' && i.checked === '✓'), 'interval checked');
      document.body.click();
      pot().cmd('shortcuts');
      await sleep(80);
      let s = await snap();
      assert(s.modalVisible && s.modalTitle === '快捷键说明', 'shortcuts modal');
      pot().key('Escape');
      await sleep(80);
      s = await snap();
      assert(!s.modalVisible, 'esc closes');
      pot().cmd('about');
      await sleep(80);
      s = await snap();
      assert(s.modalVisible && s.modalTitle.indexOf('关于') === 0, 'about modal');
      pot().clickModalButton && document.querySelector('#modal-root .modal-foot .btn').click();
      await sleep(80);
      s = await snap();
      assert(!s.modalVisible, 'about closed');
      return { ok: true };
    });

    await step('menu_dropdown', async () => {
      if (!api.windowSetSize) return { skipped: true };
      const keys = ['file', 'view', 'play', 'help'];
      const detail = {};
      const assertPanel = (p, tag) => {
        assert(p && p.open === true, tag + ': dropdown should be open ' + JSON.stringify(p));
        assert(p.parent === 'BODY', tag + ': dropdown must be portaled to BODY, got ' + p.parent);
        assert(p.position === 'fixed', tag + ': dropdown position fixed, got ' + p.position);
        assert(p.rect.w > 80 && p.rect.h > 20, tag + ': dropdown has size ' + JSON.stringify(p.rect));
        assert(p.inViewport === true, tag + ': dropdown rect must be fully inside viewport ' + JSON.stringify({ rect: p.rect, vw: p.vw, vh: p.vh }));
        assert(p.noClipX === true, tag + ': dropdown must not clip horizontally');
        assert(p.hitInMenu === true, tag + ': elementFromPoint top of dropdown must hit menu, got ' + p.hitTag);
        assert(p.hitCenterInMenu === true, tag + ': elementFromPoint center must hit menu, got ' + p.hitTag);
        assert(p.hitOverStage === false, tag + ': dropdown must not be covered by stage/img');
        assert(p.items.length >= 3, tag + ': menu item count ' + p.items.length);
      };
      const checkItems = async (tag, requireAllVisible) => {
        const p = pot().menuProbe();
        assertPanel(p, tag);
        if (requireAllVisible) assert(p.scrollableY === false, tag + ': normal window menu should fit without scrolling');
        for (const it of p.items) {
          const r = pot().menuScrollItem(it.label);
          assert(r && r.inPanel === true, tag + ': item must be inside panel ' + it.label + ' ' + JSON.stringify(r));
          assert(r.inViewport === true, tag + ': item must be inside viewport ' + it.label + ' ' + JSON.stringify(r));
          assert(r.hitItem === true, tag + ': elementFromPoint must hit item ' + it.label + ' got ' + r.hitTag);
          assert(r.hitOverStage === false, tag + ': item must not be covered by stage ' + it.label);
        }
        return p;
      };
      const openByButton = async (key) => {
        const bar = document.getElementById('menubar');
        const btn = document.querySelector('.menu[data-menu="' + key + '"] .menu-btn');
        assert(btn, 'menu button ' + key);
        const br = btn.getBoundingClientRect();
        const rr = bar.getBoundingClientRect();
        if (br.left < rr.left) bar.scrollLeft -= (rr.left - br.left + 2);
        else if (br.right > rr.right) bar.scrollLeft += (br.right - rr.right + 2);
        await sleep(60);
        btn.click();
        await sleep(90);
      };
      const closeAll = async () => {
        if (document.querySelector('.dropdown:not([hidden])')) document.body.click();
        await sleep(50);
      };
      const clickItem = async (tag, label) => {
        const r = pot().menuClickItem(label);
        assert(r && r.ok === true, tag + ': click item ' + label + ' -> ' + JSON.stringify(r));
        await sleep(70);
        assert(pot().menuProbe().open === false, tag + ': menu should close after clicking ' + label);
        return r;
      };

      await pot().openFolder(cfg.sampleDir);
      await waitImage();
      await api.windowSetSize(1280, 820);
      await sleep(520);

      /* ===== 常规尺寸：4 个菜单全部项可见、命中、可点 ===== */
      detail.normal = {};
      for (const key of keys) {
        await closeAll();
        await openByButton(key);
        const p = await checkItems('normal:' + key, true);
        assert(p.key === key, 'open key ' + key + ' got ' + p.key);
        if (key === 'view') {
          assert(p.items.some((i) => i.label === '播放列表' && i.checked === '✓'), 'view menu checked item');
        }
        if (key === 'play') {
          assert(p.items.some((i) => i.label === '3 秒' && i.checked === '✓'), 'play menu checked interval');
        }
        detail.normal[key] = { items: p.items.length, rect: [Math.round(p.rect.x), Math.round(p.rect.y), Math.round(p.rect.w), Math.round(p.rect.h)] };
      }

      /* 能点到菜单项（真实 elementFromPoint 命中后派发 click） */
      await closeAll();
      await openByButton('file');
      await clickItem('normal:file', '重命名…');
      await waitUntil(async () => { const x = await snap(); return x.modalVisible === true && x.modalTitle === '重命名'; }, 4000, 'file rename modal');
      pot().key('Escape');
      await waitUntil(async () => (await snap()).modalVisible === false, 4000, 'rename modal closed');

      await closeAll();
      await openByButton('view');
      await clickItem('normal:view', '缩略图网格');
      await waitUntil(async () => (await snap()).view === 'grid', 3000, 'view grid on');
      await closeAll();
      await openByButton('view');
      await clickItem('normal:view', '缩略图网格');
      await waitUntil(async () => (await snap()).view === 'single', 3000, 'view grid off');

      await closeAll();
      await openByButton('play');
      await clickItem('normal:play', '4 秒');
      await waitUntil(async () => (await snap()).slideshowInterval === 4000, 3000, 'interval 4000');
      await closeAll();
      await openByButton('play');
      await clickItem('normal:play', '3 秒');
      await waitUntil(async () => (await snap()).slideshowInterval === 3000, 3000, 'interval 3000');

      await closeAll();
      await openByButton('help');
      await clickItem('normal:help', '关于 PV LOOK');
      await waitUntil(async () => { const x = await snap(); return x.modalVisible === true && x.modalTitle.indexOf('关于') === 0; }, 4000, 'help about modal');
      pot().key('Escape');
      await waitUntil(async () => (await snap()).modalVisible === false, 4000, 'about modal closed');

      /* 菜单切换：只保留一个下拉、位置跟随新按钮 */
      await closeAll();
      await openByButton('file');
      assert(pot().menuProbe().key === 'file', 'file open before switch');
      const vbtn = document.querySelector('.menu[data-menu="view"] .menu-btn');
      const vbr = vbtn.getBoundingClientRect();
      vbtn.click();
      await sleep(90);
      const sw = pot().menuProbe();
      assert(sw.open === true && sw.key === 'view', 'switched to view menu: ' + JSON.stringify({ open: sw.open, key: sw.key }));
      assert(document.querySelectorAll('.dropdown:not([hidden])').length === 1, 'only one dropdown visible after switch');
      assert(Math.abs(sw.rect.x - vbr.left) <= 2, 'view dropdown aligned to view button: ' + JSON.stringify({ x: sw.rect.x, btn: vbr.left }));
      assert(sw.items.some((i) => i.label === '播放列表'), 'view items after switch');

      /* 关闭行为：点空白 / Esc / 滚动 / 滚轮 / 窗口尺寸变化 */
      document.body.click();
      await sleep(60);
      assert(pot().menuProbe().open === false, 'body click closes menu');
      await openByButton('file');
      pot().key('Escape');
      await sleep(60);
      assert(pot().menuProbe().open === false, 'Escape closes menu');
      await openByButton('file');
      window.dispatchEvent(new Event('scroll'));
      await sleep(60);
      assert(pot().menuProbe().open === false, 'scroll closes menu');
      await openByButton('file');
      pot().wheel(120);
      await sleep(60);
      assert(pot().menuProbe().open === false, 'wheel closes menu');
      pot().cmd('fit');
      await sleep(60);
      await openByButton('file');
      await api.windowSetSize(1000, 700);
      await sleep(420);
      assert(pot().menuProbe().open === false, 'window resize closes menu');
      await api.windowSetSize(1280, 820);
      await sleep(420);

      /* ===== 窄窗口 320×200 ===== */
      await api.windowSetSize(320, 200);
      await sleep(420);
      let wp = await api.windowProbe();
      detail.narrow = [wp.innerWidth, wp.innerHeight];
      for (const key of keys) {
        await closeAll();
        await openByButton(key);
        const p = await checkItems('narrow:' + key, false);
        assert(p.rect.w <= p.vw - 4 + 0.5, 'narrow panel width within viewport ' + key);
        assert(p.rect.h <= p.vh - 4 + 0.5, 'narrow panel height within viewport ' + key);
      }
      await closeAll();
      await openByButton('view');
      await clickItem('narrow:view', '缩略图网格');
      await waitUntil(async () => (await snap()).view === 'grid', 3000, 'narrow grid on');
      await closeAll();
      await openByButton('view');
      await clickItem('narrow:view', '缩略图网格');
      await waitUntil(async () => (await snap()).view === 'single', 3000, 'narrow grid off');

      /* ===== 极小窗口 240×160 ===== */
      await api.windowSetSize(240, 160);
      await sleep(420);
      wp = await api.windowProbe();
      detail.tiny = [wp.innerWidth, wp.innerHeight];
      for (const key of keys) {
        await closeAll();
        await openByButton(key);
        const p = await checkItems('tiny:' + key, false);
        assert(p.rect.w <= p.vw - 4 + 0.5, 'tiny panel width within viewport ' + key);
        assert(p.rect.h <= p.vh - 4 + 0.5, 'tiny panel height within viewport ' + key);
      }
      await closeAll();
      await openByButton('play');
      await clickItem('tiny:play', '4 秒');
      await waitUntil(async () => (await snap()).slideshowInterval === 4000, 3000, 'tiny interval 4000');
      await closeAll();
      await openByButton('play');
      await clickItem('tiny:play', '3 秒');
      await waitUntil(async () => (await snap()).slideshowInterval === 3000, 3000, 'tiny interval 3000');

      /* 恢复常规尺寸与状态 */
      await api.windowSetSize(1280, 820);
      await sleep(520);
      pot().cmd('fit');
      pot().loadImage(0);
      await waitImage();
      const s = await snap();
      assert(s.view === 'single', 'view restored single after menu tests: ' + s.view);
      return detail;
    });

    await step('media_cache_menu', async () => {
      if (api.windowSetSize) { await api.windowSetSize(1280, 820); await sleep(420); }
      /* 清理前面音频转码等遗留缓存，单独验证 mpv 播放视频不产生新缓存 */
      await window.potApi.clearMediaCache();
      await pot().openFolder(cfg.mediaDir);
      await waitImage();
      await sleep(140);
      pot().loadImage(3);
      const v = await pot().waitVideo(15000);
      assert(v.ok && v.mode === 'native', 'mpv ready for cache menu test ' + JSON.stringify(v));
      await waitUntil(async () => { const x = await snap(); return x.videoReady === true && x.videoStreaming === false && x.videoConverting === false; }, 8000, 'mpv ready no transcode');
      await sleep(220);
      pot().loadImage(0);
      await waitImage();
      await sleep(160);
      pot().openMenu('file');
      await sleep(100);
      const items = pot().menuItems();
      const it = items.find((x) => x.label === '清空媒体缓存');
      assert(it && it.disabled === false, 'file menu has 清空媒体缓存 ' + JSON.stringify(items.map((x) => x.label)));
      const cr = pot().menuClickItem('清空媒体缓存');
      assert(cr.ok === true, 'click 清空媒体缓存 ' + JSON.stringify(cr));
      await waitUntil(async () => /^已清空媒体缓存（\d+ 个文件）$/.test((await snap()).toast), 5000, 'clear cache toast');
      const s = await snap();
      const m = s.toast.match(/^已清空媒体缓存（(\d+) 个文件）$/);
      assert(m && Number(m[1]) === 0, 'mpv wrote no media cache files: ' + s.toast);
      const left = await window.potApi.clearMediaCache();
      assert(left === 0, 'isolated media cache cleared, second clear returns ' + left);
      return { cleared: Number(m[1]), left: left };
    });

    await step('whitelist_denied', async () => {
      /* 未登记路径（从未出现在任何列目录/解析结果）必须 403 forbidden path */
      assert(cfg.stray && cfg.stray.file, 'stray fixture exists');
      const url = window.__pot.videoApi.fileUrl(cfg.stray.file, 1);
      const res = await fetch(url);
      assert(res.status === 403, 'unregistered path must be 403, got ' + res.status);
      const body = await res.text();
      assert(body.indexOf('forbidden path') !== -1, 'forbidden path body: ' + body.slice(0, 100));
      return { stray403: true };
    });

    await step('imgserver_stream', async () => {
      /* 大图（8000x6000，经 /img 64KB 分块流式）正常加载，且随后网格缩略图/切图仍正常 */
      if (!cfg.hugeDir) return { skipped: true };
      await pot().openFolder(cfg.hugeDir);
      await waitImage();
      await sleep(160);
      let s = await snap();
      const idx = s.items.indexOf('huge-8000x6000.png');
      assert(idx >= 0, 'huge fixture present ' + JSON.stringify(s.items));
      pot().loadImage(idx);
      const img = await waitImage(20000);
      await sleep(220);
      s = await snap();
      assert(img.ok && s.naturalW === 8000 && s.naturalH === 6000 && (s.imageState === 'ready' || s.imageState === 'loading'), 'huge image streamed ok ' + JSON.stringify({ ok: img.ok, w: s.naturalW, h: s.naturalH, st: s.imageState }));
      await pot().resetTreeRoots([cfg.sampleDir]);
      await waitImage();
      await sleep(140);
      pot().setSideTab('tree');
      await sleep(140);
      return { huge: '8000x6000' };
    });

    await step('cache_integrity', async () => {
      if (!cfg.hasVideos || !cfg.videoFiles || !cfg.videoFiles.mkvRemux) return { skipped: true };
      const path = cfg.videoFiles.mkvRemux;
      await window.potApi.clearMediaCache();
      const probe = await window.potApi.videoProbe(path);
      assert(probe && probe.ok, 'probe for cache integrity ' + JSON.stringify(probe));
      const waitJobDone = async (id) => {
        for (let i = 0; i < 500; i++) {
          const st = await window.potApi.videoJob(id);
          if (st && st.ok && st.state !== 'running') return st;
          await sleep(50);
        }
        throw new Error('job timeout ' + id);
      };
      const prep1 = await window.potApi.videoPrepare(path, probe.mode, probe.videoCodec || '', probe.audioCodec || '', probe.durationMs || 0, probe.startSeconds || 0);
      assert(prep1 && prep1.ok && prep1.cached === false, 'first prepare not cached ' + JSON.stringify(prep1));
      const j1 = await waitJobDone(prep1.jobId);
      assert(j1.state === 'done', 'first job done ' + JSON.stringify(j1));
      const outPath = prep1.outPath;
      const sidecar = outPath.replace(/\.[^./\\]+$/, '.done');
      assert(sidecar !== outPath, 'sidecar path derived ' + sidecar);
      assert(await api.exists(outPath), 'cache file exists');
      assert(await api.exists(sidecar), 'sidecar written');
      const prep2 = await window.potApi.videoPrepare(path, probe.mode, probe.videoCodec || '', probe.audioCodec || '', probe.durationMs || 0, probe.startSeconds || 0);
      assert(prep2 && prep2.ok && prep2.cached === true, 'valid cache hits ' + JSON.stringify(prep2));
      /* 删除 sidecar 模拟崩溃/断电留下的半截缓存：不得误命中，必须重做 */
      await api.removeTree(sidecar);
      assert(!(await api.exists(sidecar)), 'sidecar removed');
      const prep3 = await window.potApi.videoPrepare(path, probe.mode, probe.videoCodec || '', probe.audioCodec || '', probe.durationMs || 0, probe.startSeconds || 0);
      assert(prep3 && prep3.ok && prep3.cached === false && prep3.jobId > 0, 'orphan cache must NOT hit, redo required ' + JSON.stringify(prep3));
      const j3 = await waitJobDone(prep3.jobId);
      assert(j3.state === 'done', 'redo job done ' + JSON.stringify(j3));
      assert(await api.exists(sidecar), 'sidecar rewritten after redo');
      const prep4 = await window.potApi.videoPrepare(path, probe.mode, probe.videoCodec || '', probe.audioCodec || '', probe.durationMs || 0, probe.startSeconds || 0);
      assert(prep4 && prep4.ok && prep4.cached === true, 'cache valid again ' + JSON.stringify(prep4));
      return { outPath: outPath, sidecar: sidecar, probeMode: probe.mode };
    });

    await step('tb_info_status', async () => {
      if (!api.windowSetSize) return { skipped: true };
      assert(!document.getElementById('statusbar'), '#statusbar must be removed');
      const info = document.getElementById('tb-info');
      const minBtn = document.getElementById('btn-win-min');
      assert(info && minBtn, '#tb-info and #btn-win-min exist');
      const ids = ['st-name', 'st-dims', 'st-index', 'st-zoom', 'st-video'];
      const vis = (id) => {
        const el = document.getElementById(id);
        if (!el || el.hidden) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const visibleIds = () => ids.filter(vis);
      const checkLayout = (tag) => {
        const ir = info.getBoundingClientRect();
        const mr = minBtn.getBoundingClientRect();
        assert(info.scrollWidth <= info.clientWidth + 2, tag + ': tb-info overflow ' + JSON.stringify({ sw: info.scrollWidth, cw: info.clientWidth, vis: visibleIds() }));
        if (visibleIds().length) {
          assert(ir.right <= mr.left + 2, tag + ': tb-info left of min button ' + JSON.stringify({ right: ir.right, minLeft: mr.left }));
          assert(ir.top >= 0 && ir.bottom <= 40, tag + ': tb-info inside titlebar');
        }
        /* 隐藏顺序不变量：按 name→index→zoom→dims→video 顺序前缀隐藏，可见项是 order 的后缀（空项已 hidden 不计） */
        const order = ['st-name', 'st-index', 'st-zoom', 'st-dims', 'st-video'];
        let seenVisible = false;
        for (const id of order) {
          const el = document.getElementById(id);
          const empty = !String(el.textContent || '').trim();
          const shown = vis(id);
          if (shown) seenVisible = true;
          else if (seenVisible && !empty) assert(false, tag + ': hide order violated at ' + id + ' vis=' + JSON.stringify(visibleIds()));
        }
      };
      await api.windowSetSize(1280, 820);
      await sleep(300);
      const ir = info.getBoundingClientRect();
      const mr = minBtn.getBoundingClientRect();
      assert(ir.width > 0 && ir.height > 0, 'tb-info visible: ' + JSON.stringify(ir));
      checkLayout('empty@1280');
      await pot().openFolder(cfg.sampleDir);
      await waitImage();
      await sleep(140);
      let s = await snap();
      assert(s.statusName === cfg.expectedNames[0], 'st-name ' + s.statusName);
      assert(s.statusDims === '1280×720', 'st-dims simplified ' + s.statusDims);
      assert(s.statusIndex === '1/' + s.items.length, 'st-index simplified ' + s.statusIndex);
      assert(s.statusZoom && s.statusZoom !== '—', 'st-zoom ' + s.statusZoom);
      assert(document.getElementById('st-name').title === s.path, 'st-name title full path: ' + document.getElementById('st-name').title + ' vs ' + s.path);
      assert(document.getElementById('st-video').textContent === '', 'st-video empty for image');
      /* 1280 图片模式：标题/尺寸/序号/缩放全部完整显示（无 max-width 截断、无省略号） */
      ['st-name', 'st-dims', 'st-index', 'st-zoom'].forEach((id) => assert(vis(id), '1280 image shows ' + id + ' vis=' + JSON.stringify(visibleIds())));
      assert(vis('st-video') === false, 'empty st-video hidden');
      const stNameCs = getComputedStyle(document.getElementById('st-name'));
      assert(stNameCs.maxWidth === 'none', 'st-name no max-width limit got ' + stNameCs.maxWidth);
      assert(stNameCs.textOverflow !== 'ellipsis', 'st-name not ellipsized got ' + stNameCs.textOverflow);
      checkLayout('image@1280');
      /* 缩窄：能显示全就全显；放不下时按优先级隐藏——标题(st-name)最先 */
      const dyn = {};
      let hideTitleSeen = false;
      for (const w of [1100, 950, 860, 800, 740, 690, 640, 590, 540, 490, 440, 390, 330, 280]) {
        await api.windowSetSize(w, 820);
        await sleep(170);
        const tag = 'image@' + w;
        checkLayout(tag);
        const vids = visibleIds();
        dyn[w] = vids.join(',');
        if (!vids.includes('st-name') && vids.some((x) => x !== 'st-name')) hideTitleSeen = true;
        if (vids.length) {
          /* 可见项一定完整显示（宽度不被压缩/不截断） */
          vids.forEach((id) => {
            const el = document.getElementById(id);
            assert(el.scrollWidth <= el.clientWidth + 2, tag + ': item clipped ' + id);
          });
        }
      }
      assert(hideTitleSeen, 'title hidden first while other info still visible: ' + JSON.stringify(dyn));
      await api.windowSetSize(1280, 820);
      await sleep(300);
      ['st-name', 'st-dims', 'st-index', 'st-zoom'].forEach((id) => assert(vis(id), 'restored image shows ' + id));
      checkLayout('image-restored@1280');
      /* 视频 */
      if (cfg.hasVideos) {
        await pot().resetTreeRoots([cfg.mediaDir]);
        await waitImage();
        pot().clickPlaylist(1);
        const v = await pot().waitVideo(15000);
        assert(v.ok, 'video ready for tb-info');
        if (!(await snap()).videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoPaused === true, 3000, 'tb-info video paused');
        await sleep(160);
        s = await snap();
        assert(s.statusDims === '320×180', 'video st-dims simplified ' + s.statusDims);
        const svTxt = document.getElementById('st-video').textContent;
        assert(svTxt.indexOf('视频') === -1 && svTxt.indexOf(' · ') !== -1, 'video st-video simplified ' + svTxt);
        assert(svTxt.indexOf('MP4') !== -1 && svTxt.indexOf('硬解') !== -1 && svTxt.indexOf('转码') === -1, 'video st-video content ' + svTxt);
        assert(document.getElementById('st-video').title.indexOf('视频 ') === 0, 'video st-video title keeps full prefix');
        assert(vis('st-video') && vis('st-dims') && vis('st-index'), '1280 video shows core info: ' + JSON.stringify(visibleIds()));
        checkLayout('video@1280');
        let videoKeepSeen = false;
        for (const w of [760, 700, 650, 600, 550, 500, 450, 400, 350]) {
          await api.windowSetSize(w, 820);
          await sleep(170);
          checkLayout('video@' + w);
          const vids = visibleIds();
          if (!vids.includes('st-name') && vids.includes('st-video')) videoKeepSeen = true;
        }
        assert(videoKeepSeen, 'video mode hides title first and keeps st-video visible');
        await api.windowSetSize(1280, 820);
        await sleep(300);
        assert(vis('st-video') && vis('st-dims'), 'video restored at 1280');
        checkLayout('video-restored@1280');
        assert(document.getElementById('st-video').title.indexOf('视频 ') === 0, 'video st-video title kept ' + document.getElementById('st-video').title);
        assert(document.getElementById('st-name').title === s.path, 'video st-name title full path');
      }
      /* 音频 */
      if (cfg.hasAudio) {
        await pot().openFolder(cfg.audioDir);
        await waitImage();
        pot().loadImage(1);
        const v = await pot().waitVideo(15000);
        assert(v.ok, 'audio ready for tb-info');
        await sleep(140);
        s = await snap();
        const avTxt = document.getElementById('st-video').textContent;
        assert(avTxt.indexOf('音频') === -1 && /\d/.test(avTxt), 'audio st-video simplified ' + avTxt);
        assert(s.statusDims === '封面' || s.statusDims === '', 'audio st-dims simplified ' + s.statusDims);
        assert(document.getElementById('st-name').title === s.path, 'audio st-name title full path');
      }
      await pot().openFolder(cfg.sampleDir);
      await waitImage();
      await api.windowSetSize(1280, 820);
      await sleep(200);
      const ir2 = info.getBoundingClientRect();
      const mr2 = minBtn.getBoundingClientRect();
      return { rect: { x: Math.round(ir2.left), y: Math.round(ir2.top), w: Math.round(ir2.width), h: Math.round(ir2.height) }, gapToMin: Math.round(mr2.left - ir2.right), dyn: dyn };
    });

    await step('controlbar_responsive', async () => {
      if (!api.windowSetSize) return { skipped: true };
      const widths = [1280, 900, 750, 630, 510, 410, 320, 240, 150];
      const detail = { image: {}, video: {} };
      const cssShown = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return false;
        const cs = getComputedStyle(el);
        return cs.display !== 'none' && cs.visibility !== 'hidden';
      };
      const shown = (sel) => {
        const el = document.querySelector(sel);
        if (!el || !cssShown(sel)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const checkCore = (tag) => {
        const vw = window.innerWidth, vh = window.innerHeight;
        const cb = document.getElementById('controlbar');
        const cbr = cb.getBoundingClientRect();
        assert(cb.scrollWidth <= cb.clientWidth + 2, tag + ': controlbar overflow ' + JSON.stringify({ sw: cb.scrollWidth, cw: cb.clientWidth }));
        assert(cbr.left >= -1 && cbr.right <= vw + 1 && cbr.bottom <= vh + 1, tag + ': controlbar in viewport ' + JSON.stringify({ cbr, vw, vh }));
        const targets = { prev: document.getElementById('btn-prev'), play: document.getElementById('btn-slideshow'), next: document.getElementById('btn-next'), progress: document.getElementById('progress-wrap') };
        for (const k of Object.keys(targets)) {
          const el = targets[k];
          const r = el.getBoundingClientRect();
          assert(r.width > 0 && r.height > 0, tag + ': ' + k + ' has size ' + JSON.stringify(r));
          assert(r.left >= -0.5 && r.top >= -0.5 && r.right <= vw + 0.5 && r.bottom <= vh + 0.5, tag + ': ' + k + ' in viewport ' + JSON.stringify({ r, vw, vh }));
          const cx = Math.max(0, Math.min(vw - 1, r.left + r.width / 2));
          const cy = Math.max(0, Math.min(vh - 1, r.top + r.height / 2));
          const hit = document.elementFromPoint(cx, cy);
          assert(hit && (hit === el || el.contains(hit)), tag + ': elementFromPoint hits ' + k + ' got ' + (hit ? (hit.id || hit.className || hit.tagName) : 'null'));
        }
        return { sw: cb.scrollWidth, cw: cb.clientWidth };
      };
      const hFor = (w) => (w <= 150 ? 110 : (w <= 240 ? 160 : (w <= 320 ? 200 : 820)));

      /* ---- 图片模式：验证 tb-info 响应 + .ctl-zoom / 网格 / 重命名 等 ---- */
      await pot().openFolder(cfg.sampleDir);
      await waitImage();
      for (const w of widths) {
        await api.windowSetSize(w, hFor(w));
        await sleep(380);
        const iw = window.innerWidth, ih = window.innerHeight;
        const tag = 'image@' + w + '(' + iw + 'x' + ih + ')';
        const core = checkCore(tag);
        {
          /* v2.12.2 顶栏信息：不再固定阈值隐藏，按实际可用宽度动态隐藏且不溢出 */
          const info = document.getElementById('tb-info');
          assert(info.scrollWidth <= info.clientWidth + 2, tag + ': tb-info overflow ' + JSON.stringify({ sw: info.scrollWidth, cw: info.clientWidth }));
          const ids = ['st-name', 'st-dims', 'st-index', 'st-zoom'];
          const vids = ids.filter((id) => shown('#' + id));
          const order = ['st-name', 'st-index', 'st-zoom', 'st-dims'];
          let seen = false;
          for (const id of order) {
            const el = document.getElementById(id);
            const empty = !String(el.textContent || '').trim();
            if (vids.includes(id)) seen = true;
            else if (seen && !empty) assert(false, tag + ': tb-info hide order violated at ' + id + ' vis=' + JSON.stringify(vids));
          }
          if (vids.length) {
            const ir = info.getBoundingClientRect();
            const mr = document.getElementById('btn-win-min').getBoundingClientRect();
            assert(ir.right <= mr.left + 2, tag + ': tb-info left of min button ' + JSON.stringify({ right: ir.right, minLeft: mr.left }));
          }
        }
        assert(shown('.ctl-zoom') === (iw > 640), tag + ': .ctl-zoom visibility');
        assert(shown('.interval-wrap') === (iw > 760), tag + ': interval-wrap visibility');
        assert(shown('#btn-actual') === (iw > 760), tag + ': btn-actual visibility');
        assert(shown('#btn-rename') === (iw > 420), tag + ': btn-rename visibility');
        assert(shown('#btn-grid') === (iw > 420), tag + ': btn-grid visibility');
        assert(shown('.ctl-video') === false, tag + ': ctl-video hidden in image mode');
        assert(shown('#progress-text') === (iw > 520), tag + ': progress-text visibility');
        detail.image[w] = { inner: [iw, ih], core: core };
      }
      /* 缩回 1280：全部恢复 */
      await api.windowSetSize(1280, 820);
      await sleep(420);
      ['#st-name', '#st-dims', '#st-index', '#st-zoom', '#tb-info', '.interval-wrap', '#btn-actual', '#btn-rename', '#btn-grid', '#progress-text'].forEach((sel) => {
        assert(shown(sel), 'restored visible: ' + sel);
      });
      assert(shown('.ctl-zoom'), 'restored visible: .ctl-zoom');
      assert(shown('.ctl-video') === false, 'ctl-video still hidden in image mode at 1280');

      /* ---- 视频模式：验证 音量条宽度/隐藏、速度、字幕、静音，以及最紧凑布局无溢出 ---- */
      if (cfg.hasVideos) {
        await pot().resetTreeRoots([cfg.mediaDir]);
        await waitImage();
        pot().clickPlaylist(1);
        const v = await pot().waitVideo(15000);
        assert(v.ok, 'video ready for controlbar');
        if (!(await snap()).videoPaused) pot().togglePlay();
        await waitUntil(async () => (await snap()).videoPaused === true, 3000, 'controlbar video paused');
        for (const w of widths) {
          await api.windowSetSize(w, hFor(w));
          await sleep(380);
          const iw = window.innerWidth, ih = window.innerHeight;
          const tag = 'video@' + w + '(' + iw + 'x' + ih + ')';
          const core = checkCore(tag);
          {
            const info = document.getElementById('tb-info');
            assert(info.scrollWidth <= info.clientWidth + 2, tag + ': tb-info overflow ' + JSON.stringify({ sw: info.scrollWidth, cw: info.clientWidth }));
          }
          const vol = document.getElementById('video-volume');
          let expectVolW = '74px';
          if (iw <= 920) expectVolW = '64px';
          if (iw <= 760) expectVolW = '52px';
          if (iw <= 640) expectVolW = '40px';
          if (iw <= 520) expectVolW = 'none';
          if (expectVolW === 'none') {
            assert(cssShown('#video-volume') === false, tag + ': video-volume hidden');
          } else {
            assert(shown('#video-volume') === true, tag + ': video-volume shown');
            assert(getComputedStyle(vol).width === expectVolW, tag + ': video-volume width expected ' + expectVolW + ' got ' + getComputedStyle(vol).width);
          }
          assert(shown('#video-speed') === (iw > 760), tag + ': video-speed visibility');
          assert(shown('#btn-v-sub') === (iw > 520), tag + ': btn-v-sub visibility');
          assert(shown('#btn-v-mute') === (iw > 200), tag + ': btn-v-mute visibility');
          assert(shown('#btn-delete') === (iw > 200), tag + ': btn-delete visibility');
          assert(shown('#btn-fullscreen') === (iw > 200), tag + ': btn-fullscreen visibility');
          detail.video[w] = { inner: [iw, ih], core: core };
        }
        await api.windowSetSize(1280, 820);
        await sleep(420);
        assert(getComputedStyle(document.getElementById('video-volume')).width === '74px', 'volume restored 74px got ' + getComputedStyle(document.getElementById('video-volume')).width);
        ['#video-speed', '#btn-v-sub', '#btn-v-mute', '#btn-delete', '#btn-fullscreen', '#video-volume'].forEach((sel) => {
          assert(shown(sel), 'video control restored at 1280: ' + sel);
        });
        const cb = document.getElementById('controlbar');
        assert(cb.scrollWidth <= cb.clientWidth + 2, 'video controlbar no overflow at 1280');
      }
      await pot().openFolder(cfg.sampleDir);
      await waitImage();
      return detail;
    });

    await step('window_min_size', async () => {
      if (!api.windowSetSize || !api.windowProbe) return { skipped: true };
      const detail = {};
      await pot().openFolder(cfg.sampleDir);
      await waitImage();
      const start = await api.windowProbe();
      assert(start.ok === true, 'probe start ' + JSON.stringify(start));
      detail.startInner = [start.innerWidth, start.innerHeight];
      /* 1) 远小于旧的 780×520 下限：必须真的生效（不被夹回） */
      await api.windowSetSize(320, 200);
      await sleep(420);
      let p = await api.windowProbe();
      assert(p.innerWidth <= 340, 'width must go below old min 780, got ' + p.innerWidth);
      assert(p.innerHeight <= 215, 'height must go below old min 520, got ' + p.innerHeight);
      detail.at320 = [p.innerWidth, p.innerHeight];
      let L = window.__pot.layoutProbe();
      assert(L.overflowX <= 2, 'no horizontal overflow at 320x200: ' + JSON.stringify({ ox: L.overflowX, vw: L.vw }));
      ['btnPrev', 'btnNext', 'btnSlideshow', 'progress', 'menubar', 'titlebar', 'stage'].forEach((k) => {
        assert(L.clickable.indexOf(k) !== -1, 'control in view at 320x200: ' + k + ' ' + JSON.stringify(L.items[k]) + ' clickable=' + JSON.stringify(L.clickable));
      });
      assert(L.sidebarShown === false, 'sidebar auto-hidden when narrow');
      assert(L.bodyClasses.indexOf('tiny') !== -1, 'tiny class applied: ' + L.bodyClasses);
      /* 2) 更小 */
      await api.windowSetSize(200, 140);
      await sleep(380);
      p = await api.windowProbe();
      detail.at200 = [p.innerWidth, p.innerHeight];
      L = window.__pot.layoutProbe();
      assert(p.innerWidth < 700, 'still below old limit at 200 request: ' + p.innerWidth);
      assert(L.overflowX <= 2, 'no overflow at 200: ' + L.overflowX);
      assert(L.clickable.indexOf('btnPrev') !== -1 && L.clickable.indexOf('menubar') !== -1, 'controls at 200: ' + JSON.stringify(L.clickable));
      /* 3) 极限尺寸：核心控件仍可点 */
      await api.windowSetSize(150, 110);
      await sleep(380);
      p = await api.windowProbe();
      detail.at150 = [p.innerWidth, p.innerHeight];
      L = window.__pot.layoutProbe();
      assert(L.clickable.indexOf('btnPrev') !== -1 && L.clickable.indexOf('btnNext') !== -1, 'transport usable at min: ' + JSON.stringify(L.clickable));
      detail.minAchieved = [p.innerWidth, p.innerHeight];
      /* 4) 小窗口下仍可切换图片 */
      pot().loadImage(3);
      await waitImage();
      let s = await snap();
      assert(s.index === 3 && (s.imageState === 'ready' || s.imageState === 'loading'), 'navigate at tiny window ' + JSON.stringify({ i: s.index, st: s.imageState }));
      /* 5) 窄窗口侧栏可手动展开 */
      window.__pot.cmd('toggleSidebar');
      await sleep(240);
      L = window.__pot.layoutProbe();
      assert(L.sidebarShown === true, 'sidebar can be forced open while narrow');
      /* 6) 恢复常规尺寸：布局复原、侧栏回来 */
      await api.windowSetSize(1280, 820);
      await sleep(520);
      p = await api.windowProbe();
      assert(p.innerWidth >= 1100, 'restored size ' + p.innerWidth);
      L = window.__pot.layoutProbe();
      assert(L.bodyClasses.indexOf('tiny') === -1, 'tiny class removed: ' + L.bodyClasses);
      assert(L.sidebarShown === true, 'sidebar visible at normal size');
      pot().loadImage(0);
      await waitImage();
      s = await snap();
      assert(s.name === cfg.expectedNames[0], 'state after restore ' + s.name);
      return detail;
    });

    await step('sidebar_close', async () => {
      if (api.windowSetSize) { await api.windowSetSize(1280, 820); await sleep(420); }
      const sbShown = () => {
        const el = document.getElementById('sidebar');
        const r = el.getBoundingClientRect();
        return getComputedStyle(el).display !== 'none' && r.width > 0 && r.height > 0;
      };
      const detail = {};
      await pot().openFolder(cfg.sampleDir);
      await waitImage();
      await sleep(140);
      if (!(await snap()).sidebarVisible) { pot().cmd('toggleSidebar'); await sleep(160); }
      assert(sbShown() === true, 'sidebar visible before close');
      /* 图片模式：关闭按钮隐藏，Ctrl+B 重新显示 */
      document.getElementById('btn-sidebar-close').click();
      await sleep(160);
      let s = await snap();
      assert(s.sidebarVisible === false && sbShown() === false, 'image mode close button hides sidebar');
      pot().key('b', { ctrlKey: true });
      await sleep(160);
      s = await snap();
      assert(s.sidebarVisible === true && sbShown() === true, 'Ctrl+B shows sidebar');
      /* 视频模式：Ctrl+B / 关闭按钮都能真正隐藏并可重新显示 */
      if (cfg.hasVideos) {
        await pot().resetTreeRoots([cfg.mediaDir]);
        await waitImage();
        pot().clickPlaylist(1);
        const v = await pot().waitVideo(15000);
        assert(v.ok, 'video ready for sidebar_close');
        s = await snap();
        assert(s.bodyClasses.indexOf('video-mode') !== -1, 'video-mode active');
        assert(sbShown() === true, 'sidebar visible in video mode before close');
        pot().key('b', { ctrlKey: true });
        await sleep(160);
        s = await snap();
        assert(s.sidebarVisible === false && sbShown() === false, 'video mode Ctrl+B hides sidebar');
        pot().key('b', { ctrlKey: true });
        await sleep(160);
        s = await snap();
        assert(s.sidebarVisible === true && sbShown() === true, 'video mode Ctrl+B shows sidebar');
        document.getElementById('btn-sidebar-close').click();
        await sleep(160);
        s = await snap();
        assert(s.sidebarVisible === false && sbShown() === false, 'video mode close button hides sidebar');
        pot().cmd('toggleSidebar');
        await sleep(160);
        await pot().openFolder(cfg.sampleDir);
        await waitImage();
        await sleep(140);
      }
      /* 音频模式（若可用） */
      if (cfg.hasAudio) {
        await pot().openFolder(cfg.audioDir);
        await waitImage();
        pot().loadImage(1);
        const av = await pot().waitVideo(15000);
        assert(av.ok, 'audio ready for sidebar_close');
        s = await snap();
        assert(s.bodyClasses.indexOf('audio-mode') !== -1, 'audio-mode active');
        assert(sbShown() === true, 'sidebar visible in audio mode before close');
        document.getElementById('btn-sidebar-close').click();
        await sleep(160);
        s = await snap();
        assert(s.sidebarVisible === false && sbShown() === false, 'audio mode close button hides sidebar');
        pot().key('b', { ctrlKey: true });
        await sleep(160);
        s = await snap();
        assert(s.sidebarVisible === true && sbShown() === true, 'audio mode Ctrl+B shows sidebar');
        await pot().openFolder(cfg.sampleDir);
        await waitImage();
        await sleep(140);
      }
      /* 全屏：body.fullscreen 隐藏侧栏；Ctrl+B 仍切换状态，退出全屏后恢复 */
      pot().setFullscreenUi(true);
      await sleep(120);
      assert(sbShown() === false, 'fullscreen hides sidebar');
      pot().key('b', { ctrlKey: true });
      await sleep(140);
      s = await snap();
      assert(s.sidebarVisible === false, 'Ctrl+B in fullscreen toggles sidebar state off');
      pot().setFullscreenUi(false);
      await sleep(140);
      assert(sbShown() === false, 'exiting fullscreen keeps hidden state');
      pot().key('b', { ctrlKey: true });
      await sleep(140);
      s = await snap();
      assert(s.sidebarVisible === true && sbShown() === true, 'Ctrl+B after fullscreen shows sidebar');
      /* 窄窗口自动收起 → 强制展开 → 再点真正隐藏 → 再点显示；恢复宽度 */
      await api.windowSetSize(320, 200);
      await sleep(420);
      let L = window.__pot.layoutProbe();
      assert(L.sidebarShown === false, 'auto hidden at 320x200');
      pot().cmd('toggleSidebar');
      await sleep(220);
      L = window.__pot.layoutProbe();
      assert(L.sidebarShown === true, 'narrow force-open shows sidebar');
      pot().cmd('toggleSidebar');
      await sleep(220);
      L = window.__pot.layoutProbe();
      s = await snap();
      assert(L.sidebarShown === false && s.sidebarVisible === false, 'narrow second toggle really hides sidebar');
      document.getElementById('btn-sidebar-close');
      pot().cmd('toggleSidebar');
      await sleep(220);
      L = window.__pot.layoutProbe();
      assert(L.sidebarShown === true, 'narrow toggle shows sidebar again');
      await api.windowSetSize(1280, 820);
      await sleep(520);
      L = window.__pot.layoutProbe();
      s = await snap();
      assert(L.sidebarShown === true && s.sidebarVisible === true, 'wide restore keeps sidebar visible');
      detail.modes = ['image', 'video', 'audio', 'fullscreen', 'narrow'];
      return detail;
    });

    await step('window_top_edge_gap', async () => {
      if (!api.windowProbe || !api.windowMoveToTop) return { skipped: true, reason: 'no window api' };
      const before = await api.windowProbe();
      assert(before && before.ok === true, 'probe before ' + JSON.stringify(before));
      /* v2.12.3：关闭系统阴影后窗口外框与内容区对齐（无 8px/1px 透明内缩） */
      assert(before.borderPx <= 1 && before.borderPxY <= 1, 'no shadow inset border ' + JSON.stringify({ x: before.borderPx, y: before.borderPxY }));
      /* 贴顶（外框顶边=屏幕顶部）：无需补偿，内容区也真正贴顶，无可见空隙 */
      const moved = await api.windowMoveToTop(0);
      assert(moved && moved.ok === true, 'move to top ' + JSON.stringify(moved));
      await sleep(300);
      const p = await api.windowProbe();
      assert(p.ok === true && p.maximized === false && p.fullscreen === false, 'probe after ' + JSON.stringify(p));
      assert(Math.abs(p.outerY - p.monitorTop) <= 1, 'window top at monitor top (no forced overshoot) ' + JSON.stringify({ outerY: p.outerY, monitorTop: p.monitorTop }));
      assert(Math.abs(p.innerY - p.monitorTop) <= 1, 'content top at screen top (no inset gap) ' + JSON.stringify({ innerY: p.innerY, monitorTop: p.monitorTop }));
      assert(Math.abs(p.visibleTopGap) <= 1, 'visible top gap ~0 ' + JSON.stringify({ vgap: p.visibleTopGap, borderY: p.borderPxY, outerY: p.outerY, monitorTop: p.monitorTop }));
      /* 距顶部 2px：位置被尊重，不再被硬补偿到屏幕外（避免生硬跳变） */
      const near = await api.windowMoveToTop(2);
      assert(near && near.ok === true, 'move near top');
      await sleep(220);
      const n = await api.windowProbe();
      assert(Math.abs(n.outerY - (n.monitorTop + 2)) <= 1, 'near-top position respected ' + JSON.stringify({ outerY: n.outerY, monitorTop: n.monitorTop }));
      assert(Math.abs(n.innerY - (n.monitorTop + 2)) <= 1, 'near-top content matches window ' + JSON.stringify({ innerY: n.innerY }));
      /* 远离顶部时不干预 */
      const far = await api.windowMoveTo(n.monitorLeft + 120, n.monitorTop + 160);
      assert(far && far.ok === true, 'move far');
      await sleep(240);
      const q = await api.windowProbe();
      assert(Math.abs(q.outerY - (q.monitorTop + 160)) <= 1, 'far position kept ' + JSON.stringify({ outerY: q.outerY, want: q.monitorTop + 160 }));
      assert(q.visibleTopGap >= 100, 'far position untouched ' + JSON.stringify({ vgap: q.visibleTopGap, outerY: q.outerY }));
      return { borderPx: p.borderPx, borderPxY: p.borderPxY, vgapTop: p.visibleTopGap, vgapNear: n.visibleTopGap };
    });

    await step('context_menu', async () => {
      if (!window.__pot.ctxAt) return { skipped: true };
      await pot().openFolder(cfg.sampleDir);
      await waitImage();
      const r = window.__pot.ctxAt('stage', 40, 40);
      assert(r && r.defaultPrevented === true, 'contextmenu default prevented ' + JSON.stringify(r));
      await sleep(80);
      assert(window.__pot.ctxVisible() === true, 'custom ctx menu visible');
      const items = window.__pot.ctxItems();
      assert(items.indexOf('属性信息') !== -1, 'ctx has 属性信息 ' + JSON.stringify(items));
      assert(items.indexOf('打开目标文件夹') !== -1, 'ctx has 打开目标文件夹 ' + JSON.stringify(items));
      assert(items.every((x) => x !== '复制图像链接' && x !== '共享' && x !== '打印...' && x !== '发送链接'), 'no Edge default items ' + JSON.stringify(items));
      /* 属性信息弹窗内容 */
      window.__pot.ctxClick('属性信息');
      await waitUntil(async () => { const x = await snap(); return x.modalVisible === true && x.modalTitle.indexOf('属性信息') === 0; }, 5000, 'props modal');
      let s = await snap();
      assert(s.modalText.indexOf('01-日落山景.png') !== -1, 'props name: ' + s.modalText.slice(0, 200));
      assert(s.modalText.indexOf('1280 × 720') !== -1, 'props dims: ' + s.modalText.slice(0, 240));
      assert(s.modalText.indexOf('图片') !== -1, 'props kind: ' + s.modalText.slice(0, 120));
      assert(s.modalText.indexOf('字节') !== -1, 'props size: ' + s.modalText.slice(0, 200));
      window.__pot.clickModalButton('props-close');
      await waitUntil(async () => (await snap()).modalVisible === false, 4000, 'props closed');
      /* 打开目标文件夹 → 调用 reveal */
      const path0 = (await snap()).path;
      window.__pot.ctxAt('stage', 40, 40);
      await sleep(60);
      window.__pot.ctxClick('打开目标文件夹');
      await sleep(260);
      assert(window.__pot.lastRevealPath() === path0, 'reveal invoked: ' + window.__pot.lastRevealPath());
      /* 列表项（视频行）右键（先显式将目录加入目录树，外部打开本身不加根） */
      await pot().resetTreeRoots([cfg.mediaDir]);
      await waitImage();
      await sleep(150);
      const r3 = window.__pot.ctxAt('playlistVideo', 30, 6);
      assert(r3 && r3.defaultPrevented === true, 'playlist ctx prevented ' + JSON.stringify(r3));
      await sleep(80);
      const items3 = window.__pot.ctxItems();
      assert(items3.indexOf('属性信息') !== -1 && items3.indexOf('打开目标文件夹') !== -1, 'playlist ctx items ' + JSON.stringify(items3));
      window.__pot.ctxClick('属性信息');
      await waitUntil(async () => (await snap()).modalVisible === true, 6000, 'video props modal');
      s = await snap();
      assert(s.modalText.indexOf('完整路径') !== -1 && (s.modalText.indexOf('视频') !== -1 || s.modalText.indexOf('音频') !== -1), 'media props: ' + s.modalText.slice(0, 220));
      assert(s.modalText.indexOf('字节') !== -1 && /\d{4}-\d{2}-\d{2}/.test(s.modalText), 'props has size + mtime: ' + s.modalText.slice(0, 220));
      window.__pot.clickModalButton('props-close');
      await waitUntil(async () => (await snap()).modalVisible === false, 4000, 'video props closed');
      /* 网格项右键 + 复制路径 */
      pot().cmd('toggleGrid');
      await sleep(320);
      const r4 = window.__pot.ctxAt('grid', 40, 40);
      assert(r4 && r4.defaultPrevented === true, 'grid ctx prevented');
      await sleep(80);
      assert(window.__pot.ctxItems().indexOf('复制文件路径') !== -1, 'grid ctx items ' + JSON.stringify(window.__pot.ctxItems()));
      window.__pot.ctxClick('复制文件路径');
      await sleep(200);
      assert(!!window.__pot.lastCopyPath(), 'copy path recorded');
      pot().cmd('toggleGrid');
      await sleep(220);
      /* Esc 关闭右键菜单 */
      window.__pot.ctxAt('stage', 40, 40);
      await sleep(80);
      assert(window.__pot.ctxVisible() === true, 'ctx open before esc');
      pot().key('Escape');
      await sleep(120);
      assert(window.__pot.ctxVisible() === false, 'ctx closed by Esc');
      return { items: items, revealPath: path0 };
    });

    await step('unhandled_error_recovery', async () => {
      await pot().openFolder(sampleDir);
      await waitImage();
      await sleep(140);
      const before = (await snap()).errorCount || 0;
      const orig = console.error;
      const caught = [];
      console.error = function () { caught.push(Array.prototype.slice.call(arguments).map(String).join(' ')); };
      try {
        setTimeout(() => { throw new Error('pvlook-selftest-uncaught'); }, 0);
        Promise.reject(new Error('pvlook-selftest-rejection'));
        await sleep(300);
      } finally {
        console.error = orig;
      }
      let s = await snap();
      assert(s.errorCount >= before + 2, 'global handlers counted errors ' + s.errorCount + ' before ' + before);
      assert(caught.some((x) => x.indexOf('pvlook-selftest-uncaught') !== -1), 'window error logged ' + JSON.stringify(caught));
      assert(caught.some((x) => x.indexOf('pvlook-selftest-rejection') !== -1), 'unhandledrejection logged ' + JSON.stringify(caught));
      /* UI 仍可正常切图 */
      pot().loadImage(1);
      await waitImage();
      await sleep(160);
      s = await snap();
      assert(s.index === 1 && (s.imageState === 'ready' || s.imageState === 'loading'), 'UI usable after unhandled errors ' + JSON.stringify({ i: s.index, st: s.imageState }));
      pot().loadImage(0);
      await waitImage();
      await sleep(120);
      return { errorCount: s.errorCount };
    });

    await step('source_isolation_external', async () => {
      if (api.windowSetSize) { await api.windowSetSize(1280, 820); await sleep(420); }
      pot().setSideTab('album');
      await sleep(160);
      /* 基线：显式通过目录树测试钩子加根 sampleDir */
      await pot().resetTreeRoots([cfg.sampleDir]);
      await waitImage();
      await sleep(160);
      let s = await snap();
      assert(s.treeRootCount === 1 && s.treeRoots.length === 1 && s.treeRoots[0].toLowerCase() === cfg.sampleDir.toLowerCase(), 'baseline tree root sampleDir ' + JSON.stringify(s.treeRoots));
      const baseTree = JSON.stringify({ roots: s.treeRoots, nodes: s.treeNodes });
      const checkTree = async (tag) => {
        const x = await snap();
        assert(JSON.stringify({ roots: x.treeRoots, nodes: x.treeNodes }) === baseTree, tag + ' tree unchanged ' + JSON.stringify({ roots: x.treeRoots, nodes: x.treeNodes }));
      };
      /* a) openPaths 单个图片：默认专辑只加该文件，目录树不变且无该目录节点 */
      const c0 = s.albumCount;
      const okImg = await pot().openPaths([cfg.tree.a1]);
      await waitImage();
      await sleep(180);
      s = await snap();
      assert(okImg === true && s.folder.toLowerCase() === cfg.tree.sub1.toLowerCase() && s.name === 'a1.png', 'external single image opened ' + JSON.stringify({ ok: okImg, f: s.folder, n: s.name }));
      assert(s.albumCount === c0 + 1 && s.albumNames[s.albumNames.length - 1] === 'a1.png', 'single image adds only itself ' + JSON.stringify(s.albumNames.slice(-3)));
      assert(s.albumNames.indexOf('a2.png') === -1, 'single image sibling not collected');
      await checkTree('single image');
      /* a2) openPaths 单个视频 */
      if (cfg.hasVideos) {
        const c1 = s.albumCount;
        const okV = await pot().openPaths([cfg.videoFiles.mp4]);
        const v = await pot().waitVideo(15000);
        await sleep(140);
        s = await snap();
        assert(okV === true && v.ok && s.name === '02-clip.mp4' && s.folder.toLowerCase() === cfg.mediaDir.toLowerCase(), 'external single video opened ' + JSON.stringify({ ok: okV, v: v.ok, n: s.name }));
        assert(s.albumCount === c1 + 1 && JSON.stringify(s.albumNames.slice(c1)) === JSON.stringify(['02-clip.mp4']), 'single video adds only itself ' + JSON.stringify(s.albumNames.slice(-3)));
        await checkTree('single video');
      }
      /* b) openPaths 文件夹：整目录按顺序加入默认专辑，目录树不变 */
      const beforeFolder = (await snap()).albumCount;
      const okF = await pot().openPaths([cfg.sticky.other]);
      await waitImage();
      await sleep(180);
      s = await snap();
      const zNames = [];
      for (let i = 1; i <= 30; i++) zNames.push('z-' + String(i).padStart(2, '0') + '.png');
      assert(okF === true && s.folder.toLowerCase() === cfg.sticky.other.toLowerCase() && s.count === 30, 'external folder opened ' + JSON.stringify({ ok: okF, f: s.folder, c: s.count }));
      assert(s.albumCount === beforeFolder + 30 && JSON.stringify(s.albumNames.slice(beforeFolder)) === JSON.stringify(zNames), 'openPaths folder collects all in order ' + JSON.stringify(s.albumNames.slice(-5)));
      await checkTree('openPaths folder');
      /* b2) 菜单/对话框入口 cmdOpenFolder 与 e) 默认专辑「添加」按钮（模拟文件夹对话框返回） */
      const origDialog = window.potApi.openFolderDialog;
      try {
        window.potApi.openFolderDialog = async () => cfg.sticky.c;
        pot().cmd('openFolder');
        await waitUntil(async () => { const x = await snap(); return x.folder && x.folder.toLowerCase() === cfg.sticky.c.toLowerCase() && x.count === 3; }, 8000, 'cmdOpenFolder dialog opens folder');
        await waitImage();
        await sleep(160);
        s = await snap();
        assert(s.albumCount === beforeFolder + 33 && JSON.stringify(s.albumNames.slice(-3)) === JSON.stringify(['c-01.png', 'c-02.png', 'c-03.png']), 'dialog open folder collected ' + JSON.stringify(s.albumNames.slice(-4)));
        await checkTree('dialog open folder');
        const beforeAdd = s.albumCount;
        window.potApi.openFolderDialog = async () => cfg.tree.sub2;
        document.getElementById('tab-album').click();
        await sleep(180);
        document.getElementById('btn-tree-add').click();
        await waitUntil(async () => { const x = await snap(); return x.folder && x.folder.toLowerCase() === cfg.tree.sub2.toLowerCase(); }, 8000, 'album add dialog opens folder');
        await waitImage();
        await sleep(160);
        s = await snap();
        assert(s.sideTab === 'album' && s.albumCount === beforeAdd + 1 && s.albumNames[s.albumNames.length - 1] === 'b1.png', 'album add only adds to album ' + JSON.stringify(s.albumNames.slice(-3)));
        await checkTree('album add dialog');
        assert(!s.treeNodes.some((n) => n.path.toLowerCase().indexOf('sub2') !== -1), 'album add did not create tree node');
        /* 当前在默认专辑标签时外部打开后，应能在专辑里看到新增项并高亮当前项 */
        const probe = pot().albumProbe();
        assert(s.sideTab === 'album' && probe.rows.some((r) => r.name === 'b1.png' && r.current === true), 'album highlight current after external open ' + JSON.stringify(probe.rows.slice(0, 2)));
      } finally {
        window.potApi.openFolderDialog = origDialog;
      }
      return { roots: s.treeRoots.slice(), albumCount: s.albumCount, tail: s.albumNames.slice(-5) };
    });

    await step('source_isolation_tree', async () => {
      pot().setSideTab('tree');
      await sleep(160);
      /* c) 目录树「添加」加根：rootA / mediaDir */
      await pot().treeAdd(cfg.tree.rootA);
      await sleep(220);
      if (cfg.hasVideos) { await pot().treeAdd(cfg.mediaDir); await sleep(220); }
      let s = await snap();
      assert(s.treeRoots.some((r) => r.toLowerCase() === cfg.tree.rootA.toLowerCase()), 'treeAdd added rootA ' + JSON.stringify(s.treeRoots));
      if (cfg.hasVideos) assert(s.treeRoots.some((r) => r.toLowerCase() === cfg.mediaDir.toLowerCase()), 'treeAdd added mediaDir ' + JSON.stringify(s.treeRoots));
      const albumBefore = JSON.stringify(s.albumNames);
      const treeState = async () => { const x = await snap(); return { roots: JSON.stringify(x.treeRoots), nodes: JSON.stringify(x.treeNodes) }; };
      const baseline = await treeState();
      const checkNoAlbum = async (tag) => {
        const x = await snap();
        assert(JSON.stringify(x.albumNames) === albumBefore, tag + ' album unchanged ' + JSON.stringify(x.albumNames.slice(-4)));
      };
      /* 目录树内点击目录 */
      await pot().treeClickFolder(cfg.tree.sub1);
      await waitImage();
      await sleep(160);
      s = await snap();
      assert(s.folder.toLowerCase() === cfg.tree.sub1.toLowerCase(), 'tree folder click opened sub1 ' + s.folder);
      await checkNoAlbum('tree folder');
      /* 目录树内点击图片（点击目录已展开 sub1） */
      await pot().treeClickImage(cfg.tree.a1);
      await waitImage();
      await sleep(160);
      s = await snap();
      assert(s.name === 'a1.png', 'tree image click opened a1 ' + s.name);
      await checkNoAlbum('tree image');
      /* 目录树搜索 Enter 打开 */
      const input = document.getElementById('tree-search');
      pot().treeSetSearch('a1');
      await sleep(240);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      await waitImage();
      await sleep(200);
      s = await snap();
      assert(s.name === 'a1.png', 'tree search enter opened a1 ' + s.name);
      await checkNoAlbum('tree search');
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await sleep(180);
      /* 目录树内播放视频 */
      if (cfg.hasVideos) {
        await pot().treeClickImage(cfg.videoFiles.mp4);
        const v = await pot().waitVideo(15000);
        await sleep(140);
        s = await snap();
        assert(v.ok && s.name === '02-clip.mp4' && s.videoActive === true, 'tree video played ' + JSON.stringify({ ok: v.ok, n: s.name }));
        await checkNoAlbum('tree video');
      }
      /* d) 点击默认专辑条目：跨目录/同目录可播放，不收录、不修改目录树 */
      const afterTree = await treeState();
      assert(afterTree.roots === baseline.roots, 'tree playback does not change roots');
      pot().setSideTab('album');
      await sleep(200);
      const albumBeforeClick = JSON.stringify((await snap()).albumNames);
      assert(pot().albumClick('c-01.png') === true, 'albumClick c-01');
      await waitUntil(async () => { const x = await snap(); return x.folder && x.folder.toLowerCase() === cfg.sticky.c.toLowerCase() && x.name === 'c-01.png'; }, 8000, 'album click c-01');
      await waitImage();
      await sleep(160);
      s = await snap();
      assert(s.folder.toLowerCase() === cfg.sticky.c.toLowerCase() && s.name === 'c-01.png', 'album click opened c-01 ' + JSON.stringify({ f: s.folder, n: s.name }));
      assert(JSON.stringify(s.albumNames) === albumBeforeClick, 'album click did not re-collect');
      const afterClick = await treeState();
      assert(afterClick.roots === afterTree.roots && afterClick.nodes === afterTree.nodes, 'album click did not modify tree ' + JSON.stringify({ ra: JSON.parse(afterTree.roots), rb: JSON.parse(afterClick.roots), na: JSON.parse(afterTree.nodes), nb: JSON.parse(afterClick.nodes) }));
      assert(pot().albumClick('c-02.png') === true, 'albumClick c-02');
      await waitUntil(async () => (await snap()).name === 'c-02.png', 6000, 'album click c-02');
      await waitImage();
      await sleep(140);
      s = await snap();
      assert(s.name === 'c-02.png' && JSON.stringify(s.albumNames) === albumBeforeClick, 'same-folder album click no re-collect');
      const afterClick2 = await treeState();
      assert(afterClick2.roots === afterTree.roots && afterClick2.nodes === afterTree.nodes, 'same-folder album click did not modify tree ' + JSON.stringify({ ra: JSON.parse(afterTree.roots), rb: JSON.parse(afterClick2.roots), na: JSON.parse(afterTree.nodes), nb: JSON.parse(afterClick2.nodes) }));
      return { roots: s.treeRoots.slice(), albumCount: s.albumCount, treeVideo: cfg.hasVideos ? '02-clip.mp4' : 'skipped' };
    });

    await step('settings_persistence', async () => {
      await pot().openFolder(sampleDir);
      await waitImage();
      await pot().savePrefsNow();
      const mem = await window.potApi.memory();
      assert(mem && typeof mem.workingSetMB === 'number' && mem.workingSetMB > 0, 'memory probe ' + JSON.stringify(mem));
      return { workingSetMB: mem.workingSetMB, privateMB: mem.privateMB, settingsFile: cfg.settingsFile };
    });

    await step('cleanup', async () => {
      await api.removeTree(tmpDir);
      /* v2.12.0：重启前保存两个 treeRoots + lastFolder/lastFile 指向有效视频，重启阶段验证空状态启动且不自动播放，同时树根仅展示不展开 */
      if (cfg.hasVideos) {
        await pot().resetTreeRoots([sampleDir, cfg.mediaDir]);
        await waitImage();
        await sleep(160);
        await pot().openFolder(cfg.mediaDir, { source: 'external', collectAlbum: false });
        await waitImage();
        pot().loadImage(1);
        const v = await pot().waitVideo(15000);
        assert(v.ok, 'cleanup saved video ready ' + JSON.stringify(v));
        if (!(await snap()).videoPaused) pot().togglePlay();
        await sleep(160);
        await pot().savePrefsNow();
        await sleep(140);
        const s = await snap();
        assert(s.folder && s.folder.toLowerCase() === cfg.mediaDir.toLowerCase() && s.path && s.path.toLowerCase() === cfg.videoFiles.mp4.toLowerCase(), 'cleanup saved lastFolder/lastFile video ' + JSON.stringify({ f: s.folder, p: s.path }));
        const rs = s.treeRoots.map((x) => String(x).toLowerCase()).sort();
        const es = [sampleDir.toLowerCase(), cfg.mediaDir.toLowerCase()].sort();
        assert(JSON.stringify(rs) === JSON.stringify(es), 'cleanup saved two tree roots ' + JSON.stringify(s.treeRoots));
        return { folder: s.folder, lastFile: s.path, roots: s.treeRoots };
      }
      await pot().resetTreeRoots([sampleDir]);
      await waitImage();
      await pot().openFolder(sampleDir, { source: 'external', collectAlbum: false });
      await waitImage();
      await pot().savePrefsNow();
      await sleep(120);
      const s = await snap();
      assert(s.treeRootCount === 1 && s.folder && s.folder.toLowerCase() === sampleDir.toLowerCase(), 'cleanup prepared lastFolder image');
      return { folder: s.folder, lastFile: s.path, roots: s.treeRoots };
    });

    const passed = results.filter((r) => r.pass).length;
    const report = {
      time: new Date().toISOString(),
      backend: 'tauri',
      total: results.length,
      passed: passed,
      failed: results.length - passed,
      consoleErrors: consoleErrors,
      results: results,
      ok: passed === results.length && consoleErrors.length === 0,
    };
    console.error = origError;
    await window.potApi.selftestDone(report);
  }

  const boot = setInterval(() => {
    if (window.__potReady && window.__potEnv && window.__potEnv.selftest) {
      clearInterval(boot);
      run().catch(async (err) => {
        await window.potApi.selftestDone({ ok: false, error: String(err && err.stack || err), total: 0, passed: 0, failed: 1, results: [] });
      });
    }
  }, 60);
})();
