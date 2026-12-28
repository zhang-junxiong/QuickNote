use pulldown_cmark::Options;
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, Metadata};
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::payload;
use crate::git::team_objects::{is_public_path, validate_scope, MAX_BLOB_BYTES};

use super::note_images::{self, AssetLink};
use super::notes::is_markdown;
use super::wiki_model::{open_bounded_regular_file, wiki_link};

const MAX_TREE_ENTRIES: usize = 20_000;
const MAX_TEAM_FILES: usize = 5_000;
const MAX_LOCAL_BYTES: usize = 128 * 1024 * 1024;
const MAX_PATH_UNITS: usize = 4096;

/// Only the vault at the binding root is managed without a Markdown link.
pub(super) fn primary_file(path: &str) -> bool {
    is_markdown(path) || path.eq_ignore_ascii_case(super::vault::VAULT_FILE)
}

pub(super) fn collect_local(
    root: &WorkspaceRoot,
    baseline: &BTreeMap<String, String>,
) -> Result<BTreeMap<String, Vec<u8>>, AppError> {
    require_root(root)?;
    let mut files = BTreeMap::new();
    let mut entry_count = 0;
    let mut total_bytes = 0;
    let mut directories = vec![(root.path().to_path_buf(), String::new())];
    while let Some((directory, prefix)) = directories.pop() {
        let mut names = BTreeSet::new();
        for entry in fs::read_dir(&directory)? {
            entry_count += 1;
            if entry_count > MAX_TREE_ENTRIES {
                return Err(limit_error());
            }
            let entry = entry?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| invalid_path())?;
            let relative = if prefix.is_empty() {
                name.clone()
            } else {
                format!("{prefix}/{name}")
            };
            if !is_public_path(&relative) {
                continue;
            }
            check_relative(&relative)?;
            if !names.insert(name.to_uppercase()) {
                return Err(alias_error());
            }
            let path = entry.path();
            let metadata = fs::symlink_metadata(&path)?;
            verify_entry(&path, &metadata, root)?;
            if metadata.is_dir() {
                directories.push((path, relative));
            } else if metadata.is_file() && primary_file(&relative) {
                read_file(&mut files, &mut total_bytes, relative, &path)?;
            }
        }
    }

    for relative in remote_candidates(&files, baseline)? {
        let (path, info) = inspect_path(root, &relative, false)?;
        match info {
            Some(info) if info.is_file() => {
                read_file(&mut files, &mut total_bytes, relative, &path)?;
            }
            Some(_) if baseline.contains_key(&relative) => return Err(invalid_path()),
            _ => {}
        }
    }
    Ok(files)
}

/// Existing managed attachments remain in the comparison even if a new edit has
/// removed their link. New attachments are discovered from the Markdown notes.
pub(super) fn remote_candidates(
    notes: &BTreeMap<String, Vec<u8>>,
    baseline: &BTreeMap<String, String>,
) -> Result<BTreeSet<String>, AppError> {
    let mut attachments = BTreeSet::new();
    for path in baseline.keys().filter(|path| !primary_file(path)) {
        if is_public_path(path) {
            check_relative(path)?;
            insert_attachment(&mut attachments, path.clone())?;
        }
    }
    for (note, content) in notes.iter().filter(|(path, _)| is_markdown(path)) {
        check_relative(note)?;
        let content = std::str::from_utf8(content)
            .map_err(|_| AppError::invalid_argument("团队同步要求 Markdown 笔记为 UTF-8"))?;
        visit_links(content, |target| {
            if let Some(path) = attachment_path(note, target) {
                insert_attachment(&mut attachments, path)?;
            }
            Ok(())
        })?;
    }
    Ok(attachments)
}

fn insert_attachment(paths: &mut BTreeSet<String>, path: String) -> Result<(), AppError> {
    paths.insert(path);
    if paths.len() > MAX_TEAM_FILES {
        return Err(limit_error());
    }
    Ok(())
}

/// Validate every component and optionally create missing parent directories
/// one at a time. The caller must hold the workspace write guard.
pub(super) fn checked_target(
    root: &WorkspaceRoot,
    relative: &str,
    make_dirs: bool,
) -> Result<PathBuf, AppError> {
    let (path, metadata) = inspect_path(root, relative, make_dirs)?;
    if let Some(metadata) = metadata {
        if !metadata.is_file() {
            return Err(invalid_path());
        }
        // Also reject hard links and confirm the open handle still names this path.
        open_bounded_regular_file(&path, MAX_BLOB_BYTES, "团队同步")?;
    }
    Ok(path)
}

