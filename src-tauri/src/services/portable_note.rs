pub(crate) mod delivery;

use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    io::{Read, Write},
    path::Path,
};

use super::{team_files, wiki_model::MAX_DOCUMENT_BYTES};
use crate::domain::error::AppError;
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::team_objects::{is_public_path, validate_managed_paths, MAX_BLOB_BYTES};
use crate::security::assets::{guard_attachment_source, prepare_workspace_attachment};

const MAX_LINKS: usize = 256;
const MAX_BYTES: usize = 128 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub note_path: String,
    pub attachments: Vec<String>,
    pub unavailable: Vec<String>,
    pub revision: String,
}

pub struct Package {
    pub preview: Preview,
    files: BTreeMap<String, Vec<u8>>,
}

fn local_links(
    note: &str,
    markdown: &str,
) -> Result<(BTreeSet<String>, BTreeSet<String>), AppError> {
    let mut paths = BTreeSet::new();
    let mut unresolved = BTreeSet::new();
    team_files::visit_links(markdown, |target| {
        let path = target.split(['#', '?']).next().unwrap_or("");
        if path.is_empty()
            || path.contains("://")
            || path.starts_with("mailto:")
            || path.starts_with("data:")
            || path.starts_with("//")
        {
            return Ok(());
        }
        let decoded = percent_encoding::percent_decode_str(path).decode_utf8_lossy();
        let ext = Path::new(decoded.as_ref()).extension();
        if ext.is_none() || super::notes::is_markdown(&decoded) {
            return Ok(());
        }
        if let Some(relative) = team_files::attachment_path(note, path) {
            paths.insert(relative);
        } else {
            unresolved.insert(path.chars().take(300).collect());
        }
        if paths.len() + unresolved.len() > MAX_LINKS {
            return Err(AppError::invalid_argument(
                "单篇笔记最多可打包 256 个不同附件链接",
            ));
        }
        Ok(())
    })?;
    if super::obsidian::unconverted(markdown) {
        unresolved.insert(
            "含未转换的双链或嵌入，相关附件可能未入包，请先导入 Obsidian 库或改用 Markdown 链接"
                .to_owned(),
        );
    }
    Ok((paths, unresolved))
}

