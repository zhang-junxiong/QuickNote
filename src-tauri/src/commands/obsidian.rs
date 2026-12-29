use crate::domain::error::AppError;
use crate::services::{
    background::run_blocking,
    obsidian::{self, Destination, Preview, Receipt, Request},
};
use crate::state::AppState;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

fn pick(
    app: &AppHandle,
    window: &WebviewWindow,
    source: bool,
) -> Result<Option<PathBuf>, AppError> {
    if window.label() != "main" {
        return Err(AppError::invalid_argument("请从主窗口导入"));
    }
    #[cfg(debug_assertions)]
    if app.config().identifier == "com.quicknote.uxqa.local" {
        let var = if source {
            "QUICKNOTE_QA_IMPORT_SOURCE"
        } else {
            "QUICKNOTE_QA_IMPORT_PARENT"
        };
        if let Some(p) = std::env::var_os(var) {
            return Ok(Some(PathBuf::from(p)));
        }
    }
    let title = if source {
        "选择 Obsidian 保管库根目录（只读检查）"
    } else {
        "选择存放新库的上级目录"
    };
    app.dialog()
        .file()
        .set_title(title)
        .set_parent(window)
        .blocking_pick_folder()
        .map(|p| {
            p.into_path()
                .map_err(|_| AppError::invalid_argument("请使用本地文件夹"))
        })
        .transpose()
}

#[tauri::command]
pub(crate) async fn obsidian_preview(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Option<Preview>, AppError> {
    run_blocking("obsidian_preview", move || {
        pick(&app, &window, true)?
            .map(|path| obsidian::preview(&path))
            .transpose()
    })
    .await
}

#[tauri::command]
pub(crate) async fn obsidian_destination(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Option<Destination>, AppError> {
    run_blocking("obsidian_destination", move || {
        pick(&app, &window, false)?
            .map(|path| obsidian::destination(&path))
            .transpose()
    })
    .await
}

#[tauri::command]
pub(crate) async fn obsidian_import(
    app: AppHandle,
    _caller: super::sync::SyncMainWindow,
    request: Request,
) -> Result<Receipt, AppError> {
    run_blocking("obsidian_import", move || {
        let state = app.state::<AppState>();
        let mut protected: Vec<_> = state
            .workspace_records()
            .into_iter()
            .map(|r| PathBuf::from(r.root))
            .collect();
        protected.push(state.data_dir.clone());
        obsidian::copy(request, &protected)
    })
    .await
}
