//! 文件/文件夹选择：使用系统自带 PowerShell + WinForms（零第三方依赖，避免额外 crate 体积）

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(windows)]
fn powershell(script: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-STA", "-Command", script])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

pub fn pick_folder(default_path: Option<&str>) -> Option<String> {
    /* 自动化/测试模式：不弹 PowerShell WinForms 对话框 */
    if crate::automation_mode() {
        let _ = default_path;
        return None;
    }
    #[cfg(windows)]
    {
        let init = match default_path {
            Some(p) if !p.is_empty() => format!("$d.SelectedPath={};", ps_quote(p)),
            _ => String::new(),
        };
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='打开文件夹'; {}; if($d.ShowDialog()-eq [System.Windows.Forms.DialogResult]::OK){{[Console]::Out.Write($d.SelectedPath)}}",
            init
        );
        powershell(&script)
    }
    #[cfg(not(windows))]
    {
        let _ = default_path;
        None
    }
}

pub fn pick_file(default_path: Option<&str>) -> Option<String> {
    /* 自动化/测试模式：不弹 PowerShell WinForms 对话框 */
    if crate::automation_mode() {
        let _ = default_path;
        return None;
    }
    #[cfg(windows)]
    {
        let init = match default_path {
            Some(p) if !p.is_empty() => {
                let dir = std::path::Path::new(p).parent().map(|x| x.to_string_lossy().to_string()).unwrap_or_default();
                if dir.is_empty() { String::new() } else { format!("$o.InitialDirectory={};", ps_quote(&dir)) }
            }
            _ => String::new(),
        };
        let script = format!(
            "Add-Type -AssemblyName System.Windows.Forms; $o=New-Object System.Windows.Forms.OpenFileDialog; $o.Title='打开图片或视频'; $o.Filter='图片与视频|*.jpg;*.jpeg;*.png;*.gif;*.bmp;*.webp;*.svg;*.avif;*.ico;*.mp4;*.m4v;*.webm;*.mov;*.mkv;*.avi;*.flv;*.wmv;*.ts;*.m2ts;*.mpg;*.mpeg;*.ogv;*.3gp;*.rmvb|图片文件|*.jpg;*.jpeg;*.png;*.gif;*.bmp;*.webp;*.svg;*.avif;*.ico|视频文件|*.mp4;*.m4v;*.webm;*.mov;*.mkv;*.avi;*.flv;*.wmv;*.ts;*.m2ts;*.mpg;*.mpeg;*.ogv;*.3gp;*.rmvb|所有文件|*.*'; $o.CheckFileExists=$true; $o.Multiselect=$false; {}; if($o.ShowDialog()-eq [System.Windows.Forms.DialogResult]::OK){{[Console]::Out.Write($o.FileName)}}",
            init
        );
        powershell(&script)
    }
    #[cfg(not(windows))]
    {
        let _ = default_path;
        None
    }
}
