//! New Best's own copy of OBS: a portable OBS in New Best's data folder with
//! its own profile and scene collection (both named "New Best"), set up for
//! recording only. It shares nothing with an OBS the person installed
//! themselves (no docks, plugins or streaming scenes), and runs beside it.
//! Everything stays changeable in that OBS's own settings.

use std::hash::{BuildHasher, Hasher};
use std::io::Read;
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::media::tools::command;

/// The OBS release New Best sets up, and the fingerprint of its download.
pub const VERSION: &str = "33.0.3";
const URL: &str = "https://github.com/obsproject/obs-studio/releases/download/33.0.3/OBS-Studio-33.0.3-Windows-x64.zip";
const SHA256: &str = "18a68c325adbda6f6082d5281021a8d1e35a6432842800618e8690b71925c107";
/// Size of the download, for progress.
pub const DOWNLOAD_BYTES: u64 = 235_774_237;

/// The WebSocket port of New Best's OBS; an installed OBS keeps 4455.
pub const PORT: u16 = 4466;
/// The name of its profile and scene collection.
pub const NAME: &str = "New Best";
const REPLAY_SECONDS: u32 = 180;

/// New Best's OBS, in `root` (e.g. `%APPDATA%\com.bry400.newbest\obs`).
pub struct OwnObs {
    root: PathBuf,
    /// Held while installing, so two set-ups never run at once.
    installing: std::sync::Mutex<()>,
}

/// What the first setup writes into OBS.
#[derive(Debug, Clone)]
pub struct Setup {
    /// Where OBS saves replays: New Best's clips folder.
    pub clips_folder: String,
    /// The picture size: the main screen's size, so nothing is scaled.
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    /// OBS's ID for the recording encoder (hardware when there is one).
    pub encoder: &'static str,
    /// Windows' device ID of the main screen, which OBS's Display Capture needs.
    pub monitor_id: String,
}

impl OwnObs {
    pub fn new(root: PathBuf) -> Self {
        Self { root, installing: std::sync::Mutex::new(()) }
    }

    pub fn exe(&self) -> PathBuf {
        self.root.join("bin").join("64bit").join("obs64.exe")
    }

    /// OBS is there and its setup was written (the WebSocket file is written last).
    pub fn installed(&self) -> bool {
        self.exe().is_file() && self.password().is_some()
    }

    fn config_dir(&self) -> PathBuf {
        self.root.join("config").join("obs-studio")
    }

    fn websocket_file(&self) -> PathBuf {
        self.config_dir().join("plugin_config").join("obs-websocket").join("config.json")
    }

    /// The WebSocket password, from its OBS's own settings file.
    pub fn password(&self) -> Option<String> {
        let text = std::fs::read_to_string(self.websocket_file()).ok()?;
        let value: Value = serde_json::from_str(&text).ok()?;
        value["server_password"].as_str().map(str::to_string)
    }

