use std::fs::{File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use pulldown_cmark::Options;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, EventTarget, Manager, State, WebviewWindow};

use crate::domain::dto::{
    ExternalDocument, ExternalLinkResult, ExternalOpenResult, ExternalReadingAction,
    ExternalReadingDirection, ExternalReadingPoint, ImportExternalResult, NoteDocument,
    ReadingTarget, WorkspaceOpenRequest, WorkspaceRelativeLinkPreview, WorkspaceRelativeLinkResult,
    MAX_NOTE_BYTES,
};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::{display_path, WorkspaceRoot};
use crate::security::assets::external_asset_parent;
use crate::services::background::run_blocking;
use crate::services::meta as meta_service;
use crate::services::note_images::{self, ImageSource};
use crate::services::notes as note_service;
use crate::services::open_files;
use crate::services::search as search_service;
use crate::services::workspace::format_system_time;
use crate::state::{AppState, ExternalDoc};

fn revision_of(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn read_external(
    path: &Path,
    id: &str,
    linked_parent: Option<&str>,
) -> Result<ExternalDocument, AppError> {
    let file = match linked_parent {
        Some(parent) => open_files::open_linked_markdown(path, parent)?,
        None => std::fs::File::open(path)?,
    };
    let metadata = file.metadata()?;
    let mut bytes = Vec::new();
    if metadata.len() <= MAX_NOTE_BYTES {
        file.take(MAX_NOTE_BYTES + 1).read_to_end(&mut bytes)?;
    }
    if metadata.len() > MAX_NOTE_BYTES || bytes.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::invalid_argument("外部笔记超过 8MB，暂不支持打开"));
    }
    let revision = revision_of(&bytes);
    let content = String::from_utf8(bytes)
        .map_err(|_| AppError::new(ErrorCode::IoError, "文件不是 UTF-8 编码，无法读取"))?;
    Ok(ExternalDocument {
        id: id.to_string(),
        path: display_path(path),
        name: path
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| display_path(path)),
        content,
        revision,
        modified_at: metadata.modified().ok().map(format_system_time),
    })
}

fn linked_external_parent(document: &ExternalDoc) -> Result<Option<&str>, AppError> {
    if !document.linked {
        return Ok(None);
    }
    document
        .parent_identity
        .as_deref()
        .map(Some)
        .ok_or_else(|| AppError::invalid_argument("无法验证链接笔记目录"))
}

fn save_external(
    document: &ExternalDoc,
    id: &str,
    content: &str,
    expected_revision: &str,
) -> Result<ExternalDocument, AppError> {
    if content.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::invalid_argument("外部笔记超过 8MB，无法保存"));
    }
    let path = &document.path;
    let linked_parent = linked_external_parent(document)?;
    // Keep the directory pinned through the write. The read closes its file
    // handle first so the atomic replacement of the document can proceed.
    let _parent_guard = linked_parent
        .map(|_| external_asset_parent(document))
        .transpose()?;
    let current = if linked_parent.is_some() {
        read_external(path, id, linked_parent)?.revision
    } else {
        revision_of(&std::fs::read(path)?)
    };
    if !current.eq_ignore_ascii_case(expected_revision.trim()) {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "外部文件已被其他程序修改，本次保存已取消",
        )
        .with_details(format!("expected={}", expected_revision.to_lowercase())));
    }
    atomic::write_atomic(path, content.as_bytes())?;
    read_external(path, id, linked_parent)
}

fn external_path(state: &AppState, id: &str) -> Result<PathBuf, AppError> {
    state
        .external_doc(id)
        .map(|doc| doc.path)
        .ok_or_else(|| AppError::new(ErrorCode::WorkspaceNotFound, "外部文档会话已结束"))
}

/// 外部文档窗口的 label 由会话 ID 派生。
fn external_window_label(id: &str) -> String {
    format!("external-{}", id.chars().take(8).collect::<String>())
}

fn raise_reading_window(window: &WebviewWindow) -> tauri::Result<()> {
    let restored = window.unminimize();
    let shown = window.show();
    let focused = window.set_focus();
    restored.and(shown).and(focused)
}

fn reading_focus_error(error: tauri::Error) -> AppError {
    AppError::internal("无法聚焦目标阅读窗口").with_details(error.to_string())
}

fn check_reading_token(token: &str) -> Result<(), AppError> {
    if token.len() != 36 || !uuid::Uuid::parse_str(token).is_ok_and(|value| !value.is_nil()) {
        return Err(AppError::invalid_argument("阅读位置标识无效"));
    }
    Ok(())
}

fn assert_live_external_source(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    label: &str,
) -> Result<(), AppError> {
    state.external_doc_for_window(id, label)?;
    if app.get_webview_window(label).is_none() {
        return Err(AppError::invalid_argument("外部文档会话已结束"));
    }
    Ok(())
}

fn assert_main_reading_window(label: &str) -> Result<(), AppError> {
    if label != "main" {
        return Err(AppError::invalid_argument("请在主窗口打开工作区笔记链接"));
    }
    Ok(())
}

fn assert_live_reading_source(
    app: &AppHandle,
    state: &AppState,
    origin: &ReadingTarget,
    label: &str,
) -> Result<(), AppError> {
    match origin {
        ReadingTarget::External { id, .. } => {
            check_reading_token(id)?;
            assert_live_external_source(app, state, id, label)
        }
        ReadingTarget::Workspace { .. } => {
            assert_main_reading_window(label)?;
            if app.get_webview_window(label).is_none() {
                return Err(AppError::invalid_argument("工作区窗口已关闭"));
            }
            Ok(())
        }
    }
}

fn deliver_workspace_reading(
    app: &AppHandle,
    state: &AppState,
    source: &WebviewWindow,
    id: &str,
    request: WorkspaceOpenRequest,
) -> Result<bool, AppError> {
    let Some(main) = app.get_webview_window("main") else {
        return Ok(false);
    };
    let live = || app.get_webview_window("main").is_some();
    if let Err(error) = raise_reading_window(&main) {
        return if live() {
            Err(reading_focus_error(error))
        } else {
            Ok(false)
        };
    }
    assert_live_external_source(app, state, id, source.label())?;
    let operation = state.queue_note_link(request)?;
    let announced = app.emit_to(
        EventTarget::webview_window("main"),
        "quicknote-open-files",
        (),
    );
    if !live() {
        state.remove_note_link(operation);
        return Ok(false);
    }
    if let Err(error) = announced {
        if state.remove_note_link(operation) {
            return Err(
                AppError::internal("无法交接工作区阅读位置").with_details(error.to_string())
            );
        }
    }
    Ok(true)
}

enum ExternalLinkSource {
    External {
        id: String,
        label: String,
        point: Option<String>,
    },
    Workspace {
        id: String,
        root: PathBuf,
        point: String,
    },
}

impl ExternalLinkSource {
    fn validate(&self, app: &AppHandle, state: &AppState) -> Result<(), AppError> {
        match self {
            Self::External { id, label, .. } => assert_live_external_source(app, state, id, label),
            Self::Workspace { id, root, .. } => {
                let current = current_relative_link_root(state, id)?;
                if current.path() != root || app.get_webview_window("main").is_none() {
                    return Err(changed_relative_link());
                }
                Ok(())
            }
        }
    }

    fn has_reading_point(&self) -> bool {
        !matches!(self, Self::External { point: None, .. })
    }

    fn into_reading_origin(self) -> Option<ReadingTarget> {
        match self {
            Self::External { id, point, .. } => {
                point.map(|point| ReadingTarget::External { id, point })
            }
            Self::Workspace { point, .. } => Some(ReadingTarget::Workspace { point }),
        }
    }
}

struct ExternalLinkOpen {
    source: ExternalLinkSource,
    parent_identity: String,
    fragment: Option<String>,
}

const WORKSPACE_RELATIVE_LINK_LIFETIME: Duration = Duration::from_secs(5 * 60);

struct WorkspaceRelativeLinkRequest {
    workspace_id: String,
    expected_workspace_root: String,
    source_path: String,
    href: String,
}

#[derive(Debug, PartialEq, Eq)]
struct WorkspaceRelativeLinkDestination {
    id: String,
    root: String,
    relative_path: String,
    name: String,
}

#[derive(Debug, PartialEq, Eq)]
struct WorkspaceRelativeLinkPlan {
    source_root: PathBuf,
    link: open_files::WorkspaceRelativeNoteLink,
    destination: Option<WorkspaceRelativeLinkDestination>,
}

struct WorkspaceRelativeLinkTicket {
    token: uuid::Uuid,
    expires: Instant,
    request: WorkspaceRelativeLinkRequest,
    plan: WorkspaceRelativeLinkPlan,
}

#[derive(Default)]
pub struct WorkspaceRelativeLinkPreviews(Mutex<Option<WorkspaceRelativeLinkTicket>>);

impl WorkspaceRelativeLinkPreviews {
    fn reserve(
        &self,
        request: WorkspaceRelativeLinkRequest,
        plan: WorkspaceRelativeLinkPlan,
    ) -> WorkspaceRelativeLinkPreview {
        let token = uuid::Uuid::new_v4();
        let preview = WorkspaceRelativeLinkPreview {
            token: token.to_string(),
            path: display_path(&plan.link.target.path),
            workspace_name: plan
                .destination
                .as_ref()
                .map(|destination| destination.name.clone()),
        };
        *self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(WorkspaceRelativeLinkTicket {
            token,
            expires: Instant::now() + WORKSPACE_RELATIVE_LINK_LIFETIME,
            request,
            plan,
        });
        preview
    }

    fn take(&self, token: uuid::Uuid) -> Result<WorkspaceRelativeLinkTicket, AppError> {
        let mut slot = self
            .0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !slot.as_ref().is_some_and(|ticket| ticket.token == token) {
            return Err(changed_relative_link());
        }
        slot.take()
            .filter(|ticket| ticket.expires > Instant::now())
            .ok_or_else(changed_relative_link)
    }
}

fn changed_relative_link() -> AppError {
    AppError::new(
        ErrorCode::InvalidPath,
        "链接来源或目标已变化，请重新打开链接并确认路径",
    )
}

fn current_relative_link_root(state: &AppState, id: &str) -> Result<WorkspaceRoot, AppError> {
    if state.current_workspace_id().as_deref() != Some(id) {
        return Err(changed_relative_link());
    }
    state.workspace_root_by_id(id)
}

