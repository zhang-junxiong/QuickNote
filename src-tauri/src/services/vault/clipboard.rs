//! Windows clipboard access is serialized by the OS. Cleanup compares sequence
//! numbers while holding the clipboard, never reading a later user's content.
use crate::domain::error::{AppError, ErrorCode};
use std::time::{Duration, Instant};

pub(super) struct Lease {
    #[cfg(windows)]
    sequence: std::num::NonZeroU32,
    copied: Instant,
}

fn unavailable() -> AppError {
    AppError::new(ErrorCode::ClipboardUnavailable, "无法安全复制，请重试")
}

#[cfg(windows)]
pub(super) fn copy(value: &str, owner: usize) -> Result<Lease, AppError> {
    use clipboard_win::{empty, options::NoClear, raw, register_format, seq_num, Clipboard};
    if owner == 0 {
        return Err(unavailable());
    }
    let _access = Clipboard::new_attempts_for(owner as _, 10).map_err(|_| unavailable())?;
    empty().map_err(|_| unavailable())?;
    // Write exclusions first; on failure no secret has been handed to Windows.
    for name in [
        "ExcludeClipboardContentFromMonitorProcessing",
        "CanUploadToCloudClipboard",
        "CanIncludeInClipboardHistory",
    ] {
        let format = register_format(name).ok_or_else(unavailable)?;
        raw::set_without_clear(format.get(), &0u32.to_ne_bytes()).map_err(|_| unavailable())?;
    }
    raw::set_string_with(value, NoClear).map_err(|_| unavailable())?;
    let sequence = seq_num().ok_or_else(|| {
        let _ = empty();
        unavailable()
    })?;
    Ok(Lease {
        sequence,
        copied: Instant::now(),
    })
}

#[cfg(not(windows))]
pub(super) fn copy(_value: &str, _owner: usize) -> Result<Lease, AppError> {
    Err(unavailable())
}

impl Lease {
    pub(super) fn clear_if_due(&self, immediate: bool) -> bool {
        if !immediate && self.copied.elapsed() < Duration::from_secs(30) {
            return false;
        }
        #[cfg(windows)]
        {
            use clipboard_win::{empty, seq_num, Clipboard};
            let Ok(_access) = Clipboard::new_attempts(3) else {
                return false;
            };
            if seq_num() == Some(self.sequence) {
                return empty().is_ok();
            }
        }
        true
    }
}