    /// Whether it is running: its WebSocket answers, or (while it is still
    /// starting) an obs64.exe from its folder is running.
    pub fn running(&self) -> bool {
        TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], PORT)), Duration::from_millis(300)).is_ok()
            || !crate::games::processes_in("obs64.exe", &self.root).is_empty()
    }

    /// Download OBS, check it, unpack it and write the New Best setup.
    /// `progress` gets the bytes downloaded so far. Settings changed in that OBS
    /// later are kept: the setup only writes files that don't exist yet.
    pub fn install(&self, setup: &Setup, progress: impl Fn(u64)) -> Result<(), String> {
        let _busy = self.installing.try_lock().map_err(|_| "New Best's OBS is already being set up.".to_string())?;
        if !self.exe().is_file() {
            self.download_and_unpack(progress)?;
        }
        self.write_setup(setup).map_err(|e| format!("Could not write OBS's settings: {e}"))
    }

    fn download_and_unpack(&self, progress: impl Fn(u64)) -> Result<(), String> {
        let parent = self.root.parent().ok_or("No folder for OBS")?;
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        let zip = parent.join("obs-download.zip");
        let unpacked = parent.join("obs-unpacking");
        let _ = std::fs::remove_dir_all(&unpacked);

        // curl and tar come with Windows 10 and 11.
        // A download cut off earlier is carried on from where it stopped.
        let whole = std::fs::metadata(&zip).is_ok_and(|m| m.len() >= DOWNLOAD_BYTES);
        let mut download = command(Path::new("curl.exe"))
            .args(["--continue-at", "-"])
            // Give up on a connection that goes quiet instead of waiting for ever.
            .args(["--connect-timeout", "30", "--speed-limit", "1000", "--speed-time", "60"])
            .args(["--location", "--fail", "--silent", "--show-error", "--output"])
            .arg(&zip)
            .arg(URL)
            .spawn()
            .map_err(|e| format!("Could not start the download: {e}"))?;
        let finished = loop {
            if let Some(status) = download.try_wait().map_err(|e| e.to_string())? {
                break status;
            }
            progress(std::fs::metadata(&zip).map(|m| m.len()).unwrap_or(0));
            std::thread::sleep(Duration::from_millis(400));
        };
        // With the whole file already there, curl has nothing to ask for.
        if !finished.success() && !whole {
            return Err("Downloading OBS failed. Check the internet connection and try again.".into());
        }
        progress(DOWNLOAD_BYTES);

        let ok = file_sha256(&zip).is_ok_and(|hash| hash == SHA256);
        if !ok {
            let _ = std::fs::remove_file(&zip);
            return Err("The OBS download didn't match the expected file, so it was not used. Try again.".into());
        }
        std::fs::create_dir_all(&unpacked).map_err(|e| e.to_string())?;
        let status = command(Path::new("tar.exe"))
            .arg("-xf")
            .arg(&zip)
            .arg("-C")
            .arg(&unpacked)
            .status()
            .map_err(|e| format!("Could not unpack OBS: {e}"))?;
        let _ = std::fs::remove_file(&zip);
        if !status.success() || !unpacked.join("bin").join("64bit").join("obs64.exe").is_file() {
            let _ = std::fs::remove_dir_all(&unpacked);
            return Err("Could not unpack OBS.".into());
        }
        // Swap the new copy in, keeping the settings of an earlier one (e.g. after
        // an update). The old copy is only deleted once the new one is in place.
        let old = parent.join("obs-old");
        let _ = std::fs::remove_dir_all(&old);
        if self.root.exists() {
            std::fs::rename(&self.root, &old).map_err(|_| "Close New Best's OBS first, then try again.".to_string())?;
        }
        if let Err(e) = std::fs::rename(&unpacked, &self.root) {
            let _ = std::fs::rename(&old, &self.root);
            return Err(format!("Could not put OBS in place: {e}"));
        }
        if old.join("config").is_dir() {
            std::fs::rename(old.join("config"), self.root.join("config")).map_err(|e| e.to_string())?;
        }
        let _ = std::fs::remove_dir_all(&old);
        std::fs::write(self.root.join("portable_mode.txt"), "").map_err(|e| e.to_string())
    }

    fn write_setup(&self, setup: &Setup) -> std::io::Result<()> {
        let config = self.config_dir();
        let profile = config.join("basic").join("profiles").join(NAME);
        let scenes = config.join("basic").join("scenes");
        std::fs::create_dir_all(&profile)?;
        std::fs::create_dir_all(&scenes)?;
        std::fs::create_dir_all(self.websocket_file().parent().unwrap())?;

        let app_ini = app_ini();
        write_new(&config.join("global.ini"), &app_ini)?;
        write_new(&config.join("user.ini"), &app_ini)?;
        write_new(&profile.join("basic.ini"), &profile_ini(setup))?;
        write_new(&profile.join("recordEncoder.json"), &encoder_settings(setup).to_string())?;
        write_new(&scenes.join(format!("{NAME}.json")), &scene_collection(setup).to_string())?;
        // The WebSocket must always be on, with a password only New Best knows.
        if self.password().is_none() {
            std::fs::write(self.websocket_file(), websocket_config(&new_password()).to_string())?;
        }
        Ok(())
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn profile_dir(&self) -> PathBuf {
        self.config_dir().join("basic").join("profiles").join(NAME)
    }

    /// Point the replay buffer of this OBS, which must be closed, at `folder`.
    pub fn set_folder(&self, folder: &Path) -> std::io::Result<()> {
        let ini = self.config_dir().join("basic").join("profiles").join(NAME).join("basic.ini");
        let text = std::fs::read_to_string(&ini)?;
        let folder = ini_escape(&folder.to_string_lossy());
        let changed: String = text
            .split_inclusive('\n')
            .map(|line| {
                let ending = &line[line.trim_end_matches(['\r', '\n']).len()..];
                match line.split_once('=') {
                    Some((key @ ("RecFilePath" | "FilePath"), _)) => format!("{key}={folder}{ending}"),
                    _ => line.to_string(),
                }
            })
            .collect();
        std::fs::write(ini, changed)
    }

    /// Record the screen instead of the game (for a game that records black).
    /// This OBS must be closed.
    pub fn screen_only(&self) -> std::io::Result<()> {
        let path = self.config_dir().join("basic").join("scenes").join(format!("{NAME}.json"));
        let mut scenes: Value = serde_json::from_str(&std::fs::read_to_string(&path)?)?;
        let sources = scenes["sources"].as_array_mut().into_iter().flatten();
        for item in sources.filter_map(|s| s["settings"]["items"].as_array_mut()).flatten() {
            if item["name"] == "Game" {
                item["visible"] = false.into();
            }
        }
        std::fs::write(path, scenes.to_string())
    }

    /// Its recording settings, in New Best's terms.
    pub fn recording(&self) -> Option<crate::recording::Recording> {
        crate::recording::read(&self.profile_dir())
    }

    /// Change its recording settings. OBS must be closed (see `close`).
    pub fn set_recording(&self, wanted: &crate::recording::Recording) -> std::io::Result<()> {
        crate::recording::write(&self.profile_dir(), wanted)
    }

    /// Ask it to quit because New Best is quitting, and wait a while for that.
    /// It is never forced: OBS finishes writing a clip being saved first, and
    /// carries on doing so if New Best stops waiting.
    pub fn quit(&self) {
        let ids = crate::games::processes_in("obs64.exe", &self.root);
        if ids.is_empty() {
            return;
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        // While OBS is still starting it has no window to ask yet.
        while !crate::obs::close_obs_window(&self.root) && std::time::Instant::now() < deadline {
            if crate::games::wait_for_exit(&ids, Duration::from_millis(250)) {
                return; // it quit by itself
            }
        }
        crate::games::wait_for_exit(&ids, deadline.saturating_duration_since(std::time::Instant::now()));
    }

    /// Close it (politely first) and wait until it has quit.
    pub fn close(&self) -> Result<(), String> {
        let ids = crate::games::processes_in("obs64.exe", &self.root);
        if ids.is_empty() {
            return Ok(());
        }
        crate::obs::close_obs_window(&self.root);
        // Long enough for it to finish writing a large clip or a recording.
        if crate::games::wait_for_exit(&ids, Duration::from_secs(30)) {
            return Ok(());
        }
        // Still open (e.g. a question on screen): end it. Its settings are saved on disk.
        for id in &ids {
            let _ = command(Path::new("taskkill")).args(["/PID", &id.to_string(), "/F"]).status();
        }
        if crate::games::wait_for_exit(&ids, Duration::from_secs(3)) {
            Ok(())
        } else {
            Err("Could not close New Best's OBS. Use File > Exit in its window and try again.".into())
        }
    }
}

/// The command-line options New Best starts its OBS with. --portable: settings
/// live next to it. --multi: runs beside an installed OBS.
/// Call before starting New Best's OBS (in `root`): it should never ask "are
/// you sure?" when New Best closes it. (OBS keeps these files in memory while
/// it runs and saves them on exit, so they are only edited while it is closed.)
pub fn prepare_launch(root: &Path) {
    let config = root.join("config").join("obs-studio");
    for file in ["global.ini", "user.ini"] {
        let path = config.join(file);
        if let Ok(ini) = std::fs::read_to_string(&path) {
            let _ = std::fs::write(&path, crate::recording::ini_set(&ini, "General", "ConfirmOnExit", "false"));
        }
    }
}

pub const LAUNCH_ARGS: [&str; 6] = ["--portable", "--multi", "--profile", NAME, "--collection", NAME];

/// Write `text` to `path` unless the file exists (so changes made in OBS stay).
fn write_new(path: &Path, text: &str) -> std::io::Result<()> {
    if path.exists() {
        return Ok(());
    }
    std::fs::write(path, text)
}

fn file_sha256(path: &Path) -> std::io::Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1 << 20];
    loop {
        let read = file.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hasher.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// 32 random characters. RandomState's keys come from the OS's random source.
fn new_password() -> String {
    const CHARS: &[u8] = b"abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    (0..32)
        .map(|_| {
            let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
            hasher.write_u8(0);
            CHARS[(hasher.finish() % CHARS.len() as u64) as usize] as char
        })
        .collect()
}

/// Its app settings: no first-run wizard, no update prompts, lives in the tray.
fn app_ini() -> String {
    format!(
        "[General]\r\nFirstRun=true\r\nEnableAutoUpdates=false\r\nConfirmOnExit=false\r\n\
         [Basic]\r\nProfile={NAME}\r\nProfileDir={NAME}\r\nSceneCollection={NAME}\r\nSceneCollectionFile={NAME}\r\n\
         [BasicWindow]\r\nSysTrayEnabled=true\r\nSysTrayWhenStarted=true\r\nSysTrayMinimizeToTray=true\r\n"
    )
}

/// OBS reads `\` in its settings files as the start of an escape.
fn ini_escape(value: &str) -> String {
    value.replace('\\', "\\\\")
}

/// The profile: replay buffer on, clips folder, track names, picture size, and
/// Alt+S saves a replay (New Best's GD Capture asks over the WebSocket).
fn profile_ini(s: &Setup) -> String {
    format!(
        "[General]\r\nName={NAME}\r\n\
         [Output]\r\nMode=Advanced\r\n\
         [AdvOut]\r\nRecType=Standard\r\nRecFilePath={folder}\r\nRecFormat2=hybrid_mp4\r\nRecEncoder={encoder}\r\n\
         RecTracks=7\r\nTrack1Name=Everything\r\nTrack2Name=Game and desktop\r\nTrack3Name=Microphone\r\n\
         RecRB=true\r\nRecRBTime={REPLAY_SECONDS}\r\nRecRBSize=2048\r\n\
         [Video]\r\nBaseCX={w}\r\nBaseCY={h}\r\nOutputCX={w}\r\nOutputCY={h}\r\nFPSType=1\r\nFPSInt={fps}\r\nColorFormat=NV12\r\n\
         [Audio]\r\nSampleRate=48000\r\nChannelSetup=Stereo\r\n\
         [Hotkeys]\r\nReplayBuffer={{\"ReplayBuffer.Save\":[{{\"alt\":true,\"key\":\"OBS_KEY_S\"}}]}}\r\n\
         OBSBasic.SaveReplayBuffer={{\"bindings\":[{{\"alt\":true,\"key\":\"OBS_KEY_S\"}}]}}\r\n",
        folder = ini_escape(&s.clips_folder),
        encoder = s.encoder,
        w = s.width,
        h = s.height,
        fps = s.fps,
    )
}

/// Keyframes every second, so lossless cuts start close to where they should.
fn encoder_settings(s: &Setup) -> Value {
    let bitrate = crate::recording::bitrate_kbps(s.width, s.height, s.fps, crate::recording::Quality::High);
    match s.encoder {
        "obs_x264" => json!({ "rate_control": "CBR", "bitrate": bitrate, "keyint_sec": 1, "preset": "veryfast" }),
        e if e.starts_with("obs_nvenc") => {
            json!({ "rate_control": "CBR", "bitrate": bitrate, "keyint_sec": 1, "preset2": "p5", "multipass": "qres" })
        }
        _ => json!({ "rate_control": "CBR", "bitrate": bitrate, "keyint_sec": 1 }),
    }
}

/// One scene: the whole screen, with a game drawn over it when one is running
/// (Game Capture is see-through otherwise). Desktop audio on tracks 1 and 2,
/// the microphone on 1 and 3.
fn scene_collection(s: &Setup) -> Value {
    let item = |id: u32, name: &str| {
        json!({
            "name": name, "id": id, "visible": true, "locked": false,
            "pos": { "x": 0.0, "y": 0.0 }, "scale": { "x": 1.0, "y": 1.0 }, "rot": 0.0, "align": 5,
            "bounds_type": 2, "bounds_align": 0, "bounds": { "x": s.width as f64, "y": s.height as f64 },
        })
    };
    let source = |id: &str, name: &str, settings: Value, mixers: u32| {
        json!({ "id": id, "versioned_id": id, "name": name, "settings": settings, "mixers": mixers, "volume": 1.0, "enabled": true })
    };
    json!({
        "name": NAME,
        "current_scene": "Clips",
        "current_program_scene": "Clips",
        "scene_order": [{ "name": "Clips" }],
        "sources": [
            source("scene", "Clips", json!({ "items": [item(1, "Screen"), item(2, "Game")], "id_counter": 2 }), 0),
            source("monitor_capture", "Screen", json!({ "monitor_id": s.monitor_id, "capture_cursor": true }), 0),
            source(
                "game_capture",
                "Game",
                json!({ "capture_mode": "any_fullscreen", "hook_rate": 3, "capture_cursor": false, "allow_transparency": false }),
                0,
            ),
        ],
        "DesktopAudioDevice1": source("wasapi_output_capture", "Desktop audio", json!({ "device_id": "default" }), 0b011),
        "AuxAudioDevice1": source("wasapi_input_capture", "Microphone", json!({ "device_id": "default" }), 0b101),
    })
}

fn websocket_config(password: &str) -> Value {
    json!({
        "first_load": false, "server_enabled": true, "server_port": PORT,
        "alerts_enabled": false, "auth_required": true, "server_password": password,
    })
}

/// Windows' device ID of the main screen ("\\?\DISPLAY#…"), as OBS's Display
/// Capture names screens. Empty if unknown (OBS then shows its own choice).
#[cfg(windows)]
pub fn primary_monitor_id() -> String {
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplayDevicesW, DISPLAY_DEVICEW, DISPLAY_DEVICE_PRIMARY_DEVICE};
    const EDD_GET_DEVICE_INTERFACE_NAME: u32 = 1;
    let text = |w: &[u16]| String::from_utf16_lossy(&w[..w.iter().position(|&c| c == 0).unwrap_or(w.len())]);
    // SAFETY: DISPLAY_DEVICEW is plain data; cb tells Windows how big it is.
    unsafe {
        let blank = || {
            let mut d: DISPLAY_DEVICEW = std::mem::zeroed();
            d.cb = std::mem::size_of::<DISPLAY_DEVICEW>() as u32;
            d
        };
        let mut index = 0;
        loop {
            let mut adapter = blank();
            if EnumDisplayDevicesW(std::ptr::null(), index, &mut adapter, 0) == 0 {
                return String::new();
            }
            index += 1;
            if adapter.StateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE == 0 {
                continue;
            }
            let mut monitor = blank();
            if EnumDisplayDevicesW(adapter.DeviceName.as_ptr(), 0, &mut monitor, EDD_GET_DEVICE_INTERFACE_NAME) == 0 {
                return String::new();
            }
            return text(&monitor.DeviceID);
        }
    }
}

