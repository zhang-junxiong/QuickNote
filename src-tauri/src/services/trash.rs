use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

use serde::{Deserialize, Serialize};

use crate::domain::dto::{NoteDocument, TrashItem};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::{display_path, validate_relative, WorkspaceRoot};
use crate::services::notes::{self, revision_of};
use crate::services::storage::workspace_dir;
use crate::services::workspace::format_system_time;

const TRASH_VERSION: u32 = 1;
static SEQUENCE: AtomicU32 = AtomicU32::new(0);

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashMeta {
    version: u32,
    trash_id: String,
    original_relative_path: String,
    title: String,
    deleted_at: String,
    size: u64,
    revision: String,
}

fn trash_root(data_dir: &Path, partition: &str) -> PathBuf {
    workspace_dir(data_dir, "trash", partition)
}

fn validate_trash_id(trash_id: &str) -> Result<(), AppError> {
    let valid = !trash_id.is_empty()
        && trash_id.len() <= 80
        && trash_id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'));
    if valid {
        Ok(())
    } else {
        Err(AppError::new(ErrorCode::InvalidArgument, "回收站标识无效"))
    }
}

fn next_trash_id(base_dir: &Path) -> String {
    for _ in 0..100 {
        let sequence = SEQUENCE.fetch_add(1, Ordering::Relaxed);
        let candidate = format!(
            "{}-{}-{}",
            chrono::Local::now().format("%Y%m%d-%H%M%S-%6f"),
            std::process::id(),
            sequence
        );
        if !base_dir.join(&candidate).exists() {
            return candidate;
        }
    }
    format!(
        "{}-{}",
        chrono::Local::now().format("%Y%m%d-%H%M%S-%6f"),
        std::process::id()
    )
}

