'use strict';
/* 获取内置视频解码器 ffmpeg.exe（来自 PyPI 上 imageio-ffmpeg 的 Windows 静态构建，gyan.dev essentials 版）
   用法：node scripts/fetch-ffmpeg.js
   产物：vendor/ffmpeg/ffmpeg.exe（已 gitignore；构建时由 build.rs 用 zstd 压缩内嵌进 exe，运行期懒解压） */
const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const cp = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'vendor', 'ffmpeg', 'ffmpeg.exe');
const PKG = process.env.FFMPEG_PYPI_PKG || 'imageio-ffmpeg';
const VER = process.env.FFMPEG_PYPI_VERSION || '';

function httpGet(url, dest, redirects) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'pot-image-viewer-fetch-ffmpeg' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (redirects || 0) < 5) {
        res.resume();
        resolve(httpGet(new URL(res.headers.location, url).toString(), dest, (redirects || 0) + 1));
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(new Error('HTTP ' + res.statusCode + ' ' + url)); return; }
      if (!dest) {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks)));
        return;
      }
      const f = fs.createWriteStream(dest);
      res.pipe(f);
      f.on('finish', () => f.close(() => resolve(dest)));
      f.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(60000, () => req.destroy(new Error('timeout')));
  });
}

(async () => {
  if (fs.existsSync(OUT) && fs.statSync(OUT).size > 50000000 && !process.argv.includes('--force')) {
    console.log('已存在：' + OUT + '（' + fs.statSync(OUT).size + ' 字节）');
    return;
  }
  console.log('[1/3] 查询 PyPI ' + PKG + ' 可用版本 ...');
  const meta = JSON.parse((await httpGet('https://pypi.org/pypi/' + PKG + '/json')).toString('utf8'));
  const ver = VER || meta.info.version;
  const files = meta.releases[ver] || [];
  const pick = files.find((f) => /win_amd64\.whl$/.test(f.filename)) || files.find((f) => /win32\.whl$/.test(f.filename));
  if (!pick) throw new Error('找不到 Windows wheel（版本 ' + ver + '）');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pot-ffmpeg-'));
  const whl = path.join(tmpDir, 'ffmpeg.whl');
  console.log('[2/3] 下载 ' + pick.filename + '（' + (pick.size / 1048576).toFixed(1) + ' MB）...');
  await httpGet(pick.url, whl, 0);
  const zipDir = path.join(tmpDir, 'unz');
  fs.mkdirSync(zipDir, { recursive: true });
  const zipPath = path.join(tmpDir, 'ffmpeg.zip');
  fs.copyFileSync(whl, zipPath);
  const ps = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Expand-Archive -LiteralPath '" + zipPath.replace(/'/g, "''") + "' -DestinationPath '" + zipDir.replace(/'/g, "''") + "' -Force"], { stdio: 'inherit', windowsHide: true });
  if (ps.status !== 0) throw new Error('解压 wheel 失败');
  let exe = null;
  (function walk(d) {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/ffmpeg.*\.exe$/i.test(ent.name)) exe = p;
    }
  })(zipDir);
  if (!exe) throw new Error('wheel 里没有找到 ffmpeg.exe');
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.copyFileSync(exe, OUT);
  const st = fs.statSync(OUT);
  console.log('[3/3] 完成：' + OUT + '（' + st.size + ' 字节 / ' + (st.size / 1048576).toFixed(1) + ' MB）');
  const v = cp.spawnSync(OUT, ['-hide_banner', '-version'], { encoding: 'utf8', windowsHide: true });
  console.log(String(v.stdout || '').split('\n')[0]);
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
})().catch((e) => { console.error('获取 ffmpeg 失败：' + (e && e.message || e)); process.exit(1); });
