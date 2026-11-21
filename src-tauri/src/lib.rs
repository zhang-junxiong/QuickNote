mod cloud;
mod commands;
mod domain;
mod filesystem;
mod git;
mod logging;
mod security;
mod services;
mod state;
mod windows;

use tauri::http::{Response, StatusCode};
use tauri::{Emitter, Manager};

use crate::domain::error::ErrorCode;
use crate::security::assets::{mime_for, parse_asset_query, resolve_asset};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 单实例插件必须最先注册，避免多个 WebView2 争用同一用户数据目录。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            log::info!("检测到第二个实例，聚焦主窗口");
            windows::show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        let handle = app.clone();
                        tauri::async_runtime::spawn(async move {
                            windows::show_quick_capture(&handle);
                        });
                    }
                })
                .build(),
        )
        .register_asynchronous_uri_scheme_protocol("qnasset", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let query = request.uri().query().map(|value| value.to_string());
            let state = app.state::<state::AppState>();
            let root = match state.workspace_root() {
                Ok(root) => root,
                Err(error) => {
                    responder.respond(asset_error_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        &error.message,
                    ));
                    return;
                }
            };
            let asset_request = match parse_asset_query(query.as_deref()) {
                Ok(request) => request,
                Err(error) => {
                    responder.respond(asset_error_response(
                        StatusCode::BAD_REQUEST,
                        &error.message,
                    ));
                    return;
                }
            };
            let full = match resolve_asset(&root, &asset_request.note, &asset_request.src) {
                Ok(path) => path,
                Err(error) => {
                    let status = match error.code {
                        ErrorCode::AssetNotFound => StatusCode::NOT_FOUND,
                        ErrorCode::PathOutsideWorkspace
                        | ErrorCode::InvalidPath
                        | ErrorCode::UnsupportedFileType => StatusCode::FORBIDDEN,
                        _ => StatusCode::INTERNAL_SERVER_ERROR,
                    };
                    responder.respond(asset_error_response(status, &error.message));
                    return;
                }
            };
            match std::fs::read(&full) {
                Ok(bytes) => {
                    let mut builder = Response::builder()
                        .status(StatusCode::OK)
                        .header("Content-Type", mime_for(&full))
                        .header("Cache-Control", "no-store")
                        .header("X-Content-Type-Options", "nosniff");
                    if mime_for(&full) == "image/svg+xml" {
                        builder = builder.header(
                            "Content-Security-Policy",
                            "default-src 'none'; style-src 'unsafe-inline'",
                        );
                    }
                    match builder.body(bytes) {
                        Ok(response) => responder.respond(response),
                        Err(_) => responder.respond(asset_error_response(
                            StatusCode::INTERNAL_SERVER_ERROR,
                            "图片响应构建失败",
                        )),
                    }
                }
                Err(error) => responder.respond(asset_error_response(
                    StatusCode::NOT_FOUND,
                    &format!("读取图片失败：{error}"),
                )),
            }
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                let files: Vec<String> = paths
                    .iter()
                    .map(|path| path.to_string_lossy().to_string())
                    .collect();
                let _ = window.emit("quicknote-file-drop", files);
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            if let Err(error) = logging::init(&handle) {
                eprintln!("日志初始化失败：{error}");
            }
            log::info!("QuickNote 正在启动");
            let state = state::AppState::initialize(&handle)?;
            app.manage(state);
            log::info!("基础设施初始化完成");

            if let Err(error) = windows::setup_tray(&handle) {
                log::error!("系统托盘初始化失败：{error}");
            }
            if let Err(error) = windows::shortcut::register_configured(&handle) {
                // 启动注册失败不阻止应用启动；主窗口会通过 system_shortcut_status 提示冲突。
                log::warn!("启动注册全局快捷键失败：{error}");
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::assets::asset_import_file,
            commands::assets::asset_save_clipboard_image,
            commands::assets::asset_stat,
            commands::cloud::cloud_list_providers,
            commands::cloud::cloud_begin_github_login,
            commands::cloud::cloud_poll_github_login,
            commands::cloud::cloud_cancel_github_login,
            commands::cloud::cloud_list_accounts,
            commands::cloud::cloud_logout_account,
            commands::cloud::cloud_list_repositories,
            commands::cloud::cloud_list_organizations,
            commands::cloud::cloud_create_repository,
            commands::cloud::cloud_bind_workspace,
            commands::cloud::cloud_get_binding,
            commands::cloud::cloud_binding_status,
            commands::cloud::cloud_unbind_workspace,
            commands::config::config_get,
            commands::config::config_update,
            commands::workspace::workspace_get_status,
            commands::workspace::workspace_inspect_root,
            commands::workspace::workspace_select_root,
            commands::workspace::workspace_set_root,
            commands::workspace::workspace_change_root,
            commands::workspace::workspace_scan,
            commands::notes::note_list,
            commands::notes::note_read,
            commands::notes::note_create,
            commands::notes::note_write,
            commands::notes::note_rename,
            commands::notes::note_move,
            commands::notes::note_trash,
            commands::notes::note_restore,
            commands::notes::trash_list,
            commands::notes::note_stat,
            commands::notes::note_mark_opened,
            commands::notes::note_set_pinned,
            commands::notes::recovery_put,
            commands::notes::recovery_get,
            commands::notes::recovery_list,
            commands::notes::recovery_delete,
            commands::search::search_query,
            commands::search::search_rebuild_index,
            commands::security::security_credential_status,
            commands::security::security_credential_set,
            commands::security::security_credential_delete,
            commands::git::git_get_status,
            commands::git::git_configure_remote,
            commands::git::git_test_remote,
            commands::git::git_disconnect_remote,
            commands::git::sync_clone_repository,
            commands::sync::sync_get_status,
            commands::sync::sync_preview,
            commands::sync::sync_execute,
            commands::sync::sync_cancel,
            commands::sync::sync_get_history,
            commands::sync::sync_conflict_detail,
            commands::sync::sync_resolve_conflict,
            commands::sync::sync_clear_resolutions,
            commands::system::system_health_check,
            commands::system::system_show_main_window,
            commands::system::system_hide_main_window,
            commands::system::system_show_quick_window,
            commands::system::system_close_quick_window,
            commands::system::system_shortcut_status,
            commands::system::system_register_shortcut,
            commands::system::system_unregister_shortcut,
            commands::system::system_open_url,
            commands::system::system_set_zoom,
            commands::system::system_quit,
            commands::system::system_request_quit,
            commands::system::system_quit_ready,
            commands::system::system_flush_quick_window,
            commands::system::system_sync_flush_ready,
        ])
        .run(tauri::generate_context!())
        .expect("QuickNote 启动失败");
}

fn asset_error_response(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Cache-Control", "no-store")
        .body(message.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}
