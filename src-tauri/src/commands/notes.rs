use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::Mutex;

use tauri::State;

use crate::domain::dto::{NoteDocument, NoteStat, NoteSummary, RecoveryDraft, TrashItem};
use crate::domain::error::AppError;
use crate::filesystem::paths::WorkspaceRoot;
use crate::services::background::run_blocking;
use crate::services::meta as meta_service;
use crate::services::notes as note_service;
use crate::services::recovery as recovery_service;
use crate::services::search as search_service;
use crate::services::trash as trash_service;
use crate::state::AppState;

fn meta_path(state: &AppState, root: &WorkspaceRoot) -> PathBuf {
    state.workspace_dir("workspaces", root).join("meta.json")
}

fn workspace_lock(state: &AppState, root: &WorkspaceRoot) -> Arc<Mutex<()>> {
    // 以根目录作为工作区级结构锁：新建、重命名、移动、删除与保存互斥，
    // 避免保存与重命名交错时复活已删除或已移动的文件。
    state.note_locks.for_path(root.path())
}

fn save_meta_best_effort(path: &Path, meta: &meta_service::WorkspaceMeta) {
    if let Err(error) = meta_service::save(path, meta) {
        log::warn!("工作区元数据保存失败：{error}");
    }
}

#[tauri::command]
pub async fn note_list(state: State<'_, AppState>) -> Result<Vec<NoteSummary>, AppError> {
    let root = state.workspace_root()?;
    let meta_file = meta_path(&state, &root);
    run_blocking("note_list", move || {
        let mut notes = note_service::list(&root);
        let meta = meta_service::load(&meta_file);
        meta_service::annotate(&mut notes, &meta);
        notes.sort_by(|left, right| {
            right
                .pinned
                .cmp(&left.pinned)
                .then_with(|| right.modified_at.cmp(&left.modified_at))
                .then_with(|| left.title.to_lowercase().cmp(&right.title.to_lowercase()))
        });
        Ok(notes)
    })
    .await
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
pub async fn note_create(
    state: State<'_, AppState>,
    parent_relative_path: Option<String>,
    title: String,
    content: String,
) -> Result<NoteDocument, AppError> {
    let root = state.workspace_root()?;
    let meta_file = meta_path(&state, &root);
    let lock = workspace_lock(&state, &root);
    run_blocking("note_create", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let document =
            note_service::create(&root, parent_relative_path.as_deref(), &title, &content)?;
        let mut meta = meta_service::load(&meta_file);
        meta_service::mark_opened(&mut meta, &document.relative_path);
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&root);
        Ok(document)
    })
    .await
}

#[tauri::command]
pub async fn note_write(
    state: State<'_, AppState>,
    relative_path: String,
    content: String,
    expected_revision: String,
) -> Result<NoteDocument, AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    let lock_path = note_service::resolve_note(&root, &relative_path)?;
    let workspace_lock = workspace_lock(&state, &root);
    let file_lock = state.note_locks.for_path(&lock_path);
    run_blocking("note_write", move || {
        let _workspace_guard = workspace_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let _file_guard = file_lock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let document = note_service::write(&root, &relative_path, &content, &expected_revision)?;
        if let Err(error) = recovery_service::delete(&data_dir, &root, &relative_path) {
            log::warn!("恢复草稿清理失败：{error}");
        }
        search_service::invalidate(&root);
        Ok(document)
    })
    .await
}

#[tauri::command]
pub async fn note_rename(
    state: State<'_, AppState>,
    relative_path: String,
    new_name: String,
) -> Result<NoteDocument, AppError> {
    let root = state.workspace_root()?;
    let meta_file = meta_path(&state, &root);
    let lock = workspace_lock(&state, &root);
    run_blocking("note_rename", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let document = note_service::rename(&root, &relative_path, &new_name)?;
        let mut meta = meta_service::load(&meta_file);
        meta_service::remap(&mut meta, &relative_path, &document.relative_path);
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&root);
        Ok(document)
    })
    .await
}

#[tauri::command]
pub async fn note_move(
    state: State<'_, AppState>,
    relative_path: String,
    new_parent_relative_path: String,
) -> Result<NoteDocument, AppError> {
    let root = state.workspace_root()?;
    let meta_file = meta_path(&state, &root);
    let lock = workspace_lock(&state, &root);
    run_blocking("note_move", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let document = note_service::move_note(&root, &relative_path, &new_parent_relative_path)?;
        let mut meta = meta_service::load(&meta_file);
        meta_service::remap(&mut meta, &relative_path, &document.relative_path);
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&root);
        Ok(document)
    })
    .await
}

