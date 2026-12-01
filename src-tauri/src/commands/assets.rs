use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::commands::notes::ensure_expected_root;
use crate::domain::dto::AssetInfo;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::display_path;
use crate::security::assets::{external_asset_root, is_allowed_image_extension};
use crate::services::assets as asset_service;
use crate::services::background::run_blocking;
use crate::state::{AppState, ExternalDoc};

const IMAGE_PICK_LIFETIME: Duration = Duration::from_secs(300);

struct ImagePick {
    ticket: String,
    workspace_id: String,
    root: String,
    status: PickStatus,
    expires: Instant,
}

enum PickStatus {
    Selected(Vec<PathBuf>),
    Clipboard(asset_service::PreparedClipboardImage),
    Imported(asset_service::ImageImportBatch),
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ImagePickAction {
    Import,
    Commit,
    Discard,
}

#[derive(Default)]
pub struct ImagePickState(Mutex<Option<ImagePick>>);

impl ImagePickState {
    fn clear(&self) {
        *self.0.lock().unwrap_or_else(|error| error.into_inner()) = None;
    }

    fn publish(&self, pick: ImagePick) {
        *self.0.lock().unwrap_or_else(|error| error.into_inner()) = Some(pick);
    }

    fn take(&self, ticket: &str) -> Option<ImagePick> {
        let mut slot = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if slot
            .as_ref()
            .is_some_and(|pick| pick.expires <= Instant::now())
        {
            *slot = None;
        }
        if slot.as_ref().is_some_and(|pick| pick.ticket == ticket) {
            slot.take()
        } else {
            None
        }
    }
}

struct ExternalImagePick {
    ticket: String,
    document: ExternalDoc,
    status: Option<PickStatus>,
    expires: Instant,
}

#[derive(Default)]
pub struct ExternalImagePickState(Mutex<HashMap<String, ExternalImagePick>>);

impl ExternalImagePickState {
    fn begin(&self, id: &str, document: ExternalDoc) -> Result<String, AppError> {
        self.reserve(id, document, true)
    }

    fn begin_drop(&self, id: &str, document: ExternalDoc) -> Result<String, AppError> {
        self.reserve(id, document, false)
    }

    fn reserve(
        &self,
        id: &str,
        document: ExternalDoc,
        replace_ready: bool,
    ) -> Result<String, AppError> {
        let mut slots = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let now = Instant::now();
        slots.retain(|_, slot| slot.expires > now);
        if slots
            .get(id)
            .is_some_and(|slot| !replace_ready || slot.status.is_none())
        {
            return Err(AppError::invalid_argument("此文档正在选择或导入图片"));
        }
        let ticket = uuid::Uuid::new_v4().to_string();
        slots.insert(
            id.to_owned(),
            ExternalImagePick {
                ticket: ticket.clone(),
                document,
                status: None,
                expires: now + IMAGE_PICK_LIFETIME,
            },
        );
        Ok(ticket)
    }

    fn complete(&self, id: &str, ticket: &str, status: PickStatus) -> Result<(), PickStatus> {
        let mut slots = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let Some(slot) = slots
            .get_mut(id)
            .filter(|slot| slot.ticket == ticket && slot.status.is_none())
        else {
            return Err(status);
        };
        slot.status = Some(status);
        slot.expires = Instant::now() + IMAGE_PICK_LIFETIME;
        Ok(())
    }

    fn take(
        &self,
        id: &str,
        ticket: &str,
        label: &str,
        action: &ImagePickAction,
    ) -> Result<Option<(ExternalDoc, PickStatus)>, AppError> {
        let mut slots = self.0.lock().unwrap_or_else(|error| error.into_inner());
        let Some(slot) = slots
            .get_mut(id)
            .filter(|slot| slot.ticket == ticket && slot.document.window_label == label)
        else {
            return Ok(None);
        };
        // Expiry only forgets the receipt. The editor may have already inserted
        // its references even if the commit acknowledgment was interrupted.
        let scoped_discard = matches!(action, ImagePickAction::Discard)
            && matches!(slot.status, Some(PickStatus::Imported(_)));
        if slot.expires <= Instant::now() && !scoped_discard {
            slots.remove(id);
            return Ok(None);
        }
        if matches!(action, ImagePickAction::Import) {
            if !matches!(
                slot.status,
                Some(PickStatus::Selected(_) | PickStatus::Clipboard(_))
            ) {
                return Err(AppError::invalid_argument("这批图片已处理，请重新选择"));
            }
            return Ok(slot
                .status
                .take()
                .map(|status| (slot.document.clone(), status)));
        }
        Ok(slots
            .remove(id)
            .and_then(|slot| slot.status.map(|status| (slot.document, status))))
    }

