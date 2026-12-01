use std::fs;
use std::io;
use std::path::Path;

use crate::domain::error::AppError;

use super::wiki_model::{read_limited, wiki_link};

pub(super) fn verify_directory(path: &Path, levels: usize) -> Result<(), AppError> {
    for dir in path.ancestors().take(levels) {
        match fs::symlink_metadata(dir) {
            Ok(meta) if !meta.is_dir() || wiki_link(&meta) => {
                return Err(AppError::invalid_argument("AI 本机目录身份无效"));
            }
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error.into()),
            _ => {}
        }
    }
    Ok(())
}

pub(super) fn verify_file(path: &Path, levels: usize) -> Result<bool, AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::invalid_argument("AI 本机数据路径无效"))?;
    verify_directory(parent, levels)?;
    match fs::symlink_metadata(path) {
        Ok(meta) if !meta.is_file() || wiki_link(&meta) => {
            Err(AppError::invalid_argument("AI 本机数据文件无效"))
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error.into()),
        Ok(_) => Ok(true),
    }
}

pub(super) fn read_file(
    path: &Path,
    levels: usize,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, AppError> {
    if !verify_file(path, levels)? {
        return Ok(None);
    }
    // Keep the canonical parent separate so the checked file handle also rejects path aliases.
    let parent = path
        .parent()
        .ok_or_else(|| AppError::invalid_argument("AI 本机数据路径无效"))?
        .canonicalize()?;
    let name = path
        .file_name()
        .ok_or_else(|| AppError::invalid_argument("AI 本机数据文件名无效"))?;
    let bytes = read_limited(&parent.join(name))?;
    if bytes.len() > max_bytes {
        return Err(AppError::invalid_argument("AI 本机数据文件超出读取上限"));
    }
    Ok(Some(bytes))
}
