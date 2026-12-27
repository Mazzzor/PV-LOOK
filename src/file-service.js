'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const core = require('./core');
const imageMeta = require('./image-meta');

function samePath(a, b) {
  const na = path.resolve(String(a || ''));
  const nb = path.resolve(String(b || ''));
  if (process.platform === 'win32') return na.toLowerCase() === nb.toLowerCase();
  return na === nb;
}

/* Windows 长路径（>260）支持：为超过阈值或带扩展语法的绝对路径加 \\?\ 前缀 */
function toLongPath(p) {
  const abs = path.resolve(String(p));
  if (process.platform !== 'win32') return abs;
  if (abs.startsWith('\\\\?\\')) return abs;
  if (abs.length < 240) return abs;
  if (abs.startsWith('\\\\')) return '\\\\?\\UNC\\' + abs.slice(2);
  return '\\\\?\\' + abs;
}

/* 将底层错误码翻译成用户可读的中文提示 */
function describeFsError(err, what) {
  const code = err && err.code;
  const target = what || '路径';
  if (code === 'ENOENT') return target + '不存在或已被移动';
  if (code === 'EACCES' || code === 'EPERM') return '没有权限访问' + target + '（可能被系统或其他程序占用）';
  if (code === 'ENOTDIR') return target + '不是文件夹';
  if (code === 'EISDIR') return target + '是一个文件夹';
  if (code === 'EBUSY') return target + '正在被其他程序占用';
  if (code === 'ENAMETOOLONG') return target + '路径过长，无法访问';
  if (code === 'EMFILE' || code === 'ENFILE') return '同时打开的文件过多，请稍后重试';
  if (code === 'EINVAL') return target + '路径无效';
  return (err && err.message) ? err.message : String(err);
}

/* 目录树里跳过的系统/隐藏目录名（小写比较） */
const SKIP_DIR_NAMES = { '$recycle.bin': 1, 'system volume information': 1 };

/* 目录列表缓存：key=绝对路径；命中条件=目录自身 mtimeMs 未变（增删改文件名都会更新目录 mtime），LRU 上限 48 个目录 */
const FOLDER_CACHE_MAX = 48;
const folderCache = new Map();

function invalidateFolderCache(folder) {
  const abs = path.resolve(String(folder || ''));
  let removed = 0;
  if (folderCache.delete(abs)) removed++;
  return removed;
}

function clearFolderCache() {
  folderCache.clear();
}

/* 分批并行 stat（每批 64，避免同时打开过多句柄；比逐个 await 快 ~7 倍） */
async function statBatch(absDir, names) {
  const out = new Array(names.length);
  const BATCH = 64;
  for (let i = 0; i < names.length; i += BATCH) {
    const end = Math.min(names.length, i + BATCH);
    const tasks = [];
    for (let k = i; k < end; k++) {
      const full = toLongPath(path.join(absDir, names[k]));
      tasks.push(fsp.stat(full).then(function (st) { out[k] = st; }, function () { out[k] = null; }));
    }
    await Promise.all(tasks);
  }
  return out;
}

/*
 * 列出目录内容：图片文件（过滤隐藏/非图片）+ 子目录（用于资源管理器树）。
 * 一次 readdir 同时得到两者；stat 并行分批执行；结果按目录 mtime 缓存。
 * 返回结构：{ folder, name, items, dirs, mtimeMs }，items/dirs 均按自然顺序排序。
 */
async function listFolder(dir, opts) {
  const abs = path.resolve(String(dir));
  const fsDir = toLongPath(abs);
  const dirStat = await fsp.stat(fsDir);
  if (!dirStat.isDirectory()) {
    const err = new Error('不是文件夹：' + abs);
    err.code = 'ENOTDIR';
    throw err;
  }
  const folderMtime = Math.round(dirStat.mtimeMs);
  const noCache = !!(opts && opts.noCache);
  if (!noCache) {
    const hit = folderCache.get(abs);
    if (hit && hit.mtimeMs === folderMtime) {
      /* LRU 刷新 */
      folderCache.delete(abs);
      folderCache.set(abs, hit);
      return hit.data;
    }
  }
  const entries = await fsp.readdir(fsDir, { withFileTypes: true });
  const imageNames = [];
  const dirNames = [];
  for (let i = 0; i < entries.length; i++) {
    const ent = entries[i];
    if (ent.name.charCodeAt(0) === 46 /* '.' */) continue;
    if (ent.isDirectory()) {
      if (SKIP_DIR_NAMES[ent.name.toLowerCase()]) continue;
      dirNames.push(ent.name);
    } else if ((ent.isFile() || ent.isSymbolicLink()) && core.isImageFile(ent.name)) {
      imageNames.push(ent.name);
    }
  }
  const [imgStats, dirStats] = await Promise.all([statBatch(abs, imageNames), statBatch(abs, dirNames)]);
  const items = [];
  for (let i = 0; i < imageNames.length; i++) {
    const st = imgStats[i];
    if (!st || !st.isFile()) continue;
    items.push({ name: imageNames[i], path: path.join(abs, imageNames[i]), size: st.size, mtimeMs: Math.round(st.mtimeMs) });
  }
  const dirs = [];
  for (let i = 0; i < dirNames.length; i++) {
    const st = dirStats[i];
    dirs.push({ name: dirNames[i], path: path.join(abs, dirNames[i]), mtimeMs: st ? Math.round(st.mtimeMs) : 0 });
  }
  items.sort(function (a, b) { return core.naturalCompare(a.name, b.name); });
  dirs.sort(function (a, b) { return core.naturalCompare(a.name, b.name); });
  const data = {
    folder: abs,
    name: path.basename(abs) || abs,
    items: items,
    dirs: dirs,
    mtimeMs: folderMtime,
  };
  folderCache.set(abs, { mtimeMs: folderMtime, data: data });
  while (folderCache.size > FOLDER_CACHE_MAX) {
    const oldestKey = folderCache.keys().next().value;
    folderCache.delete(oldestKey);
  }
  return data;
}

