//! 视频解码支持：内嵌 ffmpeg（构建时 zstd 压缩打包进 exe，首次需要时懒解压到本机缓存目录）
//! - probe：ffmpeg -i 解析容器/时长/编码/分辨率/音频/字幕轨，决定直连、转封装还是转码
//! - prepare：后台执行 ffmpeg 转封装（-c copy）或转码（优先硬件 H.264 编码器，失败回退 libx264）
//! - 字幕：同目录外挂字幕查找、编码兼容读取（UTF-8 / GB18030）、mkv 内嵌字幕轨抽取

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

/// 媒体转封装/转码缓存目录：环境变量 POT_MEDIA_CACHE_DIR 非空时优先使用（测试隔离），否则 base_cache_dir()/media-cache
pub fn media_cache_dir() -> PathBuf {
    if let Ok(p) = std::env::var("POT_MEDIA_CACHE_DIR") {
        let t = p.trim();
        if !t.is_empty() {
            return PathBuf::from(t);
        }
    }
    base_cache_dir().join("media-cache")
}

/// 缓存配额（MB）：POT_MEDIA_CACHE_MB 为正整数时生效，非法/缺省 2048（2 GiB）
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

/// 读取毫秒超时环境变量并夹到 [min, max]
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

/// 带超时运行外部命令，并发读取 stdout/stderr，超时 kill 子进程；错误消息为人类可读文本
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

/// 缓存 sidecar 路径：<out_path 去扩展名>.done（同一 key 唯一）
fn sidecar_path(out_path: &Path) -> PathBuf {
    out_path.with_extension("done")
}

static SIDECAR_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// sidecar 临时文件名：含 pid + 序号，避免并发写入互相覆盖
fn sidecar_tmp_path(out_path: &Path) -> PathBuf {
    let seq = SIDECAR_TMP_SEQ.fetch_add(1, Ordering::SeqCst);
    out_path.with_extension(format!("done.{}.{}.tmp", std::process::id(), seq))
}

/// 成功完成任务后写 sidecar（含 mode、最终大小、完成时间）；写入失败忽略（下次不会被误判为完整缓存）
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

/// 缓存是否完整：sidecar 存在、解析出 size 且与实际文件大小一致（>0）；expect_mode 给定时 mode 也须一致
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

/// 命中判定：文件与 sidecar 都不存在 → Missing；sidecar 完整且 size 一致 → Valid；否则 Incomplete（需删除重做）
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

/// 清理无 sidecar 的孤儿缓存文件（以及没有对应媒体文件的孤立 .done）；跳过 seek-*、*.part*、streaming/running keep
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

/// 内置 ffmpeg 可执行文件路径（首次调用时把内嵌的 zstd 压缩包解压到缓存目录，后续直接复用）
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

// ---------------------------------------------------------------- probe

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SubStream {
    pub index: usize,
    pub stream_index: usize,
    pub codec: String,
    pub lang: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ProbeInfo {
    pub ok: bool,
    pub format: String,
    pub duration_ms: u64,
    pub video_codec: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub audio_codec: String,
    pub channels: u32,
    pub sample_rate: u32,
    pub bitrate_kbps: u32,
    /// 容器起始时间戳偏移（MPEG-TS 常见 start≈1.4s，录屏/机顶盒可能偏移上百秒）
    pub start_seconds: f64,
    pub media: String,
    pub subs: Vec<SubStream>,
    pub mode: String,
    pub error: Option<String>,
}

/// 解析 `ffmpeg -i file` 的 stderr 输出（纯函数，便于单元测试）
pub fn parse_probe_stderr(text: &str) -> ProbeInfo {
    let mut info = ProbeInfo::default();
    let mut sub_ord = 0usize;
    for raw in text.lines() {
        let line = raw.trim();
        if line.starts_with("Input #0,") {
            // Input #0, matroska,webm, from 'x.mkv':
            let rest = line.trim_start_matches("Input #0,").trim();
            let rest = rest.strip_prefix(" from").map(|_| rest).unwrap_or(rest);
            let fmt = rest.split(',').next().unwrap_or("").trim().trim_matches('\'').to_string();
            if !fmt.is_empty() {
                info.format = fmt;
            }
            continue;
        }
        if line.starts_with("Duration:") {
            let rest = line.trim_start_matches("Duration:").trim();
            if let Some(sp) = rest.find("start:") {
                let st = rest[sp + "start:".len()..].trim();
                if let Some(tok) = st.split(',').next() {
                    if let Ok(x) = tok.trim().parse::<f64>() {
                        if x.is_finite() && x > 0.0 {
                            info.start_seconds = x;
                        }
                    }
                }
            }
            if let Some(bp) = rest.find("bitrate:") {
                let bt = rest[bp + "bitrate:".len()..].trim();
                if let Some(tokb) = bt.split_whitespace().next() {
                    if let Ok(v) = tokb.parse::<f64>() {
                        info.bitrate_kbps = v.round() as u32;
                    }
                }
            }
            let tok = rest.split(',').next().unwrap_or("").trim();
            if tok != "N/A" {
                let parts: Vec<&str> = tok.split(':').collect();
                if parts.len() == 3 {
                    let h: f64 = parts[0].parse().unwrap_or(0.0);
                    let m: f64 = parts[1].parse().unwrap_or(0.0);
                    let s: f64 = parts[2].parse().unwrap_or(0.0);
                    info.duration_ms = ((h * 3600.0 + m * 60.0 + s) * 1000.0).round() as u64;
                }
            }
            continue;
        }
        if let Some(pos) = line.find("Stream #0:") {
            let after = &line[pos + "Stream #0:".len()..];
            let (idx_str, rest) = match after.split_once(':') {
                Some(x) => x,
                None => continue,
            };
            let stream_index: usize = idx_str
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse()
                .unwrap_or(0);
            // rest 形如 " Video: h264 (High), yuv420p, 1280x720 ..." 或 " (und): Video: ..." / " [0x1](chi): Subtitle: ..."
            let kind_pos = match rest.find(':') {
                Some(p) => p,
                None => continue,
            };
            let kind = rest[..kind_pos].trim();
            let detail = rest[kind_pos + 1..].trim();
            let lang = extract_lang(idx_str);
            let codec = detail
                .split(|c: char| c == ',' || c == ' ')
                .next()
                .unwrap_or("")
                .to_lowercase();
            match kind {
                "Video" => {
                    if detail.contains("attached pic") || info.width > 0 {
                        continue;
                    }
                    if info.video_codec.is_empty() {
                        info.video_codec = codec;
                    }
                    if let Some((w, h)) = find_resolution(detail) {
                        info.width = w;
                        info.height = h;
                        if let Some(fps) = find_fps(detail) {
                            info.fps = fps;
                        }
                    }
                }
                "Audio" => {
                    if info.audio_codec.is_empty() {
                        info.audio_codec = codec;
                        info.channels = find_channels(detail);
                        info.sample_rate = find_sample_rate(detail);
                    }
                }
                "Subtitle" => {
                    let title = detail
                        .rsplit_once(',')
                        .map(|(_, t)| t.trim().to_string())
                        .filter(|t| !t.starts_with('(') && !t.contains(|c: char| c.is_ascii_digit() && t.len() < 3))
                        .unwrap_or_default();
                    info.subs.push(SubStream {
                        index: sub_ord,
                        stream_index,
                        codec,
                        lang,
                        title,
                    });
                    sub_ord += 1;
                }
                _ => {}
            }
        }
    }
    let has_video = info.width > 0 && !info.video_codec.is_empty();
    let has_audio = !info.audio_codec.is_empty();
    info.media = if has_video {
        "video".into()
    } else if has_audio {
        "audio".into()
    } else {
        String::new()
    };
    info.ok = has_video || has_audio;
    if !info.ok && info.error.is_none() {
        info.error = Some("无法识别的媒体流或格式不受支持".into());
    }
    info
}

fn find_sample_rate(detail: &str) -> u32 {
    let toks: Vec<&str> = detail.split(|c: char| c == ',' || c == ' ').filter(|t| !t.is_empty()).collect();
    for win in toks.windows(2) {
        if win[1] == "Hz" {
            if let Ok(v) = win[0].parse::<u32>() {
                return v;
            }
        }
    }
    0
}

fn extract_lang(meta: &str) -> String {
    let mut out = String::new();
    let bytes: Vec<char> = meta.chars().collect();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == '(' {
            let start = i + 1;
            let mut j = start;
            while j < bytes.len() && bytes[j] != ')' {
                j += 1;
            }
            if j < bytes.len() {
                let inner: String = bytes[start..j].iter().collect();
                let low = inner.to_lowercase();
                if !low.is_empty()
                    && low != "default"
                    && low != "forced"
                    && !low.starts_with("attached")
                    && out.is_empty()
                    && inner.len() <= 12
                {
                    out = inner;
                }
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn find_resolution(detail: &str) -> Option<(u32, u32)> {
    // 找形如 1280x720 的 token（排除 0x31637661 这类十六进制）
    for tok in detail.split(|c: char| c == ',' || c == ' ' || c == '[' || c == ']') {
        let t = tok.trim();
        if let Some((a, b)) = t.split_once('x') {
            if a.len() >= 2 && a.len() <= 5 && b.len() >= 2 && b.len() <= 5 && a.chars().all(|c| c.is_ascii_digit()) && b.chars().all(|c| c.is_ascii_digit()) {
                if let (Ok(w), Ok(h)) = (a.parse::<u32>(), b.parse::<u32>()) {
                    if w >= 16 && h >= 16 {
                        return Some((w, h));
                    }
                }
            }
        }
    }
    None
}

fn find_fps(detail: &str) -> Option<f64> {
    let toks: Vec<&str> = detail.split(|c: char| c == ',' || c == ' ').filter(|t| !t.is_empty()).collect();
    for win in toks.windows(2) {
        if win[1] == "fps" {
            if let Ok(v) = win[0].parse::<f64>() {
                return Some((v * 1000.0).round() / 1000.0);
            }
        }
    }
    None
}

fn find_channels(detail: &str) -> u32 {
    let low = detail.to_lowercase();
    if low.contains("5.1") {
        return 6;
    }
    if low.contains("7.1") {
        return 8;
    }
    for tok in low.split(|c: char| c == ',' || c == ' ') {
        let t = tok.trim();
        let t = t.strip_suffix("ch").unwrap_or(t);
        if t == "mono" {
            return 1;
        }
        if t == "stereo" {
            return 2;
        }
        if let Ok(n) = t.parse::<u32>() {
            if n >= 1 && n <= 16 && low.contains(" Hz") {
                // 形如 "48000 Hz, stereo" 的 48000 不会被这里命中（太大），但 "2 channels" 会
                if n <= 16 && low.contains(&format!("{} channel", n)) {
                    return n;
                }
            }
        }
    }
    0
}

/// 根据容器扩展名与编码决定播放方式（视频文件；兼容旧签名）
pub fn decide_mode(ext: &str, video_codec: &str, audio_codec: &str) -> &'static str {
    decide_mode2(ext, "video", video_codec, audio_codec)
}

/// 通用播放方式判定：音频文件 → direct（浏览器原生可播）或 audio（内置 ffmpeg 解码转 mp3）
pub fn decide_mode2(ext: &str, media: &str, video_codec: &str, audio_codec: &str) -> &'static str {
    let ext = ext.to_lowercase();
    let vc = video_codec.to_lowercase();
    let ac = audio_codec.to_lowercase();
    if media == "audio" {
        let native_ext = matches!(ext.as_str(), "mp3" | "flac" | "wav" | "ogg" | "oga" | "opus" | "m4a" | "weba");
        let codec_ok = ac == "mp3" || ac == "flac" || ac == "vorbis" || ac == "opus" || ac == "aac" || ac.starts_with("pcm_");
        return if native_ext && codec_ok { "direct" } else { "audio" };
    }
    let native_v = matches!(vc.as_str(), "h264" | "vp8" | "vp9" | "av1");
    let native_a = matches!(ac.as_str(), "aac" | "mp3" | "opus" | "vorbis" | "flac" | "");
    if matches!(ext.as_str(), "mp4" | "m4v" | "webm" | "mov" | "ogv") && native_v && native_a {
        return "direct";
    }
    // h264 视频可流拷贝进 MP4；音频 aac/mp3 直接 copy，mp2 需重编码为 aac（仍远快于整段转码）
    if vc == "h264" && matches!(ac.as_str(), "aac" | "mp3" | "mp2" | "") {
        return "remux";
    }
    if matches!(vc.as_str(), "vp8" | "vp9" | "av1") && matches!(ac.as_str(), "opus" | "vorbis" | "") {
        return "remux";
    }
    "transcode"
}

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
    info.mode = decide_mode2(&ext, &info.media, &info.video_codec, &info.audio_codec).to_string();
    if !info.ok && info.error.is_none() {
        info.error = Some("无法解析该媒体文件（可能已损坏或格式不受支持）".into());
    }
    info
}

// ---------------------------------------------------------------- prepare（转封装 / 转码任务；支持边转边播的分片 MP4 流）

struct JobState {
    state: String, // running | done | error | cancelled
    progress: f64,
    error: Option<String>,
}

struct Job {
    id: u32,
    mode: String,
    out_path: PathBuf,
    state: Mutex<JobState>,
    child: Mutex<Option<std::process::Child>>,
    cancelled: AtomicBool,
    /// 正在写入“分片 MP4（fragmented MP4）”且允许边转边播：本地 HTTP 服务会对该文件做动态增长流式响应
    streaming: AtomicBool,
    /// 首个可播放分片已落盘（可立即交给 <video> 开播）
    stream_ready: AtomicBool,
    out_time_us: AtomicU64,
    /// 转封装失败后自动回退整段转码
    fallback: AtomicBool,
    /// 看门狗中止原因（超时/无进展），最终写入 error
    kill_reason: Mutex<Option<String>>,
    /// 实际使用的解码方式：pending / d3d11va / cuda / qsv / dxva2 / software
    hwdec: Mutex<String>,
}

static JOBS: OnceLock<Mutex<HashMap<u32, Arc<Job>>>> = OnceLock::new();
static NEXT_ID: AtomicU32 = AtomicU32::new(1);
static STREAMING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn jobs() -> &'static Mutex<HashMap<u32, Arc<Job>>> {
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 最近访问的缓存路径（规范 key → 访问时刻）；prepare 命中缓存与 /video 服务时记录，配额清理时 30 分钟内不删
static CACHE_ACCESS: OnceLock<Mutex<HashMap<String, std::time::Instant>>> = OnceLock::new();
const CACHE_RECENT_TTL: std::time::Duration = std::time::Duration::from_secs(30 * 60);

fn cache_access_map() -> &'static Mutex<HashMap<String, std::time::Instant>> {
    CACHE_ACCESS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// 记录缓存文件被访问（规范化路径）；供 prepare 缓存命中与 imgserver 提供 /video 流时调用
pub fn mark_cache_access(path: &str) {
    let key = stream_key(path);
    if let Ok(mut m) = cache_access_map().lock() {
        let now = std::time::Instant::now();
        m.insert(key, now);
        if m.len() > 4096 {
            m.retain(|_, t| now.duration_since(*t) < CACHE_RECENT_TTL);
        }
    }
}

/// 收集需要保护的缓存路径：STREAMING 中、JOBS 运行中/流式写入中的 out_path；include_recent=true 时加入最近 30 分钟访问过的路径
fn active_cache_keep_set(include_recent: bool) -> HashSet<String> {
    let mut keep: HashSet<String> = HashSet::new();
    if let Ok(set) = streaming_set().lock() {
        for k in set.iter() {
            keep.insert(k.clone());
        }
    }
    let job_items: Vec<(PathBuf, bool)> = {
        let map = jobs().lock().unwrap_or_else(|e| e.into_inner());
        map.values()
            .map(|j| {
                let running = j.state.lock().unwrap_or_else(|e| e.into_inner()).state == "running";
                (j.out_path.clone(), running || j.streaming.load(Ordering::SeqCst))
            })
            .collect()
    };
    for (p, active) in job_items {
        if active {
            keep.insert(stream_key(&p.to_string_lossy()));
        }
    }
    if include_recent {
        if let Ok(m) = cache_access_map().lock() {
            let now = std::time::Instant::now();
            for (k, t) in m.iter() {
                if now.duration_since(*t) < CACHE_RECENT_TTL {
                    keep.insert(k.clone());
                }
            }
        }
    }
    keep
}

/// 缓存配额清理结果
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PruneResult {
    pub scanned: usize,
    pub removed: usize,
    pub freed_bytes: u64,
    pub remaining_bytes: u64,
    pub skipped: usize,
}

/// 纯函数：按配额清理缓存目录（不触碰 streaming/running —— 由调用方放入 keep；跳过 seek-* 与 *.part* 临时文件、keep 集合、mtime 30 分钟内文件）
/// 超限时按 mtime 从旧到新删除，直到总量 ≤ max_bytes；删除失败跳过继续。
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

/// 限频执行缓存配额清理（默认距上次 ≥60s 才执行；force=true 立即执行）；返回本次结果（被限频跳过时 None）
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

/// 可单测的 JOBS 淘汰计划：entries=(id, running, streaming)；超过 max_len 时按 id 从小到大淘汰已结束任务，
/// 正在运行/流式写入中的任务永不淘汰，且至少保留最近完成的一个任务。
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

fn streaming_set() -> &'static Mutex<HashSet<String>> {
    STREAMING.get_or_init(|| Mutex::new(HashSet::new()))
}

