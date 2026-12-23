//! Talking to OBS Studio: is the replay buffer running, turn it on or off,
//! hear about saved replays, and launch OBS itself.
//!
//! Uses OBS's built-in WebSocket server (protocol version 5), which the user
//! switches on once in OBS under Tools > WebSocket Server Settings.

use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tungstenite::{Message, WebSocket};

/// OBS's default WebSocket port.
pub const DEFAULT_PORT: u16 = 4455;

/// Pause between attempts to reach OBS while it is not answering.
const RETRY_EVERY: Duration = Duration::from_secs(3);
/// How long one read waits before we look for commands to send.
const READ_SLICE: Duration = Duration::from_millis(200);
/// Subscribe to "Outputs" events only (replay buffer state and saves).
const EVENT_SUBSCRIPTION_OUTPUTS: u32 = 1 << 6;
/// The close code OBS uses for a wrong or missing password.
const CLOSE_AUTH_FAILED: u16 = 4009;

#[derive(Debug, Clone)]
pub struct ObsConfig {
    pub host: String,
    pub port: u16,
    pub password: Option<String>,
    /// Turn the replay buffer on whenever we connect and find it off.
    pub ensure_replay_buffer: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", tag = "state")]
pub enum ObsStatus {
    /// Not connected. `reason` is a short explanation for the user.
    Disconnected { reason: String },
    #[serde(rename_all = "camelCase")]
    Connected { replay_buffer_active: bool },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ObsEvent {
    Status(ObsStatus),
    /// OBS finished writing a replay to this path.
    ReplaySaved { path: String },
    /// OBS refused something we asked for.
    Problem { message: String },
}

enum Command {
    SetReplayBuffer(bool),
    SaveReplay,
}

/// A background connection to OBS that reconnects by itself. Drop it to stop.
pub struct ObsClient {
    commands: Sender<Command>,
    status: Arc<Mutex<ObsStatus>>,
    stop: Arc<AtomicBool>,
    worker: Option<JoinHandle<()>>,
}

impl ObsClient {
    pub fn start(config: ObsConfig, on_event: impl Fn(ObsEvent) + Send + 'static) -> Self {
        let (commands, rx) = mpsc::channel();
        let status = Arc::new(Mutex::new(ObsStatus::Disconnected {
            reason: "Connecting…".into(),
        }));
        let stop = Arc::new(AtomicBool::new(false));

        let worker = {
            let status = status.clone();
            let stop = stop.clone();
            std::thread::spawn(move || {
                let connection = Connection { config, status, stop, on_event: Box::new(on_event) };
                connection.run(rx);
            })
        };

        Self { commands, status, stop, worker: Some(worker) }
    }

    /// Stop listening without waiting for the worker (used while quitting).
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }

    pub fn status(&self) -> ObsStatus {
        self.status.lock().unwrap().clone()
    }

    /// Ask OBS to start or stop the replay buffer. The result arrives as a
    /// status event (or a `Problem` if OBS refuses).
    pub fn set_replay_buffer(&self, on: bool) {
        let _ = self.commands.send(Command::SetReplayBuffer(on));
    }

    /// Ask OBS to save the replay buffer now. The file arrives as `ReplaySaved`.
    pub fn save_replay(&self) {
        let _ = self.commands.send(Command::SaveReplay);
    }
}

impl Drop for ObsClient {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

struct Connection {
    config: ObsConfig,
    status: Arc<Mutex<ObsStatus>>,
    stop: Arc<AtomicBool>,
    on_event: Box<dyn Fn(ObsEvent) + Send>,
}

impl Connection {
    fn run(&self, commands: Receiver<Command>) {
        let startup = Instant::now();
        while !self.stopped() {
            let Err(reason) = self.session(&commands) else { break };
            let auth_failed = reason.contains("password");
            self.set_status(ObsStatus::Disconnected { reason });
            // Wait before retrying, staying responsive to shutdown. Commands
            // sent while disconnected cannot be carried out, so drop them.
            // The server often opens just after the first connection attempt.
            // Only accelerate local retries during a managed cold start.
            let retry = if self.config.ensure_replay_buffer
                && startup.elapsed() < Duration::from_secs(8)
                && !auth_failed
            {
                Duration::from_millis(400)
            } else {
                RETRY_EVERY
            };
            let wait_until = Instant::now() + retry;
            while Instant::now() < wait_until && !self.stopped() {
                while commands.try_recv().is_ok() {}
                std::thread::sleep(Duration::from_millis(100));
            }
        }
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }

