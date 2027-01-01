use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
const FFMPEG_VER: &str = "9.0.2";
static EMBEDDED_ZST: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/ffmpeg.zst"));
fn embedded_ok() -> bool {
    option_env!("POT_FFMPEG_EMBEDDED").unwrap_or("0") == "1" && !EMBEDDED_ZST.is_empty()
}
fn expected_size() -> u64 {
    option_env!("POT_FFMPEG_SIZE").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0)
}
fn ffmpeg_hash() -> &'static str {
    option_env!("POT_FFMPEG_HASH").unwrap_or("00000000")
}
pub fn base_cache_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir());
    base.join("PVLOOK")
}
pub fn media_cache_dir() -> PathBuf {
    if let Ok(p) = std::env::var("POT_MEDIA_CACHE_DIR") {
        let t = p.trim();
        if !t.is_empty() {
            return PathBuf::from(t);
        }
    }
    base_cache_dir().join("media-cache")
}
fn cache_limit_mb_from_value(value: Option<&str>) -> u64 {
    match value.and_then(|s| s.trim().parse::<u64>().ok()) {
        Some(n) if n > 0 => n,
        _ => 2048,
    }
}
pub fn media_cache_limit_bytes() -> u64 {
    let env = std::env::var("POT_MEDIA_CACHE_MB").ok();
    cache_limit_mb_from_value(env.as_deref()) * 1024 * 1024
}
fn env_timeout_ms(name: &str, default_ms: u64, min_ms: u64, max_ms: u64) -> u64 {
    match std::env::var(name).ok().and_then(|v| v.trim().parse::<u64>().ok()) {
        Some(n) => n.clamp(min_ms, max_ms),
        None => default_ms,
    }
}
fn probe_timeout() -> std::time::Duration {
    std::time::Duration::from_millis(env_timeout_ms("POT_PROBE_TIMEOUT_MS", 15_000, 1_000, 120_000))
}
fn extract_timeout() -> std::time::Duration {
    let d = std::env::var("POT_PROBE_TIMEOUT_MS").ok().and_then(|v| v.trim().parse::<u64>().ok()).map(|n| n.clamp(1_000, 120_000) * 2).unwrap_or(30_000);
    std::time::Duration::from_millis(d.clamp(1_000, 120_000))
}
fn job_total_timeout(duration_ms: u64) -> std::time::Duration {
    if let Some(n) = std::env::var("POT_JOB_TIMEOUT_MS").ok().and_then(|v| v.trim().parse::<u64>().ok()) {
        if n >= 1_000 {
            return std::time::Duration::from_millis(n.min(86_400_000));
        }
    }
    let scaled = duration_ms.saturating_mul(30);
    std::time::Duration::from_millis(scaled.max(15 * 60 * 1000))
}
fn run_capture_timeout(mut cmd: Command, timeout: std::time::Duration, timeout_msg: &str, spawn_label: &str) -> Result<std::process::Output, String> {
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("无法启动{}：{}", spawn_label, e))?;
    let mut out_pipe = child.stdout.take();
    let mut err_pipe = child.stderr.take();
    let out_thread = std::thread::spawn(move || {
        let mut v: Vec<u8> = Vec::new();
        if let Some(ref mut r) = out_pipe {
            let _ = r.read_to_end(&mut v);
        }
        v
    });
    let err_thread = std::thread::spawn(move || {
        let mut v: Vec<u8> = Vec::new();
        if let Some(ref mut r) = err_pipe {
            let _ = r.read_to_end(&mut v);
        }
        v
    });
    let start = std::time::Instant::now();
    let mut killed = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    killed = true;
                    break std::process::ExitStatus::default();
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                killed = true;
                break std::process::ExitStatus::default();
            }
        }
    };
    let stdout = out_thread.join().unwrap_or_default();
    let stderr = err_thread.join().unwrap_or_default();
    if killed {
        return Err(timeout_msg.to_string());
    }
    Ok(std::process::Output { status, stdout, stderr })
}
fn sidecar_path(out_path: &Path) -> PathBuf {
    out_path.with_extension("done")
}
static SIDECAR_TMP_SEQ: AtomicU64 = AtomicU64::new(1);
fn sidecar_tmp_path(out_path: &Path) -> PathBuf {
    let seq = SIDECAR_TMP_SEQ.fetch_add(1, Ordering::SeqCst);
    out_path.with_extension(format!("done.{}.{}.tmp", std::process::id(), seq))
}
fn write_cache_sidecar(out_path: &Path, mode: &str) -> std::io::Result<()> {
    let md = std::fs::metadata(out_path)?;
    let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    let txt = format!("mode={}\nsize={}\ntime={}\n", mode, md.len(), ts);
    let sc = sidecar_path(out_path);
    let tmp = sidecar_tmp_path(out_path);
    if let Err(e) = std::fs::write(&tmp, txt.as_bytes()) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    let r = match std::fs::rename(&tmp, &sc) {
        Ok(()) => Ok(()),
        Err(_) => {
            let _ = std::fs::remove_file(&sc);
            std::fs::rename(&tmp, &sc)
        }
    };
    if r.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    r
}
pub fn cache_is_complete(out_path: &Path, expect_mode: Option<&str>) -> bool {
    let sc = sidecar_path(out_path);
    let txt = match std::fs::read_to_string(&sc) {
        Ok(t) => t,
        Err(_) => return false,
    };
    let mut size: Option<u64> = None;
    let mut mode: Option<String> = None;
    for line in txt.lines() {
        if let Some((k, v)) = line.split_once('=') {
            let k = k.trim();
            if k == "size" {
                size = v.trim().parse::<u64>().ok();
            } else if k == "mode" {
                mode = Some(v.trim().to_string());
            }
        }
    }
    let actual = match std::fs::metadata(out_path) {
        Ok(m) if m.is_file() => m.len(),
        _ => return false,
    };
    if actual == 0 || size != Some(actual) {
        return false;
    }
    if let Some(want) = expect_mode {
        if mode.as_deref() != Some(want) {
            return false;
        }
    }
    true
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CacheHit {
    Missing,
    Valid,
    Incomplete,
}
pub fn cache_hit_state(out_path: &Path, mode: &str) -> CacheHit {
    let has_file = out_path.exists();
    let has_sidecar = sidecar_path(out_path).exists();
    if !has_file && !has_sidecar {
        return CacheHit::Missing;
    }
    if cache_is_complete(out_path, Some(mode)) {
        CacheHit::Valid
    } else {
        CacheHit::Incomplete
    }
}
pub fn cleanup_orphan_cache_dir(dir: &Path, keep: &HashSet<String>) -> usize {
    let mut removed = 0usize;
    let rd = match std::fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return 0,
    };
    let mut media_stems: HashSet<String> = HashSet::new();
    for ent in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = ent.file_name().to_string_lossy().to_string();
        if !name.ends_with(".done") && !name.contains(".part") && !name.starts_with("seek-") && ent.file_type().map(|t| t.is_file()).unwrap_or(false) {
            if let Some(stem) = ent.path().file_stem() {
                media_stems.insert(stem.to_string_lossy().to_string());
            }
        }
    }
    for ent in rd.flatten() {
        let ft = match ent.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if !ft.is_file() {
            continue;
        }
        let p = ent.path();
        let name = ent.file_name().to_string_lossy().to_string();
        if name.starts_with("seek-") || name.contains(".part") || name.ends_with(".tmp") {
            continue;
        }
        let key = stream_key(&p.to_string_lossy());
        if keep.contains(&key) || is_streaming_path(&p.to_string_lossy()) {
            continue;
        }
        if name.ends_with(".done") {
            let stem = p.file_stem().map(|x| x.to_string_lossy().to_string()).unwrap_or_default();
            if !media_stems.contains(&stem) {
                if std::fs::remove_file(&p).is_ok() {
                    removed += 1;
                }
            }
            continue;
        }
        if !cache_is_complete(&p, None) {
            if std::fs::remove_file(&p).is_ok() {
                removed += 1;
            }
            let sc = sidecar_path(&p);
            if sc.exists() && std::fs::remove_file(&sc).is_ok() {
                removed += 1;
            }
        }
    }
    removed
}
fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW：不弹控制台窗口
    }
}
pub fn ffmpeg_path() -> Result<PathBuf, String> {
    if let Ok(p) = std::env::var("POT_FFMPEG_PATH") {
        if !p.is_empty() && Path::new(&p).exists() {
            return Ok(PathBuf::from(p));
        }
    }
    if !embedded_ok() {
        return Err("未内置视频解码器（构建时缺少 ffmpeg 资源），无法处理该格式".into());
    }
    let dir = base_cache_dir().join("bin");
    let name = format!("ffmpeg-{}-{}.exe", FFMPEG_VER, ffmpeg_hash());
    let target = dir.join(&name);
    let want = expected_size();
    if let Ok(md) = std::fs::metadata(&target) {
        if md.is_file() && (want == 0 || md.len() == want) {
            return Ok(target);
        }
    }
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建解码器缓存目录：{}", e))?;
    let tmp = dir.join(format!("{}.{}.tmp", name, std::process::id()));
    {
        let file = std::fs::File::create(&tmp).map_err(|e| format!("无法写入解码器缓存：{}", e))?;
        let mut w = std::io::BufWriter::new(file);
        let mut dec = zstd::stream::read::Decoder::new(EMBEDDED_ZST).map_err(|e| format!("解码器解压初始化失败：{}", e))?;
        std::io::copy(&mut dec, &mut w).map_err(|e| format!("解压解码器失败：{}", e))?;
        w.flush().map_err(|e| format!("写入解码器失败：{}", e))?;
    }
    if let Ok(md) = std::fs::metadata(&tmp) {
        if want > 0 && md.len() != want {
            let _ = std::fs::remove_file(&tmp);
            return Err("解码器解压后大小不匹配".into());
        }
    }
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    std::fs::rename(&tmp, &target).map_err(|e| format!("安装解码器失败：{}", e))?;
    Ok(target)
}
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SubStream { pub index: usize, pub stream_index: usize, pub codec: String, pub lang: String, pub title: String }
#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProbeInfo { pub ok: bool, pub format: String, pub duration_ms: u64, pub video_codec: String, pub width: u32, pub height: u32, pub fps: f64, pub audio_codec: String, pub channels: u32, pub sample_rate: u32, pub bitrate_kbps: u32, pub start_seconds: f64, pub media: String, pub subs: Vec<SubStream>, pub mode: String, pub error: Option<String> }

