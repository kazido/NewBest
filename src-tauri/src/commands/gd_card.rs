use std::path::PathBuf;

use clipdeck_core::gd_card::GdCard;
use clipdeck_core::library::GdLevel;
use tauri::State;

use super::{blocking, CommandResult};
use crate::state::AppState;

/// The numbers for the shareable profile card.
#[tauri::command]
pub async fn gd_card(state: State<'_, AppState>) -> CommandResult<GdCard> {
    let library = state.library.clone();
    blocking(move || {
        use clipdeck_core::gd_import::{beaten_demons, save_path};
        if let Some(log) = clipdeck_core::gd::log_path() {
            library.read_gd_playtime(&log)?;
        }
        let demons = save_path().map(|p| beaten_demons(&p)).unwrap_or_default();
        let hardest = clipdeck_core::gd::log_path()
            .and_then(|log| clipdeck_core::gd_profile::read(log.parent()?, &library))
            .and_then(|profile| profile.hardest);
        library.gd_card(&demons, &super::gd_todo::beaten_in_game(), &super::library::gd_save_levels(), hardest.as_deref())
    })
    .await
}

/// Pick the all-time favorite level shown on the card, or none.
#[tauri::command]
pub async fn gd_card_favorite(state: State<'_, AppState>, level: Option<GdLevel>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_card_favorite(level.as_ref())).await
}

/// Write a card's picture where the player chose to save it.
#[tauri::command]
pub async fn gd_card_save(path: PathBuf, png: Vec<u8>) -> CommandResult<()> {
    let is_png = png.starts_with(b"\x89PNG") && path.extension().is_some_and(|e| e.eq_ignore_ascii_case("png"));
    if !is_png {
        return Err("Only .png pictures can be saved.".into());
    }
    blocking(move || Ok(std::fs::write(path, png)?)).await
}
