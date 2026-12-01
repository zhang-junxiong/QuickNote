use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io;
use std::path::Path;

use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde::Serialize;
use uuid::Uuid;

use super::notes::{is_markdown, revision_of};
use super::wiki_model::{
    check_relative, checked_path, portable_revision, read_limited, wiki_link, wiki_relative,
    DraftDocument, ScopeRules, SourceEntry, SourceRef, WikiConfig, WikiDocument, WikiScan,
    WIKI_DIR,
};
use super::wiki_publish;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic::write_atomic;
use crate::filesystem::paths::{directory_identity, WorkspaceRoot};

const CONFIG_FILE: &str = "wiki-scopes.json";
const MAX_ENTRIES: usize = 20_000;
const MAX_DEPTH: usize = 32;
const MAX_EXCLUSIONS: usize = 256;
const PATH_SEGMENT_ESCAPE: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'.')
    .remove(b'_')
    .remove(b'~');

fn ignored(name: &str) -> bool {
    // Match the existing note scanner exclusions without relying on its best-effort traversal.
    name.starts_with('.')
        || [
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
        ]
        .iter()
        .any(|reserved| name.eq_ignore_ascii_case(reserved))
}

fn hidden(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x2 != 0
    }
    #[cfg(not(windows))]
    {
        let _ = metadata;
        false
    }
}

fn join(folder: &str, name: &str) -> String {
    if folder.is_empty() {
        name.to_owned()
    } else {
        format!("{folder}/{name}")
    }
}

fn contains_path(parent: &str, child: &str) -> bool {
    parent.is_empty()
        || parent == child
        || child
            .strip_prefix(parent)
            .is_some_and(|rest| rest.starts_with('/'))
}

fn source_directory(root: &WorkspaceRoot, relative: &str) -> Result<String, AppError> {
    let directory = checked_path(root, relative, false)?;
    let metadata = fs::symlink_metadata(&directory)?;
    if !metadata.is_dir() || wiki_link(&metadata) {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "Wiki 来源须为工作区内的普通目录",
        ));
    }
    let actual = directory
        .strip_prefix(root.path())
        .map_err(|_| AppError::new(ErrorCode::PathOutsideWorkspace, "Wiki 来源超出工作区"))?
        .to_str()
        .ok_or_else(|| AppError::new(ErrorCode::InvalidPath, "Wiki 来源路径无法表示为 UTF-8"))?
        .replace('\\', "/");
    if !actual.is_empty() {
        check_relative(&actual)?;
        let mut component_path = root.path().to_path_buf();
        for component in actual.split('/') {
            component_path.push(component);
            let component_metadata = fs::symlink_metadata(&component_path)?;
            if ignored(component) || hidden(&component_metadata) || wiki_link(&component_metadata) {
                return Err(AppError::new(
                    ErrorCode::InvalidPath,
                    "此目录不能作为 Wiki 来源",
                ));
            }
        }
    }
    Ok(actual)
}

/// A visitor decides whether to descend into each directory. Metadata for a skipped link is never
/// read through that link, including Windows junctions.
fn walk(
    root: &WorkspaceRoot,
    directory: &str,
    depth: usize,
    visited: &mut usize,
    visitor: &mut impl FnMut(&str, bool) -> Result<bool, AppError>,
) -> Result<(), AppError> {
    if depth > MAX_DEPTH {
        return Err(AppError::invalid_argument(
            "Wiki 来源目录层级过深，请缩小范围",
        ));
    }
    let directory_path = checked_path(root, directory, false)?;
    let mut names = BTreeSet::new();
    for entry in fs::read_dir(directory_path)? {
        *visited += 1;
        if *visited > MAX_ENTRIES {
            return Err(AppError::invalid_argument("Wiki 扫描条目过多，请缩小范围"));
        }
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| !ignored(name)) else {
            continue;
        };
        let relative = join(directory, name);
        if check_relative(&relative).is_err() {
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path())?;
        if wiki_link(&metadata) || hidden(&metadata) || !(metadata.is_dir() || metadata.is_file()) {
            continue;
        }
        if !names.insert(name.to_lowercase()) {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                format!("Wiki 范围包含有歧义的路径：{relative}"),
            ));
        }
        if visitor(&relative, metadata.is_dir())? && metadata.is_dir() {
            walk(root, &relative, depth + 1, visited, visitor)?;
        }
    }
    Ok(())
}

