# ClipDeck

A local, Medal-style clip manager for OBS replay clips. Windows, Tauri 2, Rust, React.

"ClipDeck" is a placeholder name.

## Status

- **Library:** indexed, searchable, sortable grid; subfolders open like folders.
- **Player:** mpv with our own controls: audio track switching, frame stepping, jump buttons.
- **Live watching:** new clips appear automatically while the app is running. Closing the
  window keeps it running in the system tray; use the tray menu to quit.
- **Game sorting:** a new clip is moved into a folder named after the game that had focus
  when it was saved, and renamed to start with the game. Can be turned off in Settings.

- **OBS control:** the sidebar shows whether OBS is ready to clip, with a button to turn the
  replay buffer on or off, or to start OBS. Optionally ClipDeck starts OBS for you.

- **Hotkey:** Alt+Z shows or hides the window from anywhere. Change it in Settings by
  clicking the hotkey button and pressing the keys you want.
- **Navigation:** works like a browser. Mouse back/forward and Alt+Left/Right move between
  pages, folders and clips; Escape goes up one level until the top of the library.
- **Popups:** a small note in the top right when a clip is saved, or recording starts or stops.
  Duration, size and sound are set in Settings > App. Sounds are .wav files in
  `%APPDATA%\com.bryson.clipdeck\sounds`; add your own there.
- **Start with Windows:** optional; opens hidden in the tray.

Not yet: tags, rename, delete, trimming, Discord export, themes.

## One-time setup (Windows)

Run these in PowerShell. Skip any you already have.

```powershell
winget install Rustlang.Rustup
winget install OpenJS.NodeJS.LTS
winget install Gyan.FFmpeg
winget install Microsoft.VisualStudio.2022.BuildTools --override "--passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

Close and reopen the terminal afterwards so `cargo`, `node` and `ffmpeg` are on the PATH.

## Run

```powershell
cd ClipDeck
npm install
npx tauri-plugin-libmpv-api setup-lib
npm run tauri dev
```

`setup-lib` downloads the two mpv libraries into `src-tauri/lib`. It only needs to run once.

The first run compiles a few hundred Rust crates and takes several minutes. Later runs take seconds.

## One-time OBS setup

1. In OBS: Tools > WebSocket Server Settings > tick "Enable WebSocket server".
2. Click "Show Connect Info" and copy the password.
3. In ClipDeck: Settings > OBS > paste the password > Save and connect.

The replay buffer must also be enabled in OBS (Settings > Output > Replay Buffer), which it
already is if Alt+S works for you today.

## What to test (hotkey, popups, startup)

1. Settings > App > "Test popup": a card should slide in at the top right of your main
   screen and fade after a few seconds, without taking focus.
2. Press Alt+S in a game: "Clip saved" should pop up. Try a game in borderless and one in
   fullscreen to see where it shows.
3. Turn the replay buffer off and on from the sidebar: "Not recording" then "Ready to clip".
4. Press Alt+Z from another program: the window appears. Press it again: it hides.
5. "Start with Windows" only works properly from an installed build, not from
   `npm run tauri dev`. To make one: `npm run tauri build`, then run the installer it
   reports under `src-tauri\target\release\bundle`.

Shortcuts: Space play/pause, Left/Right 5 seconds, `,` and `.` one frame, M mute, Esc back.

If the mpv libraries are missing or fail to load, the app falls back to the basic
browser player and says why in the preview.

The index and thumbnails live in `%APPDATA%\com.bryson.clipdeck`. Delete that folder to start fresh.

## Layout

```
src/                      React UI
  api.ts                  the only file that calls the Rust backend
  mpv.ts                  the only file that talks to the mpv player
  PlayerView.tsx          mpv player with our controls
  Player.tsx              basic fallback player
src-tauri/                Tauri shell: commands and app state, no logic
crates/clipdeck-core/     all real logic; no Tauri dependency
  src/media/              FFmpeg and FFprobe: locate, probe, thumbnail
  src/db.rs               SQLite connection and schema migrations
  src/library.rs          the clip index: queries, settings
  src/scan.rs             sync the index with the clips folder
  src/live.rs             watch the folder and add new clips as they are saved
  src/games.rs            detect the game in focus; game folder and file names
  src/obs.rs              talk to OBS: replay buffer status and control, launch OBS
```

Test the core logic without launching the app:

```powershell
cd crates/clipdeck-core
cargo test
```
