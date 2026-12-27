'use strict';

/*
 * 性能 / 稳定性基准（由 main.js 在 --perf 模式下调用）
 * 数据来自 scripts/generate-perf-data.js（test/.perf-data）
 * 结果写入 docs/perf-<label>.json，其中 label 取自环境变量 POT_PERF_LABEL（默认 latest）。
 * 脚本同时兼容优化前（baseline）与优化后的渲染进程：新钩子（stats/waitContent）存在则用，否则走回退路径。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const J = (v) => JSON.stringify(v);
const round = (v, d) => (v == null || Number.isNaN(v) ? v : +Number(v).toFixed(d == null ? 1 : d));

async function runPerf({ app, win, projectDir, processStart }) {
  const dataRoot = process.env.POT_PERF_DIR ? path.resolve(process.env.POT_PERF_DIR) : path.join(projectDir, 'test', '.perf-data');
  const manifestPath = path.join(dataRoot, '.manifest.json');
  if (!fs.existsSync(manifestPath)) {
    console.error('PERF_ERROR 缺少测试数据，请先运行：node scripts/generate-perf-data.js');
    return 1;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const many = manifest.paths.many;
  const large = manifest.paths.large;
  const corrupt = manifest.paths.corrupt;
  const empty = manifest.paths.empty;
  const longDir = manifest.paths.longDir;
  const docsDir = process.env.POT_PERF_OUT_DIR ? path.resolve(process.env.POT_PERF_OUT_DIR) : path.join(projectDir, 'docs');
  fs.mkdirSync(docsDir, { recursive: true });
  const label = process.env.POT_PERF_LABEL || 'latest';

  const exec = (code) => win.webContents.executeJavaScript(code, true);
  let snap;
  try {
    snap = () => exec('window.__pot.snapshot()');
  } catch (e) { /* ignore */ }
  const waitImage = (timeout) => Promise.race([
    exec('window.__pot.waitImage()'),
    sleep(timeout || 30000).then(() => { throw new Error('waitImage timeout'); }),
  ]);

  const consoleErrors = [];
  win.webContents.on('console-message', (event, ...rest) => {
    let level;
    let message;
    if (rest.length === 1 && rest[0] && typeof rest[0] === 'object') { level = rest[0].level; message = rest[0].message; }
    else { level = rest[0]; message = rest[1]; }
    if (level === 3 || level === 'error') consoleErrors.push(String(message));
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    consoleErrors.push('RENDER_GONE ' + JSON.stringify(details));
  });

  function appMetrics() {
    const ms = app.getAppMetrics();
    let ws = 0, priv = 0;
    for (const m of ms) {
      const mem = m.memory || {};
      ws += mem.workingSetSize || 0;
      priv += mem.privateBytes || 0;
    }
    return { appWorkingSetMB: round(ws / 1024, 1), appPrivateMB: round(priv / 1024, 1), processCount: ms.length };
  }

  async function jsHeapMB(force) {
    try {
      return await exec(`(async () => { try { if (${force ? 'true' : 'false'} && typeof gc === 'function') { gc(); await new Promise(r => setTimeout(r, 80)); } return performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(2) : null; } catch (e) { return null; } })()`);
    } catch (e) { return null; }
  }

  async function mem() {
    const a = appMetrics();
    const h = await jsHeapMB(true);
    return Object.assign({ jsHeapMB: h }, a);
  }

  async function getStats() {
    try { return await exec(`typeof window.__pot.stats === 'function' ? window.__pot.stats() : null`); } catch (e) { return null; }
  }

  const result = {
    meta: {
      label: label,
      time: new Date().toISOString(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform + ' ' + os.release(),
      cpu: (os.cpus()[0] && os.cpus()[0].model || '').trim(),
      cpuCount: os.cpus().length,
      totalMemGB: round(os.totalmem() / 1073741824, 1),
      freeMemGB: round(os.freemem() / 1073741824, 1),
      manyCount: manifest.manyCount,
      dataRoot: dataRoot,
    },
    metrics: {},
    checks: [],
  };

  function check(name, pass, detail) {
    result.checks.push({ name: name, pass: !!pass, detail: detail === undefined ? null : detail });
    console.log('PERF_CHECK ' + (pass ? 'PASS' : 'FAIL') + ' ' + name + (detail !== undefined ? ' :: ' + J(detail) : ''));
  }

  const ONLY = (process.env.POT_PERF_GROUPS || '').split(',').map((s) => s.trim()).filter(Boolean);

  async function group(name, fn) {
    if (ONLY.length && ONLY.indexOf(name) === -1) return;
    const t0 = Date.now();
    try {
      result.metrics[name] = await fn();
      console.log('PERF_GROUP ' + name + ' done in ' + (Date.now() - t0) + 'ms :: ' + J(result.metrics[name]));
    } catch (err) {
      result.metrics[name] = { error: err && err.message ? err.message : String(err) };
      console.log('PERF_GROUP ' + name + ' ERROR ' + (err && err.stack ? err.stack : err));
    }
  }

  /* 0. 启动就绪耗时 */
  await group('startup', async () => {
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      try { const s = await snap(); if (s && s.ready) break; } catch (e) { /* ignore */ }
      await sleep(15);
    }
    const s = await snap();
    return { toReadyMs: Date.now() - processStart, windowStage: s.stageW + 'x' + s.stageH };
  });

  await group('memory_idle', async () => {
    await sleep(250);
    return await mem();
  });

  /* 1. 打开 1200 张的大目录（3 次取中位数，降低环境抖动） */
  await group('open_many', async () => {
    const runs = [];
    let lastSnap = null;
    let lastDom = 0;
    for (let r = 0; r < 3; r++) {
      const t0 = Date.now();
      await exec('window.__pot.openFolder(' + J(many) + ')');
      await waitImage(30000);
      const ms = Date.now() - t0;
      const s = await snap();
      const domNodes = await exec('document.getElementsByTagName("*").length');
      runs.push({ ms: ms, domNodes: domNodes, playlistRenderedRows: s.playlistCount, count: s.count, items: s.items });
      lastSnap = s;
      lastDom = domNodes;
      await sleep(120);
    }
    const sorted = runs.map((x) => x.ms).slice().sort((x, y) => x - y);
    const medianMs = sorted[1];
    const pick = runs.find((x) => x.ms === medianMs) || runs[1];
    const m = await mem();
    return {
      openMs: pick.ms,
      openMsRuns: runs.map((x) => x.ms),
      count: lastSnap.count,
      orderOk: lastSnap.items[0] === 'img-0001.png' && lastSnap.items[lastSnap.items.length - 1] === 'img-1200.png',
      playlistRenderedRows: lastSnap.playlistCount,
      gridRenderedCells: lastSnap.gridCells,
      domNodes: lastDom,
      jsHeapMB: m.jsHeapMB,
      appWorkingSetMB: m.appWorkingSetMB,
    };
  });

  /* 2. 播放列表虚拟滚动验证（滚动到底部并点击最后一项） */
  await group('playlist_virtual', async () => {
    const r = await exec(`(async () => {
      const wrap = document.getElementById('playlist-wrap') || document.getElementById('playlist').parentElement;
      const list = document.getElementById('playlist');
      const rowsInitial = list.querySelectorAll('.pl-item').length;
      wrap.scrollTop = wrap.scrollHeight;
      wrap.dispatchEvent(new Event('scroll'));
      await new Promise(r => setTimeout(r, 180));
      const rowsAfter = list.querySelectorAll('.pl-item').length;
      const last = list.querySelector('.pl-item[data-index="1199"]');
      let clicked = false;
      if (last) { last.click(); clicked = true; }
      return { rowsInitial, rowsAfter, hasLastAfterScroll: !!last, clicked };
    })()`);
    await waitImage(30000).catch(() => {});
    const s = await snap();
    const out = {
      rowsInitial: r.rowsInitial,
      rowsAfterScroll: r.rowsAfter,
      hasLastAfterScroll: r.hasLastAfterScroll,
      indexAfterClickLast: s.index,
      nameAfterClickLast: s.name,
      totalCount: s.count,
    };
    out.virtualized = r.rowsInitial < s.count / 2;
    check('playlist_virtualized', out.virtualized && r.hasLastAfterScroll && s.index === 1199, { rowsInitial: r.rowsInitial, count: s.count, indexAfterClick: s.index });
    return out;
  });

  /* 3. 顺序切换 60 张（冷 / 温） */
  const switchScript = (n) => `(async () => {
    window.__pot.loadImage(0); await window.__pot.waitImage();
    let sum = 0, worst = 0, worstIdx = 0;
    const t0 = performance.now();
    for (let k = 0; k < ${n}; k++) {
      const t = performance.now();
      window.__pot.cmd('next');
      await window.__pot.waitImage();
      const d = performance.now() - t;
      sum += d; if (d > worst) { worst = d; worstIdx = k; }
    }
    const total = performance.now() - t0;
    return { totalMs: +total.toFixed(1), avgMs: +(total / ${n}).toFixed(2), worstMs: +worst.toFixed(1), worstIdx, n: ${n} };
  })()`;

  await group('switch_seq_cold', async () => {
    const runs = [];
    for (let k = 0; k < 3; k++) runs.push(await exec(switchScript(60)));
    const pick = runs.slice().sort((x, y) => x.avgMs - y.avgMs)[1] || runs[1];
    const st = await getStats();
    const m = await mem();
    return Object.assign({}, pick, { runs: runs.map((x) => ({ avgMs: x.avgMs, worstMs: x.worstMs })), stats: st, jsHeapMB: m.jsHeapMB, appWorkingSetMB: m.appWorkingSetMB });
  });

  await group('switch_seq_warm', async () => {
    const runs = [];
    for (let k = 0; k < 3; k++) runs.push(await exec(switchScript(60)));
    const pick = runs.slice().sort((x, y) => x.avgMs - y.avgMs)[1] || runs[1];
    const st = await getStats();
    return Object.assign({}, pick, { runs: runs.map((x) => ({ avgMs: x.avgMs, worstMs: x.worstMs })), stats: st });
  });

  /* 4. 随机切换 40 张（3 次取中位数） */
  await group('switch_random', async () => {
    const randomScript = `(async () => {
      const N = window.__pot.snapshot().count;
      let seed = 42; const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
      let sum = 0, worst = 0; const n = 40;
      const t0 = performance.now();
      for (let k = 0; k < n; k++) {
        const idx = Math.floor(rand() * N);
        const t = performance.now();
        window.__pot.loadImage(idx);
        await window.__pot.waitImage();
        const d = performance.now() - t; sum += d; if (d > worst) worst = d;
      }
      return { totalMs: +(performance.now() - t0).toFixed(1), avgMs: +(sum / n).toFixed(2), worstMs: +worst.toFixed(1), n };
    })()`;
    const runs = [];
    for (let k = 0; k < 3; k++) runs.push(await exec(randomScript));
    const pick = runs.slice().sort((x, y) => x.avgMs - y.avgMs)[1] || runs[1];
    const st = await getStats();
    return Object.assign({}, pick, { runs: runs.map((x) => ({ avgMs: x.avgMs, worstMs: x.worstMs })), stats: st });
  });

  /* 5. 超大图：8000x6000 首次内容时间 / 完整解码时间 / 内存 */
  await group('large_image', async () => {
    await exec('window.__pot.openFolder(' + J(large) + ')');
    await waitImage(30000);
    const s = await snap();
    const hugeIdx = s.items.indexOf('huge-8000x6000.png');
    const measure = (warmLabel) => exec(`(async () => {
      const idx = ${hugeIdx};
      window.__pot.loadImage(0); await window.__pot.waitImage();
      const t0 = performance.now();
      window.__pot.loadImage(idx);
      let firstMs = null;
      const hasWaitContent = typeof window.__pot.waitContent === 'function';
      if (hasWaitContent) { await window.__pot.waitContent(); firstMs = performance.now() - t0; }
      const img = await window.__pot.waitImage();
      const fullMs = performance.now() - t0;
      const s = window.__pot.snapshot();
      return {
        firstContentMs: firstMs === null ? +fullMs.toFixed(1) : +firstMs.toFixed(1),
        firstFromPreviewApi: hasWaitContent,
        fullMs: +fullMs.toFixed(1),
        ok: !!img.ok, w: img.width, h: img.height,
        previewVisibleAtSnapshot: !!s.previewVisible,
      };
    })()`);
    const cold = await measure('cold');
    await sleep(250);
    const memCold = await mem();
    const warm = await measure('warm');
    const st = await getStats();
    const memWarm = await mem();
    return {
      folderItems: s.items,
      hugeIdx: hugeIdx,
      coldFirstContentMs: cold.firstContentMs,
      coldFullMs: cold.fullMs,
      coldOk: cold.ok,
      warmFirstContentMs: warm.firstContentMs,
      warmFullMs: warm.fullMs,
      warmOk: warm.ok,
      dims: cold.w + 'x' + cold.h,
      jsHeapMBAfterCold: memCold.jsHeapMB,
      appWorkingSetMBAfterCold: memCold.appWorkingSetMB,
      appWorkingSetMBAfterWarm: memWarm.appWorkingSetMB,
      stats: st,
    };
  });

  /* 6. 超大图上的缩放 / 滚轮 / 拖动 */
  await group('zoom_pan_huge', async () => {
    const r = await exec(`(async () => {
      window.__pot.cmd('actual');
      const t0 = performance.now();
      for (let i = 0; i < 20; i++) { window.__pot.cmd('zoomIn'); window.__pot.cmd('zoomOut'); }
      const zoom40Ms = performance.now() - t0;
      const t1 = performance.now();
      for (let i = 0; i < 20; i++) { window.__pot.wheel(i % 2 === 0 ? -120 : 120); }
      const wheel20Ms = performance.now() - t1;
      window.__pot.cmd('actual');
      const t2 = performance.now();
      for (let i = 0; i < 10; i++) { await window.__pot.drag(60, 30); await window.__pot.drag(-60, -30); }
      const dragElapsed = performance.now() - t2;
      window.__pot.cmd('fit');
      const t3 = performance.now(); let frames = 0;
      await new Promise(res => { const tick = () => { frames++; if (performance.now() - t3 < 500) requestAnimationFrame(tick); else res(); }; requestAnimationFrame(tick); });
      const rafFps = frames / ((performance.now() - t3) / 1000);
      return {
        zoom40OpsMs: +zoom40Ms.toFixed(2), perZoomOpMs: +(zoom40Ms / 40).toFixed(3),
        wheel20OpsMs: +wheel20Ms.toFixed(2), perWheelOpMs: +(wheel20Ms / 20).toFixed(3),
        drag20SeqMs: +dragElapsed.toFixed(1), dragWorkMs: +(dragElapsed - 20 * 75).toFixed(1),
        rafFps: +rafFps.toFixed(1),
      };
    })()`);
    return r;
  });

  /* 7. 大网格：1200 张缩略图 */
  await group('grid_many', async () => {
    await exec('window.__pot.openFolder(' + J(many) + ')');
    await waitImage(30000);
    const r = await exec(`(async () => {
      const grid = document.getElementById('grid-list');
      const countCells = () => grid.querySelectorAll('.grid-cell').length;
      const countImgs = () => grid.querySelectorAll('img').length;
      const countDone = () => Array.from(grid.querySelectorAll('img')).filter(im => im.complete && im.naturalWidth > 0).length;
      const waitDone = async (minCount, timeout) => {
        const start = performance.now();
        while (performance.now() - start < timeout) {
          if (countDone() >= Math.min(minCount, countImgs())) return +(performance.now() - start).toFixed(1);
          await new Promise(r => setTimeout(r, 25));
        }
        return null;
      };
      const t0 = performance.now();
      window.__pot.cmd('toggleGrid');
      const renderMs = performance.now() - t0;
      const firstThumbsMs = await waitDone(12, 5000);
      const firstDone = countDone();
      const cellsInitial = countCells();
      const imgsInitial = countImgs();
      const domNodesInitial = document.getElementsByTagName('*').length;
      const scrollHeight = grid.scrollHeight;
      // 依次滚动到 25% / 50% / 75% / 100%
      const stops = [];
      let maxCells = cellsInitial;
      for (const frac of [0.25, 0.5, 0.75, 1]) {
        const t1 = performance.now();
        grid.scrollTop = Math.max(0, Math.floor((grid.scrollHeight - grid.clientHeight) * frac));
        grid.dispatchEvent(new Event('scroll'));
        await new Promise(r => setTimeout(r, 60));
        const tScroll = performance.now() - t1;
        const waitMs = await waitDone(10, 4000);
        maxCells = Math.max(maxCells, countCells());
        stops.push({ frac, scrollMs: +tScroll.toFixed(1), thumbsMs: waitMs, cells: countCells(), imgs: countImgs(), done: countDone() });
      }
      // 底部最后一项
      const lastCell = grid.querySelector('.grid-cell[data-index="1199"]') || grid.querySelector('.grid-cell:last-child');
      const lastIdx = lastCell ? Number(lastCell.dataset.index) : -1;
      let lastLoaded = false;
      if (lastCell) {
        const im = lastCell.querySelector('img');
        if (im) {
          const start = performance.now();
          while (performance.now() - start < 3000) {
            if (im.complete && im.naturalWidth > 0) { lastLoaded = true; break; }
            await new Promise(r => setTimeout(r, 30));
          }
        }
      }
      const cellsAtBottom = countCells();
      const domNodesBottom = document.getElementsByTagName('*').length;
      const s = window.__pot.snapshot();
      return {
        renderMs: +renderMs.toFixed(1),
        firstThumbsMs: firstThumbsMs,
        firstDone: firstDone,
        cellsInitial, imgsInitial, domNodesInitial,
        scrollHeight,
        stops, maxCells,
        cellsAtBottom, domNodesBottom,
        lastIdx, lastLoaded,
        snapshotGridCells: s.gridCells,
      };
    })()`);
    const m = await mem();
    const st = await getStats();
    Object.assign(r, { jsHeapMB: m.jsHeapMB, appWorkingSetMB: m.appWorkingSetMB, stats: st });
    check('grid_virtualized', r.maxCells < 400 && r.cellsInitial < 400 && r.lastIdx === 1199 && r.lastLoaded === true, { cellsInitial: r.cellsInitial, maxCells: r.maxCells, lastIdx: r.lastIdx, lastLoaded: r.lastLoaded });
    // 退出网格回单图
    await exec('window.__pot.cmd("toggleGrid")').catch(() => {});
    await sleep(120);
    return r;
  });

  /* 7.5 网格浏览之后再切换图片（检测大网格遗留 DOM/解码任务对后续切换的影响） */
  await group('post_grid_switch', async () => {
    const r = await exec(`(async () => {
      const many = ${J(many)};
      await window.__pot.openFolder(many); await window.__pot.waitImage();
      const before = [];
      for (let k = 0; k < 8; k++) { const t = performance.now(); window.__pot.cmd('next'); await window.__pot.waitImage(); before.push(+(performance.now() - t).toFixed(1)); }
      window.__pot.cmd('toggleGrid'); await new Promise(r => setTimeout(r, 300));
      const g = document.getElementById('grid-list');
      g.scrollTop = g.scrollHeight; g.dispatchEvent(new Event('scroll')); await new Promise(r => setTimeout(r, 700));
      const gridCellsLeft = g.querySelectorAll('.grid-cell').length;
      window.__pot.cmd('toggleGrid'); await new Promise(r => setTimeout(r, 150));
      const after = [];
      for (let k = 0; k < 8; k++) { const t = performance.now(); window.__pot.cmd('next'); await window.__pot.waitImage(); after.push(+(performance.now() - t).toFixed(1)); }
      const avg = (a) => +(a.reduce((x, y) => x + y, 0) / a.length).toFixed(1);
      return { beforeMs: before, afterMs: after, beforeAvgMs: avg(before), afterAvgMs: avg(after), gridCellsLeft };
    })()`);
    return r;
  });

  /* 7.4 微基准分解：直接调用 IPC 看主进程目录读取成本、搜索过滤、缓存命中切换 */
  await group('micro_profile', async () => {
    const r = await exec(`(async () => {
      const api = window.potApi;
      const many = ${J(many)};
      const out = {};
      const t = async (fn, n) => { const t0 = performance.now(); for (let i = 0; i < n; i++) await fn(); return +((performance.now() - t0) / n).toFixed(2); };
      out.listImagesManyMs = [];
      for (let i = 0; i < 5; i++) { const t0 = performance.now(); await api.listImages(many); out.listImagesManyMs.push(+(performance.now() - t0).toFixed(2)); }
      out.listChildrenManyMs = [];
      for (let i = 0; i < 3; i++) { const t0 = performance.now(); await api.listChildren(many); out.listChildrenManyMs.push(+(performance.now() - t0).toFixed(2)); }
      out.probeAvgMs = await t(() => api.probeImage(many + '\\img-0001.png'), 10);
      await window.__pot.openFolder(many); await window.__pot.waitImage();
      const t1 = performance.now(); window.__pot.treeSetSearch('img-1'); const t2 = performance.now(); window.__pot.treeSetSearch(''); const t3 = performance.now();
      out.searchFilterMs = +(t2 - t1).toFixed(2); out.searchClearMs = +(t3 - t2).toFixed(2);
      out.fetchHugeMs = [];
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        const res = await fetch(api.fileUrl(${J(path.join(large, 'huge-8000x6000.png'))}));
        const buf = await res.arrayBuffer();
        out.fetchHugeMs.push(+(performance.now() - t0).toFixed(1));
        out.hugeBytes = buf.byteLength;
      }
      let sum = 0; const n = 60;
      for (let k = 0; k < n; k++) { const t0 = performance.now(); window.__pot.loadImage(k % 50); await window.__pot.waitImage(); sum += performance.now() - t0; }
      out.switchWarmAvgMs = +(sum / n).toFixed(2);
      return out;
    })()`);
    return r;
  });

  /* 7.6 长列表滚动定位（1200 张列表，点击/键盘切到第 90 张后选中行保持可视、不跳回顶部） */
  await group('long_list_scroll', async () => {
    const r = await exec(`(async () => {
      const many = ${J(many)};
      const wrap = document.getElementById('playlist-wrap');
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      await window.__pot.openFolder(many);
      await window.__pot.waitImage();
      await sleep(150);
      const view = () => {
        const vh = wrap.clientHeight;
        const rect = wrap.getBoundingClientRect();
        const cur = wrap.querySelector('.pl-item.current');
        const curRect = cur ? cur.getBoundingClientRect() : null;
        return {
          scrollTop: Math.round(wrap.scrollTop),
          scrollHeight: wrap.scrollHeight,
          vh,
          currentIndex: cur ? Number(cur.dataset.index) : -1,
          currentVisible: !!(curRect && curRect.top >= rect.top - 1 && curRect.bottom <= rect.bottom + 1),
          renderedRows: wrap.querySelectorAll('.pl-item').length,
        };
      };
      const out = {};
      /* 1) 滚动到第 90 张附近（index 89），点击之 */
      const row90 = 4 + (1 + 89) * 28;
      wrap.scrollTop = Math.max(0, row90 - 220);
      wrap.dispatchEvent(new Event('scroll'));
      await sleep(180);
      out.beforeClick = view();
      out.beforeState = { currentRowIndex: window.__pot.tree().currentRowIndex, index: window.__pot.snapshot().index };
      let el = wrap.querySelector('.pl-item[data-index="89"]');
      out.found90 = !!el;
      if (el) el.click();
      out.immediateAfterClick = Object.assign(view(), { currentRowIndex: window.__pot.tree().currentRowIndex, index: window.__pot.snapshot().index });
      await window.__pot.waitImage();
      await sleep(260);
      out.afterClick90 = Object.assign(view(), { currentRowIndex: window.__pot.tree().currentRowIndex });
      out.snap90 = window.__pot.snapshot().index;
      /* 2) 键盘向右切到 91，再 End 到最后一张，再 Home */
      window.__pot.key('ArrowRight');
      await window.__pot.waitImage();
      await sleep(200);
      out.afterArrowRight = view();
      window.__pot.key('End');
      await window.__pot.waitImage();
      await sleep(220);
      out.afterEnd = view();
      window.__pot.key('Home');
      await window.__pot.waitImage();
      await sleep(220);
      out.afterHome = view();
      /* 3) 网格视图来回：网格中点击第 90 张 → 回单图后列表当前行保持可视 */
      window.__pot.cmd('toggleGrid');
      await sleep(260);
      window.__pot.clickGrid(89);
      await window.__pot.waitImage();
      await sleep(160);
      out.gridIndex = window.__pot.snapshot().index;
      window.__pot.cmd('toggleGrid');
      await sleep(240);
      out.afterGridBack = view();
      return out;
    })()`);
    const ok = !!(r && !r.error)
      && r.found90 === true
      && r.afterClick90 && r.afterClick90.currentIndex === 89 && r.afterClick90.currentVisible === true && r.afterClick90.scrollTop >= r.beforeClick.scrollTop - 50
      && r.afterArrowRight && r.afterArrowRight.currentIndex === 90 && r.afterArrowRight.currentVisible === true
      && r.afterEnd && r.afterEnd.currentIndex === 1199 && r.afterEnd.currentVisible === true && r.afterEnd.scrollTop > 10000
      && r.afterHome && r.afterHome.currentIndex === 0 && r.afterHome.currentVisible === true && r.afterHome.scrollTop < r.afterEnd.scrollTop - 5000
      && r.gridIndex === 89 && r.afterGridBack && r.afterGridBack.currentIndex === 89 && r.afterGridBack.currentVisible === true;
    check('long_list_scroll_anchor', ok, r && !r.error ? {
      beforeScrollTop: r.beforeClick.scrollTop, afterClick90: r.afterClick90, afterArrowRight: r.afterArrowRight,
      afterEnd: r.afterEnd, afterHome: r.afterHome, gridIndex: r.gridIndex, afterGridBack: r.afterGridBack,
    } : r);
    return r;
  });

  /* 8. 内存压力：反复开关大目录 + 快速切换 + 网格滚动，观察内存是否持续增长 & 缓存是否受限 */
  const stressRound = (roundIdx, switches) => exec(`(async () => {
    const tm = {};
    let t = performance.now();
    await window.__pot.openFolder(${J(many)}); await window.__pot.waitImage(); tm.openMany1 = +(performance.now() - t).toFixed(0);
    t = performance.now();
    await window.__pot.openFolder(${J(large)}); await window.__pot.waitImage(); tm.openLarge = +(performance.now() - t).toFixed(0);
    t = performance.now();
    await window.__pot.openFolder(${J(many)}); await window.__pot.waitImage(); tm.openMany2 = +(performance.now() - t).toFixed(0);
    t = performance.now();
    for (let k = 0; k < ${switches}; k++) { window.__pot.loadImage((k * 37 + ${roundIdx * 11}) % 1200); await window.__pot.waitImage(); }
    tm.switches = +(performance.now() - t).toFixed(0);
    t = performance.now();
    window.__pot.cmd('toggleGrid'); await new Promise(r => setTimeout(r, 300));
    const g = document.getElementById('grid-list');
    g.scrollTop = Math.floor(g.scrollHeight * 0.5); g.dispatchEvent(new Event('scroll')); await new Promise(r => setTimeout(r, 350));
    g.scrollTop = g.scrollHeight; g.dispatchEvent(new Event('scroll')); await new Promise(r => setTimeout(r, 350));
    window.__pot.cmd('toggleGrid'); await new Promise(r => setTimeout(r, 150));
    tm.gridCycle = +(performance.now() - t).toFixed(0);
    return tm;
  })()`);

  await group('memory_stress', async () => {
    const rounds = [];
    for (let i = 0; i < 3; i++) {
      const timing = await stressRound(i, 80);
      await sleep(300);
      const m = await mem();
      const st = await getStats();
      rounds.push({ round: i + 1, jsHeapMB: m.jsHeapMB, appWorkingSetMB: m.appWorkingSetMB, appPrivateMB: m.appPrivateMB, timing: timing, stats: st });
    }
    const heapGrowth13 = rounds[2].jsHeapMB != null && rounds[0].jsHeapMB != null ? round(rounds[2].jsHeapMB - rounds[0].jsHeapMB, 2) : null;
    const wsGrowth13 = round(rounds[2].appWorkingSetMB - rounds[0].appWorkingSetMB, 1);
    return { rounds, heapGrowthRound1to3MB: heapGrowth13, workingSetGrowthRound1to3MB: wsGrowth13 };
  });

  /* 9. 稳定性：竞态 / 损坏图 / 长路径 / 不存在的目录 / 空目录 */
  await group('stability', async () => {
    const out = {};

    /* 9.1 快速连续 openFolder：先慢(1200 张)后快(8 张)，最终状态应为最后一次请求（large） */
    const race = await exec(`(async () => {
      const p1 = window.__pot.openFolder(${J(many)});
      const p2 = window.__pot.openFolder(${J(large)});
      await Promise.all([p1, p2]);
      await window.__pot.waitImage();
      const s = window.__pot.snapshot();
      return { folder: s.folder, count: s.count, isLarge: s.folder === ${J(large)}, index: s.index, name: s.name };
    })()`);
    out.rapidOpen = race;
    check('rapid_open_latest_wins', race.isLarge === true, race);

    /* 9.2 损坏图片隔离：good1 / broken / zero / truncated / good2 逐张切换 */
    await exec('window.__pot.openFolder(' + J(corrupt) + ')');
    const cor = await exec(`(async () => {
      const s0 = window.__pot.snapshot();
      const results = [];
      for (let i = 0; i < s0.items.length; i++) {
        const t = performance.now();
        window.__pot.loadImage(i);
        const r = await window.__pot.waitImage();
        const s = window.__pot.snapshot();
        results.push({ name: s0.items[i], ok: !!r.ok, state: s.imageState, errorVisible: s.errorVisible, dims: s.naturalW + 'x' + s.naturalH, statusDims: s.statusDims, ms: +(performance.now() - t).toFixed(1) });
      }
      window.__pot.cmd('next');
      const wrap = await window.__pot.waitImage();
      const sEnd = window.__pot.snapshot();
      return { results, wrapOk: !!wrap.ok, wrapIndex: sEnd.index, wrapName: sEnd.name };
    })()`);
    out.corrupt = cor;
    /* Chromium 对截断 PNG 可能宽容解码（显示部分内容），因此只强断言：正常图必须成功、乱码/零字节必须进入错误态、截断图不崩溃、切换回第一张正常 */
    const byName = {};
    cor.results.forEach((x) => { byName[x.name] = x; });
    const goodOk = !!(byName['01-good1.png'] && byName['01-good1.png'].ok) && !!(byName['05-good2.png'] && byName['05-good2.png'].ok);
    const badShown = ['02-broken.png', '03-zero.png'].every((n) => byName[n] && byName[n].ok === false && byName[n].state === 'error' && byName[n].errorVisible === true);
    check('corrupt_isolation', goodOk && badShown && cor.wrapOk === true && cor.wrapIndex === 0, { states: cor.results.map((x) => x.name + ':' + x.state), wrapOk: cor.wrapOk, wrapIndex: cor.wrapIndex });

    /* 9.3 超长中文路径（273 字符） */
    const lp = await exec(`(async () => {
      const r = await window.__pot.openFolder(${J(longDir)});
      let img = { ok: false };
      try { img = await Promise.race([window.__pot.waitImage(), new Promise(res => setTimeout(() => res({ ok: false, timeout: true }), 8000))]); } catch (e) { img = { ok: false, err: String(e) }; }
      const s = window.__pot.snapshot();
      return { result: r, count: s.count, name: s.name, ok: !!img.ok, w: img.width, h: img.height, errorToast: s.toast };
    })()`);
    out.longPath = lp;
    check('long_path_ok', lp.ok === true && lp.count === 1 && lp.w === 640 && lp.h === 480, lp);

    /* 9.4 不存在的目录 / 空目录 */
    const missing = await exec(`(async () => {
      const r = await window.__pot.openFolder(${J(path.join(dataRoot, 'no-such-folder-xyz'))});
      const s = window.__pot.snapshot();
      return { result: r, toast: s.toast };
    })()`);
    out.missingFolder = missing;
    check('missing_folder_friendly', missing.result === false && /无法|不存在|没有权限/.test(missing.toast), missing);

    const emptyRes = await exec(`(async () => {
      const r = await window.__pot.openFolder(${J(empty)});
      await new Promise(res => setTimeout(res, 80));
      const s = window.__pot.snapshot();
      const after = window.__pot.cmd('next');
      return { result: r, count: s.count, emptyVisible: s.emptyVisible, emptyTitle: s.emptyTitle, toast: s.toast };
    })()`);
    out.emptyFolder = emptyRes;
    check('empty_folder_ok', emptyRes.count === 0 && emptyRes.emptyVisible === true, emptyRes);

    return out;
  });

  /* 10. 幻灯片长时间运行稳定性（2 秒间隔连续切换，检查自动推进与内存） */
  await group('slideshow_stability', async () => {
    await exec('window.__pot.openFolder(' + J(many) + ')');
    await waitImage(30000);
    await exec('window.__pot.cmd("setInterval:2000")');
    const before = await mem();
    await exec('window.__pot.key(" ")');
    await sleep(4700);
    const s1 = await snap();
    await sleep(2100);
    const s2 = await snap();
    await exec('window.__pot.key(" ")');
    const paused = await snap();
    const after = await mem();
    const st = await getStats();
    const out = {
      activeDuringRun: s1.slideshowActive === true,
      indexAt4_7s: s1.index,
      indexAt6_8s: s2.index,
      advancedAtLeast2: s1.index >= 2 && s2.index >= 3,
      pausedActive: paused.slideshowActive,
      progressText: s2.progressText,
      jsHeapBeforeMB: before.jsHeapMB,
      jsHeapAfterMB: after.jsHeapMB,
      appWorkingSetBeforeMB: before.appWorkingSetMB,
      appWorkingSetAfterMB: after.appWorkingSetMB,
      stats: st,
    };
    await exec('window.__pot.cmd("setInterval:3000")');
    check('slideshow_stable', out.activeDuringRun && out.advancedAtLeast2 && out.pausedActive === false, { indexAt4_7s: out.indexAt4_7s, indexAt6_8s: out.indexAt6_8s, pausedActive: out.pausedActive });
    return out;
  });

  /* 汇总检查：缓存与内存上限（需要优化后的 stats 钩子） */
  await group('cache_checks', async () => {
    const st = await getStats();
    const out = { stats: st, checks: {} };
    if (st) {
      const blobOk = st.blobCacheBytes <= st.blobCacheLimitBytes && st.blobCacheEntries <= st.blobCacheLimitEntries;
      const thumbOk = st.thumbCacheBytes <= st.thumbCacheLimitBytes && st.thumbCacheEntries <= st.thumbCacheLimitEntries;
      out.checks.blobCacheBounded = blobOk;
      out.checks.thumbCacheBounded = thumbOk;
      check('blob_cache_bounded', blobOk, { bytes: st.blobCacheBytes, limit: st.blobCacheLimitBytes, entries: st.blobCacheEntries, limitEntries: st.blobCacheLimitEntries });
      check('thumb_cache_bounded', thumbOk, { bytes: st.thumbCacheBytes, limit: st.thumbCacheLimitBytes, entries: st.thumbCacheEntries, limitEntries: st.thumbCacheLimitEntries });
    } else {
      out.checks.blobCacheBounded = null;
      out.checks.thumbCacheBounded = null;
    }
    return out;
  });

  /* heap 增长检查基于 memory_stress 数据 */
  const ms = result.metrics.memory_stress;
  if (ms && !ms.error) {
    check('memory_growth_bounded', ms.heapGrowthRound1to3MB != null && ms.heapGrowthRound1to3MB < 24 && ms.workingSetGrowthRound1to3MB < 160,
      { heapGrowthRound1to3MB: ms.heapGrowthRound1to3MB, workingSetGrowthRound1to3MB: ms.workingSetGrowthRound1to3MB });
  }

  /* 性能对比摘要 */
  result.summary = {
    startupMs: result.metrics.startup && result.metrics.startup.toReadyMs,
    openManyMs: result.metrics.open_many && result.metrics.open_many.openMs,
    playlistRows: result.metrics.open_many && result.metrics.open_many.playlistRenderedRows,
    switchColdAvgMs: result.metrics.switch_seq_cold && result.metrics.switch_seq_cold.avgMs,
    switchWarmAvgMs: result.metrics.switch_seq_warm && result.metrics.switch_seq_warm.avgMs,
    switchRandomAvgMs: result.metrics.switch_random && result.metrics.switch_random.avgMs,
    hugeFirstContentMs: result.metrics.large_image && result.metrics.large_image.coldFirstContentMs,
    hugeFullMs: result.metrics.large_image && result.metrics.large_image.coldFullMs,
    gridRenderMs: result.metrics.grid_many && result.metrics.grid_many.renderMs,
    gridFirstThumbsMs: result.metrics.grid_many && result.metrics.grid_many.firstThumbsMs,
    gridCellsMax: result.metrics.grid_many && result.metrics.grid_many.maxCells,
    heapGrowthRound1to3MB: ms && !ms.error ? ms.heapGrowthRound1to3MB : null,
    workingSetGrowthRound1to3MB: ms && !ms.error ? ms.workingSetGrowthRound1to3MB : null,
    checksPassed: result.checks.filter((c) => c.pass).length,
    checksTotal: result.checks.length,
    consoleErrors: consoleErrors.length,
  };
  result.consoleErrors = consoleErrors;
  const failed = result.checks.filter((c) => !c.pass);
  result.ok = failed.length === 0 && consoleErrors.length === 0;

  const outFile = path.join(docsDir, 'perf-' + label + '.json');
  fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
  console.log('PERF_RESULT ' + J(result.summary));
  console.log('PERF_CHECKS ' + J(result.checks.map((c) => ({ name: c.name, pass: c.pass }))));
  console.log('PERF_OUT ' + outFile);
  if (consoleErrors.length) console.log('PERF_CONSOLE_ERRORS ' + J(consoleErrors.slice(0, 10)));
  return result.ok ? 0 : 1;
}

module.exports = { runPerf };
