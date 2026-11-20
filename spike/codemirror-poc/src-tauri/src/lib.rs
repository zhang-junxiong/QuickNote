// QuickNote Phase 0.5 Milkdown PoC 后端（仅验证用）
use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{Manager, State};

#[derive(Debug, Serialize)]
pub struct AppError {
    pub code: String,
    pub message: String,
}

impl AppError {
    fn new(code: &str, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
        }
    }
}

impl From<std::io::Error> for AppError {
    fn from(err: std::io::Error) -> Self {
        AppError::new("IO_ERROR", err.to_string())
    }
}

#[derive(Default)]
struct SpikeState {
    workspace: Mutex<Option<PathBuf>>,
}

#[derive(Serialize)]
struct WorkspaceInfo {
    path: String,
    reused: bool,
}

#[derive(Serialize)]
struct AssetInfo {
    relative_path: String,
    markdown: String,
    absolute_path: String,
}

#[tauri::command]
fn spike_workspace_init(state: State<'_, SpikeState>) -> Result<WorkspaceInfo, AppError> {
    let mut guard = state
        .workspace
        .lock()
        .map_err(|_| AppError::new("STATE_LOCK", "工作区锁失败"))?;
    if let Some(existing) = guard.as_ref() {
        return Ok(WorkspaceInfo {
            path: existing.to_string_lossy().to_string(),
            reused: true,
        });
    }
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let root = std::env::temp_dir()
        .join("QuickNotePhase05")
        .join("codemirror")
        .join(format!("run-{stamp}"));
    fs::create_dir_all(root.join("Inbox"))?;
    fs::create_dir_all(root.join("assets").join("images"))?;
    *guard = Some(root.clone());
    Ok(WorkspaceInfo {
        path: root.to_string_lossy().to_string(),
        reused: false,
    })
}

#[tauri::command]
fn spike_artifact_write(name: String, content: String) -> Result<String, AppError> {
    if name.is_empty()
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(AppError::new("INVALID_ARTIFACT_NAME", "非法证据文件名"));
    }
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .map(|p| p.join("artifacts"))
        .unwrap_or_else(|| PathBuf::from("artifacts"));
    fs::create_dir_all(&dir)?;
    let path = dir.join(name);
    fs::write(&path, content.as_bytes())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn asset_save_clipboard_image(state: State<'_, SpikeState>) -> Result<AssetInfo, AppError> {
    let root = state
        .workspace
        .lock()
        .map_err(|_| AppError::new("STATE_LOCK", "工作区锁失败"))?
        .clone()
        .ok_or_else(|| AppError::new("WORKSPACE_NOT_CONFIGURED", "请先初始化工作区"))?;
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| AppError::new("CLIPBOARD_UNAVAILABLE", e.to_string()))?;
    let image = clipboard
        .get_image()
        .map_err(|e| AppError::new("CLIPBOARD_NO_IMAGE", format!("剪贴板没有图片: {e}")))?;
    let file_name = format!(
        "image-{}-{}.png",
        chrono::Local::now().timestamp_millis(),
        std::process::id()
    );
    let rel = format!("assets/images/{file_name}");
    let full = root.join(&rel);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent)?;
    }
    image::save_buffer(
        &full,
        image.bytes.as_ref(),
        image.width as u32,
        image.height as u32,
        image::ColorType::Rgba8,
    )
    .map_err(|e| AppError::new("IMAGE_WRITE_FAILED", e.to_string()))?;
    Ok(AssetInfo {
        markdown: format!("![](../{rel})"),
        relative_path: rel,
        absolute_path: full.to_string_lossy().to_string(),
    })
}

#[tauri::command]
fn asset_list(state: State<'_, SpikeState>) -> Result<Vec<String>, AppError> {
    let root = state
        .workspace
        .lock()
        .map_err(|_| AppError::new("STATE_LOCK", "工作区锁失败"))?
        .clone()
        .ok_or_else(|| AppError::new("WORKSPACE_NOT_CONFIGURED", "请先初始化工作区"))?;
    let dir = root.join("assets").join("images");
    let mut items = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                items.push(format!("assets/images/{name}"));
            }
        }
    }
    items.sort();
    Ok(items)
}

#[tauri::command]
fn spike_env_info() -> serde_json::Value {
    serde_json::json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "tauri": tauri::VERSION,
        "exe": std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(SpikeState::default())
        .invoke_handler(tauri::generate_handler![
            spike_workspace_init,
            spike_artifact_write,
            asset_save_clipboard_image,
            asset_list,
            spike_env_info
        ])
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running codemirror poc");
}
