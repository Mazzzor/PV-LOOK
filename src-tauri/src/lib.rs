mod audio_meta;
mod capture;
mod codec_sniff;
mod fs_ops;
mod image_meta;
mod imgserver;
mod mpv;
mod natural;
mod pick;
mod settings;
mod update;
mod video;

use fs_ops::FolderCache;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

pub struct AppState {
    pub start: std::time::Instant,
    pub cache: FolderCache,
    pub server: imgserver::ImageServer,
    pub settings: Mutex<Value>,
    pub hide_window: bool,
    pub startup_out: Option<PathBuf>,
    pub smoke_file: Option<PathBuf>,
    pub smoke_ms: u64,
    pub smoke_shot: Option<PathBuf>,
    pub selftest_out: Option<PathBuf>,
    pub selftest_config: Option<Value>,
    pub perf_out: Option<PathBuf>,
    pub perf_label: String,
    pub perf_config: Option<Value>,
    pub persist_out: Option<PathBuf>,
    pub persist_config: Option<Value>,
    pub update_out: Option<PathBuf>,
    pub update_config: Option<Value>,
    pub argv_paths: Vec<String>,
    pub always_on_top: Mutex<bool>,
    pub ready: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

/// 目录树已加载折叠节点上限：POT_TREE_DATA_MAX_NODES 覆盖，钳制 5..=100000，默认 400
fn parse_tree_data_max_nodes(value: Option<&str>) -> usize {
    match value.and_then(|s| s.trim().parse::<usize>().ok()) {
        Some(n) => n.clamp(5, 100_000),
        None => 400,
    }
}

fn tree_data_max_nodes() -> usize {
    let env = std::env::var("POT_TREE_DATA_MAX_NODES").ok();
    parse_tree_data_max_nodes(env.as_deref())
}

fn env_flag(name: &str) -> bool {
    std::env::var(name).map(|v| v == "1").unwrap_or(false)
}

/// 自动化/测试模式：隐藏窗口运行自测/基准/持久化/更新/冒烟时，禁止启动任何会弹窗的外部程序
/// （资源管理器、浏览器、文件选择对话框等），避免测试期间弹出窗口或抢焦点。
pub fn automation_mode() -> bool {
    const KEYS: [&str; 13] = [
        "POT_HIDE_WINDOW",
        "POT_SELFTEST_OUT", "POT_SELFTEST_CONFIG",
        "POT_PERF_OUT", "POT_PERF_CONFIG",
        "POT_STARTUP_OUT",
        "POT_PERSIST_OUT", "POT_PERSIST_CONFIG",
        "POT_UPDATE_OUT", "POT_UPDATE_TEST_CONFIG",
        "POT_SMOKE_EXIT_MS", "POT_SMOKE_FILE", "POT_SMOKE_SHOT",
    ];
    KEYS.iter().any(|k| match std::env::var(k) {
        Ok(v) => { let t = v.trim(); !t.is_empty() && t != "0" }
        Err(_) => false,
    })
}

fn exit_cleanup() {
    mpv::shutdown();
    video::shutdown_all_jobs();
}

fn env_path(name: &str) -> Option<PathBuf> {
    std::env::var(name).ok().filter(|s| !s.is_empty()).map(PathBuf::from)
}

fn env_json(name: &str) -> Option<Value> {
    std::env::var(name)
        .ok()
        .filter(|s| !s.is_empty())
        .and_then(|s| serde_json::from_str(&s).ok())
}

fn argv_paths() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter(|a| { let lp = fs_ops::long_path(a); std::path::Path::new(&lp).exists() })
        .collect()
}

// ---------------------------------------------------------------- commands

#[tauri::command]
fn app_init(state: State<AppState>) -> Value {
    debug_log_line(&format!("app_init called +{}ms", state.start.elapsed().as_millis()));
    let s = state.settings.lock().unwrap_or_else(|e| e.into_inner()).clone();
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "initElapsedMs": state.start.elapsed().as_millis() as u64,
        "platform": std::env::consts::OS,
        "backend": "tauri",
        "prefs": s.get("prefs").cloned().unwrap_or(json!({})),
        "alwaysOnTop": s.get("alwaysOnTop").and_then(|v| v.as_bool()).unwrap_or(false),
        "initialPaths": state.argv_paths.clone(),
        "hideWindow": state.hide_window,
        "treeDataMaxNodes": tree_data_max_nodes(),
        "imageBase": state.server.base.clone(),
        "imageToken": state.server.token.clone(),
        "smokeMs": state.smoke_ms,
        "smokeFile": state.smoke_file.as_ref().map(|p| p.display().to_string()),
        "smokeShot": state.smoke_shot.as_ref().map(|p| p.display().to_string()),
        "selftest": state.selftest_config.clone(),
        "perf": state.perf_config.clone(),
        "persist": state.persist_config.clone(),
        "updateTest": state.update_config.clone(),
        "startupProbe": state.startup_out.is_some(),
        "updateDisabled": env_flag("POT_UPDATE_DISABLE"),
    })
}

