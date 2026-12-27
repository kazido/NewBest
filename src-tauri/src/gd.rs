//! Geometry Dash captures: the Geode mod writes a "capture" line when the player
//! presses Capture, we ask OBS to save the replay, and when the new clip arrives
//! we cut it down to that attempt. This also passes on what the mod and the app
//! tell each other in game.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use newbest_core::gd::{self, Capture, Equip, GameMessages, LogTail, Message, PendingSaves};
use newbest_core::gd_autoclip::{self, Due, Queue};
use newbest_core::gd_ingame::{self, Kit};
use newbest_core::library::{GdLevel, GdRun};
use newbest_core::live::LiveEvent;
use tauri::{AppHandle, Emitter, Manager};

use crate::state::AppState;
use crate::toast::{self, Kind, SoundEvent};

/// Saves we asked OBS for, waiting for their clips to show up.
static PENDING: Mutex<PendingSaves> = Mutex::new(PendingSaves::new());

/// Runs to be clipped by themselves, once their endings are recorded.
static AUTOCLIPS: Mutex<Queue> = Mutex::new(Queue::new());
/// What went wrong with autoclips, until the app has shown it.
static MISSED: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The level open in the game, as the mod's log last said.
static CURRENT_LEVEL: Mutex<Option<GdLevel>> = Mutex::new(None);

use newbest_core::gd::GAME_NAME;
pub const GAME_EXE: &str = "GeometryDash.exe";

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// How often the mod is told whether a Capture would work.
const STATUS_EVERY_MS: i64 = 1_000;

/// What the next status tells the mod.
static MESSAGES: Mutex<GameMessages> = Mutex::new(GameMessages { saved: None, note: None, equip: None, card: None, tour: false });
/// A new message goes out at once rather than with the next second's status.
static SEND_NOW: AtomicBool = AtomicBool::new(false);

fn send(set: impl FnOnce(&mut GameMessages, i64)) {
    set(&mut MESSAGES.lock().unwrap(), now_ms());
    SEND_NOW.store(true, Ordering::Relaxed);
}

fn message(id: i64, text: impl Into<String>) -> Option<Message> {
    Some(Message { id, text: text.into() })
}

/// Say something in the game, the next time nothing is being played.
pub fn tell(text: impl Into<String>) {
    send(|m, id| m.note = message(id, text));
}

/// Have the game equip a kit.
pub fn equip(kit: Kit) {
    send(|m, id| m.equip = Some(Equip { id, kit }));
}

/// A card's picture was written, for the game to show.
pub fn card_drawn(card: &str) {
    send(|m, id| m.card = message(id, card));
}

fn tell_saved(text: impl Into<String>) {
    send(|m, id| m.saved = message(id, text));
}

/// How often lists and kits changed in the game are picked up.
const LOG_NEWS_EVERY_MS: i64 = 2_000;
/// Runs are kept less often: each new one redraws pages, and the game is being
/// played.
const RUNS_EVERY_MS: i64 = 10_000;

/// Set on exit. Held while writing, so the watch thread can't bring the status
/// back after it was removed.
static QUITTING: Mutex<bool> = Mutex::new(false);

