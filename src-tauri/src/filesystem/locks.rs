use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

/// 按规范化文件路径提供进程内写互斥。
/// 同一文件的所有保存必须串行执行，避免旧 revision 覆盖新 revision。
#[derive(Debug, Default)]
pub struct NoteWriteRegistry {
    locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

impl NoteWriteRegistry {
    pub fn for_path(&self, path: &Path) -> Arc<Mutex<()>> {
        let key = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
        let mut locks = self
            .locks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        locks
            .entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn same_path_shares_one_lock() {
        let dir = tempfile::tempdir().expect("临时目录");
        let path = dir.path().join("note.md");
        std::fs::write(&path, "x").expect("写入");
        let registry = NoteWriteRegistry::default();
        let first = registry.for_path(&path);
        let second = registry.for_path(&path);
        assert!(Arc::ptr_eq(&first, &second));
    }

    #[test]
    fn lock_serializes_writers() {
        let registry = NoteWriteRegistry::default();
        let lock = registry.for_path(Path::new("relative.md"));
        let (sender, receiver) = mpsc::channel();
        let guard = lock.lock().expect("获取锁");
        let thread_lock = Arc::clone(&lock);
        let handle = std::thread::spawn(move || {
            let _guard = thread_lock.lock().expect("等待锁");
            sender.send(()).expect("发送信号");
        });
        assert!(receiver.recv_timeout(Duration::from_millis(80)).is_err());
        drop(guard);
        receiver
            .recv_timeout(Duration::from_secs(2))
            .expect("释放后应获得锁");
        handle.join().expect("线程结束");
    }
}