#[tauri::command]
fn renderer_ready(app: AppHandle, state: State<AppState>) {
    debug_log_line(&format!("renderer_ready received +{}ms", state.start.elapsed().as_millis()));
    state.ready.store(true, std::sync::atomic::Ordering::SeqCst);
    if let Some(out) = &state.startup_out {
        let payload = json!({
            "elapsedMs": state.start.elapsed().as_millis() as u64,
            "packaged": true,
            "version": env!("CARGO_PKG_VERSION"),
            "platform": std::env::consts::OS,
            "backend": "tauri",
        });
        let _ = std::fs::write(out, serde_json::to_string(&payload).unwrap_or_default());
        let _ = app;
        std::thread::sleep(std::time::Duration::from_millis(30));
        exit_cleanup();
        std::process::exit(0);
    }
    if !state.hide_window {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.show();
            let _ = w.set_focus();
        }
    }
}

#[tauri::command]
fn list_folder(state: State<AppState>, path: String) -> Value {
    match fs_ops::list_folder(&state.cache, &path) {
        Ok(d) => {
            /* 登记本会话可由本地服务访问的媒体路径（白名单） */
            imgserver::allow_paths(d.items.iter().map(|it| it.path.as_str()));
            serde_json::to_value(d).unwrap_or(json!({ "error": "序列化失败" }))
        }
        Err((msg, code)) => json!({ "error": format!("无法读取文件夹：{}", msg), "code": code, "folder": path }),
    }
}

#[tauri::command]
fn list_children(state: State<AppState>, path: String) -> Value {
    list_folder(state, path)
}

#[tauri::command]
fn resolve_path(path: String) -> Value {
    let lp = fs_ops::long_path(&path);
    let p = std::path::Path::new(&lp);
    let meta = match std::fs::metadata(p) {
        Ok(m) => m,
        Err(_) => return json!({ "kind": "missing" }),
    };
    if meta.is_dir() {
        return json!({ "kind": "folder", "folder": path });
    }
    let name = p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    if natural::is_image_file(&name) {
        let parent = p.parent().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        imgserver::allow_path(&path);
        json!({ "kind": "image", "folder": parent, "file": path })
    } else if natural::is_video_file(&name) {
        let parent = p.parent().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        imgserver::allow_path(&path);
        json!({ "kind": "video", "folder": parent, "file": path })
    } else if natural::is_audio_file(&name) {
        let parent = p.parent().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        imgserver::allow_path(&path);
        json!({ "kind": "audio", "folder": parent, "file": path })
    } else {
        json!({ "kind": "unsupported" })
    }
}

#[tauri::command]
fn probe_image(path: String) -> Value {
    match image_meta::probe_file(&path) {
        Some(s) => json!({ "width": s.width, "height": s.height }),
        None => Value::Null,
    }
}

#[tauri::command]
fn rename_image(state: State<AppState>, path: String, newName: String) -> Value {
    let r = fs_ops::rename_image(&state.cache, &path, &newName);
    if r.ok {
        if let Some(it) = r.item.as_ref() {
            imgserver::allow_path(&it.path);
        }
    }
    serde_json::to_value(r).unwrap_or(json!({ "ok": false, "error": "内部错误" }))
}

#[tauri::command]
fn trash_image(state: State<AppState>, path: String) -> Value {
    let r = fs_ops::trash_file(&state.cache, &path);
    serde_json::to_value(r).unwrap_or(json!({ "ok": false, "error": "内部错误" }))
}

#[tauri::command]
fn reveal(path: String) -> bool {
    fs_ops::reveal_in_folder(&path)
}

#[tauri::command]
fn pick_file(defaultPath: Option<String>) -> Option<String> {
    pick::pick_file(defaultPath.as_deref())
}

#[tauri::command]
fn pick_folder(defaultPath: Option<String>) -> Option<String> {
    pick::pick_folder(defaultPath.as_deref())
}

#[tauri::command]
fn save_settings(app: AppHandle, state: State<AppState>, patch: Value) -> Value {
    let merged = {
        let mut s = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        settings::merge_patch(&mut s, &patch);
        s.clone()
    };
    let _ = settings::write(&merged);
    let _ = app;
    merged.get("prefs").cloned().unwrap_or(json!({}))
}

#[tauri::command]
fn flush_settings(app: AppHandle, state: State<AppState>) -> Value {
    save_settings(app, state, json!({}))
}

#[tauri::command]
fn save_window_state(app: AppHandle, state: State<AppState>) {
    if let Some(w) = app.get_webview_window("main") {
        let pos = w.outer_position().ok();
        let size = w.inner_size().ok();
        let scale = w.scale_factor().unwrap_or(1.0);
        let maximized = w.is_maximized().unwrap_or(false);
        let (x, y) = pos.map(|p| (p.x, p.y)).unwrap_or((0, 0));
        let (ww, hh) = size.map(|s| (s.width, s.height)).unwrap_or((1280, 820));
        let (lx, ly) = (x as f64 / scale, y as f64 / scale);
        let (lw, lh) = (ww as f64 / scale, hh as f64 / scale);
        let mut s = state.settings.lock().unwrap_or_else(|e| e.into_inner());
        settings::set_window(
            &mut s,
            lx.round() as i64,
            ly.round() as i64,
            lw.round() as i64,
            lh.round() as i64,
            maximized,
        );
        let snapshot = s.clone();
        drop(s);
        let _ = settings::write(&snapshot);
    }
}

#[tauri::command]
fn set_always_on_top(app: AppHandle, state: State<AppState>, flag: bool) -> bool {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.set_always_on_top(flag);
    }
    *state.always_on_top.lock().unwrap_or_else(|e| e.into_inner()) = flag;
    let mut s = state.settings.lock().unwrap_or_else(|e| e.into_inner());
    s["alwaysOnTop"] = json!(flag);
    let snapshot = s.clone();
    drop(s);
    let _ = settings::write(&snapshot);
    flag
}

