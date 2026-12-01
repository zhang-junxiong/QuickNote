use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::domain::dto::{RecoveryDraft, MAX_NOTE_BYTES};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::{display_path, validate_relative};
use crate::services::storage::workspace_dir;
use crate::services::workspace::format_system_time;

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

pub fn put(
    data_dir: &Path,
    partition: &str,
    relative_path: &str,
    content: &str,
    base_revision: &str,
) -> Result<(), AppError> {
    validate_relative(relative_path)?;
    if content.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "恢复草稿超过允许大小",
        ));
    }
    let draft = StoredDraft {
        version: DRAFT_VERSION,
        relative_path: relative_path.to_string(),
        content: content.to_string(),
        base_revision: base_revision.to_string(),
        saved_at: format_system_time(std::time::SystemTime::now()),
    };
    let text = serde_json::to_string(&draft).map_err(|error| {
        AppError::internal("恢复草稿序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(
        &draft_path(data_dir, partition, relative_path),
        text.as_bytes(),
    )
}

pub fn get(
    data_dir: &Path,
    partition: &str,
    relative_path: &str,
) -> Result<Option<RecoveryDraft>, AppError> {
    validate_relative(relative_path)?;
    let path = draft_path(data_dir, partition, relative_path);
    match std::fs::read_to_string(&path) {
        Ok(text) => match serde_json::from_str::<StoredDraft>(&text) {
            Ok(draft) if draft.relative_path.eq_ignore_ascii_case(relative_path) => {
                Ok(Some(RecoveryDraft {
                    relative_path: draft.relative_path,
                    content: draft.content,
                    base_revision: draft.base_revision,
                    saved_at: draft.saved_at,
                }))
            }
            Ok(_) => {
                log::warn!("恢复草稿路径不匹配，已忽略");
                Ok(None)
            }
            Err(error) => {
                log::warn!("恢复草稿损坏，已忽略：{error}");
                Ok(None)
            }
        },
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(AppError::from(error)),
    }
}

pub fn list(data_dir: &Path, partition: &str) -> Result<Vec<RecoveryDraft>, AppError> {
    let dir = workspace_dir(data_dir, "recovery", partition);
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(AppError::from(error)),
    };

    let mut drafts = Vec::new();
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("json") {
            continue;
        }
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(stored) = serde_json::from_str::<StoredDraft>(&text) else {
            log::warn!("恢复草稿损坏，已跳过：{}", display_path(&path));
            continue;
        };
        if validate_relative(&stored.relative_path).is_err() {
            continue;
        }
        drafts.push(RecoveryDraft {
            relative_path: stored.relative_path,
            content: stored.content,
            base_revision: stored.base_revision,
            saved_at: stored.saved_at,
        });
    }
    drafts.sort_by(|left, right| right.saved_at.cmp(&left.saved_at));
    Ok(drafts)
}

pub fn delete(data_dir: &Path, partition: &str, relative_path: &str) -> Result<(), AppError> {
    validate_relative(relative_path)?;
    let path = draft_path(data_dir, partition, relative_path);
    match std::fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(AppError::from(error)),
    }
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

        delete(data.path(), &key, "Inbox/中文.md").expect("删除草稿");
        assert!(get(data.path(), &key, "Inbox/中文.md")
            .expect("再次读取")
            .is_none());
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
