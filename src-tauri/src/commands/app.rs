
use newbest_core::library::PopupOptions;
use newbest_core::sounds;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_opener::OpenerExt;

use super::CommandResult;
use crate::state::AppState;
use crate::toast;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppPrefs {
    hotkey: String,
    hotkey_taken: bool,
    popups: bool,
    popup_options: PopupOptions,
    sounds: Vec<String>,
    default_sounds: PopupOptions,
    start_with_windows: bool,
    startup_sound: bool,
}

#[tauri::command]
pub fn local_font(app: AppHandle) -> CommandResult<tauri::ipc::Response> {
    let file = app.path().app_data_dir().map_err(|e| e.to_string())?.join("fonts").join("bry.ttf");
    Ok(tauri::ipc::Response::new(std::fs::read(file).unwrap_or_default()))
}

#[tauri::command]
pub fn main_window_ready(app: AppHandle) {
    crate::tray::page_ready(&app);
}

#[tauri::command]
pub fn main_window_painted(app: AppHandle) {
    crate::tray::page_painted(&app);
}

#[tauri::command]
pub fn get_app_prefs(app: AppHandle, state: State<'_, AppState>) -> CommandResult<AppPrefs> {
    let hotkey = state.library.hotkey().map_err(|e| e.to_string())?;
    Ok(AppPrefs {
        hotkey_taken: crate::hotkey::is_taken(&app, &hotkey),
        hotkey,
        popups: state.library.popups_enabled().map_err(|e| e.to_string())?,
        popup_options: state.library.popup_options().map_err(|e| e.to_string())?,
        sounds: sounds::list(&state.sounds_dir),
        default_sounds: PopupOptions::default(),
        start_with_windows: app.autolaunch().is_enabled().unwrap_or(false),
        startup_sound: state.library.startup_sound().map_err(|e| e.to_string())?,
    })
}

#[tauri::command]
pub fn set_hotkey(app: AppHandle, state: State<'_, AppState>, hotkey: String) -> CommandResult<()> {
    if let Err(problem) = crate::hotkey::apply(&app, &hotkey) {
        // Put the previous hotkey back so the app is not left without one.
        if let Ok(previous) = state.library.hotkey() {
            let _ = crate::hotkey::apply(&app, &previous);
        }
        return Err(problem);
    }
    state.library.set_hotkey(&hotkey).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pause_hotkey(app: AppHandle, state: State<'_, AppState>, paused: bool) -> CommandResult<()> {
    let hotkey = if paused {
        String::new()
    } else {
        state.library.hotkey().map_err(|e| e.to_string())?
    };
    crate::hotkey::apply(&app, &hotkey)
}

#[tauri::command]
pub fn set_popups(state: State<'_, AppState>, enabled: bool) -> CommandResult<()> {
    state
        .library
        .set_popups_enabled(enabled)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_popup_options(
    state: State<'_, AppState>,
    options: PopupOptions,
) -> CommandResult<PopupOptions> {
    state
        .library
        .set_popup_options(&options)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_sounds_folder(app: AppHandle, state: State<'_, AppState>) -> CommandResult<()> {
    app.opener()
        .open_path(state.sounds_dir.to_string_lossy(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_mod_page(app: AppHandle) -> CommandResult<()> {
    app.opener()
        .open_url("https://geode-sdk.org/mods/bry400.no_block_glow", None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn reveal_in_folder(app: AppHandle, path: String) -> CommandResult<()> {
    app.opener().reveal_item_in_dir(path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn test_popup(app: AppHandle, event: String) {
    use toast::{Kind, SoundEvent};
    match event.as_str() {
        "ready" => toast::show_always(&app, Kind::Good, SoundEvent::Ready, "Ready to clip", "This is a test popup"),
        "stopped" => toast::show_always(&app, Kind::Warning, SoundEvent::Stopped, "Not recording", "This is a test popup"),
        _ => toast::show_always(&app, Kind::Good, SoundEvent::Saved, "Clip saved", "This is a test popup"),
    }
}

#[tauri::command]
pub async fn import_sound(app: AppHandle, state: State<'_, AppState>, path: String) -> CommandResult<String> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let folder = state.sounds_dir.clone();
    super::blocking(move || sounds::import(&tools, std::path::Path::new(&path), &folder)).await
}

#[tauri::command]
pub fn set_startup_sound(state: State<'_, AppState>, enabled: bool) -> CommandResult<()> {
    state.library.set_startup_sound(enabled).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_start_with_windows(app: AppHandle, enabled: bool) -> CommandResult<()> {
    let autolaunch = app.autolaunch();
    let result = if enabled {
        autolaunch.enable()
    } else {
        autolaunch.disable()
    };
    result.map_err(|e| e.to_string())
}