#[tauri::command]
fn app_memory() -> Value {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct Pmc {
            cb: u32,
            page_fault_count: u32,
            peak_working_set_size: usize,
            working_set_size: usize,
            quota_peak_paged_usage: usize,
            quota_paged_usage: usize,
            quota_peak_non_paged_usage: usize,
            quota_non_paged_usage: usize,
            pagefile_usage: usize,
            peak_pagefile_usage: usize,
        }
        extern "system" {
            fn GetCurrentProcess() -> *mut std::ffi::c_void;
            fn K32GetProcessMemoryInfo(process: *mut std::ffi::c_void, pps: *mut Pmc, cb: u32) -> i32;
        }
        #[link(name = "psapi")]
        extern "system" {}
        let mut pmc = Pmc {
            cb: std::mem::size_of::<Pmc>() as u32,
            page_fault_count: 0,
            peak_working_set_size: 0,
            working_set_size: 0,
            quota_peak_paged_usage: 0,
            quota_paged_usage: 0,
            quota_peak_non_paged_usage: 0,
            quota_non_paged_usage: 0,
            pagefile_usage: 0,
            peak_pagefile_usage: 0,
        };
        let ok = unsafe {
            K32GetProcessMemoryInfo(GetCurrentProcess(), &mut pmc, pmc.cb)
        };
        if ok != 0 {
            return json!({
                "workingSetMB": (pmc.working_set_size as f64 / 1048576.0 * 100.0).round() / 100.0,
                "privateMB": (pmc.pagefile_usage as f64 / 1048576.0 * 100.0).round() / 100.0,
                "peakWorkingSetMB": (pmc.peak_working_set_size as f64 / 1048576.0 * 100.0).round() / 100.0,
            });
        }
        json!({ "workingSetMB": null, "privateMB": null })
    }
    #[cfg(not(windows))]
    json!({ "workingSetMB": null, "privateMB": null })
}

#[tauri::command]
fn smoke_snapshot(app: AppHandle, state: State<AppState>, snapshot: Value) {
    let mut payload = snapshot.clone();
    if let Some(obj) = payload.as_object_mut() {
        obj.insert("elapsedMs".into(), json!(state.start.elapsed().as_millis() as u64));
    }
    if let Some(shot) = &state.smoke_shot {
        if let Some(w) = app.get_webview_window("main") {
            if let Ok(hwnd) = w.hwnd() {
                let _ = capture::capture_window_png(hwnd.0 as isize, &shot.display().to_string());
            }
        }
    }
    if let Some(f) = &state.smoke_file {
        let _ = std::fs::write(f, serde_json::to_string_pretty(&payload).unwrap_or_default());
    }
    println!("SMOKE_SNAPSHOT {}", serde_json::to_string(&payload).unwrap_or_default());
    let _ = app;
    std::thread::sleep(std::time::Duration::from_millis(60));
    exit_cleanup();
        std::process::exit(0);
}

#[tauri::command]
fn selftest_done(state: State<AppState>, report: Value) {
    exit_cleanup();
    let ok = report.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if let Some(out) = &state.selftest_out {
        if let Some(dir) = out.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(out, serde_json::to_string_pretty(&report).unwrap_or_default());
    }
    println!(
        "SELFTEST_SUMMARY {}",
        serde_json::to_string(&json!({
            "total": report.get("total"),
            "passed": report.get("passed"),
            "failed": report.get("failed"),
            "consoleErrors": report.get("consoleErrors"),
        }))
        .unwrap_or_default()
    );
    for r in report.get("results").and_then(|v| v.as_array()).map(|a| a.as_slice()).unwrap_or(&[]) {
        println!(
            "SELFTEST {} {} ({}ms)",
            if r.get("pass").and_then(|v| v.as_bool()).unwrap_or(false) { "PASS" } else { "FAIL" },
            r.get("name").and_then(|v| v.as_str()).unwrap_or("?"),
            r.get("ms").and_then(|v| v.as_i64()).unwrap_or(-1)
        );
        if !r.get("pass").and_then(|v| v.as_bool()).unwrap_or(false) {
            println!("  {}", r.get("error").and_then(|v| v.as_str()).unwrap_or(""));
        }
    }
    std::thread::sleep(std::time::Duration::from_millis(50));
    std::process::exit(if ok { 0 } else { 1 });
}

#[tauri::command]
fn perf_done(state: State<AppState>, report: Value) {
    exit_cleanup();
    let ok = report.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
    if let Some(out) = &state.perf_out {
        if let Some(dir) = out.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(out, serde_json::to_string_pretty(&report).unwrap_or_default());
    }
    println!(
        "PERF_RESULT {}",
        serde_json::to_string(&report.get("summary").cloned().unwrap_or(json!({}))).unwrap_or_default()
    );
    for c in report.get("checks").and_then(|v| v.as_array()).map(|a| a.as_slice()).unwrap_or(&[]) {
        println!(
            "PERF_CHECK {} {}",
            if c.get("pass").and_then(|v| v.as_bool()).unwrap_or(false) { "PASS" } else { "FAIL" },
            c.get("name").and_then(|v| v.as_str()).unwrap_or("?")
        );
    }
    std::thread::sleep(std::time::Duration::from_millis(50));
    std::process::exit(if ok { 0 } else { 1 });
}

