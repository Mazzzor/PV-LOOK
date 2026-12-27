//! 本地图片 HTTP 服务（仅监听 127.0.0.1，随机端口 + 会话 token）
//! 前端用 http://127.0.0.1:<port>/img?token=..&p=<路径>&v=<mtime> 作为 <img src> / fetch 源，
//! 与 Electron 版同源协议方案等价：零 base64、可流式、可 CORS。

use crate::fs_ops::{long_path, mime_of};
use crate::natural::is_image_file;
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub struct ImageServer {
    pub base: String,
    pub token: String,
    stop: Arc<AtomicBool>,
}

impl ImageServer {
    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

pub fn start() -> std::io::Result<ImageServer> {
    let listener = TcpListener::bind("127.0.0.1:0")?;
    let port = listener.local_addr()?.port();
    let token: String = format!("{:x}{:x}", rand_u32(), rand_u32());
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let token_for_struct = token.clone();
    std::thread::Builder::new()
        .name("pot-img-server".into())
        .spawn(move || {
            // 阻塞 accept：请求到达立即处理，避免轮询延迟（进程退出时由系统回收该线程）
            while !stop2.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((stream, _)) => {
                        let s2 = stop2.clone();
                        let tk = token.clone();
                        std::thread::spawn(move || {
                            let _ = stream.set_read_timeout(Some(std::time::Duration::from_secs(10)));
                            let _ = handle(stream, &tk, &s2);
                        });
                    }
                    Err(_) => std::thread::sleep(std::time::Duration::from_millis(2)),
                }
            }
        })?;
    Ok(ImageServer {
        base: format!("http://127.0.0.1:{}", port),
        token: token_for_struct,
        stop,
    })
}

fn rand_u32() -> u32 {
    use std::time::{SystemTime, UNIX_EPOCH};
    let n = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0) as u64;
    let mixed = n ^ (std::process::id() as u64) ^ (std::thread::current().name().map(|s| s.len()).unwrap_or(0) as u64);
    (mixed as u32).wrapping_mul(2654435761)
}

fn handle(mut stream: TcpStream, token: &str, _stop: &AtomicBool) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }
    // 丢弃请求头
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line)? == 0 {
            break;
        }
        if line == "\r\n" || line == "\n" {
            break;
        }
    }
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    if method != "GET" {
        respond(&mut stream, 405, "text/plain", b"method not allowed")?;
        return Ok(());
    }
    let query = target.split_once('?').map(|x| x.1).unwrap_or("");
    let q = parse_query(query);
    if q.get("token").map(|s| s.as_str()) != Some(token) {
        respond(&mut stream, 403, "text/plain", b"forbidden")?;
        return Ok(());
    }
    let path = match q.get("p") {
        Some(p) if is_image_file(p) => p.clone(),
        Some(_) => {
            respond(&mut stream, 403, "text/plain", b"only images")?;
            return Ok(());
        }
        None => {
            respond(&mut stream, 400, "text/plain", b"bad request")?;
            return Ok(());
        }
    };
    let lp = long_path(&path);
    let file = std::path::Path::new(&lp);
    match std::fs::read(file) {
        Ok(bytes) => {
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                mime_of(&path),
                bytes.len()
            );
            stream.write_all(head.as_bytes())?;
            stream.write_all(&bytes)?;
        }
        Err(_) => respond(&mut stream, 404, "text/plain", b"not found")?,
    }
    let _ = stream.flush();
    Ok(())
}

fn respond(stream: &mut TcpStream, code: u16, ctype: &str, body: &[u8]) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        code,
        if code == 200 { "OK" } else { "ERR" },
        ctype,
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()
}

fn parse_query(q: &str) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    for pair in q.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        out.insert(percent_decode(k), percent_decode(v));
    }
    out
}

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'%' if i + 2 < b.len() => {
                let hi = (b[i + 1] as char).to_digit(16);
                let lo = (b[i + 2] as char).to_digit(16);
                if let (Some(h), Some(l)) = (hi, lo) {
                    out.push((h * 16 + l) as u8);
                    i += 3;
                } else {
                    out.push(b[i]);
                    i += 1;
                }
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            c => {
                out.push(c);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_and_decode() {
        let q = parse_query("p=C%3A%5Cpics%5Ca%20b.png&v=123&token=xyz");
        assert_eq!(q.get("p").unwrap(), "C:\\pics\\a b.png");
        assert_eq!(q.get("token").unwrap(), "xyz");
        assert_eq!(percent_decode("a%2Bb+c"), "a+b c");
        assert_eq!(percent_decode("%E4%B8%AD.png"), "中.png");
    }

    #[test]
    fn serves_local_file_with_cors() {
        let dir = std::env::temp_dir().join(format!("pot-srv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("t.png");
        std::fs::write(&f, [0x89u8, b'P', b'N', b'G', 1, 2, 3]).unwrap();
        let srv = start().unwrap();
        let url = format!("{}/img?token={}&p={}", srv.base, srv.token, percent_encode(&f.to_string_lossy()));
        let mut data = Vec::new();
        let mut cur = reqwest_lite_get(&url, &mut data).unwrap();
        cur.clear();
        // 用 std 手写极简 GET
        let text = http_get(&url);
        assert!(text.contains("200 OK"), "{}", text);
        assert!(text.contains("Access-Control-Allow-Origin: *"));
        // 错误 token 被拒绝
        let bad = http_get(&format!("{}/img?token=wrong&p={}", srv.base, percent_encode(&f.to_string_lossy())));
        assert!(bad.contains("403"), "{}", bad);
        // 非图片扩展被拒绝
        let txt = dir.join("a.txt");
        std::fs::write(&txt, b"x").unwrap();
        let r = http_get(&format!("{}/img?token={}&p={}", srv.base, srv.token, percent_encode(&txt.to_string_lossy())));
        assert!(r.contains("403"));
        srv.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn percent_encode(s: &str) -> String {
        let mut out = String::new();
        for b in s.as_bytes() {
            match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(*b as char),
                _ => out.push_str(&format!("%{:02X}", b)),
            }
        }
        out
    }

    fn http_get(url: &str) -> String {
        let rest = url.strip_prefix("http://").unwrap_or(url);
        let (host_port, path) = rest.split_once('/').unwrap();
        let mut stream = std::net::TcpStream::connect(host_port).unwrap();
        use std::io::{Read as R, Write as W};
        let req = format!("GET /{} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n", path, host_port);
        stream.write_all(req.as_bytes()).unwrap();
        let mut buf = String::new();
        let mut tmp = [0u8; 4096];
        loop {
            let n = stream.read(&mut tmp).unwrap_or(0);
            if n == 0 {
                break;
            }
            buf.push_str(&String::from_utf8_lossy(&tmp[..n]));
            if buf.len() > 400_000 {
                break;
            }
        }
        buf
    }

    fn reqwest_lite_get(_url: &str, _out: &mut Vec<u8>) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }
}
