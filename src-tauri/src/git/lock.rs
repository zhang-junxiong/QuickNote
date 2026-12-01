use std::collections::HashSet;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use crate::domain::error::{AppError, ErrorCode};

/// 仓库级互斥注册表。M1 只提供非阻塞获取与 RAII 释放；
/// M5 的同步流程在此基础上封装为可等待锁。
#[derive(Debug, Default)]
pub struct RepoLockRegistry {
    state: Mutex<RepoLocks>,
}

#[derive(Debug, Default)]
struct RepoLocks {
    active: HashSet<String>,
    updating: bool,
}

#[derive(Debug)]
pub struct RepoUpdateGuard(Arc<RepoLockRegistry>);

impl Drop for RepoUpdateGuard {
    fn drop(&mut self) {
        self.0.lock().updating = false;
    }
}

#[derive(Debug)]
pub struct RepoGuard<'a> {
    registry: &'a RepoLockRegistry,
    key: String,
}

impl RepoLockRegistry {
    fn lock(&self) -> MutexGuard<'_, RepoLocks> {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn pause_for_update(self: &Arc<Self>) -> Result<RepoUpdateGuard, AppError> {
        let mut locks = self.lock();
        if locks.updating || !locks.active.is_empty() {
            return Err(AppError::new(
                ErrorCode::GitRepositoryBusy,
                "请等待同步或备份等仓库操作完成后再安装更新",
            ));
        }
        locks.updating = true;
        Ok(RepoUpdateGuard(self.clone()))
    }

    pub fn try_acquire(&self, repo: &Path) -> Result<RepoGuard<'_>, AppError> {
        let key = repo
            .canonicalize()
            .unwrap_or_else(|_| repo.to_path_buf())
            .to_string_lossy()
            .to_lowercase();
        let mut locks = self.lock();
        if locks.updating {
            return Err(AppError::new(
                ErrorCode::GitRepositoryBusy,
                "正在安装更新，请稍后重试",
            ));
        }
        if !locks.active.insert(key.clone()) {
            return Err(AppError::new(
                ErrorCode::GitRepositoryBusy,
                "该仓库已有 Git 操作正在进行",
            ));
        }
        Ok(RepoGuard {
            registry: self,
            key,
        })
    }
}

impl Drop for RepoGuard<'_> {
    fn drop(&mut self) {
        self.registry.lock().active.remove(&self.key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_only_pause_idle_repositories_and_release_after_failure() {
        let dir = tempfile::tempdir().unwrap();
        let registry = Arc::new(RepoLockRegistry::default());
        let operation = registry.try_acquire(dir.path()).unwrap();
        assert!(registry.pause_for_update().is_err());
        drop(operation);
        let update = registry.pause_for_update().unwrap();
        assert!(registry.try_acquire(dir.path()).is_err());
        drop(update);
        assert!(registry.try_acquire(dir.path()).is_ok());
    }

    #[test]
    fn blocks_concurrent_access_to_same_repository() {
        let dir = tempfile::tempdir().expect("临时目录");
        let registry = RepoLockRegistry::default();
        let guard = registry.try_acquire(dir.path()).expect("首次获取锁");
        assert_eq!(
            registry
                .try_acquire(dir.path())
                .expect_err("并发获取必须失败")
                .code,
            ErrorCode::GitRepositoryBusy
        );
        drop(guard);
        assert!(registry.try_acquire(dir.path()).is_ok());
    }
}