/// Supply portable source directory choices for the UI, including the workspace root.
pub fn folders(root: &WorkspaceRoot) -> Result<Vec<String>, AppError> {
    let mut result = vec![String::new()];
    walk(root, "", 0, &mut 0, &mut |relative, is_dir| {
        if is_dir {
            result.push(relative.to_owned());
        }
        Ok(is_dir)
    })?;
    result.sort();
    Ok(result)
}

fn normalize_rules(mut rules: ScopeRules) -> Result<ScopeRules, AppError> {
    if rules.exclusions.len() > MAX_EXCLUSIONS {
        return Err(AppError::invalid_argument("Wiki 排除条目过多"));
    }
    for exclusion in &rules.exclusions {
        check_relative(exclusion)?;
    }
    rules.exclusions.sort_by(|left, right| {
        left.to_lowercase()
            .cmp(&right.to_lowercase())
            .then(left.cmp(right))
    });
    rules
        .exclusions
        .dedup_by(|left, right| left.to_lowercase() == right.to_lowercase());
    Ok(rules)
}

fn read_configs(local: &Path) -> Result<Vec<WikiConfig>, AppError> {
    let path = local.join(CONFIG_FILE);
    match fs::symlink_metadata(&path) {
        Ok(_) => (),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    }
    let path = local.canonicalize()?.join(CONFIG_FILE);
    let mut result: Vec<WikiConfig> = serde_json::from_slice(&read_limited(&path)?)
        .map_err(|_| AppError::new(ErrorCode::IoError, "本机 Wiki 范围配置无法读取"))?;
    let mut unique = BTreeSet::new();
    for config in &mut result {
        if !config.source_root_relative.is_empty() {
            check_relative(&config.source_root_relative)?;
        }
        if Uuid::parse_str(&config.wiki_id).is_err()
            || !unique.insert(config.source_root_relative.to_lowercase())
        {
            return Err(AppError::new(
                ErrorCode::InvalidPath,
                "本机 Wiki 范围身份无效",
            ));
        }
        config.scope_rules = normalize_rules(std::mem::take(&mut config.scope_rules))?;
    }
    Ok(result)
}

struct ScopeOwner {
    source_root: String,
    config: Option<WikiConfig>,
    published_summary: Option<(String, WikiDocument)>,
}

fn owners(
    root: &WorkspaceRoot,
    local_configs: &[WikiConfig],
) -> Result<BTreeMap<String, ScopeOwner>, AppError> {
    let mut inventory: BTreeMap<String, ScopeOwner> = BTreeMap::new();
    for directory in folders(root)? {
        let output = checked_path(root, &directory, false)?.join(WIKI_DIR);
        match fs::symlink_metadata(output) {
            Ok(_) => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error.into()),
        }
        // Occupied or conflicting Wiki output still claims its source subtree. Never fall back to
        // treating a child Wiki's notes as the parent's input after a malformed Git merge.
        let manifest = wiki_publish::load_manifest(root, &directory).ok().flatten();
        let config = manifest.as_ref().and_then(|manifest| {
            Some(WikiConfig {
                wiki_id: manifest.wiki_id.clone(),
                source_root_relative: directory.clone(),
                scope_rules: normalize_rules(manifest.scope_rules.clone()).ok()?,
            })
        });
        let published_summary = manifest.and_then(|manifest| {
            let document = manifest
                .documents
                .into_iter()
                .find(|doc| doc.relative_path == "OVERVIEW.md")?;
            Some((manifest.release_revision, document))
        });
        inventory.insert(
            directory.to_lowercase(),
            ScopeOwner {
                source_root: directory,
                config,
                published_summary,
            },
        );
    }
    for local in local_configs {
        let Ok(actual) = source_directory(root, &local.source_root_relative) else {
            // Missing/replaced scope can remain in local configuration for a later move-back.
            continue;
        };
        let entry = inventory
            .entry(actual.to_lowercase())
            .or_insert_with(|| ScopeOwner {
                source_root: actual.clone(),
                config: None,
                published_summary: None,
            });
        if entry
            .config
            .as_ref()
            .is_none_or(|published| published.wiki_id == local.wiki_id)
        {
            let mut active = local.clone();
            active.source_root_relative = actual;
            entry.config = Some(active);
        }
    }
    let mut identities = BTreeSet::new();
    for config in inventory.values().filter_map(|entry| entry.config.as_ref()) {
        let identity = Uuid::parse_str(&config.wiki_id)
            .map_err(|_| AppError::new(ErrorCode::InvalidPath, "无效的 Wiki 身份"))?;
        if !identities.insert(identity) {
            return Err(AppError::new(
                ErrorCode::ExternalModificationConflict,
                "多个来源目录使用同一 Wiki 身份，请检查共享清单",
            ));
        }
    }
    Ok(inventory)
}