fn stream_key(p: &str) -> String {
    p.replace('/', "\\").to_lowercase()
}

fn add_streaming(path: &Path) {
    if let Ok(mut set) = streaming_set().lock() {
        set.insert(stream_key(&path.to_string_lossy()));
    }
}

fn remove_streaming(path: &Path) {
    if let Ok(mut set) = streaming_set().lock() {
        set.remove(&stream_key(&path.to_string_lossy()));
    }
}

/// 只注销一次 streaming（swap true→false 后再 remove），避免旧任务重复 remove 误删新任务同路径的登记
fn unregister_streaming(job: &Job) {
    if job.streaming.swap(false, Ordering::SeqCst) {
        remove_streaming(&job.out_path);
    }
}

/// 该路径当前是否处于“边转边播”写入中（本地 HTTP 服务据此使用 chunked 动态流）
pub fn is_streaming_path(p: &str) -> bool {
    if let Ok(set) = streaming_set().lock() {
        set.contains(&stream_key(p))
    } else {
        false
    }
}

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

fn cache_key(path: &str, mtime_ms: f64, size: u64, mode: &str) -> String {
    let s = format!("{}|{}|{}|{}", path.to_lowercase(), mtime_ms as u64, size, mode);
    format!("{:016x}", fnv1a(s.as_bytes()))
}

fn out_ext_for(mode: &str, video_codec: &str) -> &'static str {
    if mode == "audio" {
        "mp3"
    } else if mode == "remux" && matches!(video_codec, "vp8" | "vp9" | "av1") {
        "webm"
    } else {
        "mp4"
    }
}

/// 是否使用边转边播（分片 MP4 直接写入最终缓存文件，首片段就绪即可开播）
fn is_stream_mode(mode: &str, video_codec: &str) -> bool {
    mode == "transcode" || (mode == "remux" && !matches!(video_codec, "vp8" | "vp9" | "av1"))
}

/// 音频转码参数：任意 ffmpeg 可解码音频 → MP3（libmp3lame VBR q1 ≈ 220kbps，保留 ID3 元数据/封面）
fn audio_args(input: &str, out_part: &Path) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "-y".into(), "-hide_banner".into(), "-nostdin".into(), "-loglevel".into(), "error".into(), "-nostats".into(),
        "-stats_period".into(), "0.2".into(),
        "-progress".into(), "pipe:1".into(), "-i".into(), input.into(),
        "-vn".into(), "-map".into(), "0:a:0".into(), "-c:a".into(), "libmp3lame".into(), "-q:a".into(), "1".into(),
        "-map_metadata".into(), "0".into(), "-id3v2_version".into(), "3".into(),
    ];
    a.push(out_part.to_string_lossy().to_string());
    a
}

/// 运行时探测硬件编码器是否真正可用（lavfi 极小样本试编 0.2 秒，结果缓存；避免每个任务都先失败再回退）
fn encoder_usable(exe: &Path, enc: &str) -> bool {
    let mut cmd = Command::new(exe);
    cmd.args([
        "-hide_banner", "-nostdin", "-loglevel", "error",
        "-f", "lavfi", "-i", "color=black:s=256x144:d=0.2",
        "-c:v", enc, "-f", "null", "-",
    ]);
    no_window(&mut cmd);
    match run_capture_timeout(cmd, std::time::Duration::from_secs(10), "编码器探测超时", "内置解码器") {
        Ok(o) => o.status.success(),
        Err(_) => false,
    }
}

fn encoder_candidates(exe: &Path) -> Vec<&'static str> {
    static CACHE: OnceLock<Mutex<Option<Vec<&'static str>>>> = OnceLock::new();
    let m = CACHE.get_or_init(|| Mutex::new(None));
    // 后台预热探测进行中时不阻塞任务，先用软件编码器，缓存就绪后的任务再使用硬件编码器
    let mut g = match m.try_lock() {
        Ok(g) => g,
        Err(std::sync::TryLockError::WouldBlock) => return vec!["libx264"],
        Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
    };
    if let Some(v) = g.as_ref() {
        return v.clone();
    }
    let mut list: Vec<&'static str> = Vec::new();
    for name in ["h264_nvenc", "h264_qsv", "h264_amf"] {
        if encoder_usable(exe, name) {
            list.push(name);
        }
    }
    list.push("libx264");
    *g = Some(list.clone());
    list
}

/* ================= 硬件解码（transcode 链路） ================= */
#[derive(Debug, Clone, PartialEq, Eq)]
enum HwdecPref {
    Auto,
    Disabled,
    Only(String),
}

fn parse_hwdec_pref(value: Option<&str>) -> HwdecPref {
    let v = match value {
        Some(s) => s.trim().to_lowercase(),
        None => String::new(),
    };
    if v.is_empty() || v == "auto" {
        return HwdecPref::Auto;
    }
    if v == "0" || v == "off" || v == "none" || v == "software" {
        return HwdecPref::Disabled;
    }
    HwdecPref::Only(v)
}

/// 候选过滤与顺序（Windows）：d3d11va → cuda → qsv → dxva2，仅保留 ffmpeg `-hwaccels` 支持的
fn filter_hwdec_candidates(supported: &[String], pref: &HwdecPref) -> Vec<String> {
    let has = |n: &str| supported.iter().any(|s| s.eq_ignore_ascii_case(n));
    match pref {
        HwdecPref::Disabled => Vec::new(),
        HwdecPref::Only(name) => {
            if has(name) {
                vec![name.clone()]
            } else {
                Vec::new()
            }
        }
        HwdecPref::Auto => ["d3d11va", "cuda", "qsv", "dxva2"]
            .iter()
            .filter(|n| has(n))
            .map(|n| n.to_string())
            .collect(),
    }
}

fn parse_hwaccels_output(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        let l = line.trim();
        if l.is_empty() || l.to_lowercase().contains("hardware acceleration") {
            continue;
        }
        for tok in l.split_whitespace() {
            let t = tok.trim().to_lowercase();
            if !t.is_empty() && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                out.push(t);
            }
        }
    }
    out
}

static HWDEC_CACHE: OnceLock<Mutex<Option<Vec<String>>>> = OnceLock::new();
static HWDEC_FAILS: OnceLock<Mutex<HashMap<String, u32>>> = OnceLock::new();

fn hwdec_cache() -> &'static Mutex<Option<Vec<String>>> {
    HWDEC_CACHE.get_or_init(|| Mutex::new(None))
}

fn ensure_hwdec_probe(exe: &Path) -> Option<PathBuf> {
    let dir = base_cache_dir().join("bin");
    if std::fs::create_dir_all(&dir).is_err() {
        return None;
    }
    let p = dir.join("hwdec-probe.mp4");
    if let Ok(md) = std::fs::metadata(&p) {
        if md.is_file() && md.len() > 1000 {
            return Some(p);
        }
    }
    let mut cmd = Command::new(exe);
    cmd.args([
        "-y", "-hide_banner", "-nostdin", "-loglevel", "error",
        "-f", "lavfi", "-i", "testsrc=size=320x180:rate=25:duration=0.3",
        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    ]);
    cmd.arg(&p);
    no_window(&mut cmd);
    match run_capture_timeout(cmd, std::time::Duration::from_secs(10), "hwdec 样本生成超时", "内置解码器") {
        Ok(o) if o.status.success() && p.exists() => Some(p),
        _ => {
            let _ = std::fs::remove_file(&p);
            None
        }
    }
}

fn hwdec_validate(exe: &Path, name: &str, probe: &Path) -> bool {
    let mut cmd = Command::new(exe);
    cmd.args(["-hide_banner", "-nostdin", "-loglevel", "error", "-hwaccel", name, "-i"]);
    cmd.arg(probe);
    cmd.args(["-f", "null", "-"]);
    no_window(&mut cmd);
    matches!(
        run_capture_timeout(cmd, std::time::Duration::from_secs(5), "hwdec 探测超时", "内置解码器"),
        Ok(o) if o.status.success()
    )
}

fn probe_hwdec_candidates(exe: &Path, pref: &HwdecPref) -> Vec<String> {
    if matches!(pref, HwdecPref::Disabled) {
        return Vec::new();
    }
    let mut cmd = Command::new(exe);
    cmd.args(["-hide_banner", "-hwaccels"]);
    no_window(&mut cmd);
    let out = match run_capture_timeout(cmd, std::time::Duration::from_secs(5), "hwaccels 探测超时", "内置解码器") {
        Ok(o) if o.status.success() => o,
        _ => return Vec::new(),
    };
    let supported = parse_hwaccels_output(&String::from_utf8_lossy(&out.stdout));
    let filtered = filter_hwdec_candidates(&supported, pref);
    if filtered.is_empty() {
        return Vec::new();
    }
    let probe = match ensure_hwdec_probe(exe) {
        Some(p) => p,
        None => return Vec::new(),
    };
    let mut ok = Vec::new();
    for name in filtered {
        if hwdec_validate(exe, &name, &probe) {
            ok.push(name);
        }
    }
    ok
}

/// 本会话硬解候选（OnceLock 缓存；POT_HWDEC 控制；结果为空表示纯软解）
pub fn hwdec_candidates(exe: &Path) -> Vec<String> {
    let m = hwdec_cache();
    // 后台预热探测进行中时立即返回空（调用方按软件解码继续），不阻塞首帧
    let mut g = match m.try_lock() {
        Ok(g) => g,
        Err(std::sync::TryLockError::WouldBlock) => return Vec::new(),
        Err(std::sync::TryLockError::Poisoned(e)) => e.into_inner(),
    };
    if let Some(v) = g.as_ref() {
        return v.clone();
    }
    let pref = parse_hwdec_pref(std::env::var("POT_HWDEC").ok().as_deref());
    let list = probe_hwdec_candidates(exe, &pref);
    *g = Some(list.clone());
    list
}

