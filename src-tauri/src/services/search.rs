use std::borrow::Cow;
use std::collections::HashMap;
use std::ops::Range;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::domain::dto::{
    SearchContentMatch, SearchDisplayMatch, SearchHit, SearchOptions, MAX_NOTE_BYTES,
};
use crate::domain::error::AppError;
use crate::filesystem::atomic;
use crate::filesystem::paths::{display_path, validate_relative, WorkspaceRoot};
use crate::services::notes::is_markdown;
use crate::services::workspace::{format_system_time, scan};

const INDEX_VERSION: u32 = 1;
const DEFAULT_LIMIT: usize = 50;
const MAX_LIMIT: usize = 200;
const MAX_EXPRESSION_BYTES: usize = 4 * 1024;
const MAX_REGEX_SIZE: usize = 2 * 1024 * 1024;
const MAX_REGEX_CANDIDATES: usize = 32_768;
const MAX_EXACT_MATCH_BYTES: usize = 64 * 1024;
const MAX_SNIPPET_MATCH_BYTES: usize = 240;
/// 外部修改的刷新间隔。应用内写入会调用 `invalidate` 立即生效；
/// 这里只抑制连续输入搜索时的全盘扫描。
const REFRESH_INTERVAL: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct IndexEntry {
    relative_path: String,
    title: String,
    text: String,
    modified_at: Option<String>,
    modified_ns: u64,
    size: u64,
    /// 查询时复用的小写副本，避免每次输入都对全部正文重新分配。
    #[serde(skip)]
    lowered: OnceLock<Option<String>>,
    #[serde(skip)]
    lowered_title: OnceLock<Option<String>>,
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

// Many Chinese notes have no case changes. Keep only a marker in that
// case, not a complete second copy of the note for the life of the index.
fn folded<'a>(source: &'a str, cached: &'a OnceLock<Option<String>>) -> &'a str {
    cached
        .get_or_init(|| {
            let value = source.to_lowercase();
            (value != source).then_some(value)
        })
        .as_deref()
        .unwrap_or(source)
}
impl IndexEntry {
    fn folded_title(&self) -> &str {
        folded(&self.title, &self.lowered_title)
    }
}

struct CachedIndex {
    index: SearchIndex,
    last_refresh: Option<Instant>,
}

#[derive(Default)]
struct PartitionCache {
    entries: Mutex<Option<CachedIndex>>,
    invalidated: AtomicBool,
}

// Hold the registry lock only to find a partition. Disk refreshes, matching
// and serialization in one workspace must not stall other workspaces.
fn cache() -> &'static Mutex<HashMap<String, Arc<PartitionCache>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Arc<PartitionCache>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn partition_cache(partition: &str) -> Arc<PartitionCache> {
    let mut all = cache().lock().unwrap_or_else(|p| p.into_inner());
    if all.len() >= 4 && !all.contains_key(partition) {
        if let Some(key) = all
            .iter()
            .find(|(_, value)| Arc::strong_count(value) == 1)
            .map(|(k, _)| k.clone())
        {
            all.remove(&key);
        }
    }
    all.entry(partition.to_string()).or_default().clone()
}

fn index_path(data_dir: &Path, partition: &str) -> std::path::PathBuf {
    data_dir.join("index").join(format!("{partition}.json"))
}

fn load_from_disk(data_dir: &Path, partition: &str, root: &WorkspaceRoot) -> SearchIndex {
    let path = index_path(data_dir, partition);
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

fn persist(data_dir: &Path, partition: &str, index: &SearchIndex) -> Result<(), AppError> {
    let text = serde_json::to_string(index).map_err(|error| {
        AppError::internal("搜索索引序列化失败").with_details(error.to_string())
    })?;
    atomic::write_atomic(&index_path(data_dir, partition), text.as_bytes())
}

/// 按文件修改时间与大小增量刷新索引。返回是否有变化。
fn refresh(index: &mut SearchIndex, root: &WorkspaceRoot) -> bool {
    let scan_result = scan(root);
    let mut existing: HashMap<String, IndexEntry> = index
        .entries
        .drain(..)
        .map(|entry| (entry.relative_path.clone(), entry))
        .collect();
    let mut changed = false;

    for entry in scan_result
        .entries
        .into_iter()
        .filter(|entry| !entry.is_dir && is_markdown(&entry.name))
    {
        // walk() already examined type, hidden/reparse flags, size and mtime.
        // Only reuse a prior entry for the exact spelling; newly read paths
        // still go through the canonical workspace guard below.
        if existing.get(&entry.relative_path).is_some_and(|previous| {
            entry
                .modified_ns
                .is_some_and(|stamp| stamp != 0 && previous.modified_ns == stamp)
                && previous.size == entry.size
                && entry.size <= MAX_NOTE_BYTES
        }) {
            if let Some(previous) = existing.remove(&entry.relative_path) {
                index.entries.push(previous);
                continue;
            }
        }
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
        existing.remove(&entry.relative_path);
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
            lowered: OnceLock::new(),
            lowered_title: OnceLock::new(),
        });
        changed = true;
    }

    // existing 中剩余的是已删除或已跳过的笔记。
    if !existing.is_empty() {
        changed = true;
    }
    // These fields do not depend on the query. Preserve the exact order of
    // each hit group (mtime descending, title, then unique relative path).
    index.entries.sort_unstable_by(|left, right| {
        right
            .modified_ns
            .cmp(&left.modified_ns)
            .then_with(|| left.folded_title().cmp(right.folded_title()))
            .then_with(|| left.relative_path.cmp(&right.relative_path))
    });
    index.version = INDEX_VERSION;
    index.root = display_path(root.path());
    changed
}

