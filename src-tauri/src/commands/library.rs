use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use newbest_core::gd;
use newbest_core::gd_tracker::{self, GdTrackerCount};
use newbest_core::gd_profile::{self, Profile};
use newbest_core::library::{Clip, ClipQuery, Folder};
use newbest_core::media::{probe, ClipInfo};
use newbest_core::scan::{scan, ScanProgress, ScanSummary};
use newbest_core::Error;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use super::{blocking, CommandResult};
use crate::state::AppState;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    source_dir: Option<String>,
    scanning: bool,
    sort_by_game: bool,
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> CommandResult<Settings> {
    let source_dir = state.library.source_dir().map_err(|e| e.to_string())?;
    Ok(Settings {
        source_dir: source_dir.map(|p| p.to_string_lossy().into_owned()),
        scanning: state.scanning.load(Ordering::SeqCst),
        sort_by_game: state.library.sort_by_game().map_err(|e| e.to_string())?,
    })
}

#[tauri::command]
pub fn set_sort_by_game(state: State<'_, AppState>, enabled: bool) -> CommandResult<()> {
    state
        .library
        .set_sort_by_game(enabled)
        .map_err(|e| e.to_string())
}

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
    let before = state.library.source_dir().map_err(|e| e.to_string())?;
    state.library.set_source_dir(&dir).map_err(|e| e.to_string())?;
    state.library.drop_overlapping_includes(&dir).map_err(|e| e.to_string())?;
    // Only on a change: a folder set inside OBS since stays.
    if before.is_some_and(|b| b != dir) {
        crate::obs::point_own_obs(&app, dir.clone());
    }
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

#[tauri::command]
pub async fn list_folders(
    state: State<'_, AppState>,
    parent: String,
    outside_levels: bool,
) -> CommandResult<Vec<Folder>> {
    let library = state.library.clone();
    blocking(move || library.folders(&parent, outside_levels)).await
}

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

#[tauri::command]
pub async fn clip_audio_levels(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
) -> CommandResult<newbest_core::media::levels::AudioLevels> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        let clip = library
            .get(id)?
            .ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
        newbest_core::media::levels::analyze(&tools, Path::new(&clip.path), clip.audio_tracks as usize)
    })
    .await
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ScanFinished {
    summary: Option<ScanSummary>,
    error: Option<String>,
}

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

fn run_scan(app: &AppHandle, state: &AppState) -> newbest_core::Result<ScanSummary> {
    let Some(dir) = state.library.source_dir()? else {
        return Ok(ScanSummary::default());
    };
    // Unplugged or moved: the Tracker offers to find it.
    if !dir.is_dir() {
        return Ok(ScanSummary::default());
    }
    let tools = state.tools(app)?;
    let on_progress = |progress: ScanProgress| {
        let _ = app.emit("scan-progress", progress);
    };
    scan(&state.library, &tools, &dir, &on_progress)
}

#[tauri::command]
pub fn rename_clip(state: State<'_, AppState>, id: i64, title: String) -> CommandResult<Clip> {
    let title = title.trim();
    let e = |e: Error| e.to_string();
    // An empty name is only for a run, which then goes back to its run title.
    let run = state.library.get(id).map_err(e)?.and_then(|c| c.run).and_then(|r| r.end_percent);
    if title.is_empty() && run.is_none() {
        return Err("The name can't be empty.".into());
    }
    state.library.set_title(id, title).map_err(e)?;
    state.library.get(id).map_err(e)?.ok_or_else(|| "Clip not found.".to_string())
}

#[tauri::command]
pub fn set_clip_game(state: State<'_, AppState>, id: i64, game: Option<String>) -> CommandResult<Clip> {
    let game = game.map(|g| g.trim().to_string()).filter(|g| !g.is_empty());
    let e = |e: Error| e.to_string();
    state.library.set_game(id, game.as_deref()).map_err(e)?;
    state.library.get(id).map_err(e)?.ok_or_else(|| "Clip not found.".to_string())
}