/// 硬解失败计数：累计 ≥2 次从本会话候选缓存移除该 hwaccel（返回是否已移除）
fn note_hwdec_failure(name: &str, reason: &str) -> bool {
    let m = HWDEC_FAILS.get_or_init(|| Mutex::new(HashMap::new()));
    let count = {
        let mut f = m.lock().unwrap_or_else(|e| e.into_inner());
        let e = f.entry(name.to_string()).or_insert(0);
        *e += 1;
        *e
    };
    if count < 2 {
        return false;
    }
    let mut removed = false;
    if let Ok(mut g) = hwdec_cache().lock() {
        if let Some(v) = g.as_mut() {
            let before = v.len();
            v.retain(|x| x != name);
            removed = v.len() != before;
        }
    }
    crate::debug_log_line(&format!("hwdec removed after {} failures: {} ({})", count, name, reason));
    removed
}

/// prepare 返回的非阻塞解码提示：不等待探测
fn hwdec_hint(mode: &str) -> String {
    if mode != "transcode" {
        return "software".into();
    }
    let pref = parse_hwdec_pref(std::env::var("POT_HWDEC").ok().as_deref());
    if matches!(pref, HwdecPref::Disabled) {
        return "software".into();
    }
    if let Ok(g) = hwdec_cache().try_lock() {
        if let Some(v) = g.as_ref() {
            return v.first().cloned().unwrap_or_else(|| "software".into());
        }
    }
    "auto".into()
}

/// 启动后台预热探测（不阻塞窗口就绪）
pub fn warm_codec_probes() {
    if let Ok(exe) = ffmpeg_path() {
        let _ = hwdec_candidates(&exe);
        let _ = encoder_candidates(&exe);
    }
}

/// 转码尝试计划（可单测）：首个编码器先尝试硬解；硬解失败（非取消/非 kill）降级软解同一编码器重试一次；
/// 后续编码器全部软解；每个任务最多因硬解失败额外重试一次。
fn run_transcode_plan<F>(
    encoders: &[&'static str],
    hw: Option<&str>,
    cancelled: &dyn Fn() -> bool,
    killed: &dyn Fn() -> bool,
    mut runner: F,
) -> Result<(String, Option<(String, String)>), String>
where
    F: FnMut(&str, Option<&str>) -> Result<(), String>,
{
    let mut hw_left: Option<String> = hw.map(|s| s.to_string());
    let mut hw_failure: Option<(String, String)> = None;
    let mut last_err = String::new();
    for enc in encoders {
        if cancelled() || killed() {
            break;
        }
        if let Some(hname) = hw_left.take() {
            match runner(enc, Some(&hname)) {
                Ok(()) => return Ok((hname, None)),
                Err(e) => {
                    if cancelled() || killed() {
                        last_err = e;
                        break;
                    }
                    hw_failure = Some((hname.clone(), e.clone()));
                    last_err = format!("[{} hwdec {}] {}", enc, hname, e);
                    /* 降级软解：同一编码器重试一次 */
                    match runner(enc, None) {
                        Ok(()) => return Ok(("software".to_string(), hw_failure)),
                        Err(e2) => {
                            last_err = format!("[{} soft] {}", enc, e2);
                            if cancelled() || killed() {
                                break;
                            }
                            continue;
                        }
                    }
                }
            }
        } else {
            match runner(enc, None) {
                Ok(()) => return Ok(("software".to_string(), hw_failure)),
                Err(e) => {
                    last_err = format!("[{}] {}", enc, e);
                    if cancelled() || killed() {
                        break;
                    }
                }
            }
        }
    }
    Err(last_err)
}

/// 视频转码参数：
/// - 硬件 H.264：nvenc `p1 + tune ll + rc vbr + cq 23 + g 30`（低延迟、1 秒关键帧、首片段快出）；qsv/amf 类似低延迟档
/// - CPU 回退 libx264：`veryfast + crf 23 + bf 0 + g 30`（无 B 帧保证分片时间戳顺序、与源 SSIM≈0.993）
/// - 音频：源为 AAC/MP3 时直接 `-c:a copy`（不重编码）；其它源转 AAC 160k
/// - 流式：`-movflags frag_keyframe+empty_moov+default_base_moof`（分片 MP4，首片段可播）
fn transcode_args(enc: &str, input: &str, out_part: &Path, audio_copy: bool, streaming: bool) -> Vec<String> {
    transcode_args_full(enc, input, out_part, audio_copy, streaming, 0, 0.0, "", false, None)
}

/// 转码参数：`-ss` 放在 -i 之前（输入端快速定位）；`start_seconds` 用于归一化 MPEG-TS 的起始 PTS 偏移；
/// TS 里的 AAC 为 ADTS，拷贝进 MP4 需 `aac_adtstoasc`，mp2/ac3 等重编码为 AAC。
#[allow(clippy::too_many_arguments)]
fn transcode_args_full(enc: &str, input: &str, out_part: &Path, audio_copy: bool, streaming: bool, seek_ms: u64, start_seconds: f64, audio_codec: &str, input_is_ts: bool, hwaccel: Option<&str>) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "-y".into(), "-hide_banner".into(), "-nostdin".into(), "-loglevel".into(), "error".into(), "-nostats".into(),
        "-stats_period".into(), "0.2".into(),
        "-fflags".into(), "+genpts+discardcorrupt".into(),
        "-progress".into(), "pipe:1".into(),
    ];
    if seek_ms > 0 {
        a.push("-ss".into());
        a.push(format!("{:.3}", seek_ms as f64 / 1000.0));
    }
    if start_seconds > 0.05 {
        a.push("-output_ts_offset".into());
        a.push(format!("-{:.3}", start_seconds));
    }
    /* 硬件解码：仅加 -hwaccel（不加 -hwaccel_output_format，保持解码帧回系统内存以兼容现有 scale 滤镜与各编码器） */
    if let Some(h) = hwaccel {
        a.push("-hwaccel".into());
        a.push(h.to_string());
    }
    a.push("-i".into());
    a.push(input.into());
    a.extend(["-map".to_string(), "0:v:0".into(), "-map".into(), "0:a:0?".into()]);
    fn push_all(a: &mut Vec<String>, xs: &[&str]) {
        for x in xs {
            a.push((*x).to_string());
        }
    }
    match enc {
        "h264_nvenc" => push_all(&mut a, &["-c:v", "h264_nvenc", "-preset", "p1", "-tune", "ll", "-rc", "vbr", "-cq", "23", "-b:v", "0", "-pix_fmt", "yuv420p", "-g", "30", "-keyint_min", "30"]),
        "h264_qsv" => push_all(&mut a, &["-c:v", "h264_qsv", "-preset", "veryfast", "-global_quality", "23", "-pix_fmt", "nv12", "-g", "30"]),
        "h264_amf" => push_all(&mut a, &["-c:v", "h264_amf", "-quality", "speed", "-rc", "cqp", "-qp_i", "23", "-qp_p", "23", "-pix_fmt", "yuv420p", "-g", "30"]),
        _ => push_all(&mut a, &["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-bf", "0", "-pix_fmt", "yuv420p", "-g", "30", "-keyint_min", "30", "-sc_threshold", "0", "-threads", "0"]),
    }
    push_all(&mut a, &["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2"]);
    let ac = audio_codec.to_lowercase();
    if audio_copy && (ac == "aac" || ac == "mp3") {
        push_all(&mut a, &["-c:a", "copy"]);
        if input_is_ts && ac == "aac" {
            push_all(&mut a, &["-bsf:a", "aac_adtstoasc"]);
        }
    } else {
        push_all(&mut a, &["-c:a", "aac", "-b:a", "160k", "-ac", "2"]);
    }
    if streaming {
        push_all(&mut a, &["-movflags", "frag_keyframe+empty_moov+default_base_moof"]);
    } else {
        push_all(&mut a, &["-movflags", "+faststart"]);
    }
    push_all(&mut a, &["-avoid_negative_ts", "make_zero", "-dn", "-sn", "-map_metadata", "-1"]);
    a.push(out_part.to_string_lossy().to_string());
    a
}

fn remux_args(input: &str, out_part: &Path, ext: &str, streaming: bool) -> Vec<String> {
    remux_args_ex(input, out_part, ext, streaming, 0, 0.0, "", false)
}

/// 转封装参数（视频一律 -c copy）：
/// - `start_seconds`：MPEG-TS 常见起始 PTS 偏移；>0.05s 时用 `-output_ts_offset -S` 归零，避免播放器出现
///   “前面几十秒空档”（时长/进度/seek 全错）；并加 `-avoid_negative_ts make_zero`
/// - `input_is_ts`：TS 里 AAC 是 ADTS 流，拷进 MP4 必须 `-bsf:a aac_adtstoasc`，否则 mp4 muxer 直接报
///   “Malformed AAC bitstream detected” 导致转封装失败
/// - `audio_codec`：mp2 等浏览器不友好编码改为重编码 AAC（视频仍然 copy，速度远快于整段转码）
#[allow(clippy::too_many_arguments)]
fn remux_args_ex(input: &str, out_part: &Path, ext: &str, streaming: bool, seek_ms: u64, start_seconds: f64, audio_codec: &str, input_is_ts: bool) -> Vec<String> {
    let mut a: Vec<String> = vec![
        "-y".into(), "-hide_banner".into(), "-nostdin".into(), "-loglevel".into(), "error".into(), "-nostats".into(),
        "-stats_period".into(), "0.2".into(),
        "-fflags".into(), "+genpts+discardcorrupt".into(),
        "-progress".into(), "pipe:1".into(),
    ];
    if seek_ms > 0 {
        a.push("-ss".into());
        a.push(format!("{:.3}", seek_ms as f64 / 1000.0));
    }
    if start_seconds > 0.05 {
        a.push("-output_ts_offset".into());
        a.push(format!("-{:.3}", start_seconds));
    }
    a.push("-i".into());
    a.push(input.into());
    a.extend(["-map".to_string(), "0:v:0".into(), "-map".into(), "0:a:0?".into(), "-c".into(), "copy".into()]);
    let ac = audio_codec.to_lowercase();
    if ac == "aac" {
        if input_is_ts {
            a.extend(["-bsf:a".into(), "aac_adtstoasc".into()]);
        }
    } else if ac == "mp2" || ac == "mp3" {
        if ac == "mp2" {
            a.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "160k".into(), "-ac".into(), "2".into()]);
        }
    } else if !ac.is_empty() && ac != "opus" && ac != "vorbis" && ac != "flac" {
        a.extend(["-c:a".into(), "aac".into(), "-b:a".into(), "160k".into(), "-ac".into(), "2".into()]);
    }
    if ext == "webm" {
        a.push("-f".into());
        a.push("webm".into());
    } else if streaming {
        a.push("-movflags".into());
        a.push("frag_keyframe+empty_moov+default_base_moof".into());
    } else {
        a.push("-movflags".into());
        a.push("+faststart".into());
    }
    for x in ["-avoid_negative_ts", "make_zero", "-dn", "-sn", "-map_metadata", "-1"] {
        a.push(x.into());
    }
    a.push(out_part.to_string_lossy().to_string());
    a
}

