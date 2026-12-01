use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::{self, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};

use chrono::{SecondsFormat, Utc};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use uuid::Uuid;

use super::ai_runtime::AiStamp;
use super::notes::{is_markdown, revision_of};
use super::wiki_model::{
    check_relative, checked_path, portable_revision, read_limited, wiki_link, wiki_relative,
    DraftDocument, ReviewBatch, ReviewDecision, ReviewEntry, SourceRef, WikiConfig, WikiDocument,
    WikiManifest, WikiRelease, WikiScan, MANIFEST_PATH, MAX_DOCUMENT_BYTES,
};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::{atomic, paths::WorkspaceRoot};

const SCHEMA_VERSION: u32 = 1;
const MAX_LOCAL_BYTES: usize = 64 * 1024 * 1024;
const MAX_MERGE_CELLS: usize = 512_000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    display: ReviewEntry,
    expected_revision: Option<String>,
    generated: Option<String>,
    base_revision: Option<String>,
    sources: Vec<SourceRef>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredBatch {
    batch_id: String,
    config: WikiConfig,
    source_directory_identity: String,
    output_directory_identity: Option<String>,
    manifest_revision: Option<String>,
    source_local_revision: String,
    source_set_revision: String,
    scope_revision: String,
    operation: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ai_approval: Option<AiWikiApproval>,
    entries: Vec<Candidate>,
}

