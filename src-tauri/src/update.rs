//! 在线更新：检查 GitHub Release、下载附件（curl.exe 子进程，支持代理链）、SHA256/大小校验、替换并重启。
//! - 网络层：依次尝试 环境变量代理 → Windows 系统代理 → 直连 → 本地常见代理（socks5h/http 127.0.0.1:10808/7890/1080/7897/10809/1087），
//!   使用系统自带 curl.exe（--ssl-no-revoke 规避离线 CRL 吊销检查失败），记录最近成功路由优先复用。
//! - 更新流程：check_update（latest 失败回退 releases 列表，忽略 draft/prerelease）→ 前端弹窗展示 →
//!   update_download（后台线程+进度/取消/校验）→ update_apply（PowerShell 脚本等待当前进程退出后替换并启动）。

use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

const REPO: &str = "Mazzzor/PV-LOOK";
const UA: &str = concat!("PVLOOK/", env!("CARGO_PKG_VERSION"));

fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
}

fn curl_exe() -> PathBuf {
    if let Ok(root) = std::env::var("SystemRoot") {
        let p = PathBuf::from(root).join("System32").join("curl.exe");
        if p.exists() {
            return p;
        }
    }
    PathBuf::from("curl.exe")
}

fn update_dir() -> PathBuf {
    crate::video::base_cache_dir().join("update")
}

fn temp_counter() -> u32 {
    static C: AtomicU32 = AtomicU32::new(1);
    C.fetch_add(1, Ordering::SeqCst)
}

// ---------------------------------------------------------------- sha256（纯 Rust，流式计算）

pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) = (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    h.iter().map(|x| format!("{:08x}", x)).collect::<Vec<_>>().join("")
}

pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    // 流式读取（大文件不整块进内存）：复用标准分块 + 增量实现较繁琐，这里文件在几十 MB 量级，整读可接受
    let mut f = std::fs::File::open(path)?;
    let mut buf = Vec::new();
    f.read_to_end(&mut buf)?;
    Ok(sha256_hex(&buf))
}

// ---------------------------------------------------------------- 版本比较

#[derive(Debug, PartialEq, Eq)]
pub enum VerCmp {
    Newer,
    Same,
    Older,
}

pub fn parse_semver(s: &str) -> (u64, u64, u64) {
    let t = s.trim().trim_start_matches(['v', 'V']);
    let core = t.split(['-', '+']).next().unwrap_or("");
    let mut it = core.split('.');
    let a = it.next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
    let b = it.next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
    let c = it.next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
    (a, b, c)
}

pub fn compare_versions(current: &str, latest: &str) -> VerCmp {
    let c = parse_semver(current);
    let l = parse_semver(latest);
    if l > c {
        VerCmp::Newer
    } else if l < c {
        VerCmp::Older
    } else {
        VerCmp::Same
    }
}

// ---------------------------------------------------------------- 代理候选与 curl

fn norm_proxy(p: &str) -> String {
    let t = p.trim();
    if t.contains("://") {
        t.to_string()
    } else if t.contains(':') {
        format!("http://{}", t)
    } else {
        t.to_string()
    }
}

fn system_proxy() -> Option<String> {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("reg");
        cmd.args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"]);
        cmd.stdin(Stdio::null());
        no_window(&mut cmd);
        let out = cmd.output().ok()?;
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        let mut enabled = false;
        let mut server = String::new();
        for line in text.lines() {
            let l = line.trim();
            if l.contains("ProxyEnable") && l.contains("0x1") {
                enabled = true;
            }
            if l.contains("ProxyServer") {
                if let Some(rest) = l.split("REG_SZ").nth(1) {
                    server = rest.trim().to_string();
                }
            }
        }
        if !enabled || server.is_empty() {
            return None;
        }
        // 可能是 "http=host:port;https=host:port" 或 "host:port"
        let mut picked = String::new();
        for part in server.split(';') {
            if let Some((k, v)) = part.split_once('=') {
                if k.trim().eq_ignore_ascii_case("https") {
                    picked = v.trim().to_string();
                } else if picked.is_empty() && k.trim().eq_ignore_ascii_case("http") {
                    picked = v.trim().to_string();
                }
            } else if picked.is_empty() {
                picked = part.trim().to_string();
            }
        }
        if picked.is_empty() {
            None
        } else {
            Some(norm_proxy(&picked))
        }
    }
    #[cfg(not(windows))]
    {
        None
    }
}

