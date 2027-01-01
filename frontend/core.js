(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PlayerCore = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'gif', 'bmp', 'webp', 'svg', 'avif', 'ico'];
  const VIDEO_EXTENSIONS = ['mp4', 'm4v', 'webm', 'mov', 'mkv', 'avi', 'flv', 'wmv', 'ts', 'm2ts', 'mts', 'mpg', 'mpeg', 'ogv', '3gp', '3g2', 'rmvb', 'rm', 'asf', 'vob', 'f4v', 'divx', 'mxf', 'm2v'];
  const DIRECT_VIDEO_EXTENSIONS = ['mp4', 'm4v', 'webm', 'mov', 'ogv'];
  const AUDIO_EXTENSIONS = ['mp3', 'flac', 'wav', 'm4a', 'm4b', 'aac', 'ogg', 'oga', 'opus', 'weba', 'wma', 'ape', 'aiff', 'aif', 'mka', 'amr', 'ac3', 'dts', 'mp2', 'wv', 'tak'];
  const DIRECT_AUDIO_EXTENSIONS = ['mp3', 'flac', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'weba'];
  const SUBTITLE_EXTENSIONS = ['srt', 'ass', 'ssa', 'vtt'];
  const VIDEO_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
  const ZOOM_MIN = 0.02, ZOOM_MAX = 64, SLIDESHOW_MIN_MS = 2000, SLIDESHOW_MAX_MS = 5000;
  function extOf(name) {
    const s = String(name == null ? '' : name);
    const i = s.lastIndexOf('.');
    return (i <= 0 || i === s.length - 1) ? '' : s.slice(i + 1).toLowerCase();
  }
  const hasExt = (list, name) => list.indexOf(extOf(name)) !== -1;
  function isImageFile(name) { return hasExt(IMAGE_EXTENSIONS, name); }
  function isVideoFile(name) { return hasExt(VIDEO_EXTENSIONS, name); }
  function isAudioFile(name) { return hasExt(AUDIO_EXTENSIONS, name); }
  function isDirectAudio(name) { return hasExt(DIRECT_AUDIO_EXTENSIONS, name); }
  function isMediaFile(name) { return isImageFile(name) || isVideoFile(name) || isAudioFile(name); }
  function isDirectVideo(name) { return hasExt(DIRECT_VIDEO_EXTENSIONS, name); }
  function videoCodecIsDirect(codec) { return ['avc1', 'avc3', 'vp09', 'av01'].indexOf(String(codec || '').toLowerCase()) !== -1; }
  function audioCodecIsDirect(codec) {
    const c = String(codec || '').toLowerCase();
    return c === 'mp4a' || c === '.mp3' || c === 'opus' || c === 'flac';
  }
  function formatTime(sec) {
    const total = Math.floor(Math.max(0, Number(sec) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const ss = total % 60;
    const mm = (h > 0 && m < 10 ? '0' : '') + m, ss2 = (ss < 10 ? '0' : '') + ss;
    return h > 0 ? h + ':' + mm + ':' + ss2 : mm + ':' + ss2;
  }
  function naturalCompare(a, b) {
    const sa = String(a == null ? '' : a), sb = String(b == null ? '' : b);
    const ax = sa.toLowerCase(), bx = sb.toLowerCase();
    let i = 0, j = 0;
    while (i < ax.length && j < bx.length) {
      const ca = ax.charCodeAt(i);
      const cb = bx.charCodeAt(j);
      const da = ca >= 48 && ca <= 57;
      const db = cb >= 48 && cb <= 57;
      if (da && db) {
        const i2 = digitEnd(ax, i);
        const j2 = digitEnd(bx, j);
        const na = ax.slice(i, i2).replace(/^0+(?=\d)/, '');
        const nb = bx.slice(j, j2).replace(/^0+(?=\d)/, '');
        if (na.length !== nb.length) return na.length < nb.length ? -1 : 1;
        if (na !== nb) return na < nb ? -1 : 1;
        i = i2;
        j = j2;
        continue;
      }
      if (ca !== cb) return ca < cb ? -1 : 1;
      i++;
      j++;
    }
    if (i < ax.length) return 1;
    if (j < bx.length) return -1;
    if (sa !== sb) return sa < sb ? -1 : 1;
    return 0;
  }
  function sortByName(items) { return items.slice().sort((x, y) => naturalCompare(x.name, y.name)); }
  function digitEnd(s, i) {
    while (i < s.length && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57) i++;
    return i;
  }
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function formatBytes(n) {
    const v = Number(n);
    if (!isFinite(v) || v < 0) return '';
    if (v < 1024) return v + ' B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(v < 10240 ? 1 : 0) + ' KB';
    if (v < 1024 * 1024 * 1024) return (v / (1024 * 1024)).toFixed(v < 10 * 1024 * 1024 ? 2 : 1) + ' MB';
    return (v / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }
  function normalizeRotation(rotation) {
    const r = Math.round((Number(rotation) || 0) / 90) * 90;
    return ((r % 360) + 360) % 360;
  }
  function rotate(rotation, delta) { return normalizeRotation((Number(rotation) || 0) + (Number(delta) || 0)); }
  function effectiveSize(width, height, rotation) {
    const r = normalizeRotation(rotation);
    return r % 180 === 0 ? { width: width, height: height } : { width: height, height: width };
  }
  function fitScale(naturalW, naturalH, viewW, viewH, rotation) {
    if (!(naturalW > 0) || !(naturalH > 0) || !(viewW > 0) || !(viewH > 0)) return 1;
    const eff = effectiveSize(naturalW, naturalH, rotation || 0);
    return clamp(Math.min(viewW / eff.width, viewH / eff.height), ZOOM_MIN, ZOOM_MAX);
  }
  function panLimit(effW, effH, scale, viewW, viewH) {
    return { x: Math.max(0, (effW * scale - viewW) / 2), y: Math.max(0, (effH * scale - viewH) / 2) };
  }
  function clampPan(panX, panY, effW, effH, scale, viewW, viewH) {
    const lim = panLimit(effW, effH, scale, viewW, viewH);
    return { x: clamp(panX, -lim.x, lim.x), y: clamp(panY, -lim.y, lim.y) };
  }
  function zoomAt(state, nextScale, cursorX, cursorY, effW, effH, viewW, viewH) {
    const scale = clamp(nextScale, ZOOM_MIN, ZOOM_MAX);
    const ratio = scale / state.scale;
    const p = clampPan(cursorX - (cursorX - state.panX) * ratio, cursorY - (cursorY - state.panY) * ratio, effW, effH, scale, viewW, viewH);
    return { scale: scale, panX: p.x, panY: p.y };
  }
  function nextIndex(index, total, step, wrap) {
    if (total <= 0) return -1;
    const st = step == null ? 1 : step;
    if (wrap === false) return clamp(index + st, 0, total - 1);
    return (((index + st) % total) + total) % total;
  }
  function progressFraction(params) {
    const total = params.total || 0;
    const index = params.index;
    if (total <= 0 || index < 0) return 0;
    const ss = params.slideshow;
    if (ss && ss.active && ss.intervalMs > 0) return clamp((index + clamp(ss.elapsedMs / ss.intervalMs, 0, 1)) / total, 0, 1);
    return clamp((index + 1) / total, 0, 1);
  }
  function indexFromProgress(fraction, total) {
    if (total <= 0) return -1;
    return clamp(Math.floor(clamp(fraction, 0, 0.999999) * total), 0, total - 1);
  }
  function zoomPercent(scale) { return Math.round(scale * 100); }
  const INVALID_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;
  const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
  function validateRename(oldName, rawNewName) {
    const newName = String(rawNewName == null ? '' : rawNewName).trim();
    const rules = [[!newName, '文件名不能为空'], [newName === oldName, '新名称与原名称相同'], [newName === '.' || newName === '..', '文件名无效'],
      [INVALID_NAME_CHARS.test(newName), '文件名不能包含 < > : " / \\ | ? *'], [/[. ]$/.test(newName), '文件名不能以空格或点结尾'],
      [RESERVED_NAMES.test(newName), '该名称为系统保留名称'], [newName.length > 200, '文件名过长'],
      [!isMediaFile(newName), '新文件名必须保留图片、视频或音频扩展名（如 .png/.jpg/.mp4/.mkv/.mp3）']];
    const bad = rules.find((r) => r[0]);
    return bad ? { ok: false, error: bad[1] } : { ok: true, name: newName };
  }
  function isValidSlideshowInterval(ms) {
    return typeof ms === 'number' && isFinite(ms) && ms >= SLIDESHOW_MIN_MS && ms <= SLIDESHOW_MAX_MS;
  }
  const PREVIEW_PIXEL_THRESHOLD = 20000000; // 2000 万像素
  const PREVIEW_BYTE_THRESHOLD = 8 * 1024 * 1024; // 8MB
  function needsProgressivePreview(info) {
    const width = info && info.width > 0 ? info.width : 0, height = info && info.height > 0 ? info.height : 0, bytes = info && info.bytes > 0 ? info.bytes : 0;
    if (width && height) return width * height > PREVIEW_PIXEL_THRESHOLD || bytes > PREVIEW_BYTE_THRESHOLD;
    return bytes > PREVIEW_BYTE_THRESHOLD;
  }
  function virtualWindow(params) {
    const total = params.total || 0;
    if (total <= 0) return { start: 0, end: 0 };
    const rowH = params.rowH > 0 ? params.rowH : 1, overscan = params.overscan > 0 ? params.overscan : 0;
    const scrollTop = Math.max(0, params.scrollTop || 0), viewH = Math.max(0, params.viewH || 0);
    const start = clamp(Math.floor(scrollTop / rowH) - overscan, 0, total);
    const end = clamp(Math.ceil((scrollTop + viewH) / rowH) + overscan, 0, total);
    return { start: start, end: Math.max(start, end) };
  }
  function scrollTopToShow(params) {
    const total = params.total || 0;
    if (total <= 0) return 0;
    const rowH = params.rowH > 0 ? params.rowH : 1;
    const viewH = Math.max(rowH, params.viewH || 0);
    const maxScroll = Math.max(0, total * rowH - viewH);
    const cur = clamp(params.scrollTop || 0, 0, maxScroll);
    const rowTop = clamp(params.index, 0, total - 1) * rowH;
    let next = cur;
    if (rowTop < cur) next = rowTop;
    else if (rowTop + rowH > cur + viewH) next = rowTop + rowH - viewH;
    return clamp(next, 0, maxScroll);
  }
  function stickyFolderRows(params) {
    const p = params || {};
    const flat = p.flat || [];
    const total = flat.length;
    if (!total) return [];
    const rowH = p.rowH > 0 ? p.rowH : 28, padTop = p.padTop > 0 ? p.padTop : 0, nodes = p.nodes;
    const getNode = (k) => {
      if (!k || !nodes) return null;
      if (typeof nodes.get === 'function') return nodes.get(k) || null;
      return Object.prototype.hasOwnProperty.call(nodes, k) ? nodes[k] : null;
    };
    const topIndex = clamp(Math.floor(Math.max(0, (p.scrollTop || 0) - padTop) / rowH), 0, total - 1);
    const folderIndex = new Map();
    for (let i = 0; i < total; i++) {
      const r = flat[i];
      if (r && r.kind === 'folder' && !folderIndex.has(r.key)) folderIndex.set(r.key, i);
    }
    const topRow = flat[topIndex];
    if (!topRow) return [];
    let dirKey = null;
    if (topRow.kind === 'folder') dirKey = topRow.key;
    else if (topRow.kind === 'image') dirKey = topRow.folderKey || null;
    else if (topRow.kind === 'note' && typeof topRow.key === 'string') {
      const sep = topRow.key.indexOf('|');
      dirKey = sep > 0 ? topRow.key.slice(0, sep) : null;
    }
    if (!dirKey) return [];
    const chain = [];
    const seen = new Set();
    for (let cur = dirKey; cur && !seen.has(cur);) {
      seen.add(cur);
      chain.unshift(cur);
      const node = getNode(cur);
      cur = node && node.parentKey ? node.parentKey : null;
    }
    const out = [];
    for (let i = 0; i < chain.length; i++) {
      const idx = folderIndex.get(chain[i]);
      if (idx != null && idx < topIndex) out.push(idx);
    }
    return out;
  }
  function albumKey(p) { return String(p == null ? '' : p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase(); }
  function albumMerge(existing, incoming) {
    const out = Array.isArray(existing) ? existing.slice() : [];
    const seen = new Set(out.filter((it) => it && it.path).map((it) => albumKey(it.path)));
    for (const it of (Array.isArray(incoming) ? incoming : [])) {
      if (!it || !it.path || seen.has(albumKey(it.path))) continue;
      seen.add(albumKey(it.path));
      out.push(it);
    }
    return out;
  }
  function albumCollect(existing, params) {
    const p = params || {};
    let incoming = [];
    if (p.mode === 'file') {
      if (p.file && p.file.path) incoming = [Object.assign({}, p.file, { folder: p.file.folder || p.folder || '' })];
    } else if (p.mode === 'folder') {
      const folder = p.folder || '';
      incoming = (p.items || []).filter((it) => it && it.path).map((it) => Object.assign({}, it, { folder: it.folder || folder }));
    }
    return albumMerge(existing, incoming);
  }
  function albumFilter(list, query) {
    const arr = Array.isArray(list) ? list : [];
    const q = String(query == null ? '' : query).trim();
    if (!q) return arr.slice();
    return arr.filter((it) => !!it && nameMatches(it.name, q));
  }
  function albumSort(list, sortMode) { return sortByMode(Array.isArray(list) ? list : [], sortMode); }
  function albumRemove(list, path) {
    const k = albumKey(path);
    return (Array.isArray(list) ? list : []).filter((it) => !it || albumKey(it.path) !== k);
  }
  function sideSearchShouldApply(pendingTab, activeTab) { return !!pendingTab && pendingTab === activeTab; }
  function thumbShouldRetry(attempt, aborted, cancelled) { return attempt === 0 && !aborted && !cancelled; }
  function planTreeDataPrune(entries, maxLoadedCollapsed) {
    const arr = Array.isArray(entries) ? entries : [];
    const max = maxLoadedCollapsed >= 0 ? Math.floor(maxLoadedCollapsed) : 0;
    const candidates = [];
    for (let i = 0; i < arr.length; i++) {
      const e = arr[i];
      if (!e || !e.loaded || e.isRoot || e.expanded || e.inCurrentChain) continue;
      candidates.push({ key: e.key, tick: Number(e.lastAccessTick) || 0, idx: i });
    }
    if (candidates.length <= max) return [];
    candidates.sort((a, b) => (a.tick - b.tick) || (a.idx - b.idx));
    return candidates.slice(0, candidates.length - max).map((x) => x.key);
  }
  function albumTrim(list, max) {
    const arr = Array.isArray(list) ? list : [];
    const m = max > 0 ? Math.floor(max) : 0;
    if (arr.length <= m) return { list: arr.slice(), dropped: 0 };
    return { list: arr.slice(arr.length - m), dropped: arr.length - m };
  }
  function albumUpdatePath(list, oldPath, newItem) {
    const k = albumKey(oldPath);
    const arr = Array.isArray(list) ? list : [];
    if (!newItem || !newItem.path) return arr.slice();
    return arr.map((it) => {
      if (!it || albumKey(it.path) !== k) return it;
      const next = Object.assign({}, it, newItem);
      if (!next.folder) next.folder = it.folder || '';
      return next;
    });
  }
  const SORT_MODES = [
    { id: 'name-asc', label: '名称 ↑' },
    { id: 'name-desc', label: '名称 ↓' },
    { id: 'time-desc', label: '时间（新→旧）' },
    { id: 'time-asc', label: '时间（旧→新）' },
  ];
  function normalizeSortMode(mode) {
    return SORT_MODES.some((m) => m.id === mode) ? mode : 'name-asc';
  }
  function sortModeLabel(mode) {
    const id = normalizeSortMode(mode);
    return SORT_MODES.find((m) => m.id === id).label;
  }
  function nextSortMode(mode) {
    const id = normalizeSortMode(mode);
    const i = SORT_MODES.findIndex((m) => m.id === id);
    return SORT_MODES[(i + 1) % SORT_MODES.length].id;
  }
  function compareBySortMode(a, b, mode) {
    const id = normalizeSortMode(mode);
    const na = a && a.name != null ? a.name : '';
    const nb = b && b.name != null ? b.name : '';
    const ta = (a && Number.isFinite(a.mtimeMs)) ? a.mtimeMs : 0;
    const tb = (b && Number.isFinite(b.mtimeMs)) ? b.mtimeMs : 0;
    const nameCmp = naturalCompare(na, nb);
    if (id === 'name-asc') return nameCmp;
    if (id === 'name-desc') return nameCmp === 0 ? 0 : -nameCmp;
    if (id === 'time-desc') return tb !== ta ? (tb > ta ? 1 : -1) : nameCmp;
    if (id === 'time-asc') return ta !== tb ? (ta > tb ? 1 : -1) : nameCmp;
    return nameCmp;
  }
  function sortByMode(items, mode) { return items.slice().sort((x, y) => compareBySortMode(x, y, mode)); }
  function nameMatches(name, query) {
    if (!query) return true;
    return String(name == null ? '' : name).toLowerCase().indexOf(String(query).toLowerCase()) !== -1;
  }
  function parseTimestamp(hms) {
    const m = String(hms || '').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
    if (!m) return NaN;
    return (m[1] ? Number(m[1]) : 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + (m[4] ? Number('0.' + m[4]) : 0);
  }
  function detectSubtitleFormat(text, hint) {
    const h = String(hint || '').toLowerCase();
    const t = String(text || '');
    if (h === 'ass' || h === 'ssa') return 'ass';
    if (h === 'vtt') return 'vtt';
    if (h === 'srt') return 'srt';
    if (/^\s*WEBVTT/.test(t)) return 'vtt';
    if (/\[Script Info\]|\[Events\]/i.test(t) || /^Dialogue:/m.test(t)) return 'ass';
    return 'srt';
  }
  function normCuesText(text) { return String(text || '').replace(/\r\n?/g, '\n').replace(/^\uFEFF/, ''); }
  function sortCues(cues) { cues.sort((a, b) => a.start - b.start); return cues; }
  function parseSrt(text) {
    const cues = [];
    const norm = normCuesText(text);
    for (const raw of norm.split(/\n{2,}/)) {
      const lines = raw.split('\n').map((x) => x.trimEnd());
      const ti = lines.findIndex((l) => l.indexOf('-->') !== -1);
      if (ti < 0) continue;
      const tm = lines[ti].match(/^\s*(.+?)\s*-->\s*(.+?)(?:\s+.*)?$/);
      if (!tm) continue;
      const start = parseTimestamp(tm[1]);
      const end = parseTimestamp(tm[2]);
      if (!isFinite(start) || !isFinite(end)) continue;
      const body = lines.slice(ti + 1).join('\n').replace(/\{\\[^}]*\}/g, '').replace(/<[^>]+>/g, '').trim();
      if (body) cues.push({ start: start, end: end, text: body });
    }
    return sortCues(cues);
  }
  function parseAss(text) {
    const cues = [];
    const norm = normCuesText(text);
    for (const line of norm.split('\n')) {
      const m = line.match(/^\s*Dialogue:\s*([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),(.*)$/);
      if (!m) continue;
      const start = parseTimestamp(m[2].trim());
      const end = parseTimestamp(m[3].trim());
      if (!isFinite(start) || !isFinite(end)) continue;
      const body = m[10].replace(/\{[^}]*\}/g, '').replace(/\\N/gi, '\n').replace(/\\n/gi, '\n').replace(/\\h/gi, ' ').trim();
      if (body) cues.push({ start: start, end: end, text: body });
    }
    return sortCues(cues);
  }
  function parseVtt(text) { return parseSrt(String(text || '').replace(/^\s*WEBVTT[^\n]*\n/i, '\n')); }
  function parseSubtitles(text, hint) {
    const format = detectSubtitleFormat(text, hint);
    const cues = format === 'ass' ? parseAss(text) : (format === 'vtt' ? parseVtt(text) : parseSrt(text));
    return { format: format, cues: cues };
  }
  function cueAt(cues, time) {
    if (!cues || !cues.length) return null;
    let lo = 0, hi = cues.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= time) { best = mid; lo = mid + 1; } else hi = mid - 1;
    }
    if (best < 0) return null;
    const c = cues[best];
    return time <= c.end ? c : null;
  }
  return {
    IMAGE_EXTENSIONS: IMAGE_EXTENSIONS, VIDEO_EXTENSIONS: VIDEO_EXTENSIONS, DIRECT_VIDEO_EXTENSIONS: DIRECT_VIDEO_EXTENSIONS,
    AUDIO_EXTENSIONS: AUDIO_EXTENSIONS, DIRECT_AUDIO_EXTENSIONS: DIRECT_AUDIO_EXTENSIONS, SUBTITLE_EXTENSIONS: SUBTITLE_EXTENSIONS,
    VIDEO_SPEEDS: VIDEO_SPEEDS, isVideoFile: isVideoFile, isAudioFile: isAudioFile, isDirectAudio: isDirectAudio, isMediaFile: isMediaFile,
    isDirectVideo: isDirectVideo, videoCodecIsDirect: videoCodecIsDirect, audioCodecIsDirect: audioCodecIsDirect, formatTime: formatTime,
    parseSubtitles: parseSubtitles, cueAt: cueAt, ZOOM_MIN: ZOOM_MIN, ZOOM_MAX: ZOOM_MAX, SLIDESHOW_MIN_MS: SLIDESHOW_MIN_MS,
    SLIDESHOW_MAX_MS: SLIDESHOW_MAX_MS, PREVIEW_PIXEL_THRESHOLD: PREVIEW_PIXEL_THRESHOLD, PREVIEW_BYTE_THRESHOLD: PREVIEW_BYTE_THRESHOLD,
    extOf: extOf, isImageFile: isImageFile, naturalCompare: naturalCompare, sortByName: sortByName, clamp: clamp, formatBytes: formatBytes,
    normalizeRotation: normalizeRotation, rotate: rotate, effectiveSize: effectiveSize, fitScale: fitScale, panLimit: panLimit, clampPan: clampPan,
    zoomAt: zoomAt, nextIndex: nextIndex, progressFraction: progressFraction, indexFromProgress: indexFromProgress, zoomPercent: zoomPercent,
    validateRename: validateRename, isValidSlideshowInterval: isValidSlideshowInterval, needsProgressivePreview: needsProgressivePreview,
    SORT_MODES: SORT_MODES, normalizeSortMode: normalizeSortMode, sortModeLabel: sortModeLabel, nextSortMode: nextSortMode,
    compareBySortMode: compareBySortMode, sortByMode: sortByMode, nameMatches: nameMatches, virtualWindow: virtualWindow,
    scrollTopToShow: scrollTopToShow, stickyFolderRows: stickyFolderRows, albumKey: albumKey, albumMerge: albumMerge, albumCollect: albumCollect,
    albumFilter: albumFilter, albumSort: albumSort, albumRemove: albumRemove, albumUpdatePath: albumUpdatePath, albumTrim: albumTrim,
    sideSearchShouldApply: sideSearchShouldApply, thumbShouldRetry: thumbShouldRetry, planTreeDataPrune: planTreeDataPrune,
  };
});