pub fn prepare(
    root: &WorkspaceRoot,
    note: &str,
    markdown: &str,
    rebased: &str,
) -> Result<Package, AppError> {
    if markdown.len().max(rebased.len()) > MAX_DOCUMENT_BYTES || !is_public_path(note) {
        return Err(AppError::invalid_argument(
            "请选择 8 MiB 以内的普通 Markdown 笔记",
        ));
    }
    let (_, _guards) = guard_attachment_source(root, note)?;
    let filename = note
        .rsplit('/')
        .next()
        .ok_or_else(|| AppError::invalid_argument("无法读取笔记文件名"))?;
    let (paths, mut unavailable) = local_links(note, markdown)?;
    // Preserve the original layout if the editor and native Markdown parsers disagree,
    // or if rebasing would change an already-unresolved link.
    let rebased_paths = local_links(filename, rebased)?;
    let (note_path, content) =
        if unavailable.is_empty() && rebased_paths.0 == paths && rebased_paths.1.is_empty() {
            (filename, rebased)
        } else {
            (note, markdown)
        };
    let mut files = BTreeMap::new();
    let mut total = content.len();
    for relative in paths {
        let attachment = match prepare_workspace_attachment(root, note, &relative) {
            Ok(attachment) => attachment,
            Err(_) => {
                unavailable.insert(relative);
                continue;
            }
        };
        let file = attachment.bounded_file(MAX_BLOB_BYTES, "便携包附件（每个最多 16 MiB）")?;
        let size = file.metadata()?.len() as usize;
        if total + size > MAX_BYTES {
            return Err(AppError::invalid_argument("单篇笔记便携包内容超过 128 MiB"));
        }
        let mut bytes = Vec::with_capacity(size);
        file.take(MAX_BLOB_BYTES as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() != size {
            return Err(AppError::invalid_argument("附件大小变化，请重新预览"));
        }
        total += size;
        files.insert(relative, bytes);
    }
    let attachments = files.keys().cloned().collect::<Vec<_>>();
    files.insert(note_path.to_owned(), content.as_bytes().to_vec());
    validate_managed_paths(files.keys().map(String::as_str))?;
    let mut hash = Sha256::new();
    for (name, bytes) in &files {
        hash.update((name.len() as u64).to_be_bytes());
        hash.update(name.as_bytes());
        hash.update((bytes.len() as u64).to_be_bytes());
        hash.update(bytes);
    }
    for name in &unavailable {
        hash.update((name.len() as u64).to_be_bytes());
        hash.update(name.as_bytes());
    }
    let preview = Preview {
        note_path: note_path.into(),
        attachments,
        unavailable: unavailable.into_iter().collect(),
        revision: format!("{:x}", hash.finalize()),
    };
    Ok(Package { files, preview })
}

impl Package {
    pub fn write(self, path: &Path) -> Result<(), AppError> {
        write_package(self.files, path, true)
    }
}

fn write_package(
    files: BTreeMap<String, Vec<u8>>,
    path: &Path,
    replace: bool,
) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::invalid_argument("请选择 ZIP 保存目录"))?;
    let mut tmp = tempfile::Builder::new()
        .prefix(".quicknote-export-")
        .tempfile_in(parent)?;
    let mut zip = zip::ZipWriter::new(tmp.as_file_mut());
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, bytes) in files {
        zip.start_file(name, options)
            .map_err(|err| AppError::internal(err.to_string()))?;
        zip.write_all(&bytes)?;
    }
    zip.finish()
        .map_err(|err| AppError::internal(err.to_string()))?
        .sync_all()?;
    if fs::symlink_metadata(path)
        .is_ok_and(|meta| super::wiki_model::wiki_link(&meta) || !meta.is_file())
    {
        return Err(AppError::invalid_argument("ZIP 目标已变化，请重新选择"));
    }
    if replace {
        tmp.persist(path).map_err(|err| AppError::from(err.error))?;
    } else {
        tmp.persist_noclobber(path).map_err(|err| {
            if err.error.kind() == std::io::ErrorKind::AlreadyExists {
                AppError::invalid_argument("同名 ZIP 已存在，请选择新文件名")
            } else {
                AppError::from(err.error)
            }
        })?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    #[test]
    fn portable_note_archives_only_used_files_and_current_markdown_with_matching_paths() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("workspace");
        fs::create_dir_all(folder.join("Inbox")).unwrap();
        fs::create_dir_all(folder.join("图")).unwrap();
        fs::write(folder.join("Inbox/总结.md"), "old").unwrap();
        fs::write(folder.join("Inbox/材料.pdf"), b"%PDF").unwrap();
        fs::write(folder.join("图/文 件#.png"), b"PNG").unwrap();
        fs::write(folder.join("Inbox/私有.txt"), b"not referenced").unwrap();
        let root = WorkspaceRoot::new(&folder).unwrap();
        let original="草稿\n\n[报告][doc] ![图](../图/文%20件%23.png#anchor) [缺失](x.txt)\n\n[doc]: 材料.pdf\n\n`[示例](私有.txt)`\n";
        let rebased = original
            .replace("../图/", "图/")
            .replace("]: 材料.pdf", "]: Inbox/材料.pdf")
            .replace("(x.txt)", "(Inbox/x.txt)");
        let pack = prepare(&root, "Inbox/总结.md", original, &rebased).unwrap();
        assert_eq!(pack.preview.note_path, "总结.md");
        assert_eq!(
            pack.preview.attachments,
            ["Inbox/材料.pdf", "图/文 件#.png"]
        );
        assert_eq!(pack.preview.unavailable, ["Inbox/x.txt"]);
        let rev = pack.preview.revision.clone();
        let dest = temp.path().join("portable.zip");
        pack.write(&dest).unwrap();
        let mut zip = zip::ZipArchive::new(fs::File::open(dest).unwrap()).unwrap();
        assert_eq!(zip.len(), 3);
        for (name, bytes) in [
            ("总结.md", rebased.as_bytes()),
            ("Inbox/材料.pdf", &b"%PDF"[..]),
            ("图/文 件#.png", &b"PNG"[..]),
        ] {
            let mut actual = Vec::new();
            zip.by_name(name).unwrap().read_to_end(&mut actual).unwrap();
            assert_eq!(actual, bytes);
        }
        fs::write(folder.join("Inbox/材料.pdf"), b"%PDF changed").unwrap();
        assert_ne!(
            prepare(&root, "Inbox/总结.md", original, &rebased)
                .unwrap()
                .preview
                .revision,
            rev
        );
    }

    #[test]
    fn unsafe_links_are_reported_and_export_never_visits_sibling_workspaces() {
        let temp = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(temp.path()).unwrap();
        fs::create_dir(root.path().join("Inbox")).unwrap();
        fs::write(root.path().join("Inbox/test.md"), "").unwrap();
        let text="[外部](../../outside.pdf) [保留](../.git/config.txt) [网上](https://example.invalid/doc.pdf)";
        let pack = prepare(&root, "Inbox/test.md", text, text).unwrap();
        assert_eq!(pack.preview.note_path, "Inbox/test.md");
        assert_eq!(pack.files.len(), 1);
        assert_eq!(pack.preview.unavailable.len(), 2);
    }
}
