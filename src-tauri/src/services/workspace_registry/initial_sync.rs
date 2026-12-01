use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use super::{SharedWorkspaceIdentity, SHARED_DIR, SHARED_FILE};
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::{directory_identity, display_path};
use crate::services::wiki_model::{open_bounded_regular_file, wiki_link};

const MAX_IDENTITY_BYTES: usize = 64 * 1024;

struct InstallMove {
    source: PathBuf,
    destination: PathBuf,
    fingerprint: Option<[u8; 32]>,
}

impl InstallMove {
    fn from_clone(source: PathBuf, destination: PathBuf) -> Result<Self, AppError> {
        let fingerprint = fingerprint(&source)?;
        Ok(Self {
            source,
            destination,
            fingerprint: Some(fingerprint),
        })
    }

    fn roll_back(&self) -> Result<(), AppError> {
        if let Some(expected) = self.fingerprint {
            if fingerprint(&self.destination)? != expected {
                return Err(changed_target());
            }
        }
        move_without_replace(&self.destination, &self.source)?;
        if let Some(expected) = self.fingerprint {
            if fingerprint(&self.source).ok() != Some(expected) {
                // A write raced the check. Keep it at the workspace path if possible;
                // otherwise the caller keeps this staged directory for recovery.
                let _ = move_without_replace(&self.source, &self.destination);
                return Err(changed_target());
            }
        }
        Ok(())
    }
}

pub(super) struct InitialInstall<'a> {
    root: &'a Path,
    staged: &'a Path,
    moves: Vec<InstallMove>,
    identity: Option<(SharedWorkspaceIdentity, Vec<u8>)>,
    local_identity_backup: Option<PathBuf>,
}

impl<'a> InitialInstall<'a> {
    pub(super) fn prepare(root: &'a Path, staged: &'a Path) -> Result<Self, AppError> {
        let mut entries = fs::read_dir(staged)?.collect::<Result<Vec<_>, _>>()?;
        // Publish the Git metadata after the visible files.
        entries.sort_by_key(|entry| (entry.file_name() == ".git", entry.file_name()));
        let mut moves = Vec::new();
        let mut identity = None;
        let mut local_identity_backup = None;
        for entry in entries {
            let name = entry.file_name();
            if name != SHARED_DIR {
                moves.push(InstallMove::from_clone(entry.path(), root.join(name))?);
                continue;
            }
            let staged_metadata = entry.path();
            let metadata = fs::symlink_metadata(&staged_metadata)?;
            if !metadata.is_dir() || wiki_link(&metadata) {
                return Err(changed_target());
            }
            let source = staged_metadata.join(SHARED_FILE);
            let mut bytes = Vec::new();
            open_bounded_regular_file(&source, MAX_IDENTITY_BYTES, "工作区身份")?
                .take(MAX_IDENTITY_BYTES as u64 + 1)
                .read_to_end(&mut bytes)?;
            if bytes.len() > MAX_IDENTITY_BYTES {
                return Err(changed_target());
            }
            let shared = serde_json::from_slice::<SharedWorkspaceIdentity>(&bytes)
                .map_err(|_| AppError::invalid_argument("远端工作区身份文件无法解析"))?;
            identity = Some((shared, bytes));
            local_identity_backup =
                Some(staged.join(format!(".quicknote-initial-local-{}", uuid::Uuid::new_v4())));
        }
        Ok(Self {
            root,
            staged,
            moves,
            identity,
            local_identity_backup,
        })
    }

    pub(super) fn identity(&self) -> Option<(&SharedWorkspaceIdentity, &[u8])> {
        self.identity
            .as_ref()
            .map(|(identity, bytes)| (identity, bytes.as_slice()))
    }