fn local_proxies() -> Vec<String> {
    vec![
        "socks5h://127.0.0.1:10808".into(),
        "http://127.0.0.1:10808".into(),
        "socks5h://127.0.0.1:7890".into(),
        "http://127.0.0.1:7890".into(),
        "socks5h://127.0.0.1:1080".into(),
        "socks5h://127.0.0.1:7897".into(),
        "http://127.0.0.1:10809".into(),
        "http://127.0.0.1:1087".into(),
    ]
}

static LAST_GOOD: OnceLock<Mutex<Option<String>>> = OnceLock::new();

fn last_good() -> &'static Mutex<Option<String>> {
    LAST_GOOD.get_or_init(|| Mutex::new(None))
}

fn route_key(proxy: &Option<String>) -> String {
    match proxy {
        Some(p) => p.clone(),
        None => "direct".to_string(),
    }
}

/// 生成代理候选（按优先级）：auto = 上次成功 → 环境变量 → 系统代理 → 直连 → 本地常见代理；
/// direct = 仅直连；其它值 = 自定义代理地址。
pub fn proxy_candidates(pref: &str) -> Vec<Option<String>> {
    let p = pref.trim();
    let mut list: Vec<Option<String>> = Vec::new();
    let mut push = |x: Option<String>, list: &mut Vec<Option<String>>| {
        if !list.iter().any(|e| route_key(e) == route_key(&x)) {
            list.push(x);
        }
    };
    if p.eq_ignore_ascii_case("direct") {
        push(None, &mut list);
        return list;
    }
    if !p.is_empty() && !p.eq_ignore_ascii_case("auto") {
        push(Some(norm_proxy(p)), &mut list);
        return list;
    }
    if let Ok(lg) = last_good().lock() {
        if let Some(k) = lg.as_ref() {
            if k == "direct" {
                push(None, &mut list);
            } else {
                push(Some(k.clone()), &mut list);
            }
        }
    }
    for name in ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy"] {
        if let Ok(v) = std::env::var(name) {
            let t = v.trim();
            if !t.is_empty() {
                push(Some(norm_proxy(t)), &mut list);
            }
        }
    }
    if let Some(sp) = system_proxy() {
        push(Some(sp), &mut list);
    }
    push(None, &mut list);
    for lp in local_proxies() {
        push(Some(lp), &mut list);
    }
    list
}

fn mark_good(proxy: &Option<String>) {
    if let Ok(mut g) = last_good().lock() {
        *g = Some(route_key(proxy));
    }
}

struct CurlOut {
    code: u32,
    stderr: String,
}

/// 用 curl.exe 获取 URL 到指定文件（或临时文件），返回 HTTP 状态码
fn curl_run(url: &str, out: &Path, proxy: &Option<String>, connect_timeout: u32, max_time: u32) -> Result<CurlOut, String> {
    if let Some(dir) = out.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let mut cmd = Command::new(curl_exe());
    cmd.args(["-sS", "-L", "--ssl-no-revoke", "--connect-timeout", &connect_timeout.to_string(), "--max-time", &max_time.to_string()]);
    cmd.args(["-H", &format!("User-Agent: {}", UA)]);
    cmd.args(["-H", "Accept: application/vnd.github+json"]);
    match proxy {
        Some(p) => {
            cmd.args(["--proxy", p]);
        }
        None => {
            cmd.args(["--noproxy", "*"]);
        }
    }
    cmd.args(["-o"]).arg(out);
    cmd.args(["-w", "%{http_code}"]);
    cmd.arg(url);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    no_window(&mut cmd);
    let output = cmd.output().map_err(|e| format!("无法启动 curl：{}", e))?;
    let code = String::from_utf8_lossy(&output.stdout).trim().parse::<u32>().unwrap_or(0);
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !output.status.success() && code == 0 {
        return Err(if stderr.is_empty() { format!("curl 退出码 {:?}", output.status.code()) } else { stderr });
    }
    Ok(CurlOut { code, stderr })
}

fn current_version() -> String {
    match std::env::var("POT_UPDATE_CURRENT_VERSION") {
        Ok(v) if !v.trim().is_empty() => v.trim().trim_start_matches(['v', 'V']).to_string(),
        _ => env!("CARGO_PKG_VERSION").to_string(),
    }
}

fn api_base() -> String {
    match std::env::var("POT_UPDATE_API_BASE") {
        Ok(v) if !v.trim().is_empty() => v.trim().trim_end_matches('/').to_string(),
        _ => "https://api.github.com".to_string(),
    }
}

