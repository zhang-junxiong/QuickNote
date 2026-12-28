use super::*;
use crate::domain::dto::MAX_NOTE_BYTES;
use crate::filesystem::{atomic, paths::directory_identity};
use crate::services::wiki_model::{checked_path, wiki_link};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
};

#[derive(Serialize)]
pub struct Snapshot {
    token: String,
    notes: Vec<NoteDocument>,
    folders: Vec<String>,
    files: Vec<String>,
}

fn invalid(msg: impl Into<String>) -> AppError {
    AppError::invalid_argument(msg.into())
}

fn snapshot(root: &WorkspaceRoot) -> Result<Snapshot, AppError> {
    fn inventory(
        root: &WorkspaceRoot,
        relative: &str,
        depth: usize,
        all: &mut Vec<(String, bool, u64)>,
    ) -> Result<(), AppError> {
        if depth > workspace_service::MAX_DEPTH {
            return Err(invalid("工作区目录过深，无法完整预览"));
        }
        let dir = checked_path(root, relative, false)?;
        for entry in fs::read_dir(dir)? {
            let entry = entry?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| invalid("工作区包含无法表示的文件名"))?;
            if workspace_service::should_skip(&name) {
                continue;
            }
            let meta = fs::symlink_metadata(entry.path())?;
            if workspace_service::is_hidden(Some(&meta)) || wiki_link(&meta) {
                continue;
            }
            let path = if relative.is_empty() {
                name
            } else {
                format!("{relative}/{name}")
            };
            if all.len() >= workspace_service::MAX_ENTRIES {
                return Err(invalid("工作区条目过多，无法完整预览"));
            }
            if meta.is_dir() {
                all.push((path.clone(), true, 0));
                inventory(root, &path, depth + 1, all)?;
            } else if meta.is_file() {
                all.push((path, false, meta.len()));
            }
        }
        Ok(())
    }
    let mut entries = Vec::new();
    inventory(root, "", 0, &mut entries)?;
    entries.sort();
    let mut token = Sha256::new();
    token.update(directory_identity(root.path())?);
    let mut result = Snapshot {
        token: String::new(),
        notes: Vec::new(),
        folders: Vec::new(),
        files: Vec::new(),
    };
    let mut total = 0u64;
    for (path, is_dir, size) in entries {
        token.update([0]);
        token.update(&path);
        token.update([0]);
        if is_dir {
            token.update(directory_identity(&checked_path(root, &path, false)?)?);
            result.folders.push(path);
        } else {
            if note_service::is_markdown(&path) {
                total = total.saturating_add(size);
                if total > 64 * 1024 * 1024 {
                    return Err(invalid("工作区 Markdown 总量超过 64 MiB，无法完整预览引用"));
                }
                checked_path(root, &path, false)?;
                let doc = note_service::read(root, &path)?;
                token.update(&doc.revision);
                result.notes.push(doc);
            }
            result.files.push(path);
        }
    }
    result.token = format!("{:x}", token.finalize());
    Ok(result)
}

#[tauri::command]
pub async fn note_organize_snapshot(
    state: State<'_, AppState>,
    workspace_id: String,
    expected_workspace_root: String,
) -> Result<Snapshot, AppError> {
    let scope = state.workspace_scope_for(Some(&workspace_id))?;
    if expected_workspace_root.is_empty() {
        return Err(invalid("无法确认工作区"));
    }
    ensure_expected_root(scope.root.path(), Some(&expected_workspace_root))?;
    let lock = workspace_lock(&state, &scope.root);
    run_blocking("note_organize_snapshot", move || {
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        snapshot(&scope.root)
    })
    .await
}

#[derive(Deserialize, Serialize)]
struct MovePath {
    from: String,
    to: String,
}
#[derive(Deserialize, Serialize)]
struct Edit {
    from: String,
    content: String,
}
#[derive(Deserialize, Serialize)]
pub struct Plan {
    token: String,
    folder: bool,
    moves: Vec<MovePath>,
    edits: Vec<Edit>,
    #[serde(default)]
    buffers: Vec<Edit>,
}
impl Plan {
    fn dest(&self, path: &str) -> String {
        for item in &self.moves {
            if path == item.from {
                return item.to.clone();
            }
            if self.folder {
                if let Some(suffix) = path.strip_prefix(&item.from).filter(|s| s.starts_with('/')) {
                    return format!("{}{suffix}", item.to);
                }
            }
        }
        path.into()
    }
}

