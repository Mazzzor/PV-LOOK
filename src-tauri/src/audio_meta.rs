//! 音频元数据与封面解析（纯 Rust、零外部依赖、只读文件头/标签）：
//! - MP3：ID3v2.2/2.3/2.4 文本帧（标题/歌手/专辑）+ APIC 封面；首帧 MPEG 头解析码率/采样率/声道
//! - FLAC：STREAMINFO（采样率/声道/时长）+ VORBIS_COMMENT + PICTURE 封面
//! - WAV：RIFF fmt/data（采样率/声道/码率/时长）
//! 其他格式返回基础信息（格式名），标题/歌手为空时由前端回退到文件名。

use serde_json::{json, Value};

fn b64(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    let mut i = 0;
    while i + 3 <= data.len() {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8) | (data[i + 2] as u32);
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(T[((n >> 6) & 63) as usize] as char);
        out.push(T[(n & 63) as usize] as char);
        i += 3;
    }
    let rem = data.len() - i;
    if rem == 1 {
        let n = (data[i] as u32) << 16;
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push('=');
        out.push('=');
    } else if rem == 2 {
        let n = ((data[i] as u32) << 16) | ((data[i + 1] as u32) << 8);
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(T[((n >> 6) & 63) as usize] as char);
        out.push('=');
    }
    out
}

pub fn mime_from_cover(head: &[u8], declared: &str) -> String {
    if head.len() >= 3 && head[0] == 0xFF && head[1] == 0xD8 && head[2] == 0xFF {
        return "image/jpeg".into();
    }
    if head.len() >= 8 && head[0..8] == [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A] {
        return "image/png".into();
    }
    if head.len() >= 4 && &head[0..4] == b"RIFF" && head.len() >= 12 && &head[8..12] == b"WEBP" {
        return "image/webp".into();
    }
    if head.len() >= 6 && (&head[0..6] == b"GIF87a" || &head[0..6] == b"GIF89a") {
        return "image/gif".into();
    }
    let d = declared.trim().to_lowercase();
    if d.contains("png") {
        "image/png".into()
    } else if d.contains("webp") {
        "image/webp".into()
    } else if d.contains("gif") {
        "image/gif".into()
    } else if d.contains("bmp") {
        "image/bmp".into()
    } else {
        "image/jpeg".into()
    }
}

fn decode_id3_text(enc: u8, body: &[u8]) -> String {
    if body.is_empty() {
        return String::new();
    }
    match enc {
        0 => {
            // ISO-8859-1 / 常见被误标为 latin1 的 ASCII 或 GBK：先按 latin1，再尝试 UTF-8/GBK 兜底
            if let Ok(s) = std::str::from_utf8(body) {
                if !s.contains('\u{FFFD}') {
                    return s.trim_end_matches('\0').trim().to_string();
                }
            }
            let (cow, _, _) = encoding_rs::GB18030.decode(body);
            // 若 GBK 解码出现大量替换符则回退 latin1
            if cow.contains('\u{FFFD}') {
                body.iter().map(|&b| b as char).collect::<String>().trim_end_matches('\0').trim().to_string()
            } else {
                cow.trim_end_matches('\0').trim().to_string()
            }
        }
        1 => {
            // UTF-16 with BOM
            if body.len() >= 2 {
                let le = body[0] == 0xFF && body[1] == 0xFE;
                let be = body[0] == 0xFE && body[1] == 0xFF;
                let (start, enc) = if be {
                    (2, encoding_rs::UTF_16BE)
                } else if le {
                    (2, encoding_rs::UTF_16LE)
                } else {
                    (0, encoding_rs::UTF_16LE)
                };
                let (cow, _, _) = enc.decode(&body[start..]);
                return cow.trim_end_matches('\0').trim().to_string();
            }
            String::new()
        }
        2 => {
            let (cow, _, _) = encoding_rs::UTF_16BE.decode(body);
            cow.trim_end_matches('\0').trim().to_string()
        }
        _ => {
            String::from_utf8_lossy(body).trim_end_matches('\0').trim().to_string()
        }
    }
}

fn syncsafe(b: &[u8]) -> usize {
    ((b[0] as usize & 0x7F) << 21) | ((b[1] as usize & 0x7F) << 14) | ((b[2] as usize & 0x7F) << 7) | (b[3] as usize & 0x7F)
}

