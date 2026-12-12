use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use tempfile::TempDir;

use crate::domain::error::{AppError, ErrorCode};
use crate::filesystem::paths::display_path;

use super::auth::GitAuth;
use super::runner::{self, DEFAULT_TIMEOUT};
use super::{payload, tree_paths};

const MAX_TREE_BYTES: usize = 4 * 1024 * 1024;
pub(crate) const MAX_BLOB_BYTES: usize = 16 * 1024 * 1024;
const ZERO_OID: &str = "0000000000000000000000000000000000000000";

pub(crate) struct TeamObjectRepo {
    directory: TempDir,
}

impl TeamObjectRepo {
    pub(crate) fn new(parent: &Path) -> Result<Self, AppError> {
        let directory = tempfile::Builder::new()
            .prefix("team-objects-")
            .tempdir_in(parent)?;
        git(
            directory.path(),
            &["init", "--bare", "--object-format=sha1"],
        )?;
        Ok(Self { directory })
    }

    fn path(&self) -> &Path {
        self.directory.path()
    }

    pub(crate) fn accept_metadata_pack(
        &self,
        pack: Vec<u8>,
        expected_tip: &str,
    ) -> Result<(), AppError> {
        require_oid(expected_tip)?;
        let incoming = self.inspect_pack(pack, true)?;
        if incoming
            .inventory()?
            .values()
            .any(|kind| !matches!(kind.as_str(), "commit" | "tree"))
        {
            return Err(scope_error("过滤响应包含文件内容，已停止同步"));
        }
        git(
            incoming.path(),
            &[
                "rev-parse",
                "--verify",
                &format!("{expected_tip}^{{commit}}"),
            ],
        )?;
        self.install_pack(&incoming)
    }

    pub(crate) fn accept_blob_pack(
        &self,
        pack: Vec<u8>,
        expected_oid: &str,
    ) -> Result<Vec<u8>, AppError> {
        require_oid(expected_oid)?;
        let incoming = self.inspect_pack(pack, false)?;
        let object = incoming.inventory()?;
        if object.len() != 1 || object.get(expected_oid).map(String::as_str) != Some("blob") {
            return Err(scope_error("Gitee 未返回预期的单个文件对象，已停止同步"));
        }
        let bytes = incoming.blob(expected_oid)?;
        self.install_pack(&incoming)?;
        Ok(bytes)
    }

    fn inspect_pack(&self, pack: Vec<u8>, metadata_only: bool) -> Result<Self, AppError> {
        let quarantine = Self::new(self.path())?;
        let fsck = if metadata_only {
            // Ancestor .gitattributes and .gitmodules are intentionally missing.
            // Their paths are never checked out and Git's lazy fetching is disabled.
            "--fsck-objects=gitattributesMissing=ignore,gitmodulesMissing=ignore"
        } else {
            "--fsck-objects"
        };
        run_bytes(
            quarantine.path(),
            &["index-pack", "--stdin", fsck, "--no-rev-index"],
            Some(pack),
            MAX_TREE_BYTES,
            None,
        )?;
        Ok(quarantine)
    }

    fn install_pack(&self, incoming: &Self) -> Result<(), AppError> {
        let files =
            fs::read_dir(incoming.path().join("objects/pack"))?.collect::<Result<Vec<_>, _>>()?;
        if files.len() != 2 {
            return Err(pack_error());
        }
        for extension in ["pack", "idx"] {
            let source = files
                .iter()
                .find(|file| file.path().extension().is_some_and(|ext| ext == extension))
                .ok_or_else(pack_error)?;
            let destination = self.path().join("objects/pack").join(source.file_name());
            if !destination.exists() {
                fs::rename(source.path(), destination)?;
            }
        }
        Ok(())
    }