/// Watch the mod's log for captures for as long as the app runs, and keep the
/// status its in-game indicator reads up to date.
pub fn start(app: &AppHandle) {
    let tour = app.state::<AppState>().library.setup().is_ok_and(|s| s.fresh);
    send(|m, _| m.tour = tour);
    keep_demon_ranks(app);
    keep_game_info(app);
    let Some(path) = gd::log_path() else { return };
    let app = app.clone();
    std::thread::spawn(move || {
        let library = app.state::<AppState>().library.clone();
        let mut tail = LogTail::new(path.clone());
        let mut path = path;
        let mut status_written_ms = 0;
        let mut news_read_ms = 0;
        let mut runs_read_ms = 0;
        loop {
            if let Some(moved) = gd::log_path().filter(|now| *now != path) {
                path = moved;
                tail.follow(path.clone());
            }
            let status = gd::status_path();
            let new_message = SEND_NOW.swap(false, Ordering::Relaxed);
            if let Some(status) = status.as_deref().filter(|_| new_message || now_ms() - status_written_ms >= STATUS_EVERY_MS) {
                status_written_ms = now_ms();
                // A missed write only matters if several in a row fail.
                let ready = crate::obs::replay_ready(&app);
                let quitting = QUITTING.lock().unwrap();
                if !*quitting {
                    let messages = MESSAGES.lock().unwrap().clone();
                    let _ = gd::write_status(status, ready, status_written_ms, &messages);
                }
            }
            let captures = tail.poll();
            *CURRENT_LEVEL.lock().unwrap() = tail.current_level().cloned();
            for run in tail.take_attempts() {
                // A test copy reads the same log: clipping is the real one's job.
                if !gd_autoclip::is_recent(&run, now_ms()) || crate::is_test_copy(&app) {
                    continue;
                }
                match library.gd_wants_autoclip(&run) {
                    Ok(true) => AUTOCLIPS.lock().unwrap().push(run, now_ms()),
                    Ok(false) => {}
                    Err(e) => eprintln!("could not check a run for autoclip: {e}"),
                }
            }
            for capture in captures {
                request_save(&app, capture);
            }
            autoclip_next(&app);
            // Drawn by the app's own window, which has the card's font and art.
            for card in tail.take_cards() {
                let _ = app.emit("gd-card-request", card);
            }
            // The one time New Best comes in front of the game: they clicked for
            // it. A test copy reads the same log and must stay where it is.
            if let Some(level) = tail.take_opened().filter(|_| !crate::is_test_copy(&app)) {
                let _ = app.emit("gd-open-level", level);
                crate::tray::show_main_window(&app);
            }
            if now_ms() - news_read_ms >= LOG_NEWS_EVERY_MS {
                news_read_ms = now_ms();
                match library.read_gd_log(&path) {
                    Ok(true) => {
                        let _ = app.emit("gd-changed", ());
                    }
                    Ok(false) => {}
                    Err(e) => eprintln!("could not read the game's log: {e}"),
                }
                // Only after the above, so a level's celebration is noted before
                // its completing run can list it as beaten.
                if now_ms() - runs_read_ms >= RUNS_EVERY_MS {
                    runs_read_ms = now_ms();
                    match library.read_gd_plays(&path) {
                        Ok(true) => {
                            let _ = app.emit("gd-changed", ());
                        }
                        Ok(false) => {}
                        Err(e) => eprintln!("could not keep the game's runs: {e}"),
                    }
                }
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
        let wait = match newbest_core::aredl::refresh_if_stale(&library, now_ms()) {
            Ok(()) => AREDL_CHECK,
            Err(e) => {
                eprintln!("{e}");
                AREDL_RETRY
            }
        };
        std::thread::sleep(wait);
    });
}

/// How often the info the mod shows is checked for being out of date.
const INFO_CHECK: Duration = Duration::from_secs(3);

/// Keep the file of level info the mod reads up to date, so it has the last
/// state even while the app is closed.
fn keep_game_info(app: &AppHandle) {
    let app = app.clone();
    let library = app.state::<AppState>().library.clone();
    std::thread::spawn(move || {
        // What it was last made from: the library, and the game's save.
        let mut made_from = None;
        let mut written = String::new();
        let mut path = PathBuf::new();
        loop {
            let Some(now) = gd::log_path().map(|p| p.with_file_name(gd_ingame::INFO_FILE)) else { return };
            if now != path {
                (path, made_from, written) = (now, None, String::new());
            }
            let save = newbest_core::gd_import::save_path().and_then(|p| std::fs::metadata(p).ok()?.modified().ok());
            match library.change_count() {
                Ok(changes) if made_from != Some((changes, save)) => {
                    let levels = crate::commands::library::gd_save_levels();
                    // A copy or level new since last time may now pair up.
                    match library.link_gd_copies_by_name(&levels) {
                        Ok(links) if !links.is_empty() => {
                            for link in &links {
                                eprintln!("linked by name: {link}");
                            }
                            let _ = app.emit("gd-changed", ());
                        }
                        Ok(_) => {}
                        Err(e) => eprintln!("could not link copies by name: {e}"),
                    }
                    match library.gd_ingame_info(&levels) {
                        Ok(info) => {
                            let text = info.to_string();
                            if text == written || gd_ingame::write_whole(&path, text.as_bytes()).is_ok() {
                                written = text;
                                made_from = Some((changes, save));
                            }
                        }
                        Err(e) => eprintln!("could not gather the game's level info: {e}"),
                    }
                }
                _ => {}
            }
            std::thread::sleep(INFO_CHECK);
        }
    });
}

/// Remove the status on exit, so the game shows New Best as closed at once.
pub fn clear_status() {
    let mut quitting = QUITTING.lock().unwrap();
    *quitting = true;
    if let Some(path) = gd::status_path() {
        let _ = std::fs::remove_file(path);
    }
}

/// Clip the next run waiting for it. Nothing shows over the game: what goes
/// wrong is told in the app.
fn autoclip_next(app: &AppHandle) {
    let now = now_ms();
    let (busy, lost) = {
        let mut pending = PENDING.lock().unwrap();
        (pending.busy(now), pending.take_lost(now))
    };
    for run in lost {
        missed(app, &run, "OBS never saved it");
    }
    let ready = crate::obs::replay_ready(app);
    let Some(due) = AUTOCLIPS.lock().unwrap().next(now, busy, ready) else { return };
    match due {
        Due::Missed(run) => missed(app, &run, "it was over too long ago"),
        Due::Save(run) if has_clip(app, &run) => {}
        Due::Save(run) if !ready => {
            let why = if crate::obs::is_connected(app) { "the replay buffer is off" } else { "OBS isn't connected" };
            missed(app, &run, why);
        }
        Due::Save(run) => ask_obs(app, run),
    }
}

/// Whether this run already has a clip, or one on its way.
fn has_clip(app: &AppHandle, run: &Capture) -> bool {
    PENDING.lock().unwrap().covers(run, now_ms())
        || app.state::<AppState>().library.gd_run_has_clip(run).unwrap_or(false)
}

fn ask_obs(app: &AppHandle, run: Capture) {
    let state = app.state::<AppState>();
    let obs = state.obs.lock().unwrap();
    let Some(obs) = obs.as_ref() else { return };
    PENDING.lock().unwrap().push(run, now_ms());
    obs.save_replay();
}

/// Whether a replay asked for has not arrived yet.
pub fn is_saving() -> bool {
    PENDING.lock().unwrap().busy(now_ms())
}

/// Whether a saved replay is an autoclip's, so it gets no popup.
pub fn is_autoclip(replay: &Path) -> bool {
    let created = std::fs::metadata(replay).and_then(|m| m.created()).ok();
    let created_ms = created.and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64);
    created_ms.is_some_and(|ms| PENDING.lock().unwrap().is_autoclip(ms))
}

fn missed(app: &AppHandle, run: &Capture, why: &str) {
    note(app, format!("No clip of {} {}: {why}", run.level_name, run.run_label()));
}

fn note(app: &AppHandle, text: String) {
    eprintln!("autoclip: {text}");
    MISSED.lock().unwrap().push(text);
    let _ = app.emit("gd-autoclip-note", ());
}

/// What is left to tell about autoclips, once: the latest, and how many more.
pub fn take_autoclip_note() -> Option<String> {
    let mut notes = std::mem::take(&mut *MISSED.lock().unwrap());
    let latest = notes.pop()?;
    Some(if notes.is_empty() { latest } else { format!("{latest} (and {} more)", notes.len()) })
}

fn request_save(app: &AppHandle, capture: Capture) {
    if has_clip(app, &capture) {
        tell_saved(format!("Already clipped: {}", capture.run_label()));
        return;
    }
    // Also covers a stopped replay buffer: asking then would leave a pending
    // capture that the next unrelated clip would be cut by.
    if !crate::obs::replay_ready(app) {
        let why = if crate::obs::is_connected(app) { "The replay buffer is off" } else { "New Best isn't connected to OBS" };
        toast::show(app, Kind::Warning, SoundEvent::Stopped, "Can't capture", why);
        return;
    }
    // About to be clipped anyway, with the whole of its ending.
    if AUTOCLIPS.lock().unwrap().covers(&capture) {
        return;
    }
    ask_obs(app, capture);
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
        if let Some(level) = level.filter(|_| newbest_core::games::process_running(GAME_EXE)) {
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
                let _ = library.set_gd_play(id, capture.start_ms);
                if let Ok(Some(clip)) = library.get(id) {
                    let _ = app.emit("live-event", LiveEvent::Added { id, path: clip.path, game: clip.game });
                }
            }
            if capture.auto {
                note(&app, format!("Couldn't cut the clip of {}: {e}", capture.level_name));
            } else {
                toast::show(&app, Kind::Warning, SoundEvent::Stopped, "Couldn't cut the attempt", &e);
                tell_saved("Clip saved (not cut)");
            }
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

    // The replay only reaches so far back: the end of a longer run is kept.
    if c.auto && c.start_ms < saved_at_ms - clip.duration_ms as i64 {
        note(app, format!("Only the end of {} {} fit the replay length", c.level_name, c.run_label()));
    }

    let to_bin = |path: &Path| crate::commands::library::move_to_bin(path);
    let new_id = newbest_core::scan::export_trim(&library, &tools, id, from, to, false, Some(&to_bin))
        .map_err(|e| e.to_string())?;

    // Keep how far the attempt was at each moment, while it is known where the
    // cut clip sits in time. A lossless cut starts early, so go by its end.
    if let Ok(Some(cut)) = library.get(new_id) {
        let end_ms = saved_at_ms - clip.duration_ms as i64 + (to * 1000.0) as i64;
        if let Err(e) = newbest_core::gd_curve::keep_capture(&library, &cut, c, end_ms - cut.duration_ms as i64) {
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
    if let Err(e) = library.set_gd_play(new_id, c.start_ms) {
        eprintln!("could not note the run of clip {new_id}: {e}");
    }
    if clip.game.is_none() {
        let _ = library.set_game(new_id, Some(GAME_NAME));
    }
    // The save already made its sound when OBS reported it.
    if !c.auto {
        toast::show_silent(app, Kind::Good, SoundEvent::Saved, &c.level_name, &run);
    }
    // Held by the mod until nothing is being played.
    tell_saved(format!("Clip saved: {run}"));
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
    tell_saved("Clip saved");
    if clip.game.is_none() {
        let _ = library.set_game(id, Some(GAME_NAME));
    }
}