fn resolve_workspace_relative_link(
    state: &AppState,
    request: &WorkspaceRelativeLinkRequest,
) -> Result<(WorkspaceRelativeLinkPlan, File), AppError> {
    let root = current_relative_link_root(state, &request.workspace_id)?;
    if request.expected_workspace_root.trim().is_empty() {
        return Err(changed_relative_link());
    }
    super::notes::ensure_expected_root(root.path(), Some(&request.expected_workspace_root))
        .map_err(|_| changed_relative_link())?;
    let (link, guard) = open_files::resolve_workspace_relative_note_link(
        &root,
        &request.source_path,
        &request.href,
    )?;
    let destination = state
        .workspace_for_path(&link.target.path)
        .map(|workspace| {
            let root = state.workspace_root_by_id(&workspace.id)?;
            let relative_path = link
                .target
                .path
                .strip_prefix(root.path())
                .map_err(|_| changed_relative_link())?;
            Ok::<_, AppError>(WorkspaceRelativeLinkDestination {
                id: workspace.id,
                root: display_path(root.path()),
                relative_path: relative_path
                    .to_str()
                    .ok_or_else(changed_relative_link)?
                    .replace('\\', "/"),
                name: workspace.name,
            })
        })
        .transpose()?;
    Ok((
        WorkspaceRelativeLinkPlan {
            source_root: root.path().to_path_buf(),
            link,
            destination,
        },
        guard,
    ))
}

