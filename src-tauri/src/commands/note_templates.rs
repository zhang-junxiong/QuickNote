use std::path::PathBuf;

use tauri::{State, WebviewWindow};

use super::system::open_verified_local_path;
use crate::domain::error::{AppError, ErrorCode};
use crate::services::background::run_blocking;
use crate::services::note_templates::{self, LibraryKind, NoteTemplate};
use crate::state::AppState;

fn library_data_dir(
    window: &WebviewWindow,
    state: &AppState,
    kind: LibraryKind,
) -> Result<PathBuf, AppError> {
    let label = window.label();
    if label != "main"
        && !(kind == LibraryKind::Snippets
            && label.starts_with("external-")
            && state.external_doc_by_window(label).is_some())
    {
        return Err(AppError::invalid_argument(match kind {
            LibraryKind::Templates => "请在 QuickNote 主窗口使用自定义模板",
            LibraryKind::Snippets => "请在 QuickNote 主窗口或外部文档窗口使用自定义片段",
        }));
    }
    if state.quit.is_active() {
        return Err(AppError::new(
            ErrorCode::OperationCancelled,
            "QuickNote 正在退出",
        ));
    }
    Ok(state.data_dir.clone())
}

#[tauri::command]
pub async fn note_templates_list(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Vec<NoteTemplate>, AppError> {
    list_library(&window, &state, LibraryKind::Templates).await
}

#[tauri::command]
pub async fn note_template_read(
    window: WebviewWindow,
    state: State<'_, AppState>,
    path: String,
) -> Result<String, AppError> {
    read_library(&window, &state, LibraryKind::Templates, path).await
}

#[tauri::command]
pub async fn note_templates_open_folder(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    open_library(&window, &state, LibraryKind::Templates).await
}

#[tauri::command]
pub async fn note_snippets_list(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Vec<NoteTemplate>, AppError> {
    list_library(&window, &state, LibraryKind::Snippets).await
}

#[tauri::command]
pub async fn note_snippet_read(
    window: WebviewWindow,
    state: State<'_, AppState>,
    path: String,
) -> Result<String, AppError> {
    read_library(&window, &state, LibraryKind::Snippets, path).await
}

#[tauri::command]
pub async fn note_snippets_open_folder(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<(), AppError> {
    open_library(&window, &state, LibraryKind::Snippets).await
}

async fn list_library(
    window: &WebviewWindow,
    state: &AppState,
    kind: LibraryKind,
) -> Result<Vec<NoteTemplate>, AppError> {
    let data_dir = library_data_dir(window, state, kind)?;
    run_blocking("读取自定义 Markdown 列表", move || {
        note_templates::list(kind, &data_dir)
    })
    .await
}

async fn read_library(
    window: &WebviewWindow,
    state: &AppState,
    kind: LibraryKind,
    path: String,
) -> Result<String, AppError> {
    let data_dir = library_data_dir(window, state, kind)?;
    run_blocking("读取自定义 Markdown", move || {
        note_templates::read(kind, &data_dir, &path)
    })
    .await
}

async fn open_library(
    window: &WebviewWindow,
    state: &AppState,
    kind: LibraryKind,
) -> Result<(), AppError> {
    let data_dir = library_data_dir(window, state, kind)?;
    run_blocking("打开自定义 Markdown 文件夹", move || {
        note_templates::open_folder(kind, &data_dir, open_verified_local_path)
    })
    .await
}
