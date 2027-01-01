//! 原生 mpv 播放内核：内嵌 mpv 资源、Win32 子窗口嵌入、named-pipe JSON IPC、状态缓存。
use serde_json::{json, Value};
use std::ffi::c_void;
use tauri::Manager;
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const MPV_VER: &str = "v0.42.0-269-gafd386480";
static MPV_ZST: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/mpv.zst"));
static MPV_DLL_ZST: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/mpv_dll.zst"));
static MPV_FONTS_ZST: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/mpv_fonts.zst"));

fn embedded_ok() -> bool {
    option_env!("POT_MPV_EMBEDDED").unwrap_or("0") == "1" && !MPV_ZST.is_empty()
}
fn mpv_hash() -> &'static str { option_env!("POT_MPV_HASH").unwrap_or("00000000") }
fn expected_size() -> u64 { option_env!("POT_MPV_SIZE").and_then(|s| s.parse::<u64>().ok()).unwrap_or(0) }

fn no_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
}

fn decompress_to(zst: &[u8], dest: &Path) -> Result<(), String> {
    if let Some(dir) = dest.parent() { std::fs::create_dir_all(dir).map_err(|e| format!("创建 mpv 目录失败：{}", e))?; }
    let tmp = dest.with_extension(format!("{}.tmp", std::process::id()));
    {
        let f = File::create(&tmp).map_err(|e| format!("写入 mpv 临时文件失败：{}", e))?;
        let mut w = std::io::BufWriter::new(f);
        let mut dec = zstd::stream::read::Decoder::new(zst).map_err(|e| format!("mpv 解压初始化失败：{}", e))?;
        std::io::copy(&mut dec, &mut w).map_err(|e| format!("mpv 解压失败：{}", e))?;
        w.flush().map_err(|e| format!("写入 mpv 失败：{}", e))?;
    }
    if dest.exists() { let _ = std::fs::remove_file(dest); }
    std::fs::rename(&tmp, dest).map_err(|e| format!("安装 mpv 失败：{}", e))?;
    Ok(())
}

/// 解析 mpv.exe 路径：POT_MPV_PATH 外置优先；否则懒解压内嵌资源到 LOCALAPPDATA\PVLOOK\bin\mpv-<ver>-<hash>
pub fn mpv_path() -> Result<PathBuf, String> {
    if let Ok(p) = std::env::var("POT_MPV_PATH") {
        if !p.trim().is_empty() {
            let pp = PathBuf::from(p.trim());
            if pp.is_file() { return Ok(pp); }
            return Err("POT_MPV_PATH 指向的 mpv.exe 不存在".into());
        }
    }
    if !embedded_ok() { return Err("未内置 mpv 内核（构建时缺少 vendor/mpv/mpv.exe）".into()); }
    let dir = crate::video::base_cache_dir().join("bin").join(format!("mpv-{}-{}", MPV_VER, mpv_hash()));
    let exe = dir.join("mpv.exe");
    let dll = dir.join("d3dcompiler_43.dll");
    let fonts = dir.join("mpv").join("fonts.conf");
    let want = expected_size();
    let ok_exe = std::fs::metadata(&exe).map(|m| m.is_file() && (want == 0 || m.len() == want)).unwrap_or(false);
    if !ok_exe {
        decompress_to(MPV_ZST, &exe)?;
        if let Ok(m) = std::fs::metadata(&exe) {
            if want > 0 && m.len() != want { let _ = std::fs::remove_file(&exe); return Err("mpv 解压后大小不匹配".into()); }
        }
    }
    if !dll.exists() || std::fs::metadata(&dll).map(|m| m.len() < 1000).unwrap_or(true) { decompress_to(MPV_DLL_ZST, &dll)?; }
    if !fonts.exists() || std::fs::metadata(&fonts).map(|m| m.len() < 50).unwrap_or(true) { decompress_to(MPV_FONTS_ZST, &fonts)?; }
    Ok(exe)
}

// ---------------------------------------------------------------- Win32 子窗口
#[cfg(windows)]
#[cfg(windows)]
mod win_ps {
    use std::ffi::c_void;
    #[repr(C)]
    pub struct FILETIME { pub lo: u32, pub hi: u32 }
    #[repr(C)]
    pub struct PMC {
        pub cb: u32, pub page_fault_count: u32, pub peak_working_set_size: usize, pub working_set_size: usize,
        pub quota_peak_paged_pool_usage: usize, pub quota_paged_pool_usage: usize,
        pub quota_peak_non_paged_pool_usage: usize, pub quota_non_paged_pool_usage: usize,
        pub pagefile_usage: usize, pub peak_pagefile_usage: usize,
    }
    #[link(name = "kernel32")]
    extern "system" {
        pub fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        pub fn GetProcessTimes(h: *mut c_void, creation: *mut FILETIME, exit: *mut FILETIME, kernel: *mut FILETIME, user: *mut FILETIME) -> i32;
        pub fn CloseHandle(h: *mut c_void) -> i32;
        pub fn K32GetProcessMemoryInfo(h: *mut c_void, pmc: *mut PMC, cb: u32) -> i32;
    }
}

