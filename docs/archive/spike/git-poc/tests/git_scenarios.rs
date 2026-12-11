use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use git_poc::{
    classify, repo_operation_in_progress, run_git, run_program, GitErrorKind, GitOutput, RepoLock,
    DEFAULT_TIMEOUT, OUTPUT_LIMIT,
};
use tempfile::TempDir;

fn run(cwd: &Path, args: &[&str]) -> GitOutput {
    run_git(cwd, args, DEFAULT_TIMEOUT).expect("执行 git 失败")
}

fn run_ok(cwd: &Path, args: &[&str]) -> GitOutput {
    let out = run(cwd, args);
    assert!(
        out.success,
        "git {:?} 期望成功，实际 code={:?}\nstdout={}\nstderr={}",
        args, out.code, out.stdout, out.stderr
    );
    out
}

fn write(path: &Path, content: &[u8]) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).unwrap();
    }
    fs::write(path, content).unwrap();
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    run_ok(dir, &["init", "-b", "main"]);
    run_ok(dir, &["config", "user.name", "QuickNote Spike"]);
    run_ok(dir, &["config", "user.email", "spike@localhost"]);
}

fn commit_all(repo: &Path, message: &str) {
    run_ok(repo, &["add", "-A"]);
    run_ok(repo, &["commit", "-m", message]);
}

struct Fixture {
    root: TempDir,
}

impl Fixture {
    fn new() -> Self {
        Self {
            root: TempDir::new().expect("创建临时目录失败"),
        }
    }
    fn path(&self, name: &str) -> PathBuf {
        self.root.path().join(name)
    }
    fn init_bare_remote(&self, name: &str) -> PathBuf {
        let remote = self.path(name);
        run_ok(
            self.root.path(),
            &["init", "--bare", "-b", "main", remote.to_str().unwrap()],
        );
        remote
    }
    fn seed_repo(&self, remote: &Path, with_bin: bool) -> PathBuf {
        let seed = self.path("seed");
        init_repo(&seed);
        write(&seed.join("a.md"), b"# A\n\nline1\nline2\nline3\n");
        write(&seed.join("b.md"), b"# B\n\nkeep me\n");
        if with_bin {
            write(&seed.join("bin.dat"), &[0u8, 1, 2, 3, 4, 5]);
        }
        commit_all(&seed, "seed");
        run_ok(
            &seed,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        );
        run_ok(&seed, &["push", "-u", "origin", "main"]);
        seed
    }
    fn clone(&self, remote: &Path, name: &str) -> PathBuf {
        let dest = self.path(name);
        run_ok(
            self.root.path(),
            &["clone", remote.to_str().unwrap(), dest.to_str().unwrap()],
        );
        run_ok(&dest, &["config", "user.name", "QuickNote Spike"]);
        run_ok(&dest, &["config", "user.email", "spike@localhost"]);
        dest
    }
}

#[test]
fn s6_01_参数数组与环境硬化() {
    let fx = Fixture::new();
    let repo = fx.path("repo");
    init_repo(&repo);
    write(&repo.join("a.md"), b"# A\n");
    commit_all(&repo, "init");

    // -c core.autocrlf=false 必须对每次调用生效，不受用户全局 autocrlf=true 影响
    let out = run_ok(&repo, &["config", "--get", "core.autocrlf"]);
    assert_eq!(out.stdout.trim(), "false", "autocrlf 未被强制关闭");

    // 参数数组调用：包含空格与特殊字符的文件名不应被 shell 解析
    let tricky = repo.join("a b & c.md");
    write(&tricky, b"# tricky\n");
    let out = run_ok(&repo, &["status", "--porcelain=v2"]);
    assert!(out.stdout.contains("a b & c.md"), "文件名被 shell 破坏");
}

#[test]
fn s6_02_status_porcelain_v2_解析() {
    let fx = Fixture::new();
    let remote = fx.init_bare_remote("remote.git");
    let seed = fx.seed_repo(&remote, false);
    let clone = fx.clone(&remote, "clone");
    write(&clone.join("a.md"), b"# A\n\nchanged\n");
    fs::remove_file(clone.join("b.md")).unwrap();

    let out = run_ok(&clone, &["status", "--porcelain=v2"]);
    assert!(out.stdout.contains("1 .M"), "未识别修改状态: {}", out.stdout);
    assert!(out.stdout.contains("1 .D"), "未识别删除状态: {}", out.stdout);
    assert!(!seed.join("nonexistent").exists());
}

