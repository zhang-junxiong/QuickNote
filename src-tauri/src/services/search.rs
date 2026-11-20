use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::domain::dto::{SearchHit, MAX_NOTE_BYTES};
use crate::domain::error::AppError;
use crate::filesystem::atomic;
use crate::filesystem::paths::{display_path, validate_relative, WorkspaceRoot};
use crate::services::notes::is_markdown;
use crate::services::storage::workspace_hash;
use crate::services::workspace::{format_system_time, scan};

const INDEX_VERSION: u32 = 1;
const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct IndexEntry {
    relative_path: String,
    title: String,
    text: String,
    modified_at: Option<String>,
    modified_ns: u64,
    size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct SearchIndex {
    version: u32,
    root: String,
    entries: Vec<IndexEntry>,
}

impl Default for SearchIndex {
    fn default() -> Self {
        Self {
            version: INDEX_VERSION,
            root: String::new(),
            entries: Vec::new(),
        }
    }
}

fn cache() -> &'static Mutex<HashMap<String, SearchIndex>> {
    static CACHE: OnceLock<Mutex<HashMap<String, SearchIndex>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn index_path(data_dir: &Path, root: &WorkspaceRoot) -> std::path::PathBuf {
    data_dir
        .join("index")
        .join(format!("{}.json", workspace_hash(root)))
}

fn load_from_disk(data_dir: &Path, root: &WorkspaceRoot) -> SearchIndex {
    let path = index_path(data_dir, root);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return SearchIndex::default();
    };
    match serde_json::from_str::<SearchIndex>(&text) {
        Ok(index)
            if index.version == INDEX_VERSION
                && index.root.eq_ignore_ascii_case(&display_path(root.path())) =>
        {
            index
        }
        Ok(_) => {
            log::warn!("搜索索引版本或工作区不匹配，将重建");
            SearchIndex::default()
        }
        Err(error) => {
            log::warn!("搜索索引损坏，将重建：{error}");
            SearchIndex::default()
        }
    }
}

