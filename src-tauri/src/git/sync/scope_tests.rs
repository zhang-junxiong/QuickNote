//! Existing selective-sync regression coverage.

use super::changes::remote_folders;
use super::execute_confirmed;
use super::preview;
use super::preview::local_head;
use super::repository::git_ok;
use super::repository::git_show_bytes;
use super::Resolutions;
use super::SyncOptions;
use super::NETWORK_TIMEOUT;
use crate::domain::dto::SyncPreview;
use crate::domain::dto::SyncResult;
use crate::domain::error::AppError;
use crate::filesystem::paths::display_path;
use crate::git::payload;
use crate::git::scope;
use std::path::Path;
use std::path::PathBuf;
use std::sync::atomic::AtomicBool;

use std::fs;

use crate::services::workspace_registry::WorkspaceRegistry;

struct Device {
    root: PathBuf,
    registry: WorkspaceRegistry,
    workspace_id: String,
}

impl Device {
    fn register(parent: &Path, name: &str) -> Self {
        let workspace = parent.join(name);
        let root = workspace.join("notes");
        fs::create_dir_all(&root).unwrap();
        let mut registry = WorkspaceRegistry::load(&workspace.join("appdata"), None).unwrap();
        let workspace_id = registry.add(&root).unwrap().id;
        Self {
            root,
            registry,
            workspace_id,
        }
    }

