/* 运行时资源按需下载（0.0.4 起 mpv / ffmpeg 不再内嵌进 exe）：
 * - runtime_status()：检查本机是否已就绪（POT_*_PATH / PVLOOK-Runtime 离线目录 / <runtime_dir> 缓存）
 * - runtime_download_start(kind, proxyPref)：从 Release tag `runtime`（或 POT_RUNTIME_BASE 覆盖）拉取 manifest.json 与
 *   对应 zst 资产，校验 sha256 / size / rawSize 后解压到本机缓存目录
 * - runtime_download_status(jobId)：进度查询（running / done / error）
 * 复用 update.rs 的 curl + 代理链 + sha256 实现。 */
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

const RUNTIME_BASE_DEFAULT: &str = "https://github.com/Mazzzor/PV-LOOK/releases/download/runtime/";

fn lk<T>(m: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

/* 本机运行时缓存目录：POT_RUNTIME_DIR 覆盖，默认 %LOCALAPPDATA%\PVLOOK\bin */
pub fn runtime_dir() -> PathBuf {
    match std::env::var("POT_RUNTIME_DIR") {
        Ok(p) if !p.trim().is_empty() => PathBuf::from(p.trim()),
        _ => crate::video::base_cache_dir().join("bin"),
    }
}

pub fn runtime_base() -> String {
    match std::env::var("POT_RUNTIME_BASE") {
        Ok(v) if !v.trim().is_empty() => format!("{}/", v.trim().trim_end_matches('/')),
        _ => RUNTIME_BASE_DEFAULT.to_string(),
    }
}

/* 本构建期望的运行时资产文件名（含内容哈希，版本不匹配即拒绝） */
pub fn expected_name(key: &str) -> Option<String> {
    match key {
        "mpv" => Some(format!("pvlook-runtime-mpv-{}.zst", crate::mpv::mpv_hash())),
        "mpvDll" => Some(format!("pvlook-runtime-mpv-dll-{}.zst", crate::mpv::mpv_hash())),
        "mpvFonts" => Some(format!("pvlook-runtime-mpv-fonts-{}.zst", crate::mpv::mpv_hash())),
        "ffmpeg" => Some(format!("pvlook-runtime-ffmpeg-{}.zst", crate::video::ffmpeg_hash())),
        _ => None,
    }
}

fn dest_for(key: &str) -> PathBuf {
    match key {
        "mpv" => crate::mpv::mpv_runtime_dir().join("mpv.exe"),
        "mpvDll" => crate::mpv::mpv_runtime_dir().join("d3dcompiler_43.dll"),
        "mpvFonts" => crate::mpv::mpv_runtime_dir().join("mpv").join("fonts.conf"),
        "ffmpeg" => crate::video::cached_ffmpeg_path(),
        _ => runtime_dir().join(key),
    }
}

/* 解压后必须等于构建期记录的原始大小（mpv.exe / ffmpeg.exe；其余资产只按 manifest rawSize 校验） */
fn raw_expect_for(key: &str) -> u64 {
    match key {
        "mpv" => crate::mpv::expected_size(),
        "ffmpeg" => crate::video::expected_size(),
        _ => 0,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct AssetSpec {
    pub key: String,
    pub name: String,
    pub sha256: String,
    pub size: u64,
    pub raw_size: u64,
}

fn is_hex64(s: &str) -> bool { s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()) }

/* 校验并解析 manifest：schema==1、必需 key 齐全、文件名必须等于本构建期望名（否则“运行时版本不匹配”） */
pub fn parse_manifest(v: &Value, keys: &[&str]) -> Result<Vec<AssetSpec>, String> {
    let schema = v.get("schema").and_then(|x| x.as_u64()).unwrap_or(0);
    if schema != 1 { return Err(format!("运行时版本不匹配（清单 schema={}）", schema)); }
    let assets = v.get("assets").and_then(|x| x.as_object()).ok_or_else(|| "运行时版本不匹配（清单缺少 assets）".to_string())?;
    let mut out = Vec::new();
    for key in keys {
        let expected = expected_name(key).ok_or_else(|| format!("未知运行时资源：{}", key))?;
        let a = assets.get(*key).ok_or_else(|| format!("运行时版本不匹配（清单缺少 {} 资源）", key))?;
        let name = a.get("name").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
        if name != expected {
            return Err(format!("运行时版本不匹配（{} 期望 {}，清单为 {}）", key, expected, if name.is_empty() { "(空)" } else { name.as_str() }));
        }
        let sha = a.get("sha256").and_then(|x| x.as_str()).unwrap_or("").trim().to_lowercase();
        if !is_hex64(&sha) { return Err(format!("运行时清单 sha256 无效：{}", key)); }
        let size = a.get("size").and_then(|x| x.as_u64()).unwrap_or(0);
        let raw_size = a.get("rawSize").and_then(|x| x.as_u64()).unwrap_or(0);
        if size == 0 { return Err(format!("运行时清单 size 无效：{}", key)); }
        if raw_size == 0 { return Err(format!("运行时清单 rawSize 无效：{}", key)); }
        let want_raw = raw_expect_for(key);
        if want_raw > 0 && raw_size != want_raw {
            return Err(format!("运行时版本不匹配（{} 原始大小 {} ≠ 期望 {}）", key, raw_size, want_raw));
        }
        out.push(AssetSpec { key: key.to_string(), name, sha256: sha, size, raw_size });
    }
    Ok(out)
}

/* 清理 <runtime_dir> 中不属于当前构建的旧运行时条目：
 * - 旧 `mpv-*` 目录（非当前 `mpv-<MPV_VER>-<hash>`）
 * - 旧 `ffmpeg-*.exe`（非当前 `ffmpeg-<FFMPEG_VER>-<hash>.exe`）
 * 只处理符合以上命名模式的条目；POT_MPV_PATH / POT_FFMPEG_PATH 指向（或位于）的条目保留；失败忽略。 */
pub fn cleanup_stale() -> usize {
    let dir = runtime_dir();
    cleanup_stale_in(&dir)
}
fn path_norm(p: &Path) -> String { p.to_string_lossy().replace('/', "\\").trim_end_matches('\\').to_lowercase() }
fn path_within(target: &Path, base: &Path) -> bool {
    let (t, b) = (path_norm(target), path_norm(base));
    if b.is_empty() { return false; }
    t == b || t.starts_with(&format!("{}\\", b))
}
fn old_override_paths() -> Vec<PathBuf> {
    let mut out = Vec::new();
    for k in ["POT_MPV_PATH", "POT_FFMPEG_PATH"] {
        if let Ok(v) = std::env::var(k) {
            let t = v.trim();
            if !t.is_empty() { out.push(PathBuf::from(t)); }
        }
    }
    out
}
pub fn cleanup_stale_in(dir: &Path) -> usize {
    let Ok(rd) = std::fs::read_dir(dir) else { return 0; };
    let cur_mpv = format!("mpv-{}-{}", crate::mpv::MPV_VER, crate::mpv::mpv_hash());
    let cur_ff = format!("ffmpeg-{}-{}.exe", crate::video::FFMPEG_VER, crate::video::ffmpeg_hash());
    let keep = old_override_paths();
    let mut removed = 0usize;
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let low = name.to_ascii_lowercase();
        let path = e.path();
        let is_old_mpv = low.starts_with("mpv-") && !low.eq_ignore_ascii_case(&cur_mpv) && path.is_dir();
        let is_old_ff = low.starts_with("ffmpeg-") && low.ends_with(".exe") && !low.eq_ignore_ascii_case(&cur_ff) && path.is_file();
        if !is_old_mpv && !is_old_ff { continue; }
        if keep.iter().any(|k| path_within(k, &path)) { continue; }
        let ok = if is_old_mpv { std::fs::remove_dir_all(&path).is_ok() } else { std::fs::remove_file(&path).is_ok() };
        if ok { removed += 1; }
    }
    removed
}

pub fn runtime_status() -> Value {
    json!({
        "ok": true,
        "mpv": crate::mpv::mpv_path().is_ok(),
        "ffmpeg": crate::video::ffmpeg_path().is_ok(),
    })
}

struct RtState { state: String, bytes: u64, total: u64, error: Option<String> }
struct RtJob { id: u32, state: Mutex<RtState> }
static RT_JOBS: OnceLock<Mutex<HashMap<u32, Arc<RtJob>>>> = OnceLock::new();
static RT_NEXT: AtomicU32 = AtomicU32::new(1);
fn rt_jobs() -> &'static Mutex<HashMap<u32, Arc<RtJob>>> { RT_JOBS.get_or_init(|| Mutex::new(HashMap::new())) }

fn download_one(url: &str, out: &Path, cand: &Option<String>, job: &Arc<RtJob>, base_bytes: u64, asset_size: u64) -> Result<(), String> {
    let mut cmd = Command::new(crate::update::curl_exe());
    cmd.args(["-sS", "-L", "--ssl-no-revoke", "--connect-timeout", "10", "--max-time", "900", "--retry", "1", "--retry-delay", "1"]);
    cmd.args(["-H", &format!("User-Agent: {}", crate::update::UA)]);
    crate::update::apply_proxy(&mut cmd, cand);
    cmd.arg("-o").arg(out); cmd.arg(url);
    cmd.stdin(Stdio::null()); cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::piped()); crate::update::no_window(&mut cmd);
    let mut child = cmd.spawn().map_err(|e| format!("无法启动 curl：{}", e))?;
    let mut success = false; let mut err_line = String::new();
    loop {
        let sz = std::fs::metadata(out).map(|m| m.len()).unwrap_or(0).min(asset_size.max(1));
        { let mut st = lk(&job.state); let want = base_bytes + sz; if want > st.bytes { st.bytes = want; } }
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    if let Some(se) = child.stderr.take() {
                        use std::io::BufRead;
                        let mut s = String::new(); let _ = std::io::BufReader::new(se).read_line(&mut s);
                        err_line = s.trim().to_string();
                    }
                }
                success = status.success(); break;
            }
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(60)),
            Err(_) => break,
        }
    }
    if success { Ok(()) } else if err_line.is_empty() { Err("下载失败（网络或代理不可用）".into()) } else { Err(err_line) }
}