fn with_index<T>(
    data_dir: &Path,
    root: &WorkspaceRoot,
    partition: &str,
    action: impl FnOnce(&SearchIndex) -> T,
) -> Result<T, AppError> {
    let current_root = display_path(root.path());
    let slot = partition_cache(partition);
    let mut guard = slot.entries.lock().unwrap_or_else(|p| p.into_inner());
    if guard
        .as_ref()
        .is_some_and(|c| !c.index.root.eq_ignore_ascii_case(&current_root))
    {
        *guard = None;
    }
    let cached = guard.get_or_insert_with(|| CachedIndex {
        index: load_from_disk(data_dir, partition, root),
        last_refresh: None,
    });
    let due = slot.invalidated.swap(false, Ordering::AcqRel)
        || cached
            .last_refresh
            .map(|last| last.elapsed() >= REFRESH_INTERVAL)
            .unwrap_or(true);
    if due {
        if refresh(&mut cached.index, root) {
            if let Err(error) = persist(data_dir, partition, &cached.index) {
                log::warn!("搜索索引写入失败：{error}");
            }
        }
        cached.last_refresh = Some(Instant::now());
    }
    Ok(action(&cached.index))
}

enum Matcher {
    Legacy(String),
    Advanced { pattern: Regex, whole_word: bool },
}

impl Matcher {
    fn new(keyword: &str, options: SearchOptions) -> Result<Self, AppError> {
        if !options.case_sensitive && !options.whole_word && !options.regexp {
            return Ok(Self::Legacy(keyword.to_lowercase()));
        }
        if keyword.len() > MAX_EXPRESSION_BYTES {
            return Err(AppError::invalid_argument("高级搜索内容不能超过 4 KiB"));
        }
        let expression = if options.regexp {
            Cow::Borrowed(keyword)
        } else {
            Cow::Owned(regex::escape(keyword))
        };
        let pattern = RegexBuilder::new(&expression)
            .case_insensitive(!options.case_sensitive)
            .multi_line(true)
            .size_limit(MAX_REGEX_SIZE)
            .dfa_size_limit(MAX_REGEX_SIZE)
            .nest_limit(64)
            .build()
            .map_err(expression_error)?;
        Ok(Self::Advanced {
            pattern,
            whole_word: options.whole_word,
        })
    }

    fn first(&self, text: &str) -> Result<Option<Range<usize>>, AppError> {
        match self {
            Self::Legacy(needle) => Ok(text.find(needle).map(|from| from..from + needle.len())),
            Self::Advanced {
                pattern,
                whole_word,
            } => {
                for (index, matched) in pattern.find_iter(text).enumerate() {
                    if index >= MAX_REGEX_CANDIDATES {
                        return Err(AppError::invalid_argument(
                            "表达式产生过多空匹配或候选匹配，请缩小搜索范围或修改表达式",
                        ));
                    }
                    if !matched.is_empty() && (!whole_word || is_whole_word(text, matched.range()))
                    {
                        return Ok(Some(matched.range()));
                    }
                }
                Ok(None)
            }
        }
    }
}

fn expression_error(error: regex::Error) -> AppError {
    match error {
        regex::Error::CompiledTooBig(_) => {
            AppError::invalid_argument("正则表达式过于复杂，请简化后重试")
        }
        regex::Error::Syntax(message) => {
            let reason = message.lines().last().unwrap_or("");
            let description = if reason.contains("look-around") {
                "不支持正则表达式的前瞻或后顾，请改用分组或普通匹配"
            } else if reason.contains("backreference") {
                "不支持正则表达式的反向引用，请改用普通匹配"
            } else if reason.contains("nest limit") {
                "正则表达式嵌套层数过多，请简化后重试"
            } else if reason.contains("unclosed") {
                "正则表达式中的分组或字符类未闭合"
            } else {
                "正则表达式无效，请检查括号、转义符和量词"
            };
            AppError::invalid_argument(description)
        }
        _ => AppError::invalid_argument("无法解析正则表达式，请检查语法"),
    }
}

