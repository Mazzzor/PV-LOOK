'use strict';

const {
  app, BrowserWindow, ipcMain, dialog, shell, Menu, protocol, screen,
} = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

const core = require('./src/core');
const fileService = require('./src/file-service');

const PROCESS_START = Date.now();
const IS_SELFTEST = process.argv.includes('--selftest');
const IS_PERF = process.argv.includes('--perf');
const TITLE_BAR_HEIGHT = 36;
const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 820;

/* 固定应用名，保证便携版/开发模式都把设置写到 %APPDATA%\PotImageViewer（用户目录） */
app.setName('PotImageViewer');
if (process.platform === 'win32') app.setAppUserModelId('com.mazzzor.potimageviewer');

/* 性能基准模式：暴露 gc() 以便测量堆内存 */
if (IS_PERF) {
  app.commandLine.appendSwitch('js-flags', '--expose-gc');
}

/* 测试模式 / 冒烟测试使用独立的 userData 目录，不污染真实设置 */
if (IS_SELFTEST || IS_PERF || process.env.POT_USER_DATA) {
  const testData = process.env.POT_USER_DATA
    ? path.resolve(process.env.POT_USER_DATA)
    : path.join(__dirname, 'test', IS_PERF ? '.perf-userdata' : '.selftest-userdata');
  fs.mkdirSync(testData, { recursive: true });
  app.setPath('userData', testData);
}

const DEFAULT_SETTINGS = () => ({
  window: { x: null, y: null, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT, maximized: false },
  alwaysOnTop: false,
  prefs: {
    lastFolder: null,
    lastFile: null,
    slideshowIntervalMs: 3000,
    sidebarVisible: true,
    wheelMode: 'zoom',
    sortMode: 'name-asc',
    treeRoots: [],
    hiddenFolders: [],
  },
});

let settingsCache = null;
let win = null;
let pendingPaths = [];
let saveTimer = null;
let settingsSaveTimer = null;

function settingsFile() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function sanitizePrefs(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  if (typeof raw.lastFolder === 'string' && raw.lastFolder) out.lastFolder = raw.lastFolder;
  else if (raw.lastFolder === null) out.lastFolder = null;
  if (typeof raw.lastFile === 'string' && raw.lastFile) out.lastFile = raw.lastFile;
  else if (raw.lastFile === null) out.lastFile = null;
  if (core.isValidSlideshowInterval(raw.slideshowIntervalMs)) out.slideshowIntervalMs = raw.slideshowIntervalMs;
  if (typeof raw.sidebarVisible === 'boolean') out.sidebarVisible = raw.sidebarVisible;
  if (raw.wheelMode === 'zoom' || raw.wheelMode === 'page') out.wheelMode = raw.wheelMode;
  if (raw.sortMode === 'name-asc' || raw.sortMode === 'name-desc' || raw.sortMode === 'time-desc' || raw.sortMode === 'time-asc') out.sortMode = raw.sortMode;
  if (Array.isArray(raw.treeRoots)) out.treeRoots = raw.treeRoots.filter((x) => typeof x === 'string' && x).slice(0, 50);
  if (Array.isArray(raw.hiddenFolders)) out.hiddenFolders = raw.hiddenFolders.filter((x) => typeof x === 'string' && x).slice(0, 500);
  return out;
}

function sanitizeSettings(raw) {
  const base = DEFAULT_SETTINGS();
  if (!raw || typeof raw !== 'object') return base;
  if (raw.window && typeof raw.window === 'object') {
    const w = raw.window;
    if (Number.isFinite(w.width) && w.width >= 400) base.window.width = Math.round(w.width);
    if (Number.isFinite(w.height) && w.height >= 300) base.window.height = Math.round(w.height);
    if (Number.isFinite(w.x)) base.window.x = Math.round(w.x);
    if (Number.isFinite(w.y)) base.window.y = Math.round(w.y);
    base.window.maximized = !!w.maximized;
  }
  base.alwaysOnTop = !!raw.alwaysOnTop;
  base.prefs = Object.assign(base.prefs, sanitizePrefs(raw.prefs));
  return base;
}

