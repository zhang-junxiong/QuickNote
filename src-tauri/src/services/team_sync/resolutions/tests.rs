use super::*;

fn check(
    root: &WorkspaceRoot,
    local: &Files,
    remote: &Files,
    base: &Files,
    review: &str,
    items: &[(&str, Choice)],
) -> Result<(String, TransferPlan), AppError> {
    let mut plan = make_plan(base, local, remote);
    let picks = Decisions {
        original_revision: review.to_owned(),
        choices: items
            .iter()
            .map(|(p, c)| Selection {
                path: p.to_string(),
                choice: *c,
            })
            .collect(),
    };
    let (token, _) = apply(
        "original",
        &picks,
        &mut plan,
        Sources {
            root,
            local,
            remote,
            reserved: &mut reserved_paths(remote.keys().chain(local.keys()).chain(base.keys())),
        },
    )?;
    Ok((token, plan))
}

#[test]
fn mixed_conflicts_resolve_only_the_reviewed_paths_and_deletion_sides() {
    let temp = tempfile::tempdir().unwrap();
    let root = WorkspaceRoot::new(temp.path()).unwrap();
    let make = |list: &[(&str, &str)]| {
        list.iter()
            .map(|(a, b)| (a.to_string(), b.to_string()))
            .collect::<Files>()
    };
    let base = make(&[("old.md", "a"), ("gone.png", "b")]);
    let local = make(&[("A.md", "mine"), ("gone.png", "new")]);
    let remote = make(&[("A.md", "other"), ("old.md", "modified")]);
    let choices = [
        ("A.md", Choice::Both),
        ("old.md", Choice::Remote),
        ("gone.png", Choice::Remote),
    ];
    let run = |opts: &[(&str, Choice)]| check(&root, &local, &remote, &base, "original", opts);
    let (rev, plan) = run(&choices).unwrap();
    assert_eq!(plan.download["old.md"].as_deref(), Some("modified"));
    assert_eq!(plan.download["gone.png"], None);
    assert!(!plan.next.contains_key("gone.png"));
    assert_eq!(plan.next["A.md"], "mine");
    assert_eq!(plan.next["A-云端副本-other.md"], "other");
    assert_eq!(run(&choices).unwrap().0, rev);
    let next = make_plan(&plan.next, &plan.next, &plan.next);
    assert!(next.download.is_empty() && next.upload.is_empty() && next.conflicts.is_empty());
    let mut changed = choices;
    changed[0].1 = Choice::Local;
    assert_ne!(run(&changed).unwrap().0, rev);
    fs::write(temp.path().join("A-云端副本-other.md"), "existing").unwrap();
    let (new_rev, new) = run(&choices).unwrap();
    assert_ne!(new_rev, rev);
    assert!(new.next.contains_key("A-云端副本-other-1.md"));
    assert!(!new.upload.contains_key("A-云端副本-other.md"));
    assert!(check(&root, &local, &remote, &base, "stale", &choices).is_err());
    assert!(run(&choices[..1]).is_err());
    assert!(run(&[choices[0], choices[0], choices[2]]).is_err());
    assert!(run(&[choices[0], ("../alien.md", Choice::Local), choices[2]]).is_err());
    assert!(run(&[choices[0], ("old.md", Choice::Both), choices[2]]).is_err());
}

#[test]
fn never_allow_ordinary_resolution_of_vault_conflicts() {
    let temp = tempfile::tempdir().unwrap();
    let root = WorkspaceRoot::new(temp.path()).unwrap();
    let local = Files::from([(VAULT_FILE.into(), "local".into())]);
    let remote = Files::from([(VAULT_FILE.into(), "remote".into())]);
    for pick in [Choice::Local, Choice::Remote, Choice::Both] {
        assert!(check(
            &root,
            &local,
            &remote,
            &Files::new(),
            "original",
            &[(VAULT_FILE, pick)]
        )
        .is_err());
    }
}
