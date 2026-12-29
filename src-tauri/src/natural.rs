//! 自然排序 / 排序模式 / 名称校验（与前端 core.js 保持一致的纯逻辑，可单元测试）

use serde::Serialize;

/// 图片扩展名白名单（Chromium/WebView2 可解码）
pub const IMAGE_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "jpe", "jfif", "png", "gif", "bmp", "webp", "svg", "avif", "ico",
];

pub fn ext_of(name: &str) -> String {
    match name.rfind('.') {
        Some(i) if i > 0 && i + 1 < name.len() => name[i + 1..].to_lowercase(),
        _ => String::new(),
    }
}

pub fn is_image_file(name: &str) -> bool {
    let e = ext_of(name);
    IMAGE_EXTENSIONS.contains(&e.as_str())
}

/// 视频扩展名白名单（原生可播 + 经内置 ffmpeg 转封装/转码后可播）
pub const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "m4v", "webm", "mov", "mkv", "avi", "flv", "wmv", "ts", "m2ts", "mts", "mpg", "mpeg", "ogv", "3gp", "3g2",
    "rmvb", "rm", "asf", "vob", "f4v", "divx", "mxf", "m2v",
];

pub fn is_video_file(name: &str) -> bool {
    let e = ext_of(name);
    VIDEO_EXTENSIONS.contains(&e.as_str())
}

/// 音频扩展名白名单（mp3/flac/wav/m4a/aac/ogg/opus 等直连，其余如 wma 走内置 ffmpeg 解码为 mp3）
pub const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "wav", "m4a", "m4b", "aac", "ogg", "oga", "opus", "weba", "wma", "ape", "aiff", "aif", "mka", "amr", "ac3", "dts", "mp2", "wv", "tak",
];

pub fn is_audio_file(name: &str) -> bool {
    let e = ext_of(name);
    AUDIO_EXTENSIONS.contains(&e.as_str())
}

/// 图片、视频或音频（播放列表混排的媒体条目）
pub fn is_media_file(name: &str) -> bool {
    is_image_file(name) || is_video_file(name) || is_audio_file(name)
}

/// 自然排序比较：数字段按数值比较，大小写不敏感，最后用原始字符串兜底
pub fn natural_compare(a: &str, b: &str) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let al = a.to_lowercase();
    let bl = b.to_lowercase();
    let ac: Vec<char> = al.chars().collect();
    let bc: Vec<char> = bl.chars().collect();
    let mut i = 0usize;
    let mut j = 0usize;
    while i < ac.len() && j < bc.len() {
        let da = ac[i].is_ascii_digit();
        let db = bc[j].is_ascii_digit();
        if da && db {
            let mut i2 = i;
            while i2 < ac.len() && ac[i2].is_ascii_digit() {
                i2 += 1;
            }
            let mut j2 = j;
            while j2 < bc.len() && bc[j2].is_ascii_digit() {
                j2 += 1;
            }
            let na: String = ac[i..i2].iter().collect::<String>()
                .trim_start_matches('0')
                .to_string();
            let nb: String = bc[j..j2].iter().collect::<String>()
                .trim_start_matches('0')
                .to_string();
            let na = if na.is_empty() { "0".to_string() } else { na };
            let nb = if nb.is_empty() { "0".to_string() } else { nb };
            if na.len() != nb.len() {
                return if na.len() < nb.len() { Ordering::Less } else { Ordering::Greater };
            }
            if na != nb {
                return na.cmp(&nb);
            }
            i = i2;
            j = j2;
            continue;
        }
        if ac[i] != bc[j] {
            return ac[i].cmp(&bc[j]);
        }
        i += 1;
        j += 1;
    }
    if i < ac.len() {
        return Ordering::Greater;
    }
    if j < bc.len() {
        return Ordering::Less;
    }
    a.cmp(b)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum SortMode {
    NameAsc,
    NameDesc,
    TimeDesc,
    TimeAsc,
}

