use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use clipdeck_core::library::{Clip, ClipQuery, Folder};
use clipdeck_core::media::{probe, ClipInfo};
use clipdeck_core::scan::{scan, ScanProgress, ScanSummary};
use clipdeck_core::Error;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use super::{blocking, CommandResult};
use crate::state::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    source_dir: Option<String>,
    scanning: bool,
    jump_percents: Vec<u8>,
    sort_by_game: bool,
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> CommandResult<Settings> {
    let source_dir = state.library.source_dir().map_err(|e| e.to_string())?;
    Ok(Settings {
        source_dir: source_dir.map(|p| p.to_string_lossy().into_owned()),
        scanning: state.scanning.load(Ordering::SeqCst),
        jump_percents: state.library.jump_percents().map_err(|e| e.to_string())?,
        sort_by_game: state.library.sort_by_game().map_err(|e| e.to_string())?,
    })
}

/// Turn moving new clips into per-game folders on or off.
#[tauri::command]
pub fn set_sort_by_game(state: State<'_, AppState>, enabled: bool) -> CommandResult<()> {
    state
        .library
        .set_sort_by_game(enabled)
        .map_err(|e| e.to_string())
}

/// Save the player's jump buttons. Returns the cleaned-up list that was stored.
#[tauri::command]
pub fn set_jump_percents(state: State<'_, AppState>, percents: Vec<u8>) -> CommandResult<Vec<u8>> {
    state
        .library
        .set_jump_percents(&percents)
        .map_err(|e| e.to_string())
}

/// Choose the folder OBS saves clips to, then scan it.
#[tauri::command]
pub fn set_source_dir(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> CommandResult<()> {
    let dir = PathBuf::from(path);
    if !dir.is_dir() {
        return Err(Error::NotADirectory(dir).to_string());
    }
    state.library.set_source_dir(&dir).map_err(|e| e.to_string())?;
    app.asset_protocol_scope()
        .allow_directory(&dir, true)
        .map_err(|e| e.to_string())?;
    spawn_scan(app.clone());
    crate::live::start(&app);
    Ok(())
}

#[tauri::command]
pub fn start_scan(app: AppHandle) {
    spawn_scan(app);
}

#[tauri::command]
pub async fn list_clips(state: State<'_, AppState>, query: ClipQuery) -> CommandResult<Vec<Clip>> {
    let library = state.library.clone();
    blocking(move || library.list(&query)).await
}

/// Subfolders of `parent` that contain clips.
#[tauri::command]
pub async fn list_folders(state: State<'_, AppState>, parent: String) -> CommandResult<Vec<Folder>> {
    let library = state.library.clone();
    blocking(move || library.folders(&parent)).await
}

/// Full, freshly probed details for one clip, including every audio track.
#[tauri::command]
pub async fn clip_details(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> CommandResult<ClipInfo> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        let clip = library
            .get(id)?
            .ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
        probe(&tools, Path::new(&clip.path))
    })
    .await
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanFinished {
    summary: Option<ScanSummary>,
    error: Option<String>,
}

/// Scan the source folder on a background thread. Does nothing if a scan is
/// already running. Emits `scan-progress` while working and `scan-finished`
/// at the end.
pub fn spawn_scan(app: AppHandle) {
    let already_running = app
        .state::<AppState>()
        .scanning
        .swap(true, Ordering::SeqCst);
    if already_running {
        return;
    }

    std::thread::spawn(move || {
        let state = app.state::<AppState>();
        let result = run_scan(&app, &state);
        state.scanning.store(false, Ordering::SeqCst);

        let payload = match result {
            Ok(summary) => ScanFinished {
                summary: Some(summary),
                error: None,
            },
            Err(e) => ScanFinished {
                summary: None,
                error: Some(e.to_string()),
            },
        };
        let _ = app.emit("scan-finished", payload);
    });
}

fn run_scan(app: &AppHandle, state: &AppState) -> clipdeck_core::Result<ScanSummary> {
    let Some(dir) = state.library.source_dir()? else {
        return Ok(ScanSummary::default());
    };
    let tools = state.tools(app)?;
    let on_progress = |progress: ScanProgress| {
        let _ = app.emit("scan-progress", progress);
    };
    scan(&state.library, &tools, &dir, &on_progress)
}