pub fn list(root: &WorkspaceRoot, local: &Path) -> Result<Vec<WikiConfig>, AppError> {
    Ok(owners(root, &read_configs(local)?)?
        .into_values()
        .filter_map(|entry| entry.config)
        .collect())
}

pub fn configure(
    root: &WorkspaceRoot,
    local: &Path,
    source_root: &str,
    rules: ScopeRules,
) -> Result<WikiConfig, AppError> {
    let source_root = source_directory(root, source_root)?;
    let rules = normalize_rules(rules)?;
    let mut stored = read_configs(local)?;
    let key = source_root.to_lowercase();
    let mut inventory = owners(root, &stored)?;
    let known = inventory.remove(&key).and_then(|entry| entry.config);
    let config = WikiConfig {
        wiki_id: known.map_or_else(|| Uuid::new_v4().to_string(), |config| config.wiki_id),
        source_root_relative: source_root,
        scope_rules: rules,
    };
    stored.retain(|stored| stored.source_root_relative.to_lowercase() != key);
    stored.push(config.clone());
    stored.sort_by(|left, right| left.source_root_relative.cmp(&right.source_root_relative));
    let bytes = serde_json::to_vec_pretty(&stored)
        .map_err(|_| AppError::internal("无法序列化 Wiki 范围"))?;
    let directory = if local.is_dir() {
        local.canonicalize()?
    } else {
        local.to_path_buf()
    };
    write_atomic(&directory.join(CONFIG_FILE), &bytes)?;
    Ok(config)
}

fn stable_digest(value: &impl Serialize) -> Result<String, AppError> {
    let bytes =
        serde_json::to_vec(value).map_err(|_| AppError::internal("无法生成 Wiki 范围指纹"))?;
    Ok(revision_of(&bytes))
}

fn snapshot_source(
    root: &WorkspaceRoot,
    relative: &str,
    child_wiki_id: Option<&str>,
) -> Result<(SourceEntry, String), AppError> {
    let path = checked_path(root, relative, false)?;
    let bytes = read_limited(&path)?;
    let content = std::str::from_utf8(&bytes).map_err(|_| {
        AppError::new(
            ErrorCode::IoError,
            format!("Wiki 来源不是 UTF-8 文本：{relative}"),
        )
    })?;
    let title = content
        .trim_start_matches('\u{feff}')
        .lines()
        .find(|line| !line.trim().is_empty())
        .and_then(|line| line.strip_prefix("# "))
        .map(str::trim)
        .filter(|text| !text.is_empty() && text.chars().count() <= 160);
    let fallback = Path::new(relative)
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(relative);
    let entry = SourceEntry {
        reference: SourceRef {
            kind: if child_wiki_id.is_some() {
                "child_summary"
            } else {
                "note"
            }
            .to_owned(),
            relative_path: relative.to_owned(),
            source_revision: portable_revision(&bytes),
            anchor: title.map(str::to_owned),
            child_wiki_id: child_wiki_id.map(str::to_owned),
        },
        title: title.unwrap_or(fallback).to_owned(),
    };
    Ok((entry, revision_of(&bytes)))
}