/// 将笔记移入应用回收站。
/// 先复制内容并校验 SHA-256，再删除原文件；任何一步失败都不会丢失笔记正文。
pub fn trash(
    data_dir: &Path,
    root: &WorkspaceRoot,
    partition: &str,
    relative_path: &str,
) -> Result<TrashItem, AppError> {
    if !notes::is_markdown(relative_path) {
        return Err(AppError::new(
            ErrorCode::NoteNotFound,
            format!("不是 Markdown 笔记：{relative_path}"),
        ));
    }
    let source = notes::resolve_note(root, relative_path)?;
    let bytes = std::fs::read(&source)?;
    let revision = revision_of(&bytes);
    let base_dir = trash_root(data_dir, partition);
    std::fs::create_dir_all(&base_dir)?;
    let trash_id = next_trash_id(&base_dir);
    let entry_dir = base_dir.join(&trash_id);
    std::fs::create_dir_all(&entry_dir)?;

    let title = relative_path
        .rsplit_once('/')
        .map(|(_, name)| name)
        .unwrap_or(relative_path)
        .trim_end_matches(".md")
        .trim_end_matches(".MD")
        .to_string();
    let meta = TrashMeta {
        version: TRASH_VERSION,
        trash_id: trash_id.clone(),
        original_relative_path: relative_path.to_string(),
        title: title.clone(),
        deleted_at: format_system_time(std::time::SystemTime::now()),
        size: bytes.len() as u64,
        revision: revision.clone(),
    };

    let content_path = entry_dir.join("content.md");
    let meta_path = entry_dir.join("meta.json");
    atomic::write_atomic(&content_path, &bytes)?;
    let copied = std::fs::read(&content_path)?;
    if revision_of(&copied) != revision {
        let _ = std::fs::remove_dir_all(&entry_dir);
        return Err(AppError::new(
            ErrorCode::IoError,
            "回收站副本校验失败，已取消删除",
        ));
    }
    let meta_text = serde_json::to_string_pretty(&meta).map_err(|error| {
        AppError::internal("回收站元数据序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&meta_path, meta_text.as_bytes())?;

    if let Err(error) = std::fs::remove_file(&source) {
        // 原文件仍在，删除不完整的回收站副本，避免用户看到重复条目。
        let _ = std::fs::remove_dir_all(&entry_dir);
        return Err(AppError::from(error));
    }

    log::info!("笔记已移入回收站");
    Ok(TrashItem {
        trash_id,
        original_relative_path: relative_path.to_string(),
        title,
        deleted_at: meta.deleted_at,
        size: meta.size,
    })
}

pub fn list(data_dir: &Path, partition: &str) -> Result<Vec<TrashItem>, AppError> {
    let base_dir = trash_root(data_dir, partition);
    let entries = match std::fs::read_dir(&base_dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(AppError::from(error)),
    };

    let mut items = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        if !entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false) {
            continue;
        }
        let meta_path = entry.path().join("meta.json");
        let Ok(text) = std::fs::read_to_string(&meta_path) else {
            continue;
        };
        let Ok(meta) = serde_json::from_str::<TrashMeta>(&text) else {
            log::warn!("回收站元数据损坏，已跳过：{}", display_path(&meta_path));
            continue;
        };
        if validate_relative(&meta.original_relative_path).is_err() {
            log::warn!("回收站记录包含非法路径，已跳过");
            continue;
        }
        items.push(TrashItem {
            trash_id: meta.trash_id,
            original_relative_path: meta.original_relative_path,
            title: meta.title,
            deleted_at: meta.deleted_at,
            size: meta.size,
        });
    }
    items.sort_by(|left, right| right.deleted_at.cmp(&left.deleted_at));
    Ok(items)
}

/// Permanently delete only the entries shown in the confirmation, never the
/// entire trash partition (newly trashed notes must survive an older prompt).
pub fn empty_selected(data_dir: &Path, partition: &str, ids: &[String]) -> Result<usize, AppError> {
    use crate::security::assets::guard_attachment_entry;
    if !partition.starts_with("ws-")
        || partition.len() != 35
        || !partition[3..]
            .bytes()
            .all(|value| value.is_ascii_hexdigit())
        || ids.len() > 10_000
    {
        return Err(AppError::invalid_argument("回收站范围无效"));
    }
    if ids.is_empty() {
        return Ok(0);
    }
    let mut unique = std::collections::HashSet::new();
    for id in ids {
        validate_trash_id(id)?;
        if !unique.insert(id) {
            return Err(AppError::invalid_argument("回收站条目重复，请刷新后重试"));
        }
    }
    let base = trash_root(data_dir, partition);
    // Hold each ancestor against junction replacement through the deletion.
    let _data_guard = guard_attachment_entry(data_dir, true, true)?;
    let _trash_guard = guard_attachment_entry(&data_dir.join("trash"), true, true)?;
    let _partition_guard = guard_attachment_entry(&base, true, true)?;
    let mut entries = Vec::new();
    for id in ids {
        let path = base.join(id);
        let guard = guard_attachment_entry(&path, true, true)?;
        let names = std::fs::read_dir(&path)?
            .map(|entry| entry.map(|entry| entry.file_name()))
            .collect::<Result<std::collections::HashSet<_>, _>>()?;
        if names
            != ["meta.json", "content.md"]
                .map(std::ffi::OsString::from)
                .into_iter()
                .collect()
        {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                "回收站条目包含未知文件，已停止清空",
            ));
        }
        let meta_guard = guard_attachment_entry(&path.join("meta.json"), false, false)?;
        let content_guard = guard_attachment_entry(&path.join("content.md"), false, false)?;
        let meta: TrashMeta = serde_json::from_slice(&std::fs::read(path.join("meta.json"))?)
            .map_err(|_| AppError::internal("回收站元数据损坏，已停止清空"))?;
        let bytes = std::fs::read(path.join("content.md"))?;
        if meta.version != TRASH_VERSION
            || meta.trash_id != *id
            || validate_relative(&meta.original_relative_path).is_err()
            || !notes::is_markdown(&meta.original_relative_path)
            || meta.size != bytes.len() as u64
            || meta.revision != revision_of(&bytes)
        {
            return Err(AppError::internal("回收站内容或身份校验失败，已停止清空"));
        }
        entries.push((path, guard, meta_guard, content_guard));
    }
    let mut removed = 0;
    for (path, guard, meta_guard, content_guard) in entries {
        // Only two known regular files are removed; never recursively follow
        // unexpected contents. Keep the directory locked while removing them.
        let bytes = std::fs::read(path.join("content.md"))?;
        drop(content_guard);
        drop(meta_guard);
        let result = (|| -> Result<(), AppError> {
            std::fs::remove_file(path.join("content.md"))?;
            if let Err(error) = std::fs::remove_file(path.join("meta.json")) {
                // Preserve a usable record if metadata removal is denied.
                atomic::write_atomic(&path.join("content.md"), &bytes).map_err(|restore| {
                    AppError::internal("清理中断且正文副本无法还原，请保留回收站目录")
                        .with_details(format!("{error}; {restore}"))
                })?;
                return Err(error.into());
            }
            Ok(())
        })();
        if let Err(error) = result {
            return Err(AppError::new(
                ErrorCode::IoError,
                format!("已清理 {removed} 条，其他条目未清理：{}", error.message),
            ));
        }
        drop(guard);
        // A late-added file prevents removing the directory; it is not deleted.
        std::fs::remove_dir(&path).map_err(|error| {
            AppError::new(
                ErrorCode::IoError,
                format!(
                    "已清理 {} 条，空目录清理失败，请刷新检查：{error}",
                    removed + 1
                ),
            )
        })?;
        removed += 1;
    }
    Ok(removed)
}