#[allow(clippy::too_many_arguments)]
fn spawn_job(input: String, mode: String, out_ext: String, out_path: PathBuf, duration_ms: u64, streaming: bool, audio_copy: bool, seek_ms: u64, start_seconds: f64, audio_codec: String, input_is_ts: bool) -> u32 {
    let id = NEXT_ID.fetch_add(1, Ordering::SeqCst);
    let job = Arc::new(Job {
        id,
        mode: mode.clone(),
        out_path: out_path.clone(),
        state: Mutex::new(JobState { state: "running".into(), progress: 0.0, error: None }),
        child: Mutex::new(None),
        cancelled: AtomicBool::new(false),
        streaming: AtomicBool::new(streaming),
        stream_ready: AtomicBool::new(false),
        out_time_us: AtomicU64::new(0),
        fallback: AtomicBool::new(false),
        kill_reason: Mutex::new(None),
        hwdec: Mutex::new("pending".into()),
    });
    {
        let mut map = jobs().lock().unwrap_or_else(|e| e.into_inner());
        map.insert(id, job.clone());
        if map.len() > 64 {
            let entries: Vec<(u32, bool, bool)> = map
                .values()
                .map(|j| {
                    let running = j.state.lock().unwrap_or_else(|e| e.into_inner()).state == "running";
                    (j.id, running, j.streaming.load(Ordering::SeqCst))
                })
                .collect();
            let evict = plan_job_evictions(&entries, 64);
            for e in evict {
                map.remove(&e);
            }
        }
    }
    let job2 = job.clone();
    // 流式任务在返回 jobId 之前就同步登记，保证前端立刻请求流式 URL 时不会误走普通文件分支
    if streaming {
        let _ = std::fs::remove_file(&out_path);
        let _ = std::fs::remove_file(sidecar_path(&out_path));
        add_streaming(&out_path);
    }
    std::thread::spawn(move || {
        // 流式：直接写最终缓存路径（分片 MP4 本身是完整可播放格式，边写边播）；非流式：写临时文件后改名
        let part = if streaming {
            out_path.clone()
        } else {
            out_path.with_extension(format!("part.{}", out_ext))
        };
        let _ = std::fs::create_dir_all(out_path.parent().unwrap_or(Path::new(".")));
        let exe = match ffmpeg_path() {
            Ok(p) => p,
            Err(e) => {
                unregister_streaming(&job2);
                let mut st = job2.state.lock().unwrap_or_else(|e| e.into_inner());
                st.state = "error".into();
                st.error = Some(e);
                drop(st);
                maybe_prune_media_cache(false);
                return;
            }
        };
        let run_one = |args: Vec<String>, job: &Arc<Job>| -> Result<(), String> {
            let mut cmd = Command::new(&exe);
            cmd.args(&args);
            cmd.stdin(Stdio::null());
            cmd.stdout(Stdio::piped());
            cmd.stderr(Stdio::piped());
            no_window(&mut cmd);
            let mut child = cmd.spawn().map_err(|e| format!("无法启动解码器：{}", e))?;
            let stdout = child.stdout.take();
            let stderr = child.stderr.take();
            *job.child.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);
            let err_buf = Arc::new(Mutex::new(String::new()));
            let eb = err_buf.clone();
            let err_thread = std::thread::spawn(move || {
                if let Some(mut se) = stderr {
                    let mut s = String::new();
                    let _ = se.read_to_string(&mut s);
                    *eb.lock().unwrap_or_else(|e| e.into_inner()) = s;
                }
            });
            let last_activity = Arc::new(Mutex::new(std::time::Instant::now()));
            let la = last_activity.clone();
            let job_p = job.clone();
            let progress_thread = std::thread::spawn(move || {
                if let Some(so) = stdout {
                    let mut rd = BufReader::new(so);
                    let mut line = String::new();
                    while rd.read_line(&mut line).unwrap_or(0) > 0 {
                        if let Ok(mut g) = la.lock() {
                            *g = std::time::Instant::now();
                        }
                        let l = line.trim();
                        if let Some(v) = l.strip_prefix("out_time_us=").or_else(|| l.strip_prefix("out_time_ms=")) {
                            if let Ok(us) = v.parse::<i64>() {
                                if us >= 0 {
                                    let us = us as u64;
                                    let prev = job_p.out_time_us.fetch_max(us, Ordering::SeqCst);
                                    let cur = prev.max(us);
                                    if duration_ms > 0 {
                                        let p = (us as f64 / 1000.0 / duration_ms as f64).clamp(0.0, 1.0);
                                        let mut st = job_p.state.lock().unwrap_or_else(|e| e.into_inner());
                                        if p > st.progress {
                                            st.progress = p;
                                        }
                                    }
                                    if job_p.streaming.load(Ordering::SeqCst) && !job_p.stream_ready.load(Ordering::SeqCst) && cur >= 250_000 {
                                        let sz = std::fs::metadata(&job_p.out_path).map(|m| m.len()).unwrap_or(0);
                                        if sz >= 8192 {
                                            job_p.stream_ready.store(true, Ordering::SeqCst);
                                        }
                                    }
                                }
                            }
                        } else if l == "progress=end" {
                            let mut st = job_p.state.lock().unwrap_or_else(|e| e.into_inner());
                            st.progress = 1.0;
                        }
                        line.clear();
                    }
                }
            });
            let total_limit = job_total_timeout(duration_ms);
            let stall_limit = std::time::Duration::from_secs(180);
            let started = std::time::Instant::now();
            let mut kill_reason: Option<String> = None;
            let mut status: Option<std::process::ExitStatus> = None;
            loop {
                let mut guard = job.child.lock().unwrap_or_else(|e| e.into_inner());
                let waited = match guard.as_mut() {
                    Some(c) => c.try_wait(),
                    None => {
                        kill_reason = Some("cancelled".into());
                        break;
                    }
                };
                match waited {
                    Ok(Some(st)) => {
                        status = Some(st);
                        break;
                    }
                    Ok(None) => {
                        let stalled = last_activity.lock().map(|g| g.elapsed() >= stall_limit).unwrap_or(false);
                        if job.cancelled.load(Ordering::SeqCst) {
                            if let Some(c) = guard.as_mut() {
                                let _ = c.kill();
                            }
                            kill_reason = Some("cancelled".into());
                        } else if stalled {
                            if let Some(c) = guard.as_mut() {
                                let _ = c.kill();
                            }
                            let reason = "转码长时间无响应已中止".to_string();
                            *job.kill_reason.lock().unwrap_or_else(|e| e.into_inner()) = Some(reason.clone());
                            kill_reason = Some(reason);
                        } else if started.elapsed() >= total_limit {
                            if let Some(c) = guard.as_mut() {
                                let _ = c.kill();
                            }
                            let reason = "转码超时已中止".to_string();
                            *job.kill_reason.lock().unwrap_or_else(|e| e.into_inner()) = Some(reason.clone());
                            kill_reason = Some(reason);
                        }
                    }
                    Err(e) => {
                        if let Some(c) = guard.as_mut() {
                            let _ = c.kill();
                        }
                        kill_reason = Some(format!("等待解码器失败：{}", e));
                    }
                }
                if kill_reason.is_some() {
                    if let Some(c) = guard.as_mut() {
                        let _ = c.wait();
                    }
                    break;
                }
                drop(guard);
                std::thread::sleep(std::time::Duration::from_millis(80));
            }
            let _ = progress_thread.join();
            let _ = err_thread.join();
            *job.child.lock().unwrap_or_else(|e| e.into_inner()) = None;
            if let Some(reason) = kill_reason {
                return Err(reason);
            }
            match status {
                Some(st) if st.success() => Ok(()),
                Some(st) => {
                    let msg = err_buf.lock().map(|g| g.trim().lines().rev().take(2).collect::<Vec<_>>().join(" | ")).unwrap_or_default();
                    Err(format!("ffmpeg exit {}: {}", st.code().unwrap_or(-1), msg))
                }
                None => Err("等待解码器失败：无退出状态".into()),
            }
        };
        let lp = crate::fs_ops::long_path(&input);
        /* 解码策略：transcode（及 remux 失败回退 transcode）尝试硬件解码；audio/remux 本身不解码 */
        let hw_first: Option<String> = if mode == "transcode" || mode == "remux" {
            if matches!(parse_hwdec_pref(std::env::var("POT_HWDEC").ok().as_deref()), HwdecPref::Disabled) {
                None
            } else {
                hwdec_candidates(&exe).into_iter().next()
            }
        } else {
            None
        };
        {
            let mut h = job2.hwdec.lock().unwrap_or_else(|e| e.into_inner());
            *h = if mode == "transcode" { hw_first.clone().unwrap_or_else(|| "software".into()) } else { "software".into() };
        }
        let run_transcode_closure = |lp: &str, job: &Arc<Job>| -> Result<String, String> {
            let encoders = encoder_candidates(&exe);
            let job_a = job.clone();
            let job_b = job.clone();
            let res = run_transcode_plan(
                &encoders,
                hw_first.as_deref(),
                &|| job_a.cancelled.load(Ordering::SeqCst),
                &|| job_b.kill_reason.lock().map(|g| g.is_some()).unwrap_or(false),
                |enc, hdec| {
                    if hdec.is_none() {
                        *job.hwdec.lock().unwrap_or_else(|e| e.into_inner()) = "software".into();
                    }
                    let _ = std::fs::remove_file(&part);
                    job.out_time_us.store(0, Ordering::SeqCst);
                    {
                        let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner());
                        st.progress = 0.0;
                    }
                    let args = transcode_args_full(enc, lp, &part, audio_copy, streaming, seek_ms, start_seconds, &audio_codec, input_is_ts, hdec);
                    run_one(args, job)
                },
            );
            match res {
                Ok((decode, hw_fail)) => {
                    *job.hwdec.lock().unwrap_or_else(|e| e.into_inner()) = decode.clone();
                    if decode == "software" {
                        if let Some((hname, reason)) = hw_fail {
                            note_hwdec_failure(&hname, &reason);
                        }
                    }
                    Ok(decode)
                }
                Err(e) => Err(e),
            }
        };
        let mut last_err = String::new();
        if mode == "audio" {
            let args = audio_args(&lp, &part);
            if let Err(e) = run_one(args, &job2) {
                last_err = e;
            }
        } else if mode == "remux" {
            let args = remux_args_ex(&lp, &part, &out_ext, streaming, seek_ms, start_seconds, &audio_codec, input_is_ts);
            if let Err(e) = run_one(args, &job2) {
                /* 转封装失败（TS 时间戳不连续 / 音频无法拷贝 / 起始 PTS 异常等）→ 自动回退整段转码 */
                last_err = e;
                let stopped = job2.cancelled.load(Ordering::SeqCst) || job2.kill_reason.lock().map(|g| g.is_some()).unwrap_or(false);
                let _ = std::fs::remove_file(&part);
                job2.out_time_us.store(0, Ordering::SeqCst);
                {
                    let mut st = job2.state.lock().unwrap_or_else(|e| e.into_inner());
                    st.progress = 0.0;
                }
                if stopped {
                    if let Some(r) = job2.kill_reason.lock().unwrap_or_else(|e| e.into_inner()).clone() {
                        last_err = r;
                    }
                } else {
                job2.fallback.store(true, Ordering::SeqCst);
                {
                    let mut h = job2.hwdec.lock().unwrap_or_else(|e| e.into_inner());
                    *h = hw_first.clone().unwrap_or_else(|| "software".into());
                }
                match run_transcode_closure(&lp, &job2) {
                    Ok(_) => {
                        last_err.clear();
                    }
                    Err(e2) => {
                        last_err = e2;
                    }
                }
                }
            }
        } else {
            match run_transcode_closure(&lp, &job2) {
                Ok(_) => {
                    last_err.clear();
                }
                Err(e) => {
                    last_err = e;
                }
            }
        }
        // 结束：先单次注销流式登记（让 HTTP 流式响应读完剩余数据后收尾），再更新任务状态
        unregister_streaming(&job2);
        let mut st = job2.state.lock().unwrap_or_else(|e| e.into_inner());
        if job2.cancelled.load(Ordering::SeqCst) {
            let _ = std::fs::remove_file(&part);
            st.state = "cancelled".into();
            st.error = None;
            drop(st);
            maybe_prune_media_cache(false);
            return;
        }
        let ok_file = part.exists() && std::fs::metadata(&part).map(|m| m.len() > 0).unwrap_or(false);
        if last_err.is_empty() && ok_file {
            if streaming {
                let _ = write_cache_sidecar(&out_path, &mode);
                st.state = "done".into();
                st.progress = 1.0;
                st.error = None;
            } else {
                let _ = std::fs::remove_file(&out_path);
                let _ = std::fs::remove_file(sidecar_path(&out_path));
                match std::fs::rename(&part, &out_path) {
                    Ok(()) => {
                        let _ = write_cache_sidecar(&out_path, &mode);
                        st.state = "done".into();
                        st.progress = 1.0;
                        st.error = None;
                    }
                    Err(e) => {
                        st.state = "error".into();
                        st.error = Some(format!("写入缓存失败：{}", e));
                    }
                }
            }
        } else {
            if !streaming {
                let _ = std::fs::remove_file(&part);
            } else {
                let _ = std::fs::remove_file(&out_path);
                let _ = std::fs::remove_file(sidecar_path(&out_path));
            }
            st.state = "error".into();
            let kill_msg = job2.kill_reason.lock().unwrap_or_else(|e| e.into_inner()).clone();
            st.error = Some(if let Some(reason) = kill_msg {
                reason
            } else if last_err.is_empty() {
                if mode == "audio" { "音频转换失败".into() } else { "转码失败".into() }
            } else if mode == "audio" {
                format!("音频转换失败：{}", last_err)
            } else {
                format!("视频转换失败：{}", last_err)
            });
        }
        drop(st);
        drop(job2);
        maybe_prune_media_cache(false);
    });
    id
}

