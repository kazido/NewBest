//! Geometry Dash captures: the Geode mod writes a "capture" line when the player
//! presses Capture, we ask OBS to save the replay, and when the new clip arrives
//! we cut it down to that attempt.

use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use clipdeck_core::gd::{self, Capture, LogTail, PendingSaves};
use clipdeck_core::library::{GdLevel, GdRun};
use clipdeck_core::live::LiveEvent;
use tauri::{AppHandle, Emitter, Manager};

use crate::state::AppState;
use crate::toast::{self, Kind, SoundEvent};

/// Saves we asked OBS for, waiting for their clips to show up.
static PENDING: Mutex<PendingSaves> = Mutex::new(PendingSaves::new());

/// The level open in the game, as the mod's log last said.
static CURRENT_LEVEL: Mutex<Option<GdLevel>> = Mutex::new(None);

use clipdeck_core::gd::GAME_NAME;
pub const GAME_EXE: &str = "GeometryDash.exe";

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// How often the mod is told whether a Capture would work.
const STATUS_EVERY_MS: i64 = 1_000;

/// Set on exit. Held while writing, so the watch thread can't bring the status
/// back after it was removed.
static QUITTING: Mutex<bool> = Mutex::new(false);

/// Watch the mod's log for captures for as long as the app runs, and keep the
/// status its in-game indicator reads up to date.
pub fn start(app: &AppHandle) {
    keep_demon_ranks(app);
    let Some(path) = gd::log_path() else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let mut tail = LogTail::new(path);
        let status = gd::status_path();
        let mut status_written_ms = 0;
        loop {
            if let Some(status) = status.as_deref().filter(|_| now_ms() - status_written_ms >= STATUS_EVERY_MS) {
                status_written_ms = now_ms();
                // A missed write only matters if several in a row fail.
                let ready = crate::obs::replay_ready(&app);
                let quitting = QUITTING.lock().unwrap();
                if !*quitting {
                    let _ = gd::write_status(status, ready, status_written_ms);
                }
            }
            let captures = tail.poll();
            *CURRENT_LEVEL.lock().unwrap() = tail.current_level().cloned();
            for capture in captures {
                request_save(&app, capture);
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    });
}

/// How often the saved demon list is checked for being out of date (a local
/// query; it is fetched at most daily), and how long to wait after a failure.
const AREDL_CHECK: Duration = Duration::from_secs(60);
const AREDL_RETRY: Duration = Duration::from_secs(60 * 60);

/// Keep the extreme demon ranks up to date, on a thread of its own so a slow
/// connection delays nothing.
fn keep_demon_ranks(app: &AppHandle) {
    let library = app.state::<AppState>().library.clone();
    std::thread::spawn(move || loop {
        let wait = match clipdeck_core::aredl::refresh_if_stale(&library, now_ms()) {
            Ok(()) => AREDL_CHECK,
            Err(e) => {
                eprintln!("{e}");
                AREDL_RETRY
            }
        };
        std::thread::sleep(wait);
    });
}

/// Remove the status on exit, so the game shows ClipDeck as closed at once.
pub fn clear_status() {
    let mut quitting = QUITTING.lock().unwrap();
    *quitting = true;
    if let Some(path) = gd::status_path() {
        let _ = std::fs::remove_file(path);
    }
}

fn request_save(app: &AppHandle, capture: Capture) {
    // Also covers a stopped replay buffer: asking then would leave a pending
    // capture that the next unrelated clip would be cut by.
    if !crate::obs::replay_ready(app) {
        let why = if crate::obs::is_connected(app) { "The replay buffer is off" } else { "New Best isn't connected to OBS" };
        toast::show(app, Kind::Warning, SoundEvent::Stopped, "Can't capture", why);
        return;
    }
    let state = app.state::<AppState>();
    let obs = state.obs.lock().unwrap();
    let Some(obs) = obs.as_ref() else { return };
    PENDING.lock().unwrap().push(capture, now_ms());
    obs.save_replay();
}

