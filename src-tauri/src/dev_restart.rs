//! Under `tauri dev`, a code change ends ClipDeck on the spot and starts the new
//! build. ClipDeck's OBS is not ended with it, so the replay buffer carries on
//! and the new ClipDeck connects to it. This makes that hand-over quiet: no
//! opening sound or "Ready to clip", and a window that was in the tray stays
//! there. The installed app never does any of this.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use clipdeck_core::own_obs::OwnObs;
use tauri::{AppHandle, Manager};

use crate::state::AppState;

static QUIET_READY: AtomicBool = AtomicBool::new(false);

/// True when this start takes over an OBS that is already recording. Call
/// before anything starts OBS.
pub fn detect(app: &AppHandle) -> bool {
    let takeover = cfg!(debug_assertions) && app.state::<AppState>().own_obs.running();
    QUIET_READY.store(takeover, Ordering::SeqCst);
    takeover
}

/// True once after taking over, when OBS first answers.
pub fn take_quiet_ready() -> bool {
    QUIET_READY.swap(false, Ordering::SeqCst)
}

/// Exists while the main window is in the tray.
fn hidden_marker(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok().map(|dir| dir.join("window-hidden"))
}

pub fn remember_hidden(app: &AppHandle, hidden: bool) {
    let Some(marker) = hidden_marker(app).filter(|_| cfg!(debug_assertions)) else { return };
    let _ = if hidden { std::fs::write(marker, "") } else { std::fs::remove_file(marker) };
}

pub fn was_hidden(app: &AppHandle) -> bool {
    hidden_marker(app).is_some_and(|marker| marker.exists())
}

/// True when a person asked for this start, so the window may come to the front. A development
/// build starts itself after every code change, so there only the dev launcher's note counts (used
/// up here). Test copies never count.
pub fn opened_by_hand(app: &AppHandle) -> bool {
    if crate::is_test_copy(app) {
        return false;
    }
    if !cfg!(debug_assertions) {
        return true;
    }
    app.path().app_data_dir().is_ok_and(|dir| std::fs::remove_file(dir.join("opened-by-hand")).is_ok())
}

/// Close ClipDeck's OBS when no ClipDeck is left to do it (the dev launcher
/// runs this after a rebuild that never came back). Politely, as on quit.
pub fn close_own_obs(identifier: &str) {
    let Some(data) = std::env::var_os("APPDATA") else { return };
    let obs = OwnObs::new(PathBuf::from(data).join(identifier).join("obs"));
    obs.quit();
    clipdeck_core::obs_mark::unmark(obs.root());
}
