use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, EventTarget, Manager};

use crate::domain::error::AppError;
use crate::state::{AppState, QuitAck, QuitReadyAction};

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
        app.state::<AppState>().vault.lock_all();
        let _ = window.emit("quicknote-vault-locked", ());
        let _ = window.hide();
    }
}

/// 呼出独立快速记录窗口。已存在则复用并聚焦，绝不重复创建。
pub fn show_quick_capture(app: &AppHandle) {
    let _guard = QUICK_CREATION_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let state = app.state::<AppState>();
    let Some(_opening) = state.quit.begin_editor_open() else {
        return;
    };
    if let Some(window) = app.get_webview_window(QUICK_CAPTURE_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        let _ = window.emit("quicknote-quick-focus", ());
        log::info!("复用已存在的快速记录窗口");
        return;
    }

    // 快速记录窗口在创建时固定目标工作区，之后的切换不会改变写入位置。
    let target_workspace = state.current_workspace_id();
    let url = match &target_workspace {
        Some(id) => format!("index.html#/quick-capture?workspaceId={id}"),
        None => "index.html#/quick-capture".to_string(),
    };
    let result = tauri::WebviewWindowBuilder::new(
        app,
        QUICK_CAPTURE_LABEL,
        tauri::WebviewUrl::App(url.into()),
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

/// 外部文档窗口的 label 前缀；这些窗口同样持有未保存内容，必须参与退出协调。
pub const EXTERNAL_WINDOW_PREFIX: &str = "external-";

fn editing_window_labels(app: &AppHandle) -> Vec<String> {
    app.webview_windows()
        .into_keys()
        .filter(|label| {
            label == "main"
                || label == QUICK_CAPTURE_LABEL
                || label.starts_with(EXTERNAL_WINDOW_PREFIX)
        })
        .collect()
}

/// 向所有编辑窗口请求退出。窗口完成 flush 后调用 quit_ready。
pub fn request_quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    let labels = editing_window_labels(app);

    if labels.is_empty() {
        app.state::<AppState>().vault.shutdown();
        app.exit(0);
        return;
    }

    let Some(generation) = state.quit.begin(labels.clone()) else {
        log::info!("退出请求已在进行中，忽略重复触发");
        return;
    };

    request_window_flush(app, generation, &labels);
}

pub struct UpdateQuitGuard {
    app: AppHandle,
    generation: u64,
}

impl Drop for UpdateQuitGuard {
    fn drop(&mut self) {
        if self.app.state::<AppState>().quit.cancel(self.generation) {
            let _ = self.app.emit("quicknote-quit-cancelled", self.generation);
        }
    }
}

pub async fn prepare_update_install(app: &AppHandle) -> Result<UpdateQuitGuard, AppError> {
    let labels = editing_window_labels(app);
    let (generation, ready) = app
        .state::<AppState>()
        .quit
        .begin_install(labels.clone())
        .ok_or_else(|| AppError::invalid_argument("窗口正在打开或退出，请等待完成后重试更新"))?;
    let guard = UpdateQuitGuard {
        app: app.clone(),
        generation,
    };
    request_window_flush(app, generation, &labels);
    ready
        .await
        .map_err(|_| AppError::invalid_argument("窗口未能完成保存，已取消更新"))?;
    Ok(guard)
}

fn request_window_flush(app: &AppHandle, generation: u64, labels: &[String]) {
    log::info!("等待编辑窗口保存：{labels:?}");
    for label in labels {
        let _ = app.emit_to(
            EventTarget::webview_window(label),
            "quicknote-request-quit",
            generation,
        );
    }

    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(QUIT_TIMEOUT);
        let state = handle.state::<AppState>();
        if state.quit.timeout(generation) {
            log::warn!("退出协调超时，取消退出");
            notify_quit_cancelled(
                &handle,
                generation,
                "退出超时：部分窗口未完成保存，已取消退出",
            );
        }
    });
}

/// 单个窗口完成退出前保存后回报。全部成功才真正退出。
pub fn quit_ready(
    app: &AppHandle,
    generation: u64,
    label: &str,
    success: bool,
    message: Option<String>,
) {
    let state = app.state::<AppState>();
    match state.quit.ack(generation, label, success) {
        QuitAck::Pending => {}
        QuitAck::AllReady => match state
            .quit
            .confirm_window_set(generation, &editing_window_labels(app))
        {
            Some(QuitReadyAction::Exit) => {
                log::info!("所有窗口已完成保存，退出 QuickNote");
                app.state::<AppState>().vault.shutdown();
                app.exit(0);
            }
            Some(QuitReadyAction::Install(ready)) => {
                state.vault.shutdown();
                if ready.send(()).is_err() && state.quit.cancel(generation) {
                    notify_quit_cancelled(app, generation, "更新请求已结束");
                }
            }
            None => {
                notify_quit_cancelled(app, generation, "退出期间打开了新的文档窗口，已取消退出")
            }
        },
        QuitAck::Blocked => {
            let detail = message
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| "保存失败，已取消退出".to_string());
            log::warn!("退出被阻止：{detail}");
            notify_quit_cancelled(app, generation, &detail);
        }
    }
}

fn notify_quit_cancelled(app: &AppHandle, generation: u64, detail: &str) {
    let _ = app.emit("quicknote-quit-cancelled", generation);
    show_main_window(app);
    let _ = app.emit_to(
        EventTarget::webview_window("main"),
        "quicknote-quit-blocked",
        detail,
    );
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
