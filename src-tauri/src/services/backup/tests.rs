//! Existing backup format and recovery regressions.

use super::archive::now_iso;
use super::archive::write_archive;
use super::create_backup;
use super::git_history::is_sensitive_history_path;
use super::git_history::sensitive_hits_from_log;
use super::git_history::sensitive_hits_from_output;
use super::inspect_backup;
use super::model::GIT_TEMP_REF_PREFIX;
use super::model::GIT_TIMEOUT;
use super::model::LEGACY_GIT_BUNDLE_ARCHIVE_PATH;
use super::model::MAX_ENTRIES;
use super::model::MAX_HISTORY_LINES;
use super::model::MAX_MANIFEST_BYTES;
use super::model::MAX_RELATIVE_PATH_UNITS;
use super::restore_backup_guarded;
use super::validation::hash_bytes;
use super::validation::is_private_path;
use super::validation::read_manifest;
use super::validation::validate_entry_path;
use super::validation::validate_manifest_scope;
use super::BackupEntry;
use super::BackupManifest;
use super::RestoreResult;
use super::BACKUP_FORMAT_VERSION;
use super::GIT_BUNDLE_PATH;
use super::MANIFEST_NAME;
use crate::domain::error::AppError;
use crate::domain::error::ErrorCode;
use crate::filesystem::paths::WorkspaceRoot;
use crate::git::payload;
use crate::git::runner;
use std::fs::File;
use std::io::Read;
use std::io::Write;
use std::path::Path;
use std::path::PathBuf;
use zip::write::SimpleFileOptions;
use zip::CompressionMethod;
use zip::ZipArchive;
use zip::ZipWriter;

/// 不带工作区守卫的恢复，用于验证纯文件恢复路径。
fn restore(archive: &Path, target: &Path, name: &str) -> Result<RestoreResult, AppError> {
    restore_backup_guarded(archive, target, Some(name.to_string()), &[])
}

fn workspace() -> (tempfile::TempDir, WorkspaceRoot) {
    let dir = tempfile::tempdir().expect("临时目录");
    // 笔记库放在子目录里，备份文件写在临时目录根部（库外）。
    let notes = dir.path().join("notes");
    std::fs::create_dir_all(notes.join("Inbox")).expect("Inbox");
    std::fs::write(notes.join("Inbox").join("a.md"), "# A").expect("笔记");
    std::fs::create_dir_all(notes.join("assets").join("images")).expect("附件目录");
    std::fs::write(notes.join("assets").join("images").join("x.png"), b"png").expect("图片");
    let root = WorkspaceRoot::new(&notes).expect("根目录");
    (dir, root)
}

#[test]
fn preview_matches_archive_and_guards_silent_scope_or_content_changes() {
    let (holder, root) = workspace();
    let note = root.path().join("Inbox/a.md");
    std::fs::write(&note, "![图](../assets/images/x.png)").unwrap();
    std::fs::write(root.path().join("单独材料.csv"), b"test").unwrap();
    std::fs::write(root.path().join(".env"), b"sample").unwrap();
    let preview = super::preview_backup(&root, false, None, Some(2)).unwrap();
    assert_eq!(preview.notes, ["Inbox/a.md"]);
    assert_eq!(preview.attachments, ["assets/images/x.png"]);
    assert_eq!(preview.other, ["单独材料.csv"]);
    assert_eq!(preview.draft_count, Some(2));
    assert_eq!(preview.skipped_private, 1);
    assert_eq!(preview.warnings.len(), 1);
    let archive = holder.path().join("review.zip");
    assert!(!archive.exists());
    let create = |git| super::create_checked(&root, &archive, git, None, Some(&preview.revision));
    assert!(create(true).is_err());
    std::fs::write(root.path().join("单独材料.csv"), b"same").unwrap();
    assert_eq!(
        create(false).unwrap_err().code,
        ErrorCode::ExternalModificationConflict
    );
    assert!(!archive.exists());
    std::fs::write(root.path().join("单独材料.csv"), b"test").unwrap();
    assert_eq!(create(false).unwrap().entries, 3);
    let restored = restore(&archive, holder.path(), "new").unwrap();
    let folder = Path::new(&restored.path);
    assert_eq!(
        std::fs::read(folder.join("Inbox/a.md")).unwrap(),
        std::fs::read(note).unwrap()
    );
    assert_eq!(
        std::fs::read(folder.join("assets/images/x.png")).unwrap(),
        b"png"
    );
    assert_eq!(std::fs::read(folder.join("单独材料.csv")).unwrap(), b"test");
    assert!(!folder.join(".env").exists());
}

#[test]
fn creates_backup_with_manifest_and_hashes() {
    let (holder, root) = workspace();
    let output = holder.path().join("backup.zip");
    let result = create_backup(&root, &output, false, Some("lineage-1".to_string())).expect("备份");
    assert!(output.exists());
    assert_eq!(result.entries, 2);
    let inspection = inspect_backup(&output).expect("检查");
    assert_eq!(inspection.format_version, BACKUP_FORMAT_VERSION);
    assert_eq!(
        inspection.workspace_lineage_id.as_deref(),
        Some("lineage-1")
    );
}

#[test]
fn vault_backup_roundtrips_ciphertext_without_key_files() {
    use crate::services::vault::VAULT_FILE;

    let (holder, root) = workspace();
    let ciphertext = payload::vault_fixture();
    std::fs::write(root.path().join(VAULT_FILE), ciphertext).unwrap();
    let key = "Inbox/unlock.KEYX";
    std::fs::write(root.path().join(key), b"fake-key-file").unwrap();
    let output = holder.path().join("vault.zip");
    create_backup(&root, &output, false, None).unwrap();
    let manifest = read_manifest_of(&output);
    assert!(manifest.entries.iter().any(|row| row.path == VAULT_FILE));
    assert!(!manifest.entries.iter().any(|row| row.path == key));
    assert!(is_sensitive_history_path(key));
    assert!(validate_entry_path(key).is_err());
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).unwrap();
    let restored = PathBuf::from(restore(&output, &target, "notes").unwrap().path);
    assert_eq!(
        std::fs::read(restored.join(VAULT_FILE)).unwrap(),
        ciphertext
    );
    assert!(!restored.join(key).exists());
}