pub fn scan(root: &WorkspaceRoot, local: &Path, config: &WikiConfig) -> Result<WikiScan, AppError> {
    let source_root = source_directory(root, &config.source_root_relative)?;
    let scope_key = source_root.to_lowercase();
    let inventory = owners(root, &read_configs(local)?)?;
    let active = inventory
        .get(&scope_key)
        .and_then(|entry| entry.config.as_ref());
    if active != Some(config) {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "Wiki 范围已变化，请重新预览",
        ));
    }

    let exclusions: Vec<_> = config
        .scope_rules
        .exclusions
        .iter()
        .map(|path| join(&scope_key, &path.to_lowercase()))
        .collect();
    let mut children: BTreeMap<String, &ScopeOwner> = BTreeMap::new();
    for (key, child) in &inventory {
        // Parents appear before their descendants in key order. A boundary remains owned even
        // when its own generation excludes some of its notes.
        if config.scope_rules.recursive
            && key != &scope_key
            && contains_path(&scope_key, key)
            && !exclusions
                .iter()
                .any(|excluded| contains_path(excluded, key))
            && !children.keys().any(|ancestor| contains_path(ancestor, key))
        {
            children.insert(key.clone(), child);
        }
    }
    let boundaries: Vec<_> = children
        .values()
        .map(|child| {
            (
                &child.source_root,
                child.config.as_ref().map(|config| &config.wiki_id),
            )
        })
        .collect();
    let scope_revision = stable_digest(&(
        "wiki-scope-v1",
        &source_root,
        &config.scope_rules,
        boundaries,
    ))?;

    let mut entries = Vec::new();
    walk(root, &source_root, 0, &mut 0, &mut |relative, is_dir| {
        let key = relative.to_lowercase();
        if exclusions
            .iter()
            .any(|excluded| contains_path(excluded, &key))
        {
            return Ok(false);
        }
        if is_dir {
            return Ok(config.scope_rules.recursive && !children.contains_key(&key));
        }
        if is_markdown(relative) {
            entries.push(snapshot_source(root, relative, None)?);
        }
        Ok(false)
    })?;
    for child in children.into_values() {
        let Some((child_config, (release_id, document))) =
            child.config.as_ref().zip(child.published_summary.as_ref())
        else {
            continue;
        };
        let relative = wiki_relative(&child.source_root, "OVERVIEW.md");
        if exclusions
            .iter()
            .any(|excluded| contains_path(excluded, &relative.to_lowercase()))
            || wiki_publish::verify_published_document(root, child_config, release_id, document)
                .is_err()
        {
            continue;
        }
        entries.extend(
            snapshot_source(root, &relative, Some(&child_config.wiki_id))
                .ok()
                .filter(|(source, _)| {
                    source.reference.source_revision == document.published_revision
                }),
        );
    }
    entries.sort_by(|left, right| {
        left.0
            .reference
            .relative_path
            .cmp(&right.0.reference.relative_path)
    });
    let (sources, raw_revisions): (Vec<_>, Vec<_>) = entries.into_iter().unzip();
    let references: Vec<_> = sources.iter().map(|entry| &entry.reference).collect();
    let source_set_revision = stable_digest(&("wiki-source-set-v1", &scope_revision, references))?;
    let source_root_identity = directory_identity(&checked_path(root, &source_root, false)?)?;
    let local_revision =
        stable_digest(&(&source_root_identity, &source_set_revision, raw_revisions))?;
    Ok(WikiScan {
        sources,
        source_set_revision,
        scope_revision,
        local_revision,
    })
}

fn label(value: &str) -> String {
    let mut safe = String::new();
    for ch in value.chars() {
        match ch {
            '<' => safe.push_str("&lt;"),
            '>' => safe.push_str("&gt;"),
            '&' => safe.push_str("&amp;"),
            ch if ch.is_control() => safe.push(' '),
            ch => {
                if "\\[]()_*`#~!|".contains(ch) {
                    safe.push('\\');
                }
                safe.push(ch);
            }
        }
    }
    safe
}

fn relative_link(document: &str, target: &str) -> String {
    let mut parent: Vec<_> = document.split('/').collect();
    parent.pop();
    let target: Vec<_> = target.split('/').collect();
    // The target's last component is a file even when it has the same name as a directory.
    let common = parent
        .iter()
        .zip(target.iter().take(target.len() - 1))
        .take_while(|(left, right)| left == right)
        .count();
    let tail = target[common..]
        .iter()
        .map(|part| utf8_percent_encode(part, PATH_SEGMENT_ESCAPE).to_string())
        .collect::<Vec<_>>()
        .join("/");
    format!("{}{tail}", "../".repeat(parent.len() - common))
}