    fn inventory(&self) -> Result<BTreeMap<String, String>, AppError> {
        let output = run_bytes(
            self.path(),
            &[
                "cat-file",
                "--batch-check=%(objectname) %(objecttype)",
                "--batch-all-objects",
            ],
            None,
            MAX_TREE_BYTES,
            None,
        )?;
        std::str::from_utf8(&output)
            .map_err(|_| pack_error())?
            .lines()
            .map(|line| {
                let (oid, kind) = line.split_once(' ').ok_or_else(pack_error)?;
                require_oid(oid)?;
                Ok((oid.to_owned(), kind.to_owned()))
            })
            .collect()
    }

    #[cfg(test)]
    pub(crate) fn blob_ids(&self) -> Result<BTreeSet<String>, AppError> {
        Ok(self
            .inventory()?
            .into_iter()
            .filter_map(|(id, kind)| (kind == "blob").then_some(id))
            .collect())
    }

    pub(crate) fn blob(&self, oid: &str) -> Result<Vec<u8>, AppError> {
        require_oid(oid)?;
        run_bytes(
            self.path(),
            &["cat-file", "blob", oid],
            None,
            MAX_BLOB_BYTES,
            None,
        )
    }

    pub(crate) fn scoped_files(
        &self,
        head: &str,
        scope: &str,
    ) -> Result<BTreeMap<String, String>, AppError> {
        require_oid(head)?;
        validate_scope(scope)?;
        let mut treeish = head.to_owned();
        let mut prefix = String::new();
        for component in scope.split('/') {
            let entries = self.tree_entries(&treeish, false)?;
            let mut matching = entries
                .iter()
                .filter(|entry| entry.path.to_uppercase() == component.to_uppercase());
            let Some(entry) = matching.next() else {
                return Ok(BTreeMap::new());
            };
            if matching.next().is_some() || entry.path != component || entry.mode != "040000" {
                return Err(scope_error("远端绑定目录存在重名、大小写冲突或普通文件"));
            }
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(component);
            treeish = format!("{head}:{prefix}");
        }

        let entries = self.tree_entries(&treeish, true)?;
        let mut names = Vec::new();
        let mut files = BTreeMap::new();
        for entry in entries {
            names.extend_from_slice(entry.path.as_bytes());
            names.push(0);
            if !matches!(entry.mode.as_str(), "100644" | "100755") {
                return Err(scope_error("远端绑定目录含符号链接、子模块或特殊文件"));
            }
            if is_public_path(&entry.path) {
                files.insert(entry.path, entry.oid);
            }
        }
        tree_paths::require_unaliased_paths(&names)?;
        Ok(files)
    }

    pub(crate) fn directory_choices(&self, head: &str) -> Result<Vec<String>, AppError> {
        require_oid(head)?;
        let entries = run_bytes(
            self.path(),
            &["ls-tree", "-rdz", "--name-only", head],
            None,
            MAX_TREE_BYTES,
            None,
        )?;
        let mut seen = BTreeSet::new();
        let mut paths = Vec::new();
        for path in nul_rows(&entries)? {
            if validate_scope(path).is_err() {
                continue;
            }
            if !seen.insert(path.to_uppercase()) {
                return Err(scope_error("仓库目录存在仅大小写不同的名称，无法安全选择"));
            }
            paths.push(path.to_owned());
        }
        Ok(paths)
    }

    fn tree_entries(&self, treeish: &str, recursive: bool) -> Result<Vec<TreeEntry>, AppError> {
        let flags = if recursive { "-rz" } else { "-z" };
        let output = run_bytes(
            self.path(),
            &["ls-tree", flags, "--full-tree", treeish],
            None,
            MAX_TREE_BYTES,
            None,
        )?;
        nul_rows(&output)?
            .into_iter()
            .map(|row| {
                let (object, path) = row.split_once('\t').ok_or_else(pack_error)?;
                let (mode, rest) = object.split_once(' ').ok_or_else(pack_error)?;
                let (_, oid) = rest.split_once(' ').ok_or_else(pack_error)?;
                require_oid(oid)?;
                Ok(TreeEntry {
                    mode: mode.to_owned(),
                    path: path.to_owned(),
                    oid: oid.to_owned(),
                })
            })
            .collect()
    }

