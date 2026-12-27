//! 隐藏/离屏窗口截图：PrintWindow → BMP → 系统 .NET 转 PNG（仅在冒烟模式使用，绝不 show 窗口）

#[cfg(windows)]
mod win {
    use std::ffi::c_void;

    #[repr(C)]
    pub struct Rect {
        pub left: i32,
        pub top: i32,
        pub right: i32,
        pub bottom: i32,
    }

    #[repr(C)]
    pub struct BitmapInfoHeader {
        pub bi_size: u32,
        pub bi_width: i32,
        pub bi_height: i32,
        pub bi_planes: u16,
        pub bi_bit_count: u16,
        pub bi_compression: u32,
        pub bi_size_image: u32,
        pub bi_x_pels: i32,
        pub bi_y_pels: i32,
        pub bi_clr_used: u32,
        pub bi_clr_important: u32,
    }

    #[link(name = "user32")]
    extern "system" {
        pub fn GetWindowRect(hwnd: *mut c_void, rect: *mut Rect) -> i32;
        pub fn GetDC(hwnd: *mut c_void) -> *mut c_void;
        pub fn ReleaseDC(hwnd: *mut c_void, hdc: *mut c_void) -> i32;
        pub fn PrintWindow(hwnd: *mut c_void, hdc: *mut c_void, flags: u32) -> i32;
    }

    #[link(name = "gdi32")]
    extern "system" {
        pub fn CreateCompatibleDC(hdc: *mut c_void) -> *mut c_void;
        pub fn CreateCompatibleBitmap(hdc: *mut c_void, w: i32, h: i32) -> *mut c_void;
        pub fn SelectObject(hdc: *mut c_void, obj: *mut c_void) -> *mut c_void;
        pub fn DeleteObject(obj: *mut c_void) -> i32;
        pub fn DeleteDC(hdc: *mut c_void) -> i32;
        pub fn GetDIBits(
            hdc: *mut c_void,
            hbmp: *mut c_void,
            start: u32,
            lines: u32,
            bits: *mut c_void,
            info: *mut BitmapInfoHeader,
            usage: u32,
        ) -> i32;
    }
}