fn be32(b: &[u8]) -> usize {
    ((b[0] as usize) << 24) | ((b[1] as usize) << 16) | ((b[2] as usize) << 8) | (b[3] as usize)
}

fn le32(b: &[u8]) -> u32 {
    (b[0] as u32) | ((b[1] as u32) << 8) | ((b[2] as u32) << 16) | ((b[3] as u32) << 24)
}

#[derive(Debug, Clone, Default)]
pub struct Id3Info {
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover: Option<(String, Vec<u8>)>, // (mime, data)
    pub tag_end: usize,
}

/// 解析 ID3v2 标签（纯函数，输入为文件起始若干字节）
pub fn parse_id3v2(buf: &[u8]) -> Option<Id3Info> {
    if buf.len() < 10 || &buf[0..3] != b"ID3" {
        return None;
    }
    let major = buf[3];
    let flags = buf[5];
    let size = syncsafe(&buf[6..10]);
    let mut pos = 10usize;
    if major >= 3 && (flags & 0x40) != 0 {
        // 扩展头：v2.3 为 4 字节大小，v2.4 为 synchsafe
        if pos + 4 <= buf.len() {
            let ext = if major == 4 { syncsafe(&buf[pos..pos + 4]) } else { be32(&buf[pos..pos + 4]) };
            pos += if major == 4 { ext } else { ext + 4 };
        }
    }
    let mut info = Id3Info { tag_end: 10 + size, ..Default::default() };
    let end = (10 + size).min(buf.len());
    let id_len = if major == 2 { 3 } else { 4 };
    let hdr_len = if major == 2 { 6 } else { 10 };
    while pos + hdr_len <= end {
        let id = &buf[pos..pos + id_len];
        if id.iter().all(|&c| c == 0) {
            break;
        }
        let fsize = if major == 2 {
            ((buf[pos + 3] as usize) << 16) | ((buf[pos + 4] as usize) << 8) | (buf[pos + 5] as usize)
        } else if major == 4 {
            syncsafe(&buf[pos + 4..pos + 8])
        } else {
            be32(&buf[pos + 4..pos + 8])
        };
        let body_start = pos + hdr_len;
        let body_end = (body_start + fsize).min(end);
        if body_end <= body_start {
            pos = body_start;
            continue;
        }
        let body = &buf[body_start..body_end];
        let name = String::from_utf8_lossy(id).to_string();
        match name.as_str() {
            "TIT2" | "TT2" => info.title = decode_id3_text(body[0], &body[1..]),
            "TPE1" | "TP1" => info.artist = decode_id3_text(body[0], &body[1..]),
            "TALB" | "TAL" => info.album = decode_id3_text(body[0], &body[1..]),
            "APIC" | "PIC" => {
                if let Some((mime, data)) = parse_apic(major, body) {
                    if info.cover.is_none() {
                        info.cover = Some((mime, data));
                    }
                }
            }
            _ => {}
        }
        pos = body_end;
    }
    Some(info)
}

fn parse_apic(major: u8, body: &[u8]) -> Option<(String, Vec<u8>)> {
    if body.len() < 6 {
        return None;
    }
    let enc = body[0];
    let mut p = 1usize;
    let declared: String;
    if major == 2 {
        // PIC: encoding, image format(3 ascii: JPG/PNG), pic type, desc, data
        if p + 3 > body.len() {
            return None;
        }
        let fmt = String::from_utf8_lossy(&body[p..p + 3]).to_string();
        declared = if fmt.eq_ignore_ascii_case("png") { "image/png".into() } else { "image/jpeg".into() };
        p += 3;
    } else {
        // mime 以 0 结尾
        let start = p;
        while p < body.len() && body[p] != 0 {
            p += 1;
        }
        declared = String::from_utf8_lossy(&body[start..p]).to_string();
        if p < body.len() {
            p += 1;
        }
    }
    if p >= body.len() {
        return None;
    }
    p += 1; // picture type
    // description（按编码终止）
    if enc == 1 || enc == 2 {
        while p + 1 < body.len() && !(body[p] == 0 && body[p + 1] == 0) {
            p += 1;
        }
        p = (p + 2).min(body.len());
    } else {
        while p < body.len() && body[p] != 0 {
            p += 1;
        }
        p = (p + 1).min(body.len());
    }
    if p >= body.len() {
        return None;
    }
    let data = &body[p..];
    if data.len() < 16 {
        return None;
    }
    Some((mime_from_cover(data, &declared), data.to_vec()))
}

