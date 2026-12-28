use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::domain::dto::{RecoveryDraft, MAX_NOTE_BYTES};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::validate_relative;
use crate::services::storage::workspace_dir;
use uuid::Uuid;

const DRAFT_VERSION: u32 = 1;

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredDraft {
    version: u32,
    relative_path: String,
    content: String,
    base_revision: String,
    saved_at: String,
}

pub(super) fn migration_saved_at(path: &Path) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    let bytes = std::fs::read(path).ok()?;
    let draft = serde_json::from_slice::<StoredDraft>(&bytes).ok()?;
    if draft.version != DRAFT_VERSION {
        return None;
    }
    validate_relative(&draft.relative_path).ok()?;
    chrono::DateTime::parse_from_rfc3339(&draft.saved_at).ok()
}

pub fn draft_path(data_dir: &Path, partition: &str, relative_path: &str) -> PathBuf {
    let mut hasher = Sha256::new();
    hasher.update(relative_path.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    workspace_dir(data_dir, "recovery", partition).join(format!("{}.json", &digest[..32]))
}

/// Concurrent sessions never share a writable slot. Legacy drafts stay
/// readable and are not reused by an editor opened after a restart.
pub fn put_for_session(
    data_dir: &Path,
    partition: &str,
    relative_path: &str,
    content: &str,
    base_revision: &str,
    writer: Option<Uuid>,
) -> Result<(), AppError> {
    validate_relative(relative_path)?;
    if content.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "恢复草稿超过允许大小",
        ));
    }
    let original = draft_path(data_dir, partition, relative_path);
    let slot = match writer {
        None if !original.try_exists()? => original,
        id => original.with_file_name(format!(
            "{}-{}.json",
            original.file_stem().unwrap_or_default().to_string_lossy(),
            id.unwrap_or_else(Uuid::new_v4)
        )),
    };
    let draft = StoredDraft {
        version: DRAFT_VERSION,
        relative_path: relative_path.to_string(),
        content: content.to_string(),
        base_revision: base_revision.to_string(),
        saved_at: chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Nanos, true),
    };
    let text = serde_json::to_vec(&draft).map_err(|error| {
        AppError::internal("恢复草稿序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&slot, &text)
}

#[cfg(test)]
pub fn put(
    data_dir: &Path,
    partition: &str,
    relative_path: &str,
    content: &str,
    base_revision: &str,
) -> Result<(), AppError> {
    put_for_session(
        data_dir,
        partition,
        relative_path,
        content,
        base_revision,
        None,
    )
}

fn records(
    data_dir: &Path,
    partition: &str,
    filter: Option<&str>,
) -> Result<Vec<(PathBuf, RecoveryDraft)>, AppError> {
    let prefix = if let Some(path) = filter {
        validate_relative(path)?;
        Some(
            draft_path(data_dir, partition, path)
                .file_stem()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        )
    } else {
        None
    };
    let dir = workspace_dir(data_dir, "recovery", partition);
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let mut drafts = Vec::new();
    for entry in entries {
        let entry = entry?;
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json")
            || prefix
                .as_ref()
                .is_some_and(|p| !entry.file_name().to_string_lossy().starts_with(p))
            || !entry.file_type()?.is_file()
        {
            continue;
        }
        let bytes = match std::fs::read(&path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        };
        let Ok(stored) = serde_json::from_slice::<StoredDraft>(&bytes) else {
            log::warn!("恢复草稿损坏，已跳过");
            continue;
        };
        if stored.version != DRAFT_VERSION
            || validate_relative(&stored.relative_path).is_err()
            || filter.is_some_and(|key| key != stored.relative_path)
        {
            continue;
        }
        drafts.push((
            path,
            RecoveryDraft {
                draft_id: super::notes::revision_of(&bytes),
                relative_path: stored.relative_path,
                content: stored.content,
                base_revision: stored.base_revision,
                saved_at: stored.saved_at,
            },
        ));
    }
    drafts.sort_by_cached_key(|(_, d)| {
        std::cmp::Reverse(chrono::DateTime::parse_from_rfc3339(&d.saved_at).ok())
    });
    Ok(drafts)
}

pub fn get(
    data_dir: &Path,
    partition: &str,
    relative_path: &str,
) -> Result<Option<RecoveryDraft>, AppError> {
    Ok(records(data_dir, partition, Some(relative_path))?
        .into_iter()
        .next()
        .map(|(_, draft)| draft))
}

pub fn list(data_dir: &Path, partition: &str) -> Result<Vec<RecoveryDraft>, AppError> {
    Ok(records(data_dir, partition, None)?
        .into_iter()
        .map(|(_, draft)| draft)
        .collect())
}

pub fn has_other(
    data_dir: &Path,
    partition: &str,
    path: &str,
    matches: impl Fn(&RecoveryDraft) -> bool,
) -> Result<bool, AppError> {
    Ok(records(data_dir, partition, Some(path))?
        .iter()
        .any(|(_, draft)| !matches(draft)))
}

/// The caller holds the workspace lock. Never interpret a UI-provided ID as
/// a filename, or delete a later draft because the relative path matched.
pub fn remove_matching(
    data_dir: &Path,
    partition: &str,
    path: &str,
    matches: impl Fn(&RecoveryDraft) -> bool,
) -> Result<(), AppError> {
    for (file, draft) in records(data_dir, partition, Some(path))? {
        if matches(&draft) {
            std::fs::remove_file(file)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn partition() -> String {
        crate::services::storage::workspace_partition("test-workspace")
    }

    #[test]
    fn stores_and_lists_draft() {
        let data = tempfile::tempdir().expect("数据目录");
        let key = partition();

        put(data.path(), &key, "Inbox/中文.md", "未保存内容", "abc").expect("写入草稿");
        let draft = get(data.path(), &key, "Inbox/中文.md")
            .expect("读取草稿")
            .expect("草稿存在");
        assert_eq!(draft.content, "未保存内容");
        assert_eq!(draft.base_revision, "abc");

        let drafts = list(data.path(), &key).expect("列出草稿");
        assert_eq!(drafts.len(), 1);
        assert_eq!(drafts[0].relative_path, "Inbox/中文.md");

        remove_matching(data.path(), &key, "Inbox/中文.md", |d| {
            d.draft_id == draft.draft_id
        })
        .expect("删除草稿");
        assert!(get(data.path(), &key, "Inbox/中文.md")
            .expect("再次读取")
            .is_none());
    }

    #[test]
    fn pending_draft_survives_another_session_and_late_cleanup() {
        let data = tempfile::tempdir().unwrap();
        let dir = data.path();
        let key = partition();
        let path = "Inbox/保留.md";
        put(dir, &key, path, "old", "r0").unwrap();
        let old = get(dir, &key, path).unwrap().unwrap();
        let writer = Some(Uuid::new_v4());
        put_for_session(dir, &key, path, "first", "r1", writer).unwrap();
        let pending = list(dir, &key)
            .unwrap()
            .into_iter()
            .find(|d| d.content == "first")
            .unwrap();
        put_for_session(dir, &key, path, "second", "r1", writer).unwrap();
        remove_matching(dir, &key, path, |d| d.draft_id == pending.draft_id).unwrap();
        assert_eq!(list(dir, &key).unwrap().len(), 2);
        assert!(has_other(dir, &key, path, |d| d.content == "second").unwrap());
        remove_matching(dir, &key, path, |d| {
            d.content == "second" && d.base_revision == "r1"
        })
        .unwrap();
        assert_eq!(
            get(dir, &key, path).unwrap().unwrap().draft_id,
            old.draft_id
        );
        assert!(get(dir, &key, "other.md").unwrap().is_none());
    }

    #[test]
    fn rejects_traversal_paths() {
        let data = tempfile::tempdir().expect("数据目录");
        assert_eq!(
            put(data.path(), &partition(), "../x.md", "x", "abc")
                .expect_err("路径穿越必须失败")
                .code,
            ErrorCode::PathOutsideWorkspace
        );
    }

    #[test]
    fn corrupt_draft_is_ignored() {
        let data = tempfile::tempdir().expect("数据目录");
        let key = partition();
        let path = draft_path(data.path(), &key, "a.md");
        fs::create_dir_all(path.parent().expect("父目录")).expect("创建目录");
        fs::write(&path, "{bad").expect("写入损坏文件");
        assert!(get(data.path(), &key, "a.md")
            .expect("读取损坏草稿")
            .is_none());
        assert!(list(data.path(), &key).expect("列出").is_empty());
    }

    /// F01：草稿分区按工作区身份隔离，同一路径的新工作区看不到旧草稿。
    #[test]
    fn draft_partitions_are_identity_scoped() {
        let data = tempfile::tempdir().expect("数据目录");
        let first = partition();
        let second = crate::services::storage::workspace_partition("other-workspace");
        put(data.path(), &first, "a.md", "旧内容", "rev").expect("写入草稿");
        assert!(get(data.path(), &second, "a.md")
            .expect("其他分区")
            .is_none());
        assert!(list(data.path(), &second).expect("其他分区列表").is_empty());
    }
}