#[test]
fn backup_rejects_registered_non_ascii_lineage_before_creating_output() {
    use crate::services::workspace_registry::WorkspaceRegistry;

    let (holder, root) = workspace();
    let shared = root.path().join(".quicknote");
    std::fs::create_dir(&shared).expect("共享身份目录");
    std::fs::write(
        shared.join("workspace.json"),
        r#"{"schemaVersion":1,"workspaceLineageId":"资料库"}"#,
    )
    .expect("已有共享身份");
    let mut registry =
        WorkspaceRegistry::load(&holder.path().join("app-data"), None).expect("注册表");
    let record = registry.add(root.path()).expect("登记已有工作区");
    assert_eq!(record.lineage_id.as_deref(), Some("资料库"));

    let destination = holder.path().join("exports");
    let error = create_backup(
        &root,
        &destination.join("backup.zip"),
        false,
        record.lineage_id,
    )
    .expect_err("创建端必须拒绝无法读取的身份");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("工作区身份格式无效"));
    assert!(!destination.exists());
}

#[test]
fn backup_rejects_unicode_folded_path_collision_without_replacing_archive() {
    let (holder, root) = workspace();
    let destination = holder.path().join("exports");
    let output = destination.join("backup.zip");
    create_backup(&root, &output, false, None).expect("原有的有效备份");
    let original = std::fs::read(&output).expect("原有备份内容");

    // NTFS 可同时存放这两个文件，恢复使用的路径小写规则会把二者视为同名。
    let inbox = root.path().join("Inbox");
    for name in ["K.md", "K.md"] {
        std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(inbox.join(name))
            .expect("两个不同的源文件")
            .write_all(name.as_bytes())
            .expect("笔记内容");
    }

    let error = create_backup(&root, &output, false, None).expect_err("创建端必须拒绝名称冲突");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("重复或大小写冲突"));
    assert_eq!(std::fs::read(&output).expect("保留旧归档"), original);
    assert_eq!(
        std::fs::read_dir(&destination).expect("备份目录").count(),
        1
    );
    for name in ["K.md", "K.md"] {
        assert_eq!(
            std::fs::read(inbox.join(name)).expect("保留原笔记"),
            name.as_bytes()
        );
    }
}

/// 构造一个手工归档，用于验证恶意或损坏载荷的拒绝路径。
fn craft_archive(path: &Path, manifest: serde_json::Value, payloads: &[(&str, &[u8])]) {
    let file = File::create(path).expect("创建归档");
    let mut zip = ZipWriter::new(file);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    zip.start_file(MANIFEST_NAME, options).expect("清单");
    zip.write_all(manifest.to_string().as_bytes())
        .expect("写清单");
    for (name, bytes) in payloads {
        zip.start_file(*name, options).expect("载荷");
        zip.write_all(bytes).expect("写载荷");
    }
    zip.finish().expect("完成归档");
}

/// F08：私有路径排除规则必须在每一层生效。
#[test]
fn backup_excludes_private_paths_at_every_level() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(workspace.join("Inbox")).expect("Inbox");
    std::fs::create_dir_all(workspace.join(".quicknote")).expect("共享目录");
    std::fs::create_dir_all(workspace.join("Inbox").join(".quicknote")).expect("嵌套私有目录");
    std::fs::create_dir_all(workspace.join("Inbox").join(".git")).expect("嵌套 Git 目录");
    std::fs::write(workspace.join("Inbox").join("a.md"), "# A").expect("笔记");
    std::fs::write(
        workspace.join(".quicknote").join("workspace.json"),
        "{\"workspaceLineageId\":\"lineage-1\"}",
    )
    .expect("共享身份");
    std::fs::write(
        workspace.join(".quicknote").join("private.json"),
        "{\"token\":\"secret\"}",
    )
    .expect("私有数据");
    std::fs::write(
        workspace
            .join("Inbox")
            .join(".quicknote")
            .join("private.json"),
        "{\"token\":\"secret\"}",
    )
    .expect("嵌套私有数据");
    std::fs::write(
        workspace.join("Inbox").join(".git").join("config"),
        "secret",
    )
    .expect("嵌套 Git 配置");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");

    let output = holder.path().join("backup.zip");
    let result = create_backup(&root, &output, false, None).expect("备份");
    let manifest = read_manifest_entries(&output);
    assert!(manifest.contains(&"Inbox/a.md".to_string()));
    assert!(manifest.contains(&".quicknote/workspace.json".to_string()));
    // 嵌套的私有路径与 Git 管理目录都不得进入归档。
    assert!(!manifest.contains(&".quicknote/private.json".to_string()));
    assert!(!manifest.contains(&"Inbox/.quicknote/private.json".to_string()));
    assert!(!manifest.contains(&"Inbox/.git/config".to_string()));
    assert_eq!(result.entries, manifest.len());
}

/// 读取归档清单中的条目路径，便于断言归档范围。
fn read_manifest_entries(archive_path: &Path) -> Vec<String> {
    let file = File::open(archive_path).expect("打开归档");
    let mut archive = ZipArchive::new(file).expect("读取归档");
    let manifest = read_manifest(&mut archive).expect("清单");
    manifest
        .entries
        .into_iter()
        .map(|entry| entry.path)
        .collect()
}

/// F08：Git 历史含敏感文件时不得导出历史。
#[test]
fn backup_skips_git_history_with_sensitive_files() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(&workspace).expect("工作区");
    std::fs::write(workspace.join("a.md"), "# A").expect("笔记");
    std::fs::write(workspace.join(".env"), "TOKEN=secret\n").expect("敏感文件");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");

    let init = runner::run_git(
        &workspace,
        &["init", "--quiet", "--initial-branch=main"],
        GIT_TIMEOUT,
    )
    .expect("初始化 Git");
    assert!(init.success);
    runner::run_git(&workspace, &["config", "user.name", "E2E"], GIT_TIMEOUT).expect("用户名");
    runner::run_git(
        &workspace,
        &["config", "user.email", "e2e@local"],
        GIT_TIMEOUT,
    )
    .expect("邮箱");
    runner::run_git(&workspace, &["add", "-A"], GIT_TIMEOUT).expect("暂存");
    runner::run_git(
        &workspace,
        &["commit", "-m", "init", "--no-verify"],
        GIT_TIMEOUT,
    )
    .expect("提交");

    let archive = holder.path().join("sensitive-git.zip");
    let created = create_backup(&root, &archive, true, None).expect("备份");
    assert!(!created.include_git);
    assert!(created
        .warnings
        .iter()
        .any(|warning| warning.contains("敏感文件")));
    // 敏感文件本身仍在工作区，备份不会删除用户数据。
    assert!(workspace.join(".env").exists());
}

