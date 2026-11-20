// QuickNote 技术验证 PoC 后端（仅用于 Phase 0 验证，不是正式产品代码）
use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const CRED_SERVICE: &str = "QuickNoteSpike";
const DEFAULT_SHORTCUT: &str = "Ctrl+Shift+N";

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

impl From<io::Error> for AppError {
    fn from(err: io::Error) -> Self {
        AppError::new("IO_ERROR", err.to_string())
    }
}

impl From<tauri::Error> for AppError {
    fn from(err: tauri::Error) -> Self {
        AppError::new("TAURI_ERROR", err.to_string())
    }
}

#[derive(Default)]
struct SpikeState {
    workspace: Mutex<Option<PathBuf>>,
    /// 串行化所有保存，保证 hash 校验与写入之间没有并发窗口。
    save_lock: Mutex<()>,
}

#[derive(Serialize)]
struct EchoReply {
    message: String,
    timestamp_ms: u64,
}

#[derive(Serialize)]
struct WorkspaceInfo {
    path: String,
    reused: bool,
}

#[derive(Serialize)]
struct NoteDoc {
    path: String,
    content: String,
    hash: String,
    mtime_ms: u64,
}

#[derive(Serialize)]
struct AssetInfo {
    relative_path: String,
    markdown: String,
    absolute_path: String,
}

#[derive(Serialize)]
struct EnvInfo {
    os: String,
    arch: String,
    tauri_version: String,
    exe_path: String,
    temp_dir: String,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn artifacts_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .map(|p| p.join("artifacts"))
        .unwrap_or_else(|| PathBuf::from("artifacts"))
}

/// 只允许工作区内的相对路径，拒绝绝对路径、`..`、`.` 与盘符前缀。
fn resolve_in_workspace(root: &Path, rel: &str) -> Result<PathBuf, AppError> {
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
    Ok(root.join(rel_path))
}

/// 临时文件 + fsync + 原子替换；失败时清理临时文件并保留旧文件。
fn atomic_write(path: &Path, content: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "目标路径没有父目录"))?;
    fs::create_dir_all(parent)?;
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "note.md".to_string());
    let tmp = parent.join(format!(
        ".{file_name}.{}.{}.tmp",
        std::process::id(),
        now_ms()
    ));
    {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(content)?;
        file.sync_all()?;
    }
    let result = fs::rename(&tmp, path);
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn workspace_root(state: &State<'_, SpikeState>) -> Result<PathBuf, AppError> {
    state
        .workspace
        .lock()
        .map_err(|_| AppError::new("STATE_LOCK", "工作区状态锁失败"))?
        .clone()
        .ok_or_else(|| AppError::new("WORKSPACE_NOT_CONFIGURED", "请先初始化测试工作区"))
}

fn show_window(app: &AppHandle, label: &str) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn show_quick_window(app: &AppHandle) -> Result<(), AppError> {
    if let Some(window) = app.get_webview_window("quick") {
        let _ = window.unminimize();
        window.show()?;
        window.set_focus()?;
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, "quick", WebviewUrl::App("quick.html".into()))
        .title("QuickNote 快速记录（Spike）")
        .inner_size(520.0, 360.0)
        .min_inner_size(360.0, 240.0)
        .always_on_top(true)
        .skip_taskbar(true)
        .build()?;
    window.set_focus()?;
    Ok(())
}

#[tauri::command]
fn spike_echo(text: String) -> EchoReply {
    EchoReply {
        message: format!("Rust 收到: {text}"),
        timestamp_ms: now_ms(),
    }
}

#[tauri::command]
fn spike_fail() -> Result<(), AppError> {
    Err(AppError::new(
        "SPIKE_INTENTIONAL_FAILURE",
        "这是用于验证错误 DTO 序列化的故意失败",
    ))
}

#[tauri::command]
fn spike_env_info() -> EnvInfo {
    EnvInfo {
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        tauri_version: tauri::VERSION.to_string(),
        exe_path: std::env::current_exe()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
        temp_dir: std::env::temp_dir().to_string_lossy().to_string(),
    }
}

#[tauri::command]
fn spike_workspace_init(state: State<'_, SpikeState>) -> Result<WorkspaceInfo, AppError> {
    let mut guard = state
        .workspace
        .lock()
        .map_err(|_| AppError::new("STATE_LOCK", "工作区状态锁失败"))?;
    if let Some(existing) = guard.as_ref() {
        return Ok(WorkspaceInfo {
            path: existing.to_string_lossy().to_string(),
            reused: true,
        });
    }
    let stamp = chrono::Local::now().format("%Y%m%d-%H%M%S");
    let root = std::env::temp_dir()
        .join("QuickNoteSpike")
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
        return Err(AppError::new(
            "INVALID_ARTIFACT_NAME",
            "证据文件名只允许字母、数字、- _ .",
        ));
    }
    let dir = artifacts_dir();
    fs::create_dir_all(&dir)?;
    let path = dir.join(name);
    fs::write(&path, content.as_bytes())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command]
