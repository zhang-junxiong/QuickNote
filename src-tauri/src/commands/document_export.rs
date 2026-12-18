use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::{AppHandle, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

use crate::commands::notes::ensure_expected_root;
use crate::domain::dto::MAX_NOTE_BYTES;
use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::atomic::write_atomic;
use crate::filesystem::paths::{display_path, validate_relative, WorkspaceRoot};
use crate::security::assets::{
    read_external_raster, read_raster, resolve_asset, RasterImage, MAX_IMAGE_BYTES,
};
use crate::services::background::run_blocking;
use crate::services::wiki_model::{open_bounded_regular_file, wiki_link};
use crate::state::{AppState, ExternalDoc};

pub(crate) const MAX_EXPORT_HTML_BYTES: usize = 48 * 1024 * 1024;

#[tauri::command]
pub async fn document_export_image(
    state: State<'_, AppState>,
    workspace_id: String,
    expected_workspace_root: String,
    note_path: String,
    source: String,
) -> Result<String, AppError> {
    if expected_workspace_root.trim().is_empty() {
        return Err(AppError::invalid_argument("缺少导出笔记所属的工作区目录"));
    }
    let root = state.workspace_root_by_id(&workspace_id)?;
    ensure_expected_root(root.path(), Some(&expected_workspace_root))?;
    run_blocking("document_export_image", move || {
        read_image(&root, &note_path, &source)
    })
    .await
}

#[tauri::command]
pub async fn external_document_export_image(
    state: State<'_, AppState>,
    window: WebviewWindow,
    id: String,
    source: String,
) -> Result<String, AppError> {
    let document = state.external_doc_for_window(&id, window.label())?;
    run_blocking("external_document_export_image", move || {
        read_external_image(&document, &source)
    })
    .await
}

fn read_external_image(document: &ExternalDoc, source: &str) -> Result<String, AppError> {
    read_external_raster(document, source).map(image_data_url)
}

fn read_image(root: &WorkspaceRoot, note_path: &str, source: &str) -> Result<String, AppError> {
    let path = resolve_asset(root, note_path, source)?;
    let relative = path
        .strip_prefix(root.path())
        .map_err(|_| AppError::new(ErrorCode::PathOutsideWorkspace, "图片位于工作区之外"))?;
    if relative
        .components()
        .any(|part| part.as_os_str().to_string_lossy().starts_with('.'))
    {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            "导出图片不能来自工作区私有目录",
        ));
    }

    read_raster(&open_bounded_regular_file(
        &path,
        MAX_IMAGE_BYTES,
        "导出图片",
    )?)
    .map(image_data_url)
}

fn image_data_url(image: RasterImage) -> String {
    format!(
        "data:{};base64,{}",
        image.mime,
        STANDARD.encode(image.bytes)
    )
}

fn ordinary_filename(name: &str) -> bool {
    !name.is_empty()
        && !name.ends_with(['.', ' '])
        && !name
            .chars()
            .any(|ch| ch.is_control() || ":<>\"/\\|?*".contains(ch))
        && validate_relative(name).is_ok()
}

pub(crate) fn export_filename(title: &str, extension: &str) -> String {
    let stem: String = title
        .chars()
        .map(|ch| {
            if ch.is_control() || ":<>\"/\\|?*".contains(ch) {
                '_'
            } else {
                ch
            }
        })
        .take(110)
        .collect();
    let stem = stem.trim_matches(|ch: char| ch == '.' || ch.is_whitespace());
    let name = format!("{stem}.{extension}");
    if !stem.is_empty() && ordinary_filename(&name) {
        name
    } else {
        format!("笔记.{extension}")
    }
}

pub(crate) fn validate_export_destination(
    path: &Path,
    extension: &str,
) -> Result<PathBuf, AppError> {
    if !path.is_absolute() {
        return Err(AppError::invalid_argument("请选择本地导出文件位置"));
    }
    let path = if path.extension().is_none() {
        path.with_extension(extension)
    } else {
        path.to_path_buf()
    };
    let name = path
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| ordinary_filename(name))
        .ok_or_else(|| AppError::invalid_argument("导出文件名无效"))?;
    let actual = path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("");
    if !actual.eq_ignore_ascii_case(extension) {
        return Err(AppError::invalid_argument(format!(
            "请使用 .{extension} 扩展名"
        )));
    }
    let parent = path
        .parent()
        .ok_or_else(|| AppError::invalid_argument("导出位置缺少父目录"))?
        .canonicalize()?;
    let target = parent.join(name);
    match fs::symlink_metadata(&target) {
        Ok(metadata) if !metadata.is_file() || wiki_link(&metadata) => {
            Err(AppError::invalid_argument("请选择普通文件作为导出目标"))
        }
        Ok(_) => Ok(target),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(target),
        Err(error) => Err(error.into()),
    }
}

