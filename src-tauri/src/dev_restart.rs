
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use newbest_core::own_obs::OwnObs;
use tauri::{AppHandle, Manager};

use crate::state::AppState;

static QUIET_READY: AtomicBool = AtomicBool::new(false);

pub fn detect(app: &AppHandle) -> bool {
    let takeover = cfg!(debug_assertions) && app.state::<AppState>().own_obs.running();
    QUIET_READY.store(takeover, Ordering::SeqCst);
    takeover
}

pub fn take_quiet_ready() -> bool {
    QUIET_READY.swap(false, Ordering::SeqCst)
}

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

pub fn opened_by_hand(app: &AppHandle) -> bool {
    if crate::is_test_copy(app) {
        return false;
    }
    if !cfg!(debug_assertions) {
        return true;
    }
    app.path().app_data_dir().is_ok_and(|dir| std::fs::remove_file(dir.join("opened-by-hand")).is_ok())
}

pub fn close_own_obs(identifier: &str) {
    let Some(data) = std::env::var_os("APPDATA") else { return };
    let obs = OwnObs::new(PathBuf::from(data).join(identifier).join("obs"));
    obs.quit();
    newbest_core::obs_mark::unmark(obs.root());
}
