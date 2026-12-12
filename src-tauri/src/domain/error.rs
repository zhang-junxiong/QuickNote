use serde::Serialize;
use std::fmt;

use crate::security::redact::redact;

/// 统一错误码。前端 `src/types/api.ts` 必须与此列表保持一致。
/// 该清单同时包含 M2–M5 才会使用的错误码，因此允许暂时未构造。
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    WorkspaceNotConfigured,
    WorkspaceInvalid,
    WorkspaceNotFound,
    InvalidArgument,
    InvalidPath,
    PathOutsideWorkspace,
    NoteNotFound,
    NoteAlreadyExists,
    ExternalModificationConflict,
    UnsavedChanges,
    NotImplemented,
    OcrEngineUnavailable,
    GitNotInstalled,
    GitNotARepository,
    GitAuthenticationFailed,
    GitPermissionDenied,
    GitNetworkError,
    GitMergeConflict,
    GitRepositoryBusy,
    GitTimeout,
    CredentialStoreUnavailable,
    VaultLocked,
    VaultChanged,
    ClipboardUnavailable,
    ClipboardNoImage,
    UnsupportedFileType,
    AssetNotFound,
    ShortcutConflict,
    SyncNotConfigured,
    SyncDisabled,
    SyncPaused,
    CloudProviderNotConfigured,
    CloudAuthRequired,
    CloudAuthStateMismatch,
    CloudRepoPermissionDenied,
    CloudRepoCreateFailed,
    CloudRateLimited,
    CloudNetworkError,
    CloudUnsupported,
    CloudAccountHasBindings,
    AiDisabled,
    AiScopeDenied,
    AiCredentialMissing,
    AiAuthenticationFailed,
    AiBudgetExceeded,
    AiRateLimited,
    AiQuotaExceeded,
    AiNetworkError,
    AiTimeout,
    AiProviderError,
    AiInvalidResponse,
    OperationCancelled,
    IoError,
    InternalError,
}

impl ErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorCode::WorkspaceNotConfigured => "WORKSPACE_NOT_CONFIGURED",
            ErrorCode::WorkspaceInvalid => "WORKSPACE_INVALID",
            ErrorCode::WorkspaceNotFound => "WORKSPACE_NOT_FOUND",
            ErrorCode::InvalidArgument => "INVALID_ARGUMENT",
            ErrorCode::InvalidPath => "INVALID_PATH",
            ErrorCode::PathOutsideWorkspace => "PATH_OUTSIDE_WORKSPACE",
            ErrorCode::NoteNotFound => "NOTE_NOT_FOUND",
            ErrorCode::NoteAlreadyExists => "NOTE_ALREADY_EXISTS",
            ErrorCode::ExternalModificationConflict => "EXTERNAL_MODIFICATION_CONFLICT",
            ErrorCode::UnsavedChanges => "UNSAVED_CHANGES",
            ErrorCode::NotImplemented => "NOT_IMPLEMENTED",
            ErrorCode::OcrEngineUnavailable => "OCR_ENGINE_UNAVAILABLE",
            ErrorCode::GitNotInstalled => "GIT_NOT_INSTALLED",
            ErrorCode::GitNotARepository => "GIT_NOT_A_REPOSITORY",
            ErrorCode::GitAuthenticationFailed => "GIT_AUTHENTICATION_FAILED",
            ErrorCode::GitPermissionDenied => "GIT_PERMISSION_DENIED",
            ErrorCode::GitNetworkError => "GIT_NETWORK_ERROR",
            ErrorCode::GitMergeConflict => "GIT_MERGE_CONFLICT",
            ErrorCode::GitRepositoryBusy => "GIT_REPOSITORY_BUSY",
            ErrorCode::GitTimeout => "GIT_TIMEOUT",
            ErrorCode::CredentialStoreUnavailable => "CREDENTIAL_STORE_UNAVAILABLE",
            ErrorCode::VaultLocked => "VAULT_LOCKED",
            ErrorCode::VaultChanged => "VAULT_CHANGED",
            ErrorCode::ClipboardUnavailable => "CLIPBOARD_UNAVAILABLE",
            ErrorCode::ClipboardNoImage => "CLIPBOARD_NO_IMAGE",
            ErrorCode::UnsupportedFileType => "UNSUPPORTED_FILE_TYPE",
            ErrorCode::AssetNotFound => "ASSET_NOT_FOUND",
            ErrorCode::ShortcutConflict => "SHORTCUT_CONFLICT",
            ErrorCode::SyncNotConfigured => "SYNC_NOT_CONFIGURED",
            ErrorCode::SyncDisabled => "SYNC_DISABLED",
            ErrorCode::SyncPaused => "SYNC_PAUSED",
            ErrorCode::CloudProviderNotConfigured => "CLOUD_PROVIDER_NOT_CONFIGURED",
            ErrorCode::CloudAuthRequired => "CLOUD_AUTH_REQUIRED",
            ErrorCode::CloudAuthStateMismatch => "CLOUD_AUTH_STATE_MISMATCH",
            ErrorCode::CloudRepoPermissionDenied => "CLOUD_REPO_PERMISSION_DENIED",
            ErrorCode::CloudRepoCreateFailed => "CLOUD_REPO_CREATE_FAILED",
            ErrorCode::CloudRateLimited => "CLOUD_RATE_LIMITED",
            ErrorCode::CloudNetworkError => "CLOUD_NETWORK_ERROR",
            ErrorCode::CloudUnsupported => "CLOUD_UNSUPPORTED",
            ErrorCode::CloudAccountHasBindings => "CLOUD_ACCOUNT_HAS_BINDINGS",
            ErrorCode::AiDisabled => "AI_DISABLED",
            ErrorCode::AiScopeDenied => "AI_SCOPE_DENIED",
            ErrorCode::AiCredentialMissing => "AI_CREDENTIAL_MISSING",
            ErrorCode::AiAuthenticationFailed => "AI_AUTHENTICATION_FAILED",
            ErrorCode::AiBudgetExceeded => "AI_BUDGET_EXCEEDED",
            ErrorCode::AiRateLimited => "AI_RATE_LIMITED",
            ErrorCode::AiQuotaExceeded => "AI_QUOTA_EXCEEDED",
            ErrorCode::AiNetworkError => "AI_NETWORK_ERROR",
            ErrorCode::AiTimeout => "AI_TIMEOUT",
            ErrorCode::AiProviderError => "AI_PROVIDER_ERROR",
            ErrorCode::AiInvalidResponse => "AI_INVALID_RESPONSE",
            ErrorCode::OperationCancelled => "OPERATION_CANCELLED",
            ErrorCode::IoError => "IO_ERROR",
            ErrorCode::InternalError => "INTERNAL_ERROR",
        }
    }

    pub fn retryable(self) -> bool {
        matches!(
            self,
            ErrorCode::GitNetworkError
                | ErrorCode::GitTimeout
                | ErrorCode::GitRepositoryBusy
                | ErrorCode::CloudNetworkError
                | ErrorCode::CloudRateLimited
                | ErrorCode::AiRateLimited
                | ErrorCode::AiNetworkError
                | ErrorCode::AiTimeout
        )
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.as_str())
    }
}

