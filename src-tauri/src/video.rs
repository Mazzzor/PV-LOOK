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

fn run_ffmpeg_probe(exe: &Path, path: &str) -> std::io::Result<std::process::Output> {
    let mut cmd = Command::new(exe);
    cmd.args(["-hide_banner", "-nostdin", "-i"]);
    cmd.arg(path);
    cmd.stdin(Stdio::null());
    no_window(&mut cmd);
    cmd.output()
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
            info.error = Some(format!("无法运行内置解码器：{}", e));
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
}

static JOBS: OnceLock<Mutex<HashMap<u32, Arc<Job>>>> = OnceLock::new();
static NEXT_ID: AtomicU32 = AtomicU32::new(1);
static STREAMING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn jobs() -> &'static Mutex<HashMap<u32, Arc<Job>>> {
    JOBS.get_or_init(|| Mutex::new(HashMap::new()))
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
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::null());
    no_window(&mut cmd);
    matches!(cmd.status(), Ok(s) if s.success())
}

fn encoder_candidates(exe: &Path) -> Vec<&'static str> {
    static CACHE: OnceLock<Mutex<Option<Vec<&'static str>>>> = OnceLock::new();
    let m = CACHE.get_or_init(|| Mutex::new(None));
    let mut g = m.lock().unwrap();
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

/// 视频转码参数：
/// - 硬件 H.264：nvenc `p1 + tune ll + rc vbr + cq 23 + g 30`（低延迟、1 秒关键帧、首片段快出）；qsv/amf 类似低延迟档
/// - CPU 回退 libx264：`veryfast + crf 23 + bf 0 + g 30`（无 B 帧保证分片时间戳顺序、与源 SSIM≈0.993）
/// - 音频：源为 AAC/MP3 时直接 `-c:a copy`（不重编码）；其它源转 AAC 160k
/// - 流式：`-movflags frag_keyframe+empty_moov+default_base_moof`（分片 MP4，首片段可播）
fn transcode_args(enc: &str, input: &str, out_part: &Path, audio_copy: bool, streaming: bool) -> Vec<String> {
    transcode_args_full(enc, input, out_part, audio_copy, streaming, 0, 0.0, "", false)
}

