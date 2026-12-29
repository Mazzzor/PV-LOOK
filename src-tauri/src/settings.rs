//! 设置持久化（与 Electron 版 settings.json 同结构，便于迁移）

use serde_json::{json, Value};
use std::path::PathBuf;

pub fn default_settings() -> Value {
    json!({
        "window": { "x": null, "y": null, "width": 1280, "height": 820, "maximized": false },
        "alwaysOnTop": false,
        "prefs": {
            "lastFolder": null,
            "lastFile": null,
            "slideshowIntervalMs": 3000,
            "sidebarVisible": true,
            "wheelMode": "zoom",
            "sortMode": "name-asc",
            "treeRoots": [],
            "hiddenFolders": [],
            "videoVolume": 100,
            "videoMuted": false,
            "videoSpeed": 1,
            "subtitleEnabled": true,
            "subtitleSize": 28,
            "subtitleDelayMs": 0,
            "videoPositions": {},
            "updateProxy": "auto"
        }
    })
}

pub fn settings_dir() -> PathBuf {
    if let Ok(p) = std::env::var("POT_USER_DATA") {
        if !p.is_empty() {
            return PathBuf::from(p);
        }
    }
    let base = std::env::var("APPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| dirs_fallback());
    base.join("PVLOOK")
}

/// 旧版（v2.1.0 及更早，应用名 Pot 看图）设置目录：仅用于首次迁移读取
fn legacy_settings_path() -> Option<PathBuf> {
    let base = std::env::var("APPDATA").ok().map(PathBuf::from)?;
    Some(base.join("PotImageViewer").join("settings.json"))
}

fn dirs_fallback() -> PathBuf {
    let home = std::env::var("USERPROFILE").unwrap_or_else(|_| ".".into());
    PathBuf::from(home).join("AppData").join("Roaming")
}

pub fn settings_path() -> PathBuf {
    settings_dir().join("settings.json")
}

/// 设置文件损坏时先把原文件备份为 settings.json.bak（覆盖旧 bak），便于用户恢复
fn backup_corrupt(path: &std::path::Path) -> bool {
    let bak = path.with_file_name("settings.json.bak");
    let _ = std::fs::remove_file(&bak);
    std::fs::copy(path, &bak).is_ok()
}

pub fn load() -> Value {
    let path = settings_path();
    let raw = match std::fs::read(&path) {
        Ok(bytes) => bytes,
        Err(_) => {
            // 首次运行 PV LOOK：尝试沿用旧版设置（不修改旧文件，仅读取）
            if std::env::var("POT_USER_DATA").is_err() {
                if let Some(legacy) = legacy_settings_path() {
                    if let Ok(s) = std::fs::read_to_string(legacy) {
                        if let Ok(v) = serde_json::from_str::<Value>(&s) {
                            return sanitize(&v);
                        }
                    }
                }
            }
            return default_settings();
        }
    };
    let parsed: Result<Value, ()> = match std::str::from_utf8(&raw) {
        Ok(s) => serde_json::from_str::<Value>(s).map_err(|_| ()),
        Err(_) => Err(()),
    };
    match parsed {
        Ok(v) => sanitize(&v),
        Err(_) => {
            /* 损坏：先备份原文件（覆盖旧 bak），再返回默认值；写盘失败也不 panic */
            let _ = backup_corrupt(&path);
            default_settings()
        }
    }
}

/// 只接受已知字段，避免损坏/异常数据
pub fn sanitize(raw: &Value) -> Value {
    let mut out = default_settings();
    if let Some(w) = raw.get("window").and_then(|w| w.as_object()) {
        let ow = out["window"].as_object_mut().unwrap();
        for k in ["x", "y", "width", "height"] {
            if let Some(v) = w.get(k).and_then(|v| v.as_f64()) {
                ow.insert(k.into(), json!(v as i64));
            }
        }
        if let Some(m) = w.get("maximized").and_then(|v| v.as_bool()) {
            ow.insert("maximized".into(), json!(m));
        }
    }
    if let Some(a) = raw.get("alwaysOnTop").and_then(|v| v.as_bool()) {
        out["alwaysOnTop"] = json!(a);
    }
    if let Some(p) = raw.get("prefs").and_then(|p| p.as_object()) {
        let op = out["prefs"].as_object_mut().unwrap();
        for k in ["lastFolder", "lastFile"] {
            match p.get(k) {
                Some(Value::String(s)) if !s.is_empty() => {
                    op.insert(k.into(), json!(s));
                }
                Some(Value::Null) => {
                    op.insert(k.into(), Value::Null);
                }
                _ => {}
            }
        }
        if let Some(v) = p.get("slideshowIntervalMs").and_then(|v| v.as_f64()) {
            if (2000.0..=5000.0).contains(&v) {
                op.insert("slideshowIntervalMs".into(), json!(v as i64));
            }
        }
        if let Some(v) = p.get("sidebarVisible").and_then(|v| v.as_bool()) {
            op.insert("sidebarVisible".into(), json!(v));
        }
        if let Some(v) = p.get("wheelMode").and_then(|v| v.as_str()) {
            if v == "zoom" || v == "page" {
                op.insert("wheelMode".into(), json!(v));
            }
        }
        if let Some(v) = p.get("sortMode").and_then(|v| v.as_str()) {
            if ["name-asc", "name-desc", "time-desc", "time-asc"].contains(&v) {
                op.insert("sortMode".into(), json!(v));
            }
        }
        for k in ["treeRoots", "hiddenFolders"] {
            if let Some(arr) = p.get(k).and_then(|v| v.as_array()) {
                let cleaned: Vec<String> = arr
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .filter(|s| !s.is_empty())
                    .take(if k == "treeRoots" { 50 } else { 500 })
                    .collect();
                op.insert(k.into(), json!(cleaned));
            }
        }
        /* 播放器设置（音量/静音/倍速/字幕/续播位置）—— 必须纳入白名单，否则 merge_patch/load 会把它们过滤掉 */
        if let Some(v) = p.get("videoVolume").and_then(|v| v.as_f64()) {
            if v.is_finite() {
                op.insert("videoVolume".into(), json!(v.round().clamp(0.0, 100.0) as i64));
            }
        }
        if let Some(v) = p.get("videoMuted").and_then(|v| v.as_bool()) {
            op.insert("videoMuted".into(), json!(v));
        }
        if let Some(v) = p.get("videoSpeed").and_then(|v| v.as_f64()) {
            if [0.5, 0.75, 1.0, 1.25, 1.5, 2.0].contains(&v) {
                op.insert("videoSpeed".into(), json!(v));
            }
        }
        if let Some(v) = p.get("subtitleEnabled").and_then(|v| v.as_bool()) {
            op.insert("subtitleEnabled".into(), json!(v));
        }
        if let Some(v) = p.get("subtitleSize").and_then(|v| v.as_f64()) {
            if v.is_finite() {
                op.insert("subtitleSize".into(), json!(v.round().clamp(12.0, 72.0) as i64));
            }
        }
        if let Some(v) = p.get("subtitleDelayMs").and_then(|v| v.as_f64()) {
            if v.is_finite() {
                op.insert("subtitleDelayMs".into(), json!(v.round().clamp(-10000.0, 10000.0) as i64));
            }
        }
        if let Some(v) = p.get("updateProxy").and_then(|v| v.as_str()) {
            let t = v.trim();
            let ok = t.eq_ignore_ascii_case("auto")
                || t.eq_ignore_ascii_case("direct")
                || ((t.starts_with("http://") || t.starts_with("https://") || t.starts_with("socks5://") || t.starts_with("socks5h://")) && t.len() <= 200 && !t.chars().any(|c| c.is_whitespace() || c.is_control()));
            if ok {
                op.insert("updateProxy".into(), json!(t));
            }
        }
        if let Some(obj) = p.get("videoPositions").and_then(|v| v.as_object()) {
            let mut map = serde_json::Map::new();
            for (k, v) in obj {
                if k.is_empty() || map.len() >= 200 {
                    continue;
                }
                if let Some(n) = v.as_f64() {
                    if n.is_finite() && n > 0.0 && n < 100000.0 {
                        map.insert(k.clone(), json!((n * 10.0).round() / 10.0));
                    }
                }
            }
            op.insert("videoPositions".into(), Value::Object(map));
        }
    }
    out
}

/// 合并 prefs 补丁（前端 debounce 后调用）
pub fn merge_patch(current: &mut Value, patch: &Value) {
    let clean = sanitize(&json!({ "prefs": patch }));
    let src = match clean.get("prefs").cloned().and_then(|v| v.as_object().cloned()) {
        Some(o) => o,
        None => return,
    };
    let keys: Vec<String> = match patch.as_object() {
        Some(o) => o.keys().cloned().collect(),
        None => return,
    };
    if let Some(dst) = current.get_mut("prefs").and_then(|p| p.as_object_mut()) {
        for k in keys {
            if let Some(v) = src.get(&k) {
                dst.insert(k, v.clone());
            }
        }
    }
}

pub fn set_window(current: &mut Value, x: i64, y: i64, width: i64, height: i64, maximized: bool) {
    let w = current.get_mut("window").and_then(|v| v.as_object_mut());
    if let Some(w) = w {
        w.insert("x".into(), json!(x));
        w.insert("y".into(), json!(y));
        w.insert("width".into(), json!(width));
        w.insert("height".into(), json!(height));
        w.insert("maximized".into(), json!(maximized));
    }
}

pub fn write(current: &Value) -> std::io::Result<()> {
    let path = settings_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    /* 原子替换：tmp 带 pid，直接 rename 覆盖旧文件（Windows Rust rename 覆盖已存在文件），中间不存在原文件消失窗口 */
    let tmp = path.with_file_name(format!("settings.{}.json.tmp", std::process::id()));
    let data = serde_json::to_string_pretty(current)?;
    if let Err(e) = std::fs::write(&tmp, data) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    match std::fs::rename(&tmp, &path) {
        Ok(()) => Ok(()),
        Err(_) => {
            /* 回退策略：先备份旧文件，再替换；失败时恢复备份并清理自己的 tmp，绝不在成功前删除唯一有效文件 */
            let bak = path.with_file_name("settings.json.bak");
            let had_old = path.exists();
            if had_old {
                let _ = std::fs::remove_file(&bak);
                let _ = std::fs::copy(&path, &bak);
            }
            match std::fs::rename(&tmp, &path) {
                Ok(()) => {
                    if had_old {
                        let _ = std::fs::remove_file(&bak);
                    }
                    Ok(())
                }
                Err(e2) => {
                    if had_old && !path.exists() {
                        let _ = std::fs::rename(&bak, &path);
                    }
                    let _ = std::fs::remove_file(&tmp);
                    Err(e2)
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_keeps_known_keys_only() {
        let raw = json!({
            "window": { "x": 10, "y": 20, "width": 1200, "height": 800, "maximized": true, "junk": 1 },
            "alwaysOnTop": true,
            "prefs": {
                "lastFolder": "D:\\pics",
                "slideshowIntervalMs": 9999,
                "wheelMode": "page",
                "sortMode": "time-desc",
                "treeRoots": ["D:\\pics", 5, ""],
                "hiddenFolders": ["d:\\x"],
                "evil": "<script>"
            },
            "other": "x"
        });
        let s = sanitize(&raw);
        assert_eq!(s["window"]["x"], 10);
        assert_eq!(s["alwaysOnTop"], true);
        assert_eq!(s["prefs"]["lastFolder"], "D:\\pics");
        assert_eq!(s["prefs"]["slideshowIntervalMs"], 3000); // 越界回落默认
        assert_eq!(s["prefs"]["wheelMode"], "page");
        assert_eq!(s["prefs"]["sortMode"], "time-desc");
        assert_eq!(s["prefs"]["treeRoots"], json!(["D:\\pics"]));
        assert_eq!(s["prefs"]["hiddenFolders"], json!(["d:\\x"]));
        assert!(s["prefs"].get("evil").is_none());
        assert!(s.get("other").is_none());
        assert!(s["window"].get("junk").is_none());
    }

    #[test]
    fn merge_patch_updates_only_given_keys() {
        let mut cur = default_settings();
        merge_patch(&mut cur, &json!({ "sortMode": "name-desc", "lastFile": "D:\\a.png" }));
        assert_eq!(cur["prefs"]["sortMode"], "name-desc");
        assert_eq!(cur["prefs"]["lastFile"], "D:\\a.png");
        assert_eq!(cur["prefs"]["slideshowIntervalMs"], 3000);
        merge_patch(&mut cur, &json!({ "slideshowIntervalMs": 4000 }));
        assert_eq!(cur["prefs"]["slideshowIntervalMs"], 4000);
        assert_eq!(cur["prefs"]["sortMode"], "name-desc");
    }

    #[test]
    fn media_prefs_survive_merge_and_sanitize() {
        let mut cur = default_settings();
        merge_patch(
            &mut cur,
            &json!({
                "videoVolume": 37,
                "videoMuted": true,
                "videoSpeed": 1.5,
                "subtitleEnabled": false,
                "subtitleSize": 30,
                "subtitleDelayMs": 250,
                "videoPositions": { "D:\\v\\a.mp4": 42.5, "bad": -3 }
            }),
        );
        assert_eq!(cur["prefs"]["videoVolume"], 37);
        assert_eq!(cur["prefs"]["videoMuted"], true);
        assert_eq!(cur["prefs"]["videoSpeed"], 1.5);
        assert_eq!(cur["prefs"]["subtitleEnabled"], false);
        assert_eq!(cur["prefs"]["subtitleSize"], 30);
        assert_eq!(cur["prefs"]["subtitleDelayMs"], 250);
        assert_eq!(cur["prefs"]["videoPositions"], json!({ "D:\\v\\a.mp4": 42.5 }));
        // 重新载入时的 sanitize 不得丢失这些字段
        let again = sanitize(&cur);
        assert_eq!(again["prefs"]["videoVolume"], 37);
        assert_eq!(again["prefs"]["videoMuted"], true);
        assert_eq!(again["prefs"]["videoSpeed"], 1.5);
        assert_eq!(again["prefs"]["videoPositions"]["D:\\v\\a.mp4"], 42.5);
        // 非法/越界值：夹取或回落默认
        let mut c2 = default_settings();
        merge_patch(&mut c2, &json!({ "videoVolume": 999, "videoSpeed": 9, "videoMuted": "x", "subtitleSize": 1 }));
        assert_eq!(c2["prefs"]["videoVolume"], 100);
        assert_eq!(c2["prefs"]["videoSpeed"], 1);
        assert_eq!(c2["prefs"]["videoMuted"], false);
        assert_eq!(c2["prefs"]["subtitleSize"], 12);
    }

    #[test]
    fn default_shape() {
        let d = default_settings();
        assert_eq!(d["window"]["width"], 1280);
        assert_eq!(d["prefs"]["sortMode"], "name-asc");
        assert_eq!(d["prefs"]["treeRoots"], json!([]));
        assert_eq!(d["prefs"]["videoVolume"], 100);
        assert_eq!(d["prefs"]["videoMuted"], false);
    }

    static ENV_LOCK_S: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn corrupt_settings_backed_up_to_bak() {
        let _g = ENV_LOCK_S.lock().unwrap_or_else(|e| e.into_inner());
        let prev = std::env::var("POT_USER_DATA").ok();
        let dir = std::env::temp_dir().join(format!("pvlook-settings-corrupt-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("POT_USER_DATA", &dir);
        let path = settings_path();
        std::fs::write(&path, b"{ not valid json !!").unwrap();
        let v = load();
        assert_eq!(v["prefs"]["sortMode"], "name-asc", "corrupt file falls back to defaults");
        let bak = path.with_file_name("settings.json.bak");
        assert!(bak.exists(), "backup created");
        assert_eq!(std::fs::read(&bak).unwrap(), b"{ not valid json !!", "backup keeps original bytes");
        /* 二次损坏覆盖旧 bak */
        std::fs::write(&path, b"second-corrupt").unwrap();
        let _ = load();
        assert_eq!(std::fs::read(&bak).unwrap(), b"second-corrupt");
        /* 非 UTF-8 字节同样备份并回落默认 */
        std::fs::write(&path, [0xFFu8, 0xFE, 0x00, 0x01]).unwrap();
        let v2 = load();
        assert_eq!(v2["prefs"]["videoVolume"], 100);
        assert_eq!(std::fs::read(&bak).unwrap(), vec![0xFFu8, 0xFE, 0x00, 0x01]);
        std::env::remove_var("POT_USER_DATA");
        if let Some(x) = prev { std::env::set_var("POT_USER_DATA", x); }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_failure_returns_err_without_panic() {
        let _g = ENV_LOCK_S.lock().unwrap_or_else(|e| e.into_inner());
        let prev = std::env::var("POT_USER_DATA").ok();
        let blocker = std::env::temp_dir().join(format!("pvlook-settings-blocker-{}", std::process::id()));
        let _ = std::fs::remove_file(&blocker);
        let _ = std::fs::remove_dir_all(&blocker);
        std::fs::write(&blocker, b"i am a file, not a dir").unwrap();
        std::env::set_var("POT_USER_DATA", &blocker);
        let r = write(&default_settings());
        assert!(r.is_err(), "writing under a file path must return Err");
        let v = load();
        assert_eq!(v["prefs"]["sortMode"], "name-asc", "load still returns defaults without panic");
        std::env::remove_var("POT_USER_DATA");
        if let Some(x) = prev { std::env::set_var("POT_USER_DATA", x); }
        let _ = std::fs::remove_file(&blocker);
    }


    #[test]
    fn write_atomic_overwrites_and_keeps_original_on_failure() {
        let _g = ENV_LOCK_S.lock().unwrap_or_else(|e| e.into_inner());
        let prev = std::env::var("POT_USER_DATA").ok();
        let dir = std::env::temp_dir().join(format!("pvlook-settings-atomic-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::env::set_var("POT_USER_DATA", &dir);
        let path = settings_path();
        let mut v1 = default_settings();
        v1["prefs"]["sortMode"] = json!("name-desc");
        write(&v1).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&std::fs::read_to_string(&path).unwrap()).unwrap()["prefs"]["sortMode"], "name-desc");
        let mut v2 = default_settings();
        v2["prefs"]["sortMode"] = json!("time-desc");
        v2["prefs"]["videoVolume"] = json!(42);
        write(&v2).unwrap();
        let disk = std::fs::read_to_string(&path).unwrap();
        let parsed: Value = serde_json::from_str(&disk).unwrap();
        assert_eq!(parsed["prefs"]["sortMode"], "time-desc");
        assert_eq!(parsed["prefs"]["videoVolume"], 42);
        /* 无临时文件残留 */
        for ent in std::fs::read_dir(&dir).unwrap().flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            assert!(!name.ends_with(".tmp"), "tmp leftover: {}", name);
        }
        /* 写失败：锁定原文件（share_mode 0）使 rename 失败，原文件内容必须完好、tmp 清理 */
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let lock = std::fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
            let mut v3 = default_settings();
            v3["prefs"]["sortMode"] = json!("time-asc");
            let r = write(&v3);
            assert!(r.is_err(), "write must fail while target locked");
            drop(lock);
            let after = std::fs::read_to_string(&path).unwrap();
            assert_eq!(after, disk, "original settings must stay intact on write failure");
            for ent in std::fs::read_dir(&dir).unwrap().flatten() {
                let name = ent.file_name().to_string_lossy().to_string();
                assert!(!name.ends_with(".tmp"), "tmp leftover after failure: {}", name);
            }
        }
        std::env::remove_var("POT_USER_DATA");
        if let Some(x) = prev { std::env::set_var("POT_USER_DATA", x); }
        let _ = std::fs::remove_dir_all(&dir);
    }

}