    fn set_status(&self, status: ObsStatus) {
        if self.stopped() {
            return; // a replaced connection must not report over the new one
        }
        let mut current = self.status.lock().unwrap();
        if *current != status {
            *current = status.clone();
            drop(current);
            (self.on_event)(ObsEvent::Status(status));
        }
    }

    /// One connection, from handshake until it ends. Ok means we were asked
    /// to stop; Err carries the reason to show the user.
    fn session(&self, commands: &Receiver<Command>) -> Result<(), String> {
        let mut socket = open_socket(&self.config, EVENT_SUBSCRIPTION_OUTPUTS)?;

        socket.get_ref().set_read_timeout(Some(READ_SLICE)).ok();
        send_request(&mut socket, "GetReplayBufferStatus", "status")?;
        let mut may_auto_start = self.config.ensure_replay_buffer;
        // OBS opens its WebSocket server before its outputs are ready, so right
        // after OBS starts a few early requests fail even though nothing is
        // wrong. Those are retried quietly instead of being shown as problems.
        let mut status_retries = 0u8;
        let mut status_again_at: Option<Instant> = None;
        let mut verify_at: Option<Instant> = None;
        let mut auto_problem: Option<String> = None;

        while !self.stopped() {
            for command in commands.try_iter() {
                let request = match command {
                    Command::SetReplayBuffer(true) => "StartReplayBuffer",
                    Command::SetReplayBuffer(false) => "StopReplayBuffer",
                    Command::SaveReplay => "SaveReplayBuffer",
                };
                send_request(&mut socket, request, "set")?;
            }

            if status_again_at.is_some_and(|t| Instant::now() >= t) {
                status_again_at = None;
                send_request(&mut socket, "GetReplayBufferStatus", "status")?;
            }
            if verify_at.is_some_and(|t| Instant::now() >= t) {
                verify_at = None;
                send_request(&mut socket, "GetReplayBufferStatus", "verify")?;
            }

            let Some(message) = read_json(&mut socket)? else {
                continue; // nothing arrived in this slice
            };
            let data = &message["d"];
            match message["op"].as_u64() {
                // Event
                Some(5) => match data["eventType"].as_str() {
                    Some("ReplayBufferStateChanged") => {
                        let active = data["eventData"]["outputActive"].as_bool().unwrap_or(false);
                        self.set_status(ObsStatus::Connected { replay_buffer_active: active });
                    }
                    Some("ReplayBufferSaved") => {
                        if let Some(path) = data["eventData"]["savedReplayPath"].as_str() {
                            (self.on_event)(ObsEvent::ReplaySaved { path: path.to_string() });
                        }
                    }
                    _ => {}
                },
                // Response to one of our requests
                Some(7) => {
                    let ok = data["requestStatus"]["result"].as_bool().unwrap_or(false);
                    let id = data["requestId"].as_str().unwrap_or_default();
                    let comment = data["requestStatus"]["comment"].as_str();
                    match id {
                        "status" => {
                            if !ok && status_retries < 8 {
                                status_retries += 1;
                                status_again_at = Some(Instant::now() + Duration::from_secs(1));
                                continue;
                            }
                            let active = ok && data["responseData"]["outputActive"].as_bool().unwrap_or(false);
                            self.set_status(ObsStatus::Connected { replay_buffer_active: active });
                            if ok && !active && may_auto_start {
                                send_request(&mut socket, "StartReplayBuffer", "auto")?;
                            }
                            may_auto_start = false;
                            if !ok {
                                (self.on_event)(ObsEvent::Problem {
                                    message: "The replay buffer is not enabled in OBS. Turn it on under OBS Settings > Output > Replay Buffer".to_string(),
                                });
                            }
                        }
                        // OBS may already be starting the buffer itself, which makes our
                        // own start request fail. Check again before calling it a problem.
                        "auto" => {
                            // Confirm success even if the state-change event was missed.
                            if !ok {
                                auto_problem = Some(match comment {
                                    Some(comment) => format!("OBS said: {comment}"),
                                    None => "OBS could not change the replay buffer".to_string(),
                                });
                            }
                            verify_at = Some(Instant::now() + Duration::from_millis(if ok { 600 } else { 2000 }));
                        }
                        "verify" => {
                            let active = ok && data["responseData"]["outputActive"].as_bool().unwrap_or(false);
                            if active {
                                auto_problem = None;
                                self.set_status(ObsStatus::Connected { replay_buffer_active: true });
                            } else if let Some(message) = auto_problem.take() {
                                (self.on_event)(ObsEvent::Problem { message });
                            }
                        }
                        _ if !ok => {
                            let message = match comment {
                                Some(comment) => format!("OBS said: {comment}"),
                                None => "OBS could not change the replay buffer".to_string(),
                            };
                            (self.on_event)(ObsEvent::Problem { message });
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }

        let _ = socket.close(None);
        Ok(())
    }
}

/// Connect to OBS, log in and return the open socket. `subscriptions` picks which events
/// OBS will send (0 for none).
pub(crate) fn open_socket(config: &ObsConfig, subscriptions: u32) -> Result<WebSocket<TcpStream>, String> {
        const NOT_REACHABLE: &str =
            "OBS is not running, or its WebSocket server is turned off";

        // OBS is open but nothing answers: either the WebSocket server is off or OBS is
        // too old to have one (it was added in OBS 28; the replay buffer needs a recent OBS too).
        const RUNNING_NO_SERVER: &str =
            "OBS is open, but ClipDeck cannot reach it. Turn on the WebSocket server under Tools > WebSocket Server Settings. If that menu entry is missing, your OBS is too old: install the latest OBS from obsproject.com";

        let address = format!("{}:{}", config.host, config.port);
        let socket_address: SocketAddr = address.parse().map_err(|_| format!("bad address {address}"))?;
        let stream = TcpStream::connect_timeout(&socket_address, Duration::from_secs(1)).map_err(|_| {
            if config.port == 4455 && obs_is_running() { RUNNING_NO_SERVER } else { NOT_REACHABLE }.to_string()
        })?;
        stream.set_read_timeout(Some(Duration::from_secs(5))).ok();
        stream.set_nodelay(true).ok();

        let (mut socket, _) = tungstenite::client(format!("ws://{address}"), stream)
            .map_err(|_| NOT_REACHABLE.to_string())?;

        // Hello -> Identify -> Identified
        let hello = read_json(&mut socket)?.ok_or("OBS closed the connection")?;
        let mut identify = json!({
            "rpcVersion": 1,
            "eventSubscriptions": subscriptions,
        });
        if let Some(auth) = hello["d"].get("authentication") {
            let password = config.password.as_deref().filter(|p| !p.is_empty()).ok_or(
                "OBS asks for a password. Enter the WebSocket password in Settings",
            )?;
            let salt = auth["salt"].as_str().unwrap_or_default();
            let challenge = auth["challenge"].as_str().unwrap_or_default();
            identify["authentication"] = json!(auth_response(password, salt, challenge));
        }
        send_json(&mut socket, &json!({ "op": 1, "d": identify }))?;
        let identified = read_json(&mut socket)?.ok_or("OBS closed the connection")?;
        if identified["op"] != 2 {
            return Err("unexpected reply from OBS".into());
        }
    Ok(socket)
}

/// The reply OBS expects to its password challenge.
fn auth_response(password: &str, salt: &str, challenge: &str) -> String {
    let b64 = base64::engine::general_purpose::STANDARD;
    let secret = b64.encode(Sha256::digest(format!("{password}{salt}")));
    b64.encode(Sha256::digest(format!("{secret}{challenge}")))
}

fn send_request(socket: &mut WebSocket<TcpStream>, request: &str, id: &str) -> Result<(), String> {
    send_json(socket, &json!({ "op": 6, "d": { "requestType": request, "requestId": id } }))
}

fn send_json(socket: &mut WebSocket<TcpStream>, value: &Value) -> Result<(), String> {
    socket
        .send(Message::text(value.to_string()))
        .map_err(|_| "Lost the connection to OBS".to_string())
}

/// Read one JSON message. Ok(None) means nothing arrived before the read
/// timeout. A closed connection is an error with the reason.
fn read_json(socket: &mut WebSocket<TcpStream>) -> Result<Option<Value>, String> {
    use std::io::ErrorKind::{TimedOut, WouldBlock};
    match socket.read() {
        Ok(Message::Text(text)) => Ok(serde_json::from_str(text.as_str()).ok()),
        Ok(Message::Close(frame)) => Err(match frame {
            Some(f) if u16::from(f.code) == CLOSE_AUTH_FAILED => {
                "OBS rejected the password. Check the WebSocket password in Settings".to_string()
            }
            _ => "OBS closed the connection".to_string(),
        }),
        Ok(_) => Ok(None),
        Err(tungstenite::Error::Io(e)) if matches!(e.kind(), WouldBlock | TimedOut) => Ok(None),
        Err(_) => Err("Lost the connection to OBS".to_string()),
    }
}

// --- Launching OBS -----------------------------------------------------------

/// Where OBS is installed, checking `preferred` first and then the usual places.
pub fn find_obs(preferred: Option<&Path>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = preferred.map(Path::to_path_buf).into_iter().collect();
    for variable in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
        if let Some(root) = std::env::var_os(variable) {
            candidates.push(Path::new(&root).join("obs-studio").join("bin").join("64bit").join("obs64.exe"));
        }
    }
    candidates.into_iter().find(|path| path.is_file())
}

/// Start OBS hidden in the system tray, with the replay buffer running.
///
/// `--minimize-to-tray` keeps OBS off the taskbar entirely; `show_obs_window`
/// (or OBS's own tray icon) brings it back when its settings are needed.
/// (Floating OBS docks stay on the desktop when hidden this way, so keep docks
/// attached to OBS's main window.)
/// `--disable-shutdown-check` stops the "OBS crashed, start in safe mode?"
/// question from blocking an unattended start after a crash.
/// `extra` are more options, e.g. ClipDeck's own OBS's (`own_obs::OwnObs::launch_args`).
pub fn launch_obs(exe: &Path, extra: &[&str]) -> std::io::Result<()> {
    let folder = exe.parent().unwrap_or(Path::new("."));
    #[cfg(windows)]
    {
        let args = format!(
            "--startreplaybuffer --minimize-to-tray --disable-shutdown-check {}",
            extra.iter().map(|a| format!("\"{a}\"")).collect::<Vec<_>>().join(" ")
        );
        // Should Windows refuse, the ordinary start below still gets OBS going.
        if cfg!(debug_assertions) && launch_outside_dev_job(exe, folder, &args).is_ok() {
            return Ok(());
        }
        use std::os::windows::process::CommandExt;
        // `/D` starts OBS in its own folder, which is where it finds its files.
        let mut command = crate::media::tools::command(Path::new("cmd"));
        command.raw_arg(format!("/C start \"\" /MIN /D \"{}\" \"{}\" {args}", folder.display(), exe.display()));
        command.spawn().map(|_| ())
    }
    #[cfg(not(windows))]
    {
        crate::media::tools::command(exe)
            .current_dir(folder)
            .args(["--startreplaybuffer", "--minimize-to-tray", "--disable-shutdown-check"])
            .args(extra)
            .spawn()
            .map(|_| ())
    }
}

/// Under `tauri dev`, `cargo run` ends everything ClipDeck started when a code
/// change restarts it, which would take OBS and its replay buffer along. So a
/// development build asks Windows' management service to start OBS instead.
#[cfg(windows)]
fn launch_outside_dev_job(exe: &Path, folder: &Path, args: &str) -> std::io::Result<()> {
    // 7: minimized, without taking the focus. The values go in through the
    // environment, so no path needs quoting inside the script.
    const SCRIPT: &str = "$ErrorActionPreference = 'Stop'; $window = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]7 }; \
        exit (Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:CLIPDECK_RUN; \
        CurrentDirectory = $env:CLIPDECK_RUN_IN; ProcessStartupInformation = $window }).ReturnValue";
    let status = crate::media::tools::command(Path::new("powershell"))
        .args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT])
        .env("CLIPDECK_RUN", format!("\"{}\" {args}", exe.display()))
        .env("CLIPDECK_RUN_IN", folder)
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(format!("Windows would not start it ({status})")))
    }
}

/// If `window` is an OBS main window: the path of its obs64.exe, lowercase.
// SAFETY: valid buffers with their true lengths; handles are closed.
#[cfg(windows)]
pub(crate) unsafe fn obs_main_window_exe(window: windows_sys::Win32::Foundation::HWND) -> Option<String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowTextW;
    let mut title = [0u16; 512];
    let len = GetWindowTextW(window, title.as_mut_ptr(), title.len() as i32);
    // The main window is titled like "OBS 31.0.2 - Profile: … - Scenes: …".
    if !String::from_utf16_lossy(&title[..len.max(0) as usize]).starts_with("OBS ") {
        return None;
    }
    window_exe(window).filter(|exe| exe.ends_with("obs64.exe"))
}

