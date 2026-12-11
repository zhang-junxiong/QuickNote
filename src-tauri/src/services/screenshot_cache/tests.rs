use super::*;

const ID: &str = "ocr-workspace-a";

fn fixture() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let data = temp.path().join("appdata");
    let notes = temp.path().join("notes");
    fs::create_dir(&data).unwrap();
    fs::create_dir(&notes).unwrap();
    (temp, data, notes.canonicalize().unwrap())
}

fn path(data: &Path, id: &str) -> PathBuf {
    data.join("ocr")
        .join(workspace_partition(id))
        .join("cache.json")
}

fn open(data: &Path, notes: &Path, id: &str) -> ScreenshotCache {
    ScreenshotCache::open(data, notes, id, Some(&hash(b"test-engine-and-models")))
}

fn insert(cache: &mut ScreenshotCache, image: &[u8], text: &str) {
    assert_eq!(
        cache.recognize(image, || Ok(text.to_owned())).unwrap(),
        text
    );
}

#[test]
fn reopening_hits_but_changed_images_or_engine_require_recognition() {
    let (_temp, data, notes) = fixture();
    let mut cache = open(&data, &notes, ID);
    insert(&mut cache, b"png-v1", "旧图片 QN7429");
    cache.flush();
    drop(cache);
    let mut reopened = open(&data, &notes, ID);
    assert_eq!(
        reopened
            .recognize(b"png-v1", || panic!("must hit disk"))
            .unwrap(),
        "旧图片 QN7429"
    );
    insert(&mut reopened, b"png-v2", "修改过的图片");
    drop(reopened);
    let mut changed = ScreenshotCache::open(&data, &notes, ID, Some(&hash(b"new-model")));
    insert(&mut changed, b"png-v1", "升级后的识别结果");
}

#[test]
fn identities_isolate_reused_roots_and_reject_copied_cache_files() {
    let (_temp, data, notes) = fixture();
    let mut first = open(&data, &notes, ID);
    insert(&mut first, b"same-image", "private A");
    first.flush();
    let mut second = open(&data, &notes, "ocr-workspace-b");
    insert(&mut second, b"same-image", "private B");
    second.flush();
    drop((first, second));
    fs::copy(path(&data, ID), path(&data, "ocr-workspace-b")).unwrap();
    let mut replaced = open(&data, &notes, "ocr-workspace-b");
    insert(&mut replaced, b"same-image", "B rebuilt, never A");
    assert!(!notes.join("ocr").exists());
}

#[test]
fn corruption_unknown_versions_and_oversized_files_rebuild() {
    let (_temp, data, notes) = fixture();
    let mut original = open(&data, &notes, ID);
    insert(&mut original, b"image", "old");
    original.flush();
    let original_bytes = fs::read(path(&data, ID)).unwrap();
    drop(original);
    let mut version: serde_json::Value = serde_json::from_slice(&original_bytes).unwrap();
    version["version"] = serde_json::json!(999);
    let mut duplicate: serde_json::Value = serde_json::from_slice(&original_bytes).unwrap();
    let entry = duplicate["entries"][0].clone();
    duplicate["entries"].as_array_mut().unwrap().push(entry);
    for invalid in [
        b"broken JSON".to_vec(),
        serde_json::to_vec(&version).unwrap(),
        serde_json::to_vec(&duplicate).unwrap(),
        vec![b' '; MAX_CACHE_BYTES + 1],
    ] {
        fs::write(path(&data, ID), invalid).unwrap();
        let mut cache = open(&data, &notes, ID);
        insert(&mut cache, b"image", "rebuilt");
        cache.flush();
        drop(cache);
        let mut reopened = open(&data, &notes, ID);
        assert_eq!(
            reopened.recognize(b"image", || panic!("rebuilt")).unwrap(),
            "rebuilt"
        );
    }
}

#[test]
fn recognition_errors_do_not_poison_the_cache_or_overwrite_existing_entries() {
    let (_temp, data, notes) = fixture();
    let mut cache = open(&data, &notes, ID);
    insert(&mut cache, b"good", "keep");
    cache.flush();
    let before = fs::read(path(&data, ID)).unwrap();
    assert!(cache
        .recognize(b"broken", || Err(AppError::invalid_argument("bad image")))
        .is_err());
    cache.flush();
    assert_eq!(fs::read(path(&data, ID)).unwrap(), before);
    insert(&mut cache, b"broken", "retry succeeded");
}

