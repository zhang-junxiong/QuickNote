//! One encrypted file per workspace. There is deliberately no plaintext sidecar,
//! generic file-path parameter, note history, autosave or search-index integration.
mod clipboard;
mod codec;

use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use zeroize::{ZeroizeOnDrop, Zeroizing};

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::WorkspaceRoot;
use crate::services::wiki_model::{open_bounded_regular_file, wiki_link};
use crate::state::WorkspaceScope;

pub(crate) const VAULT_FILE: &str = "QuickNote-Vault.kdbx";
pub(crate) const MAX_VAULT_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const MAX_ENTRIES: usize = 1000;
const IDLE: Duration = Duration::from_secs(300);
type Revision = [u8; 32];

pub(crate) fn is_vault_payload(bytes: &[u8]) -> bool {
    bytes.len() <= MAX_VAULT_BYTES && codec::is_vault_payload(bytes)
}

#[derive(Clone, PartialEq, ZeroizeOnDrop)]
struct VaultEntry {
    id: String,
    title: String,
    username: String,
    secret: String,
    notes: String,
}

#[derive(Deserialize, ZeroizeOnDrop)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Edit {
    pub id: Option<String>,
    pub title: String,
    pub username: String,
    pub secret: Option<String>,
    pub notes: String,
}

#[derive(Serialize, ZeroizeOnDrop)]
struct Summary {
    id: String,
    title: String,
    username: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct View {
    session_id: String,
    entries: Vec<Summary>,
}

struct Session {
    id: String,
    workspace_id: String,
    root: PathBuf,
    touched: Instant,
    revision: Revision,
    password: Zeroizing<String>,
    entries: Vec<VaultEntry>,
}

impl Session {
    fn view(&self) -> View {
        View {
            session_id: self.id.clone(),
            entries: self
                .entries
                .iter()
                .map(|entry| Summary {
                    id: entry.id.clone(),
                    title: entry.title.clone(),
                    username: entry.username.clone(),
                })
                .collect(),
        }
    }

    fn find(&self, id: &str) -> Result<&VaultEntry, AppError> {
        self.entries
            .iter()
            .find(|e| e.id == id)
            .ok_or_else(missing_entry)
    }
}

#[derive(Default)]
struct Slot {
    generation: u64,
    session: Option<Session>,
    clipboard: Option<clipboard::Lease>,
}

impl Slot {
    fn invalidate(&mut self) {
        self.generation = self.generation.wrapping_add(1);
        self.session = None;
    }

    fn expire(&mut self) {
        if self
            .session
            .as_ref()
            .is_some_and(|s| s.touched.elapsed() >= IDLE)
        {
            self.invalidate();
        }
        if self
            .clipboard
            .as_ref()
            .is_some_and(|c| c.clear_if_due(false))
        {
            self.clipboard = None;
        }
    }

    fn checked(&mut self, scope: &WorkspaceScope, id: &str) -> Result<&mut Session, AppError> {
        self.expire();
        let session = self.session.as_ref().ok_or_else(locked)?;
        if session.id != id || session.workspace_id != scope.id || session.root != scope.root.path()
        {
            return Err(locked());
        }
        // Sync, another process, and a restored copy can all change the file.
        // Even read/copy requests must not serve the previous contents.
        if revision(&scope.root).ok().flatten() != Some(session.revision) {
            self.invalidate();
            return Err(changed());
        }
        let session = self.session.as_mut().ok_or_else(locked)?;
        session.touched = Instant::now();
        Ok(session)
    }
}

#[derive(Default)]
pub(crate) struct Vault(Arc<Mutex<Slot>>, std::sync::OnceLock<Result<(), AppError>>);

impl Vault {
    fn slot(&self) -> MutexGuard<'_, Slot> {
        self.0.lock().unwrap_or_else(|poison| {
            let mut guard = poison.into_inner();
            guard.invalidate();
            guard
        })
    }

    /// Does not depend on browser timers, which can be suspended in the tray.
    fn start_watchdog(&self) -> Result<(), AppError> {
        let weak = Arc::downgrade(&self.0);
        std::thread::Builder::new()
            .name("vault-expiry".into())
            .spawn(move || loop {
                std::thread::sleep(Duration::from_secs(1));
                let Some(slot) = weak.upgrade() else { break };
                if let Ok(mut state) = slot.lock() {
                    state.expire();
                };
            })
            .map_err(|_| AppError::internal("无法启动保险库自动锁定"))?;
        Ok(())
    }

    pub fn lock_all(&self) {
        self.slot().invalidate();
    }

    pub fn close(&self, id: &str) {
        let mut slot = self.slot();
        if slot.session.as_ref().is_some_and(|s| s.id == id) {
            slot.invalidate();
        }
    }