fn child_stats(ctx: &Ctx) -> (Option<f64>, Option<f64>) {
    let pid = ctx.child.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|c| c.id()).unwrap_or(0);
    if pid == 0 { return (None, None); }
    #[cfg(windows)]
    unsafe {
        use win_ps::*;
        let h = OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if h.is_null() { return (None, None); }
        let mut c = FILETIME { lo: 0, hi: 0 };
        let mut e = FILETIME { lo: 0, hi: 0 };
        let mut k = FILETIME { lo: 0, hi: 0 };
        let mut u = FILETIME { lo: 0, hi: 0 };
        let mut cpu = None;
        if GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) != 0 {
            let ft = |f: &FILETIME| -> f64 { (((f.hi as u64) << 32) | f.lo as u64) as f64 / 10_000_000.0 };
            cpu = Some(((ft(&k) + ft(&u)) * 100.0).round() / 100.0);
        }
        let mut pmc = PMC { cb: std::mem::size_of::<PMC>() as u32, page_fault_count: 0, peak_working_set_size: 0, working_set_size: 0, quota_peak_paged_pool_usage: 0, quota_paged_pool_usage: 0, quota_peak_non_paged_pool_usage: 0, quota_non_paged_pool_usage: 0, pagefile_usage: 0, peak_pagefile_usage: 0 };
        let mut ws = None;
        if K32GetProcessMemoryInfo(h, &mut pmc, pmc.cb) != 0 {
            ws = Some((((pmc.working_set_size as f64) / 1048576.0) * 10.0).round() / 10.0);
        }
        CloseHandle(h);
        (cpu, ws)
    }
    #[cfg(not(windows))]
    { let _ = ctx; (None, None) }
}

#[cfg(windows)]
mod win_kernel {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        pub fn PeekNamedPipe(h: *mut c_void, buf: *mut c_void, n: u32, read: *mut u32, avail: *mut u32, left: *mut u32) -> i32;
    }
}
#[cfg(windows)]
mod win {
    use std::ffi::c_void;
    pub type HWND = *mut c_void;
    #[link(name = "user32")]
    extern "system" {
        pub fn CreateWindowExW(ex_style: u32, class: *const u16, title: *const u16, style: u32, x: i32, y: i32, w: i32, h: i32, parent: HWND, menu: *mut c_void, inst: *mut c_void, param: *mut c_void) -> HWND;
        pub fn DestroyWindow(hwnd: HWND) -> i32;
        pub fn ShowWindow(hwnd: HWND, cmd: i32) -> i32;
        pub fn MoveWindow(hwnd: HWND, x: i32, y: i32, w: i32, h: i32, repaint: i32) -> i32;
        pub fn SetWindowPos(hwnd: HWND, after: HWND, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
        pub fn GetModuleHandleW(name: *const u16) -> *mut c_void;
        pub fn IsWindow(hwnd: HWND) -> i32;
    }
}


fn create_child_window(parent: isize) -> Result<isize, String> {
    #[cfg(windows)]
    {
        use win::*;
        let cls: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let ex = 0x0000_0020u32 | 0x0800_0000u32; // WS_EX_TRANSPARENT | WS_EX_NOACTIVATE
        let style = 0x4000_0000u32 | 0x0200_0000u32 | 0x0400_0000u32; // WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS
        let h = unsafe { CreateWindowExW(ex, cls.as_ptr(), std::ptr::null(), style, 0, 0, 16, 16, parent as HWND, std::ptr::null_mut(), GetModuleHandleW(std::ptr::null()), std::ptr::null_mut()) };
        if h.is_null() { return Err("创建 mpv 子窗口失败".into()); }
        Ok(h as isize)
    }
    #[cfg(not(windows))]
    {
        let _ = parent;
        Err("mpv 子窗口仅支持 Windows".into())
    }
}

fn show_child(hwnd: isize, visible: bool) {
    #[cfg(windows)]
    unsafe {
        use win::*;
        if hwnd == 0 { return; }
        if visible { ShowWindow(hwnd as HWND, 4); /* SW_SHOWNOACTIVATE */ }
        else { ShowWindow(hwnd as HWND, 0); }
    }
    #[cfg(not(windows))] { let _ = (hwnd, visible); }
}
fn move_child(hwnd: isize, x: i32, y: i32, w: i32, h: i32) {
    #[cfg(windows)]
    unsafe {
        use win::*;
        if hwnd == 0 { return; }
        MoveWindow(hwnd as HWND, x, y, w.max(1), h.max(1), 1);
        SetWindowPos(hwnd as HWND, std::ptr::null_mut(), x, y, w.max(1), h.max(1), 0x0010 | 0x0040); // NOACTIVATE|SHOWWINDOW
    }
    #[cfg(not(windows))] { let _ = (hwnd, x, y, w, h); }
}
fn destroy_child(hwnd: isize) {
    #[cfg(windows)]
    if hwnd != 0 { unsafe { win::DestroyWindow(hwnd as win::HWND); } }
    #[cfg(not(windows))] { let _ = hwnd; }
}

// ---------------------------------------------------------------- 共享状态 / IPC
#[derive(Default, Clone)]
struct MState {
    loaded_path: String,
    ready: bool,
    paused: bool,
    position: f64,
    duration: f64,
    width: u32,
    height: u32,
    video_codec: String,
    audio_codec: String,
    file_format: String,
    hwdec: String,
    volume: f64,
    muted: bool,
    speed: f64,
    eof: bool,
    sub_text: String,
    sub_visible: bool,
    sub_label: String,
    error: String,
    tracks: Vec<Value>,
}

struct Ctx {
    state: Mutex<MState>,
    pending: Mutex<HashMap<u64, mpsc::Sender<Value>>>,
    writer: Mutex<Option<Arc<File>>>,
    child: Mutex<Option<Child>>,
    hwnd: Mutex<isize>,
    ipc_alive: AtomicBool,
    rid: AtomicU64,
    prop_id: AtomicU64,
    prop_names: Mutex<HashMap<u64, String>>,
    pipe_seq: AtomicU64,
}

static CTX: OnceLock<Arc<Ctx>> = OnceLock::new();
fn ctx() -> &'static Arc<Ctx> {
    CTX.get_or_init(|| Arc::new(Ctx {
        state: Mutex::new(MState { sub_visible: true, volume: 100.0, speed: 1.0, ..Default::default() }),
        pending: Mutex::new(HashMap::new()),
        writer: Mutex::new(None),
        child: Mutex::new(None),
        hwnd: Mutex::new(0),
        ipc_alive: AtomicBool::new(false),
        rid: AtomicU64::new(1),
        prop_id: AtomicU64::new(1),
        prop_names: Mutex::new(HashMap::new()),
        pipe_seq: AtomicU64::new(1),
    }))
}

