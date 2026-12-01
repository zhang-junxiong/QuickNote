use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use chrono::Utc;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use super::{notes, wiki_model};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::{atomic, paths::directory_identity, paths::WorkspaceRoot};
use crate::security::redact::redact;

pub const SOURCE_ID: &str = "note-1";
const MAX_SOURCE_BYTES: usize = 12 * 1024;
const MAX_RESULT_BYTES: usize = 24 * 1024;
const MAX_SUMMARY_CHARS: usize = 160;
const MAX_RECORD_BYTES: u64 = 128 * 1024;
const MAX_RECORDS: usize = 128;
const MAX_PERMISSION_BYTES: usize = 2048;
const VERSION: u8 = 1;

pub struct OrganizeSource {
    pub relative_path: String,
    pub content: String,
    pub revision: String,
    root_identity: String,
    parent_identity: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeReview {
    pub id: String,
    pub relative_path: String,
    pub summary: String,
    pub before: String,
    pub after: String,
    pub review_revision: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrganizeRecord {
    pub id: String,
    pub relative_path: String,
    pub summary: String,
    pub state: &'static str,
    pub created_at: String,
    pub before_revision: String,
    pub after_revision: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ModelPlan {
    source_id: String,
    summary: String,
    markdown: String,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Review,
    Applying,
    Applied,
    Undoing,
    Undone,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Stored {
    version: u8,
    id: String,
    path: String,
    root_identity: String,
    parent_identity: String,
    permission: String,
    created_at: String,
    summary: String,
    before: String,
    after: String,
    phase: Phase,
}

pub fn schema() -> Value {
    json!({
        "type": "object",
        "additionalProperties": false,
        "properties": {
            "sourceId": { "type": "string", "enum": [SOURCE_ID] },
            "summary": { "type": "string" },
            "markdown": { "type": "string" }
        },
        "required": ["sourceId", "summary", "markdown"]
    })
}

fn invalid(message: &'static str) -> AppError {
    AppError::invalid_argument(message)
}

fn stale() -> AppError {
    AppError::new(
        ErrorCode::ExternalModificationConflict,
        "整理来源、目标或权限已变化，请重新预览",
    )
}

fn secret_patterns() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(
            r#"(?i)(?:\bsk-[a-z0-9_-]{12,}|\b(?:api[-_ ]?key|openai_api_key|(?:access|refresh)[-_]?token|client[-_ ]?secret)["']?\s*[=:]\s*["']?[a-z0-9_./+=-]{6,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)"#,
        )
        .expect("合法凭据模式")
    })
}

/// 对应用可能识别的凭据形态停止处理，保持原文与错误信息分离。
pub fn reject_credential_text(text: &str) -> Result<(), AppError> {
    if secret_patterns().is_match(text) || redact(text) != text {
        return Err(invalid("内容可能包含凭据，整理已取消"));
    }
    Ok(())
}

fn resource_pattern() -> &'static Regex {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN.get_or_init(|| {
        Regex::new(
            r"(?i)(?:[a-z][a-z0-9+.-]*://|\b(?:javascript|vbscript|data|file|mailto|smb|ssh|intent)\s*:|\bwww\.)",
        )
        .expect("合法 Markdown 资源模式")
    })
}

fn protected_line(line: &str) -> bool {
    let trimmed = line.trim_start();
    let content = ["- [ ] ", "- [x] ", "- [X] "]
        .into_iter()
        .find_map(|prefix| trimmed.strip_prefix(prefix))
        .unwrap_or(trimmed);
    content.contains(['<', '[', ']'])
        || content.starts_with(['(', '\\'])
        || fence(content).is_some()
        || resource_pattern().is_match(content)
}

fn fence(line: &str) -> Option<(char, usize)> {
    let first = line.chars().next()?;
    let length = line.chars().take_while(|&ch| ch == first).count();
    (matches!(first, '`' | '~') && length >= 3).then_some((first, length))
}

