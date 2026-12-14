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

/// 启动时恢复上次窗口位置/大小（没有记录则用配置文件默认值）。
///
/// 必须按当前显示器的「工作区」钳制：早期版本只校验了下限（>=400x300），
/// 结果窗口被拉得比屏幕还高时，这个尺寸会被永久记住，之后每次启动都超出屏幕，
/// 底部那一排按钮（导出 PDF 等）永远露不出来。
pub fn restore(app: &AppHandle) {
    let window = match app.get_webview_window("main") {
        Some(w) => w,
        None => return,
    };
    let Some(state) = read_state(app) else { return };
    if state.width < 400 || state.height < 300 {
        return; // 明显异常的记录直接忽略，用配置默认值
    }

    // 取当前显示器工作区（已排除任务栏）；拿不到就退回可见区域估算
    let (area_x, area_y, area_w, area_h) = match window.current_monitor().ok().flatten() {
        Some(m) => {
            let wa = m.work_area();
            (
                wa.position.x,
                wa.position.y,
                wa.size.width as i32,
                wa.size.height as i32,
            )
        }
        None => (0, 0, 1920, 1080),
    };

    // 关键：window.json 存的是 outer_size（含标题栏与边框），而 set_size 设置的是
    // 客户区（inner）。两者差着边框，直接用 outer 尺寸去 set_size 会让实际窗口高出
    // 一截——实测 1411 的外框会变成 1431 的外框，底部正好把导出按钮顶出屏幕。
    // 所以这里先量出当前「外框 - 客户区」的差值，再从目标外框里扣掉。
    let outer0 = window.outer_size().ok();
    let inner0 = window.inner_size().ok();
    let (deco_w, deco_h) = match (outer0, inner0) {
        (Some(o), Some(i)) => (
            o.width.saturating_sub(i.width) as i32,
            o.height.saturating_sub(i.height) as i32,
        ),
        _ => (0, 0),
    };

    // 目标外框不超过工作区，再换算回客户区尺寸
    let target_outer_w = (state.width as i32).min(area_w).max(400 + deco_w);
    let target_outer_h = (state.height as i32).min(area_h).max(300 + deco_h);
    let width = (target_outer_w - deco_w).max(400) as u32;
    let height = (target_outer_h - deco_h).max(300) as u32;

    // 先摆位置再定尺寸：位置按目标外框算，保证整窗（含边框）落在工作区内
    let max_x = area_x + area_w - target_outer_w;
    let max_y = area_y + area_h - target_outer_h;
    let x = state.x.clamp(area_x, max_x.max(area_x));
    let y = state.y.clamp(area_y, max_y.max(area_y));

    let _ = window.set_position(PhysicalPosition::new(x, y));
    let _ = window.set_size(PhysicalSize::new(width, height));
}

/// 注册关闭/缩放时保存窗口状态。
///
/// 保存前同样按工作区钳制：否则窗口被拉到超出屏幕时会把超大尺寸写进 window.json，
/// 下次启动又被恢复成超出屏幕（底部按钮看不见），形成自我延续。
pub fn setup_save_on_close(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let app_handle = app.clone();
        window.on_window_event(move |event| {
            if let WindowEvent::CloseRequested { .. } = event {
                if let Some(mut state) = capture(&app_handle) {
                    if let Some(win) = app_handle.get_webview_window("main") {
                        if let Some(m) = win.current_monitor().ok().flatten() {
                            let wa = m.work_area();
                            state.width = state.width.min(wa.size.width).max(400);
                            state.height = state.height.min(wa.size.height).max(300);
                            let max_x = wa.position.x + wa.size.width as i32 - state.width as i32;
                            let max_y = wa.position.y + wa.size.height as i32 - state.height as i32;
                            state.x = state.x.clamp(wa.position.x, max_x.max(wa.position.x));
                            state.y = state.y.clamp(wa.position.y, max_y.max(wa.position.y));
                        }
                    }
                    write_state(&app_handle, &state);
                }
            }
        });
    }
}