/// 解析首个 MPEG 音频帧头：返回 (format, bitrate_kbps, sample_rate, channels, layer)
pub fn parse_mpeg_frame_header(b: &[u8]) -> Option<(u32, u32, u32)> {
    if b.len() < 4 {
        return None;
    }
    if b[0] != 0xFF || (b[1] & 0xE0) != 0xE0 {
        return None;
    }
    let version = (b[1] >> 3) & 0x03; // 0=2.5, 2=2, 3=1
    let layer = (b[1] >> 1) & 0x03; // 1=III, 2=II, 3=I
    let br_idx = (b[2] >> 4) & 0x0F;
    let sr_idx = (b[2] >> 2) & 0x03;
    let ch_mode = (b[3] >> 6) & 0x03;
    if version == 1 || layer == 0 || br_idx == 0 || br_idx == 15 || sr_idx == 3 {
        return None;
    }
    let br1_l1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0];
    let br1_l2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0];
    let br1_l3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
    let br2_l1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0];
    let br2_l23 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
    let bitrate: u32 = if version == 3 {
        match layer {
            3 => br1_l1[br_idx as usize],
            2 => br1_l2[br_idx as usize],
            _ => br1_l3[br_idx as usize],
        }
    } else {
        match layer {
            3 => br2_l1[br_idx as usize],
            _ => br2_l23[br_idx as usize],
        }
    };
    let base_sr = [44100u32, 48000, 32000][sr_idx as usize];
    let sample_rate = match version {
        3 => base_sr,
        2 => base_sr / 2,
        _ => base_sr / 4,
    };
    let channels = if ch_mode == 3 { 1 } else { 2 };
    Some((bitrate, sample_rate, channels))
}

fn find_mpeg_frame(buf: &[u8], from: usize) -> Option<(u32, u32, u32)> {
    let mut i = from;
    while i + 4 <= buf.len() {
        if buf[i] == 0xFF && (buf[i + 1] & 0xE0) == 0xE0 {
            if let Some(v) = parse_mpeg_frame_header(&buf[i..i + 4]) {
                return Some(v);
            }
        }
        i += 1;
    }
    None
}

fn parse_flac(buf: &[u8]) -> Option<Value> {
    if buf.len() < 8 || &buf[0..4] != b"fLaC" {
        return None;
    }
    let mut pos = 4usize;
    let mut out = json!({ "ok": true, "format": "FLAC" });
    let mut title = String::new();
    let mut artist = String::new();
    let mut album = String::new();
    let mut cover: Option<(String, Vec<u8>)> = None;
    while pos + 4 <= buf.len() {
        let hdr = buf[pos];
        let last = (hdr & 0x80) != 0;
        let btype = hdr & 0x7F;
        let size = ((buf[pos + 1] as usize) << 16) | ((buf[pos + 2] as usize) << 8) | (buf[pos + 3] as usize);
        let bs = pos + 4;
        let be = (bs + size).min(buf.len());
        if be <= bs {
            break;
        }
        let body = &buf[bs..be];
        match btype {
            0 if body.len() >= 18 => {
                // STREAMINFO
                let sr = ((body[10] as u32) << 12) | ((body[11] as u32) << 4) | ((body[12] as u32) >> 4);
                let ch = ((body[12] >> 1) & 0x07) + 1;
                let total = (((body[13] as u64 & 0x0F) << 32) | ((body[14] as u64) << 24) | ((body[15] as u64) << 16) | ((body[16] as u64) << 8) | (body[17] as u64)) as f64;
                out["sampleRate"] = json!(sr);
                out["channels"] = json!(ch);
                if sr > 0 {
                    out["durationMs"] = json!((total / sr as f64 * 1000.0).round() as u64);
                }
            }
            4 => {
                // VORBIS_COMMENT：小端 vendor_len + vendor + count + [len + "KEY=VAL"]
                if body.len() >= 8 {
                    let mut p = 0usize;
                    let vlen = le32(&body[p..p + 4]) as usize;
                    p += 4 + vlen;
                    if p + 4 <= body.len() {
                        let count = le32(&body[p..p + 4]) as usize;
                        p += 4;
                        for _ in 0..count {
                            if p + 4 > body.len() {
                                break;
                            }
                            let l = le32(&body[p..p + 4]) as usize;
                            p += 4;
                            if p + l > body.len() {
                                break;
                            }
                            let s = String::from_utf8_lossy(&body[p..p + l]).to_string();
                            p += l;
                            if let Some((k, v)) = s.split_once('=') {
                                match k.to_uppercase().as_str() {
                                    "TITLE" if title.is_empty() => title = v.to_string(),
                                    "ARTIST" if artist.is_empty() => artist = v.to_string(),
                                    "ALBUM" if album.is_empty() => album = v.to_string(),
                                    _ => {}
                                }
                            }
                        }
                    }
                }
            }
            6 if body.len() >= 32 => {
                // PICTURE: type(4) mimeLen(4) mime descLen(4) desc w h depth colors dataLen(4) data
                let mut p = 4usize;
                let mlen = be32(&body[p..p + 4]);
                p += 4;
                if p + mlen + 4 > body.len() {
                    p = body.len();
                } else {
                    let mime = String::from_utf8_lossy(&body[p..p + mlen]).to_string();
                    p += mlen;
                    let dlen = be32(&body[p..p + 4]);
                    p += 4 + dlen;
                    if p + 20 <= body.len() {
                        p += 16;
                        let ilen = be32(&body[p..p + 4]);
                        p += 4;
                        if p + ilen <= body.len() && ilen >= 16 && cover.is_none() {
                            let data = &body[p..p + ilen];
                            cover = Some((mime_from_cover(data, &mime), data.to_vec()));
                        }
                    }
                }
            }
            _ => {}
        }
        pos = bs + size;
        if last {
            break;
        }
    }
    out["title"] = json!(title);
    out["artist"] = json!(artist);
    out["album"] = json!(album);
    if let Some((mime, data)) = cover {
        out["cover"] = json!(format!("data:{};base64,{}", mime, b64(&data)));
    }
    Some(out)
}

