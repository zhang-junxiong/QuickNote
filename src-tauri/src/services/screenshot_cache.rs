//! Disposable OCR results, scoped to a local workspace identity in AppData.
//! A cache failure must not prevent recognition or disclose note/image text.

use std::collections::{HashSet, VecDeque};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::storage::workspace_partition;
use crate::domain::error::AppError;
use crate::filesystem::atomic;
use crate::filesystem::paths::display_path;
use crate::security::assets::guard_attachment_entry;

const VERSION: u32 = 1;
const MAX_ENTRIES: usize = 128;
const MAX_TEXT_BYTES: usize = 128 * 1024;
const MAX_CACHE_BYTES: usize = 8 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    image: String,
    text: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct CacheFile {
    version: u32,
    workspace: String,
    engine: String,
    entries: VecDeque<Entry>,
}

struct Disk {
    path: PathBuf,
    // On Windows these handles deny directory deletion/replacement until drop.
    _guards: Vec<File>,
}

pub(super) struct ScreenshotCache {
    data: CacheFile,
    disk: Option<Disk>,
    dirty: bool,
}

fn hash(value: &[u8]) -> String {
    format!("{:x}", Sha256::digest(value))
}

fn is_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}

impl Disk {
    fn open(data_dir: &Path, workspace: &Path, partition: &str) -> Result<Self, AppError> {
        if !data_dir.is_absolute() {
            return Err(AppError::invalid_argument("OCR 缓存目录无效"));
        }
        let mut guards = vec![guard_attachment_entry(data_dir, true, true)?];
        let mut directory = data_dir.canonicalize()?;
        let requested = display_path(data_dir);
        let resolved = display_path(&directory);
        if requested != resolved
            && !(cfg!(windows) && requested.to_lowercase() == resolved.to_lowercase())
        {
            return Err(AppError::invalid_argument("OCR 缓存路径包含目录别名"));
        }
        if directory.starts_with(workspace) {
            return Err(AppError::invalid_argument("OCR 缓存不能存于笔记工作区"));
        }
        for name in ["ocr", partition] {
            let child = directory.join(name);
            if child.starts_with(workspace) {
                return Err(AppError::invalid_argument("OCR 缓存不能存于笔记工作区"));
            }
            match fs::create_dir(&child) {
                Ok(()) => (),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
                Err(error) => return Err(error.into()),
            }
            let guard = guard_attachment_entry(&child, true, true)?;
            let canonical = child.canonicalize()?;
            if canonical.parent() != Some(directory.as_path()) {
                return Err(AppError::invalid_argument("OCR 缓存目录已变化"));
            }
            if canonical.starts_with(workspace) {
                return Err(AppError::invalid_argument("OCR 缓存不能存于笔记工作区"));
            }
            guards.push(guard);
            directory = canonical;
        }
        Ok(Self {
            path: directory.join("cache.json"),
            _guards: guards,
        })
    }

    fn read(&self) -> Result<Option<CacheFile>, AppError> {
        match fs::symlink_metadata(&self.path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error.into()),
            Ok(_) => (),
        }
        let file = guard_attachment_entry(&self.path, false, false)?;
        if file.metadata()?.len() > MAX_CACHE_BYTES as u64 {
            return Err(AppError::invalid_argument("OCR 缓存超过大小限制"));
        }
        let mut bytes = Vec::new();
        file.take(MAX_CACHE_BYTES as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() > MAX_CACHE_BYTES {
            return Err(AppError::invalid_argument("OCR 缓存超过大小限制"));
        }
        serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| AppError::invalid_argument("OCR 缓存不可读取"))
    }

    fn write(&self, bytes: &[u8]) -> Result<(), AppError> {
        // Validate an existing destination, then release its read handle so the
        // atomic rename can replace it. Pinned parents prevent redirection;
        // rename replaces the leaf rather than following a late leaf symlink.
        match fs::symlink_metadata(&self.path) {
            Ok(_) => drop(guard_attachment_entry(&self.path, false, false)?),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
            Err(error) => return Err(error.into()),
        }
        atomic::write_atomic(&self.path, bytes)
    }
}