/// F08：声明了 Git 历史但载荷缺失时必须拒绝恢复。
#[test]
fn restore_rejects_missing_declared_git_payload() {
    let holder = tempfile::tempdir().expect("临时目录");
    let broken = holder.path().join("missing-git.zip");
    craft_archive(
        &broken,
        serde_json::json!({
            "formatVersion": BACKUP_FORMAT_VERSION,
            "createdAt": "2026-11-22T00:00:00+08:00",
            "includeGit": true,
            "git": {
                "bundlePath": "git/history.bundle",
                "head": "refs/heads/main",
                "refs": ["refs/heads/main"]
            },
            "entries": [{
                "path": "Inbox/a.md",
                "bytes": 4,
                "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
            }]
        }),
        &[("payload/Inbox/a.md", b"# A\n")],
    );
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    assert!(restore(&broken, &target, "notes").is_err());
    assert!(!target.join("notes").exists());
}

/// F08：保留路径与非规范路径必须拒绝恢复。
#[test]
fn restore_rejects_reserved_and_non_normalized_paths() {
    let holder = tempfile::tempdir().expect("临时目录");
    let reserved = holder.path().join("reserved.zip");
    craft_archive(
        &reserved,
        serde_json::json!({
            "formatVersion": BACKUP_FORMAT_VERSION,
            "createdAt": "2026-11-22T00:00:00+08:00",
            "includeGit": false,
            "entries": [{
                "path": ".git/config",
                "bytes": 4,
                "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
            }]
        }),
        &[("payload/.git/config", b"data")],
    );
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    assert!(restore(&reserved, &target, "notes").is_err());

    let non_normalized = holder.path().join("non-normalized.zip");
    craft_archive(
        &non_normalized,
        serde_json::json!({
            "formatVersion": BACKUP_FORMAT_VERSION,
            "createdAt": "2026-11-22T00:00:00+08:00",
            "includeGit": false,
            "entries": [{
                "path": "Inbox/./a.md",
                "bytes": 4,
                "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
            }]
        }),
        &[("payload/Inbox/./a.md", b"# A\n")],
    );
    assert!(restore(&non_normalized, &target, "notes2").is_err());
    assert!(!target.join("notes").exists());
    assert!(!target.join("notes2").exists());
}

/// F08：恢复失败后原库必须保持完整。
#[test]
fn failed_restore_keeps_source_workspace_intact() {
    let (holder, root) = workspace();
    let output = holder.path().join("backup.zip");
    create_backup(&root, &output, false, None).expect("备份");
    let target = holder.path().join("restored");
    std::fs::create_dir_all(target.join("notes")).expect("已存在目录");
    assert!(restore(&output, &target, "notes").is_err());
    // 源库不受影响。
    assert!(root.path().join("Inbox").join("a.md").exists());
    assert_eq!(
        std::fs::read_to_string(root.path().join("Inbox").join("a.md")).expect("读取"),
        "# A"
    );
}

/// F09：恢复不得写入现有工作区内部。
#[test]
fn restore_refuses_to_write_into_existing_workspace() {
    let (holder, root) = workspace();
    let output = holder.path().join("backup.zip");
    create_backup(&root, &output, false, None).expect("备份");
    let inside = root.path().join("restored-here");
    std::fs::create_dir_all(&inside).expect("目标");
    let error = restore_backup_guarded(
        &output,
        &inside,
        Some("notes".to_string()),
        &[root.path().to_path_buf()],
    )
    .expect_err("不得写入现有工作区");
    assert_eq!(error.code, ErrorCode::WorkspaceInvalid);
    assert!(!inside.join("notes").exists());
}

#[test]
fn round_trip_restores_into_new_directory() {
    let (holder, root) = workspace();
    let output = holder.path().join("backup.zip");
    create_backup(&root, &output, false, Some("lineage-1".to_string())).expect("备份");
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let result = restore(&output, &target, "notes").expect("恢复");
    let restored = PathBuf::from(&result.path);
    assert!(restored.join("Inbox").join("a.md").exists());
    assert_eq!(
        std::fs::read_to_string(restored.join("Inbox").join("a.md")).expect("读取"),
        "# A"
    );
    assert!(restored
        .join("assets")
        .join("images")
        .join("x.png")
        .exists());
}

#[test]
fn rejects_tampered_archive() {
    let holder = tempfile::tempdir().expect("临时目录");
    let broken = holder.path().join("broken.zip");
    // 手工构造一个清单与载荷不一致的归档：写入时校验哈希必须失败。
    {
        let file = File::create(&broken).expect("创建归档");
        let mut zip = ZipWriter::new(file);
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
        let manifest = serde_json::json!({
            "formatVersion": BACKUP_FORMAT_VERSION,
            "createdAt": "2026-11-21T00:00:00+08:00",
            "includeGit": false,
            "entries": [{
                "path": "Inbox/a.md",
                "bytes": 5,
                "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
            }]
        })
        .to_string();
        zip.start_file(MANIFEST_NAME, options).expect("清单");
        zip.write_all(manifest.as_bytes()).expect("写清单");
        zip.start_file("payload/Inbox/a.md", options).expect("载荷");
        zip.write_all(b"# B\n").expect("写载荷");
        zip.finish().expect("完成归档");
    }
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    assert!(restore(&broken, &target, "notes").is_err());
    assert!(!target.join("notes").exists());
}

#[test]
fn rejects_truncated_archive() {
    let (holder, root) = workspace();
    let output = holder.path().join("backup.zip");
    create_backup(&root, &output, false, None).expect("备份");
    let bytes = std::fs::read(&output).expect("读取归档");
    let truncated = holder.path().join("truncated.zip");
    std::fs::write(&truncated, &bytes[..bytes.len() / 2]).expect("写入截断归档");
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    assert!(restore(&truncated, &target, "notes").is_err());
    assert!(!target.join("notes").exists());
}

#[test]
fn rejects_existing_target_directory() {
    let (holder, root) = workspace();
    let output = holder.path().join("backup.zip");
    create_backup(&root, &output, false, None).expect("备份");
    let target = holder.path().join("restored");
    std::fs::create_dir_all(target.join("notes")).expect("已存在目录");
    assert!(restore(&output, &target, "notes").is_err());
}