// A rescue copy never replaces an existing file, even if it appears after the dialog.
fn persist_markdown_copy(path: &Path, markdown: &str) -> Result<String, AppError> {
    let output = validate_export_destination(path, "md")?;
    let directory = output
        .parent()
        .ok_or_else(|| AppError::invalid_argument("另存位置缺少父目录"))?;
    let mut temp = tempfile::Builder::new()
        .prefix(".quicknote-tmp-")
        .tempfile_in(directory)?;
    temp.write_all(markdown.as_bytes())?;
    temp.as_file().sync_all()?;
    temp.persist_noclobber(&output).map_err(|failure| {
        if failure.error.kind() == io::ErrorKind::AlreadyExists {
            AppError::new(
                ErrorCode::NoteAlreadyExists,
                "目标文件已存在，请换一个文件名",
            )
        } else {
            AppError::from(failure.error)
        }
    })?;
    Ok(display_path(&output))
}

#[tauri::command]
pub async fn document_save_markdown_copy(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, AppState>,
    title: String,
    markdown: String,
) -> Result<Option<String>, AppError> {
    if (window.label() != "main" && !window.label().starts_with("external-"))
        || state.quit.is_active()
    {
        return Err(AppError::invalid_argument("请在打开笔记的窗口中另存为"));
    }
    if markdown.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::invalid_argument("笔记内容超过 8MB，无法另存"));
    }
    run_blocking("document_save_markdown_copy", move || {
        let Some(path) = app
            .dialog()
            .file()
            .set_title("另存为 Markdown 副本（仅正文，不复制附件）")
            .set_file_name(export_filename(&format!("{title} - 副本"), "md"))
            .add_filter("Markdown", &["md"])
            .set_parent(&window)
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = path
            .into_path()
            .map_err(|_| AppError::invalid_argument("请选择本地 Markdown 文件位置"))?;
        persist_markdown_copy(&path, &markdown).map(Some)
    })
    .await
}

#[tauri::command]
pub async fn document_export_html(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    html: String,
) -> Result<Option<String>, AppError> {
    if html.is_empty() || html.len() > MAX_EXPORT_HTML_BYTES {
        return Err(AppError::invalid_argument("导出文档为空或超过 48 MiB"));
    }
    save_document(app, window, title, html.into_bytes(), "html").await
}

#[tauri::command]
pub async fn document_export_docx(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    base64: String,
) -> Result<Option<String>, AppError> {
    if base64.len() > MAX_EXPORT_HTML_BYTES.div_ceil(3) * 4 {
        return Err(AppError::invalid_argument("Word 文档超过 48 MiB"));
    }
    let bytes = STANDARD
        .decode(base64)
        .map_err(|_| AppError::invalid_argument("Word 文档编码无效"))?;
    if !bytes.starts_with(b"PK\x03\x04") {
        return Err(AppError::invalid_argument("Word 文档无效"));
    }
    save_document(app, window, title, bytes, "docx").await
}

