use crate::domain::error::AppError;

/// 文件系统、Git 与扫描等阻塞任务统一通过该封装调度到阻塞线程池。
/// 禁止在 Tauri 命令的异步上下文中直接执行长耗时文件/Git I/O。
pub async fn run_blocking<T, F>(label: &'static str, task: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    match tauri::async_runtime::spawn_blocking(task).await {
        Ok(result) => result,
        Err(error) => {
            log::error!("后台任务 {label} 执行失败：{error}");
            Err(AppError::internal(format!("后台任务失败：{label}")))
        }
    }
}
