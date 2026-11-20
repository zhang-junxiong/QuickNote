use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::domain::dto::{NoteDocument, NoteStat, NoteSummary, MAX_NOTE_BYTES};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::{validate_relative, WorkspaceRoot};
use crate::services::workspace::{format_system_time, scan};

const DEFAULT_FOLDER: &str = "Inbox";
const MAX_TITLE_CHARS: usize = 80;

/// 列出工作区内全部 Markdown 笔记，按修改时间倒序。
/// 置顶与最近编辑由 meta 服务在命令层合并。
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
            pinned: false,
            last_opened_at: None,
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

/// 读取 Markdown 笔记。
pub fn read(root: &WorkspaceRoot, relative_path: &str) -> Result<NoteDocument, AppError> {
    ensure_markdown(relative_path)?;
    let full = resolve_note(root, relative_path)?;
    let metadata = std::fs::metadata(&full)?;
    if metadata.len() > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "笔记超过 8MB，暂不支持在 QuickNote 中打开",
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

/// 新建 Markdown 笔记。默认写入 `Inbox`，文件名冲突时使用 `-2` 等后缀，绝不覆盖。
pub fn create(
    root: &WorkspaceRoot,
    parent_relative_path: Option<&str>,
    title: &str,
    content: &str,
) -> Result<NoteDocument, AppError> {
    let clean_title = sanitize_title(title)?;
    let parent = normalize_parent(parent_relative_path);
    let parent_dir = ensure_parent_dir(root, &parent, parent_relative_path.is_none())?;
    let (relative_path, target) = unique_target(root, &parent, &clean_title)?;
    let parent_canonical = parent_dir.canonicalize().map_err(|error| {
        AppError::new(ErrorCode::InvalidPath, "目标文件夹无法解析").with_details(error.to_string())
    })?;
    if !target.starts_with(&parent_canonical) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "目标路径逃逸出笔记根目录",
        ));
    }
    let initial = if content.is_empty() {
        format!("# {clean_title}\n\n")
    } else {
        content.to_string()
    };
    if initial.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "笔记内容超过 8MB，无法创建",
        ));
    }
    atomic::write_atomic(&target, initial.as_bytes())?;
    read(root, &relative_path)
}

/// 保存笔记。
/// `expected_revision` 必须等于磁盘当前 SHA-256；不一致时拒绝写入，防止旧内容覆盖外部修改。
pub fn write(
    root: &WorkspaceRoot,
    relative_path: &str,
    content: &str,
    expected_revision: &str,
) -> Result<NoteDocument, AppError> {
    ensure_markdown(relative_path)?;
    validate_revision(expected_revision)?;
    if content.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "笔记内容超过 8MB，无法保存",
        ));
    }
    let full = resolve_note(root, relative_path)?;
    let current_bytes = std::fs::read(&full)?;
    let current_revision = revision_of(&current_bytes);
    if !current_revision.eq_ignore_ascii_case(expected_revision) {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "笔记已被其他程序修改，本次保存已取消",
        )
        .with_details(format!(
            "expected={} current={}",
            expected_revision.to_lowercase(),
            current_revision
        )));
    }
    atomic::write_atomic(&full, content.as_bytes())?;
    log::info!("笔记已保存");
    read(root, relative_path)
}

/// 重命名笔记（同一文件夹内）。不会覆盖已存在的文件。
pub fn rename(
    root: &WorkspaceRoot,
    relative_path: &str,
    new_name: &str,
) -> Result<NoteDocument, AppError> {
    ensure_markdown(relative_path)?;
    let clean_name = sanitize_title(new_name)?;
    let parent = parent_of(relative_path);
    let target_relative = relative_join(&parent, &format!("{clean_name}.md"));
    if target_relative.eq_ignore_ascii_case(relative_path) {
        return read(root, relative_path);
    }
    let source = resolve_note(root, relative_path)?;
    let target = root.join_checked(&target_relative)?;
    if target.exists() {
        return Err(AppError::new(
            ErrorCode::NoteAlreadyExists,
            format!("文件名已存在：{target_relative}"),
        ));
    }
    std::fs::rename(&source, &target)?;
    log::info!("笔记已重命名");
    read(root, &target_relative)
}