#[test]
fn includes_git_history_when_requested() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(&workspace).expect("工作区");
    std::fs::write(workspace.join("a.md"), "# A").expect("笔记");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");

    let init = runner::run_git(
        &workspace,
        &["init", "--quiet", "--initial-branch=main"],
        GIT_TIMEOUT,
    )
    .expect("初始化 Git");
    assert!(init.success);
    runner::run_git(&workspace, &["config", "user.name", "E2E"], GIT_TIMEOUT).expect("用户名");
    runner::run_git(
        &workspace,
        &["config", "user.email", "e2e@local"],
        GIT_TIMEOUT,
    )
    .expect("邮箱");
    runner::run_git(&workspace, &["add", "-A"], GIT_TIMEOUT).expect("暂存");
    runner::run_git(
        &workspace,
        &["commit", "-m", "init", "--no-verify"],
        GIT_TIMEOUT,
    )
    .expect("提交");

    let archive = holder.path().join("with-git.zip");
    let created =
        create_backup(&root, &archive, true, Some("lineage-1".to_string())).expect("含 Git 的备份");
    assert!(created.include_git);

    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let restored = restore(&archive, &target, "notes").expect("恢复");
    assert!(restored.git_restored);
    let restored_root = PathBuf::from(&restored.path);
    assert!(restored_root.join(".git").is_dir());
    let log = runner::run_git(&restored_root, &["log", "--oneline"], GIT_TIMEOUT).expect("日志");
    assert!(log.success);
    assert!(log.stdout.contains("init"));
    // 工作区文件来自 ZIP 载荷，历史恢复不得覆盖它们。
    assert!(restored_root.join("a.md").exists());
}

/// F09：目标初始分支与备份同为 main 时也要能恢复，
/// 并保留声明的 refs、HEAD 与未提交的工作树内容。
#[test]
fn git_round_trip_preserves_refs_head_and_working_tree() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(&workspace).expect("工作区");
    std::fs::write(workspace.join("a.md"), "# 已提交\n").expect("笔记");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");

    let init = runner::run_git(
        &workspace,
        &["init", "--quiet", "--initial-branch=main"],
        GIT_TIMEOUT,
    )
    .expect("初始化 Git");
    assert!(init.success);
    runner::run_git(&workspace, &["config", "user.name", "E2E"], GIT_TIMEOUT).expect("用户名");
    runner::run_git(
        &workspace,
        &["config", "user.email", "e2e@local"],
        GIT_TIMEOUT,
    )
    .expect("邮箱");
    runner::run_git(&workspace, &["add", "-A"], GIT_TIMEOUT).expect("暂存");
    runner::run_git(
        &workspace,
        &["commit", "-m", "init", "--no-verify"],
        GIT_TIMEOUT,
    )
    .expect("提交");
    runner::run_git(&workspace, &["tag", "v1.0.0"], GIT_TIMEOUT).expect("打标签");
    // 未提交的工作树内容。
    std::fs::write(workspace.join("a.md"), "# 已提交\n未提交改动\n").expect("未提交改动");

    let archive = holder.path().join("round-trip.zip");
    let created = create_backup(&root, &archive, true, None).expect("含 Git 的备份");
    assert!(created.include_git);

    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let restored = restore(&archive, &target, "notes").expect("恢复（目标初始分支同为 main）");
    assert!(restored.git_restored);
    let restored_root = PathBuf::from(&restored.path);

    // 声明的 refs 必须存在。
    for reference in ["refs/heads/main", "refs/tags/v1.0.0"] {
        let exists = runner::run_git(
            &restored_root,
            &["rev-parse", "--verify", "--quiet", reference],
            GIT_TIMEOUT,
        )
        .expect("校验引用");
        assert!(exists.success, "缺少引用：{reference}");
    }
    // HEAD 必须指向声明的分支。
    let head = runner::run_git(
        &restored_root,
        &["symbolic-ref", "--short", "HEAD"],
        GIT_TIMEOUT,
    )
    .expect("读取 HEAD");
    assert!(head.success);
    assert_eq!(head.stdout.trim(), "main");
    // 未提交的工作树内容必须保留。
    assert_eq!(
        std::fs::read_to_string(restored_root.join("a.md")).expect("读取"),
        "# 已提交\n未提交改动\n"
    );
    let status =
        runner::run_git(&restored_root, &["status", "--porcelain"], GIT_TIMEOUT).expect("读取状态");
    assert!(
        status.stdout.contains("a.md"),
        "未提交改动应当保留在工作树中：{}",
        status.stdout
    );
    // 临时引用命名空间不得残留。
    let temp = runner::run_git(
        &restored_root,
        &["for-each-ref", "--format=%(refname)", GIT_TEMP_REF_PREFIX],
        GIT_TIMEOUT,
    )
    .expect("检查临时引用");
    assert!(temp.stdout.trim().is_empty());
}

#[test]
fn validates_entry_paths() {
    assert!(validate_entry_path("Inbox/a.md").is_ok());
    assert!(validate_entry_path("../escape.md").is_err());
    assert!(validate_entry_path("C:/a.md").is_err());
    assert!(validate_entry_path("Inbox\\a.md").is_err());
    assert!(validate_entry_path("Inbox/a.md:stream").is_err());
    assert!(validate_entry_path("Inbox/CON.md").is_err());
    assert!(validate_entry_path("Inbox/a.md ").is_err());
}

/// F08：已发布 Wiki 与共享身份必须完整往返，私有目录与凭据文件不得进入归档。
#[test]
fn backup_includes_published_wiki_and_excludes_credentials() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(workspace.join("Inbox")).expect("Inbox");
    std::fs::create_dir_all(workspace.join(".quicknote-wiki").join("pages")).expect("Wiki");
    std::fs::create_dir_all(workspace.join(".quicknote")).expect("共享目录");
    std::fs::write(workspace.join("Inbox").join("a.md"), "# A").expect("笔记");
    std::fs::write(
        workspace.join(".quicknote-wiki").join("manifest.json"),
        "{\"title\":\"知识库\"}",
    )
    .expect("Wiki 清单");
    std::fs::write(
        workspace
            .join(".quicknote-wiki")
            .join("pages")
            .join("home.md"),
        "# 首页",
    )
    .expect("Wiki 页面");
    std::fs::write(
        workspace.join(".quicknote").join("workspace.json"),
        "{\"workspaceLineageId\":\"lineage-1\"}",
    )
    .expect("共享身份");
    std::fs::write(
        workspace.join(".quicknote").join("private.json"),
        "{\"token\":\"secret\"}",
    )
    .expect("私有数据");
    std::fs::write(workspace.join(".env"), "TOKEN=secret\n").expect("凭据文件");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");

    let archive = holder.path().join("wiki.zip");
    let created =
        create_backup(&root, &archive, false, Some("lineage-1".to_string())).expect("备份");
    let manifest = read_manifest_of(&archive);
    let paths: Vec<&str> = manifest
        .entries
        .iter()
        .map(|item| item.path.as_str())
        .collect();
    assert!(paths.contains(&"Inbox/a.md"));
    assert!(paths.contains(&".quicknote-wiki/manifest.json"));
    assert!(paths.contains(&".quicknote-wiki/pages/home.md"));
    assert!(paths.contains(&".quicknote/workspace.json"));
    assert!(!paths.contains(&".quicknote/private.json"));
    assert!(!paths.contains(&".env"));
    assert!(created
        .warnings
        .iter()
        .any(|warning| warning.contains("凭据")));

    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let restored = restore(&archive, &target, "notes").expect("恢复");
    let restored_root = PathBuf::from(&restored.path);
    assert_eq!(
        std::fs::read_to_string(
            restored_root
                .join(".quicknote-wiki")
                .join("pages")
                .join("home.md")
        )
        .expect("Wiki 页面"),
        "# 首页"
    );
    assert_eq!(
        std::fs::read_to_string(restored_root.join(".quicknote-wiki").join("manifest.json"))
            .expect("Wiki 清单"),
        "{\"title\":\"知识库\"}"
    );
    assert!(restored_root
        .join(".quicknote")
        .join("workspace.json")
        .exists());
    assert!(!restored_root.join(".env").exists());
}