fn is_whole_word(text: &str, range: Range<usize>) -> bool {
    static WORD: OnceLock<Regex> = OnceLock::new();
    let word = WORD.get_or_init(|| Regex::new(r"\A\w\z").expect("合法 Unicode 字符类"));
    let is_word = |character: Option<char>| {
        character.is_some_and(|value| word.is_match(value.encode_utf8(&mut [0; 4])))
    };
    let matched = &text[range.clone()];
    !(is_word(text[..range.start].chars().next_back()) && is_word(matched.chars().next())
        || is_word(matched.chars().next_back()) && is_word(text[range.end..].chars().next()))
}

fn editor_source(text: &str) -> Cow<'_, str> {
    if text.contains('\r') {
        Cow::Owned(text.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(text)
    }
}

struct Candidate<'a> {
    entry: &'a IndexEntry,
    title: Option<Range<usize>>,
    body: Option<Range<usize>>,
}

/// 标题与正文搜索。中文使用子串匹配，不依赖分词器。
pub fn query(
    data_dir: &Path,
    root: &WorkspaceRoot,
    partition: &str,
    query: &str,
    folder_relative_path: Option<&str>,
    limit: Option<u32>,
    options: SearchOptions,
) -> Result<Vec<SearchHit>, AppError> {
    let keyword = if options.regexp { query } else { query.trim() };
    if keyword.is_empty() {
        return Ok(Vec::new());
    }
    let matcher = Matcher::new(keyword, options)?;
    let advanced = matches!(matcher, Matcher::Advanced { .. });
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

    with_index(data_dir, root, partition, |index| {
        let mut titles = Vec::new();
        let mut bodies = Vec::new();
        for entry in &index.entries {
            if let Some(prefix) = &prefix {
                if !entry.relative_path.starts_with(prefix.as_str()) {
                    continue;
                }
            }
            let title = if options.body_only {
                None
            } else if advanced {
                matcher.first(&entry.title)?
            } else {
                matcher.first(entry.folded_title())?
            };
            let body = if advanced {
                matcher.first(&editor_source(&entry.text))?
            } else {
                matcher.first(folded(&entry.text, &entry.lowered))?
            };
            // Both buckets already follow index order. Offset is global, so
            // paging may cross the title/body boundary without losing a hit.
            if title.is_some() {
                titles.push(Candidate { entry, title, body });
            } else if body.is_some() {
                bodies.push(Candidate { entry, title, body });
            }
        }
        let mut hits = Vec::new();
        for candidate in titles.into_iter().chain(bodies).skip(options.offset) {
            if let Some(hit) = build_hit(candidate, advanced)? {
                hits.push(hit);
                if hits.len() == limit {
                    break;
                }
            }
        }
        Ok(hits)
    })?
}

fn build_hit(candidate: Candidate<'_>, advanced: bool) -> Result<Option<SearchHit>, AppError> {
    let Candidate { entry, title, body } = candidate;
    let match_in_title = title.is_some();
    let (snippet, snippet_match, title_match, content_match) = if advanced {
        let source = editor_source(&entry.text);
        if body
            .as_ref()
            .is_some_and(|range| range.len() > MAX_EXACT_MATCH_BYTES)
        {
            return Err(AppError::invalid_argument(
                "单次匹配的正文超过 64 KiB，请改用更具体的搜索表达式",
            ));
        }
        let (snippet, snippet_match) = advanced_snippet(&source, body.as_ref());
        let title_match = title.map(|range| {
            let from = entry.title[..range.start].encode_utf16().count();
            SearchDisplayMatch {
                from,
                to: from + entry.title[range].encode_utf16().count(),
            }
        });
        (
            snippet,
            snippet_match,
            title_match,
            body.map(|range| editor_match(&source, range)),
        )
    } else {
        let range = body.and_then(|range| original_match_range(&entry.text, range));
        if !match_in_title && range.is_none() {
            return Ok(None);
        }
        let (position, length) = range.as_ref().map_or((0, 0), |r| (r.start, r.len()));
        (
            make_snippet(&entry.text, position, length),
            None,
            None,
            range.map(|range| editor_match(&entry.text, range)),
        )
    };
    Ok(Some(SearchHit {
        relative_path: entry.relative_path.clone(),
        title: entry.title.clone(),
        snippet,
        modified_at: entry.modified_at.clone(),
        match_in_title,
        content_match,
        title_match,
        snippet_match,
    }))
}

fn original_match_range(source: &str, lowercase: Range<usize>) -> Option<Range<usize>> {
    if source
        .as_bytes()
        .get(..lowercase.end)
        .is_some_and(|prefix| prefix.is_ascii())
    {
        return Some(lowercase);
    }

    let mut start = None;
    let mut lower_end = 0;
    for (source_start, character) in source.char_indices() {
        // str::to_lowercase may choose the contextual Greek final sigma, but
        // both lowercase sigmas occupy the same number of bytes. Expansions
        // such as İ -> i + combining dot still map to one authored scalar.
        lower_end += character.to_lowercase().map(char::len_utf8).sum::<usize>();
        if start.is_none() && lowercase.start < lower_end {
            start = Some(source_start);
        }
        if lowercase.end <= lower_end {
            return start.map(|start| start..source_start + character.len_utf8());
        }
    }
    None
}