#[tauri::command]
pub fn list_games(state: State<'_, AppState>) -> CommandResult<Vec<String>> {
    state.library.games().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn rename_game(state: State<'_, AppState>, old: String, new: String) -> CommandResult<usize> {
    let new = new.trim();
    if new.is_empty() {
        return Err("The name can't be empty.".into());
    }
    state.library.rename_game(&old, new).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_favorite(state: State<'_, AppState>, id: i64, favorite: bool) -> CommandResult<Clip> {
    let e = |e: Error| e.to_string();
    state.library.set_favorite(id, favorite).map_err(e)?;
    state.library.get(id).map_err(e)?.ok_or_else(|| "Clip not found.".to_string())
}

fn when_free(path: &Path, attempt: impl Fn() -> Result<(), String>) -> newbest_core::Result<()> {
    let mut last = String::new();
    for round in 0..14 {
        match attempt() {
            Ok(()) => return Ok(()),
            Err(e) => {
                last = e;
                if !last.contains("in use") {
                    break;
                }
            }
        }
        if round == 0 {
            newbest_core::media::tools::stop_helpers_using(path);
        }
        std::thread::sleep(std::time::Duration::from_millis(700));
    }
    let message = if last.contains("in use") {
        "Windows says another program still has this clip open (OBS, a media player or Explorer's preview pane, for example). Close it and try again.".to_string()
    } else {
        format!("{last}. Very large clips can be too big for the Recycle Bin. You can raise its size in its Properties, or delete the clip permanently.")
    };
    Err(Error::Io(std::io::Error::other(message)))
}

// A clip whose file is only out of reach (an unplugged drive) is not forgotten.
fn out_of_reach(title: &str) -> newbest_core::Error {
    let why = format!("{title}: its drive or folder isn't connected, so it was left in the library.");
    newbest_core::Error::Io(std::io::Error::other(why))
}

pub fn move_to_bin(path: &Path) -> newbest_core::Result<()> {
    // Asked first: Windows would delete for good what its bin can't keep.
    #[cfg(windows)]
    if path.exists() {
        newbest_core::recycle::check(path)
            .map_err(|why| newbest_core::Error::Io(std::io::Error::other(format!("{}: {why}.", path.display()))))?;
    }
    when_free(path, || trash::delete(path).map_err(|e| e.to_string()))
}

fn delete_for_good(path: &Path) -> newbest_core::Result<()> {
    when_free(path, || std::fs::remove_file(path).map_err(|e| e.to_string()))
}

#[tauri::command]
pub async fn delete_clips(
    state: State<'_, AppState>,
    ids: Vec<i64>,
    permanent: Option<bool>,
) -> CommandResult<Vec<i64>> {
    let library = state.library.clone();
    blocking(move || {
        // Every clip is tried, so the ones still in the library afterwards are
        // exactly the ones that failed: "delete permanently" can only reach those.
        let mut done = Vec::new();
        let mut failed = Vec::new();
        let _files = library.hold_files();
        for id in ids {
            let Some(clip) = library.get(id)? else { continue };
            let path = Path::new(&clip.path);
            if path.exists() {
                let removed = if permanent == Some(true) { delete_for_good(path) } else { move_to_bin(path) };
                if let Err(e) = removed {
                    failed.push(e);
                    continue;
                }
            } else if !newbest_core::scan::is_gone(path) {
                failed.push(out_of_reach(&clip.title));
                continue;
            }
            if let Some(thumb) = &clip.thumb_path {
                let _ = std::fs::remove_file(thumb);
            }
            library.delete(id)?;
            done.push(id);
        }
        match failed.len() {
            0 => Ok(done),
            1 => Err(failed.remove(0)),
            n => {
                let first = failed.remove(0);
                Err(newbest_core::Error::Io(std::io::Error::other(format!("{n} clips could not be deleted. First problem: {first}"))))
            }
        }
    })
    .await
}

#[derive(Default, serde::Serialize)]
pub struct CleanedUp {
    removed: usize,
    failed: Vec<String>,
}

fn clean_up(library: &newbest_core::library::Library, id: i64) -> newbest_core::Result<bool> {
    let Some(clip) = library.get(id)? else { return Ok(false) };
    let path = Path::new(&clip.path);
    let kept = |why: String| newbest_core::Error::Io(std::io::Error::other(format!("{}: {why}.", clip.file_name)));
    // Its drive may only be unplugged, so it is not forgotten.
    if !path.exists() {
        return Err(kept("its file can't be found, so it was left in the library".into()));
    }
    #[cfg(windows)]
    newbest_core::recycle::check_room(path).map_err(kept)?;
    move_to_bin(path)?;
    library.delete(id)?;
    if let Some(thumb) = &clip.thumb_path {
        let _ = std::fs::remove_file(thumb);
    }
    Ok(true)
}

#[tauri::command]
pub async fn clean_up_clips(state: State<'_, AppState>, ids: Vec<i64>) -> CommandResult<CleanedUp> {
    let library = state.library.clone();
    blocking(move || {
        let mut done = CleanedUp::default();
        let _files = library.hold_files();
        // One that fails never hides what happened to the others.
        for id in ids {
            match clean_up(&library, id) {
                Ok(true) => done.removed += 1,
                Ok(false) => {}
                Err(e) => done.failed.push(e.to_string()),
            }
        }
        Ok(done)
    })
    .await
}

#[tauri::command]
pub async fn clip_banner(app: AppHandle, state: State<'_, AppState>, id: i64) -> CommandResult<String> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        let clip = library
            .get(id)?
            .ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
        let path = newbest_core::media::thumbnail::banner(
            &tools,
            Path::new(&clip.path),
            clip.duration_ms,
            clip.thumb_path.as_deref().and_then(|t| newbest_core::media::thumbnail::chosen_at_ms(Path::new(t))),
            library.thumbs_dir(),
            clip.id,
            clip.size_bytes,
        )?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn clip_poster(app: AppHandle, state: State<'_, AppState>, id: i64) -> CommandResult<String> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        let clip = library
            .get(id)?
            .ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
        let path = newbest_core::media::thumbnail::poster(
            &tools,
            Path::new(&clip.path),
            clip.duration_ms,
            clip.thumb_path.as_deref().and_then(|t| newbest_core::media::thumbnail::chosen_at_ms(Path::new(t))),
            library.thumbs_dir(),
            clip.id,
            clip.size_bytes,
        )?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn set_clip_thumbnail(app: AppHandle, state: State<'_, AppState>, id: i64, at_secs: Option<f64>) -> CommandResult<Clip> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        newbest_core::scan::set_thumbnail(&library, &tools, id, at_secs)?;
        library.get(id)?.ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))
    })
    .await
}

