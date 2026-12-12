use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use regex::bytes::Regex;
use sha2::{Digest, Sha256};

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::validate_relative;
use crate::services::vault::{is_vault_payload, VAULT_FILE};
use crate::services::wiki_model::{
    open_bounded_regular_file, portable_revision, verify_bounded_regular_file, wiki_link,
    WikiDocument, WikiManifest, WikiRelease,
};

use super::runner;

pub(crate) const IDENTITY_PATH: &str = ".quicknote/workspace.json";
const MAX_FILE_BYTES: usize = 64 * 1024 * 1024;
const MAX_SCAN_BYTES: usize = 512 * 1024 * 1024;
const SCAN_TIMEOUT: Duration = Duration::from_secs(30);

fn blocked() -> AppError {
    AppError::new(
        ErrorCode::GitMergeConflict,
        "Git 同步已停止：发现受保护路径、疑似凭据或无法安全检查的 Git 数据，请检查暂存区与待同步历史后重新预览。",
    )
}

fn valid_relative(path: &str) -> bool {
    validate_relative(path).is_ok()
        && !path.contains([':', '\\', '<', '>', '"', '|', '?', '*'])
        && !path.contains(char::is_control)
        && !path.split('/').any(|part| {
            part.is_empty() || part == "." || part == ".." || part.ends_with(['.', ' '])
        })
}

fn oid(text: &str) -> bool {
    matches!(text.len(), 40 | 64) && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn wiki_namespace(path: &str) -> Option<&str> {
    let mut offset = 0;
    for part in path.split_inclusive('/') {
        offset += part.len();
        if part
            .trim_end_matches('/')
            .eq_ignore_ascii_case(".quicknote-wiki")
        {
            return Some(&path[offset..]);
        }
    }
    None
}

fn metadata_path(path: &str) -> bool {
    if path == "manifest.json" {
        return true;
    }
    let Some((group, name)) = path.split_once('/') else {
        return false;
    };
    let snapshot = matches!(group, "bases" | "versions")
        && name.strip_suffix(".md").is_some_and(|digest| {
            digest.len() == 64
                && digest
                    .bytes()
                    .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
        });
    snapshot
        || (group == "versions"
            && name.strip_suffix(".json").is_some_and(|id| {
                uuid::Uuid::parse_str(id).is_ok_and(|value| value.to_string() == id)
            }))
}

pub(super) fn is_blocked_path(path: &str) -> bool {
    if !valid_relative(path) {
        return true;
    }
    // Require the exact shared path, including casing. A Windows alias is private.
    if path == IDENTITY_PATH {
        return false;
    }
    let lower = path.to_lowercase();
    for part in lower.split('/') {
        if matches!(
            part,
            ".git" | ".quicknote" | ".quicknote-internal" | ".gitmodules" | "node_modules"
        ) || part.starts_with(".quicknote-") && part != ".quicknote-wiki"
            || part == ".env"
            || part.starts_with(".env.")
            || matches!(
                part,
                ".npmrc" | ".netrc" | ".git-credentials" | "credentials" | "credentials.json"
            )
            || part.starts_with("id_rsa")
            || part.starts_with("id_ed25519")
            || [".key", ".keyx", ".pem", ".pfx", ".p12", ".log", ".tmp"]
                .iter()
                .any(|suffix| part.ends_with(suffix))
        {
            return true;
        }
    }
    if let Some(inside) = wiki_namespace(path) {
        if let Some(metadata) = inside.strip_prefix("metadata/") {
            return !metadata_path(metadata);
        }
        return !crate::services::notes::is_markdown(inside)
            || inside
                .split('/')
                .any(|part| part.starts_with('.') || part.eq_ignore_ascii_case("metadata"));
    }
    false
}

pub(super) fn known_secret(bytes: &[u8]) -> bool {
    static PATTERNS: OnceLock<Regex> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        Regex::new(concat!(
            r#"(?i-u)(?:\b(?:gh[pousr]_|github_pat_|sk-)[A-Z0-9_-]{16,}"#,
            r#"|-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----"#,
            r#"|https?://[^\s/:@<>]{1,160}:[^\s/@<>]{4,}@[A-Z0-9]"#,
            r#"|\bauthorization\s*:\s*(?:bearer|basic)\s+[A-Z0-9_+/=-]{12,}"#,
            r#"|\b(?:access_token|refresh_token|gitee_token|gitee_pat|github_token|"#,
            r#"openai_api_key|client_secret)[\x20\t\x22\x27]*[:=][\x20\t\x22\x27]*[A-Z0-9_+/=-]{12,})"#,
        ))
        .expect("static sensitive-value patterns")
    }).is_match(bytes)
}