fn note_read(state: State<'_, SpikeState>, path: String) -> Result<NoteDoc, AppError> {
    let root = workspace_root(&state)?;
    let full = resolve_in_workspace(&root, &path)?;
    let bytes = fs::read(&full).map_err(|e| {
        if e.kind() == io::ErrorKind::NotFound {
            AppError::new("NOTE_NOT_FOUND", format!("笔记不存在: {path}"))
        } else {
            AppError::from(e)
        }
    })?;
    let mtime_ms = fs::metadata(&full)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(NoteDoc {
        path,
        content: String::from_utf8_lossy(&bytes).to_string(),
        hash: sha256_hex(&bytes),
        mtime_ms,
    })
}

/// 带 revision（内容 hash）校验的保存；hash 不一致时拒绝覆盖。
/// delay_ms 仅用于制造慢磁盘/乱序保存场景。
#[tauri::command]
fn note_save(
    state: State<'_, SpikeState>,
    path: String,
    content: String,
    expected_hash: Option<String>,
    delay_ms: Option<u64>,
) -> Result<NoteDoc, AppError> {
    let root = workspace_root(&state)?;
    let full = resolve_in_workspace(&root, &path)?;
    let _guard = state
        .save_lock
        .lock()
        .map_err(|_| AppError::new("STATE_LOCK", "保存锁失败"))?;
    let current = fs::read(&full).ok();
    let current_hash = current.as_ref().map(|b| sha256_hex(b));
    if let Some(expected) = expected_hash {
        match current_hash {
            Some(actual) if actual == expected => {}
            Some(actual) => {
                return Err(AppError::new(
                    "EXTERNAL_MODIFICATION_CONFLICT",
                    format!("磁盘内容已被修改，拒绝覆盖。期望 {expected}，实际 {actual}"),
                ));
            }
            None => {
                return Err(AppError::new(
                    "EXTERNAL_MODIFICATION_CONFLICT",
                    "文件已被删除或移动，拒绝写入",
                ));
            }
        }
    }
    if let Some(ms) = delay_ms {
        std::thread::sleep(Duration::from_millis(ms));
    }
    atomic_write(&full, content.as_bytes())?;
    Ok(NoteDoc {
        path,
        hash: sha256_hex(content.as_bytes()),
        content,
        mtime_ms: now_ms(),
    })
}

/// 模拟“另一台设备/外部编辑器”直接改盘，用于冲突验证。
#[tauri::command]
fn spike_external_modify(
    state: State<'_, SpikeState>,
    path: String,
    content: String,
) -> Result<NoteDoc, AppError> {
    let root = workspace_root(&state)?;
    let full = resolve_in_workspace(&root, &path)?;
    atomic_write(&full, content.as_bytes())?;
    Ok(NoteDoc {
        path,
        hash: sha256_hex(content.as_bytes()),
        content,
        mtime_ms: now_ms(),
    })
}

#[tauri::command]
fn spike_quick_save(
    state: State<'_, SpikeState>,
    content: String,
) -> Result<NoteDoc, AppError> {
    let root = workspace_root(&state)?;
    let stamp = chrono::Local::now().format("%Y-%m-%d-%H%M%S");
    let mut rel = format!("Inbox/{stamp}.md");
    let mut full = resolve_in_workspace(&root, &rel)?;
    let mut counter = 2;
    while full.exists() {
        rel = format!("Inbox/{stamp}-{counter}.md");
        full = resolve_in_workspace(&root, &rel)?;
        counter += 1;
    }
    atomic_write(&full, content.as_bytes())?;
    Ok(NoteDoc {
        path: rel,
        hash: sha256_hex(content.as_bytes()),
        content,
        mtime_ms: now_ms(),
    })
}

#[tauri::command]
fn asset_save_clipboard_image(
    state: State<'_, SpikeState>,
) -> Result<AssetInfo, AppError> {
    let root = workspace_root(&state)?;
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| AppError::new("CLIPBOARD_UNAVAILABLE", e.to_string()))?;
    let image = clipboard
        .get_image()
        .map_err(|e| AppError::new("CLIPBOARD_NO_IMAGE", format!("剪贴板没有图片: {e}")))?;
    let file_name = format!("image-{}-{}.png", now_ms(), std::process::id());
    let rel = format!("assets/images/{file_name}");
    let full = resolve_in_workspace(&root, &rel)?;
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
fn cred_store(account: String, secret: String) -> Result<(), AppError> {
    keyring::Entry::new(CRED_SERVICE, &account)
        .map_err(|e| AppError::new("CREDENTIAL_STORE_UNAVAILABLE", e.to_string()))?
        .set_password(&secret)
        .map_err(|e| AppError::new("CREDENTIAL_WRITE_FAILED", e.to_string()))
}

