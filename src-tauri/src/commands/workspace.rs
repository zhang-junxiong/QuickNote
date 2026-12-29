use std::path::{Component, Path};

use tauri::AppHandle;
use tauri::Emitter;
use tauri::State;
use tauri_plugin_dialog::DialogExt;

use crate::domain::dto::{WorkspaceInspection, WorkspaceRecordDto, WorkspaceScan, WorkspaceStatus};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{validate_relative, WorkspaceRoot};
use crate::services::background::run_blocking;
use crate::services::notes::infer_markdown_file;
use crate::services::storage;
use crate::services::workspace as workspace_service;
use crate::services::workspace_registry::{WorkspaceDeletePreview, WorkspaceDeleteResult};
use crate::state::AppState;

fn activate_and_emit(
    app: &AppHandle,
    state: &AppState,
    record: WorkspaceRecordDto,
) -> Result<WorkspaceStatus, AppError> {
    let status = state.workspace_status();
    let _ = app.emit("quicknote-workspace-switched", &record);
    Ok(status)
}

#[tauri::command]
pub fn workspace_get_status(state: State<'_, AppState>) -> Result<WorkspaceStatus, AppError> {
    Ok(state.workspace_status())
}

#[tauri::command]
pub fn workspace_list(state: State<'_, AppState>) -> Vec<WorkspaceRecordDto> {
    state.workspace_records()
}

/// 只读检查一个候选目录，供确认对话框展示。不会写入配置。
#[tauri::command]
pub async fn workspace_inspect_root(path: String) -> Result<WorkspaceInspection, AppError> {
    run_blocking("workspace_inspect_root", move || {
        workspace_service::inspect(Path::new(&path))
    })
    .await
}

/// 使用原生目录选择器。取消时返回 null；选择后只返回预览，确认由 `workspace_add_root` 完成。
#[tauri::command]
pub async fn workspace_select_root(
    app: AppHandle,
) -> Result<Option<WorkspaceInspection>, AppError> {
    #[cfg(debug_assertions)]
    if app.config().identifier == "com.quicknote.uxqa.local" {
        if let Some(root) = std::env::var_os("QUICKNOTE_QA_PICK_ROOT") {
            return run_blocking("workspace_select_root", move || {
                workspace_service::inspect(Path::new(&root)).map(Some)
            })
            .await;
        }
    }
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("选择 QuickNote 笔记根目录")
            .blocking_pick_folder()
    })
    .await
    .map_err(|error| AppError::internal("打开目录选择器失败").with_details(error.to_string()))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path.into_path().map_err(|error| {
        AppError::invalid_argument("选择的目录无效").with_details(error.to_string())
    })?;
    let inspection =
        tauri::async_runtime::spawn_blocking(move || workspace_service::inspect(&path))
            .await
            .map_err(|error| {
                AppError::internal("扫描候选目录失败").with_details(error.to_string())
            })??;
    Ok(Some(inspection))
}

/// 注册并切换到工作区。若目录已注册则直接切换，不重复创建 UUID。
#[tauri::command]
pub fn workspace_add_root(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<WorkspaceStatus, AppError> {
    let target = WorkspaceRoot::new(Path::new(&path))?;
    let existing = state.workspace_by_root(target.path());
    let record = match existing {
        Some(record) => state.switch_workspace(&record.id)?,
        None => state.register_workspace(target.path())?,
    };
    log::info!("已添加并切换工作区：{}", record.root);
    activate_and_emit(&app, &state, record)
}

#[tauri::command]
pub fn workspace_switch(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<WorkspaceStatus, AppError> {
    let record = state.switch_workspace(&workspace_id)?;
    log::info!("已切换工作区：{}", record.root);
    activate_and_emit(&app, &state, record)
}

#[tauri::command]
pub fn workspace_relocate(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_id: String,
    path: String,
) -> Result<WorkspaceStatus, AppError> {
    let _guard = workspace_structure_guard(&state, &workspace_id)?;
    let record = state.relocate_workspace(&workspace_id, Path::new(&path))?;
    log::info!("工作区已重定位：{}", record.root);
    let _ = app.emit("quicknote-workspace-switched", &record);
    // 返回被重定位的那个工作区的状态，而不是当前工作区的状态。
    Ok(state.workspace_status_for(&record))
}

/// 解除注册，只删除本机记录；磁盘笔记、Git 历史和远端仓库全部保留。
#[tauri::command]
pub fn workspace_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<WorkspaceStatus, AppError> {
    let _guard = workspace_structure_guard(&state, &workspace_id)?;
    state.remove_workspace(&workspace_id)?;
    let status = state.workspace_status();
    let _ = app.emit("quicknote-workspace-removed", &workspace_id);
    Ok(status)
}

#[tauri::command]
pub fn workspace_delete_preview(
    state: State<'_, AppState>,
    workspace_id: String,
) -> Result<WorkspaceDeletePreview, AppError> {
    state.workspace_delete_preview(&workspace_id)
}

/// 永久删除工作区目录。必须传入预览中的真实根路径与删除令牌并二次确认。
#[tauri::command]
pub fn workspace_delete_permanently(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_id: String,
    expected_root: String,
    expected_token: String,
    confirm: bool,
) -> Result<WorkspaceDeleteResult, AppError> {
    if !confirm {
        return Err(AppError::invalid_argument("永久删除需要二次确认"));
    }
    let _guard = workspace_structure_guard(&state, &workspace_id)?;
    let result = state.delete_workspace(&workspace_id, &expected_root, &expected_token, true)?;
    let status = state.workspace_status();
    let _ = app.emit("quicknote-workspace-removed", &workspace_id);
    let _ = app.emit("quicknote-workspace-status", &status);
    Ok(result)
}

fn workspace_structure_guard<'a>(
    state: &'a AppState,
    workspace_id: &str,
) -> Result<Option<crate::git::lock::RepoGuard<'a>>, AppError> {
    let Ok(record) = state.workspace_record(workspace_id) else {
        return Ok(None);
    };
    let guard = state.repo_locks.try_acquire(Path::new(&record.root))?;
    let partition = storage::workspace_partition(workspace_id);
    super::wiki::require_complete_publications(&state.workspace_dir("wiki", &partition))?;
    state.ai.forget_workspace(&record.id)?;
    Ok(Some(guard))
}

