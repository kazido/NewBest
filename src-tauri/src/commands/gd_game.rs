//! What the app's screens pass to and from the game: a level's icon kit, and
//! the cards asked for in game.

use std::path::PathBuf;

use newbest_core::gd_autoclip::Autoclip;
use newbest_core::gd_ingame::{write_whole, CARD_DIR};
use newbest_core::gd_launch::{self, GameState};
use newbest_core::gd_mod::{self, ModState};
use newbest_core::media::share::copy_file_to_clipboard;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use super::{blocking, CommandResult};
use crate::state::AppState;

/// The folder shared with the mod.
fn shared_dir() -> Result<PathBuf, String> {
    newbest_core::gd::log_path()
        .and_then(|log| log.parent().map(PathBuf::from))
        .ok_or_else(|| "Windows didn't say where the game's files are.".to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KitView {
    /// Pictures of the kit, in the game's order.
    icon_paths: Vec<PathBuf>,
    /// Which of them is the profile icon.
    main: usize,
}

/// The icons a level was beaten with, if known.
#[tauri::command]
pub async fn gd_kit(state: State<'_, AppState>, level_id: i64) -> CommandResult<Option<KitView>> {
    let library = state.library.clone();
    let dir = shared_dir()?;
    blocking(move || {
        let Some(kit) = library.gd_kit(level_id)? else { return Ok(None) };
        let pictures = kit.pictures(&dir);
        let main = pictures.iter().position(|(kind, _)| *kind == kit.main).unwrap_or(0);
        let icon_paths: Vec<_> = pictures.into_iter().map(|(_, path)| path).collect();
        Ok((!icon_paths.is_empty()).then_some(KitView { icon_paths, main }))
    })
    .await
}

/// Give a level the icons equipped in the game now.
#[tauri::command]
pub async fn gd_use_current_kit(state: State<'_, AppState>, level_id: i64) -> CommandResult<()> {
    let kit = newbest_core::gd_profile::current_kit(&shared_dir()?)
        .ok_or("The game hasn't sent your icons yet. Open Geometry Dash with the new mod first.")?;
    let library = state.library.clone();
    blocking(move || library.choose_gd_kit(level_id, Some(&kit), now_ms())).await
}

/// Take a level's icons away.
#[tauri::command]
pub async fn gd_remove_kit(state: State<'_, AppState>, level_id: i64) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.choose_gd_kit(level_id, None, now_ms())).await
}

fn now_ms() -> i64 {
    std::time::UNIX_EPOCH.elapsed().map_or(0, |d| d.as_millis() as i64)
}

/// Equip a level's icons in the running game.
#[tauri::command]
pub async fn gd_equip_kit(state: State<'_, AppState>, level_id: i64) -> CommandResult<()> {
    let library = state.library.clone();
    let kit = blocking(move || library.gd_kit(level_id)).await?.ok_or("No icons are saved for this level.")?;
    if !newbest_core::games::process_running(crate::gd::GAME_EXE) {
        return Err("Open Geometry Dash first.".into());
    }
    crate::gd::equip(kit);
    Ok(())
}

#[tauri::command]
pub async fn gd_game_state() -> CommandResult<GameState> {
    blocking(|| Ok(gd_launch::state(crate::gd::GAME_EXE))).await
}

/// Start the game through Steam, or bring it to the front if it is open.
#[tauri::command]
pub async fn gd_play(state: State<'_, AppState>) -> Result<GameState, String> {
    let own = state.library.gd_exe().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || gd_launch::play(crate::gd::GAME_EXE, own.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// The mod this build carries, and the game it goes into.
pub(super) fn mod_and_game(app: &AppHandle, state: &AppState) -> Result<(PathBuf, Option<PathBuf>), String> {
    let bundled = app.path().resource_dir().map_err(|e| e.to_string())?.join("mod").join(gd_mod::MOD_FILE);
    let seen = super::library::gd_exe(&state.library).map_err(|e| e.to_string())?;
    // A game picked by hand comes first.
    let chosen = state.library.gd_exe().map_err(|e| e.to_string())?.filter(|p| p.is_file());
    let exe = chosen.or_else(|| seen.map(PathBuf::from));
    let game = gd_mod::find_game(exe.as_deref(), gd_mod::steam_folder().as_deref());
    Ok((bundled, game))
}

#[tauri::command]
pub async fn gd_mod_state(app: AppHandle, state: State<'_, AppState>) -> CommandResult<ModState> {
    let (bundled, game) = mod_and_game(&app, &state)?;
    blocking(move || Ok(gd_mod::state(game.as_deref(), &bundled))).await
}

/// Copy New Best's mod into the game's Geode mods folder.
#[tauri::command]
pub async fn gd_install_mod(app: AppHandle, state: State<'_, AppState>) -> Result<ModState, String> {
    let (bundled, game) = mod_and_game(&app, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let open = newbest_core::games::process_running(crate::gd::GAME_EXE);
        gd_mod::install(game.as_deref(), &bundled, open)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The autoclip choices; None without the mod, which is what reports runs.
#[tauri::command]
pub async fn gd_autoclip(state: State<'_, AppState>) -> CommandResult<Option<Autoclip>> {
    if !newbest_core::gd::log_path().is_some_and(|log| log.exists()) {
        return Ok(None);
    }
    let library = state.library.clone();
    blocking(move || library.gd_autoclip().map(Some)).await
}

#[tauri::command]
pub async fn set_gd_autoclip(state: State<'_, AppState>, choices: Autoclip) -> CommandResult<Autoclip> {
    let library = state.library.clone();
    blocking(move || library.set_gd_autoclip(&choices)).await
}

/// What went wrong with an autoclip, if not told yet.
#[tauri::command]
pub fn gd_autoclip_note() -> Option<String> {
    crate::gd::take_autoclip_note()
}

/// A card asked for in game couldn't be drawn.
#[tauri::command]
pub fn gd_card_failed() {
    crate::gd::tell("Couldn't make the card");
}

/// A card asked for in game has been drawn: keep the picture for the game to
/// show, and put it on the clipboard if that was asked for too.
#[tauri::command]
pub async fn gd_card_ready(name: String, copy: bool, png: Vec<u8>) -> CommandResult<()> {
    if !["hardest", "demons", "beaten"].contains(&name.as_str()) || !png.starts_with(b"\x89PNG") {
        return Err("Not a card.".into());
    }
    let file = shared_dir()?.join(CARD_DIR).join(format!("{name}.png"));
    let drawn = name.clone();
    blocking(move || {
        write_whole(&file, &png)?;
        if copy {
            copy_file_to_clipboard(&file)?;
        }
        Ok(())
    })
    .await
    .inspect_err(|_| crate::gd::tell("Couldn't make the card"))?;
    crate::gd::card_drawn(&drawn);
    if copy {
        crate::gd::tell("Card copied. Paste it into Discord");
    }
    Ok(())
}
