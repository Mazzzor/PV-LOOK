mod audio_meta;
mod capture;
mod codec_sniff;
mod fs_ops;
mod image_meta;
mod imgserver;
mod natural;
mod pick;
mod settings;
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
    pub argv_paths: Vec<String>,
    pub always_on_top: Mutex<bool>,
    pub ready: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

fn env_flag(name: &str) -> bool {
    std::env::var(name).map(|v| v == "1").unwrap_or(false)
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
    let s = state.settings.lock().unwrap().clone();
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "initElapsedMs": state.start.elapsed().as_millis() as u64,
        "platform": std::env::consts::OS,
        "backend": "tauri",
        "prefs": s.get("prefs").cloned().unwrap_or(json!({})),
        "alwaysOnTop": s.get("alwaysOnTop").and_then(|v| v.as_bool()).unwrap_or(false),
        "initialPaths": state.argv_paths.clone(),
        "hideWindow": state.hide_window,
        "imageBase": state.server.base.clone(),
        "imageToken": state.server.token.clone(),
        "smokeMs": state.smoke_ms,
        "smokeFile": state.smoke_file.as_ref().map(|p| p.display().to_string()),
        "smokeShot": state.smoke_shot.as_ref().map(|p| p.display().to_string()),
        "selftest": state.selftest_config.clone(),
        "perf": state.perf_config.clone(),
        "persist": state.persist_config.clone(),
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
        Ok(d) => serde_json::to_value(d).unwrap_or(json!({ "error": "序列化失败" })),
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
        json!({ "kind": "image", "folder": parent, "file": path })
    } else if natural::is_video_file(&name) {
        let parent = p.parent().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        json!({ "kind": "video", "folder": parent, "file": path })
    } else if natural::is_audio_file(&name) {
        let parent = p.parent().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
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
        let mut s = state.settings.lock().unwrap();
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
        let mut s = state.settings.lock().unwrap();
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
    *state.always_on_top.lock().unwrap() = flag;
    let mut s = state.settings.lock().unwrap();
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
    std::process::exit(0);
}

#[tauri::command]
fn selftest_done(state: State<AppState>, report: Value) {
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

#[tauri::command]
fn path_exists(state: State<AppState>, path: String) -> bool {
    if !test_mode(&state) {
        return false;
    }
    let lp = fs_ops::long_path(&path);
    std::path::Path::new(&lp).exists()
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
    std::fs::remove_dir_all(p).is_ok()
}

fn test_mode(state: &State<AppState>) -> bool {
    state.selftest_out.is_some() || state.perf_out.is_some()
}

fn debug_log_line(msg: &str) {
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

// ---------------------------------------------------------------- video / subtitles

#[tauri::command]
fn video_probe(path: String) -> Value {
    serde_json::to_value(video::probe(&path)).unwrap_or_else(|_| json!({ "ok": false, "error": "探测失败" }))
}

#[tauri::command]
fn video_prepare(path: String, mode: String, video_codec: String, audio_codec: Option<String>, duration_ms: u64) -> Value {
    video::prepare(&path, &mode, &video_codec, audio_codec.as_deref().unwrap_or(""), duration_ms)
}

#[tauri::command]
fn video_prepare_seek(path: String, mode: String, video_codec: String, audio_codec: Option<String>, duration_ms: u64, start_ms: u64) -> Value {
    video::prepare_seek(&path, &mode, &video_codec, audio_codec.as_deref().unwrap_or(""), duration_ms, start_ms)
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
fn persist_write(state: State<AppState>, report: Value) -> bool {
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
    std::process::exit(1);
}

#[tauri::command]
fn audio_meta(path: String) -> Value {
    audio_meta::read_meta(&path)
}

#[tauri::command]
fn media_codecs(path: String) -> Value {
    codec_sniff::sniff(&path)
}

// ---------------------------------------------------------------- run

pub fn run() {
    debug_log_line("run() entered");
    let start = std::time::Instant::now();
    let server = imgserver::start().expect("无法启动本地图片服务");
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
        argv_paths: argv_paths(),
        always_on_top: Mutex::new(false),
        ready: std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
    };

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
                    if ww >= 780.0 && hh >= 520.0 {
                        let _ = w.set_size(PhysicalSize::new((ww * scale) as u32, (hh * scale) as u32));
                    }
                }
                if win_max {
                    let _ = w.maximize();
                }
                if on_top {
                    let _ = w.set_always_on_top(true);
                    *app.state::<AppState>().always_on_top.lock().unwrap() = true;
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
            persist_write,
            persist_fail,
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
                        let snapshot = app.state::<AppState>().settings.lock().unwrap().clone();
                        let _ = settings::write(&snapshot);
                    }
                }
            }
            if let tauri::RunEvent::ExitRequested { .. } = event {
                let snapshot = app.state::<AppState>().settings.lock().unwrap().clone();
                let _ = settings::write(&snapshot);
            }
        });
}
