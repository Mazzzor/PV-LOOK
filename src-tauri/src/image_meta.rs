#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
pub struct Size {
    pub width: u32,
    pub height: u32,
}
fn sz(width: u32, height: u32) -> Option<Size> { Some(Size { width, height }) }
fn u16be(b: &[u8]) -> u16 { u16::from_be_bytes([b[0], b[1]]) }
fn u16le(b: &[u8]) -> u16 { u16::from_le_bytes([b[0], b[1]]) }
pub fn size_from_bytes(buf: &[u8]) -> Option<Size> {
    if buf.len() < 10 { return None; }
    if buf.len() >= 24 && buf.starts_with(&[0x89, b'P', b'N', b'G']) {
        let w = u32::from_be_bytes([buf[16], buf[17], buf[18], buf[19]]);
        let h = u32::from_be_bytes([buf[20], buf[21], buf[22], buf[23]]);
        return sz(w, h);
    }
    if buf.starts_with(b"GIF") && buf.len() >= 10 {
        return sz(u16le(&buf[6..8]) as u32, u16le(&buf[8..10]) as u32);
    }
    if buf[0] == b'B' && buf[1] == b'M' && buf.len() >= 26 {
        let w = i32::from_le_bytes([buf[18], buf[19], buf[20], buf[21]]).abs() as u32;
        let h = i32::from_le_bytes([buf[22], buf[23], buf[24], buf[25]]).abs() as u32;
        return sz(w, h);
    }
    if buf[0] == 0xFF && buf[1] == 0xD8 {
        let mut off = 2usize;
        while off + 4 <= buf.len() {
            if buf[off] != 0xFF { off += 1; continue; }
            let marker = buf[off + 1];
            if marker == 0xFF { off += 1; continue; }
            if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) { off += 2; continue; }
            if marker == 0xD9 || marker == 0xDA { break; }
            let len = u16be(&buf[off + 2..]) as usize;
            if len < 2 { break; }
            let is_sof = matches!(marker, 0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF);
            if is_sof && off + 9 <= buf.len() {
                return sz(u16be(&buf[off + 7..]) as u32, u16be(&buf[off + 5..]) as u32);
            }
            off += 2 + len;
        }
        return None;
    }
    if buf.len() >= 30 && buf.starts_with(b"RIFF") && &buf[8..12] == b"WEBP" {
        let kind = &buf[12..16];
        if kind == b"VP8 " {
            return sz((u16le(&buf[26..28]) & 0x3fff) as u32, (u16le(&buf[28..30]) & 0x3fff) as u32);
        }
        if kind == b"VP8L" {
            let (b0, b1, b2, b3) = (buf[21] as u32, buf[22] as u32, buf[23] as u32, buf[24] as u32);
            return sz(1 + (((b1 & 0x3f) << 8) | b0), 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6)));
        }
        if kind == b"VP8X" {
            let w = 1 + (buf[24] as u32 | (buf[25] as u32) << 8 | (buf[26] as u32) << 16);
            let h = 1 + (buf[27] as u32 | (buf[28] as u32) << 8 | (buf[29] as u32) << 16);
            return sz(w, h);
        }
    }
    let head = String::from_utf8_lossy(&buf[..buf.len().min(4096)]);
    if head.to_lowercase().contains("<svg") {
        if let Some(tag) = svg_tag(&head) {
            let lower = tag.to_lowercase();
            if let (Some(w), Some(h)) = (attr_f64(&lower, "width"), attr_f64(&lower, "height")) {
                return sz(w.round() as u32, h.round() as u32);
            }
            if let Some(vb) = attr_str(&lower, "viewbox") {
                let parts: Vec<&str> = vb.split(|c: char| c == ',' || c.is_whitespace()).filter(|s| !s.is_empty()).collect();
                if parts.len() == 4 {
                    if let (Ok(w), Ok(h)) = (parts[2].parse::<f64>(), parts[3].parse::<f64>()) {
                        return sz(w.round() as u32, h.round() as u32);
                    }
                }
            }
        }
    }
    None
}
fn svg_tag(s: &str) -> Option<&str> {
    let start = s.to_lowercase().find("<svg")?;
    let rest = &s[start..];
    let end = rest.find('>')?;
    Some(&rest[..=end])
}
fn attr_str(hay: &str, name: &str) -> Option<String> {
    let pat = format!("{}=\"", name);
    let i = hay.find(&pat)? + pat.len();
    let j = hay[i..].find('"')?;
    Some(hay[i..i + j].to_string())
}
fn attr_f64(hay: &str, name: &str) -> Option<f64> {
    attr_str(hay, name)?.trim().trim_end_matches("px").trim().parse::<f64>().ok()
}
pub fn probe_file(path: &str) -> Option<Size> {
    use std::io::Read;
    let mut f = std::fs::File::open(crate::fs_ops::long_path(path)).ok()?;
    let mut buf = vec![0u8; 262_144];
    let n = f.read(&mut buf).ok()?;
    let s = size_from_bytes(&buf[..n])?;
    if s.width > 0 && s.height > 0 { Some(s) } else { None }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn png(w: u32, h: u32) -> Vec<u8> {
        let mut v = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        v.extend_from_slice(&[0, 0, 0, 13, b'I', b'H', b'D', b'R']);
        v.extend_from_slice(&w.to_be_bytes());
        v.extend_from_slice(&h.to_be_bytes());
        v.extend_from_slice(&[8, 6, 0, 0, 0, 0, 0, 0, 0]);
        v
    }
    #[test]
    fn png_dims() {
        assert_eq!(size_from_bytes(&png(1280, 720)), Some(Size { width: 1280, height: 720 }));
        assert_eq!(size_from_bytes(&png(1280, 720)[..10]), None);
    }
    #[test]
    fn gif_bmp_dims() {
        let mut g = b"GIF89a".to_vec();
        g.extend_from_slice(&40u16.to_le_bytes());
        g.extend_from_slice(&20u16.to_le_bytes());
        g.extend_from_slice(&[0; 8]);
        assert_eq!(size_from_bytes(&g), Some(Size { width: 40, height: 20 }));
        let mut b = b"BM".to_vec();
        b.extend_from_slice(&[0u8; 16]);
        b.extend_from_slice(&300i32.to_le_bytes());
        b.extend_from_slice(&(-150i32).to_le_bytes());
        assert_eq!(size_from_bytes(&b), Some(Size { width: 300, height: 150 }));
    }
    #[test]
    fn jpeg_sof() {
        let mut v = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x10, 0x11];
        v.extend_from_slice(&[0xFF, 0xC0, 0x00, 0x11, 0x08, 0x01, 0x2C, 0x01, 0x90, 0x03]);
        v.extend_from_slice(&[0; 12]);
        assert_eq!(size_from_bytes(&v), Some(Size { width: 400, height: 300 }));
    }
    #[test]
    fn webp_vp8x() {
        let mut v = b"RIFF".to_vec();
        v.extend_from_slice(&[0, 0, 0, 0]);
        v.extend_from_slice(b"WEBP");
        v.extend_from_slice(b"VP8X");
        v.extend_from_slice(&[10, 0, 0, 0]);
        v.extend_from_slice(&[0, 0, 0, 0]);
        v.extend_from_slice(&[63, 0, 0]);
        v.extend_from_slice(&[0xB7, 0x0B, 0]);
        assert_eq!(size_from_bytes(&v), Some(Size { width: 64, height: 3000 }));
    }
    #[test]
    fn svg_dims() {
        let s = r#"<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" width="640px" height="480px" viewBox="0 0 1 2"></svg>"#;
        assert_eq!(size_from_bytes(s.as_bytes()), Some(Size { width: 640, height: 480 }));
        let s2 = r#"<svg viewBox="0 0 200 100"></svg>"#;
        assert_eq!(size_from_bytes(s2.as_bytes()), Some(Size { width: 200, height: 100 }));
    }
    #[test]
    fn garbage_is_none() {
        assert_eq!(size_from_bytes(b"this is not an image file at all"), None);
        assert_eq!(size_from_bytes(&[]), None);
    }
}
