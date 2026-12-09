use std::collections::HashSet;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::domain::dto::MAX_NOTE_BYTES;
use crate::domain::error::AppError;
use crate::filesystem::atomic::write_atomic;
use crate::filesystem::paths::validate_relative;
use crate::services::notes::revision_of;
use crate::services::wiki_model::{open_bounded_regular_file, wiki_link};

// Keep immediate undo points as well as older checkpoints after many autosaves.
const RECENT: usize = 8;
const MAX_VERSIONS: usize = 96;
const MAX_BYTES: u64 = 64 * 1024 * 1024;
const TEN_MINUTES: i64 = 600_000;
const DAY: i64 = 86_400_000;
const MAX_ORIGIN_BYTES: usize = 128 * 1024;
const MAX_SNAPSHOT_BYTES: usize = MAX_NOTE_BYTES as usize + MAX_ORIGIN_BYTES + 1;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Version {
    id: String,
    saved_at: i64,
    size: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    relative_path: String,
    content: String,
}

pub fn partition(data: &Path, workspace_partition: &str) -> PathBuf {
    // The reserved directory is also excluded by backup and sync if someone
    // chooses an ancestor of AppData as their workspace.
    crate::services::storage::workspace_dir(
        &data.join(".quicknote-internal"),
        "note-history",
        workspace_partition,
    )
}

pub fn directory(partition: &Path, relative: &str) -> PathBuf {
    partition.join(revision_of(relative.to_lowercase().as_bytes()))
}

fn parse_id(id: &str) -> Option<(i64, &str)> {
    let (stamp, hash) = id.split_once('-')?;
    if stamp.len() != 13
        || !stamp.bytes().all(|b| b.is_ascii_digit())
        || hash.len() != 64
        || !hash
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return None;
    }
    Some((stamp.parse().ok()?, hash))
}

// The application data root can be redirected. Reject linked history storage
// beneath it, including before retention cleanup and directory renames.
fn check_directory(dir: &Path) -> Result<(), AppError> {
    for parent in dir.ancestors().take(4) {
        match fs::symlink_metadata(parent) {
            Ok(meta) if !meta.is_dir() || wiki_link(&meta) => {
                return Err(AppError::invalid_argument("笔记历史目录无效"))
            }
            Err(e) if e.kind() != ErrorKind::NotFound => return Err(e.into()),
            _ => {}
        }
    }
    Ok(())
}

pub fn list(dir: &Path) -> Result<Vec<Version>, AppError> {
    check_directory(dir)?;
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut versions = Vec::new();
    for entry in entries {
        let entry = entry?;
        let name = entry.file_name();
        let Some(id) = name.to_str() else { continue };
        let Some((saved_at, _)) = parse_id(id) else {
            continue;
        };
        let meta = fs::symlink_metadata(entry.path())?;
        if !meta.is_file() || wiki_link(&meta) {
            continue;
        }
        versions.push(Version {
            id: id.into(),
            saved_at,
            size: meta.len(),
        });
    }
    versions.sort_unstable_by(|a, b| b.id.cmp(&a.id));
    Ok(versions)
}

