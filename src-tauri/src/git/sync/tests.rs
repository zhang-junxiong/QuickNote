//! Existing sync regression coverage.

use super::changes::detect_conflicts;
use super::changes::parse_status_v2;
use super::clone_repository;
use super::conflict_detail;
use super::execute::commit_message;
use super::execute::stage_reviewed_paths;
use super::execute::verified_index_tree;
use super::has_head;
use super::is_repository;
use super::preview;
use super::preview::local_head;
use super::preview::observed_remote_head;
use super::preview::prepare_preview;
use super::remote_file_for_resolution;
use super::remote_info;
use super::repository::git_show_bytes;
use super::require_conflict_revision;
use super::reviewed_resolution;
use super::validate_branch;
use super::validate_remote_url;
use super::validate_sync_remote_url;
use super::Resolution;
use super::Resolutions;
use super::SyncOptions;
use super::SYNC_COMMIT_PREFIX;
use crate::domain::dto::SyncChange;
use crate::domain::dto::SyncPreview;
use crate::domain::dto::SyncResult;
use crate::domain::error::AppError;
use crate::domain::error::ErrorCode;
use crate::filesystem::paths::display_path;
use crate::git::auth::GitAuth;
use crate::git::payload;
use crate::git::payload::is_blocked_path;
use crate::git::review_index;
use crate::git::runner;
use std::collections::BTreeSet;
use std::path::Path;
use std::time::Duration;

fn execute_confirmed(
    root: &Path,
    options: &SyncOptions,
    resolutions: &Resolutions,
    cancel: &AtomicBool,
    auth: Option<&GitAuth>,
    expected_revision: Option<&str>,
) -> Result<SyncResult, AppError> {
    super::execute_confirmed(
        root,
        options,
        resolutions,
        cancel,
        auth,
        expected_revision,
        |_, _, _| panic!("unexpected initial pull"),
    )
}

#[test]
fn validates_remote_urls() {
    assert!(validate_remote_url("https://gitee.com/owner/notes").is_ok());
    assert!(validate_remote_url("https://gitee.com/owner/notes.git").is_ok());
    assert!(validate_remote_url("http://gitee.com/owner/notes").is_err());
    assert!(validate_remote_url("https://token@gitee.com/owner/notes").is_err());
    assert!(validate_remote_url("https://github.com/owner/notes").is_err());
    assert!(validate_remote_url("https://gitee.com/owner").is_err());
    assert!(validate_remote_url("ssh://git@gitee.com/owner/notes").is_err());
}

#[test]
fn validates_sync_remote_urls() {
    assert!(validate_sync_remote_url("https://gitee.com/owner/notes").is_ok());
    assert!(validate_sync_remote_url("https://github.com/owner/notes.git").is_ok());
    assert!(validate_sync_remote_url("https://token@github.com/owner/notes").is_err());
    assert!(validate_sync_remote_url("https://github.com/owner").is_err());
    assert!(validate_sync_remote_url("http://github.com/owner/notes").is_err());
    assert!(validate_sync_remote_url("https://example.com/owner/notes").is_err());
    assert!(validate_sync_remote_url("http://127.0.0.1:18924/owner/notes.git").is_ok());
    assert!(
        validate_sync_remote_url("http://127.0.0.1:18924/owner/notes.git?token=fixture").is_err()
    );
    assert!(validate_sync_remote_url("http://127.0.0.1:18924@10.0.0.8/owner/notes").is_err());
}

#[test]
fn validates_branches() {
    assert!(validate_branch("main").is_ok());
    assert!(validate_branch("feature/sync-v2").is_ok());
    assert!(validate_branch("").is_err());
    assert!(validate_branch("../evil").is_err());
    assert!(validate_branch("bad branch").is_err());
    assert!(validate_branch("refs.lock").is_err());
}

#[test]
fn parses_status_v2_entries() {
    let output = "1 .M N... 100644 100644 100644 abc abc note.md\0? Inbox/new.md\0";
    let parsed = parse_status_v2(output);
    assert_eq!(parsed.len(), 2);
    assert_eq!(parsed[0].path, "note.md");
    assert_eq!(parsed[0].kind, "modified");
    assert_eq!(parsed[1].kind, "added");
}

#[test]
fn parses_rename_in_status_v2() {
    let output = "2 R. N... 100644 100644 100644 abc abc R100 new.md\0old.md\0";
    let parsed = parse_status_v2(output);
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0].kind, "renamed");
    assert_eq!(parsed[0].path, "new.md");
    assert_eq!(parsed[0].old_path.as_deref(), Some("old.md"));
}

#[test]
fn blocks_sensitive_paths() {
    assert!(is_blocked_path(".env"));
    assert!(is_blocked_path("Inbox/.env"));
    assert!(is_blocked_path("logs/app.log"));
    assert!(is_blocked_path(".quicknote/cache.json"));
    assert!(is_blocked_path("token.key"));
    assert!(is_blocked_path("Inbox/unlock.KEYX"));
    assert!(is_blocked_path("notes.md.tmp"));
    assert!(!is_blocked_path("Inbox/note.md"));
    assert!(!is_blocked_path("assets/images/a.png"));
}

#[test]
fn detects_conflicts_and_honours_resolutions() {
    let local = vec![SyncChange {
        path: "note.md".to_string(),
        kind: "modified".to_string(),
        direction: "local-to-remote".to_string(),
        is_binary: false,
        old_path: None,
    }];
    let remote = vec![SyncChange {
        path: "note.md".to_string(),
        kind: "modified".to_string(),
        direction: "remote-to-local".to_string(),
        is_binary: false,
        old_path: None,
    }];
    assert_eq!(
        detect_conflicts(&local, &remote, &Resolutions::new()).len(),
        1
    );
    let mut resolved = Resolutions::new();
    resolved.insert("note.md".to_string(), Resolution::Local);
    assert_eq!(detect_conflicts(&local, &remote, &resolved).len(), 0);
}

#[test]
fn commit_message_has_no_body() {
    let message = commit_message("HOME-PC");
    assert!(message.starts_with(SYNC_COMMIT_PREFIX));
    assert!(message.contains("HOME-PC"));
    assert!(!message.contains("笔记正文"));
}