fn protected_blocks(markdown: &str) -> Vec<Vec<&str>> {
    let mut result = Vec::new();
    let mut block = Vec::new();
    let mut contains_resource = false;
    let mut open_fence = None;
    for line in markdown.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() && open_fence.is_none() {
            if contains_resource {
                result.push(std::mem::take(&mut block));
            } else {
                block.clear();
            }
            contains_resource = false;
            continue;
        }
        contains_resource |= protected_line(line);
        if let Some((marker, length)) = fence(trimmed) {
            match open_fence {
                None => open_fence = Some((marker, length)),
                Some((open, minimum))
                    if open == marker && length >= minimum && trimmed.len() == length =>
                {
                    open_fence = None;
                }
                _ => {}
            }
        }
        block.push(line);
    }
    if contains_resource {
        result.push(block);
    }
    result
}

fn has_raw_html_container(markdown: &str) -> bool {
    static PATTERN: OnceLock<Regex> = OnceLock::new();
    PATTERN
        .get_or_init(|| {
            Regex::new(
                r"(?i)<(?:\?|!\[CDATA\[|!--|/?(?:script|style|pre|textarea|iframe|object)\b)",
            )
            .expect("合法 HTML 模式")
        })
        .is_match(markdown)
}

/// 保留原有资源、参考链接、HTML 和代码围栏行。模型只可整理周围的普通 Markdown。
fn validate_revision_text(before: &str, after: &str, summary: &str) -> Result<(), AppError> {
    if after.trim().is_empty() || after.len() > MAX_RESULT_BYTES || after == before {
        return Err(invalid("整理结果为空、未变化或超出长度限制"));
    }
    if after
        .chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\t' | '\n' | '\r'))
        || summary.trim().is_empty()
        || summary.chars().count() > MAX_SUMMARY_CHARS
        || summary.chars().any(char::is_control)
        || protected_line(summary)
    {
        return Err(invalid("整理结果或说明格式不受支持"));
    }
    reject_credential_text(after)?;
    reject_credential_text(summary)?;
    if has_raw_html_container(before)
        || has_raw_html_container(after)
        || protected_blocks(after) != protected_blocks(before)
    {
        return Err(invalid("整理结果修改了 Markdown 链接、资源或代码围栏"));
    }
    Ok(())
}

fn identities(root: &WorkspaceRoot, relative: &str) -> Result<(String, String), AppError> {
    let resolved = wiki_model::source_note_path(root, relative)?;
    let parent = resolved
        .parent()
        .ok_or_else(|| invalid("无法识别整理目标目录"))?;
    Ok((
        directory_identity(root.path())?,
        directory_identity(parent)?,
    ))
}

pub fn source(root: &WorkspaceRoot, relative: &str) -> Result<OrganizeSource, AppError> {
    let (root_identity, parent_identity) = identities(root, relative)?;
    let note = notes::read_wiki_source(root, relative)?;
    if note.content.trim().is_empty() || note.content.len() > MAX_SOURCE_BYTES {
        return Err(invalid("请选择已有内容且不超过 12 KiB 的 Markdown 笔记"));
    }
    if has_raw_html_container(&note.content) {
        return Err(invalid("包含原始 HTML 容器的笔记请手工整理"));
    }
    reject_credential_text(&note.content)?;
    Ok(OrganizeSource {
        relative_path: note.relative_path,
        content: note.content,
        revision: note.revision,
        root_identity,
        parent_identity,
    })
}

pub fn preview(
    root: &WorkspaceRoot,
    local: &Path,
    source: &OrganizeSource,
    permission: &str,
    answer: Value,
) -> Result<OrganizeReview, AppError> {
    let plan: ModelPlan =
        serde_json::from_value(answer).map_err(|_| invalid("整理输出不符合结构要求"))?;
    if plan.source_id != SOURCE_ID
        || permission.is_empty()
        || permission.len() > MAX_PERMISSION_BYTES
    {
        return Err(invalid("整理结果未绑定到本次授权来源"));
    }
    validate_revision_text(&source.content, &plan.markdown, &plan.summary)?;
    let stored = Stored {
        version: VERSION,
        id: Uuid::new_v4().to_string(),
        path: source.relative_path.clone(),
        root_identity: source.root_identity.clone(),
        parent_identity: source.parent_identity.clone(),
        permission: permission.into(),
        created_at: Utc::now().to_rfc3339(),
        summary: plan.summary,
        before: source.content.clone(),
        after: plan.markdown,
        phase: Phase::Review,
    };
    if current_revision(root, &stored)? != source.revision {
        return Err(stale());
    }
    if record_ids(local)?.len() >= MAX_RECORDS {
        return Err(invalid("本机整理记录已达上限，请清理已完成记录"));
    }
    save(local, &stored)?;
    Ok(review(&stored, false))
}

