pub mod organize;
#[cfg(windows)]
mod recycle;
pub mod tree;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::Mutex;

use serde::Deserialize;
use tauri::{AppHandle, Manager, State, WebviewWindow};

use crate::domain::dto::{NoteDocument, NoteStat, NoteSummary, RecoveryDraft, TrashItem};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{display_path, WorkspaceRoot};
use crate::services::background::run_blocking;
use crate::services::meta as meta_service;
use crate::services::note_history::{self, partition as history_partition};
use crate::services::notes::{self as note_service, LinkTargetPreview, MissingLinkTarget};
use crate::services::recovery as recovery_service;
use crate::services::search as search_service;
use crate::services::trash as trash_service;
use crate::services::workspace as workspace_service;
use crate::state::{AppState, WorkspaceScope};

fn meta_path(state: &AppState, partition: &str) -> PathBuf {
    state
        .workspace_dir("workspaces", partition)
        .join("meta.json")
}

fn transfer_history(partition: &Path, from: &str, to: &str) {
    if let Err(error) = note_history::relocate(
        &note_history::directory(partition, from),
        &note_history::directory(partition, to),
    ) {
        log::warn!("笔记已移动，但历史位置更新失败：{error}");
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistorySource {
    relative_path: String,
    workspace_id: String,
    expected_workspace_root: String,
}

impl HistorySource {
    fn location(&self, state: &AppState) -> Result<(PathBuf, Arc<Mutex<()>>), AppError> {
        if self.expected_workspace_root.trim().is_empty()
            || !note_service::is_markdown(&self.relative_path)
        {
            return Err(AppError::invalid_argument("无法确认历史记录所属笔记"));
        }
        let scope = state.workspace_scope_for(Some(&self.workspace_id))?;
        ensure_expected_root(scope.root.path(), Some(&self.expected_workspace_root))?;
        note_service::resolve_note(&scope.root, &self.relative_path)?;
        Ok((
            note_history::directory(
                &history_partition(&state.data_dir, &scope.partition),
                &self.relative_path,
            ),
            workspace_lock(state, &scope.root),
        ))
    }
}

#[tauri::command]
pub async fn note_history_list(
    state: State<'_, AppState>,
    input: HistorySource,
) -> Result<Vec<note_history::Version>, AppError> {
    let (dir, lock) = input.location(&state)?;
    run_blocking("note_history_list", move || {
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        note_history::list(&dir)
    })
    .await
}

#[tauri::command]
pub async fn note_history_read(
    state: State<'_, AppState>,
    input: HistorySource,
    id: String,
) -> Result<note_history::Snapshot, AppError> {
    let (dir, lock) = input.location(&state)?;
    run_blocking("note_history_read", move || {
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        note_history::read(&dir, &id)
    })
    .await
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

fn normalize_root(value: &str) -> String {
    display_path(Path::new(value))
        .trim_end_matches(['\\', '/'])
        .to_lowercase()
}

/// F04：Rust 写入入口校验会话预期的工作区根。
/// 快记窗口可能仍持有重定位前的旧根；仅凭同一 UUID 不能证明写入目标仍然正确。
pub(crate) fn ensure_expected_root(actual: &Path, expected: Option<&str>) -> Result<(), AppError> {
    let Some(expected) = expected.map(str::trim).filter(|value| !value.is_empty()) else {
        return Ok(());
    };
    if normalize_root(&display_path(actual)) != normalize_root(expected) {
        return Err(AppError::new(
            ErrorCode::WorkspaceInvalid,
            "工作区目录已变更，本次保存已停止，内容仍保留在编辑器中",
        ));
    }
    Ok(())
}

fn ensure_current_create_root(
    state: &AppState,
    workspace_id: &str,
    locked: &WorkspaceRoot,
    expected: Option<&str>,
) -> Result<(), AppError> {
    let current = state.workspace_root_by_id(workspace_id)?;
    if current.path() != locked.path() || ensure_expected_root(current.path(), expected).is_err() {
        return Err(AppError::new(
            ErrorCode::WorkspaceInvalid,
            "工作区目录已变更，请重新选择保存位置",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn note_list(
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<Vec<NoteSummary>, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let meta_file = meta_path(&state, &scope.partition);
    let root = scope.root;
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
    workspace_id: Option<String>,
    via_wiki: Option<bool>,
) -> Result<NoteDocument, AppError> {
    let root = state.workspace_scope_for(workspace_id.as_deref())?.root;
    run_blocking("note_read", move || {
        if via_wiki == Some(true) {
            note_service::read_wiki_source(&root, &relative_path)
        } else {
            note_service::read(&root, &relative_path)
        }
    })
    .await
}

#[tauri::command]
pub async fn note_preview_prefix(
    state: State<'_, AppState>,
    relative_path: String,
    workspace_id: String,
    expected_workspace_root: String,
) -> Result<String, AppError> {
    if workspace_id.trim().is_empty() || expected_workspace_root.trim().is_empty() {
        return Err(AppError::invalid_argument("请选择要预览的工作区"));
    }
    let root = state.workspace_root_by_id(&workspace_id)?;
    if normalize_root(&expected_workspace_root) != normalize_root(&display_path(root.path())) {
        return Err(AppError::new(
            ErrorCode::WorkspaceInvalid,
            "工作区已变化，请重新打开预览",
        ));
    }
    run_blocking("note_preview_prefix", move || {
        note_service::preview_prefix(&root, &relative_path)
    })
    .await
}

#[tauri::command]
pub async fn note_reveal(
    app: AppHandle,
    window: WebviewWindow,
    relative_path: String,
    workspace_id: String,
    expected_workspace_root: String,
) -> Result<(), AppError> {
    if window.label() != "main" || workspace_id.trim().is_empty() {
        return Err(AppError::invalid_argument("请从主窗口笔记列表选择文件"));
    }
    run_blocking("note_reveal", move || {
        // Resolve the captured UUID on the worker, never the current workspace.
        let root = app
            .state::<AppState>()
            .workspace_root_by_id(&workspace_id)?;
        reveal_note_with(
            &root,
            &expected_workspace_root,
            &relative_path,
            super::system::reveal_verified_local_path,
        )
    })
    .await
}

fn reveal_note_with(
    root: &WorkspaceRoot,
    expected: &str,
    relative: &str,
    reveal: impl FnOnce(&Path) -> std::io::Result<()>,
) -> Result<(), AppError> {
    if expected.trim().is_empty()
        || normalize_root(expected) != normalize_root(&display_path(root.path()))
    {
        return Err(AppError::new(
            ErrorCode::WorkspaceInvalid,
            "工作区目录已变化，请重新右击笔记",
        ));
    }
    note_service::resolve_note(root, relative)?;
    // Keep every component open through the shell handoff. The shared guard
    // rejects links/junctions and on Windows prevents replacement or deletion.
    let (path, _guards) = crate::security::assets::guard_attachment_source(root, relative)?;
    reveal(&path).map_err(|error| {
        AppError::new(ErrorCode::IoError, "无法在资源管理器中显示笔记")
            .with_details(error.to_string())
    })
}

#[tauri::command]
pub async fn folder_create(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    parent: Option<String>,
    workspace_id: Option<String>,
    expected_workspace_root: Option<String>,
) -> Result<String, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let lock = workspace_lock(&state, &scope.root);
    let repo_locks = state.repo_locks.clone();
    run_blocking("folder_create", move || {
        let _repo_guard = repo_locks.try_acquire(scope.root.path())?;
        let _write_guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        ensure_current_create_root(
            &app.state::<AppState>(),
            &scope.id,
            &scope.root,
            expected_workspace_root.as_deref(),
        )?;
        workspace_service::create_folder(&scope.root, parent.as_deref(), &name)
    })
    .await
}

#[tauri::command]
pub async fn note_create(
    app: AppHandle,
    state: State<'_, AppState>,
    parent_relative_path: Option<String>,
    title: String,
    content: String,
    workspace_id: Option<String>,
    expected_workspace_root: Option<String>,
) -> Result<NoteDocument, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let workspace_id = scope.id;
    let root = scope.root;
    let partition = scope.partition;
    let meta_file = meta_path(&state, &partition);
    let lock = workspace_lock(&state, &root);
    let repo_locks = state.repo_locks.clone();
    run_blocking("note_create", move || {
        let _repo_guard = expected_workspace_root
            .as_ref()
            .map(|_| repo_locks.try_acquire(root.path()))
            .transpose()?;
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if expected_workspace_root.is_some() {
            ensure_current_create_root(
                &app.state::<AppState>(),
                &workspace_id,
                &root,
                expected_workspace_root.as_deref(),
            )?;
        }
        let document =
            note_service::create(&root, parent_relative_path.as_deref(), &title, &content)?;
        let mut meta = meta_service::load(&meta_file);
        meta_service::mark_opened(&mut meta, &document.relative_path);
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&partition);
        Ok(document)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyRequest {
    workspace_id: String,
    expected_workspace_root: String,
    folder: String,
    date: String,
    template: String,
    capture: Option<note_service::DailyCapture>,
}

#[tauri::command]
pub async fn note_daily(
    app: AppHandle,
    state: State<'_, AppState>,
    input: DailyRequest,
) -> Result<NoteDocument, AppError> {
    if input.workspace_id.trim().is_empty() || input.expected_workspace_root.trim().is_empty() {
        return Err(AppError::invalid_argument("缺少每日笔记的工作区"));
    }
    let scope = state.workspace_scope_for(Some(&input.workspace_id))?;
    let lock = workspace_lock(&state, &scope.root);
    let repo = state.repo_locks.clone();
    let data_dir = state.data_dir.clone();
    run_blocking("note_daily", move || {
        let _repo = repo.try_acquire(scope.root.path())?;
        let _guard = lock.lock().unwrap_or_else(|p| p.into_inner());
        ensure_current_create_root(
            &app.state::<AppState>(),
            &input.workspace_id,
            &scope.root,
            Some(&input.expected_workspace_root),
        )?;
        let path = note_service::daily_path(&input.folder, &input.date)?;
        if input.capture.is_some()
            && recovery_service::get(&data_dir, &scope.partition, &path)?.is_some()
        {
            return Err(AppError::new(
                ErrorCode::ExternalModificationConflict,
                "每日笔记有待处理的草稿，请先在主窗口保存或恢复",
            ));
        }
        let history =
            note_history::directory(&history_partition(&data_dir, &scope.partition), &path);
        let document = note_service::open_daily(
            &scope.root,
            &path,
            &input.template,
            input.capture.as_ref(),
            Some(&history),
        )?;
        search_service::invalidate(&scope.partition);
        Ok(document)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingLinkTargetRequest {
    workspace_id: String,
    expected_workspace_root: String,
    relative_path: String,
    infer_markdown_extension: bool,
}

fn prepare_workspace_link_target(
    state: &AppState,
    scope: &WorkspaceScope,
    input: &MissingLinkTargetRequest,
) -> Result<MissingLinkTarget, AppError> {
    if state.quit.is_active() {
        return Err(AppError::invalid_argument("正在退出，已取消创建链接笔记"));
    }
    ensure_current_create_root(
        state,
        &scope.id,
        &scope.root,
        Some(&input.expected_workspace_root),
    )?;
    let target = note_service::prepare_link_target(
        &scope.root,
        &input.relative_path,
        input.infer_markdown_extension,
    )?;
    ensure_link_target_has_no_draft(
        &state.data_dir,
        &scope.partition,
        &target.preview.relative_path,
        input.infer_markdown_extension,
    )?;
    Ok(target)
}

fn ensure_link_target_has_no_draft(
    data_dir: &Path,
    partition: &str,
    relative: &str,
    infer_markdown_extension: bool,
) -> Result<(), AppError> {
    let alternate = relative
        .strip_suffix(".md")
        .filter(|_| infer_markdown_extension)
        .map(|stem| format!("{stem}.markdown"));
    let paths = std::iter::once(relative).chain(alternate.as_deref());
    let conflict = || {
        AppError::new(
            ErrorCode::ExternalModificationConflict,
            "链接目标有未恢复的草稿，请先处理该草稿",
        )
    };
    for path in paths.clone() {
        if recovery_service::get(data_dir, partition, path)?.is_some() {
            return Err(conflict());
        }
    }
    // Recovery filenames are hashed from the path spelling. On Windows, another spelling
    // can name the same file even though its draft has a different storage key.
    #[cfg(windows)]
    {
        let paths = paths.map(str::to_lowercase).collect::<Vec<_>>();
        if recovery_service::list(data_dir, partition)?
            .iter()
            .any(|draft| paths.contains(&draft.relative_path.to_lowercase()))
        {
            return Err(conflict());
        }
    }
    Ok(())
}

fn link_target_scope(
    state: &AppState,
    input: &MissingLinkTargetRequest,
) -> Result<WorkspaceScope, AppError> {
    if input.workspace_id.trim().is_empty() || input.expected_workspace_root.trim().is_empty() {
        return Err(AppError::new(
            ErrorCode::WorkspaceInvalid,
            "无法确认链接笔记所属工作区",
        ));
    }
    state.workspace_scope_for(Some(&input.workspace_id))
}

#[tauri::command]
pub async fn note_prepare_link_target(
    app: AppHandle,
    state: State<'_, AppState>,
    input: MissingLinkTargetRequest,
) -> Result<LinkTargetPreview, AppError> {
    let scope = link_target_scope(&state, &input)?;
    let lock = workspace_lock(&state, &scope.root);
    run_blocking("note_prepare_link_target", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let target = prepare_workspace_link_target(&app.state::<AppState>(), &scope, &input)?;
        Ok(target.preview)
    })
    .await
}

#[tauri::command]
pub async fn note_create_link_target(
    app: AppHandle,
    state: State<'_, AppState>,
    input: MissingLinkTargetRequest,
    preview: LinkTargetPreview,
) -> Result<NoteDocument, AppError> {
    let scope = link_target_scope(&state, &input)?;
    let lock = workspace_lock(&state, &scope.root);
    let repo_locks = state.repo_locks.clone();
    run_blocking("note_create_link_target", move || {
        let _repo_guard = repo_locks.try_acquire(scope.root.path())?;
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let target = prepare_workspace_link_target(&app.state::<AppState>(), &scope, &input)?;
        let document = target.create(&preview)?;
        search_service::invalidate(&scope.partition);
        Ok(document)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateNoteRequest {
    workspace_id: String,
    expected_workspace_root: String,
    source_relative_path: String,
    target_parent: String,
    title: String,
    content: String,
}

#[tauri::command]
pub async fn note_duplicate(
    app: AppHandle,
    state: State<'_, AppState>,
    input: DuplicateNoteRequest,
) -> Result<NoteDocument, AppError> {
    let scope = state.workspace_scope_for(Some(&input.workspace_id))?;
    let lock = workspace_lock(&state, &scope.root);
    let repo_locks = state.repo_locks.clone();
    let meta_file = meta_path(&state, &scope.partition);
    run_blocking("note_duplicate", move || {
        let _repo_guard = repo_locks.try_acquire(scope.root.path())?;
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let state = app.state::<AppState>();
        if state.quit.is_active() {
            return Err(AppError::invalid_argument("正在退出，已取消另存"));
        }
        if input.expected_workspace_root.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "无法确认笔记所属目录",
            ));
        }
        ensure_current_create_root(
            &state,
            &scope.id,
            &scope.root,
            Some(&input.expected_workspace_root),
        )?;
        let document = note_service::duplicate(
            &scope.root,
            &input.source_relative_path,
            &input.target_parent,
            &input.title,
            &input.content,
        )?;
        let mut meta = meta_service::load(&meta_file);
        meta_service::mark_opened(&mut meta, &document.relative_path);
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&scope.partition);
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
    workspace_id: Option<String>,
    expected_workspace_root: Option<String>,
) -> Result<NoteDocument, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    // 会话预期的根必须与当前 UUID 解析出的根一致；缺少会话根同样拒绝，
    // 避免旧 WebView 缓存绕过重定位校验。
    let expected_root = expected_workspace_root
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::WorkspaceInvalid,
                "缺少会话所属的工作区根目录，已停止保存；请重新打开笔记",
            )
        })?;
    ensure_expected_root(scope.root.path(), Some(expected_root))?;
    let root = scope.root;
    let partition = scope.partition;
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
        let history =
            note_history::directory(&history_partition(&data_dir, &partition), &relative_path);
        let document = note_service::write_with_history(
            &root,
            &relative_path,
            &content,
            &expected_revision,
            Some(&history),
        )?;
        if let Err(error) =
            recovery_service::remove_matching(&data_dir, &partition, &relative_path, |d| {
                d.content == document.content && d.base_revision == expected_revision
            })
        {
            log::warn!("恢复草稿清理失败：{error}");
        }
        search_service::invalidate(&partition);
        Ok(document)
    })
    .await
}

#[tauri::command]
pub async fn note_rename(
    state: State<'_, AppState>,
    relative_path: String,
    new_name: String,
    workspace_id: Option<String>,
) -> Result<NoteDocument, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let root = scope.root;
    let partition = scope.partition;
    let history = history_partition(&state.data_dir, &partition);
    let meta_file = meta_path(&state, &partition);
    let lock = workspace_lock(&state, &root);
    run_blocking("note_rename", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let document = note_service::rename(&root, &relative_path, &new_name)?;
        transfer_history(&history, &relative_path, &document.relative_path);
        let mut meta = meta_service::load(&meta_file);
        meta_service::remap(&mut meta, &relative_path, &document.relative_path);
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&partition);
        Ok(document)
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveNotePlan {
    expected_workspace_root: String,
    expected_revision: String,
    content: String,
    expected_recovery: Option<MoveNoteRecovery>,
    #[serde(default)]
    rewrite_extensionless_self_links: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoveNoteRecovery {
    content: String,
    base_revision: String,
}

#[tauri::command]
pub async fn note_move(
    app: AppHandle,
    state: State<'_, AppState>,
    relative_path: String,
    new_parent_relative_path: String,
    workspace_id: Option<String>,
    plan: Option<MoveNotePlan>,
) -> Result<NoteDocument, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let root = scope.root;
    let partition = scope.partition;
    let meta_file = meta_path(&state, &partition);
    let data_dir = state.data_dir.clone();
    let lock = workspace_lock(&state, &root);
    let repo_locks = state.repo_locks.clone();
    run_blocking("note_move", move || {
        let _repo_guard = plan
            .as_ref()
            .map(|_| repo_locks.try_acquire(root.path()))
            .transpose()?;
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let document = if let Some(plan) = plan {
            let state = app.state::<AppState>();
            if state.quit.is_active() {
                return Err(AppError::new(
                    ErrorCode::OperationCancelled,
                    "正在退出，已取消移动",
                ));
            }
            if plan.expected_workspace_root.trim().is_empty() {
                return Err(AppError::new(
                    ErrorCode::WorkspaceInvalid,
                    "无法确认笔记所属目录",
                ));
            }
            ensure_current_create_root(
                &state,
                &scope.id,
                &root,
                Some(&plan.expected_workspace_root),
            )?;
            if recovery_service::has_other(&data_dir, &partition, &relative_path, |draft| {
                plan.expected_recovery.as_ref().is_some_and(|expected| {
                    draft.content == expected.content
                        && draft.base_revision == expected.base_revision
                })
            })? {
                return Err(AppError::new(
                    ErrorCode::UnsavedChanges,
                    "该笔记有待处理的恢复草稿，请先处理草稿再移动",
                ));
            }
            let target = note_service::planned_move_relative_path(
                &relative_path,
                &new_parent_relative_path,
            )?;
            if !relative_path.eq_ignore_ascii_case(&target)
                && recovery_service::get(&data_dir, &partition, &target)?.is_some()
            {
                return Err(AppError::new(
                    ErrorCode::UnsavedChanges,
                    "目标位置有待处理的恢复草稿，请先处理草稿再移动",
                ));
            }
            let document = note_service::move_note_with_content(
                &root,
                &relative_path,
                &new_parent_relative_path,
                &plan.content,
                &plan.expected_revision,
                plan.rewrite_extensionless_self_links,
            )?;
            if plan.expected_recovery.is_some()
                && !relative_path.eq_ignore_ascii_case(&document.relative_path)
            {
                if let Err(error) =
                    recovery_service::remove_matching(&data_dir, &partition, &relative_path, |d| {
                        plan.expected_recovery.as_ref().is_some_and(|e| {
                            d.content == e.content && d.base_revision == e.base_revision
                        })
                    })
                {
                    log::warn!("移动后恢复草稿清理失败：{error}");
                }
            }
            document
        } else {
            note_service::move_note(&root, &relative_path, &new_parent_relative_path)?
        };
        transfer_history(
            &history_partition(&data_dir, &partition),
            &relative_path,
            &document.relative_path,
        );
        let mut meta = meta_service::load(&meta_file);
        meta_service::remap(&mut meta, &relative_path, &document.relative_path);
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&partition);
        Ok(document)
    })
    .await
}

#[tauri::command]
pub async fn note_trash(
    app: AppHandle,
    state: State<'_, AppState>,
    relative_path: String,
    workspace_id: Option<String>,
    expected_workspace_root: Option<String>,
    expected_revision: Option<String>,
) -> Result<TrashItem, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let root = scope.root;
    let partition = scope.partition;
    let data_dir = state.data_dir.clone();
    let meta_file = meta_path(&state, &partition);
    let lock = workspace_lock(&state, &root);
    let repo_locks = state.repo_locks.clone();
    run_blocking("note_trash", move || {
        let _repo = repo_locks.try_acquire(root.path())?;
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let state = app.state::<AppState>();
        ensure_current_create_root(&state, &scope.id, &root, expected_workspace_root.as_deref())?;
        if state.quit.is_active()
            || expected_workspace_root.is_some()
                && state.current_workspace_id().as_deref() != Some(&scope.id)
        {
            return Err(AppError::invalid_argument(
                "当前工作区已变化或正在退出，操作已停止",
            ));
        }
        if let Some(expected) = expected_revision {
            let current = note_service::read(&root, &relative_path)?;
            if current.revision != expected
                || recovery_service::has_other(&data_dir, &partition, &relative_path, |d| {
                    d.content == current.content
                })?
            {
                return Err(AppError::new(
                    ErrorCode::ExternalModificationConflict,
                    "笔记已变化或有恢复草稿，请核对后重试",
                ));
            }
        }
        let item = trash_service::trash(&data_dir, &root, &partition, &relative_path)?;
        transfer_history(
            &history_partition(&data_dir, &partition),
            &relative_path,
            &format!("trash:{}", item.trash_id),
        );
        let mut meta = meta_service::load(&meta_file);
        meta_service::remove(&mut meta, &relative_path);
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&partition);
        Ok(item)
    })
    .await
}

#[tauri::command]
pub async fn note_restore(
    state: State<'_, AppState>,
    trash_id: String,
    workspace_id: Option<String>,
) -> Result<NoteDocument, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let root = scope.root;
    let partition = scope.partition;
    let data_dir = state.data_dir.clone();
    let meta_file = meta_path(&state, &partition);
    let lock = workspace_lock(&state, &root);
    run_blocking("note_restore", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let document = trash_service::restore(&data_dir, &root, &partition, &trash_id)?;
        transfer_history(
            &history_partition(&data_dir, &partition),
            &format!("trash:{trash_id}"),
            &document.relative_path,
        );
        let mut meta = meta_service::load(&meta_file);
        meta_service::mark_opened(&mut meta, &document.relative_path);
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&partition);
        Ok(document)
    })
    .await
}