fn parent(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(p, _)| p)
}
fn visible(path: &str) -> Result<(), AppError> {
    if path.is_empty() || path.split('/').any(workspace_service::should_skip) {
        return Err(invalid("请选择工作区中的普通文件或文件夹"));
    }
    crate::services::wiki_model::check_relative(path)
}
fn folder_contents(dir: &Path, depth: usize) -> Result<(), AppError> {
    if depth > 64 {
        return Err(invalid("目录层级过深，无法安全移动"));
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let meta = fs::symlink_metadata(entry.path())?;
        if wiki_link(&meta)
            || workspace_service::is_hidden(Some(&meta))
            || workspace_service::should_skip(&entry.file_name().to_string_lossy())
            || !(meta.is_file() || meta.is_dir())
        {
            return Err(invalid("目录含有链接、内部目录或特殊文件，请先处理后重试"));
        }
        if meta.is_dir() {
            folder_contents(&entry.path(), depth + 1)?;
        }
    }
    Ok(())
}

fn validate(root: &WorkspaceRoot, snap: &Snapshot, plan: &Plan) -> Result<(), AppError> {
    if snap.token != plan.token {
        return Err(invalid("预览后工作区已变化，请重新预览"));
    }
    if plan.moves.is_empty() || (plan.folder && plan.moves.len() != 1) {
        return Err(invalid("移动清单无效"));
    }
    let mut sources = HashSet::new();
    let mut destinations = HashSet::new();
    for item in &plan.moves {
        visible(&item.from)?;
        visible(&item.to)?;
        let source = checked_path(root, &item.from, false)?;
        let target = checked_path(root, &item.to, true)?;
        if !sources.insert(item.from.to_lowercase())
            || !destinations.insert(item.to.to_lowercase())
            || target.try_exists()?
        {
            return Err(invalid(format!("目标重名或重复：{}", item.to)));
        }
        if (!parent(&item.to).is_empty() && !snap.folders.iter().any(|dir| dir == parent(&item.to)))
            || !checked_path(root, parent(&item.to), false)?.is_dir()
        {
            return Err(invalid("目标父目录不存在"));
        }
        if plan.folder {
            if !snap.folders.contains(&item.from)
                || target.starts_with(&source)
                || item
                    .to
                    .to_lowercase()
                    .starts_with(&(item.from.to_lowercase() + "/"))
                || (parent(&item.from) != parent(&item.to)
                    && source.file_name() != target.file_name())
            {
                return Err(invalid("移动时须保留目录名，不能移入自身或子目录"));
            }
            folder_contents(&source, 0)?;
        } else if !note_service::is_markdown(&item.to)
            || !snap.notes.iter().any(|n| n.relative_path == item.from)
        {
            return Err(invalid("所选笔记不存在或扩展名无效"));
        }
    }
    let mut edited = HashSet::new();
    for edit in &plan.edits {
        if edit.content.len() as u64 > MAX_NOTE_BYTES
            || !edited.insert(&edit.from)
            || !snap.notes.iter().any(|n| n.relative_path == edit.from)
        {
            return Err(invalid("引用更新清单无效"));
        }
    }
    Ok(())
}