use std::fs;
use std::sync::atomic::AtomicBool;

fn test_git() -> bool {
    runner::run_git(
        &std::env::temp_dir(),
        &["--version"],
        Duration::from_secs(5),
    )
    .map(|output| output.success)
    .unwrap_or(false)
}

fn run(repo: &Path, args: &[&str]) -> String {
    let output = runner::run_git(repo, args, Duration::from_secs(60)).expect("执行 Git");
    assert!(output.success, "Git {args:?} 失败：{}", output.stderr);
    output.stdout.trim().to_string()
}

fn init_repo(path: &Path) {
    fs::create_dir_all(path).expect("创建仓库目录");
    run(path, &["init", "-b", "main"]);
    run(path, &["config", "user.name", "QuickNote Test"]);
    run(path, &["config", "user.email", "quicknote@test.local"]);
}

fn init_bare(path: &Path) {
    let parent = path.parent().expect("bare 父目录");
    let path_text = display_path(path);
    run(
        parent,
        &["init", "--bare", "--initial-branch=main", &path_text],
    );
}

fn clone_work(remote: &Path, target: &Path) {
    let parent = target.parent().expect("clone 父目录");
    run(
        parent,
        &["clone", &display_path(remote), &display_path(target)],
    );
    run(target, &["config", "user.name", "Remote Device"]);
    run(target, &["config", "user.email", "remote@test.local"]);
}

fn write(path: &Path, content: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("创建父目录");
    }
    fs::write(path, content).expect("写入文件");
}

fn commit_all(repo: &Path, message: &str) {
    run(repo, &["add", "-A"]);
    run(repo, &["commit", "-m", message, "--no-verify"]);
}

fn push_main(repo: &Path) {
    run(repo, &["push", "origin", "main"]);
}

fn options(remote: &Path) -> SyncOptions {
    SyncOptions {
        remote_url: display_path(remote),
        branch: "main".to_string(),
        device: "TEST-PC".to_string(),
        binding_revision: None,
        folders: None,
    }
}

fn do_sync(root: &Path, remote: &Path, resolutions: &Resolutions) -> Result<SyncResult, AppError> {
    let cancel = AtomicBool::new(false);
    let options = options(remote);
    let plan = preview(root, &options, resolutions, None, None)?;
    execute_confirmed(
        root,
        &options,
        resolutions,
        &cancel,
        None,
        plan.revision.as_deref(),
    )
}

fn do_preview(root: &Path, remote: &Path) -> SyncPreview {
    preview(root, &options(remote), &Resolutions::new(), None, None).expect("生成预览")
}

fn bare_file(remote: &Path, path: &str) -> Option<String> {
    let output = runner::run_git(
        remote,
        &[
            "--git-dir",
            &display_path(remote),
            "show",
            &format!("main:{path}"),
        ],
        Duration::from_secs(30),
    )
    .expect("读取 bare 文件");
    output.success.then_some(output.stdout)
}

