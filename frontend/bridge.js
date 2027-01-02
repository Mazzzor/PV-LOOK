(function () {
  'use strict';
  const T = window.__TAURI__;
  if (!T || !T.core) {
    console.error('Tauri runtime 不可用');
    return;
  }
  const invoke = function (cmd, args) { return T.core.invoke(cmd, args); };
  const win = T.window ? T.window.getCurrentWindow() : null;
  let base = '';
  let token = '';
  let info = null;
  let lastFolderForDialog = null;
  const openPathListeners = [];
  const fullscreenListeners = [];
  let fsState = false;
  let prefsTimer = 0;
  let pendingPatch = {};
  function emitFullscreen(f) { fullscreenListeners.forEach(function (cb) { cb(f); }); }
  function normalizeFs(res) {
    if (res && res.error) return res;
    if (!res) return { error: '无法读取文件夹' };
    return res;
  }
  function mediaUrl(kind, p, v) {
    let u = base + '/' + kind + '?token=' + token + '&p=' + encodeURIComponent(String(p));
    if (v != null && v !== '') u += '&v=' + encodeURIComponent(String(v));
    return u;
  }
  function num(x, d) { return Number(x) || d; }
  function str(x) { return String(x == null ? '' : x); }
  function wrapPending(patch) {
    if (patch) Object.assign(pendingPatch, patch);
    if (patch && patch.lastFolder) lastFolderForDialog = patch.lastFolder;
  }
  async function flushPrefsInternal() {
    const patch = pendingPatch;
    pendingPatch = {};
    try {
      await invoke('save_settings', { patch: patch });
    } catch (err) {
      Object.assign(pendingPatch, patch);
    }
  }
  const api = {
    init: async function () {
      info = await invoke('app_init');
      base = info.imageBase || '';
      token = info.imageToken || '';
      lastFolderForDialog = (info.prefs && info.prefs.lastFolder) || null;
      window.__potEnv = info;
      try {
        if (T.event) {
          await T.event.listen('open-paths', function (e) {
            const paths = e && e.payload;
            if (Array.isArray(paths)) openPathListeners.forEach(function (f) { f(paths); });
          });
        }
      } catch (err) { /* 事件不可用时忽略 */ }
      let fsChecking = false;
      async function checkFullscreen() {
        if (fsChecking) return;
        fsChecking = true;
        try {
          const f = win ? await win.isFullscreen() : false;
          if (f !== fsState) { fsState = f; emitFullscreen(f); }
        } catch (err) { /* ignore */ } finally { fsChecking = false; }
      }
      let fsDebounce = 0;
      function scheduleFsCheck() { clearTimeout(fsDebounce); fsDebounce = setTimeout(checkFullscreen, 50); }
      try {
        window.addEventListener('resize', scheduleFsCheck);
        window.addEventListener('focus', scheduleFsCheck);
      } catch (err) { /* ignore */ }
      let fsPollTimer = 0;
      function scheduleFsPoll() {
        clearTimeout(fsPollTimer);
        fsPollTimer = setTimeout(async function () {
          await checkFullscreen();
          scheduleFsPoll();
        }, document.hidden ? 2000 : 1200);
      }
      scheduleFsPoll();
      try {
        if (win && win.onResized) {
          let rsTimer = 0;
          win.onResized(function () {
            clearTimeout(rsTimer);
            rsTimer = setTimeout(function () { try { invoke('save_window_state'); } catch (err) { /* ignore */ } }, 400);
          });
        }
      } catch (err) { /* ignore */ }
      try {
        const smokeMs = Number(info.smokeMs || 0);
        if (smokeMs > 0) {
          const waitReady = setInterval(function () {
            if (window.__potReady && window.__pot) {
              clearInterval(waitReady);
              setTimeout(function () {
                try { window.potApi.smokeSnapshot(window.__pot.snapshot()); } catch (err) { /* ignore */ }
              }, smokeMs);
            }
          }, 50);
        }
      } catch (err) { /* ignore */ }
      return {
        version: info.version || '2.0.0', electron: '', chrome: (navigator.userAgent.match(/Edg\/([\d.]+)/) || [])[1] || '',
        node: '', platform: info.platform || 'win32', backend: 'tauri', prefs: info.prefs || {},
        alwaysOnTop: !!info.alwaysOnTop, initialPaths: info.initialPaths || [], treeDataMaxNodes: info.treeDataMaxNodes || 400,
      };
    },
    openFileDialog: async function () {
      try { return (await invoke('pick_file', { defaultPath: lastFolderForDialog })) || null; } catch (err) { return null; }
    },
    openFolderDialog: async function () {
      try {
        const p = await invoke('pick_folder', { defaultPath: lastFolderForDialog });
        if (p) lastFolderForDialog = p;
        return p || null;
      } catch (err) { return null; }
    },
    toggleFullScreen: async function () {
      if (!win) return false;
      const cur = await win.isFullscreen();
      await win.setFullscreen(!cur);
      fsState = !cur;
      emitFullscreen(!cur);
      return !cur;
    },
    setFullScreen: async function (flag) {
      if (!win) return false;
      await win.setFullscreen(!!flag);
      fsState = !!flag;
      emitFullscreen(!!flag);
      return !!flag;
    },
    minimize: function () { return win ? win.minimize() : null; },
    toggleMaximize: function () { return win ? win.toggleMaximize() : null; },
    closeWindow: function () { return win ? win.close() : null; },
    savePrefs: function (patch) {
      wrapPending(patch);
      clearTimeout(prefsTimer);
      prefsTimer = setTimeout(function () { flushPrefsInternal(); }, 200);
      return Promise.resolve(true);
    },
    savePrefsNow: function (patch) {
      wrapPending(patch);
      clearTimeout(prefsTimer);
      return flushPrefsInternal();
    },
    flushPrefs: function () {
      clearTimeout(prefsTimer);
      return flushPrefsInternal();
    },
    quit: async function () {
      try { clearTimeout(prefsTimer); await flushPrefsInternal(); } catch (err) { /* ignore */ }
      try { await invoke('flush_settings'); await invoke('save_window_state'); } catch (err) { /* ignore */ }
      try { if (win) await win.close(); } catch (err) { /* ignore */ }
    },
    fileUrl: function (p, v) { return mediaUrl('img', p, v); },
    videoUrl: function (p, v) { return mediaUrl('video', p, v); },
    getPathForFile: function () { return ''; },
    onOpenPaths: function (cb) { openPathListeners.push(cb); return function () {}; },
    onFullScreenChanged: function (cb) { fullscreenListeners.push(cb); return function () {}; },
    onFileDrop: function (cb) {
      try {
        if (T.webview && T.webview.getCurrentWebview) {
          T.webview.getCurrentWebview().onDragDropEvent(function (e) {
            const p = e && e.payload;
            if (!p) return;
            if (p.type === 'enter' || p.type === 'over' || p.type === 'leave' || p.type === 'cancel') cb(null, (p.type === 'enter' || p.type === 'over') ? 'enter' : 'leave');
            else if (p.type === 'drop') cb(p.paths || [], 'drop');
          });
          return true;
        }
      } catch (err) { /* ignore */ }
      return false;
    },
    env: function () { return info; },
  };
  const simple = {
    listImages: ['list_folder', (folder) => ({ path: folder }), normalizeFs], listChildren: ['list_children', (folder) => ({ path: folder }), normalizeFs],
    resolvePath: ['resolve_path', (p) => ({ path: str(p) })], probeImage: ['probe_image', (p) => ({ path: p })],
    renameImage: ['rename_image', (o, n) => ({ path: o, newName: n })], trashImage: ['trash_image', (p) => ({ path: p })],
    reveal: ['reveal', (p) => ({ path: p })], setAlwaysOnTop: ['set_always_on_top', (flag) => ({ flag: !!flag })],
    saveWindowState: ['save_window_state'], memory: ['app_memory'],
    videoProbe: ['video_probe', (p) => ({ path: str(p) })],
    videoPrepare: ['video_prepare', (p, mode, codec, audioCodec, durationMs, startSeconds) => ({ path: str(p), mode: str(mode || 'remux'), videoCodec: str(codec), audioCodec: str(audioCodec), durationMs: Math.round(num(durationMs, 0)), startSeconds: num(startSeconds, 0) })],
    updateCheck: ['update_check', (proxyPref) => ({ proxyPref: str(proxyPref || 'auto') })],
    updateDownload: ['update_download', (url, digest, expectedSize, filename, proxyPref) => ({ url: str(url), digest: str(digest), expectedSize: num(expectedSize, 0), filename: str(filename), proxyPref: str(proxyPref || 'auto') })],
    updateDownloadStatus: ['update_download_status', (id) => ({ id: num(id, 0) })],
    updateCancelDownload: ['update_cancel_download', (id) => ({ id: num(id, 0) })],
    updateApply: ['update_apply', (newFile, targetOverride) => ({ newFile: str(newFile), targetOverride: targetOverride ? String(targetOverride) : null })],
    openExternal: ['open_external', (url) => ({ url: str(url) })], windowProbe: ['window_probe'],
    runtimeStatus: ['runtime_status'],
    runtimeDownloadStart: ['runtime_download_start', (kind, proxyPref) => ({ kind: str(kind), proxyPref: str(proxyPref || 'auto') })],
    runtimeDownloadStatus: ['runtime_download_status', (jobId) => ({ jobId: num(jobId, 0) })],
    windowMoveTo: ['window_move_to', (x, y) => ({ x: num(x, 0), y: num(y, 0) })],
    windowSetSize: ['window_set_size', (w, h) => ({ width: Math.round(num(w, 0)), height: Math.round(num(h, 0)) })],
    windowMoveToTop: ['window_move_to_top', (offset) => ({ offset: offset == null ? 2 : Number(offset) })],
    updateTestWrite: ['update_test_write', (report) => ({ report: report })], updateTestFail: ['update_test_fail', (report) => ({ report: report })],
    persistWrite: ['persist_write', (report) => ({ report: report })], persistFail: ['persist_fail', (report) => ({ report: report })],
    clearMediaCache: ['clear_media_cache'], videoJob: ['video_job', (id) => ({ id: num(id, 0) })],
    videoCancel: ['video_cancel', (id) => ({ id: num(id, 0) })], mpvInit: ['mpv_init'],
    mpvSetRect: ['mpv_set_rect', (x, y, w, h, visible) => ({ x: num(x, 0), y: num(y, 0), w: num(w, 0), h: num(h, 0), visible: !!visible })],
    mpvLoad: ['mpv_load', (p, startSeconds, paused, volume, muted, speed) => ({ path: str(p), startSeconds: num(startSeconds, 0), paused: !!paused, volume: num(volume, 100), muted: !!muted, speed: num(speed, 1) })],
    mpvPlayPause: ['mpv_play_pause'], mpvSetPaused: ['mpv_set_paused', (paused) => ({ paused: !!paused })],
    mpvSeek: ['mpv_seek', (seconds) => ({ seconds: num(seconds, 0) })], mpvSetVolume: ['mpv_set_volume', (v) => ({ volume: num(v, 0) })],
    mpvSetMuted: ['mpv_set_muted', (m) => ({ muted: !!m })], mpvSetSpeed: ['mpv_set_speed', (x) => ({ speed: num(x, 1) })],
    mpvSetSubtitle: ['mpv_set_subtitle', (mode, p, sid, delayMs, fontsize, visible) => ({ mode: str(mode), path: str(p), sid: Math.round(num(sid, 0)), delayMs: Math.round(num(delayMs, 0)), fontsize: num(fontsize, 0), visible: visible !== false })],
    mpvGetState: ['mpv_get_state'], mpvStop: ['mpv_stop'], mpvScreenshot: ['mpv_screenshot', (p) => ({ path: str(p) })], mpvShutdown: ['mpv_shutdown'],
    audioMeta: ['audio_meta', (p) => ({ path: str(p) })], mediaCodecs: ['media_codecs', (p) => ({ path: str(p) })],
    fileInfo: ['file_info', (p) => ({ path: str(p) })], signalReady: ['renderer_ready'],
    smokeSnapshot: ['smoke_snapshot', (v) => ({ snapshot: v })], selftestDone: ['selftest_done', (v) => ({ report: v })],
    perfDone: ['perf_done', (v) => ({ report: v })], debug: ['debug_log', (m) => ({ msg: str(m) })],
    exists: ['path_exists', (p) => ({ path: p })], removeTree: ['remove_tree', (p) => ({ path: p })],
  };
  Object.keys(simple).forEach(function (name) {
    const cmd = simple[name][0];
    const args = simple[name][1];
    const post = simple[name][2];
    api[name] = function () {
      const p = invoke(cmd, args ? args.apply(null, arguments) : undefined);
      return post ? p.then(post) : p;
    };
  });
  window.potApi = api;
})();