fn parse_num(v: &Value) -> Option<f64> { v.as_f64().or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok())) }

fn apply_prop(ctx: &Ctx, name: &str, data: &Value) {
    let mut st = ctx.state.lock().unwrap_or_else(|e| e.into_inner());
    match name {
        "path" => { if let Some(s) = data.as_str() { st.loaded_path = s.to_string(); } }
        "pause" => { st.paused = data.as_bool().unwrap_or(false); }
        "time-pos" => { if let Some(n) = parse_num(data) { st.position = n; } }
        "duration" => { if let Some(n) = parse_num(data) { st.duration = n; } }
        "width" => { st.width = parse_num(data).unwrap_or(0.0).max(0.0) as u32; }
        "height" => { st.height = parse_num(data).unwrap_or(0.0).max(0.0) as u32; }
        "video-codec" => { if let Some(s) = data.as_str() { st.video_codec = s.to_string(); } }
        "audio-codec" => { if let Some(s) = data.as_str() { st.audio_codec = s.to_string(); } }
        "file-format" => { if let Some(s) = data.as_str() { st.file_format = s.to_string(); } }
        "hwdec-current" => { if let Some(s) = data.as_str() { st.hwdec = s.to_string(); } else { st.hwdec.clear(); } }
        "volume" => { if let Some(n) = parse_num(data) { st.volume = n; } }
        "mute" => { st.muted = data.as_bool().unwrap_or(false); }
        "speed" => { if let Some(n) = parse_num(data) { st.speed = n; } }
        "eof-reached" => { st.eof = data.as_bool().unwrap_or(false); }
        "sub-text" => { st.sub_text = data.as_str().unwrap_or("").to_string(); if data.is_null() { st.sub_text.clear(); } }
        "sub-visibility" => { st.sub_visible = data.as_bool().unwrap_or(true); }
        "track-list" => {
            if let Some(arr) = data.as_array() {
                st.tracks = arr.clone();
                /* 选中字幕标签 */
                let mut label = String::new();
                for t in arr {
                    if t.get("type").and_then(|x| x.as_str()) == Some("sub") && t.get("selected").and_then(|x| x.as_bool()).unwrap_or(false) {
                        label = t.get("title").and_then(|x| x.as_str()).unwrap_or("").to_string();
                        if label.is_empty() {
                            if let Some(ef) = t.get("external-filename").and_then(|x| x.as_str()) {
                                label = Path::new(ef).file_name().and_then(|x| x.to_str()).unwrap_or("外挂字幕").to_string();
                            }
                        }
                        if label.is_empty() { label = format!("内嵌字幕 #{}", t.get("id").and_then(|x| x.as_u64()).unwrap_or(0)); }
                        break;
                    }
                }
                if !label.is_empty() { st.sub_label = label; }
            }
        }
        _ => {}
    }
}