#[test]
fn s6_03_克隆与快进() {
    let fx = Fixture::new();
    let remote = fx.init_bare_remote("remote.git");
    let seed = fx.seed_repo(&remote, false);
    let clone = fx.clone(&remote, "clone");
    assert!(clone.join("a.md").exists());

    write(&seed.join("a.md"), b"# A\n\nseed update\n");
    commit_all(&seed, "seed update");
    run_ok(&seed, &["push"]);

    run_ok(&clone, &["fetch", "origin"]);
    run_ok(&clone, &["merge", "--ff-only", "origin/main"]);
    let content = fs::read_to_string(clone.join("a.md")).unwrap();
    assert!(content.contains("seed update"));
}

#[test]
fn s6_04_分叉无冲突合并() {
    let fx = Fixture::new();
    let remote = fx.init_bare_remote("remote.git");
    fx.seed_repo(&remote, false);
    let c1 = fx.clone(&remote, "c1");
    let c2 = fx.clone(&remote, "c2");

    write(&c1.join("a.md"), b"# A\n\nfrom c1\n");
    commit_all(&c1, "c1 change a");
    run_ok(&c1, &["push"]);

    write(&c2.join("b.md"), b"# B\n\nfrom c2\n");
    commit_all(&c2, "c2 change b");

    run_ok(&c2, &["fetch", "origin"]);
    let merge = run(&c2, &["merge", "--no-edit", "origin/main"]);
    assert!(merge.success, "无冲突合并失败: {}", merge.stderr);
    assert!(fs::read_to_string(c2.join("a.md")).unwrap().contains("from c1"));
    assert!(fs::read_to_string(c2.join("b.md")).unwrap().contains("from c2"));
}

#[test]
fn s6_05_文本冲突停止并保留双方() {
    let fx = Fixture::new();
    let remote = fx.init_bare_remote("remote.git");
    fx.seed_repo(&remote, false);
    let c1 = fx.clone(&remote, "c1");
    let c2 = fx.clone(&remote, "c2");

    write(&c1.join("a.md"), b"# A\n\nlocal line\nline2\nline3\n");
    commit_all(&c1, "c1 edit");
    run_ok(&c1, &["push"]);

    write(&c2.join("a.md"), b"# A\n\nremote line\nline2\nline3\n");
    commit_all(&c2, "c2 edit");
    run_ok(&c2, &["fetch", "origin"]);

    let merge = run(&c2, &["merge", "--no-edit", "origin/main"]);
    assert!(!merge.success, "冲突场景不应成功");
    assert_eq!(
        classify(&merge.diagnostics(), false),
        GitErrorKind::MergeConflict,
        "冲突未正确分类: stdout={} stderr={}",
        merge.stdout,
        merge.stderr
    );
    let conflicted = fs::read_to_string(c2.join("a.md")).unwrap();
    assert!(conflicted.contains("<<<<<<<"), "工作区没有冲突标记");
    assert!(conflicted.contains("remote line"));

    run_ok(&c2, &["merge", "--abort"]);
    let restored = fs::read_to_string(c2.join("a.md")).unwrap();
    assert!(restored.contains("remote line"));
    assert!(!restored.contains("<<<<<<<"));
}

#[test]
fn s6_06_二进制冲突不作文本合并() {
    let fx = Fixture::new();
    let remote = fx.init_bare_remote("remote.git");
    fx.seed_repo(&remote, true);
    let c1 = fx.clone(&remote, "c1");
    let c2 = fx.clone(&remote, "c2");

    write(&c1.join("bin.dat"), &[0u8, 9, 9, 9, 9, 9]);
    commit_all(&c1, "c1 binary");
    run_ok(&c1, &["push"]);

    write(&c2.join("bin.dat"), &[0u8, 7, 7, 7, 7, 7]);
    commit_all(&c2, "c2 binary");
    run_ok(&c2, &["fetch", "origin"]);

    let merge = run(&c2, &["merge", "--no-edit", "origin/main"]);
    assert!(!merge.success, "二进制冲突不应自动成功");
    assert_eq!(
        classify(&merge.diagnostics(), false),
        GitErrorKind::MergeConflict,
        "二进制冲突未分类: stdout={} stderr={}",
        merge.stdout,
        merge.stderr
    );

    run_ok(&c2, &["merge", "--abort"]);
    assert_eq!(fs::read(c2.join("bin.dat")).unwrap(), vec![0u8, 7, 7, 7, 7, 7]);
}

