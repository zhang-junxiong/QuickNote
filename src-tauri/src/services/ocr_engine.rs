use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Cursor};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant, SystemTime};

use serde::Deserialize;
use sha2::{Digest, Sha256};

use crate::domain::error::{AppError, ErrorCode};
use crate::services::wiki_model::wiki_link;

const MAX_TEXT: usize = 128 * 1024;
const BUILT_IN_MODELS: [&str; 2] = ["chi_sim", "eng"];
const PAGE_SEGMENTATION: &str = "11";

#[derive(Deserialize)]
struct PayloadLock {
    files: BTreeMap<String, String>,
}

static PAYLOAD: LazyLock<Result<PayloadLock, serde_json::Error>> =
    LazyLock::new(|| serde_json::from_str(include_str!("../../../scripts/ocr-payload.lock.json")));

#[derive(PartialEq)]
struct VerifiedFile {
    sha256: String,
    modified: SystemTime,
    size: u64,
}

static VERIFIED: LazyLock<Mutex<BTreeMap<PathBuf, VerifiedFile>>> =
    LazyLock::new(|| Mutex::new(BTreeMap::new()));

fn unavailable(message: impl Into<String>) -> AppError {
    AppError::new(ErrorCode::OcrEngineUnavailable, message)
}

fn verify_runtime(directory: &Path, files: &BTreeMap<String, String>) -> Result<(), AppError> {
    for required in [
        "tesseract.exe",
        "tessdata/chi_sim.traineddata",
        "tessdata/eng.traineddata",
    ] {
        if !files.contains_key(required) {
            return Err(unavailable("内置 OCR 清单不完整，请重新安装 QuickNote。"));
        }
    }
    for (name, expected) in files {
        if !name.ends_with(".dll") && !name.ends_with(".exe") && !name.ends_with(".traineddata") {
            continue;
        }
        let path = directory.join(name);
        let invalid = || {
            unavailable(format!(
                "内置 OCR 文件缺失或已损坏（{name}），请重新安装 QuickNote。"
            ))
        };
        let canonical = path.canonicalize().map_err(|_| invalid())?;
        if !canonical.starts_with(directory) {
            return Err(invalid());
        }
        let metadata = fs::symlink_metadata(&path).map_err(|_| invalid())?;
        if wiki_link(&metadata) || !metadata.is_file() || metadata.len() == 0 {
            return Err(invalid());
        }

        let stamp = metadata.modified().ok().map(|modified| VerifiedFile {
            sha256: expected.clone(),
            modified,
            size: metadata.len(),
        });
        // Scans are paginated. Rehash only installed files that are new or have changed.
        let mut verified = VERIFIED
            .lock()
            .map_err(|_| AppError::internal("无法校验 OCR 安装"))?;
        if stamp.is_some() && verified.get(&canonical) == stamp.as_ref() {
            continue;
        }
        let mut hash = Sha256::new();
        io::copy(&mut fs::File::open(path).map_err(|_| invalid())?, &mut hash)
            .map_err(|_| invalid())?;
        if format!("{:x}", hash.finalize()) != *expected {
            return Err(invalid());
        }
        if let Some(stamp) = stamp {
            verified.insert(canonical, stamp);
        }
    }
    Ok(())
}

#[cfg(windows)]
fn system_directories() -> impl Iterator<Item = PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::UI::Shell::{
        SHGetFolderPathW, CSIDL_PROGRAM_FILES, CSIDL_PROGRAM_FILESX86, SHGFP_TYPE_CURRENT,
    };
    // Use the actual Program Files directories rather than inherited environment variables.
    [CSIDL_PROGRAM_FILES, CSIDL_PROGRAM_FILESX86]
        .into_iter()
        .filter_map(|id| {
            let mut buffer = [0u16; 260];
            // SHGetFolderPathW writes a NUL-terminated path into a MAX_PATH-sized buffer.
            let status = unsafe {
                SHGetFolderPathW(
                    std::ptr::null_mut(),
                    id as i32,
                    std::ptr::null_mut(),
                    SHGFP_TYPE_CURRENT as u32,
                    buffer.as_mut_ptr(),
                )
            };
            if status != 0 {
                return None;
            }
            let end = buffer.iter().position(|ch| *ch == 0)?;
            Some(PathBuf::from(std::ffi::OsString::from_wide(&buffer[..end])).join("Tesseract-OCR"))
        })
}