/// 移动笔记到另一个已存在的文件夹。不会覆盖已存在的文件。
pub fn move_note(
    root: &WorkspaceRoot,
    relative_path: &str,
    new_parent_relative_path: &str,
) -> Result<NoteDocument, AppError> {
    ensure_markdown(relative_path)?;
    let parent = normalize_parent(Some(new_parent_relative_path));
    let parent_dir = ensure_parent_dir(root, &parent, false)?;
    let file_name = relative_path
        .rsplit_once('/')
        .map(|(_, name)| name)
        .unwrap_or(relative_path);
    let target_relative = relative_join(&parent, file_name);
    if target_relative.eq_ignore_ascii_case(relative_path) {
        return read(root, relative_path);
    }
    let source = resolve_note(root, relative_path)?;
    let target = root.join_checked(&target_relative)?;
    if target.exists() {
        return Err(AppError::new(
            ErrorCode::NoteAlreadyExists,
            format!("目标位置已存在同名笔记：{target_relative}"),
        ));
    }
    let parent_canonical = parent_dir.canonicalize().map_err(|error| {
        AppError::new(ErrorCode::InvalidPath, "目标文件夹无法解析").with_details(error.to_string())
    })?;
    if !target.starts_with(&parent_canonical) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "目标路径逃逸出笔记根目录",
        ));
    }
    std::fs::rename(&source, &target)?;
    log::info!("笔记已移动");
    read(root, &target_relative)
}

/// 读取笔记当前 revision。前端用它轮询外部修改。
pub fn stat(root: &WorkspaceRoot, relative_path: &str) -> Result<NoteStat, AppError> {
    ensure_markdown(relative_path)?;
    let full = resolve_note(root, relative_path)?;
    let metadata = std::fs::metadata(&full)?;
    if metadata.len() > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "笔记超过 8MB，无法检查版本",
        ));
    }
    let bytes = std::fs::read(&full)?;
    Ok(NoteStat {
        relative_path: relative_path.to_string(),
        revision: revision_of(&bytes),
        size: metadata.len(),
        modified_at: metadata.modified().ok().map(format_system_time),
    })
}

pub fn revision_of(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

pub(crate) fn is_markdown(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".md")
}

fn ensure_markdown(relative_path: &str) -> Result<(), AppError> {
    if !is_markdown(relative_path) {
        return Err(AppError::new(
            ErrorCode::NoteNotFound,
            format!("不是 Markdown 笔记：{relative_path}"),
        ));
    }
    Ok(())
}

/// 解析一个必须存在的笔记文件。缺失时返回 NOTE_NOT_FOUND，而不是笼统的路径错误。
pub(crate) fn resolve_note(root: &WorkspaceRoot, relative_path: &str) -> Result<PathBuf, AppError> {
    let candidate = root.join_checked(relative_path)?;
    if !candidate.is_file() {
        return Err(AppError::new(
            ErrorCode::NoteNotFound,
            format!("笔记不存在：{relative_path}"),
        ));
    }
    root.resolve_existing(relative_path)
}

fn validate_revision(revision: &str) -> Result<(), AppError> {
    let valid = revision.len() == 64 && revision.bytes().all(|byte| byte.is_ascii_hexdigit());
    if !valid {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "revision 必须是 SHA-256 十六进制字符串",
        ));
    }
    Ok(())
}

fn sanitize_title(title: &str) -> Result<String, AppError> {
    let trimmed = title.trim();
    if trimmed.is_empty() {
        return Err(AppError::new(ErrorCode::InvalidArgument, "标题不能为空"));
    }
    if trimmed.contains('/') || trimmed.contains('\\') {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "标题不能包含路径分隔符",
        ));
    }
    if trimmed
        .chars()
        .any(|character| character.is_control() || r#"<>:"|?*"#.contains(character))
    {
        return Err(AppError::new(
            ErrorCode::InvalidArgument,
            "标题包含 Windows 文件名不允许的字符",
        ));
    }
    let without_extension = trimmed
        .strip_suffix(".md")
        .or_else(|| trimmed.strip_suffix(".MD"))
        .unwrap_or(trimmed);
    let clean = without_extension.trim().trim_end_matches(['.', ' ']);
    if clean.is_empty() || clean == "." || clean == ".." {
        return Err(AppError::new(ErrorCode::InvalidArgument, "标题无效"));
    }
    let limited: String = clean.chars().take(MAX_TITLE_CHARS).collect();
    // 借道路径校验，拒绝 CON、NUL 等 Windows 保留名。
    validate_relative(&format!("{limited}.md"))?;
    Ok(limited)
}

