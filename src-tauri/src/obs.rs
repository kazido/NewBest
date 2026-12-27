
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use newbest_core::library::ObsSettings;
use newbest_core::obs::{self, ObsClient, ObsConfig, ObsEvent, ObsStatus};
use newbest_core::obs_mark;
use newbest_core::own_obs::{self, OwnObs};
use newbest_core::recording::{self, Hardware, Priority, Quality, Recording};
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

struct Target {
    port: u16,
    password: String,
    exe: Option<PathBuf>,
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

pub fn connect(app: &AppHandle) {
    let state = app.state::<AppState>();
    // A new install's own OBS is left alone until it is chosen.
    if held(&state) {
        return;
    }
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
        // While setup is open, an installed OBS changes only when asked to.
        ensure_replay_buffer: settings.autostart && (settings.own || !in_setup(&state)),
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
                    // It never stopped if New Best only restarted around it.
                    (_, true) if quiet || in_setup(&emitter.state::<AppState>()) => {}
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
                *LAST_SAVED.lock().unwrap() = Some(PathBuf::from(&path));
                let quiet = now_ms() < QUIET_UNTIL_MS.swap(0, Ordering::SeqCst);
                if !quiet && !crate::gd::is_autoclip(std::path::Path::new(&path)) {
                    toast::show(&emitter, Kind::Good, SoundEvent::Saved, "Clip saved", &name);
                }
                emitter.emit("replay-saved", ReplaySaved { path })
            }
            ObsEvent::Problem { message } => emitter.emit("obs-problem", message),
        };
    }));
}

pub fn held(state: &AppState) -> bool {
    let library = &state.library;
    library.obs_held().unwrap_or(false)
        || (library.setup().is_ok_and(|s| s.fresh)
            && library.obs_settings().is_ok_and(|s| s.own)
            && !state.own_obs.installed())
}

fn in_setup(state: &AppState) -> bool {
    state.library.setup().is_ok_and(|s| s.fresh && !s.finished && !s.skipped)
}

pub fn point_own_obs(app: &AppHandle, folder: PathBuf) {
    let app = app.clone();
    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        if !state.own_obs.installed() {
            return;
        }
        let result = if state.own_obs.running() {
            let config = ObsConfig {
                host: "127.0.0.1".into(),
                port: own_obs::PORT,
                password: state.own_obs.password(),
                ensure_replay_buffer: false,
            };
            newbest_core::obs_setup::set_folder(&config, &folder.to_string_lossy())
        } else {
            state.own_obs.set_folder(&folder).map_err(|e| e.to_string())
        };
        if let Err(e) = result {
            let _ = app.emit("obs-problem", format!("OBS still saves to the old folder: {e}"));
        }
    });
}

static QUIET_UNTIL_MS: AtomicU64 = AtomicU64::new(0);
static LAST_SAVED: Mutex<Option<PathBuf>> = Mutex::new(None);

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn save_quietly(app: &AppHandle, wait: Duration) -> Option<PathBuf> {
    if !replay_ready(app) {
        return None;
    }
    *LAST_SAVED.lock().unwrap() = None;
    QUIET_UNTIL_MS.store(now_ms() + wait.as_millis() as u64, Ordering::SeqCst);
    app.state::<AppState>().obs.lock().unwrap().as_ref()?.save_replay();
    let started = std::time::Instant::now();
    while started.elapsed() < wait {
        std::thread::sleep(Duration::from_millis(250));
        if let Some(path) = LAST_SAVED.lock().unwrap().take() {
            // OBS announces the file before it has finished with it.
            std::thread::sleep(Duration::from_secs(2));
            return Some(path);
        }
    }
    None
}

pub fn start_recording(app: &AppHandle) -> CommandResult<()> {
    if held(&app.state::<AppState>()) {
        return Err("The recorder isn't ready yet. Finish the Recording step first.".into());
    }
    let target = target(app).ok_or("Could not read the OBS settings")?;
    if !target.running(&app.state::<AppState>().own_obs) {
        target.launch()?;
    }
    if !is_connected(app) {
        connect(app);
    }
    let app = app.clone();
    std::thread::spawn(move || {
        for _ in 0..60 {
            if replay_ready(&app) {
                return;
            }
            if let Some(client) = app.state::<AppState>().obs.lock().unwrap().as_ref() {
                if is_up(&client.status()) {
                    client.set_replay_buffer(true);
                }
            }
            std::thread::sleep(Duration::from_millis(500));
        }
    });
    Ok(())
}

fn is_up(status: &ObsStatus) -> bool {
    matches!(status, ObsStatus::Connected { .. })
}

pub fn autostart(app: &AppHandle) {
    let state = app.state::<AppState>();
    // A download that setup started and New Best was closed during carries on.
    let resume = state.library.setup().is_ok_and(|s| s.fresh)
        && state.library.obs_settings().is_ok_and(|s| s.own)
        && state.library.obs_chosen().unwrap_or(false)
        && state.library.source_dir().is_ok_and(|d| d.is_some())
        && !state.own_obs.installed();
    if resume {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = install_own_obs(app, None).await;
        });
    }
    if held(&state) {
        return;
    }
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

