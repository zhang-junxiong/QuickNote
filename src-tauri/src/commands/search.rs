use crate::domain::dto::SearchHit;
use crate::domain::error::AppError;

#[tauri::command]
pub fn search_query(query: String) -> Result<Vec<SearchHit>, AppError> {
    let _ = query;
    Err(AppError::not_implemented("标题与全文搜索", "M2"))
}

#[tauri::command]
pub fn search_rebuild_index() -> Result<(), AppError> {
    Err(AppError::not_implemented("搜索索引重建", "M2"))
}