/// The path of the program that owns `window`, lowercase.
#[cfg(windows)]
pub(crate) fn window_exe(window: windows_sys::Win32::Foundation::HWND) -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId;
    let mut process_id = 0u32;
    // SAFETY: valid buffers with their true lengths; the handle is closed.
    unsafe {
        GetWindowThreadProcessId(window, &mut process_id);
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, process_id);
        if process.is_null() {
            return None;
        }
        let mut path = [0u16; 1024];
        let mut path_len = path.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut path_len);
        CloseHandle(process);
        (ok != 0).then(|| String::from_utf16_lossy(&path[..path_len as usize]).to_lowercase())
    }
}

/// The OBS programs that are open (found by their main window, hidden or not).
#[derive(Debug, Clone, Copy, Default)]
pub struct OpenObs {
    /// Process ID of ClipDeck's own OBS.
    pub own: Option<u32>,
    /// Another OBS is open too, e.g. the one the person streams with.
    pub other: bool,
}

/// `own` is the folder of ClipDeck's OBS.
#[cfg(windows)]
pub fn open_obs(own: &Path) -> OpenObs {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetWindowThreadProcessId};

    struct Search {
        own: String,
        open: OpenObs,
    }
    unsafe extern "system" fn visit(window: HWND, search: LPARAM) -> i32 {
        let search = &mut *(search as *mut Search);
        match obs_main_window_exe(window) {
            Some(exe) if exe.starts_with(&search.own) => {
                let mut pid = 0;
                GetWindowThreadProcessId(window, &mut pid);
                search.open.own = Some(pid);
            }
            Some(_) => search.open.other = true,
            None => {}
        }
        1
    }

    let mut search = Search { own: own.to_string_lossy().to_lowercase(), open: OpenObs::default() };
    // SAFETY: `search` outlives the enumeration, and the callback only touches it.
    unsafe { EnumWindows(Some(visit), &mut search as *mut Search as LPARAM) };
    search.open
}

