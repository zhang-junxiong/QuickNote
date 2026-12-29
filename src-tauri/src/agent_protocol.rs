//! Private local protocol shared by the GUI and the console companion.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io;
use std::os::windows::io::AsRawHandle;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use windows_sys::Win32::{
    Foundation::CloseHandle,
    System::{
        Pipes::{GetNamedPipeClientProcessId, GetNamedPipeServerProcessId},
        Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION},
    },
};

pub const MAX_BODY: usize = 256 * 1024;
pub const MAX_REQUEST: usize = MAX_BODY * 6 + 4096;
pub const MAX_REPLY: usize = 12 * 1024 * 1024;

#[derive(Serialize, Deserialize, Debug, PartialEq)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Status,
    List {
        session: String,
        limit: u32,
    },
    Search {
        session: String,
        query: String,
        limit: u32,
    },
    Read {
        session: String,
        path: String,
    },
    Capture {
        session: String,
        title: String,
        content: String,
    },
}

pub fn endpoint() -> io::Result<String> {
    let exe = std::env::current_exe()?.canonicalize()?;
    let parent = exe.parent().ok_or(io::ErrorKind::InvalidInput)?;
    let mut hash = Sha256::new();
    hash.update(parent.to_string_lossy().to_lowercase().as_bytes());
    hash.update([0]);
    hash.update(
        std::env::var_os("APPDATA")
            .ok_or(io::ErrorKind::NotFound)?
            .as_encoded_bytes(),
    );
    Ok(format!(r"\\.\pipe\quicknote-cli-v1-{:x}", hash.finalize()))
}

// Both ends check the installed sibling before sending a request or note data.
// No network transport or persistent session secret is involved.
pub fn check_peer(pipe: &impl AsRawHandle, server_side: bool) -> io::Result<()> {
    let mut pid = 0u32;
    let handle = pipe.as_raw_handle();
    // SAFETY: live named pipe handle and valid PID output storage.
    let ok = unsafe {
        if server_side {
            GetNamedPipeClientProcessId(handle, &mut pid)
        } else {
            GetNamedPipeServerProcessId(handle, &mut pid)
        }
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: request only image-path access; close the returned handle once.
    let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
    if process.is_null() {
        return Err(io::Error::last_os_error());
    }
    let mut buf = vec![0u16; 32768];
    let mut len = buf.len() as u32;
    // SAFETY: len bounds the writable UTF-16 buffer.
    let read = unsafe { QueryFullProcessImageNameW(process, 0, buf.as_mut_ptr(), &mut len) };
    // SAFETY: process is valid and is not referenced after this call.
    unsafe {
        CloseHandle(process);
    }
    if read == 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let path = std::path::PathBuf::from(
        String::from_utf16(&buf[..len as usize]).map_err(|_| io::ErrorKind::InvalidData)?,
    );
    let sibling = if server_side {
        "quicknote-cli.exe"
    } else {
        "quicknote.exe"
    };
    let expected = std::env::current_exe()?.with_file_name(sibling);
    if !path.is_absolute() || path.canonicalize()? != expected.canonicalize()? {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

pub async fn read_frame(input: &mut (impl AsyncRead + Unpin), max: usize) -> io::Result<Vec<u8>> {
    let size = input.read_u32().await? as usize;
    if size == 0 || size > max {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut bytes = vec![0; size];
    input.read_exact(&mut bytes).await?;
    Ok(bytes)
}
pub async fn send_frame(
    output: &mut (impl AsyncWrite + Unpin),
    bytes: &[u8],
    max: usize,
) -> io::Result<()> {
    if bytes.is_empty() || bytes.len() > max {
        return Err(io::ErrorKind::InvalidData.into());
    }
    output.write_u32(bytes.len() as u32).await?;
    output.write_all(bytes).await?;
    output.flush().await
}