/// 真实路径存在性检查（正常模式与测试模式一致；不依赖 test_mode）
fn path_exists_raw(path: &str) -> bool {
    if path.trim().is_empty() {
        return false;
    }
    let lp = fs_ops::long_path(path);
    std::path::Path::new(&lp).exists()
}

#[tauri::command]
fn path_exists(_state: State<AppState>, path: String) -> bool {
    path_exists_raw(&path)
}

#[tauri::command]
fn remove_tree(state: State<AppState>, path: String) -> bool {
    if !test_mode(&state) {
        return false;
    }
    let lp = fs_ops::long_path(&path);
    let p = std::path::Path::new(&lp);
    if !p.exists() {
        return true;
    }
    if p.is_dir() {
        std::fs::remove_dir_all(p).is_ok()
    } else {
        std::fs::remove_file(p).is_ok()
    }
}

fn test_mode(state: &State<AppState>) -> bool {
    state.selftest_out.is_some() || state.perf_out.is_some()
}

pub(crate) fn debug_log_line(msg: &str) {
    if let Ok(path) = std::env::var("POT_DEBUG_LOG") {
        use std::io::Write;
        if !path.is_empty() {
            if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
                let _ = writeln!(f, "[rust] {}", msg);
            }
        }
    }
}

#[tauri::command]
fn debug_log(msg: String) {
    if let Ok(p) = std::env::var("POT_DEBUG_LOG") {
        use std::io::Write;
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&p) {
            let _ = writeln!(f, "{}", msg);
        }
    }
}

#[tauri::command]
fn emit_open_paths(app: AppHandle, paths: Vec<String>) {
    let _ = app.emit("open-paths", paths);
}

// ---------------------------------------------------------------- 窗口尺寸与位置诊断

/// 恢复上次窗口尺寸：不再设业务下限（用户要求最小宽高不设下限），仅拒绝明显非法的数值
pub fn restore_size_allowed(w: f64, h: f64) -> bool {
    w.is_finite() && h.is_finite() && w >= 80.0 && h >= 60.0 && w <= 20000.0 && h <= 20000.0
}

/// 窗口外框与 WebView 内容区的位置偏移（关闭系统阴影后应为 0；取非负，仅用于诊断与测试）
fn window_border_offsets(ox: i32, oy: i32, ix: i32, iy: i32) -> (i32, i32) {
    ((ix - ox).max(0), (iy - oy).max(0))
}

#[tauri::command]
fn window_probe(app: AppHandle) -> Value {
    let Some(w) = app.get_webview_window("main") else { return json!({ "ok": false }) };
    let scale = w.scale_factor().unwrap_or(1.0);
    let outer = w.outer_position().ok();
    let inner = w.inner_position().ok();
    let mon = w.current_monitor().ok().flatten();
    let mt = mon.as_ref().map(|m| m.position().y).unwrap_or(0);
    let ml = mon.as_ref().map(|m| m.position().x).unwrap_or(0);
    let ox = outer.map(|p| p.x).unwrap_or(0);
    let oy = outer.map(|p| p.y).unwrap_or(0);
    let ix = inner.map(|p| p.x).unwrap_or(0);
    let iy = inner.map(|p| p.y).unwrap_or(0);
    let (bx, by) = window_border_offsets(ox, oy, ix, iy);
    json!({
        "ok": true,
        /* v2.12.3 起 shadow=false：实际测量内容区相对外框的偏移，正常应为 0 */
        "borderPx": bx,
        "borderPxY": by,
        "scaleFactor": (scale * 100.0).round() / 100.0,
        "outerX": ox,
        "outerY": oy,
        "innerX": ix,
        "innerY": iy,
        "monitorTop": mt,
        "monitorLeft": ml,
        "monitorHeight": mon.as_ref().map(|m| m.size().height as i64).unwrap_or(0),
        "maximized": w.is_maximized().unwrap_or(false),
        "fullscreen": w.is_fullscreen().unwrap_or(false),
        "innerWidth": w.inner_size().ok().map(|s| (s.width as f64 / scale).round() as i64).unwrap_or(0),
        "innerHeight": w.inner_size().ok().map(|s| (s.height as f64 / scale).round() as i64).unwrap_or(0),
        "clientTopGap": iy - mt,
        /* 用户可见缝隙：窗口外框 Y + 实际上边框偏移 - 屏幕上边缘（shadow=false 且贴顶时应为 0） */
        "visibleTopGap": oy + by - mt,
    })
}

#[tauri::command]
fn window_set_size(app: AppHandle, width: u32, height: u32) -> Value {
    let Some(w) = app.get_webview_window("main") else { return json!({ "ok": false }) };
    let _ = w.set_size(tauri::LogicalSize::new(width.max(40), height.max(40)));
    json!({ "ok": true, "wantWidth": width, "wantHeight": height })
}

#[tauri::command]
fn window_move_to(app: AppHandle, x: i32, y: i32) -> Value {
    let Some(w) = app.get_webview_window("main") else { return json!({ "ok": false }) };
    let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    json!({ "ok": true, "x": x, "y": y })
}

#[tauri::command]
fn window_move_to_top(app: AppHandle, offset: Option<i32>) -> Value {
    let Some(w) = app.get_webview_window("main") else { return json!({ "ok": false }) };
    let Ok(Some(m)) = w.current_monitor() else { return json!({ "ok": false }) };
    let off = offset.unwrap_or(2);
    let pos = m.position();
    let x = w.outer_position().map(|p| p.x).unwrap_or(pos.x);
    let _ = w.set_position(tauri::PhysicalPosition::new(x, pos.y + off));
    json!({ "ok": true, "monitorTop": pos.y, "movedTo": pos.y + off })
}

