use std::collections::BTreeSet;
use std::fs;
use std::io::Read;
use std::path::PathBuf;

use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::domain::error::AppError;
use crate::filesystem::paths::{directory_identity, WorkspaceRoot};
use crate::git::{
    scope,
    team_objects::{is_public_path, MAX_BLOB_BYTES},
};
use crate::security::assets::{
    guard_attachment_source, guard_picked_attachment, is_allowed_image_extension, read_raster,
};
use crate::services::assets::{persist_image_copy, OwnedImage};

pub(crate) const MAX_BATCH: usize = 32;
const MAX_TOTAL: usize = 64 * 1024 * 1024;

#[derive(Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FilePlan {
    pub name: String,
    pub relative_path: String,
    pub copy: bool,
    pub bytes: usize,
    pub markdown: String,
    #[serde(skip)]
    digest: [u8; 32],
}

#[derive(Clone, PartialEq, Eq)]
pub struct DropPlan {
    pub files: Vec<FilePlan>,
    parent_identity: String,
}

pub struct Copies {
    parent: PathBuf,
    identity: String,
    owned: Vec<OwnedImage>,
}

impl Copies {
    pub fn discard(self) -> Result<(), AppError> {
        if directory_identity(&self.parent)? != self.identity {
            return Err(AppError::invalid_argument("附件目录已变化，已停止清理"));
        }
        let mut failure = None;
        for item in self.owned {
            if let Err(error) = item.discard(&self.parent) {
                failure.get_or_insert(error);
            }
        }
        failure.map_or(Ok(()), |error| Err(error.into()))
    }
}

fn encoded(name: &str) -> String {
    name.chars()
        .map(|ch| {
            if ch.is_ascii() && !ch.is_ascii_alphanumeric() && !"-._~".contains(ch) {
                format!("%{:02X}", ch as u8)
            } else {
                ch.to_string()
            }
        })
        .collect()
}

fn plan(
    root: &WorkspaceRoot,
    note: &str,
    paths: &[PathBuf],
    folders: Option<&[String]>,
) -> Result<(DropPlan, Vec<Vec<u8>>), AppError> {
    if paths.is_empty() || paths.len() > MAX_BATCH {
        return Err(AppError::invalid_argument("每次可拖入 1–32 个附件"));
    }
    if !is_public_path(note) || !scope::includes(folders, note) {
        return Err(AppError::invalid_argument(
            "当前笔记位于受保护目录或工作区所选同步目录之外",
        ));
    }
    let (source_note, _guards) = guard_attachment_source(root, note)?;
    let parent = source_note
        .parent()
        .ok_or_else(|| AppError::invalid_argument("笔记位置无效"))?;
    let mut names = fs::read_dir(parent)?
        .map(|entry| Ok(entry?.file_name().to_string_lossy().to_lowercase()))
        .collect::<std::io::Result<BTreeSet<_>>>()?;
    let mut files = Vec::new();
    let mut payloads = Vec::new();
    let mut total = 0;
    for path in paths {
        let (source, _) = guard_picked_attachment(root, path)?;
        let file = source.bounded_file(MAX_BLOB_BYTES, "拖入附件（每个最多 16 MiB）")?;
        let original = source
            .path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| AppError::invalid_argument("附件名无效"))?;
        let ext = source
            .path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        let image = is_allowed_image_extension(&ext.to_ascii_lowercase());
        let bytes = if image {
            read_raster(file)?.bytes
        } else {
            let mut buffer = Vec::new();
            file.take(MAX_BLOB_BYTES as u64 + 1)
                .read_to_end(&mut buffer)?;
            buffer
        };
        total += bytes.len();
        if bytes.len() > MAX_BLOB_BYTES || total > MAX_TOTAL {
            return Err(AppError::invalid_argument(
                "附件超过单文件 16 MiB 或单次 64 MiB 上限",
            ));
        }
        let copy = source.path.parent() != Some(parent);
        let mut name = original.to_owned();
        if copy && !names.insert(name.to_lowercase()) {
            let stem = source
                .path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            let next = (2..=10000)
                .map(|n| format!("{stem} ({n}).{ext}"))
                .find(|n| names.insert(n.to_lowercase()));
            name = next.ok_or_else(|| AppError::invalid_argument("同名附件过多，请先重命名"))?;
        }
        let relative_path = match note.rsplit_once('/') {
            Some((folder, _)) => format!("{folder}/{name}"),
            None => name.clone(),
        };
        crate::git::team_objects::validate_scope(&relative_path)?;
        let label = original
            .replace('\\', "\\\\")
            .replace('[', "\\[")
            .replace(']', "\\]");
        files.push(FilePlan {
            name: original.into(),
            markdown: format!(
                "{}[{label}]({})",
                if image { "!" } else { "" },
                encoded(&name)
            ),
            relative_path,
            copy,
            bytes: bytes.len(),
            digest: Sha256::digest(&bytes).into(),
        });
        payloads.push(bytes);
    }
    Ok((
        DropPlan {
            files,
            parent_identity: directory_identity(parent)?,
        },
        payloads,
    ))
}

