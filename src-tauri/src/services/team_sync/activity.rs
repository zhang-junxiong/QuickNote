//! Only the most recent manual outcome for this binding. A successful preview
//! clears a preview warning but cannot turn a failed transfer into a success.
use super::{read_state, validate_binding, write_state, TeamBinding, TeamResult};
use crate::domain::error::{AppError, ErrorCode};
use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Outcome {
    Success,
    Failed,
    Cancelled,
}

#[derive(Default, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Activity {
    pub(crate) execution: Option<(DateTime<Utc>, Outcome)>,
    pub(crate) preview_failed_at: Option<DateTime<Utc>>,
}

fn path(dir: &Path, binding: &TeamBinding) -> Result<PathBuf, AppError> {
    validate_binding(binding)?;
    Ok(dir.join(format!("activity-{}.json", binding.id)))
}

pub(crate) fn read(dir: &Path, binding: &TeamBinding) -> Result<Activity, AppError> {
    Ok(read_state(&path(dir, binding)?)?.unwrap_or_default())
}

pub(crate) fn preview<T>(
    dir: &Path,
    binding: &TeamBinding,
    result: Result<T, AppError>,
) -> Result<T, AppError> {
    let save = || -> Result<(), AppError> {
        let mut current = read(dir, binding)?;
        if result.is_ok() && current.preview_failed_at.is_none() {
            return Ok(());
        }
        current.preview_failed_at = result.is_err().then(Utc::now);
        write_state(&path(dir, binding)?, &current)
    };
    if save().is_err() {
        log::warn!("无法更新本机团队预览状态");
        return Err(result.err().map_or_else(
            || {
                AppError::new(
                    ErrorCode::IoError,
                    "无法更新本机团队预览状态，请检查本机存储后重试",
                )
            },
            with_warning,
        ));
    }
    result
}

fn with_warning(mut error: AppError) -> AppError {
    error
        .message
        .push_str("。本机同步状态未能记录，请以本次结果为准");
    error
}

pub(crate) fn executed(
    dir: &Path,
    binding: &TeamBinding,
    result: Result<TeamResult, AppError>,
) -> Result<TeamResult, AppError> {
    let outcome = match &result {
        Ok(_) => Outcome::Success,
        Err(e) if e.code == ErrorCode::OperationCancelled => Outcome::Cancelled,
        Err(_) => Outcome::Failed,
    };
    let current = Activity {
        execution: Some((Utc::now(), outcome)),
        preview_failed_at: None,
    };
    if path(dir, binding)
        .and_then(|p| write_state(&p, &current))
        .is_err()
    {
        // A failure writing this auxiliary record must never cause an already
        // completed transfer to be retried, or hide the original error.
        log::warn!("无法更新本机团队执行状态");
        return result
            .map(|mut success| {
                success
                    .message
                    .push_str("。本机状态未能记录，请以本次结果为准");
                success
            })
            .map_err(with_warning);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn binding() -> TeamBinding {
        TeamBinding {
            id: uuid::Uuid::new_v4().to_string(),
            account_id: "user-private".into(),
            account_login: "private".into(),
            repository_id: "123".into(),
            owner: "owner".into(),
            repository: "repository".into(),
            branch: "main".into(),
            remote_directory: "team/a".into(),
            remote_url: "https://example.invalid/owner/repository.git".into(),
        }
    }
    #[test]
    fn manual_result_is_local_per_binding_and_preview_is_not_execution() {
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let d = first.path();
        let b = binding();
        let success = || {
            Ok(TeamResult {
                uploaded: 0,
                downloaded: 0,
                message: "done".into(),
            })
        };
        executed(d, &b, success()).unwrap();
        let latest = || read(d, &b).unwrap().execution.unwrap().1;
        assert_eq!(latest(), Outcome::Success);
        let failure = || AppError::new(ErrorCode::IoError, "sensitive-detail");
        let failed = executed(d, &b, Err(failure())).unwrap_err();
        assert_eq!(failed.code, ErrorCode::IoError);
        assert_eq!(latest(), Outcome::Failed);
        let raw = std::fs::read_to_string(path(d, &b).unwrap()).unwrap();
        for private in [
            "sensitive-detail",
            "user-private",
            "owner",
            "repository",
            &b.id,
        ] {
            assert!(!raw.contains(private));
        }
        assert!(read(second.path(), &b).unwrap().execution.is_none());
        assert!(read(d, &binding()).unwrap().execution.is_none());
        assert!(preview::<()>(d, &b, Err(failure())).is_err());
        assert!(read(d, &b).unwrap().preview_failed_at.is_some());
        preview(d, &b, Ok(())).unwrap();
        assert!(read(d, &b).unwrap().preview_failed_at.is_none());
        assert_eq!(latest(), Outcome::Failed);
        let cancel = AppError::new(ErrorCode::OperationCancelled, "cancel");
        assert!(executed(d, &b, Err(cancel)).is_err());
        assert_eq!(latest(), Outcome::Cancelled);
        executed(d, &b, success()).unwrap();
        assert_eq!(latest(), Outcome::Success);
        let unwritable = d.join("file");
        std::fs::write(&unwritable, "fixture").unwrap();
        let result = executed(&unwritable, &b, success()).unwrap();
        assert!(result.message.contains("未能记录"));
    }
}
