use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use clipdeck_core::gd_curve::{self, Curve};
use clipdeck_core::join_runs::Item;
use clipdeck_core::library::Clip;
use clipdeck_core::Error;
use tauri::{AppHandle, Emitter, State};

use super::{blocking, CommandResult};
use crate::state::AppState;

/// The cancel switch of the join that is running. One at a time.
static RUNNING: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

fn running() -> std::sync::MutexGuard<'static, Option<Arc<AtomicBool>>> {
    RUNNING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Which percent of its level a clip shows at each moment.
#[tauri::command]
pub async fn clip_percent(app: AppHandle, state: State<'_, AppState>, id: i64) -> CommandResult<Curve> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    blocking(move || gd_curve::curve_for(&library, &tools, id, clipdeck_core::gd::log_path().as_deref())).await
}

/// Join clips into one new clip, sending "join-progress" (0 to 1) on the way.
#[tauri::command]
pub async fn join_clips(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<Item>,
    name: String,
    level_id: Option<i64>,
) -> CommandResult<Clip> {
    let tools = state.tools(&app).map_err(|e| e.to_string())?;
    let library = state.library.clone();
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut slot = running();
        if slot.is_some() {
            return Err("A video is already being made.".into());
        }
        *slot = Some(cancel.clone());
    }
    let result = blocking(move || {
        let progress = |fraction: f64| {
            let _ = app.emit("join-progress", fraction);
        };
        let id = clipdeck_core::join_runs::join_runs(&library, &tools, &items, &name, &cancel, &progress, level_id)?;
        library.get(id)?.ok_or_else(|| Error::Join("The new clip could not be read back.".into()))
    })
    .await;
    *running() = None;
    result
}

/// Called as the app closes: stop FFmpeg and give the job a moment to remove
/// its half-made files.
pub fn stop_for_exit() {
    cancel_join();
    for _ in 0..30 {
        if running().is_none() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

#[tauri::command]
pub fn cancel_join() {
    if let Some(cancel) = running().as_ref() {
        cancel.store(true, Ordering::SeqCst);
    }
}