// ---------------------------------------------------------------- video / subtitles

#[tauri::command]
fn video_probe(path: String) -> Value {
    serde_json::to_value(video::probe(&path)).unwrap_or_else(|_| json!({ "ok": false, "error": "探测失败" }))
}

#[tauri::command]
fn video_prepare(path: String, mode: String, video_codec: String, audio_codec: Option<String>, duration_ms: u64, start_seconds: Option<f64>) -> Value {
    imgserver::allow_path(&path);
    let r = video::prepare(&path, &mode, &video_codec, audio_codec.as_deref().unwrap_or(""), duration_ms, start_seconds.unwrap_or(0.0));
    if let Some(out) = r.get("outPath").and_then(|v| v.as_str()) {
        imgserver::allow_path(out);
    }
    r
}

#[tauri::command]
fn video_prepare_seek(path: String, mode: String, video_codec: String, audio_codec: Option<String>, duration_ms: u64, start_ms: u64) -> Value {
    imgserver::allow_path(&path);
    let r = video::prepare_seek(&path, &mode, &video_codec, audio_codec.as_deref().unwrap_or(""), duration_ms, start_ms);
    if let Some(out) = r.get("outPath").and_then(|v| v.as_str()) {
        imgserver::allow_path(out);
    }
    r
}

#[tauri::command]
fn cleanup_seek_temps() -> bool {
    video::cleanup_seek_temps();
    true
}

#[tauri::command]
fn clear_media_cache() -> usize {
    video::clear_cache()
}

#[tauri::command]
fn video_job(id: u32) -> Value {
    video::job_status(id)
}

#[tauri::command]
fn video_cancel(id: u32) -> bool {
    video::cancel(id);
    true
}

#[tauri::command]
fn mpv_init(app: AppHandle) -> Value { mpv::init(&app) }

#[tauri::command]
fn mpv_set_rect(app: AppHandle, x: f64, y: f64, w: f64, h: f64, visible: bool) -> Value {
    let scale = app.get_webview_window("main").and_then(|w| w.scale_factor().ok()).unwrap_or(1.0);
    mpv::set_rect(scale, x, y, w, h, visible)
}
#[tauri::command]
fn mpv_load(path: String, start_seconds: f64, paused: bool, volume: f64, muted: bool, speed: f64) -> Value {
    mpv::load(&path, start_seconds, paused, volume, muted, speed)
}
#[tauri::command]
fn mpv_play_pause() -> Value { mpv::play_pause() }
#[tauri::command]
fn mpv_set_paused(paused: bool) -> Value { mpv::set_paused(paused) }
#[tauri::command]
fn mpv_seek(seconds: f64) -> Value { mpv::seek(seconds) }
#[tauri::command]
fn mpv_set_volume(volume: f64) -> Value { mpv::set_volume(volume) }
#[tauri::command]
fn mpv_set_muted(muted: bool) -> Value { mpv::set_muted(muted) }
#[tauri::command]
fn mpv_set_speed(speed: f64) -> Value { mpv::set_speed(speed) }
#[tauri::command]
fn mpv_set_subtitle(mode: String, path: String, sid: i64, delay_ms: i64, fontsize: f64, visible: bool) -> Value {
    mpv::set_subtitle(&mode, &path, sid, delay_ms, fontsize, visible)
}
#[tauri::command]
fn mpv_get_state() -> Value { mpv::get_state() }
#[tauri::command]
fn mpv_stop() -> Value { mpv::stop() }
#[tauri::command]
fn mpv_screenshot(path: String) -> Value { imgserver::allow_path(&path); mpv::screenshot(&path) }
#[tauri::command]
fn mpv_shutdown() -> Value { mpv::shutdown(); video::shutdown_all_jobs(); json!({ "ok": true }) }

#[tauri::command]
fn subtitle_find(path: String) -> Value {
    Value::Array(video::subtitle_find(&path))
}

#[tauri::command]
fn subtitle_read(path: String) -> Value {
    video::subtitle_read(&path)
}

#[tauri::command]
fn subtitle_extract(path: String, index: usize) -> Value {
    video::subtitle_extract(&path, index)
}

#[tauri::command]
fn update_test_write(state: State<AppState>, report: Value) -> bool {
    exit_cleanup();
    if let Some(out) = &state.update_out {
        if let Some(dir) = out.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(out, serde_json::to_string_pretty(&report).unwrap_or_default());
        true
    } else {
        false
    }
}

#[tauri::command]
fn update_test_fail(state: State<AppState>, report: Value) {
    let _ = update_test_write(state, report);
    std::thread::sleep(std::time::Duration::from_millis(40));
    exit_cleanup();
        std::process::exit(1);
}

#[tauri::command]
async fn update_check(proxy_pref: Option<String>) -> Value {
    let pref = proxy_pref.unwrap_or_else(|| "auto".into());
    match tauri::async_runtime::spawn_blocking(move || update::check_update(&pref)).await {
        Ok(v) => v,
        Err(e) => json!({ "ok": false, "error": format!("检查更新失败：{}", e) }),
    }
}