/// 抓取窗口内容并保存为 PNG；任何一步失败返回 Err（调用方跳过截图即可）
pub fn capture_window_png(hwnd: isize, out_path: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::ffi::c_void;
        use win::*;
        let h = hwnd as *mut c_void;
        let mut rc = Rect { left: 0, top: 0, right: 0, bottom: 0 };
        if unsafe { GetWindowRect(h, &mut rc) } == 0 {
            return Err("GetWindowRect 失败".into());
        }
        let w = rc.right - rc.left;
        let hgt = rc.bottom - rc.top;
        if w <= 0 || hgt <= 0 || w > 16384 || hgt > 16384 {
            return Err(format!("窗口尺寸无效 {}x{}", w, hgt));
        }
        let hdc_screen = unsafe { GetDC(std::ptr::null_mut()) };
        if hdc_screen.is_null() {
            return Err("GetDC 失败".into());
        }
        let hdc = unsafe { CreateCompatibleDC(hdc_screen) };
        let hbmp = unsafe { CreateCompatibleBitmap(hdc_screen, w, hgt) };
        if hdc.is_null() || hbmp.is_null() {
            unsafe { ReleaseDC(std::ptr::null_mut(), hdc_screen) };
            return Err("创建位图失败".into());
        }
        let old = unsafe { SelectObject(hdc, hbmp) };
        let ok = unsafe { PrintWindow(h, hdc, 2) }; // PW_RENDERFULLCONTENT
        let ok = if ok == 0 { unsafe { PrintWindow(h, hdc, 0) } } else { ok };
        if ok == 0 {
            unsafe {
                SelectObject(hdc, old);
                DeleteObject(hbmp);
                DeleteDC(hdc);
                ReleaseDC(std::ptr::null_mut(), hdc_screen);
            }
            return Err("PrintWindow 失败（窗口可能未渲染）".into());
        }
        let mut info = BitmapInfoHeader {
            bi_size: 40,
            bi_width: w,
            bi_height: -hgt, // 自顶向下
            bi_planes: 1,
            bi_bit_count: 32,
            bi_compression: 0,
            bi_size_image: 0,
            bi_x_pels: 0,
            bi_y_pels: 0,
            bi_clr_used: 0,
            bi_clr_important: 0,
        };
        let stride = (w as usize) * 4;
        let mut pixels = vec![0u8; stride * hgt as usize];
        let got = unsafe {
            GetDIBits(
                hdc_screen,
                hbmp,
                0,
                hgt as u32,
                pixels.as_mut_ptr() as *mut c_void,
                &mut info,
                0,
            )
        };
        unsafe {
            SelectObject(hdc, old);
            DeleteObject(hbmp);
            DeleteDC(hdc);
            ReleaseDC(std::ptr::null_mut(), hdc_screen);
        }
        if got == 0 {
            return Err("GetDIBits 失败".into());
        }
        // 写 24bpp BMP（自底向上）
        let row_bytes = (w as usize * 3 + 3) / 4 * 4;
        let file_size = 14 + 40 + row_bytes * hgt as usize;
        let mut bmp = Vec::with_capacity(file_size);
        bmp.extend_from_slice(b"BM");
        bmp.extend_from_slice(&(file_size as u32).to_le_bytes());
        bmp.extend_from_slice(&[0u8; 4]);
        bmp.extend_from_slice(&54u32.to_le_bytes());
        bmp.extend_from_slice(&40u32.to_le_bytes());
        bmp.extend_from_slice(&w.to_le_bytes());
        bmp.extend_from_slice(&hgt.to_le_bytes());
        bmp.extend_from_slice(&1u16.to_le_bytes());
        bmp.extend_from_slice(&24u16.to_le_bytes());
        bmp.extend_from_slice(&0u32.to_le_bytes());
        bmp.extend_from_slice(&((row_bytes * hgt as usize) as u32).to_le_bytes());
        bmp.extend_from_slice(&[0u8; 16]);
        for y in (0..hgt as usize).rev() {
            for x in 0..w as usize {
                let src = y * stride + x * 4;
                bmp.push(pixels[src + 2]);
                bmp.push(pixels[src + 1]);
                bmp.push(pixels[src]);
            }
            let pad = row_bytes - w as usize * 3;
            for _ in 0..pad {
                bmp.push(0);
            }
        }
        let bmp_path = format!("{}.tmp.bmp", out_path);
        std::fs::write(&bmp_path, &bmp).map_err(|e| e.to_string())?;
        // 用系统 .NET 转 PNG（无第三方依赖）
        let script = format!(
            "Add-Type -AssemblyName System.Drawing; $i=[System.Drawing.Image]::FromFile({}); $b=New-Object System.Drawing.Bitmap($i); $b.Save({}, [System.Drawing.Imaging.ImageFormat]::Png); $b.Dispose(); $i.Dispose()",
            ps_quote(&bmp_path),
            ps_quote(out_path)
        );
        let out = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .creation_flags_win()
            .output();
        let _ = std::fs::remove_file(&bmp_path);
        match out {
            Ok(o) if o.status.success() && std::path::Path::new(out_path).exists() => Ok(()),
            Ok(o) => Err(String::from_utf8_lossy(&o.stderr).trim().to_string()),
            Err(e) => Err(e.to_string()),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (hwnd, out_path);
        Err("仅 Windows 支持隐藏窗口截图".into())
    }
}

#[cfg(windows)]
trait CreationFlags {
    fn creation_flags_win(&mut self) -> &mut Self;
}

#[cfg(windows)]
impl CreationFlags for std::process::Command {
    fn creation_flags_win(&mut self) -> &mut Self {
        use std::os::windows::process::CommandExt;
        self.creation_flags(0x0800_0000)
    }
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}