#[cfg(not(windows))]
pub fn open_obs(_own: &Path) -> OpenObs {
    OpenObs::default()
}

/// Bring OBS's main window to the front, even when it is hidden in the tray.
/// With `only_in`, only an OBS run from that folder (ClipDeck's own OBS).
/// Returns false when no OBS window was found or it stayed hidden.
///
/// A hidden OBS has to show itself: a window shown from outside stays blank,
/// because OBS still believes it is hidden and never draws it. So this acts as
/// a click on OBS's tray icon, which works even with the icon removed
/// (`obs_mark`).
#[cfg(windows)]
pub fn show_obs_window(only_in: Option<&Path>) -> bool {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow,
        ShowWindowAsync, SW_RESTORE,
    };

    struct Search {
        only_in: Option<String>,
        found: HWND,
    }
    unsafe extern "system" fn visit(window: HWND, search: LPARAM) -> i32 {
        let search = &mut *(search as *mut Search);
        match obs_main_window_exe(window) {
            Some(exe) if search.only_in.as_ref().is_none_or(|dir| exe.starts_with(dir.as_str())) => {
                search.found = window;
                0 // stop
            }
            _ => 1,
        }
    }

    // SAFETY: `search` outlives the enumeration, and the callback only touches it.
    unsafe {
        let mut search = Search {
            only_in: only_in.map(|d| d.to_string_lossy().to_lowercase()),
            found: std::ptr::null_mut(),
        };
        EnumWindows(Some(visit), &mut search as *mut Search as LPARAM);
        let found = search.found;
        if found.is_null() {
            return false;
        }
        if IsWindowVisible(found) == 0 {
            let mut process_id = 0;
            GetWindowThreadProcessId(found, &mut process_id);
            if click_tray_icon(process_id) {
                // Wait for it, so a second click cannot hide it again.
                for _ in 0..40 {
                    if IsWindowVisible(found) != 0 {
                        break;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(25));
                }
            }
        }
        if IsIconic(found) != 0 {
            ShowWindowAsync(found, SW_RESTORE);
        }
        SetForegroundWindow(found);
        IsWindowVisible(found) != 0
    }
}