fn parse_wav(buf: &[u8]) -> Option<Value> {
    if buf.len() < 12 || &buf[0..4] != b"RIFF" || &buf[8..12] != b"WAVE" {
        return None;
    }
    let mut pos = 12usize;
    let mut out = json!({ "ok": true, "format": "WAV" });
    let mut byte_rate = 0u32;
    let mut data_size = 0u32;
    while pos + 8 <= buf.len() {
        let id = &buf[pos..pos + 4];
        let size = le32(&buf[pos + 4..pos + 8]);
        let bs = pos + 8;
        if id == b"fmt " && bs + 16 <= buf.len() {
            let ch = u16::from_le_bytes([buf[bs + 2], buf[bs + 3]]) as u32;
            let sr = le32(&buf[bs + 4..bs + 8]);
            byte_rate = le32(&buf[bs + 8..bs + 12]);
            out["channels"] = json!(ch);
            out["sampleRate"] = json!(sr);
            out["bitrateKbps"] = json!((byte_rate as f64 * 8.0 / 1000.0).round() as u32);
        } else if id == b"data" {
            data_size = size;
        }
        pos = bs + size as usize + (size as usize & 1);
    }
    if byte_rate > 0 && data_size > 0 {
        out["durationMs"] = json!((data_size as f64 / byte_rate as f64 * 1000.0).round() as u64);
    }
    Some(out)
}

/// 读取文件起始部分用于解析（最多 8MB，足够覆盖常见内嵌封面）
fn read_head(path: &str, max: usize) -> std::io::Result<Vec<u8>> {
    use std::io::Read;
    let lp = crate::fs_ops::long_path(path);
    let mut f = std::fs::File::open(&lp)?;
    let mut buf = vec![0u8; max];
    let mut n = 0usize;
    loop {
        let r = f.read(&mut buf[n..])?;
        if r == 0 || n + r >= max {
            n += r;
            break;
        }
        n += r;
    }
    buf.truncate(n);
    Ok(buf)
}

