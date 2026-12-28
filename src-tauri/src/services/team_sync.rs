pub(crate) mod activity;
mod resolutions;
pub use resolutions::Decisions;

use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::domain::dto::SyncChange;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;
use crate::filesystem::paths::{directory_identity, WorkspaceRoot};
use crate::git::auth::GitAuth;
use crate::git::team_objects::{
    validate_managed_paths, validate_scope, TeamObjectRepo, MAX_BLOB_BYTES,
};
use crate::git::team_transport::TeamTransport;
use crate::services::notes::is_markdown;

use super::{team_files, trash, wiki_model::wiki_link};

type Files = BTreeMap<String, String>;
const MAX_FILES: usize = 5_000;
const MAX_BODY_BYTES: usize = 128 * 1024 * 1024;
const MAX_STATE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TeamBinding {
    pub id: String,
    pub account_id: String,
    pub account_login: String,
    pub repository_id: String,
    pub owner: String,
    pub repository: String,
    pub branch: String,
    pub remote_directory: String,
    pub remote_url: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamPreview {
    pub revision: String,
    pub local_changes: Vec<SyncChange>,
    pub remote_changes: Vec<SyncChange>,
    pub conflicts: Vec<SyncChange>,
    pub details: Vec<resolutions::Summary>,
    pub resolutions: Vec<resolutions::Outcome>,
    pub can_execute: bool,
    pub remote_head: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamResult {
    pub uploaded: usize,
    pub downloaded: usize,
    pub message: String,
}

pub struct TeamContext<'a> {
    pub directory: &'a Path,
    pub data_dir: &'a Path,
    pub partition: &'a str,
    pub root: &'a WorkspaceRoot,
    pub binding: &'a TeamBinding,
    pub auth: &'a GitAuth,
}

struct TransferPlan {
    upload: BTreeMap<String, Option<String>>,
    download: BTreeMap<String, Option<String>>,
    conflicts: Vec<SyncChange>,
    next: Files,
}

struct Prepared {
    objects: TeamObjectRepo,
    transport: TeamTransport,
    head: String,
    revision: String,
    plan: TransferPlan,
    baseline: Files,
    local_ids: Files,
    remote: Files,
    reserved: BTreeSet<String>,
    local: BTreeMap<String, Vec<u8>>,
    // The remote attachment candidates must also be checked against existing
    // local files that were not linked by any local note.
    managed: Files,
    remote_notes: BTreeMap<String, Vec<u8>>,
}

pub fn load_binding(directory: &Path) -> Result<Option<TeamBinding>, AppError> {
    let binding: Option<TeamBinding> = read_state(&directory.join("binding.json"))?;
    if let Some(binding) = binding.as_ref() {
        validate_binding(binding)?;
    }
    Ok(binding)
}

pub fn save_binding(directory: &Path, binding: &TeamBinding) -> Result<(), AppError> {
    validate_binding(binding)?;
    write_state(&directory.join("binding.json"), binding)
}

pub fn unbind(directory: &Path) -> Result<(), AppError> {
    fs::remove_file(directory.join("binding.json"))?;
    Ok(())
}

pub fn require_whole_mode(directory: &Path) -> Result<(), AppError> {
    if load_binding(directory)?.is_some() {
        return Err(AppError::new(
            ErrorCode::SyncDisabled,
            "此工作区正在使用团队目录同步，请在「团队目录」中操作",
        ));
    }
    Ok(())
}

fn validate_binding(binding: &TeamBinding) -> Result<(), AppError> {
    if !Uuid::parse_str(&binding.id).is_ok_and(|value| value.to_string() == binding.id)
        || binding.account_id.is_empty()
        || binding.repository_id.is_empty()
        || binding.owner.is_empty()
        || binding.repository.is_empty()
    {
        return Err(invalid_state());
    }
    validate_scope(&binding.remote_directory)?;
    crate::git::sync::validate_branch(&binding.branch)?;
    Ok(())
}

fn baseline_path(context: &TeamContext<'_>) -> std::path::PathBuf {
    context
        .directory
        .join(format!("baseline-{}.json", context.binding.id))
}

fn load_baseline(context: &TeamContext<'_>) -> Result<Files, AppError> {
    let baseline: Files = read_state(&baseline_path(context))?.unwrap_or_default();
    if baseline.len() > MAX_FILES
        || baseline.values().any(|id| {
            id.len() != 40
                || !id
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
    {
        return Err(invalid_state());
    }
    validate_managed_paths(baseline.keys().map(String::as_str))?;
    for path in baseline.keys() {
        validate_scope(path)?;
    }
    Ok(baseline)
}

pub async fn verify_destination(
    directory: &Path,
    binding: &TeamBinding,
    auth: &GitAuth,
) -> Result<(), AppError> {
    validate_binding(binding)?;
    let transport = TeamTransport::new(&binding.remote_url, auth)?;
    let pack = transport.fetch_branch(&binding.branch, None).await?;
    fs::create_dir_all(directory)?;
    let objects = TeamObjectRepo::new(directory)?;
    objects.accept_metadata_pack(pack.bytes, &pack.head)?;
    objects.scoped_files(&pack.head, &binding.remote_directory)?;
    Ok(())
}

async fn prepare(context: &TeamContext<'_>) -> Result<Prepared, AppError> {
    validate_binding(context.binding)?;
    let baseline = load_baseline(context)?;
    let root_id = directory_identity(context.root.path())?;
    let transport = TeamTransport::new(&context.binding.remote_url, context.auth)?;
    let pack = transport
        .fetch_branch(&context.binding.branch, None)
        .await?;
    let objects = TeamObjectRepo::new(context.directory)?;
    objects.accept_metadata_pack(pack.bytes, &pack.head)?;
    let remote_all = objects.scoped_files(&pack.head, &context.binding.remote_directory)?;
    let mut remote_notes = BTreeMap::new();
    let mut body_size = 0usize;
    let primary_count = remote_all
        .keys()
        .filter(|path| team_files::primary_file(path))
        .count();
    if primary_count > MAX_FILES {
        return Err(over_limit());
    }
    // Only ask for body objects identified by paths inside the pinned tree.
    // Read notes to discover relative attachments, and check the encrypted
    // root vault before presenting a plan that could replace a local vault.
    for (path, oid) in remote_all
        .iter()
        .filter(|(path, _)| team_files::primary_file(path))
    {
        let body = read_remote(&transport, &objects, oid).await?;
        count_bytes(&mut body_size, body.len())?;
        crate::git::payload::check_vault_file(path, &body)?;
        remote_notes.insert(path.clone(), body);
    }
    let candidates = team_files::remote_candidates(&remote_notes, &baseline)?;
    let managed: Files = baseline
        .iter()
        .chain(
            remote_all
                .iter()
                .filter(|(path, _)| candidates.contains(*path)),
        )
        .map(|(path, id)| (path.clone(), id.clone()))
        .collect();
    let local = team_files::collect_local(context.root, &managed)?;
    let reserved =
        resolutions::reserved_paths(remote_all.keys().chain(local.keys()).chain(baseline.keys()));
    let remote: Files = remote_all
        .into_iter()
        .filter(|(path, _)| {
            team_files::primary_file(path) || candidates.contains(path) || local.contains_key(path)
        })
        .collect();
    let mut local_ids = BTreeMap::new();
    for (path, bytes) in &local {
        local_ids.insert(path.clone(), objects.hash_blob(bytes.clone())?);
    }
    let plan = make_plan(&baseline, &local_ids, &remote);
    if plan.next.len() > MAX_FILES || remote.len() > MAX_FILES {
        return Err(over_limit());
    }
    validate_managed_paths(plan.next.keys().map(String::as_str))?;
    if plan.conflicts.is_empty() {
        validate_destinations(context.root, plan.download.keys(), &local)?;
        serialized_state(&plan.next)?;
    }
    // Deliberately bind the scoped contents instead of the branch's full HEAD.
    // A sibling's change can be incorporated as a new parent after revalidation.
    let reviewed = serde_json::to_vec(&(
        context.binding,
        context.partition,
        root_id,
        &baseline,
        &local_ids,
        &remote,
    ))
    .map_err(|_| invalid_state())?;
    let revision = crate::services::notes::revision_of(&reviewed);
    Ok(Prepared {
        objects,
        transport,
        head: pack.head,
        revision,
        plan,
        baseline,
        local_ids,
        remote,
        reserved,
        local,
        managed,
        remote_notes,
    })
}

async fn read_remote(
    transport: &TeamTransport,
    objects: &TeamObjectRepo,
    oid: &str,
) -> Result<Vec<u8>, AppError> {
    if let Ok(bytes) = objects.blob(oid) {
        return Ok(bytes);
    }
    let pack = transport.fetch_blob(oid).await?;
    objects.accept_blob_pack(pack, oid)
}

fn make_plan(baseline: &Files, local: &Files, remote: &Files) -> TransferPlan {
    let keys: BTreeSet<_> = baseline
        .keys()
        .chain(local.keys())
        .chain(remote.keys())
        .collect();
    let mut plan = TransferPlan {
        upload: BTreeMap::new(),
        download: BTreeMap::new(),
        conflicts: Vec::new(),
        next: BTreeMap::new(),
    };
    for path in keys {
        let a = local.get(path);
        let b = remote.get(path);
        let base = baseline.get(path);
        let chosen = if a == b {
            a
        } else if b == base {
            plan.upload.insert(path.clone(), a.cloned());
            a
        } else if a == base {
            plan.download.insert(path.clone(), b.cloned());
            b
        } else {
            let kind = if a.is_none() || b.is_none() {
                "delete-modify"
            } else {
                "conflict"
            };
            plan.conflicts.push(change(path, kind, "both"));
            a
        };
        if let Some(id) = chosen {
            plan.next.insert(path.clone(), id.clone());
        }
    }
    plan
}

fn change(path: &str, kind: &str, direction: &str) -> SyncChange {
    SyncChange {
        path: path.to_owned(),
        kind: kind.to_owned(),
        direction: direction.to_owned(),
        is_binary: !is_markdown(path),
        old_path: None,
    }
}

fn change_kind(baseline: &Files, path: &str, id: &Option<String>) -> &'static str {
    if id.is_none() {
        "deleted"
    } else if baseline.contains_key(path) {
        "modified"
    } else {
        "added"
    }
}

fn resolve(
    prepared: &mut Prepared,
    root: &WorkspaceRoot,
    decisions: Option<&Decisions>,
) -> Result<Vec<resolutions::Outcome>, AppError> {
    let Some(decisions) = decisions else {
        return Ok(Vec::new());
    };
    let (revision, results) = resolutions::apply(
        &prepared.revision,
        decisions,
        &mut prepared.plan,
        resolutions::Sources {
            root,
            local: &prepared.local_ids,
            remote: &prepared.remote,
            reserved: &mut prepared.reserved,
        },
    )?;
    validate_destinations(root, prepared.plan.download.keys(), &prepared.local)?;
    prepared.revision = revision;
    Ok(results)
}

pub async fn preview(
    context: TeamContext<'_>,
    decisions: Option<&Decisions>,
) -> Result<TeamPreview, AppError> {
    let mut prepared = prepare(&context).await?;
    let resolutions = resolve(&mut prepared, context.root, decisions)?;
    let details = resolutions::summaries(&prepared);
    let plan = prepared.plan;
    Ok(TeamPreview {
        details,
        resolutions,
        revision: prepared.revision,
        local_changes: plan
            .upload
            .iter()
            .map(|(path, id)| {
                change(
                    path,
                    change_kind(&prepared.baseline, path, id),
                    "local-to-remote",
                )
            })
            .collect(),
        remote_changes: plan
            .download
            .iter()
            .map(|(path, id)| {
                change(
                    path,
                    change_kind(&prepared.baseline, path, id),
                    "remote-to-local",
                )
            })
            .collect(),
        can_execute: plan.conflicts.is_empty(),
        conflicts: plan.conflicts,
        remote_head: prepared.head,
    })
}

pub async fn execute(
    context: TeamContext<'_>,
    expected_revision: &str,
    decisions: Option<&Decisions>,
    cancel: &AtomicBool,
    note_locks: &Mutex<()>,
    reverify: impl Fn() -> Result<(), AppError>,
) -> Result<TeamResult, AppError> {
    if expected_revision.is_empty() {
        return Err(stale());
    }
    for attempt in 0..2 {
        check_cancel(cancel)?;
        let mut prepared = prepare(&context).await?;
        resolve(&mut prepared, context.root, decisions)?;
        if prepared.revision != expected_revision || !prepared.plan.conflicts.is_empty() {
            return Err(stale());
        }
        let incoming = download_changes(&prepared, cancel).await?;
        if prepared
            .transport
            .branch_head(&context.binding.branch)
            .await?
            != prepared.head
        {
            continue;
        }
        match complete(
            &context, &prepared, &incoming, cancel, note_locks, &reverify,
        ) {
            Ok(result) => return Ok(result),
            Err(TransferFailure::Local(error)) => return Err(error),
            Err(TransferFailure::Push(error)) => {
                if attempt != 0
                    || !prepared
                        .transport
                        .branch_head(&context.binding.branch)
                        .await
                        .is_ok_and(|head| head != prepared.head)
                {
                    return Err(error);
                }
                // If the result was ambiguous, a fresh plan must still match
                // the user's approved contents before sending another commit.
            }
        }
    }
    Err(stale())
}

async fn download_changes(prepared: &Prepared, cancel: &AtomicBool) -> Result<Incoming, AppError> {
    let mut incoming = BTreeMap::new();
    let mut body_size = 0usize;
    for (path, id) in &prepared.plan.download {
        check_cancel(cancel)?;
        let body = match id {
            Some(oid) => {
                let bytes = if let Some(existing) = prepared.remote_notes.get(path) {
                    existing.clone()
                } else {
                    read_remote(&prepared.transport, &prepared.objects, oid).await?
                };
                count_bytes(&mut body_size, bytes.len())?;
                Some(bytes)
            }
            None => None,
        };
        incoming.insert(path.clone(), body);
    }
    Ok(incoming)
}

enum TransferFailure {
    Local(AppError),
    Push(AppError),
}

impl From<AppError> for TransferFailure {
    fn from(error: AppError) -> Self {
        Self::Local(error)
    }
}

fn complete(
    context: &TeamContext<'_>,
    prepared: &Prepared,
    incoming: &Incoming,
    cancel: &AtomicBool,
    note_locks: &Mutex<()>,
    reverify: impl Fn() -> Result<(), AppError>,
) -> Result<TeamResult, TransferFailure> {
    check_cancel(cancel)?;
    let revision = prepared.objects.commit_scope(
        &prepared.head,
        &context.binding.remote_directory,
        &prepared.plan.upload,
    )?;
    // Prevent QuickNote editors from racing the final checks and writes.
    let _write = note_locks
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    reverify()?;
    if load_baseline(context)? != prepared.baseline
        || team_files::collect_local(context.root, &prepared.managed)? != prepared.local
    {
        return Err(stale().into());
    }
    let baseline = serialized_state(&prepared.plan.next)?;
    let backups = prepare_incoming(context, incoming, &prepared.local)?;
    check_cancel(cancel)?;
    if revision != prepared.head {
        prepared
            .objects
            .push(
                &context.binding.remote_url,
                &context.binding.branch,
                &prepared.head,
                &revision,
                context.auth,
            )
            .map_err(TransferFailure::Push)?;
    }
    reverify()?;
    apply_incoming(context, incoming, &prepared.local, backups.as_deref())?;
    atomic::write_atomic(&baseline_path(context), &baseline)?;
    Ok(TeamResult {
        uploaded: prepared.plan.upload.len(),
        downloaded: prepared.plan.download.len(),
        message: "团队目录同步完成".to_owned(),
    })
}

type Incoming = BTreeMap<String, Option<Vec<u8>>>;

fn validate_destinations<'a>(
    root: &WorkspaceRoot,
    paths: impl IntoIterator<Item = &'a String>,
    expected: &BTreeMap<String, Vec<u8>>,
) -> Result<(), AppError> {
    for path in paths {
        let target = team_files::checked_target(root, path, false)?;
        if read_existing(&target)?.as_ref() != expected.get(path) {
            return Err(stale());
        }
    }
    Ok(())
}

fn prepare_incoming(
    context: &TeamContext<'_>,
    incoming: &Incoming,
    expected: &BTreeMap<String, Vec<u8>>,
) -> Result<Option<std::path::PathBuf>, AppError> {
    let mut backup = None;
    for path in incoming.keys() {
        let target = team_files::checked_target(context.root, path, false)?;
        let original = read_existing(&target)?;
        if original.as_ref() != expected.get(path) {
            return Err(stale());
        }
        if let Some(bytes) = original {
            let snapshot = backup.get_or_insert_with(|| {
                context
                    .directory
                    .join("recovery")
                    .join(Uuid::new_v4().to_string())
            });
            atomic::write_atomic(&snapshot.join(path), &bytes)?;
        }
    }
    Ok(backup)
}

fn apply_incoming(
    context: &TeamContext<'_>,
    incoming: &Incoming,
    expected: &BTreeMap<String, Vec<u8>>,
    backup: Option<&Path>,
) -> Result<(), AppError> {
    let result = (|| {
        for (path, body) in incoming {
            let target = team_files::checked_target(context.root, path, body.is_some())?;
            let original = read_existing(&target)?;
            if original.as_ref() != expected.get(path) {
                return Err(stale());
            }
            match (body, original) {
                (Some(bytes), Some(_)) => atomic::write_atomic(&target, bytes)?,
                (Some(bytes), None) => {
                    let parent = target.parent().ok_or_else(stale)?;
                    let mut file = tempfile::NamedTempFile::new_in(parent)?;
                    file.write_all(bytes)?;
                    file.as_file().sync_all()?;
                    file.persist_noclobber(&target)
                        .map_err(|error| AppError::from(error.error))?;
                }
                (None, Some(_)) if is_markdown(path) => {
                    trash::trash(context.data_dir, context.root, context.partition, path)?;
                }
                (None, Some(_)) => fs::remove_file(&target)?,
                (None, None) => {}
            }
        }
        Ok(())
    })();
    result.map_err(|error: AppError| match backup {
        Some(path) => error.with_details(format!("本机原文件副本位于 {}", path.display())),
        None => error,
    })
}

fn read_existing(path: &Path) -> Result<Option<Vec<u8>>, AppError> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if metadata.len() > MAX_BLOB_BYTES as u64 || !metadata.is_file() || wiki_link(&metadata) {
        return Err(stale());
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_BLOB_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BLOB_BYTES {
        return Err(over_limit());
    }
    Ok(Some(bytes))
}

fn read_state<T: serde::de::DeserializeOwned>(path: &Path) -> Result<Option<T>, AppError> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error.into()),
    };
    if !metadata.is_file() || wiki_link(&metadata) || metadata.len() > MAX_STATE_BYTES as u64 {
        return Err(invalid_state());
    }
    let mut bytes = Vec::new();
    File::open(path)?
        .take(MAX_STATE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_STATE_BYTES {
        return Err(invalid_state());
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| invalid_state())
}

