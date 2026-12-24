//! Keeps a connection to OBS open and exposes it to the UI.

use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use clipdeck_core::library::ObsSettings;
use clipdeck_core::obs::{self, ObsClient, ObsConfig, ObsEvent, ObsStatus};
use clipdeck_core::obs_mark;
use clipdeck_core::own_obs::{self, OwnObs};
use clipdeck_core::recording::{self, Hardware, Priority, Quality, Recording};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::commands::CommandResult;
use crate::state::AppState;
use crate::toast::{self, Kind, SoundEvent};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ReplaySaved {
    path: String,
}

/// Which OBS ClipDeck uses, how to reach it and how to start it.
struct Target {
    port: u16,
    password: String,
    /// Its obs64.exe, if it can be found.
    exe: Option<PathBuf>,
    /// ClipDeck's own OBS: its folder and start options.
    own: Option<(PathBuf, &'static [&'static str])>,
}

impl Target {
    fn of(own_obs: &OwnObs, settings: &ObsSettings) -> Self {
        if settings.own && own_obs.installed() {
            Target {
                port: own_obs::PORT,
                password: own_obs.password().unwrap_or_default(),
                exe: Some(own_obs.exe()),
                own: Some((own_obs.root().to_path_buf(), &own_obs::LAUNCH_ARGS)),
            }
        } else {
            Target { port: settings.port, password: settings.password.clone(), exe: obs::find_obs(None), own: None }
        }
    }

    fn running(&self, own_obs: &OwnObs) -> bool {
        if self.own.is_some() { own_obs.running() } else { obs::obs_is_running() }
    }

    fn launch(&self) -> Result<(), String> {
        let exe = self.exe.as_ref().ok_or("Could not find OBS. Is it installed in the default location?")?;
        if let Some((root, _)) = &self.own {
            own_obs::prepare_launch(root);
        }
        obs::launch_obs(exe, self.own.as_ref().map_or(&[], |o| o.1)).map_err(|e| format!("Could not start OBS: {e}"))
    }
}

fn target(app: &AppHandle) -> Option<Target> {
    let state = app.state::<AppState>();
    state.library.obs_settings().ok().map(|s| Target::of(&state.own_obs, &s))
}

/// (Re)connect to OBS using the saved settings. Changes are sent to the UI as
/// `obs-status`, `replay-saved` and `obs-problem` events.
pub fn connect(app: &AppHandle) {
    let state = app.state::<AppState>();
    let mut slot = state.obs.lock().unwrap();
    // Close the previous connection first. Its worker is waited for elsewhere:
    // it may be stuck on a hung OBS, or showing a popup that needs this thread.
    if let Some(old) = slot.take() {
        old.stop();
        std::thread::spawn(move || drop(old));
    }

    let Ok(settings) = state.library.obs_settings() else {
        return;
    };
    let target = Target::of(&state.own_obs, &settings);
    let config = ObsConfig {
        host: "127.0.0.1".into(),
        port: target.port,
        password: Some(target.password),
        ensure_replay_buffer: settings.autostart,
    };
    let emitter = app.clone();
    // Whether the last status we saw was "ready to clip", to spot changes.
    let was_ready = std::sync::Mutex::new(None::<bool>);
    *slot = Some(ObsClient::start(config, move |event| {
        let _ = match event {
            ObsEvent::Status(status) => {
                // Taken on the first answer from OBS, whatever its buffer is doing.
                let quiet = matches!(status, ObsStatus::Connected { .. }) && crate::dev_restart::take_quiet_ready();
                let ready = status == ObsStatus::Connected { replay_buffer_active: true };
                let before = was_ready.lock().unwrap().replace(ready);
                if ready && before != Some(true) {
                    crate::startup_log::mark(&emitter, "OBS ready to clip");
                }
                match (before, ready) {
                    (Some(true), true) | (None | Some(false), false) => {}
                    // It never stopped if ClipDeck only restarted around it.
                    (_, true) if quiet => {}
                    (_, true) => toast::show(&emitter, Kind::Good, SoundEvent::Ready, "Ready to clip", "Replay buffer is running"),
                    (Some(true), false) => {
                        let why = match &status {
                            ObsStatus::Connected { .. } => "Replay buffer was turned off",
                            ObsStatus::Disconnected { .. } => "OBS was closed",
                        };
                        toast::show(&emitter, Kind::Warning, SoundEvent::Stopped, "Not recording", why);
                    }
                }
                emitter.emit("obs-status", status)
            }
            ObsEvent::ReplaySaved { path } => {
                let name = std::path::Path::new(&path)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_default();
                if !crate::gd::is_autoclip(std::path::Path::new(&path)) {
                    toast::show(&emitter, Kind::Good, SoundEvent::Saved, "Clip saved", &name);
                }
                emitter.emit("replay-saved", ReplaySaved { path })
            }
            ObsEvent::Problem { message } => emitter.emit("obs-problem", message),
        };
    }));
}