impl SortMode {
    pub fn parse(s: &str) -> SortMode {
        match s {
            "name-desc" => SortMode::NameDesc,
            "time-desc" => SortMode::TimeDesc,
            "time-asc" => SortMode::TimeAsc,
            _ => SortMode::NameAsc,
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            SortMode::NameAsc => "名称 ↑",
            SortMode::NameDesc => "名称 ↓",
            SortMode::TimeDesc => "时间（新→旧）",
            SortMode::TimeAsc => "时间（旧→新）",
        }
    }
    pub fn next(self) -> SortMode {
        match self {
            SortMode::NameAsc => SortMode::NameDesc,
            SortMode::NameDesc => SortMode::TimeDesc,
            SortMode::TimeDesc => SortMode::TimeAsc,
            SortMode::TimeAsc => SortMode::NameAsc,
        }
    }
    pub fn id(self) -> &'static str {
        match self {
            SortMode::NameAsc => "name-asc",
            SortMode::NameDesc => "name-desc",
            SortMode::TimeDesc => "time-desc",
            SortMode::TimeAsc => "time-asc",
        }
    }
}

/// 比较两个条目（name + mtimeMs）
pub fn compare_by_sort_mode(name_a: &str, mtime_a: f64, name_b: &str, mtime_b: f64, mode: SortMode) -> std::cmp::Ordering {
    let name_cmp = natural_compare(name_a, name_b);
    match mode {
        SortMode::NameAsc => name_cmp,
        SortMode::NameDesc => name_cmp.reverse(),
        SortMode::TimeDesc => mtime_b
            .partial_cmp(&mtime_a)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(name_cmp),
        SortMode::TimeAsc => mtime_a
            .partial_cmp(&mtime_b)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(name_cmp),
    }
}

pub fn name_matches(name: &str, query: &str) -> bool {
    if query.is_empty() {
        return true;
    }
    name.to_lowercase().contains(&query.to_lowercase())
}