fn persist(data_dir: &Path, root: &WorkspaceRoot, index: &SearchIndex) -> Result<(), AppError> {
    let text = serde_json::to_string(index).map_err(|error| {
        AppError::internal("搜索索引序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&index_path(data_dir, root), text.as_bytes())
}

/// 按文件修改时间与大小增量刷新索引。返回是否有变化。
fn refresh(index: &mut SearchIndex, root: &WorkspaceRoot) -> bool {
    let scan_result = scan(root);
    let mut existing: HashMap<String, IndexEntry> = index
        .entries
        .drain(..)
        .map(|entry| (entry.relative_path.to_lowercase(), entry))
        .collect();
    let mut seen = HashSet::new();
    let mut changed = false;

    for entry in scan_result
        .entries
        .into_iter()
        .filter(|entry| !entry.is_dir && is_markdown(&entry.name))
    {
        let Ok(full) = root.resolve_existing(&entry.relative_path) else {
            continue;
        };
        let Ok(metadata) = std::fs::metadata(&full) else {
            continue;
        };
        if metadata.len() > MAX_NOTE_BYTES {
            log::warn!("笔记超过 8MB，未加入搜索索引");
            continue;
        }
        let modified_ns = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos() as u64)
            .unwrap_or(0);
        let key = entry.relative_path.to_lowercase();
        seen.insert(key.clone());

        if let Some(current) = existing.remove(&key) {
            if current.size == metadata.len() && current.modified_ns == modified_ns {
                index.entries.push(current);
                continue;
            }
        }

        let Ok(text) = std::fs::read_to_string(&full) else {
            log::warn!("笔记无法以 UTF-8 读取，未加入搜索索引");
            changed = true;
            continue;
        };
        let title = Path::new(&entry.name)
            .file_stem()
            .map(|stem| stem.to_string_lossy().to_string())
            .unwrap_or_else(|| entry.name.clone());
        index.entries.push(IndexEntry {
            relative_path: entry.relative_path,
            title,
            text,
            modified_at: metadata.modified().ok().map(format_system_time),
            modified_ns,
            size: metadata.len(),
        });
        changed = true;
    }

    // existing 中剩余的是已删除或已跳过的笔记。
    if !existing.is_empty() {
        changed = true;
    }
    index.version = INDEX_VERSION;
    index.root = display_path(root.path());
    changed
}

fn with_index<T>(
    data_dir: &Path,
    root: &WorkspaceRoot,
    action: impl FnOnce(&SearchIndex) -> T,
) -> Result<T, AppError> {
    let key = workspace_hash(root);
    let mut guard = cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if !guard.contains_key(&key) {
        let loaded = load_from_disk(data_dir, root);
        guard.insert(key.clone(), loaded);
    }
    let index = guard.get_mut(&key).expect("索引已插入");
    if refresh(index, root) {
        if let Err(error) = persist(data_dir, root, index) {
            log::warn!("搜索索引写入失败：{error}");
        }
    }
    Ok(action(index))
}

/// 标题与正文搜索。中文使用子串匹配，不依赖分词器。
pub fn query(
    data_dir: &Path,
    root: &WorkspaceRoot,
    query: &str,
    folder_relative_path: Option<&str>,
    limit: Option<u32>,
) -> Result<Vec<SearchHit>, AppError> {
    let keyword = query.trim();
    if keyword.is_empty() {
        return Ok(Vec::new());
    }
    let needle = keyword.to_lowercase();
    let limit = limit
        .map(|value| value as usize)
        .unwrap_or(DEFAULT_LIMIT)
        .clamp(1, MAX_LIMIT);
    let folder = folder_relative_path
        .map(|value| value.trim().trim_matches('/').to_string())
        .filter(|value| !value.is_empty());
    if let Some(folder) = &folder {
        validate_relative(folder)?;
    }
    let prefix = folder.as_ref().map(|folder| format!("{folder}/"));

    with_index(data_dir, root, |index| {
        let mut hits: Vec<(SearchHit, u64)> = Vec::new();
        for entry in &index.entries {
            if let Some(prefix) = &prefix {
                if !entry.relative_path.starts_with(prefix.as_str()) {
                    continue;
                }
            }
            let title_lower = entry.title.to_lowercase();
            let text_lower = entry.text.to_lowercase();
            let match_in_title = title_lower.contains(&needle);
            let content_position = text_lower.find(&needle);

            if !match_in_title && content_position.is_none() {
                continue;
            }

            let snippet = match content_position {
                Some(position) => make_snippet(&text_lower, position, needle.len()),
                None => make_snippet(&text_lower, 0, 0),
            };
            hits.push((
                SearchHit {
                    relative_path: entry.relative_path.clone(),
                    title: entry.title.clone(),
                    snippet,
                    modified_at: entry.modified_at.clone(),
                    match_in_title,
                },
                entry.modified_ns,
            ));
        }

        hits.sort_by(|left, right| {
            right
                .0
                .match_in_title
                .cmp(&left.0.match_in_title)
                .then_with(|| right.1.cmp(&left.1))
                .then_with(|| {
                    left.0
                        .title
                        .to_lowercase()
                        .cmp(&right.0.title.to_lowercase())
                })
        });
        hits.into_iter().take(limit).map(|(hit, _)| hit).collect()
    })
}

/// 强制丢弃内存与磁盘索引并重建。索引损坏时也可调用。
pub fn rebuild(data_dir: &Path, root: &WorkspaceRoot) -> Result<usize, AppError> {
    let key = workspace_hash(root);
    let mut guard = cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.insert(key.clone(), SearchIndex::default());
    let index = guard.get_mut(&key).expect("索引已插入");
    refresh(index, root);
    persist(data_dir, root, index)?;
    Ok(index.entries.len())
}

fn make_snippet(lowered: &str, position: usize, match_len: usize) -> String {
    if lowered.is_empty() {
        return String::new();
    }
    let start = floor_char_boundary(lowered, position.saturating_sub(60));
    let end = ceil_char_boundary(lowered, (position + match_len + 90).min(lowered.len()));
    let slice = &lowered[start..end];
    let compact = slice.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut snippet = String::new();
    if start > 0 {
        snippet.push('…');
    }
    snippet.push_str(&compact);
    if end < lowered.len() {
        snippet.push('…');
    }
    if snippet.is_empty() {
        snippet = "（空笔记）".to_string();
    }
    snippet
}

fn floor_char_boundary(text: &str, mut index: usize) -> usize {
    while index > 0 && !text.is_char_boundary(index) {
        index -= 1;
    }
    index
}

fn ceil_char_boundary(text: &str, mut index: usize) -> usize {
    while index < text.len() && !text.is_char_boundary(index) {
        index += 1;
    }
    index.min(text.len())
}

/// 供后端内部在保存/删除后使缓存失效（磁盘索引会在下次查询时按 mtime 刷新）。
pub fn invalidate(root: &WorkspaceRoot) {
    let key = workspace_hash(root);
    let mut guard = cache()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    guard.remove(&key);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::error::ErrorCode;
    use std::fs;
    use std::time::Duration;

    fn setup() -> (tempfile::TempDir, tempfile::TempDir, WorkspaceRoot) {
        let workspace = tempfile::tempdir().expect("工作区");
        let data = tempfile::tempdir().expect("数据目录");
        let root = WorkspaceRoot::new(workspace.path()).expect("根目录");
        (workspace, data, root)
    }

    #[test]
    fn searches_chinese_title_and_content() {
        let (workspace, data, root) = setup();
        fs::create_dir_all(workspace.path().join("工作")).expect("创建目录");
        fs::write(
            workspace.path().join("工作").join("周报.md"),
            "# 周报\n\n今天完成了中文全文搜索功能，并验证了索引重建。",
        )
        .expect("写入中文笔记");
        fs::write(
            workspace.path().join("工作").join("other.md"),
            "nothing here",
        )
        .expect("写入英文笔记");

        let hits = query(data.path(), &root, "中文全文", None, None).expect("搜索正文");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].relative_path, "工作/周报.md");
        assert!(hits[0].snippet.contains("中文全文"));
        assert!(!hits[0].match_in_title);

        let title_hits = query(data.path(), &root, "周报", None, None).expect("搜索标题");
        assert_eq!(title_hits.len(), 1);
        assert!(title_hits[0].match_in_title);
    }

    #[test]
    fn filters_by_folder_and_orders_title_matches_first() {
        let (workspace, data, root) = setup();
        fs::create_dir_all(workspace.path().join("甲")).expect("创建甲");
        fs::create_dir_all(workspace.path().join("乙")).expect("创建乙");
        fs::write(workspace.path().join("甲").join("计划.md"), "内容包含预算").expect("写入");
        fs::write(workspace.path().join("乙").join("预算表.md"), "其他内容").expect("写入");

        let hits = query(data.path(), &root, "预算", Some("甲"), None).expect("按文件夹搜索");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].relative_path, "甲/计划.md");

        let all = query(data.path(), &root, "预算", None, None).expect("全部搜索");
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].relative_path, "乙/预算表.md", "标题命中应优先");
    }

    #[test]
    fn reindexes_after_file_change_and_corruption() {
        let (workspace, data, root) = setup();
        let path = workspace.path().join("a.md");
        fs::write(&path, "初始内容").expect("写入");
        assert_eq!(
            query(data.path(), &root, "初始内容", None, None)
                .expect("首次搜索")
                .len(),
            1
        );

        std::thread::sleep(Duration::from_millis(12));
        fs::write(&path, "更新后的内容").expect("更新");
        assert!(query(data.path(), &root, "初始内容", None, None)
            .expect("旧词搜索")
            .is_empty());
        assert_eq!(
            query(data.path(), &root, "更新后", None, None)
                .expect("新词搜索")
                .len(),
            1
        );

        // 损坏磁盘索引后，重建应恢复可用。
        let index_file = index_path(data.path(), &root);
        fs::write(&index_file, "{broken").expect("损坏索引");
        invalidate(&root);
        let rebuilt = rebuild(data.path(), &root).expect("重建索引");
        assert_eq!(rebuilt, 1);
        assert_eq!(
            query(data.path(), &root, "更新后", None, None)
                .expect("重建后搜索")
                .len(),
            1
        );
    }

    #[test]
    fn empty_query_and_empty_folder_return_nothing() {
        let (_workspace, data, root) = setup();
        assert!(query(data.path(), &root, "   ", None, None)
            .expect("空查询")
            .is_empty());
        assert_eq!(
            query(data.path(), &root, "x", Some("../escape"), None)
                .expect_err("非法文件夹必须失败")
                .code,
            ErrorCode::PathOutsideWorkspace
        );
    }
}