function loadSettings() {
  if (settingsCache) return settingsCache;
  let raw = null;
  try { raw = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (e) { raw = null; }
  settingsCache = sanitizeSettings(raw);
  return settingsCache;
}

function saveSettingsNow() {
  if (!settingsCache) return;
  try {
    const file = settingsFile();
    const tmp = file + '.tmp';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(settingsCache, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch (e) {
    /* 设置写入失败不影响使用 */
  }
}

/* 偏好写入合并延迟落盘（切换图片时不再每张同步写 settings.json）；退出/关闭/显式 flush 时立即写 */
function scheduleSaveSettings(delay) {
  if (settingsSaveTimer) return;
  settingsSaveTimer = setTimeout(function () {
    settingsSaveTimer = null;
    saveSettingsNow();
  }, delay == null ? 150 : delay);
}

function flushSettings() {
  if (settingsSaveTimer) {
    clearTimeout(settingsSaveTimer);
    settingsSaveTimer = null;
  }
  saveSettingsNow();
}

function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  const s = loadSettings();
  try {
    const b = win.getNormalBounds();
    s.window = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() };
  } catch (e) { /* ignore */ }
  flushSettings();
}

function scheduleSaveWindowState() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveWindowState, 300);
}

/* 从 argv / commandLine 里挑出真实存在的路径参数 */
function pathsFromArgv(argv) {
  const list = Array.isArray(argv) ? argv.slice(app.isPackaged ? 1 : 2) : [];
  const out = [];
  for (const a of list) {
    if (!a || a.startsWith('-')) continue;
    try {
      const abs = path.resolve(a);
      if (fs.existsSync(abs)) out.push(abs);
    } catch (e) { /* ignore */ }
  }
  return out;
}

function boundsVisibleOnSomeDisplay(b) {
  if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return false;
  const displays = screen.getAllDisplays();
  return displays.some((d) => {
    const wa = d.workArea;
    const x = b.x;
    const y = b.y;
    const w = b.width || DEFAULT_WIDTH;
    const h = b.height || DEFAULT_HEIGHT;
    return x < wa.x + wa.width - 100 && x + w > wa.x + 100 && y >= wa.y - 20 && y < wa.y + wa.height - 80;
  });
}

/* ---------- 自定义协议：pot://app/<静态资源> 与 pot://img/?p=<本机图片> ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
};

/* asar 内的资源路径不能加 \\?\ 前缀（会破坏 asar 虚拟文件系统）；用户文件路径走长路径兼容 */
function fsPathFor(absPath) {
  if (String(absPath).indexOf('.asar') !== -1) return absPath;
  return fileService.toLongPath(absPath);
}

async function serveFile(absPath, extraHeaders) {
  const real = fsPathFor(absPath);
  let stat;
  try { stat = await fsp.stat(real); } catch (e) { return new Response('Not Found', { status: 404 }); }
  if (!stat.isFile()) return new Response('Not Found', { status: 404 });
  let data;
  try { data = await fsp.readFile(real); } catch (e) { return new Response('Forbidden', { status: 403 }); }
  const headers = Object.assign({
    'content-type': MIME[path.extname(absPath).toLowerCase()] || 'application/octet-stream',
    'content-length': String(data.length),
    'cache-control': 'no-store',
  }, extraHeaders || {});
  return new Response(data, { status: 200, headers: headers });
}