fn decompress_to(src: &Path, dest: &Path, raw_size: u64, expect: u64) -> Result<(), String> {
    if let Some(dir) = dest.parent() { std::fs::create_dir_all(dir).map_err(|e| format!("无法创建运行时目录：{}", e))?; }
    let fname = dest.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "runtime".into());
    let tmp = dest.with_file_name(format!("{}.{}.rt-tmp", fname, std::process::id()));
    let _ = std::fs::remove_file(&tmp);
    let copied = (|| -> Result<u64, String> {
        let f = std::fs::File::open(src).map_err(|e| format!("打开运行时压缩包失败：{}", e))?;
        let mut dec = zstd::stream::read::Decoder::new(std::io::BufReader::new(f)).map_err(|e| format!("运行时解压初始化失败：{}", e))?;
        let out = std::fs::File::create(&tmp).map_err(|e| format!("写入运行时文件失败：{}", e))?;
        let mut w = std::io::BufWriter::new(out);
        let n = std::io::copy(&mut dec, &mut w).map_err(|e| format!("运行时解压失败：{}", e))?;
        w.flush().map_err(|e| format!("写入运行时文件失败：{}", e))?;
        Ok(n)
    })();
    let copied = match copied { Ok(n) => n, Err(e) => { let _ = std::fs::remove_file(&tmp); return Err(e); } };
    if copied != raw_size || (expect > 0 && copied != expect) {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("校验失败：运行时解压后大小不符（期望 {}，实际 {}）", if expect > 0 { expect } else { raw_size }, copied));
    }
    if dest.exists() { let _ = std::fs::remove_file(dest); }
    std::fs::rename(&tmp, dest).map_err(|e| { let _ = std::fs::remove_file(&tmp); format!("安装运行时文件失败：{}", e) })?;
    Ok(())
}