/// Send Qt's "tray icon was clicked" message to the OBS with this process ID.
/// False when it has no tray icon window (OBS's tray setting is off, so it
/// never started hidden).
#[cfg(windows)]
fn click_tray_icon(process_id: u32) -> bool {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::Shell::NIN_SELECT;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        AllowSetForegroundWindow, EnumWindows, GetClassNameW, GetWindowThreadProcessId, PostMessageW,
        WM_APP,
    };
    /// The message Qt asks Windows to send for its tray icons.
    const QT_TRAY_MESSAGE: u32 = WM_APP + 101;

    struct Search {
        process_id: u32,
        found: HWND,
    }
    unsafe extern "system" fn visit(window: HWND, search: LPARAM) -> i32 {
        let search = &mut *(search as *mut Search);
        let mut process_id = 0;
        GetWindowThreadProcessId(window, &mut process_id);
        if process_id == search.process_id {
            let mut class = [0u16; 128];
            let len = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32);
            if String::from_utf16_lossy(&class[..len.max(0) as usize]).contains("TrayIconMessageWindow") {
                search.found = window;
                return 0;
            }
        }
        1
    }

    // SAFETY: `search` outlives the enumeration; the message carries only numbers.
    unsafe {
        let mut search = Search { process_id, found: std::ptr::null_mut() };
        EnumWindows(Some(visit), &mut search as *mut Search as LPARAM);
        if search.found.is_null() {
            return false;
        }
        AllowSetForegroundWindow(process_id);
        PostMessageW(search.found, QT_TRAY_MESSAGE, 0, NIN_SELECT as LPARAM) != 0
    }
}