fn inspect_path(
    root: &WorkspaceRoot,
    relative: &str,
    make_dirs: bool,
) -> Result<(PathBuf, Option<Metadata>), AppError> {
    check_relative(relative)?;
    require_root(root)?;
    let mut path = root.path().to_path_buf();
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        let candidate = path.join(part);
        let parent = parts.peek().is_some();
        let metadata = match fs::symlink_metadata(&candidate) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                reject_case_alias(&path, part)?;
                if !make_dirs || !parent {
                    path = candidate;
                    for remainder in parts {
                        path.push(remainder);
                    }
                    return Ok((path, None));
                }
                // A concurrently created component must pass the same checks as any existing one.
                if let Err(error) = fs::create_dir(&candidate) {
                    if error.kind() != ErrorKind::AlreadyExists {
                        return Err(error.into());
                    }
                }
                fs::symlink_metadata(&candidate)?
            }
            Err(error) => return Err(error.into()),
        };
        verify_entry(&candidate, &metadata, root)?;
        if !parent {
            return Ok((candidate, Some(metadata)));
        }
        if !metadata.is_dir() {
            return Err(invalid_path());
        }
        path = candidate;
    }
    Err(invalid_path())
}

fn reject_case_alias(parent: &Path, expected: &str) -> Result<(), AppError> {
    let folded = expected.to_uppercase();
    for (index, entry) in fs::read_dir(parent)?.enumerate() {
        if index >= MAX_TREE_ENTRIES {
            return Err(limit_error());
        }
        let name = entry?.file_name();
        if name.to_string_lossy().to_uppercase() == folded {
            return Err(alias_error());
        }
    }
    Ok(())
}

fn require_root(root: &WorkspaceRoot) -> Result<(), AppError> {
    let metadata = fs::symlink_metadata(root.path())?;
    if !metadata.is_dir() {
        return Err(invalid_path());
    }
    verify_entry(root.path(), &metadata, root)
}

fn verify_entry(path: &Path, metadata: &Metadata, root: &WorkspaceRoot) -> Result<(), AppError> {
    if wiki_link(metadata) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "团队同步路径不能包含符号链接或目录联接",
        ));
    }
    let canonical = path.canonicalize()?;
    if !canonical.starts_with(root.path()) {
        return Err(AppError::new(
            ErrorCode::PathOutsideWorkspace,
            "团队同步路径超出工作区",
        ));
    }
    if canonical != path {
        return Err(alias_error());
    }
    Ok(())
}

fn check_relative(relative: &str) -> Result<(), AppError> {
    if relative.encode_utf16().count() > MAX_PATH_UNITS {
        return Err(limit_error());
    }
    validate_scope(relative)
}

