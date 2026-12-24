//! The to-beat list, and your rating and video of a level.

use std::collections::HashSet;
use std::sync::Arc;

use clipdeck_core::library::GdLevel;
use tauri::{AppHandle, State};
use tauri_plugin_opener::OpenerExt;

use super::{blocking, CommandResult};
use crate::state::AppState;

/// The levels the game's save shows as beaten.
pub(super) fn beaten_in_game() -> Arc<HashSet<i64>> {
    use clipdeck_core::gd_import::{beaten_levels, save_path};
    save_path().map(|p| beaten_levels(&p)).unwrap_or_default()
}

/// The levels to offer when adding to the list. Asks no server.
#[tauri::command]
pub async fn gd_todo_choices(state: State<'_, AppState>, challenges: bool) -> CommandResult<Vec<GdLevel>> {
    use clipdeck_core::gd_import::{save_path, saved_levels};
    let library = state.library.clone();
    blocking(move || {
        let saved = save_path().map(|p| saved_levels(&p)).unwrap_or_default();
        library.gd_todo_choices(saved, &beaten_in_game(), challenges)
    })
    .await
}

#[tauri::command]
pub async fn gd_todo_add(state: State<'_, AppState>, level: GdLevel) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.add_gd_todo(&level, &beaten_in_game())).await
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
pub async fn gd_set_thoughts(state: State<'_, AppState>, level_id: i64, text: String) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_thoughts(level_id, &text)).await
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