fn spawn_reader(ctx: Arc<Ctx>, pipe: Arc<File>) {
    std::thread::spawn(move || {
        #[cfg(windows)]
        use std::os::windows::io::AsRawHandle;
        let mut buf: Vec<u8> = Vec::new();
        loop {
            let mut avail: u32 = 0;
            #[cfg(windows)]
            let ok = unsafe {
                win_kernel::PeekNamedPipe(pipe.as_raw_handle() as *mut c_void, std::ptr::null_mut(), 0, std::ptr::null_mut(), &mut avail, std::ptr::null_mut())
            };
            #[cfg(not(windows))]
            let ok = 1;
            if ok == 0 { break; }
            if avail > 0 {
                let mut tmp = vec![0u8; (avail as usize).min(65536)];
                match (&*pipe).read(&mut tmp) {
                    Ok(0) => break,
                    Ok(n) => {
                        buf.extend_from_slice(&tmp[..n]);
                        while let Some(pos) = buf.iter().position(|&b| b == b'\n') {
                            let line: Vec<u8> = buf.drain(..=pos).collect();
                            let txt = String::from_utf8_lossy(&line);
                            let txt = txt.trim();
                            if txt.is_empty() { continue; }
                            let v: Value = match serde_json::from_str(txt) { Ok(v) => v, Err(_) => continue };
                            if let Some(rid) = v.get("request_id").and_then(|x| x.as_u64()) {
                                let tx = ctx.pending.lock().unwrap_or_else(|e| e.into_inner()).remove(&rid);
                                if let Some(tx) = tx { let _ = tx.send(v.clone()); }
                                continue;
                            }
                            if v.get("event").and_then(|x| x.as_str()) == Some("end-file") {
                                let reason = v.get("reason").and_then(|x| x.as_str()).unwrap_or("");
                                let mut st = ctx.state.lock().unwrap_or_else(|e| e.into_inner());
                                if reason == "error" {
                                    if st.error.is_empty() { st.error = "无法解码或播放该媒体文件".into(); }
                                } else if reason == "eof" {
                                    st.eof = true;
                                }
                                continue;
                            }
                            if v.get("event").and_then(|x| x.as_str()) == Some("property-change") {
                                if let Some(id) = v.get("id").and_then(|x| x.as_u64()) {
                                    let name = ctx.prop_names.lock().unwrap_or_else(|e| e.into_inner()).get(&id).cloned();
                                    if let Some(name) = name {
                                        apply_prop(&ctx, &name, v.get("data").unwrap_or(&Value::Null));
                                    }
                                }
                            }
                        }
                    }
                    Err(_) => break,
                }
            } else {
                std::thread::sleep(Duration::from_millis(15));
            }
        }
        ctx.ipc_alive.store(false, Ordering::SeqCst);
    });
}

fn ipc_write(ctx: &Ctx, cmd: Value, wait: bool) -> Result<Option<Value>, String> {
    let mut obj = json!({ "command": cmd });
    let rx = if wait {
        let rid = ctx.rid.fetch_add(1, Ordering::SeqCst);
        obj["request_id"] = json!(rid);
        let (tx, rx) = mpsc::channel();
        ctx.pending.lock().unwrap_or_else(|e| e.into_inner()).insert(rid, tx);
        Some(rx)
    } else { None };
    let mut line = serde_json::to_string(&obj).map_err(|e| e.to_string())?;
    line.push('\n');
    {
        let w = ctx.writer.lock().unwrap_or_else(|e| e.into_inner());
        let file = w.as_ref().ok_or_else(|| "mpv IPC 未连接".to_string())?.clone();
        drop(w);
        (&*file).write_all(line.as_bytes()).map_err(|e| format!("mpv IPC 写入失败：{} cmd={}", e, cmd))?;
        let _ = (&*file).flush();
    }
    if let Some(rx) = rx {
        return match rx.recv_timeout(Duration::from_secs(4)) {
            Ok(v) => {
                let err = v.get("error").and_then(|x| x.as_str()).unwrap_or("success");
                if err == "success" { Ok(Some(v)) } else { Err(format!("mpv 命令失败：{}", err)) }
            }
            Err(_) => Err("mpv IPC 响应超时".into()),
        };
    }
    Ok(None)
}

fn cmd(ctx: &Ctx, c: Value) -> Result<(), String> { ipc_write(ctx, c, false).map(|_| ()) }

fn setup_observers(ctx: &Ctx) -> Result<(), String> {
    let props = ["path", "pause", "time-pos", "duration", "width", "height", "video-codec", "audio-codec", "file-format", "hwdec-current", "volume", "mute", "speed", "eof-reached", "sub-text", "sub-visibility", "track-list"];
    for p in props {
        let id = ctx.prop_id.fetch_add(1, Ordering::SeqCst);
        ctx.prop_names.lock().unwrap_or_else(|e| e.into_inner()).insert(id, p.to_string());
        cmd(ctx, json!(["observe_property", id, p]))?;
    }
    Ok(())
}

fn child_alive(ctx: &Ctx) -> bool {
    let mut g = ctx.child.lock().unwrap_or_else(|e| e.into_inner());
    match g.as_mut() {
        Some(c) => matches!(c.try_wait(), Ok(None)),
        None => false,
    }
}

