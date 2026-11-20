use std::path::Path;
use std::time::SystemTime;

use crate::domain::dto::{
    AppConfig, WorkspaceEntry, WorkspaceInspection, WorkspaceScan, WorkspaceStatus,
};
use crate::domain::error::AppError;
use crate::filesystem::paths::{display_path, WorkspaceRoot};

const MAX_ENTRIES: usize = 20_000;
const MAX_DEPTH: usize = 32;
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
        Some(root) => WorkspaceStatus {
            configured: true,
            root: Some(root.clone()),
            exists: Path::new(root).is_dir(),
        },
        None => WorkspaceStatus {
            configured: false,
            root: None,
            exists: false,
        },
    }
}

/// 选择工作区前的只读预览。不会写入配置或修改目录。
pub fn inspect(path: &Path) -> Result<WorkspaceInspection, AppError> {
    let root = WorkspaceRoot::new(path)?;
    let result = scan(&root);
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
    accumulator.entries.sort_by(|left, right| {
        right
            .is_dir
            .cmp(&left.is_dir)
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    WorkspaceScan {
        root: display_path(root.path()),
        entries: accumulator.entries,
        truncated: accumulator.truncated,
        warnings: accumulator.warnings,
    }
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
                modified_at,
                size: 0,
            });
            walk(base, &path, depth + 1, accumulator);
        } else if file_type.is_file() {
            accumulator.entries.push(WorkspaceEntry {
                relative_path,
                name,
                is_dir: false,
                modified_at,
                size,
            });
        }
    }
}

fn should_skip(name: &str) -> bool {
    name.starts_with('.')
        || SKIPPED_DIRS
            .iter()
            .any(|skipped| name.eq_ignore_ascii_case(skipped))
}

fn is_markdown_name(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".md")
}

#[cfg(windows)]
fn is_hidden(metadata: Option<&std::fs::Metadata>) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
    metadata
        .map(|metadata| metadata.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0)
        .unwrap_or(false)
}

#[cfg(not(windows))]
fn is_hidden(_metadata: Option<&std::fs::Metadata>) -> bool {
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
    use std::fs;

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
