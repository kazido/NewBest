//! Giving OBS good settings for clipping: a replay buffer, a sensible picture size and
//! frame rate, and the clips folder as the place replays are saved.
//!
//! This talks to OBS over the same WebSocket connection as the rest of New Best, using a
//! short connection of its own.

use std::net::TcpStream;
use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tungstenite::{Message, WebSocket};

use crate::obs::{open_socket, ObsConfig};

type Socket = WebSocket<TcpStream>;

/// What the person chose in the setup guide.
#[derive(Debug, Clone)]
pub struct Wanted {
    /// How many seconds the replay buffer keeps.
    pub replay_seconds: u32,
    /// Where OBS should save clips (New Best's clips folder).
    pub folder: String,
    /// Leave the picture, quality and format as they are.
    pub keep_settings: bool,
}

/// What OBS is set to right now, for the guide to show.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Current {
    /// "Simple" or "Advanced".
    pub mode: String,
    pub width: u32,
    pub height: u32,
    pub fps: u32,
    pub replay_buffer: bool,
    pub replay_seconds: u32,
    pub format: String,
    pub folder: String,
}

/// What was changed, in plain words, and anything the person should still do.
#[derive(Debug, Clone, Serialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub changes: Vec<String>,
    pub notes: Vec<String>,
}

pub(crate) fn request(socket: &mut Socket, kind: &str, data: Value) -> Result<Value, String> {
    let id = format!("setup-{kind}");
    let message = json!({ "op": 6, "d": { "requestType": kind, "requestId": id, "requestData": data } });
    socket
        .send(Message::text(message.to_string()))
        .map_err(|_| "Lost the connection to OBS".to_string())?;
    let started = Instant::now();
    loop {
        if started.elapsed() > Duration::from_secs(8) {
            return Err("OBS took too long to answer".into());
        }
        match socket.read() {
            Ok(Message::Text(text)) => {
                let value: Value = serde_json::from_str(text.as_str()).unwrap_or(Value::Null);
                if value["op"] == 7 && value["d"]["requestId"] == id {
                    if value["d"]["requestStatus"]["result"].as_bool().unwrap_or(false) {
                        return Ok(value["d"]["responseData"].clone());
                    }
                    let why = value["d"]["requestStatus"]["comment"].as_str().unwrap_or("OBS refused");
                    return Err(format!("{kind}: {why}"));
                }
            }
            Ok(_) => {}
            Err(tungstenite::Error::Io(e)) if matches!(e.kind(), std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut) => {}
            Err(_) => return Err("Lost the connection to OBS".into()),
        }
    }
}

fn get_param(socket: &mut Socket, category: &str, name: &str) -> Option<String> {
    request(socket, "GetProfileParameter", json!({ "parameterCategory": category, "parameterName": name }))
        .ok()
        .and_then(|d| d["parameterValue"].as_str().map(str::to_string))
}

fn set_param(socket: &mut Socket, category: &str, name: &str, value: &str) -> Result<(), String> {
    request(
        socket,
        "SetProfileParameter",
        json!({ "parameterCategory": category, "parameterName": name, "parameterValue": value }),
    )
    .map(|_| ())
}

fn mode_of(socket: &mut Socket) -> (String, &'static str) {
    let mode = get_param(socket, "Output", "Mode").unwrap_or_else(|| "Simple".into());
    let category = if mode.eq_ignore_ascii_case("Advanced") { "AdvOut" } else { "SimpleOutput" };
    (mode, category)
}

fn video(socket: &mut Socket) -> Result<(u32, u32, u32, u32, u32), String> {
    let v = request(socket, "GetVideoSettings", json!({}))?;
    let n = |key: &str| v[key].as_u64().unwrap_or(0) as u32;
    let fps = if n("fpsDenominator") == 0 { 0 } else { (f64::from(n("fpsNumerator")) / f64::from(n("fpsDenominator"))).round() as u32 };
    Ok((n("baseWidth"), n("baseHeight"), n("outputWidth"), n("outputHeight"), fps))
}

fn folder_param(category: &str) -> &'static str {
    if category == "AdvOut" { "RecFilePath" } else { "FilePath" }
}

/// Read OBS's current settings.
pub fn read(config: &ObsConfig) -> Result<Current, String> {
    let mut socket = open_socket(config, 0)?;
    socket.get_ref().set_read_timeout(Some(Duration::from_secs(2))).ok();
    let (mode, category) = mode_of(&mut socket);
    let (_, _, width, height, fps) = video(&mut socket)?;
    let current = Current {
        mode,
        width,
        height,
        fps,
        replay_buffer: get_param(&mut socket, category, "RecRB").is_some_and(|v| v == "true"),
        replay_seconds: get_param(&mut socket, category, "RecRBTime").and_then(|v| v.parse().ok()).unwrap_or(0),
        format: get_param(&mut socket, category, "RecFormat2").unwrap_or_default(),
        folder: get_param(&mut socket, category, folder_param(category)).unwrap_or_default(),
    };
    let _ = socket.close(None);
    Ok(current)
}

