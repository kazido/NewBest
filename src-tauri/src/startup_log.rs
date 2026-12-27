
use std::io::Write;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

static STARTED: OnceLock<Instant> = OnceLock::new();
const LAUNCH: Duration = Duration::from_secs(60);

pub fn start(app: &AppHandle) {
    STARTED.get_or_init(Instant::now);
    if let Ok(dir) = app.path().app_data_dir() {
        // On the very first run the folder does not exist yet.
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(dir.join("startup.log"), "");
    }
}

pub fn mark(app: &AppHandle, what: &str) {
    let (Some(started), Ok(dir)) = (STARTED.get(), app.path().app_data_dir()) else {
        return;
    };
    if started.elapsed() > LAUNCH {
        return;
    }
    if let Ok(mut log) = std::fs::OpenOptions::new().append(true).open(dir.join("startup.log")) {
        let _ = writeln!(log, "{:>6} ms  {what}", started.elapsed().as_millis());
    }
}
