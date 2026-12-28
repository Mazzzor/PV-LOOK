use std::io::Write;
use std::path::PathBuf;

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for b in bytes {
        h ^= *b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}

/// 构建脚本：把 vendor/ffmpeg/ffmpeg.exe（或 POT_FFMPEG_PATH）用 zstd 压缩写入 OUT_DIR/ffmpeg.zst，
/// 运行期再按需解压到本机缓存目录（懒加载，不拖慢启动与图片功能）。
fn main() {
    tauri_build::build();
    let manifest = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let ff = std::env::var("POT_FFMPEG_PATH")
        .ok()
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| manifest.join("..").join("vendor").join("ffmpeg").join("ffmpeg.exe"));
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let zst_path = out_dir.join("ffmpeg.zst");
    let marker = out_dir.join("ffmpeg.meta");
    println!("cargo:rerun-if-env-changed=POT_FFMPEG_PATH");
    println!("cargo:rerun-if-changed={}", ff.display());

    let mut embedded = false;
    let mut size: u64 = 0;
    let mut hash = String::from("00000000");
    if let Ok(md) = std::fs::metadata(&ff) {
        if md.is_file() && md.len() > 1_000_000 {
            let mtime = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
            let src_meta = format!("{}:{}", md.len(), mtime);
            let fresh = std::fs::read_to_string(&marker).map(|m| m == src_meta).unwrap_or(false) && zst_path.exists();
            if !fresh {
                let data = std::fs::read(&ff).expect("读取 ffmpeg.exe 失败");
                let h = fnv1a(&data);
                hash = format!("{:08x}", (h & 0xffff_ffff) as u32);
                size = data.len() as u64;
                let file = std::fs::File::create(&zst_path).expect("创建 ffmpeg.zst 失败");
                let mut enc = zstd::stream::write::Encoder::new(std::io::BufWriter::new(file), 15).expect("zstd encoder");
                enc.write_all(&data).expect("写入 ffmpeg.zst 失败");
                enc.finish().and_then(|mut w| w.flush()).expect("完成 ffmpeg.zst 失败");
                std::fs::write(&marker, &src_meta).expect("写入 ffmpeg.meta 失败");
            } else {
                // 复用已有压缩产物：重新读取大小与哈希（从 meta 旁的 hash 文件恢复）
                size = md.len();
                hash = std::fs::read_to_string(out_dir.join("ffmpeg.hash")).unwrap_or_else(|_| "00000000".into()).trim().to_string();
            }
            if !out_dir.join("ffmpeg.hash").exists() || !fresh {
                let _ = std::fs::write(out_dir.join("ffmpeg.hash"), &hash);
            }
            embedded = true;
        }
    }
    if !embedded {
        let _ = std::fs::File::create(&zst_path);
        println!("cargo:warning=未找到 vendor/ffmpeg/ffmpeg.exe（可运行 node scripts/fetch-ffmpeg.js 获取），本次构建不内置视频解码器");
    }
    println!("cargo:rustc-env=POT_FFMPEG_EMBEDDED={}", if embedded { "1" } else { "0" });
    println!("cargo:rustc-env=POT_FFMPEG_SIZE={}", size);
    println!("cargo:rustc-env=POT_FFMPEG_HASH={}", hash);
}