#[tauri::command]
fn cred_read(account: String) -> Result<Option<String>, AppError> {
    let entry = keyring::Entry::new(CRED_SERVICE, &account)
        .map_err(|e| AppError::new("CREDENTIAL_STORE_UNAVAILABLE", e.to_string()))?;
    match entry.get_password() {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(AppError::new("CREDENTIAL_READ_FAILED", err.to_string())),
    }
}

#[tauri::command]
fn cred_delete(account: String) -> Result<(), AppError> {
    let entry = keyring::Entry::new(CRED_SERVICE, &account)
        .map_err(|e| AppError::new("CREDENTIAL_STORE_UNAVAILABLE", e.to_string()))?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(AppError::new("CREDENTIAL_DELETE_FAILED", err.to_string())),
    }
}

#[tauri::command]
fn shortcut_register(app: AppHandle, shortcut: String) -> Result<(), AppError> {
    let parsed: Shortcut = shortcut
        .parse()
        .map_err(|e| AppError::new("SHORTCUT_PARSE_FAILED", format!("{e}")))?;
    app.global_shortcut()
        .register(parsed)
        .map_err(|e| AppError::new("SHORTCUT_REGISTER_FAILED", e.to_string()))
}

#[tauri::command]
fn shortcut_unregister(app: AppHandle, shortcut: String) -> Result<(), AppError> {
    let parsed: Shortcut = shortcut
        .parse()
        .map_err(|e| AppError::new("SHORTCUT_PARSE_FAILED", format!("{e}")))?;
    app.global_shortcut()
        .unregister(parsed)
        .map_err(|e| AppError::new("SHORTCUT_UNREGISTER_FAILED", e.to_string()))
}

#[tauri::command]
fn shortcut_is_registered(app: AppHandle, shortcut: String) -> Result<bool, AppError> {
    let parsed: Shortcut = shortcut
        .parse()
        .map_err(|e| AppError::new("SHORTCUT_PARSE_FAILED", format!("{e}")))?;
    Ok(app.global_shortcut().is_registered(parsed))
}

#[tauri::command]
async fn window_open_quick(app: AppHandle) -> Result<(), AppError> {
    show_quick_window(&app)
}

#[tauri::command]
async fn window_open_note(app: AppHandle) -> Result<(), AppError> {
    if let Some(window) = app.get_webview_window("note2") {
        let _ = window.unminimize();
        window.show()?;
        window.set_focus()?;
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "note2", WebviewUrl::App("note.html".into()))
        .title("第二编辑窗口（并发写入验证）")
        .inner_size(560.0, 460.0)
        .build()?;
    Ok(())
}

#[tauri::command]
fn window_show_main(app: AppHandle) -> Result<(), AppError> {
    show_window(&app, "main");
    Ok(())
}

#[tauri::command]
fn window_hide_main(app: AppHandle) -> Result<(), AppError> {
    if let Some(window) = app.get_webview_window("main") {
        window.hide()?;
    }
    Ok(())
}

#[tauri::command]
fn window_hide_current(app: AppHandle) -> Result<(), AppError> {
    if let Some(window) = app.get_webview_window("quick") {
        window.hide()?;
    }
    Ok(())
}

#[tauri::command]
fn app_quit(app: AppHandle) {
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_window(app, "main");
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        let _ = show_quick_window(app);
                        let _ = app.emit("shortcut-triggered", ());
                    }
                })
                .build(),
        )
        .manage(SpikeState::default())
        .invoke_handler(tauri::generate_handler![
            spike_echo,
            spike_fail,
            spike_env_info,
            spike_workspace_init,
            spike_artifact_write,
            note_read,
            note_save,
            spike_external_modify,
            spike_quick_save,
            asset_save_clipboard_image,
            asset_list,
            cred_store,
            cred_read,
            cred_delete,
            shortcut_register,
            shortcut_unregister,
            shortcut_is_registered,
            window_open_quick,
            window_open_note,
            window_show_main,
            window_hide_main,
            window_hide_current,
            app_quit
        ])
        .setup(|app| {
            let show_item = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
            let quick_item = MenuItem::with_id(app, "quick", "快速记录", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出 QuickNote", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quick_item, &quit_item])?;
            if let Some(icon) = app.default_window_icon() {
                TrayIconBuilder::with_id("qn-tray")
                    .icon(icon.clone())
                    .tooltip("QuickNote Spike")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "show" => show_window(app, "main"),
                        "quick" => {
                            let _ = show_quick_window(app);
                        }
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            show_window(tray.app_handle(), "main");
                        }
                    })
                    .build(app)?;
            }
            if let Err(err) = app.global_shortcut().register(DEFAULT_SHORTCUT) {
                eprintln!("[spike] 注册默认快捷键失败: {err}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                // 关闭窗口不退出应用，用于验证托盘/快速窗口行为
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