/// Ask the OBS run from `folder` to quit (like closing its window). False when
/// it has no main window (yet).
#[cfg(windows)]
pub fn close_obs_window(folder: &Path) -> bool {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, PostMessageW, WM_CLOSE};
    struct Search {
        folder: String,
        found: HWND,
    }
    unsafe extern "system" fn visit(window: HWND, search: LPARAM) -> i32 {
        let search = &mut *(search as *mut Search);
        if obs_main_window_exe(window).is_some_and(|exe| exe.starts_with(search.folder.as_str())) {
            search.found = window;
            return 0;
        }
        1
    }
    // SAFETY: `search` outlives the enumeration, and the callback only touches it.
    unsafe {
        let mut search = Search { folder: folder.to_string_lossy().to_lowercase(), found: std::ptr::null_mut() };
        EnumWindows(Some(visit), &mut search as *mut Search as LPARAM);
        if !search.found.is_null() {
            PostMessageW(search.found, WM_CLOSE, 0, 0);
        }
        !search.found.is_null()
    }
}

#[cfg(not(windows))]
pub fn close_obs_window(_folder: &Path) -> bool {
    false
}

#[cfg(not(windows))]
pub fn show_obs_window(_only_in: Option<&Path>) -> bool {
    false
}

/// Floating OBS docks we hid, so they can be shown again with OBS.
#[cfg(windows)]
static HIDDEN_DOCKS: std::sync::Mutex<Vec<usize>> = std::sync::Mutex::new(Vec::new());