#[test]
fn first_pull_bootstraps_registered_empty_workspace_and_then_syncs_both_devices() {
    use crate::services::workspace_registry::WorkspaceRegistry;

    assert!(test_git(), "首次拉取回归测试需要 Git");
    let temp = tempfile::tempdir().unwrap();
    let remote = temp.path().join("remote.git");
    init_bare(&remote);
    let source = temp.path().join("first-pc");
    let target = temp.path().join("second-pc");
    let source_app_data = temp.path().join("first-appdata");
    let target_app_data = temp.path().join("second-appdata");
    for path in [&source, &target, &source_app_data, &target_app_data] {
        fs::create_dir(path).unwrap();
    }
    let mut source_registry = WorkspaceRegistry::load(&source_app_data, None).unwrap();
    let source_record = source_registry.add(&source).unwrap();
    let mut target_registry = WorkspaceRegistry::load(&target_app_data, None).unwrap();
    let target_record = target_registry.add(&target).unwrap();
    assert_ne!(source_record.lineage_id, target_record.lineage_id);

    write(&source.join("Inbox/电脑一.md"), "# 第一台\n");
    let original_push = do_sync(&source, &remote, &Resolutions::new()).unwrap();
    assert!(original_push.pushed);
    let mut other_branch = options(&remote);
    other_branch.branch = "missing-branch".into();
    let missing = preview(&target, &other_branch, &Resolutions::new(), None, None).unwrap();
    assert!(!missing.can_auto_sync && !missing.initial_pull);
    assert!(missing
        .warnings
        .iter()
        .any(|warning| warning.contains("missing-branch")));

    let old_marker = fs::read(target.join(payload::IDENTITY_PATH)).unwrap();
    let unrelated_stage = target.join(".quicknote-first-pull-unrelated");
    fs::create_dir(&unrelated_stage).unwrap();
    assert!(!do_preview(&target, &remote).can_auto_sync);
    fs::remove_dir(unrelated_stage).unwrap();
    let plan = do_preview(&target, &remote);
    assert!(plan.initial_pull && plan.can_auto_sync);
    assert!(plan.local_changes.is_empty());
    assert!(plan
        .remote_changes
        .iter()
        .any(|c| c.path == "Inbox/电脑一.md"));
    assert!(!target.join(".git").exists());
    assert_eq!(
        fs::read(target.join(payload::IDENTITY_PATH)).unwrap(),
        old_marker
    );

    // A private or ignored file is still a local file. Never treat it as empty.
    write(&target.join("local.tmp"), "do not remove\n");
    assert!(!do_preview(&target, &remote).can_auto_sync);
    let decline = super::execute_confirmed(
        &target,
        &options(&remote),
        &Resolutions::new(),
        &AtomicBool::new(false),
        None,
        plan.revision.as_deref(),
        |_, _, _| panic!("unreviewed local change"),
    )
    .unwrap_err();
    assert_eq!(decline.code, ErrorCode::GitMergeConflict);
    assert_eq!(
        fs::read_to_string(target.join("local.tmp")).unwrap(),
        "do not remove\n"
    );
    fs::remove_file(target.join("local.tmp")).unwrap();

    use crate::services::note_files;
    let external = temp.path().join("附件 (1)#.pdf");
    let sheet = temp.path().join("数据表.xlsx");
    fs::write(&external, b"%PDF synthetic document").unwrap();
    fs::write(&sheet, b"PK\x03\x04 synthetic workbook").unwrap();
    let scope = crate::filesystem::paths::WorkspaceRoot::new(&source).unwrap();
    let selected = [external, sheet];
    let files = note_files::preview(&scope, "Inbox/电脑一.md", &selected, None).unwrap();
    assert!(!source.join(&files.files[0].relative_path).exists());
    note_files::apply(&scope, "Inbox/电脑一.md", &selected, None, &files).unwrap();
    let text = format!(
        "# 远端更新\n{}\n{}\n",
        files.files[0].markdown, files.files[1].markdown
    );
    write(&source.join("Inbox/电脑一.md"), &text);
    do_sync(&source, &remote, &Resolutions::new()).unwrap();
    assert!(super::execute_confirmed(
        &target,
        &options(&remote),
        &Resolutions::new(),
        &AtomicBool::new(false),
        None,
        plan.revision.as_deref(),
        |_, _, _| panic!("unreviewed remote change"),
    )
    .is_err());
    assert!(!target.join(".git").exists());

    let plan = do_preview(&target, &remote);
    let pinned_head = local_head(&source);
    let result = super::execute_confirmed(
        &target,
        &options(&remote),
        &Resolutions::new(),
        &AtomicBool::new(false),
        None,
        plan.revision.as_deref(),
        |staged, identity, marker| {
            assert_eq!(staged.parent(), Some(target.as_path()));
            target_registry.install_initial_sync(
                &target_record.id,
                &target,
                staged,
                identity,
                marker,
            )
        },
    )
    .unwrap();
    assert!(result.success && !result.committed && !result.pushed);
    assert_eq!(
        fs::read_to_string(target.join("Inbox/电脑一.md")).unwrap(),
        text
    );
    assert_eq!(
        fs::read(target.join(&files.files[0].relative_path)).unwrap(),
        b"%PDF synthetic document"
    );
    assert_eq!(
        fs::read(target.join(&files.files[1].relative_path)).unwrap(),
        b"PK\x03\x04 synthetic workbook"
    );
    assert_eq!(local_head(&target), pinned_head);
    assert_eq!(observed_remote_head(&target, "main"), pinned_head);
    assert_eq!(
        pinned_head.as_deref(),
        Some(run(&remote, &["rev-parse", "refs/heads/main"]).as_str())
    );
    assert_eq!(
        fs::read(target.join(payload::IDENTITY_PATH)).unwrap(),
        fs::read(source.join(payload::IDENTITY_PATH)).unwrap()
    );
    let mut reloaded = WorkspaceRegistry::load(&target_app_data, None).unwrap();
    let verified = reloaded.verify_and_upgrade(&target_record.id).unwrap();
    assert_eq!(verified.id, target_record.id);
    assert_eq!(verified.lineage_id, source_record.lineage_id);

    write(&target.join("Inbox/电脑二.md"), "# 第二台\n");
    assert!(
        do_sync(&target, &remote, &Resolutions::new())
            .unwrap()
            .pushed
    );
    assert!(
        do_sync(&source, &remote, &Resolutions::new())
            .unwrap()
            .merged
    );
    assert_eq!(
        fs::read_to_string(source.join("Inbox/电脑二.md")).unwrap(),
        "# 第二台\n"
    );
    write(&source.join("Inbox/电脑一.md"), "# 第一台再次更新\n");
    assert!(
        do_sync(&source, &remote, &Resolutions::new())
            .unwrap()
            .pushed
    );
    assert!(
        do_sync(&target, &remote, &Resolutions::new())
            .unwrap()
            .merged
    );
    assert_eq!(
        fs::read_to_string(target.join("Inbox/电脑一.md")).unwrap(),
        "# 第一台再次更新\n"
    );
}

#[test]
fn sync_initializes_and_pushes_local_notes() {
    if !test_git() {
        eprintln!("Git 不可用，跳过");
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let root = temp.path().join("local");
    init_bare(&remote);
    fs::create_dir_all(&root).expect("本地目录");
    write(&root.join("Inbox/a.md"), "# A\n");
    write(&root.join(".env"), "SECRET=1\n");
    write(
        &root.join("node_modules/example/README.md"),
        "local fixture\n",
    );

    let result = do_sync(&root, &remote, &Resolutions::new()).expect("首次同步");
    assert!(result.success && result.initialized && result.pushed);
    assert_eq!(bare_file(&remote, "Inbox/a.md").as_deref(), Some("# A\n"));
    assert!(bare_file(&remote, ".env").is_none());
    assert!(root.join(".env").exists());
    assert!(bare_file(&remote, "node_modules/example/README.md").is_none());
    assert!(root.join("node_modules/example/README.md").exists());

    let second = do_sync(&root, &remote, &Resolutions::new()).expect("重复同步");
    assert!(!second.committed && !second.pushed);
    assert!(second.message.contains("已是最新"));
}

#[test]
fn stale_remote_preview_stops_before_staging_and_requires_fresh_confirmation() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("base.md"), "base\n");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);
    clone_work(&remote, &root);
    write(&root.join("local.md"), "local\n");
    let before = local_head(&root);
    let reviewed = do_preview(&root, &remote);
    write(&work.join("remote.md"), "remote\n");
    commit_all(&work, "new remote revision");
    push_main(&work);

    let error = execute_confirmed(
        &root,
        &options(&remote),
        &Resolutions::new(),
        &AtomicBool::new(false),
        None,
        reviewed.revision.as_deref(),
    )
    .expect_err("旧预览必须停止");
    assert_eq!(error.code, ErrorCode::GitMergeConflict);
    assert_eq!(local_head(&root), before);
    assert_eq!(run(&root, &["diff", "--cached", "--name-only"]), "");
    assert_eq!(
        fs::read_to_string(root.join("local.md")).unwrap(),
        "local\n"
    );
    assert!(bare_file(&remote, "local.md").is_none());
    let before_edit = do_preview(&root, &remote);
    write(
        &root.join("local.md"),
        "local changed while confirmation was open\n",
    );
    assert!(execute_confirmed(
        &root,
        &options(&remote),
        &Resolutions::new(),
        &AtomicBool::new(false),
        None,
        before_edit.revision.as_deref()
    )
    .is_err());
    assert_eq!(local_head(&root), before);
    assert!(do_sync(&root, &remote, &Resolutions::new()).unwrap().pushed);
    assert!(root.join("remote.md").exists());
}