pub(super) fn lineage(bytes: &[u8]) -> Result<String, AppError> {
    let object: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| blocked())?;
    let object = object.as_object().ok_or_else(blocked)?;
    let valid_keys = object.keys().all(|key| {
        matches!(
            key.as_str(),
            "schemaVersion" | "workspaceLineageId" | "createdAt"
        )
    });
    let lineage = object
        .get("workspaceLineageId")
        .and_then(serde_json::Value::as_str)
        .unwrap_or_default();
    if !valid_keys
        || lineage.is_empty()
        || lineage.len() > 128
        || !lineage
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
        || object
            .get("schemaVersion")
            .is_some_and(|value| value.as_u64() != Some(1))
        || object.get("createdAt").is_some_and(|value| {
            !value.is_null()
                && !value
                    .as_str()
                    .is_some_and(|text| chrono::DateTime::parse_from_rfc3339(text).is_ok())
        })
    {
        return Err(blocked());
    }
    Ok(lineage.to_string())
}

fn checked_metadata(path: &str, bytes: &[u8]) -> Result<(), AppError> {
    let Some(inside) = wiki_namespace(path) else {
        return Ok(());
    };
    if inside == "metadata/manifest.json" {
        let value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| blocked())?;
        let manifest: WikiManifest =
            serde_json::from_value(value.clone()).map_err(|_| blocked())?;
        let (source, _) = path.rsplit_once(".quicknote-wiki/").ok_or_else(blocked)?;
        let source = source.trim_end_matches('/');
        if manifest.schema_version != 1
            || manifest.source_root_relative != source
            || serde_json::to_value(manifest).map_err(|_| blocked())? != value
        {
            return Err(blocked());
        }
    } else if let Some(id) = inside
        .strip_prefix("metadata/versions/")
        .and_then(|value| value.strip_suffix(".json"))
    {
        let mut value: serde_json::Value = serde_json::from_slice(bytes).map_err(|_| blocked())?;
        let documents = value
            .as_object_mut()
            .and_then(|object| object.remove("documents"))
            .ok_or_else(blocked)?;
        let parsed_documents: Vec<WikiDocument> =
            serde_json::from_value(documents.clone()).map_err(|_| blocked())?;
        let release: WikiRelease = serde_json::from_value(value.clone()).map_err(|_| blocked())?;
        if release.release_id != id
            || serde_json::to_value(release).map_err(|_| blocked())? != value
            || serde_json::to_value(parsed_documents).map_err(|_| blocked())? != documents
        {
            return Err(blocked());
        }
    } else if let Some((group, filename)) = inside
        .strip_prefix("metadata/")
        .and_then(|rest| rest.split_once('/'))
    {
        if matches!(group, "bases" | "versions")
            && filename
                .strip_suffix(".md")
                .is_some_and(|digest| portable_revision(bytes) != format!("wiki-v1:{digest}"))
        {
            return Err(blocked());
        }
    }
    Ok(())
}