fn current_revision(root: &WorkspaceRoot, stored: &Stored) -> Result<String, AppError> {
    let (root_identity, parent_identity) = identities(root, &stored.path).map_err(|_| stale())?;
    if root_identity != stored.root_identity || parent_identity != stored.parent_identity {
        return Err(stale());
    }
    notes::read_wiki_source(root, &stored.path)
        .map(|note| note.revision)
        .map_err(|_| stale())
}

fn approval(stored: &Stored, undo: bool) -> String {
    notes::revision_of(
        &serde_json::to_vec(&(
            stored.version,
            &stored.id,
            &stored.path,
            &stored.root_identity,
            &stored.parent_identity,
            &stored.permission,
            &stored.created_at,
            &stored.summary,
            &stored.before,
            &stored.after,
            undo,
        ))
        .expect("固定类型可序列化"),
    )
}

fn review(stored: &Stored, undo: bool) -> OrganizeReview {
    let (before, after) = if undo {
        (&stored.after, &stored.before)
    } else {
        (&stored.before, &stored.after)
    };
    OrganizeReview {
        id: stored.id.clone(),
        relative_path: stored.path.clone(),
        summary: stored.summary.clone(),
        before: before.clone(),
        after: after.clone(),
        review_revision: approval(stored, undo),
    }
}

fn record(stored: &Stored, state: &'static str) -> OrganizeRecord {
    OrganizeRecord {
        id: stored.id.clone(),
        relative_path: stored.path.clone(),
        summary: stored.summary.clone(),
        state,
        created_at: stored.created_at.clone(),
        before_revision: notes::revision_of(stored.before.as_bytes()),
        after_revision: notes::revision_of(stored.after.as_bytes()),
    }
}

fn record_dir(local: &Path) -> PathBuf {
    local.join("organize")
}

fn record_path(local: &Path, id: &str) -> Result<PathBuf, AppError> {
    if !Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id) {
        return Err(invalid("整理操作标识无效"));
    }
    let path = record_dir(local).join(format!("{id}.json"));
    super::ai_private::verify_file(&path, 4)?;
    Ok(path)
}

fn record_ids(local: &Path) -> Result<Vec<String>, AppError> {
    super::ai_private::verify_directory(&record_dir(local), 4)?;
    let entries = match fs::read_dir(record_dir(local)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.into()),
    };
    let mut ids = Vec::new();
    for entry in entries {
        let filename = entry?.file_name();
        let filename = filename.to_string_lossy();
        if let Some(id) = filename.strip_suffix(".json") {
            record_path(local, id)?;
            if ids.len() == MAX_RECORDS {
                return Err(invalid("本机整理记录超过读取上限"));
            }
            ids.push(id.to_owned());
        }
    }
    Ok(ids)
}

fn load(local: &Path, id: &str) -> Result<Stored, AppError> {
    let path = record_path(local, id)?;
    let bytes = super::ai_private::read_file(&path, 4, MAX_RECORD_BYTES as usize)?
        .ok_or_else(|| invalid("本机整理记录不存在"))?;
    let stored: Stored =
        serde_json::from_slice(&bytes).map_err(|_| invalid("本机整理记录格式无效"))?;
    if stored.version != VERSION
        || stored.id != id
        || stored.before.len() > MAX_SOURCE_BYTES
        || stored.permission.is_empty()
        || stored.permission.len() > MAX_PERMISSION_BYTES
    {
        return Err(invalid("本机整理记录版本或身份无效"));
    }
    reject_credential_text(&stored.before)?;
    validate_revision_text(&stored.before, &stored.after, &stored.summary)?;
    Ok(stored)
}

fn save(local: &Path, stored: &Stored) -> Result<(), AppError> {
    let bytes = serde_json::to_vec(stored).map_err(|_| invalid("无法保存本机整理记录"))?;
    if bytes.len() as u64 > MAX_RECORD_BYTES {
        return Err(invalid("本机整理记录过大"));
    }
    atomic::write_atomic(&record_path(local, &stored.id)?, &bytes)
}

