use super::*;
use crate::services::attachments::{audit, require_file, Catalog};

fn current(state: &AppState, id: &str, expected: &str) -> Result<WorkspaceScope, AppError> {
    if state.quit.is_active() || state.current_workspace_id().as_deref() != Some(id) {
        return Err(invalid());
    }
    let scope = state.workspace_scope_for(Some(id))?;
    ensure_expected_root(scope.root.path(), Some(expected))?;
    Ok(scope)
}

#[tauri::command]
pub async fn attachment_catalog(
    app: AppHandle,
    window: WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
) -> Result<Catalog, AppError> {
    verify_main(&window, &workspace_id, &expected_workspace_root)?;
    run_blocking("attachment_catalog", move || {
        let state = app.state::<AppState>();
        let scope = current(&state, &workspace_id, &expected_workspace_root)?;
        let catalog = audit(&scope.root)?;
        current(&state, &workspace_id, &expected_workspace_root)?;
        Ok(catalog)
    })
    .await
}

#[tauri::command]
pub async fn attachment_reveal(
    app: AppHandle,
    window: WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
    relative_path: String,
) -> Result<(), AppError> {
    verify_main(&window, &workspace_id, &expected_workspace_root)?;
    run_blocking("attachment_reveal", move || {
        let state = app.state::<AppState>();
        let scope = current(&state, &workspace_id, &expected_workspace_root)?;
        require_file(&scope.root, &relative_path, false)?;
        let file = checked_path(&scope.root, &relative_path, false)?;
        let _guard = guard_attachment_entry(&file, false, true)?;
        current(&state, &workspace_id, &expected_workspace_root)?;
        crate::commands::system::reveal_verified_local_path(&file)
            .map_err(|_| AppError::new(ErrorCode::IoError, "无法在资源管理器中定位附件"))
    })
    .await
}

fn preview(root: &WorkspaceRoot, relative: &str) -> Result<RecyclePreview, AppError> {
    let bytes = require_file(root, relative, true)?;
    let path = checked_path(root, relative, false)?;
    let mut stream =
        open_bounded_regular_file(&path, 50 * 1024 * 1024, "图片回收")?.take(50 * 1024 * 1024 + 1);
    let mut digest = Sha256::new();
    digest.update(directory_identity(root.path())?);
    digest.update(relative);
    if std::io::copy(&mut stream, &mut digest)? != bytes {
        return Err(invalid());
    }
    Ok(RecyclePreview {
        token: format!("{:x}", digest.finalize()),
        files: 1,
        bytes,
    })
}

#[tauri::command]
pub async fn attachment_recycle_preview(
    app: AppHandle,
    window: WebviewWindow,
    workspace_id: String,
    expected_workspace_root: String,
    relative_path: String,
) -> Result<RecyclePreview, AppError> {
    verify_main(&window, &workspace_id, &expected_workspace_root)?;
    run_blocking("attachment_recycle_preview", move || {
        let state = app.state::<AppState>();
        let scope = current(&state, &workspace_id, &expected_workspace_root)?;
        preview(&scope.root, &relative_path)
    })
    .await
}

#[tauri::command]
pub async fn attachment_recycle(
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
    run_blocking("attachment_recycle", move || {
        let state = app.state::<AppState>();
        let scope = current(&state, &workspace_id, &expected_workspace_root)?;
        let _repo = state.repo_locks.try_acquire(scope.root.path())?;
        let lock = workspace_lock(&state, &scope.root);
        let _write = lock.lock().map_err(|_| invalid())?;
        let (_dir, _parents) = target_folder(&scope.root, "assets/images")?;
        if !recovery_service::list(&state.data_dir, &scope.partition)?.is_empty() {
            return Err(AppError::invalid_argument(
                "工作区中有恢复草稿，请先处理草稿再回收图片",
            ));
        }
        let file = checked_path(&scope.root, &relative_path, false)?;
        let guard = guard_attachment_entry(&file, false, false)?;
        if preview(&scope.root, &relative_path)?.token != token {
            return Err(AppError::invalid_argument("图片已变化，请重新检查"));
        }
        current(&state, &workspace_id, &expected_workspace_root)?;
        drop(guard);
        recycle_with_shell(&file)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_reference_and_same_length_replacement_invalidate_image_review() {
        let dir = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(dir.path()).unwrap();
        let file = "assets/images/image-20261212-101530-100100-5-3.jpg";
        fs::create_dir_all(dir.path().join("assets/images")).unwrap();
        fs::write(dir.path().join(file), "aaa").unwrap();
        let ticket = preview(&root, file).unwrap().token;
        fs::write(dir.path().join(file), "bbb").unwrap();
        assert_ne!(preview(&root, file).unwrap().token, ticket);
        fs::write(dir.path().join("test.md"), format!("![]({file})")).unwrap();
        assert!(preview(&root, file).is_err());
        assert_eq!(fs::read(dir.path().join(file)).unwrap(), b"bbb");
    }
}