#[tauri::command]
pub async fn gd_level_picture(state: State<'_, AppState>, level_id: i64) -> CommandResult<Option<String>> {
    let dir = state.library.thumbs_dir().join("levels");
    blocking(move || {
        let path = newbest_core::gd_pictures::level_picture(&dir, level_id)?;
        Ok(path.map(|p| p.to_string_lossy().into_owned()))
    })
    .await
}

#[tauri::command]
pub async fn clip_colour(app: AppHandle, state: State<'_, AppState>, id: i64) -> CommandResult<Option<[u8; 3]>> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        let clip = library
            .get(id)?
            .ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
        newbest_core::media::thumbnail::clip_colour(
            &tools,
            Path::new(&clip.path),
            clip.duration_ms,
            library.thumbs_dir(),
            clip.id,
            clip.size_bytes,
        )
    })
    .await
}

#[tauri::command]
pub async fn clip_keyframes(app: AppHandle, state: State<'_, AppState>, id: i64) -> CommandResult<Vec<f64>> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        let clip = library
            .get(id)?
            .ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
        newbest_core::media::trim::keyframes(&tools, Path::new(&clip.path))
    })
    .await
}

#[tauri::command]
pub async fn export_trim(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    start: f64,
    end: f64,
    precise: bool,
    keep_original: bool,
) -> CommandResult<Clip> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        // Replacing: the original goes to the Recycle Bin, so it can still be restored.
        let to_bin = |path: &Path| -> newbest_core::Result<()> {
            move_to_bin(path)
        };
        let replace: Option<&dyn Fn(&Path) -> newbest_core::Result<()>> =
            if keep_original { None } else { Some(&to_bin) };
        let new_id = newbest_core::scan::export_trim(&library, &tools, id, start, end, precise, replace)?;
        library
            .get(new_id)?
            .ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {new_id}"))))
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Filmstrip {
    page_paths: Vec<String>,
    #[serde(flatten)]
    layout: newbest_core::media::strip::Layout,
}