/// 重命名校验（与 core.js validateRename 对齐）
pub fn validate_rename(old_name: &str, raw_new: &str) -> Result<String, String> {
    let new_name = raw_new.trim();
    if new_name.is_empty() {
        return Err("文件名不能为空".into());
    }
    if new_name == old_name {
        return Err("新名称与原名称相同".into());
    }
    if new_name == "." || new_name == ".." {
        return Err("文件名无效".into());
    }
    if new_name
        .chars()
        .any(|c| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || (c as u32) < 32)
    {
        return Err("文件名不能包含 < > : \" / \\ | ? *".into());
    }
    if new_name.ends_with('.') || new_name.ends_with(' ') {
        return Err("文件名不能以空格或点结尾".into());
    }
    let lower = new_name.to_lowercase();
    let stem = lower.split('.').next().unwrap_or("");
    let reserved = ["con", "prn", "aux", "nul"]
        .iter()
        .any(|p| *p == stem)
        || (stem.len() == 4
            && ((stem.starts_with("com") && stem[3..].chars().all(|c| c.is_ascii_digit() && c != '0'))
                || (stem.starts_with("lpt") && stem[3..].chars().all(|c| c.is_ascii_digit() && c != '0'))));
    if reserved {
        return Err("该名称为系统保留名称".into());
    }
    if new_name.chars().count() > 200 {
        return Err("文件名过长".into());
    }
    if !is_media_file(new_name) {
        return Err("新文件名必须保留图片、视频或音频扩展名（如 .png/.jpg/.mp4/.mkv/.mp3）".into());
    }
    Ok(new_name.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_ext_whitelist() {
        assert!(is_image_file("a.PNG"));
        assert!(is_image_file("b.webp"));
        assert!(!is_image_file("notes.txt"));
        assert!(!is_image_file(".png"));
        assert_eq!(ext_of("C:\\dir.x\\file.JPEG"), "jpeg");
    }

    #[test]
    fn video_and_media_ext_whitelist() {
        assert!(is_video_file("movie.MKV"));
        assert!(is_video_file("clip.mp4"));
        assert!(is_video_file("legacy.avi"));
        assert!(is_video_file("a.flv"));
        assert!(is_video_file("b.mov"));
        assert!(!is_video_file("pic.png"));
        assert!(!is_video_file("notes.txt"));
        assert!(is_media_file("pic.png") && is_media_file("movie.mkv"));
        assert!(!is_media_file("readme.md"));
        assert!(is_audio_file("song.MP3"));
        assert!(is_audio_file("a.flac") && is_audio_file("b.wav") && is_audio_file("c.m4a") && is_audio_file("d.ogg") && is_audio_file("e.opus"));
        assert!(is_audio_file("legacy.wma"));
        assert!(!is_audio_file("movie.mp4") && !is_audio_file("pic.png") && !is_audio_file("notes.txt"));
        assert!(is_media_file("song.mp3") && is_media_file("movie.mkv") && is_media_file("pic.png"));
        assert!(!is_media_file("readme.md"));
        assert!(validate_rename("a.png", "b.mp3").is_ok());
        assert!(validate_rename("song.mp3", "song2.flac").is_ok());
        assert!(validate_rename("a.png", "b.mp4").is_ok());
        assert!(validate_rename("a.mkv", "a.mkv").is_err());
        assert!(validate_rename("a.mkv", "b.avi").is_ok());
        assert!(validate_rename("a.png", "b.txt").is_err());
    }

    #[test]
    fn natural_order_numeric_segments() {
        assert_eq!(natural_compare("img2.png", "img10.png"), std::cmp::Ordering::Less);
        assert_eq!(natural_compare("numbered-10", "numbered-2"), std::cmp::Ordering::Greater);
        assert_eq!(natural_compare("B.png", "a.png"), std::cmp::Ordering::Greater);
        assert_eq!(natural_compare("same.png", "same.png"), std::cmp::Ordering::Equal);
        // 大数不丢精度
        assert_eq!(
            natural_compare("x9007199254740993", "x9007199254740992"),
            std::cmp::Ordering::Greater
        );
    }

    #[test]
    fn sort_modes_cycle_and_compare() {
        assert_eq!(SortMode::parse("bogus"), SortMode::NameAsc);
        assert_eq!(SortMode::NameAsc.next(), SortMode::NameDesc);
        assert_eq!(SortMode::NameDesc.next(), SortMode::TimeDesc);
        assert_eq!(SortMode::TimeDesc.next(), SortMode::TimeAsc);
        assert_eq!(SortMode::TimeAsc.next(), SortMode::NameAsc);
        let a = ("pic1.png", 100.0);
        let b = ("pic2.png", 300.0);
        assert_eq!(
            compare_by_sort_mode(a.0, a.1, b.0, b.1, SortMode::TimeDesc),
            std::cmp::Ordering::Greater
        );
        assert_eq!(
            compare_by_sort_mode(a.0, a.1, b.0, b.1, SortMode::TimeAsc),
            std::cmp::Ordering::Less
        );
        assert_eq!(
            compare_by_sort_mode("b", 0.0, "a", 0.0, SortMode::NameDesc),
            std::cmp::Ordering::Less
        );
    }

    #[test]
    fn name_matches_ci() {
        assert!(name_matches("01-日落山景.png", "日落"));
        assert!(name_matches("Photo.JPG", "photo"));
        assert!(!name_matches("Photo.JPG", "xyz"));
        assert!(name_matches("anything", ""));
    }

    #[test]
    fn rename_validation() {
        assert_eq!(validate_rename("a.png", " b.png ").unwrap(), "b.png");
        assert!(validate_rename("a.png", "a.png").is_err());
        assert!(validate_rename("a.png", "").is_err());
        assert!(validate_rename("a.png", "b.txt").is_err());
        assert!(validate_rename("a.png", "a/b.png").is_err());
        assert!(validate_rename("a.png", "a:b.png").is_err());
        assert!(validate_rename("a.png", "CON.png").is_err());
        assert!(validate_rename("a.png", "com1.png").is_err());
        assert!(validate_rename("a.png", "dot.").is_err());
        assert!(validate_rename("a.png", &format!("{}|.png", "x".repeat(210))).is_err());
    }

    #[test]
    fn rename_validation_reserved_and_edges() {
        for bad in ["NUL.png", "nul.mp4", "AUX.mp3", "PRN.wav", "LPT1.png", "COM9.mkv", "con.JPG", "x.", "a<b.png", "a?b.png", "a|b.png", "a\u{1}b.png", "a\\b.png", "a\"b.png", "a:b.png"] {
            assert!(validate_rename("old.png", bad).is_err(), "{} should be rejected", bad);
        }
        assert!(validate_rename("old.png", "a.b.c.png").is_ok());
        assert!(validate_rename("old.mp4", "新名字.MP4").is_ok());
        assert!(validate_rename("old.png", "  padded.png  ").is_ok(), "outer spaces trimmed");
        assert!(validate_rename("old.png", "CONSOLE.png").is_ok(), "CONSOLE is not reserved");
        assert!(validate_rename("old.png", "COM10.png").is_ok());
        assert!(validate_rename("old.png", &format!("{}.png", "x".repeat(196))).is_ok(), "200 chars allowed");
        assert!(validate_rename("old.png", &format!("{}.png", "x".repeat(200))).is_err());
    }

}