fn normalize_parent(parent: Option<&str>) -> String {
    match parent {
        None => DEFAULT_FOLDER.to_string(),
        Some(value) => value
            .trim()
            .trim_matches('/')
            .trim_matches('\\')
            .to_string(),
    }
}

fn ensure_parent_dir(
    root: &WorkspaceRoot,
    parent: &str,
    create_default: bool,
) -> Result<PathBuf, AppError> {
    if parent.is_empty() {
        return Ok(root.path().to_path_buf());
    }
    validate_relative(parent)?;
    let path = root.join_checked(parent)?;
    if path.exists() {
        if !path.is_dir() {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                format!("目标不是文件夹：{parent}"),
            ));
        }
        return Ok(path);
    }
    if create_default {
        std::fs::create_dir_all(&path)?;
        return Ok(path);
    }
    Err(AppError::new(
        ErrorCode::InvalidPath,
        format!("文件夹不存在：{parent}"),
    ))
}

fn unique_target(
    root: &WorkspaceRoot,
    parent: &str,
    title: &str,
) -> Result<(String, PathBuf), AppError> {
    for index in 0..1000 {
        let file_name = if index == 0 {
            format!("{title}.md")
        } else {
            format!("{title}-{}.md", index + 1)
        };
        let relative_path = relative_join(parent, &file_name);
        let target = root.join_checked(&relative_path)?;
        if !target.exists() {
            return Ok((relative_path, target));
        }
    }
    Err(AppError::new(
        ErrorCode::NoteAlreadyExists,
        "同名笔记过多，请更换标题",
    ))
}

fn parent_of(relative_path: &str) -> String {
    relative_path
        .rsplit_once('/')
        .map(|(parent, _)| parent.to_string())
        .unwrap_or_default()
}