/// F08：普通文件载荷与 Git 历史使用同一条私有数据边界。
#[test]
fn file_and_history_private_boundary_is_consistent() {
    // 已发布 Wiki 不是私有目录。
    assert!(!is_private_path(".quicknote-wiki/manifest.json", true));
    assert!(!is_private_path(".quicknote-wiki/pages/home.md", true));
    // 私有元数据与凭据在两条链路中都排除。
    assert!(is_private_path(".quicknote/private.json", true));
    assert!(is_sensitive_history_path(".quicknote/private.json"));
    assert!(is_private_path(".env", true));
    assert!(is_sensitive_history_path(".env"));
    assert!(is_private_path("Inbox/.env.local", true));
    assert!(is_sensitive_history_path("Inbox/.env.local"));
    assert!(is_private_path("Inbox/server.pem", true));
    assert!(is_sensitive_history_path("Inbox/server.pem"));
    // 根共享身份文件进入历史须单独验证所有版本的数据。
    assert!(!is_private_path(".quicknote/workspace.json", true));
    assert!(is_private_path(".quicknote/workspace.json", false));
    assert!(!is_sensitive_history_path(".quicknote/workspace.json"));
    assert!(is_sensitive_history_path(".QuickNote/workspace.json"));
    assert!(is_sensitive_history_path("Inbox/.quicknote/workspace.json"));
    assert!(is_sensitive_history_path(".quicknote/workspace.json "));
    // 标题中含 token 的正常笔记不会被误排除。
    assert!(!is_private_path("Inbox/token-notes.md", true));
    assert!(!is_sensitive_history_path("Inbox/token-notes.md"));
}

