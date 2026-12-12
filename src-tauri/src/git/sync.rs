//! Manual sync API. Plans, execution and conflicts live in separate modules.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::time::Duration;

pub const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);
pub const CLONE_TIMEOUT: Duration = Duration::from_secs(300);
pub const SYNC_COMMIT_PREFIX: &str = "QuickNote sync:";
const MAX_CONFLICT_TEXT: usize = 2 * 1024 * 1024;
const DEFAULT_IGNORE: &str = concat!(
    "# QuickNote 本地数据（不应提交）\n",
    "/.quicknote/*\n",
    "!/.quicknote/workspace.json\n",
    ".quicknote-tmp-*\n",
    "*.tmp\n",
    "*.log\n",
    ".env\n",
    "*.key\n",
    "*.keyx\n",
    "*.pem\n",
);

#[derive(Debug, Clone)]
pub struct SyncOptions {
    pub remote_url: String,
    pub branch: String,
    pub device: String,
    pub binding_revision: Option<String>,
    pub folders: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Resolution {
    Local,
    Remote,
    Both,
    Merged,
    Reviewed { revision: String },
}

pub type Resolutions = BTreeMap<String, Resolution>;

mod changes;
mod conflicts;
mod execute;
mod preview;
mod repository;

pub(crate) use changes::validate_initial_pull_target;
pub(crate) use changes::verify_pending_scope;
pub use conflicts::conflict_detail;
pub use conflicts::remote_file_for_resolution;
pub use conflicts::require_conflict_revision;
pub use conflicts::reviewed_resolution;
pub use execute::execute_confirmed;
pub use preview::preview;
pub(crate) use preview::validate_folder_configuration;
pub use repository::clone_repository;
pub use repository::current_branch;
pub use repository::default_clone_parent;
pub use repository::ensure_repository;
pub use repository::has_head;
pub use repository::is_repository;
pub use repository::remote_info;
pub use repository::validate_branch;
pub use repository::validate_remote_url;
pub use repository::validate_sync_remote_url;

#[cfg(test)]
mod scope_tests;
#[cfg(test)]
mod tests;
