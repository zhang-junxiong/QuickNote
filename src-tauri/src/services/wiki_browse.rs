use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::time::Duration;

use serde::Serialize;

use super::notes::{is_markdown, revision_of};
use super::wiki_model::*;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::WorkspaceRoot;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiSummary {
    #[serde(flatten)]
    pub config: WikiConfig,
    pub published: bool,
    pub status: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiSource {
    #[serde(flatten)]
    reference: SourceRef,
    available: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPageSummary {
    relative_path: String,
    title: String,
    managed: bool,
    status: &'static str,
    sources: Vec<WikiSource>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiPage {
    #[serde(flatten)]
    summary: WikiPageSummary,
    content: String,
    revision: String,
}

pub fn git_conflicted(root: &WorkspaceRoot) -> bool {
    git_conflict_state(root).unwrap_or(true)
}

fn git_conflict_state(root: &WorkspaceRoot) -> Result<bool, AppError> {
    let git = root.path().join(".git");
    let metadata = match fs::symlink_metadata(&git) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    let timeout = Duration::from_secs(3);
    let git_dir = if metadata.is_dir() {
        git
    } else {
        let output = crate::git::runner::run_git(
            root.path(),
            &["--git-dir=.git", "rev-parse", "--absolute-git-dir"],
            timeout,
        )?;
        if !output.success || output.truncated || output.stdout.trim().is_empty() {
            return Err(git_index_error());
        }
        std::path::PathBuf::from(output.stdout.trim_end_matches(['\r', '\n']))
    };
    for marker in ["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD"] {
        match fs::symlink_metadata(git_dir.join(marker)) {
            Ok(_) => return Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    let output =
        crate::git::runner::run_git(root.path(), &["--git-dir=.git", "ls-files", "-u"], timeout)?;
    if !output.success || output.truncated {
        return Err(git_index_error());
    }
    Ok(!output.stdout.is_empty())
}

fn git_index_error() -> AppError {
    AppError::new(
        ErrorCode::GitMergeConflict,
        "无法核对工作区的 Git 索引，请先检查 Git 状态，再修改 Wiki",
    )
}

pub fn require_git_ready(root: &WorkspaceRoot) -> Result<(), AppError> {
    if git_conflict_state(root)? {
        return Err(AppError::new(
            ErrorCode::GitMergeConflict,
            "先解决工作区的 Git 冲突，再修改 Wiki",
        ));
    }
    Ok(())
}

fn document_path(relative: &str) -> Result<(), AppError> {
    check_relative(relative)?;
    if !is_markdown(relative)
        || relative.split('/').any(|part| part.starts_with('.'))
        || relative
            .split('/')
            .next()
            .is_some_and(|part| part.eq_ignore_ascii_case("metadata"))
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "只允许打开 Wiki 发布区的 Markdown",
        ));
    }
    Ok(())
}

fn source_available(root: &WorkspaceRoot, source: &SourceRef) -> bool {
    let path = &source.relative_path;
    if !is_markdown(path) || check_relative(path).is_err() {
        return false;
    }
    let segments = path.split('/').collect::<Vec<_>>();
    let hidden = segments.iter().filter(|part| part.starts_with('.')).count();
    let resolved = match source.kind.as_str() {
        "note" => source_note_path(root, path),
        "child_summary"
            if hidden == 1
                && segments.len() >= 2
                && segments[segments.len() - 2].eq_ignore_ascii_case(WIKI_DIR)
                && segments[segments.len() - 1].eq_ignore_ascii_case("OVERVIEW.md")
                && source
                    .child_wiki_id
                    .as_deref()
                    .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok()) =>
        {
            checked_path(root, path, false)
        }
        _ => return false,
    };
    resolved
        .and_then(|resolved| open_limited(&resolved))
        .is_ok()
}

fn status(
    root: &WorkspaceRoot,
    manifest: &WikiManifest,
    sources: &[SourceRef],
    scan: Option<&WikiScan>,
) -> &'static str {
    if sources.iter().any(|source| !source_available(root, source)) {
        return "source_missing";
    }
    let Some(scan) = scan else { return "unknown" };
    if manifest.scope_revision != scan.scope_revision
        || manifest.source_set_revision != scan.source_set_revision
        || sources
            .iter()
            .any(|source| !scan.sources.iter().any(|entry| entry.reference == *source))
    {
        return "stale";
    }
    "fresh"
}

pub fn summary(
    root: &WorkspaceRoot,
    config: WikiConfig,
    manifest: Result<Option<WikiManifest>, AppError>,
    scan: Option<&WikiScan>,
    conflict: bool,
) -> WikiSummary {
    let (published, status) = match manifest {
        Ok(Some(ref manifest)) if conflict || manifest.wiki_id != config.wiki_id => {
            (true, "conflict")
        }
        Ok(Some(ref manifest)) => {
            let mut result = status(root, manifest, &[], scan);
            for doc in &manifest.documents {
                let doc_status = status(root, manifest, &doc.sources, scan);
                if doc_status == "source_missing" {
                    result = doc_status;
                    break;
                }
                if doc_status == "stale" {
                    result = doc_status;
                }
            }
            (true, result)
        }
        Ok(None) if conflict => (false, "conflict"),
        Ok(None) => (false, "unpublished"),
        Err(_) => (false, "conflict"),
    };
    WikiSummary {
        config,
        published,
        status,
    }
}

