//! Starting Geometry Dash through Steam, so it opens as it does from Steam
//! (Geode and its mods included), and never a second copy of it.

use std::path::Path;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::games;

const STEAM_URL: &str = "steam://rungameid/322170";
/// How long the game is given to open its window: Steam may have to start too.
const START_TIME: Duration = Duration::from_secs(60);

/// When the game was last asked for, until its window has been seen.
static ASKED: Mutex<Option<Instant>> = Mutex::new(None);

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GameState {
    Closed,
    Starting,
    Running,
}

/// Where the game is. Cheap enough to ask every few seconds: it starts no
/// program.
pub fn state(exe: &str) -> GameState {
    let mut asked = ASKED.lock().unwrap();
    if games::window_of(exe).is_some() {
        *asked = None;
        GameState::Running
    } else if asked.is_some_and(|at| at.elapsed() < START_TIME) {
        GameState::Starting
    } else {
        GameState::Closed
    }
}

/// Bring the running game to the front, or ask Steam to start it. `own` is the
/// game the person picked, which is started itself when Steam doesn't have it.
pub fn play(exe: &str, own: Option<&Path>) -> Result<GameState, String> {
    if let Some(window) = games::window_of(exe) {
        games::bring_to_front(window);
        return Ok(state(exe));
    }
    if state(exe) == GameState::Starting {
        return Ok(GameState::Starting);
    }
    // Running without a window yet: it was started some other way just now.
    let own = own.filter(|p| p.is_file() && !p.to_string_lossy().to_lowercase().contains("steamapps"));
    if let (false, Some(own)) = (games::process_running(exe), own) {
        crate::media::tools::command(own)
            .current_dir(own.parent().unwrap_or(Path::new(".")))
            .spawn()
            .map_err(|_| "Couldn't start the game.".to_string())?;
    } else if !games::process_running(exe) {
        if !steam_installed() {
            return Err("Steam isn't installed.".into());
        }
        // Through Explorer, so a Steam that wasn't running isn't ours to take
        // down with the app.
        crate::media::tools::command(Path::new("explorer"))
            .arg(STEAM_URL)
            .spawn()
            .map_err(|_| "Couldn't open Steam.".to_string())?;
    }
    *ASKED.lock().unwrap() = Some(Instant::now());
    Ok(GameState::Starting)
}

/// Whether Windows knows what to do with a steam:// address.
fn steam_installed() -> bool {
    crate::media::tools::command(Path::new("reg"))
        .args(["query", r"HKCR\steam\Shell\Open\Command"])
        .output()
        .is_ok_and(|out| out.status.success())
}
