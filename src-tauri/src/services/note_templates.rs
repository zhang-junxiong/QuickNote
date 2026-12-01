use std::fs::{self, File};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::domain::dto::MAX_NOTE_BYTES;
use crate::domain::error::{AppError, ErrorCode};
use crate::security::assets::guard_attachment_entry;
use crate::services::notes::is_markdown;
use crate::services::wiki_model::{check_relative, verify_bounded_regular_file, wiki_link};

const MAX_PATH_COMPONENTS: usize = 8;
const MAX_SCAN_ENTRIES: usize = 4096;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum LibraryKind {
    Templates,
    Snippets,
}

impl LibraryKind {
    fn directory(self) -> &'static str {
        match self {
            Self::Templates => "templates",
            Self::Snippets => "snippets",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Templates => "模板",
            Self::Snippets => "片段",
        }
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct NoteTemplate {
    pub path: String,
    pub title: String,
}

struct Library {
    path: PathBuf,
    _guards: [File; 2],
}

pub(crate) fn list(kind: LibraryKind, data_dir: &Path) -> Result<Vec<NoteTemplate>, AppError> {
    let Some(library) = library(kind, data_dir, false)? else {
        return Ok(Vec::new());
    };
    let mut templates = Vec::new();
    let mut scanned = 0;
    collect(kind, &library.path, "", 1, &mut scanned, &mut templates)?;
    templates.sort_unstable_by(|left, right| left.path.cmp(&right.path));
    Ok(templates)
}

pub(crate) fn read(kind: LibraryKind, data_dir: &Path, relative: &str) -> Result<String, AppError> {
    let noun = kind.label();
    let file_name = relative.rsplit('/').next().unwrap_or_default();
    if check_relative(relative).is_err() || relative.split('/').count() > MAX_PATH_COMPONENTS {
        return Err(invalid_library_path(kind));
    }
    if template_title(file_name).is_none() {
        return Err(AppError::new(
            ErrorCode::UnsupportedFileType,
            format!("自定义{noun}须为 .md 或 .markdown 文件"),
        ));
    }
    let library = library(kind, data_dir, false)?
        .ok_or_else(|| AppError::new(ErrorCode::NoteNotFound, format!("{noun}文件夹尚未创建")))?;
    let mut directory = library.path;
    let mut directory_guards = Vec::new();
    if let Some((parents, _)) = relative.rsplit_once('/') {
        for part in parents.split('/') {
            let (next, guard) = guarded_child(kind, &directory, part, true)?;
            directory_guards.push(guard);
            directory = next;
        }
    }
    let (path, file) = guarded_child(kind, &directory, file_name, false)?;
    verify_bounded_regular_file(
        &file,
        &path,
        MAX_NOTE_BYTES as usize,
        &format!("自定义{noun}"),
    )?;
    let mut bytes = Vec::new();
    file.take(MAX_NOTE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_NOTE_BYTES {
        return Err(AppError::new(
            ErrorCode::InvalidPath,
            format!("自定义{noun}超过 8 MiB"),
        ));
    }
    let bytes = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
    let text = std::str::from_utf8(bytes).map_err(|_| {
        AppError::new(
            ErrorCode::IoError,
            format!("自定义{noun}不是 UTF-8 编码，无法读取"),
        )
    })?;
    Ok(text.to_owned())
}

pub(crate) fn open_folder(
    kind: LibraryKind,
    data_dir: &Path,
    open: impl FnOnce(&Path) -> io::Result<()>,
) -> Result<(), AppError> {
    let noun = kind.label();
    let library = library(kind, data_dir, true)?
        .ok_or_else(|| AppError::new(ErrorCode::IoError, format!("{noun}文件夹不存在")))?;
    open(&library.path).map_err(|error| {
        AppError::new(ErrorCode::IoError, format!("无法打开{noun}文件夹"))
            .with_details(error.to_string())
    })
}

fn library(kind: LibraryKind, data_dir: &Path, create: bool) -> Result<Option<Library>, AppError> {
    let data_guard = guard_entry(kind, data_dir, true)?;
    let data_dir = data_dir.canonicalize()?;
    let path = data_dir.join(kind.directory());
    match fs::symlink_metadata(&path) {
        Ok(_) => {}
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if !create {
                return Ok(None);
            }
            match fs::create_dir(&path) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.into()),
            }
        }
        Err(error) => return Err(error.into()),
    }
    let (path, library_guard) = guarded_child(kind, &data_dir, kind.directory(), true)?;
    Ok(Some(Library {
        path,
        _guards: [data_guard, library_guard],
    }))
}