pub fn preview(
    root: &WorkspaceRoot,
    note: &str,
    paths: &[PathBuf],
    folders: Option<&[String]>,
) -> Result<DropPlan, AppError> {
    plan(root, note, paths, folders).map(|(plan, _)| plan)
}

pub fn apply(
    root: &WorkspaceRoot,
    note: &str,
    paths: &[PathBuf],
    folders: Option<&[String]>,
    expected: &DropPlan,
) -> Result<Copies, AppError> {
    let (source_note, _guards) = guard_attachment_source(root, note)?;
    let parent = source_note
        .parent()
        .ok_or_else(|| AppError::invalid_argument("无法定位附件目录"))?;
    let (actual, payloads) = plan(root, note, paths, folders)?;
    if actual != *expected {
        return Err(AppError::invalid_argument(
            "附件、目标目录或同名文件已变化，请重新拖入预览",
        ));
    }
    let mut copies = Copies {
        parent: parent.into(),
        identity: actual.parent_identity,
        owned: Vec::new(),
    };
    for (item, bytes) in actual.files.iter().zip(payloads) {
        if !item.copy {
            continue;
        }
        let target = root.path().join(&item.relative_path);
        match persist_image_copy(parent, &target, &bytes[..], bytes.len() as u64, true, true) {
            Ok(Some(owned)) => copies.owned.push(owned),
            Ok(None) => unreachable!("physical identity is required"),
            Err(error) => {
                copies.discard()?;
                return Err(error);
            }
        }
    }
    Ok(copies)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn previews_collisions_scope_and_byte_changes_then_rolls_back_only_new_files() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path().join("本机");
        fs::create_dir_all(dir.join("笔记")).unwrap();
        let root = WorkspaceRoot::new(&dir).unwrap();
        let note = "笔记/会议.md";
        fs::write(dir.join(note), "会议").unwrap();
        fs::write(dir.join("笔记/计划表.xlsx"), "old").unwrap();
        let incoming = temp.path().join("计划表.xlsx");
        fs::write(&incoming, "new").unwrap();
        let paths = [incoming];
        let scope = vec!["笔记".to_string()];
        assert!(preview(&root, note, &paths, Some(&["其他".into()])).is_err());
        let plan = preview(&root, note, &paths, Some(&scope)).unwrap();
        let planned = &plan.files[0];
        assert_eq!(planned.relative_path, "笔记/计划表 (2).xlsx");
        assert_eq!(planned.markdown, "[计划表.xlsx](计划表%20%282%29.xlsx)");
        assert!(!dir.join(&planned.relative_path).exists());
        fs::write(&paths[0], "different").unwrap();
        assert!(apply(&root, note, &paths, Some(&scope), &plan).is_err());
        assert!(!dir.join(&planned.relative_path).exists());
        let changed = preview(&root, note, &paths, Some(&scope)).unwrap();
        fs::write(dir.join(&planned.relative_path), "新增占位文件").unwrap();
        assert!(apply(&root, note, &paths, Some(&scope), &changed).is_err());
        assert_eq!(
            fs::read_to_string(dir.join(&planned.relative_path)).unwrap(),
            "新增占位文件"
        );
        fs::remove_file(dir.join(&planned.relative_path)).unwrap();
        let receipt = apply(&root, note, &paths, Some(&scope), &changed).unwrap();
        assert_eq!(
            fs::read(dir.join(&planned.relative_path)).unwrap(),
            b"different"
        );
        receipt.discard().unwrap();
        assert!(!dir.join(&planned.relative_path).exists());
        assert_eq!(fs::read(dir.join("笔记/计划表.xlsx")).unwrap(), b"old");
        assert_eq!(fs::read(paths[0].clone()).unwrap(), b"different");
    }
}