fn tmp_probe_path() -> PathBuf {
    update_dir().join(format!("probe-{}-{}.json", std::process::id(), temp_counter()))
}

fn fetch_json(url: &str, proxy: &Option<String>, tmp: &Path) -> Result<Value, String> {
    let _ = std::fs::remove_file(tmp);
    let r = curl_run(url, tmp, proxy, 5, 12)?;
    if r.code < 200 || r.code >= 300 {
        let _ = std::fs::remove_file(tmp);
        return Err(format!("HTTP {}", r.code));
    }
    let text = std::fs::read_to_string(tmp).map_err(|e| format!("读取响应失败：{}", e))?;
    let _ = std::fs::remove_file(tmp);
    serde_json::from_str::<Value>(&text).map_err(|e| format!("解析响应失败：{}", e))
}

/// 从 latest 响应或 releases 数组里选中正式版 release（忽略 draft / prerelease）
pub fn pick_release(v: &Value) -> Option<Value> {
    if let Some(arr) = v.as_array() {
        for r in arr {
            let draft = r.get("draft").and_then(|x| x.as_bool()).unwrap_or(false);
            let pre = r.get("prerelease").and_then(|x| x.as_bool()).unwrap_or(false);
            if !draft && !pre {
                return Some(r.clone());
            }
        }
        None
    } else if v.is_object() {
        let draft = v.get("draft").and_then(|x| x.as_bool()).unwrap_or(false);
        let pre = v.get("prerelease").and_then(|x| x.as_bool()).unwrap_or(false);
        if draft || pre {
            None
        } else {
            Some(v.clone())
        }
    } else {
        None
    }
}

/// 选择更新附件：优先 PVLOOK-Portable-*.exe，其次任意 .exe
pub fn pick_asset(release: &Value) -> Option<Value> {
    let assets = release.get("assets").and_then(|a| a.as_array())?;
    let mut best: Option<&Value> = None;
    for a in assets {
        let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let low = name.to_lowercase();
        if low.starts_with("pvlook-portable-") && low.ends_with(".exe") {
            best = Some(a);
            break;
        }
    }
    if best.is_none() {
        for a in assets {
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if name.to_lowercase().ends_with(".exe") {
                best = Some(a);
                break;
            }
        }
    }
    best.cloned()
}

/// 检查更新（同步网络操作，由 async 命令在线程池执行）
pub fn check_update(proxy_pref: &str) -> Value {
    let current = current_version();
    let base = api_base();
    let cands = proxy_candidates(proxy_pref);
    let mut tried: Vec<String> = Vec::new();
    let tmp = tmp_probe_path();
    for cand in &cands {
        let key = route_key(cand);
        let latest_url = format!("{}/repos/{}/releases/latest", base, REPO);
        let mut rel: Option<Value> = None;
        let mut err: Option<String> = None;
        match fetch_json(&latest_url, cand, &tmp) {
            Ok(v) => {
                rel = pick_release(&v);
                if rel.is_none() {
                    err = Some("最新发布为预发布/草稿".into());
                }
            }
            Err(e) => err = Some(e),
        }
        if rel.is_none() {
            // 回退：releases 列表取最新正式版（如 latest 404 或为预发布时）
            let list_url = format!("{}/repos/{}/releases?per_page=15", base, REPO);
            if let Ok(v) = fetch_json(&list_url, cand, &tmp) {
                if let Some(r) = pick_release(&v) {
                    rel = Some(r);
                    err = None;
                }
            }
        }
        match rel {
            Some(r) => {
                mark_good(cand);
                let tag_raw = r.get("tag_name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let latest = tag_raw.trim_start_matches(['v', 'V']).to_string();
                let status = match compare_versions(&current, &latest) {
                    VerCmp::Newer => "update",
                    VerCmp::Same => "latest",
                    VerCmp::Older => "ahead",
                };
                let release = json!({
                    "tag": tag_raw,
                    "version": latest,
                    "name": r.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                    "body": r.get("body").and_then(|v| v.as_str()).unwrap_or(""),
                    "publishedAt": r.get("published_at").and_then(|v| v.as_str()).unwrap_or(""),
                    "htmlUrl": r.get("html_url").and_then(|v| v.as_str()).unwrap_or(""),
                    "prerelease": false,
                    "draft": false,
                });
                let asset = pick_asset(&r).map(|a| {
                    json!({
                        "name": a.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                        "size": a.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
                        "digest": a.get("digest").and_then(|v| v.as_str()),
                        "url": a.get("browser_download_url").and_then(|v| v.as_str()).unwrap_or(""),
                    })
                });
                return json!({
                    "ok": true,
                    "status": status,
                    "current": current,
                    "latest": latest,
                    "release": release,
                    "asset": asset,
                    "route": key,
                    "tried": tried.len() + 1,
                });
            }
            None => {
                tried.push(format!("{}: {}", key, err.unwrap_or_else(|| "失败".into())));
            }
        }
    }
    json!({
        "ok": false,
        "error": format!("无法连接 GitHub 检查更新（已尝试 {} 条网络路由）。可在「帮助 → 更新代理设置」中配置代理（如 socks5h://127.0.0.1:10808），或前往 Release 页面手动查看。", tried.len()),
        "tried": tried,
        "current": current,
    })
}

// ---------------------------------------------------------------- 下载任务（进度 / 取消 / 校验）

struct DlState {
    state: String, // running | done | error | cancelled
    bytes: u64,
    total: u64,
    error: Option<String>,
    file: Option<String>,
    sha256: Option<String>,
    route: String,
}

struct DlJob {
    id: u32,
    part: PathBuf,
    final_path: PathBuf,
    state: Mutex<DlState>,
    child: Mutex<Option<Child>>,
    cancelled: AtomicBool,
}

static DL_JOBS: OnceLock<Mutex<HashMap<u32, Arc<DlJob>>>> = OnceLock::new();
static DL_NEXT: AtomicU32 = AtomicU32::new(1);

fn dl_jobs() -> &'static Mutex<HashMap<u32, Arc<DlJob>>> {
    DL_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn safe_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base.chars().filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0')).collect();
    if cleaned.is_empty() {
        "PVLOOK-Update.exe".to_string()
    } else {
        cleaned
    }
}