fn serialized_state<T: Serialize>(value: &T) -> Result<Vec<u8>, AppError> {
    let bytes = serde_json::to_vec(value).map_err(|_| invalid_state())?;
    if bytes.len() > MAX_STATE_BYTES {
        return Err(invalid_state());
    }
    Ok(bytes)
}

fn write_state<T: Serialize>(path: &Path, value: &T) -> Result<(), AppError> {
    atomic::write_atomic(path, &serialized_state(value)?)
}

fn check_cancel(cancel: &AtomicBool) -> Result<(), AppError> {
    if cancel.load(Ordering::SeqCst) {
        return Err(AppError::new(
            ErrorCode::OperationCancelled,
            "团队目录同步已取消",
        ));
    }
    Ok(())
}

fn invalid_state() -> AppError {
    AppError::new(ErrorCode::WorkspaceInvalid, "团队目录同步状态无法验证")
}

fn stale() -> AppError {
    AppError::new(
        ErrorCode::ExternalModificationConflict,
        "团队目录、文件或确认内容已变化，请重新预览",
    )
}

fn over_limit() -> AppError {
    AppError::new(
        ErrorCode::InvalidArgument,
        "团队目录同步的文件数量或内容超过限制",
    )
}

fn count_bytes(total: &mut usize, bytes: usize) -> Result<(), AppError> {
    *total += bytes;
    if *total > MAX_BODY_BYTES {
        return Err(over_limit());
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn both_upload_for_test(
    root: &WorkspaceRoot,
    local: &Files,
    remote: &Files,
) -> BTreeMap<String, Option<String>> {
    let mut plan = make_plan(&Files::new(), local, remote);
    let choices:Decisions=serde_json::from_value(serde_json::json!({
        "originalRevision":"reviewed",
        "choices":plan.conflicts.iter().map(|c|serde_json::json!({"path":c.path,"choice":"both"})).collect::<Vec<_>>()
    })).unwrap();
    resolutions::apply(
        "reviewed",
        &choices,
        &mut plan,
        resolutions::Sources {
            root,
            local,
            remote,
            reserved: &mut resolutions::reserved_paths(remote.keys().chain(local.keys())),
        },
    )
    .unwrap();
    assert!(plan.conflicts.is_empty());
    assert!(make_plan(&plan.next, &plan.next, &plan.next)
        .upload
        .is_empty());
    plan.upload
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(rows: &[(&str, &str)]) -> Files {
        rows.iter()
            .map(|(path, id)| (path.to_string(), id.to_string()))
            .collect()
    }

    #[test]
    fn initial_pair_unions_without_turning_missing_into_deletion() {
        let plan = make_plan(
            &Files::new(),
            &files(&[("mine.md", "1"), ("same.md", "3")]),
            &files(&[("theirs.md", "2"), ("same.md", "3")]),
        );
        assert_eq!(
            plan.upload,
            BTreeMap::from([("mine.md".into(), Some("1".into()))])
        );
        assert_eq!(
            plan.download,
            BTreeMap::from([("theirs.md".into(), Some("2".into()))])
        );
        assert!(plan.conflicts.is_empty());
        assert_eq!(plan.next.len(), 3);
    }

    #[test]
    fn vault_conflicts_stay_binary_and_never_schedule_a_replacement() {
        use crate::services::vault::VAULT_FILE;
        let baseline = files(&[(VAULT_FILE, "base")]);
        let local = files(&[(VAULT_FILE, "mine")]);
        for remote in [files(&[(VAULT_FILE, "theirs")]), Files::new()] {
            let plan = make_plan(&baseline, &local, &remote);
            assert!(plan.download.is_empty() && plan.upload.is_empty());
            assert_eq!(plan.conflicts.len(), 1);
            assert!(plan.conflicts[0].is_binary);
        }
        let plan = make_plan(&Files::new(), &Files::new(), &local);
        assert_eq!(plan.download[VAULT_FILE].as_deref(), Some("mine"));
    }

    #[test]
    fn concurrent_edits_and_delete_modify_block_every_write() {
        let plan = make_plan(
            &files(&[("both.md", "old"), ("deleted.png", "old")]),
            &files(&[("both.md", "my edit")]),
            &files(&[("both.md", "their edit"), ("deleted.png", "their edit")]),
        );
        assert_eq!(plan.conflicts.len(), 2);
        assert_eq!(plan.conflicts[1].kind, "delete-modify");
        assert!(plan.upload.is_empty() && plan.download.is_empty());
    }

    #[test]
    fn confirmed_deletions_require_shared_baseline_and_retry_is_noop() {
        let plan = make_plan(
            &files(&[("local-deleted.md", "1"), ("remote-deleted.md", "2")]),
            &files(&[("remote-deleted.md", "2")]),
            &files(&[("local-deleted.md", "1")]),
        );
        assert_eq!(
            plan.upload,
            BTreeMap::from([("local-deleted.md".into(), None)])
        );
        assert_eq!(
            plan.download,
            BTreeMap::from([("remote-deleted.md".into(), None)])
        );
        let retry = make_plan(&plan.next, &Files::new(), &Files::new());
        assert!(retry.upload.is_empty() && retry.download.is_empty());
    }
    #[test]
    fn unmanaged_file_parent_and_oversized_baseline_fail_preflight() {
        let dir = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(dir.path()).unwrap();
        fs::write(dir.path().join("Docs"), b"unmanaged contents").unwrap();
        let plan = make_plan(
            &Files::new(),
            &files(&[("Other.md", "local change")]),
            &files(&[("Docs/note.md", "remote note")]),
        );
        assert_eq!(plan.upload.len(), 1);
        assert_eq!(plan.download.len(), 1);
        assert!(validate_destinations(&root, plan.download.keys(), &BTreeMap::new()).is_err());
        assert_eq!(
            fs::read(dir.path().join("Docs")).unwrap(),
            b"unmanaged contents"
        );
        assert!(serialized_state(&"x".repeat(MAX_STATE_BYTES)).is_err());
    }
}