protocol.registerSchemesAsPrivileged([
  { scheme: 'pot', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

function setupProtocol() {
  async function serveImage(p) {
    if (!p) return new Response('Bad Request', { status: 400 });
    const abs = path.resolve(p);
    if (!core.isImageFile(abs)) return new Response('Forbidden', { status: 403 });
    try { if (!(await fsp.stat(fsPathFor(abs))).isFile()) return new Response('Not Found', { status: 404 }); }
    catch (e) { return new Response('Not Found', { status: 404 }); }
    return serveFile(abs, { 'access-control-allow-origin': '*' });
  }
  protocol.handle('pot', async (request) => {
    try {
      const url = new URL(request.url);
      if (url.host === 'img') {
        return serveImage(url.searchParams.get('p'));
      }
      if (url.host === 'app') {
        /* 与页面同源的图片入口：pot://app/__img?p=<绝对路径>&v=<mtime> */
        if (url.pathname === '/__img') return serveImage(url.searchParams.get('p'));
        const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
        const root = __dirname;
        const filePath = path.normalize(path.join(root, rel));
        if (filePath !== root && !filePath.startsWith(root + path.sep)) {
          return new Response('Forbidden', { status: 403 });
        }
        return serveFile(filePath);
      }
      return new Response('Not Found', { status: 404 });
    } catch (err) {
      return new Response('Internal Error: ' + (err && err.message), { status: 500 });
    }
  });
}

/* ---------- 窗口 ---------- */
function createWindow(opts) {
  const options = opts || {};
  const settings = loadSettings();
  const w = settings.window || {};
  const bounds = boundsVisibleOnSomeDisplay(w)
    ? { x: w.x, y: w.y, width: w.width, height: w.height }
    : { width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };

  const browserWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 780,
    minHeight: 520,
    show: false,
    backgroundColor: '#0b0d10',
    title: 'Pot 看图',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#111418', symbolColor: '#c9d1d9', height: TITLE_BAR_HEIGHT },
    icon: path.join(__dirname, 'renderer', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });

  if (w.maximized) browserWindow.maximize();
  if (settings.alwaysOnTop) browserWindow.setAlwaysOnTop(true);

  browserWindow.once('ready-to-show', () => {
    /* POT_HIDE_WINDOW=1：基准/自动化验证时窗口始终不显示（不弹前台、不抢焦点） */
    if (!options.hide && process.env.POT_HIDE_WINDOW !== '1') browserWindow.show();
  });

  browserWindow.on('enter-full-screen', () => {
    if (!browserWindow.isDestroyed()) browserWindow.webContents.send('win:fullscreen-changed', true);
  });
  browserWindow.on('leave-full-screen', () => {
    if (!browserWindow.isDestroyed()) browserWindow.webContents.send('win:fullscreen-changed', false);
  });

  browserWindow.on('resize', scheduleSaveWindowState);
  browserWindow.on('move', scheduleSaveWindowState);
  browserWindow.on('maximize', scheduleSaveWindowState);
  browserWindow.on('unmaximize', scheduleSaveWindowState);
  browserWindow.on('close', () => {
    clearTimeout(saveTimer);
    saveWindowState();
  });
  browserWindow.on('closed', () => {
    if (win === browserWindow) win = null;
  });

  browserWindow.loadURL('pot://app/renderer/index.html');

  /* 冒烟测试模式：启动后等待加载完成，输出渲染进程快照并退出（验证真实启动链路、命令行路径与记忆恢复） */
  const smokeMs = Number(process.env.POT_SMOKE_EXIT_MS || 0);
  if (smokeMs > 0 && !options.hide) {
    browserWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        let payload = null;
        try {
          const snap = await browserWindow.webContents.executeJavaScript('window.__pot ? window.__pot.snapshot() : null', true);
          payload = snap ? {
            ready: snap.ready, folder: snap.folder, count: snap.count, index: snap.index, name: snap.name,
            imageState: snap.imageState, dims: [snap.naturalW, snap.naturalH], sidebarVisible: snap.sidebarVisible,
            zoomMode: snap.zoomMode, statusZoom: snap.statusZoom, stage: [snap.stageW, snap.stageH],
            toast: snap.toast, emptyVisible: snap.emptyVisible, emptyTitle: snap.emptyTitle,
            panelTitle: snap.panelTitle, treeRootCount: snap.treeRootCount, treeRowCount: snap.treeRowCount,
            elapsedMs: Date.now() - PROCESS_START, packaged: app.isPackaged, version: app.getVersion(),
          } : null;
          console.log('SMOKE_SNAPSHOT ' + JSON.stringify(payload));
          if (process.env.POT_SMOKE_SHOT) {
            try {
              const cap = await browserWindow.webContents.capturePage();
              if (!cap.isEmpty()) fs.writeFileSync(process.env.POT_SMOKE_SHOT, cap.toPNG());
            } catch (e) { /* ignore */ }
          }
        } catch (e) {
          console.log('SMOKE_ERROR ' + (e && e.message));
          payload = { error: e && e.message };
        }
        if (process.env.POT_SMOKE_FILE) {
          try {
            fs.mkdirSync(path.dirname(process.env.POT_SMOKE_FILE), { recursive: true });
            fs.writeFileSync(process.env.POT_SMOKE_FILE, JSON.stringify(payload, null, 2), 'utf8');
          } catch (e) { /* ignore */ }
        }
        app.quit();
      }, smokeMs);
    });
  }
  return browserWindow;
}