    fn cancel(&self, id: &str, ticket: &str) {
        let mut slots = self.0.lock().unwrap_or_else(|error| error.into_inner());
        if slots.get(id).is_some_and(|slot| slot.ticket == ticket) {
            slots.remove(id);
        }
    }

    pub(crate) fn forget_window(&self, label: &str) {
        // Drop only in-memory input or receipts, never copies already exposed to the editor.
        self.0
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .retain(|_, slot| slot.document.window_label != label);
    }
}

fn check_external_image_pick_document(
    state: &AppState,
    id: &str,
    captured: &ExternalDoc,
) -> Result<(), AppError> {
    let current = state.external_doc_for_window(id, &captured.window_label)?;
    if current.path != captured.path || current.parent_identity != captured.parent_identity {
        return Err(AppError::invalid_argument(
            "外部笔记目录已变化，请重新选择图片",
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn external_pick_images(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<Option<String>, AppError> {
    let state = app.state::<AppState>();
    let document = state.external_doc_for_window(&id, window.label())?;
    if state.quit.is_active() {
        return Ok(None);
    }
    let picks = app.state::<ExternalImagePickState>();
    let ticket = picks.begin(&id, document.clone())?;
    let dialog_app = app.clone();
    let dialog_document = document.clone();
    let selected = run_blocking("external_pick_images", move || {
        let directory = {
            let (root, _guards) = external_asset_root(&dialog_document)?;
            display_path(root.path())
        };
        let Some(picked) = dialog_app
            .dialog()
            .file()
            .set_title("选择要插入的图片")
            .set_parent(&window)
            .set_directory(directory)
            .add_filter("图片", &["png", "jpg", "jpeg", "gif", "webp", "bmp"])
            .blocking_pick_files()
            .filter(|paths| !paths.is_empty())
        else {
            return Ok(None);
        };
        let paths = picked
            .into_iter()
            .map(|path| {
                path.into_path()
                    .map_err(|_| AppError::invalid_argument("请选择本地图片文件"))
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok(Some(paths))
    })
    .await;
    match selected {
        Ok(Some(paths)) if !state.quit.is_active() => {
            let result =
                check_external_image_pick_document(&state, &id, &document).and_then(|_| {
                    picks
                        .complete(&id, &ticket, PickStatus::Selected(paths))
                        .map_err(|_| AppError::invalid_argument("图片选择已失效，请重新选择"))
                });
            if let Err(error) = result {
                picks.cancel(&id, &ticket);
                return Err(error);
            }
            Ok(Some(ticket))
        }
        result => {
            picks.cancel(&id, &ticket);
            result.map(|_| None)
        }
    }
}

#[tauri::command]
pub async fn external_prepare_pasted_image(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<String, AppError> {
    let state = app.state::<AppState>();
    let document = state.external_doc_for_window(&id, window.label())?;
    if state.quit.is_active() {
        return Err(AppError::invalid_argument("程序正在退出，已取消粘贴图片"));
    }
    let picks = app.state::<ExternalImagePickState>();
    let ticket = picks.begin(&id, document.clone())?;
    let captured_document = document.clone();
    let result = run_blocking("external_prepare_pasted_image", move || {
        drop(external_asset_root(&captured_document)?);
        asset_service::capture_external_clipboard_image()
    })
    .await
    .and_then(|image| {
        if state.quit.is_active() {
            return Err(AppError::invalid_argument("程序正在退出，已取消粘贴图片"));
        }
        check_external_image_pick_document(&state, &id, &document)?;
        picks
            .complete(&id, &ticket, PickStatus::Clipboard(image))
            .map_err(|_| AppError::invalid_argument("图片粘贴已失效，请重试"))
    });
    if let Err(error) = result {
        picks.cancel(&id, &ticket);
        return Err(error);
    }
    Ok(ticket)
}

#[derive(Clone, Serialize)]
struct ExternalImageDrop {
    ticket: String,
    x: f64,
    y: f64,
}

fn external_image_drop_files(paths: &[PathBuf]) -> Vec<PathBuf> {
    paths
        .iter()
        .filter(|path| {
            path.is_absolute()
                && path
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .is_some_and(|ext| {
                        let ext = ext.to_ascii_lowercase();
                        ext != "svg" && is_allowed_image_extension(&ext)
                    })
        })
        .cloned()
        .collect()
}

/// Only the Rust host drag/drop event can register a filesystem selection.
pub(crate) fn stage_external_image_drop(
    app: &AppHandle,
    label: &str,
    paths: &[PathBuf],
    x: f64,
    y: f64,
) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    if state.quit.is_active() || !x.is_finite() || !y.is_finite() {
        return;
    }
    let Some((id, document)) = state.external_doc_by_window(label) else {
        return;
    };
    let paths = external_image_drop_files(paths);
    if paths.is_empty() {
        return;
    }
    let Some(picks) = app.try_state::<ExternalImagePickState>() else {
        return;
    };
    let Ok(ticket) = picks.begin_drop(&id, document) else {
        return;
    };
    if picks
        .complete(&id, &ticket, PickStatus::Selected(paths))
        .is_err()
    {
        return;
    }
    let event = ExternalImageDrop {
        ticket: ticket.clone(),
        x,
        y,
    };
    if app
        .emit_to(
            EventTarget::webview_window(label),
            "quicknote-external-image-drop",
            event,
        )
        .is_err()
    {
        picks.cancel(&id, &ticket);
    }
}

#[tauri::command]
pub async fn external_finish_image_pick(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
    ticket: String,
    action: ImagePickAction,
) -> Result<Vec<AssetInfo>, AppError> {
    let Some((document, selection)) =
        app.state::<ExternalImagePickState>()
            .take(&id, &ticket, window.label(), &action)?
    else {
        return if matches!(action, ImagePickAction::Import) {
            Err(AppError::invalid_argument("图片选择已失效，请重新选择"))
        } else {
            Ok(Vec::new())
        };
    };
    run_blocking("external_finish_image_pick", move || {
        let state = app.state::<AppState>();
        let picks = app.state::<ExternalImagePickState>();
        match (action, selection) {
            (ImagePickAction::Import, selection) => {
                let import = (|| {
                    check_external_image_pick_document(&state, &id, &document)?;
                    let _active = state.quit.begin_editor_open().ok_or_else(|| {
                        AppError::invalid_argument("程序正在退出，已取消插入图片")
                    })?;
                    let batch = match selection {
                        PickStatus::Selected(paths) => {
                            asset_service::import_external_selected_files(&document, &paths)
                        }
                        PickStatus::Clipboard(image) => {
                            asset_service::import_external_clipboard_image(&document, image)
                        }
                        PickStatus::Imported(_) => {
                            Err(AppError::invalid_argument("这批图片已处理，请重新选择"))
                        }
                    }?;
                    let assets = batch.assets.clone();
                    let stale = check_external_image_pick_document(&state, &id, &document)
                        .and_then(|_| {
                            if app.get_webview_window(&document.window_label).is_some() {
                                Ok(())
                            } else {
                                Err(AppError::invalid_argument("原外部笔记窗口已关闭"))
                            }
                        });
                    if let Err(error) = stale {
                        discard_unpublished_external_batch(batch, &document);
                        return Err(error);
                    }
                    if let Err(PickStatus::Imported(batch)) =
                        picks.complete(&id, &ticket, PickStatus::Imported(batch))
                    {
                        discard_unpublished_external_batch(batch, &document);
                        return Err(AppError::invalid_argument("图片选择已失效，请重新选择"));
                    }
                    Ok(assets)
                })();
                if import.is_err() {
                    picks.cancel(&id, &ticket);
                }
                import
            }
            (ImagePickAction::Discard, PickStatus::Imported(batch)) => {
                batch.discard_external(&document)?;
                Ok(Vec::new())
            }
            (ImagePickAction::Commit, PickStatus::Imported(_)) => {
                check_external_image_pick_document(&state, &id, &document)?;
                Ok(Vec::new())
            }
            _ => Ok(Vec::new()),
        }
    })
    .await
}

fn discard_unpublished_external_batch(
    batch: asset_service::ImageImportBatch,
    document: &ExternalDoc,
) {
    if let Err(error) = batch.discard_external(document) {
        log::warn!("清理未完成的外部图片导入失败：{error}");
    }
}

fn require_image_picker_window(window: &WebviewWindow) -> Result<(), AppError> {
    if window.label() != "main" {
        return Err(AppError::invalid_argument("请在主窗口插入本地图片"));
    }
    Ok(())
}

/// Return an opaque, single-use selection. IPC never receives the selected source paths.
#[tauri::command]
pub async fn asset_pick_images(
    app: AppHandle,
    window: WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
) -> Result<Option<String>, AppError> {
    require_image_picker_window(&window)?;
    let state = app.state::<AppState>();
    let root = require_expected_root(Some(expected_workspace_root))?;
    ensure_expected_root(
        state.workspace_root_by_id(&workspace_id)?.path(),
        Some(&root),
    )?;
    if state.quit.is_active() {
        return Ok(None);
    }
    app.state::<ImagePickState>().clear();
    let dialog_app = app.clone();
    let picked = run_blocking("asset_pick_images", move || {
        Ok(dialog_app
            .dialog()
            .file()
            .set_title("选择要插入的图片")
            .set_parent(&window)
            .add_filter("图片", &["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"])
            .blocking_pick_files())
    })
    .await?;
    let Some(picked) = picked.filter(|paths| !paths.is_empty()) else {
        return Ok(None);
    };
    if state.quit.is_active() {
        return Ok(None);
    }
    let selections = picked
        .into_iter()
        .map(|path| {
            let path = path
                .into_path()
                .map_err(|_| AppError::invalid_argument("请选择本地图片文件"))?;
            if !path.is_absolute() {
                return Err(AppError::invalid_argument("图片位置无效，请重新选择"));
            }
            Ok(path)
        })
        .collect::<Result<Vec<_>, _>>()?;
    let ticket = uuid::Uuid::new_v4().to_string();
    app.state::<ImagePickState>().publish(ImagePick {
        ticket: ticket.clone(),
        workspace_id,
        root,
        status: PickStatus::Selected(selections),
        expires: Instant::now() + IMAGE_PICK_LIFETIME,
    });
    Ok(Some(ticket))
}

#[tauri::command]
pub async fn asset_finish_image_pick(
    app: AppHandle,
    window: WebviewWindow,
    ticket: String,
    action: ImagePickAction,
) -> Result<Vec<AssetInfo>, AppError> {
    require_image_picker_window(&window)?;
    let Some(pick) = app.state::<ImagePickState>().take(&ticket) else {
        return if matches!(action, ImagePickAction::Import) {
            Err(AppError::invalid_argument("图片选择已失效，请重新选择"))
        } else {
            Ok(Vec::new())
        };
    };
    run_blocking("asset_finish_image_pick", move || {
        match (action, pick.status) {
            (ImagePickAction::Import, PickStatus::Selected(selections)) => {
                let state = app.state::<AppState>();
                let captured = state.workspace_root_by_id(&pick.workspace_id)?;
                ensure_expected_root(captured.path(), Some(&pick.root))?;
                let _repo = state.repo_locks.try_acquire(captured.path())?;
                let root = state.workspace_root_by_id(&pick.workspace_id)?;
                ensure_expected_root(root.path(), Some(&pick.root))?;
                if state.quit.is_active() {
                    return Err(AppError::invalid_argument("程序正在退出，已取消插入图片"));
                }
                let batch = asset_service::import_selected_files(&root, &selections)?;
                let assets = batch.assets.clone();
                app.state::<ImagePickState>().publish(ImagePick {
                    ticket: pick.ticket,
                    workspace_id: pick.workspace_id,
                    root: pick.root,
                    status: PickStatus::Imported(batch),
                    expires: Instant::now() + IMAGE_PICK_LIFETIME,
                });
                Ok(assets)
            }
            (ImagePickAction::Discard, PickStatus::Imported(batch)) => {
                let state = app.state::<AppState>();
                let captured = state.workspace_root_by_id(&pick.workspace_id)?;
                ensure_expected_root(captured.path(), Some(&pick.root))?;
                let _repo = state.repo_locks.try_acquire(captured.path())?;
                let root = state.workspace_root_by_id(&pick.workspace_id)?;
                ensure_expected_root(root.path(), Some(&pick.root))?;
                batch.discard(&root)?;
                Ok(Vec::new())
            }
            (ImagePickAction::Import, PickStatus::Imported(batch)) => {
                app.state::<ImagePickState>().publish(ImagePick {
                    status: PickStatus::Imported(batch),
                    ..pick
                });
                Err(AppError::invalid_argument("这批图片已导入，请重新选择"))
            }
            _ => Ok(Vec::new()),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn selection(ticket: &str, expires: Instant) -> ImagePick {
        ImagePick {
            ticket: ticket.into(),
            workspace_id: "isolated".into(),
            root: "isolated".into(),
            status: PickStatus::Selected(vec![PathBuf::from("selected.png")]),
            expires,
        }
    }

    #[test]
    fn native_image_pick_tickets_are_single_use_and_expire() {
        let state = ImagePickState::default();
        state.publish(selection("picked", Instant::now() + IMAGE_PICK_LIFETIME));
        assert!(state.take("unknown").is_none());
        assert!(
            matches!(state.take("picked").unwrap().status, PickStatus::Selected(files) if files == [PathBuf::from("selected.png")])
        );
        assert!(state.take("picked").is_none());
        state.publish(selection("expired", Instant::now()));
        assert!(state.take("expired").is_none());
        state.publish(selection("clear", Instant::now() + IMAGE_PICK_LIFETIME));
        state.clear();
        assert!(state.take("clear").is_none());
    }

    fn external_fixture(label: &str) -> ExternalDoc {
        ExternalDoc {
            path: PathBuf::from("example.md"),
            window_label: label.into(),
            parent_identity: Some("example-parent".into()),
            linked: false,
            pending_anchor: None,
        }
    }

    #[test]
    fn external_pick_only_consumes_its_own_session_and_window_ticket() {
        let state = ExternalImagePickState::default();
        let a = state.begin("a", external_fixture("external-a")).unwrap();
        let b = state.begin("b", external_fixture("external-b")).unwrap();
        assert!(state.begin("a", external_fixture("external-a")).is_err());
        assert!(state
            .complete(
                "a",
                &a,
                PickStatus::Selected(vec![PathBuf::from("one.png")])
            )
            .is_ok());
        assert!(state
            .complete(
                "b",
                &b,
                PickStatus::Selected(vec![PathBuf::from("two.png")])
            )
            .is_ok());
        for (id, ticket, label) in [
            ("a", &b, "external-a"),
            ("a", &a, "external-b"),
            ("b", &a, "external-b"),
            ("a", &a, "main"),
        ] {
            assert!(state
                .take(id, ticket, label, &ImagePickAction::Discard)
                .unwrap()
                .is_none());
        }
        assert!(
            matches!(state.take("a", &a, "external-a", &ImagePickAction::Import).unwrap(), Some((_, PickStatus::Selected(paths))) if paths == [PathBuf::from("one.png")])
        );
        assert!(state
            .take("a", &a, "external-a", &ImagePickAction::Import)
            .is_err());
        assert!(state
            .take("a", &a, "external-a", &ImagePickAction::Discard)
            .unwrap()
            .is_none());
        assert!(state
            .complete("a", &a, PickStatus::Selected(Vec::new()))
            .is_err());
        assert!(
            matches!(state.take("b", &b, "external-b", &ImagePickAction::Import).unwrap(), Some((_, PickStatus::Selected(paths))) if paths == [PathBuf::from("two.png")])
        );
    }

    #[test]
    fn external_drop_keeps_only_absolute_raster_file_candidates_in_host_order() {
        let parent = std::env::temp_dir();
        let first = parent.join("图一.PNG");
        let second = parent.join("图二.webp");
        let incoming = vec![
            parent.join("project.md"),
            first.clone(),
            PathBuf::from("relative.gif"),
            parent.join("unsupported.svg"),
            second.clone(),
        ];
        assert_eq!(external_image_drop_files(&incoming), [first, second]);
    }

    #[test]
    fn closing_external_window_releases_only_its_pending_asset_tickets() {
        let state = ExternalImagePickState::default();
        let a = state.begin("a", external_fixture("external-a")).unwrap();
        let b = state.begin("b", external_fixture("external-b")).unwrap();
        assert!(state
            .complete(
                "a",
                &a,
                PickStatus::Selected(vec![PathBuf::from("dropped.png")])
            )
            .is_ok());
        assert!(state
            .complete(
                "b",
                &b,
                PickStatus::Selected(vec![PathBuf::from("other.png")])
            )
            .is_ok());
        state.forget_window("external-a");
        assert!(state
            .take("a", &a, "external-a", &ImagePickAction::Import)
            .unwrap()
            .is_none());
        assert!(state
            .take("b", &b, "external-b", &ImagePickAction::Import)
            .unwrap()
            .is_some());
    }

    #[cfg(windows)]
    #[test]
    fn native_drop_does_not_replace_the_live_rollback_receipt() {
        let note = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let path = note.path().join("example.md");
        std::fs::write(&path, "# example").unwrap();
        let source = outside.path().join("example.png");
        image::RgbImage::new(1, 1).save(&source).unwrap();
        let document = ExternalDoc {
            path: path.canonicalize().unwrap(),
            parent_identity: Some(
                crate::filesystem::paths::directory_identity(note.path()).unwrap(),
            ),
            ..external_fixture("external-a")
        };
        let state = ExternalImagePickState::default();
        let ticket = state.begin("a", document.clone()).unwrap();
        let batch = asset_service::import_external_selected_files(&document, &[source]).unwrap();
        let copy = note.path().join(&batch.assets[0].relative_path);
        assert!(state
            .complete("a", &ticket, PickStatus::Imported(batch))
            .is_ok());
        assert!(state.begin_drop("a", document.clone()).is_err());
        let (_, PickStatus::Imported(receipt)) = state
            .take("a", &ticket, "external-a", &ImagePickAction::Discard)
            .unwrap()
            .unwrap()
        else {
            panic!("the previous receipt was replaced");
        };
        receipt.discard_external(&document).unwrap();
        assert!(!copy.exists());
        assert!(state.begin_drop("a", document).is_ok());
    }
}

fn require_expected_root(expected: Option<String>) -> Result<String, AppError> {
    expected
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::WorkspaceInvalid,
                "缺少会话所属的工作区根目录，已停止写入附件",
            )
        })
}

#[tauri::command]
pub async fn asset_import_file(
    state: State<'_, AppState>,
    path: String,
    workspace_id: Option<String>,
    expected_workspace_root: Option<String>,
) -> Result<AssetInfo, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let expected = require_expected_root(expected_workspace_root)?;
    ensure_expected_root(scope.root.path(), Some(&expected))?;
    let root = scope.root;
    run_blocking("asset_import_file", move || {
        asset_service::import_file(&root, &path)
    })
    .await
}

#[tauri::command]
pub async fn asset_save_clipboard_image(
    state: State<'_, AppState>,
    workspace_id: Option<String>,
    expected_workspace_root: Option<String>,
) -> Result<AssetInfo, AppError> {
    let scope = state.workspace_scope_for(workspace_id.as_deref())?;
    let expected = require_expected_root(expected_workspace_root)?;
    ensure_expected_root(scope.root.path(), Some(&expected))?;
    let root = scope.root;
    run_blocking("asset_save_clipboard_image", move || {
        asset_service::save_clipboard_image(&root)
    })
    .await
}

#[tauri::command]
pub async fn asset_stat(
    state: State<'_, AppState>,
    relative_path: String,
    workspace_id: Option<String>,
) -> Result<AssetInfo, AppError> {
    let root = state.workspace_root_for(workspace_id.as_deref())?;
    run_blocking("asset_stat", move || {
        asset_service::stat(&root, &relative_path)
    })
    .await
}
