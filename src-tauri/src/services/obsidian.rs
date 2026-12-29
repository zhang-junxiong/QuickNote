//! Convert selected vaults only into a fresh sibling directory. The input
//! never enters the workspace registry, even if inspection is cancelled.
mod links;
pub(crate) use links::unconverted;
#[cfg(test)]
mod tests;

use super::{backup::is_same_or_inside, notes::is_markdown, wiki_model, workspace};
use crate::domain::{
    dto::MAX_NOTE_BYTES,
    error::{AppError, ErrorCode},
};
use crate::filesystem::{
    atomic::write_atomic,
    paths::{directory_identity, display_path, WorkspaceRoot},
};
use crate::git::team_objects::{is_public_path, validate_managed_paths, MAX_BLOB_BYTES};
use crate::security::assets::{guard_attachment_entry, OPEN_ATTACHMENT_EXTENSIONS};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const MAX_NOTE: usize = MAX_NOTE_BYTES as usize;
const MAX_TOTAL: u64 = 4 * 1024 * 1024 * 1024;
fn invalid(message: impl Into<String>) -> AppError {
    AppError::invalid_argument(message)
}

#[derive(Default, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    source_root: String,
    suggested_name: String,
    revision: String,
    notes: Vec<String>,
    attachments: Vec<String>,
    skipped: Vec<String>,
    warnings: Vec<String>,
    examples: Vec<String>,
    checked: usize,
    converted: usize,
    bytes: u64,
}

#[derive(serde::Deserialize, Clone, Serialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Destination {
    path: String,
    identity: String,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    source_root: String,
    expected_revision: String,
    parent: Destination,
    name: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Receipt {
    path: String,
    notes: usize,
    attachments: usize,
    converted: usize,
}

fn directory(path: &Path) -> Result<WorkspaceRoot, AppError> {
    if !path.is_absolute() || wiki_model::wiki_link(&fs::symlink_metadata(path)?) {
        return Err(invalid("请选择本地普通文件夹，不支持链接目录"));
    }
    let root = WorkspaceRoot::new(path)?;
    if root.path().parent().is_none() {
        return Err(invalid("请选择一个具体的文件夹"));
    }
    Ok(root)
}

pub(crate) fn destination(path: &Path) -> Result<Destination, AppError> {
    let parent = directory(path)?;
    Ok(Destination {
        path: display_path(parent.path()),
        identity: directory_identity(parent.path())?,
    })
}

fn name_allowed(name: &str) -> bool {
    !name.is_empty()
        && name == name.trim()
        && name.encode_utf16().count() <= 120
        && !name.contains(['/', '\\'])
        && !workspace::should_skip(name)
        && wiki_model::check_relative(name).is_ok()
        && is_public_path(name)
}

fn collect(root: &WorkspaceRoot, plan: &mut Preview) -> Result<(), AppError> {
    let mut stack = vec![(root.path().to_path_buf(), 0)];
    let mut visited = 0;
    while let Some((parent, depth)) = stack.pop() {
        let _guard = guard_attachment_entry(&parent, true, true)?;
        if !parent.canonicalize()?.starts_with(root.path()) {
            return Err(invalid("来源目录已变化"));
        }
        for item in fs::read_dir(parent)? {
            visited += 1;
            if visited > workspace::MAX_ENTRIES {
                return Err(invalid("超过两万个文件或目录，请分批导入"));
            }
            let path = item?.path();
            let relative = path
                .strip_prefix(root.path())
                .ok()
                .and_then(|name| name.to_str())
                .ok_or_else(|| invalid("无法识别文件路径"))?
                .replace('\\', "/");
            let name = relative.rsplit('/').next().unwrap_or_default();
            let info = fs::symlink_metadata(&path)?;
            if workspace::should_skip(name)
                || workspace::is_hidden(Some(&info))
                || !is_public_path(&relative)
            {
                plan.skipped
                    .push(format!("{relative} · 已排除私有或隐藏条目"));
                continue;
            }
            if wiki_model::wiki_link(&info)
                || wiki_model::check_relative(&relative).is_err()
                || relative.encode_utf16().count() > 1024
            {
                plan.skipped.push(format!("{relative} · 路径不支持"));
                continue;
            }
            if info.is_dir() {
                if depth >= workspace::MAX_DEPTH {
                    return Err(invalid("来源目录层级超过上限"));
                }
                stack.push((path, depth + 1));
                continue;
            }
            let note = is_markdown(&relative);
            let attachment = path
                .extension()
                .and_then(|x| x.to_str())
                .is_some_and(|ext| {
                    OPEN_ATTACHMENT_EXTENSIONS.contains(&ext.to_ascii_lowercase().as_str())
                });
            if !info.is_file() || (!note && !attachment) {
                plan.skipped.push(format!("{relative} · 不支持的文件类型"));
                continue;
            }
            let limit = if note { MAX_NOTE } else { MAX_BLOB_BYTES };
            if info.len() > limit as u64 {
                plan.skipped
                    .push(format!("{relative} · 超过 {} MiB", limit / 1024 / 1024));
                continue;
            }
            plan.bytes += info.len();
            if plan.bytes > MAX_TOTAL {
                return Err(invalid("所选文件超过 4 GiB，请分批导入"));
            }
            if note {
                plan.notes.push(relative);
            } else {
                plan.attachments.push(relative);
            }
        }
    }
    plan.notes.sort();
    plan.attachments.sort();
    plan.skipped.sort();
    if plan.notes.is_empty() {
        return Err(invalid(
            "没有可导入的 Markdown 笔记，请检查来源目录或文件大小",
        ));
    }
    validate_managed_paths(
        plan.notes
            .iter()
            .chain(&plan.attachments)
            .map(String::as_str),
    )?;
    Ok(())
}

