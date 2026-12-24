// Never open a console window, debug builds included: one started on its own (a test copy) would
// pop up over a game. Output still reaches a terminal or log it is redirected to, as under `tauri dev`.
#![windows_subsystem = "windows"]

fn main() {
    clipdeck_lib::run()
}
