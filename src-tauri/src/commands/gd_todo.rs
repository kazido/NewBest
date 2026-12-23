//! The to-beat list, and your rating and video of a level.

use clipdeck_core::library::GdLevel;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::{blocking, CommandResult};
use crate::state::AppState;

#[tauri::command]
pub async fn gd_todo_add(state: State<'_, AppState>, level: GdLevel) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || {
        use clipdeck_core::gd_import::{beaten_levels, save_path};
        if save_path().is_some_and(|p| beaten_levels(&p).contains(&level.level_id)) {
            return Err(clipdeck_core::Error::GdProgress("Already beaten.".into()));
        }
        library.add_gd_todo(&level)
    })
    .await
}

#[tauri::command]
pub async fn gd_todo_remove(state: State<'_, AppState>, level_id: i64) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.remove_gd_todo(level_id)).await
}

#[tauri::command]
pub async fn gd_todo_order(state: State<'_, AppState>, level_ids: Vec<i64>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.order_gd_todo(&level_ids)).await
}

#[tauri::command]
pub async fn gd_set_rating(state: State<'_, AppState>, level_id: i64, rating: Option<i64>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_rating(level_id, rating)).await
}

#[tauri::command]
pub async fn gd_set_youtube(state: State<'_, AppState>, level_id: i64, url: String) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_youtube(level_id, &url)).await
}

/// Opens in the default browser. Takes the level, not an address, so the page
/// can only ever open a link that was checked when saved.
#[tauri::command]
pub async fn gd_open_youtube(app: AppHandle, state: State<'_, AppState>, level_id: i64) -> CommandResult<()> {
    let library = state.library.clone();
    let url = blocking(move || library.gd_youtube(level_id)).await?;
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}