fn run_job_inner(job: &Arc<RtJob>, kind: &str, proxy_pref: &str, tmp_dir: &Path, installed: &mut Vec<PathBuf>) -> Result<(), String> {
    let base = runtime_base();
    let keys: &[&str] = if kind == "mpv" { &["mpv", "mpvDll", "mpvFonts"] } else { &["ffmpeg"] };
    let cands = crate::update::proxy_candidates(proxy_pref);
    let manifest_url = format!("{}manifest.json", base);
    let probe = tmp_dir.join("manifest.json");
    let mut manifest: Option<Value> = None; let mut last_err = String::new();
    for cand in &cands {
        match crate::update::fetch_json(&manifest_url, cand, &probe) {
            Ok(v) => { crate::update::mark_good(cand); manifest = Some(v); break; }
            Err(e) => { last_err = e; }
        }
    }
    let mv = manifest.ok_or_else(|| format!("无法获取运行时清单：{}", if last_err.is_empty() { "网络不可用".into() } else { last_err }))?;
    let specs = parse_manifest(&mv, keys)?;
    let total: u64 = specs.iter().map(|s| s.size).sum();
    { let mut st = lk(&job.state); st.total = total; st.bytes = 0; }
    let mut done: u64 = 0;
    for spec in &specs {
        let part = tmp_dir.join(format!("{}.part", spec.key));
        let url = format!("{}{}", base, spec.name);
        let mut last = String::new(); let mut ok = false;
        for cand in &cands {
            let _ = std::fs::remove_file(&part);
            match download_one(&url, &part, cand, job, done, spec.size) {
                Ok(()) => {
                    let actual = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
                    if actual != spec.size { last = format!("下载大小不符（期望 {}，实际 {}）", spec.size, actual); continue; }
                    let sha = match crate::update::sha256_file(&part) { Ok(h) => h, Err(e) => { last = format!("读取下载文件失败：{}", e); continue; } };
                    if sha != spec.sha256 {
                        last = format!("校验失败：{} 的 SHA256 不匹配（期望 {}…，实际 {}…）", spec.name, &spec.sha256[..12], &sha[..12]);
                        continue;
                    }
                    crate::update::mark_good(cand); ok = true; break;
                }
                Err(e) => { last = e; }
            }
        }
        if !ok { return Err(if last.is_empty() { "下载失败（网络不可用）".into() } else { last }); }
        let dest = dest_for(&spec.key);
        decompress_to(&part, &dest, spec.raw_size, raw_expect_for(&spec.key))?;
        installed.push(dest);
        done += spec.size;
        { let mut st = lk(&job.state); st.bytes = done; }
    }
    { let mut st = lk(&job.state); st.bytes = total; st.total = total; }
    Ok(())
}