pub fn start_download(url: &str, digest: &str, expected_size: u64, filename: &str, proxy_pref: &str) -> Value {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return json!({ "ok": false, "error": "下载地址无效" });
    }
    let dir = update_dir();
    if let Err(e) = std::fs::create_dir_all(&dir) {
        return json!({ "ok": false, "error": format!("无法创建更新临时目录：{}", e) });
    }
    let fname = safe_filename(filename);
    let final_path = dir.join(&fname);
    let part = dir.join(format!("{}.part", fname));
    let _ = std::fs::remove_file(&part);
    let _ = std::fs::remove_file(&final_path);
    let expected_sha = digest.trim().trim_start_matches("sha256:").trim().to_lowercase();
    let id = DL_NEXT.fetch_add(1, Ordering::SeqCst);
    let job = Arc::new(DlJob {
        id,
        part: part.clone(),
        final_path: final_path.clone(),
        state: Mutex::new(DlState {
            state: "running".into(),
            bytes: 0,
            total: expected_size,
            error: None,
            file: None,
            sha256: None,
            route: String::new(),
        }),
        child: Mutex::new(None),
        cancelled: AtomicBool::new(false),
    });
    dl_jobs().lock().unwrap().insert(id, job.clone());
    let job2 = job.clone();
    let final_path_for_json = final_path.clone();
    let url = url.to_string();
    let cands = proxy_candidates(proxy_pref);
    std::thread::spawn(move || {
        let mut last_err = String::new();
        let mut ok = false;
        for cand in &cands {
            if job2.cancelled.load(Ordering::SeqCst) {
                break;
            }
            let key = route_key(cand);
            let _ = std::fs::remove_file(&part);
            let mut cmd = Command::new(curl_exe());
            cmd.args(["-sS", "-L", "--ssl-no-revoke", "--connect-timeout", "10", "--max-time", "900", "--retry", "1", "--retry-delay", "1"]);
            cmd.args(["-H", &format!("User-Agent: {}", UA)]);
            match cand {
                Some(p) => {
                    cmd.args(["--proxy", p]);
                }
                None => {
                    cmd.args(["--noproxy", "*"]);
                }
            }
            cmd.arg("-o").arg(&part);
            cmd.arg(&url);
            cmd.stdin(Stdio::null());
            cmd.stdout(Stdio::null());
            cmd.stderr(Stdio::piped());
            no_window(&mut cmd);
            let child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => {
                    last_err = format!("无法启动 curl：{}", e);
                    continue;
                }
            };
            *job2.child.lock().unwrap() = Some(child);
            // 轮询子进程退出与已下载字节数
            let mut wait_ok: Option<bool> = None;
            let mut err_line = String::new();
            loop {
                if job2.cancelled.load(Ordering::SeqCst) {
                    if let Some(c) = job2.child.lock().unwrap().as_mut() {
                        let _ = c.kill();
                    }
                    break;
                }
                let sz = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
                {
                    let mut st = job2.state.lock().unwrap();
                    if st.total == 0 && sz > 0 {
                        st.total = sz;
                    }
                    if sz > st.bytes {
                        st.bytes = sz;
                    }
                }
                let mut guard = job2.child.lock().unwrap();
                if let Some(c) = guard.as_mut() {
                    match c.try_wait() {
                        Ok(Some(st)) => {
                            if !st.success() {
                                if let Some(se) = c.stderr.take() {
                                    use std::io::BufRead;
                                    let mut s = String::new();
                                    let _ = std::io::BufReader::new(se).read_line(&mut s);
                                    err_line = s.trim().to_string();
                                }
                            }
                            wait_ok = Some(st.success());
                            guard.take();
                            break;
                        }
                        Ok(None) => {}
                        Err(_) => {
                            wait_ok = Some(false);
                            guard.take();
                            break;
                        }
                    }
                } else {
                    wait_ok = Some(false);
                    break;
                }
                drop(guard);
                std::thread::sleep(std::time::Duration::from_millis(70));
            }
            let status_ok = wait_ok.unwrap_or(false);
            if job2.cancelled.load(Ordering::SeqCst) {
                break;
            }
            let code_ok = status_ok;
            let sz = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
            let size_ok = expected_size == 0 || sz == expected_size;
            if code_ok && sz > 0 && size_ok {
                mark_good(cand);
                {
                    let mut st = job2.state.lock().unwrap();
                    st.bytes = sz;
                    st.total = if expected_size > 0 { expected_size } else { sz };
                    st.route = key;
                }
                ok = true;
                break;
            }
            if code_ok && !size_ok {
                last_err = format!("下载大小不符（期望 {}，实际 {}）", expected_size, sz);
            } else if !code_ok {
                last_err = if err_line.is_empty() { "下载失败（网络或代理不可用）".into() } else { err_line };
            }
        }
        if job2.cancelled.load(Ordering::SeqCst) {
            let _ = std::fs::remove_file(&part);
            let mut st = job2.state.lock().unwrap();
            st.state = "cancelled".into();
            st.error = None;
            return;
        }
        if !ok {
            let _ = std::fs::remove_file(&part);
            let mut st = job2.state.lock().unwrap();
            st.state = "error".into();
            st.error = Some(if last_err.is_empty() { "下载失败（网络不可用）".into() } else { format!("下载失败：{}", last_err) });
            return;
        }
        // 校验：SHA256（如提供）+ 大小
        let computed = match sha256_file(&part) {
            Ok(h) => h,
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                let mut st = job2.state.lock().unwrap();
                st.state = "error".into();
                st.error = Some(format!("读取下载文件失败：{}", e));
                return;
            }
        };
        if !expected_sha.is_empty() && computed != expected_sha {
            let _ = std::fs::remove_file(&part);
            let mut st = job2.state.lock().unwrap();
            st.state = "error".into();
            st.error = Some(format!("校验失败：下载文件的 SHA256 与 Release 不一致（期望 {}…，实际 {}…），已放弃替换", &expected_sha[..expected_sha.len().min(12)], &computed[..12]));
            return;
        }
        if expected_size > 0 {
            let sz = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
            if sz != expected_size {
                let _ = std::fs::remove_file(&part);
                let mut st = job2.state.lock().unwrap();
                st.state = "error".into();
                st.error = Some(format!("校验失败：文件大小不符（期望 {} 字节，实际 {} 字节）", expected_size, sz));
                return;
            }
        }
        let _ = std::fs::remove_file(&final_path);
        match std::fs::rename(&part, &final_path) {
            Ok(()) => {
                let mut st = job2.state.lock().unwrap();
                st.state = "done".into();
                st.bytes = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(st.bytes);
                st.sha256 = Some(computed);
                st.file = Some(final_path.to_string_lossy().to_string());
                st.error = None;
            }
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                let mut st = job2.state.lock().unwrap();
                st.state = "error".into();
                st.error = Some(format!("保存更新文件失败：{}", e));
            }
        }
    });
    json!({ "ok": true, "jobId": id, "total": expected_size, "file": final_path_for_json.to_string_lossy() })
}

