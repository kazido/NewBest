//! Keeps a connection to OBS open and exposes it to the UI.

use std::path::PathBuf;

use clipdeck_core::library::ObsSettings;
use clipdeck_core::obs::{self, ObsClient, ObsConfig, ObsEvent, ObsStatus};
use clipdeck_core::own_obs::{self, OwnObs};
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
    *slot = None; // close the previous connection first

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
                let ready = status == ObsStatus::Connected { replay_buffer_active: true };
                let before = was_ready.lock().unwrap().replace(ready);
                match (before, ready) {
                    (Some(true), true) | (None | Some(false), false) => {}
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
                // A Geometry Dash capture shows its own popup once it is cut.
                if !crate::gd::capture_pending() {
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

/// True when ClipDeck is connected to OBS (and so hears about saves directly).
pub fn is_connected(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let client = state.obs.lock().unwrap();
    matches!(client.as_ref().map(ObsClient::status), Some(ObsStatus::Connected { .. }))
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
    state
        .library
        .set_obs_settings(&settings)
        .map_err(|e| e.to_string())?;
    connect(&app);
    Ok(())
}

/// Start OBS in the background with the replay buffer running.
#[tauri::command]
pub fn launch_obs(app: AppHandle) -> CommandResult<()> {
    let target = target(&app).ok_or("Could not read the OBS settings")?;
    if target.running(&app.state::<AppState>().own_obs) {
        return Err(
            "OBS is already running. If ClipDeck can't connect, turn on OBS's WebSocket server under Tools > WebSocket Server Settings."
                .into(),
        );
    }
    target.launch()
}

/// Show OBS's window (it normally runs hidden in the tray), starting OBS first if needed.
#[tauri::command]
pub fn show_obs(app: AppHandle) -> CommandResult<()> {
    let target = target(&app).ok_or("Could not read the OBS settings")?;
    if obs::show_obs_window(target.own.as_ref().map(|o| o.0.as_path())) {
        return Ok(());
    }
    if target.running(&app.state::<AppState>().own_obs) {
        return Err("OBS is running but its window could not be found. Use the OBS icon in the system tray.".into());
    }
    target.launch()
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
        let (width, height, encoder) = own_obs::detect_hardware();
        let setup = own_obs::Setup {
            clips_folder: clips_folder.to_string_lossy().into_owned(),
            width,
            height,
            fps: 60,
            encoder,
            monitor_id: own_obs::primary_monitor_id(),
        };
        state.own_obs.install(&setup, |done| {
            let _ = app.emit("own-obs-progress", done);
        })?;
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
            notes: vec!["ClipDeck's own OBS is already set up for clipping. Change it in its own settings.".into()],
        });
    }
    let config = setup_config(&state)?;
    let folder = state
        .library
        .source_dir()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Choose a clips folder in ClipDeck first.".to_string())?;
    let wanted = clipdeck_core::obs_setup::Wanted {
        replay_seconds: replay_seconds.clamp(10, 300),
        folder: folder.to_string_lossy().into_owned(),
    };
    tauri::async_runtime::spawn_blocking(move || clipdeck_core::obs_setup::apply(&config, &wanted))
        .await
        .map_err(|e| e.to_string())?
}