#[test]
fn s6_07_未跟踪文件不被清理() {
    let fx = Fixture::new();
    let remote = fx.init_bare_remote("remote.git");
    let seed = fx.seed_repo(&remote, false);
    let clone = fx.clone(&remote, "clone");
    write(&clone.join("untracked.md"), "# 本地草稿\n".as_bytes());

    write(&seed.join("c.md"), b"# C\n");
    commit_all(&seed, "seed adds c");
    run_ok(&seed, &["push"]);

    run_ok(&clone, &["fetch", "origin"]);
    run_ok(&clone, &["merge", "--ff-only", "origin/main"]);
    assert!(clone.join("c.md").exists());
    assert!(
        clone.join("untracked.md").exists(),
        "未跟踪文件被清理，违反数据安全规则"
    );
}

#[test]
fn s6_08_删除传播与历史保留() {
    let fx = Fixture::new();
    let remote = fx.init_bare_remote("remote.git");
    let seed = fx.seed_repo(&remote, false);
    let clone = fx.clone(&remote, "clone");

    fs::remove_file(seed.join("b.md")).unwrap();
    commit_all(&seed, "delete b");
    run_ok(&seed, &["push"]);

    run_ok(&clone, &["fetch", "origin"]);
    run_ok(&clone, &["merge", "--ff-only", "origin/main"]);
    assert!(!clone.join("b.md").exists());
    let history = run_ok(&clone, &["log", "--diff-filter=D", "--name-only", "--format=%s"]);
    assert!(history.stdout.contains("b.md"), "Git 历史中无法找到删除记录");
}

#[test]
fn s6_09_异常仓库状态可检测() {
    let fx = Fixture::new();
    let repo = fx.path("repo");
    init_repo(&repo);
    write(&repo.join("a.md"), b"# A\n");
    commit_all(&repo, "init");
    assert!(repo_operation_in_progress(&repo).is_empty());

    let head = run_ok(&repo, &["rev-parse", "HEAD"]).stdout.trim().to_string();
    write(&repo.join(".git/MERGE_HEAD"), format!("{head}\n").as_bytes());
    let ops = repo_operation_in_progress(&repo);
    assert!(ops.contains(&"merge".to_string()), "未检测到未完成 merge");
}

#[test]
fn s6_10_远端不可达可分类() {
    let fx = Fixture::new();
    let missing = "file:///C:/quicknote-spike-remote-does-not-exist";
    let out = run_git(
        fx.root.path(),
        &["clone", missing, "out"],
        Duration::from_secs(20),
    )
    .unwrap();
    assert!(!out.success);
    let kind = classify(&out.diagnostics(), out.timed_out);
    assert_eq!(
        kind,
        GitErrorKind::Network,
        "错误分类为 {:?}，stderr={}",
        kind,
        out.stderr
    );
}

#[test]
fn s6_11_超时终止与输出截断() {
    let fx = Fixture::new();
    let out = run_program(
        "cmd",
        &["/c", "ping", "-n", "8", "127.0.0.1"],
        fx.root.path(),
        Duration::from_millis(400),
    )
    .unwrap();
    assert!(out.timed_out, "超时未被检测到");
    assert!(!out.success);

    let big = run_program(
        "powershell",
        &[
            "-NoProfile",
            "-Command",
            "[Console]::Out.Write(('x' * 200000))",
        ],
        fx.root.path(),
        Duration::from_secs(20),
    )
    .unwrap();
    assert!(big.truncated, "输出未被截断");
    assert!(big.stdout.len() <= OUTPUT_LIMIT, "输出超过上限");
}

#[test]
fn s6_12_仓库写锁串行化() {
    let lock = Arc::new(RepoLock::default());
    let active = Arc::new(AtomicUsize::new(0));
    let max_active = Arc::new(AtomicUsize::new(0));
    let mut handles = Vec::new();
    for _ in 0..4 {
        let lock = lock.clone();
        let active = active.clone();
        let max_active = max_active.clone();
        handles.push(thread::spawn(move || {
            let _guard = lock.acquire();
            let current = active.fetch_add(1, Ordering::SeqCst) + 1;
            max_active.fetch_max(current, Ordering::SeqCst);
            thread::sleep(Duration::from_millis(60));
            active.fetch_sub(1, Ordering::SeqCst);
        }));
    }
    for handle in handles {
        handle.join().unwrap();
    }
    assert_eq!(max_active.load(Ordering::SeqCst), 1, "仓库锁未串行化");
}