#[test]
fn staged_same_path_race_is_rejected_even_after_worktree_bytes_return_to_approval() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("notes");
    let remote = temp.path().join("remote.git");
    init_bare(&remote);
    init_repo(&root);
    write(&root.join("note.md"), "first approved base\n");
    commit_all(&root, "base");
    write(
        &root.join("already-staged.md"),
        "preserve previous staging\n",
    );
    run(&root, &["add", "--", "already-staged.md"]);
    write(&root.join("note.md"), "reviewed bytes\n");
    let (_, approved) = prepare_preview(
        &root,
        &options(&remote),
        &Resolutions::new(),
        None,
        None,
        false,
    )
    .unwrap();
    let approved = approved.unwrap();
    let original_index = fs::read(root.join(".git/index")).unwrap();
    let original_head = local_head(&root);
    let index = review_index::PrivateIndex::reserve(&root, &approved.index).unwrap();
    review_index::verify_worktree(&root, &approved.files).unwrap();
    // The external editor saves after the precheck. Git sees only this version
    // while staging. Restore the approved bytes to defeat a worktree-only recheck.
    write(&root.join("note.md"), "unapproved bytes left temporarily\n");
    stage_reviewed_paths(&root, &index.path, &approved).unwrap();
    write(&root.join("note.md"), "reviewed bytes\n");
    let error = verified_index_tree(&root, &index.path, &approved, false).unwrap_err();
    assert_eq!(error.code, ErrorCode::GitMergeConflict);
    assert!(error.message.contains("原始字节"));
    drop(index);
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), original_index);
    assert_eq!(local_head(&root), original_head);
    assert_eq!(
        fs::read_to_string(root.join("note.md")).unwrap(),
        "reviewed bytes\n"
    );
    assert_eq!(
        run(&root, &["diff", "--cached", "--name-only"]),
        "already-staged.md"
    );
    assert!(bare_file(&remote, "note.md").is_none());
}

#[test]
fn git_text_conversion_fails_closed_on_unreviewed_blob_bytes() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("notes");
    let remote = temp.path().join("remote.git");
    init_bare(&remote);
    init_repo(&root);
    write(&root.join(".gitattributes"), "*.md text eol=lf\n");
    write(&root.join("note.md"), "base\n");
    commit_all(&root, "base");
    let raw = b"approved CRLF bytes\r\n";
    fs::write(root.join("note.md"), raw).unwrap();
    let preview = do_preview(&root, &remote);
    let baseline = fs::read(root.join(".git/index")).unwrap();
    let head = local_head(&root);
    let error = execute_confirmed(
        &root,
        &options(&remote),
        &Resolutions::new(),
        &AtomicBool::new(false),
        None,
        preview.revision.as_deref(),
    )
    .unwrap_err();
    assert_eq!(error.code, ErrorCode::GitMergeConflict);
    assert!(error.message.contains("原始字节"));
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), baseline);
    assert_eq!(fs::read(root.join("note.md")).unwrap(), raw);
    assert_eq!(local_head(&root), head);
    assert!(bare_file(&remote, "note.md").is_none());
}

#[test]
fn hardlink_to_outside_file_cannot_be_authorized_for_sync() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("notes");
    let remote = temp.path().join("remote.git");
    let outside = temp.path().join("outside.md");
    init_bare(&remote);
    fs::create_dir(&root).unwrap();
    write(&outside, "fixture outside workspace\n");
    fs::hard_link(&outside, root.join("linked.md")).expect("real same-volume hardlink fixture");
    let error = preview(&root, &options(&remote), &Resolutions::new(), None, None).unwrap_err();
    assert_eq!(error.code, ErrorCode::InvalidPath);
    assert!(!root.join(".git").exists());
    assert!(bare_file(&remote, "linked.md").is_none());
    assert_eq!(
        fs::read_to_string(&outside).unwrap(),
        "fixture outside workspace\n"
    );
}

#[test]
fn explicit_binding_never_uses_or_rewrites_another_origin_or_pushurl() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("bound.git");
    let other = temp.path().join("other.git");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_bare(&other);
    init_repo(&root);
    let other_url = display_path(&other);
    run(&root, &["remote", "add", "origin", &other_url]);
    run(&root, &["config", "remote.origin.pushurl", &other_url]);
    write(&root.join("note.md"), "only the bound remote\n");

    assert!(do_sync(&root, &remote, &Resolutions::new()).unwrap().pushed);
    assert_eq!(run(&root, &["config", "remote.origin.url"]), other_url);
    assert_eq!(run(&root, &["config", "remote.origin.pushurl"]), other_url);
    assert!(bare_file(&remote, "note.md").is_some());
    assert!(bare_file(&other, "note.md").is_none());
}

#[test]
fn protected_staged_path_and_removed_secret_in_pending_history_fail_closed() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&root);
    write(&root.join("note.md"), "safe fixture\n");
    commit_all(&root, "base");
    write(&root.join(".env.fixture"), "synthetic prohibited path\n");
    run(&root, &["add", "--", ".env.fixture"]);
    let before = local_head(&root);
    let result = preview(&root, &options(&remote), &Resolutions::new(), None, None);
    assert_eq!(result.unwrap_err().code, ErrorCode::GitMergeConflict);
    assert_eq!(local_head(&root), before);
    assert_eq!(
        run(&root, &["diff", "--cached", "--name-only"]),
        ".env.fixture"
    );
    run(&root, &["restore", "--staged", "--", ".env.fixture"]);
    fs::remove_file(root.join(".env.fixture")).unwrap();

    const SYNTHETIC: &str = "access_token=QUICKNOTE_SYNTHETIC_CREDENTIAL_SENTINEL";
    write(&root.join("note.md"), SYNTHETIC);
    commit_all(&root, "synthetic secret fixture only");
    write(&root.join("note.md"), "safe again\n");
    commit_all(&root, "remove synthetic marker");
    let error = preview(&root, &options(&remote), &Resolutions::new(), None, None).unwrap_err();
    assert_eq!(error.code, ErrorCode::GitMergeConflict);
    assert!(!format!("{error:?}").contains(SYNTHETIC));
    assert!(bare_file(&remote, "note.md").is_none());
}

