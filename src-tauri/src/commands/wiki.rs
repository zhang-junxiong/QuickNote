use std::path::Path;

use tauri::{AppHandle, Manager, WebviewWindow};

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::WorkspaceRoot;
use crate::services::ai_runtime::AiTask;
use crate::services::background::run_blocking;
use crate::services::wiki_browse::{self as browse, WikiPage, WikiPageSummary, WikiSummary};
use crate::services::wiki_model::*;
use crate::services::{wiki_publish as publish, wiki_scope as scopes};
use crate::state::AppState;

pub(super) async fn in_workspace<T, F>(
    app: AppHandle,
    workspace_id: String,
    work: F,
) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce(&WorkspaceRoot, &Path) -> Result<T, AppError> + Send + 'static,
{
    if workspace_id.is_empty() {
        return Err(AppError::invalid_argument("Wiki 操作需要工作区身份"));
    }
    let state = app.state::<AppState>();
    let scope = state.workspace_scope_for(Some(&workspace_id))?;
    let local = state.workspace_dir("wiki", &scope.partition);
    let locks = state.repo_locks.clone();
    let writes = state.note_locks.for_path(scope.root.path());
    let root = scope.root;
    run_blocking("wiki", move || {
        let _git = locks.try_acquire(root.path())?;
        let _files = writes
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let current = app
            .state::<AppState>()
            .workspace_root_by_id(&workspace_id)?;
        if root.path() != current.path() {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "工作区已重定位，请重新打开 Wiki",
            ));
        }
        work(&root, &local)
    })
    .await
}

pub(super) fn config_for(
    root: &WorkspaceRoot,
    local: &Path,
    source: &str,
) -> Result<WikiConfig, AppError> {
    let physical = checked_path(root, source, false)?;
    scopes::list(root, local)?
        .into_iter()
        .find(|config| {
            checked_path(root, &config.source_root_relative, false).is_ok_and(|p| p == physical)
        })
        .ok_or_else(|| AppError::invalid_argument("此文件夹尚未配置 Wiki"))
}

fn describe(
    root: &WorkspaceRoot,
    local: &Path,
    config: WikiConfig,
    git_conflict: bool,
) -> WikiSummary {
    let manifest = publish::load_manifest(root, &config.source_root_relative);
    let scan = if matches!(manifest, Ok(Some(_))) {
        scopes::scan(root, local, &config).ok()
    } else {
        None
    };
    let conflict = git_conflict || publish::has_pending(local, &config).unwrap_or(true);
    browse::summary(root, config, manifest, scan.as_ref(), conflict)
}

pub(super) fn ready(
    root: &WorkspaceRoot,
    local: &Path,
    config: &WikiConfig,
) -> Result<(), AppError> {
    browse::require_git_ready(root)?;
    if publish::has_pending(local, config)? {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "Wiki 发布中断，请先完成恢复",
        ));
    }
    Ok(())
}