#[cfg(not(windows))]
pub fn primary_monitor_id() -> String {
    String::new()
}

/// A screen that is part of the desktop.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Monitor {
    /// As `primary_monitor_id` names it.
    pub id: String,
    pub width: u32,
    pub height: u32,
    pub primary: bool,
}

/// Every screen in use, the main one first.
#[cfg(windows)]
pub fn monitors() -> Vec<Monitor> {
    use windows_sys::Win32::Graphics::Gdi::{
        EnumDisplayDevicesW, EnumDisplaySettingsW, DEVMODEW, DISPLAY_DEVICEW, DISPLAY_DEVICE_ATTACHED_TO_DESKTOP,
        DISPLAY_DEVICE_PRIMARY_DEVICE, ENUM_CURRENT_SETTINGS,
    };
    const EDD_GET_DEVICE_INTERFACE_NAME: u32 = 1;
    let text = |w: &[u16]| String::from_utf16_lossy(&w[..w.iter().position(|&c| c == 0).unwrap_or(w.len())]);
    let mut found = Vec::new();
    // SAFETY: both structs are plain data; cb and dmSize tell Windows how big.
    unsafe {
        let blank = || {
            let mut d: DISPLAY_DEVICEW = std::mem::zeroed();
            d.cb = std::mem::size_of::<DISPLAY_DEVICEW>() as u32;
            d
        };
        for index in 0.. {
            let mut adapter = blank();
            if EnumDisplayDevicesW(std::ptr::null(), index, &mut adapter, 0) == 0 {
                break;
            }
            if adapter.StateFlags & DISPLAY_DEVICE_ATTACHED_TO_DESKTOP == 0 {
                continue;
            }
            let mut monitor = blank();
            let mut mode: DEVMODEW = std::mem::zeroed();
            mode.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
            if EnumDisplayDevicesW(adapter.DeviceName.as_ptr(), 0, &mut monitor, EDD_GET_DEVICE_INTERFACE_NAME) == 0
                || EnumDisplaySettingsW(adapter.DeviceName.as_ptr(), ENUM_CURRENT_SETTINGS, &mut mode) == 0
            {
                continue;
            }
            found.push(Monitor {
                id: text(&monitor.DeviceID),
                width: mode.dmPelsWidth,
                height: mode.dmPelsHeight,
                primary: adapter.StateFlags & DISPLAY_DEVICE_PRIMARY_DEVICE != 0,
            });
        }
    }
    found.sort_by_key(|m| !m.primary);
    found
}

