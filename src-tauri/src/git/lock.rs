#![allow(dead_code)] // M1 建立仓库级互斥基础设施，M5 同步流程接入。

use std::collections::HashSet;
use std::path::Path;
use std::sync::Mutex;

use crate::domain::error::{AppError, ErrorCode};

/// 仓库级互斥注册表。M1 只提供非阻塞获取与 RAII 释放；
/// M5 的同步流程在此基础上封装为可等待锁。
#[derive(Debug, Default)]
pub struct RepoLockRegistry {
    active: Mutex<HashSet<String>>,
}

#[derive(Debug)]
pub struct RepoGuard<'a> {
    registry: &'a RepoLockRegistry,
    key: String,
}

impl RepoLockRegistry {
    pub fn try_acquire(&self, repo: &Path) -> Result<RepoGuard<'_>, AppError> {
        let key = repo
            .canonicalize()
            .unwrap_or_else(|_| repo.to_path_buf())
            .to_string_lossy()
            .to_lowercase();
        let mut active = self
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if !active.insert(key.clone()) {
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
        let mut active = self
            .registry
            .active
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        active.remove(&self.key);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