pub fn download_status(id: u32) -> Value {
    let map = dl_jobs().lock().unwrap();
    match map.get(&id) {
        Some(job) => {
            let st = job.state.lock().unwrap();
            let progress = if st.total > 0 { (st.bytes as f64 / st.total as f64).clamp(0.0, 1.0) } else { 0.0 };
            json!({
                "ok": true,
                "jobId": id,
                "state": st.state,
                "bytes": st.bytes,
                "total": st.total,
                "progress": (progress * 1000.0).round() / 1000.0,
                "error": st.error,
                "file": st.file,
                "sha256": st.sha256,
                "route": st.route,
            })
        }
        None => json!({ "ok": false, "state": "missing", "error": "下载任务不存在" }),
    }
}

pub fn cancel_download(id: u32) {
    let map = dl_jobs().lock().unwrap();
    if let Some(job) = map.get(&id) {
        job.cancelled.store(true, Ordering::SeqCst);
        if let Some(c) = job.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }
}

// ---------------------------------------------------------------- 替换并重启（PowerShell 辅助脚本）

fn ps_script() -> &'static str {
    r#"param([int]$ProcId, [string]$NewFile, [string]$Target, [string]$LogPath, [switch]$NoStart)
function Log($m) { try { Add-Content -LiteralPath $LogPath -Value ((Get-Date -Format "HH:mm:ss") + " " + $m) -Encoding Ascii } catch {} }
Log ("start pid=" + $ProcId + " target=" + $Target + " new=" + $NewFile)
for ($i = 0; $i -lt 240; $i++) {
  if (-not (Get-Process -Id $ProcId -ErrorAction SilentlyContinue)) { break }
  Start-Sleep -Milliseconds 250
}
Start-Sleep -Milliseconds 350
$bak = $Target + ".old"
$ok = $false
for ($try = 0; $try -lt 25 -and -not $ok; $try++) {
  try {
    if (Test-Path -LiteralPath $bak) { Remove-Item -LiteralPath $bak -Force -ErrorAction Stop }
    if (Test-Path -LiteralPath $Target) { Rename-Item -LiteralPath $Target -NewName (Split-Path $bak -Leaf) -ErrorAction Stop }
    Copy-Item -LiteralPath $NewFile -Destination $Target -Force -ErrorAction Stop
    if (-not (Test-Path -LiteralPath $Target)) { throw "target missing after copy" }
    $ok = $true
  } catch {
    Log ("attempt fail: " + $_.Exception.Message)
    if ((Test-Path -LiteralPath $bak) -and (-not (Test-Path -LiteralPath $Target))) {
      try { Rename-Item -LiteralPath $bak -NewName (Split-Path $Target -Leaf) -ErrorAction Stop } catch {}
    }
    Start-Sleep -Milliseconds 400
  }
}
if ($ok) {
  Log "replaced"
  if (-not $NoStart) {
    try { Start-Process -FilePath $Target -WorkingDirectory (Split-Path $Target -Parent) | Out-Null; Log "started" } catch { Log ("start failed: " + $_.Exception.Message) }
  } else { Log "nostart" }
  try { if (Test-Path -LiteralPath $bak) { Remove-Item -LiteralPath $bak -Force -ErrorAction SilentlyContinue } } catch {}
  try { if ((Test-Path -LiteralPath $NewFile) -and ($NewFile -ne $Target)) { Remove-Item -LiteralPath $NewFile -Force -ErrorAction SilentlyContinue } } catch {}
  Log "OK"
} else {
  Log "FAILED"
  if ((-not $NoStart) -and (Test-Path -LiteralPath $Target)) {
    try { Start-Process -FilePath $Target -WorkingDirectory (Split-Path $Target -Parent) | Out-Null } catch {}
  }
  exit 1
}
"#
}

