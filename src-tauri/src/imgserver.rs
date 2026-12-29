//! 本地图片/视频 HTTP 服务（仅监听 127.0.0.1，随机端口 + 128bit+ 会话 token）
//! 加固：请求头/行上限、严格 percent 校验、重复参数取首、并发上限 32 + 写超时、/img 64KB 流式写出、
//! 路径白名单（仅服务本会话登记过的媒体路径，LRU 50000）、绑定失败重试 5 次。

use crate::fs_ops::{long_path, mime_of};
use crate::natural::{is_audio_file, is_image_file, is_video_file};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;

pub const MAX_REQUEST_LINE: usize = 8192;
pub const MAX_HEADER_LINE: usize = 8192;
pub const MAX_HEADER_TOTAL: usize = 32768;
pub const MAX_CONNECTIONS: usize = 32;
const IO_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
const ALLOWLIST_MAX: usize = 50_000;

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

/// 启动本地服务：绑定失败重试 5 次（间隔 30ms）；仍失败返回明确 Err（不 panic）
pub fn start() -> std::io::Result<ImageServer> {
    let mut listener: Option<TcpListener> = None;
    let mut last_err: Option<std::io::Error> = None;
    for attempt in 0..5 {
        match TcpListener::bind("127.0.0.1:0") {
            Ok(l) => {
                listener = Some(l);
                break;
            }
            Err(e) => {
                last_err = Some(e);
                if attempt < 4 {
                    std::thread::sleep(std::time::Duration::from_millis(30));
                }
            }
        }
    }
    let listener = match listener {
        Some(l) => l,
        None => {
            return Err(last_err.unwrap_or_else(|| std::io::Error::new(std::io::ErrorKind::Other, "无法绑定本地端口")));
        }
    };
    let port = listener.local_addr()?.port();
    let token = random_token();
    let stop = Arc::new(AtomicBool::new(false));
    let stop2 = stop.clone();
    let token_for_struct = token.clone();
    let active = Arc::new(AtomicUsize::new(0));
    std::thread::Builder::new()
        .name("pot-img-server".into())
        .spawn(move || {
            // 阻塞 accept：请求到达立即处理，避免轮询延迟（进程退出时由系统回收该线程）
            while !stop2.load(Ordering::SeqCst) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        if active.load(Ordering::SeqCst) >= MAX_CONNECTIONS {
                            let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
                            let _ = respond(&mut stream, 503, "text/plain", b"too many connections");
                            continue;
                        }
                        active.fetch_add(1, Ordering::SeqCst);
                        let s2 = stop2.clone();
                        let tk = token.clone();
                        let act = active.clone();
                        let _ = std::thread::Builder::new().name("pot-img-conn".into()).spawn(move || {
                            struct Guard(Arc<AtomicUsize>);
                            impl Drop for Guard {
                                fn drop(&mut self) {
                                    self.0.fetch_sub(1, Ordering::SeqCst);
                                }
                            }
                            let _g = Guard(act);
                            let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
                            let _ = stream.set_write_timeout(Some(IO_TIMEOUT));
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

/// 生成 ≥128bit 十六进制 token：多源熵混合（高精度时间、进程/线程、栈地址、RandomState 哈希）
pub fn random_token() -> String {
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    use std::time::{SystemTime, UNIX_EPOCH};
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    let stack_probe = 0u64;
    let stack_addr = &stack_probe as *const u64 as u64;
    let tid = format!("{:?}", std::thread::current().id());
    let mut seed: u64 = (now.as_nanos() as u64)
        .rotate_left(19)
        ^ ((now.subsec_nanos() as u64) << 7)
        ^ ((std::process::id() as u64) << 32)
        ^ stack_addr;
    let mut bytes = [0u8; 32];
    for chunk in 0..4usize {
        let mut h = RandomState::new().build_hasher();
        h.write_u64(seed);
        h.write_u64(stack_addr);
        h.write_u128(now.as_nanos());
        h.write(tid.as_bytes());
        h.write_usize(chunk);
        h.write_u64(InstantSeed::next());
        let v = h.finish();
        bytes[chunk * 8..chunk * 8 + 8].copy_from_slice(&v.to_le_bytes());
        seed = seed.rotate_left(13) ^ v ^ ((chunk as u64).wrapping_add(1)).wrapping_mul(0x9e3779b97f4a7c15);
    }
    let mut out = String::with_capacity(64);
    for b in bytes.iter() {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

struct InstantSeed;
impl InstantSeed {
    fn next() -> u64 {
        use std::sync::atomic::AtomicU64;
        static C: AtomicU64 = AtomicU64::new(0x243f6a8885a308d3);
        let mut x = C.fetch_add(0x9e3779b97f4a7c15, Ordering::Relaxed);
        x ^= x >> 30;
        x = x.wrapping_mul(0xbf58476d1ce4e5b9);
        x ^= x >> 27;
        x = x.wrapping_mul(0x94d049bb133111eb);
        x ^ (x >> 31)
    }
}

/* ===== 路径白名单：仅服务本会话登记过的媒体/缓存路径（LRU 上限 50000，O(log n) 淘汰） ===== */
pub struct PathAllowlist {
    map: std::collections::HashMap<String, u64>,
    order: std::collections::BTreeMap<u64, String>,
    tick: u64,
    max: usize,
    evictions: usize,
}

impl PathAllowlist {
    pub fn new(max: usize) -> Self {
        PathAllowlist {
            map: std::collections::HashMap::new(),
            order: std::collections::BTreeMap::new(),
            tick: 0,
            max: max.max(1),
            evictions: 0,
        }
    }
    fn key(p: &str) -> String {
        p.trim().replace('/', "\\").to_lowercase()
    }
    pub fn allow(&mut self, p: &str) {
        if p.trim().is_empty() {
            return;
        }
        self.tick = self.tick.wrapping_add(1);
        let tick = self.tick;
        let k = Self::key(p);
        if let Some(old) = self.map.insert(k.clone(), tick) {
            self.order.remove(&old);
        }
        self.order.insert(tick, k);
        while self.map.len() > self.max {
            match self.order.pop_first() {
                Some((_, victim_key)) => {
                    if self.map.remove(&victim_key).is_some() {
                        self.evictions += 1;
                    }
                }
                None => break,
            }
        }
    }
    /// 批量登记（单次持锁由 allow_paths 保证；等价逐条 allow）
    pub fn allow_batch<'a, I: IntoIterator<Item = &'a str>>(&mut self, it: I) {
        for p in it {
            self.allow(p);
        }
    }
    pub fn is_allowed(&mut self, p: &str) -> bool {
        let k = Self::key(p);
        if let Some(&old) = self.map.get(&k) {
            self.tick = self.tick.wrapping_add(1);
            let tick = self.tick;
            self.order.remove(&old);
            self.map.insert(k.clone(), tick);
            self.order.insert(tick, k);
            true
        } else {
            false
        }
    }
    pub fn len(&self) -> usize {
        self.map.len()
    }
    pub fn evictions(&self) -> usize {
        self.evictions
    }
}

static ALLOWED: std::sync::OnceLock<std::sync::Mutex<PathAllowlist>> = std::sync::OnceLock::new();

fn allowed() -> &'static std::sync::Mutex<PathAllowlist> {
    ALLOWED.get_or_init(|| std::sync::Mutex::new(PathAllowlist::new(ALLOWLIST_MAX)))
}

/// 登记可由本地服务访问的路径（list_folder/list_children/resolve_path/rename_image/prepare/initialPaths）
pub fn allow_path(p: &str) {
    if let Ok(mut g) = allowed().lock() {
        g.allow(p);
    }
}

pub fn allow_paths<'a, I: IntoIterator<Item = &'a str>>(it: I) {
    if let Ok(mut g) = allowed().lock() {
        g.allow_batch(it);
    }
}

pub fn is_path_allowed(p: &str) -> bool {
    match allowed().lock() {
        Ok(mut g) => g.is_allowed(p),
        Err(_) => false,
    }
}

/// 按字节读取一行（最多 max 字节，含换行）；超过 max 返回 InvalidData；EOF 且无数据返回 None
fn read_line_limited<R: BufRead>(reader: &mut R, max: usize) -> std::io::Result<Option<Vec<u8>>> {
    let mut out: Vec<u8> = Vec::new();
    loop {
        let buf = reader.fill_buf()?;
        if buf.is_empty() {
            return Ok(if out.is_empty() { None } else { Some(out) });
        }
        if let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            if out.len() + pos + 1 > max {
                return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "line too long"));
            }
            out.extend_from_slice(&buf[..pos + 1]);
            let consume = pos + 1;
            reader.consume(consume);
            return Ok(Some(out));
        }
        let n = buf.len();
        if out.len() + n > max {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "line too long"));
        }
        out.extend_from_slice(buf);
        reader.consume(n);
    }
}

fn handle(mut stream: TcpStream, token: &str, _stop: &AtomicBool) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let req_line_bytes = match read_line_limited(&mut reader, MAX_REQUEST_LINE) {
        Ok(Some(b)) => b,
        Ok(None) => return Ok(()),
        Err(_) => {
            respond(&mut stream, 431, "text/plain", b"request line too long")?;
            return Ok(());
        }
    };
    let request_line = String::from_utf8_lossy(&req_line_bytes);
    let line = request_line.trim_end_matches(['\r', '\n']);
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("");
    let version = parts.next().unwrap_or("");
    let extra = parts.next();
    if method.is_empty() || target.is_empty() || version.is_empty() || extra.is_some() {
        respond(&mut stream, 400, "text/plain", b"bad request")?;
        return Ok(());
    }
    if !version.starts_with("HTTP/1.") {
        respond(&mut stream, 400, "text/plain", b"unsupported http version")?;
        return Ok(());
    }
    if !target.starts_with('/') || target.len() > MAX_REQUEST_LINE {
        respond(&mut stream, 400, "text/plain", b"bad target")?;
        return Ok(());
    }
    // 读取请求头（限制单行与累计大小）
    let mut range_header: Option<String> = None;
    let mut total_hdr = 0usize;
    loop {
        let b = match read_line_limited(&mut reader, MAX_HEADER_LINE) {
            Ok(Some(b)) => b,
            Ok(None) => break,
            Err(_) => {
                respond(&mut stream, 431, "text/plain", b"header too large")?;
                return Ok(());
            }
        };
        total_hdr += b.len();
        if total_hdr > MAX_HEADER_TOTAL {
            respond(&mut stream, 431, "text/plain", b"headers too large")?;
            return Ok(());
        }
        let l = String::from_utf8_lossy(&b);
        let l = l.trim_end_matches(['\r', '\n']);
        if l.is_empty() {
            break;
        }
        let lower = l.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("range:") {
            if range_header.is_none() {
                range_header = Some(rest.trim().to_string());
            }
        }
    }
    let head_only = method == "HEAD";
    if method != "GET" && !head_only {
        respond(&mut stream, 405, "text/plain", b"method not allowed")?;
        return Ok(());
    }
    let path_only = target.split_once('?').map(|x| x.0).unwrap_or(target);
    let is_video_ep = path_only == "/video";
    if path_only != "/video" && path_only != "/img" {
        respond(&mut stream, 404, "text/plain", b"not found")?;
        return Ok(());
    }
    let query = target.split_once('?').map(|x| x.1).unwrap_or("");
    if !percent_valid(query) {
        respond(&mut stream, 400, "text/plain", b"bad percent encoding")?;
        return Ok(());
    }
    let q = parse_query(query);
    if q.get("token").map(|s| s.as_str()) != Some(token) {
        respond(&mut stream, 403, "text/plain", b"forbidden")?;
        return Ok(());
    }
    let path = match q.get("p") {
        Some(p) if if is_video_ep { is_video_file(p) || is_audio_file(p) } else { is_image_file(p) } => p.clone(),
        Some(_) => {
            respond(&mut stream, 403, "text/plain", b"forbidden type")?;
            return Ok(());
        }
        None => {
            respond(&mut stream, 400, "text/plain", b"bad request")?;
            return Ok(());
        }
    };
    if !is_path_allowed(&path) {
        respond(&mut stream, 403, "text/plain", b"forbidden path")?;
        return Ok(());
    }
    let lp = long_path(&path);
    let file = std::path::Path::new(&lp);
    if is_video_ep {
        if crate::video::is_streaming_path(&path) && !head_only {
            return serve_video_stream(&mut stream, file, &path);
        }
        return serve_video(&mut stream, file, &path, range_header.as_deref(), head_only);
    }
    /* /img：64KB 分块流式写出（不整文件读入内存），保留 Content-Length */
    let mut f = match std::fs::File::open(file) {
        Ok(f) => f,
        Err(_) => {
            respond(&mut stream, 404, "text/plain", b"not found")?;
            return Ok(());
        }
    };
    let total = f.metadata().map(|m| m.len()).unwrap_or(0);
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        mime_of(&path),
        total
    );
    stream.write_all(head.as_bytes())?;
    if head_only {
        let _ = stream.flush();
        return Ok(());
    }
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = match f.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => break,
        };
        stream.write_all(&buf[..n])?;
    }
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
    Ok(())
}

