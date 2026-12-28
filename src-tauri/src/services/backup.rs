//! Portable backup API. Validation, archive creation and recovery remain separate.

mod archive;
mod git_history;
mod model;
mod restore;
mod validation;

#[cfg(test)]
pub use archive::create_backup;
pub use archive::create_checked;
pub use archive::inspect_backup;
pub use archive::preview_backup;
pub use model::summarize;
pub use model::BackupCreateResult;
pub use model::BackupEntry;
pub use model::BackupInspection;
pub use model::BackupManifest;
pub use model::BackupPreview;
pub use model::GitBackupInfo;
pub use model::RestoreResult;
pub use model::BACKUP_FORMAT_VERSION;
pub use model::GIT_BUNDLE_PATH;
pub use model::MANIFEST_NAME;
pub use model::PAYLOAD_PREFIX;
pub use restore::restore_backup_guarded;
pub(crate) use validation::is_same_or_inside;

#[cfg(test)]
mod tests;