/* ---------- IPC ---------- */
function setupIpc() {
  ipcMain.handle('app:init', () => {
    const s = loadSettings();
    const initialPaths = pendingPaths.slice();
    pendingPaths = [];
    return {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      prefs: Object.assign({}, s.prefs),
      alwaysOnTop: !!s.alwaysOnTop,
      initialPaths: initialPaths,
    };
  });

  ipcMain.handle('app:quit', () => {
    app.quit();
    return true;
  });

  ipcMain.handle('dialog:openFile', async () => {
    const s = loadSettings();
    const result = await dialog.showOpenDialog(win, {
      title: '打开图片',
      defaultPath: s.prefs.lastFolder || undefined,
      properties: ['openFile'],
      filters: [
        { name: '图片文件', extensions: core.IMAGE_EXTENSIONS.slice() },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('dialog:openFolder', async () => {
    const s = loadSettings();
    const result = await dialog.showOpenDialog(win, {
      title: '打开文件夹',
      defaultPath: s.prefs.lastFolder || undefined,
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle('fs:listImages', async (_event, folder) => {
    try {
      return await fileService.listImages(folder);
    } catch (err) {
      return { error: '无法读取文件夹：' + fileService.describeFsError(err, '文件夹'), folder: String(folder || ''), code: err && err.code };
    }
  });

  ipcMain.handle('fs:listChildren', async (_event, folder) => {
    try {
      return await fileService.listChildren(folder);
    } catch (err) {
      return { error: '无法读取文件夹：' + fileService.describeFsError(err, '文件夹'), folder: String(folder || ''), code: err && err.code };
    }
  });

  ipcMain.handle('fs:probeImage', async (_event, p) => {
    try {
      return await fileService.probeImage(p);
    } catch (err) {
      return null;
    }
  });

  ipcMain.handle('fs:resolvePath', async (_event, p) => {
    try {
      return await fileService.resolveOpenPath(p);
    } catch (err) {
      return { kind: 'missing', error: String(err && err.message) };
    }
  });

  ipcMain.handle('fs:rename', async (_event, oldPath, newName) => {
    try {
      return await fileService.renameImage(oldPath, newName);
    } catch (err) {
      return { ok: false, error: '重命名失败：' + fileService.describeFsError(err, '文件'), code: err && err.code };
    }
  });

  ipcMain.handle('fs:trash', async (_event, p) => {
    try {
      return await fileService.deleteImage(p, (abs) => shell.trashItem(abs));
    } catch (err) {
      return { ok: false, error: '移入回收站失败：' + fileService.describeFsError(err, '文件'), code: err && err.code };
    }
  });

  ipcMain.handle('shell:reveal', (_event, p) => {
    try {
      if (p && fs.existsSync(fileService.toLongPath(p))) shell.showItemInFolder(path.resolve(p));
      return true;
    } catch (e) { return false; }
  });

  ipcMain.handle('win:toggleFullScreen', () => {
    if (!win) return false;
    const next = !win.isFullScreen();
    win.setFullScreen(next);
    return next;
  });

  ipcMain.handle('win:setFullScreen', (_event, flag) => {
    if (!win) return false;
    win.setFullScreen(!!flag);
    return !!flag;
  });

  ipcMain.handle('win:setAlwaysOnTop', (_event, flag) => {
    const s = loadSettings();
    s.alwaysOnTop = !!flag;
    scheduleSaveSettings(0);
    if (win) win.setAlwaysOnTop(!!flag);
    return !!flag;
  });

  ipcMain.handle('prefs:save', (_event, patch) => {
    const s = loadSettings();
    Object.assign(s.prefs, sanitizePrefs(patch));
    scheduleSaveSettings();
    return Object.assign({}, s.prefs);
  });

  ipcMain.handle('prefs:flush', () => {
    flushSettings();
    return Object.assign({}, loadSettings().prefs);
  });

  /* 渲染进程首屏可交互：写启动耗时探针文件并退出（供 scripts/bench-startup.js 测量） */
  ipcMain.on('app:ready', () => {
    const outFile = process.env.POT_STARTUP_OUT;
    if (!outFile) return;
    try {
      fs.writeFileSync(outFile, JSON.stringify({
        elapsedMs: Date.now() - PROCESS_START,
        packaged: app.isPackaged,
        version: app.getVersion(),
        platform: process.platform,
      }), 'utf8');
    } catch (e) { /* ignore */ }
    setTimeout(function () { app.quit(); }, 30);
  });
}

/* ---------- 生命周期 ---------- */
const gotLock = (IS_SELFTEST || IS_PERF) ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  pendingPaths = pathsFromArgv(process.argv);

  app.on('second-instance', (_event, commandLine) => {
    const paths = pathsFromArgv(commandLine);
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (paths.length) {
      if (win.webContents.isLoading()) pendingPaths = pendingPaths.concat(paths);
      else win.webContents.send('app:open-paths', paths);
    }
  });

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    setupProtocol();
    setupIpc();

    if (IS_SELFTEST) {
      const settingsFile = path.join(app.getPath('userData'), 'settings.json');
      try { fs.unlinkSync(settingsFile); } catch (e) { /* ignore */ }
      settingsCache = null;
      win = createWindow({ hide: true });
      await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      let code = 1;
      try {
        const runner = require('./scripts/selftest-runner');
        code = await runner.runSelfTest({ app, win, projectDir: __dirname });
      } catch (err) {
        console.error('SELFTEST_RUNNER_ERROR', err && err.stack ? err.stack : err);
      }
      saveSettingsNow();
      app.exit(code);
      return;
    }

    if (IS_PERF) {
      const settingsFile = path.join(app.getPath('userData'), 'settings.json');
      try { fs.unlinkSync(settingsFile); } catch (e) { /* ignore */ }
      settingsCache = null;
      win = createWindow({ hide: true });
      await new Promise((resolve) => win.webContents.once('did-finish-load', resolve));
      let code = 1;
      try {
        const perf = require('./scripts/perf-runner');
        code = await perf.runPerf({ app, win, projectDir: __dirname, processStart: PROCESS_START });
      } catch (err) {
        console.error('PERF_RUNNER_ERROR', err && err.stack ? err.stack : err);
      }
      saveSettingsNow();
      app.exit(code);
      return;
    }

    win = createWindow();
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    clearTimeout(saveTimer);
    if (!IS_SELFTEST) saveWindowState();
    flushSettings();
  });
}