/// 转码参数：`-ss` 放在 -i 之前（输入端快速定位）；`start_seconds` 用于归一化 MPEG-TS 的起始 PTS 偏移；
/// TS 里的 AAC 为 ADTS，拷贝进 MP4 需 `aac_adtstoasc`，mp2/ac3 等重编码为 AAC。
#[allow(clippy::too_many_arguments)]
fn transcode_args_full(enc: &str, input: &str, out_part: &Path, audio_copy: bool, streaming: bool, seek_ms: u64, start_seconds: f64, audio_codec: &str, input_is_ts: bool) -> Vec<String> {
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
    });
    jobs().lock().unwrap().insert(id, job.clone());
    let job2 = job.clone();
    // 流式任务在返回 jobId 之前就同步登记，保证前端立刻请求流式 URL 时不会误走普通文件分支
    if streaming {
        let _ = std::fs::remove_file(&out_path);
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
                if streaming {
                    remove_streaming(&out_path);
                }
                let mut st = job2.state.lock().unwrap();
                st.state = "error".into();
                st.error = Some(e);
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
            *job.child.lock().unwrap() = Some(child);
            let err_buf = Arc::new(Mutex::new(String::new()));
            let eb = err_buf.clone();
            let err_thread = std::thread::spawn(move || {
                if let Some(mut se) = stderr {
                    let mut s = String::new();
                    let _ = se.read_to_string(&mut s);
                    *eb.lock().unwrap() = s;
                }
            });
            if let Some(so) = stdout {
                let mut rd = BufReader::new(so);
                let mut line = String::new();
                while rd.read_line(&mut line).unwrap_or(0) > 0 {
                    let l = line.trim();
                    if let Some(v) = l.strip_prefix("out_time_us=").or_else(|| l.strip_prefix("out_time_ms=")) {
                        if let Ok(us) = v.parse::<i64>() {
                            if us >= 0 {
                                let us = us as u64;
                                let prev = job.out_time_us.fetch_max(us, Ordering::SeqCst);
                                let cur = prev.max(us);
                                if duration_ms > 0 {
                                    let p = (us as f64 / 1000.0 / duration_ms as f64).clamp(0.0, 1.0);
                                    let mut st = job.state.lock().unwrap();
                                    if p > st.progress {
                                        st.progress = p;
                                    }
                                }
                                // 首片段就绪判定：已产出 ≥0.25 秒内容且文件已超过初始化段大小
                                if job.streaming.load(Ordering::SeqCst) && !job.stream_ready.load(Ordering::SeqCst) && cur >= 250_000 {
                                    let sz = std::fs::metadata(&job.out_path).map(|m| m.len()).unwrap_or(0);
                                    if sz >= 8192 {
                                        job.stream_ready.store(true, Ordering::SeqCst);
                                    }
                                }
                            }
                        }
                    } else if l == "progress=end" {
                        let mut st = job.state.lock().unwrap();
                        st.progress = 1.0;
                    }
                    line.clear();
                }
            }
            let status = {
                let mut guard = job.child.lock().unwrap();
                match guard.as_mut() {
                    Some(c) => c.wait(),
                    None => Err(std::io::Error::new(std::io::ErrorKind::Other, "cancelled")),
                }
            };
            let _ = err_thread.join();
            *job.child.lock().unwrap() = None;
            match status {
                Ok(s) if s.success() => Ok(()),
                Ok(s) => {
                    let msg = err_buf.lock().unwrap().trim().lines().rev().take(2).collect::<Vec<_>>().join(" | ");
                    Err(format!("ffmpeg exit {}: {}", s.code().unwrap_or(-1), msg))
                }
                Err(e) => Err(format!("等待解码器失败：{}", e)),
            }
        };
        let lp = crate::fs_ops::long_path(&input);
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
                let _ = std::fs::remove_file(&part);
                job2.out_time_us.store(0, Ordering::SeqCst);
                {
                    let mut st = job2.state.lock().unwrap();
                    st.progress = 0.0;
                }
                job2.fallback.store(true, Ordering::SeqCst);
                for enc in encoder_candidates(&exe) {
                    if job2.cancelled.load(Ordering::SeqCst) {
                        break;
                    }
                    let args2 = transcode_args_full(enc, &lp, &part, audio_copy, streaming, seek_ms, start_seconds, &audio_codec, input_is_ts);
                    match run_one(args2, &job2) {
                        Ok(()) => {
                            last_err.clear();
                            break;
                        }
                        Err(e2) => {
                            last_err = format!("[{}] {}", enc, e2);
                            if enc == "libx264" {
                                break;
                            }
                        }
                    }
                }
            }
        } else {
            let candidates = encoder_candidates(&exe);
            for enc in candidates {
                if job2.cancelled.load(Ordering::SeqCst) {
                    break;
                }
                if streaming {
                    let _ = std::fs::remove_file(&part);
                } else {
                    let _ = std::fs::remove_file(&part);
                }
                job2.out_time_us.store(0, Ordering::SeqCst);
                let args = transcode_args_full(enc, &lp, &part, audio_copy, streaming, seek_ms, start_seconds, &audio_codec, input_is_ts);
                match run_one(args, &job2) {
                    Ok(()) => {
                        last_err.clear();
                        break;
                    }
                    Err(e) => {
                        last_err = format!("[{}] {}", enc, e);
                        if enc == "libx264" {
                            break;
                        }
                    }
                }
            }
        }
        // 结束：先注销流式登记（让 HTTP 流式响应读完剩余数据后收尾），再更新任务状态
        if streaming {
            remove_streaming(&out_path);
        }
        job2.streaming.store(false, Ordering::SeqCst);
        let mut st = job2.state.lock().unwrap();
        if job2.cancelled.load(Ordering::SeqCst) {
            let _ = std::fs::remove_file(&part);
            st.state = "cancelled".into();
            st.error = None;
            return;
        }
        let ok_file = part.exists() && std::fs::metadata(&part).map(|m| m.len() > 0).unwrap_or(false);
        if last_err.is_empty() && ok_file {
            if streaming {
                st.state = "done".into();
                st.progress = 1.0;
                st.error = None;
            } else {
                let _ = std::fs::remove_file(&out_path);
                match std::fs::rename(&part, &out_path) {
                    Ok(()) => {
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
            let _ = std::fs::remove_file(&part);
            st.state = "error".into();
            st.error = Some(if last_err.is_empty() {
                if mode == "audio" { "音频转换失败".into() } else { "转码失败".into() }
            } else if mode == "audio" {
                format!("音频转换失败：{}", last_err)
            } else {
                format!("视频转换失败：{}", last_err)
            });
        }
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
    let dir = base_cache_dir().join("media-cache");
    let out_path = dir.join(format!("{}.{}", key, out_ext));
    if let Ok(om) = std::fs::metadata(&out_path) {
        if om.is_file() && om.len() > 0 && !is_streaming_path(&out_path.to_string_lossy()) {
            return json!({ "ok": true, "cached": true, "jobId": 0, "mode": m, "outPath": out_path.to_string_lossy(), "state": "done", "streaming": streaming });
        }
    }
    let audio_copy = matches!(audio_codec.to_lowercase().as_str(), "aac" | "mp3");
    let input_is_ts = matches!(crate::natural::ext_of(path).as_str(), "ts" | "m2ts" | "mts");
    cleanup_seek_temps();
    let id = spawn_job(path.to_string(), m.to_string(), out_ext.to_string(), out_path.clone(), duration_ms, streaming, audio_copy, 0, if input_is_ts { start_seconds.max(0.0) } else { 0.0 }, audio_codec.to_string(), input_is_ts);
    json!({ "ok": true, "cached": false, "jobId": id, "mode": m, "outPath": out_path.to_string_lossy(), "state": "running", "streaming": streaming })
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
    let dir = base_cache_dir().join("media-cache");
    let _ = std::fs::create_dir_all(&dir);
    let seq = NEXT_SEEK.fetch_add(1, Ordering::SeqCst);
    let out_path = dir.join(format!("seek-{}-{}.{}", std::process::id(), seq, out_ext));
    let audio_copy = matches!(audio_codec.to_lowercase().as_str(), "aac" | "mp3");
    let input_is_ts = matches!(crate::natural::ext_of(path).as_str(), "ts" | "m2ts" | "mts");
    let remaining = duration_ms.saturating_sub(start_ms).max(1000);
    // 带 -ss 的输入定位会把输出时间戳归零，无需再叠加 output_ts_offset
    let id = spawn_job(path.to_string(), m.to_string(), out_ext.to_string(), out_path.clone(), remaining, true, audio_copy, start_ms, 0.0, audio_codec.to_string(), input_is_ts);
    json!({ "ok": true, "jobId": id, "mode": m, "outPath": out_path.to_string_lossy(), "state": "running", "streaming": true })
}

/// 清空媒体转码缓存（测试/设置里用；跳过仍在写入的流文件）
pub fn clear_cache() -> usize {
    let dir = base_cache_dir().join("media-cache");
    let mut n = 0usize;
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for ent in rd.flatten() {
            let p = ent.path();
            if ent.file_type().map(|t| t.is_file()).unwrap_or(false) && !is_streaming_path(&p.to_string_lossy()) {
                if std::fs::remove_file(&p).is_ok() {
                    n += 1;
                }
            }
        }
    }
    n
}

/// 清理遗留的 seek-* 临时流文件（跳过仍在写入的）
pub fn cleanup_seek_temps() {
    let dir = base_cache_dir().join("media-cache");
    if let Ok(rd) = std::fs::read_dir(&dir) {
        for ent in rd.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            if name.starts_with("seek-") && name.ends_with(".mp4") {
                let p = ent.path();
                if !is_streaming_path(&p.to_string_lossy()) {
                    let _ = std::fs::remove_file(&p);
                }
            }
        }
    }
}

