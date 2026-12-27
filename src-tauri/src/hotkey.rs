
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Wry};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

pub fn plugin() -> TauriPlugin<Wry> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, _shortcut, event| {
            if matches!(event.state, ShortcutState::Pressed) {
                crate::tray::toggle_main_window(app);
            }
        })
        .build()
}

pub fn apply(app: &AppHandle, hotkey: &str) -> Result<(), String> {
    if crate::is_test_copy(app) {
        return Ok(());
    }
    let shortcuts = app.global_shortcut();
    shortcuts.unregister_all().map_err(|e| e.to_string())?;
    if hotkey.trim().is_empty() {
        return Ok(());
    }
    shortcuts.register(hotkey.trim()).map_err(|e| {
        format!("Could not use {hotkey} as the hotkey ({e}). Another program may already be using it.")
    })
}

pub fn is_taken(app: &AppHandle, hotkey: &str) -> bool {
    let hotkey = hotkey.trim();
    !hotkey.is_empty() && !crate::is_test_copy(app) && !app.global_shortcut().is_registered(hotkey)
}