fn relative_join(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.to_string()
    } else {
        format!("{parent}/{name}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn setup() -> (tempfile::TempDir, WorkspaceRoot) {
        let dir = tempfile::tempdir().expect("临时目录");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        (dir, root)
    }

    #[test]
    fn lists_and_reads_markdown_note() {
        let (dir, root) = setup();
        fs::create_dir_all(dir.path().join("Inbox")).expect("创建 Inbox");
        fs::write(dir.path().join("Inbox").join("hello.md"), "# 你好\n\n正文").expect("写入笔记");
        fs::write(dir.path().join("Inbox").join("image.png"), b"png").expect("写入图片");

        let notes = list(&root);
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].title, "hello");

        let document = read(&root, "Inbox/hello.md").expect("读取笔记");
        assert_eq!(document.content, "# 你好\n\n正文");
        assert_eq!(document.revision.len(), 64);
    }

    #[test]
    fn creates_notes_in_inbox_and_resolves_name_conflicts() {
        let (_dir, root) = setup();
        let first = create(&root, None, "会议记录", "").expect("创建第一篇");
        assert_eq!(first.relative_path, "Inbox/会议记录.md");
        assert_eq!(first.content, "# 会议记录\n\n");

        let second = create(&root, None, "会议记录", "正文").expect("创建第二篇");
        assert_eq!(second.relative_path, "Inbox/会议记录-2.md");
        assert_eq!(second.content, "正文");

        let third = create(&root, Some(""), "根目录笔记", "").expect("创建根目录笔记");
        assert_eq!(third.relative_path, "根目录笔记.md");
    }

    #[test]
    fn rejects_invalid_titles_and_missing_parents() {
        let (_dir, root) = setup();
        for title in ["", "   ", "a/b", "a\\b", "CON", "bad:name", ".."] {
            assert!(
                create(&root, None, title, "").is_err(),
                "标题 {title:?} 必须被拒绝"
            );
        }
        assert_eq!(
            create(&root, Some("missing"), "标题", "")
                .expect_err("父目录不存在必须失败")
                .code,
            ErrorCode::InvalidPath
        );
    }

    #[test]
    fn write_rejects_stale_revision_and_keeps_external_change() {
        let (dir, root) = setup();
        let created = create(&root, None, "并发", "第一版").expect("创建笔记");
        let saved =
            write(&root, &created.relative_path, "第二版", &created.revision).expect("正常保存");
        assert_eq!(saved.content, "第二版");

        fs::write(dir.path().join(&created.relative_path), "外部程序写入").expect("外部修改");

        let error = write(&root, &created.relative_path, "第三版", &saved.revision)
            .expect_err("旧 revision 必须被拒绝");
        assert_eq!(error.code, ErrorCode::ExternalModificationConflict);
        assert_eq!(
            fs::read_to_string(dir.path().join(&created.relative_path)).expect("读取"),
            "外部程序写入"
        );
    }

    #[test]
    fn renaming_and_moving_never_overwrite() {
        let (dir, root) = setup();
        fs::create_dir_all(dir.path().join("Archive")).expect("创建归档目录");
        let first = create(&root, None, "甲", "").expect("创建甲");
        let second = create(&root, None, "乙", "").expect("创建乙");

        assert_eq!(
            rename(&root, &first.relative_path, "乙")
                .expect_err("重命名冲突必须失败")
                .code,
            ErrorCode::NoteAlreadyExists
        );

        let renamed = rename(&root, &first.relative_path, "丙.md").expect("重命名");
        assert_eq!(renamed.relative_path, "Inbox/丙.md");

        let moved = move_note(&root, &renamed.relative_path, "Archive").expect("移动");
        assert_eq!(moved.relative_path, "Archive/丙.md");
        assert!(dir.path().join("Archive/丙.md").is_file());
        assert!(!dir.path().join("Inbox/丙.md").exists());

        fs::write(dir.path().join("Archive/乙.md"), "占位").expect("创建冲突文件");
        assert_eq!(
            move_note(&root, &second.relative_path, "Archive")
                .expect_err("移动冲突必须失败")
                .code,
            ErrorCode::NoteAlreadyExists
        );
        assert!(dir.path().join("Inbox/乙.md").is_file());
    }

    #[test]
    fn reads_and_writes_one_megabyte_document() {
        let (_dir, root) = setup();
        let created = create(&root, None, "大文档", "").expect("创建");
        let mut content = String::with_capacity(1024 * 1024);
        while content.len() < 1024 * 1024 {
            content.push_str("中文段落与 ASCII text。\n");
        }
        let saved =
            write(&root, &created.relative_path, &content, &created.revision).expect("写入 1MB");
        assert_eq!(saved.content.len(), content.len());
        let reloaded = read(&root, &created.relative_path).expect("重新读取");
        assert_eq!(reloaded.content, content);
    }

    #[test]
    fn supports_chinese_and_long_paths() {
        let (dir, root) = setup();
        let long_segment = "很长的中文目录名称用于验证超级长路径支持".repeat(3);
        let mut parent = String::new();
        for index in 0..5 {
            parent = if parent.is_empty() {
                format!("{long_segment}-{index}")
            } else {
                format!("{parent}/{long_segment}-{index}")
            };
        }
        fs::create_dir_all(dir.path().join(&parent)).expect("创建长路径目录");
        assert!(dir.path().join(&parent).as_os_str().len() > 260);

        let created = create(&root, Some(&parent), "长路径笔记", "内容").expect("创建长路径笔记");
        assert!(created.relative_path.starts_with(&parent));
        let notes = list(&root);
        assert!(notes
            .iter()
            .any(|note| note.relative_path == created.relative_path));
        let read_back = read(&root, &created.relative_path).expect("读取长路径笔记");
        assert_eq!(read_back.content, "内容");
    }

    #[test]
    fn stat_tracks_external_revision_changes() {
        let (dir, root) = setup();
        let created = create(&root, None, "状态", "a").expect("创建");
        let before = stat(&root, &created.relative_path).expect("读取状态");
        assert_eq!(before.revision, created.revision);
        fs::write(dir.path().join(&created.relative_path), "b").expect("外部修改");
        let after = stat(&root, &created.relative_path).expect("再次读取状态");
        assert_ne!(before.revision, after.revision);
    }

    #[test]
    fn rejects_missing_and_traversal_notes() {
        let (_dir, root) = setup();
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
        assert_eq!(
            write(&root, "../escape.md", "x", &"a".repeat(64))
                .expect_err("写入路径穿越必须失败")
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