impl ScreenshotCache {
    pub(super) fn open(
        data_dir: &Path,
        workspace: &Path,
        workspace_id: &str,
        fingerprint: Option<&str>,
    ) -> Self {
        let partition = workspace_partition(workspace_id);
        let mut cache = Self {
            data: CacheFile {
                version: VERSION,
                workspace: partition.clone(),
                engine: fingerprint.unwrap_or_default().to_owned(),
                entries: VecDeque::new(),
            },
            disk: None,
            dirty: false,
        };
        // System fallback engines may load untracked DLLs or models. Without
        // a complete trusted fingerprint, reuse only within this search page.
        if !fingerprint.is_some_and(is_hash) {
            return cache;
        }
        let disk = match Disk::open(data_dir, workspace, &partition) {
            Ok(disk) => disk,
            Err(_) => {
                log::warn!("OCR cache unavailable; recognizing without persistence");
                return cache;
            }
        };
        match disk.read() {
            Ok(Some(data)) if cache.accepts(&data) => cache.data = data,
            Ok(None) => (),
            _ => log::warn!("OCR cache invalid; rebuilding from local images"),
        }
        cache.disk = Some(disk);
        cache
    }

    fn accepts(&self, data: &CacheFile) -> bool {
        let mut images = HashSet::new();
        data.version == VERSION
            && data.workspace == self.data.workspace
            && data.engine == self.data.engine
            && data.entries.len() <= MAX_ENTRIES
            && data.entries.iter().all(|entry| {
                is_hash(&entry.image)
                    && entry.text.len() <= MAX_TEXT_BYTES
                    && images.insert(&entry.image)
            })
    }

    pub(super) fn recognize(
        &mut self,
        image: &[u8],
        recognize: impl FnOnce() -> Result<String, AppError>,
    ) -> Result<String, AppError> {
        let image = hash(image);
        if let Some(index) = self
            .data
            .entries
            .iter()
            .position(|entry| entry.image == image)
        {
            let hit = self.data.entries.remove(index).expect("existing entry");
            let text = hit.text.clone();
            self.dirty |= index != self.data.entries.len();
            self.data.entries.push_back(hit);
            return Ok(text);
        }
        let text = recognize()?;
        if text.len() <= MAX_TEXT_BYTES {
            self.data.entries.push_back(Entry {
                image,
                text: text.clone(),
            });
            while self.data.entries.len() > MAX_ENTRIES {
                self.data.entries.pop_front();
            }
            self.dirty = true;
        }
        Ok(text)
    }

    pub(super) fn flush(&mut self) {
        if !self.dirty || self.disk.is_none() {
            return;
        }
        if self.persist().is_err() {
            log::warn!("OCR cache could not be saved; search results remain available");
        } else {
            self.dirty = false;
        }
    }

    fn persist(&mut self) -> Result<(), AppError> {
        // Budget the encoded entries, including JSON escaping. Leave enough
        // room for the fixed schema/identity envelope and commas.
        let mut size = 1024;
        let mut retained = 0;
        for entry in self.data.entries.iter().rev() {
            size += serde_json::to_vec(entry)
                .map_err(|_| AppError::internal("无法编码 OCR 缓存"))?
                .len()
                + 1;
            if size > MAX_CACHE_BYTES {
                break;
            }
            retained += 1;
        }
        while self.data.entries.len() > retained {
            self.data.entries.pop_front();
        }
        let bytes =
            serde_json::to_vec(&self.data).map_err(|_| AppError::internal("无法编码 OCR 缓存"))?;
        if bytes.len() > MAX_CACHE_BYTES {
            return Err(AppError::invalid_argument("OCR 缓存超过大小限制"));
        }
        self.disk.as_ref().expect("persistent cache").write(&bytes)
    }
}

#[cfg(test)]
mod tests;