#[test]
fn shared_lineage_git_history_round_trips_and_rejects_a_repaired_sensitive_blob() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    let identity = workspace.join(payload::IDENTITY_PATH);
    std::fs::create_dir_all(identity.parent().unwrap()).unwrap();
    let clean = r#"{"schemaVersion":1,"workspaceLineageId":"g4-lineage-fixture"}"#;
    std::fs::write(&identity, clean).unwrap();
    std::fs::write(workspace.join("note.md"), "# G4 合成笔记\n").unwrap();
    let root = WorkspaceRoot::new(&workspace).unwrap();
    let git = |args: &[&str]| {
        let output = runner::run_git(&workspace, args, GIT_TIMEOUT).expect("运行 Git");
        assert!(output.success, "git {args:?} 失败：{}", output.stderr);
        output.stdout.trim().to_string()
    };
    git(&["init", "--initial-branch=main"]);
    git(&["config", "user.name", "G4 fixture"]);
    git(&["config", "user.email", "fixture@test.local"]);
    git(&["add", "-A"]);
    git(&["commit", "-m", "first sync with shared lineage"]);
    let head = git(&["rev-parse", "HEAD"]);

    let safe_archive = holder.path().join("g4-history.zip");
    let backup = create_backup(
        &root,
        &safe_archive,
        true,
        Some("g4-lineage-fixture".into()),
    )
    .unwrap();
    assert!(backup.include_git);
    let destination = holder.path().join("restore");
    std::fs::create_dir(&destination).unwrap();
    let restored = restore(&safe_archive, &destination, "notes").unwrap();
    assert!(restored.git_restored);
    let restored_path = Path::new(&restored.path);
    assert_eq!(
        std::fs::read_to_string(restored_path.join(payload::IDENTITY_PATH)).unwrap(),
        clean
    );
    let restored_head =
        runner::run_git(restored_path, &["rev-parse", "HEAD"], GIT_TIMEOUT).unwrap();
    assert!(restored_head.success);
    assert_eq!(restored_head.stdout.trim(), head);

    // Both branch tips are clean. The earlier disallowed blob remains reachable
    // only through the second branch and must still stop history export.
    git(&["checkout", "-b", "synthetic-secondary"]);
    const MARKER: &str = "QUICKNOTE_SYNTHETIC_CREDENTIAL_SENTINEL";
    std::fs::write(&identity, format!(r#"{{"schemaVersion":1,"workspaceLineageId":"g4-lineage-fixture","accessToken":"{MARKER}"}}"#)).unwrap();
    git(&["add", "--", payload::IDENTITY_PATH]);
    git(&["commit", "-m", "synthetic sensitive history fixture"]);
    std::fs::write(&identity, clean).unwrap();
    git(&["add", "--", payload::IDENTITY_PATH]);
    git(&["commit", "-m", "restore safe shared identity"]);
    git(&["checkout", "main"]);
    assert_eq!(git(&["rev-parse", "HEAD"]), head);
    let skipped = holder.path().join("without-sensitive-history.zip");
    let backup = create_backup(&root, &skipped, true, Some("g4-lineage-fixture".into())).unwrap();
    assert!(!backup.include_git);
    assert!(backup
        .warnings
        .iter()
        .any(|warning| warning.contains(payload::IDENTITY_PATH)));
    assert!(backup
        .warnings
        .iter()
        .all(|warning| !warning.contains(MARKER)));
    assert!(read_manifest_of(&skipped).git.is_none());
}

fn read_manifest_of(archive_path: &Path) -> BackupManifest {
    let file = File::open(archive_path).expect("打开归档");
    let mut archive = ZipArchive::new(file).expect("读取归档");
    read_manifest(&mut archive).expect("清单")
}

/// F09：符合路径和数量限制的中文文件也可能使序列化清单超过读取上限。
#[test]
fn oversized_serialized_manifest_is_rejected_before_creating_zip() {
    let holder = tempfile::tempdir().expect("临时目录");
    let temp_zip = holder.path().join("backup.tmp");
    let segment = "工作资料归档目录".repeat(6);
    let entries: Vec<_> = (0..12_000)
        .map(|index| {
            let path = format!("{segment}/{segment}/{segment}/笔记-{index}.md");
            validate_entry_path(&path).expect("合规中文路径");
            BackupEntry {
                path,
                bytes: 0,
                sha256: hash_bytes(b""),
            }
        })
        .collect();
    let manifest = BackupManifest {
        format_version: BACKUP_FORMAT_VERSION,
        workspace_lineage_id: None,
        created_at: now_iso(),
        include_git: false,
        entries,
        git: None,
    };
    validate_manifest_scope(&manifest.entries, manifest.workspace_lineage_id.as_deref())
        .expect("清单条目数未超过上限");

    let error = write_archive(&temp_zip, &manifest, &[], None).expect_err("超限清单不得写入");
    assert_eq!(error.code, ErrorCode::InvalidArgument);
    assert!(error.message.contains("备份清单超出大小上限"));
    assert!(!temp_zip.exists());
}

/// F08：清单超限时必须在预读阶段拒绝。
#[test]
fn rejects_oversized_manifest() {
    let holder = tempfile::tempdir().expect("临时目录");
    let archive = holder.path().join("huge-manifest.zip");
    let padding = "x".repeat(MAX_MANIFEST_BYTES as usize + 1);
    craft_archive(
        &archive,
        serde_json::json!({
            "formatVersion": BACKUP_FORMAT_VERSION,
            "createdAt": padding,
            "includeGit": false,
            "entries": []
        }),
        &[],
    );
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    assert!(inspect_backup(&archive).is_err());
    assert!(restore(&archive, &target, "notes").is_err());
    assert!(!target.join("notes").exists());
}

/// F08：Git 载荷的独立 SHA-256 不匹配时必须停止恢复。
#[test]
fn rejects_git_payload_with_wrong_hash() {
    let holder = tempfile::tempdir().expect("临时目录");
    let archive = holder.path().join("bad-git.zip");
    craft_archive(
        &archive,
        serde_json::json!({
            "formatVersion": BACKUP_FORMAT_VERSION,
            "createdAt": "2026-11-22T00:00:00+08:00",
            "includeGit": true,
            "git": {
                "bundlePath": "git/history.bundle",
                "head": "main",
                "headCommit": "0000000000000000000000000000000000000000",
                "refs": ["refs/heads/main"],
                "bytes": 3,
                "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
            },
            "entries": []
        }),
        &[(GIT_BUNDLE_PATH, b"abc")],
    );
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    assert!(restore(&archive, &target, "notes").is_err());
    assert!(!target.join("notes").exists());
}

/// F08：Git runner 标记输出截断时，即使已有部分内容也必须停止导出历史。
#[test]
fn history_scan_stops_when_git_output_is_truncated() {
    let truncated = runner::GitOutput {
        success: true,
        code: Some(0),
        stdout: "Inbox/a.md\0".to_string(),
        stderr: String::new(),
        timed_out: false,
        truncated: true,
    };
    assert!(sensitive_hits_from_output(&truncated).is_err());
    let complete = runner::GitOutput {
        success: true,
        code: Some(0),
        stdout: "Inbox/a.md\0.env\0".to_string(),
        stderr: String::new(),
        timed_out: false,
        truncated: false,
    };
    assert_eq!(
        sensitive_hits_from_output(&complete).expect("完整输出"),
        vec![".env".to_string()]
    );
}

/// F08：清单条目数超限时必须在暂存前拒绝。
#[test]
fn rejects_manifest_with_too_many_entries() {
    let holder = tempfile::tempdir().expect("临时目录");
    let archive = holder.path().join("too-many.zip");
    let entries: Vec<serde_json::Value> = (0..=MAX_ENTRIES)
        .map(|index| {
            serde_json::json!({
                "path": format!("Inbox/{index}.md"),
                "bytes": 1,
                "sha256": "0000000000000000000000000000000000000000000000000000000000000000"
            })
        })
        .collect();
    craft_archive(
        &archive,
        serde_json::json!({
            "formatVersion": BACKUP_FORMAT_VERSION,
            "createdAt": "2026-11-22T00:00:00+08:00",
            "includeGit": false,
            "entries": entries
        }),
        &[],
    );
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    assert!(inspect_backup(&archive).is_err());
    assert!(restore(&archive, &target, "notes").is_err());
    assert!(!target.join("notes").exists());
}

/// F08：lineage 必须在暂存前校验，不能按不安全字节边界截取。
#[test]
fn rejects_invalid_lineage_before_staging() {
    for lineage in ["中文身份", "", "valid/../escape", &"a".repeat(129)] {
        let holder = tempfile::tempdir().expect("临时目录");
        let archive = holder.path().join("bad-lineage.zip");
        craft_archive(
            &archive,
            serde_json::json!({
                "formatVersion": BACKUP_FORMAT_VERSION,
                "createdAt": "2026-11-22T00:00:00+08:00",
                "workspaceLineageId": lineage,
                "includeGit": false,
                "entries": []
            }),
            &[],
        );
        let target = holder.path().join("restored");
        std::fs::create_dir_all(&target).expect("目标");
        assert!(
            restore(&archive, &target, "").is_err(),
            "lineage 必须被拒绝：{lineage:?}"
        );
        assert!(std::fs::read_dir(&target)
            .expect("目标目录")
            .next()
            .is_none());
    }
}

/// F09：用户普通文件 `git/history.bundle` 属于文件载荷，
/// 纯文件 ZIP 必须能完整恢复，不能被误认成 Git 历史。
#[test]
fn plain_file_named_git_history_bundle_round_trips() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(workspace.join("git")).expect("普通 git 目录");
    std::fs::write(
        workspace.join("git").join("history.bundle"),
        b"plain user data",
    )
    .expect("普通文件");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");

    let archive = holder.path().join("plain.zip");
    let created = create_backup(&root, &archive, false, None).expect("纯文件备份");
    assert!(!created.include_git);

    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let restored = restore(&archive, &target, "notes").expect("纯文件恢复必须成功");
    let restored_root = PathBuf::from(&restored.path);
    assert_eq!(
        std::fs::read(restored_root.join("git").join("history.bundle")).expect("恢复文件"),
        b"plain user data"
    );
    assert!(!restored.git_restored);
}

