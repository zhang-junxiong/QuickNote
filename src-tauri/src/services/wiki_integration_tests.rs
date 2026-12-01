use std::fs;
use std::path::Path;
use std::time::Duration;

use super::wiki_model::*;
use super::{
    backup, notes, recovery, search, wiki_browse as browse, wiki_publish as publish,
    wiki_scope as scope,
};
use crate::filesystem::paths::{display_path, WorkspaceRoot};
use crate::git::runner::run_git;

fn fixture(root: &WorkspaceRoot, local: &Path) -> (WikiConfig, WikiManifest) {
    fs::create_dir_all(root.path().join("资料/child")).unwrap();
    fs::write(
        root.path().join("资料/原始 笔记.md"),
        "# 日记 中文\n\n记事\n",
    )
    .unwrap();
    fs::write(root.path().join("资料/child/child.md"), "# 子级摘要来源\n").unwrap();
    for source in ["资料/child", "资料"] {
        let config = scope::configure(root, local, source, ScopeRules::default()).unwrap();
        let scan = scope::scan(root, local, &config).unwrap();
        let batch =
            publish::preview(root, local, &config, &scan, scope::generate(&config, &scan)).unwrap();
        let approvals = batch
            .entries
            .iter()
            .map(|entry| ReviewDecision {
                relative_path: entry.relative_path.clone(),
                action: "accept".into(),
                content: None,
            })
            .collect();
        let manifest = publish::publish(
            root,
            local,
            &config,
            &scan,
            &batch.batch_id,
            &batch.review_revision,
            approvals,
        )
        .unwrap();
        if source == "资料" {
            return (config, manifest);
        }
    }
    unreachable!("父 Wiki 已发布")
}

fn git(root: &Path, args: &[&str]) {
    let output = run_git(root, args, Duration::from_secs(15)).unwrap();
    assert!(output.success, "Git {args:?}: {}", output.stderr);
}