/// 解析 `Range: bytes=start-end` / `bytes=start-`（不支持的写法返回 None → 按整文件 200 返回）
pub fn parse_range(h: &str) -> Option<(u64, Option<u64>)> {
    let r = h.trim().strip_prefix("bytes=")?;
    let first = r.split(',').next()?.trim();
    let mut it = first.splitn(2, '-');
    let a = it.next()?.trim();
    let b = it.next()?.trim();
    if a.is_empty() {
        return None;
    }
    let start: u64 = a.parse().ok()?;
    let end = if b.is_empty() { None } else { Some(b.parse::<u64>().ok()?) };
    Some((start, end))
}

enum RangeSpec {
    FromTo(u64, u64),
    From(u64),
    Suffix(u64),
}

fn parse_range_spec(h: &str) -> Option<RangeSpec> {
    let t = h.trim();
    if t.len() < 6 || !t[..6].eq_ignore_ascii_case("bytes=") {
        return None;
    }
    let rest = &t[6..];
    let first = rest.split(',').next()?.trim();
    let (a, b) = first.split_once('-')?;
    let a = a.trim();
    let b = b.trim();
    if a.is_empty() {
        if b.is_empty() {
            return None;
        }
        return b.parse::<u64>().ok().map(RangeSpec::Suffix);
    }
    let start = a.parse::<u64>().ok()?;
    if b.is_empty() {
        Some(RangeSpec::From(start))
    } else {
        let end = b.parse::<u64>().ok()?;
        Some(RangeSpec::FromTo(start, end))
    }
}

