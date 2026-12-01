use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::domain::dto::WorkspaceSyncMode;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic;

#[derive(Debug, Default)]
struct Activity {
    operations: usize,
    execute_cancel: Option<Arc<AtomicBool>>,
    editing: bool,
}

#[derive(Debug)]
pub struct SyncPolicy {
    directory: PathBuf,
    activity: Arc<Mutex<HashMap<String, Activity>>>,
}

/// Remote operations keep this lease until the request and any local commit finish.
/// Changing mode waits for a deliberate retry instead of leaving an in-flight request
/// under a workspace that already appears paused.
#[derive(Debug)]
pub struct RemotePermit {
    activity: Arc<Mutex<HashMap<String, Activity>>>,
    partition: String,
    cancel: Option<Arc<AtomicBool>>,
}

fn pending_activity() -> AppError {
    AppError::new(
        ErrorCode::GitRepositoryBusy,
        "该工作区有正在进行的远端操作，请等待完成或取消同步后重试",
    )
}

impl SyncPolicy {
    pub fn new(data_dir: &Path) -> Self {
        Self {
            directory: data_dir.join("sync"),
            activity: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Activity>> {
        self.activity
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn mode_path(&self, partition: &str) -> PathBuf {
        self.directory.join(format!("{partition}-mode.json"))
    }

    pub fn mode(&self, partition: &str, has_existing_binding: bool) -> WorkspaceSyncMode {
        let path = self.mode_path(partition);
        match std::fs::read(path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or(WorkspaceSyncMode::Disabled),
            Err(error) if error.kind() == ErrorKind::NotFound && has_existing_binding => {
                WorkspaceSyncMode::Enabled
            }
            Err(_) => WorkspaceSyncMode::Disabled,
        }
    }

    fn write_mode(&self, partition: &str, mode: WorkspaceSyncMode) -> Result<(), AppError> {
        let bytes =
            serde_json::to_vec(&mode).map_err(|_| AppError::internal("同步状态序列化失败"))?;
        atomic::write_atomic(&self.mode_path(partition), &bytes)
    }

    pub fn set_mode(
        &self,
        partition: &str,
        mode: WorkspaceSyncMode,
        verify: impl FnOnce() -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        self.while_idle(partition, || {
            verify()?;
            self.write_mode(partition, mode)
        })
    }

    /// Team operations and configuration changes exclude all other activity
    /// in the partition, independently of the persisted whole-sync mode.
    pub fn begin_exclusive(
        &self,
        partition: &str,
        cancellable: bool,
    ) -> Result<RemotePermit, AppError> {
        let mut activity = self.lock();
        if activity.contains_key(partition) {
            return Err(pending_activity());
        }
        let cancel = cancellable.then(|| Arc::new(AtomicBool::new(false)));
        activity.insert(
            partition.to_string(),
            Activity {
                operations: 1,
                editing: true,
                execute_cancel: cancel.clone(),
            },
        );
        Ok(RemotePermit {
            activity: self.activity.clone(),
            partition: partition.to_string(),
            cancel,
        })
    }

    pub fn while_idle<T>(
        &self,
        partition: &str,
        change: impl FnOnce() -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        let _edit = self.begin_exclusive(partition, false)?;
        change()
    }

    /// An explicit new remote configuration must not be treated as migrated consent.
    pub fn configure_remote<T>(
        &self,
        partition: &str,
        has_existing_binding: impl FnOnce() -> bool,
        verify: impl FnOnce() -> Result<(), AppError>,
        change: impl FnOnce() -> Result<T, AppError>,
    ) -> Result<T, AppError> {
        self.while_idle(partition, || {
            verify()?;
            if !has_existing_binding() && !self.mode_path(partition).exists() {
                self.write_mode(partition, WorkspaceSyncMode::Disabled)?;
            }
            change()
        })
    }

    pub fn begin(
        &self,
        partition: &str,
        has_existing_binding: impl FnOnce() -> bool,
        execute: bool,
    ) -> Result<RemotePermit, AppError> {
        let mut activity = self.lock();
        self.mode(partition, has_existing_binding())
            .require_enabled()?;
        let entry = activity.entry(partition.to_string()).or_default();
        if entry.editing || (execute && entry.execute_cancel.is_some()) {
            return Err(pending_activity());
        }
        let cancel = execute.then(|| Arc::new(AtomicBool::new(false)));
        if let Some(signal) = &cancel {
            entry.execute_cancel = Some(signal.clone());
        }
        entry.operations += 1;
        Ok(RemotePermit {
            activity: self.activity.clone(),
            partition: partition.to_string(),
            cancel,
        })
    }

    pub fn cancel(&self, partition: &str) {
        if let Some(cancel) = self
            .lock()
            .get(partition)
            .and_then(|entry| entry.execute_cancel.as_ref())
        {
            cancel.store(true, Ordering::SeqCst);
        }
    }
}

impl RemotePermit {
    pub fn cancel_signal(&self) -> Result<Arc<AtomicBool>, AppError> {
        self.cancel
            .clone()
            .ok_or_else(|| AppError::internal("同步操作未登记取消信号"))
    }
}

impl Drop for RemotePermit {
    fn drop(&mut self) {
        let mut activity = self
            .activity
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(entry) = activity.get_mut(&self.partition) {
            entry.operations -= 1;
            if self.cancel.is_some() {
                entry.execute_cancel = None;
            }
            if entry.operations == 0 {
                activity.remove(&self.partition);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use WorkspaceSyncMode::{Disabled, Enabled, Paused};

    #[test]
    fn workspace_policy_preserves_old_binding_but_never_crosses_partition() {
        let dir = tempfile::tempdir().unwrap();
        let access = SyncPolicy::new(dir.path());
        assert_eq!(access.mode("a", true), Enabled);
        assert_eq!(access.mode("b", false), Disabled);
        access.set_mode("a", Paused, || Ok(())).unwrap();
        access.set_mode("b", Enabled, || Ok(())).unwrap();
        let reopened = SyncPolicy::new(dir.path());
        assert_eq!(reopened.mode("a", true), Paused);
        assert_eq!(reopened.mode("b", false), Enabled);
        assert_eq!(
            reopened.begin("a", || true, false).unwrap_err().code,
            ErrorCode::SyncPaused
        );
        assert!(reopened.begin("b", || false, false).is_ok());
    }

    #[test]
    fn configuring_new_remote_keeps_sync_off_and_corrupt_override_fails_closed() {
        let dir = tempfile::tempdir().unwrap();
        let access = SyncPolicy::new(dir.path());
        access
            .configure_remote("a", || false, || Ok(()), || Ok(()))
            .unwrap();
        assert_eq!(access.mode("a", true), Disabled);
        std::fs::write(access.mode_path("a"), b"unknown").unwrap();
        assert_eq!(
            access.begin("a", || true, true).unwrap_err().code,
            ErrorCode::SyncDisabled
        );
    }

    #[test]
    fn remote_leases_guard_mode_changes_and_cancel_only_the_selected_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let access = SyncPolicy::new(dir.path());
        let a = access.begin("a", || true, true).unwrap();
        let b = access.begin("b", || true, true).unwrap();
        assert_eq!(
            access.set_mode("a", Paused, || Ok(())).unwrap_err().code,
            ErrorCode::GitRepositoryBusy
        );
        assert_eq!(
            access.begin("a", || true, true).unwrap_err().code,
            ErrorCode::GitRepositoryBusy
        );
        access.cancel("a");
        assert!(a.cancel_signal().unwrap().load(Ordering::SeqCst));
        assert!(!b.cancel_signal().unwrap().load(Ordering::SeqCst));
        drop(a);
        access.set_mode("a", Paused, || Ok(())).unwrap();
        assert_eq!(access.mode("a", true), Paused);
        assert_eq!(access.mode("b", true), Enabled);
    }

    #[test]
    fn local_edits_reserve_only_their_own_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let access = SyncPolicy::new(dir.path());
        access
            .while_idle("a", || {
                assert_eq!(
                    access.begin("a", || true, false).unwrap_err().code,
                    ErrorCode::GitRepositoryBusy
                );
                assert!(access.begin("b", || true, false).is_ok());
                Ok(())
            })
            .unwrap();
        assert!(access.begin("a", || true, false).is_ok());
    }

    #[test]
    fn team_leases_are_exclusive_and_do_not_change_persisted_whole_modes() {
        let dir = tempfile::tempdir().unwrap();
        let access = SyncPolicy::new(dir.path());
        access.set_mode("b", Paused, || Ok(())).unwrap();
        let whole = access.begin("a", || true, false).unwrap();
        assert_eq!(
            access.begin_exclusive("a", true).unwrap_err().code,
            ErrorCode::GitRepositoryBusy
        );
        let team = access.begin_exclusive("b", true).unwrap();
        assert_eq!(
            access.begin_exclusive("b", false).unwrap_err().code,
            ErrorCode::GitRepositoryBusy
        );
        assert_eq!(
            access.set_mode("b", Enabled, || Ok(())).unwrap_err().code,
            ErrorCode::GitRepositoryBusy
        );
        access.cancel("a");
        assert!(!team.cancel_signal().unwrap().load(Ordering::SeqCst));
        access.cancel("b");
        assert!(team.cancel_signal().unwrap().load(Ordering::SeqCst));
        drop(team);
        drop(whole);
        assert_eq!(access.mode("a", true), Enabled);
        assert_eq!(access.mode("b", true), Paused);
        assert!(!access.mode_path("a").exists());
    }

    #[test]
    fn guard_rejection_cannot_write_a_full_sync_mode_or_configuration() {
        let dir = tempfile::tempdir().unwrap();
        let access = SyncPolicy::new(dir.path());
        let denied = || Err(AppError::new(ErrorCode::SyncDisabled, "team binding"));
        assert_eq!(
            access.set_mode("a", Enabled, denied).unwrap_err().code,
            ErrorCode::SyncDisabled
        );
        assert_eq!(
            access
                .configure_remote(
                    "a",
                    || false,
                    denied,
                    || -> Result<(), AppError> { panic!("unguarded update") }
                )
                .unwrap_err()
                .code,
            ErrorCode::SyncDisabled
        );
        assert!(!access.mode_path("a").exists());
        assert!(access.begin_exclusive("a", false).is_ok());
    }
}
