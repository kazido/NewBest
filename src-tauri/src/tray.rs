
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use tauri::window::Color;
use tauri::{App, AppHandle, Emitter, Manager, Window, WindowEvent};

use crate::{dev_restart, startup_log};

pub fn create(app: &App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open New Best", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;

    let mut tray = TrayIconBuilder::new()
        .tooltip("New Best")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

pub const BOOT_BACKGROUND: Color = Color(14, 15, 19, 255);
const SEE_THROUGH: Color = Color(0, 0, 0, 0);

static SHOW_WHEN_READY: AtomicBool = AtomicBool::new(false);
const READY_TIMEOUT: Duration = Duration::from_secs(3);

static QUIET_LAUNCH: AtomicBool = AtomicBool::new(false);
static SHOWN_BEHIND: AtomicBool = AtomicBool::new(false);

pub fn launch_quietly() {
    QUIET_LAUNCH.store(true, Ordering::SeqCst);
}

fn show_at_launch(app: &AppHandle) {
    if !QUIET_LAUNCH.load(Ordering::SeqCst) {
        return show_main_window(app);
    }
    if let Some(window) = app.get_webview_window("main") {
        show_behind(&window);
        SHOWN_BEHIND.store(true, Ordering::SeqCst);
    }
    dev_restart::remember_hidden(app, false);
}

#[cfg(windows)]
fn show_behind(window: &tauri::WebviewWindow) {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn ShowWindow(window: *mut std::ffi::c_void, command: i32) -> i32;
        fn SetWindowPos(window: *mut std::ffi::c_void, after: isize, x: i32, y: i32, w: i32, h: i32, flags: u32) -> i32;
    }
    const SW_SHOWNOACTIVATE: i32 = 4;
    const HWND_BOTTOM: isize = 1;
    const KEEP_SIZE_AND_PLACE_WITHOUT_ACTIVATING: u32 = 0x0001 | 0x0002 | 0x0010;
    let Ok(handle) = window.hwnd() else { return };
    // SAFETY: the handle belongs to a window this process owns.
    unsafe {
        ShowWindow(handle.0.cast(), SW_SHOWNOACTIVATE);
        SetWindowPos(handle.0.cast(), HWND_BOTTOM, 0, 0, 0, 0, KEEP_SIZE_AND_PLACE_WITHOUT_ACTIVATING);
    }
}

#[cfg(not(windows))]
fn show_behind(window: &tauri::WebviewWindow) {
    let _ = window.show();
}

pub fn show_when_ready() {
    SHOW_WHEN_READY.store(true, Ordering::SeqCst);
}

pub fn start_ready_timeout(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(READY_TIMEOUT);
        if SHOW_WHEN_READY.swap(false, Ordering::SeqCst) {
            startup_log::mark(&app, "page not ready in time, showing the window anyway");
            show_at_launch(&app);
        }
    });
}

pub fn page_ready(app: &AppHandle) {
    startup_log::mark(app, "page ready");
    if SHOW_WHEN_READY.swap(false, Ordering::SeqCst) {
        show_at_launch(app);
    }
}

pub fn page_painted(app: &AppHandle) {
    startup_log::mark(app, "page on screen");
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_background_color(Some(SEE_THROUGH));
    }
}

pub fn show_main_window(app: &AppHandle) {
    // Any other show (tray, hotkey) settles a pending launch show.
    SHOW_WHEN_READY.store(false, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
    dev_restart::remember_hidden(app, false);
}

fn hide_main_window(app: &AppHandle) {
    SHOW_WHEN_READY.store(false, Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        // Lets the UI stop any clip that is playing.
        let _ = window.emit("window-hidden", ());
        let _ = window.hide();
    }
    dev_restart::remember_hidden(app, true);
}

pub fn toggle_main_window(app: &AppHandle) {
    let in_front = app.get_webview_window("main").is_some_and(|window| {
        window.is_visible().unwrap_or(false) && window.is_focused().unwrap_or(false)
    });
    if in_front {
        hide_main_window(app);
    } else {
        show_main_window(app);
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if matches!(event, WindowEvent::Focused(true)) && window.label() == "main" && SHOWN_BEHIND.swap(false, Ordering::SeqCst) {
        let _ = window.show();
    }
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        if window.label() == "main" {
            hide_main_window(window.app_handle());
        }
    }
}
