use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::time::SystemTime;

use crate::domain::dto::{
    AppConfig, WorkspaceEntry, WorkspaceInspection, WorkspaceScan, WorkspaceStatus,
};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{display_path, validate_relative, WorkspaceRoot};

pub(crate) const MAX_ENTRIES: usize = 20_000;
pub(crate) const MAX_DEPTH: usize = 32;
const MAX_WARNINGS: usize = 50;
const MAX_SAMPLE_ENTRIES: usize = 20;

const SKIPPED_DIRS: [&str; 12] = [
    "node_modules",
    "target",
    "dist",
    "trash",
    "logs",
    "cache",
    "caches",
    "temp",
    "tmp",
    "$RECYCLE.BIN",
    "System Volume Information",
    ".git",
];

struct ScanAccumulator {
    entries: Vec<WorkspaceEntry>,
    warnings: Vec<String>,
    truncated: bool,
}

pub fn status(config: &AppConfig) -> WorkspaceStatus {
    match &config.workspace_root {
        Some(root) => {
            let exists = Path::new(root).is_dir();
            WorkspaceStatus {
                configured: true,
                root: Some(root.clone()),
                exists,
                id: None,
                name: Path::new(root)
                    .file_name()
                    .map(|name| name.to_string_lossy().to_string()),
                state: Some(if exists { "active" } else { "missing" }.to_string()),
            }
        }
        None => WorkspaceStatus {
            configured: false,
            root: None,
            exists: false,
            id: None,
            name: None,
            state: None,
        },
    }
}

/// 选择工作区前的只读预览。不会写入配置或修改目录。
pub fn inspect(path: &Path) -> Result<WorkspaceInspection, AppError> {
    let root = WorkspaceRoot::new(path)?;
    let mut result = scan(&root);
    if fs::symlink_metadata(root.path().join(".obsidian")).is_ok_and(|m| m.is_dir()) {
        result.warnings.insert(0,"检测到 Obsidian 库。直接使用将在此登记 .quicknote 标识，并可能在整库备份时包含插件配置。要保留原库不变，请取消并选择「工具 → 导入 Obsidian 库」。".to_owned());
    }
    let dir_count = result.entries.iter().filter(|entry| entry.is_dir).count() as u32;
    let markdown_count = result
        .entries
        .iter()
        .filter(|entry| !entry.is_dir && is_markdown_name(&entry.name))
        .count() as u32;
    let other_count = result.entries.len() as u32 - dir_count - markdown_count;
    let is_empty = std::fs::read_dir(root.path())
        .map(|mut entries| entries.next().is_none())
        .unwrap_or(true);
    let sample_entries = result
        .entries
        .iter()
        .filter(|entry| entry.is_dir || is_markdown_name(&entry.name))
        .take(MAX_SAMPLE_ENTRIES)
        .cloned()
        .collect();

    Ok(WorkspaceInspection {
        path: display_path(root.path()),
        name: root
            .path()
            .file_name()
            .map(|name| name.to_string_lossy().to_string())
            .unwrap_or_else(|| display_path(root.path())),
        is_empty,
        dir_count,
        markdown_count,
        other_count,
        truncated: result.truncated,
        warnings: result.warnings,
        sample_entries,
    })
}

/// 只读扫描工作区。跳过隐藏目录、Git 元数据、构建目录与符号链接。
pub fn scan(root: &WorkspaceRoot) -> WorkspaceScan {
    let mut accumulator = ScanAccumulator {
        entries: Vec::new(),
        warnings: Vec::new(),
        truncated: false,
    };
    walk(root.path(), root.path(), 0, &mut accumulator);
    // Compute expensive Unicode case folds once per entry, preserving ties.
    accumulator
        .entries
        .sort_by_cached_key(|entry| (!entry.is_dir, entry.name.to_lowercase()));
    WorkspaceScan {
        root: display_path(root.path()),
        entries: accumulator.entries,
        truncated: accumulator.truncated,
        warnings: accumulator.warnings,
    }
}