fn read_file(
    files: &mut BTreeMap<String, Vec<u8>>,
    total: &mut usize,
    relative: String,
    path: &Path,
) -> Result<(), AppError> {
    if files.len() >= MAX_TEAM_FILES {
        return Err(limit_error());
    }
    let max = MAX_BLOB_BYTES.min(MAX_LOCAL_BYTES - *total);
    let file = open_bounded_regular_file(path, max, "团队同步")?;
    let mut bytes = Vec::new();
    file.take(max as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > max {
        return Err(limit_error());
    }
    payload::check_vault_file(&relative, &bytes)?;
    *total += bytes.len();
    if files.insert(relative, bytes).is_some() {
        return Err(alias_error());
    }
    Ok(())
}

fn invalid_path() -> AppError {
    AppError::new(ErrorCode::InvalidPath, "团队同步路径不是普通文件或目录")
}

fn alias_error() -> AppError {
    AppError::new(
        ErrorCode::InvalidPath,
        "团队同步路径存在大小写冲突或文件系统别名",
    )
}

fn limit_error() -> AppError {
    AppError::invalid_argument("团队同步的文件、目录或内容超出上限")
}

pub(super) fn attachment_path(note: &str, target: &str) -> Option<String> {
    link_path(note, target).filter(|path| !primary_file(path))
}

pub(super) fn link_path(note: &str, target: &str) -> Option<String> {
    // A literal fragment follows the path, while an encoded percent-23
    // remains part of the actual filename.
    let encoded = target.split_once('#').map_or(target, |(path, _)| path);
    let decoded = percent_encoding::percent_decode_str(encoded)
        .decode_utf8()
        .ok()?;
    if decoded.is_empty() || decoded.starts_with('/') || decoded.contains(['\\', ':']) {
        return None;
    }
    let mut parts: Vec<&str> = note.split('/').collect();
    parts.pop();
    for part in decoded.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    let relative = parts.join("/");
    if check_relative(&relative).is_err() {
        return None;
    }
    Some(relative)
}

/// Collect parsed Markdown links and supported image tags, skipping literal code and other HTML.
pub(super) fn visit_links(
    source: &str,
    mut visit: impl FnMut(&str) -> Result<(), AppError>,
) -> Result<(), AppError> {
    let options = Options::ENABLE_TABLES
        | Options::ENABLE_TASKLISTS
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS
        | Options::ENABLE_MATH;
    note_images::visit_asset_links(source, options, |link| match link {
        AssetLink::Markdown(target) => visit(target),
        AssetLink::Image(image) => visit(&image.url),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace() -> (tempfile::TempDir, WorkspaceRoot) {
        let folder = tempfile::tempdir().unwrap();
        let root = WorkspaceRoot::new(folder.path()).unwrap();
        (folder, root)
    }

    fn put(root: &WorkspaceRoot, path: &str, bytes: &[u8]) {
        let destination = root
            .path()
            .join(path.replace('/', std::path::MAIN_SEPARATOR_STR));
        fs::create_dir_all(destination.parent().unwrap()).unwrap();
        fs::write(destination, bytes).unwrap();
    }

    #[test]
    fn vault_is_managed_only_at_root_and_never_enrolls_a_key_file() {
        use crate::services::vault::VAULT_FILE;

        let (_folder, root) = workspace();
        let ciphertext = payload::vault_fixture();
        put(&root, VAULT_FILE, ciphertext);
        put(&root, "other.kdbx", b"unrelated");
        put(&root, &format!("sub/{VAULT_FILE}"), b"unrelated");
        put(&root, "unlock.keyx", b"private key file");
        let initial = collect_local(&root, &BTreeMap::new()).unwrap();
        assert_eq!(initial.len(), 1);
        assert_eq!(initial[VAULT_FILE], ciphertext);
        // A link to the already managed vault must not cause duplicate reads.
        let note = format!("[Vault]({VAULT_FILE})\n[Key](unlock.keyx)");
        put(&root, "note.md", note.as_bytes());
        let prior = BTreeMap::from([(VAULT_FILE.to_owned(), "previous".to_string())]);
        let current = collect_local(&root, &prior).unwrap();
        assert_eq!(current.len(), 2);
        assert_eq!(current[VAULT_FILE], ciphertext);
        assert!(!current.contains_key("unlock.keyx"));
        put(&root, VAULT_FILE, b"impostor");
        assert!(collect_local(&root, &prior).is_err());
    }

    #[test]
    fn dropped_attachments_and_portable_export_keep_team_scope() {
        let (_workspace, root) = workspace();
        let external = tempfile::tempdir().unwrap();
        put(&root, "驱动/会议.md", b"draft");
        put(&root, "驱动/同名.xlsx", b"unrelated existing sheet");
        put(&root, "其他/无关.pdf", b"do not sync");
        let outside = external.path().join("同名.xlsx");
        fs::write(&outside, b"shared sheet").unwrap();
        let picked = [outside];
        let note = "驱动/会议.md";
        let plan = super::super::note_files::preview(&root, note, &picked, None).unwrap();
        let relative = &plan.files[0].relative_path;
        super::super::note_files::apply(&root, note, &picked, None, &plan).unwrap();
        let md = &plan.files[0].markdown;
        fs::write(root.path().join(note), md).unwrap();
        let pack = super::super::portable_note::prepare(&root, note, md, md).unwrap();
        assert_eq!(pack.preview.attachments, std::slice::from_ref(relative));
        pack.write(&root.path().join("单篇导出.zip")).unwrap();
        let mine = collect_local(&root, &BTreeMap::new()).unwrap();
        assert_eq!(mine.len(), 2);
        assert_eq!(&mine[note], md.as_bytes());
        assert_eq!(&mine[relative], b"shared sheet");
        assert!(!mine.contains_key("其他/无关.pdf"));
        assert!(!mine.contains_key("单篇导出.zip"));
        assert!(!mine.contains_key("驱动/同名.xlsx"));
    }

    #[test]
    fn relative_attachments_keep_encoding_and_skip_private_and_unrelated_files() {
        let (_folder, root) = workspace();
        let text = concat!(
            "![图片](../assets/中文%20图%23片.png#caption)\n",
            "[附件](<../assets/空 格.pdf> \"标题\")\n",
            "[库内目录](../assets)\n",
            "[库外](../../escape.bin)\n",
            "[编码越界](%2e%2e/%2e%2e/escape.bin)\n",
            "[凭据](../.quicknote/workspace.json)\n",
            "[未授权附件](../assets/id_ed25519.pem)\n",
            "[绝对链接](https://example.invalid/file.png)\n",
        );
        put(&root, "Notes/正文.md", text.as_bytes());
        put(&root, "assets/中文 图#片.png", b"fixture png");
        put(&root, "assets/空 格.pdf", b"fixture pdf");
        put(&root, "assets/known-unlinked.pdf", b"tracked PDF");
        put(&root, "assets/not-mentioned.png", b"private content");
        put(&root, "assets/id_ed25519.pem", b"private credentials");
        put(&root, ".quicknote/workspace.json", b"private metadata");
        put(&root, ".quicknote/private.md", b"private note");
        let baseline = BTreeMap::from([
            (
                "assets/known-unlinked.pdf".to_string(),
                "synthetic".to_string(),
            ),
            ("assets/deleted.pdf".to_string(), "synthetic".to_string()),
            (
                ".quicknote/workspace.json".to_string(),
                "synthetic".to_string(),
            ),
        ]);
        let candidates = remote_candidates(
            &BTreeMap::from([("Notes/正文.md".to_string(), text.as_bytes().to_vec())]),
            &baseline,
        )
        .unwrap();
        assert_eq!(
            candidates,
            [
                "assets",
                "assets/deleted.pdf",
                "assets/known-unlinked.pdf",
                "assets/中文 图#片.png",
                "assets/空 格.pdf",
            ]
            .into_iter()
            .map(str::to_string)
            .collect()
        );
        let local = collect_local(&root, &baseline).unwrap();
        assert_eq!(local.len(), 4);
        assert_eq!(local["Notes/正文.md"], text.as_bytes());
        assert_eq!(local["assets/中文 图#片.png"], b"fixture png");
        assert_eq!(local["assets/空 格.pdf"], b"fixture pdf");
        assert_eq!(local["assets/known-unlinked.pdf"], b"tracked PDF");
    }

    #[test]
    fn literal_examples_never_enroll_unrelated_attachments() {
        let text = concat!(
            "[附件](keep.pdf)\n",
            "\x60[行内示例](secret1.pdf)\x60\n",
            "\x60\x60多行代码\n[示例](secret2.pdf)\n结束\x60\x60\n",
            "> ~~~markdown\n> [引用示例](secret3.pdf)\n> ~~~\n",
            "<!--\n[注释示例](secret4.pdf)\n-->\n",
            "    [缩进代码](secret5.pdf)\n",
            "\\[转义示例](secret6.pdf)\n",
        );
        let notes = BTreeMap::from([("note.markdown".to_string(), text.as_bytes().to_vec())]);
        assert_eq!(
            remote_candidates(&notes, &BTreeMap::new()).unwrap(),
            BTreeSet::from(["keep.pdf".to_string()])
        );
    }

    #[test]
    fn discovers_sized_images_and_adjacent_links_without_expanding_team_scope() {
        let text = concat!(
            "---\nexample: |\n  <img src='metadata.png' width='50'>\n---\n\n",
            "<img src='./assets/A#B.png' width='100px' alt='[literal](no.png)'>\n",
            "<img src='assets/next.webp' width='200'><!---->\n",
            "紧跟 Markdown [附件](assets/ordinary.txt) 和 <img width='25' src='assets/inline.jpg'>。\n\n",
            "[链接中的 <img src='label.png' width='50'>](assets/caption.pdf)\n\n",
            "`<img src='literal.png' width='50'>`\n\n",
            "```md\n<img src='fenced.png' width='50'>\n```\n\n",
            "$$<img src='formula.png' width='50'>$$\n\n",
            "<!--\n<img src='comment.png' width='50'>\n-->\n\n",
            "<script>\n<img src='script.png' width='50'>\n</script>\n\n",
            "    <img src='indented.png' width='50'>\n\n",
            "\\<img src='escaped.png' width='50'>\n\n",
            "<img src='unsafe.png' width='50' onload='unsafe()'>\n\n",
            "<img src='invalid.png' width='NaN'>\n\n",
            "<img src='not-image.txt' width='50'>\n\n",
            "<img src='https&colon;//example.invalid/network.png' width='50'>\n\n",
            "<img src='assets%2Fhidden.png' width='50'>\n\n",
            "<img src='../outside.png' width='50'>\n\n",
            "<img src='.quicknote/private.png' width='50'>\n",
        );
        let notes = BTreeMap::from([("note.md".to_string(), text.as_bytes().to_vec())]);
        assert_eq!(
            remote_candidates(&notes, &BTreeMap::new()).unwrap(),
            BTreeSet::from([
                "assets/A#B.png".to_string(),
                "assets/caption.pdf".to_string(),
                "assets/inline.jpg".to_string(),
                "assets/next.webp".to_string(),
                "assets/ordinary.txt".to_string(),
            ]),
        );
    }

    #[test]
    fn target_preview_has_no_writes_and_rejects_aliases_and_file_parents() {
        let (_folder, root) = workspace();
        let missing = checked_target(&root, "Docs/子目录/笔记.md", false).unwrap();
        assert!(!missing.exists());
        assert!(!root.path().join("Docs").exists());

        let writable = checked_target(&root, "Docs/子目录/笔记.md", true).unwrap();
        assert_eq!(missing, writable);
        fs::write(&writable, b"fixture").unwrap();
        assert!(checked_target(&root, "docs/子目录/笔记.md", false).is_err());
        assert!(checked_target(&root, "Docs/子目录/笔记.md/child.md", true).is_err());
        assert!(checked_target(&root, ".git/objects/hidden.md", true).is_err());
        assert!(checked_target(&root, "../outside.md", true).is_err());
        assert!(checked_target(&root, "Docs/CON.txt", true).is_err());
        assert_eq!(fs::read(writable).unwrap(), b"fixture");
    }

    #[test]
    fn hardlinks_cannot_be_read_or_overwritten_as_team_files() {
        let (_folder, root) = workspace();
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("note.md"), b"outside").unwrap();
        fs::hard_link(outside.path().join("note.md"), root.path().join("note.md")).unwrap();
        assert!(collect_local(&root, &BTreeMap::new()).is_err());
        assert!(checked_target(&root, "note.md", false).is_err());
        assert_eq!(
            fs::read(outside.path().join("note.md")).unwrap(),
            b"outside"
        );
    }

    #[test]
    fn collection_and_target_reject_directory_links() {
        let (_folder, root) = workspace();
        let outside = tempfile::tempdir().unwrap();
        let linked = root.path().join("linked");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;

            // Non-admin Windows users can create an NTFS directory junction.
            // Keep generated paths in child environment variables, not shell text.
            let shown = crate::filesystem::paths::display_path;
            let output = std::process::Command::new("cmd.exe")
                .args(["/D", "/V:OFF", "/C"])
                .raw_arg(r#"mklink /J "%QN_TEAM_TEST_LINK%" "%QN_TEAM_TEST_TARGET%""#)
                .env("QN_TEAM_TEST_LINK", shown(&linked))
                .env("QN_TEAM_TEST_TARGET", shown(outside.path()))
                .output()
                .unwrap();
            assert!(output.status.success(), "could not create fixture junction");
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path(), &linked).unwrap();
        assert!(collect_local(&root, &BTreeMap::new()).is_err());
        assert!(checked_target(&root, "linked/new.md", true).is_err());
        assert!(fs::read_dir(outside.path()).unwrap().next().is_none());
        #[cfg(windows)]
        fs::remove_dir(linked).unwrap();
    }
    #[test]
    fn enrolls_only_referenced_markdown_attachment_definitions() {
        let (_folder, root) = workspace();
        let note = concat!(
            "![图片][合成 图]\n",
            "[说明](assets/inline.txt)\n\n",
            "[合成   图]: <assets/中文 图.png>\n",
            "[说明]: assets/not-used.txt\n",
            "[单独定义]: assets/not-used.txt\n",
        );
        put(&root, "README.md", note.as_bytes());
        put(&root, "assets/中文 图.png", b"reference");
        put(&root, "assets/inline.txt", b"inline");
        put(&root, "assets/not-used.txt", b"excluded");
        let files = collect_local(&root, &BTreeMap::new()).unwrap();
        assert!(files.contains_key("assets/中文 图.png"));
        assert!(files.contains_key("assets/inline.txt"));
        assert!(!files.contains_key("assets/not-used.txt"));
    }
    #[test]
    fn attachments_inside_nested_code_fences_are_not_enrolled() {
        let (_folder, root) = workspace();
        let note = concat!(
            "![real](assets/linked.png)\n\n",
            "- ```md\n\n",
            "  ![example](assets/list-example.png)\n",
            "  ```\n",
        );
        put(&root, "README.md", note.as_bytes());
        put(&root, "assets/linked.png", b"linked");
        put(&root, "assets/list-example.png", b"literal listing");
        let files = collect_local(&root, &BTreeMap::new()).unwrap();
        assert!(files.contains_key("assets/linked.png"));
        assert!(!files.contains_key("assets/list-example.png"));
    }
}
