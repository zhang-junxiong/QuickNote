use super::sync::SyncMainWindow;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::domain::dto::{HealthInfo, ShortcutStatus, DEFAULT_WINDOW_ZOOM};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{directory_identity, display_path, WorkspaceRoot};
use crate::security::assets::{
    external_asset_root, picked_external_attachment, picked_workspace_attachment,
    prepare_external_attachment_link, prepare_workspace_attachment, validate_external_url,
    workspace_attachment_source_directory, WorkspaceAttachment, OPEN_ATTACHMENT_EXTENSIONS,
};
use crate::services::background::run_blocking;
use crate::state::{AppState, ExternalDoc};
use crate::windows;

fn git_version_info() -> (bool, Option<String>) {
    match Command::new("git").arg("--version").output() {
        Ok(output) if output.status.success() => (
            true,
            Some(String::from_utf8_lossy(&output.stdout).trim().to_string()),
        ),
        _ => (false, None),
    }
}

#[tauri::command]
pub fn system_health_check(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<HealthInfo, AppError> {
    let config_dir = state
        .config_path
        .parent()
        .map(display_path)
        .unwrap_or_default();
    let (git_available, git_version) = git_version_info();
    Ok(HealthInfo {
        app_version: app.package_info().version.to_string(),
        tauri_version: tauri::VERSION.to_string(),
        os: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        config_dir,
        log_dir: display_path(&state.log_dir),
        git_available,
        git_version,
    })
}

/// 窗口操作使用 async，避免同步 command 与主线程事件循环死锁。
#[tauri::command]
pub async fn system_show_main_window(app: AppHandle) -> Result<(), AppError> {
    windows::show_main_window(&app);
    Ok(())
}

#[tauri::command]
pub async fn system_show_quick_window(app: AppHandle) -> Result<(), AppError> {
    windows::show_quick_capture(&app);
    Ok(())
}

#[tauri::command]
pub async fn system_hide_main_window(app: AppHandle) -> Result<(), AppError> {
    windows::hide_main_window(&app);
    Ok(())
}

#[tauri::command]
pub async fn system_close_quick_window(app: AppHandle) -> Result<(), AppError> {
    windows::close_quick_capture(&app);
    Ok(())
}

#[tauri::command]
pub fn system_shortcut_status(app: AppHandle) -> Result<ShortcutStatus, AppError> {
    Ok(windows::shortcut::status(&app))
}

/// 注册新快捷键并持久化；失败时恢复旧快捷键并返回 SHORTCUT_CONFLICT。
#[tauri::command]
pub async fn system_register_shortcut(
    app: AppHandle,
    accelerator: String,
) -> Result<ShortcutStatus, AppError> {
    windows::shortcut::register(&app, &accelerator)?;
    let state = app.state::<AppState>();
    state.update_config(|config| config.quick_capture_shortcut = accelerator.trim().to_string())?;
    Ok(windows::shortcut::status(&app))
}

#[tauri::command]
pub async fn system_unregister_shortcut(app: AppHandle) -> Result<(), AppError> {
    windows::shortcut::unregister(&app)
}

/// 同步前 flush 快速窗口。主窗口由前端先行 flush。
#[tauri::command]
pub async fn system_flush_quick_window(
    _caller: SyncMainWindow,
    app: AppHandle,
    workspace_id: Option<String>,
) -> Result<bool, AppError> {
    if app.get_webview_window("quick-capture").is_none() {
        return Ok(true);
    }
    let state = app.state::<AppState>();
    let workspace_id = workspace_id.or_else(|| state.current_workspace_id());
    let generation = state.sync_flush.begin(workspace_id);
    if let Some(window) = app.get_webview_window("quick-capture") {
        let _ = window.emit("quicknote-request-sync-flush", generation);
    }
    let handle = app.clone();
    let success = tauri::async_runtime::spawn_blocking(move || {
        handle
            .state::<AppState>()
            .sync_flush
            .wait(generation, Duration::from_secs(8))
    })
    .await
    .map_err(|error| AppError::internal("等待快速窗口保存失败").with_details(error.to_string()))?;
    if !success {
        log::warn!("快速窗口未能在同步前完成保存");
    }
    Ok(success)
}

#[tauri::command]
pub fn system_sync_flush_ready(
    app: AppHandle,
    generation: u64,
    success: bool,
    message: Option<String>,
) -> Result<(), AppError> {
    app.state::<AppState>().sync_flush.ack(generation, success);
    if !success {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.emit(
                "quicknote-sync-flush-failed",
                message.unwrap_or_else(|| "快速窗口保存失败，已取消同步".to_string()),
            );
        }
    }
    Ok(())
}