/// 创建一个可在文件夹树中显示的目录。只创建最后一级，已有路径不覆盖。
pub fn create_folder(
    root: &WorkspaceRoot,
    parent: Option<&str>,
    name: &str,
) -> Result<String, AppError> {
    validate_folder_segment(name)?;
    let parent = parent.unwrap_or_default();
    let mut directory = root.path().to_path_buf();
    if !parent.is_empty() {
        for segment in parent.split('/') {
            validate_folder_segment(segment)?;
            directory.push(segment);
            let metadata = fs::symlink_metadata(&directory).map_err(|error| {
                AppError::new(ErrorCode::InvalidPath, "父文件夹不存在或无法访问")
                    .with_details(error.to_string())
            })?;
            if is_folder_link(&metadata) {
                return Err(AppError::new(
                    ErrorCode::PathOutsideWorkspace,
                    "请在工作区中的真实文件夹内新建目录",
                ));
            }
            if !metadata.is_dir() || is_hidden(Some(&metadata)) {
                return Err(AppError::new(
                    ErrorCode::InvalidPath,
                    "请选择工作区中可见的父文件夹",
                ));
            }
        }
        directory = root.resolve_existing(parent)?;
        if relative_string(root.path(), &directory)
            .split('/')
            .any(should_skip)
        {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                "不能在隐藏目录或内部目录下创建文件夹",
            ));
        }
    }

    let target = directory.join(name);
    fs::create_dir(&target).map_err(|error| match error.kind() {
        ErrorKind::AlreadyExists => AppError::invalid_argument("目标位置已存在同名文件或文件夹"),
        _ => AppError::new(ErrorCode::IoError, "新建文件夹失败").with_details(error.to_string()),
    })?;
    Ok(relative_string(root.path(), &target))
}

fn validate_folder_segment(name: &str) -> Result<(), AppError> {
    if name.trim().is_empty()
        || name.ends_with(['.', ' '])
        || name.chars().any(|character| {
            character.is_control()
                || matches!(
                    character,
                    '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                )
        })
    {
        return Err(AppError::new(ErrorCode::InvalidPath, "文件夹名称无效"));
    }
    if should_skip(name) {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "隐藏目录或内部目录名称不可用",
        ));
    }
    validate_relative(name)
}

#[cfg(windows)]
fn is_folder_link(metadata: &fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
fn is_folder_link(metadata: &fs::Metadata) -> bool {
    metadata.file_type().is_symlink()
}

fn walk(base: &Path, dir: &Path, depth: usize, accumulator: &mut ScanAccumulator) {
    if accumulator.entries.len() >= MAX_ENTRIES {
        accumulator.truncated = true;
        return;
    }
    if depth > MAX_DEPTH {
        push_warning(accumulator, "目录层级过深，已跳过部分条目".to_string());
        return;
    }
    let read_dir = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) => {
            let relative = relative_string(base, dir);
            push_warning(
                accumulator,
                format!("无法读取目录 {relative}：{}", error.kind()),
            );
            return;
        }
    };

    let mut items: Vec<_> = read_dir.filter_map(Result::ok).collect();
    items.sort_by_key(|entry| entry.file_name());

    for entry in items {
        if accumulator.entries.len() >= MAX_ENTRIES {
            accumulator.truncated = true;
            break;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let file_type = match entry.file_type() {
            Ok(file_type) => file_type,
            Err(error) => {
                push_warning(
                    accumulator,
                    format!("无法读取条目类型 {name}：{}", error.kind()),
                );
                continue;
            }
        };
        if file_type.is_symlink() {
            push_warning(accumulator, format!("跳过符号链接：{name}"));
            continue;
        }
        let path = entry.path();
        let metadata = entry.metadata().ok();
        if metadata.as_ref().is_some_and(is_folder_link) {
            push_warning(accumulator, format!("跳过链接目录：{name}"));
            continue;
        }
        if should_skip(&name) || is_hidden(metadata.as_ref()) {
            continue;
        }
        let modified_at = metadata
            .as_ref()
            .and_then(|metadata| metadata.modified().ok())
            .map(format_system_time);
        let size = metadata
            .as_ref()
            .map(|metadata| metadata.len())
            .unwrap_or(0);
        let relative_path = relative_string(base, &path);
        if file_type.is_dir() {
            accumulator.entries.push(WorkspaceEntry {
                relative_path,
                name,
                is_dir: true,
                modified_ns: None,
                modified_at,
                size: 0,
            });
            walk(base, &path, depth + 1, accumulator);
        } else if file_type.is_file() {
            accumulator.entries.push(WorkspaceEntry {
                relative_path,
                name,
                is_dir: false,
                modified_ns: metadata
                    .as_ref()
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos() as u64),
                modified_at,
                size,
            });
        }
    }
}

pub(crate) fn should_skip(name: &str) -> bool {
    name.starts_with('.')
        || SKIPPED_DIRS
            .iter()
            .any(|skipped| name.eq_ignore_ascii_case(skipped))
}

