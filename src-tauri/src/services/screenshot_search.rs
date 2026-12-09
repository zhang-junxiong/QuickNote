use std::collections::VecDeque;
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::domain::dto::SearchContentMatch;
use crate::domain::error::AppError;
use crate::filesystem::paths::WorkspaceRoot;
use crate::security::assets::{prepare_workspace_attachment, read_raster, MAX_IMAGE_BYTES};
use crate::services::{note_images, notes, wiki_model, workspace};

const BATCH_NOTES: usize = 20;
const BATCH_IMAGES: usize = 5;
const MAX_TEXT: usize = 128 * 1024;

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
}

struct Engine {
    exe: PathBuf,
    languages: String,
}

impl Engine {
    fn find() -> Result<Self, AppError> {
        for directory in ["ProgramW6432", "ProgramFiles", "ProgramFiles(x86)"]
            .iter()
            .filter_map(std::env::var_os)
        {
            let home = PathBuf::from(directory).join("Tesseract-OCR");
            let exe = home.join("tesseract.exe");
            if !exe.is_absolute() || !exe.is_file() {
                continue;
            }
            let languages = ["chi_sim", "chi_tra", "eng"]
                .into_iter()
                .filter(|lang| {
                    home.join("tessdata")
                        .join(format!("{lang}.traineddata"))
                        .is_file()
                })
                .collect::<Vec<_>>()
                .join("+");
            if !languages.is_empty() {
                return Ok(Self { exe, languages });
            }
        }
        Err(AppError::invalid_argument(
            "请先在 Windows 的 Program Files 中安装 Tesseract OCR 和中文或英文语言包，然后重试。",
        ))
    }

    fn read(&self, bytes: &[u8]) -> Result<String, AppError> {
        let reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
        let (w, h) = reader
            .into_dimensions()
            .map_err(|_| AppError::invalid_argument("无法读取截图尺寸"))?;
        if u64::from(w) * u64::from(h) > 25_000_000 {
            return Err(AppError::invalid_argument("截图超过 2500 万像素"));
        }
        let dir = tempfile::tempdir()?;
        let input = dir.path().join("image");
        let output = dir.path().join("result");
        fs::write(&input, bytes)?;
        let mut command = Command::new(&self.exe);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            .arg(input)
            .arg(&output)
            .arg("--tessdata-dir")
            .arg(self.exe.with_file_name("tessdata"))
            .args(["-l", &self.languages, "--psm", "11"])
            .env("OMP_THREAD_LIMIT", "2")
            .current_dir(dir.path())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break,
                Ok(Some(_)) => return Err(AppError::invalid_argument("本地 OCR 引擎未能读取截图")),
                Ok(None) if start.elapsed() < Duration::from_secs(15) => {
                    std::thread::sleep(Duration::from_millis(35))
                }
                result => {
                    let _ = child.kill();
                    let _ = child.wait();
                    result?;
                    return Err(AppError::invalid_argument("截图识别超时"));
                }
            }
        }
        let path = output.with_extension("txt");
        if fs::metadata(&path)?.len() > MAX_TEXT as u64 {
            return Err(AppError::invalid_argument("截图识别文字过多"));
        }
        Ok(fs::read_to_string(path)?)
    }
}

struct CachedText {
    workspace: String,
    sha: [u8; 32],
    languages: String,
    text: String,
}
static CACHE: LazyLock<Mutex<VecDeque<CachedText>>> = LazyLock::new(|| Mutex::new(VecDeque::new()));

fn recognize(
    root: &WorkspaceRoot,
    id: &str,
    note: &str,
    relative: &str,
    engine: &Engine,
) -> Result<String, AppError> {
    let asset = prepare_workspace_attachment(root, note, relative)?;
    let image = read_raster(asset.bounded_file(MAX_IMAGE_BYTES, "截图")?)?;
    if !matches!(image.mime, "image/png" | "image/jpeg") {
        return Err(AppError::invalid_argument("仅支持 PNG 和 JPEG 截图"));
    }
    let sha: [u8; 32] = Sha256::digest(&image.bytes).into();
    if let Some(hit) = CACHE
        .lock()
        .map_err(|_| AppError::internal("无法读取 OCR 缓存"))?
        .iter()
        .find(|hit| hit.workspace == id && hit.sha == sha && hit.languages == engine.languages)
    {
        return Ok(hit.text.clone());
    }
    let text = engine.read(&image.bytes)?;
    let mut cache = CACHE
        .lock()
        .map_err(|_| AppError::internal("无法更新 OCR 缓存"))?;
    if cache.len() >= 128 {
        cache.pop_front();
    }
    cache.push_back(CachedText {
        workspace: id.to_owned(),
        sha,
        languages: engine.languages.clone(),
        text: text.clone(),
    });
    Ok(text)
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
    root: &WorkspaceRoot,
    id: &str,
    query: &str,
    cursor: Option<SearchCursor>,
) -> Result<SearchPage, AppError> {
    let engine = Engine::find()?;
    search_with(root, query, cursor, &engine.languages, |note, image| {
        recognize(root, id, note, image, &engine)
    })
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
            let Ok(text) = recognize(&path, &relative) else {
                page.skipped += 1;
                continue;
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