#[tauri::command]
pub async fn trash_empty(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
    trash_ids: Vec<String>,
) -> Result<usize, AppError> {
    if window.label() != "main"
        || workspace_id.trim().is_empty()
        || expected_workspace_root.trim().is_empty()
    {
        return Err(AppError::invalid_argument("请从当前工作区回收站确认清空"));
    }
    let scope = state.workspace_scope_for(Some(&workspace_id))?;
    let lock = workspace_lock(&state, &scope.root);
    let data_dir = state.data_dir.clone();
    run_blocking("trash_empty", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let state = app.state::<AppState>();
        ensure_current_create_root(
            &state,
            &workspace_id,
            &scope.root,
            Some(&expected_workspace_root),
        )?;
        if state.quit.is_active() {
            return Err(AppError::new(
                ErrorCode::OperationCancelled,
                "正在退出，已取消清空",
            ));
        }
        trash_service::empty_selected(&data_dir, &scope.partition, &trash_ids)
    })
    .await
}

#[tauri::command]
pub async fn trash_list(
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<Vec<TrashItem>, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let partition = scope.partition;
    let data_dir = state.data_dir.clone();
    run_blocking("trash_list", move || {
        trash_service::list(&data_dir, &partition)
    })
    .await
}

#[tauri::command]
pub async fn note_stat(
    state: State<'_, AppState>,
    relative_path: String,
    workspace_id: Option<String>,
) -> Result<NoteStat, AppError> {
    let root = state.workspace_scope_for(workspace_id.as_deref())?.root;
    run_blocking("note_stat", move || {
        note_service::stat(&root, &relative_path)
    })
    .await
}

