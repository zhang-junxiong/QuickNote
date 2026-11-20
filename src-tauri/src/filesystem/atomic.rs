use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::domain::error::AppError;

/// 安全写入：同目录临时文件 -> flush/sync -> 原子替换。
/// 失败时清理临时文件，并保留原文件。
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::invalid_argument("写入路径缺少父目录"))?;
    fs::create_dir_all(parent)?;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let temp_path = parent.join(format!(".quicknote-tmp-{}-{stamp}", std::process::id()));

    let write_result = (|| -> Result<(), AppError> {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp_path)?;
        file.write_all(bytes)?;
        file.flush()?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(error) = write_result {
        let _ = fs::remove_file(&temp_path);
        return Err(error);
    }

    if let Err(error) = fs::rename(&temp_path, path) {
        let _ = fs::remove_file(&temp_path);
        return Err(AppError::from(error));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_and_replaces_atomically() {
        let dir = tempfile::tempdir().expect("临时目录");
        let path = dir.path().join("note.md");
        write_atomic(&path, "第一版".as_bytes()).expect("首次写入");
        assert_eq!(fs::read_to_string(&path).expect("读取首次写入"), "第一版");
        write_atomic(&path, "第二版".as_bytes()).expect("覆盖写入");
        assert_eq!(fs::read_to_string(&path).expect("读取覆盖写入"), "第二版");
        let entries = fs::read_dir(dir.path())
            .expect("读取目录")
            .filter_map(Result::ok)
            .count();
        assert_eq!(entries, 1, "不应残留临时文件");
    }
}