fn source_link(document: &str, source: &SourceEntry) -> String {
    format!(
        "- [{}]({})\n",
        label(&source.title),
        relative_link(document, &source.reference.relative_path)
    )
}

/// Deterministic plain Markdown. Source text is represented by a safe label and a local link.
/// Nothing in a note or child summary is treated as a template or executed.
pub fn generate(config: &WikiConfig, scan: &WikiScan) -> Vec<DraftDocument> {
    let source_root = &config.source_root_relative;
    let title = source_root
        .rsplit('/')
        .next()
        .filter(|value| !value.is_empty())
        .unwrap_or("工作区");
    let title = label(title);
    let overview_path = wiki_relative(source_root, "OVERVIEW.md");
    let mut index = format!("# {title} Wiki\n\n[概览](OVERVIEW.md)\n\n## 主题\n\n");
    let mut overview = format!(
        "# {title} 概览\n\n共 {} 条来源。\n\n## 来源\n\n",
        scan.sources.len()
    );
    let mut topics: BTreeMap<&str, Vec<&SourceEntry>> = BTreeMap::new();
    for source in &scan.sources {
        overview.push_str(&source_link(&overview_path, source));
        let path = source.reference.relative_path.as_str();
        let within = if source_root.is_empty() {
            path
        } else {
            path.strip_prefix(source_root)
                .and_then(|tail| tail.strip_prefix('/'))
                .unwrap_or(path)
        };
        let topic = within.split_once('/').map_or("", |(folder, _)| folder);
        topics.entry(topic).or_default().push(source);
    }
    if topics.is_empty() {
        index.push_str("当前范围没有 Markdown 来源。\n");
        overview.push_str("当前范围没有 Markdown 来源。\n");
    }

    let mut pages = Vec::new();
    for (topic, entries) in topics {
        let name = if topic.is_empty() {
            "源目录".to_owned()
        } else {
            label(topic)
        };
        let relative_path = format!("topics/{}.md", revision_of(topic.as_bytes()));
        index.push_str(&format!("- [{name}]({relative_path})\n"));
        let document = wiki_relative(source_root, &relative_path);
        let mut content = format!("# {name}\n\n");
        for source in &entries {
            content.push_str(&source_link(&document, source));
        }
        pages.push(DraftDocument {
            relative_path,
            content,
            sources: entries
                .iter()
                .map(|entry| entry.reference.clone())
                .collect(),
        });
    }
    let sources: Vec<_> = scan
        .sources
        .iter()
        .map(|entry| entry.reference.clone())
        .collect();
    let mut result = vec![
        DraftDocument {
            relative_path: "INDEX.md".into(),
            content: index,
            sources: sources.clone(),
        },
        DraftDocument {
            relative_path: "OVERVIEW.md".into(),
            content: overview,
            sources,
        },
    ];
    result.extend(pages);
    result
}

#[cfg(test)]
mod tests {
    use super::super::wiki_browse;
    use super::super::wiki_model::{ReviewDecision, WikiManifest, MANIFEST_PATH};
    use super::*;

    struct Fixture {
        _workspace: tempfile::TempDir,
        local: tempfile::TempDir,
        root: WorkspaceRoot,
    }

    impl Fixture {
        fn new() -> Self {
            let workspace = tempfile::tempdir().unwrap();
            Self {
                root: WorkspaceRoot::new(workspace.path()).unwrap(),
                local: tempfile::tempdir().unwrap(),
                _workspace: workspace,
            }
        }

        fn write(&self, relative: &str, bytes: impl AsRef<[u8]>) {
            let path = self.root.path().join(relative);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        }

        fn configure(&self, source: &str, rules: ScopeRules) -> WikiConfig {
            configure(&self.root, self.local.path(), source, rules).unwrap()
        }

        fn scan(&self, config: &WikiConfig) -> WikiScan {
            scan(&self.root, self.local.path(), config).unwrap()
        }

