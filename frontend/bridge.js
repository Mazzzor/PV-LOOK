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
  function flushPending() {
    if (!Object.keys(pendingPatch).length) return Promise.resolve({});
    const patch = pendingPatch;
    pendingPatch = {};
    return invoke('save_settings', { patch: patch });
  }
  function normalizeFs(res) {
    if (res && res.error) return res;
    if (!res) return { error: '无法读取文件夹' };
    return res;
  }
  window.potApi = {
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
          if (f !== fsState) {
            fsState = f;
            fullscreenListeners.forEach(function (cb) { cb(f); });
          }
        } catch (err) { /* ignore */ } finally {
          fsChecking = false;
        }
      }
      let fsDebounce = 0;
      function scheduleFsCheck() {
        clearTimeout(fsDebounce);
        fsDebounce = setTimeout(checkFullscreen, 50);
      }
      try {
        window.addEventListener('resize', scheduleFsCheck);
        window.addEventListener('focus', scheduleFsCheck);
      } catch (err) { /* ignore */ }
      let fsPollTimer = 0;
      function scheduleFsPoll() {
        clearTimeout(fsPollTimer);
        const delay = document.hidden ? 2000 : 1200;
        fsPollTimer = setTimeout(async function () {
          await checkFullscreen();
          scheduleFsPoll();
        }, delay);
      }
      scheduleFsPoll();
      try {
        if (win && win.onResized) {
          let rsTimer = 0;
          win.onResized(function () {
            clearTimeout(rsTimer);
            rsTimer = setTimeout(function () {
              try { invoke('save_window_state'); } catch (err) { /* ignore */ }
            }, 400);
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
        version: info.version || '2.0.0',
        electron: '',
        chrome: (navigator.userAgent.match(/Edg\/([\d.]+)/) || [])[1] || '',
        node: '',
        platform: info.platform || 'win32',
        backend: 'tauri',
        prefs: info.prefs || {},
        alwaysOnTop: !!info.alwaysOnTop,
        initialPaths: info.initialPaths || [],
        treeDataMaxNodes: info.treeDataMaxNodes || 400,
      };
    },
    openFileDialog: async function () {
      try {
        const p = await invoke('pick_file', { defaultPath: lastFolderForDialog });
        return p || null;
      } catch (err) {
        return null;
      }
    },
    openFolderDialog: async function () {
      try {
        const p = await invoke('pick_folder', { defaultPath: lastFolderForDialog });
        if (p) lastFolderForDialog = p;
        return p || null;
      } catch (err) {
        return null;
      }
    },
    listImages: function (folder) {
      return invoke('list_folder', { path: folder }).then(normalizeFs);
    },
    listChildren: function (folder) {
      return invoke('list_children', { path: folder }).then(normalizeFs);
    },
    resolvePath: function (p) {
      return invoke('resolve_path', { path: String(p) });
    },
    probeImage: function (p) {
      return invoke('probe_image', { path: p });
    },
    renameImage: function (oldPath, newName) {
      return invoke('rename_image', { path: oldPath, newName: newName });
    },
    trashImage: function (p) {
      return invoke('trash_image', { path: p });
    },
    reveal: function (p) {
      return invoke('reveal', { path: p });
    },
    toggleFullScreen: async function () {
      if (!win) return false;
      const cur = await win.isFullscreen();
      await win.setFullscreen(!cur);
      fsState = !cur;
      fullscreenListeners.forEach(function (cb) { cb(!cur); });
      return !cur;
    },
    setFullScreen: async function (flag) {
      if (!win) return false;
      await win.setFullscreen(!!flag);
      fsState = !!flag;
      fullscreenListeners.forEach(function (cb) { cb(!!flag); });
      return !!flag;
    },
    setAlwaysOnTop: function (flag) {
      return invoke('set_always_on_top', { flag: !!flag });
    },
    minimize: function () { return win ? win.minimize() : null; },
    toggleMaximize: function () { return win ? win.toggleMaximize() : null; },
    closeWindow: function () { return win ? win.close() : null; },
    savePrefs: function (patch) {
      if (patch) Object.assign(pendingPatch, patch);
      if (patch && patch.lastFolder) lastFolderForDialog = patch.lastFolder;
      clearTimeout(prefsTimer);
      prefsTimer = setTimeout(function () {
        flushPrefsInternal();
      }, 200);
      return Promise.resolve(true);
    },
    savePrefsNow: function (patch) {
      if (patch) Object.assign(pendingPatch, patch);
      if (patch && patch.lastFolder) lastFolderForDialog = patch.lastFolder;
      clearTimeout(prefsTimer);
      return flushPrefsInternal();
    },
    flushPrefs: function () {
      clearTimeout(prefsTimer);
      return flushPrefsInternal();
    },
    saveWindowState: function () {
      return invoke('save_window_state');
    },
    memory: function () {
      return invoke('app_memory');
    },
    quit: async function () {
      try {
        clearTimeout(prefsTimer);
        await flushPrefsInternal();
      } catch (err) { /* ignore */ }
      try {
        await invoke('flush_settings');
        await invoke('save_window_state');
      } catch (err) { /* ignore */ }
      try {
        if (win) await win.close();
      } catch (err) { /* ignore */ }
    },
    fileUrl: function (filePath, version) {
      let u = base + '/img?token=' + token + '&p=' + encodeURIComponent(String(filePath));
      if (version != null && version !== '') u += '&v=' + encodeURIComponent(String(version));
      return u;
    },
    getPathForFile: function () { return ''; },
    videoUrl: function (p, v) {
      let u = base + '/video?token=' + token + '&p=' + encodeURIComponent(String(p));
      if (v != null && v !== '') u += '&v=' + encodeURIComponent(String(v));
      return u;
    },
    videoProbe: function (p) { return invoke('video_probe', { path: String(p) }); },
    videoPrepare: function (p, mode, codec, audioCodec, durationMs, startSeconds) {
      return invoke('video_prepare', { path: String(p), mode: String(mode || 'remux'), videoCodec: String(codec || ''), audioCodec: String(audioCodec || ''), durationMs: Math.round(Number(durationMs) || 0), startSeconds: Number(startSeconds) || 0 });
    },
    updateCheck: function (proxyPref) { return invoke('update_check', { proxyPref: String(proxyPref || 'auto') }); },
    updateDownload: function (url, digest, expectedSize, filename, proxyPref) {
      return invoke('update_download', { url: String(url), digest: String(digest || ''), expectedSize: Number(expectedSize) || 0, filename: String(filename || ''), proxyPref: String(proxyPref || 'auto') });
    },
    updateDownloadStatus: function (id) { return invoke('update_download_status', { id: Number(id) }); },
    updateCancelDownload: function (id) { return invoke('update_cancel_download', { id: Number(id) }); },
    updateApply: function (newFile, targetOverride) { return invoke('update_apply', { newFile: String(newFile), targetOverride: targetOverride ? String(targetOverride) : null }); },
    openExternal: function (url) { return invoke('open_external', { url: String(url) }); },
    windowProbe: function () { return invoke('window_probe'); },
    windowMoveTo: function (x, y) { return invoke('window_move_to', { x: Number(x) || 0, y: Number(y) || 0 }); },
    windowSetSize: function (w, h) { return invoke('window_set_size', { width: Math.round(Number(w) || 0), height: Math.round(Number(h) || 0) }); },
    windowMoveToTop: function (offset) { return invoke('window_move_to_top', { offset: offset == null ? 2 : Number(offset) }); },
    updateTestWrite: function (report) { return invoke('update_test_write', { report: report }); },
    updateTestFail: function (report) { return invoke('update_test_fail', { report: report }); },
    persistWrite: function (report) { return invoke('persist_write', { report: report }); },
    persistFail: function (report) { return invoke('persist_fail', { report: report }); },
    clearMediaCache: function () { return invoke('clear_media_cache'); },
    videoJob: function (id) { return invoke('video_job', { id: Number(id) }); },
    videoCancel: function (id) { return invoke('video_cancel', { id: Number(id) }); },
    mpvInit: function () { return invoke('mpv_init'); },
    mpvSetRect: function (x, y, w, h, visible) { return invoke('mpv_set_rect', { x: Number(x) || 0, y: Number(y) || 0, w: Number(w) || 0, h: Number(h) || 0, visible: !!visible }); },
    mpvLoad: function (p, startSeconds, paused, volume, muted, speed) { return invoke('mpv_load', { path: String(p), startSeconds: Number(startSeconds) || 0, paused: !!paused, volume: Number(volume) || 100, muted: !!muted, speed: Number(speed) || 1 }); },
    mpvPlayPause: function () { return invoke('mpv_play_pause'); },
    mpvSetPaused: function (paused) { return invoke('mpv_set_paused', { paused: !!paused }); },
    mpvSeek: function (seconds) { return invoke('mpv_seek', { seconds: Number(seconds) || 0 }); },
    mpvSetVolume: function (v) { return invoke('mpv_set_volume', { volume: Number(v) || 0 }); },
    mpvSetMuted: function (m) { return invoke('mpv_set_muted', { muted: !!m }); },
    mpvSetSpeed: function (x) { return invoke('mpv_set_speed', { speed: Number(x) || 1 }); },
    mpvSetSubtitle: function (mode, p, sid, delayMs, fontsize, visible) { return invoke('mpv_set_subtitle', { mode: String(mode || ''), path: String(p || ''), sid: Math.round(Number(sid) || 0), delayMs: Math.round(Number(delayMs) || 0), fontsize: Number(fontsize) || 0, visible: visible !== false }); },
    mpvGetState: function () { return invoke('mpv_get_state'); },
    mpvStop: function () { return invoke('mpv_stop'); },
    mpvScreenshot: function (p) { return invoke('mpv_screenshot', { path: String(p) }); },
    mpvShutdown: function () { return invoke('mpv_shutdown'); },
    audioMeta: function (p) { return invoke('audio_meta', { path: String(p) }); },
    mediaCodecs: function (p) { return invoke('media_codecs', { path: String(p) }); },
    fileInfo: function (p) { return invoke('file_info', { path: String(p) }); },
    onOpenPaths: function (cb) {
      openPathListeners.push(cb);
      return function () {};
    },
    onFullScreenChanged: function (cb) {
      fullscreenListeners.push(cb);
      return function () {};
    },
    onFileDrop: function (cb) {
      try {
        if (T.webview && T.webview.getCurrentWebview) {
          T.webview.getCurrentWebview().onDragDropEvent(function (e) {
            const p = e && e.payload;
            if (!p) return;
            if (p.type === 'enter' || p.type === 'over') cb(null, 'enter');
            else if (p.type === 'leave' || p.type === 'cancel') cb(null, 'leave');
            else if (p.type === 'drop') cb(p.paths || [], 'drop');
          });
          return true;
        }
      } catch (err) { /* ignore */ }
      return false;
    },
    signalReady: function () {
      return invoke('renderer_ready');
    },
    smokeSnapshot: function (v) {
      return invoke('smoke_snapshot', { snapshot: v });
    },
    selftestDone: function (v) {
      return invoke('selftest_done', { report: v });
    },
    perfDone: function (v) {
      return invoke('perf_done', { report: v });
    },
    debug: function (m) { return invoke('debug_log', { msg: String(m) }); },
    exists: function (p) { return invoke('path_exists', { path: p }); },
    removeTree: function (p) { return invoke('remove_tree', { path: p }); },
    env: function () { return info; },
  };
  async function flushPrefsInternal() {
    const patch = pendingPatch;
    pendingPatch = {};
    try {
      await invoke('save_settings', { patch: patch });
    } catch (err) {
      Object.assign(pendingPatch, patch);
    }
  }
})();
