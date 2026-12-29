use super::*;
const NOTE: &str = "日记/第一篇.md";
fn put(root: &Path, file: &str, data: &[u8]) {
    let file = root.join(file);
    fs::create_dir_all(file.parent().unwrap()).unwrap();
    fs::write(file, data).unwrap();
}
fn sample() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("保管库");
    let parent = tmp.path().join("输出");
    fs::create_dir(&parent).unwrap();
    put(&root, NOTE, b"Hello");
    put(
        &root,
        "项目/计划.md",
        "# 计划\n\n## 时间\n[原链](../日记/第一篇.md)".as_bytes(),
    );
    put(&root, "图片/封 面.png", b"PNG");
    put(&root, ".obsidian/plugins/data.json", b"private");
    put(&root, ".git/index", b"private");
    put(&root, ".trash/a.md", b"private");
    put(&root, "笔记.canvas", b"{}");
    (tmp, root, parent)
}
fn request(root: &Path, parent: &Path) -> Request {
    Request {
        source_root: display_path(root),
        parent: destination(parent).unwrap(),
        name: "新副本".into(),
        expected_revision: preview(root).unwrap().revision,
    }
}
#[test]
fn imports_aliases_headings_images_and_preserves_markdown_in_code_and_frontmatter() {
    let (_tmp, root, parent) = sample();
    let md="---\r\nexample: '[[计划]]'\r\n---\r\n# 记录\r\n[[计划#时间|日程]]\r\n![[图片/封 面.png|350]]\r\n\r\n`[[未转换]]`\r\n\r\n```markdown\r\n[[计划]]\r\n```\r\n[原链](../项目/计划.md)\r\n";
    put(&root, NOTE, md.as_bytes());
    let plan = preview(&root).unwrap();
    assert_eq!(plan.notes.len(), 2);
    assert_eq!(plan.attachments, ["图片/封 面.png"]);
    assert_eq!(plan.converted, 2, "{:?}", plan.examples);
    assert_eq!(plan.skipped.len(), 4);
    assert!(plan.warnings.iter().any(|s| s.contains("尺寸")));
    assert!(!root.join(".quicknote").exists());
    assert_eq!(fs::read_dir(&parent).unwrap().count(), 0);
    let result = copy(request(&root, &parent), &[]).unwrap();
    let output = Path::new(&result.path);
    let converted = fs::read_to_string(output.join(NOTE)).unwrap();
    assert_eq!(
        converted,
        md.replace("[[计划#时间|日程]]", "[日程](../项目/计划.md#时间)")
            .replace(
                "![[图片/封 面.png|350]]",
                "![图片/封 面.png](../图片/封%20面.png)"
            )
    );
    assert_eq!(fs::read_to_string(root.join(NOTE)).unwrap(), md);
    assert!(!root.join(".quicknote").exists());
    assert!(!output.join(".obsidian").exists());
    assert!(!output.join(".git").exists());
    assert!(!output.join("笔记.canvas").exists());
    let vault = WorkspaceRoot::new(output).unwrap();
    let catalog = crate::services::attachments::audit(&vault).unwrap();
    assert!(catalog.files[0].notes.contains(NOTE));
    let delivery = crate::services::portable_note::delivery::prepare(&vault, &plan.notes).unwrap();
    let report = serde_json::to_value(delivery.preview).unwrap();
    assert_eq!(report["attachments"][0], "图片/封 面.png");
    assert_eq!(report["unavailable"], serde_json::json!([]));
}
#[test]
fn missing_and_ambiguous_links_remain_literal_and_never_cross_the_source() {
    let (_tmp, root, parent) = sample();
    put(&root, "其他/计划.md", b"other");
    let md =
        "[[计划]] [[缺失]] [[../../逃逸]] [[项目/计划#^段落]] ![[项目/计划]] [[#当天]]\n\n## 当天";
    put(&root, NOTE, md.as_bytes());
    let plan = preview(&root).unwrap();
    assert_eq!(plan.converted, 2);
    assert_eq!(plan.warnings.len(), 5, "{:?}", plan.warnings);
    assert!(plan.warnings[0].contains("同名"));
    copy(request(&root, &parent), &[]).unwrap();
    let next = fs::read_to_string(parent.join("新副本").join(NOTE)).unwrap();
    assert!(next.contains("[[计划]] [[缺失]] [[../../逃逸]] [[项目/计划#^段落]]"));
    assert!(next.contains("[项目/计划](../项目/计划.md)"));
}
#[test]
fn cancelled_or_stale_import_does_not_publish_or_leave_a_partial_folder() {
    let (_tmp, root, parent) = sample();
    let old = request(&root, &parent);
    put(&root, NOTE, b"Other");
    assert_eq!(
        copy(old, &[]).unwrap_err().code,
        ErrorCode::ExternalModificationConflict
    );
    let old = request(&root, &parent);
    put(&root, "图片/封 面.png", b"NEW");
    assert!(copy(old, &[]).is_err());
    assert_eq!(fs::read_dir(&parent).unwrap().count(), 0);
    let old = request(&root, &parent);
    put(&root, "新笔记.md", b"new");
    assert!(copy(old, &[]).is_err());
    assert!(copy(request(&root, &parent), &[]).is_ok());
    let original = parent.join("新副本").join(NOTE);
    fs::write(&original, "用户编辑").unwrap();
    assert!(copy(request(&root, &parent), &[]).is_err());
    assert_eq!(fs::read_to_string(original).unwrap(), "用户编辑");
}
#[test]
fn refuses_protected_paths_aliases_hardlinks_and_parent_changes() {
    let (tmp, root, parent) = sample();
    assert!(copy(request(&root, &root), &[]).is_err());
    assert!(copy(request(&root, &parent), std::slice::from_ref(&parent)).is_err());
    for name in [
        "../逃逸",
        "C:/外部",
        "CON",
        "folder.",
        "nested/notes",
        ".git",
        "..",
        "",
    ] {
        let mut req = request(&root, &parent);
        req.name = name.into();
        assert!(copy(req, &[]).is_err(), "{name}");
    }
    let original = request(&root, &parent);
    fs::rename(&parent, tmp.path().join("另一个")).unwrap();
    fs::create_dir(&parent).unwrap();
    assert!(copy(original, &[]).is_err());
    fs::hard_link(root.join(NOTE), root.join("alias.md")).unwrap();
    assert!(preview(&root).is_err());
}

#[test]
fn direct_vault_use_warns_before_registration_backup_and_export() {
    let (_tmp, root, _) = sample();
    put(&root, NOTE, "[[计划]] ![[封 面.png]]".as_bytes());
    let warning = workspace::inspect(&root).unwrap();
    assert!(warning.warnings.iter().any(|msg| msg.contains("Obsidian")));
    assert!(!root.join(".quicknote").exists());
    let vault = WorkspaceRoot::new(&root).unwrap();
    let preview = super::super::backup::preview_backup(&vault, false, None, None).unwrap();
    assert!(preview.warnings.iter().any(|msg| msg.contains("插件")));
    let delivery = super::super::portable_note::delivery::prepare(
        &vault,
        &[NOTE.into(), "项目/计划.md".into()],
    )
    .unwrap();
    let dto = serde_json::to_value(delivery.preview).unwrap();
    assert!(dto["unavailable"][0].as_str().unwrap().contains("双链"));
    assert!(!unconverted("`[[示例]]`\n\n```\n![[example.png]]\n```"));
    assert!(unconverted("![[sample.png]]"));
}