fn editor_match(source: &str, range: Range<usize>) -> SearchContentMatch {
    let before = &source[..range.start];
    let removed_returns = before
        .as_bytes()
        .windows(2)
        .filter(|pair| *pair == b"\r\n")
        .count();
    let from = before.encode_utf16().count() - removed_returns;
    let matched = &source[range];
    let text = if matched.contains('\r') {
        matched.replace("\r\n", "\n").replace('\r', "\n")
    } else {
        matched.to_owned()
    };
    SearchContentMatch {
        from,
        to: from + text.encode_utf16().count(),
        text,
    }
}

/// 强制丢弃内存与磁盘索引并重建。索引损坏时也可调用。
pub fn rebuild(data_dir: &Path, root: &WorkspaceRoot, partition: &str) -> Result<usize, AppError> {
    let slot = partition_cache(partition);
    let mut guard = slot.entries.lock().unwrap_or_else(|p| p.into_inner());
    slot.invalidated.store(false, Ordering::Release);
    let cached = guard.insert(CachedIndex {
        index: SearchIndex::default(),
        last_refresh: None,
    });
    refresh(&mut cached.index, root);
    cached.last_refresh = Some(Instant::now());
    persist(data_dir, partition, &cached.index)?;
    Ok(cached.index.entries.len())
}

fn make_snippet(source: &str, position: usize, match_len: usize) -> String {
    if source.is_empty() {
        return String::new();
    }
    let start = floor_char_boundary(source, position.saturating_sub(60));
    let end = ceil_char_boundary(source, (position + match_len + 90).min(source.len()));
    let slice = &source[start..end];
    let compact = slice.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut snippet = String::new();
    if start > 0 {
        snippet.push('…');
    }
    snippet.push_str(&compact);
    if end < source.len() {
        snippet.push('…');
    }
    if snippet.is_empty() {
        snippet = "（空笔记）".to_string();
    }
    snippet
}