/// 替换并重启：
/// 首选同步替换（运行中的 exe 在 Windows 上允许改名，不允许覆盖）：
///   当前 exe → `*.old` 备份 → 复制新文件到原路径 → 启动新版本（测试模式跳过启动）→ 清理备份/临时文件。
/// 若改名失败（极少数被占用/杀软锁定），回退到独立的 PowerShell 脚本：等待本进程退出后再替换并启动。
pub fn apply_update(new_file: &str, target_override: Option<String>) -> Value {
    let test_mode = std::env::var("POT_UPDATE_TEST_CONFIG").map(|v| !v.is_empty()).unwrap_or(false);
    let new_path = PathBuf::from(new_file);
    let nsz = std::fs::metadata(&new_path).map(|m| m.len()).unwrap_or(0);
    if !new_path.is_file() || nsz < 1024 {
        return json!({ "ok": false, "code": "EBADFILE", "error": "更新文件不存在或不完整，请重新下载" });
    }
    let target = match target_override {
        Some(t) if test_mode && !t.trim().is_empty() => PathBuf::from(t),
        Some(_) => return json!({ "ok": false, "code": "EFORBIDDEN", "error": "仅测试模式允许替换任意目标路径" }),
        None => match std::env::current_exe() {
            Ok(p) => p,
            Err(e) => return json!({ "ok": false, "code": "ENOEXE", "error": format!("无法定位当前程序路径：{}", e) }),
        },
    };
    let dir = target.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from("."));
    let probe = dir.join(format!(".pvlook-write-test-{}.tmp", std::process::id()));
    let writable = std::fs::write(&probe, b"x").is_ok() && std::fs::remove_file(&probe).is_ok();
    if !writable {
        return json!({
            "ok": false,
            "code": "EACCES",
            "error": "无法写入程序所在目录（可能位于只读位置或需要管理员权限）。请使用「打开所在文件夹」手动替换，或前往 Release 页面下载新版后手动覆盖。",
            "dir": dir.to_string_lossy(),
            "target": target.to_string_lossy(),
            "releaseUrl": format!("https://github.com/{}/releases/latest", REPO),
        });
    }
    let file_name = target.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "PVLOOK.exe".to_string());
    let bak = dir.join(format!("{}.old", file_name));
    let _ = std::fs::remove_file(&bak);
    let renamed = std::fs::rename(&target, &bak);
    if renamed.is_ok() {
        match std::fs::copy(&new_path, &target) {
            Ok(copied) if copied == nsz => {
                let _ = std::fs::remove_file(&bak);
                let mut started = false;
                if !test_mode {
                    let mut cmd = Command::new(&target);
                    cmd.current_dir(&dir);
                    cmd.stdin(Stdio::null());
                    cmd.stdout(Stdio::null());
                    cmd.stderr(Stdio::null());
                    #[cfg(windows)]
                    {
                        use std::os::windows::process::CommandExt;
                        cmd.creation_flags(0x0800_0000 | 0x0000_0008 | 0x0100_0000);
                    }
                    started = cmd.spawn().is_ok();
                }
                let _ = std::fs::remove_file(&new_path);
                return json!({
                    "ok": true,
                    "mode": "sync",
                    "target": target.to_string_lossy(),
                    "bytes": nsz,
                    "started": started,
                    "noStart": test_mode,
                });
            }
            Ok(copied) => {
                /* 复制不完整：回滚，保留旧版可用 */
                let _ = std::fs::remove_file(&target);
                let _ = std::fs::rename(&bak, &target);
                return json!({ "ok": false, "code": "ECOPY", "error": format!("替换失败：写入不完整（{} / {} 字节），已恢复原程序", copied, nsz) });
            }
            Err(e) => {
                let _ = std::fs::rename(&bak, &target);
                return json!({ "ok": false, "code": "ECOPY", "error": format!("替换失败：{}（已恢复原程序）", e) });
            }
        }
    }
    /* 回退：独立脚本等待本进程退出后替换 */
    let out_dir = update_dir();
    let _ = std::fs::create_dir_all(&out_dir);
    let script_path = out_dir.join(format!("apply-update-{}.ps1", std::process::id()));
    if let Err(e) = std::fs::write(&script_path, ps_script()) {
        return json!({ "ok": false, "code": "ESCRIPT", "error": format!("无法写入替换脚本：{}", e) });
    }
    let log_path = out_dir.join(format!("apply-update-{}.log", std::process::id()));
    let _ = std::fs::remove_file(&log_path);
    let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File"]);
    cmd.arg(&script_path);
    cmd.args(["-ProcId", &std::process::id().to_string()]);
    cmd.arg("-NewFile").arg(&new_path);
    cmd.arg("-Target").arg(&target);
    cmd.arg("-LogPath").arg(&log_path);
    if test_mode {
        cmd.arg("-NoStart");
    }
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000 | 0x0000_0008 | 0x0100_0000);
    }
    match cmd.spawn() {
        Ok(_) => json!({
            "ok": true,
            "mode": "script",
            "target": target.to_string_lossy(),
            "script": script_path.to_string_lossy(),
            "log": log_path.to_string_lossy(),
            "noStart": test_mode,
        }),
        Err(e) => json!({ "ok": false, "code": "ESPAWN", "error": format!("无法启动替换脚本：{}", e) }),
    }
}

