//! ISO-BMFF（mp4/m4v/mov/m4a）容器编码嗅探：只读 moov 与 stsd 的 sample entry fourcc，
//! 用于在把文件交给 WebView2 `<video>` 之前判断编码是否真的可直连解码。
//! 例：.mp4 里装的是 HEVC（hvc1/hev1）、AV1/VP9 之外的编码，Chromium 可能“无报错黑屏”
//! （loadedmetadata 正常但 videoWidth=0），因此必须在直连前嗅探并改走内置 ffmpeg 转码。

use serde_json::{json, Value};
use std::io::{Read, Seek, SeekFrom};

const MAX_MOOV: u64 = 64 * 1024 * 1024;

#[derive(Debug, Default, Clone)]
pub struct Tracks {
    pub video: String,
    pub audio: String,
}

fn be32(b: &[u8]) -> u64 {
    ((b[0] as u64) << 24) | ((b[1] as u64) << 16) | ((b[2] as u64) << 8) | (b[3] as u64)
}

fn be64(b: &[u8]) -> u64 {
    ((be32(&b[0..4])) << 32) | be32(&b[4..8])
}

/// 读取一个 box 头：返回 (总长度, fourcc, 头长度, 载荷起点)
fn box_header(data: &[u8], pos: usize) -> Option<(usize, [u8; 4], usize, usize)> {
    if pos + 8 > data.len() {
        return None;
    }
    let size32 = be32(&data[pos..pos + 4]) as usize;
    let mut typ = [0u8; 4];
    typ.copy_from_slice(&data[pos + 4..pos + 8]);
    let (size, hdr) = if size32 == 1 {
        if pos + 16 > data.len() {
            return None;
        }
        let s = be64(&data[pos + 8..pos + 16]) as usize;
        (s, 16usize)
    } else if size32 == 0 {
        (data.len() - pos, 8usize)
    } else {
        (size32, 8usize)
    };
    if size < hdr || pos + size > data.len() {
        return None;
    }
    Some((size, typ, hdr, pos + hdr))
}

/// 在容器载荷里找第一个指定 fourcc 的子 box，返回其载荷切片
fn find_child<'a>(data: &'a [u8], typ: &[u8; 4]) -> Option<&'a [u8]> {
    let mut pos = 0usize;
    while let Some((size, t, hdr, body)) = box_header(data, pos) {
        if &t == typ {
            return Some(&data[body..pos + size]);
        }
        pos += size;
        if hdr == 0 {
            break;
        }
    }
    None
}

fn each_child<'a>(data: &'a [u8], mut f: impl FnMut([u8; 4], &'a [u8])) {
    let mut pos = 0usize;
    while let Some((size, t, _hdr, body)) = box_header(data, pos) {
        f(t, &data[body..pos + size]);
        pos += size;
    }
}

fn parse_stsd_format(stsd: &[u8]) -> String {
    // stsd: version(1)+flags(3) + entry_count(4) + entries [size(4)+format(4)+...]
    if stsd.len() < 16 {
        return String::new();
    }
    let fmt = &stsd[12..16];
    String::from_utf8_lossy(fmt).to_string()
}

/// 解析 moov 载荷内的所有 trak，返回第一条视频/音频轨道的 stsd 编码 fourcc
pub fn parse_moov_tracks(moov: &[u8]) -> Tracks {
    let mut out = Tracks::default();
    each_child(moov, |t, trak| {
        if &t != b"trak" {
            return;
        }
        let mdia = match find_child(trak, b"mdia") {
            Some(x) => x,
            None => return,
        };
        let hdlr = match find_child(mdia, b"hdlr") {
            Some(x) if x.len() >= 12 => x,
            _ => return,
        };
        let handler = &hdlr[8..12];
        let minf = match find_child(mdia, b"minf") {
            Some(x) => x,
            None => return,
        };
        let stbl = match find_child(minf, b"stbl") {
            Some(x) => x,
            None => return,
        };
        let stsd = match find_child(stbl, b"stsd") {
            Some(x) => x,
            None => return,
        };
        let fmt = parse_stsd_format(stsd);
        if fmt.is_empty() {
            return;
        }
        if handler == b"vide" && out.video.is_empty() {
            out.video = fmt;
        } else if handler == b"soun" && out.audio.is_empty() {
            out.audio = fmt;
        }
    });
    out
}