/// 打开工作区外的 Markdown 文件，创建独立外部文档窗口。
/// 必须是 async 命令：同步命令在主线程创建窗口会与前端等待死锁。
/// 同一文件重复打开时复用既有会话与窗口，不产生第二个会话 ID。
#[tauri::command]
pub async fn external_open(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<ExternalOpenResult, AppError> {
    let _opening = state
        .quit
        .begin_editor_open()
        .ok_or_else(|| AppError::invalid_argument("正在退出 QuickNote，暂时无法打开外部文档"))?;
    let canonical = open_files::validate_markdown_file(Path::new(&path))?;
    if let Some(record) = state.workspace_for_path(&canonical) {
        return Err(AppError::new(
            ErrorCode::WorkspaceInvalid,
            format!("该文件属于工作区“{}”，请在工作区内打开", record.name),
        ));
    }
    open_external_window(&app, &state, canonical, None).await
}

#[tauri::command]
pub async fn external_open_link(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    id: String,
    href: String,
    origin_point: Option<String>,
) -> Result<ExternalLinkResult, AppError> {
    let source = state.external_doc_for_window(&id, window.label())?;
    if let Some(point) = &origin_point {
        check_reading_token(point)?;
    }
    let _opening = state
        .quit
        .begin_editor_open()
        .ok_or_else(|| AppError::invalid_argument("正在退出 QuickNote，暂时无法打开链接笔记"))?;
    let target = run_blocking("external_open_link", move || {
        let parent = source
            .parent_identity
            .as_deref()
            .ok_or_else(|| AppError::invalid_argument("无法验证外部文档目录，请重新打开文档"))?;
        open_files::resolve_external_note_link(&source.path, parent, &href)
    })
    .await?;
    assert_live_external_source(&app, &state, &id, window.label())?;
    if target
        .fragment
        .as_ref()
        .is_some_and(|fragment| fragment.len() > 8 * 1024)
    {
        return Err(AppError::invalid_argument("外部文档章节标识过长"));
    }
    if let Some(workspace) = state.workspace_for_path(&target.path) {
        let _serialized = state.external_opening.lock().await;
        let request = WorkspaceOpenRequest::Link {
            workspace_id: workspace.id,
            path: display_path(&target.path),
            fragment: target.fragment,
            origin: origin_point.map(|point| ExternalReadingPoint {
                id: id.clone(),
                point,
            }),
        };
        if !deliver_workspace_reading(&app, &state, &window, &id, request)? {
            return Err(AppError::invalid_argument("工作区窗口已关闭"));
        }
        return Ok(ExternalLinkResult::Workspace);
    }
    open_external_window(
        &app,
        &state,
        target.path,
        Some(ExternalLinkOpen {
            source: ExternalLinkSource::External {
                id,
                label: window.label().to_owned(),
                point: origin_point,
            },
            parent_identity: target.parent_identity,
            fragment: target.fragment,
        }),
    )
    .await
    .map(|document| ExternalLinkResult::External { document })
}

#[tauri::command]
pub async fn workspace_prepare_relative_link(
    app: AppHandle,
    previews: State<'_, WorkspaceRelativeLinkPreviews>,
    window: WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
    source_path: String,
    href: String,
) -> Result<WorkspaceRelativeLinkPreview, AppError> {
    assert_main_reading_window(window.label())?;
    if href
        .split_once('#')
        .is_some_and(|(_, fragment)| fragment.len() > 8 * 1024)
    {
        return Err(AppError::invalid_argument("链接章节标识过长"));
    }
    let state = app.state::<AppState>();
    let _opening = state
        .quit
        .begin_editor_open()
        .ok_or_else(|| AppError::invalid_argument("正在退出 QuickNote，暂时无法打开链接笔记"))?;
    let request = WorkspaceRelativeLinkRequest {
        workspace_id,
        expected_workspace_root,
        source_path,
        href,
    };
    let app_for_resolve = app.clone();
    let (request, plan) = run_blocking("workspace_prepare_relative_link", move || {
        let state = app_for_resolve.state::<AppState>();
        let (plan, _guard) = resolve_workspace_relative_link(&state, &request)?;
        Ok((request, plan))
    })
    .await?;
    if current_relative_link_root(&state, &request.workspace_id)?.path() != plan.source_root {
        return Err(changed_relative_link());
    }
    Ok(previews.reserve(request, plan))
}

#[tauri::command]
pub async fn workspace_confirm_relative_link(
    app: AppHandle,
    state: State<'_, AppState>,
    previews: State<'_, WorkspaceRelativeLinkPreviews>,
    window: WebviewWindow,
    token: String,
    origin_point: String,
) -> Result<WorkspaceRelativeLinkResult, AppError> {
    assert_main_reading_window(window.label())?;
    check_reading_token(&origin_point)?;
    check_reading_token(&token).map_err(|_| changed_relative_link())?;
    let token = uuid::Uuid::parse_str(&token).map_err(|_| changed_relative_link())?;
    let _opening = state
        .quit
        .begin_editor_open()
        .ok_or_else(|| AppError::invalid_argument("正在退出 QuickNote，暂时无法打开链接笔记"))?;
    let ticket = previews.take(token)?;
    let app_for_resolve = app.clone();
    let (plan, _target_guard, source_id) =
        run_blocking("workspace_confirm_relative_link", move || {
            let state = app_for_resolve.state::<AppState>();
            let (current, guard) = resolve_workspace_relative_link(&state, &ticket.request)
                .map_err(|_| changed_relative_link())?;
            if current != ticket.plan {
                return Err(changed_relative_link());
            }
            Ok((current, guard, ticket.request.workspace_id))
        })
        .await?;
    let source = ExternalLinkSource::Workspace {
        id: source_id,
        root: plan.source_root,
        point: origin_point,
    };
    let target = plan.link.target;
    if let Some(destination) = plan.destination {
        source.validate(&app, &state)?;
        if state
            .workspace_root_by_id(&destination.id)
            .map(|root| display_path(root.path()))?
            != destination.root
            || state
                .workspace_for_path(&target.path)
                .is_none_or(|record| record.id != destination.id)
        {
            return Err(changed_relative_link());
        }
        return Ok(WorkspaceRelativeLinkResult::Workspace {
            workspace_id: destination.id,
            workspace_root: destination.root,
            relative_path: destination.relative_path,
            fragment: target.fragment,
        });
    }
    open_external_window(
        &app,
        &state,
        target.path,
        Some(ExternalLinkOpen {
            source,
            parent_identity: target.parent_identity,
            fragment: target.fragment,
        }),
    )
    .await?;
    Ok(WorkspaceRelativeLinkResult::External)
}

#[tauri::command]
pub fn external_take_anchor(
    state: State<'_, AppState>,
    window: WebviewWindow,
    id: String,
) -> Result<Option<String>, AppError> {
    state.take_external_anchor(&id, window.label())
}

#[tauri::command]
pub fn external_take_reading_actions(
    state: State<'_, AppState>,
    window: WebviewWindow,
    id: String,
) -> Result<Vec<ExternalReadingAction>, AppError> {
    state.take_external_reading(&id, window.label())
}

fn notify_external_reading(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    label: &str,
    operation: Option<uuid::Uuid>,
) -> Result<(), AppError> {
    if let Err(error) = app.emit_to(
        EventTarget::webview_window(label),
        "quicknote:external-anchor",
        (),
    ) {
        if operation.is_some_and(|operation| state.remove_external_reading(id, operation)) {
            return Err(
                AppError::internal("无法交接外部文档阅读位置").with_details(error.to_string())
            );
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn external_traverse_reading(
    app: AppHandle,
    state: State<'_, AppState>,
    window: WebviewWindow,
    id: Option<String>,
    target: ReadingTarget,
    origin_point: String,
    direction: ExternalReadingDirection,
) -> Result<bool, AppError> {
    check_reading_token(&origin_point)?;
    let origin = match id {
        Some(id) => ReadingTarget::External {
            id,
            point: origin_point,
        },
        None => ReadingTarget::Workspace {
            point: origin_point,
        },
    };
    assert_live_reading_source(&app, &state, &origin, window.label())?;
    let _opening = state
        .quit
        .begin_editor_open()
        .ok_or_else(|| AppError::invalid_argument("正在退出 QuickNote，暂时无法跳转阅读位置"))?;
    let _serialized = state.external_opening.lock().await;
    assert_live_reading_source(&app, &state, &origin, window.label())?;
    let (target_id, point) = match target {
        ReadingTarget::External { id, point } => (id, point),
        ReadingTarget::Workspace { point } => {
            check_reading_token(&point)?;
            let ReadingTarget::External {
                id,
                point: origin_point,
            } = origin
            else {
                return Err(AppError::invalid_argument("工作区内部阅读跳转由编辑器处理"));
            };
            return deliver_workspace_reading(
                &app,
                &state,
                &window,
                &id,
                WorkspaceOpenRequest::Restore {
                    point,
                    direction,
                    origin: ExternalReadingPoint {
                        id: id.clone(),
                        point: origin_point,
                    },
                },
            );
        }
    };
    check_reading_token(&target_id)?;
    check_reading_token(&point)?;
    let Some(destination) = state.external_doc(&target_id) else {
        return Ok(false);
    };
    let Some(destination_window) = app.get_webview_window(&destination.window_label) else {
        return Ok(false);
    };
    let live = || {
        app.get_webview_window(&destination.window_label).is_some()
            && state
                .external_doc_for_window(&target_id, &destination.window_label)
                .is_ok()
    };
    if let Err(error) = raise_reading_window(&destination_window) {
        return if live() {
            Err(reading_focus_error(error))
        } else {
            Ok(false)
        };
    }
    if !live() {
        return Ok(false);
    }
    assert_live_reading_source(&app, &state, &origin, window.label())?;
    let action = ExternalReadingAction::Restore {
        point,
        direction,
        origin,
    };
    let Some(operation) =
        state.queue_external_reading(&target_id, &destination.window_label, action)?
    else {
        return Ok(false);
    };
    let announced = notify_external_reading(
        &app,
        &state,
        &target_id,
        &destination.window_label,
        Some(operation),
    );
    if !live() {
        state.remove_external_reading(&target_id, operation);
        return Ok(false);
    }
    announced?;
    // The receiving window now owns the request; its editor resolves the opaque point locally.
    Ok(true)
}

async fn open_external_window(
    app: &AppHandle,
    state: &AppState,
    canonical: PathBuf,
    link: Option<ExternalLinkOpen>,
) -> Result<ExternalOpenResult, AppError> {
    let _serialized = state.external_opening.lock().await;
    if let Some(source) = &link {
        source.source.validate(app, state)?;
        if matches!(source.source, ExternalLinkSource::Workspace { .. })
            && state.workspace_for_path(&canonical).is_some()
        {
            return Err(changed_relative_link());
        }
    }
    let link_parent = link.as_ref().map(|link| link.parent_identity.as_str());
    let name = canonical
        .file_name()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "外部文档".to_string());

    let existing = state
        .external_doc_by_path(&canonical)
        .and_then(|(id, doc)| {
            if let Some(window) = app.get_webview_window(&doc.window_label) {
                Some((id, doc, window))
            } else {
                // The replacement editor must not inherit handles to the closed window.
                state.remove_external_doc(&id);
                None
            }
        });
    let (id, label, previous_window) = if let Some((existing_id, doc, window)) = existing {
        if let Some(parent) = link_parent {
            if doc.path != canonical || doc.parent_identity.as_deref() != Some(parent) {
                return Err(AppError::invalid_argument(
                    "链接笔记的目录已变化，请重新打开文档",
                ));
            }
        }
        (existing_id, doc.window_label, Some(window))
    } else {
        let id = uuid::Uuid::new_v4().to_string();
        let label = external_window_label(&id);
        state.register_external_doc(
            &id,
            ExternalDoc {
                path: canonical.clone(),
                window_label: label.clone(),
                linked: link_parent.is_some(),
                parent_identity: link_parent.map(str::to_owned),
                pending_anchor: None,
            },
        );
        (id, label, None)
    };

    let reused = previous_window.is_some();
    let from_link = link.is_some();
    if let Some(window) = &previous_window {
        let focused = raise_reading_window(window);
        if link
            .as_ref()
            .is_some_and(|link| link.source.has_reading_point())
        {
            focused.map_err(reading_focus_error)?;
        }
    }

    let stage = || -> Result<Option<uuid::Uuid>, AppError> {
        let Some(link) = link else {
            return Ok(None);
        };
        link.source.validate(app, state)?;
        let Some(origin) = link.source.into_reading_origin() else {
            state.set_external_anchor(&id, link.fragment)?;
            return Ok(None);
        };
        let queued = state.queue_external_reading(
            &id,
            &label,
            ExternalReadingAction::Link {
                fragment: link.fragment,
                origin,
            },
        )?;
        queued
            .map(Some)
            .ok_or_else(|| AppError::invalid_argument("外部文档会话已结束"))
    };
    let operation = match stage() {
        Ok(token) => token,
        Err(error) => {
            if !reused {
                state.remove_external_doc(&id);
            }
            return Err(error);
        }
    };
    if previous_window.is_some() {
        if from_link {
            notify_external_reading(app, state, &id, &label, operation)?;
        }
        return Ok(ExternalOpenResult {
            id,
            path: display_path(&canonical),
            name,
            reused,
        });
    }

    let url = format!("index.html#/external?id={id}");
    let window_title = format!("{name} — QuickNote");
    let app_for_build = app.clone();
    let build = run_blocking("external_open", move || {
        tauri::WebviewWindowBuilder::new(&app_for_build, &label, tauri::WebviewUrl::App(url.into()))
            .title(window_title)
            .inner_size(960.0, 720.0)
            .min_inner_size(560.0, 420.0)
            .resizable(true)
            .build()
            .map_err(|error| {
                AppError::internal("打开外部文档窗口失败").with_details(error.to_string())
            })
    })
    .await;
    if let Err(error) = build {
        state.remove_external_doc(&id);
        return Err(error);
    }
    log::info!("已打开外部文档（独立会话）");
    Ok(ExternalOpenResult {
        id,
        path: display_path(&canonical),
        name,
        reused,
    })
}

#[tauri::command]
pub fn external_read(state: State<'_, AppState>, id: String) -> Result<ExternalDocument, AppError> {
    let document = state
        .external_doc(&id)
        .ok_or_else(|| AppError::new(ErrorCode::WorkspaceNotFound, "外部文档会话已结束"))?;
    read_external(&document.path, &id, linked_external_parent(&document)?)
}

#[tauri::command]
pub async fn external_write(
    state: State<'_, AppState>,
    id: String,
    content: String,
    expected_revision: String,
) -> Result<ExternalDocument, AppError> {
    let document = state
        .external_doc(&id)
        .ok_or_else(|| AppError::new(ErrorCode::WorkspaceNotFound, "外部文档会话已结束"))?;
    run_blocking("external_write", move || {
        save_external(&document, &id, &content, &expected_revision)
    })
    .await
}

#[tauri::command]
pub fn external_close(state: State<'_, AppState>, id: String) {
    state.remove_external_doc(&id);
}

/// 关闭外部文档窗口并结束会话。
/// 必须是 async 命令：在主线程销毁窗口会与前端等待死锁。
/// 会话已结束时仍按 label 关闭窗口，避免留下孤儿窗口。
#[tauri::command]
pub async fn external_close_window(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), AppError> {
    let label = state
        .remove_external_doc(&id)
        .map(|doc| doc.window_label)
        .unwrap_or_else(|| external_window_label(&id));
    if let Some(window) = app.get_webview_window(&label) {
        let _ = window.destroy();
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportAttachmentPreview {
    pub source: String,
    pub target: String,
    pub link: String,
    pub renamed: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub workspace_id: String,
    pub workspace_name: String,
    pub target_parent: String,
    pub target_directory: String,
    pub title: String,
    pub planned_relative_path: String,
    pub renamed: bool,
    pub attachments: Vec<ImportAttachmentPreview>,
    pub warnings: Vec<String>,
    /// 确认时必须原样回传；后端据此核对来源、根目录、目标名、冲突与附件计划。
    pub preview_token: String,
}

struct PlannedAttachment {
    source: PathBuf,
    target: PathBuf,
    relative: String,
    link: String,
    renamed: bool,
}

struct ImportPlan {
    title: String,
    relative_path: String,
    renamed: bool,
    content: String,
    attachments: Vec<PlannedAttachment>,
    warnings: Vec<String>,
}

impl ImportPlan {
    fn target_parent(&self) -> &str {
        self.relative_path
            .rsplit_once('/')
            .map_or("", |(parent, _)| parent)
    }
}

/// 预览导入目标：工作区根目录与默认 Inbox 必须区分，
/// 同时展示重名处理与将要复制的附件，且不写入任何文件。
#[tauri::command]
pub fn external_import_preview(
    state: State<'_, AppState>,
    id: String,
    workspace_id: String,
    parent_relative_path: Option<String>,
) -> Result<ImportPreview, AppError> {
    let source = external_path(&state, &id)?;
    let scope = state.workspace_scope_for(Some(&workspace_id))?;
    let record = state.workspace_record(&workspace_id)?;
    let plan = build_import_plan(&source, &scope.root, parent_relative_path.as_deref())?;
    let preview_token = import_preview_token(&source, &workspace_id, scope.root.path(), &plan)?;
    let target_parent = plan.target_parent().to_string();
    let target_directory = if target_parent.is_empty() {
        display_path(scope.root.path())
    } else {
        display_path(
            &scope
                .root
                .path()
                .join(target_parent.replace('/', std::path::MAIN_SEPARATOR_STR)),
        )
    };
    Ok(ImportPreview {
        workspace_id,
        workspace_name: record.name,
        target_parent,
        target_directory,
        title: plan.title,
        planned_relative_path: plan.relative_path,
        renamed: plan.renamed,
        attachments: plan
            .attachments
            .iter()
            .map(|item| ImportAttachmentPreview {
                source: display_path(&item.source),
                target: item.relative.clone(),
                link: item.link.clone(),
                renamed: item.renamed,
            })
            .collect(),
        warnings: plan.warnings,
        preview_token,
    })
}

/// 显式导入外部 Markdown 到指定工作区。保留源文件；确认必须绑定预览令牌。
#[tauri::command]
pub async fn external_import(
    state: State<'_, AppState>,
    id: String,
    workspace_id: String,
    parent_relative_path: Option<String>,
    preview_token: String,
) -> Result<ImportExternalResult, AppError> {
    let source = external_path(&state, &id)?;
    let scope = state.workspace_scope_for(Some(&workspace_id))?;
    let root = scope.root;
    let meta_file = state
        .workspace_dir("workspaces", &scope.partition)
        .join("meta.json");
    let partition = scope.partition;
    let lock = state.note_locks.for_path(root.path());
    let source_text = display_path(&source);
    run_blocking("external_import", move || {
        let _guard = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let plan = confirm_import_plan(
            &source,
            &workspace_id,
            &root,
            parent_relative_path.as_deref(),
            &preview_token,
        )?;
        let (document, copied) = execute_import_plan(&root, &plan)?;

        let mut meta = meta_service::load(&meta_file);
        meta_service::mark_opened(&mut meta, &document.relative_path);
        if let Err(error) = meta_service::save(&meta_file, &meta) {
            log::warn!("导入后保存元数据失败：{error}");
        }
        search_service::invalidate(&partition);
        log::info!("外部 Markdown 已导入工作区");
        Ok(ImportExternalResult {
            document,
            source_path: source_text,
            copied_attachments: copied,
            warnings: plan.warnings,
        })
    })
    .await
}

/// 确认时重算计划及令牌，来源或目标变化时在任何写入前要求重新预览。
fn confirm_import_plan(
    source: &Path,
    workspace_id: &str,
    root: &WorkspaceRoot,
    parent_relative_path: Option<&str>,
    preview_token: &str,
) -> Result<ImportPlan, AppError> {
    let plan = build_import_plan(source, root, parent_relative_path)?;
    let current_token = import_preview_token(source, workspace_id, root.path(), &plan)?;
    if !current_token.eq_ignore_ascii_case(preview_token.trim()) {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "导入预览已过期：目标、来源或附件已变化，请重新预览后再导入",
        ));
    }
    Ok(plan)
}

/// 预览令牌覆盖来源内容、目标工作区身份与根、目标父目录真实身份、
/// 目标相对路径、冲突方案和附件计划。
fn import_preview_token(
    source_note: &Path,
    workspace_id: &str,
    workspace_root: &Path,
    plan: &ImportPlan,
) -> Result<String, AppError> {
    let mut hasher = Sha256::new();
    hasher.update(b"quicknote-import-preview-v4");
    hasher.update(display_path(source_note).to_lowercase().as_bytes());
    let (source_hash, _) = hash_file(source_note)?;
    hasher.update(source_hash.as_bytes());
    hasher.update(workspace_id.as_bytes());
    hasher.update(display_path(workspace_root).to_lowercase().as_bytes());
    // 从实际生成的路径绑定父目录，包括未显式指定时的默认 Inbox。
    let note_parent = workspace_root.join(plan.target_parent());
    hasher.update(import_target_identity(workspace_root, &note_parent)?.as_bytes());
    let mut attachment_dirs: Vec<String> = Vec::new();
    for item in &plan.attachments {
        if let Some(parent) = item.target.parent() {
            attachment_dirs.push(import_target_identity(workspace_root, parent)?);
        }
    }
    attachment_dirs.sort();
    attachment_dirs.dedup();
    for identity in attachment_dirs {
        hasher.update(identity.as_bytes());
    }
    hasher.update(plan.relative_path.to_ascii_lowercase().as_bytes());
    hasher.update(plan.content.as_bytes());
    for item in &plan.attachments {
        let (hash, _) = hash_file(&item.source)?;
        hasher.update(display_path(&item.source).to_lowercase().as_bytes());
        hasher.update(hash.as_bytes());
        hasher.update(item.relative.to_ascii_lowercase().as_bytes());
        hasher.update(item.link.as_bytes());
    }
    Ok(format!("{:x}", hasher.finalize()))
}

/// 目标目录的真实身份；目录尚不存在时取最近的已存在祖先，
/// 并校验其真实路径仍在工作区内。
fn import_target_identity(workspace_root: &Path, directory: &Path) -> Result<String, AppError> {
    // 取最近的已存在目录：目标目录尚不存在，或中间条目被普通文件占用时，
    // 仍以最近的目录祖先作为身份，具体创建失败留给提交阶段给出明确错误。
    let existing = nearest_existing_directory(directory)
        .ok_or_else(|| AppError::invalid_argument("导入目标目录不存在"))?;
    let canonical = existing.canonicalize().map_err(|error| {
        AppError::new(ErrorCode::InvalidPath, "导入目标目录无法解析")
            .with_details(error.to_string())
    })?;
    if !canonical.starts_with(workspace_root) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "导入目标目录逃逸出工作区",
        ));
    }
    crate::filesystem::paths::directory_identity(&canonical)
}