fn dur_ms(h: &str, m: &str, sec: &str) -> u64 {
    let ms = (sec.parse::<f64>().unwrap_or(0.0) * 1000.0) as u64;
    h.parse::<u64>().unwrap_or(0) * 3_600_000 + m.parse::<u64>().unwrap_or(0) * 60_000 + ms
}

pub fn parse_probe_stderr(text: &str) -> ProbeInfo {
    let mut info = ProbeInfo::default();
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with("Input #0,") && !info.ok {
            info.ok = true;
            let rest = line.trim_start_matches("Input #0,").trim();
            info.format = rest.split(',').next().unwrap_or("").trim().trim_matches('\'').to_string();
        } else if let Some(d) = line.strip_prefix("Duration:") {
            let d = d.trim();
            if let Some(t) = d.split(&[',', ' '][..]).next() {
                let p: Vec<&str> = t.split(':').collect();
                if p.len() == 3 { info.duration_ms = dur_ms(p[0], p[1], p[2]); }
            }
            for tok in d.split(|c| c == ',' || c == ' ') {
                if let Some(v) = tok.strip_prefix("start:") { info.start_seconds = v.trim().parse().unwrap_or(0.0); }
                if let Some(v) = tok.strip_prefix("bitrate:") { info.bitrate_kbps = v.trim().parse().unwrap_or(0); }
            }
            if let Some(pos) = d.find("bitrate:") {
                info.bitrate_kbps = d[pos + 8..].split_whitespace().next().unwrap_or("0").parse().unwrap_or(0);
            }
        } else if let Some(rest) = line.strip_prefix("Stream #") {
            let body = rest.split_once(':').map(|x| x.1).unwrap_or(rest).trim();
            let body = body.split_once(':').map(|x| x.1).unwrap_or(body).trim();
            if let Some(v) = body.strip_prefix("Video:") {
                let toks: Vec<&str> = v.split(',').map(|x| x.trim()).collect();
                if info.video_codec.is_empty() { info.video_codec = toks.first().and_then(|x| x.split_whitespace().next()).unwrap_or("").to_lowercase(); }
                if info.width == 0 {
                    for tk in v.split(|c: char| c == ',' || c == ' ') {
                        if let Some((w, h)) = tk.split_once('x') {
                            if let (Ok(ww), Ok(hh)) = (w.parse::<u32>(), h.parse::<u32>()) { if ww >= 16 && hh >= 16 { info.width = ww; info.height = hh; break; } }
                        }
                    }
                }
                for tk in v.split(|c: char| c == ',' || c == ' ') { if let Some(f) = tk.strip_suffix("fps") { if let Ok(x) = f.parse::<f64>() { info.fps = x; } } }
            } else if let Some(a) = body.strip_prefix("Audio:") {
                let toks: Vec<&str> = a.split(',').map(|x| x.trim()).collect();
                if info.audio_codec.is_empty() { info.audio_codec = toks.first().and_then(|x| x.split_whitespace().next()).unwrap_or("").to_lowercase(); }
                for tk in toks.iter() {
                    if let Some(v) = tk.split_whitespace().next() { if tk.contains("Hz") { if let Ok(n) = v.parse::<u32>() { info.sample_rate = n; } } }
                    if tk.contains("stereo") { info.channels = 2; } else if tk.contains("mono") { info.channels = 1; }
                }
            } else if body.starts_with("Subtitle:") {
                let idx = info.subs.len();
                info.subs.push(SubStream { index: idx, stream_index: idx, codec: body.trim_start_matches("Subtitle:").trim().split_whitespace().next().unwrap_or("").to_string(), lang: String::new(), title: String::new() });
            }
        }
    }
    if info.ok && info.video_codec.is_empty() && !info.audio_codec.is_empty() { info.media = "audio".into(); }
    info
}