/// 所有 Tauri command 的统一错误 DTO。
/// 成功时直接返回业务 DTO；失败时序列化本结构。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppError {
    pub code: ErrorCode,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub details: Option<String>,
    pub retryable: bool,
}

impl AppError {
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: redact(&message.into()),
            details: None,
            retryable: code.retryable(),
        }
    }

    pub fn with_details(mut self, details: impl Into<String>) -> Self {
        self.details = Some(redact(&details.into()));
        self
    }

    pub fn invalid_argument(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InvalidArgument, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorCode::InternalError, message)
    }

    #[allow(dead_code)] // M6 及后续命令仍可能使用统一占位错误。
    pub fn not_implemented(feature: &str, milestone: &str) -> Self {
        Self::new(
            ErrorCode::NotImplemented,
            format!("{feature} 将在 {milestone} 实现"),
        )
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "[{}] {}", self.code, self.message)
    }
}

impl std::error::Error for AppError {}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        Self::new(ErrorCode::IoError, "文件操作失败").with_details(error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_unified_error_dto() {
        let error = AppError::not_implemented("笔记写入", "M2");
        let payload = serde_json::to_value(&error).expect("序列化错误 DTO");
        assert_eq!(payload["code"], "NOT_IMPLEMENTED");
        assert_eq!(payload["retryable"], false);
        assert!(payload["message"].as_str().unwrap().contains("M2"));
        assert!(payload.get("details").is_none());
    }

    #[test]
    fn redacts_sensitive_message_and_details() {
        let error = AppError::new(ErrorCode::InternalError, "token=super-secret-value")
            .with_details("Authorization: Bearer abcdef123456");
        assert!(!error.message.contains("super-secret-value"));
        assert!(!error
            .details
            .as_deref()
            .unwrap_or("")
            .contains("abcdef123456"));
    }

    #[test]
    fn retryable_codes_are_explicit() {
        assert!(ErrorCode::GitNetworkError.retryable());
        assert!(ErrorCode::GitTimeout.retryable());
        assert!(!ErrorCode::NotImplemented.retryable());
    }
}
