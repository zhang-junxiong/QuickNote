use tauri::{AppHandle, Manager};

/// 显示并聚焦主窗口。窗口操作命令必须是 async 或调度到主线程，
/// 避免 Phase 0 中同步 command 创建窗口导致的死锁。
pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    } else {
        log::warn!("主窗口不存在，无法显示");
    }
}