#[tauri::command]
pub async fn clip_filmstrip(app: AppHandle, state: State<'_, AppState>, id: i64) -> CommandResult<Filmstrip> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        let clip = library
            .get(id)?
            .ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
        let folder = library
            .thumbs_dir()
            .parent()
            .map(|p| p.join("previews"))
            .unwrap_or_else(|| PathBuf::from("previews"));
        let base = folder.join(format!("{}-{}.jpg", clip.id, clip.size_bytes));
        let layout = newbest_core::media::strip::ensure(
            &tools,
            Path::new(&clip.path),
            &base,
            clip.duration_ms as f64 / 1000.0,
        )?;
        let page_paths = (0..layout.pages)
            .map(|page| newbest_core::media::strip::page_path(&base, page).to_string_lossy().into_owned())
            .collect();
        Ok(Filmstrip { page_paths, layout })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Shared {
    path: String,
    size_bytes: u64,
}

#[tauri::command]
pub async fn share_clip(
    app: AppHandle,
    state: State<'_, AppState>,
    id: i64,
    start: f64,
    end: f64,
    limit_mb: f64,
    audio: String,
) -> CommandResult<Shared> {
    use newbest_core::media::share::{self, Audio, Source};
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        let clip = library
            .get(id)?
            .ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
        let folder = library
            .thumbs_dir()
            .parent()
            .map(|p| p.join("share"))
            .unwrap_or_else(|| PathBuf::from("share"));
        std::fs::create_dir_all(&folder)?;
        share::clean_old(&folder);
        let output = share::output_path(&folder, &clip.title);

        let audio = match audio.as_str() {
            "none" => Audio::None,
            "mix" => Audio::Mix,
            n => Audio::Track(n.parse().unwrap_or(0)),
        };
        let duration = clip.duration_ms as f64 / 1000.0;
        let source = Source {
            input: Path::new(&clip.path),
            start: start.clamp(0.0, duration),
            end: end.clamp(0.0, duration),
            width: clip.width as u32,
            height: clip.height as u32,
            fps: if clip.fps_den > 0 { clip.fps_num as f64 / clip.fps_den as f64 } else { 30.0 },
            audio_tracks: clip.audio_tracks as usize,
        };
        let limit = (limit_mb.max(1.0) * 1_000_000.0) as u64;
        let size_bytes = share::encode(&tools, &source, &output, limit, audio)?;
        share::copy_file_to_clipboard(&output)?;
        Ok(Shared { path: output.to_string_lossy().into_owned(), size_bytes })
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CleanupInfo {
    remaining: usize,
    bytes: i64,
}

#[tauri::command]
pub fn cleanup_info(state: State<'_, AppState>, older_than_days: Option<u32>) -> CommandResult<CleanupInfo> {
    let (remaining, bytes) = state
        .library
        .cleanup_pool(older_than_days)
        .map_err(|e| e.to_string())?;
    Ok(CleanupInfo { remaining, bytes })
}

#[tauri::command]
pub fn cleanup_batch(
    state: State<'_, AppState>,
    count: usize,
    older_than_days: Option<u32>,
) -> CommandResult<Vec<Clip>> {
    state
        .library
        .cleanup_batch_older(count.clamp(1, 100), older_than_days)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_reviewed(state: State<'_, AppState>, id: i64, reviewed: bool) -> CommandResult<Clip> {
    let e = |e: Error| e.to_string();
    state.library.set_reviewed(id, reviewed).map_err(e)?;
    state.library.get(id).map_err(e)?.ok_or_else(|| "Clip not found.".to_string())
}

#[tauri::command]
pub fn reset_reviewed(state: State<'_, AppState>) -> CommandResult<()> {
    state.library.reset_reviewed().map_err(|e| e.to_string())
}

pub fn apply_pending_deletes(library: &newbest_core::library::Library) -> newbest_core::Result<Deleted> {
    let mut done = Deleted { count: 0, bytes: 0, failed: Vec::new() };
    let _files = library.hold_files();
    for clip in library.pending_deletes()? {
        let path = Path::new(&clip.path);
        if path.exists() {
            if let Err(e) = move_to_bin(path) {
                done.failed.push(format!("{}: {e}", clip.title));
                continue;
            }
        } else if !newbest_core::scan::is_gone(path) {
            done.failed.push(out_of_reach(&clip.title).to_string());
            continue;
        }
        if let Some(thumb) = &clip.thumb_path {
            let _ = std::fs::remove_file(thumb);
        }
        library.delete(clip.id)?;
        done.count += 1;
        done.bytes += clip.size_bytes;
    }
    Ok(done)
}

#[tauri::command]
pub fn discard_pending_deletes(state: State<'_, AppState>) -> CommandResult<usize> {
    state.library.clear_pending_deletes().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn mark_pending_delete(state: State<'_, AppState>, id: i64, pending: bool) -> CommandResult<()> {
    state.library.set_pending_delete(id, pending).map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deleted {
    count: usize,
    bytes: u64,
    failed: Vec<String>,
}

#[tauri::command]
pub async fn finish_pending_deletes(state: State<'_, AppState>) -> CommandResult<Deleted> {
    let library = state.library.clone();
    blocking(move || apply_pending_deletes(&library)).await
}

#[tauri::command]
pub fn set_clip_notes(state: State<'_, AppState>, id: i64, notes: String) -> CommandResult<Clip> {
    let e = |e: Error| e.to_string();
    state.library.set_notes(id, &notes).map_err(e)?;
    state.library.get(id).map_err(e)?.ok_or_else(|| "Clip not found.".to_string())
}

#[tauri::command]
pub async fn storage_overview(state: State<'_, AppState>) -> CommandResult<newbest_core::library::Storage> {
    let library = state.library.clone();
    blocking(move || library.storage_overview()).await
}

#[tauri::command]
pub async fn suggest_games(state: State<'_, AppState>) -> CommandResult<Vec<newbest_core::library::GameSuggestion>> {
    let library = state.library.clone();
    blocking(move || match library.source_dir()? {
        Some(root) => library.suggest_games(&root),
        None => Ok(Vec::new()),
    })
    .await
}

#[tauri::command]
pub fn assign_games(state: State<'_, AppState>, ids: Vec<i64>, game: String) -> CommandResult<usize> {
    let game = game.trim();
    if game.is_empty() {
        return Err("The game name can't be empty.".into());
    }
    state.library.set_games(&ids, Some(game)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn copy_clip_files(state: State<'_, AppState>, ids: Vec<i64>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || {
        let mut paths = Vec::new();
        for id in ids {
            let clip = library
                .get(id)?
                .ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
            paths.push(PathBuf::from(clip.path));
        }
        newbest_core::media::share::copy_files_to_clipboard(&paths)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramInfo {
    game: String,
    exe: String,
    icon_path: Option<String>,
}

pub(super) fn gd_exe(library: &newbest_core::library::Library) -> newbest_core::Result<Option<String>> {
    let game = library.game_programs()?.into_iter().find(|p| p.exe.eq_ignore_ascii_case(crate::gd::GAME_EXE));
    Ok(game.and_then(|g| g.path))
}

fn icons_dir(library: &newbest_core::library::Library) -> PathBuf {
    library.thumbs_dir().with_file_name("game-icons")
}

fn program_infos(library: &newbest_core::library::Library) -> newbest_core::Result<Vec<ProgramInfo>> {
    let folder = icons_dir(library);
    let mut out = Vec::new();
    for program in library.game_programs()? {
        let mut icon_path = None;
        if let Some(path) = program.path.as_deref().filter(|p| Path::new(p).is_file()) {
            let file = folder.join(format!("{}@256.png", program.exe.replace(|c: char| !c.is_alphanumeric(), "_")));
            let stale = std::fs::metadata(&file)
                .and_then(|m| m.modified())
                .ok()
                .zip(std::fs::metadata(path).and_then(|m| m.modified()).ok())
                .is_none_or(|(icon, exe)| icon < exe);
            if stale {
                let _ = newbest_core::games::extract_icon(Path::new(path), &file);
            }
            if file.is_file() {
                icon_path = Some(file.to_string_lossy().into_owned());
            }
        }
        out.push(ProgramInfo { game: program.game, exe: program.exe, icon_path });
    }
    Ok(out)
}

#[tauri::command]
pub async fn list_game_programs(state: State<'_, AppState>) -> CommandResult<Vec<ProgramInfo>> {
    let library = state.library.clone();
    blocking(move || program_infos(&library)).await
}

#[tauri::command]
pub async fn link_game_program(state: State<'_, AppState>, game: String, path: String) -> CommandResult<Vec<ProgramInfo>> {
    let library = state.library.clone();
    blocking(move || {
        library.link_program(game.trim(), &path)?;
        program_infos(&library)
    })
    .await
}

fn clips_root(state: &AppState) -> Result<PathBuf, String> {
    state
        .library
        .source_dir()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Choose a clips folder first.".to_string())
}

#[tauri::command]
pub async fn create_folder(state: State<'_, AppState>, parent: String, name: String) -> CommandResult<String> {
    let root = clips_root(&state)?;
    let library = state.library.clone();
    blocking(move || {
        let root = library.folder_root(&root, Path::new(&parent))?;
        let path = newbest_core::organize::create_folder(&root, Path::new(&parent), &name)?;
        library.add_new_folder(&path);
        Ok(path.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub async fn move_clips(state: State<'_, AppState>, ids: Vec<i64>, dest: String) -> CommandResult<Vec<i64>> {
    let root = clips_root(&state)?;
    let library = state.library.clone();
    blocking(move || {
        let root = library.folder_root(&root, Path::new(&dest))?;
        newbest_core::organize::move_clips(&library, &root, &ids, Path::new(&dest))
    })
    .await
}

#[tauri::command]
pub fn get_clip(state: State<'_, AppState>, id: i64) -> CommandResult<Clip> {
    let e = |e: Error| e.to_string();
    state.library.get(id).map_err(e)?.ok_or_else(|| "Clip not found.".to_string())
}

pub(crate) fn gd_save_levels() -> Vec<newbest_core::gd_stats::SaveLevel> {
    use newbest_core::gd_import::{save_levels, save_path};
    save_path().map(|p| save_levels(&p)).unwrap_or_default()
}

#[tauri::command]
pub async fn gd_level_stats(state: State<'_, AppState>, level_id: i64) -> CommandResult<newbest_core::gd_stats::GdLevelStats> {
    let library = state.library.clone();
    blocking(move || {
        library.gd_level_stats(level_id, &gd_save_levels())
    })
    .await
}

#[tauri::command]
pub async fn gd_set_copy(
    state: State<'_, AppState>,
    level_id: i64,
    copy: newbest_core::gd_stats::GdCopy,
    linked: bool,
) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_copy(level_id, &copy, linked)).await
}

#[tauri::command]
pub async fn gd_set_merge_starts(state: State<'_, AppState>, level_id: i64, on: bool) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_merge_starts(level_id, on)).await
}

#[tauri::command]
pub async fn gd_set_attempts(state: State<'_, AppState>, level_id: i64, total: Option<i64>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_attempts(level_id, total, &gd_save_levels())).await
}

#[tauri::command]
pub async fn gd_wins(state: State<'_, AppState>) -> CommandResult<Vec<newbest_core::gd_wins::GdWin>> {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_millis() as i64);
    Ok(state.library.gd_wins(now).map_err(|e| e.to_string())?)
}

#[tauri::command]
pub async fn gd_win_seen(state: State<'_, AppState>, level_id: i64) -> CommandResult<()> {
    Ok(state.library.gd_win_seen(level_id).map_err(|e| e.to_string())?)
}

#[tauri::command]
pub async fn gd_overview(state: State<'_, AppState>) -> CommandResult<newbest_core::library::GdOverview> {
    let library = state.library.clone();
    blocking(move || {
        // Once per run is enough: levels played from here on arrive with their difficulty.
        static FILL: std::sync::Once = std::sync::Once::new();
        FILL.call_once(|| {
            use newbest_core::gd_import::{save_path, saved_levels};
            let _ = library.fill_gd_difficulties(|| save_path().map(|p| saved_levels(&p)).unwrap_or_default());
        });
        library.forget_unrated_leftovers()?;
        let mut overview = library.gd_overview()?;
        overview.leave_out_beaten(super::gd_todo::beaten_in_game);
        Ok(overview)
    })
    .await
}

#[tauri::command]
pub async fn gd_faces(app: AppHandle, state: State<'_, AppState>) -> CommandResult<HashMap<&'static str, PathBuf>> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        match gd_exe(&library)? {
            Some(exe) => newbest_core::gd_faces::faces(&tools, Path::new(&exe), &icons_dir(&library).join("gd-faces")),
            None => Ok(HashMap::new()),
        }
    })
    .await
}

#[tauri::command]
pub async fn gd_outlines(app: AppHandle, state: State<'_, AppState>, count: usize) -> CommandResult<Vec<PathBuf>> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || match gd_exe(&library)? {
        Some(exe) => newbest_core::gd_outlines::outlines(&tools, Path::new(&exe), &icons_dir(&library).join("gd-outlines-v1"), count),
        None => Ok(Vec::new()),
    })
    .await
}

#[tauri::command]
pub async fn gd_spike(app: AppHandle, state: State<'_, AppState>) -> CommandResult<Option<PathBuf>> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || {
        let file = icons_dir(&library).join("gd-spike.png");
        Ok(match gd_exe(&library)? {
            Some(exe) => newbest_core::gd_faces::spike(&tools, Path::new(&exe), &file),
            None => file.is_file().then_some(file),
        })
    })
    .await
}

#[tauri::command]
pub async fn gd_level_clips(state: State<'_, AppState>, level_id: Option<i64>) -> CommandResult<Vec<Clip>> {
    let library = state.library.clone();
    blocking(move || library.gd_level_clips(level_id)).await
}

#[tauri::command]
pub async fn gd_level_videos(state: State<'_, AppState>, level_id: i64) -> CommandResult<Vec<Clip>> {
    let library = state.library.clone();
    blocking(move || library.gd_level_videos(level_id)).await
}

#[tauri::command]
pub async fn gd_level_plays(state: State<'_, AppState>, level_id: i64) -> CommandResult<newbest_core::gd_plays::GdPlays> {
    let library = state.library.clone();
    blocking(move || library.gd_level_plays(level_id, &gd_save_levels())).await
}

#[tauri::command]
pub async fn gd_level_deaths(state: State<'_, AppState>, level_id: i64) -> CommandResult<newbest_core::gd_deaths::GdDeaths> {
    let library = state.library.clone();
    blocking(move || {
        // Read in this order: a save written in between is then counted short, not twice.
        let save = gd_save_levels();
        let saved_at = newbest_core::gd_import::save_path().and_then(|p| std::fs::metadata(p).ok()?.modified().ok());
        library.gd_level_deaths(level_id, &save, saved_at, std::time::SystemTime::now())
    })
    .await
}

#[tauri::command]
pub async fn gd_sessions(state: State<'_, AppState>) -> CommandResult<Vec<newbest_core::gd_recap::GdSession>> {
    let library = state.library.clone();
    blocking(move || library.gd_sessions(&gd_save_levels())).await
}

#[tauri::command]
pub async fn gd_history(state: State<'_, AppState>) -> CommandResult<newbest_core::gd_history::GdHistory> {
    let library = state.library.clone();
    blocking(move || library.gd_history(&gd_save_levels())).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdTracker {
    found: Option<GdTrackerFound>,
    imported: GdTrackerCount,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdTrackerFound {
    #[serde(flatten)]
    count: GdTrackerCount,
    unreadable: usize,
    old_format: usize,
}

fn read_tracker() -> Option<gd_tracker::TrackerData> {
    gd_tracker::mod_dir().and_then(|dir| gd_tracker::read(&dir))
}

#[tauri::command]
pub async fn gd_tracker_status(state: State<'_, AppState>) -> CommandResult<GdTracker> {
    let library = state.library.clone();
    blocking(move || {
        let found = read_tracker().map(|d| GdTrackerFound { count: d.count(), unreadable: d.unreadable, old_format: d.old_format });
        Ok(GdTracker { found, imported: library.gd_tracker_imported()? })
    })
    .await
}

#[tauri::command]
pub async fn gd_import_tracker(app: AppHandle, state: State<'_, AppState>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || match read_tracker() {
        Some(data) => library.import_gd_tracker(&data).map(drop),
        None => Ok(()),
    })
    .await?;
    let _ = app.emit("gd-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn gd_remove_tracker(app: AppHandle, state: State<'_, AppState>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.remove_gd_tracker()).await?;
    let _ = app.emit("gd-changed", ());
    Ok(())
}

#[tauri::command]
pub async fn gd_offers(state: State<'_, AppState>) -> CommandResult<Vec<newbest_core::gd_offers::GdOffer>> {
    let library = state.library.clone();
    blocking(move || library.gd_offers(&gd_save_levels())).await
}

#[tauri::command]
pub async fn gd_answer_offer(state: State<'_, AppState>, level: newbest_core::library::GdLevel, add: bool) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.answer_gd_offer(&level, add)).await
}

#[tauri::command]
pub async fn gd_profile(state: State<'_, AppState>) -> CommandResult<Option<Profile>> {
    let library = state.library.clone();
    blocking(move || Ok(gd::log_path().and_then(|log| gd_profile::read(log.parent()?, &library)))).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdImport {
    rows: Vec<newbest_core::gd_import::ImportRow>,
    levels: Vec<newbest_core::library::GdLevel>,
}

#[tauri::command]
pub async fn gd_import(state: State<'_, AppState>) -> CommandResult<GdImport> {
    use newbest_core::gd_import::{known_levels, rows, save_path, saved_levels};
    let library = state.library.clone();
    blocking(move || {
        let saved = save_path().map(|p| saved_levels(&p)).unwrap_or_default();
        let levels = known_levels(library.gd_levels()?, saved);
        let rows = rows(&library, &levels)?;
        Ok(GdImport { rows, levels })
    })
    .await
}

#[tauri::command]
pub async fn gd_unmarked(state: State<'_, AppState>) -> CommandResult<usize> {
    use newbest_core::gd_import::{known_levels, save_path, saved_levels, unmarked_count};
    let library = state.library.clone();
    blocking(move || {
        let saved = save_path().map(|p| saved_levels(&p)).unwrap_or_default();
        unmarked_count(&library, &known_levels(library.gd_levels()?, saved))
    })
    .await
}

#[tauri::command]
pub async fn gd_search(query: String) -> CommandResult<newbest_core::gd_search::Found> {
    blocking(move || newbest_core::gd_search::search(&query)).await
}

#[tauri::command]
pub async fn gd_confirm_level(
    state: State<'_, AppState>,
    name_only_id: i64,
    level: newbest_core::library::GdLevel,
) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.confirm_gd_level(name_only_id, &level)).await
}

#[tauri::command]
pub async fn gd_set_level(
    state: State<'_, AppState>,
    clip_ids: Vec<i64>,
    level: newbest_core::library::GdLevel,
    remember: bool,
) -> CommandResult<i64> {
    let library = state.library.clone();
    blocking(move || library.set_gd_level(&clip_ids, &level, remember)).await
}

#[tauri::command]
pub async fn gd_set_challenge(state: State<'_, AppState>, level_id: i64, on: bool) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_challenge(level_id, on)).await
}

#[tauri::command]
pub async fn gd_set_removed(state: State<'_, AppState>, level_id: i64, removed: bool) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_removed(level_id, removed)).await
}

#[tauri::command]
pub async fn gd_set_working(state: State<'_, AppState>, level_id: i64, on: Option<bool>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_working(level_id, on)).await
}

#[tauri::command]
pub async fn gd_mark_working(state: State<'_, AppState>, level: newbest_core::library::GdLevel, on: bool) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.mark_gd_working(&level, on)).await
}

#[tauri::command]
pub async fn gd_set_favorite(state: State<'_, AppState>, level_id: i64, on: bool) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_favorite(level_id, on)).await
}

#[tauri::command]
pub async fn gd_attempts(state: State<'_, AppState>) -> CommandResult<HashMap<i64, i64>> {
    let library = state.library.clone();
    blocking(move || {
        library.gd_attempts(&gd_save_levels())
    })
    .await
}

#[tauri::command]
pub async fn gd_set_noclip(state: State<'_, AppState>, clip_ids: Vec<i64>, on: bool) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_noclip(&clip_ids, on)).await
}

#[tauri::command]
pub async fn gd_set_percent(state: State<'_, AppState>, clip_id: i64, percent: Option<(i64, i64)>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_percent(clip_id, percent)).await
}

#[tauri::command]
pub async fn gd_set_progress(
    state: State<'_, AppState>,
    level: newbest_core::library::GdLevel,
    best: i64,
    date_ms: Option<i64>,
) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || {
        library.set_gd_progress(&level, best, date_ms)?;
        // Entered by hand, so a level taken off the list is added again.
        library.set_gd_removed(level.level_id, false)
    })
    .await
}

#[tauri::command]
pub async fn gd_set_beaten_date(state: State<'_, AppState>, level_id: i64, date: Option<String>) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.set_gd_beaten_date(level_id, date.as_deref())).await
}

#[tauri::command]
pub async fn gd_add_video(
    app: AppHandle,
    state: State<'_, AppState>,
    mut link: newbest_core::gd_import::GdLink,
    file: Option<String>,
) -> CommandResult<()> {
    let library = state.library.clone();
    let from_file = match file {
        Some(file) => Some((PathBuf::from(file), clips_root(&state)?, state.tools(&app).map_err(|e| e.to_string())?)),
        None => None,
    };
    let linked = blocking(move || {
        if let Some((file, root, tools)) = from_file {
            link.clip_id = newbest_core::organize::import_video(&library, &tools, &root, &file, newbest_core::gd::GAME_NAME)?;
        }
        let linked = library.link_gd_clips(std::slice::from_ref(&link))?;
        if linked > 0 {
            library.set_game(link.clip_id, Some(newbest_core::gd::GAME_NAME))?;
        }
        Ok(linked)
    })
    .await?;
    match linked {
        0 => Err("That video is already on a level. Use Change level on it instead.".into()),
        _ => Ok(()),
    }
}

#[tauri::command]
pub async fn gd_clear_progress(state: State<'_, AppState>, level_id: i64) -> CommandResult<()> {
    let library = state.library.clone();
    blocking(move || library.clear_gd_progress(level_id)).await
}

#[tauri::command]
pub async fn gd_beaten_in_game(state: State<'_, AppState>) -> CommandResult<Vec<newbest_core::library::GdLevel>> {
    let library = state.library.clone();
    blocking(move || library.gd_beaten_elsewhere(newbest_core::gd_import::save_path().map(|p| newbest_core::gd_import::beaten_demons(&p)).unwrap_or_default())).await
}

#[tauri::command]
pub async fn gd_lookup(ids: Vec<i64>) -> CommandResult<Vec<newbest_core::library::GdLevel>> {
    blocking(move || newbest_core::gd_search::lookup(&ids)).await
}

#[tauri::command]
pub async fn gd_link_clips(state: State<'_, AppState>, links: Vec<newbest_core::gd_import::GdLink>) -> CommandResult<usize> {
    let library = state.library.clone();
    blocking(move || library.link_gd_clips(&links)).await
}