    pub(crate) fn hash_blob(&self, bytes: Vec<u8>) -> Result<String, AppError> {
        if bytes.len() > MAX_BLOB_BYTES {
            return Err(scope_error("团队同步文件超过 16 MiB"));
        }
        let oid = run_bytes(
            self.path(),
            &["hash-object", "-w", "--stdin"],
            Some(bytes),
            128,
            None,
        )?;
        let oid = String::from_utf8(oid).map_err(|_| pack_error())?;
        let oid = oid.trim();
        require_oid(oid)?;
        Ok(oid.to_owned())
    }

    pub(crate) fn commit_scope(
        &self,
        base: &str,
        scope: &str,
        changes: &BTreeMap<String, Option<String>>,
    ) -> Result<String, AppError> {
        require_oid(base)?;
        validate_scope(scope)?;
        if changes.is_empty() {
            return Ok(base.to_owned());
        }
        let existing = self.scoped_files(base, scope)?;
        let index = self.path().join("team-index");
        run_bytes(self.path(), &["read-tree", base], None, 128, Some(&index))?;

        let mut index_info = Vec::new();
        let mut expected = BTreeSet::new();
        for (relative, oid) in changes {
            validate_scope(relative)?;
            let path = format!("{scope}/{relative}");
            let info = if let Some(oid) = oid {
                require_oid(oid)?;
                if existing.get(relative) == Some(oid) {
                    return Err(scope_error("上传计划已变化，请重新预览"));
                }
                if git(self.path(), &["cat-file", "-t", oid])?.trim() != "blob" {
                    return Err(pack_error());
                }
                let bytes = self.blob(oid)?;
                payload::check_vault_file(relative, &bytes)?;
                if payload::known_secret(&bytes) {
                    return Err(scope_error(
                        "上传内容可能包含密钥或令牌，请检查文件后重新预览",
                    ));
                }
                format!("100644 {oid}\t{path}\0")
            } else {
                if !existing.contains_key(relative) {
                    return Err(scope_error("删除目标已变化，请重新预览"));
                }
                format!("0 {ZERO_OID}\t{path}\0")
            };
            expected.insert(path);
            index_info.extend_from_slice(info.as_bytes());
        }
        run_bytes(
            self.path(),
            &["update-index", "-z", "--index-info"],
            Some(index_info),
            128,
            Some(&index),
        )?;
        let tree = run_bytes(
            self.path(),
            &["write-tree", "--missing-ok"],
            None,
            128,
            Some(&index),
        )?;
        let tree = std::str::from_utf8(&tree).map_err(|_| pack_error())?.trim();
        require_oid(tree)?;
        let new = git(
            self.path(),
            &[
                "-c",
                "user.name=QuickNote",
                "-c",
                "user.email=quicknote@users.noreply.local",
                "commit-tree",
                tree,
                "-p",
                base,
                "-m",
                "QuickNote team directory sync",
            ],
        )?;
        let new = new.trim();
        require_oid(new)?;
        let actual = self.changed_paths(base, new)?;
        if actual != expected {
            return Err(scope_error("推送提交包含超出已预览目录的变更"));
        }
        // Reject aliases and file/directory collisions introduced by the staged diff.
        self.scoped_files(new, scope)?;
        Ok(new.to_owned())
    }

    pub(crate) fn changed_paths(
        &self,
        before: &str,
        after: &str,
    ) -> Result<BTreeSet<String>, AppError> {
        require_oid(before)?;
        require_oid(after)?;
        let changed = run_bytes(
            self.path(),
            &[
                "diff-tree",
                "--no-renames",
                "--no-commit-id",
                "--name-only",
                "-r",
                "-z",
                before,
                after,
            ],
            None,
            MAX_TREE_BYTES,
            None,
        )?;
        Ok(nul_rows(&changed)?.into_iter().map(str::to_owned).collect())
    }