/// 在文件里找到 moov box 并读取其载荷（mdat 用 seek 跳过，不读大块媒体数据）
fn read_moov(path: &str) -> Option<Vec<u8>> {
    let lp = crate::fs_ops::long_path(path);
    let mut f = std::fs::File::open(&lp).ok()?;
    let total = f.metadata().ok()?.len();
    let mut pos: u64 = 0;
    let mut hdr = [0u8; 16];
    let mut guard = 0;
    while pos + 8 <= total && guard < 256 {
        guard += 1;
        f.seek(SeekFrom::Start(pos)).ok()?;
        let n = f.read(&mut hdr[..8]).ok()?;
        if n < 8 {
            break;
        }
        let size32 = be32(&hdr[0..4]);
        let typ = [hdr[4], hdr[5], hdr[6], hdr[7]];
        let (size, hdr_len) = if size32 == 1 {
            if f.read(&mut hdr[8..16]).ok()? < 8 {
                break;
            }
            (be64(&hdr[8..16]), 16u64)
        } else if size32 == 0 {
            (total - pos, 8u64)
        } else {
            (size32, 8u64)
        };
        if size < hdr_len {
            break;
        }
        if &typ == b"moov" {
            let payload = size - hdr_len;
            if payload > MAX_MOOV {
                return None;
            }
            let mut buf = vec![0u8; payload as usize];
            f.read_exact(&mut buf).ok()?;
            return Some(buf);
        }
        pos = pos.saturating_add(size);
    }
    None
}

/// 该文件的 ISO-BMFF 编码嗅探结果（非 mp4/mov 容器返回 ok=false，调用方按扩展名处理）
pub fn sniff(path: &str) -> Value {
    let ext = crate::natural::ext_of(path);
    if !matches!(ext.as_str(), "mp4" | "m4v" | "mov" | "m4a" | "m4b") {
        return json!({ "ok": false, "container": "" });
    }
    let moov = match read_moov(path) {
        Some(m) => m,
        None => return json!({ "ok": false, "container": "isobmff" }),
    };
    let tracks = parse_moov_tracks(&moov);
    let video_direct = is_direct_video_fourcc(&tracks.video);
    let audio_direct = is_direct_audio_fourcc(&tracks.audio);
    json!({
        "ok": true,
        "container": "isobmff",
        "videoCodec": tracks.video,
        "audioCodec": tracks.audio,
        "directVideo": video_direct,
        "directAudio": audio_direct,
    })
}

/// 视频 sample entry fourcc 是否可交给 WebView2 直连解码：仅 H.264（avc1/avc3）与 VP9/AV1。
/// HEVC（hvc1/hev1）、MPEG-4 Part 2（mp4v）、DV、加密（encv）等一律 false → 走内置 ffmpeg 转码。
pub fn is_direct_video_fourcc(codec: &str) -> bool {
    matches!(codec, "avc1" | "avc3" | "vp09" | "av01")
}