fn nearest_existing_ancestor(path: &Path) -> Option<PathBuf> {
    let mut current = Some(path);
    while let Some(candidate) = current {
        if candidate.exists() {
            return Some(candidate.to_path_buf());
        }
        current = candidate.parent();
    }
    None
}

fn nearest_existing_directory(path: &Path) -> Option<PathBuf> {
    let mut current = Some(path);
    while let Some(candidate) = current {
        if candidate.is_dir() {
            return Some(candidate.to_path_buf());
        }
        current = candidate.parent();
    }
    None
}

fn hash_file(path: &Path) -> Result<(String, u64), AppError> {
    let bytes = std::fs::read(path)?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    Ok((format!("{:x}", hasher.finalize()), bytes.len() as u64))
}

fn build_import_plan(
    source_note: &Path,
    root: &WorkspaceRoot,
    parent_relative_path: Option<&str>,
) -> Result<ImportPlan, AppError> {
    let bytes = std::fs::read(source_note)?;
    if bytes.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::invalid_argument("源文件超过 8MB，无法导入"));
    }
    let content = String::from_utf8(bytes)
        .map_err(|_| AppError::new(ErrorCode::IoError, "源文件不是 UTF-8 编码"))?;
    let title = source_note
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "导入的笔记".to_string());
    let (relative_path, renamed) =
        note_service::preview_create_target(root, parent_relative_path, &title)?;
    let (rewritten, attachments, warnings) = rewrite_attachments(
        &content,
        source_note.parent().unwrap_or_else(|| Path::new(".")),
        root,
        &relative_path,
    );
    Ok(ImportPlan {
        title,
        relative_path,
        renamed,
        content: rewritten,
        attachments,
        warnings,
    })
}

/// 执行已确认的导入计划：附件全部复制成功后才创建笔记；
/// 任一步失败都清理本次复制，保证不会留下指向缺失附件的笔记或本次残留。
fn execute_import_plan(
    root: &WorkspaceRoot,
    plan: &ImportPlan,
) -> Result<(NoteDocument, Vec<String>), AppError> {
    let copied = copy_planned_attachments(plan, root)?;
    match note_service::create_at(root, &plan.relative_path, &plan.content) {
        Ok(document) => Ok((document, copied)),
        Err(error) => {
            cleanup_copied_attachments(plan, root);
            Err(error)
        }
    }
}

fn copy_planned_attachments(
    plan: &ImportPlan,
    root: &WorkspaceRoot,
) -> Result<Vec<String>, AppError> {
    let mut copied: Vec<PathBuf> = Vec::new();
    let result = (|| -> Result<Vec<String>, AppError> {
        for item in &plan.attachments {
            let parent = item
                .target
                .parent()
                .ok_or_else(|| AppError::invalid_argument("附件目录无效"))?;
            // 创建目录前先校验最近的已存在祖先仍在工作区内，
            // 防止 assets 等中间目录被链接/目录联接解析到库外后才发生写入。
            let existing = nearest_existing_ancestor(parent)
                .ok_or_else(|| AppError::invalid_argument("附件目录不存在"))?;
            let canonical_existing = existing.canonicalize()?;
            if !canonical_existing.starts_with(root.path()) {
                return Err(AppError::new(
                    ErrorCode::PathOutsideWorkspace,
                    "附件目标逃逸出工作区",
                ));
            }
            std::fs::create_dir_all(parent).map_err(|error| {
                AppError::new(ErrorCode::IoError, "复制附件失败：附件目录不可用")
                    .with_details(error.to_string())
            })?;
            let canonical_parent = parent.canonicalize()?;
            if !canonical_parent.starts_with(root.path()) {
                return Err(AppError::new(
                    ErrorCode::PathOutsideWorkspace,
                    "附件目标逃逸出工作区",
                ));
            }
            // create_new 保证绝不覆盖目标位置已有的用户文件。
            let mut output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&item.target)
                .map_err(|error| {
                    AppError::new(ErrorCode::IoError, "复制附件失败，目标可能已存在")
                        .with_details(error.to_string())
                })?;
            copied.push(item.target.clone());
            let mut input = std::fs::File::open(&item.source)?;
            std::io::copy(&mut input, &mut output)?;
        }
        Ok(plan
            .attachments
            .iter()
            .map(|item| item.relative.clone())
            .collect())
    })();
    if result.is_err() {
        for path in copied.iter().rev() {
            let _ = std::fs::remove_file(path);
        }
        remove_empty_import_dir(root);
    }
    result
}

/// 导入失败时清理空附件目录；只删除空目录，不影响用户已有内容。
fn remove_empty_import_dir(root: &WorkspaceRoot) {
    let directory = root.path().join("assets").join("imported");
    let _ = std::fs::remove_dir(&directory);
}

fn cleanup_copied_attachments(plan: &ImportPlan, root: &WorkspaceRoot) {
    for item in plan.attachments.iter().rev() {
        let _ = std::fs::remove_file(&item.target);
    }
    remove_empty_import_dir(root);
}

fn attachment_sources(content: &str) -> Vec<(ImageSource, bool)> {
    let options =
        Options::ENABLE_TABLES | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS | Options::ENABLE_MATH;
    let (images, inline_links) = note_images::import_sources(content, options);
    let mut sources: Vec<_> = images.into_iter().map(|image| (image, true)).collect();
    let mut inline_links = inline_links.into_iter().peekable();

    let mut image_tags = note_images::raw_image_tags(content).peekable();
    let bytes = content.as_bytes();
    let mut search = 0usize;
    while search + 1 < bytes.len() {
        let Some(offset) = content[search..].find("](") else {
            break;
        };
        let open = search + offset;
        while inline_links.peek().is_some_and(|link| link.end <= open) {
            inline_links.next();
        }
        if !inline_links.peek().is_some_and(|link| link.contains(&open)) {
            // A literal in a definition title, code, or metadata is not an attachment use.
            search = open + 2;
            continue;
        }
        while image_tags.peek().is_some_and(|tag| tag.end <= open) {
            image_tags.next();
        }
        if let Some(tag) = image_tags.peek().filter(|tag| tag.contains(&open)) {
            // Markdown-looking text in an image attribute is literal, even in an unsupported tag.
            search = tag.end;
            continue;
        }
        let mut cursor = open + 2;
        while cursor < bytes.len() && (bytes[cursor] == b' ' || bytes[cursor] == b'\t') {
            cursor += 1;
        }
        if cursor >= bytes.len() {
            break;
        }
        // 尖括号目标允许包含空格，必须整体取到 `>` 为止，不能按空白截断。
        // 重写时连同尖括号一起替换为百分号编码目标，兼容项目编辑器解析器与资源协议。
        let (destination, dest_start, dest_end, close_paren) = if bytes[cursor] == b'<' {
            let Some(close_offset) = content[cursor + 1..].find('>') else {
                break;
            };
            let close = cursor + 1 + close_offset;
            let Some(paren_offset) = content[close + 1..].find(')') else {
                break;
            };
            (
                content[cursor + 1..close].to_string(),
                cursor,
                close + 1,
                close + 1 + paren_offset,
            )
        } else {
            let Some(paren_offset) = content[cursor..].find(')') else {
                break;
            };
            let paren = cursor + paren_offset;
            let inner = &content[cursor..paren];
            // 普通目标以第一个空白结束，其后是可选标题。
            let target = inner.split_whitespace().next().unwrap_or("");
            (target.to_string(), cursor, cursor + target.len(), paren)
        };
        search = close_paren + 1;
        sources.push((
            ImageSource {
                range: dest_start..dest_end,
                url: destination,
            },
            false,
        ));
    }
    sources.sort_by_key(|(source, _)| source.range.start);
    sources
}