pub fn read(dir: &Path, id: &str) -> Result<Snapshot, AppError> {
    let (_, expected) =
        parse_id(id).ok_or_else(|| AppError::invalid_argument("历史版本标识无效"))?;
    check_directory(dir)?;
    let file = open_bounded_regular_file(
        &dir.canonicalize()?.join(id),
        MAX_SNAPSHOT_BYTES,
        "笔记历史",
    )?;
    let mut bytes = Vec::new();
    file.take(MAX_SNAPSHOT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_SNAPSHOT_BYTES || revision_of(&bytes) != expected {
        return Err(AppError::invalid_argument("历史版本校验失败"));
    }
    let text = String::from_utf8(bytes)
        .map_err(|_| AppError::invalid_argument("历史版本不是 UTF-8 文本"))?;
    let (relative_path, content) = text
        .split_once('\0')
        .ok_or_else(|| AppError::invalid_argument("历史版本缺少原始路径"))?;
    validate_relative(relative_path)?;
    if content.len() as u64 > MAX_NOTE_BYTES || relative_path.len() > MAX_ORIGIN_BYTES {
        return Err(AppError::invalid_argument("历史版本超过读取上限"));
    }
    Ok(Snapshot {
        relative_path: relative_path.into(),
        content: content.into(),
    })
}

pub fn record(dir: &Path, relative: &str, bytes: &[u8]) -> Result<(), AppError> {
    record_at(dir, relative, bytes, chrono::Utc::now().timestamp_millis())
}

fn record_at(dir: &Path, relative: &str, bytes: &[u8], now: i64) -> Result<(), AppError> {
    validate_relative(relative)?;
    if relative.len() > MAX_ORIGIN_BYTES || bytes.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::invalid_argument("笔记历史超过保存上限"));
    }
    // Include the origin in the integrity check. Relative attachments can then
    // be correctly rebased when restoring after a later move of the note.
    let snapshot = [relative.as_bytes(), &[0], bytes].concat();
    let revision = revision_of(&snapshot);
    let mut versions = list(dir)?;
    if versions
        .first()
        .is_some_and(|v| parse_id(&v.id).is_some_and(|(_, hash)| hash == revision))
    {
        return Ok(());
    }
    // Monotonic per document even when several saves share a millisecond.
    let stamp = versions.first().map_or(now, |v| now.max(v.saved_at + 1));
    let id = format!("{stamp:013}-{revision}");
    write_atomic(&dir.join(&id), &snapshot)?;
    versions.insert(
        0,
        Version {
            id,
            saved_at: stamp,
            size: snapshot.len() as u64,
        },
    );
    let mut slots = HashSet::new();
    let mut checkpoints = HashSet::new();
    for version in versions.iter().rev() {
        let interval = if stamp - version.saved_at < DAY {
            TEN_MINUTES
        } else {
            DAY
        };
        if slots.insert((interval, version.saved_at / interval)) {
            checkpoints.insert(&version.id);
        }
    }
    let mut count = 0;
    let mut total = 0;
    for (index, version) in versions.iter().enumerate() {
        if count < MAX_VERSIONS
            && total + version.size <= MAX_BYTES
            && (index < RECENT || checkpoints.contains(&version.id))
        {
            count += 1;
            total += version.size;
        } else {
            fs::remove_file(dir.join(&version.id))?;
        }
    }
    Ok(())
}