pub fn job_status(id: u32) -> Value {
    let map = jobs().lock().unwrap();
    match map.get(&id) {
        Some(job) => {
            let st = job.state.lock().unwrap();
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
                "error": st.error,
            })
        }
        None => json!({ "ok": false, "state": "missing", "error": "任务不存在" }),
    }
}

pub fn cancel(id: u32) {
    let map = jobs().lock().unwrap();
    if let Some(job) = map.get(&id) {
        job.cancelled.store(true, Ordering::SeqCst);
        if let Some(child) = job.child.lock().unwrap().as_mut() {
            let _ = child.kill();
        }
        let mut st = job.state.lock().unwrap();
        if st.state == "running" {
            st.state = "cancelled".into();
        }
        drop(st);
        if job.streaming.load(Ordering::SeqCst) {
            remove_streaming(&job.out_path);
        }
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
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    no_window(&mut cmd);
    match cmd.output() {
        Ok(out) => {
            if out.status.success() && !out.stdout.is_empty() {
                json!({ "ok": true, "format": "srt", "text": decode_text(&out.stdout) })
            } else {
                let err = String::from_utf8_lossy(&out.stderr);
                json!({ "ok": false, "error": format!("无法提取内嵌字幕：{}", err.trim().lines().last().unwrap_or("未知错误")) })
            }
        }
        Err(e) => json!({ "ok": false, "error": format!("无法运行内置解码器：{}", e) }),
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
        let nv = transcode_args_full("h264_nvenc", "in.mp4", out, true, true, 0, 0.0, "aac", false).join(" ");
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
        let old = transcode_args_full("h264_nvenc", "in.mp4", out, true, false, 0, 0.0, "mp3", false).join(" ");
        assert!(old.contains("+faststart"), "{}", old);
        assert!(old.contains("-c:a copy"), "{}", old);
        // 未知/空音频编码一律重编码 AAC
        let unknown = transcode_args_full("libx264", "in.mp4", out, true, true, 0, 0.0, "", false).join(" ");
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
        let d = transcode_args_full("libx264", "in.ts", out, true, true, 0, 1.5, "aac", true).join(" ");
        assert!(d.contains("aac_adtstoasc"), "{}", d);
        assert!(d.contains("-output_ts_offset -1.500"), "{}", d);
        let e = transcode_args_full("libx264", "in.ts", out, true, true, 0, 0.0, "ac3", true).join(" ");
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
}
