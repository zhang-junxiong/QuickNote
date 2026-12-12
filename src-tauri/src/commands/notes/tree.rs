pub mod attachments;
use super::*;
use crate::filesystem::paths::directory_identity;
use crate::security::assets::guard_attachment_entry;
use crate::services::wiki_model::{checked_path, open_bounded_regular_file, wiki_link};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, io::Read};

fn invalid() -> AppError {
    AppError::invalid_argument("目录不存在、超出工作区或包含隐藏文件、链接等无法安全处理的内容")
}

fn verify_main(window: &WebviewWindow, id: &str, root: &str) -> Result<(), AppError> {
    if window.label() != "main" || id.trim().is_empty() || root.trim().is_empty() {
        return Err(invalid());
    }
    Ok(())
}

fn target_folder(
    root: &WorkspaceRoot,
    relative: &str,
) -> Result<(PathBuf, Vec<fs::File>), AppError> {
    if relative.is_empty() || relative.split('/').any(workspace_service::should_skip) {
        return Err(invalid());
    }
    let full = checked_path(root, relative, false)?;
    if full != root.join_checked(relative)? || !full.is_dir() {
        return Err(invalid());
    }
    let mut cursor = root.path().to_owned();
    let mut parents = vec![guard_attachment_entry(&cursor, true, true)?];
    for part in relative.split('/') {
        cursor.push(part);
        parents.push(guard_attachment_entry(&cursor, true, true)?);
    }
    Ok((full, parents))
}

#[tauri::command]
pub async fn folder_show(
    app: AppHandle,
    window: WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
    relative_path: String,
) -> Result<(), AppError> {
    verify_main(&window, &workspace_id, &expected_workspace_root)?;
    run_blocking("folder_show", move || {
        let state = app.state::<AppState>();
        let root = state.workspace_root_by_id(&workspace_id)?;
        ensure_expected_root(root.path(), Some(&expected_workspace_root))?;
        let (folder, _guards) = target_folder(&root, &relative_path)?;
        crate::commands::system::open_verified_local_path(&folder)
            .map_err(|_| AppError::new(ErrorCode::IoError, "无法在资源管理器中打开文件夹"))
    })
    .await
}

#[derive(Serialize)]
pub struct RecyclePreview {
    token: String,
    files: usize,
    bytes: u64,
}

fn inventory(root: &WorkspaceRoot, relative: &str) -> Result<RecyclePreview, AppError> {
    const LIMIT: u64 = 512 * 1024 * 1024;
    let (folder, _guards) = target_folder(root, relative)?;
    let mut pending = vec![folder];
    let mut items = Vec::new();
    let mut bytes = 0u64;
    let mut files = 0;
    while let Some(dir) = pending.pop() {
        let mut paths = fs::read_dir(&dir)?.collect::<Result<Vec<_>, _>>()?;
        paths.sort_by_key(|p| p.file_name());
        items.push((dir.clone(), directory_identity(&dir)?));
        for entry in paths {
            if items.len() + pending.len() >= workspace_service::MAX_ENTRIES {
                return Err(invalid());
            }
            let name = entry.file_name().into_string().map_err(|_| invalid())?;
            let full = entry.path();
            let meta = fs::symlink_metadata(&full)?;
            if wiki_link(&meta)
                || workspace_service::is_hidden(Some(&meta))
                || workspace_service::should_skip(&name)
                || full.strip_prefix(root.path()).map_or(true, |p| {
                    p.components().count() > workspace_service::MAX_DEPTH
                })
                || full.canonicalize()? != full
            {
                return Err(invalid());
            }
            if meta.is_dir() {
                pending.push(full);
                continue;
            }
            if !meta.is_file() {
                return Err(invalid());
            }
            if meta.len() > LIMIT - bytes {
                return Err(AppError::invalid_argument(
                    "此文件夹超过 512 MiB，请先在资源管理器中核对内容",
                ));
            }
            let mut file = open_bounded_regular_file(&full, (LIMIT - bytes) as usize, "回收预览")?
                .take(LIMIT - bytes + 1);
            let mut hash = Sha256::new();
            let count = std::io::copy(&mut file, &mut hash)?;
            if count != meta.len() {
                return Err(invalid());
            }
            items.push((full, format!("{:x}", hash.finalize())));
            bytes += count;
            files += 1;
        }
    }
    let mut digest = Sha256::new();
    digest.update(directory_identity(root.path())?);
    for (path, identity) in items {
        digest.update([0]);
        digest.update(path.to_str().ok_or_else(invalid)?);
        digest.update([0]);
        digest.update(identity);
    }
    Ok(RecyclePreview {
        token: format!("{:x}", digest.finalize()),
        files,
        bytes,
    })
}