#[test]
fn published_wiki_is_portable_across_local_git_and_zip() {
    let repo = tempfile::tempdir().unwrap();
    let unique = tempfile::tempdir().unwrap();
    let root = WorkspaceRoot::new(repo.path()).unwrap();
    let local = unique.path().join("private-wiki");
    let (config, manifest) = fixture(&root, &local);
    let relative = "资料/.quicknote-wiki/INDEX.md";
    let index = fs::read(root.path().join(relative)).unwrap();
    let original = fs::read(root.path().join("资料/原始 笔记.md")).unwrap();
    fs::write(local.join("private-marker.json"), b"synthetic local marker").unwrap();
    let partition = format!("ws-{}", uuid::Uuid::new_v4());
    recovery::put(
        unique.path(),
        &partition,
        "资料/原始 笔记.md",
        "仅在本机恢复的草稿",
        "fixture-base",
    )
    .unwrap();
    assert!(search::rebuild(unique.path(), &root, &partition).unwrap() > 0);
    assert!(unique
        .path()
        .join("index")
        .join(format!("{partition}.json"))
        .is_file());
    assert!(recovery::draft_path(unique.path(), &partition, "资料/原始 笔记.md").is_file());
    search::invalidate(&partition);
    git(root.path(), &["init", "-q"]);
    git(root.path(), &["add", "--", "."]);
    git(
        root.path(),
        &[
            "-c",
            "user.name=QuickNote test",
            "-c",
            "user.email=fixture@example.invalid",
            "commit",
            "-qm",
            "Wiki release",
        ],
    );
    let clone = unique.path().join("git-copy");
    git(
        unique.path(),
        &[
            "clone",
            "-q",
            "-c",
            "core.autocrlf=true",
            "--local",
            "--",
            &display_path(root.path()),
            clone.to_str().unwrap(),
        ],
    );
    let clone = WorkspaceRoot::new(&clone).unwrap();
    let clone_local = unique.path().join("new-clone-private");
    let loaded = scope::list(&clone, &clone_local).unwrap();
    let copied = loaded
        .iter()
        .find(|wiki| wiki.wiki_id == config.wiki_id)
        .unwrap();
    let scanned = scope::scan(&clone, &clone_local, copied).unwrap();
    assert_eq!(scanned.source_set_revision, manifest.source_set_revision);
    assert_eq!(scanned.sources.len(), 2);
    assert!(scanned
        .sources
        .iter()
        .any(|source| source.reference.kind == "child_summary"));
    assert!(publish::history(&clone, copied)
        .unwrap()
        .iter()
        .any(|release| release.release_id == manifest.release_revision));
    let index_record = manifest
        .documents
        .iter()
        .find(|entry| entry.relative_path == "INDEX.md")
        .unwrap();
    let base = index_record.generated_base_revision.as_deref().unwrap();
    let base_path = format!(
        "资料/.quicknote-wiki/metadata/bases/{}.md",
        base.strip_prefix("wiki-v1:").unwrap()
    );
    assert_eq!(
        portable_revision(&fs::read(clone.path().join(&base_path)).unwrap()),
        base
    );
    let tracked = run_git(clone.path(), &["ls-files", "-z"], Duration::from_secs(15)).unwrap();
    assert!(tracked.success);
    assert!(tracked.stdout.contains(".quicknote-wiki/metadata/bases/"));
    for excluded in ["private-marker", &partition, "recovery/", "search/"] {
        assert!(!tracked.stdout.contains(excluded));
    }
    assert!(!clone.path().join("private-marker.json").exists());

    let archive = unique.path().join("wiki.zip");
    backup::create_backup(&root, &archive, false, Some("test-wiki-lineage".into())).unwrap();
    let restore =
        backup::restore_backup_guarded(&archive, unique.path(), Some("zip-copy".into()), &[])
            .unwrap();
    let restored = WorkspaceRoot::new(Path::new(&restore.path)).unwrap();
    assert_eq!(fs::read(restored.path().join(relative)).unwrap(), index);
    assert_eq!(
        fs::read(restored.path().join("资料/原始 笔记.md")).unwrap(),
        original
    );
    assert_eq!(
        fs::read(root.path().join("资料/原始 笔记.md")).unwrap(),
        original
    );
    assert!(!restored.path().join("private-marker.json").exists());
    assert!(
        scope::list(&restored, &unique.path().join("new-zip-private"))
            .unwrap()
            .iter()
            .any(|wiki| wiki.wiki_id == config.wiki_id)
    );
    assert!(notes::list(&restored)
        .iter()
        .all(|note| !note.relative_path.contains(WIKI_DIR)));
}

#[test]
fn wiki_note_navigation_uses_safe_source_bytes() {
    let fixture = tempfile::tempdir().unwrap();
    let repo = fixture.path().join("workspace");
    let outside = fixture.path().join("external.md");
    fs::create_dir(&repo).unwrap();
    fs::write(&outside, "# 合成的库外内容\n").unwrap();
    fs::write(repo.join("local.md"), "# 正常笔记\n").unwrap();
    fs::hard_link(&outside, repo.join("alias.md")).unwrap();
    let root = WorkspaceRoot::new(&repo).unwrap();
    assert_eq!(
        notes::read_wiki_source(&root, "local.md").unwrap().content,
        "# 正常笔记\n"
    );
    assert!(notes::read_wiki_source(&root, "alias.md").is_err());
    assert!(notes::read_wiki_source(&root, "../external.md").is_err());
    assert_eq!(fs::read_to_string(outside).unwrap(), "# 合成的库外内容\n");
}