#[tauri::command]
pub async fn note_mark_opened(
    state: State<'_, AppState>,
    relative_path: String,
    workspace_id: Option<String>,
) -> Result<(), AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let root = scope.root;
    let meta_file = meta_path(&state, &scope.partition);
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
    workspace_id: Option<String>,
) -> Result<(), AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let root = scope.root;
    let meta_file = meta_path(&state, &scope.partition);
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
    writer: Option<uuid::Uuid>,
    state: State<'_, AppState>,
    relative_path: String,
    content: String,
    base_revision: String,
    workspace_id: Option<String>,
) -> Result<(), AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let lock = workspace_lock(&state, &scope.root);
    let partition = scope.partition;
    let data_dir = state.data_dir.clone();
    run_blocking("recovery_put", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        recovery_service::put_for_session(
            &data_dir,
            &partition,
            &relative_path,
            &content,
            &base_revision,
            writer,
        )
    })
    .await
}

#[tauri::command]
pub async fn recovery_get(
    state: State<'_, AppState>,
    relative_path: String,
    workspace_id: Option<String>,
) -> Result<Option<RecoveryDraft>, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let partition = scope.partition;
    let data_dir = state.data_dir.clone();
    run_blocking("recovery_get", move || {
        recovery_service::get(&data_dir, &partition, &relative_path)
    })
    .await
}