#[tauri::command]
fn update_download(url: String, digest: Option<String>, expected_size: Option<u64>, filename: String, proxy_pref: Option<String>) -> Value {
    update::start_download(&url, digest.as_deref().unwrap_or(""), expected_size.unwrap_or(0), &filename, &proxy_pref.unwrap_or_else(|| "auto".into()))
}

#[tauri::command]
fn update_download_status(id: u32) -> Value {
    update::download_status(id)
}

#[tauri::command]
fn update_cancel_download(id: u32) -> bool {
    update::cancel_download(id);
    true
}

#[tauri::command]
fn update_apply(new_file: String, target_override: Option<String>) -> Value {
    update::apply_update(&new_file, target_override)
}

#[tauri::command]
fn open_external(url: String) -> bool {
    update::open_external(&url)
}

#[tauri::command]
fn persist_write(state: State<AppState>, report: Value) -> bool {
    exit_cleanup();
    if let Some(out) = &state.persist_out {
        if let Some(dir) = out.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(out, serde_json::to_string_pretty(&report).unwrap_or_default());
        true
    } else {
        false
    }
}

#[tauri::command]
fn persist_fail(state: State<AppState>, report: Value) {
    let _ = persist_write(state, report);
    std::thread::sleep(std::time::Duration::from_millis(40));
    exit_cleanup();
        std::process::exit(1);
}

#[tauri::command]
fn audio_meta(path: String) -> Value {
    audio_meta::read_meta(&path)
}

#[tauri::command]
fn file_info(path: String) -> Value {
    let lp = fs_ops::long_path(&path);
    let p = std::path::Path::new(&lp);
    let md = match std::fs::metadata(p) {
        Ok(m) => m,
        Err(_) => return json!({ "ok": false, "error": "文件不存在或已被移动" }),
    };
    let name = p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = natural::ext_of(&name);
    let kind = if md.is_dir() {
        "folder"
    } else if natural::is_image_file(&name) {
        "image"
    } else if natural::is_video_file(&name) {
        "video"
    } else if natural::is_audio_file(&name) {
        "audio"
    } else {
        "other"
    };
    let mtime = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64() * 1000.0)
        .unwrap_or(0.0);
    let mut out = json!({
        "ok": true,
        "name": name,
        "path": path,
        "ext": ext,
        "kind": kind,
        "size": md.len(),
        "mtimeMs": mtime,
        "isDir": md.is_dir(),
        "readonly": md.permissions().readonly(),
    });
    if kind == "image" {
        if let Some(s) = image_meta::probe_file(&path) {
            out["width"] = json!(s.width);
            out["height"] = json!(s.height);
        }
    }
    out
}

#[tauri::command]
fn media_codecs(path: String) -> Value {
    codec_sniff::sniff(&path)
}

// ---------------------------------------------------------------- run

