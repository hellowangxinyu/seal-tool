mod seal_store;
mod window_state;
mod word_convert;

use base64::{engine::general_purpose::STANDARD, Engine};
use std::fs;
use std::path::PathBuf;

/// 读取任意文件并以 base64 返回（用于前端加载 PDF/图片）
#[tauri::command]
fn read_file_b64(path: String) -> Result<String, String> {
    let bytes = fs::read(&path).map_err(|e| format!("读取文件失败 {path}: {e}"))?;
    Ok(STANDARD.encode(bytes))
}

/// 将 base64 数据写入文件（用于导出盖章后的 PDF）
#[tauri::command]
fn write_file_b64(path: String, data: String) -> Result<(), String> {
    let bytes = STANDARD
        .decode(&data)
        .map_err(|e| format!("数据解码失败: {e}"))?;
    fs::write(&path, bytes).map_err(|e| format!("写入文件失败 {path}: {e}"))
}

/// Word -> PDF：优先本机 Microsoft Word（COM），失败降级 LibreOffice。
/// 同步命令运行在独立线程池上，不会冻结界面。
#[tauri::command]
fn convert_word_to_pdf(path: String) -> Result<String, String> {
    word_convert::convert(&PathBuf::from(&path))
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            window_state::restore(&handle);
            window_state::setup_save_on_close(&handle);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            read_file_b64,
            write_file_b64,
            convert_word_to_pdf,
            seal_store::list_seals,
            seal_store::add_seal,
            seal_store::remove_seal,
            seal_store::rename_seal,
            seal_store::set_default_seal,
            seal_store::get_seal_png,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