        fn publish_summary(&self, config: &WikiConfig, title: &str) -> WikiManifest {
            let scan = self.scan(config);
            let overview = DraftDocument {
                relative_path: "OVERVIEW.md".into(),
                content: format!("# {title}\n"),
                sources: scan
                    .sources
                    .iter()
                    .map(|source| source.reference.clone())
                    .collect(),
            };
            let batch =
                wiki_publish::preview(&self.root, self.local.path(), config, &scan, vec![overview])
                    .unwrap();
            wiki_publish::publish(
                &self.root,
                self.local.path(),
                config,
                &scan,
                &batch.batch_id,
                &batch.review_revision,
                vec![ReviewDecision {
                    relative_path: "OVERVIEW.md".into(),
                    action: "replace".into(),
                    content: None,
                }],
            )
            .unwrap()
        }
    }

    fn paths(scan: &WikiScan) -> Vec<&str> {
        scan.sources
            .iter()
            .map(|entry| entry.reference.relative_path.as_str())
            .collect()
    }

    #[test]
    fn scope_configuration_is_local_idempotent_and_rejects_private_directories() {
        let f = Fixture::new();
        f.write("资料/deeper/add.markdown", "# 深层");
        f.write("资料/keep.md", "# 保留");
        f.write("资料/.git/private.md", "# 私有");
        f.write("资料/缓存/.quicknote-wiki/PRIVATE.md", "# 输出");
        let first = f.configure("资料", ScopeRules::default());
        assert_eq!(
            paths(&f.scan(&first)),
            ["资料/deeper/add.markdown", "资料/keep.md"]
        );
        let updated = f.configure(
            "资料",
            ScopeRules {
                recursive: false,
                exclusions: vec!["deeper".into()],
            },
        );
        assert_eq!(first.wiki_id, updated.wiki_id);
        assert_eq!(paths(&f.scan(&updated)), ["资料/keep.md"]);
        assert_eq!(list(&f.root, f.local.path()).unwrap(), [updated]);
        assert!(!f.root.path().join("资料/.quicknote-wiki").exists());
        assert!(!f.root.path().join(CONFIG_FILE).exists());
        assert!(configure(&f.root, f.local.path(), "资料/.git", ScopeRules::default()).is_err());
        assert!(configure(&f.root, f.local.path(), "../outside", ScopeRules::default()).is_err());
        assert_eq!(
            folders(&f.root).unwrap(),
            ["", "资料", "资料/deeper", "资料/缓存"]
        );
    }

    #[test]
    fn nearest_child_owns_its_whole_subtree_and_parent_reads_only_published_summary() {
        let f = Fixture::new();
        f.write("root.md", "# 根");
        f.write("child/child.md", "# 子");
        f.write("child/excluded/private.md", "# 排除");
        f.write("child/grand/note.md", "# 孙");
        f.write("child2/still-parent.md", "# 前缀相似");
        f.write(".quicknote-wiki/old.md", "# 根旧输出");
        let parent = f.configure("", ScopeRules::default());
        let previous = f.scan(&parent);
        let child = f.configure(
            "child",
            ScopeRules {
                recursive: true,
                exclusions: vec!["excluded".into()],
            },
        );
        let grand = f.configure("child/grand", ScopeRules::default());
        let unpublished = f.scan(&parent);
        assert_eq!(paths(&unpublished), ["child2/still-parent.md", "root.md"]);
        assert_ne!(previous.scope_revision, unpublished.scope_revision);
        assert_eq!(paths(&f.scan(&child)), ["child/child.md"]);

        f.publish_summary(&grand, "已发布孙摘要");
        f.publish_summary(&child, "已发布子摘要");
        f.write("child/.quicknote-wiki/topics/other.md", "# 不可直接引用");
        let published = f.scan(&parent);
        assert_eq!(
            paths(&published),
            [
                "child/.quicknote-wiki/OVERVIEW.md",
                "child2/still-parent.md",
                "root.md"
            ]
        );
        let child_ref = &published.sources[0].reference;
        assert_eq!(child_ref.kind, "child_summary");
        assert_eq!(child_ref.child_wiki_id.as_ref(), Some(&child.wiki_id));
        assert_ne!(
            unpublished.source_set_revision,
            published.source_set_revision
        );
        assert_eq!(
            published.source_set_revision,
            f.scan(&parent).source_set_revision
        );

        let child_sources = f.scan(&child);
        assert_eq!(
            paths(&child_sources),
            ["child/child.md", "child/grand/.quicknote-wiki/OVERVIEW.md"]
        );
        assert!(generate(&parent, &published).iter().all(|entry| {
            entry
                .sources
                .iter()
                .all(|source| !source.relative_path.contains("grand"))
        }));
    }