/// At startup: if the user wants OBS managed for them and it is not open,
/// start it in the background with the replay buffer on.
pub fn autostart(app: &AppHandle) {
    let wanted = app
        .state::<AppState>()
        .library
        .obs_settings()
        .map(|s| s.autostart)
        .unwrap_or(false);
    if !wanted {
        return;
    }
    // Checking for the process and launching can take a moment.
    let app = app.clone();
    std::thread::spawn(move || {
        let Some(target) = target(&app) else { return };
        if !target.running(&app.state::<AppState>().own_obs) {
            let _ = target.launch();
        }
    });
}

/// ClipDeck is quitting: close its own OBS too. An installed OBS is left alone.
pub fn quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    // Stop listening first, so closing OBS doesn't announce "Not recording".
    if let Some(client) = state.obs.lock().unwrap().as_ref() {
        client.stop();
    }
    state.own_obs.quit();
    // In case it is still open, e.g. with a dialog on screen.
    obs_mark::unmark(state.own_obs.root());
}

/// True when ClipDeck is connected to OBS (and so hears about saves directly).
pub fn is_connected(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let client = state.obs.lock().unwrap();
    matches!(client.as_ref().map(ObsClient::status), Some(ObsStatus::Connected { .. }))
}

/// True when OBS's replay buffer is running, so a save would make a clip.
pub fn replay_ready(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let client = state.obs.lock().unwrap();
    matches!(client.as_ref().map(ObsClient::status), Some(ObsStatus::Connected { replay_buffer_active: true }))
}

#[tauri::command]
pub fn get_obs_status(state: State<'_, AppState>) -> ObsStatus {
    match state.obs.lock().unwrap().as_ref() {
        Some(client) => client.status(),
        None => ObsStatus::Disconnected {
            reason: "Not connected".into(),
        },
    }
}

#[tauri::command]
pub fn set_replay_buffer(state: State<'_, AppState>, on: bool) {
    if let Some(client) = state.obs.lock().unwrap().as_ref() {
        client.set_replay_buffer(on);
    }
}

#[tauri::command]
pub fn get_obs_settings(state: State<'_, AppState>) -> CommandResult<ObsSettings> {
    state.library.obs_settings().map_err(|e| e.to_string())
}

/// Save the OBS settings and reconnect with them.
#[tauri::command]
pub fn set_obs_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    settings: ObsSettings,
) -> CommandResult<()> {
    let was_own = state.library.obs_settings().is_ok_and(|s| s.own);
    state
        .library
        .set_obs_settings(&settings)
        .map_err(|e| e.to_string())?;
    connect(&app);
    // Switched to the installed OBS: close ClipDeck's, which has no tray icon
    // of its own to close it from and would go on recording unseen.
    if was_own && !settings.own {
        let app = app.clone();
        std::thread::spawn(move || app.state::<AppState>().own_obs.quit());
    }
    Ok(())
}