pub(crate) fn require_complete_publications(local: &Path) -> Result<(), AppError> {
    if publish::has_any_pending(local)? {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "请先在 Wiki 中恢复中断的发布，再继续此操作",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn wiki_list(app: AppHandle, workspace_id: String) -> Result<Vec<WikiSummary>, AppError> {
    in_workspace(app, workspace_id, |root, local| {
        let conflict = browse::git_conflicted(root);
        Ok(scopes::list(root, local)?
            .into_iter()
            .map(|config| describe(root, local, config, conflict))
            .collect())
    })
    .await
}

#[tauri::command]
pub async fn wiki_folders(app: AppHandle, workspace_id: String) -> Result<Vec<String>, AppError> {
    in_workspace(app, workspace_id, |root, _| scopes::folders(root)).await
}

#[tauri::command]
pub async fn wiki_configure(
    app: AppHandle,
    workspace_id: String,
    source_root: String,
    scope_rules: ScopeRules,
) -> Result<WikiSummary, AppError> {
    in_workspace(app, workspace_id, move |root, local| {
        if let Ok(config) = config_for(root, local, &source_root) {
            ready(root, local, &config)?;
        }
        let config = scopes::configure(root, local, &source_root, scope_rules)?;
        Ok(describe(root, local, config, browse::git_conflicted(root)))
    })
    .await
}

#[tauri::command]
pub async fn wiki_documents(
    app: AppHandle,
    workspace_id: String,
    source_root: String,
    query: String,
) -> Result<Vec<WikiPageSummary>, AppError> {
    in_workspace(app, workspace_id, move |root, local| {
        let config = config_for(root, local, &source_root)?;
        let manifest = publish::load_manifest(root, &config.source_root_relative);
        let conflict = manifest.is_err()
            || browse::git_conflicted(root)
            || publish::has_pending(local, &config).unwrap_or(true);
        let manifest = manifest.unwrap_or(None);
        let scan = if manifest.is_some() {
            scopes::scan(root, local, &config).ok()
        } else {
            None
        };
        browse::documents(
            root,
            &config,
            manifest.as_ref(),
            scan.as_ref(),
            conflict,
            &query,
        )
    })
    .await
}

#[tauri::command]
pub async fn wiki_read(
    app: AppHandle,
    workspace_id: String,
    source_root: String,
    relative_path: String,
) -> Result<WikiPage, AppError> {
    in_workspace(app, workspace_id, move |root, local| {
        let config = config_for(root, local, &source_root)?;
        let manifest = publish::load_manifest(root, &config.source_root_relative);
        let conflict = manifest.is_err()
            || browse::git_conflicted(root)
            || publish::has_pending(local, &config).unwrap_or(true);
        let manifest = manifest.unwrap_or(None);
        let scan = if manifest.is_some() {
            scopes::scan(root, local, &config).ok()
        } else {
            None
        };
        browse::read_page(
            root,
            &config,
            &relative_path,
            manifest.as_ref(),
            scan.as_ref(),
            conflict,
        )
    })
    .await
}

#[tauri::command]
pub async fn wiki_save(
    app: AppHandle,
    workspace_id: String,
    source_root: String,
    relative_path: String,
    content: String,
    expected_revision: String,
    expected_workspace_root: String,
) -> Result<WikiPage, AppError> {
    in_workspace(app, workspace_id, move |root, local| {
        if expected_workspace_root.trim().is_empty() {
            return Err(AppError::new(
                ErrorCode::WorkspaceInvalid,
                "缺少打开文档时的工作区路径",
            ));
        }
        super::notes::ensure_expected_root(root.path(), Some(&expected_workspace_root))?;
        let config = config_for(root, local, &source_root)?;
        ready(root, local, &config)?;
        let manifest = publish::load_manifest(root, &config.source_root_relative)?;
        let scan = if manifest.is_some() {
            scopes::scan(root, local, &config).ok()
        } else {
            None
        };
        browse::save_page(root, &config, &relative_path, &content, &expected_revision)?;
        browse::read_page(
            root,
            &config,
            &relative_path,
            manifest.as_ref(),
            scan.as_ref(),
            false,
        )
    })
    .await
}

#[tauri::command]
pub async fn wiki_preview(
    app: AppHandle,
    workspace_id: String,
    source_root: String,
) -> Result<ReviewBatch, AppError> {
    in_workspace(app, workspace_id, move |root, local| {
        let config = config_for(root, local, &source_root)?;
        ready(root, local, &config)?;
        let scan = scopes::scan(root, local, &config)?;
        let docs = scopes::generate(&config, &scan);
        publish::preview(root, local, &config, &scan, docs)
    })
    .await
}

#[tauri::command]
pub async fn wiki_preview_restore(
    app: AppHandle,
    workspace_id: String,
    source_root: String,
    release_id: String,
) -> Result<ReviewBatch, AppError> {
    in_workspace(app, workspace_id, move |root, local| {
        let config = config_for(root, local, &source_root)?;
        ready(root, local, &config)?;
        let scan = scopes::scan(root, local, &config)?;
        publish::preview_restore(root, local, &config, &scan, &release_id)
    })
    .await
}

#[tauri::command]
pub async fn wiki_publish(
    app: AppHandle,
    window: WebviewWindow,
    workspace_id: String,
    source_root: String,
    batch_id: String,
    expected_review_revision: String,
    decisions: Vec<ReviewDecision>,
) -> Result<WikiManifest, AppError> {
    let runtime = app.state::<AppState>().ai.clone();
    let active_workspace = workspace_id.clone();
    let ai_caller = super::ai::require_main(&window);
    in_workspace(app, workspace_id, move |root, local| {
        let config = config_for(root, local, &source_root)?;
        ready(root, local, &config)?;
        let scan = scopes::scan(root, local, &config)?;
        let approval = publish::approval_scope(local, &batch_id, &expected_review_revision)?;
        let write = || {
            publish::publish(
                root,
                local,
                &config,
                &scan,
                &batch_id,
                &expected_review_revision,
                decisions,
            )
        };
        if let Some(approval) = approval {
            ai_caller?;
            if !approval.stamp.matches_workspace(&active_workspace)
                || approval.stamp.task() != AiTask::Wiki
            {
                return Err(AppError::new(
                    ErrorCode::AiScopeDenied,
                    "Wiki AI 审阅不属于此工作区",
                ));
            }
            runtime.with_stamp(&approval.stamp, &approval.paths, write)
        } else {
            write()
        }
    })
    .await
}

#[tauri::command]
pub async fn wiki_discard(
    app: AppHandle,
    workspace_id: String,
    batch_id: String,
) -> Result<(), AppError> {
    in_workspace(app, workspace_id, move |_, local| {
        publish::discard(local, &batch_id)
    })
    .await
}

#[tauri::command]
pub async fn wiki_history(
    app: AppHandle,
    workspace_id: String,
    source_root: String,
) -> Result<Vec<WikiRelease>, AppError> {
    in_workspace(app, workspace_id, move |root, local| {
        let config = config_for(root, local, &source_root)?;
        publish::history(root, &config)
    })
    .await
}

#[tauri::command]
pub async fn wiki_recover(
    app: AppHandle,
    workspace_id: String,
    source_root: String,
) -> Result<bool, AppError> {
    in_workspace(app, workspace_id, move |root, local| {
        let config = config_for(root, local, &source_root)?;
        browse::require_git_ready(root)?;
        publish::recover(root, local, &config)
    })
    .await
}
