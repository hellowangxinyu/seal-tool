//! Word -> PDF 转换：优先本机 Microsoft Word（PowerShell COM 自动化），
//! 失败降级 LibreOffice headless。与旧版 Python 工具策略一致。

use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};
use wait_timeout::ChildExt;

fn run_with_timeout(mut cmd: Command, secs: u64) -> Result<(bool, String, String), String> {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("启动进程失败: {e}"))?;

    let status = match child
        .wait_timeout(Duration::from_secs(secs))
        .map_err(|e| format!("等待进程失败: {e}"))?
    {
        Some(s) => s,
        None => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!("转换超时（{secs}秒）"));
        }
    };

    let mut stdout = String::new();
    if let Some(mut o) = child.stdout.take() {
        let _ = o.read_to_string(&mut stdout);
    }
    let mut stderr = String::new();
    if let Some(mut e) = child.stderr.take() {
        let _ = e.read_to_string(&mut stderr);
    }
    Ok((status.success(), stdout, stderr))
}

fn ps_quote(s: &str) -> String {
    s.replace('\'', "''")
}

/// Microsoft Word COM：PowerShell 起隐藏 Word 进程另存为 PDF（FileFormat=17）
fn word_com(input: &Path, pdf_out: &Path) -> Result<(), String> {
    let script = format!(
        "$ErrorActionPreference='Stop'; \
         $w = New-Object -ComObject Word.Application; \
         $w.Visible = $false; $w.DisplayAlerts = 0; \
         try {{ \
           $d = $w.Documents.Open('{}'); \
           $d.SaveAs('{}', 17); \
           $d.Close($false) \
         }} finally {{ $w.Quit() }}",
        ps_quote(&input.to_string_lossy()),
        ps_quote(&pdf_out.to_string_lossy()),
    );

    let mut cmd = Command::new("powershell");
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        &script,
    ]);
    let started = Instant::now();
    let (ok, _, stderr) = run_with_timeout(cmd, 120).map_err(|e| format!("Word: {e}"))?;
    if ok && pdf_out.exists() {
        return Ok(());
    }
    let _ = started;
    Err(format!(
        "Word COM 转换失败: {}",
        if stderr.trim().is_empty() {
            "未知错误".into()
        } else {
            stderr.trim().to_string()
        }
    ))
}

/// LibreOffice headless 兜底
fn libreoffice(input: &Path, out_dir: &Path) -> Result<PathBuf, String> {
    let mut soffice: Option<PathBuf> = None;
    for name in ["soffice", "libreoffice"] {
        if let Ok(path) = which(name) {
            soffice = Some(path);
            break;
        }
    }
    if soffice.is_none() {
        for p in [
            r"C:\Program Files\LibreOffice\program\soffice.exe",
            r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        ] {
            let path = PathBuf::from(p);
            if path.exists() {
                soffice = Some(path);
                break;
            }
        }
    }
    let soffice = soffice.ok_or("LibreOffice not found")?;

    let mut cmd = Command::new(&soffice);
    cmd.args([
        "--headless",
        "--convert-to",
        "pdf",
        "--outdir",
        out_dir.to_string_lossy().as_ref(),
        input.to_string_lossy().as_ref(),
    ]);
    let (ok, stdout, stderr) = run_with_timeout(cmd, 120).map_err(|e| format!("LibreOffice: {e}"))?;
    if !ok {
        let detail = if stderr.trim().is_empty() { stdout.trim() } else { stderr.trim() };
        return Err(format!("LibreOffice 转换失败: {detail}"));
    }

    let stem = input.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
    let pdf = out_dir.join(format!("{stem}.pdf"));
    if !pdf.exists() {
        return Err("转换后未找到 PDF 文件".into());
    }
    Ok(pdf)
}

fn which(name: &str) -> Result<PathBuf, String> {
    let path_var = std::env::var("PATH").unwrap_or_default();
    for dir in path_var.split(';').filter(|s| !s.is_empty()) {
        let candidate = PathBuf::from(dir).join(format!("{name}.exe"));
        if candidate.exists() {
            return Ok(candidate);
        }
    }
    Err("not found".into())
}

pub fn convert(input: &Path) -> Result<String, String> {
    if !input.exists() {
        return Err(format!("文件不存在: {}", input.display()));
    }

    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let out_dir = std::env::temp_dir()
        .join("seal_tool")
        .join(format!("{}_{}", std::process::id(), stamp));
    fs_dir_create_all(&out_dir)?;

    let stem = input.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
    let pdf_out = out_dir.join(format!("{stem}.pdf"));

    if word_com(input, &pdf_out).is_ok() {
        return Ok(pdf_out.to_string_lossy().into_owned());
    }
    if let Ok(pdf) = libreoffice(input, &out_dir) {
        return Ok(pdf.to_string_lossy().into_owned());
    }

    Err(
        "无法转换 Word 文件：请安装 Microsoft Word 或 LibreOffice\n\
         LibreOffice 下载: https://www.libreoffice.org/download/"
            .into(),
    )
}

fn fs_dir_create_all(dir: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("创建临时目录失败: {e}"))
}
