use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

use crate::state::{AppState, QuitAck};

pub mod shortcut;

pub const QUICK_CAPTURE_LABEL: &str = "quick-capture";
const QUIT_TIMEOUT: Duration = Duration::from_secs(8);
/// 快捷键可能被连续触发；窗口创建串行化，避免同一 label 并发 build。
static QUICK_CREATION_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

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

pub fn hide_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.hide();
    }
}

/// 呼出独立快速记录窗口。已存在则复用并聚焦，绝不重复创建。
pub fn show_quick_capture(app: &AppHandle) {
    let _guard = QUICK_CREATION_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit("quicknote-quick-focus", ());
        log::info!("复用已存在的快速记录窗口");
        return;
    }

    let result = tauri::WebviewWindowBuilder::new(
        app,
        QUICK_CAPTURE_LABEL,
        tauri::WebviewUrl::App("index.html#/quick-capture".into()),
    )
    .title("快速记录 — QuickNote")
    .inner_size(620.0, 540.0)
    .min_inner_size(440.0, 340.0)
    .resizable(true)
    .center()
    .focused(true)
    .build();

    match result {
        Ok(_) => log::info!("快速记录窗口已创建"),
        Err(error) => {
            log::error!("创建快速记录窗口失败：{error}");
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.emit(
                    "quicknote-window-error",
                    format!("无法打开快速记录窗口：{error}"),
                );
            }
        }
    }
}

pub fn close_quick_capture(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_LABEL) {
        if let Err(error) = window.destroy() {
            log::warn!("关闭快速记录窗口失败：{error}");
        }
    }
}

/// 向所有编辑窗口请求退出。窗口完成 flush 后调用 quit_ready。
pub fn request_quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    let labels: Vec<String> = ["main", QUICK_CAPTURE_LABEL]
        .iter()
        .filter(|label| app.get_webview_window(label).is_some())
        .map(|label| label.to_string())
        .collect();

    if labels.is_empty() {
        app.exit(0);
        return;
    }

    let Some(generation) = state.quit.begin(labels.clone()) else {
        log::info!("退出请求已在进行中，忽略重复触发");
        return;
    };

    log::info!("请求退出，等待窗口保存：{labels:?}");
    for label in &labels {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.emit("quicknote-request-quit", generation);
        }
    }

    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_TIMEOUT);
        let state = handle.state::<AppState>();
        if state.quit.timeout(generation) {
            log::warn!("退出协调超时，取消退出");
            show_main_window(&handle);
            if let Some(main) = handle.get_webview_window("main") {
                let _ = main.emit(
                    "quicknote-quit-blocked",
                    "退出超时：部分窗口未完成保存，已取消退出",
                );
            }
        }
    });
}

/// 单个窗口完成退出前保存后回报。全部成功才真正退出。
pub fn quit_ready(app: &AppHandle, label: &str, success: bool, message: Option<String>) {
    let state = app.state::<AppState>();
    match state.quit.ack(label, success) {
        QuitAck::Pending => {}
        QuitAck::AllReady => {
            log::info!("所有窗口已完成保存，退出 QuickNote");
            app.exit(0);
        }
        QuitAck::Blocked => {
            let detail = message
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| "保存失败，已取消退出".to_string());
            log::warn!("退出被阻止：{detail}");
            show_main_window(app);
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.emit("quicknote-quit-blocked", detail);
            }
        }
    }
}

fn spawn_show_quick(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        show_quick_capture(&handle);
    });
}

pub fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开 QuickNote", true, None::<&str>)?;
    let quick = MenuItem::with_id(app, "quick", "快速记录", true, None::<&str>)?;
    let sync = MenuItem::with_id(app, "sync", "同步中心", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出 QuickNote", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quick, &sync, &quit])?;

    let mut builder = TrayIconBuilder::with_id("quicknote-tray")
        .tooltip("QuickNote")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "quick" => spawn_show_quick(app),
            "sync" => {
                show_main_window(app);
                let _ = app.emit("quicknote-open-sync", ());
            }
            "quit" => request_quit(app),
            other => log::debug!("未处理的托盘菜单：{other}"),
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    log::info!("系统托盘已创建");
    Ok(())
}