#[test]
fn count_and_encoded_byte_limits_evict_oldest_entries() {
    let (_temp, data, notes) = fixture();
    let mut cache = open(&data, &notes, ID);
    for number in 0_u32..128 {
        insert(&mut cache, &number.to_le_bytes(), "recognized");
    }
    cache
        .recognize(&0_u32.to_le_bytes(), || panic!("LRU hit"))
        .unwrap();
    insert(&mut cache, &128_u32.to_le_bytes(), "new");
    assert_eq!(cache.data.entries.len(), 128);
    assert!(cache
        .data
        .entries
        .iter()
        .any(|entry| entry.image == hash(&0_u32.to_le_bytes())));
    assert!(!cache
        .data
        .entries
        .iter()
        .any(|entry| entry.image == hash(&1_u32.to_le_bytes())));
    let escaped = "\0".repeat(MAX_TEXT_BYTES);
    for number in 200_u32..220 {
        insert(&mut cache, &number.to_le_bytes(), &escaped);
    }
    cache.flush();
    assert!(fs::metadata(path(&data, ID)).unwrap().len() <= MAX_CACHE_BYTES as u64);
    assert!(cache.data.entries.len() < 20);
    drop(cache);
    let mut reopened = open(&data, &notes, ID);
    assert_eq!(
        reopened
            .recognize(&219_u32.to_le_bytes(), || panic!("newest kept"))
            .unwrap(),
        escaped
    );
}

#[test]
fn cache_unavailable_or_in_workspace_still_returns_recognition() {
    let (temp, data, notes) = fixture();
    let blocked = temp.path().join("not-a-directory");
    fs::write(&blocked, "untouched").unwrap();
    for directory in [&blocked, &notes] {
        let mut cache = open(directory, &notes, ID);
        insert(&mut cache, b"image", "available without cache");
        cache.flush();
        assert!(cache.disk.is_none());
    }
    assert_eq!(fs::read_to_string(&blocked).unwrap(), "untouched");
    assert!(!notes.join("ocr").exists());
    let mut unknown = ScreenshotCache::open(&data, &notes, ID, None);
    insert(&mut unknown, b"image", "system OCR");
    unknown.flush();
    assert!(!data.join("ocr").exists());
    assert_eq!(
        unknown
            .recognize(b"image", || panic!("same page still reuses"))
            .unwrap(),
        "system OCR"
    );
}

#[test]
fn workspace_inside_appdata_never_receives_ocr_cache_files() {
    for is_partition in [false, true] {
        let (_temp, data, _notes) = fixture();
        let notes = if is_partition {
            data.join("ocr").join(workspace_partition(ID))
        } else {
            data.join("ocr")
        };
        fs::create_dir_all(&notes).unwrap();
        let notes = notes.canonicalize().unwrap();
        let mut cache = open(&data, &notes, ID);
        insert(
            &mut cache,
            b"image",
            "recognized without writing into workspace",
        );
        cache.flush();
        assert!(cache.disk.is_none());
        assert_eq!(fs::read_dir(&notes).unwrap().count(), 0);
    }
}

#[cfg(windows)]
#[test]
fn failed_atomic_replace_keeps_previous_cache_and_returns_new_results() {
    let (_temp, data, notes) = fixture();
    let mut cache = open(&data, &notes, ID);
    insert(&mut cache, b"old", "old text");
    cache.flush();
    let before = fs::read(path(&data, ID)).unwrap();
    let locked = guard_attachment_entry(&path(&data, ID), false, false).unwrap();
    insert(&mut cache, b"new", "new text still returned");
    cache.flush();
    assert!(cache.dirty);
    assert_eq!(fs::read(path(&data, ID)).unwrap(), before);
    drop(locked);
    cache.flush();
    assert!(!cache.dirty);
    assert_eq!(
        fs::read_dir(path(&data, ID).parent().unwrap())
            .unwrap()
            .count(),
        1
    );
    drop(cache);
    let mut reopened = open(&data, &notes, ID);
    assert_eq!(
        reopened
            .recognize(b"new", || panic!("retry persisted"))
            .unwrap(),
        "new text still returned"
    );
}