#[cfg(not(windows))]
pub fn monitors() -> Vec<Monitor> {
    Vec::new()
}

/// The graphics card(s), main screen and best recording encoder, from Windows.
pub fn detect_hardware() -> crate::recording::Hardware {
    let gpus = command(Path::new("powershell"))
        .args(["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController).Name"])
        .output()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();
    let (width, height, refresh) = screen_mode().unwrap_or((1920, 1080, 60));
    crate::recording::Hardware::new(&gpus, width, height, refresh, pick_encoder(&gpus))
}

/// The main screen's real size in pixels and refresh rate (Windows' own
/// display mode, not scaled by the display's zoom setting).
#[cfg(windows)]
fn screen_mode() -> Option<(u32, u32, u32)> {
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplaySettingsW, DEVMODEW, ENUM_CURRENT_SETTINGS};
    // SAFETY: DEVMODEW is plain data; dmSize tells Windows how big it is.
    unsafe {
        let mut mode: DEVMODEW = std::mem::zeroed();
        mode.dmSize = std::mem::size_of::<DEVMODEW>() as u16;
        (EnumDisplaySettingsW(std::ptr::null(), ENUM_CURRENT_SETTINGS, &mut mode) != 0 && mode.dmPelsWidth > 0)
            .then_some((mode.dmPelsWidth, mode.dmPelsHeight, mode.dmDisplayFrequency.max(1)))
    }
}