fn relocate(root: &WorkspaceRoot, from: &str, to: &str) -> Result<(), AppError> {
    let source = checked_path(root, from, false)?;
    let destination = checked_path(root, to, true)?;
    if destination.try_exists()? {
        return Err(invalid(format!("目标位置已被占用：{to}")));
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::MoveFileW;
        let wide = |p: &Path| {
            p.as_os_str()
                .encode_wide()
                .chain(Some(0))
                .collect::<Vec<_>>()
        };
        if unsafe { MoveFileW(wide(&source).as_ptr(), wide(&destination).as_ptr()) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
    }
    #[cfg(not(windows))]
    fs::rename(source, destination)?;
    Ok(())
}

fn execute(
    root: &WorkspaceRoot,
    snap: &Snapshot,
    plan: &Plan,
    journal: &Path,
    history: &Path,
) -> Result<Vec<NoteDocument>, AppError> {
    validate(root, snap, plan)?;
    let originals: BTreeMap<_, _> = snap
        .notes
        .iter()
        .map(|n| (n.relative_path.as_str(), n))
        .collect();
    let edits: BTreeMap<_, _> = plan.edits.iter().map(|e| (e.from.as_str(), e)).collect();
    let affected: Vec<_> = snap
        .notes
        .iter()
        .filter(|n| {
            plan.dest(&n.relative_path) != n.relative_path
                || edits.contains_key(n.relative_path.as_str())
        })
        .collect();
    // The on-disk record survives a process interruption. Never overwrite outstanding recovery data.
    fs::create_dir_all(journal.parent().ok_or_else(|| invalid("恢复目录无效"))?)?;
    if journal.try_exists()? {
        return Err(invalid(format!(
            "前次整理未完成；请保留并检查恢复记录 {}",
            display_path(journal)
        )));
    }
    let backup = serde_json::to_vec(&(&snap.token, display_path(root.path()), plan, &affected))
        .map_err(|e| invalid(e.to_string()))?;
    atomic::write_atomic(journal, &backup)?;
    let mut moved = Vec::new();
    let mut written = Vec::new();
    let operation = (|| {
        for item in &plan.moves {
            let folder_id = if plan.folder {
                Some(directory_identity(&checked_path(root, &item.from, false)?)?)
            } else {
                None
            };
            relocate(root, &item.from, &item.to)?;
            moved.push((item, folder_id));
        }
        for edit in &plan.edits {
            let old = originals[edit.from.as_str()];
            let dest = plan.dest(&edit.from);
            checked_path(root, &dest, false)?;
            note_service::write_with_history(
                root,
                &dest,
                &edit.content,
                &old.revision,
                Some(&note_history::directory(history, &edit.from)),
            )?;
            written.push(edit);
        }
        affected
            .iter()
            .map(|old| {
                let doc = note_service::read(root, &plan.dest(&old.relative_path))?;
                let expected = edits
                    .get(old.relative_path.as_str())
                    .map_or(&old.content, |e| &e.content);
                if &doc.content != expected {
                    return Err(invalid("文件在整理期间被其他程序修改，请重新预览"));
                }
                Ok(doc)
            })
            .collect()
    })();
    if let Err(error) = operation {
        let mut complete = true;
        for edit in written.into_iter().rev() {
            let old = originals[edit.from.as_str()];
            let dest = plan.dest(&edit.from);
            complete &= checked_path(root, &dest, false)
                .and_then(|_| {
                    note_service::write(
                        root,
                        &dest,
                        &old.content,
                        &note_service::revision_of(edit.content.as_bytes()),
                    )
                })
                .is_ok();
        }
        for (item, folder_id) in moved.into_iter().rev() {
            // A third-party replacement is not ours to move. Preserve the journal and both versions.
            let same_folder = folder_id.as_ref().is_none_or(|old| {
                checked_path(root, &item.to, false)
                    .and_then(|p| directory_identity(&p))
                    .is_ok_and(|now| {
                        now.rsplit_once('|').map(|(_, id)| id)
                            == old.rsplit_once('|').map(|(_, id)| id)
                    })
            });
            let unchanged = affected
                .iter()
                .filter(|doc| {
                    doc.relative_path == item.from
                        || (plan.folder
                            && doc.relative_path.starts_with(&(item.from.clone() + "/")))
                })
                .all(|old| {
                    let dest = plan.dest(&old.relative_path);
                    checked_path(root, &dest, false)
                        .and_then(|_| note_service::read(root, &dest))
                        .is_ok_and(|current| current.revision == old.revision)
                });
            if same_folder && unchanged {
                complete &= relocate(root, &item.to, &item.from).is_ok();
            } else {
                complete = false;
            }
        }
        if !complete {
            return Err(invalid(format!(
                "整理被中断，原始内容及路径已保存在 {}；{error}",
                display_path(journal)
            )));
        }
        fs::remove_file(journal)?;
        return Err(error);
    }
    fs::remove_file(journal)?;
    operation
}

#[tauri::command]
pub async fn note_organize_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    workspace_id: String,
    expected_workspace_root: String,
    plan: Plan,
) -> Result<Vec<NoteDocument>, AppError> {
    if expected_workspace_root.is_empty() {
        return Err(invalid("无法确认工作区"));
    }
    let scope = state.workspace_scope_for(Some(&workspace_id))?;
    let lock = workspace_lock(&state, &scope.root);
    let repo = state.repo_locks.clone();
    run_blocking("note_organize_apply", move || {
        let _repo = repo.try_acquire(scope.root.path())?;
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        let state = app.state::<AppState>();
        if state.quit.is_active() {
            return Err(invalid("正在退出，已取消整理"));
        }
        ensure_current_create_root(
            &state,
            &workspace_id,
            &scope.root,
            Some(&expected_workspace_root),
        )?;
        let snap = snapshot(&scope.root)?;
        let history = history_partition(&state.data_dir, &scope.partition);
        let meta_file = meta_path(&state, &scope.partition);
        let journal = state
            .workspace_dir("workspaces", &scope.partition)
            .join("organization-recovery.json");
        let edited: HashSet<_> = plan
            .edits
            .iter()
            .map(|edit| edit.from.to_lowercase())
            .collect();
        let mut handled_drafts = Vec::new();
        for draft in recovery_service::list(&state.data_dir, &scope.partition)? {
            let path = draft.relative_path.to_lowercase();
            if edited.contains(&path)
                || plan.moves.iter().any(|m| {
                    [&m.from, &m.to].iter().any(|s| {
                        let source = s.to_lowercase();
                        path == source || (plan.folder && path.starts_with(&(source + "/")))
                    })
                })
            {
                let matching = plan
                    .buffers
                    .iter()
                    .any(|b| b.from == draft.relative_path && b.content == draft.content)
                    && snap.notes.iter().any(|n| {
                        n.relative_path == draft.relative_path && n.revision == draft.base_revision
                    });
                if matching {
                    handled_drafts.push((draft.relative_path, draft.draft_id));
                } else {
                    return Err(invalid(format!(
                        "请先处理恢复草稿：{}",
                        draft.relative_path
                    )));
                }
            }
        }
        let result = execute(&scope.root, &snap, &plan, &journal, &history)?;
        for (path, id) in handled_drafts {
            if let Err(error) =
                recovery_service::remove_matching(&state.data_dir, &scope.partition, &path, |d| {
                    d.draft_id == id
                })
            {
                log::warn!("整理成功，但恢复副本仍保留：{error}");
            }
        }
        let mut meta = meta_service::load(&meta_file);
        for n in snap.notes {
            let to = plan.dest(&n.relative_path);
            if to != n.relative_path {
                transfer_history(&history, &n.relative_path, &to);
                meta_service::remap(&mut meta, &n.relative_path, &to);
            }
        }
        save_meta_best_effort(&meta_file, &meta);
        search_service::invalidate(&scope.partition);
        Ok(result)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> (tempfile::TempDir, WorkspaceRoot, PathBuf, PathBuf) {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("workspace");
        fs::create_dir_all(dir.join("in")).unwrap();
        fs::create_dir_all(dir.join("out")).unwrap();
        fs::write(dir.join("in/a.md"), "A").unwrap();
        fs::write(dir.join("in/b.markdown"), "B").unwrap();
        fs::write(dir.join("in/图片.png"), [3, 5]).unwrap();
        fs::write(dir.join("来源.md"), "[go](in/a.md)").unwrap();
        let root = WorkspaceRoot::new(&dir).unwrap();
        let journal = tmp.path().join("state/recovery.json");
        let history = tmp.path().join("history");
        (tmp, root, journal, history)
    }
    fn batch(token: String) -> Plan {
        Plan {
            token,
            folder: false,
            moves: vec![
                MovePath {
                    from: "in/a.md".into(),
                    to: "out/a.md".into(),
                },
                MovePath {
                    from: "in/b.markdown".into(),
                    to: "out/b.markdown".into(),
                },
            ],
            edits: vec![Edit {
                from: "来源.md".into(),
                content: "[go](out/a.md)".into(),
            }],
            buffers: vec![],
        }
    }
    #[test]
    fn confirms_batch_and_backlinks_together() {
        let (_tmp, root, journal, history) = fixture();
        let snapshot = snapshot(&root).unwrap();
        let docs = execute(
            &root,
            &snapshot,
            &batch(snapshot.token.clone()),
            &journal,
            &history,
        )
        .unwrap();
        assert_eq!(docs.len(), 3);
        assert!(!root.path().join("in/a.md").exists());
        assert_eq!(
            fs::read_to_string(root.path().join("来源.md")).unwrap(),
            "[go](out/a.md)"
        );
        assert_eq!(fs::read(root.path().join("in/图片.png")).unwrap(), [3, 5]);
        assert!(!journal.exists());
    }
    #[test]
    fn stale_preview_collision_and_partial_failure_preserve_originals() {
        let (_tmp, root, journal, history) = fixture();
        let initial = snapshot(&root).unwrap();
        let p = batch(initial.token.clone());
        fs::write(root.path().join("new.md"), "new reference").unwrap();
        assert!(execute(&root, &snapshot(&root).unwrap(), &p, &journal, &history).is_err());
        let current = snapshot(&root).unwrap();
        fs::write(root.path().join("out/b.markdown"), "keep").unwrap();
        assert!(execute(
            &root,
            &current,
            &batch(current.token.clone()),
            &journal,
            &history
        )
        .is_err());
        assert!(root.path().join("in/a.md").exists());
        fs::remove_file(root.path().join("out/b.markdown")).unwrap();
        // Fail the history write after both moves. The transaction restores both paths.
        fs::write(&history, "occupied").unwrap();
        assert!(execute(
            &root,
            &current,
            &batch(current.token.clone()),
            &journal,
            &history
        )
        .is_err());
        for n in ["a.md", "b.markdown"] {
            assert!(root.path().join("in").join(n).exists());
            assert!(!root.path().join("out").join(n).exists());
        }
        assert_eq!(
            fs::read_to_string(root.path().join("来源.md")).unwrap(),
            "[go](in/a.md)"
        );
        assert!(!journal.exists());
    }
    #[test]
    fn folder_moves_rebase_links_keep_assets_and_refuse_cycles() {
        let (_tmp, root, journal, history) = fixture();
        fs::create_dir(root.path().join("in/nested")).unwrap();
        let snap = snapshot(&root).unwrap();
        let mut plan = Plan {
            token: snap.token.clone(),
            folder: true,
            moves: vec![MovePath {
                from: "in".into(),
                to: "in/nested/in".into(),
            }],
            edits: vec![Edit {
                from: "来源.md".into(),
                content: "[go](out/in/a.md)".into(),
            }],
            buffers: vec![],
        };
        assert!(execute(&root, &snap, &plan, &journal, &history).is_err());
        assert!(root.path().join("in/a.md").is_file());
        plan.moves[0].to = "out/in".into();
        execute(&root, &snap, &plan, &journal, &history).unwrap();
        assert_eq!(
            fs::read(root.path().join("out/in/图片.png")).unwrap(),
            [3, 5]
        );
        assert_eq!(
            fs::read_to_string(root.path().join("来源.md")).unwrap(),
            "[go](out/in/a.md)"
        );
        assert!(root.path().join("out/in/nested").is_dir());
    }
    #[test]
    fn folder_rename_moves_attachments_and_rejects_internal_trees() {
        let (_tmp, root, journal, history) = fixture();
        let current = snapshot(&root).unwrap();
        let p = Plan {
            token: current.token.clone(),
            folder: true,
            moves: vec![MovePath {
                from: "in".into(),
                to: "资料".into(),
            }],
            edits: vec![Edit {
                from: "来源.md".into(),
                content: "[go](资料/a.md)".into(),
            }],
            buffers: vec![],
        };
        fs::create_dir(root.path().join("in/.quicknote-wiki")).unwrap();
        assert!(execute(&root, &current, &p, &journal, &history).is_err());
        fs::remove_dir(root.path().join("in/.quicknote-wiki")).unwrap();
        execute(&root, &current, &p, &journal, &history).unwrap();
        assert_eq!(fs::read(root.path().join("资料/图片.png")).unwrap(), [3, 5]);
        assert!(!root.path().join("in").exists());
    }
}