/// 边转边播：对仍在写入的分片 MP4（fragmented MP4）做 chunked 动态流式响应。
/// 写失败立即中止（返回 Err，由连接线程回收），不 panic。
fn serve_video_stream(stream: &mut TcpStream, file: &std::path::Path, path: &str) -> std::io::Result<()> {
    use std::io::{Seek, SeekFrom};
    crate::video::mark_cache_access(path);
    let ctype = mime_of(path);
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nCache-Control: no-store\r\nAccess-Control-Allow-Origin: *\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n",
        ctype
    );
    stream.write_all(head.as_bytes())?;
    let _ = stream.flush();
    let mut pos: u64 = 0;
    let mut buf = vec![0u8; 64 * 1024];
    let mut waits = 0usize;
    loop {
        let mut f = match std::fs::File::open(file) {
            Ok(f) => f,
            Err(_) => {
                if crate::video::is_streaming_path(path) && waits < 500 {
                    waits += 1;
                    std::thread::sleep(std::time::Duration::from_millis(10));
                    continue;
                }
                break;
            }
        };
        if f.seek(SeekFrom::Start(pos)).is_err() {
            break;
        }
        match f.read(&mut buf) {
            Ok(n) if n > 0 => {
                waits = 0;
                stream.write_all(format!("{:x}\r\n", n).as_bytes())?;
                stream.write_all(&buf[..n])?;
                stream.write_all(b"\r\n")?;
                let _ = stream.flush();
                pos += n as u64;
            }
            _ => {
                if crate::video::is_streaming_path(path) {
                    std::thread::sleep(std::time::Duration::from_millis(12));
                    continue;
                }
                let mut f2 = match std::fs::File::open(file) {
                    Ok(f) => f,
                    Err(_) => break,
                };
                if f2.seek(SeekFrom::Start(pos)).is_ok() {
                    if let Ok(n) = f2.read(&mut buf) {
                        if n > 0 {
                            stream.write_all(format!("{:x}\r\n", n).as_bytes())?;
                            stream.write_all(&buf[..n])?;
                            stream.write_all(b"\r\n")?;
                            let _ = stream.flush();
                            pos += n as u64;
                            continue;
                        }
                    }
                }
                break;
            }
        }
    }
    let _ = stream.write_all(b"0\r\n\r\n");
    let _ = stream.flush();
    Ok(())
}

