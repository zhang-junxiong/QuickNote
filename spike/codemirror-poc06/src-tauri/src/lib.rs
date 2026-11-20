// QuickNote Phase 0.6 CodeMirror PoC 后端（仅验证用）
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use serde::Serialize;
use tauri::http::{Response, StatusCode};
use tauri::{Emitter, Manager, State};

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
    bytes: u64,
}

#[derive(Serialize)]
struct AssetStat {
    relative_path: String,
    bytes: u64,
    width: u32,
    height: u32,
}

fn workspace_root(state: &State<'_, SpikeState>) -> Result<PathBuf, AppError> {
    state
        .workspace
        .lock()
        .map_err(|_| AppError::new("STATE_LOCK", "工作区锁失败"))?
        .clone()
        .ok_or_else(|| AppError::new("WORKSPACE_NOT_CONFIGURED", "请先初始化工作区"))
}

/// 只接受工作区内的相对路径，拒绝绝对路径、`..` 和盘符前缀。
fn resolve_asset(root: &Path, rel: &str) -> Result<PathBuf, AppError> {
    let rel_path = Path::new(rel);
    if rel_path.is_absolute() {
        return Err(AppError::new("PATH_OUTSIDE_WORKSPACE", "禁止绝对路径"));
    }
    for component in rel_path.components() {
        match component {
            Component::Normal(_) => {}
            _ => {
                return Err(AppError::new(
                    "PATH_OUTSIDE_WORKSPACE",
                    format!("路径包含非法片段: {rel}"),
                ));
            }
        }
    }
    let joined = root.join(rel_path);
    let canonical_root = root
        .canonicalize()
        .map_err(|e| AppError::new("WORKSPACE_INVALID", e.to_string()))?;
    let canonical = joined
        .canonicalize()
        .map_err(|e| AppError::new("ASSET_NOT_FOUND", e.to_string()))?;
    if !canonical.starts_with(&canonical_root) {
        return Err(AppError::new(
            "PATH_OUTSIDE_WORKSPACE",
            "资源路径逃逸出工作区",
        ));
    }
    Ok(canonical)
}

fn mime_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        _ => "application/octet-stream",
    }
}

fn error_response(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .body(message.as_bytes().to_vec())
        .unwrap()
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
        .join("QuickNotePhase06")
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

fn unique_image_name(ext: &str) -> String {
    format!(
        "image-{}-{}.{}",
        chrono::Local::now().timestamp_millis(),
        std::process::id(),
        ext
    )
}

#[tauri::command]
fn asset_save_clipboard_image(state: State<'_, SpikeState>) -> Result<AssetInfo, AppError> {
    let root = workspace_root(&state)?;
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| AppError::new("CLIPBOARD_UNAVAILABLE", e.to_string()))?;
    let image = clipboard
        .get_image()
        .map_err(|e| AppError::new("CLIPBOARD_NO_IMAGE", format!("剪贴板没有图片: {e}")))?;
    let file_name = unique_image_name("png");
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
    let bytes = fs::metadata(&full).map(|m| m.len()).unwrap_or(0);
    Ok(AssetInfo {
        markdown: format!("![]({rel})"),
        relative_path: rel,
        absolute_path: full.to_string_lossy().to_string(),
        bytes,
    })
}

#[tauri::command]
fn asset_import_file(state: State<'_, SpikeState>, path: String) -> Result<AssetInfo, AppError> {
    let root = workspace_root(&state)?;
    let source = PathBuf::from(&path);
    if !source.is_file() {
        return Err(AppError::new("FILE_NOT_FOUND", "拖入的文件不存在"));
    }
    let ext = source
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp") {
        return Err(AppError::new(
            "UNSUPPORTED_FILE_TYPE",
            "只支持 png/jpg/jpeg/gif/webp",
        ));
    }
    let file_name = unique_image_name(&ext);
    let rel = format!("assets/images/{file_name}");
    let full = root.join(&rel);
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::copy(&source, &full)?;
    let bytes = fs::metadata(&full).map(|m| m.len()).unwrap_or(0);
    Ok(AssetInfo {
        markdown: format!("![]({rel})"),
        relative_path: rel,
        absolute_path: full.to_string_lossy().to_string(),
        bytes,
    })
}

#[tauri::command]
fn asset_stat(state: State<'_, SpikeState>, rel_path: String) -> Result<AssetStat, AppError> {
    let root = workspace_root(&state)?;
    let full = resolve_asset(&root, &rel_path)?;
    let bytes = fs::metadata(&full).map(|m| m.len()).unwrap_or(0);
    let (width, height) = image::image_dimensions(&full).unwrap_or((0, 0));
    Ok(AssetStat {
        relative_path: rel_path,
        bytes,
        width,
        height,
    })
}

#[tauri::command]
fn asset_list(state: State<'_, SpikeState>) -> Result<Vec<String>, AppError> {
    let root = workspace_root(&state)?;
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
fn set_zoom(window: tauri::WebviewWindow, factor: f64) -> Result<(), AppError> {
    if !(0.5..=3.0).contains(&factor) {
        return Err(AppError::new("INVALID_ZOOM", "缩放必须在 0.5–3.0 之间"));
    }
    window
        .set_zoom(factor)
        .map_err(|e| AppError::new("ZOOM_FAILED", e.to_string()))
}

#[tauri::command]
fn spike_env_info() -> serde_json::Value {
    serde_json::json!({
        "os": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "tauri": tauri::VERSION,
        "exe": std::env::current_exe().map(|p| p.to_string_lossy().to_string()).unwrap_or_default(),
        "zoom": 1.0
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol("qnasset", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let encoded = request.uri().path().trim_start_matches('/').to_string();
            let decoded = percent_encoding::percent_decode_str(&encoded)
                .decode_utf8_lossy()
                .to_string();
            let state = app.state::<SpikeState>();
            let root = match workspace_root(&state) {
                Ok(root) => root,
                Err(err) => {
                    responder.respond(error_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        &err.message,
                    ));
                    return;
                }
            };
            let full = match resolve_asset(&root, &decoded) {
                Ok(path) => path,
                Err(err) => {
                    let status = if err.code == "ASSET_NOT_FOUND" {
                        StatusCode::NOT_FOUND
                    } else {
                        StatusCode::FORBIDDEN
                    };
                    responder.respond(error_response(status, &err.message));
                    return;
                }
            };
            match fs::read(&full) {
                Ok(bytes) => {
                    let response = Response::builder()
                        .status(StatusCode::OK)
                        .header("Content-Type", mime_for(&full))
                        .header("Cache-Control", "no-store")
                        .body(bytes)
                        .unwrap_or_else(|_| error_response(StatusCode::INTERNAL_SERVER_ERROR, "响应构建失败"));
                    responder.respond(response);
                }
                Err(err) => responder.respond(error_response(
                    StatusCode::NOT_FOUND,
                    &format!("读取失败: {err}"),
                )),
            }
        })
        .manage(SpikeState::default())
        .invoke_handler(tauri::generate_handler![
            spike_workspace_init,
            spike_artifact_write,
            asset_save_clipboard_image,
            asset_import_file,
            asset_stat,
            asset_list,
            set_zoom,
            spike_env_info
        ])
        .setup(|app| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                let files: Vec<String> = paths
                    .iter()
                    .map(|p| p.to_string_lossy().to_string())
                    .collect();
                let _ = window.emit("file-drop", files);
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running codemirror poc06");
}