fn advanced_snippet(
    source: &str,
    matched: Option<&Range<usize>>,
) -> (String, Option<SearchDisplayMatch>) {
    let Some(matched) = matched else {
        return (make_snippet(source, 0, 0), None);
    };
    let start = floor_char_boundary(source, matched.start.saturating_sub(60));
    let end = if matched.len() > MAX_SNIPPET_MATCH_BYTES {
        floor_char_boundary(source, matched.start + MAX_SNIPPET_MATCH_BYTES)
    } else {
        ceil_char_boundary(source, (matched.end + 90).min(source.len()))
    };
    let mut snippet = String::new();
    let mut units = 0;
    if start > 0 {
        snippet.push('…');
        units += 1;
    }
    let mut highlight: Option<SearchDisplayMatch> = None;
    let mut append = |character: char, authored: Range<usize>| {
        let from = units;
        snippet.push(character);
        units += character.len_utf16();
        if authored.start < matched.end && matched.start < authored.end {
            highlight
                .get_or_insert(SearchDisplayMatch { from, to: units })
                .to = units;
        }
    };
    let mut whitespace = None;
    let mut has_text = false;
    for (offset, character) in source[start..end].char_indices() {
        let at = start + offset;
        if character.is_whitespace() {
            whitespace.get_or_insert(at);
            continue;
        }
        if let Some(first) = whitespace.take() {
            if has_text {
                append(' ', first..at);
            }
        }
        append(character, at..at + character.len_utf8());
        has_text = true;
    }
    if end < source.len() {
        snippet.push('…');
    }
    if snippet.is_empty() {
        snippet = "（空笔记）".to_string();
    }
    (snippet, highlight)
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
pub fn invalidate(partition: &str) {
    if let Some(slot) = cache()
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .get(partition)
    {
        slot.invalidated.store(true, Ordering::Release);
    }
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

    fn partition() -> String {
        crate::services::storage::workspace_partition("test-workspace")
    }

    fn query(
        data_dir: &Path,
        root: &WorkspaceRoot,
        key: &str,
        query: &str,
        folder: Option<&str>,
        limit: Option<u32>,
    ) -> Result<Vec<SearchHit>, AppError> {
        super::query(
            data_dir,
            root,
            key,
            query,
            folder,
            limit,
            SearchOptions::default(),
        )
    }

    #[test]
    fn refresh_reuses_unchanged_text_but_drops_deleted_and_renamed_paths() {
        let (workspace, data, root) = setup();
        let key = crate::services::storage::workspace_partition("refresh-reuse-test");
        let old = workspace.path().join("原名.md");
        let keep = workspace.path().join("保留.md");
        fs::write(&old, "重复关键词").unwrap();
        fs::write(&keep, "重复关键词").unwrap();
        assert_eq!(
            query(data.path(), &root, &key, "关键词", None, None)
                .unwrap()
                .len(),
            2
        );
        fs::rename(&old, workspace.path().join("改名.md")).unwrap();
        invalidate(&key);
        let reused = with_index(data.path(), &root, &key, |index| {
            index
                .entries
                .iter()
                .any(|item| item.relative_path == "保留.md" && item.lowered.get().is_some())
        })
        .unwrap();
        assert!(
            reused,
            "the cached lowercase text should survive a sibling rename"
        );
        let hits = query(data.path(), &root, &key, "关键词", None, None).unwrap();
        assert!(hits.iter().any(|h| h.relative_path == "改名.md"));
        assert!(!hits.iter().any(|h| h.relative_path == "原名.md"));
        fs::remove_file(&keep).unwrap();
        invalidate(&key);
        assert_eq!(
            query(data.path(), &root, &key, "关键词", None, None)
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn index_order_is_stable_across_title_and_body_pages_and_rebuilds() {
        let (workspace, data, root) = setup();
        let key = partition();
        let stamp = std::time::SystemTime::now() - Duration::from_secs(5);
        let rows = [
            ("B/alpha.md", "查询"),
            ("A/ALPHA.md", "查询"),
            ("Z/z.md", "查询"),
            ("甲/查询.md", "Title"),
            ("甲/b-查询.md", "查询"),
        ];
        for (name, text) in rows {
            let target = workspace.path().join(name);
            fs::create_dir_all(target.parent().unwrap()).unwrap();
            fs::write(&target, text).unwrap();
            fs::OpenOptions::new()
                .write(true)
                .open(target)
                .unwrap()
                .set_modified(stamp)
                .unwrap();
        }
        let page = |offset, body_only, regexp| {
            super::query(
                data.path(),
                &root,
                &key,
                "查询",
                None,
                Some(3),
                SearchOptions {
                    offset,
                    body_only,
                    regexp,
                    ..Default::default()
                },
            )
            .unwrap()
            .into_iter()
            .map(|hit| hit.relative_path)
            .collect::<Vec<_>>()
        };
        for regex in [false, true] {
            assert_eq!(
                page(0, false, regex),
                ["甲/b-查询.md", "甲/查询.md", "A/ALPHA.md"]
            );
            assert_eq!(page(3, false, regex), ["B/alpha.md", "Z/z.md"]);
            assert_eq!(
                page(0, true, regex),
                ["A/ALPHA.md", "B/alpha.md", "甲/b-查询.md"]
            );
            assert_eq!(page(3, true, regex), ["Z/z.md"]);
            rebuild(data.path(), &root, &key).unwrap();
        }
        let cached = OnceLock::new();
        assert_eq!(folded("无大小写变化", &cached), "无大小写变化");
        assert_eq!(cached.get(), Some(&None));
        let latin = OnceLock::new();
        assert_eq!(folded("Straße", &latin), "straße");
        assert_eq!(latin.get().unwrap().as_deref(), Some("straße"));
    }

    #[test]
    fn body_search_filters_before_limiting_and_pages_are_disjoint() {
        let (workspace, data, root) = setup();
        let key = partition();
        for i in 0..201 {
            fs::write(
                workspace.path().join(format!("蓝桥交付{i:03}.md")),
                "无关正文",
            )
            .unwrap();
        }
        fs::write(workspace.path().join("答案.md"), "正文包含蓝桥交付").unwrap();
        let run = |limit, offset, body_only| {
            super::query(
                data.path(),
                &root,
                &key,
                "蓝桥交付",
                None,
                Some(limit),
                SearchOptions {
                    body_only,
                    offset,
                    ..Default::default()
                },
            )
            .unwrap()
        };
        for limit in [49, 50, 80, 81, 200] {
            let hits = run(limit, 0, true);
            assert_eq!(hits.len(), 1);
            assert_eq!(hits[0].relative_path, "答案.md");
            assert_eq!(hits[0].content_match.as_ref().unwrap().text, "蓝桥交付");
        }
        let mut all = run(200, 0, false);
        assert_eq!(all.len(), 200);
        all.extend(run(200, 200, false));
        assert_eq!(all.len(), 202);
        assert_eq!(
            all.iter()
                .map(|hit| &hit.relative_path)
                .collect::<std::collections::HashSet<_>>()
                .len(),
            202
        );
        assert!(run(50, 202, false).is_empty());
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

        let hits =
            query(data.path(), &root, &partition(), "中文全文", None, None).expect("搜索正文");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].relative_path, "工作/周报.md");
        assert!(hits[0].snippet.contains("中文全文"));
        assert!(!hits[0].match_in_title);

        let title_hits =
            query(data.path(), &root, &partition(), "周报", None, None).expect("搜索标题");
        assert_eq!(title_hits.len(), 1);
        assert!(title_hits[0].match_in_title);
        assert_eq!(title_hits[0].content_match.as_ref().unwrap().text, "周报");
    }

    #[test]
    fn result_uses_authored_first_match_and_editor_utf16_offsets() {
        let (workspace, data, root) = setup();
        let prefix = "\u{feff}# Heading\r\n😄 First\rSecond\r\nFound ";
        fs::write(
            workspace.path().join("report.md"),
            format!("{prefix}MiXeD Case\r\nAnd another mixed case"),
        )
        .unwrap();
        let hits = query(data.path(), &root, &partition(), "mixed case", None, None).unwrap();
        assert_eq!(hits.len(), 1);
        let match_position = hits[0].content_match.as_ref().unwrap();
        let before = "\u{feff}# Heading\n😄 First\nSecond\nFound ";
        assert_eq!(match_position.from, before.encode_utf16().count());
        assert_eq!(match_position.to - match_position.from, 10);
        assert_eq!(match_position.text, "MiXeD Case");
        assert!(hits[0].snippet.contains("Found MiXeD Case"));
        assert!(hits[0].snippet.contains("And another mixed case"));
        let json = serde_json::to_value(&hits[0]).unwrap();
        assert_eq!(
            json["contentMatch"],
            serde_json::json!({
                "from": match_position.from,
                "to": match_position.to,
                "text": "MiXeD Case",
            }),
        );
    }

    #[test]
    fn preserves_literal_case_folding_and_maps_expanded_or_shorter_unicode_scalars() {
        let (workspace, data, root) = setup();
        let source = "😄 前İz KELVIN needle.* ΟΣ 后";
        fs::write(workspace.path().join("unicode.md"), source).unwrap();
        for (keyword, authored) in [
            ("i", "İ"),
            ("\u{307}z", "İz"),
            ("kelvin", "KELVIN"),
            ("needle.*", "needle.*"),
            ("ος", "ΟΣ"),
            ("ς", "Σ"),
        ] {
            let hits = query(data.path(), &root, &partition(), keyword, None, None).unwrap();
            assert_eq!(hits.len(), 1, "{keyword:?}");
            let position = hits[0].content_match.as_ref().unwrap();
            let byte_start = source.find(authored).unwrap();
            assert_eq!(position.from, source[..byte_start].encode_utf16().count());
            assert_eq!(position.to - position.from, authored.encode_utf16().count());
            assert_eq!(position.text, authored);
            assert!(hits[0].snippet.contains(authored));
        }
        assert!(
            query(data.path(), &root, &partition(), "needle.+", None, None)
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn multiline_literal_keeps_exact_normalized_text_in_the_jump_range() {
        let (workspace, data, root) = setup();
        fs::write(
            workspace.path().join("mixed.md"),
            "Start only\r\nA\r\nb\rC\r\nTail",
        )
        .unwrap();
        let hits = query(data.path(), &root, &partition(), "a\r\nB\rc", None, None).unwrap();
        assert_eq!(hits.len(), 1);
        let position = hits[0].content_match.as_ref().unwrap();
        assert_eq!(position.from, "Start only\n".len());
        assert_eq!(position.to, position.from + 5);
        assert_eq!(position.text, "A\nb\nC");
        assert_eq!(hits[0].snippet, "Start only A b C Tail");
    }

    fn utf16_slice(source: &str, from: usize, to: usize) -> String {
        let wide: Vec<_> = source.encode_utf16().collect();
        String::from_utf16(&wide[from..to]).unwrap()
    }

    #[test]
    fn advanced_literal_preserves_case_regex_punctuation_and_exact_preview_intervals() {
        let (workspace, data, root) = setup();
        fs::write(
            workspace.path().join("🧪 API[1].md"),
            "🧪 api[1] wrong case\r\nAPI[1] 正确；API1 不匹配",
        )
        .unwrap();
        let options: SearchOptions = serde_json::from_str(r#"{"caseSensitive":true}"#).unwrap();
        assert!(!options.whole_word && !options.regexp);
        assert!(serde_json::from_str::<SearchOptions>(r#"{"caseSensitive":42}"#).is_err());
        let hits = super::query(
            data.path(),
            &root,
            &partition(),
            " API[1] ",
            None,
            None,
            options,
        )
        .unwrap();
        assert_eq!(hits.len(), 1);
        let hit = &hits[0];
        let serialized = serde_json::to_value(hit).unwrap();
        assert_eq!(
            serialized["titleMatch"],
            serde_json::json!({ "from": 3, "to": 9 })
        );
        let snippet = hit.snippet_match.as_ref().unwrap();
        assert_eq!(
            utf16_slice(&hit.snippet, snippet.from, snippet.to),
            "API[1]"
        );
        assert_eq!(hit.content_match.as_ref().unwrap().text, "API[1]");
        assert!(hit.snippet.contains("api[1] wrong case"));
        let legacy_hits = query(data.path(), &root, &partition(), " API[1] ", None, None).unwrap();
        let legacy = &legacy_hits[0];
        assert_eq!(legacy.content_match.as_ref().unwrap().text, "api[1]");
        assert!(legacy.title_match.is_none() && legacy.snippet_match.is_none());
    }

    #[test]
    fn whole_word_keeps_cjk_and_combining_marks_and_combines_with_regular_expressions() {
        let (workspace, data, root) = setup();
        fs::write(
            workspace.path().join("word.md"),
            "系统设置 系统，Cafe\u{301} Cafe; aAPI10, APi20, API30下一段, API40!",
        )
        .unwrap();
        let word = SearchOptions {
            whole_word: true,
            ..SearchOptions::default()
        };
        for (query, prefix, target) in [
            ("系统", "系统设置 ", "系统"),
            ("Cafe", "系统设置 系统，Cafe\u{301} ", "Cafe"),
        ] {
            let hits =
                super::query(data.path(), &root, &partition(), query, None, None, word).unwrap();
            let range = hits[0].content_match.as_ref().unwrap();
            assert_eq!(range.from, prefix.encode_utf16().count());
            assert_eq!(range.text, target);
        }
        let hits = super::query(
            data.path(),
            &root,
            &partition(),
            r"API[0-9]+",
            None,
            None,
            SearchOptions {
                case_sensitive: true,
                whole_word: true,
                regexp: true,
                ..SearchOptions::default()
            },
        )
        .unwrap();
        assert_eq!(hits[0].content_match.as_ref().unwrap().text, "API40");
    }

    #[test]
    fn advanced_regex_matches_normalized_multiline_text_and_collapsed_snippet() {
        let (workspace, data, root) = setup();
        fs::write(
            workspace.path().join("multiline.md"),
            "🧪 before\r\nBEGIN\r\n\tMiXeD 🧷\rEND\r\nafter",
        )
        .unwrap();
        let options = SearchOptions {
            regexp: true,
            ..SearchOptions::default()
        };
        let hits = super::query(
            data.path(),
            &root,
            &partition(),
            r"^begin\n.*\nend$",
            None,
            None,
            options,
        )
        .unwrap();
        assert_eq!(hits.len(), 1);
        let hit = &hits[0];
        let body = hit.content_match.as_ref().unwrap();
        assert_eq!(body.from, "🧪 before\n".encode_utf16().count());
        assert_eq!(
            body.to - body.from,
            "BEGIN\n\tMiXeD 🧷\nEND".encode_utf16().count()
        );
        assert_eq!(body.text, "BEGIN\n\tMiXeD 🧷\nEND");
        let display = hit.snippet_match.as_ref().unwrap();
        assert_eq!(
            utf16_slice(&hit.snippet, display.from, display.to),
            "BEGIN MiXeD 🧷 END"
        );
        assert!(super::query(
            data.path(),
            &root,
            &partition(),
            r"^$|^",
            None,
            None,
            options
        )
        .unwrap()
        .is_empty());
        fs::write(workspace.path().join("nonzero.md"), "START-END").unwrap();
        invalidate(&partition());
        assert!(super::query(
            data.path(),
            &root,
            &partition(),
            r"^|END",
            None,
            None,
            options
        )
        .unwrap()
        .iter()
        .any(|hit| hit
            .content_match
            .as_ref()
            .is_some_and(|target| target.text == "END")));
    }

    #[test]
    fn validates_regex_diagnostics_and_bounds_query_matches_and_snippets() {
        let (workspace, data, root) = setup();
        let options = SearchOptions {
            regexp: true,
            ..SearchOptions::default()
        };
        for (invalid, reason) in [("(", "未闭合"), ("x(?=y)", "前瞻"), (r"(x)\1", "反向引用")]
        {
            let error = super::query(
                data.path(),
                &root,
                &partition(),
                invalid,
                None,
                None,
                options,
            )
            .unwrap_err();
            assert_eq!(error.code, ErrorCode::InvalidArgument);
            assert!(error.message.contains(reason), "{error:?}");
        }
        assert_eq!(
            Matcher::new(&"x".repeat(MAX_EXPRESSION_BYTES + 1), options)
                .err()
                .unwrap()
                .code,
            ErrorCode::InvalidArgument
        );
        let text = format!("S{}E after", "🧪".repeat(1024));
        fs::write(workspace.path().join("bounds.md"), &text).unwrap();
        let hits = super::query(
            data.path(),
            &root,
            &partition(),
            r"S[^\s]+E",
            None,
            Some(1),
            options,
        )
        .unwrap();
        let hit = &hits[0];
        assert_eq!(
            hit.content_match.as_ref().unwrap().text,
            text.strip_suffix(" after").unwrap()
        );
        assert!(hit.snippet.len() <= MAX_SNIPPET_MATCH_BYTES + '…'.len_utf8());
        assert!(hit.snippet.ends_with('…'));
        let display = hit.snippet_match.as_ref().unwrap();
        assert_eq!(
            utf16_slice(&hit.snippet, display.from, display.to),
            hit.snippet.trim_end_matches('…')
        );

        fs::write(
            workspace.path().join("bounds.md"),
            format!("S{}E", "x".repeat(MAX_EXACT_MATCH_BYTES)),
        )
        .unwrap();
        invalidate(&partition());
        let error = super::query(
            data.path(),
            &root,
            &partition(),
            "S.+E",
            None,
            None,
            options,
        )
        .unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidArgument);
        assert!(error.message.contains("64 KiB"));
        let pattern = Matcher::new("x*", options).unwrap();
        assert_eq!(
            pattern
                .first(&"y".repeat(MAX_REGEX_CANDIDATES + 1))
                .unwrap_err()
                .code,
            ErrorCode::InvalidArgument
        );
    }

    #[test]
    fn filters_by_folder_and_orders_title_matches_first() {
        let (workspace, data, root) = setup();
        fs::create_dir_all(workspace.path().join("甲")).expect("创建甲");
        fs::create_dir_all(workspace.path().join("乙")).expect("创建乙");
        fs::write(workspace.path().join("甲").join("计划.md"), "内容包含预算").expect("写入");
        fs::write(workspace.path().join("乙").join("预算表.md"), "其他内容").expect("写入");

        let hits = query(data.path(), &root, &partition(), "预算", Some("甲"), None)
            .expect("按文件夹搜索");
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].relative_path, "甲/计划.md");

        let all = query(data.path(), &root, &partition(), "预算", None, None).expect("全部搜索");
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].relative_path, "乙/预算表.md", "标题命中应优先");
        assert!(all[0].content_match.is_none());
        assert!(serde_json::to_value(&all[0])
            .unwrap()
            .get("contentMatch")
            .is_none());
        assert_eq!(all[1].content_match.as_ref().unwrap().text, "预算");
    }

    #[test]
    fn reindexes_after_file_change_and_corruption() {
        let (workspace, data, root) = setup();
        let key = partition();
        let path = workspace.path().join("a.md");
        fs::write(&path, "初始内容").expect("写入");
        assert_eq!(
            query(data.path(), &root, &key, "初始内容", None, None)
                .expect("首次搜索")
                .len(),
            1
        );

        std::thread::sleep(Duration::from_millis(12));
        fs::write(&path, "更新后的内容").expect("更新");
        // 应用内保存/删除会调用 invalidate；外部修改最迟在刷新间隔后的下一次查询生效。
        invalidate(&key);
        assert!(query(data.path(), &root, &key, "初始内容", None, None)
            .expect("旧词搜索")
            .is_empty());
        assert_eq!(
            query(data.path(), &root, &key, "更新后", None, None)
                .expect("新词搜索")
                .len(),
            1
        );

        // 损坏磁盘索引后，重建应恢复可用。
        let index_file = index_path(data.path(), &key);
        fs::write(&index_file, "{broken").expect("损坏索引");
        invalidate(&key);
        let rebuilt = rebuild(data.path(), &root, &key).expect("重建索引");
        assert_eq!(rebuilt, 1);
        assert_eq!(
            query(data.path(), &root, &key, "更新后", None, None)
                .expect("重建后搜索")
                .len(),
            1
        );
    }

    #[test]
    fn empty_query_and_empty_folder_return_nothing() {
        let (_workspace, data, root) = setup();
        assert!(query(data.path(), &root, &partition(), "   ", None, None)
            .expect("空查询")
            .is_empty());
        assert_eq!(
            query(
                data.path(),
                &root,
                &partition(),
                "x",
                Some("../escape"),
                None
            )
            .expect_err("非法文件夹必须失败")
            .code,
            ErrorCode::PathOutsideWorkspace
        );
    }

    /// F01：搜索索引按工作区身份分区，同一路径的新工作区不会复用旧索引文件。
    #[test]
    fn index_partitions_are_identity_scoped() {
        let (workspace, data, root) = setup();
        fs::write(workspace.path().join("a.md"), "旧工作区内容").expect("写入");
        assert_eq!(
            query(data.path(), &root, &partition(), "旧工作区", None, None)
                .expect("建立索引")
                .len(),
            1
        );
        let other = crate::services::storage::workspace_partition("other-workspace");
        assert!(index_path(data.path(), &partition()).exists());
        // 另一个身份还没有自己的索引文件，读取时不会复用前一个身份的分区。
        assert!(!index_path(data.path(), &other).exists());
        let hits = super::query(
            data.path(),
            &root,
            &other,
            "旧工作区",
            None,
            None,
            SearchOptions {
                case_sensitive: true,
                ..SearchOptions::default()
            },
        )
        .expect("其他工作区索引");
        assert_eq!(hits.len(), 1);
        assert!(index_path(data.path(), &other).exists());
        assert_ne!(
            index_path(data.path(), &partition()),
            index_path(data.path(), &other)
        );
    }
}