/// 视频响应：支持 Range（206 Partial Content，含 suffix/越界 416）+ Accept-Ranges
fn serve_video(stream: &mut TcpStream, file: &std::path::Path, path: &str, range: Option<&str>, head_only: bool) -> std::io::Result<()> {
    use std::io::{Seek, SeekFrom};
    crate::video::mark_cache_access(path);
    let mut f = match std::fs::File::open(file) {
        Ok(f) => f,
        Err(_) => return respond(stream, 404, "text/plain", b"not found"),
    };
    let total = f.metadata().map(|m| m.len()).unwrap_or(0);
    let ctype = mime_of(path);
    let spec = range.and_then(parse_range_spec);
    let (start, end, partial) = match spec {
        Some(RangeSpec::FromTo(s, e)) => {
            if total == 0 || s > e || s >= total {
                return respond(stream, 416, "text/plain", b"range not satisfiable");
            }
            (s, e.min(total - 1), true)
        }
        Some(RangeSpec::From(s)) => {
            if total == 0 || s >= total {
                return respond(stream, 416, "text/plain", b"range not satisfiable");
            }
            (s, total - 1, true)
        }
        Some(RangeSpec::Suffix(n)) => {
            if total == 0 || n == 0 {
                return respond(stream, 416, "text/plain", b"range not satisfiable");
            }
            (total.saturating_sub(n), total - 1, true)
        }
        None => (0, total.saturating_sub(1), false),
    };
    let len = if total == 0 { 0 } else { end - start + 1 };
    let head = if partial {
        format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            ctype, len, start, end, total
        )
    } else {
        format!(
            "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            ctype, len
        )
    };
    stream.write_all(head.as_bytes())?;
    if head_only {
        let _ = stream.flush();
        return Ok(());
    }
    f.seek(SeekFrom::Start(start))?;
    let mut remaining = len;
    let mut buf = vec![0u8; 64 * 1024];
    while remaining > 0 {
        let want = remaining.min(buf.len() as u64) as usize;
        let n = f.read(&mut buf[..want])?;
        if n == 0 {
            break;
        }
        stream.write_all(&buf[..n])?;
        remaining -= n as u64;
    }
    let _ = stream.flush();
    let _ = stream.shutdown(std::net::Shutdown::Write);
    Ok(())
}