/// The reserved vault name must never be a way to upload plaintext. This
/// structural check does not unlock the vault or replace authenticated opening.
pub(crate) fn check_vault_file(path: &str, bytes: &[u8]) -> Result<(), AppError> {
    if path.eq_ignore_ascii_case(VAULT_FILE) && (path != VAULT_FILE || !is_vault_payload(bytes)) {
        return Err(AppError::new(
            ErrorCode::GitMergeConflict,
            "保险库文件名称或加密格式不正确，已停止同步。请先检查密码保险库。",
        ));
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn vault_fixture() -> &'static [u8] {
    static ENCRYPTED: OnceLock<Vec<u8>> = OnceLock::new();
    ENCRYPTED.get_or_init(|| crate::services::vault::test_vault_bytes("sync-vault"))
}

fn checked_content(path: Option<&str>, bytes: &[u8]) -> Result<(), AppError> {
    if known_secret(bytes) {
        return Err(blocked());
    }
    if let Some(path) = path {
        check_vault_file(path, bytes)?;
        if path == IDENTITY_PATH {
            lineage(bytes)?;
        } else {
            checked_metadata(path, bytes)?;
        }
    }
    Ok(())
}

pub(super) fn worktree_revision(root: &Path, relative: &str) -> Result<Option<String>, AppError> {
    let Some(bytes) = worktree_bytes(root, relative, MAX_FILE_BYTES)? else {
        return Ok(None);
    };
    checked_content(Some(relative), &bytes)?;
    Ok(Some(format!("{:x}", Sha256::digest(bytes))))
}

pub(super) fn worktree_bytes(
    root: &Path,
    relative: &str,
    limit: usize,
) -> Result<Option<Vec<u8>>, AppError> {
    let Some(target) = worktree_file_path(root, relative)? else {
        return Ok(None);
    };
    let mut bytes = Vec::new();
    open_bounded_regular_file(&target, limit, "Git")?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(blocked());
    }
    Ok(Some(bytes))
}

fn worktree_file_path(root: &Path, relative: &str) -> Result<Option<PathBuf>, AppError> {
    if is_blocked_path(relative) {
        return Err(blocked());
    }
    let mut target = root.canonicalize()?;
    for part in relative.split('/') {
        target.push(part);
        match fs::symlink_metadata(&target) {
            Ok(metadata) if wiki_link(&metadata) => return Err(blocked()),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
        }
    }
    Ok(Some(target))
}

fn changed_merge_file() -> AppError {
    AppError::new(
        ErrorCode::GitMergeConflict,
        "待删除的合并文件已发生变化，请检查保留的文件后重新审阅。",
    )
}

fn match_merge_file(file: &mut fs::File, path: &Path, expected: &[u8]) -> Result<(), AppError> {
    verify_bounded_regular_file(file, path, MAX_FILE_BYTES, "Git")?;
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes != expected {
        return Err(changed_merge_file());
    }
    Ok(())
}

pub(super) fn remove_reviewed_merge_file(
    root: &Path,
    relative: &str,
    incoming: Option<&[u8]>,
) -> Result<(), AppError> {
    let Some(target) = worktree_file_path(root, relative)? else {
        return Ok(());
    };
    let expected = incoming.ok_or_else(changed_merge_file)?;
    remove_matching_merge_file(root, &target, expected)
}

#[cfg(windows)]
fn remove_matching_merge_file(
    _root: &Path,
    target: &Path,
    expected: &[u8],
) -> Result<(), AppError> {
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, DELETE, FILE_DISPOSITION_INFO,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_SHARE_READ,
    };

    // Block writers and replacements while checking and deleting the same open file.
    let mut file = fs::OpenOptions::new()
        .access_mode(FILE_GENERIC_READ | DELETE)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(target)?;
    match_merge_file(&mut file, target, expected)?;
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // The buffer and verified file handle remain valid for the call.
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            std::ptr::from_ref(&disposition).cast(),
            std::mem::size_of_val(&disposition) as u32,
        )
    } == 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    drop(file);
    match fs::symlink_metadata(target) {
        Ok(_) => Err(changed_merge_file()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error.into()),
    }
}