fn page_title(content: &str, relative: &str) -> String {
    content
        .trim_start_matches('\u{feff}')
        .lines()
        .take(50)
        .find_map(|line| {
            line.strip_prefix("# ")
                .map(str::trim)
                .filter(|title| !title.is_empty())
        })
        .map(str::to_owned)
        .unwrap_or_else(|| {
            Path::new(relative)
                .file_stem()
                .and_then(|name| name.to_str())
                .unwrap_or(relative)
                .to_owned()
        })
}

pub fn read_page(
    root: &WorkspaceRoot,
    config: &WikiConfig,
    relative: &str,
    manifest: Option<&WikiManifest>,
    scan: Option<&WikiScan>,
    conflict: bool,
) -> Result<WikiPage, AppError> {
    document_path(relative)?;
    let target = checked_path(
        root,
        &wiki_relative(&config.source_root_relative, relative),
        false,
    )?;
    let bytes = read_limited(&target)?;
    let revision = revision_of(&bytes);
    let content = String::from_utf8(bytes)
        .map_err(|_| AppError::invalid_argument("Wiki Markdown 不是 UTF-8"))?;
    let managed = manifest.and_then(|m| m.documents.iter().find(|d| d.relative_path == relative));
    let sources = managed
        .map(|doc| {
            doc.sources
                .iter()
                .map(|source| WikiSource {
                    reference: source.clone(),
                    available: source_available(root, source),
                })
                .collect()
        })
        .unwrap_or_default();
    let page_status = if conflict {
        "conflict"
    } else if let Some((manifest, doc)) = manifest.zip(managed) {
        status(root, manifest, &doc.sources, scan)
    } else {
        "unknown"
    };
    Ok(WikiPage {
        summary: WikiPageSummary {
            relative_path: relative.to_owned(),
            title: page_title(&content, relative),
            managed: managed.is_some(),
            status: page_status,
            sources,
        },
        content,
        revision,
    })
}

fn browse_paths(root: &WorkspaceRoot, source: &str) -> Result<BTreeSet<String>, AppError> {
    let first = checked_path(root, &wiki_relative(source, ""), true)?;
    if !first.exists() {
        return Ok(BTreeSet::new());
    }
    let mut paths = BTreeSet::new();
    let mut stack = vec![(first, String::new(), 0)];
    let mut visited = 0;
    while let Some((parent, relative, depth)) = stack.pop() {
        if depth > 64 {
            return Err(AppError::invalid_argument("Wiki 层级超出浏览上限"));
        }
        for item in fs::read_dir(parent)? {
            let item = item?;
            visited += 1;
            if visited > 8_192 {
                return Err(AppError::invalid_argument("Wiki 条目超出浏览上限"));
            }
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.')
                || (relative.is_empty() && name.eq_ignore_ascii_case("metadata"))
            {
                continue;
            }
            let path = if relative.is_empty() {
                name
            } else {
                format!("{relative}/{name}")
            };
            if check_relative(&path).is_err() {
                continue;
            }
            let metadata = fs::symlink_metadata(item.path())?;
            if wiki_link(&metadata) {
                continue;
            }
            if metadata.is_dir() {
                let child = checked_path(root, &wiki_relative(source, &path), false)?;
                stack.push((child, path, depth + 1));
            } else if metadata.is_file() && is_markdown(&path) {
                paths.insert(path);
            }
        }
    }
    Ok(paths)
}

pub fn documents(
    root: &WorkspaceRoot,
    config: &WikiConfig,
    manifest: Option<&WikiManifest>,
    scan: Option<&WikiScan>,
    conflict: bool,
    query: &str,
) -> Result<Vec<WikiPageSummary>, AppError> {
    let terms = query.to_lowercase();
    let words = terms.split_whitespace().collect::<Vec<_>>();
    if words.len() > 50 || query.len() > 2048 {
        return Err(AppError::invalid_argument("Wiki 搜索关键词过长"));
    }
    let managed = manifest
        .into_iter()
        .flat_map(|m| m.documents.iter())
        .map(|doc| (doc.relative_path.as_str(), doc))
        .collect::<BTreeMap<_, _>>();
    let mut visited_bytes = 0;
    let mut results = Vec::new();
    for relative in browse_paths(root, &config.source_root_relative)? {
        if !words.is_empty() && !managed.contains_key(relative.as_str()) {
            continue;
        }
        let page = read_page(root, config, &relative, manifest, scan, conflict)?;
        visited_bytes += page.content.len();
        if visited_bytes > 64 * 1024 * 1024 {
            return Err(AppError::invalid_argument("Wiki 内容超出单次检索上限"));
        }
        if words.is_empty() || {
            let searchable =
                format!("{}\n{}\n{}", page.summary.title, relative, page.content).to_lowercase();
            words.iter().all(|word| searchable.contains(word))
        } {
            results.push(page.summary);
        }
    }
    Ok(results)
}

pub fn save_page(
    root: &WorkspaceRoot,
    config: &WikiConfig,
    relative: &str,
    content: &str,
    expected: &str,
) -> Result<(), AppError> {
    document_path(relative)?;
    if content.len() > MAX_DOCUMENT_BYTES {
        return Err(AppError::invalid_argument("Wiki 文件超出保存上限"));
    }
    let relative = wiki_relative(&config.source_root_relative, relative);
    let target = checked_path(root, &relative, false)?;
    if revision_of(&read_limited(&target)?) != expected {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "Wiki 文件已变化，请保留编辑并重新读取",
        ));
    }
    if checked_path(root, &relative, false)? != target {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "Wiki 文件的路径身份已改变",
        ));
    }
    atomic::write_atomic(&target, content.as_bytes())
}
