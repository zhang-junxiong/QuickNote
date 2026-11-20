mod commands;
mod domain;
mod filesystem;
mod git;
mod logging;
mod security;
mod services;
mod state;
mod windows;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // 单实例插件必须最先注册，避免多个 WebView2 争用同一用户数据目录。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            log::info!("检测到第二个实例，聚焦主窗口");
            windows::show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            if let Err(error) = logging::init(&handle) {
                eprintln!("日志初始化失败：{error}");
            }
            log::info!("QuickNote 正在启动");
            let state = state::AppState::initialize(&handle)?;
            app.manage(state);
            log::info!("基础设施初始化完成");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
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
            commands::git::git_get_status,
            commands::git::git_configure_remote,
            commands::git::git_test_remote,
            commands::git::sync_preview,
            commands::git::sync_execute,
            commands::git::sync_cancel,
            commands::system::system_health_check,
            commands::system::system_show_main_window,
            commands::system::system_show_quick_window,
            commands::system::system_register_shortcut,
            commands::system::system_unregister_shortcut,
            commands::system::system_quit,
        ])
        .run(tauri::generate_context!())
        .expect("QuickNote 启动失败");
}
