use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::filesystem::paths::{display_path, WorkspaceRoot};

/// 工作区在应用数据目录中的稳定标识。
/// Windows 路径大小写不敏感，因此使用小写形式参与哈希。
pub fn workspace_hash(root: &WorkspaceRoot) -> String {
    let normalized = display_path(root.path()).to_lowercase();
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    let digest = format!("{:x}", hasher.finalize());
    digest[..16].to_string()
}

/// 应用数据下的工作区隔离目录，例如 `%APPDATA%\QuickNote\trash\<hash>`。
pub fn workspace_dir(data_dir: &Path, kind: &str, root: &WorkspaceRoot) -> PathBuf {
    data_dir.join(kind).join(workspace_hash(root))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn workspace_hash_is_stable_and_path_scoped() {
        let first = tempfile::tempdir().expect("目录一");
        let second = tempfile::tempdir().expect("目录二");
        let root_a = WorkspaceRoot::new(first.path()).expect("工作区一");
        let root_b = WorkspaceRoot::new(second.path()).expect("工作区二");

        assert_eq!(workspace_hash(&root_a), workspace_hash(&root_a));
        assert_ne!(workspace_hash(&root_a), workspace_hash(&root_b));
        assert_eq!(workspace_hash(&root_a).len(), 16);
    }
}
