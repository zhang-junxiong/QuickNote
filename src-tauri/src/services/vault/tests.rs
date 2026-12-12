use super::*;

fn workspace(root: &std::path::Path) -> WorkspaceScope {
    WorkspaceScope {
        id: Uuid::new_v4().to_string(),
        root: WorkspaceRoot::new(root).unwrap(),
        partition: "test".into(),
    }
}

fn password() -> Zeroizing<String> {
    Zeroizing::new("fixture-虚构主密码-only".into())
}

fn create_entry() -> Change {
    Change::Save(Edit {
        id: None,
        title: "SYNTHETIC-SERVICE-39".into(),
        username: "synthetic-user".into(),
        secret: Some("synthetic-secret-083".into()),
        notes: "临时中文保密备注".into(),
    })
}

#[test]
fn encrypted_roundtrip_keeps_plaintext_out_of_disk_and_summary_and_preserves_unsent_secret() {
    let temp = tempfile::tempdir().unwrap();
    let scope = workspace(temp.path());
    let vault = Vault::default();
    let token = vault
        .open(&scope, password(), true, || Ok(()))
        .unwrap()
        .session_id;
    let view = vault
        .update(&scope, &token, create_entry(), || Ok(()))
        .unwrap();
    let id = view.entries[0].id.clone();
    assert_eq!(
        vault
            .update(&scope, &token, create_entry(), || Ok(()))
            .err()
            .unwrap()
            .code,
        ErrorCode::VaultLocked
    );
    let token = view.session_id.clone();
    let summary = serde_json::to_string(&view).unwrap();
    assert!(!summary.contains("synthetic-secret") && !summary.contains("临时中文"));
    let encrypted = fs::read(temp.path().join(VAULT_FILE)).unwrap();
    for plain in [
        "SYNTHETIC-SERVICE-39",
        "synthetic-user",
        "synthetic-secret-083",
        "临时中文保密备注",
        &password(),
    ] {
        assert!(!encrypted
            .windows(plain.len())
            .any(|chunk| chunk == plain.as_bytes()));
    }
    assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
    let other = tempfile::tempdir().unwrap();
    let second = workspace(other.path());
    fs::write(other.path().join(VAULT_FILE), encrypted).unwrap();
    assert!(vault.reveal(&second, &token, &id).is_err());
    let independent = Vault::default();
    let opened = independent
        .open(&second, password(), false, || Ok(()))
        .unwrap();
    assert_ne!(token, opened.session_id);
    assert_eq!(
        independent.notes(&second, &opened.session_id, &id).unwrap(),
        "临时中文保密备注"
    );
    let update = Change::Save(Edit {
        id: Some(id.clone()),
        title: "改名".into(),
        username: String::new(),
        secret: None,
        notes: String::new(),
    });
    let edited = independent
        .update(&second, &opened.session_id, update, || Ok(()))
        .unwrap();
    assert_eq!(
        independent
            .reveal(&second, &edited.session_id, &id)
            .unwrap(),
        "synthetic-secret-083"
    );
    let deleted = independent
        .update(
            &second,
            &edited.session_id,
            Change::Delete(id.clone()),
            || Ok(()),
        )
        .unwrap();
    assert!(deleted.entries.is_empty());
    independent.close(&deleted.session_id);
    assert!(independent
        .open(&second, password(), false, || Ok(()))
        .unwrap()
        .entries
        .is_empty());
    assert_eq!(
        vault.reveal(&scope, &token, &id).unwrap(),
        "synthetic-secret-083"
    );
}

#[test]
fn replacing_vault_or_expiring_a_session_rejects_late_reads_and_edits() {
    let dir = tempfile::tempdir().unwrap();
    let scope = workspace(dir.path());
    let vault = Vault::default();
    let path = dir.path().join(VAULT_FILE);
    let token = vault
        .open(&scope, password(), true, || Ok(()))
        .unwrap()
        .session_id;
    let old = fs::read(&path).unwrap();
    vault.slot().session.as_mut().unwrap().touched = Instant::now() - IDLE;
    assert_eq!(
        vault.touch(&scope, &token).unwrap_err().code,
        ErrorCode::VaultLocked
    );
    assert!(vault.slot().session.is_none());
    let new_token = vault
        .open(&scope, password(), false, || Ok(()))
        .unwrap()
        .session_id;
    vault.close(&token);
    vault.touch(&scope, &new_token).unwrap();
    let delayed = vault.update(&scope, &new_token, create_entry(), || {
        vault.lock_all();
        Ok(())
    });
    assert_eq!(delayed.err().unwrap().code, ErrorCode::VaultLocked);
    assert_eq!(fs::read(&path).unwrap(), old);
    let token = vault
        .open(&scope, password(), false, || Ok(()))
        .unwrap()
        .session_id;
    let replacement = test_vault_bytes("other-device");
    fs::write(&path, &replacement).unwrap();
    assert_eq!(
        vault
            .update(&scope, &token, create_entry(), || Ok(()))
            .err()
            .unwrap()
            .code,
        ErrorCode::VaultChanged
    );
    assert_eq!(
        vault.touch(&scope, &token).unwrap_err().code,
        ErrorCode::VaultLocked
    );
    assert_eq!(fs::read(path).unwrap(), replacement);
}

#[test]
fn never_overwrite_unknown_files_or_follow_linked_vaults() {
    let root = tempfile::tempdir().unwrap();
    let scope = workspace(root.path());
    let vault = Vault::default();
    let file = root.path().join(VAULT_FILE);
    fs::write(&file, b"not a vault").unwrap();
    assert!(vault.open(&scope, password(), true, || Ok(())).is_err());
    assert_eq!(fs::read(&file).unwrap(), b"not a vault");
    fs::remove_file(&file).unwrap();
    let outside = tempfile::NamedTempFile::new().unwrap();
    fs::write(outside.path(), test_vault_bytes("unrelated")).unwrap();
    fs::hard_link(outside.path(), &file).unwrap();
    assert!(exists(&scope.root).is_err());
    assert!(vault.open(&scope, password(), false, || Ok(())).is_err());
}