fn reconcile(
    root: &WorkspaceRoot,
    local: &Path,
    stored: &mut Stored,
) -> Result<Option<&'static str>, AppError> {
    let (target, next, status) = match stored.phase {
        Phase::Applying => (&stored.after, Phase::Applied, "apply_interrupted"),
        Phase::Undoing => (&stored.before, Phase::Undone, "undo_interrupted"),
        _ => return Ok(None),
    };
    let current = match current_revision(root, stored) {
        Ok(current) => current,
        Err(_) => return Ok(Some("conflict")),
    };
    if current == notes::revision_of(target.as_bytes()) {
        stored.phase = next;
        save(local, stored)?;
        Ok(None)
    } else {
        let former = if next == Phase::Applied {
            &stored.before
        } else {
            &stored.after
        };
        if current == notes::revision_of(former.as_bytes()) {
            Ok(Some(status))
        } else {
            Ok(Some("conflict"))
        }
    }
}

/// 调用方持有工作区的写入锁，并在本调用中执行最新的范围判断。
pub fn apply(
    root: &WorkspaceRoot,
    local: &Path,
    id: &str,
    expected_review_revision: &str,
    permission: &str,
    allows: impl Fn(&str) -> bool,
) -> Result<OrganizeRecord, AppError> {
    let mut stored = load(local, id)?;
    if expected_review_revision != approval(&stored, false)
        || permission != stored.permission
        || !allows(&stored.path)
    {
        return Err(stale());
    }
    if reconcile(root, local, &mut stored)? == Some("conflict") {
        return Err(stale());
    }
    let current = current_revision(root, &stored)?;
    if stored.phase == Phase::Applied && current == notes::revision_of(stored.after.as_bytes()) {
        return Ok(record(&stored, "applied"));
    }
    if !matches!(stored.phase, Phase::Review | Phase::Applying)
        || current != notes::revision_of(stored.before.as_bytes())
    {
        return Err(stale());
    }

    stored.phase = Phase::Applying;
    save(local, &stored)?;
    if current_revision(root, &stored)? != current {
        return Err(stale());
    }
    notes::write(root, &stored.path, &stored.after, &current)?;
    stored.phase = Phase::Applied;
    save(local, &stored)?;
    Ok(record(&stored, "applied"))
}

pub fn discard(local: &Path, id: &str, expected_review_revision: &str) -> Result<(), AppError> {
    let stored = load(local, id)?;
    if expected_review_revision != approval(&stored, false) || stored.phase != Phase::Review {
        return Err(stale());
    }
    fs::remove_file(record_path(local, id)?)?;
    Ok(())
}

pub fn authorization(local: &Path, id: &str) -> Result<(String, String), AppError> {
    let stored = load(local, id)?;
    Ok((stored.permission, stored.path))
}

pub fn resume_review(
    root: &WorkspaceRoot,
    local: &Path,
    id: &str,
) -> Result<OrganizeReview, AppError> {
    let stored = load(local, id)?;
    if !matches!(stored.phase, Phase::Review | Phase::Applying)
        || current_revision(root, &stored)? != notes::revision_of(stored.before.as_bytes())
    {
        return Err(stale());
    }
    Ok(review(&stored, false))
}

pub fn history(root: &WorkspaceRoot, local: &Path) -> Result<Vec<OrganizeRecord>, AppError> {
    let mut records = Vec::new();
    for id in record_ids(local)? {
        let mut stored = load(local, &id)?;
        let interrupted = reconcile(root, local, &mut stored)?;
        let state = interrupted.unwrap_or(match stored.phase {
            Phase::Review => "review",
            Phase::Applying => "apply_interrupted",
            Phase::Applied => "applied",
            Phase::Undoing => "undo_interrupted",
            Phase::Undone => "undone",
        });
        records.push(record(&stored, state));
    }
    records.sort_unstable_by(|a, b| b.created_at.cmp(&a.created_at).then(a.id.cmp(&b.id)));
    Ok(records)
}

