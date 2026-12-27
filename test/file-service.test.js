'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const svc = require('../src/file-service');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function touch(dir, name, content) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, content == null ? 'x' : content);
  return p;
}

test('listImages：只列出图片并按自然顺序排序', async () => {
  const dir = makeTmpDir('pot-fs-list-');
  try {
    touch(dir, 'img10.png', 'a');
    touch(dir, 'img2.png', 'bb');
    touch(dir, 'img1.jpg', 'ccc');
    touch(dir, 'IMG3.WebP', 'd');
    touch(dir, 'notes.txt', 'n');
    touch(dir, 'video.mp4', 'v');
    touch(dir, '.hidden.png', 'h');
    fs.mkdirSync(path.join(dir, 'sub.png')); // 目录即使叫 .png 也不应列入

    const res = await svc.listImages(dir);
    assert.equal(res.folder, path.resolve(dir));
    assert.equal(res.name, path.basename(dir));
    assert.deepEqual(res.items.map((x) => x.name), ['img1.jpg', 'img2.png', 'IMG3.WebP', 'img10.png']);
    const img2 = res.items.find((x) => x.name === 'img2.png');
    assert.equal(img2.size, 2);
    assert.ok(img2.mtimeMs > 0);
    assert.equal(img2.path, path.join(path.resolve(dir), 'img2.png'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('listImages：不存在的目录抛错', async () => {
  await assert.rejects(() => svc.listImages(path.join(os.tmpdir(), 'definitely-not-exist-' + Date.now())));
});

test('resolveOpenPath：区分文件夹 / 图片 / 不支持 / 不存在', async () => {
  const dir = makeTmpDir('pot-fs-resolve-');
  try {
    const img = touch(dir, 'a.png', 'x');
    const txt = touch(dir, 'b.txt', 'x');
    assert.deepEqual(await svc.resolveOpenPath(dir), { kind: 'folder', folder: path.resolve(dir) });
    assert.deepEqual(await svc.resolveOpenPath(img), { kind: 'image', folder: path.resolve(dir), file: path.resolve(img) });
    assert.deepEqual(await svc.resolveOpenPath(txt), { kind: 'unsupported', folder: path.resolve(dir), file: path.resolve(txt) });
    assert.equal((await svc.resolveOpenPath(path.join(dir, 'missing.png'))).kind, 'missing');
    assert.equal((await svc.resolveOpenPath('')).kind, 'missing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renameImage：成功重命名并返回新条目', async () => {
  const dir = makeTmpDir('pot-fs-rename-');
  try {
    const p = touch(dir, 'old.png', 'hello');
    const res = await svc.renameImage(p, 'new name.png');
    assert.equal(res.ok, true);
    assert.equal(res.item.name, 'new name.png');
    assert.equal(res.item.path, path.join(path.resolve(dir), 'new name.png'));
    assert.equal(res.item.size, 5);
    assert.equal(fs.existsSync(p), false);
    assert.equal(fs.existsSync(res.item.path), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renameImage：非法名称 / 重名 / 不存在给出错误', async () => {
  const dir = makeTmpDir('pot-fs-rename-err-');
  try {
    const p = touch(dir, 'a.png', '1');
    touch(dir, 'b.png', '2');
    const dup = await svc.renameImage(p, 'b.png');
    assert.equal(dup.ok, false);
    assert.match(dup.error, /已存在/);
    const badExt = await svc.renameImage(p, 'c.txt');
    assert.equal(badExt.ok, false);
    const empty = await svc.renameImage(p, '   ');
    assert.equal(empty.ok, false);
    const illegal = await svc.renameImage(p, 'x:y.png');
    assert.equal(illegal.ok, false);
    const missing = await svc.renameImage(path.join(dir, 'nope.png'), 'z.png');
    assert.equal(missing.ok, false);
    // 原文件未被破坏
    assert.equal(fs.readFileSync(p, 'utf8'), '1');
    assert.equal(fs.existsSync(path.join(dir, 'b.png')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('renameImage：仅大小写变更（Windows 大小写不敏感）', async () => {
  const dir = makeTmpDir('pot-fs-rename-case-');
  try {
    const p = touch(dir, 'photo.png', 'x');
    const res = await svc.renameImage(p, 'Photo.PNG');
    assert.equal(res.ok, true);
    const names = fs.readdirSync(dir);
    assert.equal(names.length, 1);
    assert.equal(names[0], 'Photo.PNG');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('deleteImage：调用注入的回收站函数，只允许图片', async () => {
  const dir = makeTmpDir('pot-fs-delete-');
  try {
    const p = touch(dir, 'a.png', 'x');
    const txt = touch(dir, 'b.txt', 'x');
    const trashed = [];
    const res = await svc.deleteImage(p, async (abs) => { trashed.push(abs); fs.unlinkSync(abs); });
    assert.equal(res.ok, true);
    assert.equal(res.path, path.resolve(p));
    assert.equal(fs.existsSync(p), false);
    assert.deepEqual(trashed, [path.resolve(p)]);

    const refused = await svc.deleteImage(txt, async () => { throw new Error('不应被调用'); });
    assert.equal(refused.ok, false);
    assert.equal(fs.existsSync(txt), true);

    const failed = await svc.deleteImage(touch(dir, 'c.png'), async () => { throw new Error('回收站不可用'); });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /回收站不可用/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('describeFsError：将常见错误码翻译为中文提示', () => {
  const svc2 = require('../src/file-service');
  assert.match(svc2.describeFsError({ code: 'ENOENT' }, '文件夹'), /不存在/);
  assert.match(svc2.describeFsError({ code: 'EACCES' }, '文件夹'), /没有权限/);
  assert.match(svc2.describeFsError({ code: 'EPERM' }, '文件'), /没有权限/);
  assert.match(svc2.describeFsError({ code: 'ENOTDIR' }, '目标'), /不是文件夹/);
  assert.match(svc2.describeFsError({ code: 'EBUSY' }, '文件'), /占用/);
  assert.match(svc2.describeFsError({ code: 'ENAMETOOLONG' }, '路径'), /过长/);
  assert.equal(svc2.describeFsError(new Error('boom'), '文件'), 'boom');
});

test('toLongPath：Windows 超长路径自动加 \\\\?\\ 前缀，短路径不变', () => {
  const svc2 = require('../src/file-service');
  const short = path.join(os.tmpdir(), 'a.png');
  if (process.platform === 'win32') {
    assert.equal(svc2.toLongPath(short), path.resolve(short));
    const long = path.join(os.tmpdir(), '长目录'.repeat(120), 'b.png');
    assert.ok(svc2.toLongPath(long).startsWith('\\\\?\\'), '应带长路径前缀');
    assert.ok(svc2.toLongPath(long).endsWith(path.join('长目录'.repeat(120), 'b.png')));
    // 已带前缀幂等
    assert.equal(svc2.toLongPath(svc2.toLongPath(long)), svc2.toLongPath(long));
    const unc = '\\\\server\\share\\' + 'x'.repeat(260) + '\\a.png';
    assert.ok(svc2.toLongPath(unc).startsWith('\\\\?\\UNC\\'), 'UNC 长路径');
  } else {
    assert.equal(svc2.toLongPath('/tmp/a.png'), '/tmp/a.png');
  }
});

test('deleteImage：回收站失败时携带错误码，便于上层识别 ENOENT 竞态', async () => {
  const dir = makeTmpDir('pot-fs-delcode-');
  try {
    const p = touch(dir, 'a.png');
    const res = await svc.deleteImage(p, async () => { const e = new Error('gone'); e.code = 'ENOENT'; throw e; });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'ENOENT');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('listImages / listChildren：一次返回图片与子目录（目录与图片分开、隐藏目录与系统目录跳过）', async () => {
  const dir = makeTmpDir('pot-fs-folder-');
  try {
    touch(dir, 'pic2.png', 'a');
    touch(dir, 'pic1.jpg', 'b');
    touch(dir, 'notes.txt', 'n');
    fs.mkdirSync(path.join(dir, 'subB'));
    fs.mkdirSync(path.join(dir, 'subA'));
    fs.mkdirSync(path.join(dir, 'sub10'));
    fs.mkdirSync(path.join(dir, 'sub2'));
    fs.mkdirSync(path.join(dir, '.hiddenDir'));
    fs.mkdirSync(path.join(dir, '$RECYCLE.BIN'));
    fs.mkdirSync(path.join(dir, 'dirNamed.png')); // 目录即使叫 .png 也进 dirs 不算图片
    const res = await svc.listImages(dir);
    assert.deepEqual(res.items.map((x) => x.name), ['pic1.jpg', 'pic2.png']);
    assert.deepEqual(res.dirs.map((x) => x.name), ['dirNamed.png', 'sub2', 'sub10', 'subA', 'subB']);
    for (const d of res.dirs) {
      assert.equal(typeof d.path, 'string');
      assert.ok(d.mtimeMs > 0, 'dir mtimeMs for ' + d.name);
    }
    assert.ok(res.mtimeMs > 0, 'folder mtimeMs');
    assert.equal(res.folder, path.resolve(dir));
    // listChildren 与 listImages 结构一致（树懒加载共用）
    const child = await svc.listChildren(dir);
    assert.deepEqual(child.items.map((x) => x.name), ['pic1.jpg', 'pic2.png']);
    assert.deepEqual(child.dirs.map((x) => x.name), ['dirNamed.png', 'sub2', 'sub10', 'subA', 'subB']);
    // 空目录：两者均为空数组
    const empty = path.join(dir, 'subA');
    const cres = await svc.listChildren(empty);
    assert.deepEqual(cres.items, []);
    assert.deepEqual(cres.dirs, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('listChildren：读取不存在的目录抛错（由主进程翻译为中文提示）', async () => {
  await assert.rejects(() => svc.listChildren(path.join(os.tmpdir(), 'no-such-dir-' + Date.now())));
});

test('listFolder 缓存：命中返回缓存对象；rename/delete 后缓存失效；invalidateFolderCache 手动失效', async () => {
  const svc2 = require('../src/file-service');
  const dir = makeTmpDir('pot-fs-cache-');
  try {
    touch(dir, 'a.png', 'aaa');
    const r1 = await svc2.listFolder(dir);
    const r2 = await svc2.listFolder(dir);
    assert.equal(r1, r2, '同一目录 mtime 未变时应命中缓存（同一对象）');
    assert.deepEqual(r1.items.map((x) => x.name), ['a.png']);
    // 重命名：主进程 renameImage 会让目录缓存失效，下一次列出应立即看到新名字
    const ren = await svc2.renameImage(r1.items[0].path, 'b.png');
    assert.equal(ren.ok, true);
    const r3 = await svc2.listFolder(dir);
    assert.deepEqual(r3.items.map((x) => x.name), ['b.png']);
    // 删除：deleteImage 同样失效缓存
    const del = await svc2.deleteImage(r3.items[0].path, async (p) => fs.unlinkSync(p));
    assert.equal(del.ok, true);
    const r4 = await svc2.listFolder(dir);
    assert.deepEqual(r4.items, []);
    // 手动失效（确保即使 mtime 精度不足也能强制刷新）
    touch(dir, 'c.png', 'c');
    svc2.invalidateFolderCache(dir);
    const r5 = await svc2.listFolder(dir);
    assert.deepEqual(r5.items.map((x) => x.name), ['c.png']);
    // 目录路径指向文件：抛出（主进程会翻译为“不是文件夹”）
    await assert.rejects(() => svc2.listFolder(r5.items[0].path));
    svc2.clearFolderCache();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