pub fn decide_mode2(ext: &str, _media: &str, _video_codec: &str, audio_codec: &str) -> &'static str {
    let ext = ext.to_lowercase();
    let ac = audio_codec.to_lowercase();
    let native_ext = matches!(ext.as_str(), "mp3" | "flac" | "wav" | "ogg" | "oga" | "opus" | "m4a" | "weba");
    let codec_ok = ac == "mp3" || ac == "flac" || ac == "vorbis" || ac == "opus" || ac == "aac" || ac.starts_with("pcm_");
    if native_ext && codec_ok { "direct" } else { "audio" }
}
pub fn decide_mode(ext: &str, video_codec: &str, audio_codec: &str) -> &'static str { decide_mode2(ext, "", video_codec, audio_codec) }

fn run_ffmpeg_probe(exe: &Path, path: &str) -> Result<std::process::Output, String> {
    let mut cmd = Command::new(exe);
    cmd.args(["-hide_banner", "-nostdin", "-i"]);
    cmd.arg(path);
    no_window(&mut cmd);
    run_capture_timeout(cmd, probe_timeout(), "媒体探测超时（文件可能损坏或磁盘无响应）", "内置解码器")
}
pub fn probe(path: &str) -> ProbeInfo {
    let exe = match ffmpeg_path() {
        Ok(p) => p,
        Err(e) => {
            let mut info = ProbeInfo::default();
            info.error = Some(e);
            return info;
        }
    };
    let out = match run_ffmpeg_probe(&exe, &crate::fs_ops::long_path(path)) {
        Ok(o) => o,
        Err(e) => {
            let mut info = ProbeInfo::default();
            info.error = Some(e);
            return info;
        }
    };
    let text = String::from_utf8_lossy(&out.stderr);
    let mut info = parse_probe_stderr(&text);
    let ext = crate::natural::ext_of(path);
    info.mode = if info.media == "audio" { "audio".into() } else { decide_mode2(&ext, &info.media, &info.video_codec, &info.audio_codec).to_string() };
    if !info.ok && info.error.is_none() {
        info.error = Some("无法解析该媒体文件（可能已损坏或格式不受支持）".into());
    }
    info
}
#[derive(Default)]
struct JobState { state: String, progress: f64, error: Option<String> }
struct Job { id: u32, mode: String, out_path: PathBuf, state: Mutex<JobState>, child: Mutex<Option<std::process::Child>>, cancelled: AtomicBool, kill_reason: Mutex<Option<String>> }
static JOBS: OnceLock<Mutex<HashMap<u32, Arc<Job>>>> = OnceLock::new();
static NEXT_ID: AtomicU32 = AtomicU32::new(1);
fn jobs() -> &'static Mutex<HashMap<u32, Arc<Job>>> { JOBS.get_or_init(|| Mutex::new(HashMap::new())) }
fn stream_key(p: &str) -> String { p.replace('/', "\\\\").to_lowercase() }
pub fn is_streaming_path(_p: &str) -> bool { false }
static CACHE_ACCESS: OnceLock<Mutex<HashMap<String, std::time::Instant>>> = OnceLock::new();
const CACHE_RECENT_TTL: std::time::Duration = std::time::Duration::from_secs(30 * 60);
fn cache_access_map() -> &'static Mutex<HashMap<String, std::time::Instant>> { CACHE_ACCESS.get_or_init(|| Mutex::new(HashMap::new())) }
pub fn mark_cache_access(path: &str) {
    if let Ok(mut m) = cache_access_map().lock() {
        let now = std::time::Instant::now();
        m.insert(stream_key(path), now);
        if m.len() > 4096 { m.retain(|_, t| now.duration_since(*t) < CACHE_RECENT_TTL); }
    }
}
fn active_cache_keep_set(include_recent: bool) -> HashSet<String> {
    let mut keep: HashSet<String> = HashSet::new();
    for j in jobs().lock().unwrap_or_else(|e| e.into_inner()).values() {
        if j.state.lock().unwrap_or_else(|e| e.into_inner()).state == "running" { keep.insert(stream_key(&j.out_path.to_string_lossy())); }
    }
    if include_recent {
        if let Ok(m) = cache_access_map().lock() {
            let now = std::time::Instant::now();
            for (k, t) in m.iter() { if now.duration_since(*t) < CACHE_RECENT_TTL { keep.insert(k.clone()); } }
        }
    }
    keep
}
fn fnv1a(bytes: &[u8]) -> u64 { let mut h: u64 = 0xcbf29ce484222325; for b in bytes { h ^= *b as u64; h = h.wrapping_mul(0x100000001b3); } h }
fn cache_key(path: &str, mtime_ms: f64, size: u64, mode: &str) -> String { format!("{:016x}", fnv1a(format!("{}|{}|{}|{}", path.to_lowercase(), mtime_ms as u64, size, mode).as_bytes())) }
fn audio_args(input: &str, out_part: &Path) -> Vec<String> {
    let mut a: Vec<String> = vec!["-y","-hide_banner","-nostdin","-loglevel","error","-nostats","-stats_period","0.2","-progress","pipe:1","-i",input]
        .iter().map(|s| s.to_string()).collect();
    a.extend(["-vn","-map","0:a:0","-c:a","libmp3lame","-q:a","1","-map_metadata","0","-id3v2_version","3"].iter().map(|s| s.to_string()));
    a.push(out_part.to_string_lossy().to_string());
    a
}
fn spawn_audio_job(input: String, out_path: PathBuf, duration_ms: u64) -> u32 {
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let mut part_os = out_path.as_os_str().to_os_string();
    part_os.push(format!(".{}.part.mp3", std::process::id()));
    let out_part = PathBuf::from(part_os);
    let job = Arc::new(Job {
        id, mode: "audio".into(), out_path: out_path.clone(),
        state: Mutex::new(JobState { state: "running".into(), progress: 0.0, error: None }),
        child: Mutex::new(None), cancelled: AtomicBool::new(false), kill_reason: Mutex::new(None),
    });
    {
        let mut map = jobs().lock().unwrap_or_else(|e| e.into_inner());
        for k in plan_job_evictions(&map.iter().map(|(k, j)| (*k, j.state.lock().unwrap_or_else(|e| e.into_inner()).state == "running", false)).collect::<Vec<_>>(), 64) { map.remove(&k); }
        map.insert(id, job.clone());
    }
    std::thread::spawn(move || {
        let exe = match ffmpeg_path() { Ok(e) => e, Err(e) => { let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner()); st.state = "error".into(); st.error = Some(e); return; } };
        let lp = crate::fs_ops::long_path(&input);
        let part = out_part.clone();
        let mut cmd = Command::new(&exe);
        cmd.args(audio_args(&lp, &part)).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
        no_window(&mut cmd);
        let mut child = match cmd.spawn() { Ok(c) => c, Err(e) => { let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner()); st.state = "error".into(); st.error = Some(format!("无法启动解码器：{}", e)); return; } };
        let outp = child.stdout.take(); let errp = child.stderr.take();
        *job.child.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);
        let err_buf = Arc::new(Mutex::new(String::new()));
        let eb = err_buf.clone();
        let err_thread = std::thread::spawn(move || { if let Some(mut r) = errp { let mut s = String::new(); let _ = r.read_to_string(&mut s); if let Ok(mut g) = eb.lock() { g.push_str(&s); } } });
        let dur_us = duration_ms.saturating_mul(1000).max(1) as f64;
        if let Some(r) = outp {
            for line in BufReader::new(r).lines().map_while(Result::ok) {
                if let Some(v) = line.strip_prefix("out_time_us=").or_else(|| line.strip_prefix("out_time_ms=")) {
                    if let Ok(us) = v.trim().parse::<f64>() { let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner()); st.progress = (us / dur_us).clamp(0.0, 1.0); }
                }
            }
        }
        let status = loop {
            let waited = { let mut guard = job.child.lock().unwrap_or_else(|e| e.into_inner()); match guard.as_mut() { Some(c) => c.try_wait(), None => Ok(None) } };
            match waited {
                Ok(Some(s)) => break Some(s),
                Ok(None) => {
                    if job.cancelled.load(Ordering::SeqCst) {
                        if let Some(c) = job.child.lock().unwrap_or_else(|e| e.into_inner()).as_mut() { let _ = c.kill(); }
                        let _ = std::thread::sleep(std::time::Duration::from_millis(20));
                        let _ = job.child.lock().unwrap_or_else(|e| e.into_inner()).as_mut().map(|c| c.wait());
                        break None;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(40));
                }
                Err(_) => break None,
            }
        };
        let _ = err_thread.join();
        *job.child.lock().unwrap_or_else(|e| e.into_inner()) = None;
        if job.cancelled.load(Ordering::SeqCst) { let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner()); if st.state == "running" { st.state = "cancelled".into(); } let _ = std::fs::remove_file(&part); return; }
        let ok = matches!(status, Some(s) if s.success());
        if ok { let _ = std::fs::rename(&part, &out_path); let _ = write_cache_sidecar(&out_path, "audio"); let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner()); st.state = "done".into(); st.progress = 1.0; }
        else { let _ = std::fs::remove_file(&part); let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner()); st.state = "error".into(); let msg = err_buf.lock().map(|g| g.trim().lines().rev().take(2).collect::<Vec<_>>().join(" | ")).unwrap_or_default(); st.error = Some(format!("音频转码失败{}", if msg.is_empty() { String::new() } else { format!("：{}", msg) })); }
        let _ = maybe_prune_media_cache(false);
    });
    id
}
pub fn prepare(path: &str, _mode: &str, _video_codec: &str, _audio_codec: &str, duration_ms: u64, _start_seconds: f64) -> Value {
    let out_ext = "mp3";
    let md = std::fs::metadata(path);
    let size = md.as_ref().map(|m| m.len()).unwrap_or(0);
    let mtime_ms = md.as_ref().ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as f64).unwrap_or(0.0);
    let dir = media_cache_dir();
    let key = cache_key(path, mtime_ms, size, "audio");
    let out_path = dir.join(format!("{}.{}", key, out_ext));
    let _ = std::fs::create_dir_all(&dir);
    if cache_is_complete(&out_path, Some("audio")) {
        mark_cache_access(&out_path.to_string_lossy());
        return json!({"ok": true, "mode": "audio", "outPath": out_path.to_string_lossy(), "cached": true, "state": "done", "jobId": 0, "hwdec": "software"});
    }
    let id = spawn_audio_job(path.to_string(), out_path.clone(), duration_ms);
    json!({"ok": true, "mode": "audio", "outPath": out_path.to_string_lossy(), "cached": false, "state": "running", "jobId": id, "hwdec": "software"})
}
pub fn clear_cache() -> usize {
    let dir = media_cache_dir();
    let keep = active_cache_keep_set(false);
    let mut n = 0usize;
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if ent.file_type().map(|t| t.is_file()).unwrap_or(false) {
                let key = stream_key(&p.to_string_lossy());
                if !keep.contains(&key) && std::fs::remove_file(&p).is_ok() { n += 1; }
            }
        }
    }
    n
}
pub fn cleanup_orphan_cache() -> usize {
    let dir = media_cache_dir();
    let keep = active_cache_keep_set(false);
    cleanup_orphan_cache_dir(&dir, &keep)
}
pub fn job_status(id: u32) -> Value {
    match jobs().lock().unwrap_or_else(|e| e.into_inner()).get(&id).cloned() {
        Some(job) => { let st = job.state.lock().unwrap_or_else(|e| e.into_inner()); json!({"ok": true, "jobId": id, "state": st.state, "progress": (st.progress * 1000.0).round() / 1000.0, "mode": job.mode, "outPath": job.out_path.to_string_lossy(), "streaming": false, "streamReady": false, "outTimeMs": 0, "fallback": false, "hwdec": "software", "error": st.error}) }
        None => json!({"ok": false, "state": "missing", "error": "任务不存在"}),
    }
}
pub fn shutdown_all_jobs() {
    let list: Vec<Arc<Job>> = jobs().lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect();
    for job in list {
        job.cancelled.store(true, Ordering::SeqCst);
        if let Some(child) = job.child.lock().unwrap_or_else(|e| e.into_inner()).as_mut() { let _ = child.kill(); }
        let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.state == "running" { st.state = "cancelled".into(); }
    }
}
pub fn cancel(id: u32) {
    if let Some(job) = jobs().lock().unwrap_or_else(|e| e.into_inner()).get(&id).cloned() {
        job.cancelled.store(true, Ordering::SeqCst);
        if let Some(child) = job.child.lock().unwrap_or_else(|e| e.into_inner()).as_mut() { let _ = child.kill(); }
        let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.state == "running" { st.state = "cancelled".into(); }
    }
}
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PruneResult {
    pub scanned: usize,
    pub removed: usize,
    pub freed_bytes: u64,
    pub remaining_bytes: u64,
    pub skipped: usize,
}
pub fn prune_media_cache(dir: &Path, max_bytes: u64, keep: &HashSet<String>) -> PruneResult {
    let mut res = PruneResult::default();
    let now = std::time::SystemTime::now();
    let mut total: u64 = 0;
    let mut candidates: Vec<(std::time::SystemTime, u64, PathBuf)> = Vec::new();
    let rd = match std::fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return res,
    };
    for ent in rd.flatten() {
        let ft = match ent.file_type() {
            Ok(t) => t,
            Err(_) => continue,
        };
        if !ft.is_file() {
            continue;
        }
        res.scanned += 1;
        let p = ent.path();
        let name = ent.file_name().to_string_lossy().to_string();
        let md = match std::fs::metadata(&p) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let size = md.len();
        let key = stream_key(&p.to_string_lossy());
        if name.starts_with("seek-") || name.contains(".part") || name.ends_with(".done") {
            res.skipped += 1;
            continue;
        }
        /* 配额总量只统计媒体文件（不含 .done sidecar / seek- / .part）；sidecar 随媒体一起释放并计入 freed_bytes */
        total += size;
        if keep.contains(&key) {
            res.skipped += 1;
            continue;
        }
        let mtime = md.modified().unwrap_or(now);
        if now.duration_since(mtime).map(|d| d < CACHE_RECENT_TTL).unwrap_or(false) {
            res.skipped += 1;
            continue;
        }
        candidates.push((mtime, size, p));
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.2.cmp(&b.2)));
    let mut remaining = total;
    for (_mtime, size, path) in candidates {
        if remaining <= max_bytes {
            break;
        }
        match std::fs::remove_file(&path) {
            Ok(()) => {
                let mut freed = size;
                let sc = sidecar_path(&path);
                if let Ok(sm) = std::fs::metadata(&sc) {
                    let ssz = sm.len();
                    if std::fs::remove_file(&sc).is_ok() {
                        freed = freed.saturating_add(ssz);
                    }
                }
                remaining = remaining.saturating_sub(size);
                res.removed += 1;
                res.freed_bytes += freed;
            }
            Err(_) => {
                res.skipped += 1;
            }
        }
    }
    res.remaining_bytes = remaining;
    res
}
pub fn maybe_prune_media_cache(force: bool) -> Option<PruneResult> {
    static LAST_PRUNE: OnceLock<Mutex<Option<std::time::Instant>>> = OnceLock::new();
    let m = LAST_PRUNE.get_or_init(|| Mutex::new(None));
    {
        let mut g = m.lock().unwrap_or_else(|e| e.into_inner());
        if !force {
            if let Some(t) = *g {
                if t.elapsed() < std::time::Duration::from_secs(60) {
                    return None;
                }
            }
        }
        *g = Some(std::time::Instant::now());
    }
    let dir = media_cache_dir();
    let max_bytes = media_cache_limit_bytes();
    let keep = active_cache_keep_set(true);
    Some(prune_media_cache(&dir, max_bytes, &keep))
}
pub fn plan_job_evictions(entries: &[(u32, bool, bool)], max_len: usize) -> Vec<u32> {
    if entries.len() <= max_len {
        return Vec::new();
    }
    let mut finished: Vec<u32> = entries
        .iter()
        .filter(|e| !e.1 && !e.2)
        .map(|e| e.0)
        .collect();
    finished.sort_unstable();
    if finished.len() <= 1 {
        return Vec::new();
    }
    let _newest = finished.pop();
    let mut remaining = entries.len();
    let mut out = Vec::new();
    for id in finished {
        if remaining <= max_len {
            break;
        }
        out.push(id);
        remaining -= 1;
    }
    out
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn parses_probe_streams() {
        let text = "Input #0, matroska,webm, from 'a.mkv':\n  Duration: 00:01:03.50, start: 0.000000, bitrate: 1390 kb/s\n  Stream #0:0: Video: h264 (High), yuv420p, 1280x720, 25 fps\n  Stream #0:1: Audio: aac (LC), 44100 Hz, stereo, fltp, 128 kb/s\n  Stream #0:2: Subtitle: subrip\n";
        let p = parse_probe_stderr(text);
        assert!(p.ok); assert_eq!(p.duration_ms, 63500); assert_eq!(p.video_codec, "h264"); assert_eq!(p.audio_codec, "aac"); assert_eq!(p.width, 1280); assert_eq!(p.subs.len(), 1);
    }
    #[test] fn parses_audio_probe_and_modes() {
        let p = parse_probe_stderr("Input #0, wav, from 'a.wav':\n  Duration: 00:00:02.00, start: 0.000000, bitrate: 1411 kb/s\n  Stream #0:0: Audio: pcm_s16le, 44100 Hz, stereo, s16\n");
        assert!(p.ok); assert_eq!(p.audio_codec, "pcm_s16le"); assert_eq!(decide_mode("wma","","wmav2"), "audio");
    }
    #[test] fn audio_args_policy() {
        let a = audio_args("in.wma", Path::new("out.part"));
        assert!(a.contains(&"libmp3lame".to_string())); assert!(a.contains(&"-vn".to_string())); assert_eq!(a.last().unwrap(), "out.part");
    }
    #[test] fn cache_key_changes_with_inputs() { assert_ne!(cache_key("a",1.0,2,"audio"), cache_key("a",1.0,3,"audio")); }
    #[test] fn cache_sidecar_states_and_prune() {
        let dir = std::env::temp_dir().join(format!("pvlook-audio-cache-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir); std::fs::create_dir_all(&dir).unwrap();
        let old = std::time::SystemTime::now() - std::time::Duration::from_secs(3600);
        let f = dir.join("a.mp3"); std::fs::write(&f, vec![0u8; 600]).unwrap();
        let _ = std::fs::OpenOptions::new().write(true).open(&f).unwrap().set_times(std::fs::FileTimes::new().set_modified(old));
        assert!(!cache_is_complete(&f, Some("audio")));
        write_cache_sidecar(&f, "audio").unwrap();
        let _ = std::fs::OpenOptions::new().write(true).open(&f).unwrap().set_times(std::fs::FileTimes::new().set_modified(old));
        assert!(cache_is_complete(&f, Some("audio")));
        let f2 = dir.join("b.mp3"); std::fs::write(&f2, vec![0u8; 900]).unwrap(); write_cache_sidecar(&f2, "audio").unwrap();
        let _ = std::fs::OpenOptions::new().write(true).open(&f2).unwrap().set_times(std::fs::FileTimes::new().set_modified(old));
        let r = prune_media_cache(&dir, 700, &HashSet::new());
        assert!(r.removed >= 1); assert!(r.remaining_bytes <= 700);
        let _ = std::fs::remove_dir_all(&dir);
    }
    #[test] fn job_evictions_and_timeouts() {
        assert_eq!(plan_job_evictions(&[(1,false,false),(2,true,false),(3,false,false)], 2), vec![1]);
        assert_eq!(plan_job_evictions(&[(1,true,false),(2,false,false)], 1), Vec::<u32>::new());
        assert_eq!(env_timeout_ms("NO_SUCH_ENV_X", 15000, 1000, 120000), 15000);
    }
}