#[tauri::command]
pub async fn recovery_list(
    state: State<'_, AppState>,
    workspace_id: Option<String>,
) -> Result<Vec<RecoveryDraft>, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let partition = scope.partition;
    let data_dir = state.data_dir.clone();
    run_blocking("recovery_list", move || {
        recovery_service::list(&data_dir, &partition)
    })
    .await
}

#[tauri::command]
pub async fn recovery_delete(
    draft_id: String,
    state: State<'_, AppState>,
    relative_path: String,
    workspace_id: Option<String>,
) -> Result<(), AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let lock = workspace_lock(&state, &scope.root);
    let partition = scope.partition;
    let data_dir = state.data_dir.clone();
    run_blocking("recovery_delete", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        recovery_service::remove_matching(&data_dir, &partition, &relative_path, |draft| {
            draft.draft_id == draft_id
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::dto::NoteSummary;
    use tempfile::tempdir;

    #[test]
    fn reveal_note_selects_exact_markdown_file_and_propagates_shell_failure() {
        let directory = tempdir().unwrap();
        let root = WorkspaceRoot::new(directory.path()).unwrap();
        let relative = "子目录/中文 空格,笔记.markdown";
        std::fs::create_dir(root.path().join("子目录")).unwrap();
        let target = root.path().join(relative);
        std::fs::write(&target, "# 隔离测试").unwrap();
        reveal_note_with(&root, &display_path(root.path()), relative, |path| {
            assert_eq!(path, target.canonicalize().unwrap());
            Ok(())
        })
        .unwrap();
        assert_eq!(
            reveal_note_with(&root, &display_path(root.path()), relative, |_| {
                Err(std::io::Error::other("Explorer unavailable"))
            })
            .unwrap_err()
            .code,
            ErrorCode::IoError
        );
    }

    #[test]
    fn reveal_note_rejects_stale_root_missing_private_and_outside_files_before_shell() {
        let directory = tempdir().unwrap();
        let root = WorkspaceRoot::new(directory.path()).unwrap();
        let expected = display_path(root.path());
        std::fs::write(root.path().join("note.md"), "# 原文").unwrap();
        std::fs::write(root.path().join("other.txt"), "正文").unwrap();
        std::fs::create_dir(root.path().join(".quicknote")).unwrap();
        std::fs::write(root.path().join(".quicknote/private.md"), "私有").unwrap();
        for (expected, relative) in [
            ("", "note.md"),
            ("C:/another-root", "note.md"),
            (expected.as_str(), "../outside.md"),
            (expected.as_str(), "other.txt"),
            (expected.as_str(), ".quicknote/private.md"),
        ] {
            assert!(
                reveal_note_with(&root, expected, relative, |_| panic!("invalid handoff")).is_err()
            );
        }
        std::fs::remove_file(root.path().join("note.md")).unwrap();
        assert_eq!(
            reveal_note_with(&root, &expected, "note.md", |_| panic!("missing handoff"))
                .unwrap_err()
                .code,
            ErrorCode::NoteNotFound
        );
    }

    #[test]
    fn reveal_note_rejects_linked_directories_even_within_workspace() {
        let directory = tempdir().unwrap();
        let root = WorkspaceRoot::new(directory.path()).unwrap();
        let actual = root.path().join("actual");
        let alias = root.path().join("alias");
        std::fs::create_dir(&actual).unwrap();
        std::fs::write(actual.join("note.md"), "# 隔离测试").unwrap();
        #[cfg(windows)]
        {
            let result = std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .arg(&alias)
                .arg(&actual)
                .output()
                .unwrap();
            assert!(result.status.success(), "cannot create test junction");
        }
        #[cfg(not(windows))]
        std::os::unix::fs::symlink(&actual, &alias).unwrap();
        let result = reveal_note_with(&root, &display_path(root.path()), "alias/note.md", |_| {
            panic!("linked handoff")
        });
        #[cfg(windows)]
        std::fs::remove_dir(&alias).unwrap();
        #[cfg(not(windows))]
        std::fs::remove_file(&alias).unwrap();
        assert_eq!(result.unwrap_err().code, ErrorCode::InvalidPath);
    }

    #[test]
    fn missing_link_target_rejects_recovery_drafts_for_the_relevant_extensions() {
        let draft_state = tempdir().unwrap();
        let partition = "ws-test";
        let input = "Docs/Topic.md";
        let alternate = "Docs/Topic.markdown";
        recovery_service::put(
            draft_state.path(),
            partition,
            alternate,
            "恢复正文",
            "旧版本",
        )
        .unwrap();
        ensure_link_target_has_no_draft(draft_state.path(), partition, input, false).unwrap();
        assert_eq!(
            ensure_link_target_has_no_draft(draft_state.path(), partition, input, true)
                .unwrap_err()
                .code,
            ErrorCode::ExternalModificationConflict
        );
        #[cfg(windows)]
        {
            recovery_service::put(
                draft_state.path(),
                partition,
                "docs/topic.MD",
                "另一份恢复正文",
                "旧版本",
            )
            .unwrap();
            assert_eq!(
                ensure_link_target_has_no_draft(draft_state.path(), partition, input, false)
                    .unwrap_err()
                    .code,
                ErrorCode::ExternalModificationConflict
            );
        }
    }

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

    /// F04：会话预期根与当前解析根不一致时，写入入口必须拒绝。
    #[test]
    fn write_rejects_mismatched_expected_workspace_root() {
        let root = tempdir().expect("根目录");
        assert!(ensure_expected_root(root.path(), None).is_ok());
        assert!(ensure_expected_root(root.path(), Some("")).is_ok());
        assert!(ensure_expected_root(
            root.path(),
            Some(&format!("{}\\", root.path().to_string_lossy()))
        )
        .is_ok());
        assert_eq!(
            ensure_expected_root(root.path(), Some("C:\\another-root"))
                .expect_err("不同根目录必须拒绝")
                .code,
            ErrorCode::WorkspaceInvalid
        );
    }
}
