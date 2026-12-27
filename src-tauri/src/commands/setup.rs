//! What first-time setup asks of the app, step by step.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};

use newbest_core::gd_launch::{self, GameState};
use newbest_core::gd_mod::{self, ModState};
use newbest_core::own_obs::{self, Monitor};
use newbest_core::setup::{self, FolderFound, Include, SavedProgress, Setup};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

use super::gd_game::mod_and_game;
use super::{blocking, CommandResult};
use crate::state::AppState;

fn text(e: impl std::fmt::Display) -> String {
    e.to_string()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetupState {
    #[serde(flatten)]
    setup: Setup,
    /// The clips folder is chosen but not there: a drive unplugged, or moved.
    missing_folder: Option<String>,
    /// A recorder has been picked.
    obs_chosen: bool,
}

#[tauri::command]
pub fn setup_state(state: State<'_, AppState>) -> CommandResult<SetupState> {
    let missing = state.library.source_dir().map_err(text)?.filter(|d| !d.is_dir());
    Ok(SetupState {
        setup: state.library.setup().map_err(text)?,
        missing_folder: missing.map(|d| d.to_string_lossy().into_owned()),
        obs_chosen: state.library.obs_chosen().map_err(text)?,
    })
}

#[tauri::command]
pub fn save_setup(app: AppHandle, state: State<'_, AppState>, setup: Setup) -> CommandResult<()> {
    let before = state.library.setup().map_err(text)?;
    let closed = |s: &Setup| s.finished || s.skipped;
    let setup = Setup { fresh: before.fresh, monitor: before.monitor.clone(), ..setup };
    state.library.save_setup(&setup).map_err(text)?;
    // Held back until now, an installed OBS may be managed again.
    if !closed(&before) && closed(&setup) && !crate::obs::held(&state) {
        crate::obs::connect(&app);
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipsStep {
    /// Where new clips would go.
    folder: String,
    free_bytes: Option<u64>,
    one_drive: bool,
    /// A folder on this PC that OneDrive doesn't sync.
    local_folder: Option<String>,
    found: Vec<FolderFound>,
    /// The folders already read besides the clips folder.
    included: Vec<Include>,
}

fn in_one_drive(dir: &Path) -> bool {
    dir.components().any(|c| c.as_os_str().to_string_lossy().starts_with("OneDrive"))
}

/// What the Clips step shows. `folder` is one picked by hand; without it New
/// Best suggests its own folder inside Videos.
#[tauri::command]
pub async fn setup_folders(app: AppHandle, state: State<'_, AppState>, folder: Option<String>) -> CommandResult<ClipsStep> {
    let videos = app.path().video_dir().map_err(text)?;
    let chosen = state.library.source_dir().map_err(text)?;
    let included = state.library.include_folders().map_err(text)?;
    let folder = folder.map(PathBuf::from).or(chosen).unwrap_or_else(|| videos.join("NewBest"));
    let local = app.path().home_dir().ok().map(|h| h.join("NewBest clips"));
    blocking(move || {
        Ok(ClipsStep {
            included,
            free_bytes: setup::free_bytes(&folder),
            one_drive: in_one_drive(&folder),
            local_folder: local.map(|p| p.to_string_lossy().into_owned()),
            // Not a folder inside the clips folder: that is read anyway.
            found: setup::folders_with_videos(&videos, &folder)
                .into_iter()
                .filter(|f| f.loose_only || !Path::new(&f.path).starts_with(&folder))
                .collect(),
            folder: folder.to_string_lossy().into_owned(),
        })
    })
    .await
}

/// Make the clips folder and read it, with the other folders ticked.
#[tauri::command]
pub fn setup_use_folder(app: AppHandle, state: State<'_, AppState>, folder: String, include: Vec<Include>) -> CommandResult<()> {
    let dir = PathBuf::from(&folder);
    std::fs::create_dir_all(&dir).map_err(|e| format!("Couldn't make that folder: {e}"))?;
    let include: Vec<Include> = include.into_iter().filter(|i| Path::new(&i.path).is_dir()).collect();
    if let Some(bad) = include.iter().find(|i| setup::overlaps(&dir, i)) {
        return Err(format!("Untick {}: it overlaps your clips folder.", bad.path));
    }
    for extra in &include {
        app.asset_protocol_scope().allow_directory(&extra.path, !extra.loose_only).map_err(text)?;
    }
    state.library.set_include_folders(&include).map_err(text)?;
    super::library::set_source_dir(app.clone(), state, folder)
}

#[tauri::command]
pub async fn setup_levels(state: State<'_, AppState>) -> CommandResult<Vec<SavedProgress>> {
    let library = state.library.clone();
    blocking(move || {
        let saved = newbest_core::gd_import::save_path().map(|p| newbest_core::gd_import::progress_in_save(&p)).unwrap_or_default();
        library.setup_levels(saved)
    })
    .await
}

#[tauri::command]
pub async fn setup_import_levels(state: State<'_, AppState>, levels: Vec<SavedProgress>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || {
        for SavedProgress { level, best } in &levels {
            library.set_gd_progress(level, *best, None)?;
        }
        Ok(())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStep {
    monitors: Vec<Monitor>,
    /// No graphics card encoder: recording takes the processor.
    software_encoder: bool,
}

#[tauri::command]
pub async fn setup_recording() -> CommandResult<RecordingStep> {
    blocking(|| {
        Ok(RecordingStep {
            monitors: own_obs::monitors(),
            software_encoder: own_obs::detect_hardware().encoder == "obs_x264",
        })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameStep {
    path: Option<String>,
    #[serde(rename = "mod")]
    state: ModState,
    /// Why installing after the game closed did not work.
    error: Option<String>,
}

#[tauri::command]
pub async fn setup_game(app: AppHandle, state: State<'_, AppState>) -> CommandResult<GameStep> {
    let (bundled, game) = mod_and_game(&app, &state)?;
    blocking(move || {
        Ok(GameStep {
            state: gd_mod::state(game.as_deref(), &bundled),
            path: game.map(|g| g.to_string_lossy().into_owned()),
            error: INSTALL_ERROR.lock().unwrap().clone(),
        })
    })
    .await
}

/// Use a game picked by hand (not from Steam, or somewhere unusual).
#[tauri::command]
pub fn setup_choose_game(state: State<'_, AppState>, exe: String) -> CommandResult<()> {
    let exe = PathBuf::from(exe);
    let named = exe.file_name().is_some_and(|n| n.eq_ignore_ascii_case(crate::gd::GAME_EXE));
    if !named || !exe.is_file() {
        return Err("Choose GeometryDash.exe.".into());
    }
    state.library.set_gd_exe(&exe).map_err(text)
}

static INSTALL_WAITING: AtomicBool = AtomicBool::new(false);
static INSTALL_ERROR: Mutex<Option<String>> = Mutex::new(None);

/// Install the mod as soon as the game is closed. The game is never closed for it.
#[tauri::command]
pub fn setup_install_when_closed(app: AppHandle) {
    if INSTALL_WAITING.swap(true, Ordering::SeqCst) {
        return;
    }
    *INSTALL_ERROR.lock().unwrap() = None;
    std::thread::spawn(move || {
        while newbest_core::games::process_running(crate::gd::GAME_EXE) {
            std::thread::sleep(Duration::from_secs(2));
        }
        if let Ok((bundled, game)) = mod_and_game(&app, &app.state::<AppState>()) {
            if let Err(e) = gd_mod::install(game.as_deref(), &bundled, false) {
                *INSTALL_ERROR.lock().unwrap() = Some(format!("Couldn't install the mod: {e}"));
            }
        }
        INSTALL_WAITING.store(false, Ordering::SeqCst);
    });
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Signals {
    /// When the mod last wrote anything.
    heard_ms: Option<u64>,
    /// When Geode last started a log.
    geode_ms: Option<u64>,
    running: bool,
}

fn modified_ms(path: &Path) -> Option<u64> {
    let at = std::fs::metadata(path).and_then(|m| m.modified()).ok()?;
    Some(at.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_millis() as u64)
}

/// What shows the game and its mod are talking to New Best.
#[tauri::command]
pub async fn setup_signals(app: AppHandle, state: State<'_, AppState>) -> CommandResult<Signals> {
    let (_, game) = mod_and_game(&app, &state)?;
    blocking(move || {
        let shared = newbest_core::gd::log_path().and_then(|log| log.parent().map(PathBuf::from));
        let heard = shared.and_then(|dir| ["gd-player.json", "gd-attempts.jsonl"].iter().filter_map(|f| modified_ms(&dir.join(f))).max());
        let geode = game
            .and_then(|g| std::fs::read_dir(g.join("geode").join("logs")).ok())
            .and_then(|logs| logs.flatten().filter_map(|e| modified_ms(&e.path())).max());
        Ok(Signals { heard_ms: heard, geode_ms: geode, running: newbest_core::games::process_running(crate::gd::GAME_EXE) })
    })
    .await
}

#[tauri::command]
pub fn setup_get_geode(app: AppHandle) -> CommandResult<()> {
    app.opener().open_url("https://geode-sdk.org", None::<&str>).map_err(text)
}

#[tauri::command]
pub async fn setup_open_game(state: State<'_, AppState>) -> Result<GameState, String> {
    let own = state.library.gd_exe().map_err(text)?;
    tauri::async_runtime::spawn_blocking(move || gd_launch::play(crate::gd::GAME_EXE, own.as_deref()))
        .await
        .map_err(text)?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestRun {
    name: String,
    percent: i64,
}

/// The newest run that ended after `since_ms`.
#[tauri::command]
pub async fn setup_latest_run(state: State<'_, AppState>, since_ms: i64) -> CommandResult<Option<LatestRun>> {
    let library = state.library.clone();
    blocking(move || Ok(library.latest_run(since_ms)?.map(|(name, percent)| LatestRun { name, percent }))).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestClip {
    path: String,
    /// The picture is black all the way through.
    black: bool,
}

/// Save a clip from the replay buffer and look at it. None if none arrived.
/// No popup or sound: the game is in front.
#[tauri::command]
pub async fn setup_test_clip(app: AppHandle) -> CommandResult<Option<TestClip>> {
    tauri::async_runtime::spawn_blocking(move || {
        let since = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
        let Some(mut path) = crate::obs::save_quietly(&app, Duration::from_secs(20)) else { return Ok(None) };
        let state = app.state::<AppState>();
        // A new clip may be moved into its game's folder right away.
        for _ in 0..40 {
            if path.is_file() {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
            if let Some(moved) = state.library.newest_clip_since(since - 5_000).map_err(text)? {
                path = moved;
            }
        }
        let tools = state.tools(&app).map_err(text)?;
        let black = setup::is_black(&tools, &path).ok_or("A clip was saved, but it couldn't be checked. Try again.")?;
        Ok(Some(TestClip { path: path.to_string_lossy().into_owned(), black }))
    })
    .await
    .map_err(text)?
}

/// Start the recorder and its replay buffer.
#[tauri::command]
pub fn setup_start_recorder(app: AppHandle) -> CommandResult<()> {
    crate::obs::start_recording(&app)
}

/// Record the screen instead of the game, with New Best's own OBS.
#[tauri::command]
pub async fn setup_fix_black(app: AppHandle) -> CommandResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if !state.library.obs_settings().map_err(text)?.own || !state.own_obs.installed() {
            return Err("In your OBS, add a Display Capture source, then try again.".into());
        }
        state.own_obs.close()?;
        state.own_obs.screen_only().map_err(text)?;
        crate::obs::start_recording(&app)
    })
    .await
    .map_err(text)?
}