fn collect(
    kind: LibraryKind,
    directory: &Path,
    prefix: &str,
    depth: usize,
    scanned: &mut usize,
    templates: &mut Vec<NoteTemplate>,
) -> Result<(), AppError> {
    for entry in fs::read_dir(directory)? {
        *scanned += 1;
        if *scanned > MAX_SCAN_ENTRIES {
            return Err(AppError::invalid_argument(format!(
                "{}文件夹中的文件和目录总数超过 {MAX_SCAN_ENTRIES} 项",
                kind.label()
            )));
        }
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| check_relative(name).is_ok()) else {
            continue;
        };
        let metadata = entry.metadata()?;
        if wiki_link(&metadata) {
            continue;
        }
        let relative = format!("{prefix}{name}");
        if metadata.is_dir() && depth < MAX_PATH_COMPONENTS {
            match guarded_child(kind, directory, name, true) {
                Ok((child, _guard)) => collect(
                    kind,
                    &child,
                    &format!("{relative}/"),
                    depth + 1,
                    scanned,
                    templates,
                )?,
                Err(error) if error.code == ErrorCode::InvalidPath => {}
                Err(error) => return Err(error),
            }
        } else if metadata.is_file() && metadata.len() <= MAX_NOTE_BYTES {
            if let Some(title) = template_title(name) {
                templates.push(NoteTemplate {
                    path: relative,
                    title: title.to_owned(),
                });
            }
        }
    }
    Ok(())
}

fn template_title(name: &str) -> Option<&str> {
    is_markdown(name).then_some(())?;
    let title = Path::new(name).file_stem()?.to_str()?;
    Path::new(name).extension()?;
    (!title.trim().is_empty()).then_some(title)
}

fn guarded_child(
    kind: LibraryKind,
    parent: &Path,
    name: &str,
    is_dir: bool,
) -> Result<(PathBuf, File), AppError> {
    let path = parent.join(name);
    let guard = guard_entry(kind, &path, is_dir)?;
    let canonical = path.canonicalize()?;
    if canonical.parent() != Some(parent)
        || !canonical
            .file_name()
            .and_then(|actual| actual.to_str())
            .is_some_and(|actual| {
                actual == name || (cfg!(windows) && actual.to_lowercase() == name.to_lowercase())
            })
    {
        return Err(invalid_library_path(kind));
    }
    Ok((canonical, guard))
}

fn guard_entry(kind: LibraryKind, path: &Path, is_dir: bool) -> Result<File, AppError> {
    guard_attachment_entry(path, is_dir, is_dir).map_err(|error| match error.code {
        ErrorCode::InvalidPath => invalid_library_path(kind),
        ErrorCode::AssetNotFound => match error.details {
            Some(details) => unavailable_library(kind).with_details(details),
            None => unavailable_library(kind),
        },
        _ => error,
    })
}

fn invalid_library_path(kind: LibraryKind) -> AppError {
    AppError::new(
        ErrorCode::InvalidPath,
        format!("请使用{}文件夹内的普通相对文件和目录", kind.label()),
    )
}