fn rewrite_attachments(
    content: &str,
    source_dir: &Path,
    root: &WorkspaceRoot,
    note_relative: &str,
) -> (String, Vec<PlannedAttachment>, Vec<String>) {
    let mut replacements: Vec<(usize, usize, String)> = Vec::new();
    let mut attachments = Vec::new();
    let mut warnings = Vec::new();
    let mut planned_names: Vec<String> = Vec::new();
    let mut written_through = 0;
    for (source, escape_image_path) in attachment_sources(content) {
        if source.range.start < written_through {
            continue;
        }
        let target_only = source.url.trim();
        if target_only.is_empty()
            || target_only.starts_with("http://")
            || target_only.starts_with("https://")
            || target_only.starts_with("mailto:")
            || target_only.starts_with("data:")
            || target_only.starts_with('#')
            || target_only.starts_with('/')
            || target_only.starts_with('\\')
        {
            continue;
        }
        // 先分离真正的链接片段，再做百分号解码；
        // `a%23b.png` 解码后是文件名中的 `#`，不是片段分隔符。
        let (raw_target, suffix) = target_only
            .split_once('#')
            .map(|(file, anchor)| (file, format!("#{anchor}")))
            .unwrap_or((target_only, String::new()));
        let decoded = percent_decode(raw_target);
        let has_drive = decoded
            .as_bytes()
            .get(1)
            .map(|value| *value == b':')
            .unwrap_or(false);
        if has_drive {
            warnings.push(format!("跳过绝对路径附件：{target_only}"));
            continue;
        }
        let candidate = source_dir.join(decoded.replace('/', std::path::MAIN_SEPARATOR_STR));
        let canonical = match candidate.canonicalize() {
            Ok(path) => path,
            Err(_) => {
                warnings.push(format!("附件不存在，保留原链接：{target_only}"));
                continue;
            }
        };
        let source_root = source_dir
            .canonicalize()
            .unwrap_or_else(|_| source_dir.to_path_buf());
        if !canonical.starts_with(&source_root) || !canonical.is_file() {
            warnings.push(format!("附件位于源目录之外，已保留原链接：{target_only}"));
            continue;
        }
        let name = match canonical.file_name() {
            Some(value) => value.to_string_lossy().to_string(),
            None => {
                warnings.push(format!("附件缺少文件名：{target_only}"));
                continue;
            }
        };
        match plan_attachment_target(root, &name, &mut planned_names) {
            Ok((relative, target, renamed)) => {
                let asset_link = relative_link(note_relative, &relative);
                let mut link = format_link_target(&asset_link, &suffix);
                if escape_image_path {
                    link = link.replace('&', "%26").replace('\'', "%27");
                }
                written_through = source.range.end;
                replacements.push((source.range.start, source.range.end, link.clone()));
                attachments.push(PlannedAttachment {
                    source: canonical,
                    target,
                    relative,
                    link,
                    renamed,
                });
            }
            Err(error) => warnings.push(format!(
                "无法规划附件目标（{target_only}）：{}",
                error.message
            )),
        }
    }
    if replacements.is_empty() {
        return (content.to_string(), attachments, warnings);
    }
    let mut output = String::with_capacity(content.len() + 32);
    let mut cursor = 0usize;
    for (start, end, replacement) in replacements {
        output.push_str(&content[cursor..start]);
        output.push_str(&replacement);
        cursor = end;
    }
    output.push_str(&content[cursor..]);
    (output, attachments, warnings)
}

/// 规划附件在工作区附件目录中的唯一目标名；不创建文件。
fn plan_attachment_target(
    root: &WorkspaceRoot,
    name: &str,
    planned_names: &mut Vec<String>,
) -> Result<(String, PathBuf, bool), AppError> {
    let stem = Path::new(name)
        .file_stem()
        .map(|value| value.to_string_lossy().to_string())
        .unwrap_or_else(|| "attachment".to_string());
    let extension = Path::new(name)
        .extension()
        .map(|value| format!(".{}", value.to_string_lossy()))
        .unwrap_or_default();
    for index in 0..10_000 {
        let candidate = if index == 0 {
            name.to_string()
        } else {
            format!("{stem}-{index}{extension}")
        };
        if planned_names
            .iter()
            .any(|existing| existing.eq_ignore_ascii_case(&candidate))
        {
            continue;
        }
        let relative = format!("assets/imported/{candidate}");
        let target = root.join_checked(&relative)?;
        if !target.exists() {
            planned_names.push(candidate.clone());
            return Ok((relative, target, candidate != name));
        }
    }
    Err(AppError::internal("附件命名冲突过多"))
}

/// 取出冷启动或二次启动排队的文件路径。
#[tauri::command]
pub fn open_files_take(state: State<'_, AppState>) -> Vec<String> {
    state.take_open_files()
}

#[tauri::command]
pub fn open_note_links_take(
    state: State<'_, AppState>,
    window: WebviewWindow,
) -> Result<Vec<WorkspaceOpenRequest>, AppError> {
    assert_main_reading_window(window.label())?;
    Ok(state.take_note_links())
}

/// 生成 Markdown 链接目标：空格与括号必须百分号编码，
/// 项目编辑器解析器与资源协议都以编码后的形式解析真实附件。
fn format_link_target(relative: &str, suffix: &str) -> String {
    let mut output = String::with_capacity(relative.len() + suffix.len() + 8);
    for ch in relative.chars() {
        match ch {
            ' ' => output.push_str("%20"),
            '(' => output.push_str("%28"),
            ')' => output.push_str("%29"),
            '%' => output.push_str("%25"),
            '#' => output.push_str("%23"),
            _ => output.push(ch),
        }
    }
    output.push_str(suffix);
    output
}

fn relative_link(note_relative: &str, asset_relative: &str) -> String {
    let note_parent: Vec<&str> = note_relative.split('/').collect();
    let note_parent = &note_parent[..note_parent.len().saturating_sub(1)];
    let asset: Vec<&str> = asset_relative.split('/').collect();
    let common = note_parent
        .iter()
        .zip(asset.iter())
        .take_while(|(left, right)| left == right)
        .count();
    let mut parts: Vec<String> =
        std::iter::repeat_n("..".to_string(), note_parent.len() - common).collect();
    parts.extend(asset[common..].iter().map(|item| item.to_string()));
    parts.join("/")
}

