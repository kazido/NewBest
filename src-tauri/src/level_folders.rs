
use std::time::Duration;

use newbest_core::level_folders::{file_clips, is_on, recover};
use newbest_core::library::Library;
use newbest_core::live::LiveEvent;
use tauri::{AppHandle, Emitter, Manager};

use crate::state::AppState;

const EVERY: Duration = Duration::from_secs(3);
const TEST_COPY_MAY_MOVE: &str = "NEWBEST_LEVEL_FOLDERS";

fn may_move(app: &AppHandle) -> bool {
    !crate::is_test_copy(app) || std::env::var_os(TEST_COPY_MAY_MOVE).is_some()
}

pub fn finish_cut_off(app: &AppHandle, library: &Library) {
    if may_move(app) {
        if let Err(e) = recover(library) {
            eprintln!("level folders: could not finish a move: {e}");
        }
    }
}

pub fn start(app: &AppHandle) {
    if !may_move(app) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let library = app.state::<AppState>().library.clone();
        loop {
            std::thread::sleep(EVERY);
            // Not while a replay is being saved and cut.
            if !is_on(&library).unwrap_or(false) || crate::gd::is_saving() {
                continue;
            }
            let Ok(Some(root)) = library.source_dir() else { continue };
            match file_clips(&library, &root) {
                // The same news as a file moved outside the app.
                Ok(moved) => {
                    for (id, path) in moved {
                        let _ = app.emit("live-event", LiveEvent::Moved { id, path: path.to_string_lossy().into_owned() });
                    }
                }
                Err(e) => eprintln!("level folders: {e}"),
            }
        }
    });
}