    #[test]
    fn malformed_child_manifest_never_returns_owned_notes_to_parent() {
        let f = Fixture::new();
        f.write("root.md", "# 根笔记");
        f.write("child/unlisted.md", "# 子笔记");
        f.write(
            "child/.quicknote-wiki/metadata/manifest.json",
            "<<<<<<< local\n冲突\n>>>>>>> other",
        );
        let parent = f.configure("", ScopeRules::default());
        assert_eq!(paths(&f.scan(&parent)), ["root.md"]);
    }

    #[test]
    fn child_summary_needs_a_valid_manifest_and_the_corresponding_release() {
        let f = Fixture::new();
        f.write("root.md", "# 根笔记");
        f.write("child/private-to-parent.md", "# 子笔记");
        let child = f.configure("child", ScopeRules::default());
        let manifest = f.publish_summary(&child, "已发布子摘要");
        let restored = tempfile::tempdir().unwrap();
        let parent = configure(&f.root, restored.path(), "", ScopeRules::default()).unwrap();
        let scan_parent = || scan(&f.root, restored.path(), &parent).unwrap();
        let before = scan_parent();
        assert_eq!(
            paths(&before),
            ["child/.quicknote-wiki/OVERVIEW.md", "root.md"]
        );

        let relative = wiki_relative("child", MANIFEST_PATH);
        let mut invalid = manifest.clone();
        invalid.documents[0].published_revision = "invalid-digest".into();
        f.write(&relative, serde_json::to_vec(&invalid).unwrap());
        assert!(wiki_publish::load_manifest(&f.root, "child").is_err());
        assert_eq!(paths(&scan_parent()), ["root.md"]);
        let mut invalid = manifest.clone();
        invalid.documents[0].document_id = "invalid-id".into();
        f.write(&relative, serde_json::to_vec(&invalid).unwrap());
        assert!(wiki_publish::load_manifest(&f.root, "child").is_err());
        assert_eq!(paths(&scan_parent()), ["root.md"]);

        f.write(&relative, serde_json::to_vec(&manifest).unwrap());
        let release = wiki_relative(
            "child",
            &format!("metadata/versions/{}.json", manifest.release_revision),
        );
        fs::remove_file(f.root.path().join(release)).unwrap();
        assert!(wiki_publish::load_manifest(&f.root, "child")
            .unwrap()
            .is_some());
        let after = scan_parent();
        assert_eq!(paths(&after), ["root.md"]);
        assert_ne!(before.source_set_revision, after.source_set_revision);
    }

    #[test]
    fn unconfirmed_child_edits_leave_parent_readable_without_ingesting_the_edit() {
        let f = Fixture::new();
        f.write("root.md", "# 根笔记");
        f.write("child/private-to-parent.md", "# 子笔记");
        let child = f.configure("child", ScopeRules::default());
        let parent = f.configure("", ScopeRules::default());
        f.publish_summary(&child, "已发布子摘要");
        let published_parent = f.publish_summary(&parent, "已发布父摘要");
        let before = f.scan(&parent);

        f.write(
            "child/.quicknote-wiki/OVERVIEW.md",
            "# 尚未发布的人工变更\n",
        );
        let after = f.scan(&parent);
        assert_eq!(paths(&after), ["root.md"]);
        assert_ne!(before.source_set_revision, after.source_set_revision);
        let page = wiki_browse::read_page(
            &f.root,
            &parent,
            "OVERVIEW.md",
            Some(&published_parent),
            Some(&after),
            false,
        )
        .unwrap();
        let page = serde_json::to_value(page).unwrap();
        assert_eq!(page["content"], "# 已发布父摘要\n");
        assert_eq!(page["status"], "stale");

        f.publish_summary(&child, "确认后的新子摘要");
        let replacement = f.scan(&parent);
        assert_eq!(paths(&replacement), paths(&before));
        assert_ne!(replacement.source_set_revision, before.source_set_revision);
        assert_eq!(replacement.sources[0].title, "确认后的新子摘要");
    }