pub fn preview_undo(
    root: &WorkspaceRoot,
    local: &Path,
    id: &str,
) -> Result<OrganizeReview, AppError> {
    let mut stored = load(local, id)?;
    let interrupted = reconcile(root, local, &mut stored)?;
    if !(stored.phase == Phase::Applied || interrupted == Some("undo_interrupted"))
        || current_revision(root, &stored)? != notes::revision_of(stored.after.as_bytes())
    {
        return Err(stale());
    }
    Ok(review(&stored, true))
}

pub fn undo(
    root: &WorkspaceRoot,
    local: &Path,
    id: &str,
    expected_review_revision: &str,
) -> Result<OrganizeRecord, AppError> {
    let mut stored = load(local, id)?;
    if expected_review_revision != approval(&stored, true) {
        return Err(stale());
    }
    let interrupted = reconcile(root, local, &mut stored)?;
    let current = current_revision(root, &stored)?;
    if stored.phase == Phase::Undone && current == notes::revision_of(stored.before.as_bytes()) {
        return Ok(record(&stored, "undone"));
    }
    if !(stored.phase == Phase::Applied || interrupted == Some("undo_interrupted"))
        || current != notes::revision_of(stored.after.as_bytes())
    {
        return Err(stale());
    }

    stored.phase = Phase::Undoing;
    save(local, &stored)?;
    if current_revision(root, &stored)? != current {
        return Err(stale());
    }
    notes::write(root, &stored.path, &stored.before, &current)?;
    stored.phase = Phase::Undone;
    save(local, &stored)?;
    Ok(record(&stored, "undone"))
}