#[test]
fn shares_lineage_from_legacy_ignore_without_sharing_nested_private_state() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&root);
    write(&root.join(".gitignore"), ".quicknote/\n");
    let identity = r#"{"schemaVersion":1,"workspaceLineageId":"fixture-lineage"}"#;
    write(&root.join(payload::IDENTITY_PATH), identity);
    write(
        &root.join(".quicknote/private.json"),
        "fixture private state",
    );
    write(
        &root.join("project/.quicknote/cache.json"),
        "nested fixture private state",
    );
    write(&root.join("project/.quicknote-wiki/INDEX.md"), "# Wiki\n");
    write(
        &root.join("project/.quicknote-wiki/metadata/local-cache.json"),
        "private wiki fixture",
    );

    assert!(do_sync(&root, &remote, &Resolutions::new()).unwrap().pushed);
    assert_eq!(
        bare_file(&remote, payload::IDENTITY_PATH).as_deref(),
        Some(identity)
    );
    assert!(bare_file(&remote, "project/.quicknote-wiki/INDEX.md").is_some());
    for path in [
        ".quicknote/private.json",
        "project/.quicknote/cache.json",
        "project/.quicknote-wiki/metadata/local-cache.json",
    ] {
        assert!(bare_file(&remote, path).is_none());
        assert!(root.join(path).is_file());
    }
}

#[test]
fn published_wiki_and_revision_metadata_round_trip_between_local_clones() {
    use crate::domain::dto::WorkspaceRecordDto;
    use crate::filesystem::paths::WorkspaceRoot;
    use crate::services::wiki_model::{ReviewDecision, ScopeRules};
    use crate::services::{wiki_publish, wiki_scope, workspace_registry};

    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let root = temp.path().join("local");
    let other = temp.path().join("clone");
    let local = temp.path().join("appdata-a");
    init_bare(&remote);
    fs::create_dir(&root).unwrap();
    write(
        &root.join("来源目录/原稿.md"),
        "# 跨机 Wiki 夹具\n\n合成内容。\n",
    );
    let a: WorkspaceRecordDto = workspace_registry::WorkspaceRegistry::load(&local, None)
        .unwrap()
        .add(&root)
        .unwrap();
    let root_capability = WorkspaceRoot::new(&root).unwrap();
    let wiki_local = local.join("local-wiki");
    let config = wiki_scope::configure(
        &root_capability,
        &wiki_local,
        "来源目录",
        ScopeRules::default(),
    )
    .unwrap();
    let scan = wiki_scope::scan(&root_capability, &wiki_local, &config).unwrap();
    let batch = wiki_publish::preview(
        &root_capability,
        &wiki_local,
        &config,
        &scan,
        wiki_scope::generate(&config, &scan),
    )
    .unwrap();
    let decisions = batch
        .entries
        .into_iter()
        .map(|entry| ReviewDecision {
            relative_path: entry.relative_path,
            action: "accept".into(),
            content: None,
        })
        .collect();
    let manifest = wiki_publish::publish(
        &root_capability,
        &wiki_local,
        &config,
        &scan,
        &batch.batch_id,
        &batch.review_revision,
        decisions,
    )
    .unwrap();
    write(
        &root.join(".quicknote/private.json"),
        "fixture private local data",
    );

    assert!(do_sync(&root, &remote, &Resolutions::new()).unwrap().pushed);
    clone_repository(
        temp.path(),
        &display_path(&remote),
        &other,
        Some("main"),
        None,
    )
    .unwrap();
    let b: WorkspaceRecordDto =
        workspace_registry::WorkspaceRegistry::load(&temp.path().join("appdata-b"), None)
            .unwrap()
            .add(&other)
            .unwrap();
    let cloned = WorkspaceRoot::new(&other).unwrap();
    let published = wiki_publish::load_manifest(&cloned, "来源目录")
        .unwrap()
        .unwrap();
    assert_ne!(a.id, b.id);
    assert_eq!(a.lineage_id, b.lineage_id);
    assert_eq!(published.release_revision, manifest.release_revision);
    assert_eq!(wiki_publish::history(&cloned, &config).unwrap().len(), 1);
    assert!(other.join("来源目录/.quicknote-wiki/INDEX.md").is_file());
    assert!(!other.join(".quicknote/private.json").exists());

    run(&other, &["config", "user.name", "Synthetic Device B"]);
    run(&other, &["config", "user.email", "fixture@test.local"]);
    write(
        &other.join(payload::IDENTITY_PATH),
        r#"{"schemaVersion":1,"workspaceLineageId":"different-fixture"}"#,
    );
    commit_all(&other, "remote replaces workspace identity");
    push_main(&other);
    let confirmed_remote = observed_remote_head(&root, "main").expect("首次推送记录远端");
    assert_eq!(
        preview(&root, &options(&remote), &Resolutions::new(), None, None)
            .unwrap_err()
            .code,
        ErrorCode::GitMergeConflict
    );
    assert_eq!(
        observed_remote_head(&root, "main").as_deref(),
        Some(confirmed_remote.as_str())
    );
    assert_eq!(
        payload::lineage(&fs::read(root.join(payload::IDENTITY_PATH)).unwrap()).unwrap(),
        a.lineage_id.unwrap()
    );
}

#[test]
fn refuses_repository_filter_configuration_before_preview() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&root);
    run(
        &root,
        &[
            "config",
            "filter.external.clean",
            "fixture-not-an-executable",
        ],
    );
    assert!(preview(&root, &options(&remote), &Resolutions::new(), None, None).is_err());
    assert!(!has_head(&root));
}