/// F09：用户目录本身叫 `payload/` 时，归档前缀只能剥离一层。
#[test]
fn round_trip_preserves_user_payload_prefix_directory() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(workspace.join("payload").join("Inbox")).expect("payload/Inbox");
    std::fs::write(
        workspace.join("payload").join("Inbox").join("ordinary.md"),
        "# ordinary\n\n字节内容\n",
    )
    .expect("普通笔记");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");

    let archive = holder.path().join("payload-prefix.zip");
    create_backup(&root, &archive, false, None).expect("纯文件备份");
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let restored = restore(&archive, &target, "notes").expect("恢复自己的归档");
    assert_eq!(
        std::fs::read_to_string(
            PathBuf::from(&restored.path)
                .join("payload")
                .join("Inbox")
                .join("ordinary.md")
        )
        .expect("恢复文件"),
        "# ordinary\n\n字节内容\n"
    );
}

/// F09：合法 Windows 中文嵌套路径的 UTF-8 字节数可以超过 240，
/// 但按 UTF-16 计数的相对路径仍在产品支持范围内，必须能备份并原样恢复。
#[test]
fn chinese_nested_path_with_long_utf8_round_trips() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    let segment = "中文目录".repeat(5);
    let relative = format!("{segment}/{segment}/{segment}/{segment}/说明.md");
    assert!(
        relative.len() > MAX_RELATIVE_PATH_UNITS,
        "测试样本的 UTF-8 字节数必须超过旧阈值"
    );
    assert!(relative.encode_utf16().count() <= MAX_RELATIVE_PATH_UNITS);
    let file = workspace.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
    std::fs::create_dir_all(file.parent().expect("父目录")).expect("创建中文嵌套目录");
    let content = "# 中文嵌套\n\n字节内容\n".as_bytes();
    std::fs::write(&file, content).expect("写入笔记");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");

    let archive = holder.path().join("chinese-nested.zip");
    create_backup(&root, &archive, false, None).expect("中文嵌套路径必须可备份");
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let restored = restore(&archive, &target, "notes").expect("中文嵌套路径必须可恢复");
    let restored_file =
        PathBuf::from(&restored.path).join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
    assert_eq!(std::fs::read(&restored_file).expect("恢复文件"), content);
}

/// F09：超过产品支持范围的相对路径必须在创建 ZIP 前给出可操作错误，
/// 而不是交付成功后才在恢复端失败。
#[test]
fn rejects_relative_paths_beyond_supported_units_before_backup() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    let segment = "中".repeat(60);
    let relative = format!("{segment}/{segment}/{segment}/{segment}/a.md");
    assert!(relative.encode_utf16().count() > MAX_RELATIVE_PATH_UNITS);
    let file = workspace.join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
    std::fs::create_dir_all(file.parent().expect("父目录")).expect("创建深层目录");
    std::fs::write(&file, "# long\n").expect("写入深层笔记");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");

    let archive = holder.path().join("too-long.zip");
    let error = create_backup(&root, &archive, false, None).expect_err("超限路径必须拒绝");
    assert_eq!(error.code, ErrorCode::InvalidPath);
    assert!(error.message.contains("产品支持范围"));
    assert!(!archive.exists(), "拒绝时不得发布 ZIP");
}

/// 把当前布局的归档改写成上一版的 Git 载荷位置。
fn rewrite_to_legacy_git_layout(path: &Path) {
    let source = File::open(path).expect("打开归档");
    let mut archive = ZipArchive::new(source).expect("读取归档");
    let temp = path.with_extension("legacy.tmp");
    let target = File::create(&temp).expect("创建归档");
    let mut writer = ZipWriter::new(target);
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    let mut buffer = vec![0u8; 64 * 1024];
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).expect("条目");
        let name = if entry.name() == GIT_BUNDLE_PATH {
            LEGACY_GIT_BUNDLE_ARCHIVE_PATH
        } else {
            entry.name()
        };
        writer.start_file(name, options).expect("写条目");
        loop {
            let read = entry.read(&mut buffer).expect("读条目");
            if read == 0 {
                break;
            }
            writer.write_all(&buffer[..read]).expect("写条目");
        }
    }
    writer.finish().expect("完成归档");
    std::fs::rename(&temp, path).expect("替换归档");
}

/// F09：上一版 `861ad06` 生成的含 Git v1 ZIP 使用
/// `payload/git/history.bundle`，新读取器必须兼容并安全恢复。
#[test]
fn restores_previous_version_git_payload_location() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(&workspace).expect("工作区");
    std::fs::write(workspace.join("a.md"), "# A\n").expect("笔记");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");
    let git = |args: &[&str]| {
        let output = runner::run_git(&workspace, args, GIT_TIMEOUT).expect("运行 Git");
        assert!(output.success, "git {:?} 失败：{}", args, output.stderr);
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "E2E"]);
    git(&["config", "user.email", "e2e@local"]);
    git(&["add", "-A"]);
    git(&["commit", "-m", "init", "--no-verify"]);

    let archive = holder.path().join("legacy-git.zip");
    create_backup(&root, &archive, true, None).expect("含 Git 备份");
    rewrite_to_legacy_git_layout(&archive);

    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let restored = restore(&archive, &target, "notes").expect("兼容旧 Git 载荷位置");
    assert!(restored.git_restored);
    assert!(PathBuf::from(&restored.path).join("a.md").is_file());
}

/// F09：新版归档同时包含用户 `git/history.bundle` 与 Git 历史时，
/// 用户文件不能被误认成内部载荷。
#[test]
fn new_git_backup_keeps_user_git_history_bundle_file() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(workspace.join("git")).expect("普通 git 目录");
    std::fs::write(workspace.join("a.md"), "# A\n").expect("笔记");
    std::fs::write(workspace.join("git").join("history.bundle"), "user data").expect("用户文件");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");
    let git = |args: &[&str]| {
        let output = runner::run_git(&workspace, args, GIT_TIMEOUT).expect("运行 Git");
        assert!(output.success, "git {:?} 失败：{}", args, output.stderr);
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "E2E"]);
    git(&["config", "user.email", "e2e@local"]);
    git(&["add", "-A"]);
    git(&["commit", "-m", "init", "--no-verify"]);

    let archive = holder.path().join("new-git.zip");
    create_backup(&root, &archive, true, None).expect("含 Git 备份");
    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let restored = restore(&archive, &target, "notes").expect("恢复");
    assert!(restored.git_restored);
    assert_eq!(
        std::fs::read_to_string(
            PathBuf::from(&restored.path)
                .join("git")
                .join("history.bundle")
        )
        .expect("用户文件"),
        "user data"
    );
}