    pub(crate) fn push(
        &self,
        remote: &str,
        branch: &str,
        base: &str,
        new: &str,
        auth: &GitAuth,
    ) -> Result<(), AppError> {
        require_oid(base)?;
        require_oid(new)?;
        let url = url::Url::parse(remote).map_err(|_| scope_error("Gitee HTTPS 地址无效"))?;
        if url.scheme() != "https"
            || url.host_str() != Some("gitee.com")
            || !url.username().is_empty()
            || url.password().is_some()
            || url.port().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(scope_error("团队同步只能推送到已绑定的 Gitee HTTPS 仓库"));
        }
        self.push_ref(remote, branch, base, new, Some(auth))
    }

    fn push_ref(
        &self,
        remote: &str,
        branch: &str,
        base: &str,
        new: &str,
        auth: Option<&GitAuth>,
    ) -> Result<(), AppError> {
        let full_ref = format!("refs/heads/{branch}");
        git(self.path(), &["check-ref-format", &full_ref])?;
        if git(self.path(), &["rev-list", "--parents", "-n", "1", new])?.trim()
            != format!("{new} {base}")
        {
            return Err(scope_error("待推送提交已偏离确认的远端基准"));
        }
        let hooks = tempfile::tempdir_in(self.path())?;
        let hook = hooks.path().join("pre-push");
        fs::write(
            &hook,
            b"#!/bin/sh\nIFS=' ' read -r expected_local expected_ref expected_remote < \"$0.expected\" || exit 1\nIFS=' ' read -r local_ref local_oid remote_ref remote_oid || exit 1\n[ \"$local_oid\" = \"$expected_local\" ] && [ \"$remote_ref\" = \"$expected_ref\" ] && [ \"$remote_oid\" = \"$expected_remote\" ] || exit 1\nif IFS= read -r extra; then exit 1; fi\n",
        )?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&hook, fs::Permissions::from_mode(0o700))?;
        }
        fs::write(
            hooks.path().join("pre-push.expected"),
            format!("{new} {full_ref} {base}\n"),
        )?;
        let hook_path = format!("core.hooksPath={}", display_path(hooks.path()));
        let refspec = format!("{new}:{full_ref}");
        let output = runner::run_git_with_auth(
            self.path(),
            &[
                "-c",
                &hook_path,
                "-c",
                "pack.window=0",
                "-c",
                "pack.depth=0",
                "-c",
                "pack.useBitmaps=false",
                "push",
                "--porcelain",
                "--no-thin",
                "--no-follow-tags",
                "--",
                remote,
                &refspec,
            ],
            DEFAULT_TIMEOUT,
            auth,
        )?;
        if !output.success || output.truncated {
            let code = runner::classify(&output.stderr, output.timed_out);
            return Err(AppError::new(
                code,
                "团队同步推送未确认。请重新预览以核对远端，笔记仍保留在本机。",
            ));
        }
        Ok(())
    }
}

struct TreeEntry {
    mode: String,
    path: String,
    oid: String,
}

pub(crate) fn is_public_path(path: &str) -> bool {
    !path.split('/').any(|part| part.starts_with('.')) && !payload::is_blocked_path(path)
}

pub(crate) fn validate_managed_paths<'a>(
    paths: impl IntoIterator<Item = &'a str>,
) -> Result<(), AppError> {
    let mut names = Vec::new();
    for path in paths {
        names.extend_from_slice(path.as_bytes());
        names.push(0);
    }
    tree_paths::require_unaliased_paths(&names)
}

pub(crate) fn validate_scope(scope: &str) -> Result<(), AppError> {
    let mut nul = scope.as_bytes().to_vec();
    nul.push(0);
    tree_paths::require_unaliased_paths(&nul)?;
    if !is_public_path(scope) {
        return Err(scope_error("团队同步目录不能包含隐藏或保留路径"));
    }
    Ok(())
}