/// Start OBS in the background with the replay buffer running.
#[tauri::command]
pub fn launch_obs(app: AppHandle) -> CommandResult<()> {
    let target = target(&app).ok_or("Could not read the OBS settings")?;
    if target.running(&app.state::<AppState>().own_obs) {
        return Err(
            "OBS is already running. If New Best can't connect, turn on OBS's WebSocket server under Tools > WebSocket Server Settings."
                .into(),
        );
    }
    target.launch()
}

/// Show OBS's window (it normally runs hidden in the tray), starting OBS first if needed.
#[tauri::command]
pub fn show_obs(app: AppHandle) -> CommandResult<()> {
    // A start under way will show the window itself.
    if OPENING.load(Ordering::SeqCst) {
        return Ok(());
    }
    let target = target(&app).ok_or("Could not read the OBS settings")?;
    let folder = target.own.as_ref().map(|o| o.0.clone());
    if obs::show_obs_window(folder.as_deref()) {
        return Ok(());
    }
    if target.running(&app.state::<AppState>().own_obs) {
        return Err("OBS is running but its window didn't open. Try again in a moment.".into());
    }
    target.launch()?;
    OPENING.store(true, Ordering::SeqCst);
    let port = target.port;
    std::thread::spawn(move || {
        show_when_started(port, folder.as_deref());
        OPENING.store(false, Ordering::SeqCst);
    });
    Ok(())
}

/// Set while a just-started OBS is waiting to be shown.
static OPENING: AtomicBool = AtomicBool::new(false);

/// OBS starts hidden: show it once it has loaded, so one click is enough.
fn show_when_started(port: u16, folder: Option<&Path>) {
    let second = Duration::from_secs(1);
    // Its WebSocket answers when it has about finished loading; clicks sent
    // earlier would queue up and toggle it. (It may be turned off, so give up
    // waiting after a while and try anyway.)
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    for _ in 0..15 {
        std::thread::sleep(second);
        if TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok() {
            break;
        }
    }
    let mut shown = false;
    for _ in 0..15 {
        std::thread::sleep(second);
        // Twice in a row, in case a late click hid it again.
        let visible = obs::show_obs_window(folder);
        if visible && shown {
            break;
        }
        shown = visible;
    }
}

/// Whether ClipDeck's own OBS is set up, and the version it sets up.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnObsStatus {
    installed: bool,
    version: &'static str,
    download_bytes: u64,
}

#[tauri::command]
pub fn own_obs_status(state: State<'_, AppState>) -> OwnObsStatus {
    OwnObsStatus { installed: state.own_obs.installed(), version: own_obs::VERSION, download_bytes: own_obs::DOWNLOAD_BYTES }
}

/// Download and set up ClipDeck's own OBS, then switch to it and start it.
/// Progress goes to the UI as `own-obs-progress` (bytes downloaded).
#[tauri::command]
pub async fn install_own_obs(app: AppHandle) -> CommandResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let clips_folder = state
            .library
            .source_dir()
            .map_err(|e| e.to_string())?
            .ok_or("Choose a clips folder first (Settings > General).")?;
        let hardware = own_obs::detect_hardware();
        let setup = own_obs::Setup {
            clips_folder: clips_folder.to_string_lossy().into_owned(),
            width: hardware.width,
            height: hardware.height,
            fps: 60,
            encoder: hardware.encoder,
            monitor_id: own_obs::primary_monitor_id(),
        };
        let first_time = !state.own_obs.installed();
        state.own_obs.install(&setup, |done| {
            let _ = app.emit("own-obs-progress", done);
        })?;
        if first_time {
            // Start with what suits this PC; changeable on the Recording page.
            state.own_obs.set_recording(&hardware.recommend(Priority::Balanced)).map_err(|e| e.to_string())?;
        }
        let mut settings = state.library.obs_settings().map_err(|e| e.to_string())?;
        settings.own = true;
        state.library.set_obs_settings(&settings).map_err(|e| e.to_string())?;
        connect(&app);
        let target = Target::of(&state.own_obs, &settings);
        if !target.running(&state.own_obs) {
            target.launch()?;
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}


