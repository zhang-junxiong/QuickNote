#[cfg(windows)]
mod agent_protocol;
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

use crate::domain::error::{AppError, ErrorCode};
use crate::security::assets::{
    mime_for, parse_asset_protocol_query, read_asset, read_external_raster, AssetQuery,
};

// The main webview consumes file requests even while hidden. Only a plain launch
// should raise it before the consumer knows which window owns the document.
fn handle_launch(app: &tauri::AppHandle, args: &[String], cwd: &std::path::Path) {
    let parsed = services::open_files::parse_args(args, cwd);
    if !parsed.rejected.is_empty() {
        log::warn!("忽略无法打开的文件参数：{} 个", parsed.rejected.len());
    }
    if parsed.files.is_empty() {
        windows::show_main_window(app);
        return;
    }
    app.state::<state::AppState>()
        .queue_open_files(parsed.files);
    // On cold start the main webview also drains once after registering its listener.
    if let Err(error) = app.emit("quicknote-open-files", ()) {
        log::warn!("通知主窗口打开文档失败：{error}");
        windows::show_main_window(app);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 单实例插件必须最先注册，避免多个 WebView2 争用同一用户数据目录。
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            handle_launch(
                app,
                argv.get(1..).unwrap_or_default(),
                std::path::Path::new(&cwd),
            );
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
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
            let state = ctx.app_handle().state::<state::AppState>();
            let label = ctx.webview_label();
            let asset_request = match parse_asset_protocol_query(request.uri().query()) {
                Ok(AssetQuery::Workspace(request)) if !label.starts_with("external-") => request,
                Ok(AssetQuery::Workspace(_)) => {
                    responder.respond(asset_error_response(
                        StatusCode::FORBIDDEN,
                        "外部文档窗口只能预览本会话的图片",
                    ));
                    return;
                }
                Ok(AssetQuery::External { document_id, src }) => {
                    let document = match state.external_doc_for_window(&document_id, label) {
                        Ok(document) => document,
                        Err(error) => {
                            responder.respond(asset_error_response(
                                StatusCode::FORBIDDEN,
                                &error.message,
                            ));
                            return;
                        }
                    };
                    tauri::async_runtime::spawn_blocking(move || {
                        let response = match read_external_raster(&document, &src) {
                            Ok(image) => asset_image_response(image.mime, image.bytes),
                            Err(error) => asset_read_error_response(&error),
                        };
                        responder.respond(response);
                    });
                    return;
                }
                Err(error) => {
                    responder.respond(asset_error_response(
                        StatusCode::BAD_REQUEST,
                        &error.message,
                    ));
                    return;
                }
            };
            let root = match state.workspace_root_for(asset_request.workspace_id.as_deref()) {
                Ok(root) => root,
                Err(error) => {
                    responder.respond(asset_error_response(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        &error.message,
                    ));
                    return;
                }
            };
            let (full, bytes) = match read_asset(&root, &asset_request) {
                Ok(asset) => asset,
                Err(error) => {
                    responder.respond(asset_read_error_response(&error));
                    return;
                }
            };
            responder.respond(asset_image_response(mime_for(&full), bytes));
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position }) =
                event
            {
                if window.label().starts_with("external-") {
                    commands::assets::stage_external_image_drop(
                        window.app_handle(),
                        window.label(),
                        paths,
                        position.x,
                        position.y,
                    );
                    return;
                }
                if window.label() == "main"
                    && paths.iter().any(|path| {
                        let ext = path
                            .extension()
                            .and_then(|value| value.to_str())
                            .unwrap_or("")
                            .to_ascii_lowercase();
                        !security::assets::is_allowed_image_extension(&ext)
                    })
                {
                    commands::note_files::stage(window.app_handle(), paths, position.x, position.y);
                    return;
                }
                let files: Vec<String> = paths
                    .iter()
                    .map(|path| path.to_string_lossy().to_string())
                    .collect();
                let _ = window.emit("quicknote-file-drop", files);
            }
            if let tauri::WindowEvent::Destroyed = event {
                if window.label().starts_with("reader-") {
                    if let Some(readers) = window.try_state::<commands::notes::tree::Readers>() {
                        readers.close(window.label());
                    }
                }
                if window.label() == "main" {
                    if let Some(state) = window.try_state::<state::AppState>() {
                        state.vault.shutdown();
                    }
                }
                if window.label().starts_with("external-") {
                    if let Some(picks) = window
                        .app_handle()
                        .try_state::<commands::assets::ExternalImagePickState>()
                    {
                        picks.forget_window(window.label());
                    }
                }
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
            app.manage(commands::notes::tree::Readers::default());
            app.manage(commands::updater::UpdateState::default());
            app.manage(commands::note_files::Drops::default());
            app.manage(commands::assets::ImagePickState::default());
            app.manage(commands::assets::ExternalImagePickState::default());
            app.manage(commands::open_files::WorkspaceRelativeLinkPreviews::default());
            let cold_args: Vec<String> = std::env::args().skip(1).collect();
            handle_launch(
                &handle,
                &cold_args,
                &std::env::current_dir().unwrap_or_default(),
            );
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
            commands::vault::vault_status,
            commands::vault::vault_create,
            commands::vault::vault_unlock,
            commands::vault::vault_lock,
            commands::vault::vault_touch,
            commands::vault::vault_read,
            commands::vault::vault_reveal,
            commands::vault::vault_copy,
            commands::vault::vault_upsert,
            commands::vault::vault_delete,
            commands::ai::ai_status,
            commands::ai::brief::ai_brief_plan,
            commands::ai::brief::ai_brief_generate,
            commands::ai::ai_save_settings,
            commands::ai::ai_pick_scope_folder,
            commands::ai::ai_set_key,
            commands::ai::ai_delete_key,
            commands::ai::ai_cancel,
            commands::ai::ai_organize_preview,
            commands::ai::ai_organize_apply,
            commands::ai::ai_organize_resume,
            commands::ai::ai_organize_discard,
            commands::ai::ai_organize_history,
            commands::ai::ai_organize_undo_preview,
            commands::ai::ai_organize_undo,
            commands::ai::ai_wiki_preview,
            commands::ai::ai_search_local,
            commands::ai::ai_index_plan,
            commands::ai::ai_index_rebuild,
            commands::ai::ai_answer,
            commands::ai::ai_validate_evidence,
            commands::ai::ai_history,
            commands::ai::ai_clear_local,
            commands::portable_note::portable_note_preview,
            commands::portable_note::portable_note_save,
            commands::portable_note::portable_selection_preview,
            commands::portable_note::portable_selection_save,
            commands::note_files::note_attachment_drop,
            commands::assets::asset_import_file,
            commands::assets::asset_pick_images,
            commands::assets::asset_finish_image_pick,
            commands::assets::external_pick_images,
            commands::assets::external_prepare_pasted_image,
            commands::assets::external_finish_image_pick,
            commands::assets::asset_save_clipboard_image,
            commands::assets::asset_stat,
            commands::cloud::cloud_list_providers,
            commands::cloud::cloud_add_gitee_account,
            commands::cloud::cloud_begin_github_login,
            commands::cloud::cloud_poll_github_login,
            commands::cloud::cloud_cancel_github_login,
            commands::cloud::cloud_list_accounts,
            commands::cloud::cloud_logout_account,
            commands::cloud::cloud_list_repositories,
            commands::cloud::cloud_repository_choices,
            commands::cloud::cloud_list_organizations,
            commands::cloud::cloud_create_repository,
            commands::cloud::cloud_bind_workspace,
            commands::cloud::cloud_get_binding,
            commands::cloud::cloud_binding_status,
            commands::cloud::cloud_unbind_workspace,
            commands::config::config_get,
            commands::config::config_update,
            commands::document_export::document_save_markdown_copy,
            commands::document_export::document_export_html,
            commands::document_export::document_export_docx,
            commands::document_export::document_export_image,
            commands::document_export::external_document_export_image,
            commands::pdf_export::pdf_export,
            commands::pdf_export::document_print,
            commands::workspace::workspace_get_status,
            commands::workspace::workspace_list,
            commands::workspace::workspace_inspect_root,
            commands::workspace::workspace_select_root,
            commands::workspace::workspace_add_root,
            commands::workspace::workspace_set_root,
            commands::workspace::workspace_change_root,
            commands::workspace::workspace_switch,
            commands::workspace::workspace_relocate,
            commands::workspace::workspace_remove,
            commands::workspace::workspace_delete_preview,
            commands::workspace::workspace_delete_permanently,
            commands::workspace::workspace_legacy_pending,
            commands::workspace::workspace_legacy_claim,
            commands::workspace::workspace_legacy_ignore,
            commands::workspace::workspace_scan,
            commands::workspace::workspace_resolve_file,
            commands::wiki::wiki_list,
            commands::wiki::wiki_folders,
            commands::wiki::wiki_configure,
            commands::wiki::wiki_documents,
            commands::wiki::wiki_read,
            commands::wiki::wiki_save,
            commands::wiki::wiki_preview,
            commands::wiki::wiki_preview_restore,
            commands::wiki::wiki_publish,
            commands::wiki::wiki_discard,
            commands::wiki::wiki_history,
            commands::wiki::wiki_recover,
            commands::open_files::open_files_take,
            commands::open_files::open_note_links_take,
            commands::open_files::external_open,
            commands::open_files::external_open_link,
            commands::open_files::workspace_prepare_relative_link,
            commands::open_files::workspace_confirm_relative_link,
            commands::open_files::external_take_anchor,
            commands::open_files::external_take_reading_actions,
            commands::open_files::external_traverse_reading,
            commands::open_files::external_read,
            commands::open_files::external_write,
            commands::open_files::external_close,
            commands::open_files::external_close_window,
            commands::open_files::external_import,
            commands::open_files::external_import_preview,
            commands::agent::agent_status,
            commands::agent::agent_enable,
            commands::agent::agent_revoke,
            commands::obsidian::obsidian_preview,
            commands::obsidian::obsidian_destination,
            commands::obsidian::obsidian_import,
            commands::backup::backup_pick_output,
            commands::backup::backup_pick_archive,
            commands::backup::backup_pick_target,
            commands::backup::backup_preview,
            commands::backup::backup_create,
            commands::backup::backup_inspect,
            commands::backup::backup_restore,
            commands::notes::note_list,
            commands::notes::note_read,
            commands::notes::note_preview_prefix,
            commands::notes::note_reveal,
            commands::notes::tree::folder_show,
            commands::notes::tree::attachments::attachment_catalog,
            commands::notes::tree::attachments::attachment_reveal,
            commands::notes::tree::attachments::attachment_recycle_preview,
            commands::notes::tree::attachments::attachment_recycle,
            commands::notes::tree::folder_recycle_preview,
            commands::notes::tree::folder_recycle,
            commands::notes::tree::note_open_reader,
            commands::notes::tree::reader_load,
            commands::note_templates::note_templates_list,
            commands::note_templates::note_template_read,
            commands::note_templates::note_templates_open_folder,
            commands::note_templates::note_snippets_list,
            commands::note_templates::note_snippet_read,
            commands::note_templates::note_snippets_open_folder,
            commands::notes::folder_create,
            commands::notes::note_create,
            commands::notes::note_prepare_link_target,
            commands::notes::note_create_link_target,
            commands::notes::note_daily,
            commands::notes::note_duplicate,
            commands::notes::note_write,
            commands::notes::note_history_list,
            commands::notes::note_history_read,
            commands::notes::note_rename,
            commands::notes::note_move,
            commands::notes::organize::note_organize_snapshot,
            commands::notes::organize::note_organize_apply,
            commands::notes::note_trash,
            commands::notes::note_restore,
            commands::notes::trash_list,
            commands::notes::trash_empty,
            commands::notes::note_stat,
            commands::notes::note_mark_opened,
            commands::notes::note_set_pinned,
            commands::notes::recovery_put,
            commands::notes::recovery_get,
            commands::notes::recovery_list,
            commands::notes::recovery_delete,
            commands::search::search_query,
            commands::search::screenshot_search,
            commands::search::search_rebuild_index,
            commands::security::security_credential_status,
            commands::security::security_credential_set,
            commands::security::security_credential_delete,
            commands::git::git_get_status,
            commands::git::git_configure_remote,
            commands::git::git_test_remote,
            commands::git::git_disconnect_remote,
            commands::git::sync_clone_repository,
            commands::git::cloud_copy_cloned_binding,
            commands::sync::sync_set_mode,
            commands::sync::sync_get_scope,
            commands::sync::sync_set_scope,
            commands::sync::sync_local_overview,
            commands::sync::sync_get_status,
            commands::sync::sync_preview,
            commands::sync::sync_execute,
            commands::sync::sync_cancel,
            commands::sync::sync_get_history,
            commands::sync::sync_conflict_detail,
            commands::sync::sync_resolve_conflict,
            commands::sync::sync_clear_resolutions,
            commands::team_sync::team_sync_binding,
            commands::team_sync::team_sync_bind,
            commands::team_sync::team_sync_unbind,
            commands::team_sync::team_sync_preview,
            commands::team_sync::team_sync_execute,
            commands::system::system_health_check,
            commands::system::system_show_main_window,
            commands::system::system_hide_main_window,
            commands::system::system_show_quick_window,
            commands::system::system_close_quick_window,
            commands::system::system_shortcut_status,
            commands::system::system_register_shortcut,
            commands::system::system_unregister_shortcut,
            commands::system::system_open_url,
            commands::system::system_open_workspace_attachment,
            commands::system::system_pick_workspace_attachment,
            commands::system::external_open_attachment,
            commands::system::external_pick_attachment,
            commands::system::system_open_default_apps,
            commands::system::system_default_apps_prompt,
            commands::system::system_dismiss_default_apps_prompt,
            commands::system::system_set_zoom,
            commands::system::system_quit,
            commands::system::system_request_quit,
            commands::updater::updater_check,
            commands::updater::updater_install,
            commands::system::system_quit_ready,
            commands::system::system_flush_quick_window,
            commands::system::system_sync_flush_ready,
        ])
        .run(tauri::generate_context!())
        .expect("QuickNote 启动失败");
}

fn asset_image_response(mime: &str, bytes: Vec<u8>) -> Response<Vec<u8>> {
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header("Content-Type", mime)
        .header("Cache-Control", "no-store")
        .header("X-Content-Type-Options", "nosniff");
    if mime == "image/svg+xml" {
        builder = builder.header(
            "Content-Security-Policy",
            "default-src 'none'; style-src 'unsafe-inline'",
        );
    }
    builder.body(bytes).unwrap_or_else(|_| {
        asset_error_response(StatusCode::INTERNAL_SERVER_ERROR, "图片响应构建失败")
    })
}

fn asset_read_error_response(error: &AppError) -> Response<Vec<u8>> {
    let status = match error.code {
        ErrorCode::AssetNotFound => StatusCode::NOT_FOUND,
        ErrorCode::PathOutsideWorkspace
        | ErrorCode::InvalidPath
        | ErrorCode::UnsupportedFileType => StatusCode::FORBIDDEN,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    asset_error_response(status, &error.message)
}

fn asset_error_response(status: StatusCode, message: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Content-Type", "text/plain; charset=utf-8")
        .header("Cache-Control", "no-store")
        .body(message.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}
