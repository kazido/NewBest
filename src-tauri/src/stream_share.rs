//! Watches for a streaming OBS and makes room for it (see `clipdeck_core::stream_share`).

use std::time::Duration;

use clipdeck_core::obs::{self, ObsConfig};
use clipdeck_core::own_obs;
use clipdeck_core::stream_share::{plan, set_shown};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::commands::CommandResult;
use crate::state::AppState;
use crate::toast;

pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut popups_hidden = false;
        // The process of ClipDeck's OBS the sources were last switched off in.
        let mut applied_to = None;
        loop {
            let state = app.state::<AppState>();
            let open = obs::open_obs(state.own_obs.root());
            let own_mode = state.own_obs.installed() && state.library.obs_settings().is_ok_and(|s| s.own);
            // Beside ClipDeck's OBS, another one is for streaming: keep popups off it.
            if popups_hidden != (own_mode && open.other) {
                popups_hidden = !popups_hidden;
                toast::hide_from_capture(&app, popups_hidden);
            }
            // With its OBS closed there is nothing to switch; it is done once it opens.
            if let Some(pid) = open.own {
                let wanted = own_mode && open.other && state.library.stream_share().unwrap_or(false);
                if let Err(problem) = update(&app, wanted, pid, &mut applied_to) {
                    // ClipDeck's OBS may still be starting; tried again next round.
                    eprintln!("streaming: {problem}");
                }
            }
            std::thread::sleep(Duration::from_secs(2));
        }
    });
}

/// Switch the Game Capture of ClipDeck's OBS off or back on, only when that changes
/// (or that OBS has restarted), so a source switched by hand mid-stream stays put.
/// What to switch is saved first, so a half-done or interrupted change is finished later.
fn update(app: &AppHandle, wanted: bool, pid: u32, applied_to: &mut Option<u32>) -> Result<(), String> {
    let state = app.state::<AppState>();
    let library = &state.library;
    let text = |e: clipdeck_core::Error| e.to_string();
    let saved = library.stream_hidden().map_err(text)?;
    let config = ObsConfig {
        host: "127.0.0.1".into(),
        port: own_obs::PORT,
        password: state.own_obs.password(),
        ensure_replay_buffer: false,
    };
    if !wanted {
        if let Some(hidden) = saved {
            set_shown(&config, &hidden, true)?;
            library.set_stream_hidden(None).map_err(text)?;
        }
        *applied_to = None;
        return Ok(());
    }
    if saved.is_some() && *applied_to == Some(pid) {
        return Ok(());
    }
    let first_time = saved.is_none();
    let hidden = match saved {
        Some(hidden) => hidden,
        None => {
            let hidden = plan(&config)?;
            library.set_stream_hidden(Some(&hidden)).map_err(text)?;
            hidden
        }
    };
    set_shown(&config, &hidden, false)?;
    *applied_to = Some(pid);
    if first_time && !hidden.items.is_empty() {
        toast::show(app, toast::Kind::Good, toast::SoundEvent::Ready, "Streaming OBS open", "Clips record your screen until you close it");
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamingInfo {
    own_obs: bool,
    share: bool,
    other_obs_open: bool,
    game_hidden: bool,
}

#[tauri::command]
pub fn streaming_info(state: State<'_, AppState>) -> CommandResult<StreamingInfo> {
    let library = &state.library;
    Ok(StreamingInfo {
        own_obs: state.own_obs.installed() && library.obs_settings().map_err(|e| e.to_string())?.own,
        share: library.stream_share().map_err(|e| e.to_string())?,
        other_obs_open: obs::open_obs(state.own_obs.root()).other,
        game_hidden: library.stream_hidden().map_err(|e| e.to_string())?.is_some_and(|h| !h.items.is_empty()),
    })
}

#[tauri::command]
pub fn set_stream_share(state: State<'_, AppState>, on: bool) -> CommandResult<()> {
    state.library.set_stream_share(on).map_err(|e| e.to_string())
}