fn is_markdown_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".md") || lower.ends_with(".markdown")
}

#[cfg(windows)]
pub(crate) fn is_hidden(metadata: Option<&std::fs::Metadata>) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    metadata
        .map(|metadata| metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0)
        .unwrap_or(false)
}

#[cfg(not(windows))]
pub(crate) fn is_hidden(_metadata: Option<&std::fs::Metadata>) -> bool {
    false
}

fn push_warning(accumulator: &mut ScanAccumulator, warning: String) {
    if accumulator.warnings.len() < MAX_WARNINGS {
        accumulator.warnings.push(warning);
    }
}

fn relative_string(base: &Path, path: &Path) -> String {
    path.strip_prefix(base)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

pub(crate) fn format_system_time(time: SystemTime) -> String {
    let date_time: chrono::DateTime<chrono::Local> = time.into();
    date_time.to_rfc3339_opts(chrono::SecondsFormat::Secs, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn creates_visible_folders_at_root_and_inside_existing_folders() {
        let dir = tempfile::tempdir().expect("临时目录");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");

        assert_eq!(
            create_folder(&root, None, "项目").expect("创建根目录下的文件夹"),
            "项目"
        );
        assert_eq!(
            create_folder(&root, Some("项目"), "资料").expect("创建子文件夹"),
            "项目/资料"
        );
        assert!(dir.path().join("项目").join("资料").is_dir());
        assert!(scan(&root)
            .entries
            .iter()
            .any(|entry| entry.is_dir && entry.relative_path == "项目/资料"));

        assert!(create_folder(&root, Some("项目"), "资料").is_err());
        let existing_file = dir.path().join("同名文件");
        fs::write(&existing_file, b"keep").expect("创建同名文件");
        assert!(create_folder(&root, Some(""), "同名文件").is_err());
        assert_eq!(fs::read(&existing_file).expect("文件原样保留"), b"keep");
    }

    #[test]
    fn rejects_invalid_names_and_non_browsable_parents() {
        let dir = tempfile::tempdir().expect("临时目录");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        fs::create_dir(dir.path().join("notes")).expect("创建父目录");
        fs::create_dir(dir.path().join(".quicknote")).expect("创建内部目录");
        fs::write(dir.path().join("a.md"), "").expect("创建笔记");

        for name in [
            "",
            "  ",
            ".",
            "..",
            "a/b",
            "a\\b",
            "bad:name",
            "a\0b",
            "trailing.",
            "trailing ",
            ".quicknote",
            "CaChe",
            "CON",
            "COM¹.txt",
        ] {
            assert!(create_folder(&root, None, name).is_err(), "{name:?}");
        }

        for parent in [
            "../notes",
            "notes/..",
            "notes/.",
            "notes/",
            "/notes",
            "C:/notes",
            ".quicknote",
            "missing",
            "a.md",
        ] {
            assert!(
                create_folder(&root, Some(parent), "新建").is_err(),
                "{parent:?}"
            );
        }
        assert!(!dir.path().join(".quicknote").join("新建").exists());
        assert!(!dir.path().join("missing").exists());
    }

    #[cfg(any(windows, unix))]
    #[test]
    fn rejects_folder_creation_through_directory_links() {
        let dir = tempfile::tempdir().expect("临时目录");
        let outside = tempfile::tempdir().expect("工作区外目录");
        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        fs::create_dir(outside.path().join("parent")).expect("创建库外子目录");
        let link = dir.path().join("link");
        #[cfg(windows)]
        let result = std::os::windows::fs::symlink_dir(outside.path(), &link);
        #[cfg(unix)]
        let result = std::os::unix::fs::symlink(outside.path(), &link);
        if result.is_err() {
            return;
        }

        assert_eq!(
            create_folder(&root, Some("link/parent"), "新建")
                .expect_err("链接祖先必须被拒绝")
                .code,
            ErrorCode::PathOutsideWorkspace
        );
        assert!(!outside.path().join("parent").join("新建").exists());
    }

    #[test]
    fn scans_notes_and_skips_metadata() {
        let dir = tempfile::tempdir().expect("临时目录");
        fs::create_dir_all(dir.path().join("Inbox")).expect("创建 Inbox");
        fs::create_dir_all(dir.path().join(".git")).expect("创建 .git");
        fs::create_dir_all(dir.path().join("assets").join("images")).expect("创建附件目录");
        fs::write(dir.path().join("Inbox").join("a.md"), "# A").expect("写入笔记");
        fs::write(dir.path().join(".git").join("config"), "secret").expect("写入 Git 配置");
        fs::write(
            dir.path().join("assets").join("images").join("x.png"),
            b"png",
        )
        .expect("写入图片");

        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        let result = scan(&root);
        let paths: Vec<&str> = result
            .entries
            .iter()
            .map(|entry| entry.relative_path.as_str())
            .collect();

        assert!(paths.contains(&"Inbox/a.md"));
        assert!(paths.contains(&"assets/images/x.png"));
        assert!(!paths.iter().any(|path| path.starts_with(".git")));
        assert!(!result.truncated);
    }

    #[test]
    fn scan_includes_markdown_extension_files() {
        // F06：工作区扫描必须把 `.markdown` 当作笔记文件。
        let dir = tempfile::tempdir().expect("临时目录");
        fs::create_dir_all(dir.path().join("Inbox")).expect("创建 Inbox");
        fs::write(dir.path().join("Inbox").join("a.markdown"), "# A").expect("写入笔记");
        fs::write(dir.path().join("Inbox").join("b.txt"), "txt").expect("写入文本");

        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        let result = scan(&root);
        let paths: Vec<&str> = result
            .entries
            .iter()
            .map(|entry| entry.relative_path.as_str())
            .collect();

        assert!(paths.contains(&"Inbox/a.markdown"));
    }

    #[test]
    fn status_reports_missing_root() {
        let config = AppConfig {
            workspace_root: Some("Z:\\quicknote-not-exists".to_string()),
            ..AppConfig::default()
        };
        let status = status(&config);
        assert!(status.configured);
        assert!(!status.exists);
    }

    #[test]
    fn inspects_empty_and_non_empty_workspaces() {
        let empty = tempfile::tempdir().expect("空目录");
        let inspection = inspect(empty.path()).expect("检查空目录");
        assert!(inspection.is_empty);
        assert_eq!(inspection.markdown_count, 0);

        let occupied = tempfile::tempdir().expect("非空目录");
        fs::create_dir_all(occupied.path().join("Inbox")).expect("创建 Inbox");
        fs::write(occupied.path().join("Inbox").join("a.md"), "# A").expect("写入笔记");
        fs::write(occupied.path().join("Inbox").join("b.md"), "# B").expect("写入笔记");
        fs::write(occupied.path().join("avatar.png"), b"png").expect("写入图片");
        let inspection = inspect(occupied.path()).expect("检查非空目录");
        assert!(!inspection.is_empty);
        assert_eq!(inspection.dir_count, 1);
        assert_eq!(inspection.markdown_count, 2);
        assert_eq!(inspection.other_count, 1);
        assert!(inspection
            .sample_entries
            .iter()
            .any(|entry| entry.relative_path == "Inbox/a.md"));
    }

    #[test]
    fn skips_logs_cache_and_hidden_entries() {
        let dir = tempfile::tempdir().expect("临时目录");
        fs::create_dir_all(dir.path().join("logs")).expect("创建日志目录");
        fs::create_dir_all(dir.path().join("cache")).expect("创建缓存目录");
        fs::create_dir_all(dir.path().join(".secret")).expect("创建隐藏目录");
        fs::write(dir.path().join("logs").join("app.log"), "log").expect("写入日志");
        fs::write(dir.path().join("cache").join("index.json"), "{}").expect("写入缓存");
        fs::write(dir.path().join("visible.md"), "# 可见").expect("写入笔记");

        let root = WorkspaceRoot::new(dir.path()).expect("工作区");
        let result = scan(&root);
        let paths: Vec<&str> = result
            .entries
            .iter()
            .map(|entry| entry.relative_path.as_str())
            .collect();
        assert_eq!(paths, vec!["visible.md"]);
    }

    #[test]
    fn supports_chinese_workspace_path() {
        let parent = tempfile::tempdir().expect("父目录");
        let workspace = parent.path().join("中文笔记库");
        fs::create_dir_all(workspace.join("工作")).expect("创建中文目录");
        fs::write(workspace.join("工作").join("周报.md"), "# 周报").expect("写入中文笔记");

        let inspection = inspect(&workspace).expect("检查中文工作区");
        assert_eq!(inspection.name, "中文笔记库");
        assert_eq!(inspection.markdown_count, 1);
        assert!(inspection
            .sample_entries
            .iter()
            .any(|entry| entry.relative_path == "工作/周报.md"));
    }
}