pub fn run() {
    debug_log_line("run() entered");
    let start = std::time::Instant::now();
    /* 后台缓存治理：窗口就绪约 1 秒后清理遗留 seek 临时文件并按配额清理 media-cache（不阻塞启动） */
    std::thread::spawn(|| {
        /* 后台预热解码/编码能力探测（不阻塞窗口就绪与启动基准） */
        video::warm_codec_probes();
        std::thread::sleep(std::time::Duration::from_millis(1000));
        video::cleanup_seek_temps();
        video::cleanup_orphan_cache();
        video::maybe_prune_media_cache(false);
    });
    let server = match imgserver::start() {
        Ok(s) => s,
        Err(e) => {
            debug_log_line(&format!("imgserver start failed: {}", e));
            eprintln!("PV LOOK 无法启动本地媒体服务：{}", e);
            return;
        }
    };
    let loaded = settings::load();
    let hide_window = env_flag("POT_HIDE_WINDOW");
    let smoke_ms = std::env::var("POT_SMOKE_EXIT_MS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    let state = AppState {
        start,
        cache: FolderCache::default(),
        server,
        settings: Mutex::new(loaded.clone()),
        hide_window,
        startup_out: env_path("POT_STARTUP_OUT"),
        smoke_file: env_path("POT_SMOKE_FILE"),
        smoke_ms,
        smoke_shot: env_path("POT_SMOKE_SHOT"),
        selftest_out: env_path("POT_SELFTEST_OUT"),
        selftest_config: env_json("POT_SELFTEST_CONFIG"),
        perf_out: env_path("POT_PERF_OUT"),
        perf_label: std::env::var("POT_PERF_LABEL").unwrap_or_else(|_| "latest".into()),
        perf_config: env_json("POT_PERF_CONFIG"),
        persist_out: env_path("POT_PERSIST_OUT"),
        persist_config: env_json("POT_PERSIST_CONFIG"),
        update_out: env_path("POT_UPDATE_OUT"),
        update_config: env_json("POT_UPDATE_TEST_CONFIG"),
        argv_paths: argv_paths(),
        always_on_top: Mutex::new(false),
        ready: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
    };

    imgserver::allow_paths(state.argv_paths.iter().map(|s| s.as_str()));
    let win_x = loaded.get("window").and_then(|w| w.get("x")).and_then(|v| v.as_i64());
    let win_y = loaded.get("window").and_then(|w| w.get("y")).and_then(|v| v.as_i64());
    let win_w = loaded.get("window").and_then(|w| w.get("width")).and_then(|v| v.as_f64());
    let win_h = loaded.get("window").and_then(|w| w.get("height")).and_then(|v| v.as_f64());
    let win_max = loaded
        .get("window")
        .and_then(|w| w.get("maximized"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let on_top = loaded.get("alwaysOnTop").and_then(|v| v.as_bool()).unwrap_or(false);

    tauri::Builder::default()
        .manage(state)
        .setup(move |app| {
            debug_log_line(&format!("setup done +{}ms", app.state::<AppState>().start.elapsed().as_millis()));
            if let Some(w) = app.get_webview_window("main") {
                use tauri::{PhysicalPosition, PhysicalSize};
                let scale = w.scale_factor().unwrap_or(1.0);
                if let (Some(x), Some(y)) = (win_x, win_y) {
                    if x > -20000 && y > -20000 {
                        let _ = w.set_position(PhysicalPosition::new((x as f64 * scale) as i32, (y as f64 * scale) as i32));
                    }
                }
                if let (Some(ww), Some(hh)) = (win_w, win_h) {
                    if restore_size_allowed(ww, hh) {
                        let _ = w.set_size(PhysicalSize::new((ww * scale) as u32, (hh * scale) as u32));
                    }
                }
                if win_max {
                    let _ = w.maximize();
                }
                if on_top {
                    let _ = w.set_always_on_top(true);
                    *app.state::<AppState>().always_on_top.lock().unwrap_or_else(|e| e.into_inner()) = true;
                }
                let _ = w.set_title("PV LOOK");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_init,
            renderer_ready,
            list_folder,
            list_children,
            resolve_path,
            probe_image,
            video_probe,
            mpv_init,
            mpv_set_rect,
            mpv_load,
            mpv_play_pause,
            mpv_set_paused,
            mpv_seek,
            mpv_set_volume,
            mpv_set_muted,
            mpv_set_speed,
            mpv_set_subtitle,
            mpv_get_state,
            mpv_stop,
            mpv_screenshot,
            mpv_shutdown,
            video_prepare,
            video_prepare_seek,
            cleanup_seek_temps,
            clear_media_cache,
            video_job,
            video_cancel,
            subtitle_find,
            subtitle_read,
            subtitle_extract,
            audio_meta,
            media_codecs,
            file_info,
            persist_write,
            persist_fail,
            update_test_write,
            update_test_fail,
            update_check,
            update_download,
            update_download_status,
            update_cancel_download,
            update_apply,
            open_external,
            window_probe,
            window_set_size,
            window_move_to,
            window_move_to_top,
            rename_image,
            trash_image,
            reveal,
            pick_file,
            pick_folder,
            save_settings,
            flush_settings,
            save_window_state,
            set_always_on_top,
            app_memory,
            smoke_snapshot,
            selftest_done,
            perf_done,
            path_exists,
            remove_tree,
            debug_log,
            emit_open_paths
        ])
        .build(tauri::generate_context!())
        .expect("构建 PV LOOK 失败")
        .run(move |app, event| {
            if let tauri::RunEvent::WindowEvent { label, event, .. } = &event {
                if label == "main" {
                    if let tauri::WindowEvent::CloseRequested { .. } | tauri::WindowEvent::Destroyed = event {
                        let snapshot = app.state::<AppState>().settings.lock().unwrap_or_else(|e| e.into_inner()).clone();
                        let _ = settings::write(&snapshot);
                        mpv::shutdown();
                        video::shutdown_all_jobs();
                    }
                }
            }
            if let tauri::RunEvent::ExitRequested { .. } = event {
                let snapshot = app.state::<AppState>().settings.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let _ = settings::write(&snapshot);
                mpv::shutdown();
                video::shutdown_all_jobs();
            }
            if let tauri::RunEvent::Exit = event {
                mpv::shutdown();
                video::shutdown_all_jobs();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::restore_size_allowed;
    use super::window_border_offsets;

    #[test]
    fn automation_mode_guards_external_spawns() {
        const KEYS: [&str; 13] = [
            "POT_HIDE_WINDOW", "POT_SELFTEST_OUT", "POT_SELFTEST_CONFIG", "POT_PERF_OUT", "POT_PERF_CONFIG",
            "POT_STARTUP_OUT", "POT_PERSIST_OUT", "POT_PERSIST_CONFIG", "POT_UPDATE_OUT", "POT_UPDATE_TEST_CONFIG",
            "POT_SMOKE_EXIT_MS", "POT_SMOKE_FILE", "POT_SMOKE_SHOT",
        ];
        let saved: Vec<Option<String>> = KEYS.iter().map(|k| std::env::var(k).ok()).collect();
        for k in KEYS { std::env::remove_var(k); }
        assert!(!super::automation_mode());
        let p = std::env::temp_dir().join(format!("pvlook-reveal-guard-{}.txt", std::process::id()));
        let _ = std::fs::write(&p, b"x");
        std::env::set_var("POT_SELFTEST_OUT", "guard-test");
        assert!(super::automation_mode());
        /* 测试模式：reveal 只校验存在并返回 true，不启动 explorer；open_external 不启动 cmd；pick 不弹对话框 */
        assert!(crate::fs_ops::reveal_in_folder(&p.to_string_lossy()));
        assert!(!crate::fs_ops::reveal_in_folder("Z:\\no-such-file-pvlook-guard.txt"));
        assert!(crate::update::open_external("https://example.com/"));
        assert!(!crate::update::open_external("file:///C:/Windows"));
        assert_eq!(crate::pick::pick_file(None), None);
        assert_eq!(crate::pick::pick_folder(None), None);
        std::env::remove_var("POT_SELFTEST_OUT");
        let _ = std::fs::remove_file(&p);
        for (k, v) in KEYS.iter().zip(saved) {
            if let Some(x) = v { std::env::set_var(k, x); }
        }
    }

    #[test]
    fn restore_size_has_no_business_lower_bound() {
        // 小尺寸必须允许（原先被 780x520 拒绝）
        assert!(restore_size_allowed(320.0, 200.0));
        assert!(restore_size_allowed(200.0, 140.0));
        assert!(restore_size_allowed(80.0, 60.0));
        assert!(restore_size_allowed(779.0, 519.0));
        assert!(restore_size_allowed(1280.0, 820.0));
        // 仅拒绝明显非法值
        assert!(!restore_size_allowed(79.0, 500.0));
        assert!(!restore_size_allowed(300.0, 59.0));
        assert!(!restore_size_allowed(f64::NAN, 400.0));
        assert!(!restore_size_allowed(30000.0, 400.0));
    }

    #[test]
    fn window_border_offsets_actual_measurement() {
        // 关闭系统阴影后内容区与外框对齐，无透明内缩
        assert_eq!(window_border_offsets(100, 200, 100, 200), (0, 0));
        // 若未来重新出现预留边距也能正确测量（非负）
        assert_eq!(window_border_offsets(100, 200, 108, 208), (8, 8));
        assert_eq!(window_border_offsets(100, 200, 99, 198), (0, 0));
    }

    #[test]
    fn tree_data_max_nodes_pure_clamps() {
        assert_eq!(super::parse_tree_data_max_nodes(None), 400);
        assert_eq!(super::parse_tree_data_max_nodes(Some("1")), 5);
        assert_eq!(super::parse_tree_data_max_nodes(Some("5")), 5);
        assert_eq!(super::parse_tree_data_max_nodes(Some("123")), 123);
        assert_eq!(super::parse_tree_data_max_nodes(Some("999999")), 100_000);
        assert_eq!(super::parse_tree_data_max_nodes(Some("abc")), 400);
        assert_eq!(super::parse_tree_data_max_nodes(Some("-3")), 400);
    }

    #[test]
    fn malformed_image_headers_do_not_panic() {
        let mut cases: Vec<Vec<u8>> = Vec::new();
        for len in 0..64usize {
            cases.push(vec![0xFFu8; len]);
            cases.push(vec![0x89u8; len]);
            cases.push((0..len).map(|i| (i * 37) as u8).collect());
        }
        for c in &cases {
            let _ = crate::image_meta::size_from_bytes(c);
        }
        // 截断的 JPEG SOF / WebP / PNG 头
        let _ = crate::image_meta::size_from_bytes(&[0xFF, 0xD8, 0xFF, 0xC0, 0x00, 0x02]);
        let _ = crate::image_meta::size_from_bytes(&[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x00]);
        let _ = crate::image_meta::size_from_bytes(b"RIFF\0\0\0\0WEBPVP8X");
    }

    #[test]
    fn malformed_audio_headers_do_not_panic() {
        for len in 0..96usize {
            let mut b = vec![0u8; len];
            if len >= 3 {
                b[0] = b'I'; b[1] = b'D'; b[2] = b'3';
            }
            if len >= 4 { b[3] = (len % 6) as u8; }
            if len >= 10 { b[9] = 0xFF; }
            let _ = crate::audio_meta::parse_id3v2(&b);
            let _ = crate::audio_meta::parse_mpeg_frame_header(&b);
        }
        let _ = crate::audio_meta::parse_id3v2(&[b'I', b'D', b'3', 4, 0, 0, 0x7F, 0x7F, 0x7F, 0x7F]);
        let _ = crate::audio_meta::parse_mpeg_frame_header(&[0xFF, 0xFB, 0x90, 0x00]);
    }

    #[test]
    fn malformed_mp4_boxes_do_not_panic() {
        for len in 0..80usize {
            let mut b = vec![0u8; len];
            if len >= 8 { b[4..8].copy_from_slice(b"moov"); }
            let _ = crate::codec_sniff::parse_moov_tracks(&b);
            if len >= 8 { b[4..8].copy_from_slice(b"trak"); }
            let _ = crate::codec_sniff::parse_moov_tracks(&b);
        }
        // 嵌套 box 尺寸异常（超大/为 0/为 1）
        let bad = vec![0u8, 0, 0, 0, b'm', b'o', b'o', b'v', 0xFF, 0xFF, 0xFF, 0xFF, b't', b'r', b'a', b'k'];
        let _ = crate::codec_sniff::parse_moov_tracks(&bad);
    }

    #[test]
    fn path_exists_raw_checks_real_files_without_test_mode() {
        /* 回归：path_exists 曾在非 selftest/perf 模式恒返回 false，导致正常使用中点击默认专辑条目被误报「文件不存在」 */
        let dir = std::env::temp_dir().join(format!("pvlook-path-exists-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("video.mp4");
        std::fs::write(&f, b"x").unwrap();
        assert!(super::path_exists_raw(&f.to_string_lossy()));
        assert!(super::path_exists_raw(&dir.to_string_lossy()));
        assert!(!super::path_exists_raw(&dir.join("missing.mp4").to_string_lossy()));
        assert!(!super::path_exists_raw(""));
        assert!(!super::path_exists_raw("   "));
        let _ = std::fs::remove_dir_all(&dir);
    }

}