    pub fn shutdown(&self) {
        let mut slot = self.slot();
        slot.invalidate();
        if let Some(lease) = slot.clipboard.take() {
            lease.clear_if_due(true);
        }
    }

    pub fn open(
        &self,
        scope: &WorkspaceScope,
        password: Zeroizing<String>,
        create: bool,
        recheck: impl Fn() -> Result<(), AppError>,
    ) -> Result<View, AppError> {
        self.1.get_or_init(|| self.start_watchdog()).clone()?;
        if !(12..=256).contains(&password.chars().count())
            || password.trim().is_empty()
            || password.contains('\0')
        {
            return Err(AppError::invalid_argument(
                "主密码需为 12 到 256 个字符，不能全为空白",
            ));
        }
        let generation = {
            let mut slot = self.slot();
            slot.invalidate();
            slot.generation
        };
        let (entries, bytes) = match (create, read(&scope.root)?) {
            (true, None) => (Vec::new(), encode_verified(&[], &password)?),
            (false, Some(bytes)) => {
                let entries = codec::decode(&bytes, &password)?;
                validate(&entries)?;
                (entries, bytes)
            }
            (true, Some(_)) => {
                return Err(AppError::invalid_argument("保险库已存在，请重新打开并解锁"))
            }
            (false, None) => return Err(changed()),
        };
        let revision: Revision = Sha256::digest(&bytes).into();
        recheck()?;
        let mut slot = self.slot();
        if slot.generation != generation {
            return Err(locked());
        }
        if create {
            publish(&scope.root, &bytes, None)?;
        } else if self::revision(&scope.root)? != Some(revision) {
            return Err(changed());
        }
        let session = Session {
            id: Uuid::new_v4().to_string(),
            workspace_id: scope.id.clone(),
            root: scope.root.path().to_owned(),
            touched: Instant::now(),
            revision,
            password,
            entries,
        };
        let view = session.view();
        slot.session = Some(session);
        Ok(view)
    }

    pub fn touch(&self, scope: &WorkspaceScope, token: &str) -> Result<(), AppError> {
        self.slot().checked(scope, token)?;
        Ok(())
    }

    pub fn notes(&self, scope: &WorkspaceScope, token: &str, id: &str) -> Result<String, AppError> {
        Ok(self.slot().checked(scope, token)?.find(id)?.notes.clone())
    }

    pub fn reveal(
        &self,
        scope: &WorkspaceScope,
        token: &str,
        id: &str,
    ) -> Result<String, AppError> {
        Ok(self.slot().checked(scope, token)?.find(id)?.secret.clone())
    }

    pub fn copy(
        &self,
        scope: &WorkspaceScope,
        token: &str,
        id: &str,
        owner: usize,
    ) -> Result<(), AppError> {
        let mut slot = self.slot();
        let entry = slot.checked(scope, token)?.find(id)?;
        slot.clipboard = Some(clipboard::copy(&entry.secret, owner)?);
        Ok(())
    }

    pub fn update(
        &self,
        scope: &WorkspaceScope,
        token: &str,
        change: Change,
        recheck: impl Fn() -> Result<(), AppError>,
    ) -> Result<View, AppError> {
        let (mut entries, password, base) = {
            let mut slot = self.slot();
            let session = slot.checked(scope, token)?;
            (
                session.entries.clone(),
                session.password.clone(),
                session.revision,
            )
        };
        change.apply(&mut entries)?;
        validate(&entries)?;
        // Expensive KDF work runs outside the session mutex. A lock or workspace
        // switch during this time cancels the edit before it reaches disk.
        let encrypted = encode_verified(&entries, &password)?;
        drop(password);
        recheck()?;
        let mut slot = self.slot();
        let session = slot.checked(scope, token)?;
        if session.revision != base {
            return Err(changed());
        }
        publish(&scope.root, &encrypted, Some(base))?;
        session.entries = entries;
        session.revision = Sha256::digest(encrypted).into();
        // An edit consumes its original view. A delayed duplicate can neither
        // add another entry nor overwrite a newer value.
        session.id = Uuid::new_v4().to_string();
        Ok(session.view())
    }
}

pub(crate) enum Change {
    Save(Edit),
    Delete(String),
}

impl Change {
    fn apply(self, entries: &mut Vec<VaultEntry>) -> Result<(), AppError> {
        match self {
            Self::Save(mut edit) => {
                let index = edit
                    .id
                    .as_ref()
                    .map(|id| {
                        entries
                            .iter()
                            .position(|entry| &entry.id == id)
                            .ok_or_else(missing_entry)
                    })
                    .transpose()?;
                let secret = edit
                    .secret
                    .take()
                    .or_else(|| index.map(|i| entries[i].secret.clone()))
                    .ok_or_else(|| AppError::invalid_argument("请输入密码或 API Key"))?;
                let entry = VaultEntry {
                    id: edit.id.take().unwrap_or_else(|| Uuid::new_v4().to_string()),
                    title: edit.title.trim().to_owned(),
                    username: std::mem::take(&mut edit.username),
                    secret,
                    notes: std::mem::take(&mut edit.notes),
                };
                match index {
                    Some(i) => entries[i] = entry,
                    None => entries.push(entry),
                }
            }
            Self::Delete(id) => {
                let index = entries
                    .iter()
                    .position(|e| e.id == id)
                    .ok_or_else(missing_entry)?;
                entries.remove(index);
            }
        }
        Ok(())
    }
}