pub fn open_external(url: &str) -> bool {
    let u = url.trim();
    if !(u.starts_with("https://") || u.starts_with("http://") || u.starts_with("mailto:")) {
        return false;
    }
    /* 自动化/测试模式：不启动 cmd start / 浏览器 */
    if crate::automation_mode() {
        return true;
    }
    let mut cmd = Command::new("cmd.exe");
    cmd.args(["/C", "start", "", u]);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::null());
    no_window(&mut cmd);
    cmd.spawn().is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_known_vectors() {
        assert_eq!(sha256_hex(b""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn semver_compare_cases() {
        assert_eq!(compare_versions("2.2.4", "2.3.0"), VerCmp::Newer);
        assert_eq!(compare_versions("v2.2.4", "v2.2.4"), VerCmp::Same);
        assert_eq!(compare_versions("2.3.0", "2.2.4"), VerCmp::Older);
        assert_eq!(compare_versions("2.3.0", "v2.3.0"), VerCmp::Same);
        assert_eq!(compare_versions("2.2.4", "v2.10.0"), VerCmp::Newer);
        assert_eq!(compare_versions("2.2.4", "2.2.5-rc1"), VerCmp::Newer);
        assert_eq!(parse_semver("v3.0.1"), (3, 0, 1));
    }

    #[test]
    fn pick_release_and_asset() {
        let arr = json!([
            { "tag_name": "v9.9.9-rc1", "prerelease": true, "draft": false, "assets": [] },
            { "tag_name": "v10.0.0", "prerelease": false, "draft": true, "assets": [] },
            { "tag_name": "v2.3.1", "prerelease": false, "draft": false, "body": "notes", "assets": [
                { "name": "source.zip", "size": 10, "browser_download_url": "https://x/s.zip" },
                { "name": "PVLOOK-Portable-2.3.1.exe", "size": 38754816, "digest": "sha256:abcd", "browser_download_url": "https://x/a.exe" }
            ] }
        ]);
        let r = pick_release(&arr).unwrap();
        assert_eq!(r["tag_name"], "v2.3.1");
        let a = pick_asset(&r).unwrap();
        assert_eq!(a["name"], "PVLOOK-Portable-2.3.1.exe");
        assert_eq!(a["size"], 38754816);
        // 单个 release 为预发布时忽略
        assert!(pick_release(&json!({ "tag_name": "v9.9.9", "prerelease": true, "draft": false })).is_none());
        // 回退：无 PVLOOK 命名时取任意 exe
        let r2 = json!({ "tag_name": "v1.0.0", "prerelease": false, "draft": false, "assets": [
            { "name": "notes.txt", "size": 1, "browser_download_url": "https://x/n.txt" },
            { "name": "setup.exe", "size": 2, "browser_download_url": "https://x/setup.exe" }
        ]});
        assert_eq!(pick_asset(&r2).unwrap()["name"], "setup.exe");
    }

    #[test]
    fn proxy_candidates_modes() {
        let direct = proxy_candidates("direct");
        assert_eq!(direct.len(), 1);
        assert!(direct[0].is_none());
        let custom = proxy_candidates("127.0.0.1:9999");
        assert_eq!(custom, vec![Some("http://127.0.0.1:9999".to_string())]);
        let custom2 = proxy_candidates("socks5h://127.0.0.1:10808");
        assert_eq!(custom2, vec![Some("socks5h://127.0.0.1:10808".to_string())]);
        let auto = proxy_candidates("auto");
        assert!(auto.len() >= 2);
        assert!(auto.iter().any(|x| x.is_none()), "auto 应包含直连候选");
        assert!(auto.iter().any(|x| x.as_deref() == Some("socks5h://127.0.0.1:10808")));
        // 去重：同一代理只出现一次
        let mut seen = std::collections::HashSet::new();
        for c in &auto {
            assert!(seen.insert(route_key(c)), "duplicate proxy candidate");
        }
    }

    #[test]
    fn safe_filename_strips_paths() {
        assert_eq!(safe_filename("..\\..\\evil.exe"), "evil.exe");
        assert_eq!(safe_filename("C:/a/b/PVLOOK-Portable-2.3.0.exe"), "PVLOOK-Portable-2.3.0.exe");
        assert_eq!(safe_filename("a<b>c?.exe"), "abc.exe");
        assert_eq!(safe_filename(""), "PVLOOK-Update.exe");
    }
}