    fn write(&self, path: &str, text: &str) {
        let file = self.root.join(path);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    fn plan(&self, options: &SyncOptions) -> SyncPreview {
        preview(&self.root, options, &Resolutions::new(), None, None).unwrap()
    }

    fn execute(
        &mut self,
        options: &SyncOptions,
        plan: &SyncPreview,
    ) -> Result<SyncResult, AppError> {
        execute_confirmed(
            &self.root,
            options,
            &Resolutions::new(),
            &AtomicBool::new(false),
            None,
            plan.revision.as_deref(),
            |stage, identity, marker| {
                self.registry.install_initial_sync(
                    &self.workspace_id,
                    &self.root,
                    stage,
                    identity,
                    marker,
                )
            },
        )
    }

    fn sync(&mut self, options: &SyncOptions) -> SyncResult {
        let plan = self.plan(options);
        assert!(plan.can_auto_sync, "blocked sync: {:?}", plan.warnings);
        self.execute(options, &plan).unwrap()
    }
}

fn scoped_options(remote: &Path, device: &str, folders: &[&str]) -> SyncOptions {
    SyncOptions {
        remote_url: display_path(remote),
        branch: "main".into(),
        device: device.into(),
        binding_revision: None,
        folders: if folders.is_empty() {
            None
        } else {
            scope::normalize(Some(
                folders.iter().map(|folder| (*folder).into()).collect(),
            ))
            .unwrap()
        },
    }
}

fn seed_shared_branch(parent: &Path) -> PathBuf {
    let remote = parent.join("shared.git");
    git_ok(
        parent,
        &[
            "init",
            "--bare",
            "--initial-branch=main",
            &display_path(&remote),
        ],
        NETWORK_TIMEOUT,
        None,
    )
    .unwrap();
    let mut seed = Device::register(parent, "seed");
    seed.write("Alpha/note.md", "# Alpha original\n");
    seed.write("Beta/note.md", "# Beta original\n");
    seed.write("Shared/common.md", "# Shared notes\n");
    seed.write("root.md", "# Root note\n");
    seed.write("assets/images/shared.png", "test image payload\n");
    assert!(seed.sync(&scoped_options(&remote, "seed", &[])).pushed);
    remote
}

fn assert_remote(remote: &Path, path: &str, bytes: &[u8]) {
    assert_eq!(
        git_show_bytes(remote, "refs/heads/main", path)
            .unwrap()
            .as_deref(),
        Some(bytes),
        "remote changed unexpectedly: {path}"
    );
}

#[test]
fn vault_sync_roundtrips_ciphertext_and_preserves_both_sides_of_a_conflict() {
    use crate::services::vault::{test_vault_bytes, VAULT_FILE};

    let temp = tempfile::tempdir().unwrap();
    let remote = seed_shared_branch(temp.path());
    let mut a = Device::register(temp.path(), "vault-a");
    let mut b = Device::register(temp.path(), "vault-b");
    let whole = scoped_options(&remote, "whole", &[]);
    a.sync(&whole);
    let initial = payload::vault_fixture();
    fs::write(a.root.join(VAULT_FILE), initial).unwrap();
    a.write("Inbox/never-sync.keyx", "synthetic-key");
    let plan = a.plan(&whole);
    assert!(plan
        .local_changes
        .iter()
        .any(|row| row.path == VAULT_FILE && row.is_binary));
    assert!(!plan
        .local_changes
        .iter()
        .any(|row| row.path.ends_with(".keyx")));
    assert!(a.execute(&whole, &plan).unwrap().pushed);
    assert_remote(&remote, VAULT_FILE, initial);
    assert!(
        git_show_bytes(&remote, "refs/heads/main", "Inbox/never-sync.keyx")
            .unwrap()
            .is_none()
    );
    let plan = b.plan(&whole);
    assert!(
        plan.initial_pull
            && plan
                .remote_changes
                .iter()
                .any(|row| row.path == VAULT_FILE && row.is_binary)
    );
    b.execute(&whole, &plan).unwrap();
    assert_eq!(fs::read(b.root.join(VAULT_FILE)).unwrap(), initial);

    // A clean, tracked vault must not be removed by a scope contraction.
    let folders = vec!["Alpha".to_string()];
    let blocked =
        crate::services::sync::set_folder_scope(&b.root, temp.path(), "device-b", Some(folders))
            .unwrap_err();
    assert!(blocked.message.contains("保险库"));
    assert_eq!(fs::read(b.root.join(VAULT_FILE)).unwrap(), initial);
    let mut selected = Device::register(temp.path(), "selected");
    let selected_options = scoped_options(&remote, "selected", &["Alpha"]);
    let plan = selected.plan(&selected_options);
    assert!(!plan.remote_changes.iter().any(|row| row.path == VAULT_FILE));
    selected.execute(&selected_options, &plan).unwrap();
    assert!(!selected.root.join(VAULT_FILE).exists());
    assert_remote(&remote, VAULT_FILE, initial);

    let alice = test_vault_bytes("alice-vault");
    let bob = test_vault_bytes("bob-vault");
    fs::write(a.root.join(VAULT_FILE), &alice).unwrap();
    fs::write(b.root.join(VAULT_FILE), &bob).unwrap();
    assert!(a.sync(&whole).pushed);
    let plan = b.plan(&whole);
    assert!(!plan.can_auto_sync);
    assert!(plan
        .conflicts
        .iter()
        .any(|row| row.path == VAULT_FILE && row.is_binary));
    let detail = super::conflict_detail(&b.root, "main", VAULT_FILE, None).unwrap();
    assert!(
        detail.is_binary
            && detail.local_content.is_none()
            && detail.remote_content.is_none()
            && detail.base_content.is_none()
    );
    assert!(b.execute(&whole, &plan).is_err());
    assert_eq!(fs::read(b.root.join(VAULT_FILE)).unwrap(), bob);
    assert_remote(&remote, VAULT_FILE, &alice);
}

#[test]
fn remote_folder_listing_handles_trees_over_the_text_output_limit() {
    let temp = tempfile::tempdir().unwrap();
    let device = Device::register(temp.path(), "large-tree");
    let expected: Vec<String> = (0..600)
        .map(|index| format!("{index:03}-{}", "notes".repeat(24)))
        .collect();
    for folder in &expected {
        device.write(&format!("{folder}/note.md"), "# Note\n");
    }
    git_ok(
        &device.root,
        &["init", "--initial-branch=main"],
        NETWORK_TIMEOUT,
        None,
    )
    .unwrap();
    git_ok(&device.root, &["add", "--all"], NETWORK_TIMEOUT, None).unwrap();
    let tree = git_ok(&device.root, &["write-tree"], NETWORK_TIMEOUT, None).unwrap();
    assert_eq!(remote_folders(&device.root, &tree).unwrap(), expected);
}

#[test]
fn selective_sync_two_devices_share_one_branch_without_deleting_excluded_paths() {
    let temp = tempfile::tempdir().unwrap();
    let remote = seed_shared_branch(temp.path());
    let mut a = Device::register(temp.path(), "device-a");
    let mut b = Device::register(temp.path(), "device-b");
    let opts_a = scoped_options(&remote, "A", &["Shared", "Alpha"]);
    let opts_b = scoped_options(&remote, "B", &["Shared", "Beta"]);
    let root_before = local_head(&remote);

    for (device, options, selected, hidden) in [
        (&mut a, &opts_a, "Alpha", "Beta"),
        (&mut b, &opts_b, "Beta", "Alpha"),
    ] {
        let plan = device.plan(options);
        assert!(
            plan.initial_pull && plan.can_auto_sync,
            "{:?}",
            plan.warnings
        );
        assert!(plan.available_folders.iter().any(|path| path == hidden));
        assert!(plan
            .remote_changes
            .iter()
            .any(|change| { change.path == format!("{selected}/note.md") }));
        assert!(!plan.remote_changes.iter().any(|change| {
            change.path == format!("{hidden}/note.md") || change.path == "root.md"
        }));
        assert!(!device.root.join(".git").exists());
        let result = device.execute(options, &plan).unwrap();
        assert!(result.success && !result.pushed && !result.committed);
        assert!(device.root.join(selected).join("note.md").is_file());
        assert!(device.root.join("Shared/common.md").is_file());
        assert!(device.root.join("assets/images/shared.png").is_file());
        assert!(device.root.join(payload::IDENTITY_PATH).is_file());
        assert!(!device.root.join(hidden).exists());
        assert!(!device.root.join("root.md").exists());
        scope::validate_index(&device.root, options.folders.as_deref()).unwrap();
    }
    assert_eq!(local_head(&remote), root_before);
    let a_identity = a.registry.verify_and_upgrade(&a.workspace_id).unwrap();
    let b_identity = b.registry.verify_and_upgrade(&b.workspace_id).unwrap();
    assert_ne!(a_identity.id, b_identity.id);
    assert_eq!(a_identity.lineage_id, b_identity.lineage_id);

    a.write("Alpha/note.md", "# Alpha from A\n");
    a.write("Shared/a.md", "# Shared from A\n");
    b.write("Beta/note.md", "# Beta from B\n");
    b.write("Shared/b.md", "# Shared from B\n");
    assert!(a.sync(&opts_a).pushed);
    let plan_b = b.plan(&opts_b);
    assert!(plan_b.can_auto_sync && plan_b.behind > 0);
    assert!(plan_b
        .remote_changes
        .iter()
        .any(|change| change.path == "Shared/a.md"));
    assert!(!plan_b
        .remote_changes
        .iter()
        .any(|change| change.path.starts_with("Alpha/")));
    let divergent_merge = b.execute(&opts_b, &plan_b).unwrap();
    assert!(divergent_merge.committed && divergent_merge.merged && divergent_merge.pushed);
    assert!(a.sync(&opts_a).merged);
    assert!(a.root.join("Shared/b.md").is_file());
    assert!(b.root.join("Shared/a.md").is_file());
    assert!(!a.root.join("Beta").exists());
    assert!(!b.root.join("Alpha").exists());
    assert_remote(&remote, "Alpha/note.md", b"# Alpha from A\n");
    assert_remote(&remote, "Beta/note.md", b"# Beta from B\n");
    assert_remote(&remote, "root.md", b"# Root note\n");
    assert_remote(&remote, "Shared/a.md", b"# Shared from A\n");
    assert_remote(&remote, "Shared/b.md", b"# Shared from B\n");

    let stale = a.plan(&opts_a);
    let expanded = scoped_options(&remote, "A", &["Alpha", "Beta", "Shared"]);
    scope::apply(
        &a.root,
        opts_a.folders.as_deref(),
        expanded.folders.as_deref(),
    )
    .unwrap();
    assert_eq!(
        fs::read(a.root.join("Beta/note.md")).unwrap(),
        b"# Beta from B\n"
    );
    let fresh = a.plan(&expanded);
    assert!(fresh.can_auto_sync);
    assert_ne!(fresh.revision, stale.revision);
    assert!(a.execute(&expanded, &stale).is_err());

    a.write("Beta/note.md", "# Unsynchronized local edit\n");
    assert!(scope::apply(
        &a.root,
        expanded.folders.as_deref(),
        opts_a.folders.as_deref()
    )
    .is_err());
    assert_eq!(
        fs::read(a.root.join("Beta/note.md")).unwrap(),
        b"# Unsynchronized local edit\n"
    );
    a.write("Beta/note.md", "# Beta from B\n");
    scope::apply(
        &a.root,
        expanded.folders.as_deref(),
        opts_a.folders.as_deref(),
    )
    .unwrap();
    assert!(!a.root.join("Beta").exists());
    let narrowed = a.plan(&opts_a);
    assert!(narrowed.can_auto_sync && narrowed.local_changes.is_empty());
    assert!(!a.execute(&opts_a, &narrowed).unwrap().pushed);
    assert_remote(&remote, "Beta/note.md", b"# Beta from B\n");

    let root = crate::filesystem::paths::WorkspaceRoot::new(&a.root).unwrap();
    let archive = temp.path().join("selective-backup.zip");
    let error = crate::services::backup::create_backup(&root, &archive, true, None).unwrap_err();
    assert!(error.message.contains("全部目录"));
    assert!(!archive.exists());
    let backup = crate::services::backup::create_backup(&root, &archive, false, None).unwrap();
    assert!(backup
        .warnings
        .iter()
        .any(|warning| warning.contains("本机")));
    assert!(archive.is_file());
}

#[test]
fn selective_sync_never_silently_uploads_outside_worktree_or_commit_history() {
    let temp = tempfile::tempdir().unwrap();
    let remote = seed_shared_branch(temp.path());
    let mut device = Device::register(temp.path(), "device");
    let options = scoped_options(&remote, "A", &["Alpha"]);
    device.sync(&options);
    let remote_before = local_head(&remote);
    let previously_approved = device.plan(&options);
    assert!(previously_approved.can_auto_sync && previously_approved.revision.is_some());

    device.write("LocalOnly/draft.md", "# Local only\n");
    let outside = device.plan(&options);
    assert!(!outside.can_auto_sync && outside.revision.is_none());
    assert!(device.execute(&options, &previously_approved).is_err());
    assert_eq!(
        fs::read(device.root.join("LocalOnly/draft.md")).unwrap(),
        b"# Local only\n"
    );
    fs::remove_file(device.root.join("LocalOnly/draft.md")).unwrap();

    // An external editor can create and commit an excluded change before a scope is applied.
    // The final tree equals the remote, but the pending commit still contains the excluded text.
    scope::apply(&device.root, options.folders.as_deref(), None).unwrap();
    device.write("Beta/note.md", "# Excluded change in commit history\n");
    for message in ["external change", "undo external change"] {
        git_ok(
            &device.root,
            &["add", "--", "Beta/note.md"],
            NETWORK_TIMEOUT,
            None,
        )
        .unwrap();
        git_ok(
            &device.root,
            &["commit", "-m", message],
            NETWORK_TIMEOUT,
            None,
        )
        .unwrap();
        device.write("Beta/note.md", "# Beta original\n");
    }
    scope::apply(&device.root, None, options.folders.as_deref()).unwrap();
    let hidden_history = device.plan(&options);
    assert!(hidden_history.ahead >= 2);
    assert!(!hidden_history.can_auto_sync && hidden_history.revision.is_none());
    assert_eq!(local_head(&remote), remote_before);
    assert_remote(&remote, "Beta/note.md", b"# Beta original\n");
}