fn missing_entry() -> AppError {
    AppError::invalid_argument("条目不存在，请重新解锁")
}

pub(crate) fn locked() -> AppError {
    AppError::new(ErrorCode::VaultLocked, "保险库已锁定，请重新解锁")
}

pub(crate) fn changed() -> AppError {
    AppError::new(
        ErrorCode::VaultChanged,
        "保险库或工作区已变化，已停止操作，请重新打开",
    )
}

fn validate(entries: &[VaultEntry]) -> Result<(), AppError> {
    let mut ids = std::collections::HashSet::new();
    let mut size = 0;
    if entries.len() > MAX_ENTRIES {
        return Err(AppError::invalid_argument("保险库最多保存 1000 条记录"));
    }
    for entry in entries {
        if entry.title.trim().is_empty()
            || entry.secret.is_empty()
            || !Uuid::parse_str(&entry.id).is_ok_and(|v| v.to_string() == entry.id)
            || !ids.insert(&entry.id)
        {
            return Err(AppError::invalid_argument("条目的名称、密码或标识无效"));
        }
        for (field, max) in [
            (&entry.title, 120),
            (&entry.username, 256),
            (&entry.secret, 16384),
            (&entry.notes, 16384),
        ] {
            size += field.len();
            if field.chars().count() > max
                || size > MAX_VAULT_BYTES
                || field
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
            {
                return Err(AppError::invalid_argument("条目过长或包含不支持的字符"));
            }
        }
    }
    Ok(())
}

fn encode_verified(entries: &[VaultEntry], password: &str) -> Result<Vec<u8>, AppError> {
    let bytes = codec::encode(entries, password)?;
    if !is_vault_payload(&bytes) || codec::decode(&bytes, password)? != entries {
        return Err(AppError::invalid_argument(
            "保险库加密后校验未通过，原文件未变动",
        ));
    }
    Ok(bytes)
}

pub(crate) fn exists(root: &WorkspaceRoot) -> Result<bool, AppError> {
    Ok(read(root)?.is_some())
}

fn read(root: &WorkspaceRoot) -> Result<Option<Vec<u8>>, AppError> {
    let path = root.join_checked(VAULT_FILE)?;
    match fs::symlink_metadata(&path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(m) if m.is_file() && !wiki_link(&m) => (),
        _ => return Err(changed()),
    }
    if path.canonicalize().map_err(|_| changed())? != path {
        return Err(changed());
    }
    let mut bytes = Vec::new();
    open_bounded_regular_file(&path, MAX_VAULT_BYTES, "保险库")
        .map_err(|_| changed())?
        .take(MAX_VAULT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| changed())?;
    if !is_vault_payload(&bytes) {
        return Err(AppError::invalid_argument(
            "同名文件不是支持的 QuickNote 保险库或文件已损坏，未覆盖原文件",
        ));
    }
    Ok(Some(bytes))
}

fn revision(root: &WorkspaceRoot) -> Result<Option<Revision>, AppError> {
    Ok(read(root)?.map(|bytes| Sha256::digest(bytes).into()))
}

fn publish(
    root: &WorkspaceRoot,
    encrypted: &[u8],
    expected: Option<Revision>,
) -> Result<(), AppError> {
    let path = root.resolve_for_write(VAULT_FILE)?;
    let mut staged = tempfile::Builder::new()
        .prefix(".quicknote-vault-")
        .suffix(".tmp")
        .tempfile_in(root.path())?;
    staged.write_all(encrypted)?;
    staged.as_file().sync_all()?;
    if revision(root)? != expected {
        return Err(changed());
    }
    if expected.is_none() {
        staged.persist_noclobber(&path).map_err(|_| changed())?;
    } else {
        staged.persist(&path).map_err(|_| {
            AppError::new(
                ErrorCode::IoError,
                "无法保存保险库，请检查文件占用或写入权限",
            )
        })?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn test_vault_bytes(marker: &str) -> Vec<u8> {
    let entry = VaultEntry {
        id: Uuid::new_v4().to_string(),
        title: marker.into(),
        username: "synthetic".into(),
        secret: "synthetic-vault-test-value".into(),
        notes: String::new(),
    };
    codec::encode(&[entry], "fixture-only-not-a-real-password").expect("encode synthetic vault")
}

#[cfg(test)]
mod tests;