#[test]
fn wiki_edit_search_and_source_status_preserve_manual_content() {
    let repo = tempfile::tempdir().unwrap();
    let local = tempfile::tempdir().unwrap();
    let root = WorkspaceRoot::new(repo.path()).unwrap();
    let (config, manifest) = fixture(&root, local.path());
    let scan = scope::scan(&root, local.path(), &config).unwrap();
    let original = fs::read(root.path().join("资料/.quicknote-wiki/INDEX.md")).unwrap();
    let revision = notes::revision_of(&original);
    let content = "# 人工 主题\n\n搜索证据\n";
    browse::save_page(&root, &config, "INDEX.md", content, &revision).unwrap();
    assert!(browse::save_page(&root, &config, "INDEX.md", "# 过期保存", &revision).is_err());
    assert_eq!(
        browse::documents(
            &root,
            &config,
            Some(&manifest),
            Some(&scan),
            false,
            "人工 证据"
        )
        .unwrap()
        .len(),
        1
    );
    let source = root.path().join("资料/原始 笔记.md");
    let added = source.with_file_name("后来添加.md");
    fs::write(&added, "# 新笔记\n").unwrap();
    let scan = scope::scan(&root, local.path(), &config).unwrap();
    assert_eq!(
        browse::summary(
            &root,
            config.clone(),
            Ok(Some(manifest.clone())),
            Some(&scan),
            false
        )
        .status,
        "stale"
    );
    fs::remove_file(added).unwrap();
    fs::write(&source, "# 手改来源\n").unwrap();
    let scan = scope::scan(&root, local.path(), &config).unwrap();
    assert_eq!(
        browse::summary(
            &root,
            config.clone(),
            Ok(Some(manifest.clone())),
            Some(&scan),
            false
        )
        .status,
        "stale"
    );
    let moved = source.with_file_name("移动 笔记.md");
    fs::rename(&source, &moved).unwrap();
    let scan = scope::scan(&root, local.path(), &config).unwrap();
    assert_eq!(
        browse::summary(
            &root,
            config.clone(),
            Ok(Some(manifest.clone())),
            Some(&scan),
            false
        )
        .status,
        "source_missing"
    );
    assert_eq!(
        fs::read_to_string(root.path().join("资料/.quicknote-wiki/INDEX.md")).unwrap(),
        content
    );
    let visible = serde_json::to_value(
        browse::read_page(
            &root,
            &config,
            "INDEX.md",
            Some(&manifest),
            Some(&scan),
            false,
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(visible["content"], content);
    assert!(visible["sources"]
        .as_array()
        .unwrap()
        .iter()
        .any(|source| source["available"] == false));
    fs::rename(&moved, &source).unwrap();
    fs::remove_file(&source).unwrap();
    let scan = scope::scan(&root, local.path(), &config).unwrap();
    assert_eq!(
        browse::summary(
            &root,
            config.clone(),
            Ok(Some(manifest.clone())),
            Some(&scan),
            false
        )
        .status,
        "source_missing"
    );
    assert!(browse::read_page(
        &root,
        &config,
        "metadata/manifest.json",
        Some(&manifest),
        None,
        false
    )
    .is_err());
}

#[test]
fn wiki_git_conflict_blocks_changes_and_rechecks_stale_after_merge() {
    let repositories = tempfile::tempdir().unwrap();
    let first = repositories.path().join("资料库 A");
    fs::create_dir(&first).unwrap();
    let first = WorkspaceRoot::new(&first).unwrap();
    let first_local = repositories.path().join("local-a");
    let (config, manifest) = fixture(&first, &first_local);
    let page_path = "资料/.quicknote-wiki/INDEX.md";
    let manifest_path = "资料/.quicknote-wiki/metadata/manifest.json";
    let source_path = "资料/原始 笔记.md";
    let clean_manifest = fs::read(first.path().join(manifest_path)).unwrap();

    fn commit(root: &Path, message: &str) {
        git(root, &["add", "--", "."]);
        git(
            root,
            &[
                "-c",
                "user.name=QuickNote test",
                "-c",
                "user.email=fixture@example.invalid",
                "commit",
                "-qm",
                message,
            ],
        );
    }

    git(first.path(), &["init", "-qb", "main"]);
    commit(first.path(), "Publish original Wiki");
    let second = repositories.path().join("资料库 B");
    git(
        repositories.path(),
        &[
            "clone",
            "-q",
            "-c",
            "core.autocrlf=true",
            "--local",
            "--",
            &display_path(first.path()),
            second.to_str().unwrap(),
        ],
    );
    let second = WorkspaceRoot::new(&second).unwrap();
    let second_local = repositories.path().join("local-b");
    let clean = scope::scan(&second, &second_local, &config).unwrap();
    assert_eq!(
        browse::summary(
            &second,
            config.clone(),
            publish::load_manifest(&second, "资料"),
            Some(&clean),
            false,
        )
        .status,
        "fresh"
    );

    let second_page = "# 保留 B 的人工编辑\r\n\r\n原始行尾和中文\r\n";
    let mut divergent_manifest = manifest;
    for (root, page, revision) in [
        (&first, "# 保留 A 的人工编辑\n", "a"),
        (&second, second_page, "b"),
    ] {
        divergent_manifest.source_set_revision = revision.repeat(64);
        fs::write(root.path().join(page_path), page).unwrap();
        fs::write(
            root.path().join(manifest_path),
            serde_json::to_vec_pretty(&divergent_manifest).unwrap(),
        )
        .unwrap();
        if revision == "b" {
            fs::write(root.path().join(source_path), "# B 中已更新的来源\r\n").unwrap();
        }
        commit(root.path(), "Edit Wiki independently");
    }

    git(second.path(), &["fetch", "-q", "origin", "main"]);
    let merge = run_git(
        second.path(),
        &[
            "-c",
            "user.name=QuickNote test",
            "-c",
            "user.email=fixture@example.invalid",
            "merge",
            "--no-edit",
            "FETCH_HEAD",
        ],
        Duration::from_secs(15),
    )
    .unwrap();
    assert!(!merge.success, "divergent Wiki files should conflict");
    let unmerged = run_git(
        second.path(),
        &["ls-files", "-u", "-z"],
        Duration::from_secs(15),
    )
    .unwrap();
    assert!(unmerged.success);
    assert!(unmerged.stdout.contains(manifest_path), "{unmerged:?}");
    assert!(unmerged.stdout.contains(page_path), "{unmerged:?}");
    let conflicted_page = fs::read(second.path().join(page_path)).unwrap();
    let conflicted_manifest = fs::read(second.path().join(manifest_path)).unwrap();

    assert!(second.path().join(".git/MERGE_HEAD").is_file());
    assert!(browse::git_conflicted(&second));
    git(second.path(), &["merge", "--quit"]);
    assert!(!second.path().join(".git/MERGE_HEAD").exists());
    assert!(browse::git_conflicted(&second));
    assert_eq!(
        browse::require_git_ready(&second).unwrap_err().code,
        crate::domain::error::ErrorCode::GitMergeConflict
    );
    assert_eq!(
        fs::read(second.path().join(page_path)).unwrap(),
        conflicted_page
    );
    assert_eq!(
        fs::read(second.path().join(manifest_path)).unwrap(),
        conflicted_manifest
    );

    fs::write(second.path().join(manifest_path), clean_manifest).unwrap();
    fs::write(second.path().join(page_path), second_page).unwrap();
    commit(second.path(), "Resolve Wiki and preserve B's edits");
    browse::require_git_ready(&second).unwrap();
    let updated = scope::scan(&second, &second_local, &config).unwrap();
    assert_eq!(
        browse::summary(
            &second,
            config,
            publish::load_manifest(&second, "资料"),
            Some(&updated),
            false,
        )
        .status,
        "stale"
    );
    assert_eq!(
        fs::read(second.path().join(page_path)).unwrap(),
        second_page.as_bytes()
    );
}

#[test]
fn wiki_git_index_failure_blocks_changes_but_plain_folders_stay_available() {
    let folder = tempfile::tempdir().unwrap();
    let root = WorkspaceRoot::new(folder.path()).unwrap();
    assert!(!browse::git_conflicted(&root));
    browse::require_git_ready(&root).unwrap();

    git(root.path(), &["init", "-q"]);
    assert!(!browse::git_conflicted(&root));
    browse::require_git_ready(&root).unwrap();

    let nested = root.path().join("nested-workspace");
    fs::create_dir(&nested).unwrap();
    let nested = WorkspaceRoot::new(&nested).unwrap();
    browse::require_git_ready(&nested).unwrap();
    fs::write(
        nested.path().join(".git"),
        b"invalid synthetic Git directory",
    )
    .unwrap();
    assert!(browse::git_conflicted(&nested));
    assert!(browse::require_git_ready(&nested).is_err());

    fs::write(
        root.path().join(".git/index"),
        b"invalid synthetic Git index",
    )
    .unwrap();
    assert!(browse::git_conflicted(&root));
    let error = browse::require_git_ready(&root).unwrap_err();
    assert_eq!(
        error.code,
        crate::domain::error::ErrorCode::GitMergeConflict
    );
    assert!(error.message.contains("无法核对工作区的 Git 索引"));
}