pub fn is_connected(app: &AppHandle) -> bool {
    let state = app.state::<AppState>();
    let client = state.obs.lock().unwrap();
    matches!(client.as_ref().map(ObsClient::status), Some(ObsStatus::Connected { .. }))
}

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
    // Switched to the installed OBS: close New Best's, which has no tray icon
    // of its own to close it from and would go on recording unseen.
    if was_own && !settings.own {
        let app = app.clone();
        std::thread::spawn(move || app.state::<AppState>().own_obs.quit());
    }
    Ok(())
}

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

static OPENING: AtomicBool = AtomicBool::new(false);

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

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Download {
    busy: bool,
    bytes: u64,
    error: Option<String>,
}

static DOWNLOAD: Mutex<Download> = Mutex::new(Download { busy: false, bytes: 0, error: None });

#[tauri::command]
pub fn own_obs_download() -> Download {
    DOWNLOAD.lock().unwrap().clone()
}

#[tauri::command]
pub async fn install_own_obs(app: AppHandle, monitor: Option<String>) -> CommandResult<()> {
    {
        let mut download = DOWNLOAD.lock().unwrap();
        if download.busy {
            return Ok(());
        }
        *download = Download { busy: true, ..Download::default() };
    }
    let result = set_up_own_obs(app, monitor).await;
    let mut download = DOWNLOAD.lock().unwrap();
    download.busy = false;
    download.error = result.as_ref().err().cloned();
    result
}

async fn set_up_own_obs(app: AppHandle, monitor: Option<String>) -> CommandResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let clips_folder = state
            .library
            .source_dir()
            .map_err(|e| e.to_string())?
            .ok_or("Choose a clips folder first (Settings > General).")?;
        let mut chosen = state.library.setup().map_err(|e| e.to_string())?;
        let fresh = chosen.fresh;
        if monitor.is_some() {
            chosen.monitor = monitor;
            state.library.save_setup(&chosen).map_err(|e| e.to_string())?;
        }
        // On a new install the choice is kept from the start, so a download cut
        // short carries on next time.
        if fresh {
            let mut settings = state.library.obs_settings().map_err(|e| e.to_string())?;
            settings.own = true;
            state.library.set_obs_settings(&settings).map_err(|e| e.to_string())?;
        }
        let mut hardware = own_obs::detect_hardware();
        let screen = own_obs::monitors().into_iter().find(|m| Some(&m.id) == chosen.monitor.as_ref());
        if let Some(screen) = &screen {
            (hardware.width, hardware.height) = (screen.width, screen.height);
        }
        let setup = own_obs::Setup {
            clips_folder: clips_folder.to_string_lossy().into_owned(),
            width: hardware.width,
            height: hardware.height,
            fps: 60,
            encoder: hardware.encoder,
            monitor_id: screen.map(|s| s.id).unwrap_or_else(own_obs::primary_monitor_id),
        };
        let first_time = !state.own_obs.installed();
        state.own_obs.install(&setup, |done| {
            DOWNLOAD.lock().unwrap().bytes = done;
            let _ = app.emit("own-obs-progress", done);
        })?;
        if first_time {
            // Start with what suits this PC; changeable on the Recording page.
            let mut recording = hardware.recommend(Priority::Balanced);
            // Without a graphics card encoder, start light.
            if hardware.encoder == "obs_x264" {
                recording.height = recording.height.min(720);
            }
            state.own_obs.set_recording(&recording).map_err(|e| e.to_string())?;
        }
        let mut settings = state.library.obs_settings().map_err(|e| e.to_string())?;
        // Changed to their own OBS while it downloaded: leave that as it is.
        if fresh && !settings.own {
            return Ok(());
        }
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

#[tauri::command]
pub async fn read_obs_setup(state: State<'_, AppState>) -> CommandResult<newbest_core::obs_setup::Current> {
    let config = setup_config(&state)?;
    tauri::async_runtime::spawn_blocking(move || newbest_core::obs_setup::read(&config))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn apply_obs_setup(state: State<'_, AppState>, replay_seconds: u32, keep_settings: Option<bool>) -> CommandResult<newbest_core::obs_setup::Report> {
    let settings = state.library.obs_settings().map_err(|e| e.to_string())?;
    if Target::of(&state.own_obs, &settings).own.is_some() {
        // Set up for clipping when it was made; its picture size is the person's choice.
        return Ok(newbest_core::obs_setup::Report {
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
    let wanted = newbest_core::obs_setup::Wanted {
        replay_seconds: replay_seconds.clamp(10, 300),
        folder: folder.to_string_lossy().into_owned(),
        keep_settings: keep_settings.unwrap_or(false),
    };
    tauri::async_runtime::spawn_blocking(move || newbest_core::obs_setup::apply(&config, &wanted))
        .await
        .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingInfo {
    current: Option<Recording>,
    hardware: Hardware,
    balanced: Recording,
    smooth: Recording,
    sharp: Recording,
}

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
