//! Local reference review. The UI receives relative paths, sizes and source
//! names only. Parse links with the exact same rules as team sync.
use super::{
    notes, team_files,
    wiki_model::{checked_path, open_bounded_regular_file},
    workspace,
};
use crate::domain::dto::MAX_NOTE_BYTES;
use crate::domain::error::AppError;
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::team_objects::is_public_path;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::io::Read;
use std::path::Path;

const TOTAL: u64 = 64 * 1024 * 1024;

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub path: String,
    pub bytes: Option<u64>,
    pub notes: BTreeSet<String>,
    pub recyclable: bool,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub files: Vec<Attachment>,
    pub incomplete: bool,
    pub has_wiki: bool,
    pub notes: usize,
}

fn supported(path: &str) -> bool {
    is_public_path(path)
        && !path.split('/').any(workspace::should_skip)
        && Path::new(path)
            .extension()
            .and_then(|v| v.to_str())
            .is_some_and(|ext| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "png"
                        | "jpg"
                        | "jpeg"
                        | "gif"
                        | "svg"
                        | "webp"
                        | "bmp"
                        | "avif"
                        | "pdf"
                        | "doc"
                        | "docx"
                        | "ppt"
                        | "pptx"
                        | "xlsx"
                        | "xls"
                        | "csv"
                        | "txt"
                        | "zip"
                        | "mp3"
                        | "wav"
                        | "flac"
                        | "m4a"
                        | "mp4"
                        | "webm"
                        | "mov"
                )
            })
}

fn managed_image(path: &str) -> bool {
    let Some(name) = path.strip_prefix("assets/images/image-") else {
        return false;
    };
    let Some((stem, extension)) = name.rsplit_once('.') else {
        return false;
    };
    if !matches!(
        extension,
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "svg"
    ) {
        return false;
    }
    let pieces = stem.split('-').collect::<Vec<_>>();
    pieces
        .iter()
        .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        && (matches!(pieces.as_slice(), [date,time,fraction,_,_] if date.len()==8 && time.len()==6 && fraction.len()==6)
            || matches!(pieces.as_slice(),[stamp,_] if stamp.len()==13))
}

pub fn audit(root: &WorkspaceRoot) -> Result<Catalog, AppError> {
    let scan = workspace::scan(root);
    let mut incomplete = scan.truncated || !scan.warnings.is_empty();
    let mut has_wiki = root.path().join(".quicknote-wiki").try_exists()?;
    let mut by_path = BTreeMap::new();
    let mut remaining = TOTAL;
    let mut notes_read = 0;
    let mut references = 0;
    for entry in scan.entries {
        let path = entry.relative_path;
        if entry.is_dir {
            if !has_wiki {
                has_wiki = checked_path(root, &path, false)?
                    .join(".quicknote-wiki")
                    .try_exists()?;
            }
            continue;
        }
        if notes::is_markdown(&path) {
            if !is_public_path(&path) || entry.size > MAX_NOTE_BYTES || entry.size > remaining {
                incomplete = true;
                continue;
            }
            let read = || -> Result<String, AppError> {
                let safe = checked_path(root, &path, false)?;
                let file =
                    open_bounded_regular_file(&safe, MAX_NOTE_BYTES as usize, "附件引用检查")?;
                let mut source = String::new();
                file.take(MAX_NOTE_BYTES + 1).read_to_string(&mut source)?;
                Ok(source)
            };
            let Ok(text) = read() else {
                incomplete = true;
                continue;
            };
            if text.len() as u64 != entry.size {
                incomplete = true;
                continue;
            }
            remaining -= entry.size;
            notes_read += 1;
            team_files::visit_links(&text, |link| {
                if let Some(asset) =
                    team_files::attachment_path(&path, link).filter(|p| supported(p))
                {
                    references += 1;
                    if references > 50_000 || by_path.len() >= workspace::MAX_ENTRIES {
                        return Err(AppError::invalid_argument(
                            "附件引用数量超过检查上限，请缩小工作区范围",
                        ));
                    }
                    let item = by_path
                        .entry(asset.to_lowercase())
                        .or_insert_with(|| Attachment {
                            path: asset,
                            bytes: None,
                            notes: BTreeSet::new(),
                            recyclable: false,
                        });
                    item.notes.insert(path.clone());
                }
                Ok(())
            })?;
        } else if supported(&path) {
            let safe = checked_path(root, &path, false)?;
            if open_bounded_regular_file(&safe, usize::MAX, "附件检查").is_err() {
                incomplete = true;
                continue;
            }
            let item = by_path
                .entry(path.to_lowercase())
                .or_insert_with(|| Attachment {
                    path: path.clone(),
                    bytes: None,
                    notes: BTreeSet::new(),
                    recyclable: false,
                });
            if item.bytes.is_some() {
                incomplete = true;
            }
            item.bytes = Some(entry.size);
            item.path = path;
        }
    }
    let mut files = by_path
        .into_values()
        .filter(|item| {
            !item.notes.is_empty() || item.path.to_ascii_lowercase().starts_with("assets/")
        })
        .collect::<Vec<_>>();
    for file in &mut files {
        file.recyclable = !incomplete
            && !has_wiki
            && file.notes.is_empty()
            && file.bytes.is_some_and(|n| n <= 50 * 1024 * 1024)
            && managed_image(&file.path);
    }
    files.sort_by_key(|f| std::cmp::Reverse(f.bytes));
    Ok(Catalog {
        files,
        incomplete,
        has_wiki,
        notes: notes_read,
    })
}

pub fn require_file(root: &WorkspaceRoot, path: &str, recycle: bool) -> Result<u64, AppError> {
    audit(root)?
        .files
        .into_iter()
        .find(|item| item.path == path && (!recycle || item.recyclable))
        .and_then(|item| item.bytes)
        .ok_or_else(|| AppError::invalid_argument("附件已变化、存在引用或不允许回收，请重新检查"))
}

#[cfg(test)]
mod tests {
    use super::*;
    const FILE: &str = "assets/images/image-20261212-153300-123456-1-2.png";
    #[test]
    fn checks_unicode_encoded_links_duplicates_missing_and_private_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(dir.path()).unwrap();
        let put = |p: &str, b: &str| {
            let path = root.path().join(p);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b).unwrap();
        };
        put("assets/图 #.png", "img");
        put(FILE, "test");
        put("assets/日记.key", "ignore");
        put("assets/QuickNote-Vault.kdbx", "ignore");
        put("private.pdf", "unlinked");
        put("docs/项目.markdown","![示例](../assets/图%20%23.png)\n\n[链接](../缺少.pdf)\n\n[外部](../../越界.png)\n\n~~~\n![代码](../assets/不应出现.png)\n~~~\n");
        put(
            "参考.md",
            "![图][P]\n\n[P]: <assets/图 #.png>\n"
                .replace(" #", " %23")
                .as_str(),
        );
        let report = audit(&root).unwrap();
        assert_eq!(report.files.len(), 3);
        assert_eq!(
            report
                .files
                .iter()
                .find(|f| f.path == "assets/图 #.png")
                .unwrap()
                .notes
                .len(),
            2
        );
        assert!(report
            .files
            .iter()
            .any(|f| f.bytes.is_none() && f.path == "缺少.pdf"));
        assert!(require_file(&root, FILE, true).is_ok());
        assert!(require_file(&root, "private.pdf", true).is_err());
        put("引用.md", &format!("![照片]({FILE})"));
        assert!(require_file(&root, FILE, true).is_err());
        put("引用.md", "空白");
        put("docs/.quicknote-wiki/page.md", "wiki");
        assert!(require_file(&root, FILE, true).is_err());
    }
}