fn ensure_mpv(ctx: &Arc<Ctx>, hwnd: isize) -> Result<(), String> {
    if child_alive(ctx) && ctx.ipc_alive.load(Ordering::SeqCst) && ctx.writer.lock().unwrap_or_else(|e| e.into_inner()).is_some() { return Ok(()); }
    /* 清理残留 */
    stop_process(ctx);
    let exe = mpv_path()?;
    let dir = exe.parent().map(|p| p.to_path_buf()).unwrap_or_default();
    let seq = ctx.pipe_seq.fetch_add(1, Ordering::SeqCst);
    let pipe_name = format!("\\\\.\\pipe\\pvlook-mpv-{}-{}", std::process::id(), seq);
    let hwdec = std::env::var("POT_MPV_HWDEC").ok().filter(|s| !s.trim().is_empty()).unwrap_or_else(|| "d3d11va".into());
    let mut c = Command::new(&exe);
    c.current_dir(&dir);
    c.args([
        "--no-config", "--save-position-on-quit=no", "--resume-playback=no",
        "--idle=yes", &format!("--wid={}", hwnd), "--vo=gpu-next", "--gpu-api=d3d11",
        &format!("--hwdec={}", hwdec.trim()), "--osc=no", "--osd-level=0",
        "--input-default-bindings=no", "--input-builtin-bindings=no", "--keep-open=no",
        "--sub-auto=fuzzy", "--screenshot-sw=yes", "--audio-client-name=PV LOOK", &format!("--input-ipc-server={}", pipe_name),
        "--msg-level=all=warn",
    ]);
    c.stdin(Stdio::null()).stdout(Stdio::null());
    if let Ok(log) = std::env::var("POT_MPV_LOG") {
        let _ = std::fs::remove_file(&log);
        c.arg(format!("--log-file={}", log));
        c.stderr(Stdio::null());
    } else { c.stderr(Stdio::null()); }
    no_window(&mut c);
    let child = c.spawn().map_err(|e| format!("无法启动 mpv：{}", e))?;
    *ctx.child.lock().unwrap_or_else(|e| e.into_inner()) = Some(child);
    /* 连接命名管道 */
    let start = Instant::now();
    let file = loop {
        match OpenOptions::new().read(true).write(true).open(&pipe_name) {
            Ok(f) => break f,
            Err(_) => {
                if start.elapsed() > Duration::from_secs(6) {
                    stop_process(ctx);
                    return Err("连接 mpv IPC 管道超时".into());
                }
                if !child_alive(ctx) { stop_process(ctx); return Err("mpv 进程启动后立即退出".into()); }
                std::thread::sleep(Duration::from_millis(25));
            }
        }
    };
    let file = Arc::new(file);
    { *ctx.writer.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::clone(&file)); }
    ctx.ipc_alive.store(true, Ordering::SeqCst);
    spawn_reader(Arc::clone(ctx), file);
    setup_observers(ctx)?;
    Ok(())
}

fn stop_process(ctx: &Ctx) {
    { *ctx.writer.lock().unwrap_or_else(|e| e.into_inner()) = None; }
    ctx.ipc_alive.store(false, Ordering::SeqCst);
    let mut g = ctx.child.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(mut c) = g.take() {
        let _ = c.kill();
        let _ = c.wait();
    }
    ctx.pending.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

// ---------------------------------------------------------------- 公开命令实现
pub fn init(app: &tauri::AppHandle) -> Value {
    if std::env::var("POT_USE_MPV").map(|v| v == "0").unwrap_or(false) {
        return json!({ "ok": false, "error": "POT_USE_MPV=0", "disabled": true });
    }
    let ctx = ctx();
    /* 获取主窗口 HWND */
    let mut parent: isize = 0;
    if let Some(w) = app.get_webview_window("main") {
        if let Ok(h) = w.hwnd() { parent = h.0 as isize; }
    }
    if parent == 0 { return json!({ "ok": false, "error": "无法获取主窗口句柄" }); }
    let mut hw = ctx.hwnd.lock().unwrap_or_else(|e| e.into_inner());
    if *hw == 0 || unsafe { win::IsWindow(*hw as win::HWND) } == 0 {
        match create_child_window(parent) {
            Ok(h) => { *hw = h; }
            Err(e) => return json!({ "ok": false, "error": e }),
        }
    }
    let hwnd = *hw;
    drop(hw);
    match ensure_mpv(ctx, hwnd) {
        Ok(()) => {
            let pid = ctx.child.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|c| c.id()).unwrap_or(0);
            json!({ "ok": true, "hwnd": hwnd, "pid": pid, "engine": "mpv", "mpv": MPV_VER })
        }
        Err(e) => json!({ "ok": false, "error": e }),
    }
}

pub fn set_rect(scale: f64, x: f64, y: f64, w: f64, h: f64, visible: bool) -> Value {
    let ctx = ctx();
    let hwnd = *ctx.hwnd.lock().unwrap_or_else(|e| e.into_inner());
    if hwnd == 0 { return json!({ "ok": false, "error": "子窗口未创建" }); }
    let s = if scale > 0.1 { scale } else { 1.0 };
    let px = (x * s).round() as i32;
    let py = (y * s).round() as i32;
    let pw = (w * s).round() as i32;
    let ph = (h * s).round() as i32;
    if visible {
        move_child(hwnd, px, py, pw, ph);
        show_child(hwnd, true);
    } else {
        show_child(hwnd, false);
    }
    json!({ "ok": true, "x": px, "y": py, "w": pw, "h": ph, "visible": visible })
}

