//! Makes ClipDeck's own OBS recognisable beside an installed one: its windows
//! (taskbar, Alt+Tab, title bar) and tray icon get ClipDeck's icon with a
//! record dot. Set from outside while it runs; OBS's files are not touched.

#[cfg(not(windows))]
use std::path::Path;

#[cfg(windows)]
mod windows {
    use std::path::Path;
    use std::sync::{Mutex, OnceLock};

    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::Shell::{Shell_NotifyIconW, NIF_ICON, NIF_SHOWTIP, NIF_TIP, NIM_MODIFY, NOTIFYICONDATAW};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateIconFromResourceEx, EnumWindows, GetClassNameW, SendMessageTimeoutW, HICON, ICON_BIG,
        ICON_SMALL, LR_DEFAULTCOLOR, SMTO_ABORTIFHUNG, WM_GETICON, WM_SETICON,
    };

    static SMALL: &[u8] = include_bytes!("../assets/obs-mark-32.png");
    static BIG: &[u8] = include_bytes!("../assets/obs-mark-64.png");

    /// The two icons, made once and kept for as long as ClipDeck runs.
    fn icons() -> (HICON, HICON) {
        static ICONS: OnceLock<(usize, usize)> = OnceLock::new();
        let load = |png: &[u8], size: i32| {
            // SAFETY: a PNG in memory with its true length (0x30000 is the
            // icon format version Windows expects).
            let icon = unsafe {
                CreateIconFromResourceEx(png.as_ptr(), png.len() as u32, 1, 0x0003_0000, size, size, LR_DEFAULTCOLOR)
            };
            icon as usize
        };
        let &(small, big) = ICONS.get_or_init(|| (load(SMALL, 32), load(BIG, 64)));
        (small as HICON, big as HICON)
    }

    /// Send a message to another program's window without ever hanging on it.
    fn send(window: HWND, message: u32, wparam: usize, lparam: isize) -> Option<usize> {
        let mut result = 0usize;
        // SAFETY: icon messages carry only handles, no pointers.
        let sent = unsafe {
            SendMessageTimeoutW(window, message, wparam, lparam, SMTO_ABORTIFHUNG, 200, &mut result)
        };
        (sent != 0).then_some(result)
    }

    fn class_name(window: HWND) -> String {
        let mut name = [0u16; 128];
        // SAFETY: a valid buffer with its true length.
        let len = unsafe { GetClassNameW(window, name.as_mut_ptr(), name.len() as i32) };
        String::from_utf16_lossy(&name[..len.max(0) as usize])
    }

    fn set_window_icon(window: HWND, which: u32, icon: HICON) {
        // Only when it differs, so nothing redraws every second.
        if send(window, WM_GETICON, which as usize, 0).is_some_and(|now| now != icon as usize) {
            send(window, WM_SETICON, which as usize, icon as isize);
        }
    }

    /// Qt's tray icon: it belongs to Qt's hidden message window, with ID 0.
    fn set_tray_icon(window: HWND, icon: HICON) -> bool {
        // SAFETY: an all-zero NOTIFYICONDATAW is valid; the fields used are set below.
        let mut data: NOTIFYICONDATAW = unsafe { std::mem::zeroed() };
        data.cbSize = std::mem::size_of::<NOTIFYICONDATAW>() as u32;
        data.hWnd = window;
        // Qt registers a version 4 icon, which hides the tooltip without NIF_SHOWTIP.
        data.uFlags = NIF_ICON | NIF_TIP | NIF_SHOWTIP;
        data.hIcon = icon;
        for (slot, unit) in data.szTip.iter_mut().zip("ClipDeck's OBS".encode_utf16()) {
            *slot = unit;
        }
        // SAFETY: a fully initialised structure.
        unsafe { Shell_NotifyIconW(NIM_MODIFY, &data) != 0 }
    }

    /// What was marked, for checking.
    #[derive(Debug, Default)]
    pub struct Marked {
        pub windows: usize,
        pub tray: bool,
    }

    /// True once ClipDeck is quitting. Held while marking, so a round already
    /// under way cannot put icons back after they were removed.
    static QUITTING: Mutex<bool> = Mutex::new(false);

    fn quitting() -> std::sync::MutexGuard<'static, bool> {
        QUITTING.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Call regularly: OBS puts its own tray icon back when its state changes.
    /// (The tray icon can't be read back, so it is set every time.)
    pub fn mark(root: &Path) -> Marked {
        let done = quitting();
        if *done {
            return Marked::default();
        }
        apply(root, false)
    }

    /// Call when ClipDeck quits. Its icons vanish with it, so the windows go
    /// back to OBS's own. (The tray keeps a copy and needs nothing.)
    pub fn unmark(root: &Path) {
        let mut done = quitting();
        *done = true;
        apply(root, true);
    }

    fn apply(root: &Path, remove: bool) -> Marked {
        struct Search {
            root: String,
            remove: bool,
            marked: Marked,
        }
        unsafe extern "system" fn visit(window: HWND, search: LPARAM) -> i32 {
            // SAFETY: `search` is the one passed to EnumWindows below.
            let search = unsafe { &mut *(search as *mut Search) };
            // Class first: it is much cheaper than finding the program.
            let class = class_name(window);
            let tray = class.contains("TrayIconMessageWindow");
            let normal = class.starts_with("Qt") && (class.ends_with("QWindowIcon") || class.contains("QWindowTool"));
            if !(tray || normal) || !crate::obs::window_exe(window).is_some_and(|exe| exe.starts_with(&search.root)) {
                return 1;
            }
            let (small, big) = icons();
            if search.remove {
                if normal {
                    send(window, WM_SETICON, ICON_SMALL as usize, 0);
                    send(window, WM_SETICON, ICON_BIG as usize, 0);
                }
            } else if tray {
                search.marked.tray = set_tray_icon(window, small);
            } else {
                set_window_icon(window, ICON_SMALL, small);
                set_window_icon(window, ICON_BIG, big);
                search.marked.windows += 1;
            }
            1
        }

        // A trailing separator, so "…\obs" does not also match "…\obs-old".
        let root = format!("{}\\", root.to_string_lossy().to_lowercase());
        let mut search = Search { root, remove, marked: Marked::default() };
        // SAFETY: `search` outlives the enumeration, and the callback only touches it.
        unsafe { EnumWindows(Some(visit), &mut search as *mut Search as LPARAM) };
        search.marked
    }
}

#[cfg(windows)]
pub use self::windows::{mark, unmark, Marked};

#[cfg(not(windows))]
pub fn mark(_root: &Path) {}

#[cfg(not(windows))]
pub fn unmark(_root: &Path) {}