/// Called for every new clip. If it is the replay we asked for, cut it down to
/// the captured attempt in the background. Any other clip saved while a level
/// is open (Alt+S) is linked to that level.
pub fn on_clip_added(app: &AppHandle, id: i64) {
    let library = app.state::<AppState>().library.clone();
    let claimed = library
        .get(id)
        .ok()
        .flatten()
        .and_then(|clip| PENDING.lock().unwrap().claim(clip.created_at_ms));
    let Some((capture, saved_at_ms)) = claimed else {
        let level = CURRENT_LEVEL.lock().unwrap().clone();
        // The log can still name a level after GD crashed or was closed from
        // inside one, so only trust it while the game is running.
        if let Some(level) = level.filter(|_| clipdeck_core::games::process_running(GAME_EXE)) {
            link_to_level(app, id, level);
        }
        return;
    };
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(e) = trim_to_attempt(&app, id, &capture, saved_at_ms) {
            // Keep the run with the uncut clip, so it still shows the attempt.
            let library = app.state::<AppState>().library.clone();
            if library.set_gd_run(id, &capture.to_run(), capture.end_ms).is_ok() {
                let _ = library.set_gd_best_before(id, capture.best_before);
                if let Ok(Some(clip)) = library.get(id) {
                    let _ = app.emit("live-event", LiveEvent::Added { id, path: clip.path, game: clip.game });
                }
            }
            toast::show(&app, Kind::Warning, SoundEvent::Stopped, "Couldn't cut the attempt", &e);
        }
    });
}

fn trim_to_attempt(app: &AppHandle, id: i64, c: &Capture, saved_at_ms: i64) -> Result<(), String> {
    let state = app.state::<AppState>();
    let tools = state.tools(app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    let clip = library.get(id).map_err(|e| e.to_string())?.ok_or("the clip is gone")?;
    let (from, to) = gd::trim_window(c, saved_at_ms, clip.duration_ms)
        .ok_or("the attempt is older than the replay buffer")?;

    let to_bin = |path: &Path| crate::commands::library::move_to_bin(path);
    let new_id = clipdeck_core::scan::export_trim(&library, &tools, id, from, to, false, Some(&to_bin))
        .map_err(|e| e.to_string())?;

    // Keep how far the attempt was at each moment, while it is known where the
    // cut clip sits in time. A lossless cut starts early, so go by its end.
    if let Ok(Some(cut)) = library.get(new_id) {
        let end_ms = saved_at_ms - clip.duration_ms as i64 + (to * 1000.0) as i64;
        if let Err(e) = clipdeck_core::gd_curve::keep_capture(&library, &cut, c, end_ms - cut.duration_ms as i64) {
            eprintln!("could not keep the percentages of clip {new_id}: {e}");
        }
    }

    let run = c.run_label();
    if !c.level_name.is_empty() {
        let _ = library.set_title(new_id, &format!("{} {run}", c.level_name));
    }
    match library.set_gd_run(new_id, &c.to_run(), c.end_ms) {
        // A copy pointed at another level is named after that one.
        Ok(level) if level.name != c.level_name => {
            let _ = library.set_title(new_id, &format!("{} {run}", level.name));
        }
        Ok(_) => {}
        Err(e) => eprintln!("could not save the run for clip {new_id}: {e}"),
    }
    if let Err(e) = library.set_gd_best_before(new_id, c.best_before) {
        eprintln!("could not save the previous best for clip {new_id}: {e}");
    }
    if clip.game.is_none() {
        let _ = library.set_game(new_id, Some(GAME_NAME));
    }
    // The save already made its sound when OBS reported it.
    toast::show_silent(app, Kind::Good, SoundEvent::Saved, &c.level_name, &run);
    if let Ok(Some(clip)) = library.get(new_id) {
        let _ = app.emit("live-event", LiveEvent::Added { id: new_id, path: clip.path, game: clip.game });
    }
    Ok(())
}

/// Link a clip saved with Alt+S to the level open at the time (no run details).
fn link_to_level(app: &AppHandle, id: i64, level: GdLevel) {
    let library = app.state::<AppState>().library.clone();
    let Ok(Some(clip)) = library.get(id) else { return };
    // Never replace a full run, and leave clips of other games alone.
    if clip.run.is_some() || clip.game.as_deref().is_some_and(|g| g != GAME_NAME) {
        return;
    }
    let run = GdRun {
        level,
        attempt: None,
        start_percent: None,
        end_percent: None,
        practice: false,
        start_pos: false,
        result: None,
        new_best: false,
        noclip: false,
        by_hand: false,
    };
    if let Err(e) = library.set_gd_run(id, &run, now_ms()) {
        eprintln!("could not link clip {id} to its level: {e}");
        return;
    }
    if clip.game.is_none() {
        let _ = library.set_game(id, Some(GAME_NAME));
    }
}
