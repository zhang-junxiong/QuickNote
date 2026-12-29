//! An explicit selection of saved notes. Never follows links into other notes
//! or rebases source text. The same plan is recomputed after the save dialog.
use super::{team_files, write_package, MAX_BYTES, MAX_DOCUMENT_BYTES, MAX_LINKS};
use crate::domain::error::AppError;
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::team_objects::{is_public_path, validate_managed_paths, MAX_BLOB_BYTES};
use crate::security::assets::{guard_attachment_source, prepare_workspace_attachment};
use crate::services::{notes::is_markdown, wiki_model::verify_bounded_regular_file};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    notes: Vec<String>,
    attachments: Vec<String>,
    unavailable: BTreeSet<String>,
    unselected: BTreeSet<String>,
    external_sources: BTreeSet<String>,
    same_names: Vec<String>,
    total_bytes: usize,
    pub(crate) revision: String,
}

pub(crate) struct Delivery {
    pub(crate) preview: Preview,
    files: BTreeMap<String, Vec<u8>>,
}

fn read_bytes(file: &std::fs::File, limit: usize, total: &mut usize) -> Result<Vec<u8>, AppError> {
    let size = file.metadata()?.len() as usize;
    if size > limit || size > MAX_BYTES.saturating_sub(*total) {
        return Err(AppError::invalid_argument(
            "所选内容超过便携包上限（合计 128 MiB，每篇 8 MiB，每个附件 16 MiB），请分批打包",
        ));
    }
    let mut bytes = Vec::with_capacity(size);
    file.take(size as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() != size {
        return Err(AppError::invalid_argument("文件大小已变化，请重新预览"));
    }
    *total += size;
    Ok(bytes)
}

fn note_link(root: &WorkspaceRoot, path: &str, selected: &BTreeSet<String>) -> Option<bool> {
    if is_markdown(path) {
        if selected.contains(&path.to_lowercase()) {
            return Some(true);
        }
        return guard_attachment_source(root, path).is_ok().then_some(false);
    }
    // Extensionless Markdown links are valid only when unambiguous.
    let mut matches = ["md", "markdown"]
        .into_iter()
        .map(|ext| format!("{path}.{ext}"))
        .filter(|candidate| guard_attachment_source(root, candidate).is_ok());
    let candidate = matches.next()?;
    matches
        .next()
        .is_none()
        .then(|| selected.contains(&candidate.to_lowercase()))
}

pub(crate) fn prepare(root: &WorkspaceRoot, paths: &[String]) -> Result<Delivery, AppError> {
    let selected: BTreeSet<_> = paths.iter().map(|name| name.to_lowercase()).collect();
    if !(2..=48).contains(&paths.len()) || paths.len() != selected.len() {
        return Err(AppError::invalid_argument("请选择 2 至 48 篇不同的笔记"));
    }
    let mut preview = Preview {
        notes: paths.to_vec(),
        attachments: vec![],
        unavailable: BTreeSet::new(),
        unselected: BTreeSet::new(),
        external_sources: BTreeSet::new(),
        same_names: vec![],
        total_bytes: 0,
        revision: String::new(),
    };
    preview.notes.sort();
    let mut files = BTreeMap::new();
    let mut targets = BTreeSet::new();
    for note in &preview.notes {
        if !is_public_path(note) || !is_markdown(note) {
            return Err(AppError::invalid_argument(
                "仅支持工作区内的普通 Markdown 笔记",
            ));
        }
        let (path, guards) = guard_attachment_source(root, note)?;
        let file = guards
            .last()
            .ok_or_else(|| AppError::internal("未能读取笔记"))?;
        verify_bounded_regular_file(file, &path, MAX_DOCUMENT_BYTES, "便携包笔记")?;
        let bytes = read_bytes(file, MAX_DOCUMENT_BYTES, &mut preview.total_bytes)?;
        let text = std::str::from_utf8(&bytes)
            .map_err(|_| AppError::invalid_argument("只支持 UTF-8 笔记"))?;
        if crate::services::obsidian::unconverted(text) {
            preview.unavailable.insert(format!("{note} · 含未转换的双链或嵌入，相关附件可能未入包，请先导入 Obsidian 库或改用 Markdown 链接"));
        }
        team_files::visit_links(text, |target| {
            let target = target.split(['#', '?']).next().unwrap_or("");
            if target.is_empty() {
                return Ok(());
            }
            // Never copy complete URLs, local absolute paths or query strings
            // into the preview. They remain literal text in the chosen notes.
            let Some(relative) = (target.len() <= 4096)
                .then(|| team_files::link_path(note, target))
                .flatten()
            else {
                preview.external_sources.insert(note.clone());
                return Ok(());
            };
            targets.insert((note.clone(), relative));
            if targets.len() > MAX_LINKS {
                return Err(AppError::invalid_argument(
                    "每个便携包最多检查 256 个本地链接，请分批打包",
                ));
            }
            Ok(())
        })?;
        files.insert(note.clone(), bytes);
    }

    let mut names = BTreeMap::new();
    for (source, path) in targets {
        let reference = format!("{source} → {path}");
        if is_markdown(&path) || Path::new(&path).extension().is_none() {
            match note_link(root, &path, &selected) {
                Some(true) => {}
                Some(false) => {
                    preview.unselected.insert(reference);
                }
                None => {
                    preview.unavailable.insert(reference);
                }
            }
            continue;
        }
        if files.contains_key(&path) {
            continue;
        }
        let Ok(asset) = prepare_workspace_attachment(root, &source, &path) else {
            preview.unavailable.insert(reference);
            continue;
        };
        let file = asset.bounded_file(MAX_BLOB_BYTES, "便携包附件（每个最多 16 MiB）")?;
        let bytes = read_bytes(file, MAX_BLOB_BYTES, &mut preview.total_bytes)?;
        let name = path.rsplit('/').next().unwrap_or(&path).to_lowercase();
        names
            .entry(name)
            .or_insert_with(Vec::new)
            .push(path.clone());
        preview.attachments.push(path.clone());
        files.insert(path, bytes);
    }
    preview.same_names = names
        .into_values()
        .filter(|paths| paths.len() > 1)
        .flatten()
        .collect();
    preview.attachments.sort();
    validate_managed_paths(files.keys().map(String::as_str))?;
    let mut hash = Sha256::new();
    hash.update(serde_json::to_vec(&preview).map_err(|_| AppError::internal("无法检查交付清单"))?);
    for (name, bytes) in &files {
        hash.update((name.len() as u64).to_be_bytes());
        hash.update(name.as_bytes());
        hash.update((bytes.len() as u64).to_be_bytes());
        hash.update(bytes);
    }
    preview.revision = format!("{:x}", hash.finalize());
    Ok(Delivery { preview, files })
}

impl Delivery {
    pub(crate) fn save(
        self,
        root: &WorkspaceRoot,
        output: &Path,
        revision: &str,
    ) -> Result<(), AppError> {
        if self.preview.revision != revision {
            return Err(AppError::invalid_argument(
                "笔记、链接或附件已变化，请重新核对交付清单",
            ));
        }
        if crate::services::backup::is_same_or_inside(output, root.path()) {
            return Err(AppError::invalid_argument(
                "请选择当前工作区以外的位置保存交付包",
            ));
        }
        write_package(self.files, output, false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    const A: &str = "项目/甲.md";
    const B: &str = "结论.markdown";
    fn sample() -> (tempfile::TempDir, WorkspaceRoot, Vec<String>) {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("库");
        fs::create_dir_all(folder.join("项目")).unwrap();
        fs::create_dir_all(folder.join("素材")).unwrap();
        fs::write(folder.join(A),"# 标题\r\n\r\n![图](图.png) [B](../结论.markdown) [明细](../素材/文%20件.txt) [其他](../其他.md) [缺文](无.md) [丢失](空.jpg) [参考](https://example.invalid/hidden) [外部](../../outside.txt)\r\n").unwrap();
        fs::write(
            folder.join(B),
            "[A](项目/甲) [同名](素材/图.png) [共用](素材/文%20件.txt#x) `[示例](未选择.csv)`\n",
        )
        .unwrap();
        fs::write(folder.join("项目/图.png"), b"png-1").unwrap();
        fs::write(folder.join("素材/图.png"), b"png-2").unwrap();
        fs::write(folder.join("素材/文 件.txt"), b"test").unwrap();
        fs::write(folder.join("其他.md"), "private").unwrap();
        fs::write(folder.join("未选择.csv"), b"no").unwrap();
        fs::write(dir.path().join("outside.txt"), b"external").unwrap();
        (
            dir,
            WorkspaceRoot::new(&folder).unwrap(),
            vec![A.into(), B.into()],
        )
    }
    #[test]
    fn selection_is_explicit_preserves_bytes_and_deduplicates_assets() {
        let (dir, root, paths) = sample();
        let pack = prepare(&root, &paths).unwrap();
        let p = &pack.preview;
        assert_eq!(p.notes.len(), 2);
        assert_eq!(p.attachments.len(), 3);
        assert_eq!(p.same_names.len(), 2);
        assert_eq!(p.external_sources, BTreeSet::from([A.into()]));
        assert_eq!(p.unselected, BTreeSet::from([format!("{A} → 其他.md")]));
        assert_eq!(p.unavailable.len(), 2);
        let view = serde_json::to_string(&p).unwrap();
        for private in ["example.invalid", "outside.txt", "未选择.csv", "private"] {
            assert!(!view.contains(private));
        }
        let rev = p.revision.clone();
        let output = dir.path().join("bundle.zip");
        assert!(!output.exists());
        pack.save(&root, &output, &rev).unwrap();
        let mut zip = zip::ZipArchive::new(fs::File::open(&output).unwrap()).unwrap();
        assert_eq!(zip.len(), 5);
        for name in [A, B, "素材/文 件.txt", "项目/图.png", "素材/图.png"] {
            let mut bytes = vec![];
            zip.by_name(name).unwrap().read_to_end(&mut bytes).unwrap();
            assert_eq!(bytes, fs::read(root.path().join(name)).unwrap());
        }
    }

    #[test]
    fn refuses_stale_reviews_aliases_workspace_outputs_and_overwrites() {
        let (dir, root, paths) = sample();
        let rev = prepare(&root, &paths).unwrap().preview.revision;
        let output = dir.path().join("delivery.zip");
        let save = |target: &Path| prepare(&root, &paths).unwrap().save(&root, target, &rev);
        assert!(save(&root.path().join("额外.zip")).is_err());
        fs::write(&output, b"old").unwrap();
        assert!(save(&output).is_err());
        assert_eq!(fs::read(&output).unwrap(), b"old");
        let fresh = dir.path().join("new.zip");
        fs::write(root.path().join("项目/图.png"), b"png-3").unwrap();
        assert!(save(&fresh).is_err());
        fs::write(root.path().join("项目/图.png"), b"png-1").unwrap();
        fs::write(root.path().join(A), b"new title").unwrap();
        assert!(save(&fresh).is_err());
        assert!(!fresh.exists());
        for name in [
            A,
            "项目/甲.MD",
            "../outside.md",
            ".git/config.md",
            "素材/图.png",
        ] {
            assert!(prepare(&root, &[name.into(), A.into()]).is_err());
        }
        assert!(prepare(&root, &[A.into()]).is_err());
        fs::hard_link(root.path().join(B), root.path().join("alias.md")).unwrap();
        assert!(prepare(&root, &paths).is_err());
    }
}
