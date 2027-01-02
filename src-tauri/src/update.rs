use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
const REPO: &str = "Mazzzor/PV-LOOK"; pub(crate) const UA: &str = concat!("PVLOOK/", env!("CARGO_PKG_VERSION"));
fn lk<T>(m: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }
pub(crate) fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
}
pub(crate) fn curl_exe() -> PathBuf {
    if let Ok(root) = std::env::var("SystemRoot") {
        let p = PathBuf::from(root).join("System32").join("curl.exe");
        if p.exists() { return p; }
    }
    PathBuf::from("curl.exe")
}
fn update_dir() -> PathBuf { crate::video::base_cache_dir().join("update") }
/* 启动时清理更新缓存目录中的残留临时文件（*.part / probe-*.json / apply-update-*.ps1|.log / *.tmp）；
 * 仍在运行中的下载任务所对应的文件不动；失败忽略。 */
pub fn cleanup_stale() -> usize { cleanup_stale_in(&update_dir()) }
fn is_update_temp_name(low: &str) -> bool {
    low.ends_with(".part") || low.ends_with(".tmp") || low.starts_with("probe-")
        || (low.starts_with("apply-update-") && (low.ends_with(".ps1") || low.ends_with(".log")))
}
pub fn cleanup_stale_in(dir: &Path) -> usize {
    let Ok(rd) = std::fs::read_dir(dir) else { return 0; };
    let active: Vec<PathBuf> = {
        let map = lk(dl_jobs());
        let mut v = Vec::new();
        for job in map.values() {
            let running = { lk(&job.state).state == "running" };
            if running { v.push(job.part.clone()); v.push(job.final_path.clone()); }
        }
        v
    };
    let norm = |p: &Path| p.to_string_lossy().replace('/', "\\").to_lowercase();
    let active_norm: Vec<String> = active.iter().map(|p| norm(p)).collect();
    let mut removed = 0usize;
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        let low = name.to_ascii_lowercase();
        if !is_update_temp_name(&low) { continue; }
        let path = e.path();
        if !path.is_file() { continue; }
        if active_norm.iter().any(|a| *a == norm(&path)) { continue; }
        if std::fs::remove_file(&path).is_ok() { removed += 1; }
    }
    removed
}
fn temp_counter() -> u32 {
    static C: AtomicU32 = AtomicU32::new(1);
    C.fetch_add(1, Ordering::SeqCst)
}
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
    let mut msg = data.to_vec(); let bit_len = (data.len() as u64).wrapping_mul(8); msg.push(0x80);
    while msg.len() % 64 != 56 { msg.push(0); }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 { w[i] = u32::from_be_bytes([chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3]]); }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10); w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) = (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25); let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22); let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj); hh = g; g = f; f = e; e = d.wrapping_add(t1); d = c; c = b; b = a; a = t1.wrapping_add(t2);
        }
        let add = [a, b, c, d, e, f, g, hh];
        for (j, v) in add.iter().enumerate() { h[j] = h[j].wrapping_add(*v); }
    }
    h.iter().map(|x| format!("{:08x}", x)).collect::<Vec<_>>().join("")
}
pub fn sha256_file(path: &Path) -> std::io::Result<String> {
    let mut f = std::fs::File::open(path)?; let mut buf = Vec::new(); f.read_to_end(&mut buf)?;
    Ok(sha256_hex(&buf))
}
#[derive(Debug, PartialEq, Eq)] pub enum VerCmp { Newer, Same, Older }
pub fn parse_semver(s: &str) -> (u64, u64, u64) {
    let t = s.trim().trim_start_matches(['v', 'V']); let mut it = t.split(['-', '+']).next().unwrap_or("").split('.');
    let mut next = || it.next().and_then(|x| x.parse::<u64>().ok()).unwrap_or(0);
    (next(), next(), next())
}
pub fn compare_versions(current: &str, latest: &str) -> VerCmp {
    let (c, l) = (parse_semver(current), parse_semver(latest));
    if l > c { VerCmp::Newer } else if l < c { VerCmp::Older } else { VerCmp::Same }
}
fn norm_proxy(p: &str) -> String {
    let t = p.trim();
    if t.contains("://") || !t.contains(':') { t.to_string() } else { format!("http://{}", t) }
}
fn system_proxy() -> Option<String> {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("reg"); cmd.args(["query", r"HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings"]);
        cmd.stdin(Stdio::null()); no_window(&mut cmd);
        let out = cmd.output().ok()?; let text = String::from_utf8_lossy(&out.stdout).to_string();
        let (mut enabled, mut server) = (false, String::new());
        for line in text.lines() {
            let l = line.trim();
            if l.contains("ProxyEnable") && l.contains("0x1") { enabled = true; }
            if l.contains("ProxyServer") {
                if let Some(rest) = l.split("REG_SZ").nth(1) { server = rest.trim().to_string(); }
            }
        }
        if !enabled || server.is_empty() { return None; }
        let mut picked = String::new();
        for part in server.split(';') {
            if let Some((k, v)) = part.split_once('=') {
                if k.trim().eq_ignore_ascii_case("https") { picked = v.trim().to_string(); }
                else if picked.is_empty() && k.trim().eq_ignore_ascii_case("http") { picked = v.trim().to_string(); }
            } else if picked.is_empty() { picked = part.trim().to_string(); }
        }
        if picked.is_empty() { None } else { Some(norm_proxy(&picked)) }
    }
    #[cfg(not(windows))]
    { None }
}
fn local_proxies() -> Vec<String> {
    ["socks5h://127.0.0.1:10808", "http://127.0.0.1:10808", "socks5h://127.0.0.1:7890", "http://127.0.0.1:7890",
     "socks5h://127.0.0.1:1080", "socks5h://127.0.0.1:7897", "http://127.0.0.1:10809", "http://127.0.0.1:1087"]
        .iter().map(|s| s.to_string()).collect()
}
static LAST_GOOD: OnceLock<Mutex<Option<String>>> = OnceLock::new();
fn last_good() -> &'static Mutex<Option<String>> { LAST_GOOD.get_or_init(|| Mutex::new(None)) }
pub(crate) fn route_key(proxy: &Option<String>) -> String {
    match proxy { Some(p) => p.clone(), None => "direct".to_string() }
}
pub fn proxy_candidates(pref: &str) -> Vec<Option<String>> {
    let p = pref.trim(); let mut list: Vec<Option<String>> = Vec::new();
    let mut push = |x: Option<String>, list: &mut Vec<Option<String>>| {
        if !list.iter().any(|e| route_key(e) == route_key(&x)) { list.push(x); }
    };
    if p.eq_ignore_ascii_case("direct") { push(None, &mut list); return list; }
    if !p.is_empty() && !p.eq_ignore_ascii_case("auto") { push(Some(norm_proxy(p)), &mut list); return list; }
    if let Some(k) = lk(last_good()).as_ref() {
        if k == "direct" { push(None, &mut list); } else { push(Some(k.clone()), &mut list); }
    }
    for name in ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy", "HTTP_PROXY", "http_proxy"] {
        if let Ok(v) = std::env::var(name) {
            let t = v.trim();
            if !t.is_empty() { push(Some(norm_proxy(t)), &mut list); }
        }
    }
    if let Some(sp) = system_proxy() { push(Some(sp), &mut list); }
    push(None, &mut list);
    for lp in local_proxies() { push(Some(lp), &mut list); }
    list
}
pub(crate) fn mark_good(proxy: &Option<String>) {
    if let Ok(mut g) = last_good().lock() { *g = Some(route_key(proxy)); }
}
struct CurlOut { code: u32, stderr: String }
pub(crate) fn apply_proxy(cmd: &mut Command, proxy: &Option<String>) {
    match proxy {
        Some(p) => { cmd.args(["--proxy", p]); }
        None => { cmd.args(["--noproxy", "*"]); }
    }
}
fn curl_run(url: &str, out: &Path, proxy: &Option<String>, connect_timeout: u32, max_time: u32) -> Result<CurlOut, String> {
    if let Some(dir) = out.parent() { let _ = std::fs::create_dir_all(dir); }
    let mut cmd = Command::new(curl_exe()); cmd.args(["-sS", "-L", "--ssl-no-revoke", "--connect-timeout", &connect_timeout.to_string(), "--max-time", &max_time.to_string()]);
    cmd.args(["-H", &format!("User-Agent: {}", UA)]); cmd.args(["-H", "Accept: application/vnd.github+json"]);
    apply_proxy(&mut cmd, proxy); cmd.args(["-o"]).arg(out);
    cmd.args(["-w", "%{http_code}"]); cmd.arg(url);
    cmd.stdin(Stdio::null()); cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped()); no_window(&mut cmd);
    let output = cmd.output().map_err(|e| format!("无法启动 curl：{}", e))?; let code = String::from_utf8_lossy(&output.stdout).trim().parse::<u32>().unwrap_or(0);
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    if !output.status.success() && code == 0 { return Err(if stderr.is_empty() { format!("curl 退出码 {:?}", output.status.code()) } else { stderr }); }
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
fn tmp_probe_path() -> PathBuf { update_dir().join(format!("probe-{}-{}.json", std::process::id(), temp_counter())) }
pub(crate) fn fetch_json(url: &str, proxy: &Option<String>, tmp: &Path) -> Result<Value, String> {
    let _ = std::fs::remove_file(tmp); let r = curl_run(url, tmp, proxy, 5, 12)?;
    if r.code < 200 || r.code >= 300 { let _ = std::fs::remove_file(tmp); return Err(format!("HTTP {}", r.code)); }
    let text = std::fs::read_to_string(tmp).map_err(|e| format!("读取响应失败：{}", e))?; let _ = std::fs::remove_file(tmp);
    serde_json::from_str::<Value>(&text).map_err(|e| format!("解析响应失败：{}", e))
}
pub fn pick_release(v: &Value) -> Option<Value> {
    if let Some(arr) = v.as_array() {
        for r in arr {
            let draft = r.get("draft").and_then(|x| x.as_bool()).unwrap_or(false); let pre = r.get("prerelease").and_then(|x| x.as_bool()).unwrap_or(false);
            if !draft && !pre { return Some(r.clone()); }
        }
        return None;
    }
    if !v.is_object() { return None; }
    let draft = v.get("draft").and_then(|x| x.as_bool()).unwrap_or(false); let pre = v.get("prerelease").and_then(|x| x.as_bool()).unwrap_or(false);
    if draft || pre { None } else { Some(v.clone()) }
}
pub fn pick_asset(release: &Value) -> Option<Value> {
    let assets = release.get("assets").and_then(|a| a.as_array())?;
    let find = |pred: &dyn Fn(&str) -> bool| assets.iter().find(|a| pred(a.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase().as_str()));
    let best = find(&|low| low.starts_with("pvlook-portable-") && low.ends_with(".exe"))
        .or_else(|| find(&|low| low.ends_with(".exe")));
    best.cloned()
}
/* 0.x 新版本方案：release 对应的应用版本 = 附件 PVLOOK-Portable-<ver>.exe 里的 <ver>（不区分大小写），无匹配回退 tag */
pub fn release_app_version(r: &Value) -> Option<String> {
    if let Some(assets) = r.get("assets").and_then(|a| a.as_array()) {
        for a in assets {
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("").to_ascii_lowercase();
            if let Some(ver) = name.strip_prefix("pvlook-portable-").and_then(|s| s.strip_suffix(".exe")) {
                if ver.as_bytes().first().map(|c| c.is_ascii_digit()).unwrap_or(false) { return Some(ver.to_string()); }
            }
        }
    }
    let t = r.get("tag_name").and_then(|v| v.as_str()).unwrap_or("").trim().trim_start_matches(['v', 'V']);
    /* 非数字 tag（如运行时资源 Release 的 tag "runtime"）不是应用版本候选，返回 None 避免被当成版本 */
    if t.is_empty() || !t.as_bytes().first().map(|c| c.is_ascii_digit()).unwrap_or(false) { None } else { Some(t.to_string()) }
}
/* 新方案只认候选 major == 0 的正式版（忽略旧 2.x/3.x release），取候选最高者 */
pub fn pick_v0_release(v: &Value) -> Option<(Value, String)> {
    let mut best: Option<(Value, String, (u64, u64, u64))> = None;
    for r in v.as_array()? {
        let draft = r.get("draft").and_then(|x| x.as_bool()).unwrap_or(false); let pre = r.get("prerelease").and_then(|x| x.as_bool()).unwrap_or(false);
        if draft || pre { continue; }
        let Some(ver) = release_app_version(r) else { continue; };
        let pv = parse_semver(&ver);
        if pv.0 != 0 { continue; }
        if best.as_ref().map(|b| pv > b.2).unwrap_or(true) { best = Some((r.clone(), ver, pv)); }
    }
    best.map(|(r, ver, _)| (r, ver))
}
pub fn check_update(proxy_pref: &str) -> Value {
    let (current, base, cands) = (current_version(), api_base(), proxy_candidates(proxy_pref));
    let mut tried: Vec<String> = Vec::new(); let tmp = tmp_probe_path();
    let new_scheme = parse_semver(&current).0 == 0;
    let tag_ver = |r: &Value| r.get("tag_name").and_then(|v| v.as_str()).unwrap_or("").trim_start_matches(['v', 'V']).to_string();
    for cand in &cands {
        let key = route_key(cand);
        let mut rel: Option<Value> = None; let mut latest = String::new(); let mut err: Option<String> = None;
        if new_scheme {
            /* 0.x 客户端：遍历 release 列表，按附件/ tag 解析应用版本，只认 major==0 的最高候选；无候选回退按最新正式 release 的 tag 比较 */
            match fetch_json(&format!("{}/repos/{}/releases?per_page=15", base, REPO), cand, &tmp) {
                Ok(v) => match pick_v0_release(&v) {
                    Some((r, ver)) => { latest = ver; rel = Some(r); }
                    None => match pick_release(&v) {
                        Some(r) => { latest = tag_ver(&r); rel = Some(r); }
                        None => err = Some("无可用正式版".into()),
                    },
                },
                Err(e) => err = Some(e),
            }
        } else {
            let latest_url = format!("{}/repos/{}/releases/latest", base, REPO);
            match fetch_json(&latest_url, cand, &tmp) {
                Ok(v) => {
                    rel = pick_release(&v);
                    if rel.is_none() { err = Some("最新发布为预发布/草稿".into()); }
                }
                Err(e) => err = Some(e),
            }
            if rel.is_none() {
                let list_url = format!("{}/repos/{}/releases?per_page=15", base, REPO);
                if let Ok(v) = fetch_json(&list_url, cand, &tmp) {
                    if let Some(r) = pick_release(&v) { rel = Some(r); err = None; }
                }
            }
            if let Some(r) = &rel { latest = tag_ver(r); }
        }
        let Some(r) = rel else {
            tried.push(format!("{}: {}", key, err.unwrap_or_else(|| "失败".into()))); continue;
        };
        mark_good(cand); let tag_raw = r.get("tag_name").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let status = match compare_versions(&current, &latest) {
            VerCmp::Newer => "update", VerCmp::Same => "latest", VerCmp::Older => "ahead",
        };
        let release = json!({
            "tag": tag_raw, "version": latest,
            "name": r.get("name").and_then(|v| v.as_str()).unwrap_or(""),
            "body": r.get("body").and_then(|v| v.as_str()).unwrap_or(""),
            "publishedAt": r.get("published_at").and_then(|v| v.as_str()).unwrap_or(""),
            "htmlUrl": r.get("html_url").and_then(|v| v.as_str()).unwrap_or(""),
            "prerelease": false, "draft": false,
        });
        let asset = pick_asset(&r).map(|a| json!({
            "name": a.get("name").and_then(|v| v.as_str()).unwrap_or(""),
            "size": a.get("size").and_then(|v| v.as_u64()).unwrap_or(0),
            "digest": a.get("digest").and_then(|v| v.as_str()),
            "url": a.get("browser_download_url").and_then(|v| v.as_str()).unwrap_or(""),
        }));
        return json!({
            "ok": true, "status": status, "current": current, "latest": latest,
            "release": release, "asset": asset, "route": key, "tried": tried.len() + 1,
        });
    }
    json!({
        "ok": false,
        "error": format!("无法连接 GitHub 检查更新（已尝试 {} 条网络路由）。可在「帮助 → 更新代理设置」中配置代理（如 socks5h://127.0.0.1:10808），或前往 Release 页面手动查看。", tried.len()),
        "tried": tried, "current": current,
    })
}
struct DlState {
    state: String, // running | done | error | cancelled
    bytes: u64, total: u64, error: Option<String>, file: Option<String>, sha256: Option<String>, route: String,
}
struct DlJob {
    id: u32, part: PathBuf, final_path: PathBuf, state: Mutex<DlState>, child: Mutex<Option<Child>>, cancelled: AtomicBool,
}
static DL_JOBS: OnceLock<Mutex<HashMap<u32, Arc<DlJob>>>> = OnceLock::new(); static DL_NEXT: AtomicU32 = AtomicU32::new(1);
fn dl_jobs() -> &'static Mutex<HashMap<u32, Arc<DlJob>>> { DL_JOBS.get_or_init(|| Mutex::new(HashMap::new())) }
fn safe_filename(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base.chars().filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0')).collect();
    if cleaned.is_empty() { "PVLOOK-Update.exe".to_string() } else { cleaned }
}
fn job_fail(job: &DlJob, msg: String, remove_part: bool) {
    if remove_part { let _ = std::fs::remove_file(&job.part); }
    let mut st = lk(&job.state); st.state = "error".into();
    st.error = Some(msg);
}
pub fn start_download(url: &str, digest: &str, expected_size: u64, filename: &str, proxy_pref: &str) -> Value {
    if !(url.starts_with("https://") || url.starts_with("http://")) { return json!({ "ok": false, "error": "下载地址无效" }); }
    let dir = update_dir();
    if let Err(e) = std::fs::create_dir_all(&dir) { return json!({ "ok": false, "error": format!("无法创建更新临时目录：{}", e) }); }
    let fname = safe_filename(filename); let final_path = dir.join(&fname);
    let part = dir.join(format!("{}.part", fname)); let _ = std::fs::remove_file(&part);
    let _ = std::fs::remove_file(&final_path); let expected_sha = digest.trim().trim_start_matches("sha256:").trim().to_lowercase();
    let id = DL_NEXT.fetch_add(1, Ordering::SeqCst);
    let job = Arc::new(DlJob {
        id, part: part.clone(), final_path: final_path.clone(),
        state: Mutex::new(DlState { state: "running".into(), bytes: 0, total: expected_size, error: None, file: None, sha256: None, route: String::new() }),
        child: Mutex::new(None), cancelled: AtomicBool::new(false),
    });
    lk(dl_jobs()).insert(id, job.clone()); let job2 = job.clone(); let final_path_for_json = final_path.clone();
    let url = url.to_string(); let cands = proxy_candidates(proxy_pref);
    std::thread::spawn(move || {
        let mut last_err = String::new(); let mut ok = false;
        for cand in &cands {
            if job2.cancelled.load(Ordering::SeqCst) { break; }
            let key = route_key(cand); let _ = std::fs::remove_file(&part); let mut cmd = Command::new(curl_exe());
            cmd.args(["-sS", "-L", "--ssl-no-revoke", "--connect-timeout", "10", "--max-time", "900", "--retry", "1", "--retry-delay", "1"]);
            cmd.args(["-H", &format!("User-Agent: {}", UA)]); apply_proxy(&mut cmd, cand);
            cmd.arg("-o").arg(&part); cmd.arg(&url);
            cmd.stdin(Stdio::null()); cmd.stdout(Stdio::null());
            cmd.stderr(Stdio::piped()); no_window(&mut cmd);
            let child = match cmd.spawn() {
                Ok(c) => c,
                Err(e) => { last_err = format!("无法启动 curl：{}", e); continue; }
            };
            *lk(&job2.child) = Some(child); let mut wait_ok: Option<bool> = None; let mut err_line = String::new();
            loop {
                if job2.cancelled.load(Ordering::SeqCst) {
                    if let Some(c) = lk(&job2.child).as_mut() { let _ = c.kill(); }
                    break;
                }
                let sz = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
                {
                    let mut st = lk(&job2.state);
                    if st.total == 0 && sz > 0 { st.total = sz; }
                    if sz > st.bytes { st.bytes = sz; }
                }
                let mut guard = lk(&job2.child);
                if let Some(c) = guard.as_mut() {
                    match c.try_wait() {
                        Ok(Some(st)) => {
                            if !st.success() {
                                if let Some(se) = c.stderr.take() {
                                    use std::io::BufRead;
                                    let mut s = String::new(); let _ = std::io::BufReader::new(se).read_line(&mut s);
                                    err_line = s.trim().to_string();
                                }
                            }
                            wait_ok = Some(st.success()); guard.take();
                            break;
                        }
                        Ok(None) => {}
                        Err(_) => { wait_ok = Some(false); guard.take(); break; }
                    }
                } else {
                    wait_ok = Some(false); break;
                }
                drop(guard); std::thread::sleep(std::time::Duration::from_millis(70));
            }
            let status_ok = wait_ok.unwrap_or(false);
            if job2.cancelled.load(Ordering::SeqCst) { break; }
            let sz = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0); let size_ok = expected_size == 0 || sz == expected_size;
            if status_ok && sz > 0 && size_ok {
                mark_good(cand); let mut st = lk(&job2.state);
                st.bytes = sz; st.total = if expected_size > 0 { expected_size } else { sz };
                st.route = key; ok = true;
                break;
            }
            if status_ok && !size_ok {
                last_err = format!("下载大小不符（期望 {}，实际 {}）", expected_size, sz);
            } else if !status_ok { last_err = if err_line.is_empty() { "下载失败（网络或代理不可用）".into() } else { err_line }; }
        }
        if job2.cancelled.load(Ordering::SeqCst) {
            let _ = std::fs::remove_file(&part); let mut st = lk(&job2.state); st.state = "cancelled".into();
            st.error = None; return;
        }
        if !ok { job_fail(&job2, if last_err.is_empty() { "下载失败（网络不可用）".into() } else { format!("下载失败：{}", last_err) }, true); return; }
        let computed = match sha256_file(&part) {
            Ok(h) => h,
            Err(e) => { job_fail(&job2, format!("读取下载文件失败：{}", e), true); return; }
        };
        if !expected_sha.is_empty() && computed != expected_sha {
            job_fail(&job2, format!("校验失败：下载文件的 SHA256 与 Release 不一致（期望 {}…，实际 {}…），已放弃替换", &expected_sha[..expected_sha.len().min(12)], &computed[..12]), true); return;
        }
        if expected_size > 0 {
            let sz = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
            if sz != expected_size { job_fail(&job2, format!("校验失败：文件大小不符（期望 {} 字节，实际 {} 字节）", expected_size, sz), true); return; }
        }
        let _ = std::fs::remove_file(&final_path);
        match std::fs::rename(&part, &final_path) {
            Ok(()) => {
                let mut st = lk(&job2.state); st.state = "done".into();
                st.bytes = std::fs::metadata(&final_path).map(|m| m.len()).unwrap_or(st.bytes); st.sha256 = Some(computed);
                st.file = Some(final_path.to_string_lossy().to_string()); st.error = None;
            }
            Err(e) => job_fail(&job2, format!("保存更新文件失败：{}", e), true),
        }
    });
    json!({ "ok": true, "jobId": id, "total": expected_size, "file": final_path_for_json.to_string_lossy() })
}
pub fn download_status(id: u32) -> Value {
    let map = lk(dl_jobs());
    match map.get(&id) {
        Some(job) => {
            let st = lk(&job.state); let progress = if st.total > 0 { (st.bytes as f64 / st.total as f64).clamp(0.0, 1.0) } else { 0.0 };
            json!({
                "ok": true, "jobId": id, "state": st.state, "bytes": st.bytes, "total": st.total,
                "progress": (progress * 1000.0).round() / 1000.0, "error": st.error, "file": st.file,
                "sha256": st.sha256, "route": st.route,
            })
        }
        None => json!({ "ok": false, "state": "missing", "error": "下载任务不存在" }),
    }
}
pub fn cancel_download(id: u32) {
    let map = lk(dl_jobs());
    if let Some(job) = map.get(&id) {
        job.cancelled.store(true, Ordering::SeqCst);
        if let Some(c) = lk(&job.child).as_mut() { let _ = c.kill(); }
    }
}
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
fn hidden_cmd(cmd: &mut Command) {
    cmd.stdin(Stdio::null()); cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000 | 0x0000_0008 | 0x0100_0000);
    }
}
pub fn apply_update(new_file: &str, target_override: Option<String>) -> Value {
    let test_mode = std::env::var("POT_UPDATE_TEST_CONFIG").map(|v| !v.is_empty()).unwrap_or(false);
    let new_path = PathBuf::from(new_file); let nsz = std::fs::metadata(&new_path).map(|m| m.len()).unwrap_or(0);
    if !new_path.is_file() || nsz < 1024 { return json!({ "ok": false, "code": "EBADFILE", "error": "更新文件不存在或不完整，请重新下载" }); }
    let target = match target_override {
        Some(t) if test_mode && !t.trim().is_empty() => PathBuf::from(t),
        Some(_) => return json!({ "ok": false, "code": "EFORBIDDEN", "error": "仅测试模式允许替换任意目标路径" }),
        None => match std::env::current_exe() {
            Ok(p) => p,
            Err(e) => return json!({ "ok": false, "code": "ENOEXE", "error": format!("无法定位当前程序路径：{}", e) }),
        },
    };
    let dir = target.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| PathBuf::from(".")); let probe = dir.join(format!(".pvlook-write-test-{}.tmp", std::process::id()));
    let writable = std::fs::write(&probe, b"x").is_ok() && std::fs::remove_file(&probe).is_ok();
    if !writable {
        return json!({
            "ok": false, "code": "EACCES", "error": "无法写入程序所在目录（可能位于只读位置或需要管理员权限）。请使用「打开所在文件夹」手动替换，或前往 Release 页面下载新版后手动覆盖。",
            "dir": dir.to_string_lossy(), "target": target.to_string_lossy(),
            "releaseUrl": format!("https://github.com/{}/releases/latest", REPO),
        });
    }
    let file_name = target.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "PVLOOK.exe".to_string());
    let bak = dir.join(format!("{}.old", file_name)); let _ = std::fs::remove_file(&bak);
    if std::fs::rename(&target, &bak).is_ok() {
        match std::fs::copy(&new_path, &target) {
            Ok(copied) if copied == nsz => {
                let _ = std::fs::remove_file(&bak); let mut started = false;
                if !test_mode {
                    let mut cmd = Command::new(&target); cmd.current_dir(&dir);
                    hidden_cmd(&mut cmd); started = cmd.spawn().is_ok();
                }
                let _ = std::fs::remove_file(&new_path);
                return json!({ "ok": true, "mode": "sync", "target": target.to_string_lossy(), "bytes": nsz, "started": started, "noStart": test_mode });
            }
            Ok(copied) => {
                /* 复制不完整：回滚，保留旧版可用 */
                let _ = std::fs::remove_file(&target); let _ = std::fs::rename(&bak, &target);
                return json!({ "ok": false, "code": "ECOPY", "error": format!("替换失败：写入不完整（{} / {} 字节），已恢复原程序", copied, nsz) });
            }
            Err(e) => {
                let _ = std::fs::rename(&bak, &target); return json!({ "ok": false, "code": "ECOPY", "error": format!("替换失败：{}（已恢复原程序）", e) });
            }
        }
    }
    /* 回退：独立脚本等待本进程退出后替换 */
    let out_dir = update_dir(); let _ = std::fs::create_dir_all(&out_dir);
    let script_path = out_dir.join(format!("apply-update-{}.ps1", std::process::id()));
    if let Err(e) = std::fs::write(&script_path, ps_script()) { return json!({ "ok": false, "code": "ESCRIPT", "error": format!("无法写入替换脚本：{}", e) }); }
    let log_path = out_dir.join(format!("apply-update-{}.log", std::process::id()));
    let _ = std::fs::remove_file(&log_path); let mut cmd = Command::new("powershell.exe");
    cmd.args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File"]); cmd.arg(&script_path);
    cmd.args(["-ProcId", &std::process::id().to_string()]); cmd.arg("-NewFile").arg(&new_path);
    cmd.arg("-Target").arg(&target); cmd.arg("-LogPath").arg(&log_path);
    if test_mode { cmd.arg("-NoStart"); }
    hidden_cmd(&mut cmd);
    match cmd.spawn() {
        Ok(_) => json!({
            "ok": true, "mode": "script", "target": target.to_string_lossy(),
            "script": script_path.to_string_lossy(), "log": log_path.to_string_lossy(), "noStart": test_mode,
        }),
        Err(e) => json!({ "ok": false, "code": "ESPAWN", "error": format!("无法启动替换脚本：{}", e) }),
    }
}
pub fn open_external(url: &str) -> bool {
    let u = url.trim();
    if !(u.starts_with("https://") || u.starts_with("http://") || u.starts_with("mailto:")) { return false; }
    /* 自动化/测试模式：不启动 cmd start / 浏览器 */
    if crate::automation_mode() { return true; }
    let mut cmd = Command::new("cmd.exe"); cmd.args(["/C", "start", "", u]);
    hidden_cmd(&mut cmd);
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
        assert!(pick_release(&json!({ "tag_name": "v9.9.9", "prerelease": true, "draft": false })).is_none());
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
    #[test]
    fn cleanup_stale_removes_update_temp_files_only() {
        let dir = std::env::temp_dir().join(format!("pvlook-upd-cleanup-{}-{}", std::process::id(), temp_counter()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let temps = ["PVLOOK-Portable-0.0.9.exe.part", "probe-123-1.json", "apply-update-42.ps1", "apply-update-42.log", "x.tmp"];
        for f in temps { std::fs::write(dir.join(f), b"t").unwrap(); }
        let keeps = ["PVLOOK-Portable-0.0.9.exe", "keep.json", "notes.part.bak", "other.txt"];
        for f in keeps { std::fs::write(dir.join(f), b"k").unwrap(); }
        std::fs::create_dir_all(dir.join("sub.part")).unwrap();
        assert_eq!(cleanup_stale_in(&dir), temps.len());
        for f in temps { assert!(!dir.join(f).exists(), "残留临时文件未清理：{}", f); }
        for f in keeps { assert!(dir.join(f).exists(), "非临时文件被误删：{}", f); }
        assert!(dir.join("sub.part").is_dir(), "目录不应被当作临时文件删除");
        assert_eq!(cleanup_stale_in(&dir.join("missing")), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