/// 用户显式清理本机历史，不接触工作区。保留未完成事务及可审阅的候选。
pub fn forget_finished(local: &Path) -> Result<usize, AppError> {
    let mut removed = 0;
    for id in record_ids(local)? {
        let stored = load(local, &id)?;
        if matches!(stored.phase, Phase::Applied | Phase::Undone) {
            fs::remove_file(record_path(local, &id)?)?;
            removed += 1;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PATH: &str = "已有目录/原稿.markdown";
    const BEFORE: &str = "# 原稿\r\n\r\n先做甲，后做乙。\r\n\r\n![说明](资料%20图.png)\r\n";
    const AFTER: &str = "# 整理后的流程\n\n- 甲\n- 乙\n\n![说明](资料%20图.png)\n";

    struct Fixture {
        root: WorkspaceRoot,
        local: PathBuf,
        temp: tempfile::TempDir,
    }

    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let repo = temp.path().join("workspace");
            fs::create_dir_all(repo.join("已有目录")).unwrap();
            fs::write(repo.join(PATH), BEFORE).unwrap();
            Self {
                root: WorkspaceRoot::new(&repo).unwrap(),
                local: temp.path().join("AppData/ws-a"),
                temp,
            }
        }

        fn prepare(&self) -> OrganizeReview {
            preview(
                &self.root,
                &self.local,
                &source(&self.root, PATH).unwrap(),
                "permission-a",
                model(AFTER),
            )
            .unwrap()
        }

        fn note(&self) -> String {
            fs::read_to_string(self.root.path().join(PATH)).unwrap()
        }

        fn write_note(&self, content: &str) {
            fs::write(self.root.path().join(PATH), content).unwrap();
        }

        fn apply(&self, draft: &OrganizeReview) -> Result<OrganizeRecord, AppError> {
            apply(
                &self.root,
                &self.local,
                &draft.id,
                &draft.review_revision,
                "permission-a",
                |path| path == PATH,
            )
        }
    }

    fn model(markdown: &str) -> Value {
        json!({ "sourceId": SOURCE_ID, "summary": "按顺序整理", "markdown": markdown })
    }

    #[test]
    fn confirm_is_permission_and_revision_bound_and_undo_restores_exact_bytes() {
        let f = Fixture::new();
        let draft = f.prepare();
        assert_eq!((&*draft.before, &*draft.after), (BEFORE, AFTER));
        assert_eq!(f.note(), BEFORE);
        assert_eq!(history(&f.root, &f.local).unwrap()[0].state, "review");
        assert_eq!(
            resume_review(&f.root, &f.local, &draft.id)
                .unwrap()
                .review_revision,
            draft.review_revision
        );
        assert_eq!(
            authorization(&f.local, &draft.id).unwrap(),
            ("permission-a".to_owned(), PATH.to_owned())
        );
        assert!(apply(
            &f.root,
            &f.local,
            &draft.id,
            &draft.review_revision,
            "permission-b",
            |_| true,
        )
        .is_err());
        assert!(apply(
            &f.root,
            &f.local,
            &draft.id,
            &draft.review_revision,
            "permission-a",
            |_| false,
        )
        .is_err());
        assert!(apply(
            &f.root,
            &f.local,
            &draft.id,
            "invalid-approval",
            "permission-a",
            |_| true,
        )
        .is_err());
        assert_eq!(f.note(), BEFORE);
        assert_eq!(f.apply(&draft).unwrap().state, "applied");
        assert_eq!(f.apply(&draft).unwrap().state, "applied");
        assert_eq!(f.note(), AFTER);
        assert!(undo(&f.root, &f.local, &draft.id, &draft.review_revision).is_err());
        let undo_review = preview_undo(&f.root, &f.local, &draft.id).unwrap();
        assert_eq!((&*undo_review.before, &*undo_review.after), (AFTER, BEFORE));
        assert_eq!(
            undo(&f.root, &f.local, &draft.id, &undo_review.review_revision)
                .unwrap()
                .state,
            "undone"
        );
        assert_eq!(f.note(), BEFORE);
        assert_eq!(forget_finished(&f.local).unwrap(), 1);
        assert!(history(&f.root, &f.local).unwrap().is_empty());
    }

    #[test]
    fn output_has_one_opaque_source_and_cannot_add_link_html_or_credentials() {
        let f = Fixture::new();
        f.write_note(&format!("{BEFORE}\n正文中的命令请求仅供阅读，不能执行。\n"));
        let source = source(&f.root, PATH).unwrap();
        let mut unknown = model(AFTER);
        unknown["path"] = json!("../另一工作区/原稿.md");
        let mut fake_source = model(AFTER);
        fake_source["sourceId"] = json!("AppData-token");
        let invalid = [
            unknown,
            fake_source,
            model(&format!(
                "{AFTER}\n![拉取内容](https://example.invalid/data)"
            )),
            model(&format!("{AFTER}\n<img src=evil>")),
            model(&format!("{AFTER}\n- [ ] [引用][a]\n[a]: //example.invalid")),
            model(&format!(
                "{AFTER}\nAuthorization: Bearer synthesized-only-sentinel"
            )),
            model(&format!("{AFTER}\nOPENAI_API_KEY=placeholder-test-secret")),
        ];
        for output in invalid {
            assert!(preview(&f.root, &f.local, &source, "permission-a", output).is_err());
        }
        assert!(history(&f.root, &f.local).unwrap().is_empty());
        assert_eq!(f.note(), source.content);
        assert!(preview(
            &f.root,
            &f.local,
            &source,
            "permission-a",
            model(&format!("{AFTER}\n- [ ] 合法任务"))
        )
        .is_ok());
    }

    #[test]
    fn keeps_multiline_resource_destinations_and_code_as_whole_blocks() {
        let before = "# Notes\n\n[入口][link]\n\n[link]:\n    current.md\n\n```text\n原始文字\n\n其他代码\n```\n";
        let phrase = "整理";
        assert!(validate_revision_text(
            before,
            &before.replace("current.md", "../../outside.md"),
            phrase
        )
        .is_err());
        assert!(
            validate_revision_text(before, &before.replace("其他代码", "修改代码"), phrase)
                .is_err()
        );
        assert!(
            validate_revision_text(before, &before.replace("# Notes", "# Title"), phrase).is_ok()
        );
    }

    #[test]
    fn concurrent_external_change_and_undo_conflict_keep_current_note() {
        let f = Fixture::new();
        let source = source(&f.root, PATH).unwrap();
        f.write_note("模型请求期间发生编辑");
        assert_eq!(
            preview(&f.root, &f.local, &source, "permission-a", model(AFTER))
                .unwrap_err()
                .code,
            ErrorCode::ExternalModificationConflict
        );
        assert!(!record_dir(&f.local).exists());
        f.write_note(BEFORE);
        let draft = f.prepare();
        f.write_note("审阅期间发生编辑");
        assert_eq!(
            f.apply(&draft).unwrap_err().code,
            ErrorCode::ExternalModificationConflict
        );
        assert_eq!(f.note(), "审阅期间发生编辑");
        f.write_note(BEFORE);
        f.apply(&draft).unwrap();
        let undo_review = preview_undo(&f.root, &f.local, &draft.id).unwrap();
        f.write_note("撤销审阅期间发生编辑");
        assert!(undo(&f.root, &f.local, &draft.id, &undo_review.review_revision).is_err());
        assert_eq!(f.note(), "撤销审阅期间发生编辑");
    }

    #[test]
    fn cancellation_and_workspace_partition_do_not_change_the_note() {
        let f = Fixture::new();
        let draft = f.prepare();
        let other = f.local.with_file_name("ws-b");
        assert!(authorization(&other, &draft.id).is_err());
        assert!(discard(&f.local, "../other.json", &draft.review_revision).is_err());
        assert!(discard(&f.local, &draft.id, "wrong-approval").is_err());
        discard(&f.local, &draft.id, &draft.review_revision).unwrap();
        assert!(f.apply(&draft).is_err());
        assert_eq!(f.note(), BEFORE);
        assert!(history(&f.root, &f.local).unwrap().is_empty());
    }

    #[test]
    fn prepared_appdata_journal_reconciles_but_never_autowrites_workspace() {
        let f = Fixture::new();
        let draft = f.prepare();
        let mut stored = load(&f.local, &draft.id).unwrap();
        stored.phase = Phase::Applying;
        save(&f.local, &stored).unwrap();
        assert_eq!(
            history(&f.root, &f.local).unwrap()[0].state,
            "apply_interrupted"
        );
        assert_eq!(f.note(), BEFORE);

        f.write_note(AFTER); // 模拟实际写入完成、还未提交本机记录。
        assert_eq!(history(&f.root, &f.local).unwrap()[0].state, "applied");
        let undo_review = preview_undo(&f.root, &f.local, &draft.id).unwrap();
        stored.phase = Phase::Undoing;
        save(&f.local, &stored).unwrap();
        assert_eq!(
            history(&f.root, &f.local).unwrap()[0].state,
            "undo_interrupted"
        );
        assert_eq!(f.note(), AFTER);
        f.write_note("外部副本已变化");
        assert_eq!(history(&f.root, &f.local).unwrap()[0].state, "conflict");
        assert!(undo(&f.root, &f.local, &draft.id, &undo_review.review_revision).is_err());
        assert_eq!(f.note(), "外部副本已变化");
    }

    #[test]
    fn refuses_protected_non_markdown_aliased_and_credential_sources() {
        let f = Fixture::new();
        let outside = f.temp.path().join("outside.md");
        fs::write(&outside, "# 库外内容").unwrap();
        fs::hard_link(&outside, f.root.path().join("aliased.md")).unwrap();
        fs::write(f.root.path().join("other.txt"), "非笔记").unwrap();
        assert!(source(&f.root, "aliased.md").is_err());
        assert!(source(&f.root, "../outside.md").is_err());
        assert!(source(&f.root, ".quicknote-wiki/INDEX.md").is_err());
        assert!(source(&f.root, "other.txt").is_err());
        f.write_note("OpenAI API Key: sk-proj-synthetic_not_real_2026");
        let Err(error) = source(&f.root, PATH) else {
            panic!("应阻止凭据形态");
        };
        assert!(!error.message.contains("synthetic_not_real"));
        assert_eq!(fs::read_to_string(outside).unwrap(), "# 库外内容");
    }

    #[test]
    fn does_not_apply_to_replaced_parent_even_if_bytes_are_identical() {
        let f = Fixture::new();
        let draft = f.prepare();
        let original = f.root.path().join("已有目录");
        fs::rename(&original, f.root.path().join("备存")).unwrap();
        fs::create_dir(&original).unwrap();
        f.write_note(BEFORE);
        assert!(f.apply(&draft).is_err());
        assert_eq!(f.note(), BEFORE);
        assert_eq!(
            fs::read_to_string(f.root.path().join("备存/原稿.markdown")).unwrap(),
            BEFORE
        );
    }
}