fn run_job(job: &Arc<RtJob>, kind: &str, proxy_pref: &str) -> Result<(), String> {
    let tmp_dir = runtime_dir().join(format!("tmp-{}-{}", std::process::id(), job.id));
    let _ = std::fs::remove_dir_all(&tmp_dir);
    std::fs::create_dir_all(&tmp_dir).map_err(|e| format!("无法创建运行时临时目录：{}", e))?;
    let mut installed: Vec<PathBuf> = Vec::new();
    let res = run_job_inner(job, kind, proxy_pref, &tmp_dir, &mut installed);
    let _ = std::fs::remove_dir_all(&tmp_dir);
    if res.is_err() {
        for p in installed.iter().rev() { let _ = std::fs::remove_file(p); }
    } else {
        /* 安装成功后清理旧版运行时（旧 mpv-* 目录 / 旧 ffmpeg-*.exe）；失败忽略 */
        cleanup_stale();
    }
    res
}

pub fn start_runtime_download(kind: &str, proxy_pref: &str) -> Value {
    let kind = kind.trim().to_lowercase();
    if kind != "mpv" && kind != "ffmpeg" { return json!({ "ok": false, "error": "未知的运行时资源类型" }); }
    let id = RT_NEXT.fetch_add(1, Ordering::SeqCst);
    let job = Arc::new(RtJob {
        id,
        state: Mutex::new(RtState { state: "running".into(), bytes: 0, total: 0, error: None }),
    });
    lk(rt_jobs()).insert(id, job.clone());
    let pref = proxy_pref.to_string();
    std::thread::spawn(move || {
        match run_job(&job, &kind, &pref) {
            Ok(()) => { let mut st = lk(&job.state); st.state = "done".into(); st.error = None; }
            Err(e) => { let mut st = lk(&job.state); st.state = "error".into(); st.error = Some(e); }
        }
    });
    json!({ "ok": true, "jobId": id })
}