/// 从回收站恢复笔记。目标位置存在同名文件时自动使用 `-restored` 后缀，绝不覆盖。
pub fn restore(
    data_dir: &Path,
    root: &WorkspaceRoot,
    partition: &str,
    trash_id: &str,
) -> Result<NoteDocument, AppError> {
    validate_trash_id(trash_id)?;
    let entry_dir = trash_root(data_dir, partition).join(trash_id);
    let meta_path = entry_dir.join("meta.json");
    let meta_text = std::fs::read_to_string(&meta_path).map_err(|error| {
        AppError::new(ErrorCode::NoteNotFound, "回收站条目不存在").with_details(error.to_string())
    })?;
    let meta: TrashMeta = serde_json::from_str(&meta_text)
        .map_err(|error| AppError::internal("回收站元数据损坏").with_details(error.to_string()))?;
    validate_relative(&meta.original_relative_path)?;
    if !notes::is_markdown(&meta.original_relative_path) {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "回收站条目不是 Markdown 笔记",
        ));
    }

    let content_path = entry_dir.join("content.md");
    let bytes = std::fs::read(&content_path).map_err(|error| {
        AppError::new(ErrorCode::NoteNotFound, "回收站正文缺失").with_details(error.to_string())
    })?;
    if revision_of(&bytes) != meta.revision {
        return Err(AppError::new(
            ErrorCode::InternalError,
            "回收站正文校验失败，已停止恢复",
        ));
    }
    let content =
        String::from_utf8(bytes).map_err(|_| AppError::internal("回收站正文不是 UTF-8"))?;

    let target_relative = resolve_restore_target(root, &meta.original_relative_path)?;
    let target = root.join_checked(&target_relative)?;
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent)?;
    }
    // 创建目录后重新校验规范化父目录仍在工作区内。
    root.resolve_for_write(&target_relative)?;
    atomic::write_atomic(&target, content.as_bytes())?;

    if let Err(error) = std::fs::remove_dir_all(&entry_dir) {
        log::warn!("恢复成功但回收站条目清理失败：{error}");
    }
    log::info!("笔记已从回收站恢复");
    notes::read(root, &target_relative)
}

