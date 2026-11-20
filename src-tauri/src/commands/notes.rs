use tauri::State;

use crate::domain::dto::{NoteDocument, NoteSummary};
use crate::domain::error::{AppError, ErrorCode};
use crate::services::background::run_blocking;
use crate::services::notes as note_service;
use crate::state::AppState;

#[tauri::command]
pub async fn note_list(state: State<'_, AppState>) -> Result<Vec<NoteSummary>, AppError> {
    let root = state.workspace_root()?;
    run_blocking("note_list", move || Ok(note_service::list(&root))).await
}

#[tauri::command]
pub async fn note_read(
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<NoteDocument, AppError> {
    let root = state.workspace_root()?;
    run_blocking("note_read", move || {
        note_service::read(&root, &relative_path)
    })
    .await
}

#[tauri::command]
pub fn note_create(
    parent_relative_path: Option<String>,
    title: String,
    content: String,
) -> Result<NoteDocument, AppError> {
    let _ = (parent_relative_path, title, content);
    Err(AppError::not_implemented("新建笔记", "M2"))
}

#[tauri::command]
pub fn note_write(
    relative_path: String,
    content: String,
    expected_revision: String,
) -> Result<NoteDocument, AppError> {
    let _ = (relative_path, content, expected_revision);
    Err(AppError::not_implemented("笔记保存与 revision 校验", "M2"))
}

#[tauri::command]
pub fn note_rename(relative_path: String, new_name: String) -> Result<NoteDocument, AppError> {
    let _ = (relative_path, new_name);
    Err(AppError::not_implemented("笔记重命名", "M2"))
}

#[tauri::command]
pub fn note_move(
    relative_path: String,
    new_parent_relative_path: String,
) -> Result<NoteDocument, AppError> {
    let _ = (relative_path, new_parent_relative_path);
    Err(AppError::not_implemented("笔记移动", "M2"))
}

#[tauri::command]
pub fn note_trash(relative_path: String) -> Result<(), AppError> {
    let _ = relative_path;
    Err(AppError::new(
        ErrorCode::NotImplemented,
        "安全删除与回收站将在 M2 实现",
    ))
}

#[tauri::command]
pub fn note_restore(trash_id: String) -> Result<NoteDocument, AppError> {
    let _ = trash_id;
    Err(AppError::not_implemented("回收站恢复", "M2"))
}