#[tauri::command]
pub async fn note_trash(
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<TrashItem, AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    let meta_file = meta_path(&state, &root);
    let lock = workspace_lock(&state, &root);
    run_blocking("note_trash", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let item = trash_service::trash(&data_dir, &root, &relative_path)?;
        let mut meta = meta_service::load(&meta_file);
        meta_service::remove(&mut meta, &relative_path);
        save_meta_best_effort(&meta_file, &meta);
        if let Err(error) = recovery_service::delete(&data_dir, &root, &relative_path) {
            log::warn!("恢复草稿清理失败：{error}");
        }
        search_service::invalidate(&root);
        Ok(item)
    })
    .await
}

#[tauri::command]
pub async fn note_restore(
    state: State<'_, AppState>,
    trash_id: String,
) -> Result<NoteDocument, AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    let meta_file = meta_path(&state, &root);
    let lock = workspace_lock(&state, &root);
    run_blocking("note_restore", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let document = trash_service::restore(&data_dir, &root, &trash_id)?;
        let mut meta = meta_service::load(&meta_file);
        meta_service::mark_opened(&mut meta, &document.relative_path);
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&root);
        Ok(document)
    })
    .await
}

#[tauri::command]
pub async fn trash_list(state: State<'_, AppState>) -> Result<Vec<TrashItem>, AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    run_blocking("trash_list", move || trash_service::list(&data_dir, &root)).await
}

#[tauri::command]
pub async fn note_stat(
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<NoteStat, AppError> {
    let root = state.workspace_root()?;
    run_blocking("note_stat", move || {
        note_service::stat(&root, &relative_path)
    })
    .await
}

#[tauri::command]
pub async fn note_mark_opened(
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<(), AppError> {
    let root = state.workspace_root()?;
    let meta_file = meta_path(&state, &root);
    run_blocking("note_mark_opened", move || {
        root.resolve_existing(&relative_path)?;
        let mut meta = meta_service::load(&meta_file);
        meta_service::mark_opened(&mut meta, &relative_path);
        meta_service::save(&meta_file, &meta)
    })
    .await
}

#[tauri::command]
pub async fn note_set_pinned(
    state: State<'_, AppState>,
    relative_path: String,
    pinned: bool,
) -> Result<(), AppError> {
    let root = state.workspace_root()?;
    let meta_file = meta_path(&state, &root);
    run_blocking("note_set_pinned", move || {
        root.resolve_existing(&relative_path)?;
        let mut meta = meta_service::load(&meta_file);
        meta_service::set_pinned(&mut meta, &relative_path, pinned);
        meta_service::save(&meta_file, &meta)
    })
    .await
}

#[tauri::command]
pub async fn recovery_put(
    state: State<'_, AppState>,
    relative_path: String,
    content: String,
    base_revision: String,
) -> Result<(), AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    run_blocking("recovery_put", move || {
        recovery_service::put(&data_dir, &root, &relative_path, &content, &base_revision)
    })
    .await
}

#[tauri::command]
pub async fn recovery_get(
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<Option<RecoveryDraft>, AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    run_blocking("recovery_get", move || {
        recovery_service::get(&data_dir, &root, &relative_path)
    })
    .await
}

#[tauri::command]
pub async fn recovery_list(state: State<'_, AppState>) -> Result<Vec<RecoveryDraft>, AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    run_blocking("recovery_list", move || {
        recovery_service::list(&data_dir, &root)
    })
    .await
}

#[tauri::command]
pub async fn recovery_delete(
    state: State<'_, AppState>,
    relative_path: String,
) -> Result<(), AppError> {
    let root = state.workspace_root()?;
    let data_dir = state.data_dir.clone();
    run_blocking("recovery_delete", move || {
        recovery_service::delete(&data_dir, &root, &relative_path)
    })
    .await
}

#[cfg(test)]
mod tests {
    use crate::domain::dto::NoteSummary;

    #[test]
    fn pinned_notes_sort_before_modified_notes() {
        let mut notes = [
            NoteSummary {
                relative_path: "new.md".to_string(),
                title: "new".to_string(),
                modified_at: Some("2026-11-20T10:00:00+08:00".to_string()),
                size: 1,
                pinned: false,
                last_opened_at: None,
            },
            NoteSummary {
                relative_path: "old.md".to_string(),
                title: "old".to_string(),
                modified_at: Some("2026-01-01T10:00:00+08:00".to_string()),
                size: 1,
                pinned: true,
                last_opened_at: None,
            },
        ];
        notes.sort_by(|left, right| {
            right
                .pinned
                .cmp(&left.pinned)
                .then_with(|| right.modified_at.cmp(&left.modified_at))
                .then_with(|| left.title.to_lowercase().cmp(&right.title.to_lowercase()))
        });
        assert_eq!(notes[0].relative_path, "old.md");
    }
}
