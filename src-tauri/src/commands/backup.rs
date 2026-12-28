use std::path::Path;

use tauri::AppHandle;
use tauri::State;
use tauri_plugin_dialog::DialogExt;

use crate::domain::error::AppError;
use crate::services::background::run_blocking;
use crate::services::backup as backup_service;
use crate::state::AppState;

/// 选择备份输出路径。取消时返回 null。
#[tauri::command]
pub async fn backup_pick_output(app: AppHandle) -> Result<Option<String>, AppError> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("选择备份文件保存位置")
            .set_file_name("quicknote-backup.zip")
            .add_filter("ZIP 归档", &["zip"])
            .blocking_save_file()
    })
    .await
    .map_err(|error| AppError::internal("打开保存对话框失败").with_details(error.to_string()))?;
    Ok(picked.map(|path| path.to_string()))
}

/// 调试版测试替身：E2E 无法覆写只读的 Tauri invoke，通过环境变量提供受控的
/// 文件对话框返回值。发布版（release）永远忽略这些变量。
fn test_dialog_override(name: &str) -> Option<String> {
    if !cfg!(debug_assertions) {
        return None;
    }
    std::env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// 选择备份文件（用于检查与恢复）。
#[tauri::command]
pub async fn backup_pick_archive(app: AppHandle) -> Result<Option<String>, AppError> {
    if let Some(path) = test_dialog_override("QUICKNOTE_TEST_PICK_ARCHIVE") {
        return Ok(Some(path));
    }
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("选择 QuickNote 备份文件")
            .add_filter("ZIP 归档", &["zip"])
            .blocking_pick_file()
    })
    .await
    .map_err(|error| AppError::internal("打开文件对话框失败").with_details(error.to_string()))?;
    Ok(picked.map(|path| path.to_string()))
}

/// 选择恢复目标父目录。恢复会创建新的子目录，不会覆盖现有笔记库。
#[tauri::command]
pub async fn backup_pick_target(app: AppHandle) -> Result<Option<String>, AppError> {
    if let Some(path) = test_dialog_override("QUICKNOTE_TEST_PICK_TARGET") {
        return Ok(Some(path));
    }
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("选择恢复位置（将在此目录下新建文件夹）")
            .blocking_pick_folder()
    })
    .await
    .map_err(|error| AppError::internal("打开目录选择器失败").with_details(error.to_string()))?;
    Ok(picked.map(|path| path.to_string()))
}

#[tauri::command]
pub async fn backup_preview(
    state: State<'_, AppState>,
    workspace_id: String,
    expected_workspace_root: String,
    include_git: bool,
) -> Result<backup_service::BackupPreview, AppError> {
    let scope = state.workspace_scope_for(Some(&workspace_id))?;
    super::notes::ensure_expected_root(scope.root.path(), Some(&expected_workspace_root))?;
    let wiki_local = state.workspace_dir("wiki", &scope.partition);
    let lineage = state.workspace_record(&workspace_id)?.lineage_id;
    let data_dir = state.data_dir.clone();
    run_blocking("backup_preview", move || {
        super::wiki::require_complete_publications(&wiki_local)?;
        let drafts = crate::services::recovery::list(&data_dir, &scope.partition)
            .map(|items| items.len())
            .ok();
        backup_service::preview_backup(&scope.root, include_git, lineage.as_deref(), drafts)
    })
    .await
}

#[tauri::command]
pub async fn backup_create(
    state: State<'_, AppState>,
    workspace_id: Option<String>,
    output_path: String,
    include_git: Option<bool>,
    expected_revision: Option<String>,
) -> Result<backup_service::BackupCreateResult, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let root = scope.root;
    let wiki_local = state.workspace_dir("wiki", &scope.partition);
    let repo_locks = state.repo_locks.clone();
    let writes = state.note_locks.for_path(root.path());
    let lineage_id = state
        .workspace_record(workspace_id.as_deref().unwrap_or_default())
        .ok()
        .and_then(|record| record.lineage_id);
    let output = Path::new(&output_path).to_path_buf();
    let include_git = include_git.unwrap_or(false);
    run_blocking("backup_create", move || {
        let _repo = repo_locks.try_acquire(root.path())?;
        let _files = writes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        super::wiki::require_complete_publications(&wiki_local)?;
        backup_service::create_checked(
            &root,
            &output,
            include_git,
            lineage_id,
            expected_revision.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn backup_inspect(path: String) -> Result<backup_service::BackupInspection, AppError> {
    let archive = Path::new(&path).to_path_buf();
    run_blocking("backup_inspect", move || {
        backup_service::inspect_backup(&archive)
    })
    .await
}

#[tauri::command]
pub async fn backup_restore(
    state: State<'_, AppState>,
    path: String,
    target_parent: String,
    directory_name: Option<String>,
) -> Result<backup_service::RestoreResult, AppError> {
    let archive = Path::new(&path).to_path_buf();
    let target = Path::new(&target_parent).to_path_buf();
    // F09：恢复不得写入任何已注册工作区内部。
    let forbidden: Vec<std::path::PathBuf> = state
        .workspace_records()
        .into_iter()
        .map(|record| std::path::PathBuf::from(record.root))
        .collect();
    run_blocking("backup_restore", move || {
        backup_service::restore_backup_guarded(&archive, &target, directory_name, &forbidden)
    })
    .await
}