fn percent_decode(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut output = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[index + 1..index + 3]).ok();
            if let Some(byte) = hex.and_then(|text| u8::from_str_radix(text, 16).ok()) {
                output.push(byte);
                index += 3;
                continue;
            }
        }
        output.push(bytes[index]);
        index += 1;
    }
    String::from_utf8_lossy(&output).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_reading_tokens_use_uuid_length_and_leave_origin_opaque() {
        let origin = ExternalReadingPoint {
            id: uuid::Uuid::new_v4().to_string(),
            point: uuid::Uuid::new_v4().to_string(),
        };
        let point = uuid::Uuid::new_v4().to_string();
        assert!(check_reading_token(&point).is_ok());
        for invalid in [
            "",
            "snapshot-data",
            &"a".repeat(100),
            "00000000-0000-0000-0000-000000000000",
        ] {
            assert!(check_reading_token(invalid).is_err());
        }
        assert!(check_reading_token(&point.replace('-', "")).is_err());
        let restore = ExternalReadingAction::Restore {
            point: point.clone(),
            direction: ExternalReadingDirection::Forward,
            origin: ReadingTarget::External {
                id: origin.id.clone(),
                point: origin.point.clone(),
            },
        };
        assert_eq!(
            serde_json::to_value(restore).unwrap(),
            serde_json::json!({
                "kind": "restore", "direction": "forward", "point": point,
                "origin": { "kind": "external", "id": origin.id, "point": origin.point },
            })
        );
        assert_eq!(
            serde_json::to_value(ExternalReadingAction::Link {
                fragment: None,
                origin: ReadingTarget::External {
                    id: origin.id.clone(),
                    point: origin.point.clone(),
                },
            })
            .unwrap(),
            serde_json::json!({
                "kind": "link", "fragment": null,
                "origin": { "kind": "external", "id": origin.id, "point": origin.point },
            })
        );
    }

    #[test]
    fn workspace_reading_results_use_fixed_main_and_opaque_points() {
        let api = serde_json::json!({ "kind": "workspace", "point": "opaque" });
        let parsed: ReadingTarget = serde_json::from_value(api.clone()).unwrap();
        assert_eq!(
            parsed,
            ReadingTarget::Workspace {
                point: "opaque".into(),
            }
        );
        assert!(serde_json::from_value::<ReadingTarget>(serde_json::json!({
            "kind": "workspace", "point": "opaque", "id": "external-spoof",
        }))
        .is_err());
        assert!(assert_main_reading_window("main").is_ok());
        for label in ["external-12345678", "quick-capture", "main-copy"] {
            assert!(assert_main_reading_window(label).is_err());
        }

        let origin = ExternalReadingPoint {
            id: "external-id".into(),
            point: "external-opaque".into(),
        };
        assert_eq!(
            serde_json::to_value(ExternalReadingAction::Link {
                fragment: Some("标题".into()),
                origin: parsed.clone(),
            })
            .unwrap(),
            serde_json::json!({
                "kind": "link", "fragment": "标题", "origin": api,
            })
        );
        assert_eq!(
            serde_json::to_value(ExternalReadingAction::Restore {
                point: "target".into(),
                direction: ExternalReadingDirection::Back,
                origin: parsed,
            })
            .unwrap(),
            serde_json::json!({
                "kind": "restore", "point": "target", "direction": "back", "origin": api,
            })
        );
        assert_eq!(
            serde_json::to_value(WorkspaceOpenRequest::Link {
                path: "note.md".into(),
                fragment: Some(String::new()),
                workspace_id: "registered-id".into(),
                origin: Some(origin.clone()),
            })
            .unwrap(),
            serde_json::json!({
                "kind": "link", "path": "note.md", "fragment": "", "workspaceId": "registered-id",
                "origin": { "id": "external-id", "point": "external-opaque" },
            })
        );
        assert_eq!(
            serde_json::to_value(WorkspaceOpenRequest::Restore {
                point: "workspace-opaque".into(),
                direction: ExternalReadingDirection::Forward,
                origin,
            })
            .unwrap(),
            serde_json::json!({
                "kind": "restore", "point": "workspace-opaque", "direction": "forward",
                "origin": { "id": "external-id", "point": "external-opaque" },
            })
        );
        assert_eq!(
            serde_json::to_value(ExternalLinkResult::Workspace).unwrap(),
            serde_json::json!({ "kind": "workspace" })
        );
        assert_eq!(
            serde_json::to_value(ExternalLinkResult::External {
                document: ExternalOpenResult {
                    id: "external-id".into(),
                    path: "outside.md".into(),
                    name: "outside.md".into(),
                    reused: true,
                },
            })
            .unwrap(),
            serde_json::json!({
                "kind": "external", "id": "external-id", "path": "outside.md",
                "name": "outside.md", "reused": true,
            })
        );
    }

    #[test]
    fn workspace_relative_preview_tickets_are_bounded_expiring_and_single_use() {
        let home = tempfile::tempdir().unwrap();
        let directory = home.path().join("Main");
        std::fs::create_dir(&directory).unwrap();
        std::fs::write(directory.join("Source.md"), "# Main").unwrap();
        std::fs::write(home.path().join("Other.markdown"), "# Other").unwrap();
        let root = WorkspaceRoot::new(&directory).unwrap();
        let previews = WorkspaceRelativeLinkPreviews::default();
        let prepare = || {
            let (link, _guard) = open_files::resolve_workspace_relative_note_link(
                &root,
                "Source.md",
                "../Other.markdown#",
            )
            .unwrap();
            previews.reserve(
                WorkspaceRelativeLinkRequest {
                    workspace_id: "main-workspace".into(),
                    expected_workspace_root: display_path(root.path()),
                    source_path: "Source.md".into(),
                    href: "../Other.markdown#".into(),
                },
                WorkspaceRelativeLinkPlan {
                    source_root: root.path().to_path_buf(),
                    link,
                    destination: None,
                },
            )
        };
        let superseded = uuid::Uuid::parse_str(&prepare().token).unwrap();
        let preview = prepare();
        assert!(preview.path.ends_with("Other.markdown"));
        assert_eq!(preview.workspace_name, None);
        let live = uuid::Uuid::parse_str(&preview.token).unwrap();
        assert!(previews.take(superseded).is_err());
        let ticket = previews.take(live).unwrap();
        assert_eq!(ticket.plan.link.target.fragment.as_deref(), Some(""));
        assert!(previews.take(live).is_err());

        let expires = uuid::Uuid::parse_str(&prepare().token).unwrap();
        previews.0.lock().unwrap().as_mut().unwrap().expires = Instant::now();
        assert!(previews.take(expires).is_err());
        assert!(previews.0.lock().unwrap().is_none());

        assert_eq!(
            serde_json::to_value(WorkspaceRelativeLinkResult::Workspace {
                workspace_id: "neighbor".into(),
                workspace_root: "root".into(),
                relative_path: "Other.markdown".into(),
                fragment: None,
            })
            .unwrap(),
            serde_json::json!({
                "kind": "workspace", "workspaceId": "neighbor", "workspaceRoot": "root",
                "relativePath": "Other.markdown", "fragment": null,
            })
        );
    }

    use std::fs;

    fn linked_save_fixture(dir: &Path, content: &str) -> ExternalDoc {
        fs::create_dir(dir).unwrap();
        let path = dir.join("示例.md");
        fs::write(&path, content).unwrap();
        let path = path.canonicalize().unwrap();
        let identity =
            crate::filesystem::paths::directory_identity(path.parent().unwrap()).unwrap();
        ExternalDoc {
            path,
            window_label: "external-save-fixture".into(),
            parent_identity: Some(identity),
            linked: true,
            pending_anchor: None,
        }
    }

    #[test]
    fn linked_save_rejects_replaced_parent_with_matching_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("open");
        let original_dir = temp.path().join("original");
        let content = "# 原稿\n";
        let document = linked_save_fixture(&dir, content);
        let loaded = read_external(
            &document.path,
            "linked",
            linked_external_parent(&document).unwrap(),
        )
        .unwrap();

        fs::rename(&dir, &original_dir).unwrap();
        fs::create_dir(&dir).unwrap();
        fs::write(&document.path, content).unwrap();

        let error = save_external(&document, "linked", "# 修改\n", &loaded.revision).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidPath);
        assert_eq!(fs::read_to_string(&document.path).unwrap(), content);
        let original_path = original_dir.join(document.path.file_name().unwrap());
        assert_eq!(fs::read_to_string(original_path).unwrap(), content);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    }

    #[test]
    fn linked_save_accepts_normal_save_and_same_byte_safe_save() {
        let temp = tempfile::tempdir().unwrap();
        let original = "# 原稿\n";
        let document = linked_save_fixture(&temp.path().join("open"), original);
        let first = save_external(
            &document,
            "linked",
            "# 第一次保存\n",
            &revision_of(original.as_bytes()),
        )
        .unwrap();
        assert_eq!(first.content, "# 第一次保存\n");
        assert_eq!(fs::read_to_string(&document.path).unwrap(), first.content);

        atomic::write_atomic(&document.path, first.content.as_bytes()).unwrap();
        let second = save_external(&document, "linked", "# 第二次保存\n", &first.revision).unwrap();
        assert_eq!(second.content, "# 第二次保存\n");
        assert_ne!(second.revision, first.revision);

        atomic::write_atomic(&document.path, b"External editor change\n").unwrap();
        let error = save_external(&document, "linked", "# 修改\n", &second.revision).unwrap_err();
        assert_eq!(error.code, ErrorCode::ExternalModificationConflict);
        assert_eq!(
            fs::read(&document.path).unwrap(),
            b"External editor change\n"
        );
    }

    /// 测试辅助：规划并实际复制附件，返回重写后的正文、附件相对路径与警告。
    fn plan_and_copy(
        content: &str,
        source_dir: &Path,
        root: &WorkspaceRoot,
        note_relative: &str,
    ) -> (String, Vec<String>, Vec<String>) {
        let (rewritten, attachments, warnings) =
            rewrite_attachments(content, source_dir, root, note_relative);
        let plan = ImportPlan {
            title: "T".to_string(),
            relative_path: note_relative.to_string(),
            renamed: false,
            content: rewritten.clone(),
            attachments,
            warnings,
        };
        let copied = copy_planned_attachments(&plan, root).expect("复制附件");
        (rewritten, copied, plan.warnings)
    }

    #[test]
    fn computes_relative_asset_links() {
        assert_eq!(
            relative_link("Inbox/note.md", "assets/imported/a.png"),
            "../assets/imported/a.png"
        );
        assert_eq!(
            relative_link("root.md", "assets/imported/a.png"),
            "assets/imported/a.png"
        );
    }

    #[test]
    fn rewrites_relative_images_and_copies_them() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(source_dir.join("images")).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(source_dir.join("images").join("a.png"), b"png").expect("图片");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let content = "# T\n\n![图](images/a.png)\n";
        let (rewritten, copied, warnings) =
            plan_and_copy(content, &source_dir, &root, "Inbox/T.md");
        assert!(warnings.is_empty());
        assert_eq!(copied.len(), 1);
        assert!(rewritten.contains("../assets/imported/a.png"));
        assert!(workspace
            .join("assets")
            .join("imported")
            .join("a.png")
            .exists());
    }

    #[test]
    fn preview_and_import_rebase_sized_images_without_copying_literal_or_unsafe_sources() {
        let external = tempfile::tempdir().expect("外部目录");
        let workspace = tempfile::tempdir().expect("工作区目录");
        let root = WorkspaceRoot::new(workspace.path()).expect("根目录");
        let source = external.path().join("原件.md");
        let markdown = concat!(
            "<img width=\"240\" src=\"./A%23B &amp; C.png\" alt=\"说明 [literal](example.png)\" />\r\n",
            "**后续正文** <IMG src='small.png' width='80px' title='图二'><!---->\r\n\r\n",
            "`<img src='example.png' width='50'>`\r\n\r\n",
            "```md\r\n<img src='example.png' width='80'>\r\n```\r\n\r\n",
            "<img src='example.png' width='40' title='[inert](example.png)' onload='unsafe()'>\r\n\r\n",
            "<img src='https&colon;//example.invalid/example.png' width='40'>\r\n",
        );
        fs::write(&source, markdown).unwrap();
        fs::write(external.path().join("A#B & C.png"), b"large fixture").unwrap();
        fs::write(external.path().join("small.png"), b"small fixture").unwrap();
        fs::write(external.path().join("example.png"), b"never copied").unwrap();

        let plan = build_import_plan(&source, &root, Some("")).expect("预览");
        assert!(plan.warnings.is_empty(), "{:?}", plan.warnings);
        assert_eq!(plan.attachments.len(), 2);
        assert!(!workspace.path().join("assets").exists());
        let token = import_preview_token(&source, "workspace-a", root.path(), &plan).unwrap();
        let confirmed =
            confirm_import_plan(&source, "workspace-a", &root, Some(""), &token).unwrap();
        let (document, copied) = execute_import_plan(&root, &confirmed).unwrap();
        assert_eq!(copied.len(), 2);
        assert_eq!(
            document.content,
            markdown
                .replace("./A%23B &amp; C.png", "assets/imported/A%23B%20%26%20C.png")
                .replace("src='small.png'", "src='assets/imported/small.png'")
        );
        assert_eq!(fs::read_to_string(&source).unwrap(), markdown);
        assert_eq!(
            fs::read(workspace.path().join("assets/imported/A#B & C.png")).unwrap(),
            b"large fixture"
        );
        assert_eq!(
            fs::read(workspace.path().join("assets/imported/small.png")).unwrap(),
            b"small fixture"
        );
        assert!(!workspace
            .path()
            .join("assets/imported/example.png")
            .exists());
    }

    #[test]
    fn preview_and_import_copies_only_effective_reference_image_definitions() {
        let parent = tempfile::tempdir().expect("临时目录");
        let external = parent.path().join("external");
        let workspace = parent.path().join("workspace");
        fs::create_dir_all(external.join("images")).unwrap();
        fs::create_dir(&workspace).unwrap();
        let root = WorkspaceRoot::new(&workspace).unwrap();
        let source = external.join("引用式图片.md");
        let markdown = concat!(
            "---\r\nexample: |\r\n  ![元数据][unused]\r\n---\r\n\r\n",
            "![主图][图 片]\r\n![图 片][]\r\n![图 片]\r\n[查看][图   片]\r\n\r\n",
            "[![第二张][SECOND]](https://example.invalid/)\r\n\r\n",
            "![包含 ![说明文字中的图片][unused] 的说明][图 片]\r\n\r\n",
            "`![代码示例][unused]`\r\n\r\n",
            "```md\r\n![代码中的图片][unused]\r\n```\r\n\r\n",
            "<!-- ![注释示例][unused] -->\r\n\r\n",
            "![外部][remote] ![越界][outside] ![非图][text] ![无定义][missing]\r\n\r\n",
            "[图   片]: <images/测试%20A%23B.png> \"原始标题 [示例](literal.png)\"\r\n",
            "[图 片]: shadow.png \"重复定义\"\r\n",
            "[unused]: unused.png \"只在示例中被引用 [示例](literal.png)\"\r\n",
            "[remote]: https&colon;//example.invalid/picture.png\r\n",
            "[outside]: ../outside.png\r\n",
            "[text]: note.txt\r\n\r\n",
            "> [second]:\r\n>   <images/第二张 &amp; 图.webp> '保留标题'\r\n",
        );
        fs::write(&source, markdown).unwrap();
        fs::write(external.join("images/测试 A#B.png"), b"fixture one").unwrap();
        fs::write(external.join("images/第二张 & 图.webp"), b"fixture two").unwrap();
        for path in ["shadow.png", "unused.png", "literal.png", "note.txt"] {
            fs::write(external.join(path), b"excluded").unwrap();
        }
        fs::write(parent.path().join("outside.png"), b"outside").unwrap();

        let plan = build_import_plan(&source, &root, Some("")).expect("预览");
        assert_eq!(plan.attachments.len(), 2);
        assert_eq!(plan.warnings.len(), 1, "{:?}", plan.warnings);
        assert!(plan.warnings[0].contains("源目录之外"));
        assert!(!workspace.join("assets").exists());
        let token = import_preview_token(&source, "workspace-a", root.path(), &plan).unwrap();
        let confirmed =
            confirm_import_plan(&source, "workspace-a", &root, Some(""), &token).unwrap();
        let (document, copied) = execute_import_plan(&root, &confirmed).unwrap();
        assert_eq!(
            copied,
            [
                "assets/imported/测试 A#B.png",
                "assets/imported/第二张 & 图.webp"
            ]
        );
        assert_eq!(
            document.content,
            markdown
                .replace(
                    "images/测试%20A%23B.png",
                    "assets/imported/测试%20A%23B.png"
                )
                .replace(
                    "images/第二张 &amp; 图.webp",
                    "assets/imported/第二张%20%26%20图.webp"
                )
        );
        assert_eq!(fs::read_to_string(&source).unwrap(), markdown);
        assert_eq!(
            fs::read(workspace.join(&copied[0])).unwrap(),
            b"fixture one"
        );
        assert_eq!(
            fs::read(workspace.join(&copied[1])).unwrap(),
            b"fixture two"
        );
        assert_eq!(
            fs::read_dir(workspace.join("assets/imported"))
                .unwrap()
                .count(),
            2
        );
    }

    #[test]
    fn reference_attachment_keeps_escaped_label_balanced_path_and_title() {
        let content = "![图][A\\]]\n\n[A\\]]: images/test\\(copy\\).png \"raw title\"\n";
        let sources = attachment_sources(content);
        let [(image, _)] = sources.as_slice() else {
            panic!("expected one reference attachment");
        };
        assert_eq!(&content[image.range.clone()], "images/test\\(copy\\).png");
        assert_eq!(image.url, "images/test(copy).png");
    }

    #[test]
    fn decodes_percent_encoded_paths() {
        assert_eq!(percent_decode("a%20b.png"), "a b.png");
    }

    /// F07：尖括号路径的附件链接必须被重写并复制。
    #[test]
    fn rewrites_angle_bracket_attachment_paths() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(source_dir.join("images")).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(source_dir.join("images").join("a.png"), b"png").expect("图片");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let content = "# T\n\n![图](<images/a.png>)\n";
        let (rewritten, copied, warnings) =
            plan_and_copy(content, &source_dir, &root, "Inbox/T.md");
        assert!(warnings.is_empty());
        assert_eq!(copied.len(), 1);
        assert!(rewritten.contains("../assets/imported/a.png"));
        assert!(!rewritten.contains("<images/a.png>"));
        assert!(workspace
            .join("assets")
            .join("imported")
            .join("a.png")
            .exists());
    }

    /// F07：百分号编码路径的附件链接必须被重写并复制。
    #[test]
    fn rewrites_percent_encoded_attachment_paths() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(source_dir.join("images")).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(source_dir.join("images").join("a b.png"), b"png").expect("图片");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let content = "# T\n\n![图](images/a%20b.png)\n";
        let (rewritten, copied, warnings) =
            plan_and_copy(content, &source_dir, &root, "Inbox/T.md");
        assert!(warnings.is_empty());
        assert_eq!(copied.len(), 1);
        // 含空格的目标必须百分号编码，项目解析器与资源协议才能解析到真实附件。
        assert!(rewritten.contains("../assets/imported/a%20b.png"));
        assert!(!rewritten.contains("images/a%20b.png"));
        assert!(workspace
            .join("assets")
            .join("imported")
            .join("a b.png")
            .exists());
    }

    /// F07：尖括号内带空格的合法路径不能被按空白截断。
    #[test]
    fn rewrites_angle_bracket_paths_with_spaces() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(source_dir.join("images")).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(source_dir.join("images").join("a b.png"), b"png").expect("图片");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let content = "# T\n\n![图](<images/a b.png>)\n";
        let (rewritten, copied, warnings) =
            plan_and_copy(content, &source_dir, &root, "Inbox/T.md");
        assert!(warnings.is_empty());
        assert_eq!(copied.len(), 1);
        assert!(rewritten.contains("../assets/imported/a%20b.png"));
        assert!(!rewritten.contains("images/a b.png"));
        assert!(!rewritten.contains('<'));
        assert!(workspace
            .join("assets")
            .join("imported")
            .join("a b.png")
            .exists());
    }

    /// F07：尖括号内的百分号编码路径同样要解码、复制并保持有效目标。
    #[test]
    fn rewrites_percent_encoded_angle_bracket_paths() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(source_dir.join("images")).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(source_dir.join("images").join("a b.png"), b"png").expect("图片");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let content = "# T\n\n![图](<images/a%20b.png>)\n";
        let (rewritten, copied, warnings) =
            plan_and_copy(content, &source_dir, &root, "Inbox/T.md");
        assert!(warnings.is_empty());
        assert_eq!(copied.len(), 1);
        assert!(rewritten.contains("../assets/imported/a%20b.png"));
        assert!(!rewritten.contains('<'));
    }

    /// F07：普通目标带标题时只替换目标，标题原样保留。
    #[test]
    fn keeps_link_title_when_rewriting_target() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(source_dir.join("images")).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(source_dir.join("images").join("a.png"), b"png").expect("图片");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let content = "# T\n\n![图](images/a.png \"标题\")\n";
        let (rewritten, copied, warnings) =
            plan_and_copy(content, &source_dir, &root, "Inbox/T.md");
        assert!(warnings.is_empty());
        assert_eq!(copied.len(), 1);
        assert!(rewritten.contains("../assets/imported/a.png \"标题\""));
    }

    /// F07：导入不得修改原件。
    #[test]
    fn rewriting_keeps_source_file_untouched() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(source_dir.join("images")).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(source_dir.join("images").join("a.png"), b"png").expect("图片");
        let source_note = source_dir.join("note.md");
        let original = "# T\n\n![图](images/a.png)\n";
        std::fs::write(&source_note, original).expect("写原件");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let (rewritten, _copied, _warnings) =
            plan_and_copy(original, &source_dir, &root, "Inbox/T.md");
        assert_ne!(rewritten, original);
        // 原件保持原样，导入是复制而不是移动。
        assert_eq!(std::fs::read_to_string(&source_note).unwrap(), original);
    }

    #[test]
    fn leaves_external_links_untouched() {
        let parent = tempfile::tempdir().expect("临时目录");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(&workspace).expect("工作区");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let content = "[link](https://example.com) ![x](C:/a.png)\n";
        let (rewritten, copied, warnings) = plan_and_copy(content, parent.path(), &root, "a.md");
        assert_eq!(rewritten, content);
        assert!(copied.is_empty());
        assert_eq!(warnings.len(), 1);
    }

    /// F07：`%23` 是文件名中的 `#`，不能被误当成链接片段而截断。
    #[test]
    fn percent_encoded_hash_stays_in_file_name() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(source_dir.join("images")).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(source_dir.join("images").join("a#b.png"), b"png").expect("图片");

        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let content = "# T\n\n![井号](images/a%23b.png)\n";
        let (rewritten, copied, warnings) =
            plan_and_copy(content, &source_dir, &root, "Inbox/T.md");
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(copied, vec!["assets/imported/a#b.png".to_string()]);
        assert!(rewritten.contains("../assets/imported/a%23b.png"));
        assert!(!rewritten.contains("images/a%23b.png"));
        assert!(workspace
            .join("assets")
            .join("imported")
            .join("a#b.png")
            .exists());

        // 输出链接必须能被真实资源解析器加载。
        std::fs::write(workspace.join("Inbox").join("T.md"), &rewritten).expect("写导入笔记");
        let resolved = crate::security::assets::resolve_asset(
            &root,
            "Inbox/T.md",
            "../assets/imported/a%23b.png",
        )
        .expect("导入后的附件链接必须可解析");
        assert!(resolved.ends_with("a#b.png"));
    }

    /// F07：真正的链接片段要在分离后保留，不参与附件文件名解析。
    #[test]
    fn real_fragment_is_preserved_after_rewrite() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(source_dir.join("images")).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(source_dir.join("images").join("a b.png"), b"png").expect("图片");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let (rewritten, copied, warnings) = plan_and_copy(
            "![图](<images/a b.png#section-2>)",
            &source_dir,
            &root,
            "Inbox/T.md",
        );
        assert!(warnings.is_empty(), "{warnings:?}");
        assert_eq!(copied.len(), 1);
        assert!(rewritten.contains("../assets/imported/a%20b.png#section-2"));
    }

    /// F07：预览后目标被占用或来源变化时，令牌必须失效，确认不能改写未预览的 `a-2.md`。
    #[test]
    fn preview_token_invalidates_when_target_or_source_changes() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(&source_dir).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        let source = source_dir.join("a.md");
        fs::write(&source, "# A\n").expect("源文件");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let first = build_import_plan(&source, &root, Some("Inbox")).expect("首次预览");
        assert_eq!(first.relative_path, "Inbox/a.md");
        let first_token =
            import_preview_token(&source, "workspace-a", root.path(), &first).expect("令牌");

        // 预览后目标被占用：重新预览会规划 a-2.md，旧令牌必须失效。
        fs::write(workspace.join("Inbox").join("a.md"), "occupied").expect("占用目标");
        let second = build_import_plan(&source, &root, Some("Inbox")).expect("再次预览");
        assert_eq!(second.relative_path, "Inbox/a-2.md");
        let second_token =
            import_preview_token(&source, "workspace-a", root.path(), &second).expect("令牌");
        assert_ne!(first_token, second_token);

        // 预览后来源变化：即使目标名相同，令牌也必须失效。
        fs::write(&source, "# A changed\n").expect("修改源文件");
        let third = build_import_plan(&source, &root, Some("Inbox")).expect("来源变化预览");
        let third_token =
            import_preview_token(&source, "workspace-a", root.path(), &third).expect("令牌");
        assert_ne!(second_token, third_token);
    }

    /// F07：预览后父目录被同路径替换或解析到库外时，
    /// 目录身份变化必须使旧令牌失效，且不得在库外创建任何文件。
    #[test]
    fn preview_token_invalidates_when_parent_directory_is_replaced() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(&source_dir).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        let source = source_dir.join("a.md");
        fs::write(&source, "# A\n").expect("源文件");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let first = build_import_plan(&source, &root, Some("Inbox")).expect("首次预览");
        let first_token =
            import_preview_token(&source, "workspace-a", root.path(), &first).expect("令牌");

        // 同路径目录被替换：目录身份变化，旧令牌不可继续使用。
        fs::rename(workspace.join("Inbox"), workspace.join("Inbox-old")).expect("移走旧目录");
        fs::create_dir_all(workspace.join("Inbox")).expect("创建替代目录");
        let second = build_import_plan(&source, &root, Some("Inbox")).expect("替换后预览");
        let second_token =
            import_preview_token(&source, "workspace-a", root.path(), &second).expect("新令牌");
        assert_ne!(first_token, second_token);

        // 父目录解析到库外：预览阶段即拒绝，不产生可执行令牌或库外文件。
        let outside = tempfile::tempdir().expect("库外目录");
        fs::remove_dir_all(workspace.join("Inbox")).expect("移除目录");
        #[cfg(windows)]
        let link_result =
            std::os::windows::fs::symlink_dir(outside.path(), workspace.join("Inbox"));
        #[cfg(not(windows))]
        let link_result = std::os::unix::fs::symlink(outside.path(), workspace.join("Inbox"));
        if link_result.is_err() {
            eprintln!("当前环境不允许创建目录链接，跳过父目录越界预览测试");
            return;
        }
        let error = build_import_plan(&source, &root, Some("Inbox"))
            .err()
            .expect("库外父目录必须拒绝");
        assert_eq!(error.code, ErrorCode::PathOutsideWorkspace);
        assert!(fs::read_dir(outside.path())
            .expect("库外目录")
            .next()
            .is_none());
        assert!(!workspace.join("Inbox").join("a.md").exists());
        assert!(!workspace.join("assets").exists(), "拒绝时不得留下附件目录");
    }

    #[test]
    fn default_inbox_preview_binds_the_actual_parent_directory() {
        let directory = tempfile::tempdir().expect("临时目录");
        let workspace = directory.path().join("notes");
        let inbox = workspace.join("Inbox");
        fs::create_dir_all(&inbox).expect("创建 Inbox");
        let source = directory.path().join("a.md");
        fs::write(&source, "# A\n").expect("写入源笔记");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let default = build_import_plan(&source, &root, None).expect("默认目录预览");
        let explicit = build_import_plan(&source, &root, Some("Inbox")).expect("显式目录预览");
        assert_eq!(default.relative_path, "Inbox/a.md");
        assert_eq!(default.target_parent(), "Inbox");
        let default_token =
            import_preview_token(&source, "workspace-a", root.path(), &default).expect("默认令牌");
        let explicit_token =
            import_preview_token(&source, "workspace-a", root.path(), &explicit).expect("显式令牌");
        assert_eq!(default_token, explicit_token);

        fs::rename(&inbox, workspace.join("Inbox-old")).expect("移走旧 Inbox");
        fs::create_dir(&inbox).expect("创建替代 Inbox");
        let replacement = build_import_plan(&source, &root, None).expect("替换后预览");
        assert_eq!(replacement.relative_path, default.relative_path);
        let replacement_token =
            import_preview_token(&source, "workspace-a", root.path(), &replacement)
                .expect("替换后令牌");
        assert_ne!(default_token, replacement_token);
        assert!(!inbox.join("a.md").exists());
    }

    #[cfg(windows)]
    #[test]
    fn default_inbox_import_rejects_replacement_with_same_creation_time() {
        use std::fs::FileTimes;
        use std::os::windows::fs::{FileTimesExt, OpenOptionsExt};
        use windows_sys::Win32::Storage::FileSystem::{
            FILE_FLAG_BACKUP_SEMANTICS, FILE_WRITE_ATTRIBUTES,
        };

        let directory = tempfile::tempdir().expect("临时目录");
        let workspace = directory.path().join("notes");
        let inbox = workspace.join("Inbox");
        let original = workspace.join("Inbox-original");
        fs::create_dir_all(&inbox).expect("创建 Inbox");
        let source = directory.path().join("a.md");
        fs::write(&source, "# A\n").expect("写入源笔记");
        let created = fs::metadata(&inbox).unwrap().created().unwrap();
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let preview = build_import_plan(&source, &root, None).expect("默认目录预览");
        let token = import_preview_token(&source, "workspace-a", root.path(), &preview).unwrap();

        // 保留原目录，确保新目录不可能复用原目录的文件标识。
        fs::rename(&inbox, &original).expect("保留原 Inbox");
        fs::create_dir(&inbox).expect("创建替代 Inbox");
        OpenOptions::new()
            .access_mode(FILE_WRITE_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(&inbox)
            .expect("打开替代 Inbox")
            .set_times(FileTimes::new().set_created(created))
            .expect("复制原 Inbox 的创建时间");
        assert_eq!(fs::metadata(&inbox).unwrap().created().unwrap(), created);

        let error = confirm_import_plan(&source, "workspace-a", &root, None, &token)
            .err()
            .expect("相同创建时间的替换目录仍必须重新预览");
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(error.message.contains("重新预览"));
        assert!(fs::read_dir(&original).unwrap().next().is_none());
        assert!(fs::read_dir(&inbox).unwrap().next().is_none());

        let replacement = build_import_plan(&source, &root, None).expect("重新预览");
        let token =
            import_preview_token(&source, "workspace-a", root.path(), &replacement).unwrap();
        let confirmed = confirm_import_plan(&source, "workspace-a", &root, None, &token)
            .expect("新令牌适用于替换目录");
        execute_import_plan(&root, &confirmed).expect("确认后导入");
        assert_eq!(fs::read_to_string(inbox.join("a.md")).unwrap(), "# A\n");
        assert!(fs::read_dir(&original).unwrap().next().is_none());
    }

    #[test]
    fn missing_default_inbox_preview_leaves_workspace_untouched() {
        let directory = tempfile::tempdir().expect("临时目录");
        let workspace = directory.path().join("notes");
        fs::create_dir(&workspace).expect("创建空工作区");
        let source = directory.path().join("a.md");
        fs::write(&source, "# A\n").expect("写入源笔记");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let error = build_import_plan(&source, &root, None)
            .err()
            .expect("默认目录不存在时不签发预览");
        assert_eq!(error.code, ErrorCode::InvalidPath);
        let explicit_root = build_import_plan(&source, &root, Some("")).expect("根目录预览");
        assert_eq!(explicit_root.relative_path, "a.md");
        assert_eq!(explicit_root.target_parent(), "");
        assert!(fs::read_dir(&workspace).expect("工作区").next().is_none());
    }

    /// F07：附件目录被普通文件占用时，导入失败不得留下笔记或部分附件；
    /// 修复后重试只生成一篇笔记。
    #[test]
    fn import_failure_cleans_partial_copies_and_retry_is_single_note() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(source_dir.join("images")).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(source_dir.join("images").join("x.png"), b"png").expect("图片");
        fs::write(source_dir.join("a.md"), "![x](images/x.png)\n").expect("源笔记");
        // 用普通文件占住附件目录。
        std::fs::create_dir_all(workspace.join("assets")).expect("assets");
        fs::write(workspace.join("assets").join("imported"), "not a directory").expect("占位文件");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");
        let plan =
            build_import_plan(&source_dir.join("a.md"), &root, Some("Inbox")).expect("预览计划");

        assert!(execute_import_plan(&root, &plan).is_err());
        assert!(!workspace.join("Inbox").join("a.md").exists());
        assert_eq!(
            fs::read_to_string(workspace.join("assets").join("imported")).expect("占位文件保留"),
            "not a directory"
        );

        // 修复附件目录后重试成功，且只产生一篇笔记。
        fs::remove_file(workspace.join("assets").join("imported")).expect("移除占位");
        let plan =
            build_import_plan(&source_dir.join("a.md"), &root, Some("Inbox")).expect("重新预览");
        let (document, copied) = execute_import_plan(&root, &plan).expect("重试成功");
        assert_eq!(document.relative_path, "Inbox/a.md");
        assert_eq!(copied, vec!["assets/imported/x.png".to_string()]);
        let notes = std::fs::read_dir(workspace.join("Inbox"))
            .expect("Inbox")
            .flatten()
            .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "md"))
            .count();
        assert_eq!(notes, 1);
    }

    /// F07：越界附件路径必须拒绝，且不复制源目录之外的文件。
    #[test]
    fn rejects_attachments_outside_source_directory() {
        let parent = tempfile::tempdir().expect("临时目录");
        let source_dir = parent.path().join("external");
        let workspace = parent.path().join("notes");
        std::fs::create_dir_all(&source_dir).expect("源目录");
        std::fs::create_dir_all(workspace.join("Inbox")).expect("工作区");
        std::fs::write(parent.path().join("outside.png"), b"png").expect("外部图片");
        let root = WorkspaceRoot::new(&workspace).expect("根目录");

        let content = "![越界](../outside.png)";
        let (rewritten, copied, warnings) =
            plan_and_copy(content, &source_dir, &root, "Inbox/T.md");
        assert_eq!(rewritten, content);
        assert!(copied.is_empty());
        assert!(warnings
            .iter()
            .any(|warning| warning.contains("源目录之外")));
        assert!(parent.path().join("outside.png").exists());
    }
}