pub fn load(path: &str, start: f64, paused: bool, volume: f64, muted: bool, speed: f64) -> Value {
    let ctx = ctx();
    let hwnd = *ctx.hwnd.lock().unwrap_or_else(|e| e.into_inner());
    if hwnd == 0 { return json!({ "ok": false, "error": "mpv 未初始化" }); }
    if let Err(e) = ensure_mpv(ctx, hwnd) { return json!({ "ok": false, "error": e }); }
    {
        let mut st = ctx.state.lock().unwrap_or_else(|e| e.into_inner());
        let keep_tracks = std::mem::take(&mut st.tracks);
        *st = MState {
            loaded_path: path.to_string(), ready: false, paused, position: if start > 0.0 { start } else { 0.0 },
            duration: 0.0, width: 0, height: 0, video_codec: String::new(), audio_codec: String::new(), file_format: String::new(),
            hwdec: String::new(), volume, muted, speed, eof: false, sub_text: String::new(), sub_visible: true,
            sub_label: String::new(), error: String::new(), tracks: keep_tracks,
        };
    }
    let mut opts = Vec::new();
    if start > 0.1 { opts.push(format!("start={:.3}", start)); }
    opts.push(format!("pause={}", if paused { "yes" } else { "no" }));
    opts.push(format!("volume={:.2}", volume.clamp(0.0, 100.0)));
    opts.push(format!("mute={}", if muted { "yes" } else { "no" }));
    opts.push(format!("speed={:.2}", speed.max(0.1)));
    let opts_s = opts.join(",");
    if let Err(e) = ipc_write(ctx, json!(["loadfile", path, "replace", "-1", opts_s]), false) {
        return json!({ "ok": false, "error": e });
    }
    /* 加载前设置字幕/渲染属性 */
    let _ = cmd(ctx, json!(["set_property", "sub-visibility", true]));
    json!({ "ok": true })
}

pub fn play_pause() -> Value {
    let ctx = ctx();
    let paused = ctx.state.lock().unwrap_or_else(|e| e.into_inner()).paused;
    set_paused(!paused)
}
pub fn set_paused(paused: bool) -> Value {
    let ctx = ctx();
    match ipc_write(ctx, json!(["set_property", "pause", paused]), true) {
        Ok(_) => {
            {
                let mut st = ctx.state.lock().unwrap_or_else(|e| e.into_inner());
                st.paused = paused;
            }
            if paused {
                /* 暂停后同步取一次最新 time-pos，避免缓存中的旧播放位置导致 UI 继续前进 */
                if let Ok(Some(v)) = ipc_write(ctx, json!(["get_property", "time-pos"]), true) {
                    if let Some(n) = v.get("data").and_then(parse_num) {
                        ctx.state.lock().unwrap_or_else(|e| e.into_inner()).position = n;
                    }
                }
            }
            json!({"ok": true, "paused": paused})
        }
        Err(e) => json!({"ok": false, "error": e}),
    }
}
pub fn seek(seconds: f64) -> Value {
    let ctx = ctx();
    let target = seconds.max(0.0);
    match ipc_write(ctx, json!(["seek", target, "absolute+exact"]), false) {
        Ok(_) => {
            let mut st = ctx.state.lock().unwrap_or_else(|e| e.into_inner());
            st.eof = false;
            json!({"ok": true, "position": target})
        }
        Err(e) => json!({"ok": false, "error": e}),
    }
}
pub fn set_volume(v: f64) -> Value {
    let ctx = ctx();
    let v = v.clamp(0.0, 100.0);
    match cmd(ctx, json!(["set_property", "volume", v])) { Ok(()) => { ctx.state.lock().unwrap_or_else(|e| e.into_inner()).volume = v; json!({"ok": true}) }, Err(e) => json!({"ok": false, "error": e}) }
}
pub fn set_muted(m: bool) -> Value {
    let ctx = ctx();
    match cmd(ctx, json!(["set_property", "mute", m])) { Ok(()) => { ctx.state.lock().unwrap_or_else(|e| e.into_inner()).muted = m; json!({"ok": true}) }, Err(e) => json!({"ok": false, "error": e}) }
}
pub fn set_speed(x: f64) -> Value {
    let ctx = ctx();
    let x = x.max(0.1);
    match cmd(ctx, json!(["set_property", "speed", x])) { Ok(()) => { ctx.state.lock().unwrap_or_else(|e| e.into_inner()).speed = x; json!({"ok": true}) }, Err(e) => json!({"ok": false, "error": e}) }
}

pub fn set_subtitle(mode: &str, path: &str, sid: i64, delay_ms: i64, fontsize: f64, visible: bool) -> Value {
    let ctx = ctx();
    let res: Result<(), String> = (|| {
        if mode == "file" && !path.is_empty() {
            ipc_write(ctx, json!(["sub-add", path, "select"]), false)?;
        } else if mode == "sid" {
            if sid >= 0 { cmd(ctx, json!(["set_property", "sid", sid]))?; }
            else { cmd(ctx, json!(["set_property", "sid", "no"]))?; }
        } else if mode == "off" {
            cmd(ctx, json!(["set_property", "sid", "no"]))?;
        } else if mode == "remove" && !path.is_empty() {
            cmd(ctx, json!(["sub-remove", path]))?;
        }
        cmd(ctx, json!(["set_property", "sub-delay", delay_ms as f64 / 1000.0]))?;
        if fontsize > 0.0 { cmd(ctx, json!(["set_property", "sub-font-size", fontsize]))?; }
        cmd(ctx, json!(["set_property", "sub-visibility", visible]))?;
        { ctx.state.lock().unwrap_or_else(|e| e.into_inner()).sub_visible = visible; }
        Ok(())
    })();
    match res { Ok(()) => json!({"ok": true}), Err(e) => json!({"ok": false, "error": e}) }
}