fn unavailable_library(kind: LibraryKind) -> AppError {
    AppError::new(
        ErrorCode::NoteNotFound,
        format!("{}文件或文件夹不存在或无法访问", kind.label()),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use LibraryKind::{Snippets, Templates};

    #[test]
    fn lists_missing_library_without_creating_it_and_opens_only_the_fixed_directory() {
        let data = tempfile::tempdir().unwrap();
        let folder = data.path().canonicalize().unwrap().join("templates");
        assert!(list(Templates, data.path()).unwrap().is_empty());
        assert!(!folder.exists());
        assert_eq!(
            read(Templates, data.path(), "missing.md").unwrap_err().code,
            ErrorCode::NoteNotFound
        );
        open_folder(Templates, data.path(), |path| {
            assert_eq!(path, folder);
            assert!(path.is_dir());
            Ok(())
        })
        .unwrap();
        assert_eq!(fs::read_dir(data.path()).unwrap().count(), 1);
        assert_eq!(
            open_folder(Templates, data.path(), |_| Err(io::Error::other(
                "shell error"
            )))
            .unwrap_err()
            .code,
            ErrorCode::IoError
        );
    }

    #[test]
    fn lists_nested_markdown_in_order_and_reads_utf8_bom_exactly() {
        let data = tempfile::tempdir().unwrap();
        let root = data.path().join("templates");
        fs::create_dir_all(root.join("团队")).unwrap();
        fs::write(
            root.join("团队/周报.markdown"),
            "\u{feff}# 周报\r\n\r\n内容\r\n",
        )
        .unwrap();
        fs::write(root.join("A.MD"), "# 正文").unwrap();
        fs::write(root.join("ignore.txt"), "text").unwrap();
        fs::write(root.join(".md"), "no stem").unwrap();
        fs::create_dir(root.join("目录.md")).unwrap();
        let big = root.join("big.md");
        File::create(big)
            .unwrap()
            .set_len(MAX_NOTE_BYTES + 1)
            .unwrap();
        assert_eq!(
            list(Templates, data.path()).unwrap(),
            vec![
                NoteTemplate {
                    path: "A.MD".into(),
                    title: "A".into()
                },
                NoteTemplate {
                    path: "团队/周报.markdown".into(),
                    title: "周报".into()
                },
            ]
        );
        assert_eq!(
            read(Templates, data.path(), "团队/周报.markdown").unwrap(),
            "# 周报\r\n\r\n内容\r\n"
        );
        assert_eq!(
            read(Templates, data.path(), "big.md").unwrap_err().code,
            ErrorCode::InvalidPath
        );
        assert_eq!(
            read(Templates, data.path(), "ignore.txt").unwrap_err().code,
            ErrorCode::UnsupportedFileType
        );
        assert_eq!(
            read(Templates, data.path(), "目录.md").unwrap_err().code,
            ErrorCode::InvalidPath
        );
        fs::write(root.join("broken.md"), [0xff]).unwrap();
        let error = read(Templates, data.path(), "broken.md").unwrap_err();
        assert_eq!(error.code, ErrorCode::IoError);
        assert!(error.message.contains("UTF-8"));
    }

    #[test]
    fn rejects_escape_and_alias_spellings_and_limits_traversal() {
        let data = tempfile::tempdir().unwrap();
        let root = data.path().join("templates");
        let supported = format!("{}last.md", "a/".repeat(MAX_PATH_COMPONENTS - 1));
        let too_deep = format!("{}hidden.md", "a/".repeat(MAX_PATH_COMPONENTS));
        let deep_path = root.join(&too_deep);
        fs::create_dir_all(deep_path.parent().unwrap()).unwrap();
        fs::write(&deep_path, "too deep").unwrap();
        fs::write(root.join(&supported), "last supported depth").unwrap();
        fs::write(data.path().join("outside.md"), "not a template").unwrap();
        for path in [
            "../outside.md",
            "/outside.md",
            "C:/outside.md",
            "a\\outside.md",
            "a//outside.md",
            "a/./outside.md",
            "a /outside.md",
            "a./outside.md",
            "a:stream.md",
            &too_deep,
        ] {
            assert_eq!(
                read(Templates, data.path(), path).unwrap_err().code,
                ErrorCode::InvalidPath,
                "{path}"
            );
        }
        assert_eq!(
            list(Templates, data.path()).unwrap(),
            vec![NoteTemplate {
                path: supported,
                title: "last".into()
            }]
        );
        let mut scanned = MAX_SCAN_ENTRIES;
        let error = collect(Templates, &root, "", 1, &mut scanned, &mut Vec::new()).unwrap_err();
        assert_eq!(error.code, ErrorCode::InvalidArgument);
    }

    #[cfg(any(windows, unix))]
    #[test]
    fn rejects_library_and_nested_reparse_aliases() {
        let data = tempfile::tempdir().unwrap();
        let root = data.path().join("templates");
        let outside = data.path().join("outside");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("a.md"), "outside").unwrap();
        directory_alias(&root, &outside);
        assert_eq!(
            list(Templates, data.path()).unwrap_err().code,
            ErrorCode::InvalidPath
        );
        assert_eq!(
            read(Templates, data.path(), "a.md").unwrap_err().code,
            ErrorCode::InvalidPath
        );
        assert_eq!(
            open_folder(Templates, data.path(), |_| panic!("unsafe shell handoff"))
                .unwrap_err()
                .code,
            ErrorCode::InvalidPath
        );

        let other_data = tempfile::tempdir().unwrap();
        let root = other_data.path().join("templates");
        fs::create_dir_all(root.join("real")).unwrap();
        fs::write(root.join("real/a.md"), "inside").unwrap();
        directory_alias(&root.join("alias"), &root.join("real"));
        assert_eq!(
            list(Templates, other_data.path()).unwrap(),
            vec![NoteTemplate {
                path: "real/a.md".into(),
                title: "a".into()
            }]
        );
        assert_eq!(
            read(Templates, other_data.path(), "alias/a.md")
                .unwrap_err()
                .code,
            ErrorCode::InvalidPath
        );
        directory_alias(&other_data.path().join("snippets"), &root);
        assert_eq!(
            list(Snippets, other_data.path()).unwrap_err().code,
            ErrorCode::InvalidPath
        );
        assert_eq!(
            read(Snippets, other_data.path(), "real/a.md")
                .unwrap_err()
                .code,
            ErrorCode::InvalidPath
        );
    }

    #[test]
    fn snippets_and_templates_are_independent_libraries() {
        let data = tempfile::tempdir().unwrap();
        let base = data.path().canonicalize().unwrap();
        let templates = base.join("templates");
        let snippets = base.join("snippets");
        fs::create_dir(&templates).unwrap();
        fs::write(templates.join("same.md"), "模板").unwrap();
        fs::write(templates.join("template-only.md"), "独有").unwrap();
        assert!(list(Snippets, data.path()).unwrap().is_empty());
        assert!(!snippets.exists());
        open_folder(Snippets, data.path(), |folder| {
            assert_eq!(folder, snippets);
            Ok(())
        })
        .unwrap();
        fs::write(snippets.join("same.md"), "\u{feff}片段\r\n").unwrap();
        assert_eq!(read(Templates, data.path(), "same.md").unwrap(), "模板");
        assert_eq!(read(Snippets, data.path(), "same.md").unwrap(), "片段\r\n");
        assert_eq!(
            list(Snippets, data.path()).unwrap(),
            [NoteTemplate {
                path: "same.md".into(),
                title: "same".into()
            }]
        );
        assert_eq!(
            read(Snippets, data.path(), "template-only.md")
                .unwrap_err()
                .code,
            ErrorCode::NoteNotFound
        );
        assert_eq!(
            read(Snippets, data.path(), "../templates/same.md")
                .unwrap_err()
                .code,
            ErrorCode::InvalidPath
        );
    }

    #[cfg(unix)]
    fn directory_alias(alias: &Path, target: &Path) {
        std::os::unix::fs::symlink(target, alias).unwrap();
    }

    #[cfg(windows)]
    fn directory_alias(alias: &Path, target: &Path) {
        use crate::filesystem::paths::display_path;
        use std::os::windows::process::CommandExt;

        let output = std::process::Command::new("cmd.exe")
            .args(["/D", "/V:OFF", "/C"])
            .raw_arg(r#"mklink /J "%QN_TEMPLATE_ALIAS%" "%QN_TEMPLATE_REAL%""#)
            .env("QN_TEMPLATE_ALIAS", display_path(alias))
            .env("QN_TEMPLATE_REAL", display_path(target))
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
}