/// 准备可播放文件：命中缓存直接返回；否则启动后台转封装/转码任务（视频支持边转边播）
pub fn prepare(path: &str, mode: &str, video_codec: &str, audio_codec: &str, duration_ms: u64, start_seconds: f64) -> Value {
    let lp = crate::fs_ops::long_path(path);
    let md = match std::fs::metadata(&lp) {
        Ok(m) => m,
        Err(_) => return json!({ "ok": false, "error": "媒体文件不存在或已被移动" }),
    };
    if !md.is_file() {
        return json!({ "ok": false, "error": "不是有效的媒体文件" });
    }
    let mtime_ms = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0);
    let m = if mode == "remux" { "remux" } else if mode == "audio" { "audio" } else { "transcode" };
    let out_ext = out_ext_for(m, video_codec);
    let streaming = m != "audio" && is_stream_mode(m, video_codec);
    let key = cache_key(path, mtime_ms, md.len(), &format!("{}-{}", m, out_ext));
    let dir = media_cache_dir();
    let out_path = dir.join(format!("{}.{}", key, out_ext));
    let out_s = out_path.to_string_lossy().to_string();
    /* 同一 out_path 已有 running 任务（尤其 streaming 正在写）：直接复用，避免双进程互写同一缓存文件 */
    let reuse = {
        let map = jobs().lock().unwrap_or_else(|e| e.into_inner());
        let out_key = stream_key(&out_s);
        map.values().find_map(|j| {
            if stream_key(&j.out_path.to_string_lossy()) == out_key {
                let st = j.state.lock().unwrap_or_else(|e| e.into_inner());
                if st.state == "running" {
                    return Some((j.id, j.mode.clone(), j.streaming.load(Ordering::SeqCst)));
                }
            }
            None
        })
    };
    if let Some((jid, jmode, jstream)) = reuse {
        return json!({ "ok": true, "cached": false, "jobId": jid, "mode": jmode, "outPath": out_s, "state": "running", "streaming": jstream, "hwdec": hwdec_hint(m) });
    }
    if !is_streaming_path(&out_s) {
        match cache_hit_state(&out_path, m) {
            CacheHit::Valid => {
                mark_cache_access(&out_s);
                return json!({ "ok": true, "cached": true, "jobId": 0, "mode": m, "outPath": out_s, "state": "done", "streaming": streaming, "hwdec": hwdec_hint(m) });
            }
            CacheHit::Incomplete => {
                /* 没有 sidecar 或 size 不符（取消/崩溃/断电留下的半截文件）：删除重做 */
                let _ = std::fs::remove_file(&out_path);
                let _ = std::fs::remove_file(sidecar_path(&out_path));
            }
            CacheHit::Missing => {}
        }
    }
    let audio_copy = matches!(audio_codec.to_lowercase().as_str(), "aac" | "mp3");
    let input_is_ts = matches!(crate::natural::ext_of(path).as_str(), "ts" | "m2ts" | "mts");
    cleanup_seek_temps();
    let id = spawn_job(path.to_string(), m.to_string(), out_ext.to_string(), out_path.clone(), duration_ms, streaming, audio_copy, 0, if input_is_ts { start_seconds.max(0.0) } else { 0.0 }, audio_codec.to_string(), input_is_ts);
    json!({ "ok": true, "cached": false, "jobId": id, "mode": m, "outPath": out_path.to_string_lossy(), "state": "running", "streaming": streaming, "hwdec": hwdec_hint(m) })
}

static NEXT_SEEK: AtomicU32 = AtomicU32::new(1);

/// 边转边播期间的“从指定时间点起播”：新起一个带 `-ss` 的临时流式转码任务（结果不落缓存，
/// 完整版任务仍在后台跑并最终写入缓存）。返回 { ok, jobId, outPath, streaming:true }。
pub fn prepare_seek(path: &str, mode: &str, video_codec: &str, audio_codec: &str, duration_ms: u64, start_ms: u64) -> Value {
    let lp = crate::fs_ops::long_path(path);
    let md = match std::fs::metadata(&lp) {
        Ok(m) => m,
        Err(_) => return json!({ "ok": false, "error": "媒体文件不存在或已被移动" }),
    };
    if !md.is_file() {
        return json!({ "ok": false, "error": "不是有效的媒体文件" });
    }
    let m = if mode == "remux" { "remux" } else { "transcode" };
    let out_ext = out_ext_for(m, video_codec);
    let dir = media_cache_dir();
    let _ = std::fs::create_dir_all(&dir);
    let seq = NEXT_SEEK.fetch_add(1, Ordering::SeqCst);
    let out_path = dir.join(format!("seek-{}-{}.{}", std::process::id(), seq, out_ext));
    let audio_copy = matches!(audio_codec.to_lowercase().as_str(), "aac" | "mp3");
    let input_is_ts = matches!(crate::natural::ext_of(path).as_str(), "ts" | "m2ts" | "mts");
    let remaining = duration_ms.saturating_sub(start_ms).max(1000);
    // 带 -ss 的输入定位会把输出时间戳归零，无需再叠加 output_ts_offset
    let id = spawn_job(path.to_string(), m.to_string(), out_ext.to_string(), out_path.clone(), remaining, true, audio_copy, start_ms, 0.0, audio_codec.to_string(), input_is_ts);
    json!({ "ok": true, "jobId": id, "mode": m, "outPath": out_path.to_string_lossy(), "state": "running", "streaming": true, "hwdec": hwdec_hint(m) })
}

/// 清空媒体转码缓存（菜单「清空媒体缓存」/测试用；跳过仍在 streaming 与 running 写入中的文件）
pub fn clear_cache() -> usize {
    let dir = media_cache_dir();
    let keep = active_cache_keep_set(false);
    let mut n = 0usize;
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if ent.file_type().map(|t| t.is_file()).unwrap_or(false) {
                let key = stream_key(&p.to_string_lossy());
                if !keep.contains(&key) && !is_streaming_path(&p.to_string_lossy()) && std::fs::remove_file(&p).is_ok() {
                    n += 1;
                }
            }
        }
    }
    n
}

/// 清理遗留的 seek-* 临时流文件（含其 .done sidecar；跳过仍在写入的）
pub fn cleanup_seek_temps() {
    let dir = media_cache_dir();
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            if name.starts_with("seek-") && ent.file_type().map(|t| t.is_file()).unwrap_or(false) {
                let p = ent.path();
                if !is_streaming_path(&p.to_string_lossy()) {
                    let _ = std::fs::remove_file(&p);
                }
            }
        }
    }
}

/// 清理无 sidecar 的孤儿缓存与孤立 .done（启动后台治理调用；不持锁做磁盘 IO）
pub fn cleanup_orphan_cache() -> usize {
    let dir = media_cache_dir();
    let keep = active_cache_keep_set(false);
    cleanup_orphan_cache_dir(&dir, &keep)
}

pub fn job_status(id: u32) -> Value {
    let map = jobs().lock().unwrap_or_else(|e| e.into_inner());
    match map.get(&id) {
        Some(job) => {
            let st = job.state.lock().unwrap_or_else(|e| e.into_inner());
            json!({
                "ok": true,
                "jobId": id,
                "state": st.state,
                "progress": (st.progress * 1000.0).round() / 1000.0,
                "mode": job.mode,
                "outPath": job.out_path.to_string_lossy(),
                "streaming": job.streaming.load(Ordering::SeqCst),
                "streamReady": job.stream_ready.load(Ordering::SeqCst),
                "outTimeMs": job.out_time_us.load(Ordering::SeqCst) / 1000,
                "fallback": job.fallback.load(Ordering::SeqCst),
                "hwdec": job.hwdec.lock().unwrap_or_else(|e| e.into_inner()).clone(),
                "error": st.error,
            })
        }
        None => json!({ "ok": false, "state": "missing", "error": "任务不存在" }),
    }
}

/// 退出清理：取消并 kill 所有后台 ffmpeg 任务，避免主进程退出后留下孤儿进程继续写缓存
pub fn shutdown_all_jobs() {
    let jobs_list: Vec<Arc<Job>> = jobs().lock().unwrap_or_else(|e| e.into_inner()).values().cloned().collect();
    for job in jobs_list {
        job.cancelled.store(true, Ordering::SeqCst);
        if let Some(child) = job.child.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            let _ = child.kill();
        }
        let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.state == "running" { st.state = "cancelled".into(); }
        drop(st);
        unregister_streaming(&job);
    }
}

pub fn cancel(id: u32) {
    let map = jobs().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(job) = map.get(&id) {
        job.cancelled.store(true, Ordering::SeqCst);
        if let Some(child) = job.child.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            let _ = child.kill();
        }
        let mut st = job.state.lock().unwrap_or_else(|e| e.into_inner());
        if st.state == "running" {
            st.state = "cancelled".into();
        }
        drop(st);
        unregister_streaming(job);
    }
}

// ---------------------------------------------------------------- subtitles

fn decode_text(bytes: &[u8]) -> String {
    let b = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(s) = std::str::from_utf8(b) {
        return s.to_string();
    }
    let (cow, _, _) = encoding_rs::GB18030.decode(b);
    cow.into_owned()
}

fn sub_format_of(ext: &str) -> &'static str {
    match ext {
        "ass" | "ssa" => "ass",
        "vtt" => "vtt",
        _ => "srt",
    }
}

/// 查找同目录同名的外挂字幕（.srt/.ass/.ssa/.vtt；也匹配 `<视频名>.zh.srt` 这类后缀）
pub fn subtitle_find(path: &str) -> Vec<Value> {
    let p = crate::fs_ops::absolute(path);
    let path_obj = Path::new(&p);
    let dir = match path_obj.parent() {
        Some(d) => d.to_path_buf(),
        None => return Vec::new(),
    };
    let stem = match path_obj.file_stem() {
        Some(s) => s.to_string_lossy().to_lowercase(),
        None => return Vec::new(),
    };
    let mut out: Vec<Value> = Vec::new();
    if let Ok(rd) = std::fs::read_dir(crate::fs_ops::long_path(&dir.to_string_lossy())) {
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            let ext = crate::natural::ext_of(&name);
            if !matches!(ext.as_str(), "srt" | "ass" | "ssa" | "vtt") {
                continue;
            }
            let fstem = Path::new(&name).file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
            let exact = fstem == stem;
            let prefixed = fstem.starts_with(&format!("{}.", stem)) || fstem.starts_with(&format!("{}-", stem));
            if !exact && !prefixed {
                continue;
            }
            let full = dir.join(&name).to_string_lossy().to_string();
            out.push(json!({
                "path": full,
                "name": name,
                "format": sub_format_of(&ext),
                "exact": exact,
            }));
        }
    }
    out.sort_by(|a, b| {
        let ea = a.get("exact").and_then(|v| v.as_bool()).unwrap_or(false);
        let eb = b.get("exact").and_then(|v| v.as_bool()).unwrap_or(false);
        eb.cmp(&ea).then_with(|| {
            let na = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let nb = b.get("name").and_then(|v| v.as_str()).unwrap_or("");
            crate::natural::natural_compare(na, nb)
        })
    });
    out
}

pub fn subtitle_read(path: &str) -> Value {
    let lp = crate::fs_ops::long_path(path);
    match std::fs::read(&lp) {
        Ok(bytes) => {
            let ext = crate::natural::ext_of(path);
            json!({ "ok": true, "format": sub_format_of(&ext), "text": decode_text(&bytes), "path": path })
        }
        Err(e) => json!({ "ok": false, "error": format!("无法读取字幕文件：{}", e) }),
    }
}