async fn save_document(
    app: AppHandle,
    window: WebviewWindow,
    title: String,
    bytes: Vec<u8>,
    extension: &'static str,
) -> Result<Option<String>, AppError> {
    let (label, test_path) = if extension == "html" {
        ("HTML 文档", "QUICKNOTE_TEST_EXPORT_HTML")
    } else {
        ("Word 文档", "QUICKNOTE_TEST_EXPORT_DOCX")
    };
    run_blocking("document_export_save", move || {
        let target = if cfg!(debug_assertions) {
            std::env::var_os(test_path).map(PathBuf::from)
        } else {
            None
        };
        let path = match target {
            Some(path) => path,
            None => {
                let Some(path) = app
                    .dialog()
                    .file()
                    .set_title(format!("导出{label}"))
                    .set_file_name(export_filename(&title, extension))
                    .add_filter(label, &[extension])
                    .set_parent(&window)
                    .blocking_save_file()
                else {
                    return Ok(None);
                };
                path.into_path().map_err(|error| {
                    AppError::invalid_argument("请选择本地导出文件位置")
                        .with_details(error.to_string())
                })?
            }
        };
        let output = validate_export_destination(&path, extension)?;
        write_atomic(&output, &bytes)?;
        Ok(Some(display_path(&output)))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::filesystem::paths::directory_identity;
    use std::fs::File;

    fn external_fixture(parent: &Path) -> ExternalDoc {
        let path = parent.join("外部笔记.markdown");
        fs::write(&path, "# 外部笔记").unwrap();
        ExternalDoc {
            path: path.canonicalize().unwrap(),
            window_label: "external-fixture".to_string(),
            parent_identity: Some(directory_identity(parent).unwrap()),
            linked: false,
            pending_anchor: None,
        }
    }

    #[test]
    fn markdown_rescue_copy_keeps_source_and_refuses_existing_destination() {
        let folder = tempfile::tempdir().unwrap();
        let original = folder.path().join("原笔记.md");
        let target = folder.path().join("救援副本");
        fs::write(&original, "原文").unwrap();
        let draft = "# 未保存正文\r\n\r\n- 第二行\r\n";
        persist_markdown_copy(&target, draft).unwrap();
        let copy = target.with_extension("md");
        assert_eq!(fs::read(&copy).unwrap(), draft.as_bytes());
        assert!(persist_markdown_copy(&original, "不能覆盖原件").is_err());
        assert!(persist_markdown_copy(&copy, "不能覆盖副本").is_err());
        assert!(persist_markdown_copy(&target.with_extension("txt"), draft).is_err());
        assert_eq!(fs::read_to_string(&original).unwrap(), "原文");
        assert_eq!(fs::read(&copy).unwrap(), draft.as_bytes());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 2);
    }

    #[test]
    fn validates_user_export_destination_and_extension() {
        let folder = tempfile::tempdir().unwrap();
        assert_eq!(
            export_filename(" 设计/文档：一 ", "html"),
            "设计_文档：一.html"
        );
        assert_eq!(export_filename("CON", "pdf"), "笔记.pdf");
        let output = validate_export_destination(&folder.path().join("报告"), "html").unwrap();
        assert!(output.ends_with("报告.html"));
        assert!(validate_export_destination(&folder.path().join("note.md"), "html").is_err());
        assert!(validate_export_destination(Path::new("relative.html"), "html").is_err());
        fs::create_dir(folder.path().join("bad.html")).unwrap();
        assert!(validate_export_destination(&folder.path().join("bad.html"), "html").is_err());
        write_atomic(&output, b"<!doctype html><p>first").unwrap();
        write_atomic(&output, b"<!doctype html><p>second").unwrap();
        assert_eq!(
            fs::read_to_string(output).unwrap(),
            "<!doctype html><p>second"
        );
    }

    #[test]
    fn reads_only_bounded_raster_attachments_in_note_workspace() {
        let folder = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(folder.path()).unwrap();
        fs::create_dir(folder.path().join("Inbox")).unwrap();
        fs::create_dir(folder.path().join("assets")).unwrap();
        fs::create_dir(folder.path().join(".quicknote")).unwrap();
        fs::write(folder.path().join("Inbox/note.md"), "# note").unwrap();
        image::RgbImage::new(1, 1)
            .save(folder.path().join("assets/示意 #.png"))
            .unwrap();
        fs::copy(
            folder.path().join("assets/示意 #.png"),
            folder.path().join(".quicknote/private.png"),
        )
        .unwrap();
        fs::write(
            folder.path().join("assets/inert.png"),
            "<script>text</script>",
        )
        .unwrap();
        let data = read_image(&root, "Inbox/note.md", "../assets/示意%20%23.png").unwrap();
        assert!(data.starts_with("data:image/png;base64,iVBORw0KGgo"));
        assert!(read_image(&root, "Inbox/note.md", "../.quicknote/private.png").is_err());
        assert!(read_image(&root, "Inbox/note.md", "../assets/inert.png").is_err());
        assert!(read_image(&root, "Inbox/note.md", "../../outside.png").is_err());
        assert!(read_image(&root, "Inbox/note.md", "https://example.test/demo.png").is_err());
    }

    #[test]
    fn external_images_require_the_registered_calling_window() {
        let folder = tempfile::tempdir().unwrap();
        let document = external_fixture(folder.path());
        assert_eq!(
            ExternalDoc::for_window(Some(document.clone()), "external-fixture")
                .unwrap()
                .path,
            document.path
        );
        assert!(ExternalDoc::for_window(Some(document.clone()), "main").is_err());
        assert!(ExternalDoc::for_window(Some(document.clone()), "external-other").is_err());
        assert!(ExternalDoc::for_window(Some(document.clone()), "external-fixture-sub").is_err());
        let other = ExternalDoc {
            window_label: "external-other".into(),
            ..document
        };
        assert!(ExternalDoc::for_window(Some(other), "external-fixture").is_err());
        assert!(ExternalDoc::for_window(None, "external-fixture").is_err());
    }

    #[test]
    fn external_export_reads_encoded_rasters_and_blocks_unsafe_sources() {
        let folder = tempfile::tempdir().unwrap();
        let parent = folder.path().join("external");
        fs::create_dir_all(parent.join("assets")).unwrap();
        fs::create_dir(parent.join(".private")).unwrap();
        fs::create_dir(parent.join("cache")).unwrap();
        let image = parent.join("assets/示意 #.png");
        image::RgbImage::new(1, 1).save(&image).unwrap();
        fs::copy(&image, folder.path().join("outside.png")).unwrap();
        fs::copy(&image, parent.join(".private/scoped.png")).unwrap();
        fs::copy(&image, parent.join("cache/scoped.png")).unwrap();
        fs::copy(&image, parent.join("assets/fake.svg")).unwrap();
        fs::copy(&image, parent.join("assets/misnamed.jpg")).unwrap();
        fs::write(parent.join("assets/inert.png"), "<script>text</script>").unwrap();
        File::create(parent.join("assets/large.png"))
            .unwrap()
            .set_len(MAX_IMAGE_BYTES as u64 + 1)
            .unwrap();
        let document = external_fixture(&parent);

        let data = read_external_image(&document, "./assets/%E7%A4%BA%E6%84%8F%20%23.png").unwrap();
        assert!(data.starts_with("data:image/png;base64,iVBORw0KGgo"));
        let preview = read_external_raster(&document, "./assets/misnamed.jpg").unwrap();
        assert_eq!(preview.mime, "image/png");
        assert_eq!(preview.bytes, fs::read(&image).unwrap());
        assert_eq!(image_data_url(preview), data);
        for source in [
            "../outside.png",
            "%2e%2e%2Foutside.png",
            "assets/%2e/示意%20%23.png",
            "assets/../assets/示意%20%23.png",
            "assets/%FF.png",
            "assets/示意%20%23.png%20",
            "assets/示意%20%23.png.",
            "assets/示意%20%23.png%3Aads",
            "assets/CON.png",
            "/outside.png",
            "C:/outside.png",
            "//server/share/outside.png",
            "%5C%5Cserver%5Cshare%5Coutside.png",
            "https://example.test/outside.png",
            "%2eprivate/scoped.png",
            "cache/scoped.png",
            "assets/fake.svg",
            "assets/inert.png",
            "assets/large.png",
        ] {
            assert!(read_external_image(&document, source).is_err(), "{source}");
        }
    }

    #[test]
    fn external_export_rejects_same_path_replacement_of_registered_parent() {
        let folder = tempfile::tempdir().unwrap();
        let parent = folder.path().join("external");
        fs::create_dir(&parent).unwrap();
        image::RgbImage::new(1, 1)
            .save(parent.join("picture.png"))
            .unwrap();
        let original = external_fixture(&parent);
        assert!(read_external_image(&original, "picture.png").is_ok());

        fs::rename(&parent, folder.path().join("previous")).unwrap();
        fs::create_dir(&parent).unwrap();
        image::RgbImage::new(2, 2)
            .save(parent.join("picture.png"))
            .unwrap();
        let replacement = external_fixture(&parent);
        assert_eq!(original.path, replacement.path);
        assert_ne!(original.parent_identity, replacement.parent_identity);
        assert!(read_external_image(&original, "picture.png").is_err());
        assert!(read_external_image(&replacement, "picture.png").is_ok());
    }

    #[test]
    fn external_export_rejects_linked_directories_even_inside_the_same_parent() {
        let folder = tempfile::tempdir().unwrap();
        fs::create_dir(folder.path().join("assets")).unwrap();
        image::RgbImage::new(1, 1)
            .save(folder.path().join("assets/picture.png"))
            .unwrap();
        let alias = folder.path().join("alias");
        let target = folder.path().join("assets");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&target, &alias).unwrap();
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            assert!(std::process::Command::new("cmd.exe")
                .args(["/D", "/V:OFF", "/C"])
                .raw_arg(r#"mklink /J "%QN_EXPORT_TEST_LINK%" "%QN_EXPORT_TEST_TARGET%""#)
                .env("QN_EXPORT_TEST_LINK", display_path(&alias))
                .env("QN_EXPORT_TEST_TARGET", display_path(&target))
                .output()
                .unwrap()
                .status
                .success());
        }
        let document = external_fixture(folder.path());

        assert!(wiki_link(&fs::symlink_metadata(&alias).unwrap()));
        assert!(read_external_image(&document, "assets/picture.png").is_ok());
        assert!(read_external_image(&document, "alias/picture.png").is_err());
        #[cfg(windows)]
        fs::remove_dir(alias).unwrap();
    }
}
