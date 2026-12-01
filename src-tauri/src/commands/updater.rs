use std::time::Duration;

use reqwest::header::ACCEPT;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_updater::{Config, Update, UpdaterExt};
use tokio::sync::{Mutex, MutexGuard};
use url::Url;

use crate::domain::error::{AppError, ErrorCode};
use crate::state::AppState;
use crate::windows;

const MAX_ARTIFACT_BYTES: usize = 128 * 1024 * 1024;
const CHECK_TIMEOUT: Duration = Duration::from_secs(20);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(300);

struct CheckedUpdate {
    id: String,
    update: Update,
}

#[derive(Default)]
pub struct UpdateState(Mutex<Option<CheckedUpdate>>);

impl UpdateState {
    fn lock(&self) -> Result<MutexGuard<'_, Option<CheckedUpdate>>, AppError> {
        self.0
            .try_lock()
            .map_err(|_| AppError::invalid_argument("已有检查更新或安装任务正在进行"))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum UpdateStatus {
    Unconfigured,
    Current,
    Available,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    status: UpdateStatus,
    current_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    update: Option<UpdateDetails>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct UpdateDetails {
    id: String,
    version: String,
    notes: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "event", content = "data", rename_all_fields = "camelCase")]
pub enum DownloadEvent {
    Started { content_length: Option<u64> },
    Progress { chunk_length: usize },
    Finished,
}

fn require_main(label: &str) -> Result<(), AppError> {
    if label != "main" {
        return Err(AppError::invalid_argument(
            "请在 QuickNote 主窗口检查或安装更新",
        ));
    }
    Ok(())
}

fn is_safe_https(url: &Url) -> bool {
    url.scheme() == "https"
        && url.host_str().is_some()
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}

fn validate_channel(config: &Config) -> Result<bool, AppError> {
    if config.endpoints.is_empty() && config.pubkey.trim().is_empty() {
        return Ok(false);
    }

    if config.pubkey.trim().is_empty()
        || config.endpoints.is_empty()
        || !config.endpoints.iter().all(is_safe_https)
        || !config.require_signed_version
        || config.allow_downgrades
        || config.dangerous_insecure_transport_protocol
        || config.dangerous_accept_invalid_certs
        || config.dangerous_accept_invalid_hostnames
    {
        return Err(AppError::invalid_argument(
            "更新通道配置无效，需要 HTTPS 和绑定版本的发布签名",
        ));
    }
    Ok(true)
}

#[tauri::command]
pub async fn updater_check(
    app: AppHandle,
    window: WebviewWindow,
    updates: State<'_, UpdateState>,
) -> Result<UpdateCheck, AppError> {
    require_main(window.label())?;
    let mut checked = updates.lock()?;
    *checked = None;
    let mut result = UpdateCheck {
        status: UpdateStatus::Unconfigured,
        current_version: app.package_info().version.to_string(),
        update: None,
    };

    let Some(raw) = app.config().plugins.0.get("updater") else {
        return Ok(result);
    };
    let config: Config = serde_json::from_value(raw.clone())
        .map_err(|_| AppError::invalid_argument("无法读取更新通道配置"))?;
    if !validate_channel(&config)? {
        return Ok(result);
    }

    let updater = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .configure_client(|client| client.https_only(true))
        .version_comparator(|current, next| next.version > current)
        // The Windows installer exits the process on success. Keep the tray and
        // windows intact if Windows refuses to launch it.
        .on_before_exit(|| {})
        .build()
        .map_err(|_| AppError::internal("无法初始化更新通道"))?;
    let Some(update) = updater.check().await.map_err(|_| {
        AppError::new(
            ErrorCode::IoError,
            "检查更新失败，请核对更新通道及网络后重试",
        )
    })?
    else {
        result.status = UpdateStatus::Current;
        return Ok(result);
    };
    if !is_safe_https(&update.download_url) || update.signature.trim().is_empty() {
        return Err(AppError::invalid_argument(
            "更新清单缺少有效的 HTTPS 下载地址或发布签名",
        ));
    }

    let id = uuid::Uuid::new_v4().to_string();
    result.status = UpdateStatus::Available;
    result.update = Some(UpdateDetails {
        id: id.clone(),
        version: update.version.clone(),
        notes: update
            .body
            .as_ref()
            .map(|text| text.chars().take(12_000).collect()),
    });
    *checked = Some(CheckedUpdate { id, update });
    Ok(result)
}

async fn download_verified(
    update: &Update,
    on_event: &Channel<DownloadEvent>,
) -> Result<Vec<u8>, AppError> {
    let client = reqwest::Client::builder()
        .https_only(true)
        .timeout(DOWNLOAD_TIMEOUT)
        .build()
        .map_err(|_| AppError::internal("无法初始化更新下载"))?;
    let download_error = |error: reqwest::Error| {
        AppError::new(ErrorCode::IoError, "下载更新失败，请检查网络后重试")
            .with_details(error.without_url().to_string())
    };
    let mut response = client
        .get(update.download_url.clone())
        .header(ACCEPT, "application/octet-stream")
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(download_error)?;
    let content_length = response.content_length();
    if content_length.is_some_and(|length| length > MAX_ARTIFACT_BYTES as u64) {
        return Err(oversized_artifact());
    }
    let _ = on_event.send(DownloadEvent::Started { content_length });
    let mut bytes = Vec::new();
    let mut pending = 0;
    while let Some(chunk) = response.chunk().await.map_err(download_error)? {
        if chunk.len() > MAX_ARTIFACT_BYTES - bytes.len() {
            return Err(oversized_artifact());
        }
        bytes.extend_from_slice(&chunk);
        pending += chunk.len();
        if pending >= 256 * 1024 {
            let _ = on_event.send(DownloadEvent::Progress {
                chunk_length: pending,
            });
            pending = 0;
        }
    }
    if pending > 0 {
        let _ = on_event.send(DownloadEvent::Progress {
            chunk_length: pending,
        });
    }
    update
        .verify(&bytes)
        .map_err(|_| AppError::invalid_argument("更新签名或签名版本校验失败，请联系发布者"))?;
    let _ = on_event.send(DownloadEvent::Finished);
    Ok(bytes)
}

fn oversized_artifact() -> AppError {
    AppError::invalid_argument("更新安装包超过 128 MiB，已停止下载")
}

#[tauri::command]
pub async fn updater_install(
    app: AppHandle,
    window: WebviewWindow,
    updates: State<'_, UpdateState>,
    id: String,
    on_event: Channel<DownloadEvent>,
) -> Result<(), AppError> {
    require_main(window.label())?;
    let mut checked = updates.lock()?;
    let update = match checked.take() {
        Some(candidate) if candidate.id == id => candidate.update,
        candidate => {
            *checked = candidate;
            return Err(AppError::invalid_argument(
                "这次更新确认已失效，请重新检查更新",
            ));
        }
    };
    let state = app.state::<AppState>();
    if state.quit.is_active() {
        return Err(AppError::invalid_argument(
            "正在退出，请重新打开 QuickNote 后更新",
        ));
    }

    let bytes = download_verified(&update, &on_event).await?;
    let repo_guard = state.repo_locks.pause_for_update()?;
    let quit_guard = windows::prepare_update_install(&app).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let _quit_guard = quit_guard;
        let _repo_guard = repo_guard;
        update.install(bytes).map_err(|_| {
            AppError::new(
                ErrorCode::IoError,
                "无法启动更新安装程序，请重新检查更新后重试",
            )
        })
    })
    .await
    .map_err(|_| AppError::internal("更新安装任务未完成"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_main_can_update() {
        assert!(require_main("main").is_ok());
        assert!(require_main("quick-capture").is_err());
        assert!(require_main("external-123").is_err());
    }

    #[test]
    fn signed_https_channel_is_required() {
        let mut config = Config::default();
        assert!(!validate_channel(&config).unwrap());
        config.pubkey = "release-key".into();
        assert!(validate_channel(&config).is_err());
        config.endpoints = vec![Url::parse("https://example.test/latest.json").unwrap()];
        assert!(validate_channel(&config).is_err());
        config.require_signed_version = true;
        assert!(validate_channel(&config).unwrap());
        config.allow_downgrades = true;
        assert!(validate_channel(&config).is_err());
        config.allow_downgrades = false;
        config.dangerous_accept_invalid_certs = true;
        assert!(validate_channel(&config).is_err());
        assert!(!is_safe_https(
            &Url::parse("http://example.test/update.exe").unwrap()
        ));
        assert!(!is_safe_https(
            &Url::parse("https://user@example.test/update.exe").unwrap()
        ));
    }

    #[test]
    fn ui_download_event_contract() {
        assert_eq!(
            serde_json::to_value(DownloadEvent::Started {
                content_length: Some(42)
            })
            .unwrap(),
            serde_json::json!({"event":"Started","data":{"contentLength":42}})
        );
        assert_eq!(
            serde_json::to_value(DownloadEvent::Progress { chunk_length: 5 }).unwrap(),
            serde_json::json!({"event":"Progress","data":{"chunkLength":5}})
        );
    }
}