pub fn get_state() -> Value {
    let ctx = ctx();
    let alive = child_alive(ctx);
    let mut st = ctx.state.lock().unwrap_or_else(|e| e.into_inner()).clone();
    if alive && !st.loaded_path.is_empty() && ctx.ipc_alive.load(Ordering::SeqCst) {
        if let Ok(Some(v)) = ipc_write(ctx, json!(["get_property", "time-pos"]), true) {
            if let Some(n) = v.get("data").and_then(parse_num) {
                st.position = n;
                ctx.state.lock().unwrap_or_else(|e| e.into_inner()).position = n;
            }
        }
    }
    let ready = alive && !st.loaded_path.is_empty() && st.width > 0 && st.height > 0;
    if alive && ready && st.hwdec.is_empty() && ctx.ipc_alive.load(Ordering::SeqCst) {
        if let Ok(Some(v)) = ipc_write(ctx, json!(["get_property", "hwdec-current"]), true) {
            if let Some(d) = v.get("data").and_then(|x| x.as_str()) {
                if !d.is_empty() { st.hwdec = d.to_string(); ctx.state.lock().unwrap_or_else(|e| e.into_inner()).hwdec = d.to_string(); }
            }
        }
    }
    let mut tracks = Vec::new();
    let mut sub_count = 0usize;
    for t in &st.tracks {
        let ty = t.get("type").and_then(|x| x.as_str()).unwrap_or("");
        if ty == "sub" { sub_count += 1; }
        tracks.push(json!({
            "id": t.get("id").cloned().unwrap_or(json!(0)),
            "type": ty,
            "codec": t.get("codec").and_then(|x| x.as_str()).unwrap_or(""),
            "lang": t.get("lang").and_then(|x| x.as_str()).unwrap_or(""),
            "title": t.get("title").and_then(|x| x.as_str()).unwrap_or(""),
            "external": t.get("external").and_then(|x| x.as_bool()).unwrap_or(false),
            "selected": t.get("selected").and_then(|x| x.as_bool()).unwrap_or(false),
            "externalFilename": t.get("external-filename").and_then(|x| x.as_str()).unwrap_or(""),
        }));
    }
    let mut sub_label = st.sub_label.clone();
    if sub_label.is_empty() {
        for t in &tracks {
            if t["type"] == "sub" && t["selected"] == true {
                let title = t["title"].as_str().unwrap_or("");
                if !title.is_empty() { sub_label = title.to_string(); break; }
                let ef = t["externalFilename"].as_str().unwrap_or("");
                if !ef.is_empty() { sub_label = Path::new(ef).file_name().and_then(|x| x.to_str()).unwrap_or("外挂字幕").to_string(); break; }
            }
        }
    }
    let mut st_out = st.clone();
    st_out.sub_label = sub_label;
    let (cpu_sec, ws_mb) = child_stats(ctx);
    json!({
        "ok": true,
        "alive": alive,
        "active": alive && !st.loaded_path.is_empty(),
        "loaded": !st.loaded_path.is_empty(),
        "path": st.loaded_path,
        "ready": ready,
        "paused": st.paused,
        "position": if st.position.is_finite() { st.position } else { 0.0 },
        "duration": if st.duration.is_finite() { st.duration } else { 0.0 },
        "width": st.width,
        "height": st.height,
        "videoCodec": st.video_codec,
        "audioCodec": st.audio_codec,
        "fileFormat": st.file_format,
        "hwdec": st.hwdec,
        "volume": st.volume,
        "muted": st.muted,
        "speed": st.speed,
        "eof": st.eof,
        "subtitleText": st.sub_text,
        "subtitleVisible": st.sub_visible,
        "subtitleLabel": st_out.sub_label,
        "subtitleCount": sub_count,
        "tracks": tracks,
        "trackSeq": 0,
        "error": st.error,
        "cpuSec": cpu_sec,
        "workingSetMB": ws_mb,
    })
}

pub fn stop() -> Value {
    let ctx = ctx();
    if ctx.ipc_alive.load(Ordering::SeqCst) { let _ = cmd(ctx, json!(["stop"])); }
    let hwnd = *ctx.hwnd.lock().unwrap_or_else(|e| e.into_inner());
    show_child(hwnd, false);
    {
        let mut st = ctx.state.lock().unwrap_or_else(|e| e.into_inner());
        *st = MState { sub_visible: true, volume: st.volume, muted: st.muted, speed: st.speed, tracks: Vec::new(), ..Default::default() };
    }
    json!({ "ok": true })
}

