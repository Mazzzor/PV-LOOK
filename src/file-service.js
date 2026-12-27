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

/*
 * 列出目录内容：图片文件（过滤隐藏/非图片）+ 子目录（用于资源管理器树）。
 * 一次 readdir 同时得到两者，按自然顺序返回；目录项附带 mtimeMs 供时间排序。
 */
async function listFolder(dir) {
  const abs = path.resolve(String(dir));
  const fsDir = toLongPath(abs);
  const entries = await fsp.readdir(fsDir, { withFileTypes: true });
  const items = [];
  const dirs = [];
  let folderMtime = 0;
  try { folderMtime = Math.round((await fsp.stat(fsDir)).mtimeMs); } catch (e) { /* ignore */ }
  for (const ent of entries) {
    if (ent.name.startsWith('.')) continue;
    const full = path.join(abs, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIR_NAMES[ent.name.toLowerCase()]) continue;
      let mtimeMs = 0;
      try { mtimeMs = Math.round((await fsp.stat(toLongPath(full))).mtimeMs); } catch (e) { mtimeMs = 0; }
      dirs.push({ name: ent.name, path: full, mtimeMs: mtimeMs });
      continue;
    }
    if (!ent.isFile() && !ent.isSymbolicLink()) continue;
    if (!core.isImageFile(ent.name)) continue;
    let stat;
    try { stat = await fsp.stat(toLongPath(full)); } catch (e) { continue; }
    if (!stat.isFile()) continue;
    items.push({ name: ent.name, path: full, size: stat.size, mtimeMs: Math.round(stat.mtimeMs) });
  }
  return {
    folder: abs,
    name: path.basename(abs) || abs,
    items: core.sortByName(items),
    dirs: dirs.slice().sort(function (a, b) { return core.naturalCompare(a.name, b.name); }),
    mtimeMs: folderMtime,
  };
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
    return {
      ok: false,
      error: '移入回收站失败：' + describeFsError(err, '文件'),
      code: err && err.code,
    };
  }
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
  resolveOpenPath: resolveOpenPath,
  renameImage: renameImage,
  deleteImage: deleteImage,
  probeImage: probeImage,
};
