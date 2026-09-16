//! 印章库：印章 PNG 文件 + JSON 配置，持久化在 %APPDATA%\com.sealtool.desktop

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize, Clone)]
pub struct SealInfo {
    pub id: String,
    pub name: String,
    pub file: String,
}

#[derive(Serialize, Deserialize, Default)]
struct Config {
    seals: Vec<SealInfo>,
    #[serde(default)]
    default: Option<String>,
}

/// 返回给前端的完整印章库状态
#[derive(Serialize, Clone)]
pub struct Library {
    pub seals: Vec<SealInfo>,
    pub default: Option<String>,
}

impl From<Config> for Library {
    fn from(c: Config) -> Self {
        Library {
            seals: c.seals,
            default: c.default,
        }
    }
}

fn root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("无法定位应用数据目录: {e}"))?;
    fs::create_dir_all(dir.join("seals")).map_err(|e| format!("创建印章目录失败: {e}"))?;
    Ok(dir)
}

fn read_config(app: &AppHandle) -> Result<Config, String> {
    let path = root(&app)?.join("config.json");
    if !path.exists() {
        return Ok(Config::default());
    }
    let text = fs::read_to_string(&path).map_err(|e| format!("读取配置失败: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("解析配置失败: {e}"))
}

fn write_config(app: &AppHandle, cfg: &Config) -> Result<(), String> {
    let path = root(&app)?.join("config.json");
    let text = serde_json::to_string_pretty(cfg).map_err(|e| format!("序列化配置失败: {e}"))?;
    fs::write(&path, text).map_err(|e| format!("写入配置失败: {e}"))
}

fn find_index(cfg: &Config, id: &str) -> Result<usize, String> {
    cfg.seals
        .iter()
        .position(|s| s.id == id)
        .ok_or_else(|| "未找到该印章".to_string())
}

#[tauri::command]
pub fn list_seals(app: AppHandle) -> Result<Library, String> {
    Ok(read_config(&app)?.into())
}

/// 新增印章（png_b64 为 PNG 图像数据；id 由前端生成 uuid）
#[tauri::command]
pub fn add_seal(app: AppHandle, id: String, name: String, png_b64: String) -> Result<Library, String> {
    let bytes = STANDARD
        .decode(&png_b64)
        .map_err(|e| format!("印章图像解码失败: {e}"))?;
    if bytes.is_empty() {
        return Err("印章图像为空".into());
    }

    let dir = root(&app)?;
    let file = format!("{id}.png");
    fs::write(dir.join("seals").join(&file), bytes)
        .map_err(|e| format!("保存印章图像失败: {e}"))?;

    let mut cfg = read_config(&app)?;
    cfg.seals.push(SealInfo {
        id: id.clone(),
        name,
        file,
    });
    if cfg.default.is_none() {
        cfg.default = Some(id);
    }
    write_config(&app, &cfg)?;
    Ok(cfg.into())
}

#[tauri::command]
pub fn remove_seal(app: AppHandle, id: String) -> Result<Library, String> {
    let mut cfg = read_config(&app)?;
    let idx = find_index(&cfg, &id)?;
    if cfg.seals.len() <= 1 {
        return Err("至少需要保留一枚印章".into());
    }
    let removed = cfg.seals.remove(idx);
    let dir = root(&app)?;
    let _ = fs::remove_file(dir.join("seals").join(&removed.file));
    if cfg.default.as_deref() == Some(id.as_str()) {
        cfg.default = cfg.seals.first().map(|s| s.id.clone());
    }
    write_config(&app, &cfg)?;
    Ok(cfg.into())
}

#[tauri::command]
pub fn rename_seal(app: AppHandle, id: String, name: String) -> Result<Library, String> {
    let name = name.trim().to_string();
    if name.is_empty() {
        return Err("印章名称不能为空".into());
    }
    let mut cfg = read_config(&app)?;
    let idx = find_index(&cfg, &id)?;
    cfg.seals[idx].name = name;
    write_config(&app, &cfg)?;
    Ok(cfg.into())
}

#[tauri::command]
pub fn set_default_seal(app: AppHandle, id: String) -> Result<Library, String> {
    let mut cfg = read_config(&app)?;
    find_index(&cfg, &id)?;
    cfg.default = Some(id);
    write_config(&app, &cfg)?;
    Ok(cfg.into())
}

/// 返回指定印章的 PNG 图像（base64），供预览缩略图与生成盖章图使用
#[tauri::command]
pub fn get_seal_png(app: AppHandle, id: String) -> Result<String, String> {
    let cfg = read_config(&app)?;
    let idx = find_index(&cfg, &id)?;
    let path = root(&app)?.join("seals").join(&cfg.seals[idx].file);
    let bytes = fs::read(&path).map_err(|e| format!("读取印章图像失败: {e}"))?;
    Ok(STANDARD.encode(bytes))
}
