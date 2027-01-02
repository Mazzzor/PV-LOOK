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
            let _ = std::fs::write(out_dir.join("ffmpeg.size"), size.to_string());
            embedded = true;
        }
    }
    if !embedded {
        let _ = std::fs::File::create(&zst_path);
        let _ = std::fs::write(out_dir.join("ffmpeg.size"), "0");
        println!("cargo:warning=未找到 vendor/ffmpeg/ffmpeg.exe（可运行 node scripts/fetch-ffmpeg.js 获取），本次构建无 ffmpeg 资源");
    }
    println!("cargo:rustc-env=POT_FFMPEG_EMBEDDED={}", if embedded { "1" } else { "0" });
    println!("cargo:rustc-env=POT_FFMPEG_SIZE={}", size);
    println!("cargo:rustc-env=POT_FFMPEG_HASH={}", hash);

    /* mpv 原生播放内核资源：mpv.exe + d3dcompiler_43.dll + mpv/fonts.conf（zstd 压缩到 OUT_DIR，首次懒解压） */
    let mpv_dir = manifest.join("..").join("vendor").join("mpv");
    let mpv_exe = std::env::var("POT_MPV_PATH").ok().filter(|s| !s.is_empty()).map(PathBuf::from).unwrap_or_else(|| mpv_dir.join("mpv.exe"));
    let mpv_base = mpv_exe.parent().map(|p| p.to_path_buf()).unwrap_or_else(|| mpv_dir.clone());
    let mpv_dll = mpv_base.join("d3dcompiler_43.dll");
    let mpv_fonts = mpv_base.join("mpv").join("fonts.conf");
    println!("cargo:rerun-if-env-changed=POT_MPV_PATH");
    println!("cargo:rerun-if-changed={}", mpv_exe.display());
    println!("cargo:rerun-if-changed={}", mpv_dll.display());
    println!("cargo:rerun-if-changed={}", mpv_fonts.display());
    let compress_file = |src: &PathBuf, dst: &PathBuf, level: i32| -> (bool, u64, String) {
        match std::fs::metadata(src) {
            Ok(md) if md.is_file() && md.len() > 0 => {
                let data = match std::fs::read(src) { Ok(d) => d, Err(_) => return (false, 0, "00000000".into()) };
                let h = fnv1a(&data);
                let hash = format!("{:08x}", (h & 0xffff_ffff) as u32);
                let file = match std::fs::File::create(dst) { Ok(f) => f, Err(_) => return (false, 0, hash) };
                let mut enc = match zstd::stream::write::Encoder::new(std::io::BufWriter::new(file), level) { Ok(e) => e, Err(_) => return (false, 0, hash) };
                if enc.write_all(&data).is_err() { return (false, 0, hash); }
                if enc.finish().and_then(|mut w| w.flush()).is_err() { return (false, 0, hash); }
                (true, data.len() as u64, hash)
            }
            _ => {
                let _ = std::fs::File::create(dst);
                (false, 0, "00000000".into())
            }
        }
    };
    let (mpv_ok, mpv_size, mpv_hash) = compress_file(&mpv_exe, &out_dir.join("mpv.zst"), 3);
    let (dll_ok, dll_size, dll_hash) = compress_file(&mpv_dll, &out_dir.join("mpv_dll.zst"), 3);
    let (fonts_ok, fonts_size, fonts_hash) = compress_file(&mpv_fonts, &out_dir.join("mpv_fonts.zst"), 3);
    /* 发版资源脚本（scripts/build-runtime.js）读取 OUT_DIR 的 hash/size 文件生成 manifest.json 与资产文件名 */
    let _ = std::fs::write(out_dir.join("mpv.hash"), &mpv_hash);
    let _ = std::fs::write(out_dir.join("mpv.size"), mpv_size.to_string());
    let _ = std::fs::write(out_dir.join("mpv_dll.hash"), &dll_hash);
    let _ = std::fs::write(out_dir.join("mpv_dll.size"), dll_size.to_string());
    let _ = std::fs::write(out_dir.join("mpv_fonts.hash"), &fonts_hash);
    let _ = std::fs::write(out_dir.join("mpv_fonts.size"), fonts_size.to_string());
    let _ = (dll_ok, fonts_ok);
    if !mpv_ok {
        println!("cargo:warning=未找到 vendor/mpv/mpv.exe（可设置 POT_MPV_PATH），本次构建无 mpv 资源");
    }
    println!("cargo:rustc-env=POT_MPV_EMBEDDED={}", if mpv_ok { "1" } else { "0" });
    println!("cargo:rustc-env=POT_MPV_SIZE={}", mpv_size);
    println!("cargo:rustc-env=POT_MPV_HASH={}", mpv_hash);
}
