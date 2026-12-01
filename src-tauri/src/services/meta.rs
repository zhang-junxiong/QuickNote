use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::domain::dto::NoteSummary;
use crate::domain::error::AppError;
use crate::filesystem::atomic;
use crate::services::workspace::format_system_time;

const META_VERSION: u32 = 1;
const MAX_RECENT: usize = 50;
const MAX_PINNED: usize = 500;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentNote {
    pub relative_path: String,
    pub opened_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct WorkspaceMeta {
    pub version: u32,
    pub pinned: Vec<String>,
    pub recent: Vec<RecentNote>,
}

impl Default for WorkspaceMeta {
    fn default() -> Self {
        Self {
            version: META_VERSION,
            pinned: Vec::new(),
            recent: Vec::new(),
        }
    }
}

pub fn load(path: &Path) -> WorkspaceMeta {
    match std::fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<WorkspaceMeta>(&text) {
            Ok(mut meta) => {
                if meta.version != META_VERSION {
                    meta.version = META_VERSION;
                }
                meta
            }
            Err(error) => {
                log::warn!("工作区元数据损坏，已使用空元数据：{error}");
                WorkspaceMeta::default()
            }
        },
        Err(_) => WorkspaceMeta::default(),
    }
}

pub fn save(path: &Path, meta: &WorkspaceMeta) -> Result<(), AppError> {
    let text = serde_json::to_string_pretty(meta)
        .map_err(|error| AppError::internal("元数据序列化失败").with_details(error.to_string()))?;
    atomic::write_atomic(path, text.as_bytes())
}

pub fn annotate(notes: &mut [NoteSummary], meta: &WorkspaceMeta) {
    for note in notes.iter_mut() {
        note.pinned = meta
            .pinned
            .iter()
            .any(|path| path.eq_ignore_ascii_case(&note.relative_path));
        note.last_opened_at = meta
            .recent
            .iter()
            .find(|entry| {
                entry
                    .relative_path
                    .eq_ignore_ascii_case(&note.relative_path)
            })
            .map(|entry| entry.opened_at.clone());
    }
}

pub fn mark_opened(meta: &mut WorkspaceMeta, relative_path: &str) {
    let opened_at = format_system_time(std::time::SystemTime::now());
    meta.recent
        .retain(|entry| !entry.relative_path.eq_ignore_ascii_case(relative_path));
    meta.recent.insert(
        0,
        RecentNote {
            relative_path: relative_path.to_string(),
            opened_at,
        },
    );
    meta.recent.truncate(MAX_RECENT);
}

pub fn set_pinned(meta: &mut WorkspaceMeta, relative_path: &str, pinned: bool) {
    meta.pinned
        .retain(|path| !path.eq_ignore_ascii_case(relative_path));
    if pinned {
        meta.pinned.push(relative_path.to_string());
        let overflow = meta.pinned.len().saturating_sub(MAX_PINNED);
        if overflow > 0 {
            meta.pinned.drain(0..overflow);
        }
    }
}

pub fn remap(meta: &mut WorkspaceMeta, old_path: &str, new_path: &str) {
    for path in meta.pinned.iter_mut() {
        if path.eq_ignore_ascii_case(old_path) {
            *path = new_path.to_string();
        }
    }
    for entry in meta.recent.iter_mut() {
        if entry.relative_path.eq_ignore_ascii_case(old_path) {
            entry.relative_path = new_path.to_string();
        }
    }
}

pub fn remove(meta: &mut WorkspaceMeta, relative_path: &str) {
    meta.pinned
        .retain(|path| !path.eq_ignore_ascii_case(relative_path));
    meta.recent
        .retain(|entry| !entry.relative_path.eq_ignore_ascii_case(relative_path));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::dto::NoteSummary;

    fn summary(path: &str) -> NoteSummary {
        NoteSummary {
            relative_path: path.to_string(),
            title: path.to_string(),
            modified_at: None,
            size: 0,
            pinned: false,
            last_opened_at: None,
        }
    }

    #[test]
    fn annotates_pinned_and_recent_notes() {
        let mut meta = WorkspaceMeta::default();
        set_pinned(&mut meta, "Inbox/a.md", true);
        mark_opened(&mut meta, "Inbox/a.md");
        let mut notes = vec![summary("Inbox/a.md"), summary("Inbox/b.md")];
        annotate(&mut notes, &meta);

        assert!(notes[0].pinned);
        assert!(notes[0].last_opened_at.is_some());
        assert!(!notes[1].pinned);
        assert!(notes[1].last_opened_at.is_none());
    }

    #[test]
    fn remaps_and_removes_entries() {
        let mut meta = WorkspaceMeta::default();
        set_pinned(&mut meta, "Inbox/a.md", true);
        mark_opened(&mut meta, "Inbox/a.md");
        remap(&mut meta, "Inbox/a.md", "Archive/a.md");
        assert_eq!(meta.pinned, vec!["Archive/a.md".to_string()]);
        assert_eq!(meta.recent[0].relative_path, "Archive/a.md");

        remove(&mut meta, "archive/A.md");
        assert!(meta.pinned.is_empty());
        assert!(meta.recent.is_empty());
    }

    #[test]
    fn corrupt_meta_falls_back_to_default() {
        let dir = tempfile::tempdir().expect("临时目录");
        let path = dir.path().join("meta.json");
        std::fs::write(&path, "{not json").expect("写入损坏内容");
        let meta = load(&path);
        assert!(meta.pinned.is_empty());
        assert!(meta.recent.is_empty());
    }

    #[test]
    fn mark_opened_moves_entry_to_front() {
        let mut meta = WorkspaceMeta::default();
        mark_opened(&mut meta, "a.md");
        mark_opened(&mut meta, "b.md");
        mark_opened(&mut meta, "a.md");
        assert_eq!(meta.recent[0].relative_path, "a.md");
        assert_eq!(meta.recent.len(), 2);
    }
}