/// The picture size to record at: 1080p, but never bigger than the screen being captured.
pub fn output_size(base_width: u32, base_height: u32) -> (u32, u32) {
    if base_height == 0 || base_height <= 1080 {
        return (base_width, base_height);
    }
    let width = (f64::from(base_width) * 1080.0 / f64::from(base_height)).round() as u32;
    (width & !1, 1080)
}

/// How much memory the replay buffer may use, in MB, for a replay of this length.
pub fn buffer_megabytes(seconds: u32) -> u32 {
    (seconds * 10).max(512)
}

/// Apply the recommended settings. The replay buffer is stopped while OBS changes and
/// started again afterwards.
pub fn apply(config: &ObsConfig, wanted: &Wanted) -> Result<Report, String> {
    let mut socket = open_socket(config, 0)?;
    socket.get_ref().set_read_timeout(Some(Duration::from_secs(2))).ok();
    let mut report = Report::default();

    // Nothing of a live stream is touched.
    if request(&mut socket, "GetStreamStatus", json!({})).is_ok_and(|d| d["outputActive"] == true) {
        let _ = socket.close(None);
        return Err("OBS is streaming right now. Stop the stream first, then try again.".into());
    }
    // OBS will not change the picture settings while it is recording or buffering.
    if request(&mut socket, "GetRecordStatus", json!({})).is_ok_and(|d| d["outputActive"] == true) {
        let _ = socket.close(None);
        return Err("OBS is recording right now. Stop the recording first, then try again.".into());
    }
    let was_buffering = request(&mut socket, "GetReplayBufferStatus", json!({})).is_ok_and(|d| d["outputActive"] == true);
    if was_buffering {
        request(&mut socket, "StopReplayBuffer", json!({}))?;
        let started = Instant::now();
        while started.elapsed() < Duration::from_secs(6) {
            if request(&mut socket, "GetReplayBufferStatus", json!({})).is_ok_and(|d| d["outputActive"] == false) {
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    }

    if let Err(e) = change(&mut socket, wanted, &mut report) {
        if was_buffering {
            let _ = request(&mut socket, "StartReplayBuffer", json!({}));
        }
        let _ = socket.close(None);
        return Err(e);
    }

    // Start the buffer again (or for the first time).
    if request(&mut socket, "StartReplayBuffer", json!({})).is_err() {
        report.notes.push(
            "OBS needs to be closed and opened again before the replay buffer can start. Use \"Open OBS\" in New Best's Settings after closing it.".into(),
        );
    }
    let _ = socket.close(None);
    Ok(report)
}

/// The changes themselves, made while the replay buffer is stopped.
fn change(socket: &mut Socket, wanted: &Wanted, report: &mut Report) -> Result<(), String> {
    // Picture size and frame rate.
    let (base_w, base_h, out_w, out_h, fps) = video(socket)?;
    let (want_w, want_h) = if wanted.keep_settings { (out_w, out_h) } else { output_size(base_w, base_h) };
    let want_fps = if fps >= 60 || wanted.keep_settings { fps } else { 60 };
    if (out_w, out_h) != (want_w, want_h) || fps != want_fps {
        request(
            socket,
            "SetVideoSettings",
            json!({ "outputWidth": want_w, "outputHeight": want_h, "fpsNumerator": want_fps, "fpsDenominator": 1 }),
        )?;
        if (out_w, out_h) != (want_w, want_h) {
            report.changes.push(format!("Picture size: {out_w}×{out_h} → {want_w}×{want_h}"));
        }
        if fps != want_fps {
            report.changes.push(format!("Frame rate: {fps} → {want_fps} fps"));
        }
    }

    // Replay buffer and where clips go.
    let (mode, category) = mode_of(socket);
    let mut wants: Vec<(&str, String, &str)> = vec![
        ("RecRB", "true".into(), "Replay buffer: turned on"),
        ("RecRBTime", wanted.replay_seconds.to_string(), "Replay length"),
        ("RecRBSize", buffer_megabytes(wanted.replay_seconds).to_string(), "Replay memory limit"),
        (folder_param(category), wanted.folder.clone(), "Clips are saved to your clips folder"),
    ];
    if !wanted.keep_settings {
        wants.push(("RecFormat2", "mkv".into(), "Clip format: MKV (safe if OBS ever crashes)"));
    }
    if category == "SimpleOutput" && !wanted.keep_settings {
        wants.push(("RecQuality", "HQ".into(), "Quality: high, medium file size"));
    }
    for (name, value, what) in wants {
        let current = get_param(socket, category, name);
        // Their own replay length and memory limit stay.
        if wanted.keep_settings && name.starts_with("RecRB") && name != "RecRB" && current.as_deref().is_some_and(|v| !v.is_empty()) {
            continue;
        }
        if current.as_deref() != Some(value.as_str()) {
            set_param(socket, category, name, &value)?;
            report.changes.push(if name == "RecRBTime" { format!("{what}: {} seconds", wanted.replay_seconds) } else { what.to_string() });
        }
    }
    add_sources(socket, report)?;
    add_save_key(socket, report)?;
    if mode.eq_ignore_ascii_case("Advanced") {
        report.notes.push("OBS is in Advanced output mode. Its encoder and audio tracks were left as you have them.".into());
    }

    Ok(())
}

/// Give a scene with nothing to show a game capture, and desktop sound if no
/// device records it. What is there is left alone.
fn add_sources(socket: &mut Socket, report: &mut Report) -> Result<(), String> {
    let inputs = request(socket, "GetInputList", json!({}))?;
    let kinds: Vec<&str> =
        inputs["inputs"].as_array().into_iter().flatten().filter_map(|i| i["unversionedInputKind"].as_str()).collect();
    let scene = request(socket, "GetCurrentProgramScene", json!({}))?["sceneName"].as_str().unwrap_or_default().to_string();
    let mut add = |socket: &mut Socket, name: &str, kind: &str, settings: Value, what: &str| {
        request(socket, "CreateInput", json!({ "sceneName": scene, "inputName": name, "inputKind": kind, "inputSettings": settings }))?;
        report.changes.push(what.to_string());
        Ok::<_, String>(())
    };
    if !kinds.iter().any(|k| ["game_capture", "monitor_capture", "window_capture"].contains(k)) {
        add(socket, "New Best game capture", "game_capture", json!({ "capture_mode": "any_fullscreen" }), "Game capture: added")?;
    }
    let special = request(socket, "GetSpecialInputs", json!({}))?;
    let has_sound = special["desktop1"].as_str().is_some() || special["desktop2"].as_str().is_some();
    if !has_sound && !kinds.contains(&"wasapi_output_capture") {
        add(socket, "New Best desktop audio", "wasapi_output_capture", json!({ "device_id": "default" }), "Desktop audio: added")?;
    }
    Ok(())
}

/// Alt+S saves a replay, unless a key already does. OBS reads it when it next starts.
fn add_save_key(socket: &mut Socket, report: &mut Report) -> Result<(), String> {
    let set = get_param(socket, "Hotkeys", "ReplayBuffer").is_some_and(|k| k.contains("OBS_KEY"));
    if !set {
        let key = json!({ "ReplayBuffer.Save": [{ "alt": true, "key": "OBS_KEY_S" }] }).to_string();
        set_param(socket, "Hotkeys", "ReplayBuffer", &key)?;
        report.changes.push("Save key: Alt+S".into());
        report.notes.push("Close and reopen OBS once so Alt+S starts working.".into());
    }
    Ok(())
}

/// Tell an OBS that is running where to save replays from now on.
pub fn set_folder(config: &ObsConfig, folder: &str) -> Result<(), String> {
    let mut socket = open_socket(config, 0)?;
    socket.get_ref().set_read_timeout(Some(Duration::from_secs(2))).ok();
    let (_, category) = mode_of(&mut socket);
    let was_buffering = request(&mut socket, "GetReplayBufferStatus", json!({})).is_ok_and(|d| d["outputActive"] == true);
    if was_buffering {
        request(&mut socket, "StopReplayBuffer", json!({}))?;
        std::thread::sleep(Duration::from_secs(1));
    }
    let result = set_param(&mut socket, category, folder_param(category), folder);
    if was_buffering {
        let _ = request(&mut socket, "StartReplayBuffer", json!({}));
    }
    let _ = socket.close(None);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picture_size_never_goes_above_1080p() {
        assert_eq!(output_size(2560, 1440), (1920, 1080));
        assert_eq!(output_size(3840, 2160), (1920, 1080));
        assert_eq!(output_size(3440, 1440), (2580, 1080));
        assert_eq!(output_size(1920, 1080), (1920, 1080));
        assert_eq!(output_size(1366, 768), (1366, 768));
    }

    #[test]
    fn buffer_memory_grows_with_replay_length() {
        assert_eq!(buffer_megabytes(30), 512);
        assert_eq!(buffer_megabytes(90), 900);
        assert_eq!(buffer_megabytes(120), 1200);
    }
}