/// F09：带 Git 历史恢复时，用户普通文件 `.quicknote-git-bundle` 不得被覆盖或删除。
#[test]
fn git_restore_keeps_user_file_named_quicknote_git_bundle() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(&workspace).expect("工作区");
    std::fs::write(workspace.join("a.md"), "# A\n").expect("笔记");
    std::fs::write(workspace.join(".quicknote-git-bundle"), "user data").expect("用户文件");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");
    let git = |args: &[&str]| {
        let output = runner::run_git(&workspace, args, GIT_TIMEOUT).expect("运行 Git");
        assert!(output.success, "git {:?} 失败：{}", args, output.stderr);
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "E2E"]);
    git(&["config", "user.email", "e2e@local"]);
    git(&["add", "-A"]);
    git(&["commit", "-m", "init", "--no-verify"]);

    let archive = holder.path().join("with-git.zip");
    let created = create_backup(&root, &archive, true, None).expect("含 Git 备份");
    assert!(created.include_git);

    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let restored = restore(&archive, &target, "notes").expect("恢复");
    assert!(restored.git_restored);
    assert_eq!(
        std::fs::read_to_string(PathBuf::from(&restored.path).join(".quicknote-git-bundle"))
            .expect("用户文件必须保留"),
        "user data"
    );
    // 内部临时载荷不得残留在恢复父目录。
    let leftovers: Vec<String> = std::fs::read_dir(&target)
        .expect("目标目录")
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| name.starts_with(".quicknote-git-bundle-"))
        .collect();
    assert!(leftovers.is_empty(), "残留临时载荷：{leftovers:?}");
}

/// F08：历史扫描输出被截断时停止处理，不能当作“无敏感文件”。
#[test]
fn history_scan_stops_on_truncated_output() {
    let mut text = String::new();
    for _ in 0..(MAX_HISTORY_LINES + 1) {
        text.push_str("Inbox/a.md\0");
    }
    assert!(sensitive_hits_from_log(&text).is_err());
    let hits = sensitive_hits_from_log("Inbox/a.md\0.env\0").expect("正常扫描");
    assert_eq!(hits, vec![".env".to_string()]);
}

/// F09：真实仓库包含 stash 时，声明、传输与恢复的 refs 范围一致。
#[test]
fn git_round_trip_restores_stash_and_all_refs() {
    let holder = tempfile::tempdir().expect("临时目录");
    let workspace = holder.path().join("notes");
    std::fs::create_dir_all(&workspace).expect("工作区");
    std::fs::write(workspace.join("a.md"), "# 已提交\n").expect("笔记");
    let root = WorkspaceRoot::new(&workspace).expect("根目录");
    let git = |args: &[&str]| {
        let output = runner::run_git(&workspace, args, GIT_TIMEOUT).expect("运行 Git");
        assert!(output.success, "git {:?} 失败：{}", args, output.stderr);
        output.stdout.trim().to_string()
    };
    git(&["init", "--quiet", "--initial-branch=main"]);
    git(&["config", "user.name", "E2E"]);
    git(&["config", "user.email", "e2e@local"]);
    git(&["add", "-A"]);
    git(&["commit", "-m", "init", "--no-verify"]);
    git(&["tag", "v1.0.0"]);
    git(&["branch", "feature"]);
    let main_sha = git(&["rev-parse", "refs/heads/main"]);
    let tag_sha = git(&["rev-parse", "refs/tags/v1.0.0"]);

    // 普通 git stash 产生 refs/stash。
    std::fs::write(workspace.join("a.md"), "# 被 stash\n").expect("修改");
    git(&["stash", "push", "-m", "wip"]);
    let stash_sha = git(&["rev-parse", "refs/stash"]);
    // 恢复工作树后的未提交内容：应随 ZIP 载荷保留。
    std::fs::write(workspace.join("a.md"), "# 未提交内容\n").expect("未提交修改");

    let archive = holder.path().join("stash.zip");
    let created = create_backup(&root, &archive, true, None).expect("含 Git 的备份");
    assert!(created.include_git);
    let manifest = read_manifest_of(&archive);
    let info = manifest.git.expect("Git 清单");
    for reference in [
        "refs/heads/main",
        "refs/heads/feature",
        "refs/tags/v1.0.0",
        "refs/stash",
    ] {
        assert!(
            info.refs.iter().any(|item| item == reference),
            "清单缺少引用：{reference}"
        );
    }
    assert!(info.bytes > 0);
    assert_eq!(info.sha256.len(), 64);
    assert_eq!(info.head.as_deref(), Some("main"));
    assert_eq!(info.head_commit.as_deref(), Some(main_sha.as_str()));

    let target = holder.path().join("restored");
    std::fs::create_dir_all(&target).expect("目标");
    let restored = restore(&archive, &target, "notes").expect("恢复含 stash 的备份");
    assert!(restored.git_restored);
    let restored_root = PathBuf::from(&restored.path);
    let restored_git = |args: &[&str]| {
        let output = runner::run_git(&restored_root, args, GIT_TIMEOUT).expect("运行恢复仓库 Git");
        assert!(output.success, "git {:?} 失败：{}", args, output.stderr);
        output.stdout.trim().to_string()
    };
    assert_eq!(restored_git(&["rev-parse", "refs/stash"]), stash_sha);
    assert_eq!(restored_git(&["rev-parse", "refs/heads/main"]), main_sha);
    assert_eq!(restored_git(&["rev-parse", "refs/tags/v1.0.0"]), tag_sha);
    assert_eq!(restored_git(&["symbolic-ref", "--short", "HEAD"]), "main");
    // 未提交内容来自 ZIP 载荷，恢复后仍保留。
    assert_eq!(
        std::fs::read_to_string(restored_root.join("a.md")).expect("读取"),
        "# 未提交内容\n"
    );
    let status = restored_git(&["status", "--porcelain"]);
    assert!(status.contains("a.md"), "未提交改动应当保留：{status}");
    // 临时引用命名空间不得残留。
    let temp = restored_git(&["for-each-ref", "--format=%(refname)", GIT_TEMP_REF_PREFIX]);
    assert!(temp.is_empty());
}