#[cfg(windows)]
fn junction(link: &Path, target: &Path) {
    use std::os::windows::process::CommandExt;
    let output = std::process::Command::new("cmd.exe")
        .args(["/c", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .creation_flags(0x08000000)
        .output()
        .unwrap();
    assert!(output.status.success(), "junction fixture failed");
}

#[cfg(windows)]
#[test]
fn linked_data_ocr_partition_and_leaf_cannot_redirect_the_cache() {
    for level in 0..4 {
        let (temp, data, notes) = fixture();
        let outside = temp.path().join("outside");
        fs::create_dir(&outside).unwrap();
        let link = match level {
            0 => {
                fs::remove_dir(&data).unwrap();
                data.clone()
            }
            1 => data.join("ocr"),
            2 => {
                fs::create_dir(data.join("ocr")).unwrap();
                data.join("ocr").join(workspace_partition(ID))
            }
            _ => {
                fs::create_dir_all(path(&data, ID).parent().unwrap()).unwrap();
                path(&data, ID)
            }
        };
        junction(&link, &outside);
        let mut cache = open(&data, &notes, ID);
        insert(&mut cache, b"image", "result without persistence");
        cache.flush();
        drop(cache);
        assert_eq!(fs::read_dir(&outside).unwrap().count(), 0);
        fs::remove_dir(&link).unwrap();
    }
}

#[cfg(windows)]
#[test]
fn pinned_parent_rejects_same_path_directory_replacement() {
    let (_temp, data, notes) = fixture();
    let cache = open(&data, &notes, ID);
    let partition = path(&data, ID).parent().unwrap().to_path_buf();
    assert!(fs::rename(&partition, data.join("replacement")).is_err());
    drop(cache);
    fs::rename(&partition, data.join("replacement")).unwrap();
}

#[cfg(windows)]
#[test]
fn linked_ancestor_cannot_redirect_the_cache() {
    let (temp, data, notes) = fixture();
    let alias = temp.path().join("alias");
    junction(&alias, &data);
    fs::create_dir(data.join("nested")).unwrap();
    let mut aliased = open(&alias.join("nested"), &notes, ID);
    insert(&mut aliased, b"image", "without aliased cache");
    aliased.flush();
    assert!(aliased.disk.is_none());
    assert!(!data.join("nested/ocr").exists());
    drop(aliased);
    fs::remove_dir(&alias).unwrap();
}

#[cfg(windows)]
#[test]
#[ignore = "requires Windows Developer Mode or SeCreateSymbolicLinkPrivilege"]
fn linked_cache_file_is_not_read_or_replaced() {
    let (temp, data, notes) = fixture();
    let mut cache = open(&data, &notes, ID);
    insert(&mut cache, b"image", "outside must not be read");
    cache.flush();
    drop(cache);
    let outside = temp.path().join("external-cache.json");
    fs::rename(path(&data, ID), &outside).unwrap();
    let before = fs::read(&outside).unwrap();
    std::os::windows::fs::symlink_file(&outside, path(&data, ID)).unwrap();
    let mut cache = open(&data, &notes, ID);
    insert(&mut cache, b"image", "recognition, not external cache");
    cache.flush();
    drop(cache);
    assert_eq!(fs::read(&outside).unwrap(), before);
    assert!(fs::symlink_metadata(path(&data, ID))
        .unwrap()
        .file_type()
        .is_symlink());
    fs::remove_file(path(&data, ID)).unwrap();
}

#[cfg(windows)]
#[test]
fn bundled_results_survive_a_real_process_restart() {
    use std::os::windows::process::CommandExt;
    let (temp, _data, _notes) = fixture();
    for phase in ["recognize", "cached"] {
        let result = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "services::screenshot_cache::tests::cache_restart_child",
                "--nocapture",
            ])
            .env("QUICKNOTE_OCR_CACHE_TEST_ROOT", temp.path())
            .env("QUICKNOTE_OCR_CACHE_TEST_PHASE", phase)
            .creation_flags(0x08000000)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{phase}: {}\n{}",
            String::from_utf8_lossy(&result.stdout),
            String::from_utf8_lossy(&result.stderr)
        );
        println!("{}", String::from_utf8_lossy(&result.stdout));
    }
}

#[cfg(windows)]
#[test]
fn cache_restart_child() {
    use crate::services::ocr_engine::Engine;
    let Some(directory) = std::env::var_os("QUICKNOTE_OCR_CACHE_TEST_ROOT") else {
        return;
    };
    let directory = PathBuf::from(directory);
    let data = directory.join("appdata");
    let notes = directory.join("notes").canonicalize().unwrap();
    let resources = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources");
    let engine = Engine::find(&resources, &notes).unwrap();
    assert!(engine.bundled);
    let mut cache = ScreenshotCache::open(&data, &notes, ID, engine.fingerprint.as_deref());
    let phase = std::env::var("QUICKNOTE_OCR_CACHE_TEST_PHASE").unwrap();
    for (image, expected) in [
        (
            include_bytes!("../../../../tests/e2e/bundled-ocr/input/fixture/report.png").as_slice(),
            "QN7429",
        ),
        (
            include_bytes!("../../../../tests/e2e/bundled-ocr/input/fixture/model.jpg").as_slice(),
            "设备",
        ),
    ] {
        let text = cache
            .recognize(image, || {
                assert_eq!(
                    phase, "recognize",
                    "fresh process must use disk, not run OCR"
                );
                engine.read(image)
            })
            .unwrap();
        assert!(text.contains(expected));
    }
    cache.flush();
    assert!(path(&data, ID).is_file());
    println!(
        "OCR cache restart evidence: phase={phase}, pid={}, images=2",
        std::process::id()
    );
}