/// Track a document through QuickNote moves and the recycle bin, independently
/// of a new note that may subsequently reuse its old name.
pub fn relocate(from: &Path, to: &Path) -> Result<(), AppError> {
    if from == to {
        return Ok(());
    }
    check_directory(from)?;
    check_directory(to)?;
    if to.try_exists()? {
        // Old path history may exist when a file was deleted externally. Keep
        // those versions intact rather than attaching them to the incoming note.
        let archive = to.with_file_name(format!("retired-{}", uuid::Uuid::new_v4()));
        fs::rename(to, archive)?;
    }
    if from.try_exists()? {
        fs::rename(from, to)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::filesystem::paths::WorkspaceRoot;
    use crate::services::notes;

    #[test]
    fn ordinary_offline_saves_compare_and_restore_copy_preserving_the_current_note() {
        let local = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(local.path()).unwrap();
        let name = "周报.markdown";
        let before = "保留这一段\r\n![截图](图片/测试.png)";
        fs::write(local.path().join(name), before).unwrap();
        let dir = directory(&partition(data.path(), "ws-A"), name);
        let saved = notes::write_with_history(
            &root,
            name,
            "当前版本",
            &revision_of(before.as_bytes()),
            Some(&dir),
        )
        .unwrap();
        let after = notes::write_with_history(&root, name, "最终版本", &saved.revision, Some(&dir))
            .unwrap();
        let versions = list(&dir).unwrap();
        assert_eq!(versions.len(), 2);
        assert_eq!(read(&dir, &versions[0].id).unwrap().content, "当前版本");
        let old = read(&dir, &versions[1].id).unwrap().content;
        assert_eq!(old, before);
        let copy = notes::duplicate(&root, name, "", "历史副本", &old).unwrap();
        assert_eq!(copy.content, before);
        assert_ne!(copy.relative_path, name);
        assert!(notes::duplicate(&root, name, "", "历史副本", &old).is_err());
        assert_eq!(notes::read(&root, name).unwrap().revision, after.revision);
        assert_eq!(
            notes::read(&root, &copy.relative_path).unwrap().content,
            before
        );
        assert_eq!(local.path().read_dir().unwrap().count(), 2);
    }

    #[test]
    fn unchanged_stale_and_failed_checkpoints_leave_note_and_history_intact() {
        let local = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(local.path()).unwrap();
        let data = tempfile::tempdir().unwrap();
        let name = "A.md";
        let dir = directory(&partition(data.path(), "ws-A"), name);
        fs::write(local.path().join(name), "原文").unwrap();
        let revision = revision_of("原文".as_bytes());
        notes::write_with_history(&root, name, "原文", &revision, Some(&dir)).unwrap();
        assert!(
            notes::write_with_history(&root, name, "覆盖", &revision_of(b"old"), Some(&dir))
                .is_err()
        );
        assert!(list(&dir).unwrap().is_empty());
        fs::write(data.path().join(".quicknote-internal"), "占用目录").unwrap();
        assert!(notes::write_with_history(&root, name, "新", &revision, Some(&dir)).is_err());
        assert_eq!(notes::read(&root, name).unwrap().content, "原文");
    }

    #[test]
    fn history_follows_quicknote_move_and_trash_and_stays_in_the_workspace_partition() {
        let data = tempfile::tempdir().unwrap();
        let a = partition(data.path(), "ws-A");
        let b = partition(data.path(), "ws-B");
        let old = directory(&a, "Folder/Report.md");
        let moved = directory(&a, "Folder/新名称.md");
        let trash = directory(&a, "trash:001");
        assert_eq!(old, directory(&a, "FOLDER/report.md"));
        record(&old, "Folder/Report.md", b"first").unwrap();
        assert!(list(&directory(&b, "Folder/Report.md")).unwrap().is_empty());
        relocate(&old, &moved).unwrap();
        assert!(list(&old).unwrap().is_empty());
        relocate(&moved, &trash).unwrap();
        record(&moved, "Folder/新名称.md", b"new note").unwrap();
        let restored = directory(&a, "Folder/新名称-restored.md");
        relocate(&trash, &restored).unwrap();
        let original = read(&restored, &list(&restored).unwrap()[0].id).unwrap();
        assert_eq!(original.content, "first");
        assert_eq!(original.relative_path, "Folder/Report.md");
        assert_eq!(
            read(&moved, &list(&moved).unwrap()[0].id).unwrap().content,
            "new note"
        );
    }

    #[test]
    fn checkpoints_survive_rapid_autosaves_and_invalid_versions_cannot_be_read() {
        let data = tempfile::tempdir().unwrap();
        let dir = directory(&partition(data.path(), "ws-A"), "a.md");
        let yesterday = 1_800_000_000_000;
        record_at(&dir, "a.md", b"yesterday", yesterday).unwrap();
        let today = yesterday + DAY;
        for i in 0..40 {
            let body = i.to_string();
            record_at(&dir, "a.md", body.as_bytes(), today + i).unwrap();
        }
        let versions = list(&dir).unwrap();
        assert_eq!(versions.len(), RECENT + 2);
        assert_eq!(read(&dir, &versions[RECENT].id).unwrap().content, "0");
        assert_eq!(
            read(&dir, &versions[RECENT + 1].id).unwrap().content,
            "yesterday"
        );
        assert!(read(&dir, "../other").is_err());
        fs::write(dir.join(&versions[0].id), "损坏").unwrap();
        assert!(read(&dir, &versions[0].id).is_err());
    }
}