fn require_oid(oid: &str) -> Result<(), AppError> {
    if oid.len() != 40
        || !oid
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
    {
        return Err(pack_error());
    }
    Ok(())
}

fn nul_rows(bytes: &[u8]) -> Result<Vec<&str>, AppError> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    std::str::from_utf8(bytes.strip_suffix(b"\0").ok_or_else(pack_error)?)
        .map(|text| text.split('\0').collect())
        .map_err(|_| pack_error())
}

fn git(repo: &Path, args: &[&str]) -> Result<String, AppError> {
    let result = runner::run_git(repo, args, DEFAULT_TIMEOUT)?;
    if result.success && !result.truncated {
        return Ok(result.stdout);
    }
    Err(AppError::new(
        runner::classify(&result.stderr, result.timed_out),
        "无法验证团队同步的 Git 对象或提交",
    ))
}

fn run_bytes(
    repo: &Path,
    args: &[&str],
    input: Option<Vec<u8>>,
    limit: usize,
    index: Option<&PathBuf>,
) -> Result<Vec<u8>, AppError> {
    let result = runner::run_git_bytes_index(
        repo,
        args,
        DEFAULT_TIMEOUT,
        None,
        input,
        limit,
        index.map(PathBuf::as_path),
    )?;
    if !result.success || result.truncated {
        return Err(pack_error());
    }
    Ok(result.stdout)
}

fn scope_error(message: &str) -> AppError {
    AppError::new(ErrorCode::PathOutsideWorkspace, message)
}

