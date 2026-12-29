/* 纯逻辑模块（不依赖 Node / DOM），主进程、渲染进程与单元测试共用 */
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
  /* WebView2 可直接播放（无需内置解码器）的容器：其余视频交给 ffmpeg 转封装/转码 */
  const DIRECT_VIDEO_EXTENSIONS = ['mp4', 'm4v', 'webm', 'mov', 'ogv'];
  const AUDIO_EXTENSIONS = ['mp3', 'flac', 'wav', 'm4a', 'm4b', 'aac', 'ogg', 'oga', 'opus', 'weba', 'wma', 'ape', 'aiff', 'aif', 'mka', 'amr', 'ac3', 'dts', 'mp2', 'wv', 'tak'];
  /* 浏览器原生可播的音频容器（其余如 wma/ape 等交给内置 ffmpeg 解码转 MP3） */
  const DIRECT_AUDIO_EXTENSIONS = ['mp3', 'flac', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'weba'];
  const SUBTITLE_EXTENSIONS = ['srt', 'ass', 'ssa', 'vtt'];
  const VIDEO_SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];
  const ZOOM_MIN = 0.02; // 2%
  const ZOOM_MAX = 64;   // 6400%
  const SLIDESHOW_MIN_MS = 2000;
  const SLIDESHOW_MAX_MS = 5000;

  function extOf(name) {
    const s = String(name == null ? '' : name);
    const i = s.lastIndexOf('.');
    if (i <= 0 || i === s.length - 1) return '';
    return s.slice(i + 1).toLowerCase();
  }

  function isImageFile(name) {
    return IMAGE_EXTENSIONS.indexOf(extOf(name)) !== -1;
  }

  function isVideoFile(name) {
    return VIDEO_EXTENSIONS.indexOf(extOf(name)) !== -1;
  }

  function isAudioFile(name) {
    return AUDIO_EXTENSIONS.indexOf(extOf(name)) !== -1;
  }

  function isDirectAudio(name) {
    return DIRECT_AUDIO_EXTENSIONS.indexOf(extOf(name)) !== -1;
  }

  function isMediaFile(name) {
    return isImageFile(name) || isVideoFile(name) || isAudioFile(name);
  }

  function isDirectVideo(name) {
    return DIRECT_VIDEO_EXTENSIONS.indexOf(extOf(name)) !== -1;
  }

  /* 容器内实际编码 fourcc 是否可交给浏览器直连解码（HEVC hvc1/hev1、mp4v 等一律 false → 转码） */
  function videoCodecIsDirect(codec) {
    return ['avc1', 'avc3', 'vp09', 'av01'].indexOf(String(codec || '').toLowerCase()) !== -1;
  }

  function audioCodecIsDirect(codec) {
    const c = String(codec || '').toLowerCase();
    return c === 'mp4a' || c === '.mp3' || c === 'opus' || c === 'flac';
  }

  function formatTime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const total = Math.floor(s);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const ss = total % 60;
    const mm = (h > 0 && m < 10 ? '0' : '') + m;
    const ss2 = (ss < 10 ? '0' : '') + ss;
    return h > 0 ? h + ':' + mm + ':' + ss2 : mm + ':' + ss2;
  }

  /* 自然排序：数字段按数值比较，大小写不敏感，最后用原始字符串兜底保证确定性 */
  function naturalCompare(a, b) {
    const sa = String(a == null ? '' : a);
    const sb = String(b == null ? '' : b);
    const ax = sa.toLowerCase();
    const bx = sb.toLowerCase();
    let i = 0;
    let j = 0;
    while (i < ax.length && j < bx.length) {
      const ca = ax.charCodeAt(i);
      const cb = bx.charCodeAt(j);
      const da = ca >= 48 && ca <= 57;
      const db = cb >= 48 && cb <= 57;
      if (da && db) {
        let i2 = i;
        while (i2 < ax.length && ax.charCodeAt(i2) >= 48 && ax.charCodeAt(i2) <= 57) i2++;
        let j2 = j;
        while (j2 < bx.length && bx.charCodeAt(j2) >= 48 && bx.charCodeAt(j2) <= 57) j2++;
        const na = ax.slice(i, i2).replace(/^0+(?=\d)/, '');
        const nb = bx.slice(j, j2).replace(/^0+(?=\d)/, '');
        // 先比数值长度，再比字典序，避免大数精度丢失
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

  function sortByName(items) {
    return items.slice().sort(function (x, y) { return naturalCompare(x.name, y.name); });
  }

  function clamp(v, lo, hi) {
    return Math.min(hi, Math.max(lo, v));
  }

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

  function rotate(rotation, delta) {
    return normalizeRotation((Number(rotation) || 0) + (Number(delta) || 0));
  }

  /* 旋转 90/270 度后，有效宽高互换 */
  function effectiveSize(width, height, rotation) {
    const r = normalizeRotation(rotation);
    return r % 180 === 0 ? { width: width, height: height } : { width: height, height: width };
  }

  /* 适应窗口的缩放比例（等比，包含旋转后的有效尺寸） */
  function fitScale(naturalW, naturalH, viewW, viewH, rotation) {
    if (!(naturalW > 0) || !(naturalH > 0) || !(viewW > 0) || !(viewH > 0)) return 1;
    const eff = effectiveSize(naturalW, naturalH, rotation || 0);
    const s = Math.min(viewW / eff.width, viewH / eff.height);
    return clamp(s, ZOOM_MIN, ZOOM_MAX);
  }

  function panLimit(effW, effH, scale, viewW, viewH) {
    return {
      x: Math.max(0, (effW * scale - viewW) / 2),
      y: Math.max(0, (effH * scale - viewH) / 2),
    };
  }

  function clampPan(panX, panY, effW, effH, scale, viewW, viewH) {
    const lim = panLimit(effW, effH, scale, viewW, viewH);
    return { x: clamp(panX, -lim.x, lim.x), y: clamp(panY, -lim.y, lim.y) };
  }

  /*
   * 以光标为锚点缩放。
   * 坐标系：cursorX/cursorY 是相对视口中心的偏移；panX/panY 是图片中心相对视口中心的偏移。
   * 屏幕坐标 = pan + scale * 图片内坐标，因此保持光标下的点不动：
   *   newPan = cursor - (cursor - pan) * (newScale / scale)
   */
  function zoomAt(state, nextScale, cursorX, cursorY, effW, effH, viewW, viewH) {
    const scale = clamp(nextScale, ZOOM_MIN, ZOOM_MAX);
    const ratio = scale / state.scale;
    let panX = cursorX - (cursorX - state.panX) * ratio;
    let panY = cursorY - (cursorY - state.panY) * ratio;
    const p = clampPan(panX, panY, effW, effH, scale, viewW, viewH);
    return { scale: scale, panX: p.x, panY: p.y };
  }

  /* 翻页：支持循环与边界夹取 */
  function nextIndex(index, total, step, wrap) {
    if (total <= 0) return -1;
    const st = step == null ? 1 : step;
    if (wrap === false) return clamp(index + st, 0, total - 1);
    return (((index + st) % total) + total) % total;
  }

  /* 进度条：普通模式为 (index+1)/total；幻灯片模式把当前间隔内的进度也算进来 */
  function progressFraction(params) {
    const total = params.total || 0;
    const index = params.index;
    if (total <= 0 || index < 0) return 0;
    const ss = params.slideshow;
    if (ss && ss.active && ss.intervalMs > 0) {
      const within = clamp(ss.elapsedMs / ss.intervalMs, 0, 1);
      return clamp((index + within) / total, 0, 1);
    }
    return clamp((index + 1) / total, 0, 1);
  }

  function indexFromProgress(fraction, total) {
    if (total <= 0) return -1;
    const f = clamp(fraction, 0, 0.999999);
    return clamp(Math.floor(f * total), 0, total - 1);
  }

  function zoomPercent(scale) {
    return Math.round(scale * 100);
  }

  const INVALID_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;
  const RESERVED_NAMES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

  function validateRename(oldName, rawNewName) {
    const newName = String(rawNewName == null ? '' : rawNewName).trim();
    if (!newName) return { ok: false, error: '文件名不能为空' };
    if (newName === oldName) return { ok: false, error: '新名称与原名称相同' };
    if (newName === '.' || newName === '..') return { ok: false, error: '文件名无效' };
    if (INVALID_NAME_CHARS.test(newName)) return { ok: false, error: '文件名不能包含 < > : " / \\ | ? *' };
    if (/[. ]$/.test(newName)) return { ok: false, error: '文件名不能以空格或点结尾' };
    if (RESERVED_NAMES.test(newName)) return { ok: false, error: '该名称为系统保留名称' };
    if (newName.length > 200) return { ok: false, error: '文件名过长' };
    if (!isMediaFile(newName)) return { ok: false, error: '新文件名必须保留图片、视频或音频扩展名（如 .png/.jpg/.mp4/.mkv/.mp3）' };
    return { ok: true, name: newName };
  }

  function isValidSlideshowInterval(ms) {
    return typeof ms === 'number' && isFinite(ms) && ms >= SLIDESHOW_MIN_MS && ms <= SLIDESHOW_MAX_MS;
  }

  /* 渐进加载判定：像素数或文件体积超过阈值时，先显示低清预览再换原图 */
  const PREVIEW_PIXEL_THRESHOLD = 20000000;   // 2000 万像素
  const PREVIEW_BYTE_THRESHOLD = 8 * 1024 * 1024; // 8MB

  function needsProgressivePreview(info) {
    const width = info && info.width > 0 ? info.width : 0;
    const height = info && info.height > 0 ? info.height : 0;
    const bytes = info && info.bytes > 0 ? info.bytes : 0;
    if (width && height) return width * height > PREVIEW_PIXEL_THRESHOLD || bytes > PREVIEW_BYTE_THRESHOLD;
    return bytes > PREVIEW_BYTE_THRESHOLD;
  }

  /* 虚拟列表：根据滚动位置计算需要渲染的行区间 [start, end)，单位 = 行（或项） */
  function virtualWindow(params) {
    const total = params.total || 0;
    if (total <= 0) return { start: 0, end: 0 };
    const rowH = params.rowH > 0 ? params.rowH : 1;
    const overscan = params.overscan > 0 ? params.overscan : 0;
    const scrollTop = Math.max(0, params.scrollTop || 0);
    const viewH = Math.max(0, params.viewH || 0);
    const start = clamp(Math.floor(scrollTop / rowH) - overscan, 0, total);
    const end = clamp(Math.ceil((scrollTop + viewH) / rowH) + overscan, 0, total);
    return { start: start, end: Math.max(start, end) };
  }

  /* 让第 index 行滚动到可见区域所需的最小 scrollTop 调整 */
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

  /* 播放列表吸顶目录链：给定 flat 行、树节点 parentKey、滚动位置，返回需吸顶的目录行索引（根→深）
     规则：取视口顶部对应行 topIndex；folder 取自身 key、image 取 folderKey、note 取 key 中 '|' 前目录 key；
     沿 parentKey 回溯到根得到祖先链，仅保留 flat 行索引 < topIndex（已滚出视口上方）的目录行。 */
  function stickyFolderRows(params) {
    const p = params || {};
    const flat = p.flat || [];
    const total = flat.length;
    if (!total) return [];
    const rowH = p.rowH > 0 ? p.rowH : 28;
    const padTop = p.padTop > 0 ? p.padTop : 0;
    const nodes = p.nodes;
    const getNode = (k) => {
      if (!k || !nodes) return null;
      if (typeof nodes.get === 'function') return nodes.get(k) || null;
      return Object.prototype.hasOwnProperty.call(nodes, k) ? nodes[k] : null;
    };
    const rawTop = Math.floor(Math.max(0, (p.scrollTop || 0) - padTop) / rowH);
    const topIndex = clamp(rawTop, 0, total - 1);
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
    let cur = dirKey;
    while (cur && !seen.has(cur)) {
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

  /* ===== 默认专辑（临时列表）纯逻辑（v2.5.0） ===== */
  /* 规范化路径键：统一斜杠、去尾部斜杠、小写 */
  function albumKey(p) {
    return String(p == null ? '' : p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  }

  /* 去重合并：已有条目保留原位置；新条目按 incoming 顺序追加到末尾 */
  function albumMerge(existing, incoming) {
    const out = Array.isArray(existing) ? existing.slice() : [];
    const seen = new Set();
    for (let i = 0; i < out.length; i++) {
      const it = out[i];
      if (it && it.path) seen.add(albumKey(it.path));
    }
    const inc = Array.isArray(incoming) ? incoming : [];
    for (let i = 0; i < inc.length; i++) {
      const it = inc[i];
      if (!it || !it.path) continue;
      const k = albumKey(it.path);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(it);
    }
    return out;
  }

  /* 收录：mode='folder' 追加整个目录 items；mode='file' 只追加 file 单项；统一带 folder 字段并按路径去重 */
  function albumCollect(existing, params) {
    const p = params || {};
    let incoming = [];
    if (p.mode === 'file') {
      if (p.file && p.file.path) {
        incoming = [Object.assign({}, p.file, { folder: p.file.folder || p.folder || '' })];
      }
    } else if (p.mode === 'folder') {
      const folder = p.folder || '';
      incoming = (p.items || []).filter(function (it) { return it && it.path; }).map(function (it) {
        return Object.assign({}, it, { folder: it.folder || folder });
      });
    }
    return albumMerge(existing, incoming);
  }

  /* 按文件名过滤（复用 nameMatches）；空查询返回副本 */
  function albumFilter(list, query) {
    const arr = Array.isArray(list) ? list : [];
    const q = String(query == null ? '' : query).trim();
    if (!q) return arr.slice();
    return arr.filter(function (it) { return !!it && nameMatches(it.name, q); });
  }

  /* 按当前排序模式重排专辑（返回新数组，不修改原数组） */
  function albumSort(list, sortMode) {
    return sortByMode(Array.isArray(list) ? list : [], sortMode);
  }

  /* 从专辑移除指定路径（返回新数组） */
  function albumRemove(list, path) {
    const k = albumKey(path);
    return (Array.isArray(list) ? list : []).filter(function (it) { return !it || albumKey(it.path) !== k; });
  }

  /* 搜索防抖：仅当 pending 记录时的标签仍为当前标签才允许 deferred 回调生效 */
  function sideSearchShouldApply(pendingTab, activeTab) {
    return !!pendingTab && pendingTab === activeTab;
  }

  /* 缩略图瞬时失败（503/网络抖动）只重试一次：attempt=0 且未 abort/取消 才重试 */
  function thumbShouldRetry(attempt, aborted, cancelled) {
    return attempt === 0 && !aborted && !cancelled;
  }

  /* 目录树已加载数据内存治理：仅可回收「loaded && 折叠 && 不在当前文件夹祖先链 && 非根」节点，
     超出 maxLoadedCollapsed 时按 lastAccessTick 从旧到新返回需清空数据的 key 列表 */
  function planTreeDataPrune(entries, maxLoadedCollapsed) {
    const arr = Array.isArray(entries) ? entries : [];
    const max = maxLoadedCollapsed >= 0 ? Math.floor(maxLoadedCollapsed) : 0;
    const candidates = [];
    for (let i = 0; i < arr.length; i++) {
      const e = arr[i];
      if (!e || !e.loaded) continue;
      if (e.isRoot || e.expanded || e.inCurrentChain) continue;
      candidates.push({ key: e.key, tick: Number(e.lastAccessTick) || 0, idx: i });
    }
    if (candidates.length <= max) return [];
    const excess = candidates.length - max;
    candidates.sort(function (a, b) { return (a.tick - b.tick) || (a.idx - b.idx); });
    return candidates.slice(0, excess).map(function (x) { return x.key; });
  }

  /* 专辑上限：超出丢弃最旧（队首）条目，返回保留尾部的新数组与丢弃数量 */
  function albumTrim(list, max) {
    const arr = Array.isArray(list) ? list : [];
    const m = max > 0 ? Math.floor(max) : 0;
    if (arr.length <= m) return { list: arr.slice(), dropped: 0 };
    return { list: arr.slice(arr.length - m), dropped: arr.length - m };
  }

  /* 重命名后按旧路径同步更新专辑条目（保留原 folder 等字段，应用新条目字段） */
  function albumUpdatePath(list, oldPath, newItem) {
    const k = albumKey(oldPath);
    const arr = Array.isArray(list) ? list : [];
    if (!newItem || !newItem.path) return arr.slice();
    return arr.map(function (it) {
      if (it && albumKey(it.path) === k) {
        const next = Object.assign({}, it, newItem);
        if (!next.folder) next.folder = it.folder || '';
        return next;
      }
      return it;
    });
  }

  /* 播放列表排序模式（名称/时间 × 升/降） */
  const SORT_MODES = [
    { id: 'name-asc', label: '名称 ↑' },
    { id: 'name-desc', label: '名称 ↓' },
    { id: 'time-desc', label: '时间（新→旧）' },
    { id: 'time-asc', label: '时间（旧→新）' },
  ];

  function normalizeSortMode(mode) {
    for (var i = 0; i < SORT_MODES.length; i++) if (SORT_MODES[i].id === mode) return mode;
    return 'name-asc';
  }

  function sortModeLabel(mode) {
    var id = normalizeSortMode(mode);
    for (var i = 0; i < SORT_MODES.length; i++) if (SORT_MODES[i].id === id) return SORT_MODES[i].label;
    return SORT_MODES[0].label;
  }

  function nextSortMode(mode) {
    var id = normalizeSortMode(mode);
    for (var i = 0; i < SORT_MODES.length; i++) {
      if (SORT_MODES[i].id === id) return SORT_MODES[(i + 1) % SORT_MODES.length].id;
    }
    return SORT_MODES[0].id;
  }

  /* 比较两个条目（{name, mtimeMs}）：名称用自然排序；时间相同/缺失时用名称兜底保证稳定 */
  function compareBySortMode(a, b, mode) {
    var id = normalizeSortMode(mode);
    var na = a && a.name != null ? a.name : '';
    var nb = b && b.name != null ? b.name : '';
    var ta = (a && Number.isFinite(a.mtimeMs)) ? a.mtimeMs : 0;
    var tb = (b && Number.isFinite(b.mtimeMs)) ? b.mtimeMs : 0;
    var nameCmp = naturalCompare(na, nb);
    if (id === 'name-asc') return nameCmp;
    if (id === 'name-desc') return nameCmp === 0 ? 0 : -nameCmp;
    if (id === 'time-desc') return tb !== ta ? (tb > ta ? 1 : -1) : nameCmp;
    if (id === 'time-asc') return ta !== tb ? (ta > tb ? 1 : -1) : nameCmp;
    return nameCmp;
  }

  function sortByMode(items, mode) {
    return items.slice().sort(function (x, y) { return compareBySortMode(x, y, mode); });
  }

  /* 搜索匹配：名称包含关键词（大小写不敏感） */
  function nameMatches(name, query) {
    if (!query) return true;
    return String(name == null ? '' : name).toLowerCase().indexOf(String(query).toLowerCase()) !== -1;
  }


  /* ================= 字幕解析（SRT / ASS / SSA / WebVTT） ================= */
  function parseTimestamp(hms) {
    const m = String(hms || '').trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})(?:[.,](\d{1,3}))?$/);
    if (!m) return NaN;
    const h = m[1] ? Number(m[1]) : 0;
    const mm = Number(m[2]);
    const ss = Number(m[3]);
    let frac = 0;
    if (m[4]) frac = Number(('0.' + m[4]));
    return h * 3600 + mm * 60 + ss + frac;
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

  function parseSrt(text) {
    const cues = [];
    const norm = String(text || '').replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
    const blocks = norm.split(/\n{2,}/);
    for (const raw of blocks) {
      const lines = raw.split('\n').map((x) => x.trimEnd());
      let ti = -1;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].indexOf('-->') !== -1) { ti = i; break; }
      }
      if (ti < 0) continue;
      const tm = lines[ti].match(/^\s*(.+?)\s*-->\s*(.+?)(?:\s+.*)?$/);
      if (!tm) continue;
      const start = parseTimestamp(tm[1]);
      const end = parseTimestamp(tm[2]);
      if (!isFinite(start) || !isFinite(end)) continue;
      const body = lines.slice(ti + 1).join('\n').replace(/\{\\[^}]*\}/g, '').replace(/<[^>]+>/g, '').trim();
      if (!body) continue;
      cues.push({ start: start, end: end, text: body });
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  function parseAss(text) {
    const cues = [];
    const norm = String(text || '').replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '');
    const lines = norm.split('\n');
    for (const line of lines) {
      const m = line.match(/^\s*Dialogue:\s*([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),([^,]*),(.*)$/);
      if (!m) continue;
      const start = parseTimestamp(m[2].trim());
      const end = parseTimestamp(m[3].trim());
      if (!isFinite(start) || !isFinite(end)) continue;
      let body = m[10]
        .replace(/\{[^}]*\}/g, '')
        .replace(/\\N/gi, '\n')
        .replace(/\\n/gi, '\n')
        .replace(/\\h/gi, ' ')
        .trim();
      if (!body) continue;
      cues.push({ start: start, end: end, text: body });
    }
    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  function parseVtt(text) {
    return parseSrt(String(text || '').replace(/^\s*WEBVTT[^\n]*\n/i, '\n'));
  }

  function parseSubtitles(text, hint) {
    const format = detectSubtitleFormat(text, hint);
    let cues;
    if (format === 'ass') cues = parseAss(text);
    else if (format === 'vtt') cues = parseVtt(text);
    else cues = parseSrt(text);
    return { format: format, cues: cues };
  }

  /* 找到 time 时刻应显示的字幕；无匹配返回 null */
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
    IMAGE_EXTENSIONS: IMAGE_EXTENSIONS,
    VIDEO_EXTENSIONS: VIDEO_EXTENSIONS,
    DIRECT_VIDEO_EXTENSIONS: DIRECT_VIDEO_EXTENSIONS,
    AUDIO_EXTENSIONS: AUDIO_EXTENSIONS,
    DIRECT_AUDIO_EXTENSIONS: DIRECT_AUDIO_EXTENSIONS,
    SUBTITLE_EXTENSIONS: SUBTITLE_EXTENSIONS,
    VIDEO_SPEEDS: VIDEO_SPEEDS,
    isVideoFile: isVideoFile,
    isAudioFile: isAudioFile,
    isDirectAudio: isDirectAudio,
    isMediaFile: isMediaFile,
    isDirectVideo: isDirectVideo,
    videoCodecIsDirect: videoCodecIsDirect,
    audioCodecIsDirect: audioCodecIsDirect,
    formatTime: formatTime,
    parseSubtitles: parseSubtitles,
    cueAt: cueAt,
    ZOOM_MIN: ZOOM_MIN,
    ZOOM_MAX: ZOOM_MAX,
    SLIDESHOW_MIN_MS: SLIDESHOW_MIN_MS,
    SLIDESHOW_MAX_MS: SLIDESHOW_MAX_MS,
    PREVIEW_PIXEL_THRESHOLD: PREVIEW_PIXEL_THRESHOLD,
    PREVIEW_BYTE_THRESHOLD: PREVIEW_BYTE_THRESHOLD,
    extOf: extOf,
    isImageFile: isImageFile,
    naturalCompare: naturalCompare,
    sortByName: sortByName,
    clamp: clamp,
    formatBytes: formatBytes,
    normalizeRotation: normalizeRotation,
    rotate: rotate,
    effectiveSize: effectiveSize,
    fitScale: fitScale,
    panLimit: panLimit,
    clampPan: clampPan,
    zoomAt: zoomAt,
    nextIndex: nextIndex,
    progressFraction: progressFraction,
    indexFromProgress: indexFromProgress,
    zoomPercent: zoomPercent,
    validateRename: validateRename,
    isValidSlideshowInterval: isValidSlideshowInterval,
    needsProgressivePreview: needsProgressivePreview,
    SORT_MODES: SORT_MODES,
    normalizeSortMode: normalizeSortMode,
    sortModeLabel: sortModeLabel,
    nextSortMode: nextSortMode,
    compareBySortMode: compareBySortMode,
    sortByMode: sortByMode,
    nameMatches: nameMatches,
    virtualWindow: virtualWindow,
    scrollTopToShow: scrollTopToShow,
    stickyFolderRows: stickyFolderRows,
    albumKey: albumKey,
    albumMerge: albumMerge,
    albumCollect: albumCollect,
    albumFilter: albumFilter,
    albumSort: albumSort,
    albumRemove: albumRemove,
    albumUpdatePath: albumUpdatePath,
    albumTrim: albumTrim,
    sideSearchShouldApply: sideSearchShouldApply,
    thumbShouldRetry: thumbShouldRetry,
    planTreeDataPrune: planTreeDataPrune,
  };
});
