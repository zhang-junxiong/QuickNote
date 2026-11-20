use std::path::Path;
use std::time::SystemTime;

use crate::domain::dto::{AppConfig, WorkspaceEntry, WorkspaceScan, WorkspaceStatus};
use crate::filesystem::paths::{display_path, WorkspaceRoot};

const MAX_ENTRIES: usize = 20_000;
const MAX_DEPTH: usize = 32;
const MAX_WARNINGS: usize = 50;

const SKIPPED_DIRS: [&str; 4] = ["node_modules", "target", "dist", "trash"];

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
        if should_skip(&name) {
            continue;
        }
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
    name.starts_with('.') || SKIPPED_DIRS.contains(&name)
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
}