/// 明确退出命令：先请求所有窗口 flush，全部成功后才真正退出。
#[tauri::command]
pub fn system_quit(app: AppHandle) -> Result<(), AppError> {
    log::info!("用户请求退出 QuickNote");
    windows::request_quit(&app);
    Ok(())
}

#[tauri::command]
pub fn system_request_quit(app: AppHandle) -> Result<(), AppError> {
    windows::request_quit(&app);
    Ok(())
}

#[tauri::command]
pub fn system_quit_ready(
    app: AppHandle,
    window: WebviewWindow,
    generation: u64,
    success: bool,
    message: Option<String>,
) -> Result<(), AppError> {
    windows::quit_ready(&app, generation, window.label(), success, message);
    Ok(())
}

/// 只允许 http / https / mailto，校验后再交给系统默认程序。
#[tauri::command]
pub async fn system_open_url(url: String) -> Result<(), AppError> {
    validate_external_url(&url)?;
    tauri::async_runtime::spawn_blocking(move || open::that(&url))
        .await
        .map_err(|error| AppError::internal("打开链接任务失败").with_details(error.to_string()))?
        .map_err(|error| {
            AppError::new(ErrorCode::IoError, "无法打开链接").with_details(error.to_string())
        })
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenWorkspaceAttachment {
    workspace_id: String,
    expected_workspace_root: String,
    source_relative_path: String,
    relative_path: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickWorkspaceAttachment {
    workspace_id: String,
    expected_workspace_root: String,
    source_relative_path: String,
}

fn attachment_workspace_root(
    state: &AppState,
    id: &str,
    expected: &str,
) -> Result<WorkspaceRoot, AppError> {
    if id.trim().is_empty() || expected.trim().is_empty() {
        return Err(AppError::invalid_argument("缺少笔记的工作区信息"));
    }
    let root = state.workspace_root_by_id(id)?;
    super::notes::ensure_expected_root(root.path(), Some(expected))
        .map_err(|_| attachment_workspace_changed())?;
    Ok(root)
}

fn attachment_workspace_changed() -> AppError {
    AppError::new(
        ErrorCode::WorkspaceInvalid,
        "工作区目录已变更，请重新打开笔记",
    )
}

/// Select an existing attachment to link to, without copying or opening it.
#[tauri::command]
pub async fn system_pick_workspace_attachment(
    app: AppHandle,
    window: WebviewWindow,
    input: PickWorkspaceAttachment,
) -> Result<Option<String>, AppError> {
    run_blocking("选择工作区链接附件", move || {
        let state = app.state::<AppState>();
        let root =
            attachment_workspace_root(&state, &input.workspace_id, &input.expected_workspace_root)?;
        let identity = directory_identity(root.path())?;
        let directory = workspace_attachment_source_directory(&root, &input.source_relative_path)?;
        let Some(selected) =
            pick_attachment_path(&app, &window, &directory, "选择要链接的工作区文件")?
        else {
            return Ok(None);
        };
        let current_root = || {
            let current = attachment_workspace_root(
                &state,
                &input.workspace_id,
                &input.expected_workspace_root,
            )?;
            if current.path() != root.path() || directory_identity(current.path())? != identity {
                return Err(attachment_workspace_changed());
            }
            Ok(current)
        };
        let relative =
            picked_workspace_attachment(&current_root()?, &input.source_relative_path, &selected)?;
        current_root()?;
        Ok(Some(relative))
    })
    .await
}

fn pick_attachment_path(
    app: &AppHandle,
    window: &WebviewWindow,
    directory: &Path,
    title: &str,
) -> Result<Option<PathBuf>, AppError> {
    app.dialog()
        .file()
        .set_title(title)
        .set_directory(display_path(directory))
        .set_parent(window)
        .add_filter("可链接的附件", &OPEN_ATTACHMENT_EXTENSIONS)
        .blocking_pick_file()
        .map(|selected| {
            selected
                .into_path()
                .map_err(|_| AppError::invalid_argument("请选择本地附件文件"))
        })
        .transpose()
}

#[tauri::command]
pub async fn system_open_workspace_attachment(
    app: AppHandle,
    input: OpenWorkspaceAttachment,
) -> Result<(), AppError> {
    run_blocking("打开工作区链接附件", move || {
        let state = app.state::<AppState>();
        let root =
            attachment_workspace_root(&state, &input.workspace_id, &input.expected_workspace_root)?;
        let attachment =
            prepare_workspace_attachment(&root, &input.source_relative_path, &input.relative_path)?;
        if state.workspace_root_by_id(&input.workspace_id)?.path() != root.path() {
            return Err(attachment_workspace_changed());
        }
        handoff_attachment(attachment)
    })
    .await
}

#[derive(serde::Serialize)]
pub struct ExternalAttachmentLink {
    href: String,
    label: String,
}

fn external_attachment_document(
    state: &AppState,
    id: &str,
    window_label: &str,
) -> Result<ExternalDoc, AppError> {
    if state.quit.is_active() {
        return Err(AppError::invalid_argument("程序正在退出，已取消附件操作"));
    }
    state.external_doc_for_window(id, window_label)
}

fn ensure_external_attachment_session(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    previous: &ExternalDoc,
) -> Result<(), AppError> {
    let current = external_attachment_document(state, id, &previous.window_label)?;
    if current.path != previous.path
        || current.parent_identity != previous.parent_identity
        || app.get_webview_window(&previous.window_label).is_none()
    {
        return Err(AppError::invalid_argument(
            "外部文档会话已变化，请重新选择附件",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn external_pick_attachment(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<Option<ExternalAttachmentLink>, AppError> {
    run_blocking("选择外部文档链接附件", move || {
        let state = app.state::<AppState>();
        let document = external_attachment_document(&state, &id, window.label())?;
        let directory = {
            let (root, _guards) = external_asset_root(&document)?;
            root.path().to_path_buf()
        };
        let Some(selected) =
            pick_attachment_path(&app, &window, &directory, "选择要链接的外部附件")?
        else {
            return Ok(None);
        };
        ensure_external_attachment_session(&app, &state, &id, &document)?;
        let (href, label) = picked_external_attachment(&document, &selected)?;
        ensure_external_attachment_session(&app, &state, &id, &document)?;
        Ok(Some(ExternalAttachmentLink { href, label }))
    })
    .await
}

#[tauri::command]
pub async fn external_open_attachment(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    href: String,
) -> Result<(), AppError> {
    run_blocking("打开外部文档链接附件", move || {
        let state = app.state::<AppState>();
        let document = external_attachment_document(&state, &id, window.label())?;
        let attachment = prepare_external_attachment_link(&document, &href)?;
        ensure_external_attachment_session(&app, &state, &id, &document)?;
        handoff_attachment(attachment)
    })
    .await
}

fn handoff_attachment(attachment: WorkspaceAttachment) -> Result<(), AppError> {
    open_verified_local_path(&attachment.path).map_err(|error| {
        AppError::new(ErrorCode::IoError, "无法用系统默认程序打开链接文件")
            .with_details(error.to_string())
    })
}

#[cfg(windows)]
pub(super) fn open_verified_local_path(path: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows_sys::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let file = Path::new(&display_path(path))
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let verb = [b'o' as u16, b'p' as u16, b'e' as u16, b'n' as u16, 0];
    let mut request = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        lpVerb: verb.as_ptr(),
        lpFile: file.as_ptr(),
        nShow: SW_SHOWNORMAL,
        ..Default::default()
    };

    // Shell extensions may require an STA. The worker has no message loop, so
    // complete the handoff synchronously while the verified paths are guarded.
    let result = unsafe {
        CoInitializeEx(
            std::ptr::null(),
            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
        )
    };
    if result < 0 {
        return Err(std::io::Error::from_raw_os_error(result));
    }
    // Both strings are NUL-terminated and remain valid for the duration of the call.
    let opened = unsafe { ShellExecuteExW(&mut request) };
    let result = if opened == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    };
    // Every successful COM initialization is paired on this same worker.
    unsafe { CoUninitialize() };
    result
}

#[cfg(not(windows))]
pub(super) fn open_verified_local_path(path: &Path) -> std::io::Result<()> {
    open::that(path)
}

#[cfg(windows)]
pub(super) fn reveal_verified_local_path(path: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Com::{
        CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED,
        COINIT_DISABLE_OLE1DDE,
    };
    use windows_sys::Win32::UI::Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName};

    let file = Path::new(&display_path(path))
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    // Native item IDs avoid command-line quoting/escaping for spaces, commas
    // and Chinese file names. This selects the note without opening its editor.
    let initialized = unsafe {
        CoInitializeEx(
            std::ptr::null(),
            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
        )
    };
    if initialized < 0 {
        return Err(std::io::Error::from_raw_os_error(initialized));
    }
    let mut item = std::ptr::null_mut();
    let parsed = unsafe {
        SHParseDisplayName(
            file.as_ptr(),
            std::ptr::null_mut(),
            &mut item,
            0,
            std::ptr::null_mut(),
        )
    };
    let result = if parsed < 0 {
        parsed
    } else {
        // A zero item count means select this absolute item in its parent.
        unsafe { SHOpenFolderAndSelectItems(item, 0, std::ptr::null(), 0) }
    };
    unsafe {
        CoTaskMemFree(item.cast());
        CoUninitialize();
    }
    if result < 0 {
        Err(std::io::Error::from_raw_os_error(result))
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
pub(super) fn reveal_verified_local_path(path: &Path) -> std::io::Result<()> {
    open_verified_local_path(
        path.parent().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::InvalidInput, "笔记缺少父目录")
        })?,
    )
}

/// 打开 Windows“默认应用”设置页，由用户自行选择 .md / .markdown 的处理程序。
/// 固定 URI，不接受外部输入。
#[tauri::command]
pub async fn system_open_default_apps() -> Result<(), AppError> {
    tauri::async_runtime::spawn_blocking(|| open::that("ms-settings:defaultapps"))
        .await
        .map_err(|error| AppError::internal("打开系统设置失败").with_details(error.to_string()))?
        .map_err(|error| {
            AppError::new(ErrorCode::IoError, "无法打开系统默认应用设置")
                .with_details(error.to_string())
        })
}

/// 是否仍需要提示用户选择默认应用（用户可跳过）。
#[tauri::command]
pub fn system_default_apps_prompt(state: State<'_, AppState>) -> bool {
    !cfg!(feature = "portable")
        && !crate::services::ui_state::load(&state.data_dir).default_apps_prompt_dismissed
}

/// 用户选择“不再提示”，只写入本机 UI 状态。
#[tauri::command]
pub fn system_dismiss_default_apps_prompt(state: State<'_, AppState>) -> Result<(), AppError> {
    let mut ui_state = crate::services::ui_state::load(&state.data_dir);
    ui_state.default_apps_prompt_dismissed = true;
    crate::services::ui_state::save(&state.data_dir, &ui_state)
}

fn validate_zoom(factor: f64) -> Result<(), AppError> {
    if !factor.is_finite() || !(0.5..=3.0).contains(&factor) {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "缩放比例必须在 0.5–3.0 之间",
        ));
    }
    Ok(())
}

// A zoom change and persistence of its result are one ordered operation. The
// command may be called while an earlier one is still running on the UI thread.
static WINDOW_ZOOM_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[cfg(windows)]
async fn apply_window_zoom(window: &WebviewWindow, factor: f64) -> Result<Option<f64>, AppError> {
    let (complete, result) = tokio::sync::oneshot::channel();
    window
        .with_webview(move |webview| {
            let controller = webview.controller();
            let mut previous = 1.0;
            // SAFETY: Tauri runs this closure on the WebView2 controller's UI
            // thread. The output pointer references a live writable f64.
            let outcome = unsafe {
                controller
                    .ZoomFactor(&mut previous)
                    .and_then(|_| controller.SetZoomFactor(factor))
            };
            let _ = complete.send(outcome.map(|_| Some(previous)).map_err(|error| {
                AppError::internal("设置缩放失败").with_details(error.to_string())
            }));
        })
        .map_err(|error| AppError::internal("无法访问窗口缩放").with_details(error.to_string()))?;
    result
        .await
        .map_err(|_| AppError::internal("窗口已关闭，未能设置缩放"))?
}

#[cfg(not(windows))]
async fn apply_window_zoom(window: &WebviewWindow, factor: f64) -> Result<Option<f64>, AppError> {
    window
        .set_zoom(factor)
        .map_err(|error| AppError::internal("设置缩放失败").with_details(error.to_string()))?;
    Ok(None)
}

async fn save_window_zoom<F, Applied>(
    percent: u32,
    saved_percent: u32,
    apply: F,
    save: impl FnOnce(u32) -> Result<(), AppError>,
) -> Result<(), AppError>
where
    F: Fn(f64) -> Applied,
    Applied: Future<Output = Result<Option<f64>, AppError>>,
{
    let previous = apply(f64::from(percent) / 100.0).await?;
    if percent == saved_percent {
        return Ok(());
    }
    if let Err(error) = save(percent) {
        let fallback = if (50..=300).contains(&saved_percent) {
            saved_percent
        } else {
            DEFAULT_WINDOW_ZOOM
        };
        if let Err(rollback) = apply(previous.unwrap_or(f64::from(fallback) / 100.0)).await {
            log::warn!("恢复窗口缩放失败：{rollback}");
        }
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
pub async fn system_set_zoom(
    state: State<'_, AppState>,
    window: WebviewWindow,
    factor: f64,
    persist: Option<bool>,
) -> Result<(), AppError> {
    validate_zoom(factor)?;
    let _ordered = WINDOW_ZOOM_LOCK.lock().await;
    if !persist.unwrap_or(false) {
        return apply_window_zoom(&window, factor).await.map(|_| ());
    }
    if window.label() != "main" || state.quit.is_active() {
        return Err(AppError::invalid_argument("当前无法保存主窗口的缩放设置"));
    }

    let percent = (factor * 100.0).round() as u32;
    save_window_zoom(
        percent,
        state.current_config().window_zoom,
        |next| apply_window_zoom(&window, next),
        |next| {
            state
                .update_config(|config| config.window_zoom = next)
                .map(|_| ())
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_and_rejects_zoom_values() {
        assert!(validate_zoom(0.5).is_ok());
        assert!(validate_zoom(3.0).is_ok());
        assert!(validate_zoom(1.0).is_ok());
        assert!(validate_zoom(1.25).is_ok());
        assert!(validate_zoom(2.0).is_ok());
        assert!(validate_zoom(0.4).is_err());
        assert!(validate_zoom(3.1).is_err());
        assert!(validate_zoom(f64::NAN).is_err());
    }

    #[test]
    fn legacy_config_defaults_main_window_zoom_and_keeps_editor_font() {
        let mut config: crate::domain::dto::AppConfig =
            serde_json::from_str(r#"{"editorFontSize":19}"#).unwrap();
        assert_eq!(config.window_zoom, DEFAULT_WINDOW_ZOOM);
        config.window_zoom = 130;
        let recovered: crate::domain::dto::AppConfig =
            serde_json::from_str(&serde_json::to_string(&config).unwrap()).unwrap();
        assert_eq!(recovered.window_zoom, 130);
        assert_eq!(recovered.editor_font_size, 19);
    }

    #[test]
    fn native_zoom_failure_does_not_save_the_requested_percent() {
        let error = tauri::async_runtime::block_on(save_window_zoom(
            130,
            100,
            |_| std::future::ready(Err(AppError::internal("native fixture"))),
            |_| panic!("must not persist a failed zoom"),
        ))
        .unwrap_err();
        assert_eq!(error.message, "native fixture");
    }

    #[test]
    fn config_save_failure_restores_the_exact_previous_native_zoom() {
        let applied = std::cell::RefCell::new(Vec::new());
        let error = tauri::async_runtime::block_on(save_window_zoom(
            130,
            100,
            |factor| {
                applied.borrow_mut().push(factor);
                std::future::ready(Ok(Some(1.15)))
            },
            |percent| {
                assert_eq!(percent, 130);
                assert_eq!(*applied.borrow(), [1.3]);
                Err(AppError::internal("save fixture"))
            },
        ))
        .unwrap_err();
        assert_eq!(error.message, "save fixture");
        assert_eq!(*applied.borrow(), [1.3, 1.15]);
    }
}