#[cfg(not(windows))]
fn screen_mode() -> Option<(u32, u32, u32)> {
    None
}

/// The encoder for the best graphics card in Windows' list of them.
fn pick_encoder(gpus: &str) -> &'static str {
    let gpus = gpus.to_lowercase();
    if gpus.contains("nvidia") {
        "obs_nvenc_h264_tex"
    } else if gpus.contains("amd") || gpus.contains("radeon") {
        "h264_texture_amf"
    } else if gpus.contains("intel") {
        "obs_qsv11_v2"
    } else {
        "obs_x264"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_encoder() {
        assert_eq!(pick_encoder("AMD Radeon(TM) Graphics\r\nNVIDIA GeForce RTX 5080\r\n"), "obs_nvenc_h264_tex");
        assert_eq!(pick_encoder("AMD Radeon RX 7800 XT"), "h264_texture_amf");
        assert_eq!(pick_encoder(""), "obs_x264");
    }

    #[test]
    fn setup_files_are_written_once() {
        let root = std::env::temp_dir().join(format!("newbest-own-obs-{}", std::process::id()));
        let obs = OwnObs::new(root.join("obs"));
        let setup = Setup {
            clips_folder: "C:\\Clips".into(),
            width: 2560,
            height: 1440,
            fps: 60,
            encoder: "obs_x264",
            monitor_id: String::new(),
        };
        obs.write_setup(&setup).unwrap();
        let password = obs.password().unwrap();
        assert_eq!(password.len(), 32);
        let ini = obs.config_dir().join("basic").join("profiles").join(NAME).join("basic.ini");
        let written = std::fs::read_to_string(&ini).unwrap();
        assert!(written.contains("RecFilePath=C:\\\\Clips\r\n"), "backslashes doubled for OBS");
        assert!(written.contains("\"key\":\"OBS_KEY_S\""), "Alt+S saves a replay");
        std::fs::write(&ini, "changed in OBS").unwrap();
        obs.write_setup(&setup).unwrap();
        assert_eq!(std::fs::read_to_string(&ini).unwrap(), "changed in OBS");
        assert_eq!(obs.password().unwrap(), password);
        let _ = std::fs::remove_dir_all(&root);
    }

    /// Installs New Best's OBS into this machine's real New Best folder and starts it:
    /// `cargo test real_install -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_install_and_start() {
        let root = PathBuf::from(std::env::var_os("APPDATA").unwrap()).join("com.bry400.newbest").join("obs");
        let obs = OwnObs::new(root);
        let hw = detect_hardware();
        println!("{hw:?}");
        let (width, height, encoder) = (hw.width, hw.height, hw.encoder);
        let setup = Setup {
            clips_folder: "C:\\Users\\Player\\Videos".into(),
            width,
            height,
            fps: 60,
            encoder,
            monitor_id: primary_monitor_id(),
        };
        println!("monitor {}", setup.monitor_id);
        obs.install(&setup, |done| eprint!("\r{} MB", done / 1_000_000)).unwrap();
        assert!(obs.installed());
        crate::obs::launch_obs(&obs.exe(), &LAUNCH_ARGS).unwrap();
        let config = crate::obs::ObsConfig { host: "127.0.0.1".into(), port: PORT, password: obs.password(), ensure_replay_buffer: false };
        let mut current = None;
        for _ in 0..60 {
            std::thread::sleep(Duration::from_secs(1));
            if let Ok(c) = crate::obs_setup::read(&config) {
                current = Some(c);
                break;
            }
        }
        println!("\n{current:#?}");
        let current = current.expect("New Best's OBS did not answer");
        assert_eq!((current.width, current.height), (width, height));
        assert!(current.replay_buffer);
    }
}