/// Keep floating OBS docks in step with OBS's main window.
///
/// When OBS sits in the tray its main window is hidden, but Qt leaves floating
/// docks (Stats, browser docks, …) on the desktop. They are windows owned by the
/// main window, so: while it is hidden, hide the ones that are showing; once it is
/// shown again (our button or OBS's own tray icon), bring back the ones we hid.
/// Call this regularly; it is cheap.
#[cfg(windows)]
pub fn tidy_obs_docks() {
    use windows_sys::Win32::Foundation::{HWND, LPARAM};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowLongW, GetWindowThreadProcessId, IsWindowVisible,
        ShowWindowAsync, GWL_EXSTYLE, GW_OWNER, SW_HIDE, SW_SHOWNOACTIVATE, WS_EX_TOOLWINDOW,
    };

    struct Scan {
        mains: Vec<HWND>,
        main: HWND,
        owned_visible: Vec<HWND>,
    }
    unsafe extern "system" fn find_mains(window: HWND, scan: LPARAM) -> i32 {
        let scan = &mut *(scan as *mut Scan);
        if obs_main_window_exe(window).is_some() {
            scan.mains.push(window);
        }
        1
    }
    // Dialogs and browser helper windows may also be owned by OBS. Never
    // hide those or force them onto the desktop when restoring the docks.
    unsafe fn is_dock(window: HWND, main: HWND) -> bool {
        let mut pid = 0;
        let mut main_pid = 0;
        GetWindowThreadProcessId(window, &mut pid);
        GetWindowThreadProcessId(main, &mut main_pid);
        pid != 0 && pid == main_pid && GetWindow(window, GW_OWNER) == main
            && GetWindowLongW(window, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW != 0
    }
    unsafe extern "system" fn find_owned(window: HWND, scan: LPARAM) -> i32 {
        let scan = &mut *(scan as *mut Scan);
        if IsWindowVisible(window) != 0 && is_dock(window, scan.main) {
            scan.owned_visible.push(window);
        }
        1
    }

    let mut hidden = HIDDEN_DOCKS.lock().unwrap_or_else(|e| e.into_inner());
    // SAFETY: `scan` outlives the enumerations; the callbacks only touch it.
    unsafe {
        let mut scan = Scan { mains: Vec::new(), main: std::ptr::null_mut(), owned_visible: Vec::new() };
        EnumWindows(Some(find_mains), &mut scan as *mut Scan as LPARAM);
        if scan.mains.is_empty() {
            hidden.clear(); // OBS is closed
            return;
        }
        // Two can be open (ClipDeck's and a streaming one), each with its own docks.
        for main in std::mem::take(&mut scan.mains) {
            if IsWindowVisible(main) != 0 {
                hidden.retain(|&dock| {
                    let theirs = is_dock(dock as HWND, main);
                    if theirs {
                        ShowWindowAsync(dock as HWND, SW_SHOWNOACTIVATE);
                    }
                    !theirs
                });
                continue;
            }
            scan.main = main;
            scan.owned_visible.clear();
            EnumWindows(Some(find_owned), &mut scan as *mut Scan as LPARAM);
            for &window in &scan.owned_visible {
                if ShowWindowAsync(window, SW_HIDE) != 0 && !hidden.contains(&(window as usize)) {
                    hidden.push(window as usize);
                }
            }
        }
    }
}

#[cfg(not(windows))]
pub fn tidy_obs_docks() {}

/// Whether an OBS process exists right now. Always false off Windows.
pub fn obs_is_running() -> bool {
    crate::games::process_running("obs64.exe")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn password_challenge() {
        // Worked example: every step done by hand with sha256sum and base64.
        let secret = base64::engine::general_purpose::STANDARD
            .encode(Sha256::digest("supersecretpasswordlM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI="));
        let expected = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(format!(
            "{secret}+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY="
        )));
        assert_eq!(
            auth_response(
                "supersecretpassword",
                "lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=",
                "+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY="
            ),
            expected
        );
        // The value given in the obs-websocket protocol documentation.
        assert_eq!(expected, "1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4=");
    }
}