/* 列出目录下的图片文件（保留旧接口：附带 dirs 字段不影响既有调用） */
async function listImages(dir) {
  return listFolder(dir);
}

/* 目录树懒加载子目录时使用（与 listImages 同结构） */
async function listChildren(dir) {
  return listFolder(dir);
}

/* 解析命令行 / 拖放进来的路径 */
async function resolveOpenPath(p) {
  if (!p) return { kind: 'missing' };
  const abs = path.resolve(String(p));
  let stat;
  try { stat = await fsp.stat(toLongPath(abs)); } catch (e) { return { kind: 'missing', path: abs, code: e && e.code }; }
  if (stat.isDirectory()) return { kind: 'folder', folder: abs };
  if (stat.isFile()) {
    if (core.isImageFile(abs)) return { kind: 'image', folder: path.dirname(abs), file: abs };
    return { kind: 'unsupported', folder: path.dirname(abs), file: abs };
  }
  return { kind: 'unsupported', path: abs };
}

function mapRenameError(err) {
  const code = err && err.code;
  if (code === 'ENOENT') return '原文件不存在（可能已被移动或删除）';
  if (code === 'EACCES' || code === 'EPERM') return '没有权限重命名该文件（可能被其他程序占用）';
  if (code === 'EBUSY') return '文件正在被使用，无法重命名';
  if (code === 'EINVAL') return '文件名无效';
  if (code === 'ENAMETOOLONG') return '文件名或路径过长';
  if (code === 'EEXIST') return '目标名称已存在';
  return '重命名失败：' + ((err && err.message) ? err.message : String(err));
}

/* 重命名图片：校验名称 -> 检查冲突 -> rename */
async function renameImage(oldPath, rawNewName) {
  const abs = path.resolve(String(oldPath || ''));
  const oldName = path.basename(abs);
  const v = core.validateRename(oldName, rawNewName);
  if (!v.ok) return { ok: false, error: v.error };
  const target = path.join(path.dirname(abs), v.name);
  const caseOnly = v.name.toLowerCase() === oldName.toLowerCase();
  if (!caseOnly) {
    let exists = false;
    try { await fsp.access(toLongPath(target)); exists = true; } catch (e) { exists = false; }
    if (exists) return { ok: false, error: '目标名称已存在' };
  }
  try {
    await fsp.rename(toLongPath(abs), toLongPath(target));
  } catch (err) {
    return { ok: false, error: mapRenameError(err), code: err && err.code };
  }
  invalidateFolderCache(path.dirname(abs));
  let stat = null;
  try { stat = await fsp.stat(toLongPath(target)); } catch (e) { /* ignore */ }
  return {
    ok: true,
    oldPath: abs,
    item: {
      name: v.name,
      path: target,
      size: stat ? stat.size : 0,
      mtimeMs: stat ? Math.round(stat.mtimeMs) : Date.now(),
    },
  };
}

/* 删除图片：只允许图片文件，实际移入回收站的动作由调用方注入（主进程用 shell.trashItem） */
async function deleteImage(p, trashFn) {
  const abs = path.resolve(String(p || ''));
  if (!core.isImageFile(abs)) return { ok: false, error: '只能删除图片文件' };
  try {
    await trashFn(abs);
  } catch (err) {
    /* 失败也可能因文件已被外部移除，统一让缓存失效避免陈旧列表 */
    invalidateFolderCache(path.dirname(abs));
    return {
      ok: false,
      error: '移入回收站失败：' + describeFsError(err, '文件'),
      code: err && err.code,
    };
  }
  invalidateFolderCache(path.dirname(abs));
  return { ok: true, path: abs };
}

/* 读取图片头部得到宽高（不整张解码），失败返回 null */
async function probeImage(p) {
  try {
    const abs = path.resolve(String(p || ''));
    if (!core.isImageFile(abs)) return null;
    return await imageMeta.probeImageFile(toLongPath(abs));
  } catch (e) {
    return null;
  }
}

module.exports = {
  samePath: samePath,
  toLongPath: toLongPath,
  describeFsError: describeFsError,
  listFolder: listFolder,
  listImages: listImages,
  listChildren: listChildren,
  invalidateFolderCache: invalidateFolderCache,
  clearFolderCache: clearFolderCache,
  resolveOpenPath: resolveOpenPath,
  renameImage: renameImage,
  deleteImage: deleteImage,
  probeImage: probeImage,
};