pub fn read_meta(path: &str) -> Value {
    let ext = crate::natural::ext_of(path);
    let buf = match read_head(path, 8 * 1024 * 1024) {
        Ok(b) => b,
        Err(e) => return json!({ "ok": false, "error": format!("无法读取音频文件：{}", e) }),
    };
    if let Some(v) = parse_flac(&buf) {
        return v;
    }
    if let Some(v) = parse_wav(&buf) {
        return v;
    }
    // MP3 / 带 ID3 的文件
    let mut out = json!({ "ok": true, "format": ext.to_uppercase() });
    let mut offset = 0usize;
    if let Some(tag) = parse_id3v2(&buf) {
        out["title"] = json!(tag.title);
        out["artist"] = json!(tag.artist);
        out["album"] = json!(tag.album);
        if let Some((mime, data)) = tag.cover {
            out["cover"] = json!(format!("data:{};base64,{}", mime, b64(&data)));
        }
        offset = tag.tag_end.min(buf.len());
    }
    if ext == "mp3" || ext == "mp2" {
        if let Some((br, sr, ch)) = find_mpeg_frame(&buf, offset) {
            out["bitrateKbps"] = json!(br);
            out["sampleRate"] = json!(sr);
            out["channels"] = json!(ch);
            out["format"] = json!("MP3");
        }
    }
    // 时长可由前端 <audio> 元素 duration 提供；此处仅补充粗略估算（CBR）
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_id3() -> Vec<u8> {
        // ID3v2.3: TIT2(UTF-16LE+BOM "测试标题") / TPE1(UTF-8 "歌手A") / APIC(JPEG 假数据)
        let mut frames: Vec<u8> = Vec::new();
        let mut tit: Vec<u8> = vec![1, 0xFF, 0xFE];
        for u in "测试标题".encode_utf16() {
            tit.extend_from_slice(&u.to_le_bytes());
        }
        frames.extend_from_slice(b"TIT2");
        frames.extend_from_slice(&(tit.len() as u32).to_be_bytes());
        frames.extend_from_slice(&[0, 0]);
        frames.extend_from_slice(&tit);
        let art: Vec<u8> = [&[3u8][..], b"\xE6\xAD\x8C\xE6\x89\x8BA"].concat();
        frames.extend_from_slice(b"TPE1");
        frames.extend_from_slice(&(art.len() as u32).to_be_bytes());
        frames.extend_from_slice(&[0, 0]);
        frames.extend_from_slice(&art);
        let jpg: Vec<u8> = [&[0xFFu8, 0xD8, 0xFF, 0xE0][..], &[0x11u8; 24]].concat();
        let mut apic: Vec<u8> = vec![0];
        apic.extend_from_slice(b"image/jpeg\0");
        apic.push(3);
        apic.push(0);
        apic.extend_from_slice(&jpg);
        frames.extend_from_slice(b"APIC");
        frames.extend_from_slice(&(apic.len() as u32).to_be_bytes());
        frames.extend_from_slice(&[0, 0]);
        frames.extend_from_slice(&apic);
        let size = frames.len();
        let mut tag = vec![b'I', b'D', b'3', 3, 0, 0];
        tag.extend_from_slice(&[((size >> 21) & 0x7F) as u8, ((size >> 14) & 0x7F) as u8, ((size >> 7) & 0x7F) as u8, (size & 0x7F) as u8]);
        tag.extend_from_slice(&frames);
        tag
    }

    #[test]
    fn parses_id3v23_text_and_cover() {
        let mut buf = build_id3();
        let tag_len = buf.len();
        // 追加 MPEG1 Layer3 128kbps 44.1kHz stereo 帧头
        buf.extend_from_slice(&[0xFF, 0xFB, 0x90, 0x00]);
        let tag = parse_id3v2(&buf).unwrap();
        assert_eq!(tag.title, "测试标题");
        assert_eq!(tag.artist, "歌手A");
        assert!(tag.cover.is_some());
        let (mime, data) = tag.cover.unwrap();
        assert_eq!(mime, "image/jpeg");
        assert_eq!(&data[..3], &[0xFF, 0xD8, 0xFF]);
        assert_eq!(tag.tag_end, tag_len);
        let (br, sr, ch) = find_mpeg_frame(&buf, tag.tag_end).unwrap();
        assert_eq!((br, sr, ch), (128, 44100, 2));
    }

    #[test]
    fn mpeg_header_variants() {
        // MPEG2 Layer3 64kbps 24kHz mono：0xFF 0xF3 0x80 0xC0
        let h = parse_mpeg_frame_header(&[0xFF, 0xF3, 0x80, 0xC0]).unwrap();
        assert_eq!(h, (64, 22050, 1)); // MPEG2 Layer3 64kbps 22.05kHz mono
        let h1 = parse_mpeg_frame_header(&[0xFF, 0xFB, 0x90, 0x00]).unwrap();
        assert_eq!(h1, (128, 44100, 2)); // MPEG1 Layer3 128kbps 44.1kHz stereo
    }

    #[test]
    fn parses_flac_streaminfo_and_comments() {
        let mut b: Vec<u8> = b"fLaC".to_vec();
        // STREAMINFO (34 bytes): 采样率 44100(0xAC44), 声道 2, total samples 88200
        let mut si = vec![0u8; 34];
        // 采样率 20 bits: 44100 = 0x0AC44 → bytes10 high nibble = 0x0A, byte11=0xC4, byte12 high nibble=0x4
        si[10] = 0x0A;
        si[11] = 0xC4;
        si[12] = (0x40 | ((2u8 - 1) << 1)) as u8; // sr low nibble + channels-1
        let total: u64 = 88200;
        si[13] = ((total >> 32) & 0x0F) as u8;
        si[14] = ((total >> 24) & 0xFF) as u8;
        si[15] = ((total >> 16) & 0xFF) as u8;
        si[16] = ((total >> 8) & 0xFF) as u8;
        si[17] = (total & 0xFF) as u8;
        b.push(0x00);
        b.extend_from_slice(&[0, 0, 34]);
        b.extend_from_slice(&si);
        // VORBIS_COMMENT
        let mut vc: Vec<u8> = Vec::new();
        let vendor = b"test";
        vc.extend_from_slice(&(vendor.len() as u32).to_le_bytes());
        vc.extend_from_slice(vendor);
        let cmts = ["TITLE=Flac 歌曲", "ARTIST=歌手X", "ALBUM=专辑Y"];
        vc.extend_from_slice(&(cmts.len() as u32).to_le_bytes());
        for c in cmts {
            vc.extend_from_slice(&(c.len() as u32).to_le_bytes());
            vc.extend_from_slice(c.as_bytes());
        }
        b.push(0x04); // VORBIS_COMMENT (not last; PICTURE follows)
        b.extend_from_slice(&[(vc.len() >> 16) as u8, (vc.len() >> 8) as u8, vc.len() as u8]);
        b.extend_from_slice(&vc);
        // PICTURE
        let img: Vec<u8> = [&[0x89u8, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A][..], &[7u8; 24]].concat();
        let mut pic: Vec<u8> = Vec::new();
        pic.extend_from_slice(&3u32.to_be_bytes());
        pic.extend_from_slice(&9u32.to_be_bytes());
        pic.extend_from_slice(b"image/png");
        pic.extend_from_slice(&0u32.to_be_bytes());
        pic.extend_from_slice(&[0u8; 16]);
        pic.extend_from_slice(&(img.len() as u32).to_be_bytes());
        pic.extend_from_slice(&img);
        b.push(0x86);
        b.extend_from_slice(&[(pic.len() >> 16) as u8, (pic.len() >> 8) as u8, pic.len() as u8]);
        b.extend_from_slice(&pic);
        let v = parse_flac(&b).unwrap();
        assert_eq!(v["title"], "Flac 歌曲");
        assert_eq!(v["artist"], "歌手X");
        assert_eq!(v["sampleRate"], 44100);
        assert_eq!(v["channels"], 2);
        assert_eq!(v["durationMs"], 2000);
        assert!(v["cover"].as_str().unwrap().starts_with("data:image/png;base64,"));
    }

    #[test]
    fn parses_wav_header() {
        let mut b: Vec<u8> = b"RIFF".to_vec();
        b.extend_from_slice(&[0u8; 4]);
        b.extend_from_slice(b"WAVE");
        b.extend_from_slice(b"fmt ");
        b.extend_from_slice(&16u32.to_le_bytes());
        b.extend_from_slice(&[1, 0, 2, 0]); // PCM, 2ch
        b.extend_from_slice(&44100u32.to_le_bytes());
        b.extend_from_slice(&176400u32.to_le_bytes()); // byte rate
        b.extend_from_slice(&[4, 0, 16, 0]);
        b.extend_from_slice(b"data");
        b.extend_from_slice(&352800u32.to_le_bytes());
        let v = parse_wav(&b).unwrap();
        assert_eq!(v["channels"], 2);
        assert_eq!(v["sampleRate"], 44100);
        assert_eq!(v["bitrateKbps"], 1411);
        assert_eq!(v["durationMs"], 2000);
    }

    #[test]
    fn base64_matches_known_values() {
        assert_eq!(b64(b"Man"), "TWFu");
        assert_eq!(b64(b"Ma"), "TWE=");
        assert_eq!(b64(b"M"), "TQ==");
        assert_eq!(b64(b""), "");
    }
}