#[tauri::command]
pub async fn folder_recycle_preview(
    app: AppHandle,
    window: WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
    relative_path: String,
) -> Result<RecyclePreview, AppError> {
    verify_main(&window, &workspace_id, &expected_workspace_root)?;
    run_blocking("folder_recycle_preview", move || {
        let state = app.state::<AppState>();
        let scope = state.workspace_scope_for(Some(&workspace_id))?;
        ensure_expected_root(scope.root.path(), Some(&expected_workspace_root))?;
        inventory(&scope.root, &relative_path)
    })
    .await
}

#[tauri::command]
pub async fn folder_recycle(
    app: AppHandle,
    window: WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
    relative_path: String,
    token: String,
    confirm: bool,
) -> Result<(), AppError> {
    verify_main(&window, &workspace_id, &expected_workspace_root)?;
    if !confirm || token.is_empty() {
        return Err(invalid());
    }
    run_blocking("folder_recycle", move || {
        let state = app.state::<AppState>();
        let scope = state.workspace_scope_for(Some(&workspace_id))?;
        let _repo = state.repo_locks.try_acquire(scope.root.path())?;
        let writes = workspace_lock(&state, &scope.root);
        let _guard = writes.lock().map_err(|_| invalid())?;
        let (path, mut guards) = target_folder(&scope.root, &relative_path)?;
        let prefix = relative_path.to_lowercase() + "/";
        if recovery_service::list(&state.data_dir, &scope.partition)?
            .iter()
            .any(|draft| draft.relative_path.to_lowercase().starts_with(&prefix))
        {
            return Err(AppError::invalid_argument(
                "此目录中有恢复草稿，请先处理草稿",
            ));
        }
        if inventory(&scope.root, &relative_path)?.token != token {
            return Err(AppError::invalid_argument("目录内容已变化，请重新确认"));
        }
        ensure_current_create_root(
            &state,
            &scope.id,
            &scope.root,
            Some(&expected_workspace_root),
        )?;
        if state.quit.is_active() || state.current_workspace_id().as_deref() != Some(&workspace_id)
        {
            return Err(invalid());
        }
        // The shell needs DELETE access to this directory. Keep the ancestors
        // guarded and refuse any shell fallback to permanent deletion.
        guards.pop();
        recycle_with_shell(&path)?;
        search_service::invalidate(&scope.partition);
        Ok(())
    })
    .await
}

#[cfg(not(windows))]
fn recycle_with_shell(_: &Path) -> Result<(), AppError> {
    Err(AppError::invalid_argument("文件夹回收仅支持 Windows"))
}

#[cfg(windows)]
fn recycle_with_shell(path: &Path) -> Result<(), AppError> {
    use windows::core::HSTRING;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED,
    };
    use windows::Win32::UI::Shell::{
        FileOperation, IFileOperation, IShellItem, SHCreateItemFromParsingName, FOFX_EARLYFAILURE,
        FOFX_RECYCLEONDELETE, FOF_NOERRORUI, FOF_WANTNUKEWARNING,
    };
    let friendly = display_path(path);
    if friendly.starts_with(r"\\") {
        return Err(AppError::invalid_argument("网络路径不支持安全回收"));
    }
    let failed = || {
        AppError::new(
            ErrorCode::IoError,
            "Windows 未完成回收，请核对文件夹及回收站状态",
        )
    };
    // Shell operations are confined to this STA worker; COM interfaces drop
    // before uninitialization. Never fall back to std::fs::remove_dir_all.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED)
            .ok()
            .map_err(|_| failed())?;
        let result = (|| -> windows::core::Result<bool> {
            let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_INPROC_SERVER)?;
            op.SetOperationFlags(
                FOFX_RECYCLEONDELETE | FOF_WANTNUKEWARNING | FOF_NOERRORUI | FOFX_EARLYFAILURE,
            )?;
            let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(friendly), None)?;
            let sink: windows::Win32::UI::Shell::IFileOperationProgressSink =
                super::recycle::RecycleOnly.into();
            op.DeleteItem(&item, &sink)?;
            op.PerformOperations()?;
            Ok(!op.GetAnyOperationsAborted()?.as_bool())
        })();
        CoUninitialize();
        if result != Ok(true) || path.try_exists()? {
            return Err(failed());
        }
    }
    Ok(())
}