#[test]
fn sync_pulls_remote_and_merges_different_files() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("Inbox/base.md"), "# base\n");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);

    clone_work(&remote, &root);
    write(&root.join("Inbox/local.md"), "local\n");
    write(&work.join("Inbox/remote.md"), "remote\n");
    commit_all(&work, "remote update");
    push_main(&work);

    let result = do_sync(&root, &remote, &Resolutions::new()).expect("同步");
    assert!(result.success && result.merged);
    assert_eq!(
        bare_file(&remote, "Inbox/local.md").as_deref(),
        Some("local\n")
    );
    assert!(root.join("Inbox/remote.md").exists());
}

#[test]
fn sync_propagates_remote_delete_and_local_delete() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("Inbox/gone.md"), "# gone\n");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);

    clone_work(&remote, &root);
    fs::remove_file(root.join("Inbox/gone.md")).expect("本地删除");
    let local_result = do_sync(&root, &remote, &Resolutions::new()).expect("本地删除同步");
    assert!(local_result.success);
    assert!(bare_file(&remote, "Inbox/gone.md").is_none());

    let work2 = temp.path().join("work2");
    clone_work(&remote, &work2);
    write(&work2.join("Inbox/remote-delete.md"), "x\n");
    commit_all(&work2, "add file");
    push_main(&work2);
    let _ = do_sync(&root, &remote, &Resolutions::new()).expect("拉取新增");
    assert!(root.join("Inbox/remote-delete.md").exists());
    fs::remove_file(work2.join("Inbox/remote-delete.md")).expect("远端删除");
    commit_all(&work2, "remote delete");
    push_main(&work2);
    let pull = do_sync(&root, &remote, &Resolutions::new()).expect("拉取删除");
    assert!(pull.success);
    assert!(!root.join("Inbox/remote-delete.md").exists());
}

#[test]
fn same_file_conflict_blocks_and_preserves_local_data() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("Inbox/conflict.md"), "# base\n");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);

    clone_work(&remote, &root);
    write(&root.join("Inbox/conflict.md"), "# local edit\n");
    write(&work.join("Inbox/conflict.md"), "# remote edit\n");
    commit_all(&work, "remote edit");
    push_main(&work);

    let preview = do_preview(&root, &remote);
    assert_eq!(preview.conflicts.len(), 1);
    assert!(!preview.can_auto_sync);
    let error = do_sync(&root, &remote, &Resolutions::new()).expect_err("必须阻止冲突");
    assert_eq!(error.code, ErrorCode::GitMergeConflict);
    assert_eq!(
        fs::read_to_string(root.join("Inbox/conflict.md")).expect("读取本地"),
        "# local edit\n"
    );
}

#[test]
fn local_win_resolution_merges_and_pushes() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("Inbox/conflict.md"), "# base\n");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);
    clone_work(&remote, &root);
    write(&root.join("Inbox/conflict.md"), "# local wins\n");
    write(&work.join("Inbox/conflict.md"), "# remote edit\n");
    commit_all(&work, "remote edit");
    push_main(&work);

    let mut resolutions = Resolutions::new();
    do_preview(&root, &remote);
    resolutions.insert(
        "Inbox/conflict.md".to_string(),
        reviewed_resolution(&root, "main", "Inbox/conflict.md").expect("已审阅"),
    );
    let result = do_sync(&root, &remote, &resolutions).expect("按本地版本解决");
    assert!(result.success);
    assert_eq!(
        bare_file(&remote, "Inbox/conflict.md").as_deref(),
        Some("# local wins\n")
    );
}

#[test]
fn mixed_save_both_resolutions_merge_and_sync_again() {
    assert_mixed_save_both(true);
}

#[test]
fn mixed_save_both_resolutions_restore_indexed_deletion() {
    assert_mixed_save_both(false);
}