pub fn runtime_download_status(id: u32) -> Value {
    let map = lk(rt_jobs());
    match map.get(&id) {
        Some(job) => {
            let st = lk(&job.state);
            let progress = if st.total > 0 { (st.bytes as f64 / st.total as f64).clamp(0.0, 1.0) } else { 0.0 };
            json!({
                "ok": true, "jobId": id, "state": st.state, "bytes": st.bytes, "total": st.total,
                "progress": (progress * 1000.0).round() / 1000.0, "error": st.error,
            })
        }
        None => json!({ "ok": false, "state": "missing", "error": "下载任务不存在" }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;

    struct EnvGuard { saved: Vec<(&'static str, Option<String>)> }
    impl EnvGuard {
        fn new(keys: &[&'static str]) -> Self { EnvGuard { saved: keys.iter().map(|k| (*k, std::env::var(k).ok())).collect() } }
    }
    impl Drop for EnvGuard {
        fn drop(&mut self) {
            for (k, v) in &self.saved {
                match v { Some(x) => std::env::set_var(k, x), None => std::env::remove_var(k) }
            }
        }
    }
    fn temp_dir(tag: &str) -> PathBuf {
        static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let d = std::env::temp_dir().join(format!("pvlook-rt-{}-{}-{}", tag, std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }
    struct MockServer { port: u16 }
    fn start_mock(routes: HashMap<String, Vec<u8>>) -> MockServer {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let routes = Arc::new(routes);
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut s) = stream else { continue; };
                let routes = Arc::clone(&routes);
                std::thread::spawn(move || {
                    let mut buf = [0u8; 8192];
                    let n = s.read(&mut buf).unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]).to_string();
                    let path = req.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("/").split('?').next().unwrap_or("/").to_string();
                    match routes.get(&path) {
                        Some(body) => {
                            let head = format!("HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                            let _ = s.write_all(head.as_bytes()); let _ = s.write_all(body);
                        }
                        None => { let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); }
                    }
                    let _ = s.flush();
                });
            }
        });
        MockServer { port }
    }
    fn wait_job(id: u32, timeout_ms: u64) -> Value {
        let t0 = std::time::Instant::now();
        loop {
            let st = runtime_download_status(id);
            let state = st["state"].as_str().unwrap_or("").to_string();
            if state == "done" || state == "error" { return st; }
            if t0.elapsed().as_millis() as u64 > timeout_ms { return st; }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    #[test]
    fn manifest_parse_and_expected_names() {
        let mh = crate::mpv::mpv_hash(); let fh = crate::video::ffmpeg_hash();
        let valid = json!({
            "schema": 1,
            "assets": {
                "mpv": { "name": format!("pvlook-runtime-mpv-{}.zst", mh), "sha256": "a".repeat(64), "size": 100, "rawSize": crate::mpv::expected_size().max(1) },
                "mpvDll": { "name": format!("pvlook-runtime-mpv-dll-{}.zst", mh), "sha256": "b".repeat(64), "size": 50, "rawSize": 10 },
                "mpvFonts": { "name": format!("pvlook-runtime-mpv-fonts-{}.zst", mh), "sha256": "c".repeat(64), "size": 5, "rawSize": 3 },
                "ffmpeg": { "name": format!("pvlook-runtime-ffmpeg-{}.zst", fh), "sha256": "d".repeat(64), "size": 100, "rawSize": crate::video::expected_size().max(1) },
            }
        });
        let mpv = parse_manifest(&valid, &["mpv", "mpvDll", "mpvFonts"]).unwrap();
        assert_eq!(mpv.len(), 3);
        assert_eq!(mpv[0].key, "mpv");
        assert_eq!(mpv[2].name, format!("pvlook-runtime-mpv-fonts-{}.zst", mh));
        let ff = parse_manifest(&valid, &["ffmpeg"]).unwrap();
        assert_eq!(ff.len(), 1);
        assert_eq!(ff[0].raw_size, crate::video::expected_size().max(1));
        /* 文件名不匹配 → 运行时版本不匹配 */
        let mut bad = valid.clone();
        bad["assets"]["mpv"]["name"] = json!("pvlook-runtime-mpv-deadbeef.zst");
        let err = parse_manifest(&bad, &["mpv"]).unwrap_err();
        assert!(err.contains("运行时版本不匹配"), "{}", err);
        /* schema 不支持 / 缺资源 / sha256 非法 */
        let mut bad2 = valid.clone(); bad2["schema"] = json!(2);
        assert!(parse_manifest(&bad2, &["ffmpeg"]).unwrap_err().contains("运行时版本不匹配"));
        let mut bad3 = valid.clone(); bad3["assets"].as_object_mut().unwrap().remove("ffmpeg");
        assert!(parse_manifest(&bad3, &["ffmpeg"]).unwrap_err().contains("运行时版本不匹配"));
        let mut bad4 = valid.clone(); bad4["assets"]["ffmpeg"]["sha256"] = json!("xyz");
        assert!(parse_manifest(&bad4, &["ffmpeg"]).is_err());
        /* rawSize 与构建期望不一致 → 运行时版本不匹配 */
        let mut bad5 = valid.clone(); bad5["assets"]["ffmpeg"]["rawSize"] = json!(123);
        assert!(parse_manifest(&bad5, &["ffmpeg"]).unwrap_err().contains("运行时版本不匹配"));
    }

    #[test]
    fn runtime_status_in_temp_runtime_dir() {
        let _lock = crate::env_test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _env = EnvGuard::new(&["POT_RUNTIME_DIR", "POT_MPV_PATH", "POT_FFMPEG_PATH"]);
        std::env::remove_var("POT_MPV_PATH"); std::env::remove_var("POT_FFMPEG_PATH");
        let dir = temp_dir("status");
        std::env::set_var("POT_RUNTIME_DIR", &dir);
        let st = runtime_status();
        assert_eq!(st["ok"], true);
        assert_eq!(st["mpv"], false, "{}", st);
        assert_eq!(st["ffmpeg"], false, "{}", st);
        let mpv_dir = dir.join(format!("mpv-{}-{}", crate::mpv::MPV_VER, crate::mpv::mpv_hash()));
        std::fs::create_dir_all(mpv_dir.join("mpv")).unwrap();
        let f = std::fs::File::create(mpv_dir.join("mpv.exe")).unwrap(); f.set_len(crate::mpv::expected_size().max(1)).unwrap(); drop(f);
        std::fs::write(mpv_dir.join("d3dcompiler_43.dll"), b"dll").unwrap();
        std::fs::write(mpv_dir.join("mpv").join("fonts.conf"), b"fonts").unwrap();
        let ff = dir.join(format!("ffmpeg-{}-{}.exe", crate::video::FFMPEG_VER, crate::video::ffmpeg_hash()));
        let f = std::fs::File::create(&ff).unwrap(); f.set_len(crate::video::expected_size().max(1)).unwrap(); drop(f);
        let st2 = runtime_status();
        assert_eq!(st2["mpv"], true, "{}", st2);
        assert_eq!(st2["ffmpeg"], true, "{}", st2);
        /* 大小不符 → 未就绪 */
        let f = std::fs::OpenOptions::new().write(true).open(&ff).unwrap(); f.set_len(3).unwrap(); drop(f);
        assert_eq!(runtime_status()["ffmpeg"], false);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cleanup_stale_removes_old_runtime_keeps_current_and_unrelated() {
        let _lock = crate::env_test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _env = EnvGuard::new(&["POT_MPV_PATH", "POT_FFMPEG_PATH"]);
        std::env::remove_var("POT_MPV_PATH"); std::env::remove_var("POT_FFMPEG_PATH");
        let dir = temp_dir("cleanup");
        let cur_mpv = dir.join(format!("mpv-{}-{}", crate::mpv::MPV_VER, crate::mpv::mpv_hash()));
        let cur_ff = dir.join(format!("ffmpeg-{}-{}.exe", crate::video::FFMPEG_VER, crate::video::ffmpeg_hash()));
        let old_mpv = dir.join("mpv-v0.0.1-deadbeef");
        let old_ff = dir.join("ffmpeg-1.0.0-deadbeef.exe");
        std::fs::create_dir_all(&cur_mpv).unwrap(); std::fs::write(cur_mpv.join("mpv.exe"), b"cur").unwrap();
        std::fs::create_dir_all(&old_mpv).unwrap(); std::fs::write(old_mpv.join("mpv.exe"), b"old").unwrap();
        std::fs::write(&cur_ff, b"curff").unwrap();
        std::fs::write(&old_ff, b"oldff").unwrap();
        /* 无关文件 / 不匹配命名模式的文件不能动 */
        let keep_files = ["notes.txt", "mpv-notes.txt", "ffmpeg-notes.txt", "ffmpeg-old.zip", "user.exe"];
        for f in keep_files { std::fs::write(dir.join(f), b"keep").unwrap(); }
        let in_mpv_named_dir = dir.join("mpv-backup");
        std::fs::create_dir_all(&in_mpv_named_dir).unwrap();
        /* 第一次：POT_MPV_PATH 指向旧目录中的 mpv.exe → 旧目录必须保留，仅删除旧 ffmpeg */
        std::env::set_var("POT_MPV_PATH", old_mpv.join("mpv.exe"));
        assert_eq!(cleanup_stale_in(&dir), 2);
        assert!(old_mpv.exists(), "POT_MPV_PATH 指向的旧 mpv 目录被误删");
        assert!(!old_ff.exists(), "旧 ffmpeg 未清理");
        assert!(!in_mpv_named_dir.exists(), "旧命名 mpv-* 目录未清理");
        assert!(cur_mpv.exists() && cur_ff.exists());
        for f in keep_files { assert!(dir.join(f).exists(), "无关文件被删：{}", f); }
        /* 第二次：去掉覆盖 → 旧 mpv 目录被清理，其余保留 */
        std::env::remove_var("POT_MPV_PATH");
        assert_eq!(cleanup_stale_in(&dir), 1);
        assert!(!old_mpv.exists());
        assert!(cur_mpv.exists() && cur_ff.exists());
        for f in keep_files { assert!(dir.join(f).exists(), "无关文件被删：{}", f); }
        /* 不存在的目录：安全返回 0 */
        assert_eq!(cleanup_stale_in(&dir.join("no-such-dir")), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn runtime_download_mock_success_and_bad_sha() {
        let _lock = crate::env_test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _env = EnvGuard::new(&["POT_RUNTIME_DIR", "POT_RUNTIME_BASE", "POT_MPV_PATH", "POT_FFMPEG_PATH"]);
        std::env::remove_var("POT_MPV_PATH"); std::env::remove_var("POT_FFMPEG_PATH");
        let dir = temp_dir("mock-ok");
        std::env::set_var("POT_RUNTIME_DIR", &dir);
        /* 假 ffmpeg 原始数据与构建期望大小一致（全 0，zstd 压缩后很小），验证 下载→sha256→解压→rawSize→ready */
        let raw_size = crate::video::expected_size().max(1);
        let raw = vec![0u8; raw_size as usize];
        let packed = zstd::encode_all(&raw[..], 1).unwrap();
        drop(raw);
        let name = format!("pvlook-runtime-ffmpeg-{}.zst", crate::video::ffmpeg_hash());
        let good_sha = crate::update::sha256_hex(&packed);
        let manifest_ok = json!({ "schema": 1, "assets": { "ffmpeg": { "name": name, "sha256": good_sha, "size": packed.len(), "rawSize": raw_size } } });
        let mut routes = HashMap::new();
        routes.insert("/manifest.json".to_string(), serde_json::to_vec(&manifest_ok).unwrap());
        routes.insert(format!("/{}", name), packed.clone());
        let mock = start_mock(routes);
        std::env::set_var("POT_RUNTIME_BASE", format!("http://127.0.0.1:{}/", mock.port));
        let r = start_runtime_download("ffmpeg", "direct");
        assert_eq!(r["ok"], true, "{}", r);
        let st = wait_job(r["jobId"].as_u64().unwrap() as u32, 120000);
        assert_eq!(st["state"], "done", "{}", st);
        assert_eq!(st["bytes"], st["total"]);
        let dest = dir.join(format!("ffmpeg-{}-{}.exe", crate::video::FFMPEG_VER, crate::video::ffmpeg_hash()));
        assert_eq!(std::fs::metadata(&dest).map(|m| m.len()).unwrap_or(0), raw_size);
        assert_eq!(runtime_status()["ffmpeg"], true);
        /* 坏 sha256 → error，且不产生目标文件、清理临时目录 */
        let dir2 = temp_dir("mock-bad");
        std::env::set_var("POT_RUNTIME_DIR", &dir2);
        let manifest_bad = json!({ "schema": 1, "assets": { "ffmpeg": { "name": name, "sha256": "0".repeat(64), "size": packed.len(), "rawSize": raw_size } } });
        let mut routes2 = HashMap::new();
        routes2.insert("/manifest.json".to_string(), serde_json::to_vec(&manifest_bad).unwrap());
        routes2.insert(format!("/{}", name), packed.clone());
        let mock2 = start_mock(routes2);
        std::env::set_var("POT_RUNTIME_BASE", format!("http://127.0.0.1:{}/", mock2.port));
        let r2 = start_runtime_download("ffmpeg", "direct");
        assert_eq!(r2["ok"], true, "{}", r2);
        let st2 = wait_job(r2["jobId"].as_u64().unwrap() as u32, 120000);
        assert_eq!(st2["state"], "error", "{}", st2);
        assert!(st2["error"].as_str().unwrap_or("").contains("校验失败"), "{}", st2);
        let dest2 = dir2.join(format!("ffmpeg-{}-{}.exe", crate::video::FFMPEG_VER, crate::video::ffmpeg_hash()));
        assert!(!dest2.exists());
        let leftovers: Vec<_> = std::fs::read_dir(&dir2).map(|rd| rd.flatten().map(|e| e.file_name()).collect()).unwrap_or_default();
        assert!(leftovers.is_empty(), "临时文件未清理：{:?}", leftovers);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&dir2);
    }
}