#[tauri::command]
pub fn workspace_legacy_pending(state: State<'_, AppState>) -> Vec<storage::LegacyPendingItem> {
    state.workspace_legacy_pending()
}

/// 用户显式确认后把旧版路径哈希数据认领到当前工作区。
#[tauri::command]
pub fn workspace_legacy_claim(
    app: AppHandle,
    state: State<'_, AppState>,
    path_hash: String,
    workspace_id: String,
    confirm: bool,
) -> Result<WorkspaceStatus, AppError> {
    if !confirm {
        return Err(AppError::invalid_argument("认领旧版数据需要用户显式确认"));
    }
    state.claim_workspace_legacy(&path_hash, &workspace_id)?;
    let status = state.workspace_status();
    let _ = app.emit("quicknote-workspace-changed", &status);
    Ok(status)
}

#[tauri::command]
pub fn workspace_legacy_ignore(
    app: AppHandle,
    state: State<'_, AppState>,
    path_hash: String,
) -> Result<(), AppError> {
    state.ignore_workspace_legacy(&path_hash)?;
    let _ = app.emit("quicknote-workspace-changed", ());
    Ok(())
}

/// 兼容旧调用：设置根目录现在等同于注册并切换工作区。
#[tauri::command]
pub fn workspace_set_root(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<WorkspaceStatus, AppError> {
    workspace_add_root(app, state, path)
}

#[tauri::command]
pub fn workspace_change_root(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<WorkspaceStatus, AppError> {
    workspace_add_root(app, state, path)
}

#[tauri::command]
pub async fn workspace_scan(
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<WorkspaceScan, AppError> {
    let root = state.workspace_root_for(workspace_id.as_deref())?;
    run_blocking("workspace_scan", move || Ok(workspace_service::scan(&root))).await
}

#[tauri::command]
pub fn workspace_resolve_file(
    state: State<'_, AppState>,
    path: String,
    infer_markdown_extension: Option<bool>,
) -> Result<WorkspaceFileRoute, AppError> {
    let absolute = Path::new(&path);
    if !absolute.is_absolute() {
        return Err(AppError::invalid_argument("文件路径必须是绝对路径"));
    }
    let canonical = match extensionless_basename(&path, infer_markdown_extension.unwrap_or(false))?
    {
        Some(basename) => {
            let workspace = state.workspace_for_path(absolute).ok_or_else(|| {
                AppError::new(ErrorCode::PathOutsideWorkspace, "链接目标不在工作区内")
            })?;
            let root = WorkspaceRoot::new(Path::new(&workspace.root))?;
            infer_markdown_file(absolute, basename, &root)?
        }
        None => absolute.canonicalize().map_err(|error| {
            AppError::new(ErrorCode::WorkspaceNotFound, "文件不存在或无法访问")
                .with_details(error.to_string())
        })?,
    };
    if !canonical.is_file() {
        return Err(AppError::invalid_argument("目标不是文件"));
    }
    let extension = canonical
        .extension()
        .and_then(|value| value.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if extension != "md" && extension != "markdown" {
        return Err(AppError::new(
            ErrorCode::UnsupportedFileType,
            "仅支持打开 .md 或 .markdown 文件",
        ));
    }
    let record = state.workspace_for_path(&canonical);
    let (kind, workspace_id, relative_path) = match &record {
        Some(record) => {
            let root = WorkspaceRoot::new(Path::new(&record.root))?;
            let relative = canonical
                .strip_prefix(root.path())
                .map_err(|_| AppError::internal("文件归属解析失败"))?
                .to_string_lossy()
                .replace('\\', "/");
            ("workspace", Some(record.id.clone()), Some(relative))
        }
        None => ("external", None, None),
    };
    Ok(WorkspaceFileRoute {
        kind: kind.to_string(),
        absolute_path: crate::filesystem::paths::display_path(&canonical),
        workspace_id,
        workspace_name: record.map(|item| item.name),
        relative_path,
    })
}

fn extensionless_basename(path: &str, infer_extension: bool) -> Result<Option<&str>, AppError> {
    if !infer_extension {
        return Ok(None);
    }
    // Path::file_name would treat a trailing separator or `/.` as the previous component.
    let Some(basename) = path
        .rsplit(['/', '\\'])
        .next()
        .filter(|name| !name.is_empty() && !name.contains('.'))
    else {
        return Ok(None);
    };
    if basename.ends_with(' ')
        || basename.contains(['<', '>', ':', '"', '|', '?', '*'])
        || basename.chars().any(char::is_control)
        || Path::new(path)
            .components()
            .any(|component| component == Component::ParentDir)
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "链接路径包含无效文件名或路径片段",
        ));
    }
    validate_relative(basename)?;
    Ok(Some(basename))
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileRoute {
    /// workspace / external
    pub kind: String,
    pub absolute_path: String,
    pub workspace_id: Option<String>,
    pub workspace_name: Option<String>,
    pub relative_path: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn infers_either_markdown_extension_for_an_exact_basename() {
        let directory = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(directory.path()).unwrap();
        for (basename, extension) in [("清单 #1", "md"), ("readme", "markdown")] {
            let original = directory.path().join(basename);
            let target = original.with_extension(extension);
            std::fs::write(&target, "正文").unwrap();
            assert_eq!(
                infer_markdown_file(&original, basename, &root).unwrap(),
                target.canonicalize().unwrap()
            );
        }
    }

    #[test]
    fn rejects_ambiguous_file_matches_but_ignores_directory_matches() {
        let directory = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(directory.path()).unwrap();
        let original = directory.path().join("note");
        let md = original.with_extension("md");
        let markdown = original.with_extension("markdown");
        std::fs::write(&md, "Markdown").unwrap();
        std::fs::create_dir(&markdown).unwrap();
        assert_eq!(
            infer_markdown_file(&original, "note", &root).unwrap(),
            md.canonicalize().unwrap()
        );
        std::fs::remove_dir(&markdown).unwrap();
        std::fs::write(&markdown, "另一个文件").unwrap();
        let error = infer_markdown_file(&original, "note", &root).unwrap_err();
        assert_eq!(error.code, ErrorCode::NoteAlreadyExists);
        assert!(error.message.contains("写明扩展名"));
    }

    #[test]
    fn distinguishes_missing_target_from_a_parent_outside_the_workspace() {
        let directory = tempfile::tempdir().unwrap();
        let workspace = directory.path().join("workspace");
        std::fs::create_dir(&workspace).unwrap();
        let root = WorkspaceRoot::new(&workspace).unwrap();
        let missing = workspace.join("note");
        let outside = directory.path().join("note");
        std::fs::write(missing.with_extension("txt"), "其他格式").unwrap();
        std::fs::write(outside.with_extension("md"), "工作区外").unwrap();
        assert_eq!(
            infer_markdown_file(&missing, "note", &root)
                .unwrap_err()
                .code,
            ErrorCode::WorkspaceNotFound
        );
        assert_eq!(
            infer_markdown_file(&outside, "note", &root)
                .unwrap_err()
                .code,
            ErrorCode::PathOutsideWorkspace
        );
    }

    #[test]
    fn requires_an_opt_in_and_a_plain_extensionless_basename() {
        assert_eq!(
            extensionless_basename("D:/notes/清单", false).unwrap(),
            None
        );
        assert_eq!(
            extensionless_basename("D:/notes/清单", true).unwrap(),
            Some("清单")
        );
        for path in [
            "D:/notes/清单.md",
            "D:/notes/清单.markdown",
            "D:/notes/清单.exe",
            "D:/notes/.env",
            "D:/notes/name/",
            "D:/notes/name/.",
            "D:/notes/name/..",
        ] {
            assert_eq!(extensionless_basename(path, true).unwrap(), None, "{path}");
        }
        for path in [
            "D:/notes/con",
            "D:/notes/file:stream",
            "D:/notes/file ",
            "D:/notes/../file",
        ] {
            assert!(extensionless_basename(path, true).is_err(), "{path}");
        }
    }
}