fn assert_mixed_save_both(expect_rename: bool) {
    assert!(test_git(), "此回归需要实际 Git");
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("peer");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);

    let text = "Inbox/conflict.md";
    let deleted = "Inbox/delete-modify.md";
    let binary = "Attachments/conflict.bin";
    let base_deleted = "# A synthetic delete-vs-modify fixture\n";
    let variant_deleted = if expect_rename {
        format!("{base_deleted}\nRemote synthetic version.\n")
    } else {
        "# Completely rewritten by the other device\n\nZero shared lines.\n".to_string()
    };
    write(&work.join(text), "# Base text\n");
    write(&work.join(deleted), base_deleted);
    write(&work.join(binary), "\0\x01\x02");
    commit_all(&work, "base");
    let base = run(&work, &["rev-parse", "HEAD"]);
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);
    clone_work(&remote, &root);

    write(&root.join(text), "# Local text edit\n");
    fs::remove_file(root.join(deleted)).expect("删除本地合成笔记");
    write(&root.join(binary), "\0\x56\x15\x03");
    write(&work.join(text), "# Peer text edit\n");
    write(&work.join(deleted), &variant_deleted);
    write(&work.join(binary), "\0\x48\x78");
    commit_all(&work, "peer modifies the three files");
    let peer = run(&work, &["rev-parse", "HEAD"]);
    push_main(&work);

    let initial = do_preview(&root, &remote);
    assert_eq!(
        initial
            .conflicts
            .iter()
            .map(|change| change.path.as_str())
            .collect::<BTreeSet<_>>(),
        BTreeSet::from([text, deleted, binary])
    );
    assert!(initial
        .conflicts
        .iter()
        .any(|change| change.path == binary && change.is_binary));
    assert!(!initial.can_auto_sync);
    let originals = [text, deleted, binary].map(|relative| fs::read(root.join(relative)).ok());
    let mut resolutions = Resolutions::new();
    let mut copies = Vec::new();
    for (relative, copy) in [
        (text, "Inbox/conflict (远端副本).md"),
        (deleted, "Inbox/delete-modify (远端副本).md"),
        (binary, "Attachments/conflict (远端副本).bin"),
    ] {
        let detail = conflict_detail(&root, "main", relative, None).expect("查看冲突详情");
        require_conflict_revision(&root, "main", relative, detail.revision.as_deref(), None)
            .expect("确认当前冲突版本");
        let bytes = remote_file_for_resolution(&root, "main", relative)
            .expect("读取远端内容")
            .expect("远端内容存在");
        fs::write(root.join(copy), &bytes).expect("保留远端副本");
        copies.push((copy, bytes));
        resolutions.insert(
            relative.to_string(),
            reviewed_resolution(&root, "main", relative).expect("记录已审阅的冲突"),
        );
    }

    let results = do_sync(&root, &remote, &resolutions).expect("应可同步三类已审阅冲突");
    assert!(results.success && results.merged && results.pushed);
    let merge = run(&root, &["rev-parse", "HEAD"]);
    let local = run(&root, &["rev-parse", "HEAD^1"]);
    assert_eq!(
        run(&root, &["show", "-s", "--format=%P", "HEAD"]),
        format!("{local} {peer}")
    );
    assert_eq!(run(&root, &["show", "-s", "--format=%P", &local]), base);
    let local_changes = run(
        &root,
        &["diff", "--name-status", "--find-renames", &base, &local],
    );
    assert_eq!(
        local_changes
            .lines()
            .any(|line| line.starts_with('R') && line.contains(deleted)),
        expect_rename,
    );
    assert_eq!(run(&remote, &["rev-parse", "main"]), merge);
    assert!(!root.join(".git/MERGE_HEAD").exists());
    assert_eq!(run(&root, &["status", "--porcelain"]), "");
    for (relative, bytes) in [text, deleted, binary].into_iter().zip(originals) {
        assert_eq!(fs::read(root.join(relative)).ok(), bytes, "{relative}");
        assert_eq!(
            git_show_bytes(&remote, "main", relative).expect("读取远端树"),
            bytes,
            "{relative}"
        );
    }
    for (copy, bytes) in copies {
        assert_eq!(fs::read(root.join(copy)).expect("读取远端副本"), bytes);
        assert_eq!(
            git_show_bytes(&remote, "main", copy).expect("读取远端副本对象"),
            Some(bytes)
        );
    }

    let settled = do_preview(&root, &remote);
    assert!(settled.can_auto_sync && settled.conflicts.is_empty());
    assert_eq!((settled.ahead, settled.behind), (0, 0));
    run(&work, &["pull", "--ff-only", "origin", "main"]);
    write(&work.join("Inbox/next.md"), "# 下一次正常同步\n");
    commit_all(&work, "next peer update");
    push_main(&work);
    let next = do_sync(&root, &remote, &Resolutions::new()).expect("下一次同步");
    assert!(next.success);
    assert_eq!(
        run(&root, &["rev-parse", "HEAD"]),
        run(&remote, &["rev-parse", "main"])
    );
    assert_eq!(
        fs::read_to_string(root.join("Inbox/next.md")).expect("读取下一次同步"),
        "# 下一次正常同步\n"
    );
    assert!(!root.join(".git/MERGE_HEAD").exists());
}

#[test]
fn vault_plaintext_and_earlier_impostor_commits_are_not_pushed() {
    use crate::services::vault::VAULT_FILE;

    assert!(test_git());
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("local");
    let remote = temp.path().join("remote.git");
    init_bare(&remote);
    init_repo(&root);
    write(
        &root.join(VAULT_FILE),
        "synthetic plaintext hidden under reserved name",
    );
    let error = do_sync(&root, &remote, &Resolutions::new()).unwrap_err();
    assert!(error.message.contains("保险库"));
    commit_all(&root, "bad vault");
    fs::remove_file(root.join(VAULT_FILE)).unwrap();
    write(&root.join("ordinary.md"), "# Legitimate");
    commit_all(&root, "drop bad vault");
    let error = do_sync(&root, &remote, &Resolutions::new()).unwrap_err();
    assert!(error.message.contains("保险库"));
    assert!(local_head(&remote).is_none());
}

#[test]
fn binary_conflict_is_flagged() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("assets/a.png"), "base");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);
    clone_work(&remote, &root);
    write(&root.join("assets/a.png"), "local-binary");
    write(&work.join("assets/a.png"), "remote-binary");
    commit_all(&work, "remote binary");
    push_main(&work);

    let preview = do_preview(&root, &remote);
    assert_eq!(preview.conflicts.len(), 1);
    assert!(preview.conflicts[0].is_binary);
}

#[test]
fn sensitive_and_untracked_files_are_preserved_but_not_synced() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&root);
    write(&root.join("Inbox/note.md"), "# note\n");
    write(&root.join(".env"), "TOKEN=secret\n");
    write(&root.join("app.log"), "log\n");
    write(&root.join("draft.tmp"), "tmp\n");

    let result = do_sync(&root, &remote, &Resolutions::new()).expect("同步");
    assert!(result.success);
    assert!(bare_file(&remote, "Inbox/note.md").is_some());
    assert!(bare_file(&remote, ".env").is_none());
    assert!(bare_file(&remote, "app.log").is_none());
    assert!(bare_file(&remote, "draft.tmp").is_none());
    assert!(root.join(".env").exists());
}

#[test]
fn refuses_merge_in_progress() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&root);
    std::fs::create_dir_all(root.join(".git")).expect("git dir");
    write(&root.join(".git/MERGE_HEAD"), "deadbeef\n");
    write(&root.join("Inbox/note.md"), "# note\n");
    let preview = do_preview(&root, &remote);
    assert!(!preview.can_auto_sync);
    assert!(do_sync(&root, &remote, &Resolutions::new()).is_err());
    assert!(root.join("Inbox/note.md").exists());
}

#[test]
fn refuses_unrelated_histories() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("remote.md"), "remote\n");
    commit_all(&work, "remote base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);
    init_repo(&root);
    write(&root.join("local.md"), "local\n");
    commit_all(&root, "local base");

    let preview = do_preview(&root, &remote);
    assert!(!preview.can_auto_sync);
    assert!(do_sync(&root, &remote, &Resolutions::new()).is_err());
    assert!(root.join("local.md").exists());
    assert_eq!(bare_file(&remote, "remote.md").as_deref(), Some("remote\n"));
}

#[test]
fn ignores_parent_repository_as_workspace() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let parent = temp.path().join("parent");
    init_repo(&parent);
    let notes = parent.join("notes");
    fs::create_dir_all(&notes).expect("创建笔记目录");
    assert!(is_repository(&parent));
    // 笔记目录位于其他仓库内时，不能把父仓库当作笔记仓库操作。
    assert!(!is_repository(&notes));
}