#[cfg(not(windows))]
fn system_directories() -> impl Iterator<Item = PathBuf> {
    std::iter::empty()
}

#[derive(Debug)]
pub(super) struct Engine {
    exe: PathBuf,
    pub(super) languages: String,
    pub(super) bundled: bool,
    pub(super) fingerprint: Option<String>,
}

fn payload_fingerprint(files: &BTreeMap<String, String>, languages: &str) -> String {
    let mut hash = Sha256::new();
    hash.update(b"quicknote-ocr-v1\0");
    hash.update(languages.as_bytes());
    hash.update(b"\0psm=");
    hash.update(PAGE_SEGMENTATION.as_bytes());
    for (name, sha) in files {
        let selected_model = languages
            .split('+')
            .any(|language| name == &format!("tessdata/{language}.traineddata"));
        if name.ends_with(".exe") || name.ends_with(".dll") || selected_model {
            hash.update(b"\0");
            hash.update(name.as_bytes());
            hash.update(b"\0");
            hash.update(sha.as_bytes());
        }
    }
    format!("{:x}", hash.finalize())
}

impl Engine {
    pub(super) fn find(resources: &Path, workspace: &Path) -> Result<Self, AppError> {
        let lock = PAYLOAD
            .as_ref()
            .map_err(|_| unavailable("内置 OCR 清单无效，请重新安装 QuickNote。"))?;
        Self::find_in(
            &resources.join("ocr"),
            workspace,
            system_directories(),
            &lock.files,
        )
    }