fn resolve_restore_target(root: &WorkspaceRoot, original: &str) -> Result<String, AppError> {
    let target = root.join_checked(original)?;
    if !target.exists() {
        return Ok(original.to_string());
    }
    let (parent, name) = match original.rsplit_once('/') {
        Some((parent, name)) => (parent, name),
        None => ("", original),
    };
    let stem = name
        .strip_suffix(".md")
        .or_else(|| name.strip_suffix(".MD"))
        .unwrap_or(name);
    for index in 0..1000 {
        let candidate_name = if index == 0 {
            format!("{stem}-restored.md")
        } else {
            format!("{stem}-restored-{}.md", index + 1)
        };
        let candidate = if parent.is_empty() {
            candidate_name
        } else {
            format!("{parent}/{candidate_name}")
        };
        let path = root.join_checked(&candidate)?;
        if !path.exists() {
            return Ok(candidate);
        }
    }
    Err(AppError::new(
        ErrorCode::NoteAlreadyExists,
        "同名恢复文件过多，请手动整理后重试",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, tempfile::TempDir, WorkspaceRoot) {
        let workspace = tempfile::tempdir().expect("工作区");
        let data = tempfile::tempdir().expect("数据目录");
        let root = WorkspaceRoot::new(workspace.path()).expect("根目录");
        (workspace, data, root)
    }

    fn partition() -> String {
        crate::services::storage::workspace_partition("test-workspace")
    }

    fn fixture(data: &Path, root: &WorkspaceRoot, partition: &str, name: &str) -> TrashItem {
        fs::write(root.path().join(name), format!("# {name}")).unwrap();
        trash(data, root, partition, name).unwrap()
    }

    #[test]
    fn empty_only_confirmed_entries_preserves_other_partitions_and_new_entries() {
        let (_workspace, data, root) = setup();
        let other = crate::services::storage::workspace_partition("other");
        let first = fixture(data.path(), &root, &partition(), "中文.md");
        let second = fixture(data.path(), &root, &partition(), "2.md");
        let foreign = fixture(data.path(), &root, &other, "3.md");
        fs::write(root.path().join("keep.md"), "保留").unwrap();
        assert_eq!(
            empty_selected(data.path(), &partition(), &[first.trash_id]).unwrap(),
            1
        );
        assert_eq!(
            list(data.path(), &partition()).unwrap()[0].trash_id,
            second.trash_id
        );
        assert_eq!(
            list(data.path(), &other).unwrap()[0].trash_id,
            foreign.trash_id
        );
        assert_eq!(
            fs::read_to_string(root.path().join("keep.md")).unwrap(),
            "保留"
        );
        assert_eq!(
            restore(data.path(), &root, &partition(), &second.trash_id)
                .unwrap()
                .relative_path,
            "2.md"
        );
    }

    #[test]
    fn empty_rejects_invalid_unknown_and_repeated_ids_before_deletion() {
        let (_workspace, data, root) = setup();
        let first = fixture(data.path(), &root, &partition(), "note.md");
        for ids in [
            vec![first.trash_id.clone(), "../escape".into()],
            vec![first.trash_id.clone(), "missing".into()],
            vec![first.trash_id.clone(), first.trash_id.clone()],
        ] {
            assert!(empty_selected(data.path(), &partition(), &ids).is_err());
            assert!(trash_root(data.path(), &partition())
                .join(&first.trash_id)
                .join("content.md")
                .is_file());
        }
        assert!(empty_selected(data.path(), "../escape", &[]).is_err());
        assert_eq!(empty_selected(data.path(), &partition(), &[]).unwrap(), 0);
    }

    #[test]
    fn empty_preflights_all_records_and_keeps_corrupt_or_unknown_contents() {
        let (_workspace, data, root) = setup();
        let first = fixture(data.path(), &root, &partition(), "first.md");
        let second = fixture(data.path(), &root, &partition(), "second.md");
        let path = trash_root(data.path(), &partition()).join(&second.trash_id);
        let ids = [first.trash_id.clone(), second.trash_id.clone()];
        fs::write(path.join("content.md"), "changed").unwrap();
        assert!(empty_selected(data.path(), &partition(), &ids).is_err());
        assert!(trash_root(data.path(), &partition())
            .join(&first.trash_id)
            .join("content.md")
            .is_file());
        fs::write(path.join("content.md"), "# second.md").unwrap();
        fs::write(path.join("unrelated.txt"), "keep").unwrap();
        assert!(empty_selected(data.path(), &partition(), &ids).is_err());
        assert_eq!(
            fs::read_to_string(path.join("unrelated.txt")).unwrap(),
            "keep"
        );
        fs::remove_file(path.join("unrelated.txt")).unwrap();
        fs::write(path.join("meta.json"), "{}").unwrap();
        assert!(empty_selected(data.path(), &partition(), &ids).is_err());
    }

    #[test]
    fn empty_rejects_a_junction_without_deleting_its_target() {
        let (_workspace, data, root) = setup();
        let outside = tempfile::tempdir().unwrap();
        let item = fixture(data.path(), &root, &partition(), "note.md");
        let entry = trash_root(data.path(), &partition()).join(&item.trash_id);
        fs::remove_dir_all(&entry).unwrap();
        fs::write(outside.path().join("content.md"), "must remain").unwrap();
        #[cfg(windows)]
        {
            let output = std::process::Command::new("cmd")
                .args(["/c", "mklink", "/J"])
                .arg(&entry)
                .arg(outside.path())
                .output()
                .unwrap();
            assert!(output.status.success(), "test junction creation failed");
        }
        #[cfg(not(windows))]
        std::os::unix::fs::symlink(outside.path(), &entry).unwrap();
        assert!(empty_selected(data.path(), &partition(), &[item.trash_id]).is_err());
        assert_eq!(
            fs::read_to_string(outside.path().join("content.md")).unwrap(),
            "must remain"
        );
        #[cfg(windows)]
        fs::remove_dir(&entry).unwrap();
        #[cfg(not(windows))]
        fs::remove_file(&entry).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn empty_preserves_failed_record_and_reports_partial_progress() {
        let (_workspace, data, root) = setup();
        let first = fixture(data.path(), &root, &partition(), "first.md");
        let second = fixture(data.path(), &root, &partition(), "second.md");
        let path = trash_root(data.path(), &partition()).join(&second.trash_id);
        let meta = path.join("meta.json");
        use std::os::windows::fs::OpenOptionsExt;
        // Simulate a real concurrent reader that does not permit deletion.
        let held = fs::OpenOptions::new()
            .read(true)
            .share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ)
            .open(&meta)
            .unwrap();
        let result = empty_selected(
            data.path(),
            &partition(),
            &[first.trash_id, second.trash_id.clone()],
        );
        assert!(result.unwrap_err().message.contains("已清理 1 条"));
        assert_eq!(
            fs::read_to_string(path.join("content.md")).unwrap(),
            "# second.md"
        );
        drop(held);
        assert_eq!(
            restore(data.path(), &root, &partition(), &second.trash_id)
                .unwrap()
                .relative_path,
            "second.md"
        );
    }

    #[test]
    fn trashes_then_restores_note() {
        let (workspace, data, root) = setup();
        fs::create_dir_all(workspace.path().join("Inbox")).expect("创建 Inbox");
        let path = workspace.path().join("Inbox").join("中文.md");
        fs::write(&path, "# 中文\n\n正文").expect("写入笔记");

        let item = trash(data.path(), &root, &partition(), "Inbox/中文.md").expect("移入回收站");
        assert!(!path.exists());
        assert_eq!(item.original_relative_path, "Inbox/中文.md");
        assert_eq!(item.title, "中文");
        assert_eq!(
            list(data.path(), &partition()).expect("列出回收站").len(),
            1
        );

        let restored = restore(data.path(), &root, &partition(), &item.trash_id).expect("恢复");
        assert_eq!(restored.relative_path, "Inbox/中文.md");
        assert_eq!(
            fs::read_to_string(&path).expect("读取恢复文件"),
            "# 中文\n\n正文"
        );
        assert!(list(data.path(), &partition())
            .expect("再次列出")
            .is_empty());
    }

    #[test]
    fn restore_never_overwrites_new_file() {
        let (workspace, data, root) = setup();
        fs::create_dir_all(workspace.path().join("Inbox")).expect("创建 Inbox");
        let path = workspace.path().join("Inbox").join("a.md");
        fs::write(&path, "旧内容").expect("写入旧内容");
        let item = trash(data.path(), &root, &partition(), "Inbox/a.md").expect("移入回收站");
        fs::write(&path, "新内容").expect("写入新内容");

        let restored = restore(data.path(), &root, &partition(), &item.trash_id).expect("恢复");
        assert_eq!(restored.relative_path, "Inbox/a-restored.md");
        assert_eq!(fs::read_to_string(&path).expect("原文件保留"), "新内容");
        assert_eq!(
            fs::read_to_string(workspace.path().join("Inbox/a-restored.md")).expect("恢复文件"),
            "旧内容"
        );
    }

    #[test]
    fn trash_survives_restore_after_folder_removed() {
        let (workspace, data, root) = setup();
        fs::create_dir_all(workspace.path().join("Notes")).expect("创建目录");
        let path = workspace.path().join("Notes").join("x.md");
        fs::write(&path, "内容").expect("写入");
        let item = trash(data.path(), &root, &partition(), "Notes/x.md").expect("移入回收站");
        fs::remove_dir_all(workspace.path().join("Notes")).expect("删除空目录");

        let restored = restore(data.path(), &root, &partition(), &item.trash_id).expect("恢复");
        assert_eq!(restored.relative_path, "Notes/x.md");
        assert!(workspace.path().join("Notes/x.md").is_file());
    }

    #[test]
    fn rejects_unknown_and_invalid_trash_ids() {
        let (_workspace, data, root) = setup();
        assert_eq!(
            restore(data.path(), &root, &partition(), "../escape")
                .expect_err("非法回收站标识必须失败")
                .code,
            ErrorCode::InvalidArgument
        );
        assert_eq!(
            restore(
                data.path(),
                &root,
                &partition(),
                "20260101-000000-000000-1-0"
            )
            .expect_err("不存在的回收站条目必须失败")
            .code,
            ErrorCode::NoteNotFound
        );
    }

    /// F01：相同路径的另一个工作区使用不同分区，看不到前一个工作区的回收站。
    #[test]
    fn trash_partitions_are_identity_scoped() {
        let (workspace, data, root) = setup();
        fs::create_dir_all(workspace.path().join("Inbox")).expect("创建 Inbox");
        fs::write(workspace.path().join("Inbox").join("a.md"), "内容").expect("写入");
        trash(data.path(), &root, &partition(), "Inbox/a.md").expect("移入回收站");

        let other = crate::services::storage::workspace_partition("other-workspace");
        assert!(list(data.path(), &other).expect("其他分区").is_empty());
    }
}
