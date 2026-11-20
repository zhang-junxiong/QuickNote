use std::path::Path;

use sha2::{Digest, Sha256};

use crate::domain::dto::{NoteDocument, NoteSummary};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::WorkspaceRoot;
use crate::services::workspace::{format_system_time, scan};

pub const MAX_NOTE_BYTES: u64 = 8 * 1024 * 1024;

/// 列出工作区内全部 Markdown 笔记，按修改时间倒序。
pub fn list(root: &WorkspaceRoot) -> Vec<NoteSummary> {
    let scan_result = scan(root);
    let mut notes: Vec<NoteSummary> = scan_result
        .entries
        .into_iter()
        .filter(|entry| !entry.is_dir && is_markdown(&entry.name))
        .map(|entry| NoteSummary {
            title: Path::new(&entry.name)
                .file_stem()
                .map(|stem| stem.to_string_lossy().to_string())
                .unwrap_or_else(|| entry.name.clone()),
            relative_path: entry.relative_path,
            modified_at: entry.modified_at,
            size: entry.size,
        })
        .collect();
    notes.sort_by(|left, right| {
        right
            .modified_at
            .cmp(&left.modified_at)
            .then_with(|| left.title.to_lowercase().cmp(&right.title.to_lowercase()))
    });
    notes
}

/// 读取 Markdown 笔记。M1 只读，不写入。
pub fn read(root: &WorkspaceRoot, relative_path: &str) -> Result<NoteDocument, AppError> {
    if !is_markdown(relative_path) {
        return Err(AppError::new(
            ErrorCode::NoteNotFound,
            format!("不是 Markdown 笔记：{relative_path}"),
        ));
    }
    let candidate = root.join_checked(relative_path)?;
    if !candidate.is_file() {
        return Err(AppError::new(
            ErrorCode::NoteNotFound,
            format!("笔记不存在：{relative_path}"),
        ));
    }
    let full = root.resolve_existing(relative_path)?;
    let metadata = std::fs::metadata(&full)?;
    if metadata.len() > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "笔记超过 8MB，M1 只读预览暂不支持",
        )
        .with_details(format!("{} 字节", metadata.len())));
    }
    let bytes = std::fs::read(&full)?;
    let revision = revision_of(&bytes);
    let content = String::from_utf8(bytes)
        .map_err(|_| AppError::new(ErrorCode::IoError, "笔记不是 UTF-8 编码，无法读取"))?;
    let modified_at = metadata.modified().ok().map(format_system_time);
    Ok(NoteDocument {
        relative_path: relative_path.to_string(),
        content,
        revision,
        modified_at,
    })
}

pub fn revision_of(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn is_markdown(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".md")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn lists_and_reads_markdown_note() {
        let dir = tempfile::tempdir().expect("临时目录");
        fs::create_dir_all(dir.path().join("Inbox")).expect("创建 Inbox");
        fs::write(dir.path().join("Inbox").join("hello.md"), "# 你好\n\n正文").expect("写入笔记");
        fs::write(dir.path().join("Inbox").join("image.png"), b"png").expect("写入图片");

        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        let notes = list(&root);
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].title, "hello");

        let document = read(&root, "Inbox/hello.md").expect("读取笔记");
        assert_eq!(document.content, "# 你好\n\n正文");
        assert_eq!(document.revision.len(), 64);
    }

    #[test]
    fn rejects_missing_and_traversal_notes() {
        let dir = tempfile::tempdir().expect("临时目录");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        assert_eq!(
            read(&root, "missing.md")
                .expect_err("缺失笔记必须失败")
                .code,
            ErrorCode::NoteNotFound
        );
        assert_eq!(
            read(&root, "../escape.md")
                .expect_err("路径穿越必须失败")
                .code,
            ErrorCode::PathOutsideWorkspace
        );
    }

    #[test]
    fn revision_changes_with_content() {
        assert_ne!(revision_of(b"a"), revision_of(b"b"));
        assert_eq!(revision_of(b"same"), revision_of(b"same"));
    }
}