    fn find_in(
        bundled: &Path,
        workspace: &Path,
        system: impl IntoIterator<Item = PathBuf>,
        files: &BTreeMap<String, String>,
    ) -> Result<Self, AppError> {
        if !bundled.is_absolute() {
            return Err(unavailable("无法定位内置 OCR，请重新安装 QuickNote。"));
        }
        match fs::symlink_metadata(bundled) {
            Ok(meta) => {
                if wiki_link(&meta) || !meta.is_dir() {
                    return Err(unavailable("内置 OCR 目录无效，请重新安装 QuickNote。"));
                }
                let directory = bundled
                    .canonicalize()
                    .map_err(|_| unavailable("无法读取内置 OCR，请重新安装 QuickNote。"))?;
                if directory.starts_with(workspace) {
                    return Err(unavailable("OCR 程序不能位于笔记工作区内。"));
                }
                verify_runtime(&directory, files)?;
                return Ok(Self {
                    exe: directory.join("tesseract.exe"),
                    languages: BUILT_IN_MODELS.join("+"),
                    bundled: true,
                    fingerprint: Some(payload_fingerprint(files, &BUILT_IN_MODELS.join("+"))),
                });
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(_) => return Err(unavailable("无法读取内置 OCR，请重新安装 QuickNote。")),
        }

        for home in system {
            if !home.is_absolute() {
                continue;
            }
            let Ok(directory) = home.canonicalize() else {
                continue;
            };
            if directory.starts_with(workspace)
                || fs::symlink_metadata(home).is_ok_and(|m| wiki_link(&m))
            {
                continue;
            }
            let exe = directory.join("tesseract.exe");
            if !fs::symlink_metadata(&exe).is_ok_and(|m| m.is_file() && !wiki_link(&m)) {
                continue;
            }
            let data = directory.join("tessdata");
            if !fs::symlink_metadata(&data).is_ok_and(|m| m.is_dir() && !wiki_link(&m)) {
                continue;
            }
            let languages = ["chi_sim", "chi_tra", "eng"]
                .into_iter()
                .filter(|lang| {
                    fs::symlink_metadata(data.join(format!("{lang}.traineddata")))
                        .is_ok_and(|m| m.is_file() && m.len() > 0 && !wiki_link(&m))
                })
                .collect::<Vec<_>>()
                .join("+");
            if !languages.is_empty() {
                return Ok(Self {
                    exe,
                    languages,
                    bundled: false,
                    // Unmanaged installs may load DLLs outside this directory;
                    // do not persist results under an incomplete fingerprint.
                    fingerprint: None,
                });
            }
        }
        Err(unavailable(
            "未找到 OCR 引擎和语言包，请重新安装带离线 OCR 的 QuickNote。",
        ))
    }

    pub(super) fn read(&self, bytes: &[u8]) -> Result<String, AppError> {
        let reader = image::ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
        let (w, h) = reader
            .into_dimensions()
            .map_err(|_| AppError::invalid_argument("无法读取截图尺寸"))?;
        if u64::from(w) * u64::from(h) > 25_000_000 {
            return Err(AppError::invalid_argument("截图超过 2500 万像素"));
        }
        let dir = tempfile::tempdir()?;
        let input = dir.path().join("image");
        let output = dir.path().join("result.txt");
        fs::write(&input, bytes)?;
        let mut command = Command::new(&self.exe);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command
            // Plain ASCII CLI arguments also work for non-ASCII Windows user and install paths.
            .args(["stdin", "stdout", "--tessdata-dir", "tessdata"])
            .args(["-l", &self.languages, "--psm", PAGE_SEGMENTATION])
            .env("OMP_THREAD_LIMIT", "2")
            .env_remove("PATH")
            .env_remove("TESSDATA_PREFIX")
            .current_dir(self.exe.parent().expect("absolute OCR binary"))
            .stdin(fs::File::open(&input)?)
            .stdout(fs::File::create(&output)?)
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| self.launch_error(error))?;
        let start = Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => break,
                Ok(Some(status)) if status.code().is_none_or(|code| code < 0) => {
                    return Err(self.launch_error(status));
                }
                Ok(Some(_)) => return Err(AppError::invalid_argument("本地 OCR 引擎未能读取截图")),
                Ok(None) if start.elapsed() < Duration::from_secs(15) => {
                    std::thread::sleep(Duration::from_millis(35))
                }
                result => {
                    let _ = child.kill();
                    let _ = child.wait();
                    result?;
                    return Err(AppError::invalid_argument("截图识别超时"));
                }
            }
        }
        if fs::metadata(&output)?.len() > MAX_TEXT as u64 {
            return Err(AppError::invalid_argument("截图识别文字过多"));
        }
        Ok(fs::read_to_string(output)?)
    }

    fn launch_error(&self, cause: impl std::fmt::Display) -> AppError {
        let message = if self.bundled {
            "内置 OCR 无法启动，请重新安装 QuickNote 修复引擎和运行库。"
        } else {
            "系统 OCR 无法启动，请修复 Tesseract 或安装带离线 OCR 的 QuickNote。"
        };
        unavailable(message).with_details(cause.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(dir: &Path) -> BTreeMap<String, String> {
        fs::create_dir_all(dir.join("tessdata")).unwrap();
        [
            "tesseract.exe",
            "tessdata/eng.traineddata",
            "tessdata/chi_sim.traineddata",
            "codec.dll",
        ]
        .into_iter()
        .map(|name| {
            fs::write(dir.join(name), name).unwrap();
            (
                name.to_owned(),
                format!("{:x}", Sha256::digest(name.as_bytes())),
            )
        })
        .collect()
    }

    #[cfg(windows)]
    #[test]
    fn bundled_engine_reads_chinese_jpeg_and_english_png_without_a_system_engine() {
        let trial = tempfile::tempdir().unwrap();
        let directory = Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/ocr");
        let engine = Engine::find_in(
            &directory,
            trial.path(),
            [],
            &PAYLOAD.as_ref().unwrap().files,
        )
        .unwrap();
        assert!(engine.bundled);
        let png = include_bytes!("../../../tests/e2e/bundled-ocr/input/fixture/report.png");
        let jpeg = include_bytes!("../../../tests/e2e/bundled-ocr/input/fixture/model.jpg");
        assert!(engine.read(png).unwrap().contains("QN7429"));
        assert!(engine.read(jpeg).unwrap().contains("设备"));
    }

    #[test]
    fn full_private_install_wins_with_or_without_system_engine() {
        let trial = tempfile::tempdir().unwrap();
        let home = trial.path().join("安装/ocr");
        let system = trial.path().join("Program Files/Tesseract-OCR");
        let files = fixture(&home);
        fixture(&system);
        let workspace = trial.path().join("notes");
        for candidates in [vec![], vec![system]] {
            let engine = Engine::find_in(&home, &workspace, candidates, &files).unwrap();
            assert!(engine.bundled);
            assert_eq!(
                engine.exe,
                home.canonicalize().unwrap().join("tesseract.exe")
            );
            assert_eq!(engine.languages, "chi_sim+eng");
            assert!(engine.fingerprint.is_some());
        }
    }

    #[test]
    fn damaged_bundled_files_request_repair_instead_of_using_a_system_engine() {
        let trial = tempfile::tempdir().unwrap();
        let system = trial.path().join("system");
        fixture(&system);
        let workspace = trial.path().join("notes");
        for name in [
            "tesseract.exe",
            "tessdata/chi_sim.traineddata",
            "tessdata/eng.traineddata",
            "codec.dll",
        ] {
            let home = trial.path().join(name.replace('/', "_"));
            let files = fixture(&home);
            fs::write(home.join(name), b"corrupt").unwrap();
            let error = Engine::find_in(&home, &workspace, [system.clone()], &files).unwrap_err();
            assert_eq!(error.code, ErrorCode::OcrEngineUnavailable);
            assert!(error.message.contains(name));
            fs::remove_file(home.join(name)).unwrap();
            assert!(Engine::find_in(&home, &workspace, [system.clone()], &files)
                .unwrap_err()
                .message
                .contains("重新安装"));
        }
    }

    #[test]
    fn old_layout_keeps_system_only_fallback_and_never_executes_from_workspace() {
        let trial = tempfile::tempdir().unwrap();
        let home = trial.path().join("missing");
        let workspace = trial.path().join("notes");
        let private = workspace.join("Tesseract-OCR");
        let files = fixture(&private);
        let workspace = workspace.canonicalize().unwrap();
        assert!(Engine::find_in(&home, &workspace, [private.clone()], &files).is_err());
        assert!(Engine::find_in(&private, &workspace, [], &files).is_err());
        let system = trial.path().join("system");
        fixture(&system);
        fs::remove_file(system.join("tessdata/chi_sim.traineddata")).unwrap();
        let engine = Engine::find_in(&home, &workspace, [system], &files).unwrap();
        assert!(!engine.bundled);
        assert!(engine.fingerprint.is_none());
        assert_eq!(engine.languages, "eng");
        assert!(Engine::find_in(&home, &workspace, [], &files)
            .unwrap_err()
            .message
            .contains("未找到"));
    }

    #[test]
    fn cache_identity_tracks_engine_dll_selected_models_languages_and_policy() {
        let trial = tempfile::tempdir().unwrap();
        let files = fixture(trial.path());
        let base = payload_fingerprint(&files, "chi_sim+eng");
        for name in [
            "tesseract.exe",
            "codec.dll",
            "tessdata/chi_sim.traineddata",
            "tessdata/eng.traineddata",
        ] {
            let mut updated = files.clone();
            updated.insert(name.to_owned(), "changed-content-hash".to_owned());
            assert_ne!(payload_fingerprint(&updated, "chi_sim+eng"), base);
        }
        assert_ne!(payload_fingerprint(&files, "eng"), base);
        let mut unrelated = files.clone();
        unrelated.insert("licenses/NOTICE".to_owned(), "not-runtime".to_owned());
        unrelated.insert(
            "tessdata/chi_tra.traineddata".to_owned(),
            "unselected".to_owned(),
        );
        assert_eq!(payload_fingerprint(&unrelated, "chi_sim+eng"), base);
    }
}
