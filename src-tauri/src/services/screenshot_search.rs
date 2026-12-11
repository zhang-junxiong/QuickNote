use std::path::Path;

use serde::{Deserialize, Serialize};

use super::ocr_engine::Engine;
use super::screenshot_cache::ScreenshotCache;
use crate::domain::dto::SearchContentMatch;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::WorkspaceRoot;
use crate::security::assets::{prepare_workspace_attachment, read_raster, MAX_IMAGE_BYTES};
use crate::services::{note_images, notes, wiki_model, workspace};

const BATCH_NOTES: usize = 20;
const BATCH_IMAGES: usize = 5;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchCursor {
    path: String,
    image: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotHit {
    relative_path: String,
    image: String,
    snippet: String,
    content_match: SearchContentMatch,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    hits: Vec<ScreenshotHit>,
    next: Option<SearchCursor>,
    checked: usize,
    skipped: usize,
    scan_incomplete: bool,
    languages: String,
    bundled: bool,
}

fn recognize(
    root: &WorkspaceRoot,
    note: &str,
    relative: &str,
    engine: &Engine,
    cache: &mut ScreenshotCache,
) -> Result<String, AppError> {
    let asset = prepare_workspace_attachment(root, note, relative)?;
    let image = read_raster(asset.bounded_file(MAX_IMAGE_BYTES, "截图")?)?;
    if !matches!(image.mime, "image/png" | "image/jpeg") {
        return Err(AppError::invalid_argument("仅支持 PNG 和 JPEG 截图"));
    }
    cache.recognize(&image.bytes, || engine.read(&image.bytes))
}

fn screenshot_path(note: &str, href: &str) -> Option<String> {
    if href.starts_with('/')
        || href.contains(['#', '?', '\\', ':'])
        || href.chars().any(char::is_control)
    {
        return None;
    }
    let value = percent_encoding::percent_decode_str(href)
        .decode_utf8()
        .ok()?;
    if value.starts_with('/') || value.contains(['\\', ':']) {
        return None;
    }
    let ext = Path::new(value.as_ref()).extension()?.to_str()?;
    if !["png", "jpg", "jpeg"]
        .iter()
        .any(|valid| valid.eq_ignore_ascii_case(ext))
    {
        return None;
    }
    let mut path: Vec<_> = note.split('/').collect();
    path.pop();
    for part in value.split('/') {
        match part {
            "." => {}
            ".." => {
                path.pop()?;
            }
            "" => return None,
            item if workspace::should_skip(item) => return None,
            item => path.push(item),
        }
    }
    let relative = path.join("/");
    crate::filesystem::paths::validate_relative(&relative).ok()?;
    Some(relative)
}

pub fn search(
    resource_dir: &Path,
    data_dir: &Path,
    root: &WorkspaceRoot,
    id: &str,
    query: &str,
    cursor: Option<SearchCursor>,
) -> Result<SearchPage, AppError> {
    let engine = Engine::find(resource_dir, root.path())?;
    let mut cache = ScreenshotCache::open(data_dir, root.path(), id, engine.fingerprint.as_deref());
    let result = search_with(root, query, cursor, &engine.languages, |note, image| {
        recognize(root, note, image, &engine, &mut cache)
    });
    cache.flush();
    let mut page = result?;
    page.bundled = engine.bundled;
    Ok(page)
}

fn search_with(
    root: &WorkspaceRoot,
    query: &str,
    cursor: Option<SearchCursor>,
    languages: &str,
    mut recognize: impl FnMut(&str, &str) -> Result<String, AppError>,
) -> Result<SearchPage, AppError> {
    let query = query.trim().to_lowercase();
    if query.is_empty() || query.len() > 512 {
        return Err(AppError::invalid_argument("请输入简短的截图关键词"));
    }
    let scan = workspace::scan(root);
    let mut page = SearchPage {
        languages: languages.to_owned(),
        scan_incomplete: scan.truncated || !scan.warnings.is_empty(),
        ..Default::default()
    };
    let mut paths: Vec<_> = scan
        .entries
        .into_iter()
        .filter(|entry| !entry.is_dir && notes::is_markdown(&entry.name))
        .map(|entry| entry.relative_path)
        .collect();
    paths.sort_unstable();
    let mut attempts = 0;
    for (i, path) in paths
        .into_iter()
        .filter(|p| cursor.as_ref().is_none_or(|c| p >= &c.path))
        .enumerate()
    {
        if i >= BATCH_NOTES || attempts >= BATCH_IMAGES {
            page.next = Some(SearchCursor { path, image: 0 });
            break;
        }
        let data =
            wiki_model::source_note_path(root, &path).and_then(|p| wiki_model::read_limited(&p));
        let Ok(body) = data.and_then(|b| {
            String::from_utf8(b).map_err(|_| AppError::invalid_argument("笔记编码无效"))
        }) else {
            page.skipped += 1;
            continue;
        };
        let body = body.replace("\r\n", "\n");
        let skip = cursor
            .as_ref()
            .filter(|c| c.path == path)
            .map_or(0, |c| c.image);
        for (index, image) in note_images::image_occurrences(&body)
            .into_iter()
            .enumerate()
            .skip(skip)
        {
            let Some(relative) = screenshot_path(&path, &image.url) else {
                continue;
            };
            if attempts >= BATCH_IMAGES {
                page.next = Some(SearchCursor { path, image: index });
                return Ok(page);
            }
            attempts += 1;
            let text = match recognize(&path, &relative) {
                Ok(text) => text,
                Err(error) if error.code == ErrorCode::OcrEngineUnavailable => return Err(error),
                Err(_) => {
                    page.skipped += 1;
                    continue;
                }
            };
            page.checked += 1;
            if let Some(line) = text
                .lines()
                .find(|line| line.to_lowercase().contains(&query))
            {
                let span = &body[image.range.clone()];
                let from = body[..image.range.start].encode_utf16().count();
                page.hits.push(ScreenshotHit {
                    relative_path: path.clone(),
                    image: relative,
                    snippet: line.trim().chars().take(240).collect(),
                    content_match: SearchContentMatch {
                        from,
                        to: from + span.encode_utf16().count(),
                        text: span.to_owned(),
                    },
                });
            }
        }
    }
    Ok(page)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[cfg(windows)]
    #[test]
    fn persisted_results_follow_actual_image_changes_and_deleted_images_do_not_hit() {
        let trial = tempfile::tempdir().unwrap();
        let data = trial.path().join("appdata");
        let notes = trial.path().join("notes");
        fs::create_dir(&data).unwrap();
        fs::create_dir(&notes).unwrap();
        let root = WorkspaceRoot::new(&notes).unwrap();
        fs::write(notes.join("report.md"), "![合成截图](screen.png)").unwrap();
        fs::write(
            notes.join("screen.png"),
            include_bytes!("../../../tests/e2e/bundled-ocr/input/fixture/report.png"),
        )
        .unwrap();
        let resources = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
        let first = search(
            &resources,
            &data,
            &root,
            "synthetic-workspace",
            "QN7429",
            None,
        )
        .unwrap();
        assert_eq!(first.hits.len(), 1);
        let again = search(
            &resources,
            &data,
            &root,
            "synthetic-workspace",
            "QN7429",
            None,
        )
        .unwrap();
        assert_eq!(again.hits.len(), 1);
        fs::write(
            notes.join("screen.png"),
            include_bytes!("../../../tests/e2e/bundled-ocr/input/fixture/model.jpg"),
        )
        .unwrap();
        let changed = search(
            &resources,
            &data,
            &root,
            "synthetic-workspace",
            "设备",
            None,
        )
        .unwrap();
        assert_eq!(changed.hits.len(), 1);
        fs::remove_file(notes.join("screen.png")).unwrap();
        let missing = search(
            &resources,
            &data,
            &root,
            "synthetic-workspace",
            "设备",
            None,
        )
        .unwrap();
        assert!(missing.hits.is_empty());
        assert_eq!(missing.skipped, 1);
        assert!(!notes.join("ocr").exists());
    }
    #[test]
    fn original_image_ranges_utf16_and_safe_paths() {
        let dir = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(dir.path()).unwrap();
        fs::create_dir(dir.path().join("日报")).unwrap();
        fs::write(dir.path().join("日报/n.md"), "🎯\r\n![结果][ref]\r\n\r\n[ref]: ../assets/%E6%88%AA%E5%9B%BE.png\r\n\r\n`![code](no.png)`\n\n<img src=\"../assets/实测.jpg\">\n\n![x](../../no.png)\n![x](https://example.test/no.png)\n").unwrap();
        let page = search_with(&root, "E042", None, "eng", |_, path| {
            assert!(path.starts_with("assets/"));
            Ok("ERROR e042".to_owned())
        })
        .unwrap();
        assert_eq!(page.checked, 2);
        assert_eq!(page.hits.len(), 2);
        assert_eq!(page.hits[0].content_match.from, 3);
        assert_eq!(page.hits[0].content_match.text, "![结果][ref]");
        assert!(page.hits[1].content_match.text.starts_with("<img"));
    }

    #[test]
    fn an_unusable_engine_reaches_the_search_dialog() {
        let dir = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(dir.path()).unwrap();
        fs::write(dir.path().join("note.md"), "![image](screenshot.png)").unwrap();
        let result = search_with(&root, "test", None, "eng", |_, _| {
            Err(AppError::new(
                ErrorCode::OcrEngineUnavailable,
                "请修复 OCR 安装",
            ))
        });
        assert!(matches!(result, Err(error) if error.code == ErrorCode::OcrEngineUnavailable));
    }

    #[test]
    fn pagination_keeps_all_occurrences_and_reports_failed_images() {
        let dir = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(dir.path()).unwrap();
        fs::write(dir.path().join("note.md"), "![x](a.png)\n".repeat(9)).unwrap();
        let mut calls = 0;
        let mut read = |_: &str, _: &str| {
            calls += 1;
            if calls == 4 {
                Err(AppError::invalid_argument("bad image"))
            } else {
                Ok("found".to_owned())
            }
        };
        let first = search_with(&root, "found", None, "eng", &mut read).unwrap();
        let second = search_with(&root, "found", first.next, "eng", &mut read).unwrap();
        assert!(second.next.is_none());
        assert_eq!(first.skipped + second.skipped, 1);
        assert_eq!(first.hits.len() + second.hits.len(), 8);
    }
}