pub fn screenshot(path: &str) -> Value {
    let ctx = ctx();
    let mut last_err = String::from("截图失败");
    for attempt in 0..12 {
        let _ = std::fs::remove_file(path);
        if let Some(dir) = Path::new(path).parent() { let _ = std::fs::create_dir_all(dir); }
        match ipc_write(ctx, json!(["screenshot-to-file", path, "video"]), true) {
            Ok(_) => {
                let start = Instant::now();
                loop {
                    if let Ok(md) = std::fs::metadata(path) {
                        if md.is_file() && md.len() > 200 { return json!({"ok": true, "path": path, "size": md.len()}); }
                    }
                    if start.elapsed() > Duration::from_millis(1500) { break; }
                    std::thread::sleep(Duration::from_millis(30));
                }
                last_err = "截图文件未生成".into();
            }
            Err(e) => { last_err = e; }
        }
        /* seek / 解码 / vo 读回可能短暂忙：稍候重试，最多约 2s */
        if attempt < 11 { std::thread::sleep(Duration::from_millis(120)); }
    }
    json!({ "ok": false, "error": last_err, "path": path })
}

pub fn shutdown() {
    let ctx = ctx();
    if ctx.ipc_alive.load(Ordering::SeqCst) { let _ = cmd(ctx, json!(["quit"])); std::thread::sleep(Duration::from_millis(60)); }
    stop_process(ctx);
    let mut hw = ctx.hwnd.lock().unwrap_or_else(|e| e.into_inner());
    if *hw != 0 { destroy_child(*hw); *hw = 0; }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_defaults_and_track_parse() {
        let st = MState { volume: 100.0, speed: 1.0, sub_visible: true, ..Default::default() };
        assert_eq!(st.width, 0);
        assert_eq!(st.sub_visible, true);
        let s = get_state();
        assert_eq!(s["ok"], true);
        assert!(s["tracks"].is_array());
    }

    #[test]
    fn mpv_embedded_meta() {
        assert!(option_env!("POT_MPV_HASH").is_some());
    }

    #[test]
    fn mpv_native_smoke() {
        let media = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("..").join("test").join(".data").join("media").join("02-clip.mp4");
        if !media.exists() { return; }
        if std::env::var("POT_USE_MPV").map(|v| v == "0").unwrap_or(false) { return; }
        #[cfg(windows)]
        let hwnd: isize = unsafe {
            use win::*;
            let cls: Vec<u16> = "STATIC\0".encode_utf16().collect();
            let h = CreateWindowExW(0, cls.as_ptr(), std::ptr::null(), 0x9000_0000, -2000, -2000, 320, 180, std::ptr::null_mut(), std::ptr::null_mut(), GetModuleHandleW(std::ptr::null()), std::ptr::null_mut());
            h as isize
        };
        #[cfg(not(windows))]
        let hwnd: isize = 0;
        assert_ne!(hwnd, 0);
        let c = ctx();
        *c.hwnd.lock().unwrap_or_else(|e| e.into_inner()) = hwnd;
        let logp = std::env::temp_dir().join(format!("pvlook-mpv-{}.log", std::process::id())); std::env::set_var("POT_MPV_LOG", &logp);
        if let Err(e) = ensure_mpv(c, hwnd) { let lg = std::fs::read_to_string(&logp).unwrap_or_default(); panic!("mpv start failed: {} log={}", e, lg); }
        let r = load(&media.to_string_lossy(), 0.0, false, 100.0, true, 1.0);
        assert_eq!(r["ok"], true, "load: {}", r);
        let t0 = Instant::now();
        let mut st = json!({});
        while t0.elapsed() < Duration::from_secs(12) {
            st = get_state();
            if st["ready"].as_bool().unwrap_or(false) { break; }
            std::thread::sleep(Duration::from_millis(100));
        }
        assert_eq!(st["ready"], true, "not ready: {}", st);
        assert!(st["hwdec"].as_str().unwrap_or("").to_lowercase().contains("d3d11va") || st["hwdec"].as_str().unwrap_or("").to_lowercase().contains("d3d11"), "hwdec: {}", st["hwdec"]);
        assert!(st["width"].as_u64().unwrap_or(0) >= 320, "width: {}", st["width"]);
        let p0 = st["position"].as_f64().unwrap_or(0.0);
        std::thread::sleep(Duration::from_millis(700));
        let st2 = get_state();
        assert!(st2["position"].as_f64().unwrap_or(0.0) > p0 + 0.05, "position not advancing {} -> {}", p0, st2["position"]);
        let pr = set_paused(true);
        assert_eq!(pr["ok"], true, "pause: {}", pr);
        let st3 = get_state();
        assert_eq!(st3["paused"], true, "paused state: {}", st3);
        let pp = st3["position"].as_f64().unwrap_or(0.0);
        std::thread::sleep(Duration::from_millis(300));
        let st4 = get_state();
        assert!((st4["position"].as_f64().unwrap_or(0.0) - pp).abs() < 0.08, "pause not frozen {} -> {}", pp, st4["position"]);
        let shot = std::env::temp_dir().join(format!("pvlook-mpv-test-{}.png", std::process::id()));
        let sr = screenshot(&shot.to_string_lossy());
        assert_eq!(sr["ok"], true, "screenshot: {}", sr);
        assert!(std::fs::metadata(&shot).map(|m| m.len() > 500).unwrap_or(false));
        let _ = std::fs::remove_file(&shot);
        stop();
        shutdown();
    }
}