fn respond(stream: &mut TcpStream, code: u16, ctype: &str, body: &[u8]) -> std::io::Result<()> {
    let reason = match code {
        200 => "OK",
        206 => "Partial Content",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        416 => "Range Not Satisfiable",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        _ => "ERR",
    };
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        code,
        reason,
        ctype,
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body)?;
    stream.flush()?;
    let _ = stream.shutdown(std::net::Shutdown::Write);
    Ok(())
}

fn percent_valid(s: &str) -> bool {
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            if i + 2 >= b.len() || !b[i + 1].is_ascii_hexdigit() || !b[i + 2].is_ascii_hexdigit() {
                return false;
            }
            i += 3;
        } else {
            i += 1;
        }
    }
    true
}

/// 重复参数取首个；百分号解码安全（非法序列已在上游拒绝，这里仍容错）
fn parse_query(q: &str) -> std::collections::HashMap<String, String> {
    let mut out = std::collections::HashMap::new();
    for pair in q.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let key = percent_decode(k);
        if out.contains_key(&key) {
            continue;
        }
        out.insert(key, percent_decode(v));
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
    fn range_parse_and_video_serve() {
        assert_eq!(parse_range("bytes=0-99"), Some((0, Some(99))));
        assert_eq!(parse_range("bytes=100-"), Some((100, None)));
        assert_eq!(parse_range("bytes=-5"), None);
        assert_eq!(parse_range("items=0-1"), None);
        let dir = std::env::temp_dir().join(format!("pot-srv-vid-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("clip.mp4");
        let data: Vec<u8> = (0..1000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&f, &data).unwrap();
        allow_path(&f.to_string_lossy());
        let srv = start().unwrap();
        let url = format!("{}/video?token={}&p={}", srv.base, srv.token, percent_encode(&f.to_string_lossy()));
        let (head, body) = http_get_raw(&url, Some("bytes=100-199"));
        assert!(head.contains("206 Partial Content"), "{}", head);
        assert!(head.contains("Content-Range: bytes 100-199/1000"), "{}", head);
        assert!(head.contains("Accept-Ranges: bytes"));
        assert_eq!(body.len(), 100);
        assert_eq!(body[0], 100u8);
        let (head2, body2) = http_get_raw(&url, None);
        assert!(head2.contains("200 OK"), "{}", head2);
        assert_eq!(body2.len(), 1000);
        // 非视频扩展在 /video 被拒绝
        let png = dir.join("x.png");
        std::fs::write(&png, b"x").unwrap();
        allow_path(&png.to_string_lossy());
        let bad = http_get(&format!("{}/video?token={}&p={}", srv.base, srv.token, percent_encode(&png.to_string_lossy())));
        assert!(bad.contains("403"));
        srv.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn http_get_raw(url: &str, range: Option<&str>) -> (String, Vec<u8>) {
        let rest = url.strip_prefix("http://").unwrap_or(url);
        let (host_port, path) = rest.split_once('/').unwrap();
        let mut stream = std::net::TcpStream::connect(host_port).unwrap();
        use std::io::{Write as W};
        let mut req = format!("GET /{} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n", path, host_port);
        if let Some(r) = range {
            req.push_str(&format!("Range: {}\r\n", r));
        }
        req.push_str("\r\n");
        stream.write_all(req.as_bytes()).unwrap();
        let mut all = Vec::new();
        stream.read_to_end(&mut all).unwrap();
        let pos = all.windows(4).position(|w| w == b"\r\n\r\n").unwrap_or(all.len());
        let head = String::from_utf8_lossy(&all[..pos]).to_string();
        let body = all[(pos + 4).min(all.len())..].to_vec();
        (head, body)
    }

    #[test]
    fn query_and_decode() {
        let q = parse_query("p=C%3A%5Cpics%5Ca%20b.png&v=123&token=xyz");
        assert_eq!(q.get("p").unwrap(), "C:\\pics\\a b.png");
        assert_eq!(q.get("token").unwrap(), "xyz");
        assert_eq!(percent_decode("a%2Bb+c"), "a+b c");
        assert_eq!(percent_decode("%E4%B8%AD.png"), "中.png");
        // 重复参数取首个
        let dup = parse_query("a=1&a=2&b=x");
        assert_eq!(dup.get("a").map(|s| s.as_str()), Some("1"));
        assert_eq!(dup.get("b").map(|s| s.as_str()), Some("x"));
        // percent 校验
        assert!(percent_valid("p=C%3A%5Ca.png&token=ok"));
        assert!(!percent_valid("p=C%3A%ZZ"));
        assert!(!percent_valid("p=%2"));
        assert!(!percent_valid("p=%"));
    }

    #[test]
    fn serves_local_file_with_cors() {
        let dir = std::env::temp_dir().join(format!("pot-srv-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("t.png");
        let payload: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&f, &payload).unwrap();
        allow_path(&f.to_string_lossy());
        let srv = start().unwrap();
        let url = format!("{}/img?token={}&p={}", srv.base, srv.token, percent_encode(&f.to_string_lossy()));
        let text = http_get(&url);
        assert!(text.contains("200 OK"), "{}", text);
        assert!(text.contains("Access-Control-Allow-Origin: *"));
        // 完整内容正确（64KB 流式写出）
        let (head, body) = http_get_raw(&url, None);
        assert!(head.contains("Content-Length: 200000"), "{}", head);
        assert_eq!(body.len(), 200000);
        assert_eq!(body[0], 0u8);
        assert_eq!(body[123456], (123456u32 % 251) as u8);
        // HEAD /img 不返回 body
        let rest = url.strip_prefix("http://").unwrap();
        let (hp, path) = rest.split_once('/').unwrap();
        let mut st = std::net::TcpStream::connect(hp).unwrap();
        use std::io::Write as W;
        st.write_all(format!("HEAD /{} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\n\r\n", path, hp).as_bytes()).unwrap();
        let mut all = Vec::new();
        st.read_to_end(&mut all).unwrap();
        let txt = String::from_utf8_lossy(&all);
        assert!(txt.contains("200 OK") && txt.contains("Content-Length: 200000"), "{}", txt);
        assert!(txt.ends_with("\r\n\r\n"), "HEAD should have no body: {:?}", &txt[txt.len().saturating_sub(20)..]);
        // 错误 token 被拒绝
        let bad = http_get(&format!("{}/img?token=wrong&p={}", srv.base, percent_encode(&f.to_string_lossy())));
        assert!(bad.contains("403"), "{}", bad);
        // 非图片扩展被拒绝
        let txt = dir.join("a.txt");
        std::fs::write(&txt, b"x").unwrap();
        let r = http_get(&format!("{}/img?token={}&p={}", srv.base, srv.token, percent_encode(&txt.to_string_lossy())));
        assert!(r.contains("403"));
        // 未登记路径 403（已登记类型）
        let unreg = dir.join("unregistered.png");
        std::fs::write(&unreg, b"x").unwrap();
        let r2 = http_get(&format!("{}/img?token={}&p={}", srv.base, srv.token, percent_encode(&unreg.to_string_lossy())));
        assert!(r2.contains("403") && r2.contains("forbidden path"), "{}", r2);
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
        use std::io::Write as W;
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

    fn raw_send(host_port: &str, req: &[u8]) -> String {
        use std::io::Write as W;
        let mut st = std::net::TcpStream::connect(host_port).unwrap();
        let _ = st.set_read_timeout(Some(std::time::Duration::from_secs(5)));
        let _ = st.write_all(req);
        let _ = st.flush();
        let mut all = Vec::new();
        let _ = st.read_to_end(&mut all);
        String::from_utf8_lossy(&all).to_string()
    }

    #[test]
    fn random_token_is_long_hex_and_unique() {
        let a = random_token();
        let b = random_token();
        assert!(a.len() >= 32, "token len {} should be >= 128bit hex", a.len());
        assert!(a.chars().all(|c| c.is_ascii_hexdigit()), "hex only: {}", a);
        assert_ne!(a, b, "tokens must differ");
    }

    #[test]
    fn request_limits_and_bad_requests() {
        let srv = start().unwrap();
        let hp = srv.base.strip_prefix("http://").unwrap().to_string();
        /* 请求行 > 8KB → 431 */
        let long_line = format!("GET /{} HTTP/1.1\r\nHost: x\r\n\r\n", "a".repeat(9000));
        let r = raw_send(&hp, long_line.as_bytes());
        assert!(r.contains("431"), "long request line: {}", &r[..r.len().min(80)]);
        /* 单行头 > 8KB → 431 */
        let long_hdr = format!("GET /img?token={}&p=x HTTP/1.1\r\nX-Big: {}\r\n\r\n", srv.token, "b".repeat(9000));
        let r = raw_send(&hp, long_hdr.as_bytes());
        assert!(r.contains("431"), "long header line: {}", &r[..r.len().min(80)]);
        /* 累计头 > 32KB → 431 */
        let mut req = format!("GET /img?token={}&p=x HTTP/1.1\r\n", srv.token);
        for i in 0..8 {
            req.push_str(&format!("X-H{}: {}\r\n", i, "c".repeat(4096)));
        }
        req.push_str("\r\n");
        let r = raw_send(&hp, req.as_bytes());
        assert!(r.contains("431"), "cumulative headers: {}", &r[..r.len().min(80)]);
        /* 非法百分号编码 → 400 */
        let r = raw_send(&hp, format!("GET /img?token={}&p=%ZZ HTTP/1.1\r\nHost: x\r\n\r\n", srv.token).as_bytes());
        assert!(r.contains("400"), "bad percent: {}", &r[..r.len().min(100)]);
        /* 非 HTTP/1.x → 400；空 target 由解析拒绝；POST → 405 */
        let r = raw_send(&hp, format!("GET /img?token={}&p=x HTTP/2.0\r\nHost: x\r\n\r\n", srv.token).as_bytes());
        assert!(r.contains("400"), "http/2: {}", &r[..r.len().min(100)]);
        let r = raw_send(&hp, b"GET  HTTP/1.1\r\nHost: x\r\n\r\n");
        assert!(r.contains("400"), "empty target: {}", &r[..r.len().min(100)]);
        let r = raw_send(&hp, format!("POST /img?token={}&p=x HTTP/1.1\r\nHost: x\r\n\r\n", srv.token).as_bytes());
        assert!(r.contains("405"), "post: {}", &r[..r.len().min(100)]);
        /* 未知路径 → 404 */
        let r = raw_send(&hp, format!("GET /foo?token={} HTTP/1.1\r\nHost: x\r\n\r\n", srv.token).as_bytes());
        assert!(r.contains("404"), "unknown endpoint: {}", &r[..r.len().min(100)]);
        srv.shutdown();
    }

    #[test]
    fn range_boundaries_and_suffix() {
        let dir = std::env::temp_dir().join(format!("pot-srv-range-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("clip.mp4");
        let data: Vec<u8> = (0..1000u32).map(|i| (i % 251) as u8).collect();
        std::fs::write(&f, &data).unwrap();
        allow_path(&f.to_string_lossy());
        let srv = start().unwrap();
        let url = format!("{}/video?token={}&p={}", srv.base, srv.token, percent_encode(&f.to_string_lossy()));
        /* start > end → 416 */
        let (h, _) = http_get_raw(&url, Some("bytes=200-100"));
        assert!(h.contains("416"), "{}", h);
        /* start == total / 超出 → 416 */
        let (h, _) = http_get_raw(&url, Some("bytes=1000-"));
        assert!(h.contains("416"), "{}", h);
        let (h, _) = http_get_raw(&url, Some("bytes=5000-6000"));
        assert!(h.contains("416"), "{}", h);
        /* end 超出自动夹到 total-1 → 206 */
        let (h, b) = http_get_raw(&url, Some("bytes=990-5000"));
        assert!(h.contains("206 Partial Content"), "{}", h);
        assert!(h.contains("Content-Range: bytes 990-999/1000"), "{}", h);
        assert_eq!(b.len(), 10);
        assert_eq!(b[0], data[990]);
        /* 后缀式 bytes=-100 → 最后 100 字节 */
        let (h, b) = http_get_raw(&url, Some("bytes=-100"));
        assert!(h.contains("206 Partial Content"), "{}", h);
        assert!(h.contains("Content-Range: bytes 900-999/1000"), "{}", h);
        assert_eq!(b.len(), 100);
        assert_eq!(b[0], data[900]);
        /* 后缀超过总长 → 整个文件 */
        let (h, b) = http_get_raw(&url, Some("bytes=-5000"));
        assert!(h.contains("206 Partial Content") && b.len() == 1000, "{}", h);
        /* bytes=-0 → 416 */
        let (h, _) = http_get_raw(&url, Some("bytes=-0"));
        assert!(h.contains("416"), "{}", h);
        srv.shutdown();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_connection_limit_returns_503() {
        use std::io::Write as W;
        let srv = start().unwrap();
        let hp = srv.base.strip_prefix("http://").unwrap().to_string();
        let mut held: Vec<std::net::TcpStream> = Vec::new();
        for _ in 0..MAX_CONNECTIONS {
            let mut st = std::net::TcpStream::connect(&hp).unwrap();
            let _ = st.write_all(b"GET /img?token=");
            let _ = st.flush();
            held.push(st);
        }
        std::thread::sleep(std::time::Duration::from_millis(300));
        let r = raw_send(&hp, format!("GET /img?token={}&p=x HTTP/1.1\r\nHost: x\r\n\r\n", srv.token).as_bytes());
        assert!(r.contains("503"), "expected 503 over limit, got: {}", &r[..r.len().min(120)]);
        drop(held);
        /* 等待接受线程回收完已关闭连接（并行测试负载下 150ms 可能不够），轮询到不再 503 */
        let mut r2 = String::new();
        for _ in 0..40 {
            r2 = raw_send(&hp, format!("GET /img?token={}&p=x HTTP/1.1\r\nHost: x\r\n\r\n", srv.token).as_bytes());
            if !r2.contains("503") {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        assert!(!r2.contains("503"), "limit released after connections closed: {}", &r2[..r2.len().min(100)]);
        srv.shutdown();
    }

    #[test]
    fn path_allowlist_lru_eviction() {
        let mut al = PathAllowlist::new(2);
        al.allow("C:\\a.png");
        al.allow("c:/B.png");
        assert!(al.is_allowed("C:\\A.PNG"));
        al.allow("C:\\c.png");
        assert!(al.is_allowed("C:\\a.png"));
        assert!(al.is_allowed("C:\\c.png"));
        assert!(!al.is_allowed("C:\\b.png"), "least recently used evicted");
        assert_eq!(al.len(), 2);
        al.allow("");
        assert_eq!(al.len(), 2);
    }

    #[test]
    fn allowlist_lru_scale_and_batch() {
        let mut al = PathAllowlist::new(100);
        for i in 0..1000 {
            al.allow(&format!("C:\\big\\f{}.png", i));
        }
        assert_eq!(al.len(), 100);
        assert_eq!(al.evictions(), 900);
        assert!(!al.is_allowed("C:\\big\\f0.png"));
        assert!(!al.is_allowed("C:\\big\\f899.png"));
        assert!(al.is_allowed("C:\\big\\f900.png"));
        assert!(al.is_allowed("C:\\big\\f999.png"));
        /* 访问 f900 续命，再插入新条目应淘汰 f901（最旧未访问） */
        assert!(al.is_allowed("C:\\big\\f900.png"));
        al.allow("C:\\big\\f1000.png");
        assert_eq!(al.len(), 100);
        assert!(al.is_allowed("C:\\big\\f900.png"), "recently accessed kept");
        assert!(!al.is_allowed("C:\\big\\f901.png"), "oldest untouched evicted");
        assert!(al.is_allowed("C:\\big\\f1000.png"));
        assert_eq!(al.evictions(), 901);
        /* allow_batch 与逐条 allow 等价 */
        let mut b1 = PathAllowlist::new(50);
        let keys: Vec<String> = (0..120).map(|i| format!("C:\\b\\x{}.png", i)).collect();
        b1.allow_batch(keys.iter().map(|s| s.as_str()));
        let mut b2 = PathAllowlist::new(50);
        for k in &keys {
            b2.allow(k);
        }
        assert_eq!(b1.len(), b2.len());
        assert_eq!(b1.evictions(), b2.evictions());
        for i in 0..120 {
            let k = format!("C:\\b\\x{}.png", i);
            assert_eq!(b1.is_allowed(&k), b2.is_allowed(&k), "{}", k);
        }
    }

}
