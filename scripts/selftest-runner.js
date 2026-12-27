'use strict';

/*
 * Electron 端到端自测（由 main.js 在 --selftest 模式下调用）
 * 直接驱动真实渲染进程：打开目录、切换、缩放、平移、旋转、网格、幻灯片、重命名、删除、全屏、记忆等。
 */
const fs = require('fs');
const path = require('path');
const core = require('../src/core');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}

async function runSelfTest({ app, win, projectDir }) {
  const sampleDir = path.join(projectDir, 'sample-images');
  const corruptDir = path.join(projectDir, 'sample-images-corrupt');
  const tmpDir = path.join(projectDir, 'test', '.selftest-tmp');
  const docsDir = path.join(projectDir, 'docs');
  const settingsPath = path.join(app.getPath('userData'), 'settings.json');

  const exec = (code) => win.webContents.executeJavaScript(code, true);
  const snap = () => exec('window.__pot.snapshot()');
  const waitImage = (timeout) => Promise.race([
    exec('window.__pot.waitImage()'),
    sleep(timeout || 10000).then(() => { throw new Error('waitImage timeout'); }),
  ]);

  async function waitFor(fn, timeout, label) {
    const start = Date.now();
    const limit = timeout || 6000;
    while (Date.now() - start < limit) {
      let v = false;
      try { v = await fn(); } catch (e) { v = false; }
      if (v) return true;
      await sleep(40);
    }
    throw new Error('timeout waiting for ' + (label || 'condition'));
  }

  const results = [];
  const consoleErrors = [];

  win.webContents.on('console-message', (event, ...rest) => {
    let level;
    let message;
    if (rest.length === 1 && rest[0] && typeof rest[0] === 'object') {
      level = rest[0].level;
      message = rest[0].message;
    } else {
      level = rest[0];
      message = rest[1];
    }
    if (level === 3 || level === 'error') consoleErrors.push(String(message));
  });

  async function step(name, fn) {
    const started = Date.now();
    try {
      const detail = await fn();
      results.push({ name: name, pass: true, ms: Date.now() - started, detail: detail === undefined ? null : detail });
      console.log('SELFTEST PASS ' + name + ' (' + (Date.now() - started) + 'ms)');
    } catch (err) {
      results.push({ name: name, pass: false, ms: Date.now() - started, error: err && err.message ? err.message : String(err) });
      console.log('SELFTEST FAIL ' + name + ': ' + (err && err.stack ? err.stack : err));
    }
  }

  const expectedNames = fs.readdirSync(sampleDir).filter((n) => core.isImageFile(n)).sort(core.naturalCompare);
  const N = expectedNames.length;

  /* 0. 等待应用就绪 */
  await step('app_ready', async () => {
    await waitFor(async () => { try { return !!(await snap()).ready; } catch (e) { return false; } }, 20000, 'renderer ready');
    const s = await snap();
    assert(s.count === 0 && s.emptyVisible === true, 'initial empty state');
    assert(s.statusName === '未打开图片' && s.statusIndex === '0 / 0', 'initial status');
    return { title: await exec('document.title'), viewport: s.stageW + 'x' + s.stageH };
  });

  /* 1. 打开文件夹 */
  await step('open_folder', async () => {
    await exec('window.__pot.openFolder(' + JSON.stringify(sampleDir) + ')');
    const img = await waitImage();
    const s = await snap();
    assert(s.count === N, 'count ' + s.count + ' != ' + N);
    assert(JSON.stringify(s.items) === JSON.stringify(expectedNames), 'natural order mismatch: ' + JSON.stringify(s.items));
    assert(s.index === 0 && s.name === expectedNames[0], 'first item ' + s.name);
    assert(img.ok === true && s.imageState === 'ready' && s.naturalW === 1280 && s.naturalH === 720, 'img ' + JSON.stringify(img));
    assert(s.playlistCount === N + 1 && s.playlistCurrent === 0 && s.playlistCurrentName === expectedNames[0], 'playlist highlight (root row + images): ' + JSON.stringify({ rows: s.playlistCount, cur: s.playlistCurrent, name: s.playlistCurrentName }));
    assert(s.treeRootCount === 1 && s.treeRowCount === N + 1 && s.panelTitle === '播放列表', 'tree panel: ' + JSON.stringify({ roots: s.treeRootCount, rows: s.treeRowCount, title: s.panelTitle }));
    assert(s.statusName === expectedNames[0] && s.statusDims === '1280 × 720' && s.statusIndex === '1 / ' + N, 'status: ' + s.statusName + '|' + s.statusDims + '|' + s.statusIndex);
    assert(s.statusFileSize.length > 0, 'file size shown');
    assert(s.sidebarVisible === true && s.sidebarWidth > 200, 'sidebar visible width=' + s.sidebarWidth);
    assert(s.view === 'single' && s.gridVisible === false, 'single view');
    assert(s.zoomMode === 'fit', 'fit mode');
    const fit = core.fitScale(1280, 720, s.stageW, s.stageH, 0);
    assert(Math.abs(s.scale - fit) < 1e-6, 'fit scale ' + s.scale + ' != ' + fit);
    assert(s.statusZoom === '适应 ' + Math.round(fit * 100) + '%' && s.zoomLabel === Math.round(fit * 100) + '%', 'zoom labels: ' + s.statusZoom + ' / ' + s.zoomLabel);
    return { count: s.count, expected: N, first: s.name, stage: s.stageW + 'x' + s.stageH, fitScale: +fit.toFixed(4) };
  });

  /* 2. 所有格式都能加载 */
  await step('all_formats_load', async () => {
    const details = [];
    for (let i = 0; i < N; i++) {
      await exec('window.__pot.loadImage(' + i + ')');
      const img = await waitImage();
      const s = await snap();
      details.push({ name: s.name, ok: !!img.ok, dims: s.naturalW + 'x' + s.naturalH });
      assert(img.ok, 'format failed to load: ' + s.name);
      assert(img.width === s.naturalW && img.height === s.naturalH && img.width > 0, 'dims mismatch ' + s.name);
    }
    return details;
  });

  /* 3. 切换：按钮命令 / 键盘 / 播放列表点击 */
  await step('navigation', async () => {
    await exec('window.__pot.loadImage(0)');
    await waitImage();
    let s;
    await exec("window.__pot.cmd('next')"); await waitImage();
    s = await snap(); assert(s.index === 1, 'cmd next');
    await exec("window.__pot.cmd('prev')"); await waitImage();
    s = await snap(); assert(s.index === 0, 'cmd prev');
    await exec("window.__pot.cmd('prev')"); await waitImage();
    s = await snap(); assert(s.index === N - 1, 'prev wraps to last');
    await exec("window.__pot.cmd('next')"); await waitImage();
    s = await snap(); assert(s.index === 0, 'next wraps to first');
    await exec("window.__pot.cmd('last')"); await waitImage();
    s = await snap(); assert(s.index === N - 1, 'cmd last');
    await exec("window.__pot.cmd('first')"); await waitImage();
    s = await snap(); assert(s.index === 0, 'cmd first');
    await exec("window.__pot.key('ArrowRight')"); await waitImage();
    s = await snap(); assert(s.index === 1, 'ArrowRight');
    await exec("window.__pot.key('ArrowLeft')"); await waitImage();
    s = await snap(); assert(s.index === 0, 'ArrowLeft');
    await exec("window.__pot.key('PageDown')"); await waitImage();
    s = await snap(); assert(s.index === 1, 'PageDown');
    await exec("window.__pot.key('PageUp')"); await waitImage();
    s = await snap(); assert(s.index === 0, 'PageUp');
    await exec("window.__pot.key('End')"); await waitImage();
    s = await snap(); assert(s.index === N - 1, 'End');
    await exec("window.__pot.key('Home')"); await waitImage();
    s = await snap(); assert(s.index === 0, 'Home');
    await exec('window.__pot.clickPlaylist(3)'); await waitImage();
    s = await snap();
    assert(s.index === 3 && s.playlistCurrent === 3 && s.statusIndex === '4 / ' + N, 'playlist click');
    assert(s.rotation === 0 && s.zoomMode === 'fit', 'view state reset on image change');
    return { commands: ['next', 'prev', 'first', 'last'], keys: ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'], playlistClick: 3 };
  });

  /* 4. 缩放（按钮 / 滚轮 / 快捷键）与拖动平移（含边界夹取） */
  await step('zoom_and_pan', async () => {
    const largeIdx = expectedNames.indexOf('large-2400x1600.png');
    await exec('window.__pot.loadImage(' + largeIdx + ')');
    await waitImage();
    let s = await snap();
    const fitScaleVal = s.scale;
    const fitLabel = s.statusZoom;
    assert(s.zoomMode === 'fit' && s.naturalW === 2400 && s.naturalH === 1600, 'large image loaded');

    await exec("window.__pot.cmd('actual')");
    s = await snap();
    assert(s.zoomMode === 'manual' && s.scale === 1 && s.statusZoom === '100%' && s.zoomLabel === '100%', 'actual 100%: ' + s.scale + ' ' + s.statusZoom);

    await exec("window.__pot.cmd('zoomIn')");
    await exec("window.__pot.cmd('zoomIn')");
    s = await snap();
    assert(Math.abs(s.scale - 1.5625) < 1e-9, 'zoomIn x2 -> 1.5625, got ' + s.scale);
    assert(s.statusZoom === '156%', 'status zoom ' + s.statusZoom);

    const beforeWheel = s.scale;
    const wheelRes = await exec('window.__pot.wheel(-120, { dx: 120, dy: -40 })');
    s = await snap();
    assert(s.scale > beforeWheel, 'wheel up zooms in: ' + beforeWheel + ' -> ' + s.scale);
    assert(wheelRes.defaultPrevented === true, 'wheel default prevented');
    const wheelUp = s.scale;
    await exec('window.__pot.wheel(120, { dx: 120, dy: -40 })');
    s = await snap();
    assert(s.scale < wheelUp, 'wheel down zooms out');

    /* 滚轮翻页模式 */
    await exec("window.__pot.cmd('toggleWheelMode')");
    s = await snap();
    assert(s.wheelMode === 'page', 'wheelMode page');
    const idxBefore = s.index;
    await exec('window.__pot.wheel(120)'); await waitImage();
    s = await snap();
    assert(s.index === core.nextIndex(idxBefore, N, 1, true), 'wheel page next: ' + s.index);
    await exec('window.__pot.wheel(-120)'); await waitImage();
    s = await snap();
    assert(s.index === idxBefore, 'wheel page prev: ' + s.index);
    await exec("window.__pot.cmd('toggleWheelMode')");
    s = await snap();
    assert(s.wheelMode === 'zoom', 'wheelMode back to zoom');

    /* 缩放的滚轮模式下，Shift+滚轮翻页 */
    const idxBefore2 = s.index;
    await exec('window.__pot.wheel(120, { shiftKey: true })'); await waitImage();
    s = await snap();
    assert(s.index === core.nextIndex(idxBefore2, N, 1, true), 'Shift+wheel pages next in zoom mode: ' + s.index);
    await exec('window.__pot.wheel(-120, { shiftKey: true })'); await waitImage();
    s = await snap();
    assert(s.index === idxBefore2, 'Shift+wheel pages prev in zoom mode: ' + s.index);

    /* 适应窗口 */
    await exec("window.__pot.cmd('fit')");
    s = await snap();
    assert(s.zoomMode === 'fit' && Math.abs(s.scale - fitScaleVal) < 1e-9 && s.statusZoom === fitLabel, 'fit restores');

    /* 拖动平移 */
    await exec("window.__pot.cmd('actual')");
    await exec("window.__pot.cmd('zoomIn')");
    await exec("window.__pot.cmd('zoomIn')");
    s = await snap();
    const lim = core.panLimit(2400, 1600, s.scale, s.stageW, s.stageH);
    assert(lim.x > 50 && lim.y > 20, 'should be pannable: ' + JSON.stringify(lim));
    const pan0 = { x: s.panX, y: s.panY };
    await exec('window.__pot.drag(60, 40)');
    s = await snap();
    assert(Math.abs(s.panX - (pan0.x + 60)) < 2 && Math.abs(s.panY - (pan0.y + 40)) < 2, 'drag pan ' + JSON.stringify(pan0) + ' -> ' + s.panX + ',' + s.panY);
    await exec('window.__pot.drag(-99999, -99999)');
    s = await snap();
    assert(Math.abs(s.panX + lim.x) < 1 && Math.abs(s.panY + lim.y) < 1, 'pan clamped at ' + s.panX + ',' + s.panY + ' limit ' + lim.x + ',' + lim.y);

    /* 快捷键缩放 */
    await exec("window.__pot.key('0')");
    s = await snap(); assert(s.zoomMode === 'fit', 'key 0 fit');
    await exec("window.__pot.key('1')");
    s = await snap(); assert(s.zoomMode === 'manual' && s.scale === 1, 'key 1 actual');
    await exec("window.__pot.key('+')");
    s = await snap(); assert(Math.abs(s.scale - 1.25) < 1e-9, 'key + zoom ' + s.scale);
    await exec("window.__pot.key('-')");
    s = await snap(); assert(Math.abs(s.scale - 1) < 1e-9, 'key - zoom ' + s.scale);
    return { fitScale: +fitScaleVal.toFixed(4), fitLabel: fitLabel, zoomIn2x: 1.5625, wheelUp: +wheelUp.toFixed(3), panLimit: { x: Math.round(lim.x), y: Math.round(lim.y) }, panClamp: true };
  });

  /* 5. 旋转 */
  await step('rotate', async () => {
    await exec('window.__pot.loadImage(0)');
    await waitImage();
    let s = await snap();
    const fit0 = core.fitScale(1280, 720, s.stageW, s.stageH, 0);
    assert(s.rotation === 0 && s.zoomMode === 'fit' && Math.abs(s.scale - fit0) < 1e-9, 'initial');
    await exec("window.__pot.cmd('rotateRight')");
    s = await snap();
    assert(s.rotation === 90, 'rotateRight -> 90');
    const fit90 = core.fitScale(1280, 720, s.stageW, s.stageH, 90);
    assert(Math.abs(s.scale - fit90) < 1e-9, 'fit with rotation 90: ' + s.scale + ' vs ' + fit90);
    assert(/rotate\(90deg\)/.test(s.transform), 'transform: ' + s.transform);
    await exec("window.__pot.cmd('rotateLeft')");
    s = await snap(); assert(s.rotation === 0, 'rotateLeft -> 0');
    await exec("window.__pot.cmd('rotateLeft')");
    s = await snap(); assert(s.rotation === 270, 'rotateLeft -> 270');
    await exec("window.__pot.key('r')");
    s = await snap(); assert(s.rotation === 0, 'key r -> 0');
    await exec("window.__pot.key('R', { shiftKey: true })");
    s = await snap(); assert(s.rotation === 270, 'Shift+R -> 270');
    await exec("window.__pot.cmd('rotateRight')");
    s = await snap(); assert(s.rotation === 0, 'rotateRight back to 0');
    /* 手动缩放状态下旋转：只交换有效尺寸并限制平移，不丢失缩放比例 */
    await exec("window.__pot.cmd('actual')");
    await exec("window.__pot.cmd('zoomIn')");
    await exec("window.__pot.cmd('zoomIn')");
    s = await snap();
    const beforeScale = s.scale;
    await exec("window.__pot.cmd('rotateRight')");
    s = await snap();
    assert(s.rotation === 90 && s.zoomMode === 'manual' && Math.abs(s.scale - beforeScale) < 1e-9, 'manual rotation keeps scale');
    await exec("window.__pot.cmd('fit')");
    return { fit0: +fit0.toFixed(4), fit90: +fit90.toFixed(4), keys: ['r', 'R'] };
  });

  /* 5.5 播放列表面板：PotPlayer 风格面板 + 资源管理器树形目录（目录+图片） */
  await step('tree_explorer_panel', async () => {
    const pathKeyOf = (p) => String(p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
    /* 面板外观与底部工具条 */
    const ui = await exec(`(() => {
      const title = document.getElementById('side-title');
      const add = document.getElementById('btn-tree-add');
      const rem = document.getElementById('btn-tree-remove');
      const sort = document.getElementById('btn-tree-sort');
      const search = document.getElementById('tree-search');
      const rootRow = document.querySelector('#playlist .pl-item.pl-folder');
      return {
        title: title ? title.textContent : null,
        buttons: { add: add ? add.textContent : null, remove: rem ? rem.textContent : null, sort: sort ? sort.textContent : null },
        searchPlaceholder: search ? search.placeholder : null,
        rootRow: rootRow ? { name: (rootRow.querySelector('.pl-name') || {}).textContent || null, hasFolderIcon: !!(rootRow.querySelector('.pl-icon.folder svg')), hasArrow: !!rootRow.querySelector('.pl-arrow svg') } : null,
        imageRowIcon: !!document.querySelector('#playlist .pl-item.pl-image .pl-icon.image svg'),
        tabsPresent: !!document.querySelector('.album-tab, #album-tabs, .side-tabs'),
      };
    })()`);
    assert(ui.title === '播放列表', 'panel title: ' + ui.title);
    assert(ui.buttons.add === '添加' && ui.buttons.remove === '删除' && ui.buttons.sort === '排序', 'toolbar buttons: ' + JSON.stringify(ui.buttons));
    assert(ui.searchPlaceholder === '搜索', 'search placeholder: ' + ui.searchPlaceholder);
    assert(ui.rootRow && ui.rootRow.name === 'sample-images' && ui.rootRow.hasFolderIcon && ui.rootRow.hasArrow, 'root folder row with yellow folder icon & arrow: ' + JSON.stringify(ui.rootRow));
    assert(ui.imageRowIcon, 'image rows have image icon');
    assert(ui.tabsPresent === false, 'no album tabs (per final requirement)');

    /* 构造临时目录树：rootA/{ sub1/{a1,a2}, sub2/{b1}, pic1(旧), pic2(新) } */
    fs.rmSync(tmpDir, { recursive: true, force: true });
    const rootA = path.join(tmpDir, 'rootA');
    const sub1 = path.join(rootA, 'sub1');
    const sub2 = path.join(rootA, 'sub2');
    fs.mkdirSync(sub1, { recursive: true });
    fs.mkdirSync(sub2, { recursive: true });
    fs.copyFileSync(path.join(sampleDir, expectedNames[0]), path.join(rootA, 'pic1.png'));
    fs.copyFileSync(path.join(sampleDir, expectedNames[1]), path.join(rootA, 'pic2.png'));
    fs.copyFileSync(path.join(sampleDir, expectedNames[0]), path.join(sub1, 'a1.png'));
    fs.copyFileSync(path.join(sampleDir, expectedNames[1]), path.join(sub1, 'a2.png'));
    fs.copyFileSync(path.join(sampleDir, expectedNames[0]), path.join(sub2, 'b1.png'));
    const oldT = new Date(2024, 0, 1, 10, 0, 0);
    const newT = new Date(2025, 5, 1, 10, 0, 0);
    fs.utimesSync(path.join(rootA, 'pic1.png'), oldT, oldT);
    fs.utimesSync(path.join(rootA, 'pic2.png'), newT, newT);

    await exec('window.__pot.openFolder(' + JSON.stringify(rootA) + ')');
    await waitImage();
    let tree = await exec('window.__pot.tree()');
    assert(tree.roots.length === 2 && tree.roots.some((r) => r.name === 'rootA') && tree.roots.some((r) => r.name === 'sample-images'), 'rootA added as tree root: ' + JSON.stringify(tree.roots.map((r) => r.name)));
    const rootAIdx = tree.flat.findIndex((r) => r.kind === 'folder' && r.name === 'rootA');
    assert(rootAIdx >= 0 && tree.flat[rootAIdx].expanded === true, 'rootA expanded by default');
    const afterRootA = tree.flat.slice(rootAIdx + 1);
    const names = afterRootA.map((r) => r.kind + ':' + r.name);
    assert(JSON.stringify(names.slice(0, 4)) === JSON.stringify(['folder:sub1', 'folder:sub2', 'image:pic1.png', 'image:pic2.png']), 'folders before images: ' + JSON.stringify(names));
    assert(afterRootA.slice(0, 4).every((r) => r.depth === 1), 'children depth 1');
    let s = await snap();
    assert(s.folder === rootA && s.name === 'pic1.png' && s.index === 0, 'entered rootA first image: ' + s.folder + ' / ' + s.name);
    assert(s.playlistCurrent === 0 && s.playlistCurrentName === 'pic1.png', 'current image row highlighted');

    /* 1) 点击三角箭头展开 sub1（懒加载其图片，不改变当前查看） */
    await exec('window.__pot.treeToggleArrow(' + JSON.stringify(sub1) + ')');
    await sleep(150);
    tree = await exec('window.__pot.tree()');
    let flatNames = tree.flat.map((r) => r.kind + ':' + r.name);
    assert(flatNames.includes('image:a1.png') && flatNames.includes('image:a2.png'), 'sub1 expanded with images: ' + JSON.stringify(flatNames));
    s = await snap();
    assert(s.folder === rootA, 'arrow expand does not change current folder');
    const sub1Row = tree.flat.find((r) => r.kind === 'folder' && r.name === 'sub1');
    assert(sub1Row && sub1Row.expanded === true && sub1Row.depth === 1, 'sub1 expanded depth');
    const a1Row = tree.flat.find((r) => r.name === 'a1.png');
    assert(a1Row && a1Row.depth === 2 && a1Row.dataIndex === -1, 'a1 depth 2 under sub1');

    /* 2) 点击 sub1 的图片 a1.png → 切换到 sub1 并查看 a1 */
    await exec('window.__pot.treeClickImage(' + JSON.stringify(path.join(sub1, 'a1.png')) + ')');
    await waitImage();
    await sleep(60);
    s = await snap();
    assert(s.folder === sub1 && s.name === 'a1.png' && s.index === 0 && s.count === 2, 'click image in sub1 enters folder: ' + s.folder + ' / ' + s.name + ' / count ' + s.count);
    tree = await exec('window.__pot.tree()');
    const curRow = tree.flat.find((r) => r.current === true);
    assert(curRow && curRow.name === 'a1.png' && curRow.dataIndex === 0, 'a1 row highlighted as current');
    const a2Row = tree.flat.find((r) => r.name === 'a2.png');
    assert(a2Row && a2Row.dataIndex === 1, 'a2 index 1 in current folder');

    /* 3) 键盘切换到 a2：树中高亮跟随 */
    await exec("window.__pot.key('ArrowRight')");
    await waitImage();
    tree = await exec('window.__pot.tree()');
    s = await snap();
    const curRow2 = tree.flat.find((r) => r.current === true);
    assert(s.name === 'a2.png' && curRow2 && curRow2.name === 'a2.png' && s.playlistCurrent === 1, 'highlight follows keyboard change');

    /* 4) 点击目录 rootA 行进入 rootA（并展开） */
    await exec('window.__pot.treeClickFolder(' + JSON.stringify(rootA) + ')');
    await waitImage();
    s = await snap();
    assert(s.folder === rootA && s.name === 'pic1.png' && s.index === 0 && s.count === 2, 'click folder row enters directory: ' + s.name);

    /* 5) 折叠/展开 + 当前目录自动展开 */
    await exec('window.__pot.treeClickFolder(' + JSON.stringify(rootA) + ')');
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    assert(tree.flat.find((r) => r.kind === 'folder' && r.name === 'rootA').expanded === false, 'click current folder collapses');
    assert(!tree.flat.some((r) => r.name === 'pic1.png'), 'collapsed hides children');
    await exec('window.__pot.treeClickFolder(' + JSON.stringify(rootA) + ')');
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    assert(tree.flat.find((r) => r.kind === 'folder' && r.name === 'rootA').expanded === true, 'click current folder again expands');
    assert(tree.flat.some((r) => r.name === 'pic1.png'), 'expanded shows children again');
    await exec('window.__pot.treeToggleArrow(' + JSON.stringify(sub1) + ')');
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    assert(!tree.flat.some((r) => r.name === 'a1.png') && tree.flat.find((r) => r.kind === 'folder' && r.name === 'sub1').expanded === false, 'arrow collapses sub1');
    await exec('window.__pot.treeToggleArrow(' + JSON.stringify(sub1) + ')');
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    assert(tree.flat.some((r) => r.name === 'a1.png'), 'arrow expands sub1 again');
    /* 折叠当前图片所在目录后，键盘切换图片应自动重新展开并高亮 */
    await exec('window.__pot.treeToggleArrow(' + JSON.stringify(rootA) + ')');
    await sleep(80);
    await exec("window.__pot.key('ArrowRight')");
    await waitImage();
    await sleep(200);
    tree = await exec('window.__pot.tree()');
    s = await snap();
    const autoCur = tree.flat.find((r) => r.current === true);
    assert(s.name === 'pic2.png' && tree.flat.find((r) => r.kind === 'folder' && r.name === 'rootA').expanded === true && autoCur && autoCur.name === 'pic2.png', 'auto re-expand current folder after switching: ' + JSON.stringify({ name: s.name, cur: autoCur && autoCur.name }));
    await exec("window.__pot.key('Home')");
    await waitImage();
    s = await snap();
    assert(s.name === 'pic1.png' && s.index === 0, 'back to pic1');

    /* 6) 搜索：输入即过滤 + 未展开子目录自动补全 + 清空恢复 */
    await exec("window.__pot.treeSetSearch('pic')");
    await sleep(100);
    tree = await exec('window.__pot.tree()');
    const qRows = tree.flat.filter((r) => r.kind === 'image' || r.kind === 'folder').map((r) => r.kind + ':' + r.name);
    const qImages = qRows.filter((n) => n.indexOf('image:') === 0);
    assert(qImages.length > 0 && qImages.every((n) => n.toLowerCase().indexOf('pic') !== -1), 'search keeps matching images only: ' + JSON.stringify(qRows));
    assert(qRows.indexOf('folder:sub1') === -1 && qRows.indexOf('folder:sub2') === -1, 'non-matching subtrees hidden in search');
    assert(qRows.indexOf('folder:rootA') !== -1 && qRows.indexOf('image:pic2.png') !== -1, 'ancestor folder + matched images shown');
    await exec("window.__pot.treeSetSearch('b1')");
    await waitFor(async () => { const t = await exec('window.__pot.tree()'); return t.flat.some((r) => r.kind === 'image' && r.name === 'b1.png'); }, 6000, 'search auto-load sub2');
    tree = await exec('window.__pot.tree()');
    assert(tree.flat.some((r) => r.kind === 'folder' && r.name === 'sub2') && tree.flat.some((r) => r.name === 'b1.png'), 'nested image found via auto-load: ' + JSON.stringify(tree.flat.map((r) => r.name)));
    await exec("window.__pot.treeSetSearch('不存在的名字xyz')");
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    assert(tree.flat.length === 1 && tree.flat[0].kind === 'note', 'no match note: ' + JSON.stringify(tree.flat.map((r) => r.name)));
    await exec("window.__pot.treeSetSearch('')");
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    assert(tree.query === '' && tree.flat.some((r) => r.name === 'sub1') && tree.flat.some((r) => r.name === 'pic1.png'), 'clear search restores tree');

    /* 7) 排序：名称↑ → 名称↓ → 时间新→旧 → 时间旧→新 → 名称↑（树与当前目录列表同步） */
    const orderOf = (t) => t.flat.filter((r) => r.kind === 'image' && r.folderKey === pathKeyOf(rootA)).map((r) => r.name);
    tree = await exec('window.__pot.tree()');
    assert(JSON.stringify(orderOf(tree)) === JSON.stringify(['pic1.png', 'pic2.png']), 'name asc order: ' + JSON.stringify(orderOf(tree)));
    await exec('window.__pot.treeClickSort()');
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    s = await snap();
    let ord = orderOf(tree);
    assert(tree.sortMode === 'name-desc' && ord[0] === 'pic2.png' && ord[1] === 'pic1.png', 'name-desc order: ' + JSON.stringify(ord));
    assert(JSON.stringify(s.items) === JSON.stringify(['pic2.png', 'pic1.png']), 'viewer list sorted too: ' + JSON.stringify(s.items));
    assert(s.name === 'pic1.png' && s.index === 1, 'current image kept while sorting: ' + s.name + '@' + s.index);
    await exec('window.__pot.treeClickSort()');
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    ord = orderOf(tree);
    assert(tree.sortMode === 'time-desc' && ord[0] === 'pic2.png' && ord[1] === 'pic1.png', 'time-desc newest first: ' + JSON.stringify(ord));
    await exec('window.__pot.treeClickSort()');
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    ord = orderOf(tree);
    assert(tree.sortMode === 'time-asc' && ord[0] === 'pic1.png' && ord[1] === 'pic2.png', 'time-asc oldest first: ' + JSON.stringify(ord));
    await exec('window.__pot.treeClickSort()');
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    assert(tree.sortMode === 'name-asc', 'sort back to name-asc');

    /* 8) 删除按钮：移除选中的子目录 sub2（不删磁盘文件），当前视图回退到父目录 rootA */
    await exec('window.__pot.treeClickFolder(' + JSON.stringify(sub2) + ')');
    await waitImage();
    await sleep(60);
    s = await snap();
    assert(s.folder === sub2 && s.name === 'b1.png', 'entered sub2: ' + s.name);
    await exec('window.__pot.treeClickRemove()');
    await waitImage();
    await sleep(100);
    tree = await exec('window.__pot.tree()');
    s = await snap();
    assert(!tree.flat.some((r) => r.kind === 'folder' && r.name === 'sub2'), 'sub2 removed from tree');
    assert(tree.hidden.indexOf(pathKeyOf(sub2)) !== -1, 'sub2 recorded as hidden');
    assert(s.folder === rootA && s.name === 'pic1.png', 'view falls back to parent folder: ' + s.folder + ' / ' + s.name);
    assert(fs.existsSync(path.join(sub2, 'b1.png')), 'disk file untouched after tree removal');

    /* 9) 删除按钮：移除根目录 rootA（不删磁盘），视图回退到剩余根 sample-images */
    await exec('window.__pot.treeClickRemove()');
    await waitImage();
    await sleep(100);
    tree = await exec('window.__pot.tree()');
    s = await snap();
    assert(tree.roots.length === 1 && tree.roots[0].name === 'sample-images', 'rootA removed from roots: ' + JSON.stringify(tree.roots.map((r) => r.name)));
    assert(s.folder === sampleDir && s.count === N && s.name === expectedNames[0], 'falls back to remaining root: ' + s.folder + ' / ' + s.name);
    assert(fs.existsSync(path.join(rootA, 'pic1.png')) && fs.existsSync(path.join(sub1, 'a2.png')), 'rootA disk files untouched');

    /* 10) 添加目录（与工具条「添加」按钮同一函数）：加回 rootA 并展开；重复添加不产生重复根 */
    const added = await exec('window.__pot.treeAdd(' + JSON.stringify(rootA) + ')');
    await sleep(100);
    tree = await exec('window.__pot.tree()');
    assert(added === true && tree.roots.length === 2 && tree.roots.some((r) => r.name === 'rootA'), 're-add rootA via add: ' + JSON.stringify(tree.roots.map((r) => r.name)));
    const rootARow = tree.flat.find((r) => r.kind === 'folder' && r.name === 'rootA');
    assert(rootARow && rootARow.expanded === true, 're-added root expanded');
    assert(!tree.flat.some((r) => r.kind === 'folder' && r.name === 'sub2'), 'hidden sub2 stays hidden after re-add');
    const addDup = await exec('window.__pot.treeAdd(' + JSON.stringify(rootA) + ')');
    await sleep(80);
    tree = await exec('window.__pot.tree()');
    assert(addDup === true && tree.roots.length === 2, 'adding duplicate root does not duplicate');
    await exec("window.__pot.key('f', { ctrlKey: true })");
    const focused = await exec('document.activeElement && document.activeElement.id');
    assert(focused === 'tree-search', 'Ctrl+F focuses search: ' + focused);
    await exec("document.getElementById('tree-search').blur()");

    /* 清理临时目录并恢复干净状态：树仅保留 sample-images */
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await exec('window.__pot.resetTreeRoots([' + JSON.stringify(sampleDir) + '])');
    await waitImage();
    s = await snap();
    tree = await exec('window.__pot.tree()');
    assert(tree.roots.length === 1 && tree.roots[0].name === 'sample-images' && s.folder === sampleDir && s.index === 0, 'cleanup state');
    return { panel: ui.title, roots: 2, search: ['pic', 'b1(auto-load)', 'none'], sortModes: 4, removeRoot: 'fallback', readd: 'ok' };
  });

  /* 5.8 长列表滚动定位回归：150 张列表点击/切到第 90 张，选中行保持可视、不跳回顶部 */
  await step('long_list_scroll', async () => {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { await sleep(200); try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e2) { /* ignore */ } }
    const listDir = path.join(tmpDir, 'long-list');
    fs.mkdirSync(listDir, { recursive: true });
    const tinySrc = path.join(sampleDir, '06-tiny.gif'); // 1x1 静态 GIF，复制 150 份（体积小、加载快）
    for (let i = 1; i <= 150; i++) fs.copyFileSync(tinySrc, path.join(listDir, 'pic-' + String(i).padStart(3, '0') + '.gif'));
    await exec('window.__pot.openFolder(' + JSON.stringify(listDir) + ')');
    await waitImage();
    await sleep(140);
    const viewScript = `(() => {
      const wrap = document.getElementById('playlist-wrap');
      const rect = wrap.getBoundingClientRect();
      const cur = wrap.querySelector('.pl-item.current');
      const cr = cur ? cur.getBoundingClientRect() : null;
      const rows = Array.from(wrap.querySelectorAll('.pl-item'));
      return {
        scrollTop: Math.round(wrap.scrollTop), scrollHeight: wrap.scrollHeight, vh: wrap.clientHeight,
        currentIndex: cur ? Number(cur.dataset.index) : -1,
        currentName: cur ? cur.querySelector('.pl-name').textContent : null,
        currentVisible: !!(cr && cr.top >= rect.top - 1 && cr.bottom <= rect.bottom + 1),
        renderedRows: rows.length,
        dataIndexes: rows.filter((r) => r.dataset.index != null).map((r) => Number(r.dataset.index)),
      };
    })()`;
    const view = () => exec(viewScript);
    let s = await snap();
    let v = await view();
    assert(s.count === 150 && s.index === 0 && s.name === 'pic-001.gif', 'long list opened: ' + s.count + ' / ' + s.name);
    assert(v.currentIndex === 0 && v.currentName === 'pic-001.gif' && v.currentVisible === true, 'initial current visible: ' + JSON.stringify(v));
    assert(v.renderedRows < 60, 'virtualized rows: ' + v.renderedRows);
    assert(v.scrollTop < 30, 'initially at top: ' + v.scrollTop);

    /* 滚动到第 90 张（index 89）附近，记录滚动位置后点击该行 */
    const targetFlat = 1 + 89; /* 根目录行 + 图片行 */
    await exec('(() => { const w = document.getElementById("playlist-wrap"); w.scrollTop = ' + targetFlat + ' * 28 - 220; w.dispatchEvent(new Event("scroll")); })()');
    await sleep(180);
    v = await view();
    const scrollBefore = v.scrollTop;
    assert(scrollBefore > 1500 && v.dataIndexes.indexOf(89) !== -1, 'row 90 visible before click: scrollTop=' + scrollBefore + ' rows=' + JSON.stringify(v.dataIndexes));
    const clicked = await exec('(() => { const el = document.querySelector("#playlist .pl-item[data-index=\\"89\\"]"); if (!el) return false; el.click(); return true; })()');
    assert(clicked === true, 'row 90 element found & clicked');
    await waitImage();
    await sleep(240);
    s = await snap();
    v = await view();
    assert(s.index === 89 && s.name === 'pic-090.gif' && s.statusIndex === '90 / 150', 'clicked 90th image: ' + s.name + ' ' + s.statusIndex);
    assert(v.currentIndex === 89 && v.currentName === 'pic-090.gif', 'current row is 90th: ' + JSON.stringify(v));
    assert(v.currentVisible === true, 'selected row stays in view after click: ' + JSON.stringify(v));
    assert(v.scrollTop >= scrollBefore - 60, 'scroll must NOT jump back to top: before=' + scrollBefore + ' after=' + v.scrollTop);
    assert(v.renderedRows < 60, 'still virtualized after click: ' + v.renderedRows);

    /* 再点一张更靠下的第 120 张（index 119）：滚动到其附近并点击，仍然保持可视 */
    await exec('(() => { const w = document.getElementById("playlist-wrap"); w.scrollTop = ' + (1 + 119) + ' * 28 - 300; w.dispatchEvent(new Event("scroll")); })()');
    await sleep(180);
    const scrollBefore120 = (await view()).scrollTop;
    const clicked120 = await exec('(() => { const el = document.querySelector("#playlist .pl-item[data-index=\\"119\\"]"); if (!el) return false; el.click(); return true; })()');
    assert(clicked120 === true, 'row 120 element found & clicked');
    await waitImage();
    await sleep(220);
    s = await snap();
    v = await view();
    assert(s.index === 119 && v.currentIndex === 119 && v.currentVisible === true && v.scrollTop >= scrollBefore120 - 60,
      'click 120th keeps scroll: ' + JSON.stringify({ idx: s.index, st: v.scrollTop, before: scrollBefore120, visible: v.currentVisible }));

    /* 键盘：ArrowRight → 第 121 张；End → 最后一张；Home → 第 1 张，均保持选中行可视 */
    await exec("window.__pot.key('ArrowRight')");
    await waitImage();
    await sleep(180);
    s = await snap();
    v = await view();
    assert(s.index === 120 && v.currentIndex === 120 && v.currentVisible === true, 'ArrowRight to 121 visible: ' + JSON.stringify(v));
    await exec("window.__pot.key('End')");
    await waitImage();
    await sleep(220);
    s = await snap();
    v = await view();
    assert(s.index === 149 && v.currentIndex === 149 && v.currentVisible === true && v.scrollTop > 1000, 'End scrolls to last: ' + JSON.stringify(v));
    await exec("window.__pot.key('Home')");
    await waitImage();
    await sleep(220);
    s = await snap();
    v = await view();
    assert(s.index === 0 && v.currentIndex === 0 && v.currentVisible === true && v.scrollTop < 60, 'Home scrolls back to first: ' + JSON.stringify(v));

    /* 结构重建（切换排序）后当前图片仍高亮且位于可视区，再切回默认排序 */
    await exec("window.__pot.key('End')");
    await waitImage();
    await sleep(200);
    await exec('window.__pot.treeClickSort()');
    await sleep(240);
    await waitImage().catch(() => {});
    s = await snap();
    v = await view();
    assert(s.sortMode === 'name-desc' && s.name === 'pic-150.gif' && v.currentName === 'pic-150.gif', 'sort keeps current image: ' + s.name + ' ' + s.sortMode);
    assert(v.currentVisible === true, 'current visible after sort rebuild: ' + JSON.stringify(v));
    await exec('window.__pot.treeClickSort()');
    await sleep(100);
    await exec('window.__pot.treeClickSort()');
    await sleep(100);
    await exec('window.__pot.treeClickSort()');
    await sleep(160);
    s = await snap();
    v = await view();
    assert(s.sortMode === 'name-asc' && s.name === 'pic-150.gif' && v.currentVisible === true && v.scrollTop > 1000, 'sort restored & current visible: ' + JSON.stringify({ mode: s.sortMode, name: s.name, st: v.scrollTop, visible: v.currentVisible }));

    /* 网格视图来回：网格中点击第 90 张 → 回单图后列表保持当前行可视且未跳顶 */
    await exec("window.__pot.cmd('toggleGrid')");
    await sleep(240);
    await exec('window.__pot.clickGrid(89)');
    await waitImage();
    await sleep(180);
    s = await snap();
    v = await view();
    assert(s.index === 89 && s.name === 'pic-090.gif' && s.view === 'single', 'grid click opened 90th: ' + s.name + ' / ' + s.view);
    assert(v.currentIndex === 89 && v.currentVisible === true && v.scrollTop > 1000, 'after grid return current row visible & not at top: ' + JSON.stringify({ st: v.scrollTop, idx: v.currentIndex, visible: v.currentVisible }));

    /* 清理并回到 sample-images 干净状态（先切回 sample 再删临时目录，避免刚读取的文件尚未释放导致 ENOTEMPTY） */
    await exec('window.__pot.resetTreeRoots([' + JSON.stringify(sampleDir) + '])');
    await waitImage();
    s = await snap();
    assert(s.folder === sampleDir && s.index === 0 && s.count === N, 'restored state');
    for (let k = 0; k < 8; k++) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); break; } catch (e) { await sleep(150); }
    }
    return { listSize: 150, click90: { scrollBefore: scrollBefore, scrollAfter: v.scrollTop }, keyboard: ['ArrowRight', 'End', 'Home'], gridReturn: true };
  });

  /* 6. 缩略图网格 */
  await step('grid_view', async () => {
    await exec('window.__pot.loadImage(0)');
    await waitImage();
    let s = await snap();
    await exec("window.__pot.cmd('toggleGrid')");
    await sleep(200);
    s = await snap();
    assert(s.view === 'grid' && s.gridVisible === true, 'grid visible');
    assert(s.gridCells === N, 'grid cells ' + s.gridCells);
    assert(s.gridCurrent === 0, 'current cell ' + s.gridCurrent);
    assert(s.bodyClasses.indexOf('grid-mode') !== -1, 'body grid-mode');
    const thumbs = await exec('(async () => {\n' +
      '  const imgs = Array.from(document.querySelectorAll("#grid-list img"));\n' +
      '  const deadline = Date.now() + 8000;\n' +
      '  while (Date.now() < deadline) {\n' +
      '    if (imgs.every((im) => im.getAttribute("src") && im.complete)) break;\n' +
      '    await new Promise((r) => setTimeout(r, 60));\n' +
      '  }\n' +
      '  return imgs.map((im) => ({ alt: im.alt, src: im.getAttribute("src") || "", complete: im.complete, w: im.naturalWidth, h: im.naturalHeight }));\n' +
      '})()');
    const broken = thumbs.filter((t) => !t.complete || t.w === 0);
    assert(broken.length === 0, 'broken thumbs: ' + JSON.stringify(broken));
    assert(thumbs.every((t) => t.src.indexOf('blob:') === 0), 'thumbs should be blob object URLs (no base64): ' + JSON.stringify(thumbs.map((t) => t.src.slice(0, 24))));
    /* 缩略图统一由后台队列解码为 ≤320x480 的小图（宽 320，高受 480 上限约束） */
    for (const t of thumbs) {
      assert(t.w === 320 && t.h > 0 && t.h <= 480, 'thumb dims unexpected for ' + t.alt + ': ' + t.w + 'x' + t.h);
    }
    const thumbOf = (name) => thumbs.find((x) => x.alt === name);
    const tLandscape = thumbOf('01-日落山景.png');
    const tLarge = thumbOf('large-2400x1600.png');
    const tPortrait = thumbOf('02-竖图-海报.png');
    const tWide = thumbOf('wide-1920x500.png');
    assert(tLandscape && tLandscape.w === 320 && tLandscape.h === 180, 'landscape thumb ' + JSON.stringify(tLandscape));
    assert(tLarge && tLarge.w === 320 && tLarge.h >= 210 && tLarge.h <= 216, 'large thumb ' + JSON.stringify(tLarge));
    assert(tPortrait && tPortrait.w === 320 && tPortrait.h === 480, 'portrait thumb ' + JSON.stringify(tPortrait));
    assert(tWide && tWide.w === 320 && tWide.h >= 80 && tWide.h <= 86, 'wide thumb ' + JSON.stringify(tWide));
    /* 方向键选择 + Enter 打开 */
    await exec("window.__pot.key('ArrowRight')");
    s = await snap();
    assert(s.gridSelected === 1, 'ArrowRight in grid -> 1, got ' + s.gridSelected);
    await exec("window.__pot.key('Enter')");
    await waitImage();
    s = await snap();
    assert(s.view === 'single' && s.gridVisible === false && s.index === 1, 'Enter opens selected grid item: ' + s.index);
    /* 再次打开网格，点击第 6 个缩略图 */
    await exec("window.__pot.cmd('toggleGrid')");
    await sleep(150);
    s = await snap();
    assert(s.view === 'grid' && s.gridCurrent === 1, 'reopen grid keeps current');
    await exec('window.__pot.clickGrid(5)');
    await waitImage();
    s = await snap();
    assert(s.view === 'single' && s.index === 5 && s.playlistCurrent === 5, 'grid click opens index 5: ' + s.index);
    return { cells: thumbs.length, thumbsLoaded: thumbs.filter((t) => t.w > 0).length, thumbSizes: thumbs.map((t) => t.w + 'x' + t.h) };
  });

  /* 7. 侧栏显示 / 隐藏并重新适应窗口 */
  await step('sidebar_toggle', async () => {
    await exec('window.__pot.loadImage(0)');
    await waitImage();
    let s = await snap();
    assert(s.sidebarVisible && s.sidebarWidth > 200, 'sidebar visible');
    const stage0 = { w: s.stageW, h: s.stageH, scale: s.scale };
    await exec("window.__pot.cmd('toggleSidebar')");
    await sleep(200);
    s = await snap();
    const stageHidden = { w: s.stageW, h: s.stageH, scale: s.scale };
    assert(s.sidebarVisible === false && s.sidebarWidth === 0, 'sidebar hidden');
    assert(stageHidden.w > stage0.w, 'stage widened: ' + stage0.w + ' -> ' + stageHidden.w);
    const refit = core.fitScale(1280, 720, stageHidden.w, stageHidden.h, 0);
    assert(Math.abs(stageHidden.scale - refit) < 1e-6, 'auto refit after resize: ' + stageHidden.scale + ' vs ' + refit);
    await exec("window.__pot.key('b', { ctrlKey: true })");
    await sleep(200);
    s = await snap();
    assert(s.sidebarVisible === true && s.sidebarWidth > 200, 'sidebar restored via Ctrl+B');
    assert(Math.abs(s.scale - stage0.scale) < 1e-6 && s.stageW === stage0.w, 'layout restored');
    return { stageWide: stage0.w + ' -> ' + stageHidden.w + ' -> ' + s.stageW, refitScale: +stageHidden.scale.toFixed(4) };
  });

  /* 8. 幻灯片：开始 / 进度 / 自动切换 / 暂停 / 继续 / 网格自动暂停 / 间隔 */
  await step('slideshow', async () => {
    await exec('window.__pot.loadImage(0)');
    await waitImage();
    let s = await snap();
    assert(s.slideshowActive === false, 'initially stopped');
    await exec("window.__pot.cmd('setInterval:2000')");
    s = await snap();
    assert(s.slideshowInterval === 2000, 'interval 2000');
    assert((await exec('document.getElementById("interval-select").value')) === '2000', 'select synced');

    await exec("window.__pot.key(' ')");
    await sleep(260);
    s = await snap();
    assert(s.slideshowActive === true, 'Space starts slideshow');
    assert(s.progressWidth !== '0%' && s.progressWidth !== '0.00%' && parseFloat(s.progressWidth) > 0, 'progress moving: ' + s.progressWidth);

    const startIdx = s.index;
    await sleep(1200);
    s = await snap();
    const midWidth = parseFloat(s.progressWidth);
    assert(s.index === startIdx, 'not advanced before interval (index ' + s.index + ')');
    assert(midWidth > 0.5, 'mid progress > 0: ' + s.progressWidth);

    await sleep(1300); // 总计约 2.5s > 2s
    s = await snap();
    assert(s.index === startIdx + 1, 'auto advanced after 2s: index ' + s.index);
    assert(s.progressText === '2 / ' + N, 'progress text ' + s.progressText);

    /* 空格暂停 */
    await exec("window.__pot.key(' ')");
    s = await snap();
    assert(s.slideshowActive === false, 'Space pauses');
    const pausedIdx = s.index;
    const pausedWidth = s.progressWidth;
    await sleep(2300);
    s = await snap();
    assert(s.slideshowActive === false && s.index === pausedIdx, 'stays paused: ' + s.index);
    assert(s.progressWidth === pausedWidth, 'progress frozen: ' + s.progressWidth + ' vs ' + pausedWidth);

    /* 恢复：从剩余时间继续，随后自动切换 */
    await exec("window.__pot.cmd('toggleSlideshow')");
    s = await snap();
    assert(s.slideshowActive === true, 'resumed');
    await sleep(1800);
    s = await snap();
    assert(s.index === core.nextIndex(pausedIdx, N, 1, true), 'resumed slide advances: ' + s.index);

    /* 播放中改间隔为 5 秒 */
    await exec("window.__pot.cmd('setInterval:5000')");
    s = await snap();
    assert(s.slideshowInterval === 5000 && s.slideshowActive === true, 'interval 5000 while playing');
    const idx5 = s.index;
    await sleep(1600);
    s = await snap();
    assert(s.index === idx5, '5s interval not yet elapsed at 1.6s');

    /* 网格视图自动暂停 */
    await exec("window.__pot.key('g')");
    s = await snap();
    assert(s.view === 'grid' && s.slideshowActive === false, 'grid pauses slideshow');
    await exec("window.__pot.key('g')");
    await sleep(150);
    await waitImage();
    s = await snap();
    assert(s.view === 'single');

    /* 播放中点击进度条：跳转并重置计时 */
    await exec("window.__pot.cmd('setInterval:2000')");
    await exec("window.__pot.cmd('toggleSlideshow')");
    await sleep(150);
    const seek = await exec('(async () => {\n' +
      '  const track = document.getElementById("progress-track");\n' +
      '  const r = track.getBoundingClientRect();\n' +
      '  const wrap = document.getElementById("progress-wrap");\n' +
      '  wrap.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, pointerId: 9, button: 0, clientX: r.left + r.width * 0.75, clientY: r.top + r.height / 2 }));\n' +
      '  wrap.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, cancelable: true, pointerId: 9, button: 0, clientX: r.left + r.width * 0.75, clientY: r.top + r.height / 2 }));\n' +
      '  return true;\n' +
      '})()');
    await waitImage();
    s = await snap();
    assert(seek === true && s.index === core.indexFromProgress(0.75, N), 'progress seek -> ' + s.index + ' expected ' + core.indexFromProgress(0.75, N));
    await exec("window.__pot.cmd('toggleSlideshow')");
    s = await snap();
    assert(s.slideshowActive === false, 'paused after seek test');
    await exec("window.__pot.cmd('setInterval:3000')");
    s = await snap();
    assert(s.slideshowInterval === 3000, 'interval restored to 3000');
    return { autoAdvance: true, pauseResume: true, gridPauses: true, seekIndex: s.index };
  });

  /* 9. 重命名（含非法名称校验与改名还原） */
  await step('rename', async () => {
    await exec('window.__pot.loadImage(0)');
    await waitImage();
    let s = await snap();
    const oldName = s.name;
    const targetName = 'renamed-测试.png';
    await exec("window.__pot.cmd('rename')");
    await sleep(100);
    s = await snap();
    assert(s.modalVisible && s.modalTitle === '重命名', 'rename modal open');
    assert(s.modalInput === oldName, 'input prefilled: ' + s.modalInput);
    await exec("window.__pot.setRenameValue('bad.txt')");
    s = await snap();
    assert(s.modalError.indexOf('扩展名') !== -1, 'extension error: ' + s.modalError);
    assert(s.modalButtons.find((b) => b.id === 'rename-ok').disabled === true, 'confirm disabled for bad ext');
    await exec("window.__pot.setRenameValue('a?b.png')");
    s = await snap();
    assert(s.modalError.length > 0 && s.modalButtons.find((b) => b.id === 'rename-ok').disabled === true, 'illegal char error: ' + s.modalError);
    await exec('window.__pot.setRenameValue(' + JSON.stringify(targetName) + ')');
    s = await snap();
    assert(s.modalError === '' && s.modalButtons.find((b) => b.id === 'rename-ok').disabled === false, 'valid name enables confirm');
    await exec("window.__pot.clickModalButton('rename-ok')");
    await waitFor(async () => { const x = await snap(); return !x.modalVisible && x.name === targetName; }, 6000, 'rename applied');
    await waitImage();
    s = await snap();
    const newIndex = s.index;
    assert(s.path === path.join(sampleDir, targetName), 'path updated: ' + s.path);
    assert(s.playlistCurrentName === targetName && s.statusName === targetName, 'playlist/status updated');
    assert(s.playlistCurrent === newIndex, 'playlist index matches state');
    assert(fs.existsSync(path.join(sampleDir, targetName)) && !fs.existsSync(path.join(sampleDir, oldName)), 'file renamed on disk');
    assert(expectedNames.indexOf(targetName) === -1 || true);
    const resortedExpected = expectedNames.map((n) => (n === oldName ? targetName : n)).sort(core.naturalCompare);
    assert(s.items.join('|') === resortedExpected.join('|'), 'resorted after rename: ' + s.items.join(','));
    assert(s.name === resortedExpected[newIndex], 'index points to renamed file');

    /* 改名还原 */
    await exec("window.__pot.cmd('rename')");
    await sleep(100);
    await exec('window.__pot.setRenameValue(' + JSON.stringify(oldName) + ')');
    await exec("window.__pot.clickModalButton('rename-ok')");
    await waitFor(async () => { const x = await snap(); return !x.modalVisible && x.name === oldName; }, 6000, 'rename back');
    await waitImage();
    s = await snap();
    assert(s.index === 0 && s.name === oldName, 'restored to index 0: ' + s.index + ' ' + s.name);
    assert(fs.existsSync(path.join(sampleDir, oldName)) && !fs.existsSync(path.join(sampleDir, targetName)), 'renamed back on disk');
    assert(s.items.join('|') === expectedNames.join('|'), 'order restored');
    return { from: oldName, to: targetName, newIndex: newIndex, restored: true };
  });

  /* 10. 删除：取消保留、确认后移入回收站、删到最后一张进入空状态 */
  await step('delete_to_recycle_bin', async () => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    const copyName = 'to-delete.png';
    fs.copyFileSync(path.join(sampleDir, expectedNames[0]), path.join(tmpDir, copyName));
    fs.copyFileSync(path.join(sampleDir, expectedNames[1]), path.join(tmpDir, 'keep.png'));
    await exec('window.__pot.openFolder(' + JSON.stringify(tmpDir) + ')');
    await waitImage();
    let s = await snap();
    assert(s.count === 2 && s.items[0] === 'keep.png' && s.index === 0, 'tmp folder opened: ' + JSON.stringify(s.items));
    await exec('window.__pot.loadImage(1)'); // to-delete.png
    await waitImage();
    s = await snap();
    assert(s.name === copyName, 'selected to-delete: ' + s.name);

    /* 取消 */
    await exec("window.__pot.cmd('delete')");
    await sleep(100);
    s = await snap();
    assert(s.modalVisible && s.modalTitle === '删除图片', 'delete confirm modal');
    assert(s.modalButtons.find((b) => b.id === 'modal-ok').text === '移到回收站', 'confirm button text');
    await exec("window.__pot.clickModalButton('modal-cancel')");
    await sleep(150);
    s = await snap();
    assert(!s.modalVisible && s.count === 2 && fs.existsSync(path.join(tmpDir, copyName)), 'cancel keeps file');

    /* 确认删除 */
    await exec("window.__pot.cmd('delete')");
    await sleep(100);
    await exec("window.__pot.clickModalButton('modal-ok')");
    await waitFor(async () => { const x = await snap(); return x.count === 1; }, 10000, 'delete applied');
    await waitImage();
    s = await snap();
    assert(s.items.length === 1 && s.items[0] === 'keep.png', 'list after delete: ' + JSON.stringify(s.items));
    assert(!fs.existsSync(path.join(tmpDir, copyName)), 'file moved out of folder');
    assert(s.name === 'keep.png' && s.index === 0, 'switched to remaining image: ' + s.name);
    assert(s.toast.indexOf('已移到回收站') !== -1, 'toast: ' + s.toast);

    /* 再删最后一张 */
    await exec("window.__pot.cmd('delete')");
    await sleep(100);
    await exec("window.__pot.clickModalButton('modal-ok')");
    await waitFor(async () => { const x = await snap(); return x.count === 0; }, 10000, 'last delete applied');
    s = await snap();
    assert(s.emptyVisible === true && s.count === 0 && s.items.length === 0, 'empty state after last delete');
    assert(s.emptyTitle === '该文件夹中没有图片', 'empty title: ' + s.emptyTitle);
    assert(s.statusName === '未打开图片' && s.statusIndex === '0 / 0', 'status cleared');
    assert(!fs.existsSync(path.join(tmpDir, 'keep.png')), 'last file moved out');
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return { trashed: copyName, cancelKept: true, emptyAfterLast: true };
  });

  /* 11. 损坏图片 / 空文件夹 / 不存在路径 / 不支持文件 / 按文件路径打开定位 */
  await step('error_and_empty_states', async () => {
    await exec('window.__pot.openFolder(' + JSON.stringify(corruptDir) + ')');
    const img = await waitImage();
    let s = await snap();
    assert(img.ok === false && s.imageState === 'error', 'corrupt image -> error state');
    assert(s.errorVisible === true && s.count === 1, 'error placeholder visible');
    assert(s.statusDims === '无法读取', 'status dims: ' + s.statusDims);

    const emptyDir = path.join(tmpDir, 'empty');
    fs.mkdirSync(emptyDir, { recursive: true });
    await exec('window.__pot.openFolder(' + JSON.stringify(emptyDir) + ')');
    await sleep(80);
    s = await snap();
    assert(s.count === 0 && s.emptyVisible === true && s.emptyTitle === '该文件夹中没有图片', 'empty folder state');
    assert(s.statusIndex === '0 / 0' && s.statusName === '未打开图片', 'empty status');
    await exec("window.__pot.cmd('next')");
    await exec("window.__pot.cmd('toggleSlideshow')");
    await sleep(60);
    s = await snap();
    assert(s.slideshowActive === false && s.toast.indexOf('没有可播放') !== -1, 'slideshow refused on empty: ' + s.toast);

    const missing = await exec('window.__pot.openPaths([' + JSON.stringify(path.join(tmpDir, 'nope.png')) + '])');
    s = await snap();
    assert(missing === false && s.toast.indexOf('未找到') !== -1, 'missing path toast: ' + s.toast);

    const txt = path.join(tmpDir, 'x.txt');
    fs.writeFileSync(txt, 'txt');
    const unsupported = await exec('window.__pot.openPaths([' + JSON.stringify(txt) + '])');
    s = await snap();
    assert(unsupported === false && s.toast.indexOf('不支持') !== -1, 'unsupported toast: ' + s.toast);

    const openTarget = path.join(sampleDir, expectedNames[4]);
    const opened = await exec('window.__pot.openPaths([' + JSON.stringify(openTarget) + '])');
    const img2 = await waitImage();
    s = await snap();
    assert(opened === true && s.index === 4 && s.name === expectedNames[4] && img2.ok, 'openPaths selects file: ' + s.name);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return { corrupt: true, emptyFolder: true, openByFile: expectedNames[4] };
  });

  /* 11.5 稳定性：并发打开竞态 / 损坏图片隔离 / 超长中文路径 / 缓存上限 */
  await step('stability_and_cache', async () => {
    const lpPath = (p) => (process.platform === 'win32' && p.length >= 240 && !p.startsWith('\\\\?\\') ? '\\\\?\\' + p : p);
    /* 并发 openFolder：先发起 sampleDir、后发起 corruptDir；最后一次请求必须胜出 */
    const race = await exec('(async () => {\n' +
      '  const p1 = window.__pot.openFolder(' + JSON.stringify(sampleDir) + ');\n' +
      '  const p2 = window.__pot.openFolder(' + JSON.stringify(corruptDir) + ');\n' +
      '  await Promise.allSettled([p1, p2]);\n' +
      '  await new Promise((res) => setTimeout(res, 200));\n' +
      '  const s = window.__pot.snapshot();\n' +
      '  return { folder: s.folder, count: s.count };\n' +
      '})()');
    assert(race.folder === corruptDir && race.count === 1, 'stale openFolder result must be discarded: ' + JSON.stringify(race));
    const imgBad = await waitImage(6000).catch(() => ({ ok: false, state: 'timeout' }));
    let s = await snap();
    assert(s.imageState === 'error' && s.errorVisible === true && imgBad.ok === false, 'corrupt folder shows error placeholder');
    const back = await exec('window.__pot.openFolder(' + JSON.stringify(sampleDir) + ').then(() => window.__pot.waitImage())');
    assert(back.ok === true && back.width === 1280 && back.height === 720, 'switch to normal folder works after corrupt: ' + JSON.stringify(back));

    /* 超长中文路径（>260 字符） */
    fs.mkdirSync(tmpDir, { recursive: true });
    const longRoot = path.join(tmpDir, '长路径测试');
    let dir = longRoot;
    for (const seg of ['第一层-很长的中文目录名称用于测试超长路径处理', '第二层-继续增加路径长度以超过传统260字符上限', '第三层-仍然是很长很长的中文文件夹名称', '第四层-最终目录']) {
      dir = path.join(dir, seg);
    }
    const longFile = path.join(dir, '超长路径下的图片.png');
    fs.mkdirSync(lpPath(dir), { recursive: true });
    fs.copyFileSync(path.join(sampleDir, expectedNames[0]), lpPath(longFile));
    assert(longFile.length > 260, 'long path length ' + longFile.length);
    await exec('window.__pot.openFolder(' + JSON.stringify(dir) + ')');
    const longImg = await waitImage(10000);
    s = await snap();
    assert(longImg.ok === true && s.count === 1 && s.name === '超长路径下的图片.png' && s.naturalW === 1280 && s.naturalH === 720,
      'long path open: ' + JSON.stringify({ ok: longImg.ok, count: s.count, name: s.name, w: s.naturalW, h: s.naturalH }));

    /* 缓存上限与统计钩子 */
    const stats = await exec('typeof window.__pot.stats === "function" ? window.__pot.stats() : null');
    assert(stats && stats.thumbCacheLimitBytes > 0 && stats.blobCacheLimitBytes > 0, 'stats/limits exposed');
    assert(stats.thumbCacheBytes <= stats.thumbCacheLimitBytes && stats.blobCacheBytes <= stats.blobCacheLimitBytes, 'cache within limits: ' + JSON.stringify(stats));
    fs.rmSync(tmpDir, { recursive: true, force: true });
    return { raceDiscarded: true, corruptThenGood: true, longPathLen: longFile.length, cache: { thumbs: stats.thumbCacheEntries, blobMB: +(stats.blobCacheBytes / 1048576).toFixed(2) } };
  });

  /* 12. 菜单与弹窗 */
  await step('menus_and_dialogs', async () => {
    await exec("window.__pot.openMenu('file')");
    let items = await exec('window.__pot.menuItems()');
    assert(items.some((i) => i.label.indexOf('打开图片') === 0 && !i.disabled), 'file menu items');
    assert(items.some((i) => i.label === '移到回收站' && !i.disabled), 'delete menu enabled');
    await exec("window.__pot.openMenu('view')");
    items = await exec('window.__pot.menuItems()');
    assert(items.some((i) => i.label === '缩略图网格' && i.checked === ''), 'grid unchecked in single view');
    assert(items.some((i) => i.label === '播放列表' && i.checked === '✓'), 'sidebar checked');
    await exec("window.__pot.openMenu('play')");
    items = await exec('window.__pot.menuItems()');
    assert(items.some((i) => i.label === '3 秒' && i.checked === '✓'), '3s interval checked');
    assert(items.some((i) => i.label.indexOf('幻灯片') === 0), 'slideshow item');
    await exec("window.__pot.openMenu('help')");
    items = await exec('window.__pot.menuItems()');
    assert(items.some((i) => i.label === '快捷键说明'), 'help menu');
    await exec('document.body.click()');
    let s = await snap();
    assert(s.modalVisible === false, 'menu closed');

    await exec("window.__pot.cmd('shortcuts')");
    await sleep(100);
    s = await snap();
    assert(s.modalVisible && s.modalTitle === '快捷键说明', 'shortcuts modal');
    const rows = await exec('document.querySelectorAll("#modal-root .kbd-table tr").length');
    assert(rows > 15, 'shortcut rows ' + rows);
    await exec("window.__pot.key('Escape')");
    await sleep(80);
    s = await snap();
    assert(s.modalVisible === false, 'Escape closes modal');

    await exec("window.__pot.cmd('about')");
    await sleep(100);
    s = await snap();
    assert(s.modalVisible && s.modalTitle === '关于 Pot 看图', 'about modal');
    const closed = await exec('(() => { const b = document.querySelector("#modal-root .modal-foot .btn"); if (b) { b.click(); return true; } return false; })()');
    await sleep(80);
    s = await snap();
    assert(closed === true && s.modalVisible === false, 'about closed');

    /* 静默模式：默认不断言窗口置顶切换（避免影响用户桌面）；POT_TEST_ALLOW_DESKTOP=1 时才执行 */
    let alwaysOnTopTested = false;
    if (process.env.POT_TEST_ALLOW_DESKTOP === '1') {
      await exec("window.__pot.cmd('toggleAlwaysOnTop')");
      await sleep(150);
      s = await snap();
      assert(s.alwaysOnTop === true && win.isAlwaysOnTop() === true, 'always on top on');
      await exec("window.__pot.cmd('toggleAlwaysOnTop')");
      await sleep(150);
      s = await snap();
      assert(s.alwaysOnTop === false && win.isAlwaysOnTop() === false, 'always on top off');
      alwaysOnTopTested = true;
    }
    return { menus: ['file', 'view', 'play', 'help'], shortcutRows: rows, alwaysOnTop: alwaysOnTopTested ? 'tested' : 'skipped(quiet mode)' };
  });

  /* 13. 全屏：双击画面进入、Esc 退出、F11 切换 */
  await step('fullscreen', async () => {
    /* 静默模式：默认不真正切换全屏（避免影响用户桌面）；POT_TEST_ALLOW_DESKTOP=1 时才执行 */
    if (process.env.POT_TEST_ALLOW_DESKTOP !== '1') {
      const s0 = await snap();
      assert(s0.fullscreen === false && s0.bodyClasses.indexOf('fullscreen') === -1, 'initial not fullscreen');
      return { skipped: 'quiet mode：未执行真实全屏切换（POT_TEST_ALLOW_DESKTOP=1 可启用）' };
    }
    await exec('document.getElementById("stage").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true, clientX: 400, clientY: 300 }))');
    await waitFor(async () => win.isFullScreen(), 6000, 'enter fullscreen via double click');
    await sleep(350);
    let s = await snap();
    assert(s.fullscreen === true && s.bodyClasses.indexOf('fullscreen') !== -1, 'renderer fullscreen state: ' + s.bodyClasses);
    await exec("window.__pot.key('Escape')");
    await waitFor(async () => !win.isFullScreen(), 6000, 'exit fullscreen via Esc');
    await sleep(350);
    s = await snap();
    assert(s.fullscreen === false && s.bodyClasses.indexOf('fullscreen') === -1, 'renderer exited fullscreen: ' + s.bodyClasses);
    await exec("window.__pot.key('F11')");
    await waitFor(async () => win.isFullScreen(), 6000, 'enter fullscreen via F11');
    await sleep(350);
    s = await snap();
    assert(s.fullscreen === true, 'F11 entered fullscreen');
    await exec("window.__pot.key('F11')");
    await waitFor(async () => !win.isFullScreen(), 6000, 'exit fullscreen via F11');
    await sleep(350);
    s = await snap();
    assert(s.fullscreen === false && s.bodyClasses.indexOf('fullscreen') === -1, 'F11 exited fullscreen: ' + s.bodyClasses);
    return { dblclick: true, escExit: true, f11Toggle: true };
  });

  /* 14. 设置持久化（窗口状态 + 上次目录 + 间隔） */
  await step('settings_persistence', async () => {
    await exec('window.__pot.openFolder(' + JSON.stringify(sampleDir) + ')');
    await waitImage();
    await exec('window.__pot.savePrefsNow()');
    await sleep(120);
    assert(fs.existsSync(settingsPath), 'settings file exists: ' + settingsPath);
    const data = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    assert(data.prefs.lastFolder === sampleDir, 'lastFolder: ' + data.prefs.lastFolder);
    assert(data.prefs.lastFile === path.join(sampleDir, expectedNames[0]), 'lastFile: ' + data.prefs.lastFile);
    assert(data.prefs.slideshowIntervalMs === 3000, 'interval: ' + data.prefs.slideshowIntervalMs);
    assert(data.prefs.wheelMode === 'zoom' && data.prefs.sidebarVisible === true, 'wheel/sidebar prefs');
    assert(data.prefs.sortMode === 'name-asc', 'sortMode persisted: ' + data.prefs.sortMode);
    assert(Array.isArray(data.prefs.treeRoots) && data.prefs.treeRoots.some((p) => p.toLowerCase() === sampleDir.toLowerCase()), 'treeRoots persisted: ' + JSON.stringify(data.prefs.treeRoots));
    assert(Array.isArray(data.prefs.hiddenFolders), 'hiddenFolders persisted');
    assert(data.window && data.window.width >= 780 && data.window.height >= 520, 'window bounds: ' + JSON.stringify(data.window));
    assert(data.alwaysOnTop === false, 'alwaysOnTop: ' + data.alwaysOnTop);
    return { settingsPath: settingsPath, prefs: data.prefs, window: data.window };
  });

  /* 15. 截图（真实渲染结果，供人工查看） */
  await step('screenshots', async () => {
    await exec('document.getElementById("toast").hidden = true');
    await exec('window.__pot.resetTreeRoots([' + JSON.stringify(sampleDir) + '])');
    await waitImage();
    await sleep(150);
    await exec('document.getElementById("toast").hidden = true');
    await exec('window.__pot.cmd("fit")');
    await sleep(500);
    /* 只用隐藏窗口的 capturePage 截图：绝不 show 窗口；若隐藏窗口无法取像则保留已有截图并记录 skipped */
    let cap = await win.webContents.capturePage();
    let buf = cap.toPNG();
    if (cap.isEmpty() || buf.length < 5000) {
      await exec('window.__pot.cmd("toggleGrid")').catch(() => {});
      await exec('window.__pot.cmd("toggleGrid")').catch(() => {});
      return { skipped: '隐藏窗口 capturePage 返回空图，保留已有截图（未弹出窗口）' };
    }
    fs.mkdirSync(docsDir, { recursive: true });
    const mainPath = path.join(docsDir, 'screenshot-main.png');
    fs.writeFileSync(mainPath, buf);
    const mainSize = cap.getSize();

    await exec("window.__pot.cmd('toggleGrid')");
    await exec('(async () => {\n' +
      '  const imgs = Array.from(document.querySelectorAll("#grid-list img"));\n' +
      '  const t = Date.now() + 6000;\n' +
      '  while (Date.now() < t) { await new Promise((r) => setTimeout(r, 80)); if (imgs.every((im) => im.complete && im.naturalWidth > 0)) break; }\n' +
      '})()');
    await sleep(500);
    cap = await win.webContents.capturePage();
    buf = cap.toPNG();
    assert(!cap.isEmpty() && buf.length > 5000, 'grid screenshot too small: ' + buf.length);
    const gridPath = path.join(docsDir, 'screenshot-grid.png');
    fs.writeFileSync(gridPath, buf);
    const gridSize = cap.getSize();

    await exec("window.__pot.cmd('toggleGrid')");
    await sleep(200);
    await exec('window.__pot.cmd("fit")');
    return {
      main: { file: 'docs/screenshot-main.png', size: mainSize.width + 'x' + mainSize.height, kb: Math.round(fs.statSync(mainPath).size / 1024) },
      grid: { file: 'docs/screenshot-grid.png', size: gridSize.width + 'x' + gridSize.height, kb: Math.round(fs.statSync(gridPath).size / 1024) },
    };
  });

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  const report = {
    time: new Date().toISOString(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    sampleDir: sampleDir,
    sampleCount: N,
    expectedOrder: expectedNames,
    total: results.length,
    passed: passed,
    failed: failed,
    consoleErrors: consoleErrors,
    results: results,
  };
  try {
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(path.join(docsDir, 'selftest-report.json'), JSON.stringify(report, null, 2), 'utf8');
  } catch (e) { /* ignore */ }

  console.log('SELFTEST_SUMMARY ' + JSON.stringify({ total: results.length, passed: passed, failed: failed, consoleErrors: consoleErrors.length }));
  if (consoleErrors.length) console.log('SELFTEST_CONSOLE_ERRORS ' + JSON.stringify(consoleErrors.slice(0, 10)));
  return failed === 0 && consoleErrors.length === 0 ? 0 : 1;
}

module.exports = { runSelfTest };