    pub(super) fn publish(
        mut self,
        expected_root_identity: &str,
        expected_marker_revision: Option<&str>,
        persist: impl FnOnce() -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        let _root = open_directory(self.root)?;
        let _metadata = open_directory(&self.root.join(SHARED_DIR))?;
        crate::git::sync::validate_initial_pull_target(
            self.root,
            (self.staged.parent() == Some(self.root)).then_some(self.staged),
            expected_root_identity,
            expected_marker_revision,
        )?;
        if let Some(backup) = &self.local_identity_backup {
            let local_marker = self.root.join(SHARED_DIR).join(SHARED_FILE);
            let staged_marker = self.staged.join(SHARED_DIR).join(SHARED_FILE);
            self.moves.push(InstallMove {
                source: local_marker.clone(),
                destination: backup.clone(),
                // Always preserve the original local marker if a write raced the move.
                fingerprint: None,
            });
            self.moves
                .push(InstallMove::from_clone(staged_marker, local_marker)?);
        }
        let mut moved = 0;
        let result = (|| {
            for item in &self.moves {
                move_without_replace(&item.source, &item.destination)?;
                moved += 1;
                if item.fingerprint.is_none()
                    && Some(super::hash_bytes(&fs::read(&item.destination)?)).as_deref()
                        != expected_marker_revision
                {
                    return Err(changed_target());
                }
            }
            let marker = self.root.join(SHARED_DIR).join(SHARED_FILE);
            let mut checked = Vec::new();
            open_bounded_regular_file(&marker, MAX_IDENTITY_BYTES, "工作区身份")?
                .take(MAX_IDENTITY_BYTES as u64 + 1)
                .read_to_end(&mut checked)?;
            let adopted = self.identity().map(|(_, bytes)| super::hash_bytes(bytes));
            if directory_identity(self.root)? != expected_root_identity
                || Some(super::hash_bytes(&checked)).as_deref()
                    != adopted.as_deref().or(expected_marker_revision)
            {
                return Err(changed_target());
            }
            persist()
        })();
        if let Err(error) = result {
            let mut rollback_ok =
                directory_identity(self.root).ok().as_deref() == Some(expected_root_identity);
            if rollback_ok {
                for item in self.moves[..moved].iter().rev() {
                    rollback_ok &= item.roll_back().is_ok();
                }
            }
            if !rollback_ok {
                return Err(AppError::new(
                    ErrorCode::ExternalModificationConflict,
                    "首次获取远端笔记失败，目录又发生变化。已保留现有文件与暂存副本，请检查后再同步。",
                )
                .with_details(display_path(self.staged)));
            }
            return Err(error);
        }
        Ok(())
    }
}

fn changed_target() -> AppError {
    AppError::new(
        ErrorCode::ExternalModificationConflict,
        "首次同步的文件或目录已变化，请重新生成同步预览",
    )
}

fn fingerprint(path: &Path) -> Result<[u8; 32], AppError> {
    fn hash(path: &Path, digest: &mut Sha256) -> Result<(), AppError> {
        let metadata = fs::symlink_metadata(path)?;
        if wiki_link(&metadata) {
            return Err(changed_target());
        }
        if metadata.is_dir() {
            digest.update(b"d");
            let mut entries = fs::read_dir(path)?.collect::<Result<Vec<_>, _>>()?;
            entries.sort_by_key(|entry| entry.file_name());
            digest.update(entries.len().to_le_bytes());
            for entry in entries {
                let name = entry.file_name();
                digest.update(name.as_encoded_bytes().len().to_le_bytes());
                digest.update(name.as_encoded_bytes());
                hash(&entry.path(), digest)?;
            }
        } else if metadata.is_file() {
            digest.update(b"f");
            digest.update(metadata.len().to_le_bytes());
            let mut file = File::open(path)?;
            let mut buffer = [0; 16 * 1024];
            loop {
                let read = file.read(&mut buffer)?;
                if read == 0 {
                    break;
                }
                digest.update(&buffer[..read]);
            }
        } else {
            return Err(changed_target());
        }
        Ok(())
    }
    let mut digest = Sha256::new();
    hash(path, &mut digest)?;
    Ok(digest.finalize().into())
}

#[cfg(windows)]
fn open_directory(path: &Path) -> Result<File, AppError> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    let file = fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_dir() || wiki_link(&metadata) {
        return Err(changed_target());
    }
    Ok(file)
}

#[cfg(not(windows))]
fn open_directory(path: &Path) -> Result<File, AppError> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_dir() || wiki_link(&metadata) {
        return Err(changed_target());
    }
    Ok(File::open(path)?)
}

#[cfg(windows)]
fn move_without_replace(source: &Path, destination: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let from: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    // The buffers are NUL-terminated. No replace or copy-across-volume flag is set.
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn move_without_replace(source: &Path, destination: &Path) -> io::Result<()> {
    use std::ffi::{c_char, c_int, c_uint, CString};
    use std::os::unix::ffi::OsStrExt;
    let from = CString::new(source.as_os_str().as_bytes())?;
    let to = CString::new(destination.as_os_str().as_bytes())?;
    #[cfg(target_os = "linux")]
    unsafe extern "C" {
        fn renameat2(
            from_dir: c_int,
            from: *const c_char,
            to_dir: c_int,
            to: *const c_char,
            flags: c_uint,
        ) -> c_int;
    }
    #[cfg(target_os = "macos")]
    unsafe extern "C" {
        fn renamex_np(from: *const c_char, to: *const c_char, flags: c_uint) -> c_int;
    }
    // AT_FDCWD and RENAME_NOREPLACE. Both CStrings remain valid during the call.
    #[cfg(target_os = "linux")]
    let result = unsafe { renameat2(-100, from.as_ptr(), -100, to.as_ptr(), 1) };
    // RENAME_EXCL.
    #[cfg(target_os = "macos")]
    let result = unsafe { renamex_np(from.as_ptr(), to.as_ptr(), 0x4) };
    if result != 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn move_without_replace(_source: &Path, _destination: &Path) -> io::Result<()> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "系统不支持安全迁移目录",
    ))
}