#[derive(Clone)]
struct Source {
    id: String,
    root: String,
    path: String,
}
#[derive(Default)]
pub(crate) struct Readers(Mutex<HashMap<String, Source>>);
impl Readers {
    pub(crate) fn close(&self, label: &str) {
        self.0
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(label);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReaderView {
    workspace_id: String,
    document: NoteDocument,
}

fn reader_document(root: &WorkspaceRoot, src: &Source) -> Result<NoteDocument, AppError> {
    ensure_expected_root(root.path(), Some(&src.root))?;
    if src.path.split('/').any(workspace_service::should_skip) {
        return Err(invalid());
    }
    let (_path, _guards) = crate::security::assets::guard_attachment_source(root, &src.path)?;
    note_service::read(root, &src.path)
}
#[tauri::command]
pub async fn note_open_reader(
    app: AppHandle,
    window: WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
    relative_path: String,
) -> Result<(), AppError> {
    verify_main(&window, &workspace_id, &expected_workspace_root)?;
    run_blocking("note_open_reader", move || {
        let state = app.state::<AppState>();
        let _guard = state.quit.begin_editor_open().ok_or_else(invalid)?;
        let src = Source {
            id: workspace_id,
            root: expected_workspace_root,
            path: relative_path,
        };
        let root = state.workspace_root_by_id(&src.id)?;
        reader_document(&root, &src)?;
        let label = format!("reader-{}", uuid::Uuid::new_v4());
        let title = format!("{} · 只读 — QuickNote", src.path);
        let readers = app.state::<Readers>();
        readers
            .0
            .lock()
            .map_err(|_| invalid())?
            .insert(label.clone(), src);
        if tauri::WebviewWindowBuilder::new(
            &app,
            &label,
            tauri::WebviewUrl::App("index.html#/reader".into()),
        )
        .title(title)
        .inner_size(940., 720.)
        .min_inner_size(400., 320.)
        .build()
        .is_err()
        {
            readers.close(&label);
            return Err(AppError::internal("无法创建独立阅读窗口"));
        }
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn reader_load(window: WebviewWindow, app: AppHandle) -> Result<ReaderView, AppError> {
    let source = app
        .state::<Readers>()
        .0
        .lock()
        .map_err(|_| invalid())?
        .get(window.label())
        .cloned()
        .ok_or_else(invalid)?;
    run_blocking("reader_load", move || {
        let root = app.state::<AppState>().workspace_root_by_id(&source.id)?;
        let document = reader_document(&root, &source)?;
        Ok(ReaderView {
            workspace_id: source.id,
            document,
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recycle_preview_binds_paths_and_content_and_rejects_internal_directories() {
        let temp = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(temp.path()).unwrap();
        let dir = root.path().join("项目");
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("记录.md"), "abc").unwrap();
        let first = inventory(&root, "项目").unwrap();
        assert_eq!((first.files, first.bytes), (1, 3));
        fs::write(dir.join("记录.md"), "xyz").unwrap();
        assert_ne!(inventory(&root, "项目").unwrap().token, first.token);
        fs::create_dir(dir.join(".quicknote-wiki")).unwrap();
        assert!(inventory(&root, "项目").is_err());
        for path in ["", ".", "..", ".git", "项目/../项目"] {
            assert!(inventory(&root, path).is_err());
        }
    }
}