#[test]
fn preview_blocks_local_repo_without_commits_when_remote_has_content() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("Inbox/remote.md"), "remote\n");
    commit_all(&work, "remote base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);

    init_repo(&root);
    write(&root.join("Inbox/local.md"), "local\n");
    let preview = do_preview(&root, &remote);
    assert!(!preview.can_auto_sync);
    assert!(preview
        .warnings
        .iter()
        .any(|warning| warning.contains("不能自动合并")));
    assert!(preview
        .remote_changes
        .iter()
        .any(|change| change.path == "Inbox/remote.md"));

    let error = do_sync(&root, &remote, &Resolutions::new()).expect_err("必须阻止同步");
    assert_eq!(error.code, ErrorCode::GitMergeConflict);
    assert!(root.join("Inbox/local.md").exists());
}

#[test]
fn clone_requires_empty_target_and_valid_remote() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("Inbox/note.md"), "# note\n");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);

    let target = temp.path().join("clone");
    clone_repository(
        temp.path(),
        &display_path(&remote),
        &target,
        Some("main"),
        None,
    )
    .expect("克隆成功");
    assert!(target.join("Inbox/note.md").exists());

    let non_empty = temp.path().join("non-empty");
    fs::create_dir_all(&non_empty).expect("目录");
    write(&non_empty.join("existing.md"), "keep\n");
    assert!(clone_repository(
        temp.path(),
        &display_path(&remote),
        &non_empty,
        Some("main"),
        None
    )
    .is_err());
    assert!(non_empty.join("existing.md").exists());
}

#[test]
fn remote_info_reports_empty_and_branches() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    init_bare(&remote);
    let empty = remote_info(&display_path(&remote), None).expect("空仓库信息");
    assert!(empty.is_empty);
    assert!(empty.branches.is_empty());

    let work = temp.path().join("work");
    init_repo(&work);
    write(&work.join("note.md"), "# note\n");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);
    let info = remote_info(&display_path(&remote), None).expect("仓库信息");
    assert!(!info.is_empty);
    assert_eq!(info.default_branch.as_deref(), Some("main"));
    assert!(info.branches.contains(&"main".to_string()));
}

#[test]
fn cancel_and_network_failure_preserve_local_data() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&root);
    write(&root.join("Inbox/note.md"), "# note\n");

    let cancel = AtomicBool::new(true);
    let error = execute_confirmed(
        &root,
        &options(&remote),
        &Resolutions::new(),
        &cancel,
        None,
        None,
    )
    .expect_err("取消必须失败");
    assert_eq!(error.code, ErrorCode::OperationCancelled);
    assert!(root.join("Inbox/note.md").exists());

    let missing = temp.path().join("missing.git");
    let error = do_sync(&root, &missing, &Resolutions::new()).expect_err("网络失败");
    assert!(matches!(
        error.code,
        ErrorCode::GitNetworkError | ErrorCode::InternalError
    ));
    assert!(root.join("Inbox/note.md").exists());
}

#[test]
fn remote_delete_blocks_local_modification() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("Inbox/delete-vs-edit.md"), "# base\n");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);
    clone_work(&remote, &root);
    write(&root.join("Inbox/delete-vs-edit.md"), "# local edit\n");
    fs::remove_file(work.join("Inbox/delete-vs-edit.md")).expect("远端删除");
    commit_all(&work, "remote delete");
    push_main(&work);

    let preview = do_preview(&root, &remote);
    assert_eq!(preview.conflicts.len(), 1);
    assert!(do_sync(&root, &remote, &Resolutions::new()).is_err());
    assert_eq!(
        fs::read_to_string(root.join("Inbox/delete-vs-edit.md")).expect("本地内容"),
        "# local edit\n"
    );
}

#[test]
fn conflict_detail_returns_local_remote_and_base_versions() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("Inbox/detail.md"), "# base\n");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);
    clone_work(&remote, &root);
    write(&root.join("Inbox/detail.md"), "# local\n");
    write(&work.join("Inbox/detail.md"), "# remote\n");
    commit_all(&work, "remote edit");
    push_main(&work);
    let _ = do_preview(&root, &remote);
    let detail =
        conflict_detail(root.as_path(), "main", "Inbox/detail.md", None).expect("冲突详情");
    assert_eq!(detail.local_content.as_deref(), Some("# local\n"));
    assert_eq!(detail.remote_content.as_deref(), Some("# remote\n"));
    assert_eq!(detail.base_content.as_deref(), Some("# base\n"));
    assert!(!detail.is_binary);
}

#[test]
fn preview_lists_files_before_repository_initialization() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let root = temp.path().join("local");
    init_bare(&remote);
    fs::create_dir_all(root.join("Inbox")).expect("目录");
    write(&root.join("Inbox/first.md"), "# first\n");
    write(&root.join(".env"), "SECRET=1\n");
    let preview = do_preview(&root, &remote);
    assert!(preview.requires_init);
    assert!(preview
        .local_changes
        .iter()
        .any(|change| change.path == "Inbox/first.md"));
    assert!(!preview
        .local_changes
        .iter()
        .any(|change| change.path == ".env"));
}

#[test]
fn preview_reports_local_delete() {
    if !test_git() {
        return;
    }
    let temp = tempfile::tempdir().expect("临时目录");
    let remote = temp.path().join("remote.git");
    let work = temp.path().join("work");
    let root = temp.path().join("local");
    init_bare(&remote);
    init_repo(&work);
    write(&work.join("Inbox/delete.md"), "# delete\n");
    commit_all(&work, "base");
    run(&work, &["remote", "add", "origin", &display_path(&remote)]);
    push_main(&work);
    clone_work(&remote, &root);
    fs::remove_file(root.join("Inbox/delete.md")).expect("删除");
    let preview = do_preview(&root, &remote);
    assert!(preview
        .local_changes
        .iter()
        .any(|change| change.kind == "deleted" && change.path == "Inbox/delete.md"));
    let result = do_sync(&root, &remote, &Resolutions::new()).expect("删除同步");
    assert!(result.success);
    assert!(bare_file(&remote, "Inbox/delete.md").is_none());
}
