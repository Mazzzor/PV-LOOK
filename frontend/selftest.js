/* Pot 看图 —— Tauri 版端到端自测（仅在 app_init 返回 selftest 配置时运行；窗口保持隐藏） */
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

    const sampleDir = cfg.sampleDir;
    const tmpDir = cfg.tmpDir;
    const corruptDir = cfg.corruptDir;
    const api = window.potApi;
    const join = (a, b) => a.replace(/[\\/]+$/, '') + '\\' + b;
    const N = cfg.expectedNames.length;
    const expectedNames = cfg.expectedNames;

    await step('app_ready', async () => {
      const s = await snap();
      assert(s.ready === true, 'ready flag');
      assert(s.count === 0 && s.emptyVisible === true, 'initial empty state');
      return { title: document.title, panel: s.panelTitle };
    });

    await step('open_folder', async () => {
      await pot().openFolder(sampleDir);
      const img = await waitImage();
      const s = await snap();
      assert(s.count === N, 'count ' + s.count);
      assert(JSON.stringify(s.items) === JSON.stringify(expectedNames), 'order ' + JSON.stringify(s.items));
      assert(img.ok && s.naturalW === 1280 && s.naturalH === 720, 'first image ' + JSON.stringify(img));
      assert(s.playlistCurrent === 0 && s.playlistCurrentName === expectedNames[0], 'highlight');
      assert(s.treeRootCount >= 1 && s.panelTitle === '播放列表', 'tree panel');
      assert(s.sidebarVisible && s.sidebarWidth > 200, 'sidebar visible');
      assert(Math.abs(s.scale - core().fitScale(1280, 720, s.stageW, s.stageH, 0)) < 1e-6, 'fit scale');
      return { count: s.count, stage: s.stageW + 'x' + s.stageH };
    });

    function core() { return window.PlayerCore; }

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
      await pot().openFolder(tree.rootA);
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
      await pot().openFolder(listDir);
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
      await pot().openFolder(sampleDir);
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
      pot().cmd('rename');
      await sleep(80);
      pot().setRenameValue(oldName);
      pot().clickModalButton('rename-ok');
      await waitUntil(async () => { const x = await snap(); return !x.modalVisible && x.name === oldName; }, 6000, 'renamed back');
      await waitImage();

      /* 删除：取消保留 → 确认进回收站 */
      const delDir = cfg.delDir;
      await pot().openFolder(delDir);
      await waitImage();
      s = await snap();
      assert(s.count === 2, 'del fixture ' + s.count);
      const firstItem = s.name;
      const otherItem = s.items.find((n) => n !== firstItem);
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
      pot().cmd('delete');
      await sleep(80);
      pot().clickModalButton('modal-ok');
      await waitUntil(async () => { const x = await snap(); return x.count === 0; }, 10000, 'last deleted');
      s = await snap();
      assert(s.emptyVisible && s.emptyTitle === '该文件夹中没有图片', 'empty state');
      return { ok: true };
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
      const s = await snap();
      return { folder: s.folder };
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
