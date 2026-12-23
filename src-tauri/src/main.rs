// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().any(|arg| arg == clipdeck_lib::CLOSE_OWN_OBS) {
        return clipdeck_lib::close_own_obs();
    }
    clipdeck_lib::run()
}
