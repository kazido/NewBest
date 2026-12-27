
pub mod app;
pub mod gd_card;
pub mod gd_game;
pub mod gd_todo;
pub mod join;
pub mod library;
pub mod media;
pub mod setup;

pub type CommandResult<T> = Result<T, String>;

pub async fn blocking<T, F>(work: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> newbest_core::Result<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