#[cfg(not(windows))]
fn remove_matching_merge_file(root: &Path, target: &Path, expected: &[u8]) -> Result<(), AppError> {
    let holding = root
        .canonicalize()?
        .join(".git")
        .join(format!("quicknote-merge-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&holding)?;
    let moved = holding.join("preserved");
    if let Err(error) = fs::rename(target, &moved) {
        let _ = fs::remove_dir(&holding);
        return Err(error.into());
    }
    let result = (|| {
        let mut file = open_bounded_regular_file(&moved, MAX_FILE_BYTES, "Git")?;
        match_merge_file(&mut file, &moved, expected)?;
        fs::remove_file(&moved)?;
        Ok(())
    })();
    if result.is_err() && fs::hard_link(&moved, target).is_ok() {
        let _ = fs::remove_file(&moved);
    }
    if !matches!(fs::symlink_metadata(&moved), Err(error) if error.kind() == std::io::ErrorKind::NotFound)
    {
        return Err(AppError::new(
            ErrorCode::GitMergeConflict,
            format!("合并文件已保留在 {}，请手工恢复。", holding.display()),
        ));
    }
    let _ = fs::remove_dir(&holding);
    result
}

#[cfg(test)]
#[test]
fn reviewed_merge_deletion_keeps_changed_or_open_for_write_file() {
    let root = tempfile::tempdir().expect("建立合并测试目录");
    fs::create_dir(root.path().join(".git")).expect("建立临时 Git 目录");
    let path = root.path().join("note.md");
    let incoming = b"reviewed remote bytes";
    fs::write(&path, b"new edit").expect("写入并发编辑");
    assert!(remove_reviewed_merge_file(root.path(), "note.md", Some(incoming)).is_err());
    assert_eq!(fs::read(&path).expect("保留并发编辑"), b"new edit");

    fs::write(&path, incoming).expect("写入已确认内容");
    #[cfg(windows)]
    {
        let writer = fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .expect("保持写入句柄");
        assert!(remove_reviewed_merge_file(root.path(), "note.md", Some(incoming)).is_err());
        assert_eq!(fs::read(&path).expect("写入期间保留文件"), incoming);
        drop(writer);
    }
    remove_reviewed_merge_file(root.path(), "note.md", Some(incoming)).expect("删除已确认内容");
    assert!(!path.exists());
}

fn checked_git(
    root: &Path,
    args: &[&str],
    input: Option<Vec<u8>>,
    limit: usize,
) -> Result<Vec<u8>, AppError> {
    let output = runner::run_git_bytes_input(root, args, SCAN_TIMEOUT, None, input, limit)?;
    if !output.success || output.truncated {
        return Err(blocked());
    }
    Ok(output.stdout)
}

pub(super) fn validate_repository_config(root: &Path) -> Result<(), AppError> {
    validate_repository_config_for_scope(root, false)
}

pub(super) fn validate_repository_config_for_scope(
    root: &Path,
    managed_scope: bool,
) -> Result<(), AppError> {
    let git = root.join(".git");
    match fs::symlink_metadata(&git) {
        Ok(metadata) if !metadata.is_dir() || wiki_link(&metadata) => return Err(blocked()),
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.into()),
    }
    for relative in ["config", "index", "refs", "objects", "objects/info"] {
        match fs::symlink_metadata(git.join(relative)) {
            Ok(metadata) if wiki_link(&metadata) => return Err(blocked()),
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
    }
    if ["commondir", "objects/info/alternates", "info/grafts"]
        .iter()
        .any(|path| git.join(path).exists())
    {
        return Err(blocked());
    }
    // QuickNote stores just two managed keys in .git/config. Worktree-specific
    // config and sparse directory entries remain unsupported.
    match fs::symlink_metadata(git.join("config.worktree")) {
        Ok(_) => return Err(blocked()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }
    let config = checked_git(
        root,
        &[
            "config",
            "--local",
            "--no-includes",
            "--name-only",
            "--null",
            "--list",
        ],
        None,
        runner::OUTPUT_LIMIT,
    )?;
    let config = std::str::from_utf8(&config).map_err(|_| blocked())?;
    for entry in config.split_terminator('\0') {
        let key = entry.to_ascii_lowercase();
        if managed_scope
            && matches!(
                key.as_str(),
                "core.sparsecheckout" | "core.sparsecheckoutcone"
            )
        {
            continue;
        }
        let remote_alias = key
            .strip_prefix("remote.")
            .and_then(|part| part.rsplit_once('.'))
            .is_some_and(|(name, _)| name.starts_with('/') || name.contains([':', '\\']));
        if [
            "include.",
            "includeif.",
            "url.",
            "filter.",
            "http.",
            "credential.",
            "extensions.",
            "protocol.",
            "submodule.",
        ]
        .iter()
        .any(|prefix| key.starts_with(prefix))
            || remote_alias
            || key.starts_with("merge.")
                && (key.ends_with(".driver") || key.ends_with(".recursive"))
            || key.starts_with("diff.") && (key.ends_with(".command") || key.ends_with(".textconv"))
            || key.starts_with("remote.")
                && [
                    ".vcs",
                    ".uploadpack",
                    ".receivepack",
                    ".promisor",
                    ".partialclonefilter",
                ]
                .iter()
                .any(|suffix| key.ends_with(suffix))
            || matches!(
                key.as_str(),
                "core.worktree"
                    | "core.alternaterefscommand"
                    | "core.sshcommand"
                    | "core.gitproxy"
                    | "core.attributesfile"
                    | "core.sparsecheckout"
                    | "core.sparsecheckoutcone"
                    | "index.sparse"
                    | "core.splitindex"
            )
        {
            return Err(AppError::invalid_argument("Git 仓库包含 QuickNote 无法安全使用的本地配置，请在 Git 中检查配置或改用独立克隆。"));
        }
    }
    Ok(())
}

/// Each listed object is checked once; path-specific checks can share that same object.
type Objects = BTreeMap<String, BTreeSet<String>>;

fn add_checked_path(
    objects: &mut Objects,
    id: &str,
    mode: &str,
    path: &str,
) -> Result<(), AppError> {
    if !oid(id) || !matches!(mode, "100644" | "100755") || is_blocked_path(path) {
        return Err(blocked());
    }
    let paths = objects.entry(id.to_string()).or_default();
    if path == IDENTITY_PATH
        || path.eq_ignore_ascii_case(VAULT_FILE)
        || wiki_namespace(path).is_some_and(|inside| inside.starts_with("metadata/"))
    {
        paths.insert(path.to_string());
    }
    Ok(())
}

fn scan_objects(
    root: &Path,
    objects: Objects,
    reviewed_digests: Option<&BTreeMap<String, &str>>,
) -> Result<(), AppError> {
    if objects.is_empty() {
        return Ok(());
    }
    let input: String = objects.keys().map(|id| format!("{id}\n")).collect();
    let sizes = checked_git(
        root,
        &[
            "cat-file",
            "--batch-check=%(objectname) %(objecttype) %(objectsize)",
        ],
        Some(input.into_bytes()),
        runner::BINARY_OUTPUT_LIMIT,
    )?;
    let sizes = std::str::from_utf8(&sizes).map_err(|_| blocked())?;
    let mut all_bytes = 0usize;
    let mut records = Vec::new();
    for line in sizes.lines() {
        let mut columns = line.split(' ');
        let id = columns
            .next()
            .filter(|id| objects.contains_key(*id))
            .ok_or_else(blocked)?;
        let kind = columns.next().ok_or_else(blocked)?;
        let size = columns
            .next()
            .and_then(|value| value.parse::<usize>().ok())
            .ok_or_else(blocked)?;
        if columns.next().is_some() || !matches!(kind, "blob" | "tree" | "commit" | "tag") {
            return Err(blocked());
        }
        if kind != "tree" {
            all_bytes = all_bytes.checked_add(size).ok_or_else(blocked)?;
            if size > MAX_FILE_BYTES || all_bytes > MAX_SCAN_BYTES {
                return Err(blocked());
            }
            records.push((id, kind, size));
        }
    }
    if sizes.lines().count() != objects.len() {
        return Err(blocked());
    }
    let mut remaining = records.as_slice();
    while !remaining.is_empty() {
        let mut limit = 0;
        let count = remaining
            .iter()
            .take(1024)
            .take_while(|(_, _, bytes)| {
                if limit > 0 && limit + bytes + 128 > 4 * 1024 * 1024 {
                    return false;
                }
                limit += bytes + 128;
                true
            })
            .count();
        let (batch, next) = remaining.split_at(count);
        remaining = next;
        let input: String = batch.iter().map(|(id, _, _)| format!("{id}\n")).collect();
        let data = checked_git(
            root,
            &["cat-file", "--batch"],
            Some(input.into_bytes()),
            limit,
        )?;
        let mut data = data.as_slice();
        for (id, kind, size) in batch {
            let header = format!("{id} {kind} {size}\n");
            data = data.strip_prefix(header.as_bytes()).ok_or_else(blocked)?;
            let (bytes, rest) = data.split_at_checked(*size).ok_or_else(blocked)?;
            data = rest.strip_prefix(b"\n").ok_or_else(blocked)?;
            if let Some(expected) = reviewed_digests.and_then(|digests| digests.get(*id)) {
                if *kind != "blob" || format!("{:x}", Sha256::digest(bytes)) != *expected {
                    return Err(reviewed_bytes_mismatch());
                }
            }
            let paths = objects.get(*id).ok_or_else(blocked)?;
            if paths.is_empty() {
                checked_content(None, bytes)?;
            } else {
                for path in paths {
                    checked_content(Some(path), bytes)?;
                }
            }
        }
        if !data.is_empty() {
            return Err(blocked());
        }
    }
    Ok(())
}

fn reviewed_bytes_mismatch() -> AppError {
    AppError::new(
        ErrorCode::GitMergeConflict,
        "暂存内容与已确认的原始字节不一致。请检查文件变动或 Git 换行/属性转换，再重新预览。",
    )
}

pub(super) fn validate_reviewed_blobs<'a>(
    root: &Path,
    rows: impl IntoIterator<Item = (&'a str, &'a str, &'a str, &'a str)>,
) -> Result<(), AppError> {
    let mut objects = Objects::new();
    let mut digests = BTreeMap::new();
    for (id, mode, path, sha256) in rows {
        add_checked_path(&mut objects, id, mode, path)?;
        if digests
            .insert(id.to_string(), sha256)
            .is_some_and(|existing| existing != sha256)
        {
            return Err(reviewed_bytes_mismatch());
        }
    }
    scan_objects(root, objects, Some(&digests))
}

pub(super) fn validate_index(root: &Path) -> Result<(), AppError> {
    let data = checked_git(
        root,
        &["ls-files", "--stage", "-z"],
        None,
        runner::BINARY_OUTPUT_LIMIT,
    )?;
    let text = std::str::from_utf8(&data).map_err(|_| blocked())?;
    let pending = checked_git(
        root,
        &[
            "diff",
            "--cached",
            "--name-only",
            "--diff-filter=ACMRT",
            "--no-renames",
            "-z",
        ],
        None,
        runner::BINARY_OUTPUT_LIMIT,
    )?;
    let pending = std::str::from_utf8(&pending).map_err(|_| blocked())?;
    let pending: BTreeSet<_> = pending.split_terminator('\0').collect();
    let mut objects = Objects::new();
    let mut seen = BTreeSet::new();
    for entry in text.split_terminator('\0') {
        let (info, path) = entry.split_once('\t').ok_or_else(blocked)?;
        let mut columns = info.split(' ');
        let mode = columns.next().ok_or_else(blocked)?;
        let id = columns.next().ok_or_else(blocked)?;
        if columns.next() != Some("0")
            || columns.next().is_some()
            || !seen.insert(path.to_lowercase())
        {
            return Err(blocked());
        }
        if !matches!(mode, "100644" | "100755") || !oid(id) || is_blocked_path(path) {
            return Err(blocked());
        }
        if pending.contains(path) {
            add_checked_path(&mut objects, id, mode, path)?;
        }
    }
    scan_objects(root, objects, None)
}

pub(super) fn validate_history(
    root: &Path,
    head: &str,
    already_shared: Option<&str>,
) -> Result<(), AppError> {
    if !oid(head) || already_shared.is_some_and(|id| !oid(id)) {
        return Err(blocked());
    }
    if already_shared == Some(head) {
        return Ok(());
    }
    let exclude = already_shared.map(|id| format!("^{id}"));
    let mut commits = vec![
        "log",
        "--format=",
        "--raw",
        "--root",
        "--abbrev=64",
        "-z",
        "--no-renames",
        "-m",
        head,
    ];
    commits.extend(exclude.as_deref());
    let data = checked_git(root, &commits, None, runner::BINARY_OUTPUT_LIMIT)?;
    let text = std::str::from_utf8(&data).map_err(|_| blocked())?;
    let mut objects = Objects::new();
    let mut entries = text
        .split_terminator('\0')
        .filter(|entry| !entry.is_empty());
    while let Some(entry) = entries.next() {
        let info = entry
            .trim_start_matches('\n')
            .strip_prefix(':')
            .ok_or_else(blocked)?;
        let columns: Vec<&str> = info.split(' ').collect();
        if let [_, mode, _, id, status] = columns.as_slice() {
            let path = entries.next().ok_or_else(blocked)?;
            if *status != "D" {
                add_checked_path(&mut objects, id, mode, path)?;
            }
        } else {
            return Err(blocked());
        }
    }
    let mut revs = vec!["rev-list", "--objects", "--no-object-names", head];
    revs.extend(exclude.as_deref());
    let data = checked_git(root, &revs, None, runner::BINARY_OUTPUT_LIMIT)?;
    for id in std::str::from_utf8(&data).map_err(|_| blocked())?.lines() {
        if !oid(id) {
            return Err(blocked());
        }
        objects.entry(id.to_string()).or_default();
    }
    scan_objects(root, objects, None)
}

/// A recoverable Git bundle may include the one shared root identity, provided
/// every version in the exported history is a regular file with validated data.
pub(crate) fn safe_lineage_history(root: &Path) -> Result<bool, AppError> {
    let data = checked_git(
        root,
        &[
            "log",
            "--all",
            "--full-history",
            "--format=",
            "--raw",
            "--root",
            "--abbrev=64",
            "-z",
            "--no-renames",
            "-m",
            "--",
            IDENTITY_PATH,
        ],
        None,
        runner::BINARY_OUTPUT_LIMIT,
    )?;
    let text = std::str::from_utf8(&data).map_err(|_| blocked())?;
    let mut entries = text
        .split_terminator('\0')
        .filter(|entry| !entry.is_empty());
    let mut blobs = BTreeSet::new();
    while let Some(record) = entries.next() {
        let info = record
            .trim_start_matches('\n')
            .strip_prefix(':')
            .ok_or_else(blocked)?;
        let parts: Vec<_> = info.split(' ').collect();
        let [old_mode, new_mode, old_oid, new_oid, _] = parts.as_slice() else {
            return Err(blocked());
        };
        if entries.next() != Some(IDENTITY_PATH) {
            return Err(blocked());
        }
        for (mode, id) in [(old_mode, old_oid), (new_mode, new_oid)] {
            if *mode == "000000" {
                continue;
            }
            if !matches!(*mode, "100644" | "100755") || !oid(id) {
                return Ok(false);
            }
            blobs.insert(*id);
        }
    }
    for id in blobs {
        let blob = checked_git(root, &["cat-file", "blob", id], None, runner::OUTPUT_LIMIT)?;
        if checked_content(Some(IDENTITY_PATH), &blob).is_err() {
            return Ok(false);
        }
    }
    Ok(true)
}
