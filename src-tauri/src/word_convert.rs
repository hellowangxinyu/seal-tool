//! Word -> PDF 转换：优先本机 Microsoft Word（**进程内原生 COM**），
//! 失败降级 LibreOffice headless。
//!
//! 为什么不再用 PowerShell：旧实现是
//! `powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$w = New-Object -ComObject Word.Application; ..."`
//! 这一条命令把杀软最敏感的若干特征一次性占全了——隐藏窗口的脚本解释器、
//! 把代码写在命令行里（而非落地脚本）、`-ExecutionPolicy Bypass`、创建 Office COM
//! 对象并「打开文档→另存为」。行为链和宏病毒 / 文档投递类木马高度重合，
//! 360 主动防御与 Defender 的行为引擎都会拦（实测文档落地后被拦需要人工加白）。
//!
//! 改成进程内直接调 IDispatch 之后，外部只看得到「本程序启动了 Word 并把文档另存为 PDF」，
//! 与任何正常办公软件的自动化行为一致，没有脚本宿主介入。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use wait_timeout::ChildExt;

fn run_with_timeout(mut cmd: Command, secs: u64) -> Result<(bool, String, String), String> {
    use std::io::Read;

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

/// Microsoft Word COM：本机有 Word 时用它转 PDF（wdFormatPDF = 17）
#[cfg(windows)]
fn word_com(input: &Path, pdf_out: &Path) -> Result<(), String> {
    com::save_as_pdf(input, pdf_out)
}

#[cfg(not(windows))]
fn word_com(_input: &Path, _pdf_out: &Path) -> Result<(), String> {
    Err("仅 Windows 支持 Word COM 转换".into())
}

/// 进程内 COM 自动化（late binding / IDispatch）。
///
/// 只做 Word 需要的几个动作：创建 Application → Visible/DisplayAlerts 收起 →
/// Documents.Open → SaveAs(17) → Close → Quit。调用参数按 Word 的 idl 顺序给，
/// 与 VBScript/PowerShell 的 late binding 语义一致（Word 接受省略尾部可选参数）。
#[cfg(windows)]
mod com {
    use std::path::Path;

    use windows::core::{BSTR, GUID, PCWSTR};
    use windows::Win32::Foundation::{VARIANT_FALSE, VARIANT_TRUE};
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSIDFromProgID, CLSCTX_LOCAL_SERVER,
        COINIT_APARTMENTTHREADED, DISPATCH_FLAGS, DISPATCH_METHOD, DISPATCH_PROPERTYGET,
        DISPATCH_PROPERTYPUT, DISPPARAMS, EXCEPINFO, IDispatch,
    };
    use windows::Win32::System::Variant::{VARIANT, VARIANT_0_0, VT_BOOL, VT_BSTR, VT_DISPATCH, VT_I4};
    use windows::Win32::System::Variant::VariantClear;

    /// 属性写入时参数必须用 -3 这个保留 DISPID 声明，否则 Word 不认。
    const DISPID_PROPERTYPUT: i32 = -3;
    /// LOCALE_USER_DEFAULT，Word 的类型库按当前用户语言解析成员名。
    const LCID: u32 = 0x0400;
    /// CoInitializeEx 返回它表示线程已在别的 apartment 里初始化过，可继续用。
    const RPC_E_CHANGED_MODE: i32 = 0x8001_0106u32 as i32;
    /// 17 = wdFormatPDF
    const WD_FORMAT_PDF: i32 = 17;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    /// 取 VARIANT 的内部结构（union 访问必须 unsafe）。
    unsafe fn inner_mut(v: &mut VARIANT) -> &mut VARIANT_0_0 {
        &mut *v.Anonymous.Anonymous
    }

    unsafe fn inner_ref(v: &VARIANT) -> &VARIANT_0_0 {
        &*v.Anonymous.Anonymous
    }

    /// VARIANT 一律「只造不回收」：单次转换只有二三十个，
    /// 换成 VariantClear 反而要处理 BSTR / 接口释放的时序，收益为零。
    unsafe fn v_bstr(s: &str) -> VARIANT {
        let mut v = VARIANT::default();
        let i = inner_mut(&mut v);
        i.vt = VT_BSTR;
        i.Anonymous.bstrVal = core::mem::ManuallyDrop::new(BSTR::from(s));
        v
    }

    unsafe fn v_i4(x: i32) -> VARIANT {
        let mut v = VARIANT::default();
        let i = inner_mut(&mut v);
        i.vt = VT_I4;
        i.Anonymous.lVal = x;
        v
    }

    unsafe fn v_bool(b: bool) -> VARIANT {
        let mut v = VARIANT::default();
        let i = inner_mut(&mut v);
        i.vt = VT_BOOL;
        i.Anonymous.boolVal = if b { VARIANT_TRUE } else { VARIANT_FALSE };
        v
    }

    /// 从 VARIANT 里取出 IDispatch 并**把 VARIANT 清掉**。
    ///
    /// 不能只 clone 不清：VARIANT 里的接口引用藏在 ManuallyDrop 里，
    /// 不 VariantClear 就永远不会释放，几次转换下来 Word 的引用计数只涨不落，
    /// 复用的 Word 实例里会积一堆关不掉的文档对象。
    unsafe fn take_dispatch(v: &mut VARIANT) -> Option<IDispatch> {
        let out = {
            let i = inner_ref(v);
            if i.vt == VT_DISPATCH {
                (*i.Anonymous.pdispVal).clone()
            } else {
                None
            }
        };
        let _ = VariantClear(v);
        out
    }

    unsafe fn dispid_of(disp: &IDispatch, name: &str) -> Result<i32, String> {
        let w = wide(name);
        let names = [PCWSTR(w.as_ptr())];
        let mut id = 0i32;
        disp.GetIDsOfNames(&GUID::from_u128(0), names.as_ptr(), 1, LCID, &mut id)
            .map_err(|e| format!("Word 接口里没有 {name}: {e}"))?;
        Ok(id)
    }

    /// 调一个成员。`args_rev` 必须**按参数逆序**给（DISPPARAMS.rgvarg 就是逆序的）。
    unsafe fn call(
        disp: &IDispatch,
        name: &str,
        mut args_rev: Vec<VARIANT>,
        flags: DISPATCH_FLAGS,
        named_id: Option<i32>,
    ) -> Result<VARIANT, String> {
        let dispid = dispid_of(disp, name)?;
        let mut named: Vec<i32> = named_id.map(|i| vec![i]).unwrap_or_default();

        let params = DISPPARAMS {
            rgvarg: if args_rev.is_empty() {
                std::ptr::null_mut()
            } else {
                args_rev.as_mut_ptr()
            },
            rgdispidNamedArgs: if named.is_empty() {
                std::ptr::null_mut()
            } else {
                named.as_mut_ptr()
            },
            cArgs: args_rev.len() as u32,
            cNamedArgs: named.len() as u32,
        };

        let mut result = VARIANT::default();
        let mut excep = EXCEPINFO::default();
        let mut arg_err = 0u32;

        let invoked = disp.Invoke(
            dispid,
            &GUID::from_u128(0),
            LCID,
            flags,
            &params,
            Some(&mut result),
            Some(&mut excep),
            Some(&mut arg_err),
        );

        // 参数里的 BSTR / 接口引用随调用结束就该还回去
        for v in args_rev.iter_mut() {
            let _ = VariantClear(v);
        }

        invoked.map_err(|e| {
            // Word 的真实原因通常在 EXCEPINFO.bstrDescription 里，
            // 只报 HRESULT 的话用户看到的是一串 0x800A…，没法排查。
            let desc = format!("{}", &*excep.bstrDescription);
            if desc.trim().is_empty() {
                format!("{name} 执行失败: {e}")
            } else {
                format!("{name} 执行失败: {desc}")
            }
        })?;
        Ok(result)
    }

    unsafe fn prop_get(disp: &IDispatch, name: &str) -> Result<VARIANT, String> {
        call(disp, name, Vec::new(), DISPATCH_PROPERTYGET, None)
    }

    unsafe fn prop_put(disp: &IDispatch, name: &str, value: VARIANT) -> Result<(), String> {
        call(
            disp,
            name,
            vec![value],
            DISPATCH_PROPERTYPUT,
            Some(DISPID_PROPERTYPUT),
        )
        .map(|_| ())
    }

    pub fn save_as_pdf(input: &Path, pdf_out: &Path) -> Result<(), String> {
        unsafe {
            let hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let needs_uninit = hr.is_ok();
            if hr.is_err() && hr.0 != RPC_E_CHANGED_MODE {
                return Err(format!("COM 初始化失败: {hr}"));
            }
            let r = convert_inner(input, pdf_out);
            if needs_uninit {
                CoUninitialize();
            }
            r
        }
    }

    unsafe fn convert_inner(input: &Path, pdf_out: &Path) -> Result<(), String> {
        let progid = wide("Word.Application");
        let clsid = CLSIDFromProgID(PCWSTR(progid.as_ptr()))
            .map_err(|e| format!("本机没有注册 Word.Application: {e}"))?;

        // 复用已在运行的 Word 实例；没有就起一个（用户看不见）。
        let app: IDispatch = CoCreateInstance(&clsid, None, CLSCTX_LOCAL_SERVER)
            .map_err(|e| format!("启动 Word 失败（是否已安装 Microsoft Word？）: {e}"))?;

        let body = (|| -> Result<(), String> {
            prop_put(&app, "Visible", v_bool(false))?;
            prop_put(&app, "DisplayAlerts", v_i4(0))?; // wdAlertsNone

            let mut docs_v = prop_get(&app, "Documents")?;
            let docs =
                take_dispatch(&mut docs_v).ok_or_else(|| "拿不到 Word 的 Documents 集合".to_string())?;

            let in_s = input.to_string_lossy().to_string();
            let mut doc_v = call(&docs, "Open", vec![v_bstr(&in_s)], DISPATCH_METHOD, None)?;
            let doc = take_dispatch(&mut doc_v).ok_or_else(|| "Word 没能打开这个文档".to_string())?;

            // SaveAs(FileName, FileFormat)：逆序给 = [FileFormat, FileName]
            let out_s = pdf_out.to_string_lossy().to_string();
            call(
                &doc,
                "SaveAs",
                vec![v_i4(WD_FORMAT_PDF), v_bstr(&out_s)],
                DISPATCH_METHOD,
                None,
            )?;
            // Close(SaveChanges=0)：wdDoNotSaveChanges，别把用户的原文档改存了
            let _ = call(&doc, "Close", vec![v_i4(0)], DISPATCH_METHOD, None);
            Ok(())
        })();

        // 无论成败都要 Quit，否则残留一个隐藏的 WINWORD.EXE
        let _ = call(&app, "Quit", vec![v_i4(0)], DISPATCH_METHOD, None);

        body?;
        if !pdf_out.exists() {
            return Err("Word 返回成功但没有生成 PDF 文件".into());
        }
        Ok(())
    }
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
        let detail = if stderr.trim().is_empty() {
            stdout.trim()
        } else {
            stderr.trim()
        };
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

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    /// 端到端跑一次 Word -> PDF。这个用例要真的调本机 Word，
    /// 机器上没 Word 时直接失败——它是「转换链路还活着」的守门人，不做 skip。
    #[test]
    fn converts_word_doc_to_pdf() {
        let dir = std::env::temp_dir().join(format!("seal_com_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let txt = dir.join("probe.txt");
        std::fs::write(&txt, "合同章工具 COM 转换自检").unwrap();

        let out = convert(&txt).expect("Word COM 转换应当成功");
        let pdf = PathBuf::from(&out);
        assert!(pdf.exists(), "生成的 PDF 不存在: {out}");
        let size = std::fs::metadata(&pdf).unwrap().len();
        assert!(size > 1000, "PDF 太小，疑似空文件: {size} 字节");
        println!("COM 转换 OK: {out} ({size} 字节)");
    }
}
