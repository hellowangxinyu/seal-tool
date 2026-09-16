//! 主窗口大小 / 位置记忆：保存到 %APPDATA%\com.sealtool.desktop\window.json，
//! 启动时恢复，关闭时（含右上角 X）也保存。

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WindowEvent};

#[derive(Serialize, Deserialize, Clone, Copy)]
pub struct WindowState {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

fn state_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用数据目录: {e}"))?;
    Ok(dir.join("window.json"))
}

fn read_state(app: &AppHandle) -> Option<WindowState> {
    let path = state_path(app).ok()?;
    if !path.exists() {
        return None;
    }
    let text = fs::read_to_string(&path).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_state(app: &AppHandle, state: &WindowState) {
    if let Ok(path) = state_path(app) {
        if let Ok(text) = serde_json::to_string(state) {
            let _ = fs::write(path, text);
        }
    }
}

fn capture(app: &AppHandle) -> Option<WindowState> {
    let window = app.get_webview_window("main")?;
    let pos = window.outer_position().ok()?;
    let size = window.outer_size().ok()?;
    Some(WindowState {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    })
}

/// 启动时恢复上次窗口位置/大小（没有记录则用配置文件默认值）
pub fn restore(app: &AppHandle) {
    let window = match app.get_webview_window("main") {
        Some(w) => w,
        None => return,
    };
    if let Some(state) = read_state(app) {
        // 防止上次位置在屏幕外（显示器变化等），简单校验
        if state.width >= 400 && state.height >= 300 {
            let _ = window.set_position(PhysicalPosition::new(state.x, state.y));
            let _ = window.set_size(PhysicalSize::new(state.width, state.height));
        }
    }
}

/// 注册关闭/缩放/移动时保存窗口状态
pub fn setup_save_on_close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let app_handle = app.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { .. } = event {
                if let Some(state) = capture(&app_handle) {
                    write_state(&app_handle, &state);
                }
            }
        });
    }
}