/// 用内置 ffmpeg 抽取内嵌字幕轨并转为 SRT 文本
pub fn subtitle_extract(path: &str, index: usize) -> Value {
    let exe = match ffmpeg_path() {
        Ok(p) => p,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let mut cmd = Command::new(&exe);
    let lp = crate::fs_ops::long_path(path);
    cmd.args(["-hide_banner", "-nostdin", "-loglevel", "error", "-i"]).arg(&lp);
    cmd.args(["-map", &format!("0:s:{}", index), "-f", "srt", "-"]);
    no_window(&mut cmd);
    match run_capture_timeout(cmd, extract_timeout(), "字幕提取超时（文件可能损坏或磁盘无响应）", "内置解码器") {
        Ok(out) => {
            if out.status.success() && !out.stdout.is_empty() {
                json!({ "ok": true, "format": "srt", "text": decode_text(&out.stdout) })
            } else {
                let err = String::from_utf8_lossy(&out.stderr);
                json!({ "ok": false, "error": format!("无法提取内嵌字幕：{}", err.trim().lines().last().unwrap_or("未知错误")) })
            }
        }
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "Input #0, matroska,webm, from 'D:\\\\videos\\\\movie.mkv':\n  Metadata:\n    title           : Demo\n  Duration: 00:01:23.45, start: 0.000000, bitrate: 2345 kb/s\n  Stream #0:0: Video: h264 (High), yuv420p(progressive), 1920x1080 [SAR 1:1 DAR 16:9], 23.98 fps, 23.98 tbr, 1k tbn (default)\n  Stream #0:1(eng): Audio: aac (LC), 48000 Hz, stereo, fltp, 128 kb/s (default)\n  Stream #0:2(chi): Subtitle: subrip (srt) (default)\n  Stream #0:3(eng): Subtitle: ass\n";

    #[test]
    fn parses_probe_streams() {
        let p = parse_probe_stderr(SAMPLE);
        assert!(p.ok, "{:?}", p);
        assert_eq!(p.format, "matroska");
        assert_eq!(p.duration_ms, 83450);
        assert_eq!(p.video_codec, "h264");
        assert_eq!((p.width, p.height), (1920, 1080));
        assert!((p.fps - 23.98).abs() < 0.01);
        assert_eq!(p.audio_codec, "aac");
        assert_eq!(p.channels, 2);
        assert_eq!(p.subs.len(), 2);
        assert_eq!(p.subs[0].lang, "chi");
        assert_eq!(p.subs[0].codec, "subrip");
        assert_eq!(p.subs[1].lang, "eng");
        assert_eq!(p.subs[1].codec, "ass");
    }

    #[test]
    fn parses_hevc_mp4_with_bitrate_and_attached_pic() {
        let s = "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'a.mp4':\n  Duration: 00:00:05.00, start: 0.000000, bitrate: 500 kb/s\n  Stream #0:0(und): Video: hevc (Main), yuv420p(tv), 1280x720, 1500 kb/s, 30 fps, 30 tbr (default)\n  Stream #0:1[0x2](und): Audio: mp3, 44100 Hz, 5.1(side), fltp, 192 kb/s\n  Stream #0:2: Video: png, rgba(pc), 600x600, 90k tbr, 90k tbn (attached pic)\n";
        let p = parse_probe_stderr(s);
        assert!(p.ok);
        assert_eq!(p.video_codec, "hevc");
        assert_eq!((p.width, p.height), (1280, 720));
        assert_eq!(p.audio_codec, "mp3");
        assert_eq!(p.channels, 6);
        assert!(p.subs.is_empty());
    }

    #[test]
    fn parses_avi_mpeg4_and_rotated_stream_without_audio() {
        let s = "Input #0, avi, from 'old.avi':\n  Duration: 00:00:02.00, start: 0.000000, bitrate: 1000 kb/s\n  Stream #0:0: Video: mpeg4 (Advanced Simple Profile) (XVID), yuv420p, 640x480, 25 fps, 25 tbr, 25 tbn\n";
        let p = parse_probe_stderr(s);
        assert!(p.ok);
        assert_eq!(p.video_codec, "mpeg4");
        assert_eq!((p.width, p.height), (640, 480));
        assert_eq!(p.audio_codec, "");
        assert_eq!(p.fps, 25.0);
    }

    #[test]
    fn rejects_garbage_probe() {
        let p = parse_probe_stderr("broken.png: Invalid data found when processing input\n");
        assert!(!p.ok);
        assert!(p.error.is_some());
    }

    #[test]
    fn decides_play_mode() {
        assert_eq!(decide_mode("mp4", "h264", "aac"), "direct");
        assert_eq!(decide_mode("webm", "vp9", "opus"), "direct");
        assert_eq!(decide_mode("mkv", "h264", "aac"), "remux");
        assert_eq!(decide_mode("flv", "h264", "aac"), "remux");
        assert_eq!(decide_mode("mkv", "vp9", "opus"), "remux");
        assert_eq!(decide_mode("mkv", "hevc", "aac"), "transcode");
        assert_eq!(decide_mode("avi", "mpeg4", "mp3"), "transcode");
        assert_eq!(decide_mode("mp4", "hevc", "aac"), "transcode");
        assert_eq!(decide_mode("flv", "flv1", "mp3"), "transcode");
        assert_eq!(decide_mode("mkv", "h264", "ac3"), "transcode");
    }

    #[test]
    fn parses_audio_only_probe_and_modes() {
        let mp3 = "Input #0, mp3, from 'song.mp3':\n  Metadata:\n    title           : T\n  Duration: 00:03:25.30, start: 0.025057, bitrate: 320 kb/s\n  Stream #0:0: Audio: mp3, 44100 Hz, stereo, fltp, 320 kb/s\n";
        let p = parse_probe_stderr(mp3);
        assert!(p.ok, "{:?}", p);
        assert_eq!(p.media, "audio");
        assert_eq!(p.video_codec, "");
        assert_eq!(p.audio_codec, "mp3");
        assert_eq!(p.sample_rate, 44100);
        assert_eq!(p.channels, 2);
        assert_eq!(p.bitrate_kbps, 320);
        assert_eq!(p.duration_ms, 205300);
        assert_eq!(decide_mode2("mp3", &p.media, "", "mp3"), "direct");
        // wma → 需要转码
        let wma = "Input #0, asf, from 'old.wma':\n  Duration: 00:00:10.00, start: 0.000000, bitrate: 128 kb/s\n  Stream #0:0: Audio: wmav2, 44100 Hz, stereo, fltp, 128 kb/s\n";
        let w = parse_probe_stderr(wma);
        assert_eq!(w.media, "audio");
        assert_eq!(w.audio_codec, "wmav2");
        assert_eq!(decide_mode2("wma", &w.media, "", "wmav2"), "audio");
        // m4a 里是 ALAC → 转码；AAC → 直连
        assert_eq!(decide_mode2("m4a", "audio", "", "alac"), "audio");
        assert_eq!(decide_mode2("m4a", "audio", "", "aac"), "direct");
        assert_eq!(decide_mode2("aac", "audio", "", "aac"), "audio");
        assert_eq!(decide_mode2("wav", "audio", "", "pcm_s16le"), "direct");
        assert_eq!(decide_mode2("flac", "audio", "", "flac"), "direct");
        assert_eq!(decide_mode2("ogg", "audio", "", "vorbis"), "direct");
        assert_eq!(decide_mode2("opus", "audio", "", "opus"), "direct");
        assert_eq!(out_ext_for("audio", ""), "mp3");
    }

    #[test]
    fn transcode_args_streaming_and_audio_policy() {
        let out = Path::new("out.mp4");
        let nv = transcode_args_full("h264_nvenc", "in.mp4", out, true, true, 0, 0.0, "aac", false, None).join(" ");
        let s = nv;
        assert!(s.contains("-preset p1"), "{}", s);
        assert!(s.contains("-tune ll"), "{}", s);
        assert!(s.contains("-rc vbr"), "{}", s);
        assert!(s.contains("-cq 23"), "{}", s);
        assert!(s.contains("-g 30"), "{}", s);
        assert!(s.contains("-c:a copy"), "{}", s);
        assert!(s.contains("frag_keyframe+empty_moov+default_base_moof"), "{}", s);
        assert!(!s.contains("+faststart"), "{}", s);
        let x = transcode_args("libx264", "in.mp4", out, false, true).join(" ");
        assert!(x.contains("-preset veryfast"), "{}", x);
        assert!(x.contains("-crf 23"), "{}", x);
        assert!(x.contains("-bf 0"), "{}", x);
        assert!(x.contains("-c:a aac"), "{}", x);
        let old = transcode_args_full("h264_nvenc", "in.mp4", out, true, false, 0, 0.0, "mp3", false, None).join(" ");
        assert!(old.contains("+faststart"), "{}", old);
        assert!(old.contains("-c:a copy"), "{}", old);
        // 未知/空音频编码一律重编码 AAC
        let unknown = transcode_args_full("libx264", "in.mp4", out, true, true, 0, 0.0, "", false, None).join(" ");
        assert!(unknown.contains("-c:a aac"), "{}", unknown);
        // 流式登记表
        let p = Path::new("Z:\\tmp-test-stream\\a.mp4");
        assert!(!is_streaming_path(&p.to_string_lossy()));
        add_streaming(p);
        assert!(is_streaming_path(&p.to_string_lossy()));
        assert!(is_streaming_path("z:/TMP-TEST-STREAM/a.mp4"));
        remove_streaming(p);
        assert!(!is_streaming_path(&p.to_string_lossy()));
    }

    #[test]
    fn parses_ts_start_offset_and_routes() {
        let ts = "Input #0, mpegts, from 'D:\\tv\\rec.ts':\n  Duration: 00:00:50.67, start: 1.456778, bitrate: 787 kb/s\n  Stream #0:0[0x100]: Video: h264 (High) ([27][0][0][0] / 0x001B), yuv420p(progressive), 720x960 [SAR 1:1 DAR 3:4], 25 fps, 25 tbr, 90k tbn\n  Stream #0:1[0x101]: Audio: aac (LC) ([15][0][0][0] / 0x000F), 44100 Hz, stereo, fltp, 43 kb/s, start 1.456778\n";
        let p = parse_probe_stderr(ts);
        assert!(p.ok, "{:?}", p);
        assert_eq!(p.media, "video");
        assert_eq!(p.video_codec, "h264");
        assert_eq!((p.width, p.height), (720, 960));
        assert_eq!(p.audio_codec, "aac");
        assert_eq!(p.channels, 2);
        assert_eq!(p.duration_ms, 50670);
        assert!((p.start_seconds - 1.456778).abs() < 1e-6, "{}", p.start_seconds);
        assert_eq!(decide_mode2("ts", &p.media, &p.video_codec, &p.audio_codec), "remux");
        assert_eq!(decide_mode2("ts", "video", "h264", "mp2"), "remux");
        assert_eq!(decide_mode2("ts", "video", "h264", "ac3"), "transcode");
        assert_eq!(decide_mode2("ts", "video", "hevc", "aac"), "transcode");
        assert_eq!(decide_mode2("m2ts", "video", "mpeg2video", "mp2"), "transcode");
    }

    #[test]
    fn remux_args_fix_adts_and_normalize_start() {
        let out = Path::new("o.mp4");
        let a = remux_args_ex("in.ts", out, "mp4", true, 0, 1.456778, "aac", true).join(" ");
        assert!(a.contains("-bsf:a aac_adtstoasc"), "{}", a);
        assert!(a.contains("-output_ts_offset -1.457"), "{}", a);
        assert!(a.contains("-avoid_negative_ts make_zero"), "{}", a);
        assert!(a.contains("-fflags +genpts+discardcorrupt"), "{}", a);
        assert!(a.contains("-c copy"), "{}", a);
        assert!(a.contains("frag_keyframe+empty_moov+default_base_moof"), "{}", a);
        let b = remux_args_ex("in.ts", out, "mp4", true, 0, 1.4, "mp2", true);
        let bs = b.join(" ");
        assert!(bs.contains("-c:a aac"), "{}", bs);
        assert!(!bs.contains("aac_adtstoasc"), "{}", bs);
        let c = remux_args_ex("in.mp4", out, "mp4", true, 0, 0.02, "aac", false).join(" ");
        assert!(!c.contains("-output_ts_offset"), "{}", c);
        assert!(!c.contains("aac_adtstoasc"), "{}", c);
        let d = transcode_args_full("libx264", "in.ts", out, true, true, 0, 1.5, "aac", true, None).join(" ");
        assert!(d.contains("aac_adtstoasc"), "{}", d);
        assert!(d.contains("-output_ts_offset -1.500"), "{}", d);
        let e = transcode_args_full("libx264", "in.ts", out, true, true, 0, 0.0, "ac3", true, None).join(" ");
        assert!(e.contains("-c:a aac"), "{}", e);
        assert!(!e.contains("aac_adtstoasc"), "{}", e);
    }

    #[test]
    fn cache_key_changes_with_inputs() {
        let a = cache_key("C:\\a\\b.mkv", 1000.0, 10, "remux-mp4");
        let b = cache_key("C:\\a\\b.mkv", 1001.0, 10, "remux-mp4");
        let c = cache_key("C:\\a\\b.mkv", 1000.0, 10, "transcode-mp4");
        assert_ne!(a, b);
        assert_ne!(a, c);
        assert_eq!(a, cache_key("c:\\A\\B.MKV", 1000.0, 10, "remux-mp4"));
    }

    #[test]
    fn subtitle_find_and_read() {
        let dir = std::env::temp_dir().join(format!("pot-video-sub-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let vid = dir.join("movie.mkv");
        std::fs::write(&vid, b"x").unwrap();
        std::fs::write(dir.join("movie.srt"), "1\n00:00:00,000 --> 00:00:01,000\nhi\n").unwrap();
        std::fs::write(dir.join("movie.zh.ass"), "[Script Info]\n").unwrap();
        std::fs::write(dir.join("other.srt"), "x").unwrap();
        std::fs::write(dir.join("movie.txt"), "x").unwrap();
        let found = subtitle_find(&vid.to_string_lossy());
        assert_eq!(found.len(), 2, "{:?}", found);
        assert_eq!(found[0]["name"], "movie.srt");
        assert_eq!(found[0]["format"], "srt");
        assert_eq!(found[1]["format"], "ass");
        let r = subtitle_read(&found[0]["path"].as_str().unwrap());
        assert_eq!(r["ok"], true);
        assert!(r["text"].as_str().unwrap().contains("00:00:00,000"));
        // GBK 编码的 srt 也能正确读取
        let gbk: &[u8] = &[0xB2, 0xE2, 0xCA, 0xD4]; // "测试" in GBK
        let txt = decode_text(gbk);
        assert_eq!(txt, "测试");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    fn set_file_mtime(path: &Path, secs_ago: u64) {
        let f = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        let t = std::time::SystemTime::now() - std::time::Duration::from_secs(secs_ago);
        f.set_times(std::fs::FileTimes::new().set_modified(t)).unwrap();
    }

    #[test]
    fn media_cache_dir_env_override_and_limit() {
        let _g = ENV_LOCK_V.lock().unwrap_or_else(|e| e.into_inner());
        let prev = std::env::var("POT_MEDIA_CACHE_DIR").ok();
        let custom = std::env::temp_dir().join("pvlook-custom-cache-test");
        std::env::set_var("POT_MEDIA_CACHE_DIR", &custom);
        assert_eq!(media_cache_dir(), custom);
        std::env::remove_var("POT_MEDIA_CACHE_DIR");
        assert!(media_cache_dir().ends_with("media-cache"));
        if let Some(v) = prev {
            std::env::set_var("POT_MEDIA_CACHE_DIR", v);
        }
        assert_eq!(cache_limit_mb_from_value(Some("512")), 512);
        assert_eq!(cache_limit_mb_from_value(Some(" 64 ")), 64);
        assert_eq!(cache_limit_mb_from_value(Some("0")), 2048);
        assert_eq!(cache_limit_mb_from_value(Some("-1")), 2048);
        assert_eq!(cache_limit_mb_from_value(Some("abc")), 2048);
        assert_eq!(cache_limit_mb_from_value(None), 2048);
    }

    #[cfg(windows)]
    #[test]
    fn prune_media_cache_quota_and_skips() {
        let dir = std::env::temp_dir().join(format!("pvlook-prune-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mk = |name: &str, size: usize, secs: u64| {
            let p = dir.join(name);
            std::fs::write(&p, vec![0u8; size]).unwrap();
            set_file_mtime(&p, secs);
            p
        };
        let old1 = mk("old1.mp4", 100, 7200);
        let old2 = mk("old2.mp4", 100, 5400);
        let mid = mk("mid.mp4", 100, 3600);
        let fresh = mk("fresh.mp4", 100, 60);
        let kept = mk("kept.mp4", 100, 7200);
        let seek = mk("seek-1-1.mp4", 100, 7200);
        let part = mk("x.part.mp4", 100, 7200);
        let mut keep = HashSet::new();
        keep.insert(stream_key(&kept.to_string_lossy()));
        /* 总量 700；上限 250：fresh/kept/seek/part 跳过；old1/old2/mid 按 mtime 旧→新删除，删完剩余 400 */
        let r = prune_media_cache(&dir, 250, &keep);
        assert_eq!(r.removed, 3, "{:?}", r);
        assert_eq!(r.freed_bytes, 300);
        assert_eq!(r.remaining_bytes, 200, "total/remaining 只统计媒体文件（不含 seek/.part/sidecar）");
        assert_eq!(r.skipped, 4);
        assert!(!old1.exists() && !old2.exists() && !mid.exists());
        assert!(fresh.exists() && kept.exists() && seek.exists() && part.exists());
        /* 未超限不删 */
        let only = mk("only.mp4", 100, 7200);
        let r2 = prune_media_cache(&dir, 10_000, &keep);
        assert_eq!(r2.removed, 0, "{:?}", r2);
        assert!(only.exists());
        let _ = std::fs::remove_dir_all(&dir);

        /* 删除失败跳过（只读文件），继续删下一个 */
        let dir2 = std::env::temp_dir().join(format!("pvlook-prune-fail-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir2);
        std::fs::create_dir_all(&dir2).unwrap();
        let ro = dir2.join("ro.mp4");
        std::fs::write(&ro, vec![0u8; 100]).unwrap();
        set_file_mtime(&ro, 9000);
        /* 以 share_mode(0) 独占打开，使 remove_file 失败（共享冲突），验证跳过并继续 */
        let lock = {
            use std::os::windows::fs::OpenOptionsExt;
            std::fs::OpenOptions::new().read(true).share_mode(0).open(&ro).unwrap()
        };
        let next = dir2.join("next.mp4");
        std::fs::write(&next, vec![0u8; 100]).unwrap();
        set_file_mtime(&next, 8000);
        let fresh2 = dir2.join("fresh.mp4");
        std::fs::write(&fresh2, vec![0u8; 100]).unwrap();
        set_file_mtime(&fresh2, 30);
        let r3 = prune_media_cache(&dir2, 100, &HashSet::new());
        assert_eq!(r3.removed, 1, "{:?}", r3);
        assert!(r3.skipped >= 2, "{:?}", r3);
        assert!(ro.exists(), "locked file removal fails and should be skipped");
        assert!(!next.exists());
        assert!(fresh2.exists());
        drop(lock);
        let _ = std::fs::remove_dir_all(&dir2);
    }

    #[test]
    fn plan_job_evictions_bounds_jobs_table() {
        let entries: Vec<(u32, bool, bool)> = (1..=70u32).map(|id| (id, false, false)).collect();
        let ev = plan_job_evictions(&entries, 64);
        assert_eq!(ev, vec![1, 2, 3, 4, 5, 6]);
        assert!(!ev.contains(&70), "保留最近完成的任务");
        let mixed: Vec<(u32, bool, bool)> = (1..=70u32).map(|id| (id, id <= 5, false)).collect();
        let ev2 = plan_job_evictions(&mixed, 64);
        assert_eq!(ev2, vec![6, 7, 8, 9, 10, 11]);
        let streaming: Vec<(u32, bool, bool)> = (1..=66u32).map(|id| (id, false, id <= 2)).collect();
        let ev3 = plan_job_evictions(&streaming, 64);
        assert_eq!(ev3, vec![3, 4]);
        assert!(plan_job_evictions(&[(1, false, false), (2, true, false)], 1).is_empty());
        assert!(plan_job_evictions(&[(1, true, false), (2, true, false), (3, true, false)], 2).is_empty());
        assert!(plan_job_evictions(&[(1, false, false)], 64).is_empty());
    }

    static ENV_LOCK_V: Mutex<()> = Mutex::new(());

    #[test]
    fn sidecar_cache_hit_states_and_orphan_cleanup() {
        let dir = std::env::temp_dir().join(format!("pvlook-sidecar-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("abc.mp4");
        std::fs::write(&p, b"partial").unwrap();
        /* 无 sidecar：不命中 */
        assert_eq!(cache_hit_state(&p, "remux"), CacheHit::Incomplete);
        assert!(!cache_is_complete(&p, None));
        /* 正确 sidecar：命中 */
        write_cache_sidecar(&p, "transcode").unwrap();
        assert!(sidecar_path(&p).exists());
        assert_eq!(cache_hit_state(&p, "transcode"), CacheHit::Valid);
        assert!(cache_is_complete(&p, None));
        /* mode 不符：不命中 */
        assert!(!cache_is_complete(&p, Some("remux")));
        assert_eq!(cache_hit_state(&p, "remux"), CacheHit::Incomplete);
        /* size 不符：不命中 */
        std::fs::write(&p, b"partial-changed-size").unwrap();
        assert_eq!(cache_hit_state(&p, "transcode"), CacheHit::Incomplete);
        write_cache_sidecar(&p, "transcode").unwrap();
        assert_eq!(cache_hit_state(&p, "transcode"), CacheHit::Valid);
        /* 文件不存在：Missing */
        assert_eq!(cache_hit_state(&dir.join("none.mp4"), "remux"), CacheHit::Missing);

        /* 孤儿清理：无 sidecar 媒体、孤立 .done 删除；有效缓存、keep、seek-.part 保留 */
        let orphan = dir.join("orphan.mp4");
        std::fs::write(&orphan, b"x").unwrap();
        let keep_file = dir.join("keep.mp4");
        std::fs::write(&keep_file, b"x").unwrap();
        let stray_done = dir.join("stray.done");
        std::fs::write(&stray_done, b"size=1").unwrap();
        let seek = dir.join("seek-1-1.mp4");
        std::fs::write(&seek, b"x").unwrap();
        let part = dir.join("x.part.mp4");
        std::fs::write(&part, b"x").unwrap();
        let mut keep = HashSet::new();
        keep.insert(stream_key(&keep_file.to_string_lossy()));
        let removed = cleanup_orphan_cache_dir(&dir, &keep);
        assert!(removed >= 2, "expected orphan + stray.done removed, got {}", removed);
        assert!(!orphan.exists());
        assert!(!stray_done.exists());
        assert!(keep_file.exists(), "keep set protected");
        assert!(seek.exists() && part.exists(), "seek/part skipped");
        assert!(p.exists() && sidecar_path(&p).exists(), "valid cache kept");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prune_removes_sidecar_with_media_and_counts_size() {
        let dir = std::env::temp_dir().join(format!("pvlook-prune-sidecar-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.mp4");
        std::fs::write(&a, vec![0u8; 100]).unwrap();
        write_cache_sidecar(&a, "remux").unwrap();
        let sc_size = std::fs::metadata(sidecar_path(&a)).unwrap().len();
        #[cfg(windows)]
        set_file_mtime(&a, 7200);
        #[cfg(windows)]
        set_file_mtime(&sidecar_path(&a), 7200);
        let r = prune_media_cache(&dir, 50, &HashSet::new());
        assert!(!a.exists(), "media removed");
        assert!(!sidecar_path(&a).exists(), "sidecar removed together with media");
        assert_eq!(r.removed, 1, "{:?}", r);
        assert_eq!(r.freed_bytes, 100 + sc_size, "{:?}", r);
        assert_eq!(r.remaining_bytes, 0, "{:?}", r);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn timeout_runner_and_job_timeout_clamps() {
        /* 通用超时：cmd /C ping 挂起 150ms 后被 kill（不依赖 ffmpeg） */
        #[cfg(windows)]
        {
            let mut cmd = Command::new("ping.exe");
            cmd.args(["-n", "30", "127.0.0.1"]);
            no_window(&mut cmd);
            let t0 = std::time::Instant::now();
            let r = run_capture_timeout(cmd, std::time::Duration::from_millis(150), "测试超时已中止", "测试程序");
            assert!(r.is_err(), "hanging command should time out");
            let msg = r.err().unwrap();
            assert!(msg.contains("测试超时已中止"), "{}", msg);
            assert!(t0.elapsed() < std::time::Duration::from_secs(5), "must return promptly after kill");
        }
        let _g = ENV_LOCK_V.lock().unwrap_or_else(|e| e.into_inner());
        let saved_probe = std::env::var("POT_PROBE_TIMEOUT_MS").ok();
        let saved_job = std::env::var("POT_JOB_TIMEOUT_MS").ok();
        std::env::set_var("POT_PROBE_TIMEOUT_MS", "100");
        assert_eq!(probe_timeout().as_millis(), 1000, "probe timeout clamps min 1000ms");
        std::env::set_var("POT_PROBE_TIMEOUT_MS", "9999999");
        assert_eq!(probe_timeout().as_millis(), 120000, "probe timeout clamps max 120000ms");
        std::env::remove_var("POT_PROBE_TIMEOUT_MS");
        assert_eq!(probe_timeout().as_millis(), 15000, "probe timeout default 15s");
        assert_eq!(extract_timeout().as_millis(), 30000, "extract timeout default 30s");
        assert_eq!(job_total_timeout(0).as_millis(), 15 * 60 * 1000, "job timeout min 15min");
        assert_eq!(job_total_timeout(600_000).as_millis(), (600_000u128) * 30, "slow job scaled duration*30");
        std::env::set_var("POT_JOB_TIMEOUT_MS", "5000");
        assert_eq!(job_total_timeout(0).as_millis(), 5000, "POT_JOB_TIMEOUT_MS override");
        std::env::remove_var("POT_JOB_TIMEOUT_MS");
        if let Some(v) = saved_probe { std::env::set_var("POT_PROBE_TIMEOUT_MS", v); }
        if let Some(v) = saved_job { std::env::set_var("POT_JOB_TIMEOUT_MS", v); }
    }

    #[test]
    fn prune_excludes_sidecars_from_total_and_avoids_overdelete() {
        let dir = std::env::temp_dir().join(format!("pvlook-prune-total-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mk = |name: &str, size: usize, secs: u64| {
            let p = dir.join(name);
            std::fs::write(&p, vec![0u8; size]).unwrap();
            #[cfg(windows)]
            set_file_mtime(&p, secs);
            p
        };
        let a = mk("a.mp4", 400, 7200);
        write_cache_sidecar(&a, "remux").unwrap();
        let b = mk("b.mp4", 400, 5400);
        write_cache_sidecar(&b, "remux").unwrap();
        let sc_a = std::fs::metadata(sidecar_path(&a)).unwrap().len();
        /* 只有媒体计入配额：800 > 700 → 删最旧的 a（400）后剩余 400 ≤ 700，不能多删 b */
        let r = prune_media_cache(&dir, 700, &HashSet::new());
        assert_eq!(r.removed, 1, "{:?}", r);
        assert_eq!(r.remaining_bytes, 400, "{:?}", r);
        assert_eq!(r.freed_bytes, 400 + sc_a, "freed 含 sidecar 实际释放: {:?}", r);
        assert!(!a.exists() && !sidecar_path(&a).exists());
        assert!(b.exists() && sidecar_path(&b).exists(), "不能多删第二个媒体");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn prepare_reuses_running_job_and_streaming_unregisters_once() {
        let _g = ENV_LOCK_V.lock().unwrap_or_else(|e| e.into_inner());
        let prev = std::env::var("POT_MEDIA_CACHE_DIR").ok();
        let dir = std::env::temp_dir().join(format!("pvlook-prepare-reuse-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("POT_MEDIA_CACHE_DIR", &dir);
        let src = dir.join("input.mkv");
        std::fs::write(&src, b"fake media").unwrap();
        let md = std::fs::metadata(&src).unwrap();
        let mtime_ms = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs_f64() * 1000.0).unwrap_or(0.0);
        let key = cache_key(&src.to_string_lossy(), mtime_ms, md.len(), "remux-mp4");
        let out_path = media_cache_dir().join(format!("{}.mp4", key));
        let make_job = |id: u32, streaming: bool| Arc::new(Job {
            id,
            mode: "remux".into(),
            out_path: out_path.clone(),
            state: Mutex::new(JobState { state: "running".into(), progress: 0.0, error: None }),
            child: Mutex::new(None),
            cancelled: AtomicBool::new(false),
            streaming: AtomicBool::new(streaming),
            stream_ready: AtomicBool::new(false),
            out_time_us: AtomicU64::new(0),
            fallback: AtomicBool::new(false),
            kill_reason: Mutex::new(None),
            hwdec: Mutex::new("pending".into()),
        });
        let fake_id = 987_654u32;
        let fake = make_job(fake_id, true);
        let len_before = {
            let mut map = jobs().lock().unwrap_or_else(|e| e.into_inner());
            map.insert(fake_id, fake.clone());
            map.len()
        };
        let r = prepare(&src.to_string_lossy(), "remux", "h264", "aac", 1000, 0.0);
        assert_eq!(r["ok"], true, "{}", r);
        assert_eq!(r["cached"], false, "{}", r);
        assert_eq!(r["jobId"], fake_id, "must reuse running job for same out_path: {}", r);
        assert_eq!(r["state"], "running");
        assert_eq!(r["streaming"], true);
        assert_eq!(jobs().lock().unwrap_or_else(|e| e.into_inner()).len(), len_before, "no new job spawned");
        /* 取消旧任务 → 单次 remove；新任务重新 add 同路径后，旧任务收尾不得误删 */
        add_streaming(&out_path);
        assert!(is_streaming_path(&out_path.to_string_lossy()));
        cancel(fake_id);
        assert!(!is_streaming_path(&out_path.to_string_lossy()), "cancel unregisters once");
        let new_job = make_job(987_655, true);
        add_streaming(&out_path);
        assert!(is_streaming_path(&out_path.to_string_lossy()));
        unregister_streaming(&fake); // 旧 job streaming 已被 cancel swap 为 false → 不再 remove
        assert!(is_streaming_path(&out_path.to_string_lossy()), "old job cleanup must not remove new job streaming registration");
        unregister_streaming(&new_job);
        assert!(!is_streaming_path(&out_path.to_string_lossy()));
        jobs().lock().unwrap_or_else(|e| e.into_inner()).remove(&fake_id);
        std::env::remove_var("POT_MEDIA_CACHE_DIR");
        if let Some(v) = prev { std::env::set_var("POT_MEDIA_CACHE_DIR", v); }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sidecar_tmp_names_unique_and_cleaned() {
        let dir = std::env::temp_dir().join(format!("pvlook-sidecar-tmp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let p = dir.join("abc.mp4");
        std::fs::write(&p, b"data").unwrap();
        let t1 = sidecar_tmp_path(&p);
        let t2 = sidecar_tmp_path(&p);
        assert_ne!(t1, t2, "tmp names must be unique");
        let n1 = t1.file_name().unwrap().to_string_lossy().to_string();
        assert!(n1.contains(&std::process::id().to_string()), "tmp includes pid: {}", n1);
        assert!(n1.ends_with(".tmp"));
        write_cache_sidecar(&p, "remux").unwrap();
        assert!(sidecar_path(&p).exists());
        for ent in std::fs::read_dir(&dir).unwrap().flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            assert!(!name.ends_with(".tmp"), "own tmp must be cleaned: {}", name);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }


    #[test]
    fn cleanup_seek_temps_removes_seek_media_and_sidecar() {
        let _g = ENV_LOCK_V.lock().unwrap_or_else(|e| e.into_inner());
        let prev = std::env::var("POT_MEDIA_CACHE_DIR").ok();
        let dir = std::env::temp_dir().join(format!("pvlook-seek-clean-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("POT_MEDIA_CACHE_DIR", &dir);
        let seek = dir.join("seek-123-1.mp4");
        std::fs::write(&seek, b"x").unwrap();
        write_cache_sidecar(&seek, "remux").unwrap();
        let normal = dir.join("abc.mp4");
        std::fs::write(&normal, b"y").unwrap();
        write_cache_sidecar(&normal, "remux").unwrap();
        cleanup_seek_temps();
        assert!(!seek.exists(), "seek temp removed");
        assert!(!sidecar_path(&seek).exists(), "seek sidecar removed");
        assert!(normal.exists() && sidecar_path(&normal).exists(), "normal cache kept");
        std::env::remove_var("POT_MEDIA_CACHE_DIR");
        if let Some(v) = prev { std::env::set_var("POT_MEDIA_CACHE_DIR", v); }
        let _ = std::fs::remove_dir_all(&dir);
    }


    #[test]
    fn transcode_args_hwaccel_position() {
        let out = Path::new("out.mp4");
        let hw = transcode_args_full("h264_nvenc", "in.mkv", out, true, true, 0, 0.0, "aac", false, Some("d3d11va"));
        let i_pos = hw.iter().position(|x| x == "-i").expect("has -i");
        let h_pos = hw.iter().position(|x| x == "-hwaccel").expect("has -hwaccel");
        assert!(h_pos < i_pos, "-hwaccel must be before -i: {:?}", hw);
        assert_eq!(hw[h_pos + 1], "d3d11va");
        assert!(!hw.iter().any(|x| x.contains("hwaccel_output_format")), "must not set hwaccel_output_format");
        let soft = transcode_args_full("h264_nvenc", "in.mkv", out, true, true, 0, 0.0, "aac", false, None);
        assert!(!soft.iter().any(|x| x == "-hwaccel"), "software args must not contain -hwaccel");
        let hw_ts = transcode_args_full("libx264", "in.ts", out, true, true, 500, 1.5, "aac", true, Some("cuda"));
        let i_ts = hw_ts.iter().position(|x| x == "-i").unwrap();
        let h_ts = hw_ts.iter().position(|x| x == "-hwaccel").unwrap();
        assert!(h_ts < i_ts && hw_ts[h_ts + 1] == "cuda");
        // 编码器与滤镜保持原样（仍含 scale 滤镜、无 hwupload 等）
        assert!(hw.iter().any(|x| x == "-c:v") && hw.iter().any(|x| x.contains("scale=trunc")));
    }

    #[test]
    fn hwdec_pref_parse_and_candidate_filter() {
        assert_eq!(parse_hwdec_pref(None), HwdecPref::Auto);
        assert_eq!(parse_hwdec_pref(Some("")), HwdecPref::Auto);
        assert_eq!(parse_hwdec_pref(Some(" AUTO ")), HwdecPref::Auto);
        for v in ["0", "off", "OFF", "none", "software", " software "] {
            assert_eq!(parse_hwdec_pref(Some(v)), HwdecPref::Disabled, "{}", v);
        }
        assert_eq!(parse_hwdec_pref(Some("d3d11va")), HwdecPref::Only("d3d11va".into()));
        assert_eq!(parse_hwdec_pref(Some("Bogus")), HwdecPref::Only("bogus".into()));
        let sup: Vec<String> = ["vaapi", "dxva2", "cuda", "qsv", "d3d11va", "amf"].iter().map(|s| s.to_string()).collect();
        assert_eq!(filter_hwdec_candidates(&sup, &HwdecPref::Auto), vec!["d3d11va", "cuda", "qsv", "dxva2"]);
        assert!(filter_hwdec_candidates(&sup, &HwdecPref::Disabled).is_empty());
        assert_eq!(filter_hwdec_candidates(&sup, &HwdecPref::Only("cuda".into())), vec!["cuda"]);
        assert!(filter_hwdec_candidates(&sup, &HwdecPref::Only("bogus".into())).is_empty());
        let parsed = parse_hwaccels_output("Hardware acceleration methods:\nvaapi\ndxva2\ncuda\nqsv\nd3d11va\n");
        assert_eq!(parsed, vec!["vaapi", "dxva2", "cuda", "qsv", "d3d11va"]);
        // 禁用时探测不执行外部程序（用不存在的 exe 也安全返回空）
        assert!(probe_hwdec_candidates(Path::new("Z:\\no-such-ffmpeg.exe"), &HwdecPref::Disabled).is_empty());
    }

    #[test]
    fn run_transcode_plan_hw_then_single_soft_retry() {
        let mut calls: Vec<(String, Option<String>)> = Vec::new();
        let r = run_transcode_plan(&["h264_nvenc", "libx264"], Some("d3d11va"), &|| false, &|| false, |enc, hw| {
            calls.push((enc.to_string(), hw.map(|s| s.to_string())));
            Ok(())
        });
        assert_eq!(r.unwrap(), ("d3d11va".to_string(), None));
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].1.as_deref(), Some("d3d11va"));

        /* 硬解失败 → 同一编码器软解重试一次成功 */
        let mut calls: Vec<(String, Option<String>)> = Vec::new();
        let r = run_transcode_plan(&["h264_nvenc", "libx264"], Some("cuda"), &|| false, &|| false, |enc, hw| {
            calls.push((enc.to_string(), hw.map(|s| s.to_string())));
            if hw.is_some() { Err("decode failed".into()) } else { Ok(()) }
        });
        let (dec, hw_fail) = r.unwrap();
        assert_eq!(dec, "software");
        assert_eq!(hw_fail.unwrap().0, "cuda");
        assert_eq!(calls, vec![
            ("h264_nvenc".to_string(), Some("cuda".to_string())),
            ("h264_nvenc".to_string(), None),
        ]);

        /* 硬解失败、同编码器软解也失败 → 下一编码器软解成功；硬解只尝试一次 */
        let mut calls: Vec<(String, Option<String>)> = Vec::new();
        let r = run_transcode_plan(&["h264_nvenc", "h264_qsv", "libx264"], Some("d3d11va"), &|| false, &|| false, |enc, hw| {
            calls.push((enc.to_string(), hw.map(|s| s.to_string())));
            if enc == "h264_nvenc" { Err("nvenc fail".into()) } else { Ok(()) }
        });
        let (dec, hw_fail) = r.unwrap();
        assert_eq!(dec, "software");
        assert_eq!(hw_fail.unwrap().0, "d3d11va");
        assert_eq!(calls.len(), 3);
        assert_eq!(calls.iter().filter(|c| c.1.is_some()).count(), 1, "hw attempted only once per job");
        assert_eq!(calls[2], ("h264_qsv".to_string(), None));

        /* 无硬解候选：直接软解 */
        let mut calls = 0;
        let r = run_transcode_plan(&["libx264"], None, &|| false, &|| false, |_enc, hw| {
            calls += 1;
            assert!(hw.is_none());
            Ok(())
        });
        assert_eq!(r.unwrap(), ("software".to_string(), None));
        assert_eq!(calls, 1);

        /* 取消/kill 导致硬解失败：不再软解重试 */
        let cancelled = std::cell::Cell::new(false);
        let mut calls = 0;
        let r = run_transcode_plan(&["h264_nvenc", "libx264"], Some("cuda"), &|| cancelled.get(), &|| false, |_enc, _hw| {
            calls += 1;
            cancelled.set(true);
            Err("killed".into())
        });
        assert!(r.is_err());
        assert_eq!(calls, 1, "no soft retry after cancel");
    }

    #[test]
    fn note_hwdec_failure_removes_candidate_after_two() {
        let _g = ENV_LOCK_V.lock().unwrap_or_else(|e| e.into_inner());
        {
            let mut g = hwdec_cache().lock().unwrap_or_else(|e| e.into_inner());
            *g = Some(vec!["d3d11va".into(), "cuda".into()]);
        }
        if let Some(m) = HWDEC_FAILS.get() {
            m.lock().unwrap_or_else(|e| e.into_inner()).clear();
        }
        assert!(!note_hwdec_failure("d3d11va", "first failure"));
        {
            let g = hwdec_cache().lock().unwrap_or_else(|e| e.into_inner());
            assert_eq!(g.as_ref().unwrap(), &vec!["d3d11va".to_string(), "cuda".to_string()], "still present after 1 failure");
        }
        assert!(note_hwdec_failure("d3d11va", "second failure"), "removed after 2 failures");
        {
            let g = hwdec_cache().lock().unwrap_or_else(|e| e.into_inner());
            assert_eq!(g.as_ref().unwrap(), &vec!["cuda".to_string()]);
        }
        let _ = note_hwdec_failure("d3d11va", "third failure after removal");
        {
            let mut g = hwdec_cache().lock().unwrap_or_else(|e| e.into_inner());
            *g = None;
        }
        if let Some(m) = HWDEC_FAILS.get() {
            m.lock().unwrap_or_else(|e| e.into_inner()).clear();
        }
    }

    #[test]
    fn job_status_reports_hwdec_field() {
        let id = 777_001u32;
        let job = Arc::new(Job {
            id,
            mode: "transcode".into(),
            out_path: std::env::temp_dir().join("dummy-hwdec-status.mp4"),
            state: Mutex::new(JobState { state: "done".into(), progress: 1.0, error: None }),
            child: Mutex::new(None),
            cancelled: AtomicBool::new(false),
            streaming: AtomicBool::new(false),
            stream_ready: AtomicBool::new(true),
            out_time_us: AtomicU64::new(0),
            fallback: AtomicBool::new(false),
            kill_reason: Mutex::new(None),
            hwdec: Mutex::new("d3d11va".into()),
        });
        jobs().lock().unwrap_or_else(|e| e.into_inner()).insert(id, job);
        let st = job_status(id);
        assert_eq!(st["ok"], true);
        assert_eq!(st["hwdec"], "d3d11va");
        assert_eq!(st["state"], "done");
        jobs().lock().unwrap_or_else(|e| e.into_inner()).remove(&id);
    }

    #[test]
    fn hwdec_hint_is_non_blocking_and_mode_aware() {
        let _g = ENV_LOCK_V.lock().unwrap_or_else(|e| e.into_inner());
        let prev = std::env::var("POT_HWDEC").ok();
        {
            let mut g = hwdec_cache().lock().unwrap_or_else(|e| e.into_inner());
            *g = None;
        }
        std::env::set_var("POT_HWDEC", "0");
        assert_eq!(hwdec_hint("transcode"), "software");
        std::env::remove_var("POT_HWDEC");
        assert_eq!(hwdec_hint("transcode"), "auto", "未探测时不等待，返回 auto");
        assert_eq!(hwdec_hint("remux"), "software");
        assert_eq!(hwdec_hint("audio"), "software");
        {
            let mut g = hwdec_cache().lock().unwrap_or_else(|e| e.into_inner());
            *g = Some(vec!["d3d11va".into(), "cuda".into()]);
        }
        assert_eq!(hwdec_hint("transcode"), "d3d11va");
        {
            let mut g = hwdec_cache().lock().unwrap_or_else(|e| e.into_inner());
            *g = Some(Vec::new());
        }
        assert_eq!(hwdec_hint("transcode"), "software", "probed empty → software");
        {
            let mut g = hwdec_cache().lock().unwrap_or_else(|e| e.into_inner());
            *g = None;
        }
        if let Some(v) = prev {
            std::env::set_var("POT_HWDEC", v);
        }
    }

}