fn pack_error() -> AppError {
    AppError::new(
        ErrorCode::CloudUnsupported,
        "团队同步 Git 数据无效或超过限制",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> (TempDir, TeamObjectRepo, String, String, String) {
        let root = tempfile::tempdir().unwrap();
        let source = TeamObjectRepo::new(root.path()).unwrap();
        let attrs = source.hash_blob(b"*.md text\n".to_vec()).unwrap();
        let parent_attrs = source.hash_blob(b"*.md -text\n".to_vec()).unwrap();
        let tree = |entries: String| {
            String::from_utf8(
                run_bytes(
                    source.path(),
                    &["mktree"],
                    Some(entries.into_bytes()),
                    128,
                    None,
                )
                .unwrap(),
            )
            .unwrap()
            .trim()
            .to_owned()
        };
        let teams = tree(format!("100644 blob {parent_attrs}\t.gitattributes\n"));
        let tree = tree(format!(
            "100644 blob {attrs}\t.gitattributes\n040000 tree {teams}\tteams\n"
        ));
        let base = git(
            source.path(),
            &[
                "-c",
                "user.name=Synthetic",
                "-c",
                "user.email=synthetic@invalid",
                "commit-tree",
                tree.trim(),
                "-m",
                "fixture",
            ],
        )
        .unwrap();
        let alice = source.hash_blob(b"# Alice\n".to_vec()).unwrap();
        let bob = source.hash_blob(b"# Bob\n".to_vec()).unwrap();
        let head = source
            .commit_scope(
                base.trim(),
                "teams",
                &BTreeMap::from([
                    ("alice/note.md".into(), Some(alice.clone())),
                    ("alice2/note.md".into(), Some(bob.clone())),
                ]),
            )
            .unwrap();
        (root, source, head, alice, bob)
    }

    fn pack(repo: &TeamObjectRepo, revisions: &str, flags: &[&str]) -> Vec<u8> {
        let mut args = vec!["pack-objects", "--stdout"];
        args.extend(flags);
        run_bytes(
            repo.path(),
            &args,
            Some(format!("{revisions}\n").into_bytes()),
            MAX_BLOB_BYTES,
            None,
        )
        .unwrap()
    }

    #[test]
    fn rejects_unfiltered_pack_without_installing_any_blob() {
        let (root, source, head, alice, bob) = fixture();
        let target = TeamObjectRepo::new(root.path()).unwrap();
        assert!(target
            .accept_metadata_pack(pack(&source, &head, &["--revs"]), &head)
            .is_err());
        assert!(target
            .accept_blob_pack(pack(&source, &format!("{alice}\n{bob}"), &[]), &alice)
            .is_err());
        assert!(target.blob_ids().unwrap().is_empty());
    }

    #[test]
    fn accepts_scoped_blob_and_commits_without_sibling_contents() {
        let (root, source, head, alice, bob) = fixture();
        let target = TeamObjectRepo::new(root.path()).unwrap();
        target
            .accept_metadata_pack(
                pack(&source, &head, &["--revs", "--filter=blob:none"]),
                &head,
            )
            .unwrap();
        assert!(target.blob_ids().unwrap().is_empty());
        assert_eq!(
            target.directory_choices(&head).unwrap(),
            ["teams", "teams/alice", "teams/alice2"]
        );
        assert!(target.blob_ids().unwrap().is_empty());
        assert_eq!(
            target.scoped_files(&head, "teams/alice").unwrap(),
            BTreeMap::from([("note.md".into(), alice.clone())])
        );
        assert!(target.scoped_files(&head, "teams/ALICE").is_err());
        assert_eq!(
            target
                .accept_blob_pack(pack(&source, &alice, &[]), &alice)
                .unwrap(),
            b"# Alice\n"
        );
        let next = target.hash_blob(b"# New Alice\n".to_vec()).unwrap();
        let commit = target
            .commit_scope(
                &head,
                "teams/alice",
                &BTreeMap::from([("note.md".into(), Some(next.clone()))]),
            )
            .unwrap();
        assert_eq!(
            target.scoped_files(&commit, "teams/alice2").unwrap(),
            BTreeMap::from([("note.md".into(), bob)])
        );
        assert_eq!(target.blob_ids().unwrap(), BTreeSet::from([alice, next]));
    }
    #[test]
    fn reviewed_team_copies_survive_fast_forward_without_sibling_blobs() {
        use crate::filesystem::paths::WorkspaceRoot;
        use crate::services::team_sync::both_upload_for_test;
        let (root, source, head, alice, bob) = fixture();
        let original = source.hash_blob(vec![4, 0, 1]).unwrap();
        let head = source
            .commit_scope(
                &head,
                "teams/alice",
                &BTreeMap::from([("资料/图.png".into(), Some(original.clone()))]),
            )
            .unwrap();
        git(source.path(), &["update-ref", "refs/heads/main", &head]).unwrap();
        let remote = url::Url::from_directory_path(source.path()).unwrap();
        let target = TeamObjectRepo::new(root.path()).unwrap();
        target
            .accept_metadata_pack(
                pack(&source, &head, &["--revs", "--filter=blob:none"]),
                &head,
            )
            .unwrap();
        for id in [&alice, &original] {
            target.accept_blob_pack(pack(&source, id, &[]), id).unwrap();
        }
        let note = target.hash_blob(b"![test](image.png)".to_vec()).unwrap();
        let image = target.hash_blob(vec![9, 0, 1]).unwrap();
        let local = BTreeMap::from([
            ("note.md".into(), note.clone()),
            ("资料/图.png".into(), image.clone()),
        ]);
        let remote_before = target.scoped_files(&head, "teams/alice").unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let plan = both_upload_for_test(
            &WorkspaceRoot::new(workspace.path()).unwrap(),
            &local,
            &remote_before,
        );
        let commit = target.commit_scope(&head, "teams/alice", &plan).unwrap();
        target
            .push_ref(remote.as_str(), "main", &head, &commit, None)
            .unwrap();
        let files = source.scoped_files(&commit, "teams/alice").unwrap();
        assert_eq!(files.len(), 4);
        assert_eq!(files["note.md"], note);
        assert_eq!(files["资料/图.png"], image);
        assert!(files
            .iter()
            .any(|(p, v)| p.contains("云端副本") && v == &alice));
        assert!(files
            .iter()
            .any(|(p, v)| p.starts_with("资料/图-云端副本") && v == &original));
        assert_eq!(
            source.scoped_files(&commit, "teams/alice2").unwrap()["note.md"],
            bob
        );
        assert!(!target.blob_ids().unwrap().contains(&bob));
    }

    #[test]
    fn vault_scoped_push_rejects_plaintext_and_does_not_fetch_sibling_blobs() {
        use crate::services::vault::VAULT_FILE;

        let (root, source, head, _alice, bob) = fixture();
        git(source.path(), &["update-ref", "refs/heads/main", &head]).unwrap();
        let remote = url::Url::from_directory_path(source.path()).unwrap();
        let target = TeamObjectRepo::new(root.path()).unwrap();
        target
            .accept_metadata_pack(
                pack(&source, &head, &["--revs", "--filter=blob:none"]),
                &head,
            )
            .unwrap();
        let bad = target.hash_blob(b"synthetic plain text".to_vec()).unwrap();
        assert!(target
            .commit_scope(
                &head,
                "teams/alice",
                &BTreeMap::from([(VAULT_FILE.into(), Some(bad.clone()))]),
            )
            .is_err());
        assert!(target
            .commit_scope(
                &head,
                "teams/alice",
                &BTreeMap::from([("unlock.KEYX".into(), Some(bad))]),
            )
            .is_err());
        let ciphertext = payload::vault_fixture();
        let oid = target.hash_blob(ciphertext.to_vec()).unwrap();
        let commit = target
            .commit_scope(
                &head,
                "teams/alice",
                &BTreeMap::from([(VAULT_FILE.into(), Some(oid.clone()))]),
            )
            .unwrap();
        target
            .push_ref(remote.as_str(), "main", &head, &commit, None)
            .unwrap();
        let actual = source.scoped_files(&commit, "teams/alice").unwrap();
        assert_eq!(actual[VAULT_FILE], oid);
        assert_eq!(source.blob(&oid).unwrap(), ciphertext);
        assert_eq!(
            source.scoped_files(&commit, "teams/alice2").unwrap()["note.md"],
            bob
        );
        assert!(!target.blob_ids().unwrap().contains(&bob));
    }

    #[test]
    fn fast_forward_push_works_without_sibling_contents_and_rejects_rewind() {
        let (root, source, head, alice, bob) = fixture();
        git(source.path(), &["update-ref", "refs/heads/main", &head]).unwrap();
        let remote = url::Url::from_directory_path(source.path()).unwrap();
        let target = TeamObjectRepo::new(root.path()).unwrap();
        target
            .accept_metadata_pack(
                pack(&source, &head, &["--revs", "--filter=blob:none"]),
                &head,
            )
            .unwrap();
        target
            .accept_blob_pack(pack(&source, &alice, &[]), &alice)
            .unwrap();
        let next = target.hash_blob(b"# Next Alice\n".to_vec()).unwrap();
        let commit = target
            .commit_scope(
                &head,
                "teams/alice",
                &BTreeMap::from([("note.md".into(), Some(next))]),
            )
            .unwrap();
        target
            .push_ref(remote.as_str(), "main", &head, &commit, None)
            .unwrap();
        assert_eq!(
            git(source.path(), &["rev-parse", "main"]).unwrap().trim(),
            commit
        );
        assert!(!target.blob_ids().unwrap().contains(&bob));
        let parent = git(source.path(), &["rev-parse", &format!("{head}^")]).unwrap();
        git(
            source.path(),
            &["update-ref", "refs/heads/main", parent.trim()],
        )
        .unwrap();
        assert!(target
            .push_ref(remote.as_str(), "main", &head, &commit, None)
            .is_err());
        assert_eq!(
            git(source.path(), &["rev-parse", "main"]).unwrap().trim(),
            parent.trim()
        );
    }
}