/// 音频 sample entry fourcc：AAC（mp4a）、MP3（.mp3）、Opus、FLAC 可直连；alac/ac-3/ec-3 等 false
pub fn is_direct_audio_fourcc(codec: &str) -> bool {
    matches!(codec, "mp4a" | ".mp3" | "Opus" | "fLaC" | "flac")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bx(typ: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let mut v = Vec::with_capacity(8 + payload.len());
        v.extend_from_slice(&((8 + payload.len()) as u32).to_be_bytes());
        v.extend_from_slice(typ);
        v.extend_from_slice(payload);
        v
    }

    fn full_box(payload: &[u8]) -> Vec<u8> {
        let mut v = vec![0u8, 0, 0, 0];
        v.extend_from_slice(payload);
        v
    }

    fn make_stsd(fourcc: &[u8; 4]) -> Vec<u8> {
        let mut p = Vec::new();
        p.extend_from_slice(&full_box(&[0, 0, 0, 1])); // version/flags + entry_count=1
        // sample entry: size(4) + format(4) + 8 bytes reserved + whatever
        let mut ent = Vec::new();
        ent.extend_from_slice(&32u32.to_be_bytes());
        ent.extend_from_slice(fourcc);
        ent.extend_from_slice(&[0u8; 24]);
        p.extend_from_slice(&ent);
        bx(b"stsd", &p)
    }

    fn make_trak(handler: &[u8; 4], fourcc: &[u8; 4]) -> Vec<u8> {
        let mut hdlr_p = full_box(&[]); // version/flags (4)
        hdlr_p.extend_from_slice(&[0u8; 4]); // pre_defined (4)
        hdlr_p.extend_from_slice(handler); // handler_type at offset 8 of payload
        hdlr_p.extend_from_slice(&[0u8; 12]);
        let hdlr = bx(b"hdlr", &hdlr_p);
        let stsd = make_stsd(fourcc);
        let stbl = bx(b"stbl", &stsd);
        let minf = bx(b"minf", &stbl);
        let mut mdia_p = Vec::new();
        mdia_p.extend_from_slice(&hdlr);
        mdia_p.extend_from_slice(&minf);
        let mdia = bx(b"mdia", &mdia_p);
        bx(b"trak", &mdia)
    }

    /// 返回 moov 的载荷（不含 box 头），与 parse_moov_tracks 的入参一致
    fn make_moov(pairs: &[(&[u8; 4], &[u8; 4])]) -> Vec<u8> {
        let mut p = Vec::new();
        for (h, f) in pairs {
            p.extend_from_slice(&make_trak(h, f));
        }
        p
    }

    #[test]
    fn detects_h264_aac_direct() {
        let moov = make_moov(&[(b"vide", b"avc1"), (b"soun", b"mp4a")]);
        let t = parse_moov_tracks(&moov);
        assert_eq!(t.video, "avc1");
        assert_eq!(t.audio, "mp4a");
        assert!(is_direct_video_fourcc(&t.video));
        assert!(is_direct_audio_fourcc(&t.audio));
    }

    #[test]
    fn detects_hevc_requires_transcode() {
        for vc in [b"hvc1", b"hev1"] {
            let moov = make_moov(&[(b"vide", vc), (b"soun", b"mp4a")]);
            let t = parse_moov_tracks(&moov);
            assert_eq!(t.video, std::str::from_utf8(vc).unwrap());
            assert_eq!(t.audio, "mp4a");
            assert!(!is_direct_video_fourcc(&t.video), "{} must not be direct", t.video);
            assert!(is_direct_audio_fourcc(&t.audio));
        }
        for vc in ["avc1", "avc3", "vp09", "av01"] {
            assert!(is_direct_video_fourcc(vc));
        }
        for vc in ["hvc1", "hev1", "mp4v", "encv", "dvh1", "dvhe", ""] {
            assert!(!is_direct_video_fourcc(vc), "{}", vc);
        }
    }

    #[test]
    fn detects_alac_and_other_audio() {
        let moov = make_moov(&[(b"soun", b"alac")]);
        let t = parse_moov_tracks(&moov);
        assert_eq!(t.video, "");
        assert_eq!(t.audio, "alac");
        assert!(!is_direct_audio_fourcc(&t.audio));
        for ac in ["mp4a", ".mp3", "Opus", "fLaC"] {
            assert!(is_direct_audio_fourcc(ac), "{}", ac);
        }
        for ac in ["alac", "ac-3", "ec-3", "sowt", ""] {
            assert!(!is_direct_audio_fourcc(ac), "{}", ac);
        }
    }

    #[test]
    fn handles_moov_after_mdat_and_non_isobmff() {
        // 构造 ftyp + mdat(大) + moov 的文件，read_moov 应通过 seek 跳过 mdat
        let dir = std::env::temp_dir().join(format!("pv-codec-sniff-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("clip.mp4");
        let mut data: Vec<u8> = Vec::new();
        data.extend_from_slice(&bx(b"ftyp", b"isom\0\0\0\0isommp41"));
        // mdat 声明 1MB，实际只写少量数据会越界 → 写成真实大小
        let mut mdat_payload = vec![0u8; 4096];
        mdat_payload[0] = 1;
        data.extend_from_slice(&bx(b"mdat", &mdat_payload));
        data.extend_from_slice(&bx(b"moov", &make_moov(&[(b"vide", b"hvc1"), (b"soun", b"mp4a")])));
        std::fs::write(&f, &data).unwrap();
        let r = sniff(&f.to_string_lossy());
        assert_eq!(r["ok"], true, "{:?}", r);
        assert_eq!(r["videoCodec"], "hvc1");
        assert_eq!(r["audioCodec"], "mp4a");
        assert_eq!(r["directVideo"], false);
        assert_eq!(r["directAudio"], true);
        // 非 ISO-BMFF 扩展名直接返回 ok=false
        let txt = dir.join("a.mkv");
        std::fs::write(&txt, b"x").unwrap();
        assert_eq!(sniff(&txt.to_string_lossy())["ok"], false);
        // 伪 mp4（无 moov）→ ok=false
        let bad = dir.join("bad.mp4");
        std::fs::write(&bad, b"not a real mp4 file").unwrap();
        assert_eq!(sniff(&bad.to_string_lossy())["ok"], false);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