fn setup_config(state: &AppState) -> Result<ObsConfig, String> {
    let settings = state.library.obs_settings().map_err(|e| e.to_string())?;
    let target = Target::of(&state.own_obs, &settings);
    Ok(ObsConfig { host: "127.0.0.1".into(), port: target.port, password: Some(target.password), ensure_replay_buffer: false })
}

/// What OBS is set to right now (picture size, frame rate, replay buffer, save folder).
#[tauri::command]
pub async fn read_obs_setup(state: State<'_, AppState>) -> CommandResult<clipdeck_core::obs_setup::Current> {
    let config = setup_config(&state)?;
    tauri::async_runtime::spawn_blocking(move || clipdeck_core::obs_setup::read(&config))
        .await
        .map_err(|e| e.to_string())?
}

/// Give OBS good settings for clipping. `replay_seconds` is how long the replay buffer keeps.
#[tauri::command]
pub async fn apply_obs_setup(state: State<'_, AppState>, replay_seconds: u32) -> CommandResult<clipdeck_core::obs_setup::Report> {
    let settings = state.library.obs_settings().map_err(|e| e.to_string())?;
    if Target::of(&state.own_obs, &settings).own.is_some() {
        // Set up for clipping when it was made; its picture size is the person's choice.
        return Ok(clipdeck_core::obs_setup::Report {
            changes: Vec::new(),
            notes: vec!["New Best's own OBS is already set up for clipping. Change it in its own settings.".into()],
        });
    }
    let config = setup_config(&state)?;
    let folder = state
        .library
        .source_dir()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Choose a clips folder in New Best first.".to_string())?;
    let wanted = clipdeck_core::obs_setup::Wanted {
        replay_seconds: replay_seconds.clamp(10, 300),
        folder: folder.to_string_lossy().into_owned(),
    };
    tauri::async_runtime::spawn_blocking(move || clipdeck_core::obs_setup::apply(&config, &wanted))
        .await
        .map_err(|e| e.to_string())?
}

/// The Recording page: ClipDeck's OBS's settings, this PC, and what suits it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingInfo {
    /// None when ClipDeck's OBS isn't set up.
    current: Option<Recording>,
    hardware: Hardware,
    balanced: Recording,
    smooth: Recording,
    sharp: Recording,
}

/// Roughly how many MB a minute takes at each quality, recording `height` at
/// `fps` from a screen of `screen_width` x `screen_height`.
#[tauri::command]
pub fn recording_sizes(screen_width: u32, screen_height: u32, height: u32, fps: u32) -> Vec<(Quality, u32)> {
    let width = recording::width_for(height, screen_width, screen_height);
    Quality::ALL.into_iter().map(|q| (q, recording::mb_per_minute(width, height, fps, q))).collect()
}

#[tauri::command]
pub async fn recording_info(app: AppHandle) -> CommandResult<RecordingInfo> {
    tauri::async_runtime::spawn_blocking(move || {
        let hardware = own_obs::detect_hardware();
        RecordingInfo {
            current: app.state::<AppState>().own_obs.recording(),
            balanced: hardware.recommend(Priority::Balanced),
            smooth: hardware.recommend(Priority::Smooth),
            sharp: hardware.recommend(Priority::Sharp),
            hardware,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

/// Change ClipDeck's OBS's recording settings: closes it, writes them, starts it again.
#[tauri::command]
pub async fn set_recording(app: AppHandle, recording: Recording) -> CommandResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        if !state.own_obs.installed() {
            return Err("Set up New Best's OBS first (Settings > Recording > OBS).".into());
        }
        let settings = state.library.obs_settings().map_err(|e| e.to_string())?;
        let was_running = state.own_obs.running();
        state.own_obs.close()?;
        let saved = state.own_obs.set_recording(&recording).map_err(|e| format!("Could not save the settings: {e}"));
        // Started again even if saving failed, so recording doesn't stop.
        if was_running || settings.autostart {
            Target::of(&state.own_obs, &settings).launch()?;
        }
        saved
    })
    .await
    .map_err(|e| e.to_string())?
}
