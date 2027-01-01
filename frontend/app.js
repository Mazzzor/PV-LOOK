/* PV LOOK —— 渲染进程逻辑（性能优化版：虚拟列表/网格 + 缩略图队列与缓存 + Blob LRU + 渐进预览 + 预取） */
(function () {
  'use strict';
  try { if (window.potApi && window.potApi.debug) window.potApi.debug('app.js start'); } catch (e) { /* ignore */ }
  const core = window.PlayerCore;
  const api = window.potApi;

  const $ = (sel) => document.querySelector(sel);
  const els = {
    menubar: $('#menubar'),
    stageWrap: $('#stage-wrap'),
    stage: $('#stage'),
    preview: $('#preview'),
    image: $('#image'),
    videoLayer: $('#video-layer'),
    video: $('#video'),
    videoSubtitle: $('#video-subtitle'),
    videoSpinner: $('#video-spinner'),
    videoSpinnerText: $('#video-spinner-text'),
    videoMsg: $('#video-msg'),
    videoBigPlay: $('#video-bigplay'),
    audioLayer: $('#audio-layer'),
    audioCoverImg: $('#audio-cover-img'),
    audioTitle: $('#audio-title'),
    audioArtist: $('#audio-artist'),
    audioAlbum: $('#audio-album'),
    audioFile: $('#audio-file'),
    audioBigPlay: $('#audio-bigplay'),
    emptyState: $('#empty-state'),
    emptyTitle: $('#empty-title'),
    emptySub: $('#empty-sub'),
    emptyOpenFile: $('#empty-open-file'),
    emptyOpenFolder: $('#empty-open-folder'),
    errorState: $('#error-state'),
    errorName: $('#error-name'),
    dropOverlay: $('#drop-overlay'),
    gridView: $('#grid-view'),
    gridInfo: $('#grid-info'),
    gridList: $('#grid-list'),
    gridInner: $('#grid-inner'),
    gridEmpty: $('#grid-empty'),
    sidebar: $('#sidebar'),
    sideTitle: $('#side-title'),
    playlistWrap: $('#playlist-wrap'),
    playlist: $('#playlist'),
    plSticky: $('#pl-sticky'),
    sideEmpty: $('#side-empty'),
    tabAlbum: $('#tab-album'),
    tabTree: $('#tab-tree'),
    albumBadge: $('#album-badge'),
    treePane: $('#side-tree-pane'),
    albumPane: $('#side-album-pane'),
    albumWrap: $('#album-wrap'),
    albumList: $('#album-list'),
    albumEmpty: $('#album-empty'),
    btnSidebarClose: $('#btn-sidebar-close'),
    btnTreeAdd: $('#btn-tree-add'),
    btnTreeRemove: $('#btn-tree-remove'),
    btnTreeSort: $('#btn-tree-sort'),
    treeSearch: $('#tree-search'),
    btnPrev: $('#btn-prev'),
    btnSlideshow: $('#btn-slideshow'),
    btnNext: $('#btn-next'),
    intervalSelect: $('#interval-select'),
    ctlVideo: $('#ctl-video'),
    btnVMute: $('#btn-v-mute'),
    videoVolume: $('#video-volume'),
    videoSpeed: $('#video-speed'),
    btnVSub: $('#btn-v-sub'),
    progressBuffered: $('#progress-buffered'),
    progressWrap: $('#progress-wrap'),
    progressTrack: $('#progress-track'),
    progressFill: $('#progress-fill'),
    progressText: $('#progress-text'),
    btnZoomOut: $('#btn-zoom-out'),
    zoomLabel: $('#zoom-label'),
    btnZoomIn: $('#btn-zoom-in'),
    btnFit: $('#btn-fit'),
    btnActual: $('#btn-actual'),
    btnRotateLeft: $('#btn-rotate-left'),
    btnRotateRight: $('#btn-rotate-right'),
    btnGrid: $('#btn-grid'),
    btnRename: $('#btn-rename'),
    btnDelete: $('#btn-delete'),
    btnFullscreen: $('#btn-fullscreen'),
    stName: $('#st-name'),
    stDims: $('#st-dims'),
    stIndex: $('#st-index'),
    stZoom: $('#st-zoom'),
    stVideo: $('#st-video'),
    modalRoot: $('#modal-root'),
    toast: $('#toast'),
  };

  /* ================= 性能参数与计数器 ================= */
  const LIMITS = {
    blobMaxBytes: 160 * 1024 * 1024,     // 原图 Blob LRU 字节上限
    blobMaxEntries: 16,                  // 原图 Blob LRU 条数上限
    blobMaxSingleBytes: 48 * 1024 * 1024, // 单张超过 48MB 不进缓存
    prefetchMaxBlobBytes: 24 * 1024 * 1024, // 预取单张上限
    thumbMaxBytes: 48 * 1024 * 1024,     // 缩略图缓存字节上限
    thumbMaxEntries: 400,                // 缩略图缓存条数上限
    thumbConcurrency: 4,                 // 缩略图并发解码数上限
    thumbWidth: 320,
    thumbMaxHeight: 480,
    previewMaxDim: 1600,                 // 渐进预览最长边
    probeCacheEntries: 600,
  };

  const perfStats = {
    fullLoads: 0,
    fullFromCache: 0,
    blobFetches: 0,
    blobFetchBytes: 0,
    blobCacheHits: 0,
    blobCacheMisses: 0,
    blobEvictions: 0,
    previewShown: 0,
    previewFromThumb: 0,
    previewFromBlob: 0,
    previewCancelled: 0,
    previewFailed: 0,
    thumbsRequested: 0,
    thumbsDecoded: 0,
    thumbsFailed: 0,
    thumbsCanceled: 0,
    thumbsCacheHits: 0,
    thumbEvictions: 0,
    prefetches: 0,
    prefetchSkips: 0,
    playlistWindows: 0,
    gridWindows: 0,
    playlistRowsRendered: 0,
    playlistRowsTotal: 0,
    gridCellsRendered: 0,
    lastFullLoadMs: null,
    lastFirstContentMs: null,
    lastBlobWaitMs: null,
    lastDecodeMs: null,
    errors: 0,
    searchRebuilds: 0,
    treeDataPurged: 0,
  };

  /* ================= 图标 ================= */
  const SVG_OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">';
  const ICONS = {
    prev: '<svg viewBox="0 0 24 24"><path d="M6 5v14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M19 5.2 9.2 12 19 18.8Z" fill="currentColor"/></svg>',
    next: '<svg viewBox="0 0 24 24"><path d="M18 5v14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M5 5.2 14.8 12 5 18.8Z" fill="currentColor"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.1v13.8L19.2 12Z" fill="currentColor"/></svg>',
    pause: '<svg viewBox="0 0 24 24"><rect x="6.6" y="5" width="3.8" height="14" rx="1" fill="currentColor"/><rect x="13.6" y="5" width="3.8" height="14" rx="1" fill="currentColor"/></svg>',
    'zoom-in': SVG_OPEN + '<circle cx="11" cy="11" r="6.6"/><path d="M11 8.2v5.6M8.2 11h5.6"/><path d="M15.9 15.9 20.4 20.4"/></svg>',
    'zoom-out': SVG_OPEN + '<circle cx="11" cy="11" r="6.6"/><path d="M8.2 11h5.6"/><path d="M15.9 15.9 20.4 20.4"/></svg>',
    'rotate-left': SVG_OPEN + '<path d="M3.2 12a8.8 8.8 0 1 0 2.6-6.3L3 8.3"/><path d="M3 3.2v5.1h5.1"/></svg>',
    'rotate-right': SVG_OPEN + '<path d="M20.8 12a8.8 8.8 0 1 1-2.6-6.3L21 8.3"/><path d="M21 3.2v5.1h-5.1"/></svg>',
    grid: SVG_OPEN + '<rect x="3.2" y="3.2" width="7.4" height="7.4" rx="1.6"/><rect x="13.4" y="3.2" width="7.4" height="7.4" rx="1.6"/><rect x="3.2" y="13.4" width="7.4" height="7.4" rx="1.6"/><rect x="13.4" y="13.4" width="7.4" height="7.4" rx="1.6"/></svg>',
    rename: SVG_OPEN + '<path d="M4 20h4.2L18.7 9.5a2.15 2.15 0 0 0-3-3.1L5.2 16.9 4 20Z"/><path d="M13.7 6.9l3.1 3.1"/></svg>',
    trash: SVG_OPEN + '<path d="M4 7h16"/><path d="M9.2 7V4.4h5.6V7"/><path d="M6.4 7l.9 12.1a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4L17.6 7"/><path d="M10 11v5.3M14 11v5.3"/></svg>',
    fullscreen: SVG_OPEN + '<path d="M4 9.2V4h5.2"/><path d="M20 9.2V4h-5.2"/><path d="M4 14.8V20h5.2"/><path d="M20 14.8V20h-5.2"/></svg>',
    close: SVG_OPEN + '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
    folder: SVG_OPEN + '<path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.9l2 2h7.7A2.2 2.2 0 0 1 21 9.2v7.6a2.2 2.2 0 0 1-2.2 2.2H5.2A2.2 2.2 0 0 1 3 16.8Z"/></svg>',
    'folder-open': SVG_OPEN + '<path d="M3 7.2A2.2 2.2 0 0 1 5.2 5h3.9l2 2h7.7A2.2 2.2 0 0 1 21 9.2V10"/><path d="M3.4 18.6 5.5 10.4h16L19.4 18.6a1.8 1.8 0 0 1-1.7 1.4H5.1a1.8 1.8 0 0 1-1.7-1.4Z"/></svg>',
    empty: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"><rect x="2.4" y="4" width="19.2" height="16" rx="2.6"/><circle cx="8.1" cy="9.3" r="1.6"/><path d="M2.8 17.4l5.3-5 3.9 3.7 3.5-3.1 5.7 5.1"/></svg>',
    /* 播放列表目录树：三角展开箭头 / 黄色文件夹 / 彩色图片图标 / 搜索放大镜 */
    treeArrow: '<svg viewBox="0 0 10 10"><path d="M3 1.5 7 5 3 8.5Z" fill="currentColor"/></svg>',
    folderColor: '<svg viewBox="0 0 16 16"><path d="M1.4 4.3c0-.8.6-1.4 1.4-1.4h3.2c.4 0 .8.2 1 .5l.8.9h5.4c.8 0 1.4.6 1.4 1.4v.5H1.4V4.3z" fill="#e6b13c"/><path d="M1.4 5.9h13.2v5.8c0 .8-.6 1.4-1.4 1.4H2.8c-.8 0-1.4-.6-1.4-1.4V5.9z" fill="#f6cd57"/><path d="M1.4 5.9h13.2v.7H1.4z" fill="#ffe07a"/></svg>',
    imageColor: '<svg viewBox="0 0 16 16"><rect x="1.4" y="2.5" width="13.2" height="11" rx="1.8" fill="#33618f"/><rect x="1.4" y="2.5" width="13.2" height="11" rx="1.8" fill="none" stroke="#8fc1ff" stroke-width="0.9"/><circle cx="5.3" cy="6.1" r="1.35" fill="#ffd768"/><path d="M2.2 12.2l3.2-3.1 2.4 2.2 2.1-1.9 3.5 2.8z" fill="#c9e6ff"/></svg>',
    search: SVG_OPEN + '<circle cx="10.5" cy="10.5" r="6.2"/><path d="M15.3 15.3 20 20"/></svg>',
    /* 视频：播放列表彩色图标 / 音量 / 静音 */
    videoColor: '<svg viewBox="0 0 16 16"><rect x="1.2" y="3" width="13.6" height="10" rx="1.8" fill="#2b4a6b"/><rect x="1.2" y="3" width="13.6" height="10" rx="1.8" fill="none" stroke="#9fd0ff" stroke-width="0.9"/><path d="M6.4 5.4v5.2L11 8Z" fill="#ffd768"/></svg>',
    volume: SVG_OPEN + '<path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5Z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M18 6.6a7.6 7.6 0 0 1 0 10.8"/></svg>',
    mute: SVG_OPEN + '<path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5Z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/></svg>',
    audioColor: '<svg viewBox="0 0 16 16"><path d="M12.1 2.1v7.5a2.35 2.35 0 1 1-1.4-2.13V4.7L6.4 5.8v5.25a2.35 2.35 0 1 1-1.4-2.13V3.55l7.1-1.45z" fill="#ffb45e"/></svg>',
  };

  const iconTemplates = {};
  function cloneIcon(name) {
    if (!iconTemplates[name]) {
      const tpl = document.createElement('template');
      tpl.innerHTML = ICONS[name] || '';
      iconTemplates[name] = tpl.content.firstChild;
    }
    return iconTemplates[name] ? iconTemplates[name].cloneNode(true) : document.createTextNode('');
  }

  function initIcons() {
    document.querySelectorAll('[data-icon]').forEach((el) => {
      const name = el.getAttribute('data-icon');
      if (ICONS[name]) el.innerHTML = ICONS[name];
    });
    document.querySelectorAll('[data-icon-text]').forEach((el) => {
      const name = el.getAttribute('data-icon-text');
      if (ICONS[name]) el.innerHTML = ICONS[name] + '<span>' + el.textContent + '</span>';
    });
  }

  /* ================= 状态 ================= */
  const state = {
    folder: null,
    folderName: '',
    folderSource: null,
    folderSeq: 0,
    items: [],
    index: -1,
    view: 'single',
    gridSelected: -1,
    imageState: 'empty', // empty | loading | ready | error（全量原图状态）
    contentState: 'idle', // pending | shown（first content：预览或原图）
    lastContent: null,
    loadSeq: 0,
    loadStartedAt: 0,
    naturalW: 0,
    naturalH: 0,
    rotation: 0,
    scale: 1,
    zoomMode: 'fit', // fit | manual
    panX: 0,
    panY: 0,
    displayUrl: null,
    previewVisible: false,
    previewUrl: null,
    previewOwnedUrl: null,
    previewSource: '',
    previewLogicalW: 0,
    previewLogicalH: 0,
    fullscreen: false,
    alwaysOnTop: false,
    sidebarVisible: true,
    sidebarOverride: false,
    wheelMode: 'zoom',
    sortMode: 'name-asc',
    searchQuery: '',
    sideTab: 'album',
    album: [],
    albumSelectedKey: '',
    albumSearchQuery: '',
    truncatedToastShown: false,
    albumCapToastShown: false,
    tree: { roots: [], nodes: new Map(), hiddenFolders: new Set() },
    treeFlat: [],
    currentRowIndex: -1,
    currentRowMap: new Map(),
    treeSelected: null,
    slideshow: { active: false, intervalMs: 3000, elapsedMs: 0, deadline: 0, timerId: 0, rafId: 0 },
    video: {
      active: false, ready: false, loading: false, mode: '', engine: '', gen: 0, jobId: 0, converting: false, convertProgress: 0, convertMode: '', seekOffset: 0, seekPending: null, seekDeadline: 0,
      probe: null, fallbackTried: false, duration: 0, currentTime: 0, buffered: 0, width: 0, height: 0, paused: true, ended: false,
      error: null, src: '', lastSaveAt: 0, kind: '', meta: null, streaming: false, streamProgress: 0,
      url: '', chunked: false, seekTarget: 0, cacheUrl: '', cacheDone: false, streamJobId: 0, baseTime: 0, seekBusy: false,
      hwdec: '',
    },
    sub: { enabled: true, size: 28, delayMs: 0, cues: [], label: '', lastText: '', items: [], activeSource: null },
    videoWaiters: [],
    prefs: {
      lastFolder: null, lastFile: null, slideshowIntervalMs: 3000, sidebarVisible: true, wheelMode: 'zoom', sortMode: 'name-asc', treeRoots: [], hiddenFolders: [],
      videoVolume: 100, videoMuted: false, videoSpeed: 1, subtitleEnabled: true, subtitleSize: 28, subtitleDelayMs: 0, videoPositions: {}, updateProxy: 'auto',
    },
    update: {
      status: 'idle', checking: false, checkedAt: 0, current: '', latest: '', release: null, asset: null, error: null, route: '',
      modalPhase: '', closeModal: null, pollTimer: 0, applying: false, applyError: '', applyDir: '',
      download: { jobId: 0, state: '', bytes: 0, total: 0, error: '', file: '', route: '' },
    },
    lastRevealPath: '',
    lastCopyPath: '',
    drag: null,
    loadWaiters: [],
    contentWaiters: [],
  };
  let appInfo = null;

  /* ================= 工具函数 ================= */
  function samePath(a, b) {
    const na = String(a || '').replace(/\//g, '\\').toLowerCase();
    const nb = String(b || '').replace(/\//g, '\\').toLowerCase();
    return na === nb;
  }

  function fileUrl(p, v) {
    return api.fileUrl(p, v);
  }

  function videoUrl(p, v) {
    return api.videoUrl ? api.videoUrl(p, v) : '';
  }

  function itemIsVideo(item) {
    return !!item && core.isVideoFile(item.name);
  }

  function currentIsVideo() {
    return itemIsVideo(currentItem());
  }

  function itemIsAudio(item) {
    return !!item && core.isAudioFile(item.name);
  }

  function currentIsAudio() {
    return itemIsAudio(currentItem());
  }

  function currentIsPlayable() {
    return !!(state.video.active);
  }

  function currentItem() {
    return state.index >= 0 && state.index < state.items.length ? state.items[state.index] : null;
  }

  function effSize() {
    return core.effectiveSize(state.naturalW, state.naturalH, state.rotation);
  }

  let toastTimer = 0;
  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { els.toast.hidden = true; }, 2200);
  }

  function savePrefs(patch) {
    if (patch) Object.assign(state.prefs, patch);
    try { api.savePrefs(patch || {}); } catch (e) { /* ignore */ }
  }

  /* ================= 缓存：尺寸探测 ================= */
  const probeCache = new Map();
  function itemKey(item) { return item.path + '\u0000' + item.mtimeMs; }
  function probeCacheGet(item) {
    const k = itemKey(item);
    const v = probeCache.get(k);
    if (v) { probeCache.delete(k); probeCache.set(k, v); }
    return v || null;
  }
  function probeCacheSet(item, dims) {
    const k = itemKey(item);
    probeCache.set(k, dims);
    while (probeCache.size > LIMITS.probeCacheEntries) {
      const first = probeCache.keys().next().value;
      probeCache.delete(first);
    }
  }
  function probeCacheDeletePath(p) {
    const prefix = p + '\u0000';
    for (const k of Array.from(probeCache.keys())) {
      if (k.indexOf(prefix) === 0) probeCache.delete(k);
    }
  }

  /* ================= 缓存：原图 Blob LRU ================= */
  const blobCache = new Map(); // key -> {blob, bytes, used}
  let blobCacheBytes = 0;
  let blobClock = 0;
  const blobInflight = new Map();

  function blobCacheGet(key) {
    const e = blobCache.get(key);
    if (!e) return null;
    e.used = ++blobClock;
    return e;
  }
  /* 每个 Blob 缓存项持有自己的稳定 objectURL：反复切回同一张图时复用同一 URL，
     浏览器可命中已解码图像缓存（免重复解码），也省掉每次切换的 create/revoke 开销。
     URL 只在条目被淘汰 / 清空 / 路径失效时统一 revoke。 */
  function revokeEntryUrl(entry) {
    if (entry && entry.url) {
      try { URL.revokeObjectURL(entry.url); } catch (e) { /* ignore */ }
      entry.url = null;
    }
  }
  function blobEntryUrl(entry) {
    if (!entry.url) entry.url = URL.createObjectURL(entry.blob);
    return entry.url;
  }
  function blobCacheSet(key, blob) {
    if (!blob || blob.size > LIMITS.blobMaxSingleBytes) return null;
    const old = blobCache.get(key);
    if (old) { revokeEntryUrl(old); blobCacheBytes -= old.bytes; blobCache.delete(key); }
    const entry = { blob: blob, bytes: blob.size, used: ++blobClock, url: null };
    blobCache.set(key, entry);
    blobCacheBytes += blob.size;
    while (blobCache.size > LIMITS.blobMaxEntries || blobCacheBytes > LIMITS.blobMaxBytes) {
      let oldestKey = null;
      let oldest = Infinity;
      for (const e of blobCache) {
        if (e[1].used < oldest) { oldest = e[1].used; oldestKey = e[0]; }
      }
      if (oldestKey == null) break;
      const victim = blobCache.get(oldestKey);
      revokeEntryUrl(victim);
      blobCacheBytes -= victim.bytes;
      blobCache.delete(oldestKey);
      perfStats.blobEvictions++;
    }
    return entry;
  }
  function blobCacheDeletePath(p) {
    const prefix = p + '\u0000';
    for (const k of Array.from(blobCache.keys())) {
      if (k.indexOf(prefix) === 0) {
        const e = blobCache.get(k);
        revokeEntryUrl(e);
        blobCacheBytes -= e.bytes;
        blobCache.delete(k);
      }
    }
  }
  function clearBlobCache() {
    for (const e of blobCache.values()) revokeEntryUrl(e);
    blobCache.clear();
    blobCacheBytes = 0;
  }

  /* 取原图 Blob：命中 LRU 直接返回（零磁盘 IO），否则 fetch 一次并缓存；并发请求去重 */
  async function getBlob(item) {
    const key = itemKey(item);
    const hit = blobCacheGet(key);
    if (hit) {
      perfStats.blobCacheHits++;
      return { blob: hit.blob, hit: true, entry: hit };
    }
    perfStats.blobCacheMisses++;
    let p = blobInflight.get(key);
    if (!p) {
      perfStats.blobFetches++;
      p = (async () => {
        const ctrl = new AbortController();
        const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) { /* ignore */ } }, 20000);
        try {
          const res = await fetch(fileUrl(item.path, item.mtimeMs), { signal: ctrl.signal });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          const blob = await res.blob();
          perfStats.blobFetchBytes += blob.size || 0;
          const entry = blobCacheSet(key, blob);
          return entry ? entry.blob : blob;
        } finally {
          clearTimeout(timer);
        }
      })();
      blobInflight.set(key, p);
      p.then(() => { blobInflight.delete(key); }, () => { blobInflight.delete(key); });
    }
    const blob = await p;
    return { blob: blob, hit: false, entry: blobCacheGet(key) };
  }

  /* ================= 缓存：缩略图（并发队列 + LRU） ================= */
  const thumbCache = new Map(); // key -> {url, bytes, w, h, used}
  let thumbCacheBytes = 0;
  let thumbClock = 0;
  const thumbQueue = []; // 待解码任务
  const thumbActiveJobs = new Set();
  const thumbJobsByKey = new Map(); // key -> job

  function thumbKey(item) { return item.path + '\u0000' + item.mtimeMs; }

  function thumbCacheGet(item) {
    const k = thumbKey(item);
    const e = thumbCache.get(k);
    if (e) e.used = ++thumbClock;
    return e || null;
  }
  function thumbCacheSet(key, url, bytes, w, h) {
    if (thumbCache.has(key)) return;
    thumbCache.set(key, { url: url, bytes: bytes, w: w, h: h, used: ++thumbClock });
    thumbCacheBytes += bytes;
    while (thumbCache.size > LIMITS.thumbMaxEntries || thumbCacheBytes > LIMITS.thumbMaxBytes) {
      let oldestKey = null;
      let oldest = Infinity;
      for (const entry of thumbCache) {
        if (entry[1].used < oldest) { oldest = entry[1].used; oldestKey = entry[0]; }
      }
      if (oldestKey == null) break;
      const e = thumbCache.get(oldestKey);
      thumbCache.delete(oldestKey);
      thumbCacheBytes -= e.bytes;
      try { URL.revokeObjectURL(e.url); } catch (err) { /* ignore */ }
      perfStats.thumbEvictions++;
    }
  }
  function thumbCacheDeletePath(p) {
    const prefix = p + '\u0000';
    for (const k of Array.from(thumbCache.keys())) {
      if (k.indexOf(prefix) === 0) {
        const e = thumbCache.get(k);
        thumbCache.delete(k);
        thumbCacheBytes -= e.bytes;
        try { URL.revokeObjectURL(e.url); } catch (err) { /* ignore */ }
      }
    }
  }
  function clearThumbCache() {
    for (const job of thumbQueue.slice()) cancelThumbJob(job);
    thumbQueue.length = 0;
    for (const job of thumbActiveJobs) {
      job.cancelled = true;
      if (job.controller) { try { job.controller.abort(); } catch (e) { /* ignore */ } }
    }
    thumbActiveJobs.clear();
    thumbJobsByKey.clear();
    for (const e of thumbCache.values()) {
      try { URL.revokeObjectURL(e.url); } catch (err) { /* ignore */ }
    }
    thumbCache.clear();
    thumbCacheBytes = 0;
  }

  function cancelThumbJob(job) {
    if (job.cancelled) return;
    job.cancelled = true;
    const idx = thumbQueue.indexOf(job);
    if (idx >= 0) thumbQueue.splice(idx, 1);
    thumbJobsByKey.delete(job.key);
    perfStats.thumbsCanceled++;
  }

  function requestThumb(item, slot) {
    const key = thumbKey(item);
    slot.key = key;
    const cached = thumbCacheGet(item);
    if (cached) {
      perfStats.thumbsCacheHits++;
      slot.img.dataset.thumbKey = key;
      slot.img.src = cached.url;
      return;
    }
    slot.img.dataset.thumbKey = key;
    let job = thumbJobsByKey.get(key);
    if (!job) {
      job = { key: key, item: item, refs: new Set(), cancelled: false, controller: null, state: 'queued' };
      thumbJobsByKey.set(key, job);
      thumbQueue.push(job);
    }
    job.refs.add(slot);
    slot.thumbJob = job;
    perfStats.thumbsRequested++;
    pumpThumbQueue();
  }

  function releaseThumb(slot) {
    if (!slot || !slot.thumbJob) return;
    const job = slot.thumbJob;
    slot.thumbJob = null;
    job.refs.delete(slot);
    if (job.refs.size === 0) {
      if (job.state === 'queued') {
        cancelThumbJob(job);
      } else if (job.state === 'active' && !job.cancelled) {
        job.cancelled = true;
        if (job.controller) { try { job.controller.abort(); } catch (e) { /* ignore */ } }
        perfStats.thumbsCanceled++;
      }
    }
  }

  function pumpThumbQueue() {
    while (thumbActiveJobs.size < LIMITS.thumbConcurrency && thumbQueue.length) {
      const job = thumbQueue.shift();
      if (!job || job.cancelled || job.refs.size === 0) continue;
      job.state = 'active';
      thumbActiveJobs.add(job);
      decodeThumbJob(job).catch(() => {}).then(() => {
        thumbActiveJobs.delete(job);
        if (thumbJobsByKey.get(job.key) === job) thumbJobsByKey.delete(job.key);
        pumpThumbQueue();
      });
    }
  }

  /* SVG 等 createImageBitmap 不支持的格式：用 <img> 解码到 Canvas 再缩放编码 */
  async function decodeThumbViaImg(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
      if (typeof img.decode === 'function') {
        await img.decode();
      } else {
        await new Promise((resolve, reject) => {
          img.onload = resolve;
          img.onerror = () => reject(new Error('decode failed'));
        });
      }
      const w0 = img.naturalWidth || LIMITS.thumbWidth;
      const h0 = img.naturalHeight || Math.round(LIMITS.thumbWidth * 0.75);
      let tw = LIMITS.thumbWidth;
      let th = Math.max(1, Math.round(tw * h0 / w0));
      if (th > LIMITS.thumbMaxHeight) {
        th = LIMITS.thumbMaxHeight;
        tw = Math.max(1, Math.round(th * w0 / h0));
      }
      const cvs = new OffscreenCanvas(tw, th);
      const ctx = cvs.getContext('2d');
      ctx.drawImage(img, 0, 0, tw, th);
      let outBlob;
      try { outBlob = await cvs.convertToBlob({ type: 'image/webp', quality: 0.8 }); }
      catch (e) { outBlob = await cvs.convertToBlob({ type: 'image/jpeg', quality: 0.82 }); }
      return { outBlob: outBlob, w: tw, h: th };
    } finally {
      try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ }
    }
  }

  async function decodeThumbJob(job) {
    const item = job.item;
    const controller = new AbortController();
    job.controller = controller;
    const thumbTimer = setTimeout(() => { try { controller.abort(); } catch (e) { /* ignore */ } }, 15000);
    try {
      let res = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          res = await fetch(fileUrl(item.path, item.mtimeMs), { signal: controller.signal });
          if (!res.ok) {
            const httpErr = new Error('HTTP ' + res.status);
            httpErr.httpStatus = res.status;
            throw httpErr;
          }
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          const aborted = !!(err && err.name === 'AbortError');
          if (!core.thumbShouldRetry(attempt, aborted, job.cancelled)) throw err;
          /* 瞬时失败（并发 503 / 网络抖动）退避 250ms 重试一次；abort/cancel 不重试 */
          await new Promise((r) => setTimeout(r, 250));
          if (job.cancelled) throw err;
          res = null;
        }
      }
      if (!res) throw lastErr || new Error('缩略图请求失败');
      const blob = await res.blob();
      if (job.cancelled) { perfStats.thumbsCanceled++; return; }
      let outBlob = null;
      let w = 0;
      let h = 0;
      const isSvg = /\.svg$/i.test(item.name);
      if (!isSvg) {
        try {
          let bmp = await createImageBitmap(blob, { resizeWidth: LIMITS.thumbWidth, resizeQuality: 'medium' });
          if (bmp.height > LIMITS.thumbMaxHeight) {
            const b2 = await createImageBitmap(bmp, { resizeHeight: LIMITS.thumbMaxHeight, resizeQuality: 'medium' });
            bmp.close();
            bmp = b2;
          }
          if (job.cancelled) { bmp.close(); return; }
          w = bmp.width;
          h = bmp.height;
          if (typeof OffscreenCanvas !== 'undefined') {
            const cvs = new OffscreenCanvas(w, h);
            cvs.getContext('2d').drawImage(bmp, 0, 0);
            bmp.close();
            try { outBlob = await cvs.convertToBlob({ type: 'image/webp', quality: 0.8 }); }
            catch (e) { outBlob = await cvs.convertToBlob({ type: 'image/jpeg', quality: 0.82 }); }
          } else {
            bmp.close();
            outBlob = blob;
          }
        } catch (bmpErr) {
          outBlob = null;
        }
      }
      if (!outBlob) {
        const viaImg = await decodeThumbViaImg(blob);
        outBlob = viaImg.outBlob;
        w = viaImg.w;
        h = viaImg.h;
      }
      if (job.cancelled) return;
      const url = URL.createObjectURL(outBlob);
      thumbCacheSet(job.key, url, outBlob.size, w, h);
      perfStats.thumbsDecoded++;
      for (const slot of job.refs) {
        if (slot.key !== job.key || !slot.img.isConnected) continue;
        slot.img.src = url;
        slot.thumbJob = null;
      }
    } catch (err) {
      if (err && err.name === 'AbortError') { perfStats.thumbsCanceled++; return; }
      perfStats.thumbsFailed++;
      if (!job.cancelled) {
        for (const slot of job.refs) {
          if (slot.key === job.key) {
            if (slot.onBroken) slot.onBroken();
            slot.thumbJob = null;
          }
        }
      }
    } finally {
      clearTimeout(thumbTimer);
    }
  }

  /* ================= 路径相关缓存失效（重命名 / 删除后调用） ================= */
  function invalidatePath(p) {
    blobCacheDeletePath(p);
    thumbCacheDeletePath(p);
    probeCacheDeletePath(p);
    for (const job of thumbQueue.slice()) {
      if (job.item && samePath(job.item.path, p)) cancelThumbJob(job);
    }
  }

  /* ================= 菜单 ================= */
  function hasImage() { return state.index >= 0 && state.items.length > 0; }

  const MENU_TITLES = { file: '文件', view: '视图', play: '播放', help: '帮助' };
  const MENUS = {
    file: [
      { label: '打开图片…', accel: 'Ctrl+O', cmd: 'openFile' },
      { label: '打开文件夹…', accel: 'Ctrl+Shift+O', cmd: 'openFolder' },
      { sep: true },
      { label: '重命名…', accel: 'F2', cmd: 'rename', enabled: hasImage },
      { label: '移到回收站', accel: 'Delete', cmd: 'delete', enabled: hasImage },
      { label: '在资源管理器中显示', accel: 'Ctrl+E', cmd: 'reveal', enabled: hasImage },
      { sep: true },
      { label: '清空媒体缓存', cmd: 'clearMediaCache' },
      { sep: true },
      { label: '退出', accel: 'Alt+F4', cmd: 'quit' },
    ],
    view: [
      { label: '缩略图网格', accel: 'G', cmd: 'toggleGrid', check: () => state.view === 'grid' },
      { label: '播放列表', accel: 'Ctrl+B', cmd: 'toggleSidebar', check: () => state.sidebarVisible },
      { sep: true },
      { label: '放大', accel: '+', cmd: 'zoomIn', enabled: () => state.imageState === 'ready' },
      { label: '缩小', accel: '-', cmd: 'zoomOut', enabled: () => state.imageState === 'ready' },
      { label: '适应窗口', accel: '0', cmd: 'fit', enabled: () => state.imageState === 'ready' },
      { label: '实际大小 100%', accel: '1', cmd: 'actual', enabled: () => state.imageState === 'ready' },
      { sep: true },
      { label: '向左旋转 90°', accel: 'Shift+R', cmd: 'rotateLeft', enabled: () => state.imageState === 'ready' },
      { label: '向右旋转 90°', accel: 'R', cmd: 'rotateRight', enabled: () => state.imageState === 'ready' },
      { sep: true },
      { label: '全屏', accel: 'F11 / 双击画面', cmd: 'toggleFullscreen', check: () => state.fullscreen },
      { label: '窗口置顶', accel: 'Ctrl+T', cmd: 'toggleAlwaysOnTop', check: () => state.alwaysOnTop },
      { sep: true },
      { label: '滚轮翻页（Shift+滚轮翻转）', cmd: 'toggleWheelMode', check: () => state.wheelMode === 'page' },
    ],
    play: [
      { label: '上一张', accel: '← / PgUp', cmd: 'prev', enabled: hasImage },
      { label: '下一张', accel: '→ / PgDn', cmd: 'next', enabled: hasImage },
      { label: '第一张', accel: 'Home', cmd: 'first', enabled: hasImage },
      { label: '最后一张', accel: 'End', cmd: 'last', enabled: hasImage },
      { sep: true },
      { label: '幻灯片 / 连续播放 播放 / 暂停', accel: '空格', cmd: 'toggleSlideshow', check: () => state.slideshow.active, enabled: hasImage },
      { label: '静音（视频/音频）', accel: 'M', cmd: 'toggleMute', check: () => !!state.prefs.videoMuted, enabled: () => currentIsPlayable() },
      { label: '字幕开关（视频）', accel: 'V', cmd: 'toggleSubtitle', check: () => !!state.sub.enabled, enabled: () => currentIsVideo() },
      { label: '选择字幕…', cmd: 'pickSubtitle', enabled: () => currentIsVideo() },
      { sep: true },
      { label: '减速', accel: '[', cmd: 'speedDown', enabled: () => currentIsPlayable() },
      { label: '加速', accel: ']', cmd: 'speedUp', enabled: () => currentIsPlayable() },
      { section: '幻灯片间隔' },
      { label: '2 秒', cmd: 'setInterval:2000', check: () => state.slideshow.intervalMs === 2000 },
      { label: '3 秒', cmd: 'setInterval:3000', check: () => state.slideshow.intervalMs === 3000 },
      { label: '4 秒', cmd: 'setInterval:4000', check: () => state.slideshow.intervalMs === 4000 },
      { label: '5 秒', cmd: 'setInterval:5000', check: () => state.slideshow.intervalMs === 5000 },
    ],
    help: [
      { label: '检查更新…', cmd: 'checkUpdate' },
      { label: '更新代理设置…', cmd: 'updateProxySettings' },
      { sep: true },
      { label: '快捷键说明', accel: 'F1', cmd: 'shortcuts' },
      { label: '关于 PV LOOK', cmd: 'about' },
    ],
  };

  let openMenuKey = null;
  /* 下拉面板改为挂到 body 的固定定位 portal：不受 .menubar 的 overflow 裁剪与层叠上下文影响 */
  let menuDropdownEl = null;

  function ensureMenuDropdown() {
    if (menuDropdownEl && menuDropdownEl.isConnected) return menuDropdownEl;
    const dd = document.createElement('div');
    dd.id = 'menu-dropdown';
    dd.className = 'dropdown';
    dd.hidden = true;
    dd.addEventListener('click', (e) => e.stopPropagation());
    dd.addEventListener('contextmenu', (e) => e.preventDefault());
    document.body.appendChild(dd);
    menuDropdownEl = dd;
    return dd;
  }

  function buildMenus() {
    els.menubar.innerHTML = '';
    Object.keys(MENUS).forEach((key) => {
      const wrap = document.createElement('div');
      wrap.className = 'menu';
      wrap.dataset.menu = key;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'menu-btn';
      btn.textContent = MENU_TITLES[key];
      btn.addEventListener('click', (e) => { e.stopPropagation(); if (openMenuKey === key) closeMenus(); else openMenu(key); });
      btn.addEventListener('mouseenter', () => { if (openMenuKey && openMenuKey !== key) openMenu(key); });
      wrap.appendChild(btn);
      els.menubar.appendChild(wrap);
    });
    ensureMenuDropdown();
  }

  function positionMenuDropdown(key, dd) {
    const wrap = els.menubar.querySelector('.menu[data-menu="' + key + '"]');
    const btn = wrap && wrap.querySelector('.menu-btn');
    if (!btn || !dd) return;
    const r = btn.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    const margin = 4;
    dd.style.left = '0px';
    dd.style.top = '0px';
    const d = dd.getBoundingClientRect();
    let left = r.left;
    if (left + d.width > vw - margin) left = vw - d.width - margin;
    if (left < margin) left = margin;
    let top = r.bottom - 2;
    if (top + d.height > vh - margin) top = vh - d.height - margin;
    if (top < margin) top = margin;
    dd.style.left = Math.round(left) + 'px';
    dd.style.top = Math.round(top) + 'px';
  }

  function openMenu(key) {
    if (!MENUS[key]) return;
    openMenuKey = key;
    document.querySelectorAll('.menu').forEach((m) => {
      const on = m.dataset.menu === key;
      const b = m.querySelector('.menu-btn');
      if (b) b.classList.toggle('active', on);
    });
    const dd = ensureMenuDropdown();
    fillDropdown(dd, MENUS[key]);
    dd.hidden = false;
    dd.scrollTop = 0;
    positionMenuDropdown(key, dd);
  }

  function closeMenus() {
    openMenuKey = null;
    document.querySelectorAll('.menu').forEach((m) => {
      const b = m.querySelector('.menu-btn');
      if (b) b.classList.remove('active');
    });
    if (menuDropdownEl) menuDropdownEl.hidden = true;
  }

  function fillDropdown(dd, items) {
    dd.innerHTML = '';
    items.forEach((it) => {
      if (it.sep) {
        const s = document.createElement('div');
        s.className = 'menu-sep';
        dd.appendChild(s);
        return;
      }
      if (it.section) {
        const s = document.createElement('div');
        s.className = 'menu-section';
        s.textContent = it.section;
        dd.appendChild(s);
        return;
      }
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'menu-item';
      const enabled = it.enabled ? !!it.enabled() : true;
      row.disabled = !enabled;
      const check = document.createElement('span');
      check.className = 'menu-check';
      check.textContent = it.check && it.check() ? '✓' : '';
      const label = document.createElement('span');
      label.className = 'menu-label';
      label.textContent = it.label;
      const accel = document.createElement('span');
      accel.className = 'menu-accel';
      accel.textContent = it.accel || '';
      row.append(check, label, accel);
      row.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMenus();
        runCommand(it.cmd);
      });
      dd.appendChild(row);
    });
  }

  /* ================= 命令分发 ================= */
  function runCommand(cmd) {
    if (!cmd) return;
    if (cmd.indexOf('setInterval:') === 0) {
      setSlideshowInterval(Number(cmd.slice('setInterval:'.length)));
      return;
    }
    switch (cmd) {
      case 'openFile': cmdOpenFile(); break;
      case 'openFolder': cmdOpenFolder(); break;
      case 'prev': navStep(-1); break;
      case 'next': navStep(1); break;
      case 'first': navTo(0); break;
      case 'last': navTo(state.items.length - 1); break;
      case 'toggleSlideshow': toggleSlideshow(); break;
      case 'togglePlay': toggleSlideshow(); break;
      case 'toggleMute': toggleMute(); break;
      case 'toggleSubtitle': toggleSubtitle(); break;
      case 'pickSubtitle': openSubtitleMenu(); break;
      case 'speedDown': stepSpeed(-1); break;
      case 'speedUp': stepSpeed(1); break;
      case 'zoomIn': zoomBy(1.25); break;
      case 'zoomOut': zoomBy(0.8); break;
      case 'fit': if (state.imageState === 'ready') applyFit(); break;
      case 'actual': setActualSize(); break;
      case 'rotateLeft': rotateBy(-90); break;
      case 'rotateRight': rotateBy(90); break;
      case 'toggleGrid': setView(state.view === 'grid' ? 'single' : 'grid'); break;
      case 'toggleSidebar': toggleSidebar(); break;
      case 'toggleFullscreen': toggleFullscreen(); break;
      case 'toggleAlwaysOnTop': toggleAlwaysOnTop(); break;
      case 'toggleWheelMode': toggleWheelMode(); break;
      case 'rename': cmdRename(); break;
      case 'delete': cmdDelete(); break;
      case 'reveal': { const it = currentItem(); if (it) api.reveal(it.path); break; }
      case 'clearMediaCache': cmdClearMediaCache(); break;
      case 'checkUpdate': checkForUpdates({ manual: true }); break;
      case 'updateProxySettings': openUpdateProxyDialog(); break;
      case 'shortcuts': showShortcuts(); break;
      case 'about': showAbout(); break;
      case 'quit': api.quit(); break;
      default: break;
    }
  }

  /* ================= 打开文件 / 文件夹 ================= */
  async function cmdClearMediaCache() {
    try {
      const n = await api.clearMediaCache();
      showToast('已清空媒体缓存（' + (Number(n) || 0) + ' 个文件）');
    } catch (e) {
      showToast('清空媒体缓存失败');
    }
  }

  async function cmdOpenFile() {
    try {
      const p = await api.openFileDialog();
      if (p) await openPaths([p]);
    } catch (e) { showToast('打开文件失败，请重试'); }
  }

  async function cmdOpenFolder() {
    try {
      const p = await api.openFolderDialog();
      if (p) await openFolder(p, { source: 'external', collectAlbum: 'folder' });
    } catch (e) { showToast('打开文件夹失败，请重试'); }
  }

  async function openPaths(paths) {
    const list = Array.isArray(paths) ? paths : [paths];
    let unsupported = null;
    for (const p of list) {
      if (!p) continue;
      const info = await api.resolvePath(p);
      if (info && info.kind === 'folder') { await openFolder(info.folder, { source: 'external', collectAlbum: 'folder' }); return true; }
      if (info && info.kind === 'image') { return await openFolder(info.folder, { source: 'external', selectFile: info.file, collectAlbum: 'file', albumSingleFile: info.file }); }
      if (info && info.kind === 'video') { return await openFolder(info.folder, { source: 'external', selectFile: info.file, collectAlbum: 'file', albumSingleFile: info.file }); }
      if (info && info.kind === 'audio') { return await openFolder(info.folder, { source: 'external', selectFile: info.file, collectAlbum: 'file', albumSingleFile: info.file }); }
      if (info && info.kind === 'unsupported') unsupported = p;
    }
    if (unsupported) showToast('不支持的文件类型：' + unsupported);
    else showToast('未找到可打开的图片或文件夹');
    return false;
  }

  async function openFolder(folder, opts) {
    const options = opts || {};
    /* 来源隔离：source=external（拖放/对话框/命令行/默认专辑添加）不触碰目录树；source=tree 仅目录树内交互；source=album/restore 不触树也不收专辑 */
    const source = options.source || 'external';
    const collectMode = (options.collectAlbum === 'folder' || options.collectAlbum === 'file') ? options.collectAlbum : false;
    const seq = ++state.folderSeq;
    let res;
    if (options.prefetched) {
      res = options.prefetched;
    } else {
      try {
        res = await api.listImages(folder);
      } catch (err) {
        res = { error: '无法读取文件夹：' + ((err && err.message) || String(err)) };
      }
    }
    /* 竞态保护：只接受最后一次请求的结果，过期响应直接丢弃 */
    if (seq !== state.folderSeq) return false;
    if (!res || res.error) {
      showToast(res && res.error ? res.error : '无法打开文件夹');
      return false;
    }
    state.lastSelectFailure = null;
    if (options.selectFile) {
      const has = (res.items || []).some((it) => samePath(it.path, options.selectFile));
      if (!has && res.truncated) {
        /* 目录被截断且目标不在前 N 项：区分「文件仍存在但超出显示上限」与「文件已不存在」 */
        let exists = false;
        try { if (api.exists) exists = await api.exists(options.selectFile); } catch (e) { exists = false; }
        if (seq !== state.folderSeq) return false;
        if (exists) {
          const lim = res.itemLimit || 50000;
          state.lastSelectFailure = { reason: 'truncated', limit: lim, path: options.selectFile, name: baseName(options.selectFile) };
          showToast('目标文件超出目录显示上限（前 ' + lim + ' 项），无法定位');
          return false;
        }
        if (options.strictSelect) {
          state.lastSelectFailure = { reason: 'missing', path: options.selectFile, name: baseName(options.selectFile) };
          return false;
        }
      } else if (!has && options.strictSelect) {
        state.lastSelectFailure = { reason: 'missing', path: options.selectFile, name: baseName(options.selectFile) };
        return false;
      }
    }
    if (res.truncated && !state.truncatedToastShown) {
      state.truncatedToastShown = true;
      showToast('该目录媒体文件过多，仅显示前 ' + (res.itemLimit || 50000) + ' 项');
    }
    state.albumSelectedKey = '';
    if (state.slideshow.active) pauseSlideshow();
    const folderChanged = !state.folder || !samePath(state.folder, res.folder);
    state.folder = res.folder;
    state.folderName = res.name || baseName(res.folder);
    state.folderSource = source;
    state.gridSelected = -1;
    state.prefs.lastFolder = res.folder;

    if (folderChanged) {
      /* 缩略图与预览按文件夹隔离，切换文件夹即释放，避免内存累积 */
      clearThumbCache();
    }

    /* 仅目录树内交互才更新树节点；外部打开/专辑点击/启动恢复绝不修改目录树（不写 treePrefs、不改展开态） */
    const dataForTree = { folder: res.folder, name: res.name || baseName(res.folder), items: res.items || [], dirs: res.dirs || [], mtimeMs: res.mtimeMs };
    const nodeForFolder = source === 'tree' ? state.tree.nodes.get(pathKey(res.folder)) : null;
    if (nodeForFolder) {
      touchTreeNode(nodeForFolder);
      nodeForFolder.expanded = true;
      /* 树内进入带 prefetched 时节点数据本来就最新，无需重复排序 */
      if (!options.prefetched && Array.isArray(res.dirs)) applyDataToNode(nodeForFolder, dataForTree);
    }
    /* 树内复用节点已排序图片数组；外部/专辑/恢复一律使用本次 listImages 返回的 items 重新排序（不复用可能过期的树节点数据） */
    if (nodeForFolder && nodeForFolder.loaded && !nodeForFolder.error && nodeForFolder.images) {
      state.items = nodeForFolder.images.slice();
    } else {
      state.items = sortItemsForMode(res.items || []);
    }

    /* 默认专辑收录（纯内存临时列表）：仅 external 来源可收录；folder=整目录按当前顺序；file=仅该文件；树内/专辑/恢复一律不收录 */
    if (collectMode !== false && source === 'external') {
      if (collectMode === 'file') {
        const target = options.albumSingleFile || options.selectFile;
        const single = state.items.find((it) => samePath(it.path, target)) || { path: target, name: baseName(target), mtimeMs: 0 };
        collectAlbum('file', res.folder, single);
      } else {
        collectAlbum('folder', res.folder, state.items);
      }
    }

    if (!state.items.length) {
      state.index = -1;
      state.prefs.lastFile = null;
      renderTree();
      if (state.view === 'grid') renderGrid();
      setView('single');
      showEmpty('该文件夹中没有图片', res.folder);
      updateChrome();
      savePrefs({ lastFolder: res.folder, lastFile: null });
      return true;
    }

    let idx = 0;
    if (options.selectFile) {
      const found = state.items.findIndex((it) => samePath(it.path, options.selectFile));
      if (found >= 0) idx = found;
    }
    renderTree();
    if (state.view === 'grid') renderGrid();
    loadImage(idx);
    savePrefs({ lastFolder: res.folder, lastFile: state.items[idx].path });
    return true;
  }

  /* ================= 图片加载（渐进 + 缓存 + 取消过期） ================= */
  function settleLoad(result) {
    const waiters = state.loadWaiters;
    state.loadWaiters = [];
    waiters.forEach((resolve) => resolve(result));
  }

  function waitImage() {
    if (state.imageState !== 'loading') {
      return Promise.resolve({
        ok: state.imageState === 'ready',
        state: state.imageState,
        width: state.naturalW,
        height: state.naturalH,
      });
    }
    return new Promise((resolve) => state.loadWaiters.push(resolve));
  }

  function markContentReady(kind, ms) {
    if (state.contentState !== 'pending') return;
    state.contentState = 'shown';
    const info = { kind: kind, ms: ms == null ? 0 : +Number(ms).toFixed(1) };
    state.lastContent = info;
    const ws = state.contentWaiters;
    state.contentWaiters = [];
    ws.forEach((resolve) => resolve(info));
  }

  function waitContent() {
    if (state.contentState !== 'pending') {
      return Promise.resolve(state.lastContent || { kind: state.contentState, ms: 0 });
    }
    return new Promise((resolve) => state.contentWaiters.push(resolve));
  }

  function releaseDisplayUrl() {
    if (state.displayUrl) {
      try { URL.revokeObjectURL(state.displayUrl); } catch (e) { /* ignore */ }
      state.displayUrl = null;
    }
  }

  function hidePreview(release) {
    if (release) previewSeq++;
    if (state.previewOwnedUrl) {
      try { URL.revokeObjectURL(state.previewOwnedUrl); } catch (e) { /* ignore */ }
    }
    state.previewOwnedUrl = null;
    state.previewUrl = null;
    state.previewVisible = false;
    state.previewSource = '';
    els.preview.classList.remove('ready');
    if (els.preview.getAttribute('src')) els.preview.removeAttribute('src');
  }

  let previewSeq = 0;

  function showPreview(url, logicalW, logicalH, source, ownsUrl) {
    if (state.imageState === 'ready' || state.imageState === 'error') {
      if (ownsUrl) { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }
      return;
    }
    if (state.previewOwnedUrl && state.previewOwnedUrl !== url) {
      try { URL.revokeObjectURL(state.previewOwnedUrl); } catch (e) { /* ignore */ }
      state.previewOwnedUrl = null;
    }
    state.previewUrl = url;
    state.previewOwnedUrl = ownsUrl ? url : null;
    state.previewSource = source;
    state.previewLogicalW = logicalW || 0;
    state.previewLogicalH = logicalH || 0;
    if (!state.naturalW || !state.naturalH) {
      state.naturalW = logicalW || 0;
      state.naturalH = logicalH || 0;
    }
    if (!state.previewVisible) {
      state.previewVisible = true;
      perfStats.previewShown++;
      if (source === 'thumb') perfStats.previewFromThumb++;
      const ms = performance.now() - state.loadStartedAt;
      perfStats.lastFirstContentMs = +ms.toFixed(1);
      markContentReady('preview', ms);
    }
    els.preview.classList.remove('ready');
    els.preview.onload = function () {
      if (state.previewUrl !== url) return;
      els.preview.classList.add('ready');
      renderTransform();
      updateZoomLabel();
      updateStatus();
    };
    els.preview.onerror = function () {
      if (state.previewUrl !== url) return;
      hidePreview(true);
    };
    els.preview.src = url;
  }

  async function generatePreview(blob, dims, token) {
    const mySeq = previewSeq;
    try {
      const maxDim = LIMITS.previewMaxDim;
      let bmp;
      const w = dims ? dims.width : 0;
      const h = dims ? dims.height : 0;
      if (w && h) {
        if (w >= h) bmp = await createImageBitmap(blob, { resizeWidth: Math.min(w, maxDim), resizeQuality: 'medium' });
        else bmp = await createImageBitmap(blob, { resizeHeight: Math.min(h, maxDim), resizeQuality: 'medium' });
      } else {
        bmp = await createImageBitmap(blob, { resizeWidth: maxDim, resizeQuality: 'medium' });
        if (bmp.height > maxDim) {
          const b2 = await createImageBitmap(bmp, { resizeHeight: maxDim, resizeQuality: 'medium' });
          bmp.close();
          bmp = b2;
        }
      }
      if (mySeq !== previewSeq || token !== state.loadSeq) {
        bmp.close();
        perfStats.previewCancelled++;
        return;
      }
      const pw = bmp.width;
      const ph = bmp.height;
      let outBlob = null;
      if (typeof OffscreenCanvas !== 'undefined') {
        const cvs = new OffscreenCanvas(pw, ph);
        cvs.getContext('2d').drawImage(bmp, 0, 0);
        bmp.close();
        try { outBlob = await cvs.convertToBlob({ type: 'image/webp', quality: 0.8 }); }
        catch (e) { outBlob = await cvs.convertToBlob({ type: 'image/jpeg', quality: 0.82 }); }
      } else {
        bmp.close();
      }
      if (mySeq !== previewSeq || token !== state.loadSeq) {
        perfStats.previewCancelled++;
        return;
      }
      if (!outBlob) return;
      const purl = URL.createObjectURL(outBlob);
      perfStats.previewFromBlob++;
      showPreview(purl, dims ? dims.width : pw, dims ? dims.height : ph, 'blob', true);
    } catch (err) {
      perfStats.previewFailed++;
    }
  }

  function loadImage(index) {
    if (!state.items.length) {
      state.index = -1;
      showEmpty();
      return;
    }
    const i = core.clamp(index, 0, state.items.length - 1);
    const prevItem = currentItem();
    if (state.video.active && prevItem) saveVideoPos(prevItem.path, state.video.engine === 'mpv' ? (state.video.currentTime || 0) : (videoEl.currentTime || 0), true);
    state.index = i;
    state.gridSelected = i;
    const item = state.items[i];
    if (itemIsVideo(item) || itemIsAudio(item)) { loadVideo(i, item); return; }
    stopVideo();
    state.rotation = 0;
    state.zoomMode = 'fit';
    state.panX = 0;
    state.panY = 0;
    state.naturalW = 0;
    state.naturalH = 0;
    state.imageState = 'loading';
    state.contentState = 'pending';
    state.lastContent = null;
    const token = ++state.loadSeq;
    const t0 = performance.now();
    state.loadStartedAt = t0;

    /* 立即释放上一张的显示资源（objectURL / 预览层） */
    els.image.classList.remove('ready');
    els.image.removeAttribute('src');
    releaseDisplayUrl();
    hidePreview(true);
    els.errorState.hidden = true;
    els.emptyState.hidden = true;
    els.image.style.left = '50%';
    els.image.style.top = '50%';
    els.image.style.transform = 'translate(-50%, -50%) scale(1) rotate(0deg)';

    if (state.slideshow.active) {
      state.slideshow.elapsedMs = 0;
      scheduleSlideshowTimer();
      startProgressRaf();
    } else {
      state.slideshow.elapsedMs = 0;
    }
    savePrefs({ lastFile: item.path, lastFolder: state.folder });

    runLoadPipeline(item, token);
    schedulePrefetch();
    updateChrome();
    /* 当前图片所在目录被折叠时（用户切换图片 / 幻灯片推进），自动展开并滚动到当前行 */
    if (currentRowIndexNow() < 0 && state.folder && state.folderSource === 'tree' && !state.searchQuery) scheduleRevealCurrentFolder();
  }

  /* 加载流水线：
   *  - 先读文件头拿尺寸（约 1ms），判定是否大图
   *  - 大图：协议直连解码（避免 JS 层 Blob 拷贝），后台预热 Blob 缓存供回看；命中 Blob 缓存时先出低清预览
   *  - 小/中图：走 Blob LRU（命中免磁盘 IO；未命中时 fetch 一次并缓存），objectURL 零 base64 拷贝
   */
  const PROBE_WAIT_BYTES = 1536 * 1024; /* ≥1.5MB 的文件才等待文件头探测（用于大图判定）；小图直接出图 */

  async function runLoadPipeline(item, token) {
    const bytes = item.size || 0;
    const pipeStartAt = performance.now();
    let dims = probeCacheGet(item);
    if (!dims && bytes >= PROBE_WAIT_BYTES) {
      try { dims = await api.probeImage(item.path); } catch (e) { dims = null; }
      if (dims) probeCacheSet(item, dims);
      if (token !== state.loadSeq) return;
    }
    if (dims && state.imageState === 'loading' && (!state.naturalW || !state.naturalH)) {
      state.naturalW = dims.width;
      state.naturalH = dims.height;
      updateStatus();
    }
    const large = core.needsProgressivePreview({ width: dims ? dims.width : 0, height: dims ? dims.height : 0, bytes: bytes });

    if (large) {
      const key = itemKey(item);
      const cached = blobCacheGet(key);
      const thumb = dims ? thumbCacheGet(item) : null;
      if (thumb && dims) showPreview(thumb.url, dims.width, dims.height, 'thumb', false);
      if (cached) {
        /* 回看命中 Blob 缓存：先用同一 Blob 生成低清预览（若可用），再换原图（复用稳定 URL，命中已解码缓存） */
        perfStats.blobCacheHits++;
        perfStats.fullLoads++;
        perfStats.fullFromCache++;
        try {
          if (token !== state.loadSeq) return;
          if (dims && !state.previewVisible) generatePreview(cached.blob, dims, token);
          state.imgSrcAt = performance.now();
          els.image.src = blobEntryUrl(cached);
        } catch (err) {
          if (token !== state.loadSeq) return;
          failLoad(token, (err && err.message) || '解码失败');
        }
        return;
      }
      /* 首次打开大图：协议直连（与基线同路径的解码延迟），后台取 Blob 预热缓存（不阻塞显示） */
      perfStats.fullLoads++;
      state.imgSrcAt = performance.now();
      els.image.src = fileUrl(item.path, item.mtimeMs);
      if (bytes <= LIMITS.blobMaxSingleBytes) {
        getBlob(item).then(() => { perfStats.prefetches++; }, () => { /* 预热失败忽略 */ });
      }
      return;
    }

    /* 小/中图：Blob LRU 管线 */
    let got;
    try {
      got = await getBlob(item);
    } catch (err) {
      if (token !== state.loadSeq) return;
      showToast('图片读取失败，可重试');
      failLoad(token, (err && err.message) || '读取失败');
      return;
    }
    if (token !== state.loadSeq) return;
    perfStats.lastBlobWaitMs = +(performance.now() - pipeStartAt).toFixed(2);
    perfStats.fullLoads++;
    if (got.hit) perfStats.fullFromCache++;
    try {
      let url;
      if (got.entry) {
        /* 缓存条目自带稳定 URL，不随切换 revoke */
        url = blobEntryUrl(got.entry);
      } else {
        releaseDisplayUrl();
        url = URL.createObjectURL(got.blob);
        state.displayUrl = url;
      }
      state.imgSrcAt = performance.now();
      els.image.src = url;
    } catch (err) {
      if (token !== state.loadSeq) return;
      failLoad(token, (err && err.message) || '解码失败');
    }
  }

  function failLoad(token, message) {
    if (token !== state.loadSeq) return;
    state.imageState = 'error';
    state.naturalW = 0;
    state.naturalH = 0;
    els.image.classList.remove('ready');
    hidePreview(true);
    releaseDisplayUrl();
    els.errorState.hidden = false;
    const item = currentItem();
    els.errorName.textContent = item ? item.name + (message ? ' · ' + message : '') : '';
    markContentReady('error');
    settleLoad({ ok: false, state: 'error', width: 0, height: 0 });
    updateChrome();
  }

  function onImageLoad() {
    if (!els.image.getAttribute('src')) return;
    const w = els.image.naturalWidth || 0;
    const h = els.image.naturalHeight || 0;
    if (!w || !h) {
      onImageError();
      return;
    }
    const ms = performance.now() - state.loadStartedAt;
    perfStats.lastFullLoadMs = +ms.toFixed(1);
    state.naturalW = w;
    state.naturalH = h;
    state.imageState = 'ready';
    els.errorState.hidden = true;
    els.emptyState.hidden = true;
    els.image.classList.add('ready');
    hidePreview(true);
    markContentReady('full', ms);
    if (state.zoomMode === 'fit') {
      applyFit();
    } else {
      renderTransform();
      updateZoomLabel();
    }
    if (state.imgSrcAt) {
      perfStats.lastDecodeMs = +(performance.now() - state.imgSrcAt).toFixed(2);
      state.imgSrcAt = 0;
    }
    updateChrome();
    schedulePrefetch();
    /* 立即预热下一张（+1）：与紧随其后的切换共用同一个 inflight 请求；其余方向空闲 140ms 后补取 */
    prefetchNeighbors(true);
    settleLoad({ ok: true, state: 'ready', width: w, height: h });
  }

  function onImageError() {
    if (!els.image.getAttribute('src')) return;
    state.imageState = 'error';
    state.naturalW = 0;
    state.naturalH = 0;
    els.image.classList.remove('ready');
    hidePreview(true);
    els.errorState.hidden = false;
    const item = currentItem();
    els.errorName.textContent = item ? item.name : '';
    markContentReady('error');
    settleLoad({ ok: false, state: 'error', width: 0, height: 0 });
    updateChrome();
  }

  /* ================= 相邻预取（只取 Blob，不提前解码，避免与当前图争抢） ================= */
  let prefetchTimer = 0;
  function schedulePrefetch() {
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(prefetchNeighbors, 140);
  }
  async function prefetchNeighbors(onlyNext) {
    if (!state.items.length) return;
    const targets = [];
    const total = state.items.length;
    const steps = onlyNext ? [1] : (state.slideshow.active ? [1, 2, -1] : [1, -1, 2]);
    for (const d of steps) {
      const idx = core.nextIndex(state.index, total, d, true);
      if (idx !== state.index && targets.indexOf(idx) === -1) targets.push(idx);
    }
    for (const idx of targets) {
      const it = state.items[idx];
      if (!it) continue;
      if (itemIsVideo(it)) continue;
      if (itemIsAudio(it)) continue;
      if (it.size > LIMITS.prefetchMaxBlobBytes) { perfStats.prefetchSkips++; continue; }
      if (blobCache.has(itemKey(it)) || blobInflight.has(itemKey(it))) continue;
      try {
        await getBlob(it);
        perfStats.prefetches++;
      } catch (e) { /* 预取失败不影响当前浏览 */ }
    }
  }

  /* ================= 图片变换 ================= */
  function renderTransform() {
    const vw = els.stage.clientWidth;
    const vh = els.stage.clientHeight;
    const left = (vw / 2 + state.panX) + 'px';
    const top = (vh / 2 + state.panY) + 'px';
    els.image.style.left = left;
    els.image.style.top = top;
    els.image.style.transform = 'translate(-50%, -50%) scale(' + state.scale + ') rotate(' + state.rotation + 'deg)';
    if (state.previewVisible && els.preview.getAttribute('src')) {
      const pw = els.preview.naturalWidth || 0;
      const base = (pw && state.naturalW && state.naturalW > pw) ? state.naturalW / pw : 1;
      els.preview.style.left = left;
      els.preview.style.top = top;
      els.preview.style.transform = 'translate(-50%, -50%) scale(' + (state.scale * base) + ') rotate(' + state.rotation + 'deg)';
    }
    els.stage.classList.toggle('pannable', canPan());
  }

  function canPan() {
    if (state.imageState !== 'ready') return false;
    const eff = effSize();
    const vw = els.stage.clientWidth;
    const vh = els.stage.clientHeight;
    const lim = core.panLimit(eff.width, eff.height, state.scale, vw, vh);
    return lim.x > 0.5 || lim.y > 0.5;
  }

  function applyFit() {
    if (state.imageState !== 'ready') return;
    const vw = els.stage.clientWidth;
    const vh = els.stage.clientHeight;
    const s = core.fitScale(state.naturalW, state.naturalH, vw, vh, state.rotation);
    state.zoomMode = 'fit';
    state.scale = s;
    state.panX = 0;
    state.panY = 0;
    renderTransform();
    updateZoomLabel();
  }

  function setActualSize() {
    if (state.imageState !== 'ready') return;
    const vw = els.stage.clientWidth;
    const vh = els.stage.clientHeight;
    const eff = effSize();
    const p = core.clampPan(0, 0, eff.width, eff.height, 1, vw, vh);
    state.zoomMode = 'manual';
    state.scale = 1;
    state.panX = p.x;
    state.panY = p.y;
    renderTransform();
    updateZoomLabel();
  }

  function zoomBy(factor) {
    if (state.imageState !== 'ready') return;
    const vw = els.stage.clientWidth;
    const vh = els.stage.clientHeight;
    const eff = effSize();
    const next = core.zoomAt(
      { scale: state.scale, panX: state.panX, panY: state.panY },
      state.scale * factor, 0, 0, eff.width, eff.height, vw, vh
    );
    state.zoomMode = 'manual';
    state.scale = next.scale;
    state.panX = next.panX;
    state.panY = next.panY;
    renderTransform();
    updateZoomLabel();
  }

  function rotateBy(delta) {
    if (state.imageState !== 'ready') return;
    state.rotation = core.rotate(state.rotation, delta);
    if (state.zoomMode === 'fit') {
      applyFit();
    } else {
      const vw = els.stage.clientWidth;
      const vh = els.stage.clientHeight;
      const eff = effSize();
      const p = core.clampPan(state.panX, state.panY, eff.width, eff.height, state.scale, vw, vh);
      state.panX = p.x;
      state.panY = p.y;
      renderTransform();
    }
    updateChrome();
  }

  /* 极小窗口自适应：宽度/高度不足时隐藏次要控件、自动收起侧栏（可手动开关）、控制条缩写 */
  function applyResponsiveLayout() {
    const vw = window.innerWidth || document.documentElement.clientWidth || 1200;
    const vh = window.innerHeight || document.documentElement.clientHeight || 800;
    const cls = document.body.classList;
    cls.toggle('narrow', vw < 660);
    cls.toggle('tiny', vw < 470);
    cls.toggle('short', vh < 380);
    if (vw >= 700) state.sidebarOverride = false;
    cls.toggle('auto-narrow', vw < 640 && !state.sidebarOverride);
    layoutTopInfo();
  }

  function relayout() {
    applyResponsiveLayout();
    if (state.video && state.video.active && state.video.engine === 'mpv') syncMpvRect(true);
    if (state.view === 'grid') {
      gridRelayout();
      return;
    }
    if (state.imageState !== 'ready') return;
    if (state.zoomMode === 'fit') {
      applyFit();
    } else {
      const vw = els.stage.clientWidth;
      const vh = els.stage.clientHeight;
      const eff = effSize();
      const p = core.clampPan(state.panX, state.panY, eff.width, eff.height, state.scale, vw, vh);
      state.panX = p.x;
      state.panY = p.y;
      renderTransform();
    }
  }

  /* ================= 视频播放（PotPlayer 风格：播放/暂停/进度/音量/倍速/字幕/续播/混排） ================= */
  const videoEl = els.video;
  let videoPollTimer = 0;
  let directWatchdog = 0;
  const codecSniffCache = new Map();
  let pendingNoResume = false;
  let pendingHashSeek = null;
  let pendingPauseAfterSeek = false;
  let pendingAutoplay = true;
  let pendingStartAt = 0;

  function getSavedVideoPos(p) {
    const m = state.prefs.videoPositions || {};
    const v = m[pathKey(p)];
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : 0;
  }

  function saveVideoPos(p, t, force) {
    if (!p) return;
    const now = Date.now();
    if (!force && now - state.video.lastSaveAt < 1000) return;
    state.video.lastSaveAt = now;
    const m = Object.assign({}, state.prefs.videoPositions || {});
    const k = pathKey(p);
    const dur = state.video.duration || 0;
    let changed = false;
    const tail = dur > 12 ? 3 : Math.max(1.5, dur * 0.15);
    if (t > 3 && (!dur || t < dur - tail)) {
      const v = Math.round(t * 10) / 10;
      if (m[k] !== v) { m[k] = v; changed = true; }
    } else if (Object.prototype.hasOwnProperty.call(m, k)) {
      delete m[k];
      changed = true;
    }
    if (!changed) return;
    const keys = Object.keys(m);
    if (keys.length > 200) keys.slice(0, keys.length - 200).forEach((x) => { delete m[x]; });
    state.prefs.videoPositions = m;
    savePrefs({ videoPositions: m });
  }

  function showMediaLayer(kind) {
    const video = kind === 'video';
    const audio = kind === 'audio';
    document.body.classList.toggle('video-mode', video);
    document.body.classList.toggle('audio-mode', audio);
    if (els.videoLayer) els.videoLayer.hidden = !video;
    if (els.audioLayer) els.audioLayer.hidden = !audio;
  }

  function resetAudioLayer(item) {
    state.video.meta = null;
    if (els.audioCoverImg) { els.audioCoverImg.hidden = true; els.audioCoverImg.removeAttribute('src'); }
    setText(els.audioTitle, item ? baseName(item.name) : '音频');
    setText(els.audioArtist, '');
    setText(els.audioAlbum, '');
    setText(els.audioFile, item ? item.name : '');
    if (els.audioBigPlay) els.audioBigPlay.hidden = true;
  }

  async function loadAudioMeta(item, gen) {
    const v = state.video;
    let meta = null;
    try { meta = await api.audioMeta(item.path); } catch (e) { meta = null; }
    if (gen !== state.video.gen || !v.active) return;
    const probe = v.probe || null;
    const m = {
      title: (meta && meta.title) || '',
      artist: (meta && meta.artist) || '',
      album: (meta && meta.album) || '',
      format: (meta && meta.format) || core.extOf(item.name).toUpperCase(),
      bitrateKbps: (meta && meta.bitrateKbps) || (probe && probe.bitrateKbps) || 0,
      sampleRate: (meta && meta.sampleRate) || (probe && probe.sampleRate) || 0,
      channels: (meta && meta.channels) || (probe && probe.channels) || 0,
      cover: (meta && meta.cover) || '',
    };
    v.meta = m;
    setText(els.audioTitle, m.title || baseName(item.name));
    setText(els.audioArtist, m.artist);
    setText(els.audioAlbum, m.album);
    setText(els.audioFile, item.name + (m.format ? ' · ' + m.format : ''));
    if (m.cover && els.audioCoverImg) {
      els.audioCoverImg.src = m.cover;
      els.audioCoverImg.hidden = false;
    }
    updateStatus();
  }
  function setVideoSpinner(text) {
    if (!els.videoSpinner) return;
    if (text == null) { els.videoSpinner.hidden = true; return; }
    els.videoSpinner.hidden = false;
    setText(els.videoSpinnerText, text);
  }
  function showVideoMessage(msg) {
    if (!els.videoMsg) return;
    if (!msg) { els.videoMsg.hidden = true; return; }
    els.videoMsg.textContent = msg;
    els.videoMsg.hidden = false;
  }
  function updateVideoBigPlay() {
    const v = state.video;
    const show = v.active && v.ready && v.paused && !v.ended && !v.error;
    if (v.kind === 'audio') {
      if (els.videoBigPlay) els.videoBigPlay.hidden = true;
      if (els.audioBigPlay) els.audioBigPlay.hidden = !show;
      return;
    }
    if (els.audioBigPlay) els.audioBigPlay.hidden = true;
    if (!els.videoBigPlay) return;
    els.videoBigPlay.hidden = !show;
  }

  let mpvUnavailable = false;
  let mpvToastShown = false;
  let mpvSubLabelShown = '';

  function mpvActive() { return state.video.active && state.video.engine === 'mpv'; }

  function syncMpvRect(visible) {
    if (!api.mpvSetRect) return;
    const el = els.videoLayer || els.stage;
    if (!el) return;
    const r = el.getBoundingClientRect();
    try { api.mpvSetRect(r.left, r.top, r.width, r.height, !!visible && mpvActive() && !els.videoLayer.hidden); } catch (e) { /* ignore */ }
  }

  function mpvCodecShort(c) {
    let raw = String(c || '').split('/')[0].split('(')[0].trim().toLowerCase();
    if (/hevc|h\.?265/.test(raw)) return 'HEVC';
    if (/h\.?264|avc/.test(raw)) return 'H.264';
    if (/aac/.test(raw)) return 'AAC';
    const map = { h264: 'H.264', hevc: 'HEVC', h265: 'HEVC', aac: 'AAC', dts: 'DTS', ac3: 'AC3', eac3: 'EAC3', mp3: 'MP3', mp2: 'MP2', vp9: 'VP9', vp8: 'VP8', av1: 'AV1', mpeg4: 'MPEG-4', mpeg2video: 'MPEG-2', flv1: 'FLV1', wmav2: 'WMA', opus: 'Opus', vorbis: 'Vorbis', alac: 'ALAC', pcm_s16le: 'PCM' };
    return map[raw] || raw.toUpperCase();
  }

  function mpvFormatLabel(item) {
    const ext = core.extOf(item.name).toLowerCase();
    const map = { mp4: 'MP4(MOV)', m4v: 'MP4(MOV)', mov: 'MP4(MOV)', mkv: 'MKV', webm: 'WEBM', avi: 'AVI', flv: 'FLV', ts: 'MPEG-TS', m2ts: 'MPEG-TS', mts: 'MPEG-TS', mpg: 'MPEG', mpeg: 'MPEG', wmv: 'WMV' };
    return map[ext] || ext.toUpperCase();
  }

  function mpvSubName(t, idx, embeddedIndex) {
    const title = (t && t.title) ? String(t.title) : '';
    const ef = (t && t.externalFilename) ? String(t.externalFilename) : '';
    if (t && t.external && ef) return baseName(ef);
    if (title) return title;
    if (ef) return baseName(ef);
    return '内嵌字幕 #' + (embeddedIndex != null ? embeddedIndex + 1 : (idx + 1));
  }

  function applyMpvSubtitles(st, item) {
    const v = state.video;
    const tracks = (st && Array.isArray(st.tracks)) ? st.tracks : [];
    const subs = tracks.filter((t) => t && t.type === 'sub');
    let embIdx = 0;
    const items = [];
    let selected = null;
    for (let i = 0; i < subs.length; i++) {
      const t = subs[i];
      const isEmb = !t.external;
      const eidx = isEmb ? embIdx++ : null;
      const label = mpvSubName(t, i, eidx);
      const itemObj = { name: label, path: t.externalFilename || ('emb:' + (eidx == null ? i : eidx)), format: t.codec || '', mpvId: t.id, external: !!t.external, embedded: isEmb, embeddedIndex: eidx };
      items.push(itemObj);
      if (t.selected && !selected) selected = itemObj;
    }
    state.sub.items = items;
    if (selected && state.sub.enabled !== false) {
      state.sub.label = selected.name;
      state.sub.activeSource = Object.assign({ kind: 'mpv', itemPath: item ? item.path : '' }, selected);
      const txt = st.subtitleText || '';
      if (!state.sub.cues.length) state.sub.cues = [{ start: 0, end: 1e9, text: txt }];
      else state.sub.cues[0].text = txt;
      state.sub.lastText = txt;
      v.subVisible = st.subtitleVisible !== false && !!txt;
    } else {
      state.sub.label = '';
      state.sub.cues = [];
      state.sub.lastText = '';
      state.sub.activeSource = null;
      v.subVisible = false;
    }
    if (els.videoSubtitle) { els.videoSubtitle.hidden = true; els.videoSubtitle.textContent = ''; }
    updateSubtitleButton();
    if (selected && selected.name && mpvSubLabelShown !== selected.name) {
      mpvSubLabelShown = selected.name;
      showToast('已加载字幕：' + selected.name);
    }
  }

  function handleVideoEndedNative(item) {
    const v = state.video;
    v.ended = true;
    v.paused = true;
    if (item) saveVideoPos(item.path, v.duration, true);
    updateVideoUI();
    if (state.items.length === 1) {
      if (state.slideshow.active) { videoSeek(0); if (api.mpvSetPaused) api.mpvSetPaused(false); }
      return;
    }
    if (state.items.length > 1) {
      const next = core.nextIndex(state.index, state.items.length, 1, true);
      if (state.slideshow.active || next > state.index) { loadImage(next); return; }
    }
    if (state.slideshow.active) pauseSlideshow();
  }

  function applyMpvState(st) {
    const v = state.video;
    if (!v.active || v.engine !== 'mpv' || !st || !st.ok) return;
    const item = currentItem();
    v.mode = 'native';
    v.streaming = false; v.converting = false; v.cacheDone = true;
    if (st.duration && isFinite(st.duration)) v.duration = st.duration;
    if (st.width) v.width = st.width;
    if (st.height) v.height = st.height;
    if (typeof st.position === 'number' && isFinite(st.position)) {
      let pos = st.position;
      if (v.seekPending != null) {
        const delta = pos - v.seekPending;
        if (Math.abs(delta) <= 0.15) { v.seekOffset = 0; v.seekPending = null; }
        else if (delta > 0.2 && delta < 10 && Date.now() <= v.seekDeadline) { v.seekOffset = delta; v.seekPending = null; }
        else if (Date.now() > v.seekDeadline) v.seekPending = null;
      }
      v.currentTime = Math.max(0, pos - (v.seekOffset || 0));
    }
    v.paused = !!st.paused;
    v.ended = !!st.eof;
    if (st.hwdec) v.hwdec = st.hwdec;
    if (item) {
      v.probe = { ok: true, format: mpvFormatLabel(item), videoCodec: mpvCodecShort(st.videoCodec), audioCodec: mpvCodecShort(st.audioCodec), durationMs: Math.round((st.duration || 0) * 1000), width: st.width || 0, height: st.height || 0, subs: [] };
    }
    if (st.error && !v.ready) {
      v.error = st.error;
      v.loading = false;
      showVideoError(st.error);
      resolveVideoWaiters({ ok: false, state: 'error', error: st.error });
      return;
    }
    if (st.ready) {
      if (!v.ready) {
        v.ready = true;
        v.loading = false;
        v.error = null;
        setVideoSpinner(null);
        showVideoMessage(null);
        resolveVideoWaiters({ ok: true, state: 'ready', width: v.width, height: v.height, duration: v.duration, mode: 'native', src: v.src || 'mpv', engine: 'mpv', hwdec: v.hwdec || '' });
      }
      if (item) applyMpvSubtitles(st, item);
      updateVideoUI();
      updateChrome();
    }
    if (item && v.ready) saveVideoPos(item.path, v.currentTime, false);
    if (item && st.eof && !v.eofHandled) {
      v.eofHandled = true;
      handleVideoEndedNative(item);
    }
  }

  async function mpvPoll(gen) {
    const v = state.video;
    if (gen !== v.gen || !v.active || v.engine !== 'mpv') return;
    let st = null;
    try { st = await api.mpvGetState(); } catch (e) { st = null; }
    if (gen !== v.gen || !v.active || v.engine !== 'mpv') return;
    if (st && st.ok) applyMpvState(st);
    videoPollTimer = setTimeout(() => { mpvPoll(gen); }, 80);
  }

  async function startMpvVideo(item, gen, o) {
    const v = state.video;
    o = o || {};
    try {
      const init = await api.mpvInit();
      if (gen !== v.gen || !v.active) return true;
      if (!init || !init.ok) { mpvUnavailable = true; return false; }
      v.engine = 'mpv'; v.mode = 'native'; v.src = 'mpv:' + item.path; v.loading = true; v.ready = false; v.hwdec = ''; v.eofHandled = false;
      syncMpvRect(true);
      if (els.videoSubtitle) els.videoSubtitle.hidden = true;
      let startAt = o.startAt || 0;
      const noResume = o.noResume || o.autoplay === false;
      if (!startAt && !noResume) {
        const saved = getSavedVideoPos(item.path);
        if (saved > 3) startAt = saved;
      }
      const p = state.prefs;
      const volume = p.videoVolume == null ? 100 : p.videoVolume;
      const muted = !!p.videoMuted;
      const speed = clampSpeed(Number(p.videoSpeed) || 1);
      try { videoEl.volume = core.clamp(volume / 100, 0, 1); videoEl.muted = muted; videoEl.playbackRate = speed; } catch (e) { /* ignore */ }
      const paused = o.autoplay === false;
      const r = await api.mpvLoad(item.path, startAt, paused, volume, muted, speed);
      if (gen !== v.gen || !v.active) { try { api.mpvStop(); } catch (e) { /* ignore */ } return true; }
      if (!r || !r.ok) {
        vdbg('mpv load failed ' + JSON.stringify(r));
        try { api.mpvStop(); } catch (e) { /* ignore */ }
        mpvUnavailable = true; v.engine = ''; v.mode = '';
        return false;
      }
      v.currentTime = startAt; v.paused = paused; v.ended = false; v.streaming = false; v.converting = false; v.cacheDone = true;
      v.seekOffset = 0; v.seekPending = startAt > 0 ? startAt : null; v.seekDeadline = Date.now() + 2500;
      mpvToastShown = startAt > 3;
      mpvSubLabelShown = '';
      if (startAt > 3) showToast('已从 ' + core.formatTime(startAt) + ' 续播');
      setVideoSpinner('正在加载视频…');
      updateChrome();
      mpvPoll(gen);
      return true;
    } catch (e) {
      vdbg('mpv start error ' + ((e && e.message) || String(e)));
      try { api.mpvStop(); } catch (e2) { /* ignore */ }
      mpvUnavailable = true; v.engine = ''; v.mode = '';
      return false;
    }
  }

  function stopVideo() {
    const v = state.video;
    if (!v.active) return;
    vdbg('stopVideo ' + (new Error().stack || '').split('\n').slice(2, 4).join(' | '));
    v.gen++;
    if (v.engine === 'mpv') { try { api.mpvStop(); } catch (e) { /* ignore */ } syncMpvRect(false); }
    if (v.jobId) { try { api.videoCancel(v.jobId); } catch (e) { /* ignore */ } v.jobId = 0; }
    if (v.streamJobId && v.streamJobId !== v.jobId) { try { api.videoCancel(v.streamJobId); } catch (e) { /* ignore */ } }
    v.streamJobId = 0;
    if (v.chunked && api.cleanupSeekTemps) { try { api.cleanupSeekTemps(); } catch (e) { /* ignore */ } }
    clearTimeout(videoPollTimer);
    clearTimeout(directWatchdog);
    try { videoEl.pause(); } catch (e) { /* ignore */ }
    try { videoEl.removeAttribute('src'); videoEl.load(); } catch (e) { /* ignore */ }
    v.active = false; v.ready = false; v.loading = false; v.mode = ''; v.converting = false; v.convertProgress = 0; v.convertMode = '';
    v.error = null; v.duration = 0; v.currentTime = 0; v.buffered = 0; v.width = 0; v.height = 0; v.paused = true; v.ended = false;
    v.probe = null; v.fallbackTried = false; v.src = ''; v.kind = ''; v.meta = null; v.streaming = false; v.streamProgress = 0; v.url = ''; v.chunked = false; v.seekTarget = 0;
    v.cacheUrl = ''; v.cacheDone = false; v.streamJobId = 0; v.baseTime = 0; v.seekBusy = false; v.hwdec = ''; v.engine = ''; v.subVisible = false; v.seekOffset = 0; v.seekPending = null; v.seekDeadline = 0;
    pendingNoResume = false; pendingHashSeek = null; pendingPauseAfterSeek = false;
    if (els.audioCoverImg) { els.audioCoverImg.hidden = true; els.audioCoverImg.removeAttribute('src'); }
    if (els.audioBigPlay) els.audioBigPlay.hidden = true;
    clearSubtitleCues('');
    state.sub.items = [];
    state.sub.activeSource = null;
    updateSubtitleButton();
    showMediaLayer('');
    setVideoSpinner(null);
    showVideoMessage(null);
    if (els.videoBigPlay) els.videoBigPlay.hidden = true;
    if (els.progressBuffered) els.progressBuffered.style.width = '0%';
    resolveVideoWaiters({ ok: false, state: 'inactive' });
  }

  function applyVideoPrefs() {
    const p = state.prefs;
    try { videoEl.volume = core.clamp((p.videoVolume == null ? 100 : p.videoVolume) / 100, 0, 1); } catch (e) { /* ignore */ }
    videoEl.muted = !!p.videoMuted;
    try { videoEl.playbackRate = clampSpeed(Number(p.videoSpeed) || 1); } catch (e) { /* ignore */ }
    if (els.videoVolume) els.videoVolume.value = String(p.videoVolume == null ? 100 : p.videoVolume);
    if (els.videoSpeed) els.videoSpeed.value = String(Number(p.videoSpeed) || 1);
    state.sub.enabled = p.subtitleEnabled !== false;
    state.sub.size = p.subtitleSize || 28;
    state.sub.delayMs = p.subtitleDelayMs || 0;
    updateVolumeUI();
  }

  function clampSpeed(x) {
    return core.VIDEO_SPEEDS.indexOf(x) !== -1 ? x : 1;
  }

  function updateVolumeUI() {
    if (!els.btnVMute) return;
    const muted = videoEl.muted || videoEl.volume === 0;
    els.btnVMute.innerHTML = muted ? ICONS.mute : ICONS.volume;
    els.btnVMute.classList.toggle('active-toggle', muted);
    els.btnVMute.title = muted ? '取消静音 (M)' : '静音 (M)';
  }

  /* 音量/静音：立即写入 settings.json（绕过 200ms 防抖），保证“改完立刻关闭窗口”也不丢 */
  function persistVolumePrefs() {
    const patch = {
      videoVolume: state.prefs.videoVolume == null ? 100 : state.prefs.videoVolume,
      videoMuted: !!state.prefs.videoMuted,
    };
    try {
      if (api.savePrefsNow) api.savePrefsNow(patch);
      else savePrefs(patch);
    } catch (e) { /* ignore */ }
  }

  function toggleMute() {
    if (!state.video.active) return;
    const next = !videoEl.muted;
    videoEl.muted = next;
    if (mpvActive()) { try { api.mpvSetMuted(next); } catch (e) { /* ignore */ } }
    state.prefs.videoMuted = next;
    persistVolumePrefs();
    updateVolumeUI();
    updateVideoUI();
    showToast(next ? '已静音' : '取消静音');
  }

  function setVideoVolume(v) {
    const val = core.clamp(Math.round(v), 0, 100);
    videoEl.volume = val / 100;
    state.prefs.videoVolume = val;
    if (val > 0 && videoEl.muted) {
      videoEl.muted = false;
      state.prefs.videoMuted = false;
    }
    if (mpvActive()) {
      try { api.mpvSetVolume(val); } catch (e) { /* ignore */ }
      if (!videoEl.muted) { try { api.mpvSetMuted(false); } catch (e) { /* ignore */ } }
    }
    persistVolumePrefs();
    if (els.videoVolume) els.videoVolume.value = String(val);
    updateVolumeUI();
  }

  function setVideoSpeed(x) {
    const sp = clampSpeed(Number(x) || 1);
    try { videoEl.playbackRate = sp; } catch (e) { /* ignore */ }
    if (mpvActive()) { try { api.mpvSetSpeed(sp); } catch (e) { /* ignore */ } }
    state.prefs.videoSpeed = sp;
    savePrefs({ videoSpeed: sp });
    if (els.videoSpeed) els.videoSpeed.value = String(sp);
    showToast('倍速：' + sp + 'x');
  }

  function stepSpeed(dir) {
    if (!state.video.active) return;
    const cur = clampSpeed(Number(state.prefs.videoSpeed) || 1);
    const i = core.clamp(core.VIDEO_SPEEDS.indexOf(cur) + dir, 0, core.VIDEO_SPEEDS.length - 1);
    setVideoSpeed(core.VIDEO_SPEEDS[i]);
  }

  /* 边转边播期间（完整缓存尚未转完）定位：新起一个 `-ss t` 的临时流式转码，流内容从 t 开始；
     视频元素内时间相对 0，界面用 baseTime + videoEl.currentTime 显示绝对时间。 */
  function startSeekStream(t) {
    const v = state.video;
    const item = currentItem();
    if (!item || !v.probe || v.seekBusy) return false;
    const wasPlaying = !videoEl.paused;
    const gen = v.gen;
    const probe = v.probe;
    v.seekBusy = true;
    v.seekTarget = t;
    vdbg('seek-stream request t=' + t + ' playing=' + wasPlaying);
    setVideoSpinner('正在定位到 ' + core.formatTime(t) + '…');
    updateStatus();
    api.videoPrepareSeek(item.path, probe.mode, probe.videoCodec || '', probe.audioCodec || '', probe.durationMs || 0, Math.round(t * 1000))
      .then((r) => {
        v.seekBusy = false;
        if (gen !== state.video.gen || !v.active) { if (r && r.jobId) { try { api.videoCancel(r.jobId); } catch (e) { /* ignore */ } } return; }
        if (!r || !r.ok) { setVideoSpinner(null); showToast((r && r.error) || '定位失败'); return; }
        const oldStream = v.streamJobId;
        if (oldStream && oldStream !== v.jobId) { try { api.videoCancel(oldStream); } catch (e) { /* ignore */ } }
        v.streamJobId = r.jobId;
        v.baseTime = t;
        v.ready = false;
        pendingAutoplay = wasPlaying;
        pendingStartAt = 0;
        pendingNoResume = true;
        pendingHashSeek = null;
        pendingPauseAfterSeek = false;
        vdbg('seek-stream attach job=' + r.jobId + ' base=' + t);
        attachVideo(item, videoUrl(r.outPath, 'k' + r.jobId), gen, probe.mode, { chunked: true, autoplay: wasPlaying });
      })
      .catch(() => { v.seekBusy = false; setVideoSpinner(null); });
    return true;
  }

  /* 完整缓存已就绪（或普通文件）：重挂载为可 Range 的文件地址并直接定位（原生 seek） */
  function reloadNativeAt(t) {
    const v = state.video;
    const url = v.cacheUrl || v.url;
    if (!url) return false;
    const wasPlaying = !videoEl.paused;
    vdbg('chunked->file reload t=' + t + ' playing=' + wasPlaying);
    if (v.streamJobId && v.streamJobId !== v.jobId) { try { api.videoCancel(v.streamJobId); } catch (e) { /* ignore */ } }
    v.chunked = false;
    v.ready = false;
    v.baseTime = 0;
    v.seekTarget = t;
    pendingAutoplay = wasPlaying;
    pendingStartAt = t;
    pendingNoResume = true;
    pendingHashSeek = null;
    pendingPauseAfterSeek = false;
    videoEl.src = url;
    try { videoEl.load(); } catch (e) { /* ignore */ }
    return true;
  }

  function videoSeek(sec) {
    if (!state.video.active || !state.video.ready) return false;
    const v = state.video;
    const d = v.duration || (isFinite(videoEl.duration) ? videoEl.duration : 0);
    if (!d) return false;
    const t = core.clamp(Number(sec) || 0, 0, Math.max(0, d - 0.05));
    if (v.engine === 'mpv') {
      v.seekPending = t; v.seekDeadline = Date.now() + 1500;
      try { api.mpvSeek(t).catch(() => {}); } catch (e) { return false; }
      v.ended = false;
      return true;
    }
    if (v.chunked) {
      if (v.cacheDone) return reloadNativeAt(t);
      if (!v.streaming) return false;
      return startSeekStream(t);
    }
    try { videoEl.currentTime = t - (v.baseTime || 0); } catch (e) { return false; }
    v.currentTime = t;
    v.ended = false;
    updateVideoProgressBar();
    updateSubtitleAt(t);
    return true;
  }
  function videoSeekBy(delta) {
    return videoSeek((mpvActive() ? (state.video.currentTime || 0) : (videoEl.currentTime || 0)) + delta);
  }

  function vdbg(msg) { try { if (api.debug) api.debug('[v ' + Math.round(performance.now()) + 'ms] ' + msg); } catch (e) { /* ignore */ } }

  function tryPlayVideo() {
    vdbg('play() called paused=' + videoEl.paused + ' muted=' + videoEl.muted + ' rs=' + videoEl.readyState + ' slideshow=' + state.slideshow.active);
    let p;
    try { p = videoEl.play(); } catch (e) { p = null; }
    if (p && typeof p.catch === 'function') {
      p.catch((err) => {
        vdbg('play() rejected ' + (err && err.name) + ' ' + (err && err.message));
        state.video.lastPlayError = (err && err.name ? err.name : 'Error') + ':' + ((err && err.message) || String(err));
        if (err && err.name === 'NotAllowedError') {
          state.video.paused = true;
          updateVideoUI();
          showToast('点击画面或按空格开始播放');
        }
      });
    }
  }

  function resolveVideoWaiters(r) {
    const ws = state.videoWaiters;
    state.videoWaiters = [];
    ws.forEach((f) => { try { f(r); } catch (e) { /* ignore */ } });
  }

  function waitVideo(timeout) {
    const v = state.video;
    return new Promise((resolve) => {
      if (!v.active) { resolve({ ok: false, state: 'inactive' }); return; }
      if (v.error) { resolve({ ok: false, state: 'error', error: v.error }); return; }
      if (v.ready) {
        resolve({ ok: true, state: 'ready', width: v.width, height: v.height, duration: v.duration, mode: v.mode, src: v.src || '' });
        return;
      }
      let done = false;
      const finish = (r) => { if (done) return; done = true; clearTimeout(tm); resolve(r); };
      const tm = setTimeout(() => finish({ ok: false, state: 'timeout', converting: v.converting, mode: v.mode }), timeout || 30000);
      state.videoWaiters.push(finish);
    });
  }

  function videoStateInfo() {
    const v = state.video;
    const isMpv = v.engine === 'mpv';
    return {
      active: v.active, ready: v.ready, mode: v.mode, engine: v.engine || 'html', converting: v.converting, convertProgress: v.convertProgress,
      paused: v.active ? (isMpv ? !!v.paused : !!videoEl.paused) : true,
      currentTime: v.active ? +(isMpv ? (v.currentTime || 0) : (videoEl.currentTime || 0)).toFixed(3) : 0,
      duration: v.active ? +((v.duration || (isMpv ? 0 : (isFinite(videoEl.duration) ? videoEl.duration : 0))) || 0).toFixed(3) : 0,
      width: v.width, height: v.height, error: v.error, src: v.src || '', hwdec: v.hwdec || '',
      muted: isMpv ? !!state.prefs.videoMuted : !!videoEl.muted, volume: isMpv ? Math.round(state.prefs.videoVolume == null ? 100 : state.prefs.videoVolume) : Math.round((videoEl.volume || 0) * 100), speed: isMpv ? clampSpeed(Number(state.prefs.videoSpeed) || 1) : (videoEl.playbackRate || 1),
      buffered: v.buffered || 0, readyState: isMpv ? (v.ready ? 4 : 0) : (v.active ? videoEl.readyState : 0), pausedProp: v.active ? (isMpv ? !!v.paused : videoEl.paused) : true, ended: v.active ? (isMpv ? !!v.ended : videoEl.ended) : false, lastPlayError: v.lastPlayError || '', visibility: document.visibilityState, probe: v.probe ? { format: v.probe.format, videoCodec: v.probe.videoCodec, audioCodec: v.probe.audioCodec, subs: (v.probe.subs || []).length } : null,
      subtitle: { enabled: !!state.sub.enabled, label: state.sub.label || '', cues: state.sub.cues.length, text: state.sub.lastText || '', items: (state.sub.items || []).length },
    };
  }

  function showVideoError(msg) {
    const v = state.video;
    v.error = msg || '无法播放该视频';
    v.loading = false;
    v.converting = false;
    v.ready = false;
    v.paused = true;
    setVideoSpinner(null);
    showVideoMessage(v.error);
    resolveVideoWaiters({ ok: false, state: 'error', error: v.error });
    updateVideoUI();
    updateChrome();
  }

  async function sniffCodecs(item) {
    if (!api.mediaCodecs) return null;
    const ext = core.extOf(item.name);
    if (!(ext === 'mp4' || ext === 'm4v' || ext === 'mov' || ext === 'm4a' || ext === 'm4b')) return null;
    const key = item.path + '|' + item.mtimeMs;
    if (codecSniffCache.has(key)) return codecSniffCache.get(key);
    let r = null;
    try { r = await api.mediaCodecs(item.path); } catch (e) { r = null; }
    codecSniffCache.set(key, r || { ok: false });
    return r || { ok: false };
  }

  /* 直连失败（error 事件 / videoWidth=0 的“无声黑屏” / 超时无响应）统一回退：内置 ffmpeg 探测并转封装/转码 */
  function fallbackFromDirect(item, reason) {
    const v = state.video;
    if (!v.active) return;
    v.fallbackTried = true;
    v.gen++;
    const g = v.gen;
    v.ready = false; v.loading = true; v.error = null; v.width = 0; v.height = 0; v.duration = 0; v.currentTime = 0; v.buffered = 0;
    v.paused = true; v.ended = false;
    clearTimeout(directWatchdog);
    try { videoEl.pause(); } catch (e) { /* ignore */ }
    try { videoEl.removeAttribute('src'); videoEl.load(); } catch (e) { /* ignore */ }
    vdbg('fallbackFromDirect reason=' + reason + ' name=' + item.name);
    showVideoMessage(null);
    setVideoSpinner('正在转码该媒体的编码…');
    updateVideoUI();
    updateChrome();
    prepareAndPlay(item, g, { autoplay: true });
  }

  function armDirectWatchdog(gen, kind) {
    clearTimeout(directWatchdog);
    directWatchdog = setTimeout(() => {
      const v = state.video;
      if (!v.active || v.gen !== gen) return;
      if (v.mode !== 'direct' || v.fallbackTried || v.ready || v.error) return;
      const item = currentItem();
      if (!item) return;
      fallbackFromDirect(item, 'watchdog:no-metadata-' + kind);
    }, kind === 'audio' ? 8000 : 6000);
  }

  async function loadVideo(i, item, opts) {
    const o = opts || {};
    vdbg('loadVideo index=' + i + ' name=' + item.name);
    stopVideo();
    state.video.gen++;
    const gen = state.video.gen;
    const v = state.video;
    const isAudio = itemIsAudio(item);
    v.active = true; v.ready = false; v.loading = true; v.mode = ''; v.error = null; v.duration = 0; v.currentTime = 0; v.buffered = 0;
    v.kind = isAudio ? 'audio' : 'video'; v.meta = null; v.streaming = false; v.streamProgress = 0; v.url = ''; v.chunked = false; v.seekTarget = 0;
    v.cacheUrl = ''; v.cacheDone = false; v.streamJobId = 0; v.baseTime = 0; v.seekBusy = false; v.hwdec = ''; v.engine = ''; v.subVisible = false; v.seekOffset = 0; v.seekPending = null; v.seekDeadline = 0;
    pendingNoResume = false; pendingHashSeek = null; pendingPauseAfterSeek = false;
    v.width = 0; v.height = 0; v.paused = true; v.ended = false; v.converting = false; v.convertProgress = 0; v.convertMode = '';
    v.probe = null; v.fallbackTried = false; v.jobId = 0; v.src = '';
    state.imageState = 'video';
    state.contentState = 'pending';
    state.lastContent = null;
    state.naturalW = 0; state.naturalH = 0;
    state.rotation = 0; state.zoomMode = 'fit'; state.panX = 0; state.panY = 0;
    els.image.classList.remove('ready');
    els.image.removeAttribute('src');
    releaseDisplayUrl();
    hidePreview(true);
    els.errorState.hidden = true;
    els.emptyState.hidden = true;
    clearSubtitleCues('');
    state.sub.items = [];
    updateSubtitleButton();
    showMediaLayer(v.kind);
    showVideoMessage(null);
    if (isAudio) resetAudioLayer(item);
    setVideoSpinner(isAudio ? '正在打开音频…' : '正在打开视频…');
    if (state.slideshow.active) { clearTimeout(state.slideshow.timerId); state.slideshow.timerId = 0; }
    savePrefs({ lastFile: item.path, lastFolder: state.folder });
    applyVideoPrefs();
    updateChrome();
    if (currentRowIndexNow() < 0 && state.folder && state.folderSource === 'tree' && !state.searchQuery) scheduleRevealCurrentFolder();

    if (!isAudio && !mpvUnavailable && api.mpvInit && api.mpvLoad) {
      const handled = await startMpvVideo(item, gen, o);
      if (handled) return;
      if (gen !== state.video.gen || !v.active) return;
      v.engine = ''; v.mode = ''; v.error = null; v.ready = false; v.loading = true;
      setVideoSpinner('正在加载视频…');
    }
    if (isAudio) {
      let direct = core.isDirectAudio(item.name);
      if (direct) {
        const sniff = await sniffCodecs(item);
        if (gen !== state.video.gen || !v.active) return;
        if (sniff && sniff.ok && sniff.audioCodec && !core.audioCodecIsDirect(sniff.audioCodec)) {
          vdbg('sniff ' + item.name + ' audioCodec=' + sniff.audioCodec + ' -> 音频转码');
          direct = false;
        }
      }
      if (gen !== state.video.gen || !v.active) return;
      if (direct) attachVideo(item, videoUrl(item.path, item.mtimeMs), gen, 'direct', o);
      else await prepareAndPlay(item, gen, o);
    } else {
      let direct = core.isDirectVideo(item.name);
      if (direct) {
        const ext = core.extOf(item.name);
        if (ext === 'mp4' || ext === 'm4v' || ext === 'mov') {
          const sniff = await sniffCodecs(item);
          if (gen !== state.video.gen || !v.active) return;
          if (sniff && sniff.ok) {
            const badVideo = sniff.videoCodec && !core.videoCodecIsDirect(sniff.videoCodec);
            const badAudio = sniff.audioCodec && !core.audioCodecIsDirect(sniff.audioCodec);
            if (badVideo || badAudio) {
              vdbg('sniff ' + item.name + ' videoCodec=' + sniff.videoCodec + ' audioCodec=' + sniff.audioCodec + ' -> 转码');
              direct = false;
            }
          }
        }
      }
      if (gen !== state.video.gen || !v.active) return;
      if (direct) attachVideo(item, videoUrl(item.path, item.mtimeMs), gen, 'direct', o);
      else await prepareAndPlay(item, gen, o);
    }
  }

  function attachVideo(item, src, gen, mode, o) {
    const v = state.video;
    vdbg('attachVideo name=' + item.name + ' mode=' + mode + ' gen=' + gen + '/' + v.gen + ' active=' + v.active + ' chunked=' + !!o.chunked);
    if (gen !== v.gen || !v.active) return;
    o = o || {};
    v.mode = mode;
    v.src = src;
    v.url = src;
    v.chunked = !!o.chunked;
    v.loading = true;
    v.ready = false;
    if (mode === 'direct') armDirectWatchdog(gen, v.kind || 'video');
    else clearTimeout(directWatchdog);
    pendingAutoplay = o.autoplay !== false;
    pendingStartAt = o.startAt || 0;
    setVideoSpinner(mode === 'direct' ? '正在加载视频…' : '正在加载…');
    videoEl.src = src;
    try { videoEl.load(); } catch (e) { /* ignore */ }
  }

  async function prepareAndPlay(item, gen, o) {
    const v = state.video;
    const isAudio = v.kind === 'audio';
    try {
      setVideoSpinner(isAudio ? '正在解析音频格式…' : '正在解析视频格式…');
      const probe = await api.videoProbe(item.path);
      if (gen !== v.gen || !v.active) return;
      v.probe = probe;
      if (!probe || !probe.ok) { showVideoError((probe && probe.error) || '无法解析该视频文件'); return; }
      v.duration = (probe.durationMs || 0) / 1000;
      v.width = probe.width || 0;
      v.height = probe.height || 0;
      if (probe.mode === 'direct') { attachVideo(item, videoUrl(item.path, item.mtimeMs), gen, 'direct', o); return; }
      const prep = await api.videoPrepare(item.path, probe.mode, probe.videoCodec || '', probe.audioCodec || '', probe.durationMs || 0, probe.startSeconds || 0);
      if (gen !== v.gen || !v.active) { if (prep && prep.jobId) { try { api.videoCancel(prep.jobId); } catch (e) { /* ignore */ } } return; }
      if (!prep || !prep.ok) { showVideoError((prep && prep.error) || '无法准备视频'); return; }
      if (prep.hwdec && prep.hwdec !== 'auto') v.hwdec = prep.hwdec;
      v.cacheUrl = videoUrl(prep.outPath, 'c1');
      if (prep.cached || prep.state === 'done') {
        v.cacheDone = true;
        attachVideo(item, v.cacheUrl, gen, probe.mode, o);
        return;
      }
      v.jobId = prep.jobId; /* 完整版（缓存）任务；边转边播时它在后台继续跑，完成后写入缓存 */
      v.cacheDone = false;
      v.converting = true;
      v.convertProgress = 0;
      v.convertMode = probe.mode;
      const canStream = !!prep.streaming;
      let attachedEarly = false;
      updateProgress();
      const finishCache = (err) => {
        v.converting = false;
        v.jobId = 0;
        v.convertProgress = 1;
        if (err) {
          v.streaming = false;
          v.cacheDone = false;
          if (attachedEarly) showToast(err);
          else showVideoError(err);
          return;
        }
        v.streaming = false;
        v.cacheDone = true;
        if (attachedEarly) {
          vdbg('stream job done while playing; cache ready');
          updateStatus();
        } else {
          attachVideo(item, v.cacheUrl, gen, probe.mode, o);
        }
      };
      const tick = async () => {
        if (gen !== v.gen || !v.active || !v.jobId) return;
        let st = null;
        try { st = await api.videoJob(v.jobId); } catch (e) { st = null; }
        if (gen !== v.gen || !v.active) return;
        if (!st || !st.ok) { videoPollTimer = setTimeout(tick, 250); return; }
        if (st.hwdec && st.hwdec !== 'pending') v.hwdec = st.hwdec;
        if (st.state === 'running') {
          v.convertProgress = st.progress || 0;
          if (st.fallback) v.convertMode = 'transcode';
          if (canStream && st.streamReady && !attachedEarly) {
            attachedEarly = true;
            v.converting = false;
            v.streaming = true;
            v.streamProgress = st.progress || 0;
            v.streamJobId = v.jobId;
            v.baseTime = 0;
            vdbg('stream attach early job=' + v.jobId + ' progress=' + v.convertProgress + ' outMs=' + (st.outTimeMs || 0));
            attachVideo(item, videoUrl(st.outPath, 's' + v.jobId), gen, probe.mode, Object.assign({}, o, { chunked: true }));
            updateStatus();
          }
          if (!attachedEarly) {
            const pct = Math.round((st.progress || 0) * 100);
            const hwSpin = (!isAudio && v.hwdec && v.hwdec !== 'software' && v.hwdec !== 'pending' && v.hwdec !== 'auto') ? ' · 硬解' : '';
            setVideoSpinner((isAudio ? '正在转码音频 ' : (probe.mode === 'remux' ? '正在转封装（无需重编码） ' : '正在转码 ')) + pct + '%' + hwSpin);
            updateVideoProgressBar();
            updateStatus();
          } else {
            v.streamProgress = st.progress || 0;
            updateStatus();
          }
          videoPollTimer = setTimeout(tick, attachedEarly ? 150 : 60);
        } else if (st.state === 'done') {
          finishCache(null);
        } else if (st.state === 'cancelled') {
          v.converting = false;
          v.streaming = false;
          v.jobId = 0;
        } else {
          finishCache(st.error || '视频转换失败');
        }
      };
      setVideoSpinner(isAudio ? '正在转码音频…' : (probe.mode === 'remux' ? '正在转封装（无需重编码）…' : '正在转码…'));
      updateChrome();
      tick();
    } catch (err) {
      if (gen === v.gen) showVideoError('无法准备视频：' + ((err && err.message) || String(err)));
    }
  }

  function onVideoLoadedMetadata() {
    const v = state.video;
    if (!v.active) return;
    const item = currentItem();
    if (!item) return;
    const isAudioMeta = v.kind === 'audio';
    /* 容器解析成功但画面尺寸为 0：说明视频编码无法被 WebView2 解码（如 HEVC hvc1/hev1）——
       此时不会触发 error 事件，若继续播放就是“有声黑屏”，必须主动回退转码 */
    if (!isAudioMeta && !(videoEl.videoWidth > 0 && videoEl.videoHeight > 0)) {
      if (v.mode === 'direct' && !v.fallbackTried) {
        fallbackFromDirect(item, 'no-video-frame(w=0,h=0)');
        return;
      }
      showVideoError('无法解码该视频的画面（编码不受支持或文件已损坏）');
      return;
    }
    clearTimeout(directWatchdog);
    v.ready = true;
    v.loading = false;
    if (!v.chunked && isFinite(videoEl.duration) && videoEl.duration > 0) v.duration = videoEl.duration;
    if (videoEl.videoWidth) { v.width = videoEl.videoWidth; v.height = videoEl.videoHeight; }
    setVideoSpinner(null);
    showVideoMessage(null);
    applyVideoPrefs();
    const isAudio = isAudioMeta;
    let startAt = pendingStartAt;
    pendingStartAt = 0;
    const hashSeek = pendingHashSeek;
    pendingHashSeek = null;
    const noResume = pendingNoResume || hashSeek != null || v.baseTime > 0;
    pendingNoResume = false;
    if (v.baseTime > 0) {
      /* 边转边播定位流：流内容本身从 baseTime 开始，视频元素内时间为相对 0 */
      v.currentTime = v.baseTime + (videoEl.currentTime || 0);
      v.seekTarget = v.baseTime;
      pendingPauseAfterSeek = false;
    } else if (hashSeek != null) {
      /* 分片流媒体片段定位（#t=）：浏览器会从目标时间开始解码；若原本是暂停状态，定位到位后再暂停 */
      v.currentTime = hashSeek;
      v.seekTarget = hashSeek;
      if (!pendingAutoplay) pendingPauseAfterSeek = true;
    } else if (!startAt && !noResume) {
      const saved = getSavedVideoPos(item.path);
      const resTail = v.duration > 12 ? 3 : Math.max(1.5, v.duration * 0.15);
      if (saved > 3 && (!v.duration || saved < v.duration - resTail)) startAt = saved;
    }
    if (hashSeek == null && v.baseTime <= 0 && startAt > 0.2) {
      try { videoEl.currentTime = startAt; } catch (e) { /* ignore */ }
      if (startAt > 3 && !noResume) showToast('已从 ' + core.formatTime(startAt) + ' 续播');
    }
    if (isAudio) {
      clearSubtitleCues('');
      updateSubtitleButton();
      loadAudioMeta(item, v.gen);
    } else {
      loadSubtitlesFor(item, v.gen);
    }
    if (pendingAutoplay) tryPlayVideo();
    updateVideoUI();
    updateChrome();
    resolveVideoWaiters({ ok: true, state: 'ready', width: v.width, height: v.height, duration: v.duration, mode: v.mode, src: v.src || '' });
  }

  function onVideoLoadedData() {
    if (state.video.active) updateVideoUI();
  }

  function onVideoPlayPause() {
    if (!state.video.active) return;
    const v = state.video;
    vdbg('event ' + (videoEl.paused ? 'pause' : 'play') + ' t=' + (videoEl.currentTime || 0).toFixed(2) + ' ss=' + state.slideshow.active);
    v.paused = videoEl.paused;
    v.ended = videoEl.ended;
    if (!videoEl.paused) { v.error = null; showVideoMessage(null); }
    updateVideoUI();
    updateSlideshowUI();
  }

  function onVideoTimeUpdate() {
    const v = state.video;
    if (!v.active) return;
    v.currentTime = (v.baseTime || 0) + (videoEl.currentTime || 0);
    if (!v.chunked && isFinite(videoEl.duration) && videoEl.duration > 0) v.duration = videoEl.duration;
    if (pendingPauseAfterSeek && !videoEl.paused && v.currentTime >= v.seekTarget - 0.12) {
      vdbg('pause-after-seek reached t=' + v.currentTime.toFixed(2) + ' target=' + v.seekTarget);
      pendingPauseAfterSeek = false;
      try { videoEl.pause(); } catch (e) { /* ignore */ }
    }
    updateVideoUI();
    updateSubtitleAt(v.currentTime);
    const item = currentItem();
    if (item) saveVideoPos(item.path, v.currentTime, false);
  }

  function onVideoProgress() {
    const v = state.video;
    if (!v.active) return;
    try {
      if (videoEl.buffered && videoEl.buffered.length) v.buffered = (v.baseTime || 0) + videoEl.buffered.end(videoEl.buffered.length - 1);
    } catch (e) { /* ignore */ }
    updateVideoProgressBar();
  }

  function onVideoError() {
    const v = state.video;
    if (!v.active) return;
    const item = currentItem();
    if (!item) return;
    if (v.mode === 'direct' && !v.fallbackTried) {
      /* 直连失败（error 事件）：回退到内置 ffmpeg 探测并转封装/转码 */
      fallbackFromDirect(item, 'error-code-' + (videoEl.error ? videoEl.error.code : 0));
      return;
    }
    if (v.converting) return; /* 转换期间 src 为空触发的错误忽略 */
    const code = videoEl.error ? videoEl.error.code : 0;
    const detail = code === 4 ? '格式或编码不受支持' : (code === 3 ? '解码失败' : (code === 2 ? '读取文件失败' : '未知错误'));
    showVideoError('无法播放该视频：' + detail);
  }

  function onVideoEnded() {
    const v = state.video;
    if (!v.active) return;
    v.ended = true;
    v.paused = true;
    const item = currentItem();
    if (item) saveVideoPos(item.path, v.duration, true);
    updateVideoUI();
    if (state.items.length === 1) {
      if (state.slideshow.active) { videoSeek(0); tryPlayVideo(); }
      return;
    }
    if (state.items.length > 1) {
      const next = core.nextIndex(state.index, state.items.length, 1, true);
      if (state.slideshow.active || next > state.index) {
        loadImage(next);
        return;
      }
    }
    if (state.slideshow.active) pauseSlideshow();
  }

  function updateVideoProgressBar() {
    const v = state.video;
    if (!v.active) return;
    if (v.converting) {
      const p = core.clamp(v.convertProgress || 0, 0, 1);
      const w = (p * 100).toFixed(2) + '%';
      if (els.progressFill.style.width !== w) els.progressFill.style.width = w;
      if (els.progressBuffered) els.progressBuffered.style.width = '0%';
      setText(els.progressText, (v.convertMode === 'remux' ? '转封装 ' : '转码 ') + Math.round(p * 100) + '%');
      return;
    }
    const d = v.duration || (isFinite(videoEl.duration) ? videoEl.duration : 0);
    const cur = v.currentTime || 0;
    const frac = d > 0 ? core.clamp(cur / d, 0, 1) : 0;
    const w = (frac * 100).toFixed(2) + '%';
    if (els.progressFill.style.width !== w) els.progressFill.style.width = w;
    const bf = d > 0 ? core.clamp((v.buffered || 0) / d, 0, 1) : 0;
    const bw = (bf * 100).toFixed(2) + '%';
    if (els.progressBuffered && els.progressBuffered.style.width !== bw) els.progressBuffered.style.width = bw;
    setText(els.progressText, core.formatTime(cur) + ' / ' + core.formatTime(d));
  }

  function updateVideoUI() {
    const v = state.video;
    if (!v.active) return;
    updateVideoProgressBar();
    const playing = v.ready && (mpvActive() ? (!v.paused && !v.ended) : (!videoEl.paused && !videoEl.ended));
    if (!mpvActive()) v.paused = !playing;
    const active = state.slideshow.active || playing;
    if (els.progressFill.classList.contains('playing') !== playing) els.progressFill.classList.toggle('playing', playing);
    els.btnSlideshow.innerHTML = active ? ICONS.pause : ICONS.play;
    els.btnSlideshow.classList.toggle('active', active);
    els.btnSlideshow.setAttribute('aria-pressed', active ? 'true' : 'false');
    els.btnSlideshow.title = active ? '播放中，点击暂停 (空格)' : '播放 (空格)';
    slideshowUiActive = active;
    updateVideoBigPlay();
    updateStatus();
    updateZoomLabel();
  }

  /* ---- 字幕：外挂（同目录同名 srt/ass/ssa/vtt）+ mkv 内嵌字幕轨（ffmpeg 抽取） ---- */
  function clearSubtitleCues(label) {
    state.sub.cues = [];
    state.sub.label = label || '';
    state.sub.lastText = '';
    if (els.videoSubtitle) {
      els.videoSubtitle.hidden = true;
      els.videoSubtitle.textContent = '';
    }
  }

  function updateSubtitleButton() {
    if (!els.btnVSub) return;
    const has = state.sub.cues.length > 0;
    els.btnVSub.classList.toggle('active', has && state.sub.enabled);
    els.btnVSub.textContent = has ? (state.sub.enabled ? '字幕 开' : '字幕 关') : '字幕';
    els.btnVSub.title = has ? ('字幕：' + state.sub.label + '（V 开关，点击选择）') : '字幕（点击选择外挂或内嵌字幕）';
  }

  function updateSubtitleAt(t) {
    const s = state.sub;
    const v = state.video;
    if (!els.videoSubtitle) return;
    if (!v.active || !s.cues.length || !s.enabled) {
      if (!els.videoSubtitle.hidden) { els.videoSubtitle.hidden = true; els.videoSubtitle.textContent = ''; }
      s.lastText = '';
      return;
    }
    const cue = core.cueAt(s.cues, (t || 0) + (s.delayMs || 0) / 1000);
    const text = cue ? cue.text : '';
    if (text !== s.lastText) {
      s.lastText = text;
      els.videoSubtitle.textContent = text;
      els.videoSubtitle.hidden = !text;
    }
    const fs = (s.size || 28) + 'px';
    if (els.videoSubtitle.style.fontSize !== fs) els.videoSubtitle.style.fontSize = fs;
  }

  async function loadSubtitlesFor(item, gen) {
    /* 同一媒体重新挂载（边转边播 seek 流 / 回退转码 / 缓存完成重载）时保留已选字幕（含内嵌字幕），
       避免重新触发 loadSubtitlesFor 清空 cues 导致字幕丢失或重复弹「已加载字幕」toast */
    const prevSrc = state.sub.activeSource;
    const keepSub = !!(prevSrc && prevSrc.itemPath && samePath(prevSrc.itemPath, item.path) && state.sub.cues && state.sub.cues.length);
    if (!keepSub) {
      state.sub.cues = [];
      state.sub.label = '';
      state.sub.lastText = '';
      state.sub.activeSource = null;
      if (els.videoSubtitle) { els.videoSubtitle.hidden = true; els.videoSubtitle.textContent = ''; }
    }
    updateSubtitleButton();
    try {
      const list = await api.subtitleFind(item.path);
      if (gen !== state.video.gen || !state.video.active) return;
      state.sub.items = Array.isArray(list) ? list : [];
      if (keepSub) {
        updateSubtitleAt(state.video.currentTime || (videoEl.currentTime || 0));
        return;
      }
      if (state.sub.items.length && state.sub.enabled) {
        const s0 = state.sub.items[0];
        await applySubtitleSource({ kind: 'external', path: s0.path, name: s0.name, format: s0.format });
      }
    } catch (e) { /* 字幕加载失败不影响播放 */ }
  }

  async function applySubtitleSource(src) {
    const gen = state.video.gen;
    const item = currentItem();
    if (!item) return false;
    try {
      let res;
      if (src.kind === 'external') res = await api.subtitleRead(src.path);
      else res = await api.subtitleExtract(item.path, src.index);
      if (gen !== state.video.gen) return false;
      if (!res || !res.ok) { showToast((res && res.error) || '加载字幕失败'); return false; }
      const parsed = core.parseSubtitles(res.text, res.format || src.format);
      if (!parsed.cues.length) { showToast('字幕文件里没有可用字幕'); return false; }
      state.sub.activeSource = Object.assign({}, src, { itemPath: item.path });
      state.sub.cues = parsed.cues;
      state.sub.label = src.name || ('内嵌字幕 #' + ((src.index || 0) + 1));
      state.sub.lastText = '';
      state.sub.enabled = true;
      savePrefs({ subtitleEnabled: true });
      updateSubtitleButton();
      updateSubtitleAt(state.video.currentTime || (videoEl.currentTime || 0));
      showToast('已加载字幕：' + state.sub.label + '（' + parsed.cues.length + ' 条）');
      return true;
    } catch (e) {
      showToast('加载字幕失败');
      return false;
    }
  }

  async function chooseSubtitleItem(key) {
    if (mpvActive()) {
      const v = state.video;
      if (key === 'off') {
        state.sub.enabled = false;
        savePrefs({ subtitleEnabled: false });
        try { await api.mpvSetSubtitle('off', '', -1, state.sub.delayMs || 0, state.sub.size || 28, false); } catch (e) { /* ignore */ }
        state.sub.cues = []; state.sub.label = ''; state.sub.lastText = ''; state.sub.activeSource = null; v.subVisible = false;
        updateSubtitleButton();
        return true;
      }
      if (key.indexOf('ext:') === 0 || key.indexOf('emb:') === 0) {
        const pth = key.slice(4);
        let s = (state.sub.items || []).find((x) => x.path === pth || x.name === pth);
        if (!s && key.indexOf('emb:') === 0) s = (state.sub.items || []).filter((x) => x.embedded)[Number(pth)] || (state.sub.items || [])[Number(pth)];
        if (!s) { showToast('未找到该字幕轨'); return false; }
        state.sub.enabled = true;
        savePrefs({ subtitleEnabled: true });
        try { await api.mpvSetSubtitle('sid', '', s.mpvId, state.sub.delayMs || 0, state.sub.size || 28, true); } catch (e) { /* ignore */ }
        state.sub.label = s.name;
        state.sub.activeSource = Object.assign({ kind: 'mpv', itemPath: currentItem() ? currentItem().path : '' }, s);
        state.sub.cues = [{ start: 0, end: 1e9, text: state.sub.lastText || '' }];
        state.sub.lastText = '';
        updateSubtitleButton();
        showToast('已加载字幕：' + s.name);
        return true;
      }
      return false;
    }
    if (key === 'off') {
      state.sub.enabled = false;
      savePrefs({ subtitleEnabled: false });
      updateSubtitleButton();
      updateSubtitleAt(state.video.currentTime || 0);
      return true;
    }
    if (key.indexOf('ext:') === 0) {
      const p = key.slice(4);
      const s = (state.sub.items || []).find((x) => x.path === p) || { path: p, name: baseName(p) };
      return applySubtitleSource({ kind: 'external', path: s.path, name: s.name, format: s.format });
    }
    if (key.indexOf('emb:') === 0) {
      const idx = Number(key.slice(4));
      return applySubtitleSource({ kind: 'embedded', index: idx, name: '内嵌字幕 #' + (idx + 1) });
    }
    return false;
  }

  async function openSubtitleMenu() {
    const item = currentItem();
    if (!item || !itemIsVideo(item)) { showToast('当前不是视频'); return; }
    if (mpvActive()) {
      const entries = [{ key: 'off', label: '关闭字幕' }];
      for (const s of state.sub.items || []) entries.push({ key: (s.embedded ? 'emb:' : 'ext:') + (s.embedded ? s.embeddedIndex : s.path), label: (s.embedded ? '内嵌字幕：' : '外挂字幕：') + s.name });
      if (entries.length === 1) { showToast('未找到外挂或内嵌字幕'); return; }
      const content = document.createElement('div');
      content.className = 'sub-menu';
      let closeModal = null;
      entries.forEach((it) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn sub-item'; b.dataset.subKey = it.key; b.textContent = it.label;
        b.addEventListener('click', () => { if (closeModal) closeModal(undefined); chooseSubtitleItem(it.key); });
        content.appendChild(b);
      });
      openModal({ title: '选择字幕', content: content, buttons: [{ label: '取消', value: undefined }], onMount: (m) => { closeModal = m.close; } });
      return;
    }
    if (!state.video.probe) {
      try { const p = await api.videoProbe(item.path); if (p && p.ok) state.video.probe = p; } catch (e) { /* ignore */ }
    }
    const entries = [];
    entries.push({ key: 'off', label: '关闭字幕' });
    for (const s of state.sub.items || []) entries.push({ key: 'ext:' + s.path, label: '外挂字幕：' + s.name });
    const subs = (state.video.probe && state.video.probe.subs) || [];
    for (const s of subs) entries.push({ key: 'emb:' + s.index, label: '内嵌字幕 #' + (s.index + 1) + '：' + s.codec + (s.lang ? ' (' + s.lang + ')' : '') + (s.title ? ' ' + s.title : '') });
    if (entries.length === 1) { showToast('未找到外挂或内嵌字幕'); return; }
    const content = document.createElement('div');
    content.className = 'sub-menu';
    let closeModal = null;
    entries.forEach((it) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn sub-item';
      b.dataset.subKey = it.key;
      b.textContent = it.label;
      b.addEventListener('click', () => {
        if (closeModal) closeModal(undefined);
        chooseSubtitleItem(it.key);
      });
      content.appendChild(b);
    });
    openModal({
      title: '选择字幕',
      content: content,
      buttons: [{ label: '取消', value: undefined }],
      onMount: (m) => { closeModal = m.close; },
    });
  }

  function toggleSubtitle() {
    if (!currentIsVideo()) { showToast('字幕开关仅对视频有效'); return; }
    const s = state.sub;
    if (!s.cues.length && !(mpvActive() && (state.sub.items || []).length)) {
      openSubtitleMenu();
      return;
    }
    s.enabled = !s.enabled;
    savePrefs({ subtitleEnabled: s.enabled });
    if (mpvActive()) {
      try { api.mpvSetSubtitle('visibility', '', -1, s.delayMs || 0, s.size || 28, s.enabled); } catch (e) { /* ignore */ }
      state.video.subVisible = !!(s.enabled && state.video.subVisible);
    } else updateSubtitleAt(state.video.currentTime || 0);
    updateSubtitleButton();
    showToast(s.enabled ? '字幕：开' : '字幕：关');
  }

  /* ================= 导航 ================= */
  function navStep(step) {
    if (!state.items.length) return;
    navTo(core.nextIndex(state.index, state.items.length, step, true));
  }

  function navTo(index) {
    if (!state.items.length) return;
    if (state.view === 'grid') setView('single');
    loadImage(index);
  }

  function openIndex(index) {
    if (index < 0 || index >= state.items.length) return;
    if (state.view === 'grid') setView('single');
    loadImage(index);
  }

  /* ================= 视图：单图 / 网格 / 侧栏 ================= */
  function applyViewVisibility() {
    const grid = state.view === 'grid';
    els.gridView.hidden = !grid;
    els.image.style.display = grid ? 'none' : '';
    els.preview.style.display = grid ? 'none' : '';
    els.emptyState.style.display = grid ? 'none' : '';
    els.errorState.style.display = grid ? 'none' : '';
    els.stage.classList.toggle('grid-mode', grid);
    document.body.classList.toggle('grid-mode', grid);
  }

  function setView(view) {
    if (view !== 'single' && view !== 'grid') return;
    const prev = state.view;
    if (view === 'grid' && state.slideshow.active) pauseSlideshow();
    if (view === 'grid' && state.video.active) {
      state.slideshow.active = false;
      try { videoEl.pause(); } catch (e) { /* ignore */ }
    }
    state.view = view;
    /* 先切换可见性再排版：网格层需要先可测量，才能算准列数与单元格宽度 */
    applyViewVisibility();
    if (view === 'grid') {
      state.gridSelected = state.index;
      renderGrid();
    } else if (prev !== view) {
      relayout();
    }
    els.btnGrid.classList.toggle('active-toggle', view === 'grid');
    els.btnGrid.title = view === 'grid' ? '返回单图视图 (G)' : '缩略图网格 (G)';
    updateChrome();
  }

  function toggleSidebar() {
    const cls = document.body.classList;
    const autoHidden = cls.contains('auto-narrow');
    if (autoHidden && !state.sidebarOverride) {
      /* 窄窗口下侧栏是被自动收起的：本次点击视为强制展开 */
      state.sidebarOverride = true;
      state.sidebarVisible = true;
      cls.remove('auto-narrow');
    } else {
      state.sidebarOverride = true;
      state.sidebarVisible = !state.sidebarVisible;
    }
    cls.toggle('no-sidebar', !state.sidebarVisible);
    savePrefs({ sidebarVisible: state.sidebarVisible });
    if (state.sidebarVisible) {
      if (state.sideTab === 'album') {
        renderAlbumWindow();
        updateAlbumHighlight(true);
      } else {
        renderPlaylistWindow();
        const ri = currentRowIndexNow();
        if (ri >= 0) ensurePlaylistRowVisible(ri);
      }
    }
    relayout();
    updateChrome();
  }

  function toggleWheelMode() {
    state.wheelMode = state.wheelMode === 'zoom' ? 'page' : 'zoom';
    savePrefs({ wheelMode: state.wheelMode });
    showToast(state.wheelMode === 'page' ? '滚轮翻页：开（Shift+滚轮缩放）' : '滚轮缩放：开（Shift+滚轮翻页）');
  }

  /* ================= 路径工具（目录树用） ================= */
  function normPath(p) { return String(p || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase(); }
  function pathKey(p) { return normPath(p); }
  function baseName(p) {
    const n = String(p || '').replace(/[\\/]+$/, '');
    const i = Math.max(n.lastIndexOf('\\'), n.lastIndexOf('/'));
    return i >= 0 ? n.slice(i + 1) : n;
  }
  function dirNameOf(p) {
    const n = String(p || '').replace(/[\\/]+$/, '');
    const i = Math.max(n.lastIndexOf('\\'), n.lastIndexOf('/'));
    if (i < 0) return n;
    if (i === 0) return n.slice(0, 1);
    if (i === 2 && /^[a-zA-Z]:[\\/]/.test(n)) return n.slice(0, 3);
    return n.slice(0, i);
  }
  function isPathInsideOrEqual(child, parent) {
    const c = normPath(child);
    const p = normPath(parent);
    if (!c || !p) return false;
    if (c === p) return true;
    return c.indexOf(p + '\\') === 0;
  }

  /* ================= 播放列表面板：PotPlayer 风格资源管理器树（虚拟滚动） ================= */
  const PL = { rowH: 28, padTop: 4, padBottom: 6, overscan: 6 };
  const plRows = new Map(); // flatIndex -> li
  let plScrollTimer = 0;
  let revealPending = false;
  let searchAutoLoading = false;
  /* 吸顶目录头（v2.4.0）：#pl-sticky 为独立覆盖层，不进入 plRows/虚拟回收；仅在吸顶链变化时重建 DOM */
  let plStickyKey = null;
  let plStickyRows = [];

  function applyStickyHighlight() {
    for (const entry of plStickyRows) {
      const row = state.treeFlat[entry.idx];
      entry.el.classList.toggle('current', rowIsCurrent(row));
      entry.el.classList.toggle('selected', !!row && row.kind !== 'note' && !!state.treeSelected && state.treeSelected.key === row.key);
    }
  }

  function updateStickyRows(force) {
    const host = els.plSticky;
    if (!host) return;
    const scroller = els.playlistWrap;
    const chain = core.stickyFolderRows({
      flat: state.treeFlat,
      nodes: state.tree.nodes,
      scrollTop: scroller.scrollTop,
      padTop: PL.padTop,
      rowH: PL.rowH,
      viewH: scroller.clientHeight || 420,
    });
    const key = chain.join(',');
    if (!force && key === plStickyKey) return;
    plStickyKey = key;
    host.innerHTML = '';
    plStickyRows = [];
    if (!chain.length) {
      host.hidden = true;
      host.style.height = '0px';
      host.style.marginBottom = '0px';
      return;
    }
    const h = chain.length * PL.rowH;
    host.hidden = false;
    host.style.height = h + 'px';
    host.style.marginBottom = (-h) + 'px';
    const frag = document.createDocumentFragment();
    chain.forEach((rowIdx, k) => {
      const li = createPlaylistRow(rowIdx, { sticky: true, stickyTop: k * PL.rowH });
      frag.appendChild(li);
      plStickyRows.push({ idx: rowIdx, el: li });
    });
    host.appendChild(frag);
    applyStickyHighlight();
  }

  function currentFolderKey() { return state.folder ? pathKey(state.folder) : ''; }

  /* 目录树已加载折叠节点内存上限（POT_TREE_DATA_MAX_NODES 经 app_init 传入，默认 400） */
  let treeAccessTick = 0;
  let treeDataMaxNodes = 400;

  function touchTreeNode(node) {
    if (!node) return;
    treeAccessTick++;
    node.lastAccessTick = treeAccessTick;
  }

  function currentFolderChainKeys() {
    const chain = new Set();
    let cur = state.tree.nodes.get(currentFolderKey());
    const guard = new Set();
    while (cur && !guard.has(cur.key)) {
      guard.add(cur.key);
      chain.add(cur.key);
      cur = cur.parentKey ? state.tree.nodes.get(cur.parentKey) : null;
    }
    return chain;
  }

  function pruneTreeData() {
    if (!state.tree.nodes.size) return 0;
    const chain = currentFolderChainKeys();
    const entries = [];
    for (const node of state.tree.nodes.values()) {
      entries.push({
        key: node.key,
        loaded: !!node.loaded,
        expanded: !!node.expanded,
        inCurrentChain: chain.has(node.key),
        isRoot: !!node.isRoot || state.tree.roots.indexOf(node.key) >= 0,
        lastAccessTick: node.lastAccessTick || 0,
      });
    }
    const purge = core.planTreeDataPrune(entries, treeDataMaxNodes);
    if (!purge.length) return 0;
    let n = 0;
    for (const key of purge) {
      if (chain.has(key)) continue;
      const node = state.tree.nodes.get(key);
      if (!node) continue;
      if (node.loaded) {
        node.loaded = false;
        node.loading = false;
        node.error = null;
        node.errorCode = null;
        node._loadPromise = null;
        node.images = [];
        node.dirs = [];
        node.mtimeMs = 0;
        node.lastAccessTick = 0;
        n++;
      }
    }
    if (n) perfStats.treeDataPurged = (perfStats.treeDataPurged || 0) + n;
    return n;
  }

  function createTreeNode(folderPath, name, isRoot, parentKey, mtimeMs) {
    return {
      key: pathKey(folderPath),
      path: folderPath,
      name: name || baseName(folderPath),
      isRoot: !!isRoot,
      parentKey: parentKey || null,
      expanded: false,
      loaded: false,
      loading: false,
      error: null,
      errorCode: null,
      _loadPromise: null,
      dirs: [],
      images: [],
      mtimeMs: mtimeMs || 0,
      lastAccessTick: 0,
    };
  }

  function ensureChildNode(dirEntry, parentKey) {
    const key = pathKey(dirEntry.path);
    let node = state.tree.nodes.get(key);
    if (!node) {
      node = createTreeNode(dirEntry.path, dirEntry.name, false, parentKey, dirEntry.mtimeMs || 0);
      state.tree.nodes.set(key, node);
    } else if (!node.parentKey && state.tree.roots.indexOf(key) < 0) {
      node.parentKey = parentKey;
    }
    return node;
  }

  function sortTreeNodeChildren(node) {
    if (!node) return;
    node.dirs = core.sortByMode(node.dirs || [], state.sortMode);
    node.images = core.sortByMode(node.images || [], state.sortMode);
  }

  function sortTreeRoots() {
    const rootsCopy = state.tree.roots.slice();
    rootsCopy.sort((ka, kb) => {
      const na = state.tree.nodes.get(ka);
      const nb = state.tree.nodes.get(kb);
      if (!na || !nb) return 0;
      return core.compareBySortMode({ name: na.name, mtimeMs: na.mtimeMs }, { name: nb.name, mtimeMs: nb.mtimeMs }, state.sortMode);
    });
    state.tree.roots = rootsCopy;
  }

  function sortItemsForMode(list) {
    if (state.sortMode === 'name-asc') return (list || []).slice();
    return core.sortByMode(list || [], state.sortMode);
  }

  function applyDataToNode(node, data) {
    if (!node || !data) return;
    if (data.name) node.name = data.name;
    if (typeof data.mtimeMs === 'number') node.mtimeMs = data.mtimeMs;
    node.loaded = true;
    node.loading = false;
    node.error = null;
    node.errorCode = null;
    node.dirs = sortItemsForMode(data.dirs || []);
    node.images = sortItemsForMode(data.items || []);
  }

  async function loadTreeChildren(node) {
    if (!node) return false;
    touchTreeNode(node);
    if (node._loadPromise) return node._loadPromise;
    node.loading = true;
    node.error = null;
    node._loadPromise = (async () => {
      let res = null;
      try {
        res = await api.listChildren(node.path);
      } catch (err) {
        res = { error: '无法读取文件夹：' + ((err && err.message) || String(err)) };
      }
      node.loading = false;
      node._loadPromise = null;
      if (!res || res.error) {
        node.loaded = true;
        node.error = (res && res.error) || '无法读取文件夹';
        node.errorCode = res && res.code;
        node.dirs = [];
        node.images = [];
        return false;
      }
      node.errorCode = null;
      applyDataToNode(node, res);
      touchTreeNode(node);
      return true;
    })();
    return node._loadPromise;
  }

  function saveTreePrefs() {
    savePrefs({
      treeRoots: state.tree.roots.map((k) => {
        const n = state.tree.nodes.get(k);
        return n ? n.path : null;
      }).filter(Boolean),
      hiddenFolders: Array.from(state.tree.hiddenFolders),
    });
  }

  /* 把目录加入目录树：已是根则展开；位于现有根内部则沿路径展开揭示；否则作为新根 */
  async function ensureRootInTree(folder, data) {
    if (!folder) return { added: false };
    const key = pathKey(folder);
    const wasHidden = state.tree.hiddenFolders.has(key);
    if (wasHidden) { state.tree.hiddenFolders.delete(key); saveTreePrefs(); }
    if (state.tree.roots.indexOf(key) >= 0) {
      let node = state.tree.nodes.get(key);
      if (!node) {
        node = createTreeNode(folder, data && data.name, true, null, data && data.mtimeMs);
        state.tree.nodes.set(key, node);
      }
      if (data && Array.isArray(data.dirs)) applyDataToNode(node, data);
      node.isRoot = true;
      node.parentKey = null;
      node.expanded = true;
      sortTreeRoots();
      return { added: false, revealed: wasHidden };
    }
    for (const rk of state.tree.roots) {
      const rootNode = state.tree.nodes.get(rk);
      if (!rootNode) continue;
      if (key !== rk && isPathInsideOrEqual(folder, rootNode.path)) {
        await revealPathUnderRoot(rootNode, folder, data);
        return { added: false, revealed: true };
      }
    }
    let node = state.tree.nodes.get(key);
    if (!node) {
      node = createTreeNode(folder, data && data.name, true, null, data && data.mtimeMs);
      state.tree.nodes.set(key, node);
    }
    node.isRoot = true;
    node.parentKey = null;
    node.expanded = true;
    if (data && Array.isArray(data.dirs)) applyDataToNode(node, data);
    else if (!node.loaded) await loadTreeChildren(node);
    state.tree.roots.push(key);
    sortTreeRoots();
    saveTreePrefs();
    return { added: true };
  }

  async function revealPathUnderRoot(rootNode, folder, data) {
    touchTreeNode(rootNode);
    if (!rootNode.loaded && !rootNode.loading) await loadTreeChildren(rootNode);
    sortTreeNodeChildren(rootNode);
    rootNode.expanded = true;
    const rootNorm = normPath(rootNode.path);
    const targetNorm = normPath(folder);
    const rel = targetNorm.slice(rootNorm.length).replace(/^\\+/, '');
    if (!rel) return;
    const segs = rel.split('\\');
    let cur = rootNode;
    for (let i = 0; i < segs.length; i++) {
      const isLast = i === segs.length - 1;
      if (!cur.loaded && !cur.loading) await loadTreeChildren(cur);
      sortTreeNodeChildren(cur);
      cur.expanded = true;
      const childKey = rootNorm + '\\' + segs.slice(0, i + 1).join('\\');
      const childPath = cur.path.replace(/[\\/]+$/, '') + '\\' + segs[i];
      const entry = (cur.dirs || []).find((d) => pathKey(d.path) === childKey);
      const childNode = ensureChildNode(entry || { path: childPath, name: segs[i], mtimeMs: 0 }, cur.key);
      touchTreeNode(childNode);
      if (isLast && data && Array.isArray(data.dirs)) applyDataToNode(childNode, data);
      if (isLast) childNode.expanded = true;
      cur = childNode;
    }
  }

  /* 扁平化可见行：目录行与其下的图片行；搜索时只保留匹配分支（自动展开匹配目录） */
  function rebuildTreeFlat() {
    const flat = [];
    const query = state.searchQuery;
    const q = query ? query.toLowerCase() : '';
    const visited = new Set();
    const currentKey = currentFolderKey();
    const selKey = state.treeSelected ? state.treeSelected.key : null;
    let currentRowIndex = -1;
    const currentRowMap = new Map(); // dataIndex -> flatRowIndex（当前目录的图片行）

    const curIndexByPath = new Map();
    if (state.folder && state.items.length) {
      for (let i = 0; i < state.items.length; i++) curIndexByPath.set(pathKey(state.items[i].path), i);
    }

    const matchMemo = new Map();
    function folderMatches(key) {
      if (!q) return true;
      if (matchMemo.has(key)) return matchMemo.get(key);
      matchMemo.set(key, false);
      const node = state.tree.nodes.get(key);
      if (!node) return false;
      let hit = core.nameMatches(node.name, q);
      if (!hit && node.loaded && !node.error) {
        for (const d of node.dirs) {
          const dk = pathKey(d.path);
          if (state.tree.hiddenFolders.has(dk)) continue;
          ensureChildNode(d, key);
          if (folderMatches(dk)) { hit = true; break; }
        }
        if (!hit) {
          for (const im of node.images) {
            if (core.nameMatches(im.name, q)) { hit = true; break; }
          }
        }
      }
      matchMemo.set(key, hit);
      return hit;
    }

    function pushNode(key, depth) {
      if (visited.has(key)) return;
      const node = state.tree.nodes.get(key);
      if (!node) return;
      visited.add(key);
      const searching = !!q;
      const isRoot = state.tree.roots.indexOf(key) >= 0;
      const expanded = searching ? true : !!node.expanded;
      flat.push({
        kind: 'folder', key: key, path: node.path, name: node.name, depth: depth,
        expanded: expanded, loading: !!node.loading && !node.loaded, error: node.error || null,
        isRoot: isRoot, selected: selKey === key,
      });
      if (!expanded) return;
      if (node.loading && !node.loaded) {
        flat.push({ kind: 'note', key: key + '|loading', name: '正在加载…', depth: depth + 1 });
        return;
      }
      if (!node.loaded) {
        flat.push({ kind: 'note', key: key + '|unloaded', name: '正在加载…', depth: depth + 1 });
        return;
      }
      if (node.error) {
        flat.push({ kind: 'note', key: key + '|error', name: '无法读取：' + node.error, depth: depth + 1 });
        return;
      }
      const dirs = [];
      for (const d of node.dirs) {
        const dk = pathKey(d.path);
        if (state.tree.hiddenFolders.has(dk)) continue;
        ensureChildNode(d, key);
        if (searching && !folderMatches(dk)) continue;
        dirs.push(d);
      }
      /* node.dirs / node.images 在加载、排序切换、重命名/删除时都已维护为有序，这里只做过滤，不再重复排序 */
      const dirsSorted = dirs;
      const imgsSorted = node.images;
      const isCurrentFolder = !!currentKey && key === currentKey;
      for (const d of dirsSorted) pushNode(pathKey(d.path), depth + 1);
      let imgRows = 0;
      for (const im of imgsSorted) {
        if (searching && !core.nameMatches(im.name, q)) continue;
        const ik = 'img:' + pathKey(im.path);
        let dataIndex = -1;
        if (isCurrentFolder) {
          const idx = curIndexByPath.get(pathKey(im.path));
          if (idx != null) dataIndex = idx;
        }
        const isCur = isCurrentFolder && dataIndex >= 0 && dataIndex === state.index;
        if (isCurrentFolder && dataIndex >= 0) currentRowMap.set(dataIndex, flat.length);
        if (isCur) currentRowIndex = flat.length;
        flat.push({
          kind: 'image', key: ik, path: im.path, name: im.name, depth: depth + 1,
          folderKey: key, dataIndex: dataIndex, currentFolder: isCurrentFolder,
          selected: selKey === ik, mtimeMs: im.mtimeMs, isVideo: core.isVideoFile(im.name), isAudio: core.isAudioFile(im.name),
        });
        imgRows++;
      }
      if (!searching && dirsSorted.length === 0 && imgRows === 0) {
        flat.push({ kind: 'note', key: key + '|empty', name: '（空文件夹）', depth: depth + 1 });
      }
    }

    sortTreeRoots();
    for (const rk of state.tree.roots) {
      if (q && !folderMatches(rk)) continue;
      pushNode(rk, 0);
    }
    if (q && flat.length === 0) {
      flat.push({ kind: 'note', key: 'nomatch', name: state.tree.roots.length ? '没有匹配的目录或图片' : '点击下方「添加」选择目录', depth: 0 });
    }
    state.treeFlat = flat;
    state.currentRowMap = currentRowMap;
    state.currentRowIndex = currentRowIndex;
    perfStats.playlistRowsTotal = flat.length;
    pruneTreeData();
  }

  function rowIsCurrent(row) {
    return !!row && row.kind === 'image' && row.currentFolder && row.dataIndex >= 0 && row.dataIndex === state.index;
  }

  /* 动态求当前图片所在行号（O(1) 查表；不依赖上次重建时的缓存，避免切换图片后滚动到旧行） */
  function findCurrentRowIndex() {
    if (state.index < 0) return -1;
    const map = state.currentRowMap;
    if (map && map.size) {
      const r = map.get(state.index);
      if (r != null && r >= 0 && r < state.treeFlat.length && rowIsCurrent(state.treeFlat[r])) return r;
    }
    for (let j = 0; j < state.treeFlat.length; j++) {
      if (rowIsCurrent(state.treeFlat[j])) return j;
    }
    return -1;
  }

  function currentRowIndexNow() {
    const r = findCurrentRowIndex();
    state.currentRowIndex = r;
    return r;
  }

  function createPlaylistRow(i, opts) {
    const o = opts || {};
    const sticky = !!o.sticky;
    const row = state.treeFlat[i];
    const li = document.createElement('li');
    li.className = 'pl-item pl-' + row.kind + (sticky ? ' pl-sticky-row' : '');
    li.dataset.row = String(i);
    li.dataset.kind = row.kind;
    if (sticky) li.dataset.stickyRow = String(i);
    li.style.top = (sticky ? (o.stickyTop || 0) : (PL.padTop + i * PL.rowH)) + 'px';
    li.style.height = PL.rowH + 'px';
    li.style.paddingLeft = (4 + (row.depth || 0) * 14) + 'px';
    if (row.kind === 'folder') {
      li.dataset.path = row.path;
      li.dataset.key = row.key;
      li.title = row.path;
      const arrow = document.createElement('span');
      arrow.className = 'pl-arrow' + (row.expanded ? ' expanded' : '');
      arrow.title = row.expanded ? '折叠' : '展开';
      arrow.appendChild(cloneIcon('treeArrow'));
      const icon = document.createElement('span');
      icon.className = 'pl-icon folder';
      icon.appendChild(cloneIcon('folderColor'));
      const name = document.createElement('span');
      name.className = 'pl-name';
      name.textContent = row.name;
      li.append(arrow, icon, name);
      if (row.selected) li.classList.add('selected');
    } else if (row.kind === 'image') {
      li.dataset.path = row.path;
      li.dataset.key = row.key;
      li.title = row.path;
      if (row.currentFolder && row.dataIndex >= 0) li.dataset.index = String(row.dataIndex);
      const arrow = document.createElement('span');
      arrow.className = 'pl-arrow leaf';
      const icon = document.createElement('span');
      icon.className = 'pl-icon ' + (row.isVideo ? 'video' : (row.isAudio ? 'audio' : 'image'));
      icon.appendChild(cloneIcon(row.isVideo ? 'videoColor' : (row.isAudio ? 'audioColor' : 'imageColor')));
      const name = document.createElement('span');
      name.className = 'pl-name';
      name.textContent = row.name;
      li.append(arrow, icon, name);
      if (rowIsCurrent(row)) li.classList.add('current');
      if (row.selected) li.classList.add('selected');
    } else {
      li.dataset.key = row.key || '';
      const arrow = document.createElement('span');
      arrow.className = 'pl-arrow leaf';
      const name = document.createElement('span');
      name.className = 'pl-name';
      name.textContent = row.name;
      li.append(arrow, name);
    }
    return li;
  }

  function ensurePlaylistHeight() {
    const total = state.treeFlat.length;
    els.playlist.style.height = (PL.padTop + total * PL.rowH + PL.padBottom) + 'px';
  }

  /* 结构变化后重置渲染窗口（保留滚动位置；可见行数 ≤ ~40，代价很低） */
  function resetPlaylistWindow(keepScroll) {
    if (plScrollTimer) { clearTimeout(plScrollTimer); plScrollTimer = 0; }
    /* 先记住滚动位置：清空列表会让浏览器把 scrollTop 夹到 0，恢复高度后必须显式还原 */
    const prevScroll = els.playlistWrap.scrollTop;
    els.playlist.innerHTML = '';
    plRows.clear();
    plStickyKey = null;
    plStickyRows = [];
    if (els.plSticky) {
      els.plSticky.innerHTML = '';
      els.plSticky.hidden = true;
      els.plSticky.style.height = '0px';
      els.plSticky.style.marginBottom = '0px';
    }
    ensurePlaylistHeight();
    if (!keepScroll) {
      els.playlistWrap.scrollTop = 0;
    } else {
      const maxSt = Math.max(0, els.playlistWrap.scrollHeight - (els.playlistWrap.clientHeight || 420));
      const want = Math.max(0, Math.min(maxSt, prevScroll));
      if (Math.abs(els.playlistWrap.scrollTop - want) > 1) els.playlistWrap.scrollTop = want;
    }
    els.sideEmpty.hidden = state.tree.roots.length > 0 || !!state.searchQuery;
    perfStats.playlistRowsRendered = 0;
    renderPlaylistWindow();
    updatePlaylistHighlight(false);
  }

  /* 全量重建（目录树结构 / 搜索 / 排序变化时调用） */
  function renderTree(opts) {
    const o = opts || {};
    rebuildTreeFlat();
    resetPlaylistWindow(o.keepScroll !== false);
  }

  function renderPlaylistWindow() {
    const total = state.treeFlat.length;
    if (!total) {
      if (plRows.size) { els.playlist.innerHTML = ''; plRows.clear(); }
      updateStickyRows(true);
      return;
    }
    const scroller = els.playlistWrap;
    const scrollTop = Math.max(0, scroller.scrollTop - PL.padTop);
    const viewH = scroller.clientHeight || 420;
    const win = core.virtualWindow({ total: total, scrollTop: scrollTop, viewH: viewH, rowH: PL.rowH, overscan: PL.overscan });
    const start = win.start;
    const end = win.end;
    for (const entry of Array.from(plRows)) {
      if (entry[0] < start || entry[0] >= end) {
        entry[1].remove();
        plRows.delete(entry[0]);
      }
    }
    const frag = document.createDocumentFragment();
    let added = 0;
    for (let i = start; i < end; i++) {
      if (plRows.has(i)) continue;
      const li = createPlaylistRow(i);
      plRows.set(i, li);
      frag.appendChild(li);
      added++;
    }
    if (added) els.playlist.appendChild(frag);
    perfStats.playlistRowsRendered = plRows.size;
    perfStats.playlistWindows++;
    updateStickyRows(false);
  }

  function ensurePlaylistRowVisible(rowIndex) {
    if (rowIndex == null || rowIndex < 0 || rowIndex >= state.treeFlat.length) return;
    const scroller = els.playlistWrap;
    const vh = scroller.clientHeight || 420;
    const maxSt = Math.max(0, state.treeFlat.length * PL.rowH + PL.padTop + PL.padBottom - vh);
    const cur = Math.max(0, Math.min(maxSt, scroller.scrollTop));
    const rowTop = PL.padTop + rowIndex * PL.rowH;
    let st = cur;
    if (rowTop < cur + 2) st = rowTop - 2;
    else if (rowTop + PL.rowH > cur + vh - 2) st = rowTop + PL.rowH - vh + 2;
    st = Math.max(0, Math.min(maxSt, st));
    if (Math.abs(st - scroller.scrollTop) > 1) scroller.scrollTop = st;
    renderPlaylistWindow();
  }

  /* 当前图片所在目录被折叠 / 祖先未展开 / 尚未加载时：自动展开并加载，保证当前行可见 */
  function scheduleRevealCurrentFolder() {
    if (revealPending || !state.folder) return;
    const key = currentFolderKey();
    const node = state.tree.nodes.get(key);
    if (!node) return;
    const chain = [];
    let cur = node;
    let attached = false;
    while (cur) {
      chain.unshift(cur);
      if (state.tree.roots.indexOf(cur.key) >= 0) { attached = true; break; }
      cur = cur.parentKey ? state.tree.nodes.get(cur.parentKey) : null;
    }
    if (!attached) return;
    const needWork = chain.some((n) => !n.expanded || (!n.loaded && !n.loading));
    if (!needWork) return;
    revealPending = true;
    (async () => {
      try {
        for (const n of chain) {
          if (!n.loaded && !n.loading) await loadTreeChildren(n);
          if (n.error) continue;
          n.expanded = true;
          sortTreeNodeChildren(n);
        }
        rebuildTreeFlat();
        resetPlaylistWindow(true);
        const ri = currentRowIndexNow();
        if (ri >= 0) ensurePlaylistRowVisible(ri);
        updateChrome();
      } finally {
        revealPending = false;
      }
    })();
  }

  function updatePlaylistHighlight(scrollIntoView) {
    const curRow = currentRowIndexNow();
    if (scrollIntoView && state.view === 'single' && state.sidebarVisible && curRow >= 0) {
      ensurePlaylistRowVisible(curRow);
    }
    for (const entry of plRows) {
      const row = state.treeFlat[entry[0]];
      entry[1].classList.toggle('current', rowIsCurrent(row));
      entry[1].classList.toggle('selected', !!row && row.kind !== 'note' && !!state.treeSelected && state.treeSelected.key === row.key);
    }
    applyStickyHighlight();
  }

  function onPlaylistScroll() {
    if (plScrollTimer) return;
    plScrollTimer = setTimeout(() => {
      plScrollTimer = 0;
      if (state.view === 'grid') return;
      renderPlaylistWindow();
      updatePlaylistHighlight(false);
    }, 0);
  }

  /* ================= 默认专辑（临时列表，纯内存，不持久化） ================= */
  const ALBUM = { rowH: 28, padTop: 4, padBottom: 6, overscan: 6 };
  const albumRows = new Map(); // viewIndex -> li
  let albumScrollTimer = 0;
  let albumView = [];
  let lastAlbumScrollKey = '';

  function updateAlbumBadge() {
    if (els.albumBadge) els.albumBadge.textContent = String(state.album.length);
  }

  function refreshAlbumView() {
    albumView = core.albumFilter(state.album, state.albumSearchQuery);
  }

  function albumCurrentKey() {
    const it = currentItem();
    return it ? core.albumKey(it.path) : '';
  }

  function ensureAlbumHeight() {
    if (els.albumList) els.albumList.style.height = (ALBUM.padTop + albumView.length * ALBUM.rowH + ALBUM.padBottom) + 'px';
  }

  function createAlbumRow(i) {
    const item = albumView[i];
    const li = document.createElement('li');
    const isVideo = core.isVideoFile(item.name);
    const isAudio = core.isAudioFile(item.name);
    li.className = 'pl-item pl-album-item' + (isVideo ? ' pl-album-video' : (isAudio ? ' pl-album-audio' : ' pl-album-image'));
    li.dataset.row = String(i);
    li.dataset.path = item.path || '';
    li.dataset.key = 'album:' + core.albumKey(item.path);
    li.title = item.path || item.name || '';
    li.style.top = (ALBUM.padTop + i * ALBUM.rowH) + 'px';
    li.style.height = ALBUM.rowH + 'px';
    li.style.paddingLeft = '4px';
    const arrow = document.createElement('span');
    arrow.className = 'pl-arrow leaf';
    const icon = document.createElement('span');
    icon.className = 'pl-icon ' + (isVideo ? 'video' : (isAudio ? 'audio' : 'image'));
    icon.appendChild(cloneIcon(isVideo ? 'videoColor' : (isAudio ? 'audioColor' : 'imageColor')));
    const name = document.createElement('span');
    name.className = 'pl-name';
    name.textContent = item.name;
    li.append(arrow, icon, name);
    const curKey = albumCurrentKey();
    if (curKey && core.albumKey(item.path) === curKey) li.classList.add('current');
    if (state.albumSelectedKey && core.albumKey(item.path) === state.albumSelectedKey) li.classList.add('selected');
    return li;
  }

  function resetAlbumWindow(keepScroll) {
    if (albumScrollTimer) { clearTimeout(albumScrollTimer); albumScrollTimer = 0; }
    if (!els.albumList) return;
    const prevScroll = els.albumWrap ? els.albumWrap.scrollTop : 0;
    els.albumList.innerHTML = '';
    albumRows.clear();
    ensureAlbumHeight();
    if (els.albumWrap) {
      if (!keepScroll) els.albumWrap.scrollTop = 0;
      else {
        const maxSt = Math.max(0, els.albumWrap.scrollHeight - (els.albumWrap.clientHeight || 420));
        const want = Math.max(0, Math.min(maxSt, prevScroll));
        if (Math.abs(els.albumWrap.scrollTop - want) > 1) els.albumWrap.scrollTop = want;
      }
    }
    renderAlbumWindow();
  }

  function renderAlbumWindow() {
    if (!els.albumList) return;
    const total = albumView.length;
    updateAlbumBadge();
    if (els.albumEmpty) {
      els.albumEmpty.hidden = total > 0;
      if (!total) els.albumEmpty.textContent = state.album.length ? '没有匹配的专辑条目' : '打开图片或视频后会出现在这里';
    }
    if (els.albumWrap) els.albumWrap.hidden = total === 0;
    ensureAlbumHeight();
    if (!total) {
      if (albumRows.size) { els.albumList.innerHTML = ''; albumRows.clear(); }
      return;
    }
    const scroller = els.albumWrap;
    const viewH = scroller.clientHeight || 420;
    const scrollTop = Math.max(0, scroller.scrollTop - ALBUM.padTop);
    const win = core.virtualWindow({ total: total, scrollTop: scrollTop, viewH: viewH, rowH: ALBUM.rowH, overscan: ALBUM.overscan });
    const start = win.start;
    const end = win.end;
    for (const entry of Array.from(albumRows)) {
      if (entry[0] < start || entry[0] >= end) {
        entry[1].remove();
        albumRows.delete(entry[0]);
      }
    }
    const frag = document.createDocumentFragment();
    let added = 0;
    for (let i = start; i < end; i++) {
      if (albumRows.has(i)) continue;
      const li = createAlbumRow(i);
      albumRows.set(i, li);
      frag.appendChild(li);
      added++;
    }
    if (added) els.albumList.appendChild(frag);
  }

  function ensureAlbumRowVisible(rowIndex) {
    if (rowIndex == null || rowIndex < 0 || rowIndex >= albumView.length) return;
    const scroller = els.albumWrap;
    if (!scroller) return;
    const vh = scroller.clientHeight || 420;
    const maxSt = Math.max(0, albumView.length * ALBUM.rowH + ALBUM.padTop + ALBUM.padBottom - vh);
    const cur = Math.max(0, Math.min(maxSt, scroller.scrollTop));
    const rowTop = ALBUM.padTop + rowIndex * ALBUM.rowH;
    let st = cur;
    if (rowTop < cur + 2) st = rowTop - 2;
    else if (rowTop + ALBUM.rowH > cur + vh - 2) st = rowTop + ALBUM.rowH - vh + 2;
    st = Math.max(0, Math.min(maxSt, st));
    if (Math.abs(st - scroller.scrollTop) > 1) scroller.scrollTop = st;
    renderAlbumWindow();
  }

  function updateAlbumHighlight(scrollIntoView) {
    const curKey = albumCurrentKey();
    for (const entry of albumRows) {
      const item = albumView[entry[0]];
      const k = item ? core.albumKey(item.path) : '';
      entry[1].classList.toggle('current', !!curKey && k === curKey);
      entry[1].classList.toggle('selected', !!state.albumSelectedKey && k === state.albumSelectedKey);
    }
    if (scrollIntoView && state.sideTab === 'album' && state.sidebarVisible && curKey && lastAlbumScrollKey !== curKey) {
      const idx = albumView.findIndex((it) => core.albumKey(it.path) === curKey);
      if (idx >= 0) {
        lastAlbumScrollKey = curKey;
        ensureAlbumRowVisible(idx);
      }
    }
  }

  function onAlbumScroll() {
    if (albumScrollTimer) return;
    albumScrollTimer = setTimeout(() => {
      albumScrollTimer = 0;
      renderAlbumWindow();
      updateAlbumHighlight(false);
    }, 0);
  }

  let albumCapLimit = 5000;

  function collectAlbum(mode, folder, payload) {
    const before = state.album.length;
    const merged = mode === 'file'
      ? core.albumCollect(state.album, { mode: 'file', folder: folder, file: payload })
      : core.albumCollect(state.album, { mode: 'folder', folder: folder, items: payload });
    const trimmed = core.albumTrim(merged, albumCapLimit);
    state.album = trimmed.list;
    if (trimmed.dropped > 0 && !state.albumCapToastShown) {
      state.albumCapToastShown = true;
      showToast('默认专辑最多保留 ' + albumCapLimit + ' 项，已丢弃最旧条目');
    }
    if (state.album.length !== before || trimmed.dropped > 0) {
      refreshAlbumView();
      renderAlbumWindow();
    } else {
      updateAlbumBadge();
    }
    updateAlbumHighlight(false);
  }

  async function openAlbumItem(item) {
    if (!item) return false;
    const key = core.albumKey(item.path);
    const removeMissing = () => {
      state.album = core.albumRemove(state.album, item.path);
      if (state.albumSelectedKey === key) state.albumSelectedKey = '';
      refreshAlbumView();
      renderAlbumWindow();
      updateAlbumHighlight(false);
      showToast('文件不存在或已被移动：' + (item.name || baseName(item.path)));
    };
    let exists = true;
    try { if (api.exists) exists = await api.exists(item.path); } catch (e) { exists = true; }
    if (!exists) {
      removeMissing();
      return false;
    }
    const existing = state.items.findIndex((it) => samePath(it.path, item.path));
    if (existing >= 0) {
      state.albumSelectedKey = key;
      openIndex(existing);
      updateAlbumHighlight(false);
      return true;
    }
    const ok = await openFolder(item.folder, { source: 'album', selectFile: item.path, collectAlbum: false, strictSelect: true });
    if (!ok) {
      const fail = state.lastSelectFailure;
      if (fail && fail.reason === 'truncated') {
        /* 文件存在但超出目录显示上限：openFolder 已 toast 提示；保留专辑条目与当前视图 */
        updateAlbumHighlight(false);
        return false;
      }
      /* 目标文件不可用（被外部删除/移动或打开竞态）：移除失效条目并提示，不改变当前视图 */
      removeMissing();
      return false;
    }
    state.albumSelectedKey = key;
    updateAlbumHighlight(false);
    return true;
  }

  function updateSideToolbar() {
    const album = state.sideTab === 'album';
    if (els.btnTreeAdd) els.btnTreeAdd.title = album ? '打开文件夹并收录到默认专辑…' : '添加目录到播放列表…';
    if (els.btnTreeRemove) els.btnTreeRemove.title = album ? '从默认专辑移除选中/当前项（不删除磁盘文件）' : '从列表移除选中的目录（不删除磁盘文件）';
    if (els.treeSearch) els.treeSearch.title = album ? '搜索默认专辑（Enter 打开首个匹配，Esc 清空）' : '搜索目录与图片（Ctrl+F）';
  }

  function setSideTab(tab) {
    if (tab !== 'album' && tab !== 'tree') return state.sideTab;
    if (sideSearchTimer) {
      /* 切换前先取消 pending 定时器，并把旧标签当前输入落到旧标签字段，避免 deferred 回调读到新标签输入框 */
      clearTimeout(sideSearchTimer);
      sideSearchTimer = 0;
      sideSearchPendingTab = null;
      const pendingVal = String(els.treeSearch.value || '').trim();
      if (state.sideTab === 'album') {
        state.albumSearchQuery = pendingVal;
        refreshAlbumView();
      } else {
        state.searchQuery = pendingVal;
        rebuildTreeFlat();
      }
    }
    state.sideTab = tab;
    const isAlbum = tab === 'album';
    if (els.tabAlbum) { els.tabAlbum.classList.toggle('active', isAlbum); els.tabAlbum.setAttribute('aria-selected', isAlbum ? 'true' : 'false'); }
    if (els.tabTree) { els.tabTree.classList.toggle('active', !isAlbum); els.tabTree.setAttribute('aria-selected', isAlbum ? 'false' : 'true'); }
    if (els.treePane) els.treePane.hidden = isAlbum;
    if (els.albumPane) els.albumPane.hidden = !isAlbum;
    if (els.sideToolbar) els.sideToolbar.classList.toggle('album-tab', isAlbum);
    if (els.treeSearch) els.treeSearch.value = isAlbum ? state.albumSearchQuery : state.searchQuery;
    updateSideToolbar();
    if (isAlbum) {
      refreshAlbumView();
      lastAlbumScrollKey = '';
      renderAlbumWindow();
      updateAlbumHighlight(true);
    } else {
      renderPlaylistWindow();
      updatePlaylistHighlight(false);
    }
    return state.sideTab;
  }

  async function cmdAlbumAdd() {
    let p = null;
    try { p = await api.openFolderDialog(); } catch (e) { p = null; }
    if (!p) return;
    await openFolder(p, { source: 'external', collectAlbum: 'folder' });
  }

  function cmdAlbumRemove() {
    let targetKey = state.albumSelectedKey;
    let targetName = '';
    if (targetKey) {
      const it = state.album.find((x) => core.albumKey(x.path) === targetKey);
      targetName = it ? it.name : '';
    } else {
      const cur = currentItem();
      if (cur) {
        targetKey = core.albumKey(cur.path);
        targetName = cur.name;
      }
    }
    if (!targetKey) { showToast('请先在默认专辑中选择要移除的条目'); return false; }
    const hit = state.album.find((x) => core.albumKey(x.path) === targetKey);
    const removed = core.albumRemove(state.album, targetKey);
    if (removed.length === state.album.length) { showToast('该条目不在默认专辑中'); return false; }
    state.album = removed;
    if (state.albumSelectedKey === targetKey) state.albumSelectedKey = '';
    refreshAlbumView();
    renderAlbumWindow();
    updateAlbumHighlight(false);
    showToast('已从默认专辑移除：' + ((hit && hit.name) || targetName || '条目') + '（未删除磁盘文件）');
    return true;
  }

  function cmdAlbumSort() {
    state.sortMode = core.nextSortMode(state.sortMode);
    savePrefs({ sortMode: state.sortMode });
    applySortToTree();
    resortCurrentItems();
    state.album = core.albumSort(state.album, state.sortMode);
    refreshAlbumView();
    renderTree();
    renderAlbumWindow();
    updateSortButton();
    updateAlbumHighlight(false);
    showToast('排序：' + core.sortModeLabel(state.sortMode));
  }

  let sideSearchTimer = 0;
  let sideSearchPendingTab = null;

  function onAlbumSearchInput() {
    state.albumSearchQuery = String(els.treeSearch.value || '').trim();
    perfStats.searchRebuilds++;
    refreshAlbumView();
    if (els.albumWrap) els.albumWrap.scrollTop = 0;
    renderAlbumWindow();
    updateAlbumHighlight(false);
  }

  function onSideSearchInput() {
    if (state.sideTab === 'album') onAlbumSearchInput();
    else onSearchInput();
  }

  function flushSideSearchInput() {
    if (sideSearchTimer) { clearTimeout(sideSearchTimer); sideSearchTimer = 0; }
    sideSearchPendingTab = null;
    onSideSearchInput();
  }

  function scheduleSideSearchInput() {
    if (sideSearchTimer) clearTimeout(sideSearchTimer);
    sideSearchPendingTab = state.sideTab;
    sideSearchTimer = setTimeout(() => {
      sideSearchTimer = 0;
      const pendingTab = sideSearchPendingTab;
      sideSearchPendingTab = null;
      if (!core.sideSearchShouldApply(pendingTab, state.sideTab)) return;
      onSideSearchInput();
    }, 120);
  }

  /* ================= 目录树交互：展开 / 进入目录 / 点击图片 ================= */
  async function expandTreeNodeKey(key, forceExpand) {
    const node = state.tree.nodes.get(key);
    if (!node) return;
    touchTreeNode(node);
    if (forceExpand) node.expanded = true;
    if (!node.loaded && !node._loadPromise) {
      node.loading = true;
      rebuildTreeFlat();
      resetPlaylistWindow(true);
      const ok = await loadTreeChildren(node);
      if (ok) sortTreeNodeChildren(node);
      rebuildTreeFlat();
      resetPlaylistWindow(true);
      updateChrome();
    } else if (forceExpand) {
      rebuildTreeFlat();
      resetPlaylistWindow(true);
      updateChrome();
    }
  }

  async function onTreeArrowClick(row) {
    const key = row.key;
    const node = state.tree.nodes.get(key);
    if (!node) return;
    touchTreeNode(node);
    if (node.expanded) {
      node.expanded = false;
      rebuildTreeFlat();
      resetPlaylistWindow(true);
      updateChrome();
    } else {
      await expandTreeNodeKey(key, true);
    }
  }

  async function enterTreeFolder(node) {
    touchTreeNode(node);
    node.expanded = true;
    state.treeSelected = { kind: 'folder', key: node.key, path: node.path };
    const needLoad = !node.loaded && !node.loading;
    const prefetched = (node.loaded && !node.error)
      ? { folder: node.path, name: node.name, items: node.images, dirs: node.dirs, mtimeMs: node.mtimeMs }
      : undefined;
    const loadP = needLoad
      ? loadTreeChildren(node).then((ok) => { if (ok) sortTreeNodeChildren(node); renderTree(); updateChrome(); })
      : Promise.resolve();
    const ok = await openFolder(node.path, { source: 'tree', collectAlbum: false, prefetched: prefetched });
    if (needLoad) { renderTree(); updateChrome(); }
    await loadP;
    if (ok) updateChrome();
  }

  async function onTreeFolderClick(row) {
    const key = row.key;
    const node = state.tree.nodes.get(key);
    if (!node) return;
    touchTreeNode(node);
    state.treeSelected = { kind: 'folder', key: key, path: node.path };
    const isCurrent = state.folder && samePath(state.folder, node.path);
    if (isCurrent) {
      if (node.expanded) {
        node.expanded = false;
        rebuildTreeFlat();
        resetPlaylistWindow(true);
        updateChrome();
      } else {
        await expandTreeNodeKey(key, true);
        const ri0 = currentRowIndexNow();
        if (ri0 >= 0) ensurePlaylistRowVisible(ri0);
      }
      return;
    }
    await enterTreeFolder(node);
  }

  async function onTreeImageClick(row) {
    state.treeSelected = { kind: 'image', key: row.key, path: row.path };
    if (row.currentFolder && row.dataIndex >= 0) {
      openIndex(row.dataIndex);
      updatePlaylistHighlight(false);
      return;
    }
    const fnode = state.tree.nodes.get(row.folderKey);
    if (!fnode) return;
    touchTreeNode(fnode);
    fnode.expanded = true;
    const prefetched = (fnode.loaded && !fnode.error)
      ? { folder: fnode.path, name: fnode.name, items: fnode.images, dirs: fnode.dirs, mtimeMs: fnode.mtimeMs }
      : undefined;
    state.treeSelected = { kind: 'image', key: row.key, path: row.path };
    await openFolder(fnode.path, { source: 'tree', collectAlbum: false, prefetched: prefetched, selectFile: row.path });
    /* 目标目录为当前目录后，图片行的 key 仍为 'img:'+path；保持选中态 */
    renderTree();
    updateChrome();
  }

  /* ================= 底部工具条：添加 / 删除 / 排序 / 搜索 ================= */
  async function cmdTreeAdd() {
    let p = null;
    try { p = await api.openFolderDialog(); } catch (e) { p = null; }
    if (!p) return;
    await addRootByPath(p);
  }

  async function addRootByPath(folder) {
    let res;
    try {
      res = await api.listImages(folder);
    } catch (err) {
      res = { error: '无法读取文件夹：' + ((err && err.message) || String(err)) };
    }
    if (!res || res.error) {
      showToast(res && res.error ? res.error : '无法读取文件夹');
      return false;
    }
    const key = pathKey(res.folder);
    const existed = state.tree.roots.indexOf(key) >= 0;
    const r = await ensureRootInTree(res.folder, res);
    if (!state.folder) {
      await openFolder(res.folder, { source: 'tree', collectAlbum: false, prefetched: res });
    } else {
      renderTree();
      updateChrome();
    }
    if (r.added) showToast('已添加目录：' + (res.name || baseName(res.folder)));
    else showToast((existed ? '已在播放列表中：' : '已定位到目录：') + (res.name || baseName(res.folder)));
    return true;
  }

  function pickFallbackFolderAfterRemove(removedPath) {
    const parent = dirNameOf(removedPath);
    if (parent && pathKey(parent) !== pathKey(removedPath)) {
      const pnode = state.tree.nodes.get(pathKey(parent));
      if (pnode) return pnode;
    }
    for (const rk of state.tree.roots) {
      const n = state.tree.nodes.get(rk);
      if (n) return n;
    }
    return null;
  }

  function clearViewer(title, sub) {
    if (state.slideshow.active) pauseSlideshow();
    state.folder = null;
    state.folderName = '';
    state.folderSource = null;
    state.items = [];
    state.index = -1;
    state.gridSelected = -1;
    clearThumbCache();
    savePrefs({ lastFolder: null, lastFile: null });
    if (state.view === 'grid') renderGrid();
    setView('single');
    renderTree();
    showEmpty(title, sub);
    updateChrome();
  }

  async function cmdTreeRemove() {
    let target = null;
    if (state.treeSelected && (state.treeSelected.kind === 'folder' || state.treeSelected.kind === 'image')) {
      target = state.treeSelected.kind === 'folder' ? state.treeSelected.path : dirNameOf(state.treeSelected.path);
    } else if (state.folder) {
      target = state.folder;
    }
    if (!target) { showToast('请先在播放列表中选中要移除的目录'); return false; }
    const key = pathKey(target);
    const rootIdx = state.tree.roots.indexOf(key);
    const node = state.tree.nodes.get(key);
    let removed = false;
    if (rootIdx >= 0) {
      state.tree.roots.splice(rootIdx, 1);
      removed = true;
    } else if (node) {
      /* 子目录：加入隐藏集合，仅从列表移除，不动磁盘文件 */
      state.tree.hiddenFolders.add(key);
      removed = true;
    }
    if (!removed) { showToast('该目录不在播放列表中'); return false; }
    state.treeSelected = null;
    saveTreePrefs();
    const name = baseName(target);
    const toastMsg = '已从列表移除目录：' + name + '（未删除磁盘文件）';
    if (state.folder && isPathInsideOrEqual(state.folder, target)) {
      const nextNode = pickFallbackFolderAfterRemove(target);
      if (nextNode) {
        nextNode.expanded = true;
        state.treeSelected = { kind: 'folder', key: nextNode.key, path: nextNode.path };
        const prefetched = (nextNode.loaded && !nextNode.error)
          ? { folder: nextNode.path, name: nextNode.name, items: nextNode.images, dirs: nextNode.dirs, mtimeMs: nextNode.mtimeMs }
          : undefined;
        await openFolder(nextNode.path, { source: 'tree', collectAlbum: false, prefetched: prefetched });
        renderTree();
        updateChrome();
        showToast(toastMsg);
        return true;
      }
      clearViewer('播放列表为空', '点击下方「添加」选择目录，或打开文件夹开始浏览');
      showToast(toastMsg);
      return true;
    }
    renderTree();
    updateChrome();
    showToast(toastMsg);
    return true;
  }

  function resortCurrentItems() {
    if (!state.folder || !state.items.length) return;
    const curPath = state.index >= 0 && state.items[state.index] ? state.items[state.index].path : null;
    state.items = core.sortByMode(state.items, state.sortMode);
    if (curPath) {
      const ni = state.items.findIndex((it) => samePath(it.path, curPath));
      if (ni >= 0) { state.index = ni; state.gridSelected = ni; }
    }
    if (state.view === 'grid') renderGrid();
    updateChrome();
  }

  function applySortToTree() {
    sortTreeRoots();
    for (const node of state.tree.nodes.values()) {
      if (node.loaded && !node.error) sortTreeNodeChildren(node);
    }
  }

  function updateSortButton() {
    if (!els.btnTreeSort) return;
    els.btnTreeSort.title = '当前排序：' + core.sortModeLabel(state.sortMode) + '，点击切换';
    els.btnTreeSort.classList.toggle('active-sort', state.sortMode !== 'name-asc');
  }

  function cmdTreeSort() {
    state.sortMode = core.nextSortMode(state.sortMode);
    savePrefs({ sortMode: state.sortMode });
    applySortToTree();
    resortCurrentItems();
    renderTree();
    const sortRi = currentRowIndexNow();
    if (sortRi >= 0) ensurePlaylistRowVisible(sortRi);
    updateSortButton();
    showToast('排序：' + core.sortModeLabel(state.sortMode));
  }

  function onSearchInput() {
    const q = String(els.treeSearch.value || '').trim();
    state.searchQuery = q;
    perfStats.searchRebuilds++;
    rebuildTreeFlat();
    els.playlistWrap.scrollTop = 0;
    resetPlaylistWindow(false);
    updateChrome();
    if (q) triggerSearchAutoLoad(q);
  }

  /* 搜索时按需补全子目录数据（顺序加载，最多 80 个目录），让未展开目录里的图片也能被搜到 */
  async function triggerSearchAutoLoad(q) {
    if (searchAutoLoading) return;
    const targets = [];
    for (const node of state.tree.nodes.values()) {
      if (targets.length >= 80) break;
      if (!node.loaded && !node.loading && node.parentKey && !state.tree.hiddenFolders.has(node.key)) targets.push(node);
    }
    if (!targets.length) return;
    searchAutoLoading = true;
    try {
      for (const node of targets) {
        if (state.searchQuery !== q) break;
        await loadTreeChildren(node);
        sortTreeNodeChildren(node);
      }
    } finally {
      searchAutoLoading = false;
    }
    if (state.searchQuery === q) {
      rebuildTreeFlat();
      resetPlaylistWindow(true);
      updateChrome();
    }
  }

  /* ================= 缩略图网格（虚拟滚动 + 缩略图队列） ================= */
  const GRID = { gap: 14, padX: 18, padTop: 16, padBottom: 22, minCellW: 164, cellH: 156, overscanRows: 2 };
  const gridRows = new Map(); // index -> cell
  const gridLayoutState = { cols: 1, rows: 0, cellW: 164, totalH: 0, winStart: -1, winEnd: -1 };
  let gridScrollTimer = 0;

  function gridLayout() {
    const total = state.items.length;
    const list = els.gridList;
    const listW = list.clientWidth || (list.getBoundingClientRect().width) || 800;
    /* 小窗口下缩小卡片尺寸，保证至少能显示列且按钮可点 */
    if (listW < 380) { GRID.minCellW = 92; GRID.cellH = 98; GRID.padX = 8; GRID.gap = 8; }
    else if (listW < 560) { GRID.minCellW = 118; GRID.cellH = 122; GRID.padX = 12; GRID.gap = 10; }
    else { GRID.minCellW = 164; GRID.cellH = 156; GRID.padX = 18; GRID.gap = 14; }
    const scrollbarW = Math.max(0, list.offsetWidth - list.clientWidth);
    const innerW = Math.max(160, listW - scrollbarW - GRID.padX * 2);
    const cols = Math.max(1, Math.floor((innerW + GRID.gap) / (GRID.minCellW + GRID.gap)));
    const cellW = (innerW - (cols - 1) * GRID.gap) / cols;
    const rows = Math.ceil(total / cols);
    gridLayoutState.cols = cols;
    gridLayoutState.rows = rows;
    gridLayoutState.cellW = cellW;
    gridLayoutState.totalH = total ? (GRID.padTop + rows * GRID.cellH + (rows - 1) * GRID.gap + GRID.padBottom) : 0;
    els.gridInner.style.height = gridLayoutState.totalH + 'px';
  }

  function createGridCell(i) {
    const item = state.items[i];
    const cols = gridLayoutState.cols;
    const col = i % cols;
    const row = Math.floor(i / cols);
    const cell = document.createElement('button');
    cell.type = 'button';
    cell.className = 'grid-cell';
    if (i === state.index) cell.classList.add('current');
    if (i === state.gridSelected) cell.classList.add('selected');
    cell.dataset.index = String(i);
    cell.title = item.name;
    cell.style.left = (GRID.padX + col * (gridLayoutState.cellW + GRID.gap)) + 'px';
    cell.style.top = (GRID.padTop + row * (GRID.cellH + GRID.gap)) + 'px';
    cell.style.width = gridLayoutState.cellW + 'px';
    cell.style.height = GRID.cellH + 'px';
    const thumb = document.createElement('div');
    thumb.className = 'grid-thumb';
    if (core.isAudioFile(item.name)) {
      thumb.classList.add('audio-thumb');
      thumb.appendChild(cloneIcon('audioColor'));
      const aext = document.createElement('span');
      aext.className = 'video-ext';
      aext.textContent = core.extOf(item.name).toUpperCase();
      const aidx = document.createElement('span');
      aidx.className = 'grid-idx';
      aidx.textContent = String(i + 1);
      thumb.append(aext, aidx);
      const acap = document.createElement('div');
      acap.className = 'grid-name';
      acap.textContent = item.name;
      cell.append(thumb, acap);
      cell.addEventListener('click', () => { openIndex(i); });
      return cell;
    }
    if (core.isVideoFile(item.name)) {
      thumb.classList.add('video-thumb');
      thumb.appendChild(cloneIcon('videoColor'));
      const vext = document.createElement('span');
      vext.className = 'video-ext';
      vext.textContent = core.extOf(item.name).toUpperCase();
      const vidx = document.createElement('span');
      vidx.className = 'grid-idx';
      vidx.textContent = String(i + 1);
      thumb.append(vext, vidx);
      const vcap = document.createElement('div');
      vcap.className = 'grid-name';
      vcap.textContent = item.name;
      cell.append(thumb, vcap);
      cell.addEventListener('click', () => { openIndex(i); });
      return cell;
    }
    const img = document.createElement('img');
    img.decoding = 'async';
    img.draggable = false;
    img.alt = item.name;
    img.addEventListener('load', () => {
      if (!thumb.classList.contains('broken') && img.naturalWidth > 0) img.classList.add('thumb-ready');
    });
    img.addEventListener('error', () => { thumb.classList.add('broken'); });
    const idx = document.createElement('span');
    idx.className = 'grid-idx';
    idx.textContent = String(i + 1);
    thumb.append(img, idx);
    const cap = document.createElement('div');
    cap.className = 'grid-name';
    cap.textContent = item.name;
    cell.append(thumb, cap);
    const slot = {
      img: img,
      key: '',
      thumbJob: null,
      onBroken: function () { thumb.classList.add('broken'); },
    };
    cell._slot = slot;
    cell.addEventListener('click', () => { openIndex(i); });
    requestThumb(item, slot);
    return cell;
  }

  function destroyGridCell(cell) {
    if (cell._slot) {
      releaseThumb(cell._slot);
      cell._slot = null;
    }
    cell.remove();
  }

  function clearGridDom() {
    for (const entry of gridRows) destroyGridCell(entry[1]);
    gridRows.clear();
    gridLayoutState.winStart = -1;
    gridLayoutState.winEnd = -1;
  }

  function renderGrid() {
    if (gridScrollTimer) { clearTimeout(gridScrollTimer); gridScrollTimer = 0; }
    clearGridDom();
    els.gridInfo.textContent = state.folderName ? state.folderName + ' · ' + state.items.length + ' 项' : '缩略图';
    els.gridEmpty.hidden = state.items.length > 0;
    gridLayout();
    if (state.items.length && state.index >= 0) {
      const cols = gridLayoutState.cols;
      const row = Math.floor(state.index / cols);
      const rowStep = GRID.cellH + GRID.gap;
      const vh = els.gridList.clientHeight || 600;
      const top = GRID.padTop + row * rowStep;
      let st = els.gridList.scrollTop;
      if (top < st) st = top;
      else if (top + GRID.cellH > st + vh) st = top + GRID.cellH - vh;
      const maxSt = Math.max(0, gridLayoutState.totalH - vh);
      els.gridList.scrollTop = Math.max(0, Math.min(maxSt, st));
    }
    renderGridWindow(true);
  }

  function renderGridWindow(force) {
    const total = state.items.length;
    if (!total) return;
    const list = els.gridList;
    const cols = gridLayoutState.cols;
    const rowStep = GRID.cellH + GRID.gap;
    const scrollTop = list.scrollTop;
    const vh = list.clientHeight || 600;
    const win = core.virtualWindow({
      total: gridLayoutState.rows,
      scrollTop: Math.max(0, scrollTop - GRID.padTop),
      viewH: vh,
      rowH: rowStep,
      overscan: GRID.overscanRows,
    });
    const start = Math.min(total, win.start * cols);
    const end = Math.min(total, win.end * cols);
    if (!force && start === gridLayoutState.winStart && end === gridLayoutState.winEnd) return;
    for (const entry of Array.from(gridRows)) {
      if (entry[0] < start || entry[0] >= end) {
        destroyGridCell(entry[1]);
        gridRows.delete(entry[0]);
      }
    }
    const frag = document.createDocumentFragment();
    let added = 0;
    for (let i = start; i < end; i++) {
      if (gridRows.has(i)) continue;
      const cell = createGridCell(i);
      gridRows.set(i, cell);
      frag.appendChild(cell);
      added++;
    }
    if (added) els.gridInner.appendChild(frag);
    gridLayoutState.winStart = start;
    gridLayoutState.winEnd = end;
    perfStats.gridCellsRendered = gridRows.size;
    perfStats.gridWindows++;
    els.gridEmpty.hidden = total > 0;
  }

  function ensureGridCellVisible(i) {
    if (i < 0 || i >= state.items.length) return;
    const list = els.gridList;
    const cols = gridLayoutState.cols;
    const row = Math.floor(i / cols);
    const rowStep = GRID.cellH + GRID.gap;
    const vh = list.clientHeight || 600;
    const top = GRID.padTop + row * rowStep;
    let st = list.scrollTop;
    if (top < st) st = top;
    else if (top + GRID.cellH > st + vh) st = top + GRID.cellH - vh;
    const maxSt = Math.max(0, gridLayoutState.totalH - vh);
    st = Math.max(0, Math.min(maxSt, st));
    if (Math.abs(st - list.scrollTop) > 1) list.scrollTop = st;
    renderGridWindow(true);
  }

  function updateGridHighlight(scroll) {
    if (scroll && state.view === 'grid' && state.gridSelected >= 0) {
      ensureGridCellVisible(state.gridSelected);
    }
    for (const entry of gridRows) {
      entry[1].classList.toggle('current', entry[0] === state.index);
      entry[1].classList.toggle('selected', entry[0] === state.gridSelected);
    }
    els.gridEmpty.hidden = state.items.length > 0;
  }

  function gridRelayout() {
    if (state.view !== 'grid') return;
    clearGridDom();
    gridLayout();
    renderGridWindow(true);
  }

  function onGridScroll() {
    if (state.view !== 'grid') return;
    if (gridScrollTimer) return;
    gridScrollTimer = setTimeout(() => {
      gridScrollTimer = 0;
      if (state.view === 'grid') renderGridWindow(false);
    }, 0);
  }

  function moveGridSelection(delta) {
    if (!state.items.length) return;
    const cur = state.gridSelected < 0 ? Math.max(0, state.index) : state.gridSelected;
    state.gridSelected = core.clamp(cur + delta, 0, state.items.length - 1);
    updateGridHighlight(true);
  }

  /* ================= 幻灯片 ================= */
  function setSlideshowInterval(ms) {
    const allowed = [2000, 3000, 4000, 5000];
    if (allowed.indexOf(ms) === -1 || !core.isValidSlideshowInterval(ms)) return;
    state.slideshow.intervalMs = ms;
    els.intervalSelect.value = String(ms);
    savePrefs({ slideshowIntervalMs: ms });
    if (state.slideshow.active) {
      state.slideshow.elapsedMs = 0;
      scheduleSlideshowTimer();
      startProgressRaf();
    }
    updateProgress();
  }

  function scheduleSlideshowTimer() {
    const ss = state.slideshow;
    clearTimeout(ss.timerId);
    ss.timerId = 0;
    if (!ss.active) return;
    const remaining = Math.max(30, ss.intervalMs - ss.elapsedMs);
    ss.deadline = performance.now() + remaining;
    if (state.video.active) { ss.timerId = 0; return; }
    ss.timerId = setTimeout(onSlideshowFire, remaining);
  }

  function onSlideshowFire() {
    const ss = state.slideshow;
    if (!ss.active) return;
    if (state.video.active) return;
    ss.elapsedMs = 0;
    if (state.items.length > 1) {
      loadImage(core.nextIndex(state.index, state.items.length, 1, true));
      startProgressRaf();
    } else {
      scheduleSlideshowTimer();
    }
  }

  /* 进度条刷新用 50ms 定时器（而非 requestAnimationFrame）：隐藏/最小化窗口下也能正常更新，
     幻灯片进度与自动推进逻辑保持一致，且不需要把窗口显示出来 */
  function startProgressRaf() {
    const ss = state.slideshow;
    stopProgressRaf();
    const tick = () => {
      if (!ss.active) return;
      const now = performance.now();
      ss.elapsedMs = core.clamp(ss.intervalMs - Math.max(0, ss.deadline - now), 0, ss.intervalMs);
      updateProgress();
    };
    ss.rafId = setInterval(tick, 50);
  }

  function stopProgressRaf() {
    if (state.slideshow.rafId) {
      clearInterval(state.slideshow.rafId);
      state.slideshow.rafId = 0;
    }
  }

  function startSlideshow() {
    if (!state.items.length) { showToast('没有可播放的内容'); return; }
    const ss = state.slideshow;
    if (state.view === 'grid') setView('single');
    if (ss.active) return;
    if (state.video.active) {
      ss.active = true;
      ss.elapsedMs = 0;
      clearTimeout(ss.timerId);
      ss.timerId = 0;
      stopProgressRaf();
      if (state.video.ready && (mpvActive() ? state.video.paused : videoEl.paused)) {
        if (mpvActive()) { try { api.mpvSetPaused(false); } catch (e) { /* ignore */ } }
        else tryPlayVideo();
      }
      updateVideoUI();
      return;
    }
    ss.active = true;
    if (!(ss.elapsedMs > 0 && ss.elapsedMs < ss.intervalMs)) ss.elapsedMs = 0;
    scheduleSlideshowTimer();
    startProgressRaf();
    updateSlideshowUI();
    updateProgress();
    if (state.items.length === 1) showToast('当前文件夹只有 1 张图片，循环播放');
  }

  function pauseSlideshow() {
    const ss = state.slideshow;
    if (state.video.active) {
      vdbg('pauseSlideshow (video) ' + (new Error().stack || '').split('\n').slice(2, 5).join(' | '));
      ss.active = false;
      clearTimeout(ss.timerId);
      ss.timerId = 0;
      stopProgressRaf();
      if (mpvActive()) { try { api.mpvSetPaused(true); } catch (e) { /* ignore */ } }
      else { try { videoEl.pause(); } catch (e) { /* ignore */ } }
      updateVideoUI();
      return;
    }
    if (!ss.active) return;
    const now = performance.now();
    const remaining = Math.max(0, (ss.deadline || now) - now);
    ss.elapsedMs = core.clamp(ss.intervalMs - remaining, 0, ss.intervalMs);
    ss.active = false;
    clearTimeout(ss.timerId);
    ss.timerId = 0;
    stopProgressRaf();
    updateSlideshowUI();
    updateProgress();
  }

  function toggleSlideshow() {
    if (state.video.active) {
      if (!state.video.ready) return;
      if (state.slideshow.active || (mpvActive() ? !state.video.paused : !videoEl.paused)) pauseSlideshow();
      else startSlideshow();
      return;
    }
    if (state.slideshow.active) pauseSlideshow();
    else startSlideshow();
  }

  /* ================= 进度条 ================= */
  function setText(el, text) {
    if (el && el.textContent !== text) el.textContent = text;
  }

  function updateProgress() {
    if (state.video.active) {
      updateVideoProgressBar();
      const playing = state.video.ready && (mpvActive() ? !state.video.paused : !videoEl.paused) && !state.video.converting;
      if (els.progressFill.classList.contains('playing') !== playing) els.progressFill.classList.toggle('playing', playing);
      const v = state.video;
      const aria = String(v.error ? 0 : Math.round((v.currentTime || 0) * 100));
      if (els.progressWrap.getAttribute('aria-valuenow') !== aria) els.progressWrap.setAttribute('aria-valuenow', aria);
      return;
    }
    const total = state.items.length;
    const frac = core.progressFraction({ index: state.index, total: total, slideshow: state.slideshow });
    const w = (frac * 100).toFixed(2) + '%';
    if (els.progressFill.style.width !== w) els.progressFill.style.width = w;
    const playing = !!state.slideshow.active;
    if (els.progressFill.classList.contains('playing') !== playing) els.progressFill.classList.toggle('playing', playing);
    setText(els.progressText, total && state.index >= 0 ? (state.index + 1) + ' / ' + total : '0 / 0');
    const now = String(total && state.index >= 0 ? state.index + 1 : 0);
    if (els.progressWrap.getAttribute('aria-valuenow') !== now) els.progressWrap.setAttribute('aria-valuenow', now);
  }

  let seeking = false;

  function seekFromEvent(e) {
    if (state.video.active) {
      const v = state.video;
      const d = v.duration || (isFinite(videoEl.duration) ? videoEl.duration : 0);
      if (!d || !v.ready) return;
      const rect = els.progressTrack.getBoundingClientRect();
      if (!rect.width) return;
      const frac = core.clamp((e.clientX - rect.left) / rect.width, 0, 1);
      videoSeek(frac * d);
      return;
    }
    const total = state.items.length;
    if (!total) return;
    const rect = els.progressTrack.getBoundingClientRect();
    if (!rect.width) return;
    const frac = core.clamp((e.clientX - rect.left) / rect.width, 0, 0.999999);
    const idx = core.indexFromProgress(frac, total);
    if (idx < 0) return;
    if (idx !== state.index) {
      if (state.view === 'grid') setView('single');
      loadImage(idx);
    } else if (state.slideshow.active) {
      state.slideshow.elapsedMs = 0;
      scheduleSlideshowTimer();
      startProgressRaf();
    }
  }

  /* ================= 状态刷新 ================= */
  function zoomLabelText() {
    if (state.imageState !== 'ready') return '—';
    const pct = core.zoomPercent(state.scale) + '%';
    return state.zoomMode === 'fit' ? '适应 ' + pct : pct;
  }

  function updateZoomLabel() {
    setText(els.zoomLabel, state.imageState === 'ready' ? core.zoomPercent(state.scale) + '%' : '—');
    setText(els.stZoom, zoomLabelText());
    layoutTopInfo();
  }

  function setTitle(el, title) {
    if (el && el.title !== title) el.title = title;
  }

  /* 顶栏信息条动态布局（v2.12.2）：能完整显示就完整显示（不截断不限宽）；放不下时按优先级整项隐藏：
     先隐标题(文件名)，再次要的序号→缩放→尺寸，最后视频/音频信息；空内容项直接隐藏不占位。 */
  const TB_INFO_IDS = ['st-name', 'st-dims', 'st-index', 'st-zoom', 'st-video'];
  const TB_INFO_HIDE_ORDER = ['st-name', 'st-index', 'st-zoom', 'st-dims', 'st-video'];
  function layoutTopInfo() {
    const info = document.getElementById('tb-info');
    if (!info || !els.stName) return;
    const map = {
      'st-name': els.stName,
      'st-dims': els.stDims,
      'st-index': els.stIndex,
      'st-zoom': els.stZoom,
      'st-video': els.stVideo,
    };
    TB_INFO_IDS.forEach((id) => {
      const el = map[id];
      if (el) el.hidden = !String(el.textContent || '').trim();
    });
    for (let k = 0; k < TB_INFO_HIDE_ORDER.length; k++) {
      if (info.scrollWidth <= info.clientWidth + 1) break;
      const el = map[TB_INFO_HIDE_ORDER[k]];
      if (el && !el.hidden) el.hidden = true;
    }
  }

  function updateStatus() {
    renderStatusText();
    layoutTopInfo();
  }

  function renderStatusText() {
    const item = currentItem();
    if (!item) {
      setText(els.stName, '未打开图片');
      setTitle(els.stName, '');
      setText(els.stDims, '');
      setText(els.stIndex, '0/0');
      setText(els.stZoom, '');
      setText(els.stVideo, '');
      setTitle(els.stVideo, '');
      return;
    }
    setText(els.stName, item.name);
    setTitle(els.stName, item.path);
    if (state.video.active && state.video.kind === 'audio') {
      const v = state.video;
      const m = v.meta || {};
      setText(els.stDims, m.cover ? '封面' : '');
      setText(els.stIndex, (state.index + 1) + '/' + state.items.length);
      setText(els.stZoom, '');
      const fmtA = (m.format || core.extOf(item.name).toUpperCase());
      const parts = [fmtA];
      if (m.bitrateKbps) parts.push(m.bitrateKbps + 'kbps');
      if (m.sampleRate) parts.push((m.sampleRate % 1000 ? (m.sampleRate / 1000).toFixed(1) : String(m.sampleRate / 1000)) + 'kHz');
      if (m.channels) parts.push(m.channels === 1 ? '单声道' : (m.channels === 2 ? '立体声' : m.channels + '声道'));
      parts.push(core.formatTime(v.duration));
      if (v.mode) parts.push(v.mode === 'audio' ? '转码' : (v.mode === 'direct' ? '直连' : v.mode));
      setText(els.stVideo, parts.join(' · '));
      setTitle(els.stVideo, '音频 ' + parts.join(' · '));
      return;
    }
    if (state.video.active) {
      const v = state.video;
      const dims = (v.width && v.height) ? v.width + '×' + v.height : (v.ready ? '—' : '读取中…');
      setText(els.stDims, dims);
      setText(els.stIndex, (state.index + 1) + '/' + state.items.length);
      setText(els.stZoom, '');
      const ext = core.extOf(item.name).toUpperCase();
      const fmt = (v.probe && v.probe.format) ? String(v.probe.format).toUpperCase() : ext;
      const vc = v.probe && v.probe.videoCodec ? String(v.probe.videoCodec).toUpperCase() : '';
      const ac = v.probe && v.probe.audioCodec ? String(v.probe.audioCodec).toUpperCase() : '';
      const codecs = vc ? vc + (ac ? '/' + ac : '') : ac;
      let modeTxt = v.engine === 'mpv' ? '' : (v.mode === 'transcode' ? '转码' : (v.mode === 'remux' ? '转封装' : (v.mode === 'direct' ? '直连' : '')));
      const pctNow = Math.round((v.streaming ? (v.streamProgress || 0) : (v.convertProgress || 0)) * 100);
      if (v.streaming) modeTxt = ((v.mode === 'remux' || v.convertMode === 'remux') ? '转封装中 ' : '转码中 ') + pctNow + '%';
      else if (v.converting) modeTxt = (v.convertMode === 'remux' ? '转封装中 ' : '转码中 ') + pctNow + '%';
      const hwOn = !!(v.hwdec && v.hwdec !== 'software' && v.hwdec !== 'pending' && v.hwdec !== 'auto');
      const parts = [];
      if (fmt) parts.push(fmt);
      if (codecs) parts.push(codecs);
      parts.push(core.formatTime(v.duration));
      if (modeTxt) parts.push(modeTxt);
      if (hwOn) parts.push('硬解 ' + v.hwdec);
      setText(els.stVideo, parts.join(' · '));
      setTitle(els.stVideo, '视频 ' + fmt + (codecs ? ' · ' + codecs : '') + ' · ' + core.formatTime(v.duration) + (modeTxt ? ' · ' + modeTxt : '') + (hwOn ? ' · 硬解 ' + v.hwdec : ''));
      return;
    }
    setText(els.stVideo, '');
    setTitle(els.stVideo, '');
    let dimsText;
    if (state.imageState === 'ready') dimsText = state.naturalW + '×' + state.naturalH;
    else if (state.imageState === 'error') dimsText = '无法读取';
    else if (state.naturalW > 0 && state.naturalH > 0) dimsText = state.naturalW + '×' + state.naturalH;
    else dimsText = '读取中…';
    setText(els.stDims, dimsText);
    setText(els.stIndex, (state.index + 1) + '/' + state.items.length);
    setText(els.stZoom, zoomLabelText());
  }

  let slideshowUiActive = null;
  function updateSlideshowUI() {
    if (state.video.active) return;
    const active = !!state.slideshow.active;
    if (slideshowUiActive === active) return;
    slideshowUiActive = active;
    els.btnSlideshow.innerHTML = active ? ICONS.pause : ICONS.play;
    els.btnSlideshow.classList.toggle('active', active);
    els.btnSlideshow.setAttribute('aria-pressed', active ? 'true' : 'false');
    els.btnSlideshow.title = active ? '幻灯片播放中，点击暂停 (空格)' : '幻灯片播放 (空格)';
  }

  function updateChrome() {
    const has = state.items.length > 0 && state.index >= 0;
    const ready = state.imageState === 'ready';
    els.btnPrev.disabled = !has;
    els.btnNext.disabled = !has;
    els.btnSlideshow.disabled = !has;
    els.btnDelete.disabled = !has;
    els.btnRename.disabled = !has;
    els.btnZoomIn.disabled = !ready;
    els.btnZoomOut.disabled = !ready;
    els.btnFit.disabled = !ready;
    els.btnActual.disabled = !ready;
    els.btnRotateLeft.disabled = !ready;
    els.btnRotateRight.disabled = !ready;
    els.btnGrid.disabled = !state.items.length;
    updatePlaylistHighlight(true);
    updateAlbumHighlight(true);
    updateGridHighlight(false);
    updateStatus();
    updateProgress();
    updateZoomLabel();
    updateSlideshowUI();
  }

  function showEmpty(title, sub) {
    stopVideo();
    els.image.removeAttribute('src');
    els.image.classList.remove('ready');
    els.image.style.display = '';
    hidePreview(true);
    releaseDisplayUrl();
    state.imageState = 'empty';
    state.contentState = 'idle';
    state.naturalW = 0;
    state.naturalH = 0;
    els.errorState.hidden = true;
    els.emptyState.hidden = false;
    els.emptyTitle.textContent = title || '打开图片或文件夹开始浏览';
    els.emptySub.textContent = sub || '支持 jpg / png / gif / bmp / webp / svg / avif / ico，可直接把文件或文件夹拖进窗口';
    updateChrome();
  }

  /* ================= 弹窗 ================= */
  function openModal(opts) {
    return new Promise((resolve) => {
      const root = els.modalRoot;
      root.innerHTML = '';
      const backdrop = document.createElement('div');
      backdrop.className = 'modal-backdrop';
      const card = document.createElement('div');
      card.className = 'modal-card';
      card.setAttribute('role', 'dialog');
      card.setAttribute('aria-modal', 'true');
      const maxW = Math.max(240, (window.innerWidth || 1200) - 20);
      card.style.width = Math.min(opts.width || 430, maxW) + 'px';
      const head = document.createElement('div');
      head.className = 'modal-head';
      const h3 = document.createElement('h3');
      h3.textContent = opts.title || '';
      head.appendChild(h3);
      const body = document.createElement('div');
      body.className = 'modal-body';
      if (opts.content instanceof Node) body.appendChild(opts.content);
      const foot = document.createElement('div');
      foot.className = 'modal-foot';

      let done = false;
      let primaryBtn = null;
      const close = (val) => {
        if (done) return;
        done = true;
        root.hidden = true;
        root.innerHTML = '';
        document.removeEventListener('keydown', onRootKey, true);
        resolve(val);
      };
      (opts.buttons || []).forEach((b) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn' + (b.kind ? ' btn-' + b.kind : '');
        if (b.id) btn.id = b.id;
        btn.textContent = b.label;
        if (b.kind === 'primary' || b.kind === 'danger') primaryBtn = btn;
        btn.addEventListener('click', () => {
          if (b.onClick) {
            let r;
            try { r = b.onClick(); } catch (e) { r = undefined; }
            if (r && typeof r.then === 'function') {
              btn.disabled = true;
              r.then((v) => { btn.disabled = false; if (v !== undefined) close(v); }, () => { btn.disabled = false; });
            } else if (r !== undefined) {
              close(r);
            }
          } else {
            close(b.value);
          }
        });
        foot.appendChild(btn);
      });
      card.append(head, body, foot);
      backdrop.appendChild(card);
      root.appendChild(backdrop);
      root.hidden = false;

      const onRootKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          close(undefined);
        } else if (e.key === 'Enter') {
          if (e.target && e.target.tagName === 'TEXTAREA') return;
          e.preventDefault();
          e.stopPropagation();
          if (primaryBtn && !primaryBtn.disabled) primaryBtn.click();
        }
      };
      document.addEventListener('keydown', onRootKey, true);

      if (opts.onMount) opts.onMount({ card: card, body: body, foot: foot, close: close, primaryBtn: primaryBtn });
      const autoFocus = opts.autoFocus || 'input, .btn-primary, .btn-danger, button';
      const focusTarget = card.querySelector(autoFocus);
      if (focusTarget) setTimeout(() => { try { focusTarget.focus(); } catch (e) { /* ignore */ } }, 0);
    });
  }

  function openConfirm(opts) {
    const content = document.createElement('div');
    const p = document.createElement('p');
    p.className = 'modal-message';
    p.textContent = opts.message;
    content.appendChild(p);
    if (opts.sub) {
      const s = document.createElement('p');
      s.className = 'modal-sub';
      s.textContent = opts.sub;
      content.appendChild(s);
    }
    return openModal({
      title: opts.title,
      content: content,
      autoFocus: '.btn-primary, .btn-danger',
      buttons: [
        { label: opts.cancelText || '取消', value: false, id: 'modal-cancel' },
        { label: opts.confirmText || '确定', value: true, kind: opts.danger ? 'danger' : 'primary', id: 'modal-ok' },
      ],
    }).then((v) => v === true);
  }

  /* ================= 文件操作：删除 / 重命名 ================= */
  async function cmdDelete() {
    const item = currentItem();
    if (!item) return;
    const ok = await openConfirm({
      title: '删除图片',
      message: '确定要将「' + item.name + '」移到回收站吗？',
      sub: '文件将从当前文件夹移除，可从 Windows 回收站还原。',
      confirmText: '移到回收站',
      cancelText: '取消',
      danger: true,
    });
    if (!ok) return;
    const res = await api.trashImage(item.path);
    if (!res || !res.ok) {
      if (res && res.code === 'ENOENT') {
        /* 文件已被外部删除：直接把它从列表移除并提示 */
        handleDeleted(item.path, item.name, '文件已不存在，已从列表移除');
        return;
      }
      showToast((res && res.error) || '删除失败');
      return;
    }
    handleDeleted(item.path, item.name);
  }

  /* 同步目录树节点里缓存的图片列表（删除 / 重命名后保持树与当前目录一致） */
  function removeImageFromTreeNodes(deletedPath) {
    const k = pathKey(deletedPath);
    for (const node of state.tree.nodes.values()) {
      if (!node.images || !node.images.length) continue;
      const idx = node.images.findIndex((it) => pathKey(it.path) === k);
      if (idx >= 0) { node.images.splice(idx, 1); break; }
    }
  }
  function replaceImageInTreeNodes(oldPath, newItem) {
    for (const node of state.tree.nodes.values()) {
      if (!node.images || !node.images.length) continue;
      const idx = node.images.findIndex((it) => samePath(it.path, oldPath));
      if (idx >= 0) {
        node.images[idx] = newItem;
        node.images = core.sortByMode(node.images, state.sortMode);
        break;
      }
    }
  }

  function handleDeleted(deletedPath, name, toastText) {
    invalidatePath(deletedPath);
    removeImageFromTreeNodes(deletedPath);
    /* 默认专辑同步移除（仅移除专辑条目，不触碰磁盘） */
    const delAlbumKey = core.albumKey(deletedPath);
    if (state.album.some((it) => core.albumKey(it.path) === delAlbumKey)) {
      state.album = core.albumRemove(state.album, deletedPath);
      if (state.albumSelectedKey === delAlbumKey) state.albumSelectedKey = '';
      refreshAlbumView();
      renderAlbumWindow();
      updateAlbumHighlight(false);
    }
    const i = state.items.findIndex((it) => samePath(it.path, deletedPath));
    if (i < 0) return;
    const wasCurrent = i === state.index;
    state.items.splice(i, 1);
    if (!state.items.length) {
      state.index = -1;
      state.gridSelected = -1;
      if (state.slideshow.active) pauseSlideshow();
      renderTree();
      if (state.view === 'grid') renderGrid();
      setView('single');
      showEmpty('该文件夹中没有图片', state.folder);
      savePrefs({ lastFile: null });
      showToast(toastText || ('已移到回收站：' + name));
      updateChrome();
      return;
    }
    if (wasCurrent) {
      state.index = core.clamp(i, 0, state.items.length - 1);
      state.gridSelected = state.index;
      renderTree();
      if (state.view === 'grid') renderGrid();
      loadImage(state.index);
    } else {
      /* 删除的不是当前图（例如确认弹窗期间幻灯片已切走）：只调整索引，不打断当前显示 */
      if (i < state.index) state.index -= 1;
      if (state.gridSelected > i) state.gridSelected -= 1;
      renderTree();
      if (state.view === 'grid') renderGrid();
      updateChrome();
    }
    showToast(toastText || ('已移到回收站：' + name));
  }

  function applyRenameResult(oldPath, newItem) {
    const i = state.items.findIndex((it) => samePath(it.path, oldPath));
    if (i < 0) return false;
    const wasCurrent = i === state.index;
    invalidatePath(oldPath);
    replaceImageInTreeNodes(oldPath, newItem);
    /* 同步默认专辑中的路径/名称（保持原位置） */
    const oldAlbumKey = core.albumKey(oldPath);
    if (state.album.some((it) => core.albumKey(it.path) === oldAlbumKey)) {
      state.album = core.albumUpdatePath(state.album, oldPath, newItem);
      if (state.albumSelectedKey === oldAlbumKey) state.albumSelectedKey = core.albumKey(newItem.path);
      refreshAlbumView();
      renderAlbumWindow();
      updateAlbumHighlight(false);
    }
    state.items[i] = newItem;
    state.items = core.sortByMode(state.items, state.sortMode);
    const newIndex = state.items.findIndex((it) => samePath(it.path, newItem.path));
    if (newIndex < 0) return false;
    state.index = newIndex;
    state.gridSelected = newIndex;
    renderTree();
    if (state.view === 'grid') renderGrid();
    if (wasCurrent) {
      loadImage(newIndex);
      savePrefs({ lastFile: newItem.path });
    } else {
      updateChrome();
    }
    return true;
  }

  function cmdRename() {
    const item = currentItem();
    if (!item) return;
    const oldName = item.name;
    const content = document.createElement('div');
    const input = document.createElement('input');
    input.className = 'modal-input';
    input.id = 'rename-input';
    input.type = 'text';
    input.value = oldName;
    input.spellcheck = false;
    input.autocomplete = 'off';
    const hint = document.createElement('div');
    hint.className = 'modal-hint';
    hint.textContent = '输入新文件名（需保留扩展名，如 .png / .jpg / .mp4）';
    const err = document.createElement('div');
    err.className = 'modal-error';
    err.id = 'rename-error';
    content.append(input, hint, err);

    openModal({
      title: '重命名',
      content: content,
      buttons: [
        { label: '取消', value: undefined, id: 'rename-cancel' },
        {
          label: '确定',
          kind: 'primary',
          id: 'rename-ok',
          onClick: async () => {
            const nextName = input.value.trim();
            if (nextName === oldName) return undefined;
            const v = core.validateRename(oldName, nextName);
            if (!v.ok) { err.textContent = v.error; return undefined; }
            const res = await api.renameImage(item.path, nextName);
            if (!res || !res.ok) {
              err.textContent = (res && res.error) || '重命名失败';
              return undefined;
            }
            const applied = applyRenameResult(item.path, res.item);
            if (!applied) {
              err.textContent = '重命名成功，但刷新列表失败';
              return undefined;
            }
            showToast('已重命名为：' + res.item.name);
            return true;
          },
        },
      ],
      onMount: () => {
        const refresh = () => {
          const okBtn = document.getElementById('rename-ok');
          const raw = input.value;
          if (raw.trim() === oldName) {
            err.textContent = '';
            if (okBtn) okBtn.disabled = true;
            return;
          }
          const v = core.validateRename(oldName, raw);
          err.textContent = v.ok ? '' : v.error;
          if (okBtn) okBtn.disabled = !v.ok;
        };
        input.addEventListener('input', refresh);
        const dot = oldName.lastIndexOf('.');
        input.focus();
        if (dot > 0) input.setSelectionRange(0, dot);
        else input.select();
        refresh();
      },
    });
  }

  /* ================= 窗口：全屏 / 置顶 ================= */
  function updateFullscreenUI() {
    els.btnFullscreen.classList.toggle('active-toggle', state.fullscreen);
    els.btnFullscreen.title = state.fullscreen ? '退出全屏 (F11 / Esc)' : '全屏 (F11 / 双击画面)';
  }

  async function toggleFullscreen() {
    try { await api.toggleFullScreen(); } catch (e) { /* ignore */ }
  }

  async function toggleAlwaysOnTop() {
    const next = !state.alwaysOnTop;
    try {
      state.alwaysOnTop = await api.setAlwaysOnTop(next);
      showToast(state.alwaysOnTop ? '窗口置顶：开' : '窗口置顶：关');
    } catch (e) { /* ignore */ }
  }

  /* ================= 帮助弹窗 ================= */
  function showShortcuts() {
    const rows = [
      ['浏览', [
        ['← / →', '上一张 / 下一张（视频中为快退 / 快进 5 秒）'],
        ['↑ / ↓、PgUp / PgDn', '上一张 / 下一张（视频同样可用）'],
        ['Home / End', '第一张 / 最后一张（视频中为开头 / 结尾）'],
        ['空格', '幻灯片 / 视频 播放 / 暂停'],
        ['Shift + ← / →（视频）', '快退 / 快进 30 秒'],
        ['M（视频）', '静音开关'],
        ['[ / ]（视频）', '减速 / 加速（0.5x–2x）'],
        ['V（视频）', '字幕开关 / 选择字幕'],
        ['滚轮（视频/音频）', '调节音量（每次 ±2%）'],
        ['滚轮', '缩放图片（可在「视图」菜单切换为滚轮翻页）'],
        ['Shift + 滚轮', '翻页（滚轮模式为翻页时则为缩放）'],
        ['点击进度条 / 拖动', '跳转到对应图片'],
      ]],
      ['音频播放', [
        ['空格 / 点击封面', '播放 / 暂停'],
        ['← / →', '快退 / 快进 5 秒；Shift 为 30 秒'],
        ['↑ / ↓、PgUp / PgDn', '上一首 / 下一首（与图片、视频混排切换）'],
        ['M / [ / ]', '静音 / 减速 / 加速'],
        ['滚轮', '调节音量（每次 ±2%）'],
      ]],
      ['缩放与旋转', [
        ['滚轮 / + / -', '以光标为中心放大 / 缩小'],
        ['0', '适应窗口'],
        ['1', '实际大小 100%'],
        ['放大后按住左键拖动', '平移图片'],
        ['R / Shift+R', '向右 / 向左旋转 90°'],
        ['F11 或 双击画面', '进入 / 退出全屏'],
      ]],
      ['视图与文件', [
        ['G', '切换缩略图网格 / 单图视图'],
        ['Enter（网格中）', '打开选中的缩略图'],
        ['Esc', '退出网格 / 退出全屏 / 关闭菜单'],
        ['Ctrl+B', '显示 / 隐藏播放列表'],
        ['Ctrl+F', '搜索播放列表（目录 / 图片 / 视频）'],
        ['Ctrl+T', '窗口置顶'],
        ['Ctrl+O / Ctrl+Shift+O', '打开图片 / 打开文件夹'],
        ['F2', '重命名当前图片'],
        ['Delete', '将当前图片移到回收站'],
        ['Ctrl+E', '在资源管理器中显示'],
        ['F1', '显示本快捷键说明'],
      ]],
    ];
    const table = document.createElement('table');
    table.className = 'kbd-table';
    rows.forEach(([section, items]) => {
      const trS = document.createElement('tr');
      const tdS = document.createElement('td');
      tdS.colSpan = 2;
      tdS.className = 'kbd-section';
      tdS.textContent = section;
      trS.appendChild(tdS);
      table.appendChild(trS);
      items.forEach(([keys, desc]) => {
        const tr = document.createElement('tr');
        const td1 = document.createElement('td');
        keys.split(' / ').forEach((k, idx) => {
          if (idx > 0) td1.append(document.createTextNode(' / '));
          const span = document.createElement('span');
          span.className = 'kbd';
          span.textContent = k;
          td1.appendChild(span);
        });
        const td2 = document.createElement('td');
        td2.textContent = desc;
        tr.append(td1, td2);
        table.appendChild(tr);
      });
    });
    openModal({
      title: '快捷键说明',
      width: 600,
      content: table,
      buttons: [{ label: '关闭', kind: 'primary', value: true }],
    });
  }

  function showAbout() {
    const info = appInfo || {};
    const dl = document.createElement('dl');
    dl.className = 'about-grid';
    const rows = [
      ['名称', 'PV LOOK（PotPlayer 风格图片 / 视频 / 音频查看器）'],
      ['版本', info.version || '1.0.0'],
      ['运行环境', 'Tauri 2 · WebView2 ' + (info.chrome || '-')],
      ['平台', info.platform || '-'],
      ['支持格式', '图片：' + core.IMAGE_EXTENSIONS.join(' / ')],
      ['视频 / 音频', '视频：' + core.VIDEO_EXTENSIONS.join(' / ') + '\n音频：' + core.AUDIO_EXTENSIONS.join(' / ')],
    ];
    rows.forEach(([k, v]) => {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      dl.append(dt, dd);
    });
    openModal({
      title: '关于 PV LOOK',
      content: dl,
      buttons: [{ label: '关闭', kind: 'primary', value: true }],
    });
  }

  /* ================= 在线更新（检测 GitHub Release → 下载 → 校验 → 替换重启） ================= */
  function currentVersion() { return (appInfo && appInfo.version) || '0.0.0'; }
  function proxyPref() {
    const v = state.prefs && state.prefs.updateProxy;
    return (typeof v === 'string' && v) ? v : 'auto';
  }
  function formatDateTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function updateBadge(on) {
    const btn = els.menubar.querySelector('.menu[data-menu="help"] .menu-btn');
    if (btn) btn.classList.toggle('has-update', !!on);
  }
  function hideUpdateToast() {
    const el = document.getElementById('update-toast');
    if (el) el.hidden = true;
  }
  function showUpdateToast() {
    const u = state.update;
    if (!u.latest) return;
    let el = document.getElementById('update-toast');
    if (!el) {
      el = document.createElement('button');
      el.id = 'update-toast';
      el.type = 'button';
      el.className = 'update-toast';
      el.addEventListener('click', () => { hideUpdateToast(); openUpdateModal('offer'); });
      document.body.appendChild(el);
    }
    el.textContent = '发现新版本 v' + u.latest + ' · 点击查看';
    el.hidden = false;
    clearTimeout(showUpdateToast._t);
    showUpdateToast._t = setTimeout(() => { try { el.hidden = true; } catch (e) { /* ignore */ } }, 15000);
  }

  async function checkForUpdates(opts) {
    const o = opts || {};
    const u = state.update;
    if (u.checking) return null;
    u.checking = true;
    if (o.manual) showToast('正在检查更新…');
    let r = null;
    try { r = await api.updateCheck(proxyPref()); } catch (err) { r = { ok: false, error: String((err && err.message) || err) }; }
    u.checking = false;
    u.checkedAt = Date.now();
    if (!r || !r.ok) {
      u.error = (r && r.error) || '检查更新失败';
      u.status = 'error';
      if (o.manual) { updateBadge(false); openUpdateErrorDialog(u.error); }
      return r;
    }
    u.current = r.current || currentVersion();
    u.latest = r.latest || '';
    u.release = r.release || null;
    u.asset = r.asset || null;
    u.route = r.route || '';
    u.error = null;
    u.status = r.status;
    if (r.status === 'update') {
      updateBadge(true);
      if (o.manual) openUpdateModal('offer'); else showUpdateToast();
    } else {
      updateBadge(false); hideUpdateToast();
      if (o.manual) openUpdateLatestDialog();
    }
    return r;
  }

  function openUpdateLatestDialog() {
    const u = state.update;
    const content = document.createElement('div');
    content.className = 'update-body';
    const p = document.createElement('p');
    p.className = 'modal-message';
    p.id = 'upd-latest-text';
    p.textContent = '当前已是最新版本（v' + (u.current || currentVersion()) + '）。';
    const sub = document.createElement('p');
    sub.className = 'modal-sub';
    sub.textContent = '最新正式版：v' + (u.latest || u.current) + (u.status === 'ahead' ? '（当前为较新的开发版本）' : '') + ' · 检查时间 ' + formatDateTime(new Date(u.checkedAt).toISOString());
    content.append(p, sub);
    u.modalPhase = 'latest';
    openModal({ title: '检查更新', width: 460, content: content, buttons: [{ label: '关闭', kind: 'primary', value: true, id: 'upd-close' }] });
  }

  function openUpdateErrorDialog(msg) {
    const content = document.createElement('div');
    content.className = 'update-body';
    const p = document.createElement('p');
    p.className = 'modal-message';
    p.textContent = '检查更新失败';
    const e = document.createElement('pre');
    e.className = 'update-error';
    e.id = 'upd-error-text';
    e.textContent = msg || '未知错误';
    content.append(p, e);
    state.update.modalPhase = 'error';
    openModal({
      title: '检查更新',
      width: 540,
      content: content,
      buttons: [
        { label: '关闭', value: true, id: 'upd-close' },
        { label: '重试', kind: 'primary', id: 'upd-retry', onClick: () => { setTimeout(() => checkForUpdates({ manual: true }), 40); return true; } },
      ],
    });
  }

  function updateButtonsForPhase(phase) {
    const u = state.update;
    const asset = u.asset;
    const openRelease = () => {
      const url = (u.release && u.release.htmlUrl) || ('https://github.com/Mazzzor/PV-LOOK/releases/latest');
      try { api.openExternal(url); } catch (e) { /* ignore */ }
      return undefined;
    };
    if (phase === 'offer') {
      return [
        { label: '稍后', id: 'upd-later', value: undefined },
        { label: '前往 Release 页', id: 'upd-release', onClick: () => { if (asset && asset.url) { openRelease(); return undefined; } return undefined; } },
        {
          label: asset && asset.url ? '下载更新' : '前往下载',
          kind: 'primary',
          id: 'upd-download',
          onClick: () => {
            if (asset && asset.url) { startUpdateDownload(); return undefined; }
            const url = (u.release && u.release.htmlUrl) || 'https://github.com/Mazzzor/PV-LOOK/releases/latest';
            try { api.openExternal(url); } catch (e) { /* ignore */ }
            return true;
          },
        },
      ];
    }
    if (phase === 'downloading') {
      return [{ label: '取消下载', id: 'upd-cancel', onClick: () => { cancelUpdateDownload(); return undefined; } }];
    }
    if (phase === 'downloaded') {
      return [
        { label: '稍后', id: 'upd-later', value: undefined },
        { label: '前往 Release 页', id: 'upd-release', onClick: openRelease },
        { label: '立即重启更新', kind: 'primary', id: 'upd-apply', onClick: () => { applyUpdateNow(); return undefined; } },
      ];
    }
    if (phase === 'dl-error') {
      return [
        { label: '关闭', id: 'upd-close', value: undefined },
        { label: '重试下载', kind: 'primary', id: 'upd-retry-dl', onClick: () => { startUpdateDownload(); return undefined; } },
      ];
    }
    if (phase === 'apply-error') {
      return [
        { label: '关闭', id: 'upd-close', value: undefined },
        { label: '打开所在文件夹', id: 'upd-folder', onClick: () => { try { api.reveal(u.applyDir || ''); } catch (e) { /* ignore */ } return undefined; } },
        { label: '前往 Release 页', kind: 'primary', id: 'upd-release', onClick: openRelease },
      ];
    }
    return [{ label: '关闭', id: 'upd-close', value: undefined }];
  }
  function openRelease() {
    const u = state.update;
    const url = (u.release && u.release.htmlUrl) || 'https://github.com/Mazzzor/PV-LOOK/releases/latest';
    try { api.openExternal(url); } catch (e) { /* ignore */ }
  }

  function openUpdateModal(phase) {
    const u = state.update;
    if (u.closeModal) { try { u.closeModal(undefined); } catch (e) { /* ignore */ } u.closeModal = null; }
    const rel = u.release || {};
    const asset = u.asset;
    const content = document.createElement('div');
    content.className = 'update-body';
    const head = document.createElement('div');
    const h = document.createElement('div');
    h.className = 'update-ver';
    h.id = 'upd-version';
    h.textContent = '发现新版本 v' + (u.latest || rel.version || '');
    const cur = document.createElement('div');
    cur.className = 'update-cur';
    cur.textContent = '当前版本 v' + (u.current || currentVersion()) + (rel.publishedAt ? ' · 发布于 ' + formatDateTime(rel.publishedAt) : '');
    head.append(h, cur);
    const meta = document.createElement('div');
    meta.className = 'update-meta';
    meta.id = 'upd-meta';
    meta.textContent = asset
      ? ('更新包：' + asset.name + '（' + core.formatBytes(asset.size || 0) + '）' + (asset.digest ? ' · SHA256 校验' : ' · 仅校验大小'))
      : '该版本未提供 exe 附件，请前往 Release 页面下载';
    const notesTitle = document.createElement('div');
    notesTitle.className = 'update-notes-title';
    notesTitle.textContent = '更新说明';
    const notes = document.createElement('pre');
    notes.className = 'update-notes';
    notes.id = 'upd-notes';
    notes.textContent = rel.body || '（无更新说明）';
    content.append(head, meta, notesTitle, notes);
    /* 下载进度区（downloading） */
    const progWrap = document.createElement('div');
    progWrap.className = 'update-progress';
    progWrap.id = 'upd-progress';
    progWrap.hidden = phase !== 'downloading';
    const bar = document.createElement('div');
    bar.className = 'update-bar';
    const fill = document.createElement('div');
    fill.id = 'upd-fill';
    fill.className = 'update-fill';
    bar.appendChild(fill);
    const ptext = document.createElement('div');
    ptext.id = 'upd-progress-text';
    ptext.className = 'update-progress-text';
    ptext.textContent = '准备下载…';
    progWrap.append(bar, ptext);
    content.appendChild(progWrap);
    /* 提示区（各阶段） */
    const msg = document.createElement('div');
    msg.className = 'update-msg';
    msg.id = 'upd-msg';
    msg.hidden = true;
    if (phase === 'downloaded') {
      msg.hidden = false;
      msg.classList.add('ok');
      msg.textContent = '下载完成并通过校验（' + core.formatBytes(u.download.total || 0) + '）。是否立即重启并替换为新版本 v' + (u.latest || '') + '？';
    } else if (phase === 'dl-error') {
      msg.hidden = false;
      msg.classList.add('err');
      msg.textContent = u.download.error || '下载失败';
    } else if (phase === 'apply-error') {
      msg.hidden = false;
      msg.classList.add('err');
      msg.textContent = (u.applyError || '替换失败') + '（目标：' + (u.applyDir || '当前程序') + '）';
    } else if (phase === 'downloading') {
      msg.hidden = false;
      msg.textContent = '正在下载更新包，并校验 SHA256 与文件大小；可随时取消。';
    }
    content.appendChild(msg);
    u.modalPhase = phase;
    openModal({
      title: '发现新版本 v' + (u.latest || ''),
      width: 560,
      content: content,
      buttons: updateButtonsForPhase(phase),
      onMount: (m) => { u.closeModal = m.close; if (phase === 'downloading') updateDownloadProgressDom(); },
    });
  }

  function updateDownloadProgressDom() {
    const u = state.update;
    const d = u.download;
    const fill = document.getElementById('upd-fill');
    const text = document.getElementById('upd-progress-text');
    if (!fill || !text) return;
    const total = d.total || 0;
    const frac = total > 0 ? core.clamp((d.bytes || 0) / total, 0, 1) : 0;
    fill.style.width = (frac * 100).toFixed(1) + '%';
    if (d.state === 'running') {
      text.textContent = '已下载 ' + core.formatBytes(d.bytes || 0) + ' / ' + core.formatBytes(total) + '（' + Math.round(frac * 100) + '%）';
    }
  }

  async function startUpdateDownload() {
    const u = state.update;
    const asset = u.asset;
    if (!asset || !asset.url) { showToast('该版本没有可下载的 exe 附件'); return; }
    if (u.download.jobId && u.download.state === 'running') return;
    clearInterval(u.pollTimer);
    u.pollTimer = 0;
    let r = null;
    try { r = await api.updateDownload(asset.url, asset.digest || '', asset.size || 0, asset.name || 'PVLOOK-Update.exe', proxyPref()); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) {
      u.download = { jobId: 0, state: 'error', bytes: 0, total: asset.size || 0, error: (r && r.error) || '无法开始下载', file: '', route: '' };
      openUpdateModal('dl-error');
      return;
    }
    u.download = { jobId: r.jobId, state: 'running', bytes: 0, total: asset.size || r.total || 0, error: '', file: '', route: '' };
    openUpdateModal('downloading');
    startUpdatePoll();
  }

  function startUpdatePoll() {
    const u = state.update;
    clearInterval(u.pollTimer);
    const jobId = u.download.jobId;
    const tick = async () => {
      if (!u.download.jobId || u.download.jobId !== jobId) return;
      let st = null;
      try { st = await api.updateDownloadStatus(jobId); } catch (e) { st = null; }
      if (!st || !st.ok || u.download.jobId !== jobId) return;
      u.download.bytes = st.bytes || 0;
      u.download.total = st.total || u.download.total;
      u.download.state = st.state;
      u.download.error = st.error || '';
      u.download.file = st.file || '';
      u.download.route = st.route || '';
      u.download.sha256 = st.sha256 || '';
      updateDownloadProgressDom();
      if (st.state === 'done') {
        clearInterval(u.pollTimer); u.pollTimer = 0;
        openUpdateModal('downloaded');
      } else if (st.state === 'error') {
        clearInterval(u.pollTimer); u.pollTimer = 0;
        openUpdateModal('dl-error');
      } else if (st.state === 'cancelled') {
        clearInterval(u.pollTimer); u.pollTimer = 0;
      }
    };
    u.pollTimer = setInterval(tick, 150);
    tick();
  }

  async function cancelUpdateDownload() {
    const u = state.update;
    const id = u.download.jobId;
    clearInterval(u.pollTimer); u.pollTimer = 0;
    if (id) { try { await api.updateCancelDownload(id); } catch (e) { /* ignore */ } }
    u.download = { jobId: 0, state: 'cancelled', bytes: u.download.bytes || 0, total: u.download.total || 0, error: '', file: '', route: '' };
    if (u.modalPhase === 'downloading') openUpdateModal('offer');
  }

  async function applyUpdateNow() {
    const u = state.update;
    if (u.applying) return;
    u.applying = true;
    u.applyError = '';
    if (!u.download.file) { u.applying = false; u.applyError = '下载文件不存在，请重新下载'; openUpdateModal('apply-error'); return; }
    let r = null;
    try { r = await api.updateApply(u.download.file, null); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (!r || !r.ok) {
      u.applying = false;
      u.applyError = (r && r.error) || '替换失败';
      u.applyDir = (r && (r.dir || r.target)) || '';
      if (r && r.releaseUrl) u.release = Object.assign({}, u.release || {}, { htmlUrl: (u.release && u.release.htmlUrl) || r.releaseUrl });
      openUpdateModal('apply-error');
      return;
    }
    showToast('正在重启并替换为新版本…');
    setTimeout(() => { try { api.quit(); } catch (e) { /* ignore */ } }, 260);
  }

  function openUpdateProxyDialog() {
    const cur = proxyPref();
    const isPreset = cur === 'auto' || cur === 'direct';
    const content = document.createElement('div');
    content.className = 'update-body';
    const form = document.createElement('div');
    form.className = 'proxy-form';
    const sel = document.createElement('select');
    sel.id = 'upd-proxy-mode';
    sel.className = 'modal-input';
    [['auto', '自动（环境变量/系统代理 → 直连 → 本地常见代理）'], ['direct', '直连（不使用代理）'], ['custom', '自定义代理地址']].forEach(([v, l]) => {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      sel.appendChild(o);
    });
    sel.value = isPreset ? cur : 'custom';
    const inp = document.createElement('input');
    inp.id = 'upd-proxy-url';
    inp.className = 'modal-input';
    inp.type = 'text';
    inp.placeholder = 'socks5h://127.0.0.1:10808 或 http://127.0.0.1:7890';
    inp.value = isPreset ? '' : cur;
    const hint = document.createElement('div');
    hint.className = 'modal-hint';
    hint.textContent = '自动模式依次尝试：环境变量 HTTPS_PROXY/ALL_PROXY → Windows 系统代理 → 直连 → 本地常见代理（10808 / 7890 / 1080 / 7897 / 10809 / 1087）。';
    const err = document.createElement('div');
    err.className = 'modal-error';
    err.id = 'upd-proxy-error';
    const sync = () => { inp.disabled = sel.value !== 'custom'; if (inp.disabled) err.textContent = ''; };
    sel.addEventListener('change', sync);
    form.append(sel, inp, hint, err);
    content.appendChild(form);
    openModal({
      title: '更新代理设置',
      width: 520,
      content: content,
      buttons: [
        { label: '取消', value: undefined, id: 'upd-proxy-cancel' },
        {
          label: '保存',
          kind: 'primary',
          id: 'upd-proxy-save',
          onClick: () => {
            let val = sel.value;
            if (val === 'custom') {
              const v = inp.value.trim();
              if (!/^(https?|socks5h?):\/\/[^\s]+$/i.test(v) || v.length > 200) {
                err.textContent = '请输入有效的代理地址（以 http://、https://、socks5:// 或 socks5h:// 开头）';
                return undefined;
              }
              val = v;
            }
            state.prefs.updateProxy = val;
            try { if (api.savePrefsNow) api.savePrefsNow({ updateProxy: val }); else savePrefs({ updateProxy: val }); } catch (e) { /* ignore */ }
            showToast('更新代理设置已保存');
            return true;
          },
        },
      ],
      onMount: () => { sync(); inp.addEventListener('input', () => { err.textContent = ''; }); },
    });
  }

  /* 启动后后台静默检查（延迟执行，不拖慢启动；测试/冒烟/隐藏自动化模式跳过，updateTest 可显式开启） */
  function scheduleBackgroundUpdateCheck() {
    const env = window.__potEnv || {};
    const ut = env.updateTest;
    if (ut) {
      if (!ut.allowStartupCheck) return;
    } else if (env.startupProbe || env.selftest || env.perf || env.persist || env.updateDisabled || (env.smokeMs && env.smokeMs > 0) || env.hideWindow) {
      return;
    }
    const delay = (ut && ut.startupDelayMs) ? Number(ut.startupDelayMs) : 2500;
    setTimeout(() => { checkForUpdates({ manual: false }); }, delay);
  }

  function updateStateInfo() {
    const u = state.update;
    const modalTitle = els.modalRoot ? els.modalRoot.querySelector('.modal-head h3') : null;
    const modalBody = els.modalRoot ? els.modalRoot.querySelector('.modal-body') : null;
    const toastEl = document.getElementById('update-toast');
    const helpBtn = els.menubar.querySelector('.menu[data-menu="help"] .menu-btn');
    return {
      status: u.status,
      checking: u.checking,
      checkedAt: u.checkedAt,
      current: u.current,
      latest: u.latest,
      error: u.error,
      route: u.route,
      release: u.release ? { tag: u.release.tag, version: u.release.version, name: u.release.name, body: u.release.body, publishedAt: u.release.publishedAt, htmlUrl: u.release.htmlUrl } : null,
      asset: u.asset,
      modalPhase: u.modalPhase || '',
      modalOpen: !!(els.modalRoot && !els.modalRoot.hidden),
      modalTitle: modalTitle ? modalTitle.textContent : '',
      modalText: modalBody ? modalBody.textContent : '',
      buttons: Array.prototype.map.call(els.modalRoot.querySelectorAll('.modal-foot .btn'), (b) => ({ id: b.id, text: b.textContent, disabled: b.disabled })),
      download: { jobId: u.download.jobId, state: u.download.state, bytes: u.download.bytes, total: u.download.total, error: u.download.error, file: u.download.file, route: u.download.route || '' },
      applyError: u.applyError || '',
      applyDir: u.applyDir || '',
      applying: !!u.applying,
      proxy: proxyPref(),
      toastVisible: !!(toastEl && !toastEl.hidden),
      toastText: toastEl ? toastEl.textContent : '',
      menuBadge: !!(helpBtn && helpBtn.classList.contains('has-update')),
    };
  }

  /* ================= 右键菜单（屏蔽 Edge 默认菜单，改为 PotPlayer 风格自定义菜单） ================= */
  let ctxMenuEl = null;
  let ctxTarget = null;

  function closeContextMenu() {
    if (ctxMenuEl) {
      try { vdbg('ctx close by ' + (new Error().stack || '').split('\n').slice(2, 4).join(' | ')); } catch (e) { /* ignore */ }
      try { ctxMenuEl.remove(); } catch (e) { /* ignore */ }
      ctxMenuEl = null;
    }
    ctxTarget = null;
  }

  function openContextMenu(x, y, items, target) {
    closeContextMenu();
    ctxTarget = target || null;
    const menu = document.createElement('div');
    menu.id = 'ctx-menu';
    menu.className = 'ctx-menu';
    items.forEach((it) => {
      if (it.sep) {
        const sp = document.createElement('div');
        sp.className = 'ctx-sep';
        menu.appendChild(sp);
        return;
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ctx-item';
      b.textContent = it.label;
      if (it.action) b.dataset.ctxAction = it.action;
      if (it.disabled) b.disabled = true;
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        const t = ctxTarget;
        const run = it.run;
        vdbg('ctx click ' + (it.action || it.label) + ' target=' + (t ? t.path : 'null'));
        closeContextMenu();
        if (run) { try { run(t); } catch (err) { /* ignore */ } }
      });
      menu.appendChild(b);
    });
    document.body.appendChild(menu);
    const r = menu.getBoundingClientRect();
    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;
    menu.style.left = Math.max(4, Math.min(vw - r.width - 6, x)) + 'px';
    menu.style.top = Math.max(4, Math.min(vh - r.height - 6, y)) + 'px';
    ctxMenuEl = menu;
  }

  function targetFromEvent(e) {
    const t = e.target;
    if (t && t.closest) {
      const cell = t.closest('.grid-cell');
      if (cell) {
        const i = Number(cell.dataset.index);
        const it = state.items[i];
        if (it) return { kind: 'media', path: it.path, name: it.name, index: i };
      }
      const row = t.closest('.pl-item');
      if (row) {
        const ri = Number(row.dataset.row);
        const r = state.treeFlat[ri];
        if (r && r.kind === 'folder') return { kind: 'folder', path: r.path, name: r.name, index: -1 };
        if (r && r.kind === 'image') {
          const idx = state.items.findIndex((x) => samePath(x.path, r.path));
          return { kind: 'media', path: r.path, name: r.name, index: idx };
        }
      }
    }
    const cur = currentItem();
    if (cur) return { kind: 'media', path: cur.path, name: cur.name, index: state.index };
    if (state.folder) return { kind: 'folder', path: state.folder, name: state.folderName, index: -1 };
    return null;
  }

  function copyMediaPath(p) {
    state.lastCopyPath = p || '';
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(p).then(() => showToast('已复制文件路径'), () => showToast('复制失败'));
        return;
      }
    } catch (e) { /* ignore */ }
    showToast('已复制文件路径');
  }

  function mediaMenuItems(target) {
    const isMedia = target.kind === 'media';
    const items = [
      { label: '属性信息', action: 'props', run: (t) => openPropertiesDialog(t) },
      { label: isMedia ? '打开目标文件夹' : '打开所在文件夹', action: 'reveal', run: (t) => { state.lastRevealPath = t.path; try { api.reveal(t.path); } catch (e) { /* ignore */ } } },
      { sep: true },
      { label: '复制文件路径', action: 'copy', run: (t) => copyMediaPath(t.path) },
    ];
    if (isMedia) {
      items.push({ label: '重命名…', action: 'rename', run: (t) => { if (t.index >= 0 && t.index !== state.index) loadImage(t.index); cmdRename(); } });
      items.push({ label: '移到回收站', action: 'delete', run: (t) => { if (t.index >= 0 && t.index !== state.index) loadImage(t.index); cmdDelete(); } });
    }
    return items;
  }

  function emptyAreaMenuItems() {
    return [
      { label: '打开图片/视频/音频…', run: () => runCommand('openFile') },
      { label: '打开文件夹…', run: () => runCommand('openFolder') },
      { sep: true },
      { label: '检查更新…', run: () => runCommand('checkUpdate') },
      { label: '快捷键说明', run: () => showShortcuts() },
    ];
  }

  function onContextMenuGlobal(e) {
    const t = e.target;
    const tag = t && t.tagName ? String(t.tagName).toUpperCase() : '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return; /* 输入框保留系统编辑菜单 */
    e.preventDefault(); /* 屏蔽 WebView2/Edge 默认右键菜单（复制图像链接 / 共享 / 更多 等） */
    const target = targetFromEvent(e);
    if (!target) { openContextMenu(e.clientX, e.clientY, emptyAreaMenuItems(), null); return; }
    openContextMenu(e.clientX, e.clientY, mediaMenuItems(target), target);
  }

  async function openPropertiesDialog(target) {
    if (!target || !target.path) { return; }
    vdbg('props open ' + target.path);
    let info = null;
    try { info = await api.fileInfo(target.path); } catch (e) { info = { ok: false, error: String((e && e.message) || e) }; }
    vdbg('props info ok=' + (info && info.ok) + ' kind=' + (info && info.kind) + ' err=' + (info && info.error));
    const dl = document.createElement('dl');
    dl.className = 'about-grid props-grid';
    const addRow = (k, v) => {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = (v == null || v === '') ? '—' : String(v);
      dd.dataset.propKey = k;
      dl.append(dt, dd);
      return dd;
    };
    if (!info || !info.ok) {
      addRow('名称', target.name);
      addRow('完整路径', target.path);
      addRow('状态', (info && info.error) || '无法读取该文件');
      openModal({ title: '属性信息', width: 560, content: dl, buttons: [{ label: '关闭', kind: 'primary', value: true, id: 'props-close' }] });
      return;
    }
    const kindLabel = ({ image: '图片', video: '视频', audio: '音频', folder: '文件夹', other: '文件' })[info.kind] || '文件';
    addRow('名称', info.name);
    addRow('类型', kindLabel + (info.ext ? '（.' + info.ext + '）' : ''));
    addRow('所在文件夹', String(info.path || '').replace(/[\\/][^\\/]*$/, ''));
    addRow('完整路径', info.path);
    addRow('大小', core.formatBytes(info.size || 0) + '（' + (info.size || 0) + ' 字节）');
    addRow('修改时间', formatDateTime(new Date(info.mtimeMs || 0).toISOString()));
    if (info.readonly) addRow('属性', '只读');
    if (info.kind === 'image') {
      addRow('像素尺寸', info.width ? (info.width + ' × ' + info.height) : '未知');
    }
    if (info.kind === 'audio') {
      const dd = addRow('音频信息', '读取中…');
      api.audioMeta(target.path).then((m) => {
        if (!m || !m.ok) { dd.textContent = (m && m.error) || '未读取到元数据'; return; }
        const parts = [];
        if (m.format) parts.push(String(m.format).toUpperCase());
        if (m.durationMs) parts.push(core.formatTime(m.durationMs / 1000));
        if (m.bitrateKbps) parts.push(m.bitrateKbps + ' kbps');
        if (m.sampleRate) parts.push((m.sampleRate % 1000 ? (m.sampleRate / 1000).toFixed(1) : String(m.sampleRate / 1000)) + ' kHz');
        if (m.channels) parts.push(m.channels === 1 ? '单声道' : (m.channels === 2 ? '立体声' : m.channels + ' 声道'));
        if (m.title) parts.push('标题：' + m.title);
        if (m.artist) parts.push('歌手：' + m.artist);
        if (m.album) parts.push('专辑：' + m.album);
        if (m.cover) parts.push('含内嵌封面');
        dd.textContent = parts.join(' · ') || '—';
      }).catch(() => { dd.textContent = '未读取到元数据'; });
    }
    if (info.kind === 'video') {
      const dd = addRow('视频信息', '读取中…');
      const cur = currentItem();
      const cached = (cur && samePath(cur.path, target.path) && state.video.probe && state.video.probe.ok) ? state.video.probe : null;
      const fill = (pr) => {
        if (!pr || !pr.ok) { dd.textContent = (pr && pr.error) ? ('未探测到：' + pr.error) : '未探测到（可能需要内置解码器）'; return; }
        const parts = [];
        if (pr.format) parts.push(String(pr.format).toUpperCase());
        if (pr.width) parts.push(pr.width + ' × ' + pr.height);
        if (pr.durationMs) parts.push(core.formatTime(pr.durationMs / 1000));
        if (pr.videoCodec) parts.push('视频 ' + pr.videoCodec.toUpperCase());
        if (pr.fps) parts.push(pr.fps + ' fps');
        if (pr.audioCodec) parts.push('音频 ' + pr.audioCodec.toUpperCase());
        if (pr.sampleRate) parts.push((pr.sampleRate % 1000 ? (pr.sampleRate / 1000).toFixed(1) : String(pr.sampleRate / 1000)) + ' kHz');
        if (pr.channels) parts.push(pr.channels === 1 ? '单声道' : (pr.channels === 2 ? '立体声' : pr.channels + ' 声道'));
        if (pr.bitrateKbps) parts.push(pr.bitrateKbps + ' kbps');
        if (pr.startSeconds) parts.push('起始 PTS ' + pr.startSeconds.toFixed(2) + 's');
        if (pr.subs && pr.subs.length) parts.push('字幕轨 ' + pr.subs.length);
        dd.textContent = parts.join(' · ') || '—';
        const modeTxt = pr.mode === 'direct' ? '直连播放' : (pr.mode === 'remux' ? '转封装（不重编码）' : (pr.mode === 'audio' ? '音频转码' : (pr.mode === 'transcode' ? '转码（H.264/AAC）' : '—')));
        addRow('播放方式', modeTxt);
      };
      if (cached) fill(cached);
      else api.videoProbe(target.path).then(fill).catch(() => { dd.textContent = '未探测到（可能需要内置解码器）'; });
    }
    if (info.kind === 'folder') {
      let n = 0;
      try {
        const node = state.tree.nodes.get(pathKey(target.path));
        if (node && node.images) n = node.images.length;
      } catch (e) { /* ignore */ }
      addRow('已加载媒体项', n ? String(n) + ' 项' : '未加载');
    }
    openModal({
      title: '属性信息 · ' + (info.name || target.name || ''),
      width: 600,
      content: dl,
      buttons: [
        { label: '打开目标文件夹', id: 'props-reveal', onClick: () => { state.lastRevealPath = target.path; try { api.reveal(target.path); } catch (e) { /* ignore */ } return undefined; } },
        { label: '关闭', kind: 'primary', value: true, id: 'props-close' },
      ],
    });
  }

  /* ================= 交互事件 ================= */
  function bindClick(el, fn) {
    if (!el) return;
    el.addEventListener('click', (e) => {
      fn(e);
      try { el.blur(); } catch (err) { /* ignore */ }
    });
  }

  function bindEvents() {
    bindClick(els.btnPrev, () => runCommand('prev'));
    bindClick(els.btnNext, () => runCommand('next'));
    bindClick(els.btnSlideshow, () => runCommand('toggleSlideshow'));
    bindClick(els.btnZoomIn, () => runCommand('zoomIn'));
    bindClick(els.btnZoomOut, () => runCommand('zoomOut'));
    bindClick(els.zoomLabel, () => runCommand('fit'));
    bindClick(els.btnFit, () => runCommand('fit'));
    bindClick(els.btnActual, () => runCommand('actual'));
    bindClick(els.btnRotateLeft, () => runCommand('rotateLeft'));
    bindClick(els.btnRotateRight, () => runCommand('rotateRight'));
    bindClick(els.btnGrid, () => runCommand('toggleGrid'));
    bindClick(els.btnRename, () => runCommand('rename'));
    bindClick(els.btnDelete, () => runCommand('delete'));
    bindClick(els.btnFullscreen, () => runCommand('toggleFullscreen'));
    bindClick(els.btnSidebarClose, () => runCommand('toggleSidebar'));
    if (els.btnVMute) bindClick(els.btnVMute, () => toggleMute());
    if (els.videoVolume) els.videoVolume.addEventListener('input', () => setVideoVolume(Number(els.videoVolume.value)));
    if (els.videoSpeed) els.videoSpeed.addEventListener('change', () => { setVideoSpeed(Number(els.videoSpeed.value)); try { els.videoSpeed.blur(); } catch (e) { /* ignore */ } });
    if (els.btnVSub) bindClick(els.btnVSub, () => { if (state.sub.cues.length) toggleSubtitle(); else openSubtitleMenu(); });
    /* 视频元素事件（隐藏窗口下同样会触发；play/pause/seek 全部走这里更新状态） */
    videoEl.addEventListener('loadedmetadata', onVideoLoadedMetadata);
    videoEl.addEventListener('loadeddata', onVideoLoadedData);
    videoEl.addEventListener('timeupdate', onVideoTimeUpdate);
    videoEl.addEventListener('progress', onVideoProgress);
    videoEl.addEventListener('play', onVideoPlayPause);
    videoEl.addEventListener('pause', onVideoPlayPause);
    videoEl.addEventListener('ended', onVideoEnded);
    videoEl.addEventListener('error', onVideoError);
    videoEl.addEventListener('playing', onVideoPlayPause);
    ['loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough', 'stalled', 'suspend', 'waiting', 'emptied', 'abort', 'error'].forEach((evName) => {
      videoEl.addEventListener(evName, () => {
        if (!state.video.active) return;
        vdbg('ev ' + evName + ' mode=' + state.video.mode + ' rs=' + videoEl.readyState + ' w=' + videoEl.videoWidth + ' h=' + videoEl.videoHeight + ' t=' + (videoEl.currentTime || 0).toFixed(2) + ' err=' + (videoEl.error ? videoEl.error.code : 0) + ' fb=' + (state.video.fallbackTried ? 1 : 0));
      });
    });
    els.video.addEventListener('click', (e) => { e.stopPropagation(); if (state.video.active) toggleSlideshow(); });
    if (els.audioLayer) els.audioLayer.addEventListener('click', (e) => { e.stopPropagation(); if (state.video.active) toggleSlideshow(); });
    bindClick(els.emptyOpenFile, () => runCommand('openFile'));
    bindClick(els.emptyOpenFolder, () => runCommand('openFolder'));
    bindClick(document.getElementById('btn-win-min'), () => { if (api.minimize) api.minimize(); });
    bindClick(document.getElementById('btn-win-max'), () => { if (api.toggleMaximize) api.toggleMaximize(); });
    bindClick(document.getElementById('btn-win-close'), () => { if (api.quit) api.quit(); });
    window.addEventListener('beforeunload', () => { try { api.saveWindowState && api.saveWindowState(); api.flushPrefs && api.flushPrefs(); } catch (e) { /* ignore */ } });

    /* 播放列表目录树点击（事件委托：虚拟滚动行与吸顶行共用，吸顶行带 data-row=原 flat 索引） */
    els.playlistWrap.addEventListener('click', (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      const li = t.closest('.pl-item');
      if (!li) return;
      const rowIdx = Number(li.dataset.row);
      const row = state.treeFlat[rowIdx];
      if (!row) return;
      if (row.kind === 'folder') {
        if (t.closest('.pl-arrow')) { e.stopPropagation(); onTreeArrowClick(row); return; }
        onTreeFolderClick(row);
      } else if (row.kind === 'image') {
        onTreeImageClick(row);
      }
    });
    els.playlistWrap.addEventListener('scroll', onPlaylistScroll);
    els.gridList.addEventListener('scroll', onGridScroll);

    /* 侧栏标签：默认专辑（临时列表）/ 目录树 */
    if (els.tabAlbum) els.tabAlbum.addEventListener('click', () => setSideTab('album'));
    if (els.tabTree) els.tabTree.addEventListener('click', () => setSideTab('tree'));
    if (els.albumWrap) els.albumWrap.addEventListener('scroll', onAlbumScroll);
    if (els.albumList) els.albumList.addEventListener('click', async (e) => {
      const t = e.target;
      if (!t || !t.closest) return;
      const li = t.closest('.pl-item');
      if (!li) return;
      const idx = Number(li.dataset.row);
      const item = albumView[idx];
      if (item) await openAlbumItem(item);
    });

    /* 底部工具条：添加 / 删除 / 排序 / 搜索（按当前标签分派到目录树或默认专辑） */
    bindClick(els.btnTreeAdd, () => { if (state.sideTab === 'album') cmdAlbumAdd(); else cmdTreeAdd(); });
    bindClick(els.btnTreeRemove, () => { if (state.sideTab === 'album') cmdAlbumRemove(); else cmdTreeRemove(); });
    bindClick(els.btnTreeSort, () => { if (state.sideTab === 'album') cmdAlbumSort(); else cmdTreeSort(); });
    els.treeSearch.addEventListener('input', scheduleSideSearchInput);
    els.treeSearch.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (els.treeSearch.value || sideSearchTimer) { els.treeSearch.value = ''; flushSideSearchInput(); }
        else { try { els.treeSearch.blur(); } catch (err) { /* ignore */ } }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (sideSearchTimer) flushSideSearchInput();
        if (state.sideTab === 'album') {
          if (albumView.length) openAlbumItem(albumView[0]);
        } else {
          for (let j = 0; j < state.treeFlat.length; j++) {
            const r = state.treeFlat[j];
            if (r.kind === 'image') { onTreeImageClick(r); break; }
          }
        }
      }
    });

    /* 全局异常兜底：记录计数并交给 console.error（selftest 可捕获），不让单个异步异常静默 */
    window.addEventListener('error', (ev) => {
      perfStats.errors = (perfStats.errors || 0) + 1;
      try { console.error('[window error] ' + ((ev && ev.message) || String(ev))); } catch (e) { /* ignore */ }
    });
    window.addEventListener('unhandledrejection', (ev) => {
      perfStats.errors = (perfStats.errors || 0) + 1;
      const r = ev && ev.reason;
      try { console.error('[unhandledrejection] ' + ((r && (r.stack || r.message)) || String(r))); } catch (e) { /* ignore */ }
    });

    els.intervalSelect.addEventListener('change', () => {
      setSlideshowInterval(Number(els.intervalSelect.value));
      try { els.intervalSelect.blur(); } catch (e) { /* ignore */ }
    });

    /* 进度条：点击 / 拖动跳转 */
    els.progressWrap.addEventListener('pointerdown', (e) => {
      if (!state.items.length) return;
      if (e.button !== undefined && e.button !== 0) return;
      seeking = true;
      try { els.progressWrap.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      seekFromEvent(e);
    });
    els.progressWrap.addEventListener('pointermove', (e) => {
      if (seeking) seekFromEvent(e);
    });
    const endSeek = (e) => {
      if (!seeking) return;
      seeking = false;
      try { els.progressWrap.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    };
    els.progressWrap.addEventListener('pointerup', endSeek);
    els.progressWrap.addEventListener('pointercancel', endSeek);

    /* 图片加载 */
    els.image.addEventListener('load', onImageLoad);
    els.image.addEventListener('error', onImageError);

    /* 滚轮：缩放 / 翻页 */
    els.stage.addEventListener('wheel', onWheel, { passive: false });

    /* 拖拽平移 + 双击全屏 */
    els.stage.addEventListener('pointerdown', onStagePointerDown);
    els.stage.addEventListener('pointermove', onStagePointerMove);
    els.stage.addEventListener('pointerup', onStagePointerUp);
    els.stage.addEventListener('pointercancel', onStagePointerUp);
    els.stage.addEventListener('dblclick', (e) => {
      if (state.view !== 'single') return;
      if (e.target && e.target.closest && e.target.closest('.grid-cell')) return;
      runCommand('toggleFullscreen');
    });

    /* 文件拖放：Tauri 原生事件给出绝对路径；无 Tauri 时回退 HTML5 */
    const usesTauriDrop = api.onFileDrop ? api.onFileDrop(function (paths, kind) {
      if (kind === 'enter') { dragDepth = 1; els.dropOverlay.hidden = false; }
      else if (kind === 'leave') { dragDepth = 0; els.dropOverlay.hidden = true; }
      else if (kind === 'drop') {
        dragDepth = 0;
        els.dropOverlay.hidden = true;
        if (paths && paths.length) openPaths(paths);
      }
    }) : false;
    if (!usesTauriDrop) {
      window.addEventListener('dragenter', onDragEnter);
      window.addEventListener('dragover', onDragOver);
      window.addEventListener('dragleave', onDragLeave);
      window.addEventListener('drop', onDrop);
    }

    /* 键盘 */
    document.addEventListener('keydown', onKeyDown);

    /* 右键：屏蔽 Edge/WebView2 默认菜单，使用自定义 PotPlayer 风格菜单 */
    document.addEventListener('contextmenu', onContextMenuGlobal, true);
    document.addEventListener('click', () => { if (ctxMenuEl) closeContextMenu(); });
    window.addEventListener('blur', () => { if (ctxMenuEl) closeContextMenu(); if (openMenuKey) closeMenus(); });
    const scrollInMenu = (e) => {
      const t = e && e.target;
      return !!(menuDropdownEl && t && t.nodeType === 1 && (t === menuDropdownEl || menuDropdownEl.contains(t)));
    };
    window.addEventListener('scroll', (e) => {
      if (ctxMenuEl) closeContextMenu();
      if (openMenuKey && !scrollInMenu(e)) closeMenus();
    }, true);
    window.addEventListener('wheel', (e) => {
      if (openMenuKey && !scrollInMenu(e)) closeMenus();
    }, { capture: true, passive: true });

    /* 点击空白关闭菜单 */
    document.addEventListener('click', () => { if (openMenuKey) closeMenus(); });

    /* 尺寸变化：关闭菜单（避免定位失效）并重新布局 */
    window.addEventListener('resize', () => { if (openMenuKey) closeMenus(); relayout(); });
    if (typeof ResizeObserver !== 'undefined') {
      let roTimer = 0;
      const ro = new ResizeObserver(() => {
        if (roTimer) return;
        roTimer = setTimeout(() => { roTimer = 0; relayout(); }, 0);
      });
      ro.observe(els.stage);
    }
  }

  let wheelAccum = 0;
  let lastPageAt = 0;
  let lastPageDir = 0;

  function onWheel(e) {
    if (state.view === 'grid') return;
    if (!state.items.length) return;
    if (state.video.active) {
      e.preventDefault();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 32;
      else if (e.deltaMode === 2) dy *= 300;
      if (!dy) return;
      wheelAccum += dy;
      const now = performance.now();
      if (Math.abs(wheelAccum) >= 40 && now - lastPageAt > 60) {
        /* 音量滚轮步长：每次 2%（向上滚 +2%，向下滚 -2%；0–100 限制；静音时向上滚从 0 起恢复音量并取消静音） */
        const step = wheelAccum < 0 ? 2 : -2;
        setVideoVolume((videoEl.muted ? 0 : Math.round(videoEl.volume * 100)) + step);
        showToast('音量 ' + Math.round(videoEl.volume * 100) + '%' + (videoEl.muted ? '（静音）' : ''));
        wheelAccum = 0;
        lastPageAt = now;
      }
      return;
    }
    const wantPage = (state.wheelMode === 'page') !== !!e.shiftKey;
    if (wantPage) {
      e.preventDefault();
      let dy = e.deltaY;
      if (e.deltaMode === 1) dy *= 32;
      else if (e.deltaMode === 2) dy *= 300;
      if (!dy) return;
      wheelAccum += dy;
      const now = performance.now();
      const dir = wheelAccum > 0 ? 1 : -1;
      if (Math.abs(wheelAccum) >= 40 && (now - lastPageAt > 140 || dir !== lastPageDir)) {
        navStep(dir);
        wheelAccum = 0;
        lastPageAt = now;
        lastPageDir = dir;
      }
      return;
    }
    e.preventDefault();
    if (state.imageState !== 'ready') return;
    let dy = e.deltaY;
    if (e.deltaMode === 1) dy *= 32;
    else if (e.deltaMode === 2) dy *= 300;
    if (!dy) return;
    const rect = els.stage.getBoundingClientRect();
    const cx = e.clientX - rect.left - rect.width / 2;
    const cy = e.clientY - rect.top - rect.height / 2;
    const factor = Math.exp(-dy * 0.0015);
    const eff = effSize();
    const next = core.zoomAt(
      { scale: state.scale, panX: state.panX, panY: state.panY },
      state.scale * factor, cx, cy, eff.width, eff.height, rect.width, rect.height
    );
    if (Math.abs(next.scale - state.scale) < 1e-9) return;
    state.zoomMode = 'manual';
    state.scale = next.scale;
    state.panX = next.panX;
    state.panY = next.panY;
    renderTransform();
    updateZoomLabel();
  }

  function onStagePointerDown(e) {
    if (state.view !== 'single' || state.imageState !== 'ready') return;
    if (e.button !== 0) return;
    state.drag = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      panX: state.panX,
      panY: state.panY,
      moved: false,
    };
    try { els.stage.setPointerCapture(e.pointerId); } catch (err) { /* synthetic events */ }
  }

  function onStagePointerMove(e) {
    const d = state.drag;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.hypot(dx, dy) > 3) {
      d.moved = true;
      els.stage.classList.add('dragging');
    }
    if (!d.moved) return;
    const vw = els.stage.clientWidth;
    const vh = els.stage.clientHeight;
    const eff = effSize();
    const p = core.clampPan(d.panX + dx, d.panY + dy, eff.width, eff.height, state.scale, vw, vh);
    state.panX = p.x;
    state.panY = p.y;
    renderTransform();
  }

  function onStagePointerUp(e) {
    const d = state.drag;
    if (!d || d.id !== e.pointerId) return;
    state.drag = null;
    els.stage.classList.remove('dragging');
    try { els.stage.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
  }

  function hasFiles(e) {
    const dt = e.dataTransfer;
    if (!dt) return false;
    const types = dt.types ? Array.prototype.slice.call(dt.types) : [];
    return types.indexOf('Files') !== -1;
  }

  let dragDepth = 0;

  function onDragEnter(e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    els.dropOverlay.hidden = false;
  }

  function onDragOver(e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    try { e.dataTransfer.dropEffect = 'copy'; } catch (err) { /* ignore */ }
  }

  function onDragLeave(e) {
    if (!hasFiles(e)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) els.dropOverlay.hidden = true;
  }

  async function onDrop(e) {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    els.dropOverlay.hidden = true;
    const files = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []);
    const paths = files.map((f) => api.getPathForFile(f)).filter(Boolean);
    if (paths.length) await openPaths(paths);
  }

  function onKeyDown(e) {
    if (!els.modalRoot.hidden) return;
    if (e.key === 'Escape') {
      if (ctxMenuEl) { closeContextMenu(); return; }
      if (openMenuKey) { closeMenus(); return; }
      if (state.view === 'grid') { setView('single'); return; }
      if (state.fullscreen) { api.setFullScreen(false); return; }
      return;
    }
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;

    const ctrl = e.ctrlKey || e.metaKey;
    if (ctrl) {
      const k = String(e.key || '').toLowerCase();
      if (k === 'o') { e.preventDefault(); runCommand(e.shiftKey ? 'openFolder' : 'openFile'); return; }
      if (k === 'b') { e.preventDefault(); runCommand('toggleSidebar'); return; }
      if (k === 't') { e.preventDefault(); runCommand('toggleAlwaysOnTop'); return; }
      if (k === 'e') { e.preventDefault(); runCommand('reveal'); return; }
      if (k === 'f') {
        e.preventDefault();
        if (!state.sidebarVisible) toggleSidebar();
        try { els.treeSearch.focus(); els.treeSearch.select(); } catch (err) { /* ignore */ }
        return;
      }
      return;
    }
    if (e.altKey) return;

    const key = e.key;

    if (state.view === 'single' && state.video.active) {
      if (key === ' ' || key === 'k' || key === 'K') { e.preventDefault(); toggleSlideshow(); return; }
      if (key === 'ArrowLeft') { e.preventDefault(); videoSeekBy(e.shiftKey ? -30 : -5); return; }
      if (key === 'ArrowRight') { e.preventDefault(); videoSeekBy(e.shiftKey ? 30 : 5); return; }
      if (key === 'Home') { e.preventDefault(); videoSeek(0); return; }
      if (key === 'End') { e.preventDefault(); videoSeek((state.video.duration || 0) - 0.1); return; }
      if (key === 'ArrowUp' || key === 'PageUp') { e.preventDefault(); navStep(-1); return; }
      if (key === 'ArrowDown' || key === 'PageDown') { e.preventDefault(); navStep(1); return; }
      if (key === 'm' || key === 'M') { e.preventDefault(); toggleMute(); return; }
      if (key === '[') { e.preventDefault(); stepSpeed(-1); return; }
      if (key === ']') { e.preventDefault(); stepSpeed(1); return; }
      if (key === 'v' || key === 'V') { e.preventDefault(); toggleSubtitle(); return; }
      if (key === 'g' || key === 'G') { e.preventDefault(); setView('grid'); return; }
      if (key === 'f' || key === 'F11') { e.preventDefault(); runCommand('toggleFullscreen'); return; }
      if (key === 'F1' || key === 'h' || key === 'H') { e.preventDefault(); showShortcuts(); return; }
      if (key === 'F2') { e.preventDefault(); cmdRename(); return; }
      if (key === 'Delete') { e.preventDefault(); cmdDelete(); return; }
      if (key === 'Escape') return;
      return;
    }
    if (state.view === 'single' && !state.video.active) {
      if (key === 'ArrowUp') { e.preventDefault(); navStep(-1); return; }
      if (key === 'ArrowDown') { e.preventDefault(); navStep(1); return; }
    }

    if (state.view === 'grid') {
      const cols = gridLayoutState.cols || 1;
      if (key === 'ArrowRight') { e.preventDefault(); moveGridSelection(1); return; }
      if (key === 'ArrowLeft') { e.preventDefault(); moveGridSelection(-1); return; }
      if (key === 'ArrowDown') { e.preventDefault(); moveGridSelection(cols); return; }
      if (key === 'ArrowUp') { e.preventDefault(); moveGridSelection(-cols); return; }
      if (key === 'Enter') {
        e.preventDefault();
        if (state.gridSelected >= 0) openIndex(state.gridSelected);
        return;
      }
      if (key === 'Home') { e.preventDefault(); state.gridSelected = 0; updateGridHighlight(true); return; }
      if (key === 'End') { e.preventDefault(); state.gridSelected = Math.max(0, state.items.length - 1); updateGridHighlight(true); return; }
      if (key === 'g' || key === 'G') { e.preventDefault(); setView('single'); return; }
      if (key === ' ') { e.preventDefault(); els.gridList.scrollBy({ top: els.gridList.clientHeight * 0.85 }); return; }
      if (key === 'PageDown') { e.preventDefault(); els.gridList.scrollBy({ top: els.gridList.clientHeight * 0.85 }); return; }
      if (key === 'PageUp') { e.preventDefault(); els.gridList.scrollBy({ top: -els.gridList.clientHeight * 0.85 }); return; }
      if (key === 'F2') { e.preventDefault(); cmdRename(); return; }
      if (key === 'Delete') {
        e.preventDefault();
        const target = state.gridSelected >= 0 ? state.gridSelected : state.index;
        if (target >= 0 && target !== state.index) loadImage(target);
        cmdDelete();
        return;
      }
      if (key === 'F11' || key === 'f' || key === 'F') { e.preventDefault(); runCommand('toggleFullscreen'); return; }
      if (key === 'F1' || key === 'h' || key === 'H') { e.preventDefault(); showShortcuts(); return; }
      return;
    }

    switch (key) {
      case 'ArrowLeft':
      case 'PageUp':
        e.preventDefault(); navStep(-1); break;
      case 'ArrowRight':
      case 'PageDown':
        e.preventDefault(); navStep(1); break;
      case 'Home':
        e.preventDefault(); navTo(0); break;
      case 'End':
        e.preventDefault(); navTo(state.items.length - 1); break;
      case ' ':
        e.preventDefault(); toggleSlideshow(); break;
      case '+':
      case '=':
        e.preventDefault(); zoomBy(1.25); break;
      case '-':
      case '_':
        e.preventDefault(); zoomBy(0.8); break;
      case '0':
        e.preventDefault(); runCommand('fit'); break;
      case '1':
        e.preventDefault(); runCommand('actual'); break;
      case 'r':
        e.preventDefault(); rotateBy(90); break;
      case 'R':
        e.preventDefault(); rotateBy(-90); break;
      case 'g':
      case 'G':
        e.preventDefault(); setView('grid'); break;
      case 'f':
      case 'F11':
        e.preventDefault(); runCommand('toggleFullscreen'); break;
      case 'F1':
      case 'h':
      case 'H':
        e.preventDefault(); showShortcuts(); break;
      case 'F2':
        e.preventDefault(); cmdRename(); break;
      case 'Delete':
        e.preventDefault(); cmdDelete(); break;
      default:
        break;
    }
  }

  /* ================= 启动 ================= */
  function sanitizeClientPrefs(raw) {
    const out = {};
    if (!raw || typeof raw !== 'object') return out;
    if (typeof raw.lastFolder === 'string' || raw.lastFolder === null) out.lastFolder = raw.lastFolder;
    if (typeof raw.lastFile === 'string' || raw.lastFile === null) out.lastFile = raw.lastFile;
    if (core.isValidSlideshowInterval(raw.slideshowIntervalMs)) out.slideshowIntervalMs = raw.slideshowIntervalMs;
    if (typeof raw.sidebarVisible === 'boolean') out.sidebarVisible = raw.sidebarVisible;
    if (raw.wheelMode === 'zoom' || raw.wheelMode === 'page') out.wheelMode = raw.wheelMode;
    if (typeof raw.sortMode === 'string') out.sortMode = core.normalizeSortMode(raw.sortMode);
    if (Array.isArray(raw.treeRoots)) out.treeRoots = raw.treeRoots.filter((x) => typeof x === 'string' && x).slice(0, 50);
    if (Array.isArray(raw.hiddenFolders)) out.hiddenFolders = raw.hiddenFolders.filter((x) => typeof x === 'string' && x).slice(0, 500);
    if (typeof raw.videoVolume === 'number' && isFinite(raw.videoVolume)) out.videoVolume = core.clamp(Math.round(raw.videoVolume), 0, 100);
    if (typeof raw.videoMuted === 'boolean') out.videoMuted = raw.videoMuted;
    if (typeof raw.videoSpeed === 'number' && core.VIDEO_SPEEDS.indexOf(raw.videoSpeed) !== -1) out.videoSpeed = raw.videoSpeed;
    if (typeof raw.subtitleEnabled === 'boolean') out.subtitleEnabled = raw.subtitleEnabled;
    if (typeof raw.subtitleSize === 'number' && isFinite(raw.subtitleSize)) out.subtitleSize = core.clamp(Math.round(raw.subtitleSize), 12, 72);
    if (typeof raw.subtitleDelayMs === 'number' && isFinite(raw.subtitleDelayMs)) out.subtitleDelayMs = core.clamp(Math.round(raw.subtitleDelayMs), -10000, 10000);
    if (typeof raw.updateProxy === 'string') {
      const t = raw.updateProxy.trim();
      if (t === 'auto' || t === 'direct' || /^(https?|socks5h?):\/\/[^\s]{1,190}$/i.test(t)) out.updateProxy = t;
    }
    if (raw.videoPositions && typeof raw.videoPositions === 'object' && !Array.isArray(raw.videoPositions)) {
      const vp = {};
      let n = 0;
      for (const k of Object.keys(raw.videoPositions)) {
        const v = raw.videoPositions[k];
        if (typeof v === 'number' && isFinite(v) && v > 0 && n < 200) { vp[k] = Math.round(v * 10) / 10; n++; }
      }
      out.videoPositions = vp;
    }
    return out;
  }

  async function boot() {
    /* IPC 与 DOM 初始化并行，减少启动串行等待 */
    const initPromise = api.init();
    initIcons();
    buildMenus();
    bindEvents();
    renderTree();
    setSideTab('album');
    updateSortButton();
    updateChrome();
    applyViewVisibility();
    updateFullscreenUI();
    showEmpty();

    let info = { prefs: {}, initialPaths: [], version: '', electron: '', chrome: '', node: '', platform: '' };
    try { info = await initPromise; } catch (e) { console.error('init failed', e); }
    appInfo = info;
    treeDataMaxNodes = Math.max(5, Math.min(100000, Math.floor(Number(info && info.treeDataMaxNodes) || 400)));

    const prefs = Object.assign(
      {
        lastFolder: null, lastFile: null, slideshowIntervalMs: 3000, sidebarVisible: true, wheelMode: 'zoom', sortMode: 'name-asc', treeRoots: [], hiddenFolders: [],
        videoVolume: 100, videoMuted: false, videoSpeed: 1, subtitleEnabled: true, subtitleSize: 28, subtitleDelayMs: 0, videoPositions: {}, updateProxy: 'auto',
      },
      sanitizeClientPrefs(info.prefs)
    );
    state.prefs = prefs;
    state.sidebarVisible = prefs.sidebarVisible !== false;
    document.body.classList.toggle('no-sidebar', !state.sidebarVisible);
    state.slideshow.intervalMs = prefs.slideshowIntervalMs;
    els.intervalSelect.value = String(prefs.slideshowIntervalMs);
    state.wheelMode = prefs.wheelMode;
    state.sortMode = core.normalizeSortMode(prefs.sortMode);
    prefs.sortMode = state.sortMode;
    state.alwaysOnTop = !!info.alwaysOnTop;
    applyVideoPrefs();

    /* 恢复历史播放列表根：先建立节点（不等待逐个加载）；当前打开的目录随 openFolder 一次读盘即填充，其余根在首屏就绪后后台加载 */
    state.tree.hiddenFolders = new Set((prefs.hiddenFolders || []).map((p) => pathKey(p)));
    const savedRoots = Array.isArray(prefs.treeRoots) ? prefs.treeRoots.slice(0, 50) : [];
    for (const rp of savedRoots) {
      if (!rp || typeof rp !== 'string') continue;
      const key = pathKey(rp);
      if (state.tree.roots.indexOf(key) >= 0) continue;
      let node = state.tree.nodes.get(key);
      if (!node) {
        node = createTreeNode(rp, baseName(rp), true, null, 0);
        state.tree.nodes.set(key, node);
      }
      node.isRoot = true;
      node.parentKey = null;
      state.tree.roots.push(key);
    }
    sortTreeRoots();
    renderTree();
    updateSortButton();

    api.onOpenPaths((paths) => { openPaths(paths); });
    api.onFullScreenChanged((flag) => {
      state.fullscreen = !!flag;
      document.body.classList.toggle('fullscreen', !!flag);
      updateFullscreenUI();
      relayout();
    });

    /* v2.12.0 启动目标：仅命令行/文件关联等 initialPaths 自动打开并播放；正常启动不恢复上次文件夹/历史根，停在空状态 */
    if (info.initialPaths && info.initialPaths.length) {
      try { await openPaths(info.initialPaths); } catch (e) { /* 打开失败保持空状态 */ }
    } else {
      state.folder = null;
      state.folderName = '';
      state.items = [];
      state.index = -1;
      showEmpty();
      updateChrome();
    }
    /* 已保存的 treeRoots 仅作为根节点展示（collapsed/unloaded），不自动展开/加载根下内容，不设为当前目录 */
    relayout();
    window.__potReady = true;
    try { api.signalReady(); } catch (e) { /* 非基准模式无监听，忽略 */ }
    scheduleBackgroundUpdateCheck();
  }

  /* ================= 测试钩子（自测 / 性能基准脚本使用） ================= */
  function getStats() {
    return {
      fullLoads: perfStats.fullLoads,
      fullFromCache: perfStats.fullFromCache,
      blobFetches: perfStats.blobFetches,
      blobFetchBytes: perfStats.blobFetchBytes,
      blobCacheHits: perfStats.blobCacheHits,
      blobCacheMisses: perfStats.blobCacheMisses,
      blobEvictions: perfStats.blobEvictions,
      blobCacheEntries: blobCache.size,
      blobCacheBytes: blobCacheBytes,
      blobCacheLimitBytes: LIMITS.blobMaxBytes,
      blobCacheLimitEntries: LIMITS.blobMaxEntries,
      previewShown: perfStats.previewShown,
      previewFromThumb: perfStats.previewFromThumb,
      previewFromBlob: perfStats.previewFromBlob,
      previewCancelled: perfStats.previewCancelled,
      previewFailed: perfStats.previewFailed,
      thumbsRequested: perfStats.thumbsRequested,
      thumbsDecoded: perfStats.thumbsDecoded,
      thumbsFailed: perfStats.thumbsFailed,
      thumbsCanceled: perfStats.thumbsCanceled,
      thumbsCacheHits: perfStats.thumbsCacheHits,
      thumbEvictions: perfStats.thumbEvictions,
      thumbCacheEntries: thumbCache.size,
      thumbCacheBytes: thumbCacheBytes,
      thumbCacheLimitBytes: LIMITS.thumbMaxBytes,
      thumbCacheLimitEntries: LIMITS.thumbMaxEntries,
      thumbQueueLength: thumbQueue.length,
      thumbActive: thumbActiveJobs.size,
      prefetches: perfStats.prefetches,
      prefetchSkips: perfStats.prefetchSkips,
      playlistWindows: perfStats.playlistWindows,
      gridWindows: perfStats.gridWindows,
      playlistDomRows: plRows.size,
      playlistRowsTotal: perfStats.playlistRowsTotal,
      treeRowCount: state.treeFlat.length,
      gridDomCells: gridRows.size,
      lastFullLoadMs: perfStats.lastFullLoadMs,
      lastFirstContentMs: perfStats.lastFirstContentMs,
      lastBlobWaitMs: perfStats.lastBlobWaitMs,
      lastDecodeMs: perfStats.lastDecodeMs,
      displayUrlActive: !!state.displayUrl,
      previewVisible: !!state.previewVisible,
    };
  }

  window.__pot = {
    snapshot: function () {
      const item = currentItem();
      let plCur = null;
      for (const entry of plRows) {
        if (rowIsCurrent(state.treeFlat[entry[0]])) { plCur = entry[1]; break; }
      }
      let gridCur = -1;
      for (const entry of gridRows) {
        if (entry[0] === state.index) { gridCur = entry[0]; break; }
      }
      const modalInput = els.modalRoot.querySelector('input');
      const modalErr = els.modalRoot.querySelector('.modal-error');
      const modalTitle = els.modalRoot.querySelector('.modal-head h3');
      return {
        folder: state.folder,
        folderName: state.folderName,
        count: state.items.length,
        index: state.index,
        name: item ? item.name : null,
        path: item ? item.path : null,
        size: item ? item.size : 0,
        items: state.items.map((it) => it.name),
        imageState: state.imageState,
        contentState: state.contentState,
        lastContent: state.lastContent,
        naturalW: state.naturalW,
        naturalH: state.naturalH,
        scale: state.scale,
        zoomMode: state.zoomMode,
        rotation: state.rotation,
        panX: state.panX,
        panY: state.panY,
        view: state.view,
        gridVisible: !els.gridView.hidden,
        gridCells: gridRows.size,
        gridCurrent: gridCur,
        gridSelected: state.gridSelected,
        previewVisible: !!state.previewVisible,
        previewSource: state.previewSource,
        sidebarVisible: state.sidebarVisible,
        sidebarWidth: els.sidebar.getBoundingClientRect().width,
        sideTab: state.sideTab,
        albumCount: state.album.length,
        albumNames: state.album.map((it) => it.name),
        albumViewNames: albumView.map((it) => it.name),
        albumBadge: els.albumBadge ? els.albumBadge.textContent : '',
        albumSelected: state.albumSelectedKey,
        albumSearchQuery: state.albumSearchQuery,
        albumEmptyVisible: !!(els.albumEmpty && !els.albumEmpty.hidden),
        albumEmptyText: els.albumEmpty ? els.albumEmpty.textContent : '',
        albumPaneVisible: !!(els.albumPane && !els.albumPane.hidden),
        treePaneVisible: !!(els.treePane && !els.treePane.hidden),
        albumRowsRendered: albumRows.size,
        albumCap: albumCapLimit,
        errorCount: perfStats.errors || 0,
        searchRebuilds: perfStats.searchRebuilds || 0,
        toastTruncated: state.truncatedToastShown,
        treeDataMaxNodes: treeDataMaxNodes,
        treeDataPurged: perfStats.treeDataPurged || 0,
        treeLoadedNodes: Array.from(state.tree.nodes.values()).filter((n) => n.loaded).length,
        treeCollapsedLoadedNodes: (function () {
          const chain = currentFolderChainKeys();
          let c = 0;
          for (const n of state.tree.nodes.values()) {
            if (n.loaded && !n.expanded && !n.isRoot && state.tree.roots.indexOf(n.key) < 0 && !chain.has(n.key)) c++;
          }
          return c;
        })(),
        treeAccessTick: treeAccessTick,
        slideshowActive: state.slideshow.active,
        slideshowInterval: state.slideshow.intervalMs,
        slideshowElapsed: state.slideshow.elapsedMs,
        progressWidth: els.progressFill.style.width,
        progressText: els.progressText.textContent,
        playlistCount: plRows.size,
        playlistCurrent: plCur ? Number(plCur.dataset.index) : -1,
        playlistCurrentName: plCur ? plCur.querySelector('.pl-name').textContent : null,
        panelTitle: els.sideTitle ? els.sideTitle.textContent : '',
        treeRootCount: state.tree.roots.length,
        treeRoots: state.tree.roots.map((k) => { const n = state.tree.nodes.get(k); return n ? n.path : k; }),
        treeNodes: Array.from(state.tree.nodes.values()).map((n) => ({ path: n.path, expanded: !!n.expanded, loaded: !!n.loaded, isRoot: !!n.isRoot })),
        treeRowCount: state.treeFlat.length,
        searchQuery: state.searchQuery,
        sortMode: state.sortMode,
        statusName: els.stName ? els.stName.textContent : '',
        statusNameTitle: els.stName ? els.stName.title : '',
        statusDims: els.stDims ? els.stDims.textContent : '',
        statusFileSize: item ? core.formatBytes(item.size) : '',
        statusIndex: els.stIndex ? els.stIndex.textContent : '',
        statusZoom: els.stZoom ? els.stZoom.textContent : '',
        zoomLabel: els.zoomLabel.textContent,
        emptyVisible: !els.emptyState.hidden,
        emptyTitle: els.emptyTitle.textContent,
        errorVisible: !els.errorState.hidden,
        dropVisible: !els.dropOverlay.hidden,
        fullscreen: state.fullscreen,
        alwaysOnTop: state.alwaysOnTop,
        wheelMode: state.wheelMode,
        stageW: els.stage.clientWidth,
        stageH: els.stage.clientHeight,
        modalVisible: !els.modalRoot.hidden,
        modalTitle: modalTitle ? modalTitle.textContent : null,
        modalInput: modalInput ? modalInput.value : null,
        modalError: modalErr ? modalErr.textContent : null,
        modalText: els.modalRoot.querySelector('.modal-body') ? els.modalRoot.querySelector('.modal-body').textContent : '',
        modalButtons: Array.prototype.map.call(els.modalRoot.querySelectorAll('.modal-foot .btn'), (b) => ({ id: b.id, text: b.textContent, disabled: b.disabled })),
        toast: els.toast.hidden ? '' : els.toast.textContent,
        bodyClasses: document.body.className,
        transform: els.image.style.transform,
        imageSrc: els.image.getAttribute('src') || '',
        ready: !!window.__potReady,
        savedLastFolder: state.prefs.lastFolder || null,
        savedLastFile: state.prefs.lastFile || null,
        videoActive: state.video.active,
        videoEngine: state.video.engine || 'html',
        mediaKind: state.video.kind || '',
        audioActive: state.video.active && state.video.kind === 'audio',
        audioTitle: (state.video.meta && state.video.meta.title) || '',
        audioArtist: (state.video.meta && state.video.meta.artist) || '',
        audioAlbum: (state.video.meta && state.video.meta.album) || '',
        audioFormat: (state.video.meta && state.video.meta.format) || '',
        audioBitrateKbps: (state.video.meta && state.video.meta.bitrateKbps) || 0,
        audioSampleRate: (state.video.meta && state.video.meta.sampleRate) || 0,
        audioCover: !!(state.video.meta && state.video.meta.cover),
        audioLayerVisible: els.audioLayer ? !els.audioLayer.hidden : false,
        videoReady: state.video.ready,
        videoPaused: state.video.active ? (state.video.engine === 'mpv' ? !!state.video.paused : !!videoEl.paused) : true,
        videoCurrentTime: state.video.active ? (state.video.engine === 'mpv' ? +(state.video.currentTime || 0).toFixed(2) : +(((state.video.baseTime || 0) + (videoEl.currentTime || 0))).toFixed(2)) : 0,
        videoDuration: state.video.active ? +((state.video.duration || (state.video.engine === 'mpv' ? 0 : (isFinite(videoEl.duration) ? videoEl.duration : 0))) || 0).toFixed(2) : 0,
        videoWidth: state.video.width,
        videoHeight: state.video.height,
        videoMode: state.video.mode,
        videoConverting: state.video.converting,
        videoConvertProgress: state.video.convertProgress,
        videoStreaming: state.video.streaming,
        videoStreamProgress: state.video.streamProgress,
        videoChunked: !!state.video.chunked,
        videoHwdec: state.video.hwdec || '',
        videoSeekableEnd: state.video.engine === 'mpv' ? +(state.video.duration || 0).toFixed(1) : (function () { try { return videoEl.seekable && videoEl.seekable.length ? +videoEl.seekable.end(videoEl.seekable.length - 1).toFixed(1) : 0; } catch (e) { return 0; } })(),
        videoBufferedEnd: state.video.engine === 'mpv' ? +(state.video.duration || 0).toFixed(1) : (function () { try { return videoEl.buffered && videoEl.buffered.length ? +videoEl.buffered.end(videoEl.buffered.length - 1).toFixed(1) : 0; } catch (e) { return 0; } })(),
        videoElDuration: state.video.engine === 'mpv' ? +(state.video.duration || 0).toFixed(1) : (function () { try { return isFinite(videoEl.duration) ? +videoEl.duration.toFixed(1) : -1; } catch (e) { return -1; } })(),
        videoError: state.video.error,
        videoSrc: state.video.active ? (state.video.engine === 'mpv' ? (state.video.src || '') : (videoEl.currentSrc || '')) : '',
        videoMuted: state.video.active ? (state.video.engine === 'mpv' ? !!state.prefs.videoMuted : !!videoEl.muted) : !!state.prefs.videoMuted,
        videoVolume: state.video.active ? (state.video.engine === 'mpv' ? Math.round(state.prefs.videoVolume == null ? 100 : state.prefs.videoVolume) : Math.round((videoEl.volume || 0) * 100)) : (state.prefs.videoVolume == null ? 100 : state.prefs.videoVolume),
        volumeSliderValue: els.videoVolume ? String(els.videoVolume.value) : '',
        videoElVolume: Math.round((videoEl.volume || 0) * 100),
        videoElMuted: !!videoEl.muted,
        muteButtonMuted: !!(els.btnVMute && els.btnVMute.classList.contains('active-toggle')),
        videoSpeed: state.video.active ? (state.video.engine === 'mpv' ? clampSpeed(Number(state.prefs.videoSpeed) || 1) : (videoEl.playbackRate || 1)) : (state.prefs.videoSpeed || 1),
        videoBuffered: state.video.buffered || 0,
        subtitleEnabled: !!state.sub.enabled,
        subtitleLabel: state.sub.label || '',
        subtitleCueCount: state.sub.cues.length,
        subtitleText: state.sub.lastText || '',
        subtitleVisible: state.video.engine === 'mpv' ? !!(state.sub.enabled && state.video.subVisible && state.sub.lastText) : (els.videoSubtitle ? !els.videoSubtitle.hidden : false),
        subtitleItems: (state.sub.items || []).map((s) => s.name),
        embeddedSubs: (state.video.probe && state.video.probe.subs) ? state.video.probe.subs.length : 0,
        statusVideo: els.stVideo ? els.stVideo.textContent : '',
        tbInfoVisible: !!(document.getElementById('tb-info') && document.getElementById('tb-info').getBoundingClientRect().width > 0),
      };
    },
    stats: getStats,
    openFolder: openFolder,
    openPaths: openPaths,
    loadImage: loadImage,
    cmd: runCommand,
    waitImage: waitImage,
    waitContent: waitContent,
    setRenameValue: function (v) {
      const inp = els.modalRoot.querySelector('input');
      if (!inp) return false;
      inp.value = v;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    },
    clickModalButton: function (id) {
      const b = document.getElementById(id);
      if (b) { b.click(); return true; }
      return false;
    },
    clickGrid: function (i) {
      let cell = null;
      for (const entry of gridRows) { if (entry[0] === i) { cell = entry[1]; break; } }
      if (!cell) {
        ensureGridCellVisible(i);
        for (const entry of gridRows) { if (entry[0] === i) { cell = entry[1]; break; } }
      }
      if (cell) { cell.click(); return true; }
      return false;
    },
    clickPlaylist: function (i) {
      for (let j = 0; j < state.treeFlat.length; j++) {
        const r = state.treeFlat[j];
        if (r.kind === 'image' && r.currentFolder && r.dataIndex === i) {
          ensurePlaylistRowVisible(j);
          const li = plRows.get(j);
          if (li) { li.click(); return true; }
          return false;
        }
      }
      return false;
    },
    stickyProbe: function () {
      const host = document.getElementById('pl-sticky');
      const wrap = els.playlistWrap;
      if (!host) return { exists: false };
      const wr = wrap.getBoundingClientRect();
      const hr = host.getBoundingClientRect();
      const rows = Array.prototype.map.call(host.querySelectorAll('.pl-sticky-row'), (li) => {
        const r = li.getBoundingClientRect();
        const idx = Number(li.dataset.row);
        const row = state.treeFlat[idx];
        return {
          row: idx, name: row ? row.name : '', depth: row ? row.depth : -1, kind: row ? row.kind : '',
          top: Math.round(r.top), bottom: Math.round(r.bottom), height: Math.round(r.height),
          paddingLeft: getComputedStyle(li).paddingLeft, bg: getComputedStyle(li).backgroundColor,
          selected: li.classList.contains('selected'), current: li.classList.contains('current'),
          hasArrow: !!li.querySelector('.pl-arrow:not(.leaf)'),
        };
      });
      return {
        exists: true, hidden: host.hidden, height: Math.round(hr.height), top: Math.round(hr.top), bottom: Math.round(hr.bottom),
        wrapTop: Math.round(wr.top), wrapBottom: Math.round(wr.bottom), wrapScrollTop: Math.round(wrap.scrollTop),
        wrapScrollHeight: wrap.scrollHeight, wrapClientHeight: wrap.clientHeight,
        rows: rows,
        playlistRowsRendered: plRows.size,
        normalDomRows: els.playlist.querySelectorAll('.pl-item').length,
      };
    },
    setSideTab: function (tab) { return setSideTab(tab); },
    setAlbumCap: function (n) { const v = Math.floor(Number(n)); if (v > 0) albumCapLimit = v; return albumCapLimit; },
    flushSearch: function () { flushSideSearchInput(); return true; },
    albumProbe: function () {
      const rows = Array.prototype.map.call(document.querySelectorAll('#album-list .pl-item'), (li) => ({
        row: Number(li.dataset.row),
        name: li.querySelector('.pl-name') ? li.querySelector('.pl-name').textContent : '',
        title: li.title,
        current: li.classList.contains('current'),
        selected: li.classList.contains('selected'),
        top: Math.round(li.getBoundingClientRect().top),
        icon: li.querySelector('.pl-icon') ? li.querySelector('.pl-icon').className : '',
      }));
      const wrap = els.albumWrap;
      return {
        tab: state.sideTab,
        count: state.album.length,
        badge: els.albumBadge ? els.albumBadge.textContent : '',
        names: state.album.map((it) => it.name),
        viewNames: albumView.map((it) => it.name),
        selected: state.albumSelectedKey,
        searchQuery: state.albumSearchQuery,
        emptyVisible: !!(els.albumEmpty && !els.albumEmpty.hidden),
        emptyText: els.albumEmpty ? els.albumEmpty.textContent : '',
        paneVisible: !!(els.albumPane && !els.albumPane.hidden),
        wrapHidden: !!(wrap && wrap.hidden),
        scrollTop: wrap ? Math.round(wrap.scrollTop) : 0,
        scrollHeight: wrap ? wrap.scrollHeight : 0,
        clientHeight: wrap ? wrap.clientHeight : 0,
        rowsRendered: albumRows.size,
        rows: rows,
      };
    },
    albumClick: function (nameOrIndex) {
      let idx = -1;
      if (typeof nameOrIndex === 'number') idx = nameOrIndex;
      else idx = albumView.findIndex((it) => it.name === nameOrIndex || it.path === nameOrIndex);
      if (idx < 0) return false;
      ensureAlbumRowVisible(idx);
      const li = albumRows.get(idx);
      if (!li) return false;
      li.click();
      return true;
    },
    albumEnsureVisible: function (index) { ensureAlbumRowVisible(index); return true; },
    setFullscreenUi: function (flag) {
      state.fullscreen = !!flag;
      document.body.classList.toggle('fullscreen', !!flag);
      updateFullscreenUI();
      relayout();
      return state.fullscreen;
    },
    tree: function () {
      return {
        roots: state.tree.roots.map((k) => {
          const n = state.tree.nodes.get(k);
          return { key: k, path: n ? n.path : null, name: n ? n.name : null, expanded: n ? !!n.expanded : false, loaded: n ? !!n.loaded : false, error: n ? n.error : null };
        }),
        hidden: Array.from(state.tree.hiddenFolders),
        query: state.searchQuery,
        sortMode: state.sortMode,
        selected: state.treeSelected ? { kind: state.treeSelected.kind, key: state.treeSelected.key, path: state.treeSelected.path } : null,
        currentRowIndex: currentRowIndexNow(),
        renderedRows: plRows.size,
        flat: state.treeFlat.map((r) => ({
          kind: r.kind, name: r.name, depth: r.depth, path: r.path || null, expanded: !!r.expanded,
          loading: !!r.loading, error: r.error || null, dataIndex: r.dataIndex == null ? -1 : r.dataIndex,
          current: rowIsCurrent(r), selected: !!r.selected, folderKey: r.folderKey || null, key: r.key || null,
        })),
      };
    },
    treeClickFolder: async function (folderPath) {
      const k = pathKey(folderPath);
      const node = state.tree.nodes.get(k);
      if (!node) return false;
      await onTreeFolderClick({ kind: 'folder', key: k, path: node.path });
      return true;
    },
    treeToggleArrow: async function (folderPath) {
      const k = pathKey(folderPath);
      const node = state.tree.nodes.get(k);
      if (!node) return false;
      await onTreeArrowClick({ kind: 'folder', key: k, path: node.path });
      return true;
    },
    treeClickImage: async function (imagePath) {
      for (let j = 0; j < state.treeFlat.length; j++) {
        const r = state.treeFlat[j];
        if (r.kind === 'image' && pathKey(r.path) === pathKey(imagePath)) { await onTreeImageClick(r); return true; }
      }
      return false;
    },
    treeSetSearch: function (q) {
      if (sideSearchTimer) { clearTimeout(sideSearchTimer); sideSearchTimer = 0; sideSearchPendingTab = null; }
      els.treeSearch.value = q == null ? '' : String(q);
      onSearchInput();
      return state.searchQuery;
    },
    treeClickSort: function () { cmdTreeSort(); return state.sortMode; },
    treeClickRemove: function () { return cmdTreeRemove(); },
    treeAdd: function (folder) { return addRootByPath(folder); },
    resetTreeRoots: async function (paths) {
      state.tree.roots = [];
      state.tree.nodes = new Map();
      state.tree.hiddenFolders = new Set();
      state.treeSelected = null;
      saveTreePrefs();
      for (const p of paths || []) {
        try {
          const res = await api.listImages(p);
          if (res && !res.error) await ensureRootInTree(res.folder, res);
        } catch (e) { /* ignore */ }
      }
      renderTree();
      if (paths && paths.length) await openFolder(paths[0], { source: 'tree', collectAlbum: false });
      updateChrome();
      return state.tree.roots.length;
    },
    openMenu: function (key) { openMenu(key); },
    menuItems: function () {
      return Array.prototype.map.call(document.querySelectorAll('.dropdown:not([hidden]) .menu-item'), (b) => ({ label: b.querySelector('.menu-label').textContent, disabled: b.disabled, checked: b.querySelector('.menu-check').textContent }));
    },
    menuProbe: function () {
      const dd = document.querySelector('.dropdown:not([hidden])');
      if (!dd) return { open: false, key: openMenuKey };
      const r = dd.getBoundingClientRect();
      const vw = window.innerWidth || 0;
      const vh = window.innerHeight || 0;
      const cs = getComputedStyle(dd);
      const items = Array.prototype.map.call(dd.querySelectorAll('.menu-item'), (b) => {
        const br = b.getBoundingClientRect();
        return {
          label: b.querySelector('.menu-label').textContent,
          disabled: b.disabled,
          checked: b.querySelector('.menu-check').textContent,
          rect: { x: Math.round(br.left), y: Math.round(br.top), w: Math.round(br.width), h: Math.round(br.height) },
          inPanel: br.top >= r.top - 1 && br.bottom <= r.bottom + 1 && br.left >= r.left - 1 && br.right <= r.right + 1,
          inViewport: br.left >= -0.5 && br.top >= -0.5 && br.right <= vw + 0.5 && br.bottom <= vh + 0.5,
        };
      });
      const cx = Math.max(0, Math.min(vw - 1, r.left + r.width / 2));
      const cy = Math.max(0, Math.min(vh - 1, r.top + Math.min(r.height / 2, 12)));
      const hit = document.elementFromPoint(cx, cy);
      const center = document.elementFromPoint(Math.max(0, Math.min(vw - 1, r.left + r.width / 2)), Math.max(0, Math.min(vh - 1, r.top + r.height / 2)));
      const stage = document.getElementById('stage');
      return {
        open: true,
        key: openMenuKey,
        rect: { x: r.left, y: r.top, w: r.width, h: r.height },
        vw: vw, vh: vh,
        position: cs.position,
        zIndex: cs.zIndex,
        parent: dd.parentElement ? dd.parentElement.tagName : '',
        inViewport: r.left >= -0.5 && r.top >= -0.5 && r.right <= vw + 0.5 && r.bottom <= vh + 0.5,
        noClipX: dd.scrollWidth <= dd.clientWidth + 1,
        scrollableY: dd.scrollHeight > dd.clientHeight + 1,
        hitInMenu: !!(hit && dd.contains(hit)),
        hitCenterInMenu: !!(center && dd.contains(center)),
        hitOverStage: !!(hit && stage && stage.contains(hit)),
        hitTag: hit ? (hit.id || hit.className || hit.tagName) : '',
        items: items,
      };
    },
    menuScrollItem: function (label) {
      const dd = document.querySelector('.dropdown:not([hidden])');
      if (!dd) return null;
      const b = Array.prototype.find.call(dd.querySelectorAll('.menu-item'), (x) => x.querySelector('.menu-label').textContent === label);
      if (!b) return null;
      const dr0 = dd.getBoundingClientRect();
      const br0 = b.getBoundingClientRect();
      if (br0.top < dr0.top + 2) dd.scrollTop -= (dr0.top + 2 - br0.top);
      else if (br0.bottom > dr0.bottom - 2) dd.scrollTop += (br0.bottom - (dr0.bottom - 2));
      const br = b.getBoundingClientRect();
      const dr = dd.getBoundingClientRect();
      const vw = window.innerWidth || 0;
      const vh = window.innerHeight || 0;
      const x = Math.max(0, Math.min(vw - 1, br.left + br.width / 2));
      const y = Math.max(0, Math.min(vh - 1, br.top + br.height / 2));
      const hit = document.elementFromPoint(x, y);
      const stage = document.getElementById('stage');
      return {
        label: label,
        rect: { x: br.left, y: br.top, w: br.width, h: br.height },
        panel: { x: dr.left, y: dr.top, w: dr.width, h: dr.height },
        inPanel: br.top >= dr.top - 1 && br.bottom <= dr.bottom + 1 && br.left >= dr.left - 1 && br.right <= dr.right + 1,
        inViewport: br.left >= -0.5 && br.top >= -0.5 && br.right <= vw + 0.5 && br.bottom <= vh + 0.5,
        hitItem: !!(hit && (hit === b || b.contains(hit))),
        hitOverStage: !!(hit && stage && stage.contains(hit)),
        hitTag: hit ? (hit.id || hit.className || hit.tagName) : '',
      };
    },
    menuClickItem: function (label) {
      const dd = document.querySelector('.dropdown:not([hidden])');
      if (!dd) return { ok: false, reason: 'no menu open' };
      const b = Array.prototype.find.call(dd.querySelectorAll('.menu-item'), (x) => x.querySelector('.menu-label').textContent === label);
      if (!b) return { ok: false, reason: 'item not found: ' + label };
      const dr0 = dd.getBoundingClientRect();
      const br0 = b.getBoundingClientRect();
      if (br0.top < dr0.top + 2) dd.scrollTop -= (dr0.top + 2 - br0.top);
      else if (br0.bottom > dr0.bottom - 2) dd.scrollTop += (br0.bottom - (dr0.bottom - 2));
      const br = b.getBoundingClientRect();
      const vw = window.innerWidth || 0;
      const vh = window.innerHeight || 0;
      const x = Math.max(0, Math.min(vw - 1, br.left + br.width / 2));
      const y = Math.max(0, Math.min(vh - 1, br.top + br.height / 2));
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(hit === b || b.contains(hit))) {
        return { ok: false, reason: 'hit is ' + (hit ? (hit.id || hit.className || hit.tagName) : 'null') };
      }
      hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
      return { ok: true, x: x, y: y, hit: hit.className || hit.tagName, disabled: b.disabled };
    },
    key: function (key, opts) {
      const init = Object.assign({ key: key, bubbles: true, cancelable: true }, opts || {});
      document.dispatchEvent(new KeyboardEvent('keydown', init));
      return true;
    },
    wheel: function (deltaY, opts) {
      const o = opts || {};
      const r = els.stage.getBoundingClientRect();
      const ev = new WheelEvent('wheel', {
        deltaY: deltaY,
        bubbles: true,
        cancelable: true,
        clientX: r.left + r.width / 2 + (o.dx || 0),
        clientY: r.top + r.height / 2 + (o.dy || 0),
        shiftKey: !!o.shiftKey,
      });
      els.stage.dispatchEvent(ev);
      return { defaultPrevented: ev.defaultPrevented };
    },
    drag: async function (dx, dy) {
      const r = els.stage.getBoundingClientRect();
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const mk = (type, cx, cy) => new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', isPrimary: true,
        button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: cx, clientY: cy,
      });
      els.stage.dispatchEvent(mk('pointerdown', x, y));
      await new Promise((res) => setTimeout(res, 25));
      els.stage.dispatchEvent(mk('pointermove', x + dx * 0.5, y + dy * 0.5));
      await new Promise((res) => setTimeout(res, 25));
      els.stage.dispatchEvent(mk('pointermove', x + dx, y + dy));
      await new Promise((res) => setTimeout(res, 25));
      els.stage.dispatchEvent(mk('pointerup', x + dx, y + dy));
      return true;
    },
    waitVideo: waitVideo,
    videoState: videoStateInfo,
    updateState: updateStateInfo,
    layoutProbe: function () {
      const rect = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), visible: r.width > 0 && r.height > 0 }; };
      const inView = (r) => !!r && r.visible && r.x >= -1 && r.y >= -1 && r.x + r.w <= (window.innerWidth || 0) + 2 && r.y + r.h <= (window.innerHeight || 0) + 2;
      const items = {
        titlebar: rect(document.getElementById('titlebar') || document.querySelector('.titlebar') || document.querySelector('#app > div')),
        menubar: rect(els.menubar),
        btnPrev: rect(els.btnPrev),
        btnNext: rect(els.btnNext),
        btnSlideshow: rect(els.btnSlideshow),
        progress: rect(els.progressWrap),
        tbInfo: rect(document.getElementById('tb-info')),
        controlbar: rect(document.getElementById('controlbar')),
        sidebar: rect(els.sidebar),
        stage: rect(els.stage),
      };
      const cb = document.getElementById('controlbar');
      return {
        vw: window.innerWidth, vh: window.innerHeight,
        bodyClasses: document.body.className,
        overflowX: Math.max(0, (document.documentElement.scrollWidth || 0) - (window.innerWidth || 0)),
        overflowY: Math.max(0, (document.documentElement.scrollHeight || 0) - (window.innerHeight || 0)),
        controlOverflowX: cb ? Math.max(0, cb.scrollWidth - cb.clientWidth) : 0,
        items: items,
        clickable: ['titlebar', 'menubar', 'btnPrev', 'btnNext', 'btnSlideshow', 'progress', 'stage'].filter((k) => inView(items[k])),
        sidebarShown: !!(items.sidebar && items.sidebar.visible),
      };
    },
    ctxItems: function () { return Array.prototype.map.call(document.querySelectorAll('#ctx-menu .ctx-item'), (b) => b.textContent); },
    ctxVisible: function () { return !!document.getElementById('ctx-menu'); },
    ctxTargetPath: function () { return ctxTarget ? ctxTarget.path : ''; },
    lastRevealPath: function () { return state.lastRevealPath; },
    lastCopyPath: function () { return state.lastCopyPath; },
    ctxAt: function (sel, ox, oy) {
      let el = null;
      if (sel === 'stage') el = els.stage;
      else if (sel === 'playlist') el = els.playlist.querySelector('.pl-item');
      else if (sel === 'grid') el = els.gridList.querySelector('.grid-cell');
      else if (sel === 'gridVideo') el = els.gridList.querySelector('.grid-thumb.video-thumb');
      else if (sel === 'playlistVideo') { const rows = els.playlist.querySelectorAll('.pl-item'); for (const r of rows) { if (r.querySelector('.pl-icon.video, .pl-icon.audio')) { el = r; break; } } }
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + (ox == null ? 12 : ox), clientY: r.top + (oy == null ? 12 : oy) });
      el.dispatchEvent(ev);
      return { defaultPrevented: ev.defaultPrevented, x: ev.clientX, y: ev.clientY };
    },
    ctxClick: function (label) {
      const items = document.querySelectorAll('#ctx-menu .ctx-item');
      for (const b of items) { if (b.textContent === label) { b.click(); return true; } }
      return false;
    },
    mpvScreenshotStats: async function (path) {
      try {
        const r = await api.mpvScreenshot(path);
        if (!r || !r.ok) return { error: (r && r.error) || 'screenshot failed' };
        const img = new Image();
        img.crossOrigin = 'anonymous';
        const url = api.fileUrl(path, Date.now());
        await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('screenshot load failed')); img.src = url; });
        const w = 64, h = 36;
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const d = ctx.getImageData(0, 0, w, h).data;
        let sum = 0, nonBlack = 0, maxL = 0;
        for (let i = 0; i < d.length; i += 4) {
          const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          sum += l; if (l > 12) nonBlack++; if (l > maxL) maxL = l;
        }
        const n = d.length / 4;
        return { ok: true, avgLuma: +(sum / n).toFixed(2), nonBlackRatio: +(nonBlack / n).toFixed(3), maxLuma: Math.round(maxL), w: img.naturalWidth, h: img.naturalHeight, path: r.path, size: r.size };
      } catch (e) {
        return { error: String((e && e.message) || e) };
      }
    },
    videoFrameStats: function () {
      if (!state.video.active || !videoEl.videoWidth) return null;
      try {
        const w = 64, h = 36;
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        const ctx = c.getContext('2d');
        ctx.drawImage(videoEl, 0, 0, w, h);
        const d = ctx.getImageData(0, 0, w, h).data;
        let sum = 0, nonBlack = 0, maxL = 0;
        for (let i = 0; i < d.length; i += 4) {
          const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          sum += l; if (l > 12) nonBlack++; if (l > maxL) maxL = l;
        }
        const n = d.length / 4;
        return { avgLuma: +(sum / n).toFixed(2), nonBlackRatio: +(nonBlack / n).toFixed(3), maxLuma: Math.round(maxL), w: videoEl.videoWidth, h: videoEl.videoHeight };
      } catch (e) {
        return { error: String((e && e.message) || e) };
      }
    },
    videoSeek: function (t) { return videoSeek(t); },
    videoSeekBy: videoSeekBy,
    videoSpeed: function (x) { setVideoSpeed(x); return clampSpeed(Number(x) || 1); },
    videoVolume: function (v) { setVideoVolume(v); return Math.round((videoEl.volume || 0) * 100); },
    togglePlay: function () { toggleSlideshow(); return true; },
    toggleMute: toggleMute,
    toggleSubtitle: toggleSubtitle,
    pickSubtitle: chooseSubtitleItem,
    openSubtitleMenu: openSubtitleMenu,
    probeCurrentVideo: function () { const it = currentItem(); return it ? api.videoProbe(it.path) : Promise.resolve(null); },
    videoApi: api,
    savePrefsNow: function () { return api.flushPrefs ? api.flushPrefs() : api.savePrefs({}); },
    core: core,
  };

  boot();
})();
