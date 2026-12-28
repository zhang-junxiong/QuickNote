use crate::domain::error::AppError;
use crate::filesystem::paths::display_path;
use crate::security::assets::external_asset_root;
use crate::services::{
    background::run_blocking,
    portable_note::{delivery, prepare, Package, Preview},
};
use crate::state::AppState;
use serde::Deserialize;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    note_path: String,
    markdown: String,
    rebased: String,
    workspace_id: Option<String>,
    workspace_root: Option<String>,
    external_document_id: Option<String>,
}

impl Source {
    fn read(&self, state: &AppState, label: &str) -> Result<Package, AppError> {
        if let Some(id) = &self.external_document_id {
            let doc = state.external_doc_for_window(id, label)?;
            let (root, _guards) = external_asset_root(&doc)?;
            let filename = doc
                .path
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or_else(|| AppError::invalid_argument("无法读取外部笔记文件名"))?;
            return prepare(&root, filename, &self.markdown, &self.rebased);
        }
        let id = self.workspace_id.as_deref().filter(|s| !s.is_empty());
        let expected = self
            .workspace_root
            .as_deref()
            .filter(|s| !s.trim().is_empty());
        if label != "main" || id.is_none() || expected.is_none() {
            return Err(AppError::invalid_argument("请选择工作区中的笔记"));
        }
        let scope = state.workspace_scope_for(id)?;
        super::notes::ensure_expected_root(scope.root.path(), expected)?;
        prepare(&scope.root, &self.note_path, &self.markdown, &self.rebased)
    }
}

#[tauri::command]
pub async fn portable_note_preview(
    app: AppHandle,
    window: WebviewWindow,
    source: Source,
) -> Result<Preview, AppError> {
    run_blocking("portable_note_preview", move || {
        Ok(source
            .read(&app.state::<AppState>(), window.label())?
            .preview)
    })
    .await
}

#[tauri::command]
pub async fn portable_note_save(
    app: AppHandle,
    window: WebviewWindow,
    source: Source,
    revision: String,
) -> Result<Option<String>, AppError> {
    run_blocking("portable_note_save", move || {
        let stem = source
            .note_path
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or("笔记")
            .rsplit_once('.')
            .map_or("笔记", |(stem, _)| stem);
        let name = super::document_export::export_filename(stem, "zip");
        let Some(chosen) = app
            .dialog()
            .file()
            .set_title("保存单篇笔记便携包")
            .set_file_name(name)
            .add_filter("ZIP 压缩包", &["zip"])
            .set_parent(&window)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = chosen
            .into_path()
            .map_err(|_| AppError::invalid_argument("请选择本地 ZIP 保存位置"))?;
        let output = super::document_export::validate_export_destination(&path, "zip")?;
        let package = source.read(&app.state::<AppState>(), window.label())?;
        if package.preview.revision != revision {
            return Err(AppError::invalid_argument(
                "附件或笔记与预览不同，请重新预览后导出",
            ));
        }
        package.write(&output)?;
        Ok(Some(display_path(&output)))
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Selection {
    workspace_id: String,
    workspace_root: String,
    paths: Vec<String>,
}

impl Selection {
    fn root(
        &self,
        state: &AppState,
        label: &str,
    ) -> Result<crate::filesystem::paths::WorkspaceRoot, AppError> {
        if label != "main"
            || self.workspace_id.trim().is_empty()
            || self.workspace_root.trim().is_empty()
            || state.current_workspace_id().as_deref() != Some(&self.workspace_id)
        {
            return Err(AppError::invalid_argument("请选择当前工作区的笔记"));
        }
        let scope = state.workspace_scope_for(Some(&self.workspace_id))?;
        super::notes::ensure_expected_root(scope.root.path(), Some(&self.workspace_root))?;
        Ok(scope.root)
    }
}

#[tauri::command]
pub async fn portable_selection_preview(
    app: AppHandle,
    window: WebviewWindow,
    source: Selection,
) -> Result<delivery::Preview, AppError> {
    run_blocking("portable_selection_preview", move || {
        let root = source.root(&app.state::<AppState>(), window.label())?;
        Ok(delivery::prepare(&root, &source.paths)?.preview)
    })
    .await
}

#[tauri::command]
pub async fn portable_selection_save(
    app: AppHandle,
    window: WebviewWindow,
    source: Selection,
    revision: String,
) -> Result<Option<String>, AppError> {
    run_blocking("portable_selection_save", move || {
        let state = app.state::<AppState>();
        source.root(&state, window.label())?;
        let Some(chosen) = app
            .dialog()
            .file()
            .set_title("另存多篇笔记交付包")
            .set_file_name("笔记交付包.zip")
            .add_filter("ZIP 压缩包", &["zip"])
            .set_parent(&window)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = chosen
            .into_path()
            .map_err(|_| AppError::invalid_argument("请选择本地 ZIP 保存位置"))?;
        let output = super::document_export::validate_export_destination(&path, "zip")?;
        let root = source.root(&state, window.label())?;
        let package = delivery::prepare(&root, &source.paths)?;
        source.root(&state, window.label())?;
        package.save(&root, &output, &revision)?;
        Ok(Some(display_path(&output)))
    })
    .await
}
