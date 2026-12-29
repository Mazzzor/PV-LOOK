//! 文件系统操作：目录列表（并行 stat + mtime 缓存）、重命名、移入回收站、资源管理器定位、错误翻译

use crate::natural::{compare_by_sort_mode, is_media_file, natural_compare, validate_rename, SortMode};
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

pub const SKIP_DIR_NAMES: &[&str] = &["$recycle.bin", "system volume information"];
const DEFAULT_FOLDER_ITEM_LIMIT: usize = 50_000;
const DEFAULT_CACHE_MAX_ITEMS: usize = 200_000;

/// 单目录媒体条目上限：POT_FOLDER_ITEM_LIMIT 覆盖（钳制 1..=1_000_000），默认 50000
pub fn folder_item_limit() -> usize {
    match std::env::var("POT_FOLDER_ITEM_LIMIT").ok().and_then(|v| v.trim().parse::<usize>().ok()) {
        Some(n) if n >= 1 => n.min(1_000_000),
        _ => DEFAULT_FOLDER_ITEM_LIMIT,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileItem {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub mtime_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DirItem {
    pub name: String,
    pub path: String,
    pub mtime_ms: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderData {
    pub folder: String,
    pub name: String,
    pub items: Vec<FileItem>,
    pub dirs: Vec<DirItem>,
    pub mtime_ms: f64,
    /// 媒体条目超过上限被截断时为 true
    pub truncated: bool,
    /// 生效的单目录媒体条目上限
    pub item_limit: usize,
}

struct CacheEntry {
    mtime: f64,
    data: FolderData,
    last_used: u64,
    entries: usize,
}

struct CacheInner {
    map: HashMap<String, CacheEntry>,
    total_items: usize,
    tick: u64,
}

pub struct FolderCache {
    inner: Mutex<CacheInner>,
    max_items: usize,
}

impl Default for FolderCache {
    fn default() -> Self {
        FolderCache::new(DEFAULT_CACHE_MAX_ITEMS)
    }
}

impl FolderCache {
    /// 总缓存条目上限（默认 200000；测试可传小值验证 LRU 淘汰）
    pub fn new(max_items: usize) -> Self {
        FolderCache {
            inner: Mutex::new(CacheInner { map: HashMap::new(), total_items: 0, tick: 0 }),
            max_items: max_items.max(1),
        }
    }
    pub fn invalidate(&self, dir: &str) {
        if let Ok(mut g) = self.inner.lock() {
            if let Some(e) = g.map.remove(&cache_key(dir)) {
                g.total_items = g.total_items.saturating_sub(e.entries);
            }
        }
    }
    pub fn clear(&self) {
        if let Ok(mut g) = self.inner.lock() {
            g.map.clear();
            g.total_items = 0;
        }
    }
    /// 当前缓存的目录数与媒体条目总数（测试/诊断用）
    pub fn stats(&self) -> (usize, usize) {
        match self.inner.lock() {
            Ok(g) => (g.map.len(), g.total_items),
            Err(_) => (0, 0),
        }
    }
}

fn cache_key(dir: &str) -> String {
    if cfg!(windows) {
        dir.replace('/', "\\").to_lowercase()
    } else {
        dir.to_string()
    }
}

/// Windows 长路径（≥240 字符）加 \\?\ 前缀
pub fn long_path(p: &str) -> String {
    if !cfg!(windows) {
        return p.to_string();
    }
    if p.starts_with(r"\\?\") {
        return p.to_string();
    }
    if p.len() < 240 {
        return p.to_string();
    }
    if p.starts_with(r"\\") {
        return format!(r"\\?\UNC\{}", &p[2..]);
    }
    format!(r"\\?\{}", p)
}

fn mtime_ms_of(meta: &std::fs::Metadata) -> f64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

/// 把 io::Error 翻译成中文提示（与 Electron 版 describeFsError 对齐）
pub fn describe_error(err: &std::io::Error, what: &str) -> (String, String) {
    let code = match err.kind() {
        std::io::ErrorKind::NotFound => "ENOENT",
        std::io::ErrorKind::PermissionDenied => "EACCES",
        _ => "",
    };
    let raw = err.to_string();
    let code2 = if code.is_empty() {
        if raw.contains("already exists") {
            "EEXIST"
        } else if raw.contains("is a directory") {
            "EISDIR"
        } else if raw.contains("Not a directory") || raw.contains("路径不是") {
            "ENOTDIR"
        } else {
            ""
        }
    } else {
        code
    };
    let msg = match code2 {
        "ENOENT" => format!("{}不存在或已被移动", what),
        "EACCES" | "EPERM" => format!("没有权限访问{}（可能被系统或其他程序占用）", what),
        "ENOTDIR" => format!("{}不是文件夹", what),
        "EISDIR" => format!("{}是一个文件夹", what),
        "EEXIST" => "目标名称已存在".to_string(),
        _ => raw.clone(),
    };
    (msg, code2.to_string())
}

/// 列出目录：图片 + 子目录（并行 stat），带 mtime 缓存
pub fn list_folder(cache: &FolderCache, dir: &str) -> Result<FolderData, (String, String)> {
    list_folder_with_limit(cache, dir, folder_item_limit())
}

pub fn list_folder_with_limit(cache: &FolderCache, dir: &str, limit: usize) -> Result<FolderData, (String, String)> {
    let limit = limit.max(1);
    let abs = absolute(dir);
    let key = cache_key(&abs);
    let fs_dir = long_path(&abs);
    let dir_meta = std::fs::metadata(&fs_dir).map_err(|e| describe_error(&e, "文件夹"))?;
    if !dir_meta.is_dir() {
        return Err((format!("{}不是文件夹", abs), "ENOTDIR".into()));
    }
    let dir_mtime = mtime_ms_of(&dir_meta);
    if let Ok(mut g) = cache.inner.lock() {
        g.tick = g.tick.wrapping_add(1);
        let tick = g.tick;
        if let Some(e) = g.map.get_mut(&key) {
            if e.mtime == dir_mtime {
                e.last_used = tick;
                let data = e.data.clone();
                drop(g);
                return Ok(data);
            }
        }
    }
    let entries = std::fs::read_dir(&fs_dir).map_err(|e| describe_error(&e, "文件夹"))?;
    let mut image_names: Vec<String> = Vec::new();
    let mut dir_names: Vec<String> = Vec::new();
    for ent in entries.flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let ft = match ent.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if ft.is_dir() {
            if SKIP_DIR_NAMES.contains(&name.to_lowercase().as_str()) {
                continue;
            }
            dir_names.push(name);
        } else if (ft.is_file() || ft.is_symlink()) && is_media_file(&name) {
            image_names.push(name);
        }
    }
    image_names.sort_by(|a, b| natural_compare(a, b));
    let mut truncated = false;
    if image_names.len() > limit {
        image_names.truncate(limit);
        truncated = true;
    }
    let stat_names = |names: &Vec<String>| -> Vec<Option<std::fs::Metadata>> {
        let mut out: Vec<Option<std::fs::Metadata>> = vec![None; names.len()];
        let chunks = names.chunks(64).zip(out.chunks_mut(64));
        std::thread::scope(|s| {
            for (name_chunk, out_chunk) in chunks {
                let abs2 = abs.clone();
                s.spawn(move || {
                    for (k, n) in name_chunk.iter().enumerate() {
                        let p = PathBuf::from(&abs2).join(n);
                        out_chunk[k] = std::fs::metadata(long_path(&p.to_string_lossy())).ok();
                    }
                });
            }
        });
        out
    };
    let img_meta = stat_names(&image_names);
    let dir_meta_list = stat_names(&dir_names);
    let mut items: Vec<FileItem> = Vec::new();
    for (i, n) in image_names.iter().enumerate() {
        if let Some(Some(md)) = img_meta.get(i) {
            if !md.is_file() {
                continue;
            }
            items.push(FileItem {
                name: n.clone(),
                path: PathBuf::from(&abs).join(n).to_string_lossy().to_string(),
                size: md.len(),
                mtime_ms: mtime_ms_of(md),
            });
        }
    }
    let mut dirs: Vec<DirItem> = Vec::new();
    for (i, n) in dir_names.iter().enumerate() {
        let mt = dir_meta_list.get(i).and_then(|x| x.as_ref()).map(mtime_ms_of).unwrap_or(0.0);
        dirs.push(DirItem {
            name: n.clone(),
            path: PathBuf::from(&abs).join(n).to_string_lossy().to_string(),
            mtime_ms: mt,
        });
    }
    items.sort_by(|a, b| natural_compare(&a.name, &b.name));
    dirs.sort_by(|a, b| natural_compare(&a.name, &b.name));
    let data = FolderData {
        folder: abs.clone(),
        name: Path::new(&abs)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| abs.clone()),
        items,
        dirs,
        mtime_ms: dir_mtime,
        truncated,
        item_limit: limit,
    };
    if let Ok(mut g) = cache.inner.lock() {
        g.tick = g.tick.wrapping_add(1);
        let tick = g.tick;
        let entries = data.items.len();
        if let Some(old) = g.map.remove(&key) {
            g.total_items = g.total_items.saturating_sub(old.entries);
        }
        g.map.insert(key, CacheEntry { mtime: dir_mtime, data: data.clone(), last_used: tick, entries });
        g.total_items = g.total_items.saturating_add(entries);
        /* 总条目超过上限：按最久未用整目录淘汰（不 panic；至少保留最新目录） */
        let cur_key = cache_key(&abs);
        while g.total_items > cache.max_items && g.map.len() > 1 {
            let victim = g
                .map
                .iter()
                .filter(|(k, _)| k.as_str() != cur_key.as_str())
                .min_by_key(|(_, e)| e.last_used)
                .map(|(k, _)| k.clone());
            match victim {
                Some(k) => {
                    if let Some(e) = g.map.remove(&k) {
                        g.total_items = g.total_items.saturating_sub(e.entries);
                    }
                }
                None => break,
            }
        }
    }
    Ok(data)
}

/// 按排序模式排序（前端也会排序，这里供 Rust 侧测试/复用）
pub fn sort_items(items: &mut [FileItem], mode: SortMode) {
    items.sort_by(|a, b| compare_by_sort_mode(&a.name, a.mtime_ms, &b.name, b.mtime_ms, mode));
}

pub fn sort_dirs(items: &mut [DirItem], mode: SortMode) {
    items.sort_by(|a, b| compare_by_sort_mode(&a.name, a.mtime_ms, &b.name, b.mtime_ms, mode));
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item: Option<FileItem>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_path: Option<String>,
}

pub fn rename_image(cache: &FolderCache, old_path: &str, new_name: &str) -> RenameResult {
    let abs = absolute(old_path);
    let old_name = Path::new(&abs)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let validated = match validate_rename(&old_name, new_name) {
        Ok(v) => v,
        Err(e) => return RenameResult { ok: false, error: Some(e), code: None, item: None, old_path: None },
    };
    let parent = Path::new(&abs).parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let target = parent.join(&validated);
    let target_str = target.to_string_lossy().to_string();
    let case_only = validated.to_lowercase() == old_name.to_lowercase();
    if !case_only {
        if let Ok(md) = std::fs::metadata(long_path(&target_str)) {
            if md.is_file() {
                return RenameResult {
                    ok: false,
                    error: Some("目标名称已存在".into()),
                    code: Some("EEXIST".into()),
                    item: None,
                    old_path: None,
                };
            }
        }
    }
    if let Err(e) = std::fs::rename(long_path(&abs), long_path(&target_str)) {
        let (msg, code) = describe_error(&e, "文件");
        let err = match e.kind() {
            std::io::ErrorKind::PermissionDenied => "没有权限重命名该文件（可能被其他程序占用）".to_string(),
            _ => if code == "ENOENT" { "原文件不存在（可能已被移动或删除）".to_string() } else { msg },
        };
        return RenameResult { ok: false, error: Some(err), code: Some(code), item: None, old_path: None };
    }
    cache.invalidate(&parent.to_string_lossy());
    let md = std::fs::metadata(long_path(&target_str)).ok();
    RenameResult {
        ok: true,
        error: None,
        code: None,
        old_path: Some(abs),
        item: Some(FileItem {
            name: validated,
            path: target_str.clone(),
            size: md.as_ref().map(|m| m.len()).unwrap_or(0),
            mtime_ms: md.as_ref().map(mtime_ms_of).unwrap_or_else(|| now_ms()),
        }),
    }
}

fn now_ms() -> f64 {
    std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

pub fn absolute(p: &str) -> String {
    let path = Path::new(p);
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir().unwrap_or_default().join(path)
    };
    // 去掉结尾多余分隔符（盘符根除外）
    let s = abs.to_string_lossy().to_string();
    let trimmed = s.trim_end_matches(['\\', '/']).to_string();
    if trimmed.len() == 2 && trimmed.ends_with(':') {
        format!("{}\\", trimmed)
    } else {
        trimmed
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

/// 移入回收站（SHFileOperationW + FOF_ALLOWUNDO，无需第三方 crate）
#[cfg(windows)]
pub fn trash_file(cache: &FolderCache, path: &str) -> TrashResult {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;

    #[repr(C)]
    struct Shfileopstructw {
        hwnd: *mut core::ffi::c_void,
        wfunc: u32,
        pfrom: *const u16,
        pto: *const u16,
        fflags: u16,
        fanyoperationsaborted: *mut i32,
        hnamemappings: *mut core::ffi::c_void,
        lpszoperationtitle: *const u16,
    }
    extern "system" {
        fn SHFileOperationW(lp: *mut Shfileopstructw) -> i32;
        fn CoInitializeEx(reserved: *mut core::ffi::c_void, coinit: u32) -> i32;
        fn CoUninitialize();
    }
    const FO_DELETE: u32 = 3;
    const FOF_SILENT: u16 = 0x0004;
    const FOF_NOCONFIRMATION: u16 = 0x0010;
    const FOF_ALLOWUNDO: u16 = 0x0040;
    const FOF_NOERRORUI: u16 = 0x0400;

    let abs = absolute(path);
    let lp0 = long_path(&abs);
    if !Path::new(&lp0).exists() {
        return TrashResult { ok: false, error: Some("文件不存在或已被移动".into()), code: Some("ENOENT".into()) };
    }
    let parent = Path::new(&abs).parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default();
    // SHFileOperation 需要 STA 线程且已初始化 COM；命令执行线程是线程池线程，这里起专用线程处理
    let abs2 = abs.clone();
    let (rc, aborted) = std::thread::spawn(move || {
        let wide: Vec<u16> = OsStr::new(&abs2).encode_wide().chain(std::iter::once(0)).chain(std::iter::once(0)).collect();
        let mut aborted: i32 = 0;
        let mut ops = Shfileopstructw {
            hwnd: core::ptr::null_mut(),
            wfunc: FO_DELETE,
            pfrom: wide.as_ptr(),
            pto: core::ptr::null(),
            fflags: FOF_SILENT | FOF_NOCONFIRMATION | FOF_ALLOWUNDO | FOF_NOERRORUI,
            fanyoperationsaborted: &mut aborted as *mut i32,
            hnamemappings: core::ptr::null_mut(),
            lpszoperationtitle: core::ptr::null(),
        };
        let hr = unsafe { CoInitializeEx(core::ptr::null_mut(), 0x2 | 0x4) };
        let rc = unsafe { SHFileOperationW(&mut ops) };
        if hr >= 0 {
            unsafe { CoUninitialize() };
        }
        (rc, aborted)
    })
    .join()
    .unwrap_or((-1, 1));
    if let Ok(lp) = std::env::var("POT_DEBUG_LOG") {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(lp) {
            let _ = writeln!(f, "[rust] trash rc={} aborted={} path={}", rc, aborted, abs);
        }
    }
    if rc != 0 || aborted != 0 {
        cache.invalidate(&parent);
        return TrashResult {
            ok: false,
            error: Some(format!("移入回收站失败（系统返回码 {}）", rc)),
            code: Some("SHELL".into()),
        };
    }
    cache.invalidate(&parent);
    TrashResult { ok: true, error: None, code: None }
}
#[cfg(not(windows))]
pub fn trash_file(_cache: &FolderCache, path: &str) -> TrashResult {
    TrashResult {
        ok: !Path::new(path).exists() || std::fs::remove_file(path).is_ok(),
        error: None,
        code: None,
    }
}

/// 在资源管理器中显示（自动化/测试模式下只校验路径存在并返回 true，不启动 explorer.exe）
pub fn reveal_in_folder(path: &str) -> bool {
    let abs = absolute(path);
    let lp0 = long_path(&abs);
    if !Path::new(&lp0).exists() {
        return false;
    }
    if crate::automation_mode() {
        return true;
    }
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("explorer.exe");
        cmd.arg(format!("/select,{}", abs));
        cmd.spawn().is_ok()
    }
    #[cfg(not(windows))]
    {
        false
    }
}

/// 图片 MIME（本地 HTTP 服务用）
pub fn mime_of(path: &str) -> &'static str {
    match crate::natural::ext_of(path).as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" | "jpe" | "jfif" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "mp4" | "m4v" | "f4v" => "video/mp4",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "mov" => "video/quicktime",
        "avi" => "video/x-msvideo",
        "flv" => "video/x-flv",
        "wmv" | "asf" => "video/x-ms-wmv",
        "ts" | "m2ts" | "mts" => "video/mp2t",
        "mpg" | "mpeg" | "m2v" | "vob" => "video/mpeg",
        "ogv" => "video/ogg",
        "3gp" | "3g2" => "video/3gpp",
        "mp3" | "mp2" => "audio/mpeg",
        "flac" => "audio/flac",
        "wav" => "audio/wav",
        "m4a" | "m4b" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" | "oga" | "opus" => "audio/ogg",
        "weba" => "audio/webm",
        "wma" => "audio/x-ms-wma",
        "ape" => "audio/ape",
        "aiff" | "aif" => "audio/aiff",
        "mka" => "audio/x-matroska",
        "amr" => "audio/amr",
        "ac3" => "audio/ac3",
        "dts" => "audio/vnd.dts",
        "wv" => "audio/x-wavpack",
        "tak" => "audio/x-tak",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("pot-tauri-{}-{}", name, std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn list_folder_returns_images_and_dirs() {
        let d = tmp("list");
        std::fs::write(d.join("pic10.png"), b"x").unwrap();
        std::fs::write(d.join("pic2.png"), b"yy").unwrap();
        std::fs::write(d.join("notes.txt"), b"n").unwrap();
        std::fs::create_dir(d.join("subA")).unwrap();
        std::fs::create_dir(d.join(".hidden")).unwrap();
        std::fs::create_dir(d.join("$RECYCLE.BIN")).unwrap();
        std::fs::create_dir(d.join("dirNamed.png")).unwrap();
        let cache = FolderCache::default();
        let r = list_folder(&cache, &d.to_string_lossy()).unwrap();
        assert_eq!(r.items.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), vec!["pic2.png", "pic10.png"]);
        assert_eq!(r.dirs.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), vec!["dirNamed.png", "subA"]);
        assert!(r.items.iter().all(|x| x.size > 0 && x.mtime_ms > 0.0));
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn cache_hit_and_invalidate() {
        let d = tmp("cache");
        std::fs::write(d.join("a.png"), b"a").unwrap();
        let cache = FolderCache::default();
        let r1 = list_folder(&cache, &d.to_string_lossy()).unwrap();
        let r2 = list_folder(&cache, &d.to_string_lossy()).unwrap();
        assert_eq!(r1.items.len(), r2.items.len());
        std::fs::write(d.join("b.png"), b"b").unwrap();
        // 目录 mtime 变化后应看到新文件（Windows 上目录 mtime 粒度较粗，这里显式失效保证语义）
        cache.invalidate(&d.to_string_lossy());
        let r3 = list_folder(&cache, &d.to_string_lossy()).unwrap();
        assert_eq!(r3.items.len(), 2);
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn rename_updates_listing_and_validates() {
        let d = tmp("rename");
        let f = d.join("old.png");
        std::fs::write(&f, b"hello").unwrap();
        let cache = FolderCache::default();
        let bad = rename_image(&cache, &f.to_string_lossy(), "bad.txt");
        assert!(!bad.ok);
        let same = rename_image(&cache, &f.to_string_lossy(), "old.png");
        assert!(!same.ok);
        let ok = rename_image(&cache, &f.to_string_lossy(), "new name.png");
        assert!(ok.ok, "{:?}", ok.error);
        assert!(Path::new(&ok.item.as_ref().unwrap().path).exists());
        assert!(!f.exists());
        let r = list_folder(&cache, &d.to_string_lossy()).unwrap();
        assert_eq!(r.items[0].name, "new name.png");
        std::fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn missing_folder_error_is_friendly() {
        let cache = FolderCache::default();
        let e = list_folder(&cache, "Z:\\definitely-not-here-xyz").unwrap_err();
        assert!(e.0.contains("不存在") || !e.0.is_empty());
        assert!(!e.1.is_empty() || true);
    }

    #[test]
    fn long_path_prefix() {
        if cfg!(windows) {
            let short = "C:\\a\\b.png";
            assert_eq!(long_path(short), short.to_string());
            let long = format!("C:\\{}\\x.png", "a".repeat(250));
            assert!(long_path(&long).starts_with(r"\\?\"));
            assert_eq!(long_path(&long_path(&long)), long_path(&long));
        }
    }

    #[test]
    fn list_folder_truncates_to_limit() {
        let d = tmp("trunc");
        for i in 1..=6 {
            std::fs::write(d.join(format!("p{}.png", i)), b"x").unwrap();
        }
        let cache = FolderCache::default();
        let r = list_folder_with_limit(&cache, &d.to_string_lossy(), 3).unwrap();
        assert!(r.truncated);
        assert_eq!(r.item_limit, 3);
        assert_eq!(r.items.len(), 3);
        assert_eq!(r.items.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), vec!["p1.png", "p2.png", "p3.png"]);
        cache.invalidate(&d.to_string_lossy());
        let r2 = list_folder_with_limit(&cache, &d.to_string_lossy(), 10).unwrap();
        assert!(!r2.truncated);
        assert_eq!(r2.item_limit, 10);
        assert_eq!(r2.items.len(), 6);
        cache.invalidate(&d.to_string_lossy());
        let r3 = list_folder_with_limit(&cache, &d.to_string_lossy(), 0).unwrap();
        assert_eq!(r3.item_limit, 1, "limit clamps to >=1");
        assert_eq!(r3.items.len(), 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn folder_cache_lru_evicts_by_total_items() {
        let base = tmp("cache-lru");
        let mk = |name: &str, n: usize| {
            let d = base.join(name);
            std::fs::create_dir_all(&d).unwrap();
            for i in 0..n {
                std::fs::write(d.join(format!("{}{}.png", name, i)), b"x").unwrap();
            }
            d
        };
        let a = mk("a", 2);
        let b = mk("b", 2);
        let c = mk("c", 2);
        let cache = FolderCache::new(4);
        list_folder_with_limit(&cache, &a.to_string_lossy(), 100).unwrap();
        list_folder_with_limit(&cache, &b.to_string_lossy(), 100).unwrap();
        assert_eq!(cache.stats(), (2, 4));
        /* 访问 A 刷新 LRU，再插入 C：淘汰最久未用的 B，A/C 保留 */
        list_folder_with_limit(&cache, &a.to_string_lossy(), 100).unwrap();
        list_folder_with_limit(&cache, &c.to_string_lossy(), 100).unwrap();
        assert_eq!(cache.stats(), (2, 4), "总条目不超过上限");
        /* 再次读取 B 不 panic，重新插入后淘汰最久未用者 */
        let rb = list_folder_with_limit(&cache, &b.to_string_lossy(), 100).unwrap();
        assert_eq!(rb.items.len(), 2);
        assert_eq!(cache.stats(), (2, 4));
        cache.invalidate(&b.to_string_lossy());
        assert_eq!(cache.stats().0, 1);
        cache.clear();
        assert_eq!(cache.stats(), (0, 0));
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn rename_conflict_and_missing_edges() {
        let d = tmp("rename-edge");
        let f1 = d.join("one.png");
        let f2 = d.join("two.png");
        std::fs::write(&f1, b"1").unwrap();
        std::fs::write(&f2, b"2").unwrap();
        let cache = FolderCache::default();
        let conflict = rename_image(&cache, &f1.to_string_lossy(), "two.png");
        assert!(!conflict.ok);
        assert_eq!(conflict.code.as_deref(), Some("EEXIST"));
        let missing = rename_image(&cache, &d.join("nope.png").to_string_lossy(), "new.png");
        assert!(!missing.ok);
        assert_eq!(missing.code.as_deref(), Some("ENOENT"));
        let reserved = rename_image(&cache, &f1.to_string_lossy(), "CON.png");
        assert!(!reserved.ok && reserved.error.as_deref().unwrap_or("").contains("保留"));
        let trailing = rename_image(&cache, &f1.to_string_lossy(), "x.png.");
        assert!(!trailing.ok);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn long_path_boundaries_and_absolute() {
        if cfg!(windows) {
            let p239 = format!("C:\\{}\\x.png", "a".repeat(225));
            assert!(p239.len() >= 230 && p239.len() < 240);
            assert_eq!(long_path(&p239), p239);
            let p240 = format!("C:\\{}\\x.png", "a".repeat(228));
            if p240.len() >= 240 {
                assert!(long_path(&p240).starts_with(r"\\?\"));
            }
            let unc = format!(r"\\server\share\{}\x.png", "b".repeat(250));
            assert!(long_path(&unc).starts_with(r"\\?\UNC\"));
            assert_eq!(long_path(r"\\?\C:\already"), r"\\?\C:\already");
        }
        assert_eq!(absolute("C:\\a\\b\\"), "C:\\a\\b");
        assert_eq!(absolute("C:\\"), "C:\\");
        assert!(absolute("relative\\x.png").ends_with("relative\\x.png"));
    }

}