#[derive(Serialize, Deserialize)]
pub struct AiWikiApproval {
    pub stamp: AiStamp,
    pub paths: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct StoredRelease {
    #[serde(flatten)]
    summary: WikiRelease,
    documents: Vec<WikiDocument>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    relative_path: String,
    before_revision: Option<String>,
    after: Option<String>,
    after_revision: Option<String>,
}

impl Change {
    fn new(relative_path: String, before_revision: Option<String>, after: Option<String>) -> Self {
        let after_revision = after.as_ref().map(|text| revision_of(text.as_bytes()));
        Self {
            relative_path,
            before_revision,
            after,
            after_revision,
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Transaction {
    operation_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    preserved_release_id: Option<String>,
    batch_id: String,
    wiki_id: String,
    source_root_relative: String,
    source_directory_identity: String,
    output_directory_identity: Option<String>,
    changes: Vec<Change>,
}

struct Approved<'a> {
    entry: &'a Candidate,
    content: Option<String>,
    follows_candidate: bool,
}

fn conflict(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::ExternalModificationConflict, message)
}

fn validate_id(id: &str) -> Result<(), AppError> {
    if Uuid::parse_str(id).is_ok_and(|parsed| parsed.hyphenated().to_string() == id) {
        Ok(())
    } else {
        Err(AppError::invalid_argument("Wiki 标识格式无效"))
    }
}

fn document_path(path: &str) -> Result<(), AppError> {
    check_relative(path)?;
    if !is_markdown(path)
        || path
            .split('/')
            .any(|part| part.starts_with('.') || part.eq_ignore_ascii_case("metadata"))
    {
        return Err(AppError::invalid_argument("Wiki 文档路径无效"));
    }
    Ok(())
}

fn digest_segment(revision: &str) -> Result<&str, AppError> {
    revision
        .strip_prefix("wiki-v1:")
        .filter(|digest| {
            digest.len() == 64
                && digest
                    .bytes()
                    .all(|v| v.is_ascii_hexdigit() && !v.is_ascii_uppercase())
        })
        .ok_or_else(|| conflict("Wiki 快照摘要无效"))
}

fn blob_path(group: &str, revision: &str) -> Result<String, AppError> {
    Ok(format!("metadata/{group}/{}.md", digest_segment(revision)?))
}

fn release_path(id: &str) -> Result<String, AppError> {
    validate_id(id)?;
    Ok(format!("metadata/versions/{id}.json"))
}

fn decode<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, AppError> {
    serde_json::from_slice(bytes).map_err(|_| conflict("Wiki 记录已损坏或包含未解决的合并冲突"))
}

fn encode<T: Serialize>(value: &T) -> Result<String, AppError> {
    serde_json::to_string_pretty(value).map_err(|_| AppError::internal("无法编码 Wiki 记录"))
}

fn local_path(local: &Path, group: &str, id: &str) -> Result<PathBuf, AppError> {
    validate_id(id)?;
    let dir = local.join(group);
    match fs::symlink_metadata(&dir) {
        Ok(meta) if !meta.is_dir() || wiki_link(&meta) => {
            return Err(AppError::invalid_argument("Wiki 本机目录不可用"));
        }
        Ok(_) => (),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }
    let path = dir.join(format!("{id}.json"));
    match fs::symlink_metadata(&path) {
        Ok(meta) if !meta.is_file() || wiki_link(&meta) => {
            return Err(AppError::invalid_argument("Wiki 本机记录不可用"));
        }
        Ok(_) => (),
        Err(error) if error.kind() == io::ErrorKind::NotFound => (),
        Err(error) => return Err(error.into()),
    }
    Ok(path)
}

fn read_local(path: &Path) -> Result<Vec<u8>, AppError> {
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(MAX_LOCAL_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_LOCAL_BYTES {
        return Err(AppError::invalid_argument(
            "Wiki 候选批次超出本机上限，请缩小范围",
        ));
    }
    Ok(bytes)
}

fn write_local(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    if bytes.len() > MAX_LOCAL_BYTES {
        return Err(AppError::invalid_argument(
            "Wiki 候选批次超出本机上限，请缩小范围",
        ));
    }
    atomic::write_atomic(path, bytes)
}

fn read_optional(root: &WorkspaceRoot, relative: &str) -> Result<Option<Vec<u8>>, AppError> {
    let path = checked_path(root, relative, true)?;
    match fs::symlink_metadata(&path) {
        Ok(_) => read_limited(&path).map(Some),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn read_text(bytes: Vec<u8>) -> Result<String, AppError> {
    String::from_utf8(bytes).map_err(|_| conflict("Wiki 文档不是可审阅的 UTF-8 Markdown"))
}

fn validate_source(source: &SourceRef) -> Result<(), AppError> {
    let relative = &source.relative_path;
    check_relative(relative)?;
    digest_segment(&source.source_revision)?;
    if !is_markdown(relative)
        || relative.split('/').any(|part| {
            matches!(
                part.to_ascii_lowercase().as_str(),
                ".git" | ".quicknote" | ".quicknote-internal"
            )
        })
    {
        return Err(conflict("Wiki 来源路径不可用"));
    }
    match source.kind.as_str() {
        "note"
            if source.child_wiki_id.is_none()
                && !relative
                    .split('/')
                    .any(|part| part.eq_ignore_ascii_case(".quicknote-wiki")) =>
        {
            Ok(())
        }
        "child_summary"
            if relative.ends_with("/.quicknote-wiki/OVERVIEW.md")
                && relative
                    .split('/')
                    .filter(|part| part.eq_ignore_ascii_case(".quicknote-wiki"))
                    .count()
                    == 1 =>
        {
            validate_id(source.child_wiki_id.as_deref().unwrap_or_default())
        }
        _ => Err(conflict("Wiki 来源类型与路径不匹配")),
    }
}

fn validate_documents(documents: &[WikiDocument]) -> Result<(), AppError> {
    let mut paths = BTreeSet::new();
    let mut ids = BTreeSet::new();
    for doc in documents {
        document_path(&doc.relative_path)?;
        validate_id(&doc.document_id)?;
        validate_id(&doc.last_release_id)?;
        digest_segment(&doc.published_revision)?;
        if let Some(base) = &doc.generated_base_revision {
            digest_segment(base)?;
        }
        if !paths.insert(doc.relative_path.to_lowercase()) || !ids.insert(&doc.document_id) {
            return Err(conflict("Wiki 清单包含重复文档"));
        }
        for source in &doc.sources {
            validate_source(source)?;
        }
    }
    Ok(())
}

fn validate_manifest(manifest: &WikiManifest, source_root: &str) -> Result<(), AppError> {
    if manifest.schema_version != SCHEMA_VERSION || manifest.source_root_relative != source_root {
        return Err(conflict("Wiki 清单版本或来源目录不匹配"));
    }
    validate_id(&manifest.wiki_id)?;
    validate_id(&manifest.release_revision)?;
    validate_documents(&manifest.documents)
}

fn manifest_snapshot(
    root: &WorkspaceRoot,
    source_root: &str,
) -> Result<(Option<WikiManifest>, Option<String>), AppError> {
    let Some(bytes) = read_optional(root, &wiki_relative(source_root, MANIFEST_PATH))? else {
        return Ok((None, None));
    };
    let manifest: WikiManifest = decode(&bytes)?;
    validate_manifest(&manifest, source_root)?;
    Ok((Some(manifest), Some(revision_of(&bytes))))
}

pub fn load_manifest(
    root: &WorkspaceRoot,
    source_root: &str,
) -> Result<Option<WikiManifest>, AppError> {
    manifest_snapshot(root, source_root).map(|(manifest, _)| manifest)
}

pub fn has_pending(local: &Path, config: &WikiConfig) -> Result<bool, AppError> {
    Ok(local_path(local, "pending", &config.wiki_id)?.try_exists()?)
}

pub fn has_any_pending(local: &Path) -> Result<bool, AppError> {
    let dir = local.join("pending");
    match fs::symlink_metadata(&dir) {
        Ok(meta) if !meta.is_dir() || wiki_link(&meta) => {
            return Err(AppError::invalid_argument("Wiki 本机发布目录不可用"));
        }
        Ok(_) => (),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    }
    // 原子写入留下的隐藏暂存文件尚未开始更改工作区。
    for item in fs::read_dir(dir)? {
        if item?.path().extension().is_some_and(|ext| ext == "json") {
            return Ok(true);
        }
    }
    Ok(false)
}

fn ensure_idle(local: &Path, config: &WikiConfig) -> Result<(), AppError> {
    if has_pending(local, config)? {
        Err(conflict("Wiki 有未完成的发布，请先执行恢复"))
    } else {
        Ok(())
    }
}

fn source_identity(root: &WorkspaceRoot, config: &WikiConfig) -> Result<String, AppError> {
    stable_directory_identity(&checked_path(root, &config.source_root_relative, false)?)
}

fn output_identity(root: &WorkspaceRoot, config: &WikiConfig) -> Result<Option<String>, AppError> {
    let path = checked_path(root, &wiki_relative(&config.source_root_relative, ""), true)?;
    if path.try_exists()? {
        stable_directory_identity(&path).map(Some)
    } else {
        Ok(None)
    }
}

#[cfg(windows)]
fn stable_directory_identity(path: &Path) -> Result<String, AppError> {
    crate::filesystem::paths::directory_identity(path)
}

#[cfg(unix)]
fn stable_directory_identity(path: &Path) -> Result<String, AppError> {
    use std::os::unix::fs::MetadataExt;

    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() {
        return Err(AppError::invalid_argument("Wiki 发布路径不是目录"));
    }
    // ctime 随目录内容改变，不能用作发布期间的物理身份。
    Ok(format!(
        "{}|{}:{}:{:?}",
        path.display(),
        metadata.dev(),
        metadata.ino(),
        metadata.created().ok()
    ))
}

fn read_blob(
    root: &WorkspaceRoot,
    source_root: &str,
    group: &str,
    rev: &str,
) -> Result<String, AppError> {
    let relative = wiki_relative(source_root, &blob_path(group, rev)?);
    let bytes =
        read_optional(root, &relative)?.ok_or_else(|| conflict("Wiki 历史或生成基底缺失"))?;
    if portable_revision(&bytes) != rev {
        return Err(conflict("Wiki 历史或生成基底校验失败"));
    }
    read_text(bytes)
}

fn normalized(text: &str) -> String {
    text.strip_prefix('\u{feff}')
        .unwrap_or(text)
        .replace("\r\n", "\n")
}

#[derive(PartialEq, Eq)]
struct Edit<'a> {
    start: usize,
    end: usize,
    lines: &'a [&'a str],
}

fn changed_span<'a>(base: &[&str], updated: &'a [&'a str]) -> Edit<'a> {
    let head = base
        .iter()
        .zip(updated)
        .take_while(|(left, right)| left == right)
        .count();
    let tail = base
        .iter()
        .rev()
        .zip(updated.iter().rev())
        .take_while(|(left, right)| left == right)
        .count();
    // 重复行可能同时出现在公共头尾。把所有可能的插入/删除位置留给对齐。
    let shortest = base.len().min(updated.len());
    let start = head.min(shortest - tail);
    let tail = tail.min(shortest - head);
    Edit {
        start,
        end: base.len() - tail,
        lines: &updated[start..updated.len() - tail],
    }
}

#[derive(Clone, Copy, Default)]
struct Match {
    count: usize,
    first: usize,
    ambiguous: bool,
}

impl Match {
    fn best(mut self, other: Self) -> Self {
        if other.count > self.count {
            return other;
        }
        if other.count == self.count && self.count != 0 {
            // 插入和删除的执行顺序不重要，只看能否到达两个不同的匹配锚点。
            self.ambiguous |= other.ambiguous || self.first != other.first;
        }
        self
    }
}

fn line_ids<'a>(ids: &mut HashMap<&'a str, usize>, lines: &[&'a str]) -> Vec<usize> {
    lines
        .iter()
        .map(|&line| {
            let next = ids.len();
            *ids.entry(line).or_insert(next)
        })
        .collect()
}

fn line_anchors(base: &[&str], updated: &[&str]) -> Option<Vec<(usize, usize)>> {
    let width = updated.len() + 1;
    let cells = (base.len() + 1).checked_mul(width)?;
    if cells > MAX_MERGE_CELLS {
        return None;
    }
    // 每行只哈希一次，避免长重复行让每个对齐格反复比较原始正文。
    let mut ids = HashMap::new();
    let base = line_ids(&mut ids, base);
    let updated = line_ids(&mut ids, updated);
    let mut alignments = vec![Match::default(); cells];
    for (left, value) in base.iter().enumerate().rev() {
        for (right, candidate) in updated.iter().enumerate().rev() {
            let index = left * width + right;
            let mut best = alignments[index + width].best(alignments[index + 1]);
            if value == candidate {
                let suffix = alignments[index + width + 1];
                best = best.best(Match {
                    count: suffix.count + 1,
                    first: index + 1,
                    ambiguous: suffix.ambiguous,
                });
            }
            alignments[index] = best;
        }
    }
    let start = alignments[0];
    if start.ambiguous {
        return None;
    }
    let mut anchors = Vec::with_capacity(start.count);
    let mut next = start.first;
    while next != 0 {
        let index = next - 1;
        anchors.push((index / width, index % width));
        next = alignments[index + width + 1].first;
    }
    Some(anchors)
}

fn changed_hunks<'a>(base: &[&str], updated: &'a [&'a str]) -> Vec<Edit<'a>> {
    let span = changed_span(base, updated);
    let old = &base[span.start..span.end];
    let new = span.lines;
    let Some(anchors) = line_anchors(old, new) else {
        // 无法可靠细分时仍能用整个变化区间保护原稿和另一侧的改动。
        return vec![span];
    };
    let mut edits = Vec::new();
    let (mut previous_old, mut previous_new) = (0, 0);
    for (left, right) in anchors.into_iter().chain([(old.len(), new.len())]) {
        if left > previous_old || right > previous_new {
            edits.push(Edit {
                start: span.start + previous_old,
                end: span.start + left,
                lines: &new[previous_new..right],
            });
        }
        (previous_old, previous_new) = (left + 1, right + 1);
    }
    edits
}

/// 对齐后合并多个不重叠的行块。重叠的改动与插入边界需要用户审阅。
fn merge_non_overlapping(base: &str, human: &str, generated: &str) -> Option<String> {
    let base = normalized(base);
    let clean_human = normalized(human);
    let clean_generated = normalized(generated);
    if clean_human == base {
        return Some(generated.to_string());
    }
    if clean_generated == base || clean_human == clean_generated {
        return Some(human.to_string());
    }
    let base: Vec<_> = base.split_inclusive('\n').collect();
    let human: Vec<_> = clean_human.split_inclusive('\n').collect();
    let generated: Vec<_> = clean_generated.split_inclusive('\n').collect();
    let mut edits = changed_hunks(&base, &human);
    edits.extend(changed_hunks(&base, &generated));
    edits.sort_unstable_by_key(|edit| (edit.start, edit.end));
    let mut merged = String::new();
    let mut previous = None::<Edit<'_>>;
    for edit in edits {
        let end = if let Some(last) = &previous {
            if *last == edit {
                continue;
            }
            if last.start == edit.start
                || last.end > edit.start
                || (last.end == edit.start && edit.start == edit.end)
            {
                return None;
            }
            last.end
        } else {
            0
        };
        merged.extend(base[end..edit.start].iter().copied());
        merged.extend(edit.lines.iter().copied());
        previous = Some(edit);
    }
    let end = previous.map_or(0, |last| last.end);
    merged.extend(base[end..].iter().copied());
    Some(merged)
}

fn generated_candidate(
    root: &WorkspaceRoot,
    config: &WikiConfig,
    previous: Option<&WikiDocument>,
    relative_path: String,
    draft: Option<DraftDocument>,
) -> Result<Candidate, AppError> {
    document_path(&relative_path)?;
    let relative = wiki_relative(&config.source_root_relative, &relative_path);
    let before = read_optional(root, &relative)?.map(read_text).transpose()?;
    let expected_revision = before.as_ref().map(|text| revision_of(text.as_bytes()));
    let (generated, sources) = draft
        .map(|draft| (Some(draft.content), draft.sources))
        .unwrap_or_default();
    let base_revision = generated
        .as_ref()
        .map(|text| portable_revision(text.as_bytes()));
    let mut after = generated.clone();
    let reason = match (&before, &generated, previous) {
        (Some(_), Some(_), None) => {
            Some("目标同名 Markdown 由用户管理，请选择保留或明确解决冲突".to_string())
        }
        (None, Some(_), Some(_)) => {
            Some("已发布文档被移走或删除，请明确确认是否重新创建".to_string())
        }
        (Some(human), Some(new), Some(old)) => {
            match old
                .generated_base_revision
                .as_deref()
                .and_then(|id| read_blob(root, &config.source_root_relative, "bases", id).ok())
                .and_then(|base| merge_non_overlapping(&base, human, new))
            {
                Some(merged) => {
                    after = Some(merged);
                    None
                }
                None => Some("生成基底缺失或修改重叠，请查看 Diff 后保留、替换或编辑".to_string()),
            }
        }
        (Some(human), None, Some(old))
            if old.generated_base_revision.as_deref()
                != Some(portable_revision(human.as_bytes()).as_str()) =>
        {
            Some("生成器不再包含此文档，但磁盘有人工内容，请确认是否删除".to_string())
        }
        _ => None,
    };
    Ok(Candidate {
        display: ReviewEntry {
            relative_path,
            before,
            after,
            conflict: reason.is_some(),
            reason,
        },
        expected_revision,
        generated,
        base_revision,
        sources,
    })
}

fn persist_batch(local: &Path, batch: StoredBatch) -> Result<ReviewBatch, AppError> {
    let path = local_path(local, "reviews", &batch.batch_id)?;
    let value = encode(&batch)?;
    write_local(&path, value.as_bytes())?;
    Ok(ReviewBatch {
        batch_id: batch.batch_id,
        source_root_relative: batch.config.source_root_relative,
        review_revision: revision_of(value.as_bytes()),
        entries: batch
            .entries
            .into_iter()
            .map(|entry| entry.display)
            .collect(),
        operation: batch.operation,
    })
}

fn batch(
    root: &WorkspaceRoot,
    config: &WikiConfig,
    scan: &WikiScan,
    manifest_revision: Option<String>,
    operation: &str,
    entries: Vec<Candidate>,
) -> Result<StoredBatch, AppError> {
    Ok(StoredBatch {
        batch_id: Uuid::new_v4().to_string(),
        config: config.clone(),
        source_directory_identity: source_identity(root, config)?,
        output_directory_identity: output_identity(root, config)?,
        manifest_revision,
        source_local_revision: scan.local_revision.clone(),
        source_set_revision: scan.source_set_revision.clone(),
        scope_revision: scan.scope_revision.clone(),
        operation: operation.to_string(),
        ai_approval: None,
        entries,
    })
}

fn current_snapshot(
    root: &WorkspaceRoot,
    config: &WikiConfig,
) -> Result<(Option<WikiManifest>, Option<String>), AppError> {
    let snapshot = manifest_snapshot(root, &config.source_root_relative)?;
    if snapshot
        .0
        .as_ref()
        .is_some_and(|manifest| manifest.wiki_id != config.wiki_id)
    {
        return Err(conflict("Wiki 身份已变化，请重新载入"));
    }
    Ok(snapshot)
}

pub fn preview(
    root: &WorkspaceRoot,
    local: &Path,
    config: &WikiConfig,
    scan: &WikiScan,
    drafts: Vec<DraftDocument>,
) -> Result<ReviewBatch, AppError> {
    preview_candidates(root, local, config, scan, drafts, None)
}

pub fn preview_ai(
    root: &WorkspaceRoot,
    local: &Path,
    config: &WikiConfig,
    scan: &WikiScan,
    drafts: Vec<DraftDocument>,
    approval: AiWikiApproval,
) -> Result<ReviewBatch, AppError> {
    preview_candidates(root, local, config, scan, drafts, Some(approval))
}

fn preview_candidates(
    root: &WorkspaceRoot,
    local: &Path,
    config: &WikiConfig,
    scan: &WikiScan,
    drafts: Vec<DraftDocument>,
    ai_approval: Option<AiWikiApproval>,
) -> Result<ReviewBatch, AppError> {
    ensure_idle(local, config)?;
    let (current, revision) = current_snapshot(root, config)?;
    let previous: BTreeMap<_, _> = current
        .iter()
        .flat_map(|manifest| &manifest.documents)
        .map(|doc| (doc.relative_path.clone(), doc))
        .collect();
    let mut seen = BTreeSet::new();
    let mut entries = Vec::new();
    let mut unchanged = None;
    for draft in drafts {
        let path = draft.relative_path.clone();
        if draft.content.len() > MAX_DOCUMENT_BYTES
            || !seen.insert(path.to_lowercase())
            || previous
                .keys()
                .any(|old| old != &path && old.to_lowercase() == path.to_lowercase())
        {
            return Err(AppError::invalid_argument("Wiki 候选文档超限或路径重复"));
        }
        let old = previous.get(&path).copied();
        let entry = generated_candidate(root, config, old, path, Some(draft))?;
        let identical = old.is_some_and(|doc| {
            !entry.display.conflict
                && entry.display.before == entry.display.after
                && entry.display.before.as_ref().is_some_and(|text| {
                    portable_revision(text.as_bytes()) == doc.published_revision
                })
                && entry.base_revision == doc.generated_base_revision
                && entry.sources == doc.sources
        });
        if identical {
            unchanged.get_or_insert(entry);
        } else {
            entries.push(entry);
        }
    }
    if ai_approval.is_none() {
        for (path, doc) in previous {
            if !seen.contains(&path.to_lowercase()) {
                entries.push(generated_candidate(root, config, Some(doc), path, None)?);
            }
        }
    }
    if entries.is_empty()
        && current.is_some_and(|manifest| {
            manifest.scope_revision != scan.scope_revision
                || manifest.source_set_revision != scan.source_set_revision
        })
    {
        entries.extend(unchanged);
    }
    let mut prepared = batch(root, config, scan, revision, "generate", entries)?;
    prepared.ai_approval = ai_approval;
    persist_batch(local, prepared)
}

pub fn approval_scope(
    local: &Path,
    batch_id: &str,
    expected_review_revision: &str,
) -> Result<Option<AiWikiApproval>, AppError> {
    let path = local_path(local, "reviews", batch_id)?;
    if !path.try_exists()? {
        return Err(conflict("Wiki 预览已取消或使用，请重新生成"));
    }
    let bytes = read_local(&path)?;
    if revision_of(&bytes) != expected_review_revision {
        return Err(conflict("Wiki 预览已变化，请重新生成"));
    }
    let stored: StoredBatch = decode(&bytes)?;
    Ok(stored.ai_approval)
}

fn read_release(
    root: &WorkspaceRoot,
    config: &WikiConfig,
    id: &str,
) -> Result<StoredRelease, AppError> {
    let path = wiki_relative(&config.source_root_relative, &release_path(id)?);
    let content = read_optional(root, &path)?.ok_or_else(|| conflict("Wiki 历史版本不存在"))?;
    let data: StoredRelease = decode(&content)?;
    validate_release(&data, id)?;
    Ok(data)
}

pub(super) fn verify_published_document(
    root: &WorkspaceRoot,
    config: &WikiConfig,
    release_id: &str,
    document: &WikiDocument,
) -> Result<(), AppError> {
    let release = read_release(root, config, release_id)?;
    if !release.documents.iter().any(|published| {
        published.relative_path == document.relative_path
            && published.document_id == document.document_id
            && published.published_revision == document.published_revision
            && published.last_release_id == document.last_release_id
    }) {
        return Err(conflict("Wiki 文档与当前发布记录不一致"));
    }
    read_blob(
        root,
        &config.source_root_relative,
        "versions",
        &document.published_revision,
    )?;
    Ok(())
}

fn validate_release(data: &StoredRelease, id: &str) -> Result<(), AppError> {
    if data.summary.release_id != id {
        return Err(conflict("Wiki 历史版本标识不匹配"));
    }
    if let Some(parent) = &data.summary.parent_release_id {
        validate_id(parent)?;
    }
    validate_documents(&data.documents)?;
    let versions: BTreeMap<_, _> = data
        .documents
        .iter()
        .map(|document| {
            (
                document.relative_path.clone(),
                document.published_revision.clone(),
            )
        })
        .collect();
    if data.summary.target_revisions != versions || data.summary.snapshot_refs != versions {
        return Err(conflict("Wiki 历史版本的文档索引不一致"));
    }
    Ok(())
}

pub fn history(root: &WorkspaceRoot, config: &WikiConfig) -> Result<Vec<WikiRelease>, AppError> {
    let Some(current) = load_manifest(root, &config.source_root_relative)? else {
        return Ok(Vec::new());
    };
    if current.wiki_id != config.wiki_id {
        return Err(conflict("Wiki 身份已变化，请重新载入"));
    }
    let mut next = Some(current.release_revision);
    let mut visited = BTreeSet::new();
    let mut releases = Vec::new();
    while let Some(id) = next {
        if !visited.insert(id.clone()) {
            return Err(conflict("Wiki 历史版本链包含循环"));
        }
        let data = read_release(root, config, &id)?;
        next = data.summary.parent_release_id.clone();
        releases.push(data.summary);
    }
    Ok(releases)
}

pub fn preview_restore(
    root: &WorkspaceRoot,
    local: &Path,
    config: &WikiConfig,
    scan: &WikiScan,
    release_id: &str,
) -> Result<ReviewBatch, AppError> {
    ensure_idle(local, config)?;
    let (current, revision) = current_snapshot(root, config)?;
    if !history(root, config)?
        .iter()
        .any(|entry| entry.release_id == release_id)
    {
        return Err(conflict("所选版本不属于当前 Wiki 发布历史"));
    }
    let restored = read_release(root, config, release_id)?;
    let mut entries = Vec::new();
    let mut old_paths = BTreeSet::new();
    for doc in restored.documents {
        old_paths.insert(doc.relative_path.to_lowercase());
        let before = read_optional(
            root,
            &wiki_relative(&config.source_root_relative, &doc.relative_path),
        )?
        .map(read_text)
        .transpose()?;
        let expected_revision = before.as_ref().map(|text| revision_of(text.as_bytes()));
        let after = read_blob(
            root,
            &config.source_root_relative,
            "versions",
            &doc.published_revision,
        )?;
        let reason = before.as_ref().and_then(|text| {
            let current_document = current.as_ref().and_then(|manifest| {
                manifest
                    .documents
                    .iter()
                    .find(|entry| entry.relative_path == doc.relative_path)
            });
            current_document
                .is_none_or(|entry| entry.published_revision != portable_revision(text.as_bytes()))
                .then_some("此文件含未发布的人工内容。替换前会在历史中保留原内容".to_string())
        });
        entries.push(Candidate {
            display: ReviewEntry {
                relative_path: doc.relative_path,
                before,
                after: Some(after),
                conflict: reason.is_some(),
                reason,
            },
            expected_revision,
            generated: None,
            base_revision: doc.generated_base_revision,
            sources: doc.sources,
        });
    }
    for document in current.iter().flat_map(|manifest| &manifest.documents) {
        if !old_paths.contains(&document.relative_path.to_lowercase()) {
            let mut entry = generated_candidate(
                root,
                config,
                Some(document),
                document.relative_path.clone(),
                None,
            )?;
            if entry.display.before.as_ref().is_some_and(|text| {
                portable_revision(text.as_bytes()) != document.published_revision
            }) {
                entry.display.conflict = true;
                entry.display.reason =
                    Some("所选版本没有此文件。确认删除前会在历史中保留人工内容".into());
            }
            entries.push(entry);
        }
    }
    let mut stored = batch(root, config, scan, revision, "restore", entries)?;
    stored.source_set_revision = restored.summary.source_set_revision;
    persist_batch(local, stored)
}

fn add_blob(
    root: &WorkspaceRoot,
    config: &WikiConfig,
    group: &str,
    text: &str,
    writes: &mut BTreeMap<String, Change>,
) -> Result<String, AppError> {
    let text = normalized(text);
    let revision = portable_revision(text.as_bytes());
    let relative = wiki_relative(&config.source_root_relative, &blob_path(group, &revision)?);
    if let Some(existing) = read_optional(root, &relative)? {
        if portable_revision(&existing) != revision {
            return Err(conflict("Wiki 内容寻址快照校验失败"));
        }
    } else {
        writes
            .entry(relative.clone())
            .or_insert_with(|| Change::new(relative, None, Some(text)));
    }
    Ok(revision)
}

fn approved(
    batch: &StoredBatch,
    decisions: Vec<ReviewDecision>,
) -> Result<Vec<Approved<'_>>, AppError> {
    let mut seen = BTreeSet::new();
    let mut selected = Vec::new();
    for decision in decisions {
        if !seen.insert(decision.relative_path.clone()) {
            return Err(AppError::invalid_argument("同一 Wiki 文档有重复的审阅决策"));
        }
        let entry = batch
            .entries
            .iter()
            .find(|entry| entry.display.relative_path == decision.relative_path)
            .ok_or_else(|| AppError::invalid_argument("审阅决策不属于当前 Wiki 预览"))?;
        let text = match decision.action.as_str() {
            "reject" | "keep" => continue,
            "accept" if !entry.display.conflict => entry.display.after.clone(),
            "accept" => return Err(conflict("有冲突的 Wiki 候选需要明确解决")),
            "replace" => entry.display.after.clone(),
            "edit" => Some(
                decision
                    .content
                    .ok_or_else(|| AppError::invalid_argument("缺少人工编辑内容"))?,
            ),
            _ => return Err(AppError::invalid_argument("未知的 Wiki 审阅操作")),
        };
        if text
            .as_ref()
            .is_some_and(|body| body.len() > MAX_DOCUMENT_BYTES)
        {
            return Err(AppError::invalid_argument("批准的 Wiki 文档超过大小上限"));
        }
        let follows_candidate = text == entry.display.after;
        selected.push(Approved {
            entry,
            content: text,
            follows_candidate,
        });
    }
    if selected.is_empty() {
        return Err(AppError::invalid_argument("请至少明确批准一篇 Wiki 文档"));
    }
    Ok(selected)
}

fn stage_release(
    config: &WikiConfig,
    release_id: &str,
    parent_release_id: Option<String>,
    source_set_revision: String,
    documents: Vec<WikiDocument>,
) -> Result<Change, AppError> {
    let versions: BTreeMap<_, _> = documents
        .iter()
        .map(|doc| (doc.relative_path.clone(), doc.published_revision.clone()))
        .collect();
    let release = StoredRelease {
        summary: WikiRelease {
            release_id: release_id.to_string(),
            parent_release_id,
            target_revisions: versions.clone(),
            source_set_revision,
            published_at: Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true),
            snapshot_refs: versions,
        },
        documents,
    };
    let bytes = encode(&release)?;
    if bytes.len() > MAX_DOCUMENT_BYTES {
        return Err(AppError::invalid_argument("Wiki 历史版本超出大小上限"));
    }
    Ok(Change::new(
        wiki_relative(&config.source_root_relative, &release_path(release_id)?),
        None,
        Some(bytes),
    ))
}

fn preserve_before_restore(
    root: &WorkspaceRoot,
    config: &WikiConfig,
    current: &WikiManifest,
    approved: &[Approved<'_>],
    blobs: &mut BTreeMap<String, Change>,
) -> Result<Option<(String, Change)>, AppError> {
    let mut preserved = BTreeMap::new();
    let preservation_id = Uuid::new_v4().to_string();
    for choice in approved {
        let entry = &choice.entry.display;
        let Some(before) = &entry.before else {
            continue;
        };
        let before_revision = portable_revision(before.as_bytes());
        let path_key = entry.relative_path.to_lowercase();
        let prior = current
            .documents
            .iter()
            .find(|document| document.relative_path.to_lowercase() == path_key);
        let already_stored = prior.is_some_and(|doc| doc.published_revision == before_revision);
        let unchanged = choice
            .content
            .as_ref()
            .is_some_and(|text| portable_revision(text.as_bytes()) == before_revision);
        if already_stored || unchanged {
            continue;
        }
        let mut document = prior.cloned().unwrap_or_else(|| WikiDocument {
            document_id: Uuid::new_v4().to_string(),
            relative_path: entry.relative_path.clone(),
            published_revision: String::new(),
            generated_base_revision: None,
            sources: Vec::new(),
            last_release_id: String::new(),
        });
        document.published_revision = add_blob(root, config, "versions", before, blobs)?;
        document.last_release_id.clone_from(&preservation_id);
        preserved.insert(document.relative_path.clone(), document);
    }
    if preserved.is_empty() {
        return Ok(None);
    }
    let mut documents: BTreeMap<_, _> = current
        .documents
        .iter()
        .map(|doc| (doc.relative_path.clone(), doc.clone()))
        .collect();
    documents.extend(preserved);
    let change = stage_release(
        config,
        &preservation_id,
        Some(current.release_revision.clone()),
        current.source_set_revision.clone(),
        documents.into_values().collect(),
    )?;
    Ok(Some((preservation_id, change)))
}

fn validate_transaction(
    transaction: &Transaction,
    root: &WorkspaceRoot,
    config: &WikiConfig,
) -> Result<(), AppError> {
    validate_id(&transaction.operation_id)?;
    validate_id(&transaction.batch_id)?;
    if transaction.wiki_id != config.wiki_id
        || transaction.source_root_relative != config.source_root_relative
        || transaction.source_directory_identity != source_identity(root, config)?
    {
        return Err(conflict("Wiki 恢复对象或源目录身份已变化"));
    }
    if let Some(expected) = &transaction.output_directory_identity {
        if output_identity(root, config)?.as_ref() != Some(expected) {
            return Err(conflict("Wiki 输出目录身份已变化，保留现有内容"));
        }
    }
    let manifest_path = wiki_relative(&config.source_root_relative, MANIFEST_PATH);
    let prefix = format!("{}/", wiki_relative(&config.source_root_relative, ""));
    let mut seen = BTreeSet::new();
    let Some(last) = transaction.changes.last() else {
        return Err(conflict("Wiki 恢复记录没有清单操作"));
    };
    if last.relative_path != manifest_path || last.after.is_none() {
        return Err(conflict("Wiki 恢复记录的发布顺序无效"));
    }
    let release = wiki_relative(
        &config.source_root_relative,
        &release_path(&transaction.operation_id)?,
    );
    let preservation_path = transaction
        .preserved_release_id
        .as_deref()
        .map(release_path)
        .transpose()?;
    if !transaction
        .changes
        .iter()
        .any(|change| change.relative_path == release)
    {
        return Err(conflict("Wiki 恢复记录缺少发布版本"));
    }
    // 整批先核对，任一冲突不进一步动文件。
    let mut preserved = preservation_path.is_none();
    for change in &transaction.changes {
        let inside = change
            .relative_path
            .strip_prefix(&prefix)
            .ok_or_else(|| conflict("Wiki 恢复路径超出发布目录"))?;
        check_relative(inside)?;
        if !seen.insert(change.relative_path.to_lowercase())
            || change.after_revision.as_deref()
                != change
                    .after
                    .as_ref()
                    .map(|text| revision_of(text.as_bytes()))
                    .as_deref()
        {
            return Err(conflict("Wiki 恢复记录存在重复位置或版本摘要不一致"));
        }
        validate_change(inside, change, transaction, config)?;
        if preservation_path.as_deref() == Some(inside) {
            preserved = true;
        } else if !preserved && !inside.starts_with("metadata/") {
            return Err(conflict("必须先保存恢复前的 Wiki 历史，才能改写正文"));
        }
        let now = read_optional(root, &change.relative_path)?.map(|bytes| revision_of(&bytes));
        if now != change.before_revision && now != change.after_revision {
            return Err(conflict(format!(
                "Wiki 文件已被外部修改，保留现有文件：{inside}"
            )));
        }
    }
    if !preserved {
        return Err(conflict("Wiki 恢复记录缺少恢复前的历史快照"));
    }
    Ok(())
}

fn validate_change(
    inside: &str,
    change: &Change,
    transaction: &Transaction,
    config: &WikiConfig,
) -> Result<(), AppError> {
    if inside == MANIFEST_PATH {
        let text = change
            .after
            .as_ref()
            .ok_or_else(|| conflict("Wiki 清单不可删除"))?;
        let manifest: WikiManifest = decode(text.as_bytes())?;
        validate_manifest(&manifest, &config.source_root_relative)?;
        if manifest.wiki_id != config.wiki_id
            || manifest.release_revision != transaction.operation_id
        {
            return Err(conflict("Wiki 恢复清单不对应本次发布"));
        }
        return Ok(());
    }
    let Some(metadata) = inside.strip_prefix("metadata/") else {
        return document_path(inside);
    };
    let text = change
        .after
        .as_ref()
        .ok_or_else(|| conflict("Wiki 共享版本记录不可删除"))?;
    if change.before_revision.is_some() {
        return Err(conflict("Wiki 共享历史只能追加"));
    }
    if let Some(id) = metadata
        .strip_prefix("versions/")
        .and_then(|path| path.strip_suffix(".json"))
    {
        if id != transaction.operation_id && transaction.preserved_release_id.as_deref() != Some(id)
        {
            return Err(conflict("Wiki 恢复记录包含未经声明的历史版本"));
        }
        let release: StoredRelease = decode(text.as_bytes())?;
        validate_release(&release, id)?;
        if id == transaction.operation_id
            && transaction.preserved_release_id.is_some()
            && release.summary.parent_release_id != transaction.preserved_release_id
        {
            return Err(conflict("Wiki 发布版本未关联恢复前的历史快照"));
        }
        return Ok(());
    }
    let revision = portable_revision(text.as_bytes());
    let digest = digest_segment(&revision)?;
    if ["bases", "versions"]
        .iter()
        .any(|group| metadata == format!("{group}/{digest}.md"))
    {
        return Ok(());
    }
    Err(conflict("Wiki 快照路径与内容摘要不匹配"))
}

fn create_atomic(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::invalid_argument("Wiki 写入缺少父目录"))?;
    let temp = parent.join(format!(".quicknote-tmp-wiki-{}", Uuid::new_v4()));
    let result = (|| -> Result<(), AppError> {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        move_without_replace(&temp, path)?;
        Ok(())
    })();
    if temp.exists() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[cfg(windows)]
fn move_without_replace(source: &Path, target: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let from: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    // NUL-terminated owned buffers remain valid for the call; replacement is disabled.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        Err(io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn move_without_replace(source: &Path, target: &Path) -> io::Result<()> {
    fs::hard_link(source, target)
}

fn create_parents(root: &WorkspaceRoot, relative: &str) -> Result<(), AppError> {
    let Some((parent, _)) = relative.rsplit_once('/') else {
        return Ok(());
    };
    let mut built = String::new();
    for part in parent.split('/') {
        if !built.is_empty() {
            built.push('/');
        }
        built.push_str(part);
        let path = checked_path(root, &built, true)?;
        match fs::create_dir(&path) {
            Ok(_) => (),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error.into()),
        }
        if !checked_path(root, &built, false)?.is_dir() {
            return Err(conflict("Wiki 发布父路径不是目录"));
        }
    }
    Ok(())
}

fn execute_transaction(
    transaction: &Transaction,
    root: &WorkspaceRoot,
    config: &WikiConfig,
) -> Result<(), AppError> {
    validate_transaction(transaction, root, config)?;
    let mut active_output_identity = output_identity(root, config)?;
    for change in &transaction.changes {
        let relative = &change.relative_path;
        if transaction.source_directory_identity != source_identity(root, config)? {
            return Err(conflict("Wiki 源目录在发布中被替换"));
        }
        if output_identity(root, config)? != active_output_identity {
            return Err(conflict("Wiki 输出目录在发布中被替换"));
        }
        let current = read_optional(root, relative)?.map(|bytes| revision_of(&bytes));
        if current == change.after_revision {
            continue;
        }
        if current != change.before_revision {
            return Err(conflict(format!("Wiki 文件在发布中发生变化：{relative}")));
        }
        if let Some(content) = &change.after {
            create_parents(root, relative)?;
            let resolved_output = output_identity(root, config)?;
            if active_output_identity.is_some() && resolved_output != active_output_identity {
                return Err(conflict("Wiki 输出目录在写入前被替换"));
            }
            active_output_identity = resolved_output;
            let target = checked_path(root, relative, true)?;
            let actual = read_optional(root, relative)?.map(|bytes| revision_of(&bytes));
            if actual != change.before_revision
                || transaction.source_directory_identity != source_identity(root, config)?
            {
                return Err(conflict(format!("Wiki 文件在写入前发生变化：{relative}")));
            }
            if actual.is_none() {
                create_atomic(&target, content.as_bytes())?;
            } else {
                atomic::write_atomic(&target, content.as_bytes())?;
            }
        } else {
            fs::remove_file(checked_path(root, relative, false)?)?;
        }
        let after = read_optional(root, relative)?.map(|bytes| revision_of(&bytes));
        if after != change.after_revision {
            return Err(conflict(format!("Wiki 文件写入后校验失败：{relative}")));
        }
    }
    Ok(())
}

fn delete_if_present(path: &Path) -> Result<(), AppError> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

pub fn recover(root: &WorkspaceRoot, local: &Path, config: &WikiConfig) -> Result<bool, AppError> {
    let path = local_path(local, "pending", &config.wiki_id)?;
    if !path.try_exists()? {
        return Ok(false);
    }
    let transaction: Transaction = decode(&read_local(&path)?)?;
    execute_transaction(&transaction, root, config)?;
    discard(local, &transaction.batch_id)?;
    delete_if_present(&path)?;
    Ok(true)
}

pub fn discard(local: &Path, batch_id: &str) -> Result<(), AppError> {
    delete_if_present(&local_path(local, "reviews", batch_id)?)
}

pub fn publish(
    root: &WorkspaceRoot,
    local: &Path,
    config: &WikiConfig,
    scan: &WikiScan,
    batch_id: &str,
    expected_review_revision: &str,
    decisions: Vec<ReviewDecision>,
) -> Result<WikiManifest, AppError> {
    ensure_idle(local, config)?;
    let path = local_path(local, "reviews", batch_id)?;
    if !path.try_exists()? {
        return Err(conflict("Wiki 预览已取消或使用，请重新生成"));
    }
    let reviewed_bytes = read_local(&path)?;
    let stored: StoredBatch = decode(&reviewed_bytes)?;
    let (current, manifest_revision) = current_snapshot(root, config)?;
    if stored.batch_id != batch_id
        || &stored.config != config
        || revision_of(&reviewed_bytes) != expected_review_revision
        || stored.manifest_revision != manifest_revision
        || stored.source_local_revision != scan.local_revision
        || stored.scope_revision != scan.scope_revision
        || stored.source_directory_identity != source_identity(root, config)?
        || stored.output_directory_identity != output_identity(root, config)?
    {
        return Err(conflict(
            "Wiki 来源、目录、范围或发布版本已变化，请重新预览",
        ));
    }
    let approved = approved(&stored, decisions)?;
    let ai_subset = stored.ai_approval.is_some();
    let latest_sources = !ai_subset
        && approved.len() == stored.entries.len()
        && approved.iter().all(|choice| choice.follows_candidate);
    let source_set_revision = if latest_sources {
        stored.source_set_revision.clone()
    } else {
        current
            .as_ref()
            .map(|manifest| manifest.source_set_revision.clone())
            .unwrap_or_default()
    };
    // AI 只增强部分文档，不代表完整的来源集合或范围规则已经发布。
    let (scope_rules, scope_revision) = current
        .as_ref()
        .filter(|_| ai_subset)
        .map(|manifest| {
            (
                manifest.scope_rules.clone(),
                manifest.scope_revision.clone(),
            )
        })
        .unwrap_or_else(|| (config.scope_rules.clone(), scan.scope_revision.clone()));
    let release_id = Uuid::new_v4().to_string();
    let mut parent_release_id = current
        .as_ref()
        .map(|manifest| manifest.release_revision.clone());
    if let Some(parent) = &parent_release_id {
        read_release(root, config, parent)?;
    }
    let mut blobs = BTreeMap::new();
    let preservation = current
        .as_ref()
        .filter(|_| stored.operation == "restore" || stored.ai_approval.is_some())
        .map(|manifest| preserve_before_restore(root, config, manifest, &approved, &mut blobs))
        .transpose()?
        .flatten();
    let mut documents: BTreeMap<_, _> = current
        .into_iter()
        .flat_map(|manifest| manifest.documents)
        .map(|doc| (doc.relative_path.clone(), doc))
        .collect();
    let mut body_changes = Vec::new();
    for Approved {
        entry,
        content,
        follows_candidate,
    } in approved
    {
        let path = &entry.display.relative_path;
        document_path(path)?;
        let relative = wiki_relative(&config.source_root_relative, path);
        let current = read_optional(root, &relative)?.map(|bytes| revision_of(&bytes));
        if current != entry.expected_revision {
            return Err(conflict(format!("Wiki 文档在确认前发生外部变更：{path}")));
        }
        let previous = documents.remove(path);
        if let Some(content) = &content {
            let (base, sources) = if follows_candidate {
                let mut base = entry.base_revision.clone();
                if let Some(generated) = &entry.generated {
                    let stored_base = add_blob(root, config, "bases", generated, &mut blobs)?;
                    if Some(&stored_base) != entry.base_revision.as_ref() {
                        return Err(conflict("候选生成基底摘要无效"));
                    }
                } else if let Some(revision) = &base {
                    // 历史基底可能被用户移除，恢复内容仍可进行，未来更新进入冲突审阅。
                    if read_blob(root, &config.source_root_relative, "bases", revision).is_err() {
                        base = None;
                    }
                }
                (base, entry.sources.clone())
            } else {
                // 手写解决结果没有证明全部生成变更已纳入，保留原基底和来源。
                previous
                    .as_ref()
                    .map(|old| (old.generated_base_revision.clone(), old.sources.clone()))
                    .unwrap_or_default()
            };
            documents.insert(
                path.clone(),
                WikiDocument {
                    document_id: previous
                        .map(|doc| doc.document_id)
                        .unwrap_or_else(|| Uuid::new_v4().to_string()),
                    relative_path: path.clone(),
                    published_revision: add_blob(root, config, "versions", content, &mut blobs)?,
                    generated_base_revision: base,
                    sources,
                    last_release_id: release_id.clone(),
                },
            );
        }
        body_changes.push(Change::new(
            relative,
            entry.expected_revision.clone(),
            content,
        ));
    }
    let manifest = WikiManifest {
        schema_version: SCHEMA_VERSION,
        wiki_id: config.wiki_id.clone(),
        source_root_relative: config.source_root_relative.clone(),
        scope_rules,
        scope_revision,
        documents: documents.into_values().collect(),
        release_revision: release_id.clone(),
        source_set_revision,
    };
    validate_manifest(&manifest, &config.source_root_relative)?;
    let manifest_data = encode(&manifest)?;
    if manifest_data.len() > MAX_DOCUMENT_BYTES {
        return Err(AppError::invalid_argument("Wiki 发布清单超出大小上限"));
    }
    let mut changes: Vec<_> = blobs.into_values().collect();
    let preserved_release_id = preservation.map(|(id, checkpoint)| {
        changes.push(checkpoint);
        parent_release_id = Some(id.clone());
        id
    });
    changes.extend(body_changes);
    changes.push(stage_release(
        config,
        &release_id,
        parent_release_id,
        manifest.source_set_revision.clone(),
        manifest.documents.clone(),
    )?);
    changes.push(Change::new(
        wiki_relative(&config.source_root_relative, MANIFEST_PATH),
        manifest_revision,
        Some(manifest_data),
    ));
    let transaction = Transaction {
        operation_id: release_id,
        preserved_release_id,
        batch_id: batch_id.to_string(),
        wiki_id: config.wiki_id.clone(),
        source_root_relative: config.source_root_relative.clone(),
        source_directory_identity: stored.source_directory_identity,
        output_directory_identity: stored.output_directory_identity,
        changes,
    };
    validate_transaction(&transaction, root, config)?;
    let pending = local_path(local, "pending", &config.wiki_id)?;
    write_local(&pending, encode(&transaction)?.as_bytes())?;
    recover(root, local, config)?;
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::super::wiki_model::ScopeRules;
    use super::*;

    struct WikiFixture {
        directory: tempfile::TempDir,
        root: WorkspaceRoot,
        config: WikiConfig,
    }

    impl WikiFixture {
        fn new() -> Self {
            let directory = tempfile::tempdir().expect("临时目录");
            let workspace = directory.path().join("workspace");
            fs::create_dir_all(workspace.join("source")).expect("工作区目录");
            let root = WorkspaceRoot::new(&workspace).expect("工作区");
            Self {
                directory,
                root,
                config: WikiConfig {
                    wiki_id: Uuid::new_v4().to_string(),
                    source_root_relative: "source".into(),
                    scope_rules: ScopeRules::default(),
                },
            }
        }

        fn local(&self) -> PathBuf {
            self.directory.path().join("local")
        }

        fn wiki_path(&self, inside: &str) -> PathBuf {
            self.root
                .path()
                .join(wiki_relative(&self.config.source_root_relative, inside))
        }

        fn scan(rev: &str) -> WikiScan {
            WikiScan {
                sources: Vec::new(),
                source_set_revision: format!("sources-{rev}"),
                scope_revision: "scope".into(),
                local_revision: rev.into(),
            }
        }

        fn preview(&self, rev: &str, drafts: &[(&str, &str)]) -> ReviewBatch {
            preview(
                &self.root,
                &self.local(),
                &self.config,
                &Self::scan(rev),
                drafts
                    .iter()
                    .map(|(path, content)| DraftDocument {
                        relative_path: (*path).into(),
                        content: (*content).into(),
                        sources: Vec::new(),
                    })
                    .collect(),
            )
            .expect("候选预览")
        }

        fn permit(
            &self,
            rev: &str,
            batch: &ReviewBatch,
            actions: &[(&str, &str)],
        ) -> Result<WikiManifest, AppError> {
            publish(
                &self.root,
                &self.local(),
                &self.config,
                &Self::scan(rev),
                &batch.batch_id,
                &batch.review_revision,
                actions
                    .iter()
                    .map(|(path, action)| ReviewDecision {
                        relative_path: (*path).into(),
                        action: (*action).into(),
                        content: None,
                    })
                    .collect(),
            )
        }

        fn read(&self, path: &str) -> String {
            fs::read_to_string(self.wiki_path(path)).expect("Markdown 内容")
        }
    }

    #[test]
    fn review_cancel_and_partial_publication_advance_only_confirmed_documents() {
        let wiki = WikiFixture::new();
        let drafts = [("INDEX.md", "# 目录\n"), ("OVERVIEW.md", "# 概览\n")];
        let cancelled = wiki.preview("one", &drafts);
        discard(&wiki.local(), &cancelled.batch_id).expect("取消预览");
        assert!(!wiki.wiki_path("").exists());
        assert!(wiki
            .permit("one", &cancelled, &[("INDEX.md", "accept")])
            .is_err());

        let candidate = wiki.preview("one", &drafts);
        let first = wiki
            .permit(
                "one",
                &candidate,
                &[("INDEX.md", "accept"), ("OVERVIEW.md", "reject")],
            )
            .expect("逐篇发布");
        assert_eq!(first.documents.len(), 1);
        assert!(first.source_set_revision.is_empty());
        assert_eq!(wiki.read("INDEX.md"), "# 目录\n");
        assert!(!wiki.wiki_path("OVERVIEW.md").exists());
        assert!(wiki
            .permit("one", &candidate, &[("OVERVIEW.md", "accept")])
            .is_err());

        let next = wiki.preview("one", &drafts);
        assert_eq!(next.entries.len(), 1);
        assert_eq!(next.entries[0].relative_path, "OVERVIEW.md");
        let second = wiki
            .permit("one", &next, &[("OVERVIEW.md", "accept")])
            .expect("后续发布");
        assert_eq!(second.documents.len(), 2);
        assert_eq!(second.source_set_revision, "sources-one");
        let releases = history(&wiki.root, &wiki.config).expect("历史版本");
        assert_eq!(releases.len(), 2);
        assert_eq!(
            releases[0].parent_release_id.as_ref(),
            Some(&first.release_revision)
        );
    }

    #[test]
    fn alternating_human_and_generated_edits_merge_within_one_wiki_page() {
        let wiki = WikiFixture::new();
        let base = "# 标题\n旧人工甲\n旧生成甲\n桥\n旧人工乙\n旧生成乙\n尾声\n";
        let initial = wiki.preview("one", &[("INDEX.md", base)]);
        wiki.permit("one", &initial, &[("INDEX.md", "accept")])
            .expect("初次发布");
        let human = "# 标题\n新人工甲\n旧生成甲\n桥\n新人工乙\n旧生成乙\n尾声\n";
        let generated = "# 标题\n旧人工甲\n新生成甲\n桥\n旧人工乙\n新生成乙\n尾声\n";
        let both = "# 标题\n新人工甲\n新生成甲\n桥\n新人工乙\n新生成乙\n尾声\n";
        fs::write(wiki.wiki_path("INDEX.md"), human).expect("人工修改");
        let candidate = wiki.preview("two", &[("INDEX.md", generated)]);
        assert!(!candidate.entries[0].conflict);
        assert_eq!(candidate.entries[0].after.as_deref(), Some(both));
        assert_eq!(wiki.read("INDEX.md"), human);
        let published = wiki
            .permit("two", &candidate, &[("INDEX.md", "accept")])
            .expect("确认发布");
        assert_eq!(wiki.read("INDEX.md"), both);
        let base_revision = published.documents[0]
            .generated_base_revision
            .as_deref()
            .unwrap();
        assert_eq!(
            read_blob(&wiki.root, "source", "bases", base_revision).unwrap(),
            generated
        );
    }

    #[test]
    fn merge_deduplicates_identical_hunks_and_refuses_insert_at_another_edit_boundary() {
        assert_eq!(
            merge_non_overlapping(
                "a\nb\nc\nd\ne\n",
                "human\nb\nsame\nc\nd\ne\n",
                "a\nb\nsame\nc\nd\nmodel\n"
            )
            .as_deref(),
            Some("human\nb\nsame\nc\nd\nmodel\n")
        );
        assert_eq!(
            merge_non_overlapping("a\nb\nc\n", "human\nb\nc\n", "a\nextra\nb\nc\n"),
            None
        );
        assert_eq!(
            merge_non_overlapping(
                "a\nrepeat\nrepeat\nz\n",
                "a\nrepeat\nrepeat\nrepeat\nz\n",
                "a\nmodel\nrepeat\nz\n"
            ),
            None
        );
        assert!(line_anchors(&["same"; 800], &["same"; 800]).is_none());
    }

    #[test]
    fn approved_ai_subset_preserves_the_last_complete_wiki_scope_and_source_watermark() {
        let wiki = WikiFixture::new();
        let initial = wiki.preview(
            "one",
            &[("INDEX.md", "# 入口\n"), ("OVERVIEW.md", "# 旧概览\n")],
        );
        let first = wiki
            .permit(
                "one",
                &initial,
                &[("INDEX.md", "accept"), ("OVERVIEW.md", "accept")],
            )
            .unwrap();
        let mut current_config = wiki.config.clone();
        current_config
            .scope_rules
            .exclusions
            .push("不在新版范围内".to_owned());
        let mut current_scan = WikiFixture::scan("changed");
        current_scan.scope_revision = "changed-scope".into();
        let stamp = serde_json::from_value(serde_json::json!({
            "workspaceId": Uuid::nil(),
            "task": "wiki",
            "settingsRevision": Uuid::nil(),
            "runtimeId": Uuid::nil(),
            "workspaceGeneration": Uuid::nil(),
            "credentialGeneration": Uuid::nil()
        }))
        .expect("本地合成授权记录");
        let batch = preview_ai(
            &wiki.root,
            &wiki.local(),
            &current_config,
            &current_scan,
            vec![DraftDocument {
                relative_path: "OVERVIEW.md".into(),
                content: "# 新概览\n".into(),
                sources: Vec::new(),
            }],
            AiWikiApproval {
                stamp,
                paths: vec!["source/.quicknote-wiki/OVERVIEW.md".into()],
            },
        )
        .unwrap();
        let enhanced = publish(
            &wiki.root,
            &wiki.local(),
            &current_config,
            &current_scan,
            &batch.batch_id,
            &batch.review_revision,
            vec![ReviewDecision {
                relative_path: "OVERVIEW.md".into(),
                action: "accept".into(),
                content: None,
            }],
        )
        .unwrap();
        assert_eq!(enhanced.scope_rules, first.scope_rules);
        assert_eq!(enhanced.scope_revision, first.scope_revision);
        assert_eq!(enhanced.source_set_revision, first.source_set_revision);
        assert_eq!(wiki.read("INDEX.md"), "# 入口\n");
        assert_eq!(wiki.read("OVERVIEW.md"), "# 新概览\n");
    }

    #[test]
    fn offline_merge_preserves_human_edits_and_overlapping_edits_require_resolution() {
        let wiki = WikiFixture::new();
        let initial = wiki.preview("one", &[("INDEX.md", "标题\n桥接\n旧生成\n")]);
        wiki.permit("one", &initial, &[("INDEX.md", "accept")])
            .expect("初次发布");
        let file = wiki.wiki_path("INDEX.md");
        fs::write(&file, "人工标题\n桥接\n旧生成\n").expect("外部编辑");
        let combined = wiki.preview("two", &[("INDEX.md", "标题\n桥接\n新生成\n")]);
        assert!(!combined.entries[0].conflict);
        assert_eq!(
            combined.entries[0].after.as_deref(),
            Some("人工标题\n桥接\n新生成\n")
        );
        wiki.permit("two", &combined, &[("INDEX.md", "accept")])
            .expect("接受合并");
        assert_eq!(wiki.read("INDEX.md"), "人工标题\n桥接\n新生成\n");

        fs::write(&file, "人工标题\n桥接\n人工尾部\n").expect("外部编辑");
        let overlap = wiki.preview("three", &[("INDEX.md", "标题\n桥接\n另一生成\n")]);
        assert!(overlap.entries[0].conflict);
        assert!(wiki
            .permit("three", &overlap, &[("INDEX.md", "accept")])
            .is_err());
        assert_eq!(wiki.read("INDEX.md"), "人工标题\n桥接\n人工尾部\n");
        let custom = publish(
            &wiki.root,
            &wiki.local(),
            &wiki.config,
            &WikiFixture::scan("three"),
            &overlap.batch_id,
            &overlap.review_revision,
            vec![ReviewDecision {
                relative_path: "INDEX.md".into(),
                action: "edit".into(),
                content: Some("人工解决\n另一生成\n".into()),
            }],
        )
        .expect("明确人工解决");
        assert_eq!(wiki.read("INDEX.md"), "人工解决\n另一生成\n");
        assert_eq!(custom.source_set_revision, "sources-two");
    }

    #[test]
    fn changed_sources_and_target_conflict_preserve_the_existing_markdown() {
        let wiki = WikiFixture::new();
        let initial = wiki.preview("one", &[("INDEX.md", "# 一\n")]);
        wiki.permit("one", &initial, &[("INDEX.md", "accept")])
            .expect("初次发布");
        let updated = wiki.preview("two", &[("INDEX.md", "# 二\n")]);
        assert!(wiki
            .permit("other-source", &updated, &[("INDEX.md", "accept")])
            .is_err());
        fs::write(wiki.wiki_path("INDEX.md"), "改动\n").expect("并发外部编辑");
        assert!(wiki
            .permit("two", &updated, &[("INDEX.md", "accept")])
            .is_err());
        assert_eq!(wiki.read("INDEX.md"), "改动\n");
        assert!(!has_any_pending(&wiki.local()).expect("没有不完整发布"));
    }

    #[test]
    fn unowned_markdown_needs_explicit_resolution_and_restore_creates_new_release() {
        let wiki = WikiFixture::new();
        fs::create_dir(wiki.wiki_path("")).expect("人工 Wiki 目录");
        fs::write(wiki.wiki_path("INDEX.md"), "人工文件\n").expect("未登记 Markdown");
        let initial = wiki.preview("one", &[("INDEX.md", "# 一\n")]);
        assert!(initial.entries[0].conflict);
        assert!(wiki
            .permit("one", &initial, &[("INDEX.md", "accept")])
            .is_err());
        assert_eq!(wiki.read("INDEX.md"), "人工文件\n");
        let first = wiki
            .permit("one", &initial, &[("INDEX.md", "replace")])
            .expect("明确替换");
        let updated = wiki.preview("two", &[("INDEX.md", "# 二\n")]);
        let second = wiki
            .permit("two", &updated, &[("INDEX.md", "accept")])
            .expect("后续发布");
        let restored = preview_restore(
            &wiki.root,
            &wiki.local(),
            &wiki.config,
            &WikiFixture::scan("two"),
            &first.release_revision,
        )
        .expect("恢复预览");
        assert_eq!(restored.entries[0].before.as_deref(), Some("# 二\n"));
        assert_eq!(wiki.read("INDEX.md"), "# 二\n");
        let third = wiki
            .permit("two", &restored, &[("INDEX.md", "accept")])
            .expect("批准恢复");
        assert_eq!(wiki.read("INDEX.md"), "# 一\n");
        assert_eq!(third.source_set_revision, "sources-one");
        assert_ne!(third.release_revision, first.release_revision);
        let records = history(&wiki.root, &wiki.config).expect("发布历史");
        assert_eq!(
            records[0].parent_release_id.as_ref(),
            Some(&second.release_revision)
        );
    }

    #[test]
    fn history_restore_preserves_replaced_and_deleted_human_drafts() {
        let wiki = WikiFixture::new();
        let first = wiki.preview("one", &[("INDEX.md", "# 一\n"), ("KEEP.md", "已发布\n")]);
        let first = wiki
            .permit(
                "one",
                &first,
                &[("INDEX.md", "accept"), ("KEEP.md", "accept")],
            )
            .unwrap();
        let second = wiki.preview(
            "two",
            &[
                ("INDEX.md", "# 二\n"),
                ("KEEP.md", "已发布\n"),
                ("LATER.md", "后来生成\n"),
            ],
        );
        let second = wiki
            .permit(
                "two",
                &second,
                &[("INDEX.md", "accept"), ("LATER.md", "accept")],
            )
            .unwrap();
        let index_edit = "# 当前人工内容\n";
        let later_edit = "会离开当前发布区的人工内容\n";
        let unapproved_edit = "未纳入本次恢复的人工内容\n";
        fs::write(wiki.wiki_path("INDEX.md"), index_edit).unwrap();
        fs::write(wiki.wiki_path("LATER.md"), later_edit).unwrap();
        fs::write(wiki.wiki_path("KEEP.md"), unapproved_edit).unwrap();

        let restore = preview_restore(
            &wiki.root,
            &wiki.local(),
            &wiki.config,
            &WikiFixture::scan("two"),
            &first.release_revision,
        )
        .unwrap();
        let deletion = restore
            .entries
            .iter()
            .find(|entry| entry.relative_path == "LATER.md")
            .unwrap();
        assert!(deletion.conflict);
        assert!(deletion.after.is_none());
        assert!(wiki
            .permit("two", &restore, &[("LATER.md", "accept")])
            .is_err());
        assert_eq!(history(&wiki.root, &wiki.config).unwrap().len(), 2);
        assert_eq!(wiki.read("LATER.md"), later_edit);
        let restored = wiki
            .permit(
                "two",
                &restore,
                &[
                    ("INDEX.md", "replace"),
                    ("LATER.md", "replace"),
                    ("KEEP.md", "keep"),
                ],
            )
            .unwrap();
        assert_eq!(wiki.read("INDEX.md"), "# 一\n");
        assert!(!wiki.wiki_path("LATER.md").exists());
        assert_eq!(wiki.read("KEEP.md"), unapproved_edit);
        assert!(!local_path(&wiki.local(), "reviews", &restore.batch_id)
            .unwrap()
            .exists());
        assert!(!has_pending(&wiki.local(), &wiki.config).unwrap());

        let records = history(&wiki.root, &wiki.config).unwrap();
        assert_eq!(records.len(), 4);
        let checkpoint = &records[1];
        assert_eq!(records[0].release_id, restored.release_revision);
        assert_eq!(
            records[0].parent_release_id.as_ref(),
            Some(&checkpoint.release_id)
        );
        assert_eq!(
            checkpoint.parent_release_id.as_ref(),
            Some(&second.release_revision)
        );
        assert_eq!(checkpoint.source_set_revision, second.source_set_revision);
        assert_eq!(
            checkpoint.snapshot_refs["KEEP.md"],
            portable_revision("已发布\n".as_bytes())
        );
        let previous = read_release(&wiki.root, &wiki.config, &checkpoint.release_id).unwrap();
        for doc in &previous.documents {
            let published = second
                .documents
                .iter()
                .find(|entry| entry.relative_path == doc.relative_path)
                .unwrap();
            assert_eq!(
                doc.generated_base_revision,
                published.generated_base_revision
            );
            assert_eq!(doc.sources, published.sources);
        }
        let undo = preview_restore(
            &wiki.root,
            &wiki.local(),
            &wiki.config,
            &WikiFixture::scan("two"),
            &checkpoint.release_id,
        )
        .unwrap();
        wiki.permit(
            "two",
            &undo,
            &[("INDEX.md", "accept"), ("LATER.md", "accept")],
        )
        .unwrap();
        assert_eq!(wiki.read("INDEX.md"), index_edit);
        assert_eq!(wiki.read("LATER.md"), later_edit);
        assert_eq!(wiki.read("KEEP.md"), unapproved_edit);
    }

    #[test]
    fn interrupted_transaction_replays_idempotently_and_leaves_external_changes_alone() {
        let wiki = WikiFixture::new();
        let id = Uuid::new_v4().to_string();
        let batch_id = Uuid::new_v4().to_string();
        let published = WikiManifest {
            schema_version: 1,
            wiki_id: wiki.config.wiki_id.clone(),
            source_root_relative: wiki.config.source_root_relative.clone(),
            scope_rules: wiki.config.scope_rules.clone(),
            scope_revision: "scope".into(),
            documents: Vec::new(),
            release_revision: id.clone(),
            source_set_revision: "sources-one".into(),
        };
        let release = StoredRelease {
            summary: WikiRelease {
                release_id: id.clone(),
                parent_release_id: None,
                target_revisions: BTreeMap::new(),
                source_set_revision: "sources-one".into(),
                published_at: "2026-11-22T00:00:00Z".into(),
                snapshot_refs: BTreeMap::new(),
            },
            documents: Vec::new(),
        };
        let root = &wiki.config.source_root_relative;
        let first = wiki.wiki_path("INDEX.md");
        let second = wiki.wiki_path("OVERVIEW.md");
        fs::create_dir(wiki.wiki_path("")).expect("模拟先前开始发布");
        fs::write(&first, "已写入\n").expect("模拟第一步已执行");
        let transaction = Transaction {
            operation_id: id.clone(),
            preserved_release_id: None,
            batch_id,
            wiki_id: wiki.config.wiki_id.clone(),
            source_root_relative: root.clone(),
            source_directory_identity: source_identity(&wiki.root, &wiki.config)
                .expect("源目录身份"),
            output_directory_identity: None,
            changes: vec![
                Change::new(
                    wiki_relative(root, "INDEX.md"),
                    None,
                    Some("已写入\n".into()),
                ),
                Change::new(
                    wiki_relative(root, "OVERVIEW.md"),
                    None,
                    Some("需要恢复\n".into()),
                ),
                Change::new(
                    wiki_relative(root, &release_path(&id).unwrap()),
                    None,
                    Some(encode(&release).unwrap()),
                ),
                Change::new(
                    wiki_relative(root, MANIFEST_PATH),
                    None,
                    Some(encode(&published).unwrap()),
                ),
            ],
        };
        let journal = local_path(&wiki.local(), "pending", &wiki.config.wiki_id).expect("日志位置");
        write_local(&journal, encode(&transaction).unwrap().as_bytes()).expect("保存中断日志");
        assert!(has_pending(&wiki.local(), &wiki.config).unwrap());
        assert!(has_any_pending(&wiki.local()).unwrap());

        fs::write(&second, "用户并发内容\n").expect("外部写入");
        assert!(recover(&wiki.root, &wiki.local(), &wiki.config).is_err());
        assert_eq!(wiki.read("OVERVIEW.md"), "用户并发内容\n");
        assert!(!wiki.wiki_path(MANIFEST_PATH).exists());
        assert!(journal.exists());

        fs::remove_file(second).expect("在隔离夹具解决冲突");
        assert!(recover(&wiki.root, &wiki.local(), &wiki.config).expect("可恢复"));
        assert_eq!(wiki.read("INDEX.md"), "已写入\n");
        assert_eq!(wiki.read("OVERVIEW.md"), "需要恢复\n");
        assert_eq!(
            load_manifest(&wiki.root, root)
                .unwrap()
                .unwrap()
                .release_revision,
            id
        );
        assert!(!recover(&wiki.root, &wiki.local(), &wiki.config).expect("安全重复恢复"));
        assert!(!has_any_pending(&wiki.local()).expect("没有待恢复发布"));
    }
}