    #[test]
    fn newly_configured_empty_child_changes_parent_snapshot_without_adding_sources() {
        let f = Fixture::new();
        f.write("root.md", "# 根笔记");
        fs::create_dir(f.root.path().join("child")).unwrap();
        let parent = f.configure("", ScopeRules::default());
        let before = f.scan(&parent);
        f.configure("child", ScopeRules::default());
        let after = f.scan(&parent);
        assert_eq!(paths(&before), paths(&after));
        assert_ne!(before.scope_revision, after.scope_revision);
        assert_ne!(before.source_set_revision, after.source_set_revision);
        assert_ne!(before.local_revision, after.local_revision);
    }

    #[test]
    fn revisions_refresh_for_byte_scope_and_path_changes_without_timestamps() {
        let f = Fixture::new();
        f.write("note.md", b"# Heading\n\nbody\n");
        let config = f.configure("", ScopeRules::default());
        let original = f.scan(&config);
        f.write("note.md", b"# Heading\r\n\r\nbody\r\n");
        let crlf = f.scan(&config);
        assert_eq!(original.source_set_revision, crlf.source_set_revision);
        assert_ne!(original.local_revision, crlf.local_revision);
        f.write("note.md", b"# Heading\n\nnew!\n");
        assert_ne!(
            original.source_set_revision,
            f.scan(&config).source_set_revision
        );
        fs::rename(
            f.root.path().join("note.md"),
            f.root.path().join("moved.md"),
        )
        .unwrap();
        assert_eq!(paths(&f.scan(&config)), ["moved.md"]);
        assert_ne!(
            original.source_set_revision,
            f.scan(&config).source_set_revision
        );
        let reconfigured = f.configure(
            "",
            ScopeRules {
                recursive: true,
                exclusions: vec!["MOVED.md".into()],
            },
        );
        assert!(scan(&f.root, f.local.path(), &config).is_err());
        assert!(f.scan(&reconfigured).sources.is_empty());
    }

    #[test]
    fn portable_manifest_config_works_without_appdata_and_links_escape_hostile_titles() {
        let f = Fixture::new();
        f.write(
            "项目/空 格% #副本.md",
            "# ![x](https://host.invalid/x.png) <script>\n",
        );
        let configured = f.configure("项目", ScopeRules::default());
        f.publish_summary(&configured, "项目概览");
        let restored_appdata = tempfile::tempdir().unwrap();
        assert_eq!(
            list(&f.root, restored_appdata.path()).unwrap().as_slice(),
            std::slice::from_ref(&configured)
        );
        let original = f.scan(&configured);
        let restored = scan(&f.root, restored_appdata.path(), &configured).unwrap();
        assert_eq!(original.source_set_revision, restored.source_set_revision);
        let output = generate(&configured, &restored);
        assert!(output[1]
            .content
            .contains("../%E7%A9%BA%20%E6%A0%BC%25%20%23%E5%89%AF%E6%9C%AC.md"));
        assert!(output[1].content.contains("&lt;script&gt;"));
        assert!(!output[1].content.contains("![x](https://"));
        assert_eq!(output[1].sources.len(), 1);
        assert!(
            relative_link("项目/.quicknote-wiki/topics/a.md", "项目/notes/A.md")
                .starts_with("../../notes/")
        );
    }

    #[test]
    fn hard_link_is_rejected_before_generation_reads_content() {
        let f = Fixture::new();
        let outside = tempfile::tempdir().unwrap();
        let original = outside.path().join("private.md");
        fs::write(&original, "# 外部文件").unwrap();
        fs::hard_link(original, f.root.path().join("alias.md")).unwrap();
        let config = f.configure("", ScopeRules::default());
        assert!(scan(&f.root, f.local.path(), &config).is_err());
    }
}