fn read(root: &WorkspaceRoot, path: &str, limit: usize) -> Result<Vec<u8>, AppError> {
    let safe = wiki_model::checked_path(root, path, false)?;
    let file = wiki_model::open_bounded_regular_file(&safe, limit, "导入来源")?;
    let size = file.metadata()?.len() as usize;
    let mut bytes = Vec::with_capacity(size);
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() != size || size > limit {
        return Err(invalid("来源文件已变化，请重新预览"));
    }
    Ok(bytes)
}

fn create_plan(root: &WorkspaceRoot, output: Option<&WorkspaceRoot>) -> Result<Preview, AppError> {
    let _source = guard_attachment_entry(root.path(), true, true)?;
    let base = root
        .path()
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("笔记");
    let suggestion = format!("{base} (QuickNote)");
    let mut plan = Preview {
        source_root: display_path(root.path()),
        suggested_name: if name_allowed(&suggestion) {
            suggestion
        } else {
            "导入的笔记".into()
        },
        ..Preview::default()
    };
    collect(root, &mut plan)?;
    let mut hash = Sha256::new();
    hash.update(directory_identity(root.path())?.as_bytes());
    let notes = std::mem::take(&mut plan.notes);
    let attachments = std::mem::take(&mut plan.attachments);
    let index = links::Catalog::new(notes.iter().chain(&attachments));
    let mut actual = 0u64;
    for path in notes.iter().chain(&attachments) {
        let note = is_markdown(path);
        let data = read(root, path, if note { MAX_NOTE } else { MAX_BLOB_BYTES })?;
        actual += data.len() as u64;
        hash.update((path.len() as u64).to_be_bytes());
        hash.update(path.as_bytes());
        hash.update(Sha256::digest(&data));
        let updated;
        let bytes = if note {
            let text = std::str::from_utf8(&data)
                .map_err(|_| invalid(format!("请先将 {path} 转为 UTF-8 再导入")))?;
            updated = links::rewrite(path, text, &index, &mut plan)?;
            updated.as_bytes()
        } else {
            &data
        };
        if let Some(stage) = output {
            let mut current = stage.path().to_path_buf();
            let mut guards = Vec::new();
            if let Some((parent, _)) = path.rsplit_once('/') {
                for part in parent.split('/') {
                    current.push(part);
                    if !current.try_exists()? {
                        fs::create_dir(&current)?;
                    }
                    guards.push(guard_attachment_entry(&current, true, true)?);
                }
            }
            let target = stage.resolve_for_write(path)?;
            if target.try_exists()? {
                return Err(invalid("导入目录存在同名文件，已停止"));
            }
            write_atomic(&target, bytes)?;
        }
    }
    if actual != plan.bytes {
        return Err(invalid("来源文件大小已改变，请重新预览"));
    }
    plan.notes = notes;
    plan.attachments = attachments;
    hash.update(serde_json::to_vec(&plan).map_err(|_| AppError::internal("无法核对导入清单"))?);
    plan.revision = format!("{:x}", hash.finalize());
    Ok(plan)
}

pub(crate) fn preview(source: &Path) -> Result<Preview, AppError> {
    create_plan(&directory(source)?, None)
}

pub(crate) fn copy(request: Request, protected: &[PathBuf]) -> Result<Receipt, AppError> {
    if !name_allowed(&request.name) || request.expected_revision.is_empty() {
        return Err(invalid("请核对预览并填写有效的新文件夹名称"));
    }
    let root = directory(Path::new(&request.source_root))?;
    let parent = directory(Path::new(&request.parent.path))?;
    let _guard = guard_attachment_entry(parent.path(), true, true)?;
    let target = parent.path().join(&request.name);
    if directory_identity(parent.path())? != request.parent.identity {
        return Err(invalid("保存位置已变化，请重新选择"));
    }
    if is_same_or_inside(&target, root.path())
        || protected.iter().any(|other| {
            is_same_or_inside(
                &target,
                &other.canonicalize().unwrap_or_else(|_| other.clone()),
            )
        })
    {
        return Err(invalid("请在来源库和已登记的工作区之外选择位置"));
    }
    if target.try_exists()? {
        return Err(invalid("目标已存在，请更换新文件夹名称"));
    }
    let staged = tempfile::Builder::new()
        .prefix(".quicknote-tmp-import-")
        .tempdir_in(parent.path())?;
    let plan = create_plan(&root, Some(&WorkspaceRoot::new(staged.path())?))?;
    if plan.revision != request.expected_revision {
        return Err(AppError::new(
            ErrorCode::ExternalModificationConflict,
            "来源文件或范围已变化，请重新预览后再导入",
        ));
    }
    if target.try_exists()? || directory_identity(parent.path())? != request.parent.identity {
        return Err(invalid("保存位置已变化，请重新选择"));
    }
    fs::rename(staged.path(), &target)?;
    let _published = staged.keep();
    Ok(Receipt {
        path: display_path(&target),
        notes: plan.notes.len(),
        attachments: plan.attachments.len(),
        converted: plan.converted,
    })
}
