//! The clip library: what is indexed, and how to query it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock, RwLockReadGuard, RwLockWriteGuard, TryLockError};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use crate::auto_tags::dated_sql;
use crate::media::ClipInfo;
use crate::{db, Result};

const SOURCE_DIR_KEY: &str = "source_dir";
const SORT_BY_GAME_KEY: &str = "sort_by_game";
const HOTKEY_KEY: &str = "toggle_hotkey";
const POPUPS_KEY: &str = "popups";
const STARTUP_SOUND_KEY: &str = "startup_sound";
const STREAM_SHARE_KEY: &str = "stream_share";
const STREAM_HIDDEN_KEY: &str = "stream_hidden";
const POPUP_OPTIONS_KEY: &str = "popup_options";

/// How the on-screen popups look and sound.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PopupOptions {
    /// How long a popup stays on screen.
    pub duration_ms: u32,
    pub size: PopupSize,
    /// File name of the sound for a saved clip. Empty means silent.
    pub sound: String,
    /// Sound for "ready to clip" (the replay buffer started).
    pub sound_ready: String,
    /// Sound for "not recording" (the replay buffer stopped or OBS closed).
    pub sound_stopped: String,
    /// Loudness of the sound, 0 to 100 percent.
    pub volume: u8,
}

/// Shortest and longest time a popup may stay up.
pub const POPUP_DURATION_RANGE_MS: (u32, u32) = (500, 15_000);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PopupSize {
    Small,
    Medium,
    Large,
    /// The biggest popup.
    Xlarge,
}

impl PopupSize {
    /// Width and height of the popup window, in logical pixels.
    pub fn dimensions(self) -> (f64, f64) {
        match self {
            Self::Small => (280.0, 64.0),
            Self::Medium => (340.0, 76.0),
            Self::Large => (440.0, 100.0),
            Self::Xlarge => (560.0, 132.0),
        }
    }
}

impl Default for PopupOptions {
    fn default() -> Self {
        Self {
            duration_ms: 3500,
            size: PopupSize::Medium,
            sound: crate::sounds::DEFAULT_SOUND.to_string(),
            sound_ready: crate::sounds::DEFAULT_READY_SOUND.to_string(),
            sound_stopped: crate::sounds::DEFAULT_STOPPED_SOUND.to_string(),
            volume: 70,
        }
    }
}
const OBS_PORT_KEY: &str = "obs_port";

/// The show/hide hotkey until the user picks another.
pub const DEFAULT_HOTKEY: &str = "Alt+Z";
const OBS_PASSWORD_KEY: &str = "obs_password";
const OBS_AUTOSTART_KEY: &str = "obs_autostart";
const OBS_OWN_KEY: &str = "obs_own";

/// How New Best reaches and manages OBS.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObsSettings {
    pub port: u16,
    /// OBS's WebSocket password. Empty when OBS has authentication off.
    pub password: String,
    /// Start OBS (if needed) and its replay buffer whenever New Best starts.
    pub autostart: bool,
    /// Use New Best's own OBS (see `own_obs`) instead of an installed one.
    /// Port and password then come from that OBS.
    #[serde(default)]
    pub own: bool,
}

/// Owns the database connection. Safe to share between threads.
pub struct Library {
    conn: Mutex<Connection>,
    thumbs_dir: PathBuf,
    /// Folders made in New Best since it started. Shown even while empty; other empty
    /// folders on the drive are not, as programs keep their own folders in Videos.
    new_folders: Mutex<Vec<PathBuf>>,
    /// Taken while clip files are worked on or moved; see `hold_files`.
    files: RwLock<()>,
    /// Videos being copied in right now, which the watcher leaves alone.
    importing: Mutex<Vec<PathBuf>>,
}

/// One indexed clip, as sent to the UI.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Clip {
    pub id: i64,
    pub path: String,
    pub file_name: String,
    pub title: String,
    /// Whether the title is the player's own, not one made from the file name
    /// or a Geometry Dash run.
    pub titled: bool,
    pub size_bytes: u64,
    pub created_at_ms: i64,
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub fps_num: u32,
    pub fps_den: u32,
    pub video_codec: String,
    pub container: String,
    pub bit_rate: Option<u64>,
    pub audio_tracks: u32,
    pub thumb_path: Option<String>,
    pub status: ClipStatus,
    /// The game this clip is from, when known.
    pub game: Option<String>,
    /// Starred by the user; favourites are shown first.
    pub favorite: bool,
    /// Worked out from the run; see `auto_tags`.
    pub tags: Vec<String>,
    /// Already looked at in a cleanup round (and kept).
    pub reviewed: bool,
    /// A free-text note.
    pub notes: String,
    /// The Geometry Dash run this clip shows, if it is linked to a level.
    pub run: Option<GdRun>,
}

/// Setting: when the demon list was last saved.
const AREDL_FETCHED_MS: &str = "aredl_fetched_ms";

/// SQL for a `clips` row that cleanup may offer as far as tags go. Tags added
/// by hand before tags became automatic are hidden but still protect a clip
/// ("Run" and "Completion" on a run were New Best's own).
macro_rules! untouched_sql {
    () => {
        "NOT EXISTS (SELECT 1 FROM clip_tags ct JOIN tags t ON t.id = ct.tag_id
             WHERE ct.clip_id = clips.id
               AND NOT (t.name IN ('Run', 'Completion') AND EXISTS (SELECT 1 FROM gd_runs r WHERE r.clip_id = ct.clip_id)))
         AND NOT EXISTS (SELECT 1 FROM auto_tags a WHERE a.clip_id = clips.id AND a.tag = 'Completion')
         AND clips.id NOT IN (SELECT clip_id FROM gd_level_videos)"
    };
}

/// SQL for a level's demon-list rank. The list can hold a solo and a two-player
/// entry for one level ID; clips don't say which, so solo wins.
macro_rules! aredl_rank_of {
    ($level_id:literal) => {
        concat!("(SELECT a.rank FROM aredl_ranks a WHERE a.level_id = ", $level_id, " ORDER BY a.two_player LIMIT 1)")
    };
}

/// SQL for a run as a capture words it in a title: "49%", "34-87%".
macro_rules! run_label_sql {
    () => {
        "CASE WHEN gd_runs.start_percent > 0 THEN gd_runs.start_percent || '-' ELSE '' END \
         || CASE WHEN gd_runs.result = 'completed' THEN 100 ELSE gd_runs.end_percent END || '%'"
    };
}

/// A Geometry Dash level, known by its ID (names are not unique).
#[derive(Debug, Clone, Default, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GdLevel {
    pub level_id: i64,
    pub name: String,
    pub creator: String,
    pub stars: i64,
    /// GD's length class (0 tiny .. 4 XL, 5 platformer); not returned with clips.
    #[serde(default)]
    pub length: i64,
    /// As the game shows it: "Insane", "Extreme Demon", "Unrated Hard". Empty if unknown.
    #[serde(default)]
    pub difficulty: String,
    /// Marked by the player, e.g. an unrated wave challenge.
    #[serde(default)]
    pub challenge: bool,
    /// Place on the All Rated Extreme Demons List; None if unranked or unknown.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aredl_rank: Option<i64>,
}

/// A level and what the library holds of it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdLevelSummary {
    pub level: GdLevel,
    pub clips: i64,
    /// Best % among normal-mode runs (100 when completed) and the one entered
    /// by hand. None if neither says.
    pub best_percent: Option<i64>,
    /// Progress entered by hand, and the day it was reached if given.
    pub own_best: Option<i64>,
    pub own_ms: Option<i64>,
    /// When the level was first beaten, as "2025", "2025-03" or "2025-03-14".
    /// None if it isn't beaten or the day isn't known.
    pub beaten_date: Option<String>,
    /// The date (or having none) was set by hand.
    pub beaten_by_hand: bool,
    pub completions: i64,
    /// Being worked on, rather than played for fun: what the player chose,
    /// else whether there is a best % (a normal run from 0, or one entered).
    pub working: bool,
    /// The same as chosen by hand; None while it goes by the runs.
    pub working_chosen: Option<bool>,
    /// When the newest clip of the level was recorded; without clips, the
    /// day entered by hand, or 0.
    pub latest_ms: i64,
    /// When it was last played, going only by dates that can be trusted: the
    /// newest such clip, else the day entered by hand.
    pub played_ms: Option<i64>,
    /// Thumbnail of the newest clip.
    pub cover: Option<String>,
    /// Your enjoyment rating, 1 to 10.
    pub rating: Option<i64>,
    /// Your video of it; empty if none.
    pub youtube: String,
    /// What you wrote about it; empty if nothing.
    pub thoughts: String,
    pub favorite: bool,
}

/// The Geometry Dash section's front page.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdOverview {
    pub levels: Vec<GdLevelSummary>,
    /// Levels to beat next, in your order. A beaten one is left out.
    pub todo: Vec<GdLevelSummary>,
    /// Levels with a page but no progress: only listed to beat, rated or
    /// given a video.
    pub others: Vec<GdLevelSummary>,
    /// GD clips not linked to a level (older clips, one-off clips).
    pub unlinked: i64,
    pub unlinked_cover: Option<String>,
}

/// The run a clip shows. A clip saved with Alt+S while in a level knows only
/// the level, so the run details are optional.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdRun {
    pub level: GdLevel,
    pub attempt: Option<i64>,
    pub start_percent: Option<i64>,
    pub end_percent: Option<i64>,
    pub practice: bool,
    pub start_pos: bool,
    /// "died", "completed", "in_progress", ... None when only the level is known.
    pub result: Option<String>,
    pub new_best: bool,
    /// Marked by the player: made with noclip, so never a best or a completion.
    #[serde(default)]
    pub noclip: bool,
    /// The percentages were set by the player, not read automatically.
    #[serde(default)]
    pub by_hand: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ClipStatus {
    /// Indexed, thumbnail not made yet.
    Pending,
    Ready,
    /// The file was not on disk at the last scan.
    Missing,
}

impl ClipStatus {
    fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Ready => "ready",
            Self::Missing => "missing",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "ready" => Self::Ready,
            "missing" => Self::Missing,
            _ => Self::Pending,
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SortKey {
    #[default]
    Date,
    Name,
    Duration,
    Size,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipQuery {
    #[serde(default)]
    pub sort: SortKey,
    #[serde(default)]
    pub ascending: bool,
    #[serde(default)]
    pub search: Option<String>,
    /// Only clips inside this folder. None means the whole library.
    #[serde(default)]
    pub folder: Option<String>,
    /// With `folder`: also include clips in its subfolders.
    #[serde(default)]
    pub recursive: bool,
    /// Leave out clips linked to a Geometry Dash level: they have their own tab.
    #[serde(default)]
    pub outside_levels: bool,
}

const MAX_FOLDER_THUMBS: usize = 4;

/// A subfolder that contains clips, as shown in the library.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub path: String,
    pub name: String,
    /// Clips inside, counting deeper subfolders too.
    pub clip_count: usize,
    /// Thumbnails of up to four newest clips inside, newest first.
    pub thumbs: Vec<String>,
}

/// The longest a clip's note may be, in characters.
pub const MAX_NOTE_CHARS: usize = 500;

/// A program that is tied to a game.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameProgram {
    pub game: String,
    /// The program's file name in lower case, e.g. "rocketleague.exe".
    pub exe: String,
    /// Full path, when known.
    pub path: Option<String>,
}

/// A named share of the library's space.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    /// A game name or a month like "2026-11". Empty for clips without a game.
    pub name: Option<String>,
    pub clips: i64,
    pub bytes: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgeBucket {
    pub days: u32,
    pub clips: i64,
    pub bytes: i64,
}

/// Where the space goes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Storage {
    pub total_clips: i64,
    pub total_bytes: i64,
    pub by_game: Vec<Usage>,
    pub by_month: Vec<Usage>,
    pub largest: Vec<Clip>,
    /// Clips (not starred) older than each number of days.
    pub aged: Vec<AgeBucket>,
}

/// Clips that could be given the same game, and why.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameSuggestion {
    pub game: String,
    /// "folder" or "name".
    pub reason: String,
    pub clip_ids: Vec<i64>,
}

/// The time `days` days ago, in the same units as `created_at_ms`.
fn cutoff_ms(days: u32) -> i64 {
    now_ms() - i64::from(days) * 24 * 3600 * 1000
}

/// What the scanner needs to know about a file it has seen before.
#[derive(Debug, Clone)]
pub struct KnownFile {
    pub id: i64,
    pub size_bytes: u64,
    pub file_mtime_ms: i64,
    pub status: ClipStatus,
    /// Whether a thumbnail was made for it.
    pub has_thumb: bool,
}

impl Library {
    pub fn open(db_path: &Path, thumbs_dir: &Path) -> Result<Self> {
        std::fs::create_dir_all(thumbs_dir)?;
        Ok(Self {
            conn: Mutex::new(db::open(db_path)?),
            thumbs_dir: thumbs_dir.to_path_buf(),
            new_folders: Mutex::new(Vec::new()),
            importing: Mutex::new(Vec::new()),
            files: RwLock::new(()),
        })
    }

    /// Held while working with clips' files (a trim, a join, a delete), so that
    /// none of them is moved to its level's folder meanwhile.
    pub fn hold_files(&self) -> RwLockReadGuard<'_, ()> {
        self.files.read().unwrap_or_else(|e| e.into_inner())
    }

    /// The other side: None while anyone holds the files.
    pub(crate) fn try_move_files(&self) -> Option<RwLockWriteGuard<'_, ()>> {
        match self.files.try_write() {
            Ok(files) => Some(files),
            Err(TryLockError::Poisoned(e)) => Some(e.into_inner()),
            Err(TryLockError::WouldBlock) => None,
        }
    }

    pub fn thumbs_dir(&self) -> &Path {
        &self.thumbs_dir
    }

    /// Delete a thumbnail that was replaced, unless it is outside this library's
    /// folder: a copied database still points at the original's pictures.
    pub(crate) fn remove_thumbnail(&self, thumb: &Path) {
        if thumb.starts_with(&self.thumbs_dir) {
            let _ = std::fs::remove_file(thumb);
        }
    }

    /// Where a clip's thumbnail is stored.
    pub fn thumb_path(&self, clip_id: i64) -> PathBuf {
        self.thumbs_dir.join(format!("{clip_id}.jpg"))
    }

    /// A level's place on the demon list, if it is on it.
    pub(crate) fn aredl_rank(&self, level_id: i64) -> Option<i64> {
        self.conn()
            .query_row(concat!("SELECT ", aredl_rank_of!("?1")), params![level_id], |row| row.get(0))
            .ok()
            .flatten()
    }

    /// A level's name by its ID, from the levels kept here, else the demon list.
    pub(crate) fn gd_level_name(&self, level_id: i64) -> Option<String> {
        self.conn()
            .query_row(
                "SELECT COALESCE(
                     (SELECT level_name FROM gd_levels WHERE level_id = ?1 AND level_name <> ''),
                     (SELECT name FROM aredl_ranks WHERE level_id = ?1 AND name <> '' ORDER BY two_player LIMIT 1))",
                params![level_id],
                |row| row.get(0),
            )
            .ok()
            .flatten()
    }

    pub(crate) fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        // A panic while holding the lock cannot leave SQLite half-written,
        // so a poisoned lock is safe to keep using.
        self.conn.lock().unwrap_or_else(|e| e.into_inner())
    }

    // --- settings -----------------------------------------------------------

    pub(crate) fn setting(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn()
            .query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| {
                row.get(0)
            })
            .optional()?)
    }

    pub(crate) fn set_setting(&self, key: &str, value: &str) -> Result<()> {
        self.conn().execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn source_dir(&self) -> Result<Option<PathBuf>> {
        Ok(self.setting(SOURCE_DIR_KEY)?.map(PathBuf::from))
    }

    pub fn set_source_dir(&self, dir: &Path) -> Result<()> {
        self.set_setting(SOURCE_DIR_KEY, &dir.to_string_lossy())
    }

    /// Whether new clips are moved into a folder named after the game. On by default.
    pub fn sort_by_game(&self) -> Result<bool> {
        Ok(self.setting(SORT_BY_GAME_KEY)?.as_deref() != Some("false"))
    }

    pub fn set_sort_by_game(&self, enabled: bool) -> Result<()> {
        self.set_setting(SORT_BY_GAME_KEY, if enabled { "true" } else { "false" })
    }

    /// The system-wide hotkey that shows or hides the window. Empty means none.
    pub fn hotkey(&self) -> Result<String> {
        Ok(self.setting(HOTKEY_KEY)?.unwrap_or_else(|| DEFAULT_HOTKEY.to_string()))
    }

    pub fn set_hotkey(&self, hotkey: &str) -> Result<()> {
        self.set_setting(HOTKEY_KEY, hotkey.trim())
    }

    /// Whether on-screen popups ("Clip saved" and so on) are shown. On by default.
    /// Whether a sound plays when New Best opens. On by default.
    pub fn startup_sound(&self) -> Result<bool> {
        Ok(self.setting(STARTUP_SOUND_KEY)?.as_deref() != Some("false"))
    }

    pub fn set_startup_sound(&self, enabled: bool) -> Result<()> {
        self.set_setting(STARTUP_SOUND_KEY, if enabled { "true" } else { "false" })
    }

    /// Whether a streaming OBS gets the Game Capture while it is open. On unless turned off.
    pub fn stream_share(&self) -> Result<bool> {
        Ok(self.setting(STREAM_SHARE_KEY)?.as_deref() != Some("false"))
    }

    pub fn set_stream_share(&self, enabled: bool) -> Result<()> {
        self.set_setting(STREAM_SHARE_KEY, if enabled { "true" } else { "false" })
    }

    /// The sources switched off for a stream, still to be switched back on.
    pub fn stream_hidden(&self) -> Result<Option<crate::stream_share::Hidden>> {
        Ok(self.setting(STREAM_HIDDEN_KEY)?.and_then(|text| serde_json::from_str(&text).ok()))
    }

    pub fn set_stream_hidden(&self, hidden: Option<&crate::stream_share::Hidden>) -> Result<()> {
        // Nothing hidden is stored as text that reads back as None.
        self.set_setting(STREAM_HIDDEN_KEY, &serde_json::to_string(&hidden).unwrap_or_default())
    }

    pub fn popups_enabled(&self) -> Result<bool> {
        Ok(self.setting(POPUPS_KEY)?.as_deref() != Some("false"))
    }

    pub fn set_popups_enabled(&self, enabled: bool) -> Result<()> {
        self.set_setting(POPUPS_KEY, if enabled { "true" } else { "false" })
    }

    pub fn popup_options(&self) -> Result<PopupOptions> {
        Ok(self
            .setting(POPUP_OPTIONS_KEY)?
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default())
    }

    /// Save the popup options, keeping duration and volume within their limits.
    /// Returns what was stored.
    pub fn set_popup_options(&self, options: &PopupOptions) -> Result<PopupOptions> {
        let mut clean = options.clone();
        let (shortest, longest) = POPUP_DURATION_RANGE_MS;
        clean.duration_ms = clean.duration_ms.clamp(shortest, longest);
        clean.volume = clean.volume.min(100);
        let json = serde_json::to_string(&clean).expect("plain data is valid JSON");
        self.set_setting(POPUP_OPTIONS_KEY, &json)?;
        Ok(clean)
    }

    pub fn obs_settings(&self) -> Result<ObsSettings> {
        Ok(ObsSettings {
            port: self
                .setting(OBS_PORT_KEY)?
                .and_then(|p| p.parse().ok())
                .unwrap_or(crate::obs::DEFAULT_PORT),
            password: self.setting(OBS_PASSWORD_KEY)?.unwrap_or_default(),
            autostart: self.setting(OBS_AUTOSTART_KEY)?.as_deref() != Some("false"),
            own: self.setting(OBS_OWN_KEY)?.as_deref() == Some("true"),
        })
    }

    /// Whether how to record has ever been chosen.
    pub(crate) fn obs_chosen(&self) -> Result<bool> {
        Ok(self.setting(OBS_OWN_KEY)?.is_some())
    }

    pub fn set_obs_settings(&self, settings: &ObsSettings) -> Result<()> {
        self.set_setting(OBS_PORT_KEY, &settings.port.to_string())?;
        self.set_setting(OBS_PASSWORD_KEY, &settings.password)?;
        self.set_setting(OBS_AUTOSTART_KEY, if settings.autostart { "true" } else { "false" })?;
        self.set_setting(OBS_OWN_KEY, if settings.own { "true" } else { "false" })
    }

    // --- queries ------------------------------------------------------------

    /// Clips matching `query`. Missing files are left out.
    pub fn list(&self, query: &ClipQuery) -> Result<Vec<Clip>> {
        let column = match query.sort {
            SortKey::Date => "created_at_ms",
            SortKey::Name => "title COLLATE NOCASE",
            SortKey::Duration => "duration_ms",
            SortKey::Size => "size_bytes",
        };
        let direction = if query.ascending { "ASC" } else { "DESC" };
        let pattern = query
            .search
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(like_pattern);

        let prefix = query.folder.as_deref().map(dir_prefix);
        // The top of the library also holds the folders read besides it.
        let extra = self.extra_clips(query.folder.as_deref(), query.recursive)?;

        // A clip is directly inside a folder when its path starts with the
        // folder and has no further separator after that.
        let sql = format!(
            "SELECT {CLIP_COLUMNS} FROM {CLIP_FROM}
             WHERE status != 'missing' AND pending_delete = 0
               AND (?1 IS NULL OR title LIKE ?1 ESCAPE '\\' OR file_name LIKE ?1 ESCAPE '\\'
                    OR notes LIKE ?1 ESCAPE '\\'
                    OR EXISTS (SELECT 1 FROM auto_tags a WHERE a.clip_id = clips.id AND a.tag LIKE ?1 ESCAPE '\\'))
               AND (?2 IS NULL OR (
                    substr(path, 1, length(?2)) = ?2
                    AND (?3 OR instr(substr(path, length(?2) + 1), ?4) = 0))
                    OR {extra})
               AND (NOT ?5 OR gd_runs.clip_id IS NULL)
             ORDER BY {column} {direction}, id DESC"
        );
        let conn = self.conn();
        let mut stmt = conn.prepare(&sql)?;
        let clips = stmt
            .query_map(
                params![pattern, prefix, query.recursive, SEPARATOR.to_string(), query.outside_levels],
                clip_from_row,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(clips)
    }

    /// SQL that is true for the clips of the included folders that belong to
    /// a listing of `folder`: all of them at the top when `recursive`, else
    /// only the loose ones.
    fn extra_clips(&self, folder: Option<&str>, recursive: bool) -> Result<String> {
        if folder.is_none() || folder.map(PathBuf::from) != self.source_dir()? {
            return Ok("0".into());
        }
        let parts: Vec<String> = self
            .include_folders()?
            .into_iter()
            .filter(|i| recursive || i.loose_only)
            .map(|i| {
                let prefix = dir_prefix(&i.path).replace('\'', "''");
                let inside = format!("substr(path, 1, length('{prefix}')) = '{prefix}'");
                if i.loose_only {
                    format!("({inside} AND instr(substr(path, length('{prefix}') + 1), '{SEPARATOR}') = 0)")
                } else {
                    format!("({inside})")
                }
            })
            .collect();
        Ok(if parts.is_empty() { "0".into() } else { format!("({})", parts.join(" OR ")) })
    }

    /// The subfolders directly inside `parent` that contain clips (at any
    /// depth), sorted by name. `outside_levels` is as in `ClipQuery`: a folder
    /// holding only level clips is then left out.
    pub fn folders(&self, parent: &str, outside_levels: bool) -> Result<Vec<Folder>> {
        let prefix = dir_prefix(parent);
        let conn = self.conn();
        // Newest first, so the first clip seen in each folder supplies its cover.
        let mut stmt = conn.prepare(
            "SELECT path, thumb_path,
                    ?2 AND EXISTS (SELECT 1 FROM gd_runs r WHERE r.clip_id = clips.id)
             FROM clips
             WHERE status != 'missing' AND pending_delete = 0 AND substr(path, 1, length(?1)) = ?1
             ORDER BY created_at_ms DESC",
        )?;
        let rows = stmt.query_map(params![prefix, outside_levels], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?, row.get::<_, bool>(2)?))
        })?;

        // Folders with clips that are left out, which must not be shown as empty.
        let mut left_out: Vec<String> = Vec::new();
        let mut folders: Vec<Folder> = Vec::new();
        for row in rows {
            let (path, thumb_path, leave_out) = row?;
            let rest = &path[prefix.len()..];
            let Some((name, _)) = rest.split_once(SEPARATOR) else {
                continue; // directly inside `parent`, not in a subfolder
            };
            if leave_out {
                left_out.push(name.to_lowercase());
                continue;
            }
            match folders.iter_mut().find(|f| f.name == name) {
                Some(folder) => {
                    folder.clip_count += 1;
                    if folder.thumbs.len() < MAX_FOLDER_THUMBS {
                        folder.thumbs.extend(thumb_path);
                    }
                }
                None => folders.push(Folder {
                    path: format!("{prefix}{name}"),
                    name: name.to_string(),
                    clip_count: 1,
                    thumbs: thumb_path.into_iter().collect(),
                }),
            }
        }
        // Folders made in New Best this session are shown while still empty.
        let new_folders = self.new_folders.lock().unwrap_or_else(|e| e.into_inner());
        for dir in new_folders.iter().filter(|d| d.parent() == Some(Path::new(parent)) && d.is_dir()) {
            let name = dir.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let hidden = left_out.contains(&name.to_lowercase());
            if !name.is_empty() && !hidden && !folders.iter().any(|f| f.name.eq_ignore_ascii_case(&name)) {
                folders.push(Folder { path: format!("{prefix}{name}"), name, clip_count: 0, thumbs: Vec::new() });
            }
        }
        drop(stmt);
        drop(conn);
        if self.source_dir()?.is_some_and(|root| root == Path::new(parent)) {
            for include in self.include_folders()?.into_iter().filter(|i| !i.loose_only) {
                let inside = self.list(&ClipQuery { folder: Some(include.path.clone()), recursive: true, outside_levels, ..ClipQuery::default() })?;
                let name = Path::new(&include.path).file_name().map(|n| n.to_string_lossy().into_owned());
                if let (Some(name), false) = (name, inside.is_empty()) {
                    let thumbs = inside.iter().filter_map(|c| c.thumb_path.clone()).take(MAX_FOLDER_THUMBS).collect();
                    folders.push(Folder { path: include.path, name, clip_count: inside.len(), thumbs });
                }
            }
        }
        folders.sort_by_key(|f| f.name.to_lowercase());
        Ok(folders)
    }

    pub fn get(&self, id: i64) -> Result<Option<Clip>> {
        let sql = format!("SELECT {CLIP_COLUMNS} FROM {CLIP_FROM} WHERE id = ?1");
        Ok(self.conn().query_row(&sql, [id], clip_from_row).optional()?)
    }

    // --- Geometry Dash ---------------------------------------------------------

    /// Fill in the difficulty of levels saved without one, by level ID (so not
    /// the name-only levels, whose IDs are negative). `known`
    /// is only asked for when there is something to fill in.
    pub fn fill_gd_difficulties(&self, known: impl FnOnce() -> Vec<GdLevel>) -> Result<()> {
        let blank = |conn: &Connection| {
            conn.query_row("SELECT EXISTS(SELECT 1 FROM gd_levels WHERE difficulty = '' AND level_id > 0)", [], |row| row.get::<_, bool>(0))
        };
        if !blank(&self.conn())? {
            return Ok(());
        }
        let known = known();
        let conn = self.conn();
        for level in known.iter().filter(|l| !l.difficulty.is_empty()) {
            conn.execute(
                "UPDATE gd_levels SET difficulty = ?2 WHERE level_id = ?1 AND difficulty = ''",
                params![level.level_id, level.difficulty],
            )?;
        }
        Ok(())
    }

    /// Whether the demon list should be fetched: there is a level it could rank,
    /// and the saved list is older than `max_age_ms` (or there is none).
    pub(crate) fn aredl_is_stale(&self, now_ms: i64, max_age_ms: i64) -> Result<bool> {
        let has_levels: bool =
            self.conn().query_row("SELECT EXISTS(SELECT 1 FROM gd_levels WHERE level_id > 0)", [], |row| row.get(0))?;
        if !has_levels {
            return Ok(false);
        }
        let fetched_ms = self.setting(AREDL_FETCHED_MS)?.and_then(|v| v.parse::<i64>().ok());
        // A time in the future means the clock moved: fetch again.
        Ok(fetched_ms.is_none_or(|at| !(0..max_age_ms).contains(&(now_ms - at))))
    }

    /// Replace the saved demon list.
    pub(crate) fn set_aredl_ranks(&self, entries: &[crate::aredl::Entry], now_ms: i64) -> Result<()> {
        {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            tx.execute("DELETE FROM aredl_ranks", [])?;
            for e in entries {
                tx.execute(
                    "INSERT OR REPLACE INTO aredl_ranks (level_id, two_player, rank, name) VALUES (?1, ?2, ?3, ?4)",
                    params![e.level_id, e.two_player, e.rank, e.name],
                )?;
            }
            tx.commit()?;
        }
        self.set_setting(AREDL_FETCHED_MS, &now_ms.to_string())
    }

    /// Every level with clips or progress entered by hand, newest played first, plus the GD clips that are
    /// not linked to a level yet.
    pub fn gd_overview(&self) -> Result<GdOverview> {
        self.overview(true)
    }

    /// The same as the clips and entries alone have it, without recorded runs.
    pub(crate) fn gd_overview_clips(&self) -> Result<GdOverview> {
        self.overview(false)
    }

    fn overview(&self, with_runs: bool) -> Result<GdOverview> {
        let conn = self.conn();
        let bests = if with_runs { crate::gd_plays::own_bests(&conn)? } else { Default::default() };
        let live = "c.status != 'missing' AND c.pending_delete = 0";
        let dated = dated_sql!();
        let mut stmt = conn.prepare(&format!(
            "SELECT l.level_id, l.level_name, l.creator, l.stars, l.level_length, l.difficulty,
                    COUNT(c.id),
                    NULLIF(MAX(COALESCE(MAX(CASE WHEN r.practice = 0 AND r.start_pos = 0 AND r.noclip = 0 AND COALESCE(r.start_percent, 0) = 0 THEN
                             CASE WHEN r.result = 'completed' THEN 100 ELSE r.end_percent END END), -1), COALESCE(l.own_best, -1)), -1),
                    COALESCE(SUM(r.result = 'completed' AND r.practice = 0 AND r.start_pos = 0 AND r.noclip = 0
                                 AND COALESCE(r.start_percent, 0) = 0), 0),
                    COALESCE(MAX(c.created_at_ms), l.own_ms, NULLIF(l.last_played_ms, 0), 0),
                    (SELECT c2.thumb_path FROM gd_runs r2 JOIN clips c2 ON c2.id = r2.clip_id
                      WHERE r2.level_id = l.level_id AND c2.status != 'missing' AND c2.pending_delete = 0
                      ORDER BY c2.created_at_ms DESC LIMIT 1),
                    l.challenge,
                    {},
                    l.own_best, l.own_ms, l.working,
                    l.beaten_date,
                    strftime('%Y-%m-%d', MIN(CASE WHEN {dated} AND r.result = 'completed' AND r.practice = 0 AND r.start_pos = 0 AND r.noclip = 0
                                 AND COALESCE(r.start_percent, 0) = 0 THEN c.created_at_ms END) / 1000, 'unixepoch', 'localtime'),
                    strftime('%Y-%m-%d', l.own_ms / 1000, 'unixepoch', 'localtime'),
                    COALESCE(MAX(CASE WHEN {dated} THEN c.created_at_ms END), l.own_ms),
                    l.rating, l.youtube,
                    (SELECT MIN(position) FROM gd_todo t WHERE t.level_id = l.level_id) AS todo,
                    l.level_favorite,
                    EXISTS(SELECT 1 FROM gd_seen s WHERE s.level_id = l.level_id AND s.answer = 1) AS added,
                    l.thoughts,
                    l.removed,
                    l.cleaned
             FROM gd_levels l
             LEFT JOIN (gd_shown r JOIN clips c ON c.id = r.clip_id AND {live}) ON r.level_id = l.level_id
             GROUP BY l.level_id
             HAVING COUNT(c.id) > 0 OR l.own_best IS NOT NULL OR todo IS NOT NULL OR l.rating IS NOT NULL OR l.youtube <> '' OR l.thoughts <> '' OR l.working = 1 OR added OR l.cleaned = 1
             ORDER BY COALESCE(MAX(c.created_at_ms), l.own_ms, NULLIF(l.last_played_ms, 0), 0) DESC, l.level_name COLLATE NOCASE",
            aredl_rank_of!("l.level_id")
        ))?;
        let mut rows = stmt
            .query_map([], |row| {
                let todo: Option<i64> = row.get(22)?;
                let best_percent: Option<i64> = row.get(7)?;
                let own_best: Option<i64> = row.get(13)?;
                let by_hand: Option<String> = row.get(16)?;
                // A level entered as beaten was beaten before any clip added since,
                // so only its own day counts.
                let found: Option<String> = row.get(if own_best == Some(100) { 18 } else { 17 })?;
                let beaten = best_percent == Some(100);
                let summary = GdLevelSummary {
                    beaten_by_hand: by_hand.is_some(),
                    beaten_date: by_hand.or(found).filter(|d| beaten && !d.is_empty()),
                    level: GdLevel {
                        level_id: row.get(0)?,
                        name: row.get(1)?,
                        creator: row.get(2)?,
                        stars: row.get(3)?,
                        length: row.get(4)?,
                        difficulty: row.get(5)?,
                        challenge: row.get(11)?,
                        aredl_rank: row.get(12)?,
                    },
                    clips: row.get(6)?,
                    best_percent,
                    completions: row.get(8)?,
                    latest_ms: row.get(9)?,
                    cover: row.get(10)?,
                    own_best,
                    own_ms: row.get(14)?,
                    working_chosen: row.get(15)?,
                    working: row.get::<_, Option<bool>>(15)?.unwrap_or(row.get::<_, Option<i64>>(7)?.is_some()),
                    played_ms: row.get(19)?,
                    rating: row.get(20)?,
                    youtube: row.get(21)?,
                    thoughts: row.get(25)?,
                    favorite: row.get(23)?,
                };
                // Taken off the list: not listed, whatever else is kept of it.
                // A level whose clips were cleaned up stays listed.
                let added = row.get::<_, bool>(24)? || row.get::<_, bool>(27)?;
                Ok((todo, added, row.get::<_, bool>(26)?, summary))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        // A run from 0 counts for the level whether or not it was clipped.
        for (.., summary) in &mut rows {
            let level = &summary.level;
            let key = match level.level_id {
                id if id > 0 => (id, String::new()),
                _ if !level.creator.is_empty() => (0, level.name.to_ascii_lowercase()),
                _ => continue,
            };
            let Some(best) = bests.get(&key) else { continue };
            summary.working = summary.working_chosen.unwrap_or(true);
            summary.best_percent = summary.best_percent.max(Some(best.percent));
            if let Some(ms) = best.beaten_ms.filter(|_| !summary.beaten_by_hand && summary.beaten_date.is_none()) {
                summary.beaten_date = crate::gd_plays::local_day(&conn, ms)?;
            }
        }
        // Off the list is not "In progress": its page offers to add it again.
        for (_, _, removed, summary) in &mut rows {
            summary.working &= !*removed;
        }
        let mut todo: Vec<_> = rows.iter().filter(|(at, .., l)| at.is_some() && !l.beaten()).collect();
        todo.sort_by_key(|(at, ..)| *at);
        let todo = todo.into_iter().map(|(.., l)| l.clone()).collect();
        // Without a clip or an entry there is no progress to list, unless it was
        // marked as in progress or added when offered.
        let (levels, others): (Vec<_>, Vec<_>) = rows
            .into_iter()
            .map(|(_, added, removed, l)| (added, removed, l))
            .partition(|(added, removed, l)| !*removed && (*added || l.clips > 0 || l.own_best.is_some() || l.working_chosen == Some(true)));
        let (levels, others) = (levels.into_iter().map(|(.., l)| l).collect(), others.into_iter().map(|(.., l)| l).collect());
        let (unlinked, unlinked_cover) = conn.query_row(
            &format!(
                "SELECT COUNT(*),
                        (SELECT c2.thumb_path FROM clips c2 LEFT JOIN gd_runs r2 ON r2.clip_id = c2.id
                          WHERE r2.clip_id IS NULL AND c2.id NOT IN (SELECT clip_id FROM gd_level_videos) AND c2.game = ?1 AND c2.status != 'missing' AND c2.pending_delete = 0
                          ORDER BY c2.created_at_ms DESC LIMIT 1)
                 FROM clips c LEFT JOIN gd_runs r ON r.clip_id = c.id
                 WHERE r.clip_id IS NULL AND c.id NOT IN (SELECT clip_id FROM gd_level_videos) AND c.game = ?1 AND {live}"
            ),
            [crate::gd::GAME_NAME],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok(GdOverview { levels, todo, others, unlinked, unlinked_cover })
    }

    /// The clips of one level, or with None the GD clips not linked to a level.
    /// Newest first.
    pub fn gd_level_clips(&self, level_id: Option<i64>) -> Result<Vec<Clip>> {
        let (filter, value): (&str, rusqlite::types::Value) = match level_id {
            Some(id) => ("gd_runs.level_id = ?1", id.into()),
            None => (
                "gd_runs.clip_id IS NULL AND clips.id NOT IN (SELECT clip_id FROM gd_level_videos) AND game = ?1",
                crate::gd::GAME_NAME.to_string().into(),
            ),
        };
        let sql = format!(
            "SELECT {CLIP_COLUMNS} FROM {CLIP_FROM}
             WHERE status != 'missing' AND pending_delete = 0 AND {filter}
             ORDER BY created_at_ms DESC, id DESC"
        );
        let conn = self.conn();
        let mut stmt = conn.prepare(&sql)?;
        let clips = stmt
            .query_map([value], clip_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(clips)
    }

    /// Clips with no game and no level: some may be Geometry Dash's.
    pub(crate) fn clips_without_game(&self) -> Result<Vec<Clip>> {
        let sql = format!(
            "SELECT {CLIP_COLUMNS} FROM {CLIP_FROM}
             WHERE status != 'missing' AND pending_delete = 0 AND (game IS NULL OR game = '')
               AND gd_runs.clip_id IS NULL AND clips.id NOT IN (SELECT clip_id FROM gd_level_videos)"
        );
        let conn = self.conn();
        let mut stmt = conn.prepare(&sql)?;
        let clips = stmt.query_map([], clip_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(clips)
    }

    /// Every level in the library (name-only levels from the importer included).
    pub fn gd_levels(&self) -> Result<Vec<GdLevel>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            concat!(
                "SELECT level_id, level_name, creator, stars, level_length, difficulty, challenge, ",
                aredl_rank_of!("gd_levels.level_id"),
                " FROM gd_levels ORDER BY level_name COLLATE NOCASE"
            ),
        )?;
        let levels = stmt
            .query_map([], |row| {
                Ok(GdLevel {
                    level_id: row.get(0)?,
                    name: row.get(1)?,
                    creator: row.get(2)?,
                    stars: row.get(3)?,
                    length: row.get(4)?,
                    difficulty: row.get(5)?,
                    challenge: row.get(6)?,
                    aredl_rank: row.get(7)?,
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(levels)
    }

    /// Link clips chosen in the importer, all at once. A level with an ID of 0
    /// or less is unconfirmed and linked by name only (never guessed to be one
    /// of the real levels of that name): to the library's name-only level, else to a new name-only level (negative ID) that becomes
    /// the real level once it is played with the mod. Clips that are gone or
    /// already linked are skipped.
    pub fn link_gd_clips(&self, links: &[crate::gd_import::GdLink]) -> Result<usize> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let mut linked = 0;
        for link in links {
            let created: Option<i64> = tx
                .query_row(
                    "SELECT created_at_ms FROM clips LEFT JOIN gd_runs ON gd_runs.clip_id = clips.id
                     WHERE clips.id = ?1 AND gd_runs.clip_id IS NULL
                       AND clips.id NOT IN (SELECT clip_id FROM gd_level_videos)",
                    [link.clip_id],
                    |row| row.get(0),
                )
                .optional()?;
            let Some(created) = created else { continue };
            let level = resolve_level(&tx, &link.level)?;
            if link.level.challenge {
                set_challenge(&tx, level.level_id, true)?;
            }
            set_removed(&tx, level.level_id, false)?;
            let run = GdRun {
                level,
                attempt: None,
                start_percent: link.start_percent,
                end_percent: link.end_percent,
                practice: false,
                start_pos: link.start_percent.is_some_and(|s| s > 0),
                result: (link.end_percent == Some(100)).then(|| "completed".to_string()),
                new_best: false,
                noclip: link.noclip,
                by_hand: false,
            };
            write_gd_run(&tx, link.clip_id, &run, created)?;
            // One suggested while it had no game is Geometry Dash's now.
            tx.execute(
                "UPDATE clips SET game = ?2 WHERE id = ?1 AND (game IS NULL OR game = '')",
                params![link.clip_id, crate::gd::GAME_NAME],
            )?;
            linked += 1;
        }
        tx.commit()?;
        Ok(linked)
    }

    /// Turn a name-only level into the real level the player picked for it.
    pub fn confirm_gd_level(&self, name_only_id: i64, level: &GdLevel) -> Result<()> {
        if name_only_id >= 0 || level.level_id <= 0 {
            return Ok(());
        }
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let clips = tx
            .prepare("SELECT clip_id FROM gd_runs WHERE level_id = ?1")?
            .query_map([name_only_id], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        // A name-only level with a creator is a copy the mod saw: keep sending it here.
        let copy = level_row(&tx, name_only_id)?.is_some_and(|l| !l.creator.is_empty());
        let target = move_runs(&tx, &clips, level, copy)?;
        tx.execute("UPDATE gd_level_videos SET level_id = ?2 WHERE level_id = ?1", params![name_only_id, target.level_id])?;
        set_removed(&tx, target.level_id, false)?;
        tx.commit()?;
        Ok(())
    }

    /// Put clips under another level, whatever they were linked to. With
    /// `remember`, the level they come from is a copy of it: all its clips move,
    /// now and whenever the mod sees it again.
    pub fn set_gd_level(&self, clip_ids: &[i64], level: &GdLevel, remember: bool) -> Result<i64> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let target = move_runs(&tx, clip_ids, level, remember)?;
        set_challenge(&tx, target.level_id, level.challenge)?;
        set_removed(&tx, target.level_id, false)?;
        tx.commit()?;
        Ok(target.level_id)
    }

    /// Keep the game's own best from before a captured run; see `auto_tags`.
    pub fn set_gd_best_before(&self, clip_id: i64, best: Option<i64>) -> Result<()> {
        self.conn().execute("UPDATE gd_runs SET best_before = ?2 WHERE clip_id = ?1", params![clip_id, best])?;
        Ok(())
    }

    /// Mark or unmark runs as made with noclip.
    pub fn set_gd_noclip(&self, clip_ids: &[i64], on: bool) -> Result<()> {
        self.mark_gd_runs(
            &[
                "UPDATE gd_runs SET noclip = ?2 WHERE clip_id = ?1",
                "UPDATE gd_plays SET noclip = ?2 WHERE start_ms IN (SELECT play_ms FROM gd_runs WHERE clip_id = ?1)",
            ],
            clip_ids,
            on,
        )
    }

    /// The same for practice. The player's choice wins over what the mod said.
    pub fn set_gd_practice(&self, clip_ids: &[i64], on: bool) -> Result<()> {
        self.mark_gd_runs(
            &[
                "UPDATE gd_runs SET hand_practice = ?2 WHERE clip_id = ?1",
                "UPDATE gd_plays SET practice = ?2 WHERE start_ms IN (SELECT play_ms FROM gd_runs WHERE clip_id = ?1)",
            ],
            clip_ids,
            on,
        )
    }

    /// A mark is made on the clip and on its recorded run, so it holds after the
    /// clip is deleted.
    fn mark_gd_runs(&self, updates: &[&str], clip_ids: &[i64], on: bool) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        for &clip in clip_ids {
            for update in updates {
                tx.execute(update, params![clip, on])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Set the part of its level a run shows by hand, or with None go back to
    /// what was read automatically. Renames a clip still named
    /// after its run.
    pub fn set_gd_percent(&self, clip_id: i64, percent: Option<(i64, i64)>) -> Result<()> {
        if percent.is_some_and(|(start, end)| start < 0 || end > 100 || start >= end) {
            return Err(crate::Error::GdProgress("Percentages go from 0 to 100, and \"To\" is after \"From\".".into()));
        }
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        // The level's name and the run as a title words it.
        let words = |tx: &rusqlite::Transaction| -> Result<Option<(String, Option<String>)>> {
            let sql = concat!(
                "SELECT gd_levels.level_name, ",
                run_label_sql!(),
                " FROM gd_shown AS gd_runs JOIN gd_levels USING (level_id) WHERE clip_id = ?1"
            );
            Ok(tx.query_row(sql, [clip_id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
        };
        let before = words(&tx)?;
        let (start, end) = percent.unzip();
        if tx.execute("UPDATE gd_runs SET hand_start = ?2, hand_end = ?3 WHERE clip_id = ?1", params![clip_id, start, end])? == 0 {
            return Err(crate::Error::GdProgress("Set this clip's level first.".into()));
        }
        if let (Some((level, Some(before))), Some((_, Some(after)))) = (before, words(&tx)?) {
            // A run on a copy is named after the copy ("Level Startpos 16-72%"),
            // so only the percentages at the end are replaced.
            tx.execute(
                "UPDATE clips SET title = substr(title, 1, length(title) - length(?2)) || ?3
                 WHERE id = ?1 AND substr(title, -length(?2) - 1) = ' ' || ?2
                   AND instr(lower(title), lower(?4)) > 0",
                params![clip_id, before, after, level],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Put a copy's clips back where they were before it was linked to a
    /// level. Clips given another level, percentages or a noclip mark since
    /// stay as they are now.
    pub(crate) fn restore_gd_copy(&self, level_id: i64, source_id: i64, name: &str) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let moved = tx
            .prepare(
                "SELECT m.clip_id, m.source_id, m.start_pos, m.local_copy, m.game_set, m.had_completion, m.had_run
                 FROM gd_moved m JOIN gd_runs r ON r.clip_id = m.clip_id JOIN gd_levels l ON l.level_id = m.source_id
                 WHERE m.target_id = ?1 AND r.level_id = ?1 AND r.noclip = m.noclip
                   AND r.hand_start IS m.hand_start AND r.hand_end IS m.hand_end
                   AND r.hand_practice IS m.hand_practice
                   AND CASE WHEN ?2 > 0 THEN l.level_id = ?2
                            ELSE l.level_id < 0 AND l.creator != '' AND l.level_name = ?3 COLLATE NOCASE END",
            )?
            .query_map(params![level_id, source_id, name], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, bool>(2)?, r.get::<_, bool>(3)?,
                    r.get::<_, bool>(4)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (clip, source, start_pos, local_copy, game_set) in moved {
            tx.execute(
                "UPDATE gd_runs SET level_id = ?2, start_pos = ?3, local_copy = ?4 WHERE clip_id = ?1",
                params![clip, source, start_pos, local_copy],
            )?;
            if game_set {
                tx.execute("UPDATE clips SET game = NULL WHERE id = ?1 AND game = ?2", params![clip, crate::gd::GAME_NAME])?;
            }
            tx.execute("DELETE FROM gd_moved WHERE clip_id = ?1", [clip])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Enter progress on a level by hand (100 is beaten), adding the level if
    /// needed. Only real levels: one known by name could be any of that name.
    pub fn set_gd_progress(&self, level: &GdLevel, best: i64, date_ms: Option<i64>) -> Result<()> {
        if level.level_id <= 0 || !(1..=100).contains(&best) {
            return Err(crate::Error::GdProgress("Progress is 1 to 100% on a confirmed level.".into()));
        }
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        upsert_gd_level(&tx, level, 0)?;
        tx.execute(
            "UPDATE gd_levels SET own_best = ?2, own_ms = ?3,
                beaten_date = CASE WHEN ?2 = 100 THEN beaten_date END
             WHERE level_id = ?1",
            params![level.level_id, best, date_ms],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Set the day a level was beaten by hand: a year, month or day, "" for no
    /// date, or None to go by the clips or the entry again.
    pub fn set_gd_beaten_date(&self, level_id: i64, date: Option<&str>) -> Result<()> {
        if date.is_some_and(|d| !d.is_empty() && !is_rough_date(d)) {
            return Err(crate::Error::GdProgress("That isn't a date.".into()));
        }
        self.conn()
            .execute("UPDATE gd_levels SET beaten_date = ?2 WHERE level_id = ?1", params![level_id, date])?;
        Ok(())
    }

    /// Of `beaten` (from the game), those the library doesn't show as beaten,
    /// with names it knows filled in.
    pub fn gd_beaten_elsewhere(&self, mut beaten: Vec<GdLevel>) -> Result<Vec<GdLevel>> {
        let done: std::collections::HashSet<i64> = self
            .gd_overview()?
            .levels
            .into_iter()
            .filter(GdLevelSummary::beaten)
            .map(|l| l.level.level_id)
            .collect();
        beaten.retain(|l| !done.contains(&l.level_id));
        for level in beaten.iter_mut().filter(|l| l.name.is_empty()) {
            level.name = self.gd_level_name(level.level_id).unwrap_or_default();
        }
        Ok(beaten)
    }

    /// Take back what was entered by hand. Clips keep the level listed; a level
    /// that was only ever entered by hand is forgotten.
    pub fn clear_gd_progress(&self, level_id: i64) -> Result<()> {
        let conn = self.conn();
        conn.execute("UPDATE gd_levels SET own_best = NULL, own_ms = NULL, beaten_date = NULL WHERE level_id = ?1", [level_id])?;
        forget_unused_level(&conn, level_id)
    }

    pub fn set_gd_favorite(&self, level_id: i64, on: bool) -> Result<()> {
        self.conn().execute("UPDATE gd_levels SET level_favorite = ?2 WHERE level_id = ?1", params![level_id, on])?;
        Ok(())
    }

    /// Take a level off the list, or put it back. Only the list: its runs,
    /// clips, deaths and everything chosen for it stay.
    pub fn set_gd_removed(&self, level_id: i64, removed: bool) -> Result<()> {
        set_removed(&self.conn(), level_id, removed)
    }

    /// Choose "Working on" or "For fun" for a level, or with None go back to
    /// going by its runs.
    pub fn set_gd_working(&self, level_id: i64, on: Option<bool>) -> Result<()> {
        let conn = self.conn();
        conn.execute("UPDATE gd_levels SET working = ?2 WHERE level_id = ?1", params![level_id, on])?;
        // Choosing a tab for a level that was taken off the list adds it again.
        if on.is_some() {
            set_removed(&conn, level_id, false)?;
        }
        Ok(())
    }

    /// Mark a level as in progress or not from inside the game, adding it to
    /// the library if it has no page yet.
    pub fn mark_gd_working(&self, level: &GdLevel, on: bool) -> Result<()> {
        if level.level_id <= 0 {
            return Ok(());
        }
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        upsert_gd_level(&tx, level, 0)?;
        tx.execute("UPDATE gd_levels SET working = ?2 WHERE level_id = ?1", params![level.level_id, on])?;
        if on {
            set_removed(&tx, level.level_id, false)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn set_gd_challenge(&self, level_id: i64, on: bool) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        set_challenge(&tx, level_id, on)?;
        tx.commit()?;
        Ok(())
    }

    /// Link a clip to a level (adding or updating the level) and record a run
    /// the mod saw. A copy the player pointed elsewhere goes to that level.
    /// Returns the level it was filed under.
    pub fn set_gd_run(&self, clip_id: i64, run: &GdRun, played_ms: i64) -> Result<GdLevel> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let mut run = run.clone();
        // Where it would be filed if it weren't a linked copy.
        let mut copy_of = None;
        if let Some(target) = alias_of(&tx, &run.level)? {
            let source = if run.level.level_id <= 0 { local_copy(&tx, &run.level)? } else { run.level.clone() };
            upsert_gd_level(&tx, &source, 0)?;
            copy_of = Some((source.level_id, run.start_pos));
            run.level = target;
            run.start_pos = true; // a copy never completes the real level
        } else if run.level.level_id <= 0 {
            // The game gives every local copy ID 0: tell them apart by name and creator.
            run.level = local_copy(&tx, &run.level)?;
        }
        write_gd_run(&tx, clip_id, &run, played_ms)?;
        tx.execute("DELETE FROM gd_moved WHERE clip_id = ?1", [clip_id])?;
        if let Some((source, start_pos)) = copy_of {
            tx.execute(
                "INSERT INTO gd_moved SELECT clip_id, level_id, ?2, ?3, 0, hand_start, hand_end, noclip, 0, 0, 0, hand_practice
                 FROM gd_runs WHERE clip_id = ?1",
                params![clip_id, source, start_pos],
            )?;
        }
        absorb_name_only(&tx, &run.level)?;
        tx.commit()?;
        Ok(run.level)
    }

    /// Remember a folder made in New Best, so it shows while it is empty.
    pub fn add_new_folder(&self, path: &Path) {
        self.new_folders.lock().unwrap_or_else(|e| e.into_inner()).push(path.to_path_buf());
    }

    // --- games ---------------------------------------------------------------

    /// The game name for a program, or None if it is not a game. The first
    /// answer for each program is remembered, so a later rename sticks.
    pub fn game_for_exe(&self, exe: &str) -> Result<Option<String>> {
        self.game_for_app(exe, None)
    }

    /// Like `game_for_exe`, and also remembers where the program lives (so its icon can be shown).
    pub fn game_for_app(&self, exe: &str, path: Option<&str>) -> Result<Option<String>> {
        let key = exe.to_lowercase();
        let conn = self.conn();
        let stored: Option<String> = conn
            .query_row("SELECT name FROM games WHERE exe = ?1", [&key], |row| row.get(0))
            .optional()?;
        if stored.is_some() {
            if let Some(path) = path.filter(|p| !p.is_empty()) {
                conn.execute("UPDATE games SET exe_path = ?2 WHERE exe = ?1", params![key, path])?;
            }
            return Ok(stored);
        }
        let Some(name) = crate::games::default_game_name(exe) else {
            return Ok(None);
        };
        conn.execute(
            "INSERT INTO games (exe, name, exe_path) VALUES (?1, ?2, ?3)",
            params![key, name, path.filter(|p| !p.is_empty())],
        )?;
        Ok(Some(name))
    }

    /// Every program New Best knows a game for, with where it lives when known.
    pub fn game_programs(&self) -> Result<Vec<GameProgram>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT name, exe, exe_path FROM games ORDER BY name COLLATE NOCASE")?;
        let rows = stmt
            .query_map([], |row| Ok(GameProgram { game: row.get(0)?, exe: row.get(1)?, path: row.get(2)? }))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows)
    }

    /// Tell New Best that a program belongs to a game: new clips made while it is in
    /// front are sorted into that game, and its icon can be shown.
    pub fn link_program(&self, game: &str, path: &str) -> Result<()> {
        let exe = Path::new(path)
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if exe.is_empty() {
            return Ok(());
        }
        self.conn().execute(
            "INSERT INTO games (exe, name, exe_path) VALUES (?1, ?2, ?3)
             ON CONFLICT(exe) DO UPDATE SET name = excluded.name, exe_path = excluded.exe_path",
            params![exe, game, path],
        )?;
        Ok(())
    }

    pub fn set_game(&self, id: i64, game: Option<&str>) -> Result<()> {
        self.conn()
            .execute("UPDATE clips SET game = ?2, game_by_hand = 1 WHERE id = ?1", params![id, game])?;
        Ok(())
    }

    /// Give a copy of a clip what its run doesn't carry: the hidden hand-added
    /// tags, the game's previous best and which recorded run it shows. Call once the copy has its run.
    pub(crate) fn copy_hidden(&self, from: i64, to: i64) -> Result<()> {
        let conn = self.conn();
        conn.execute(
            "UPDATE gd_runs SET (best_before, play_ms) = (SELECT best_before, play_ms FROM gd_runs WHERE clip_id = ?1)
             WHERE clip_id = ?2",
            params![from, to],
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO clip_tags (clip_id, tag_id) SELECT ?2, tag_id FROM clip_tags WHERE clip_id = ?1",
            params![from, to],
        )?;
        Ok(())
    }

    pub fn set_reviewed(&self, id: i64, reviewed: bool) -> Result<()> {
        self.conn()
            .execute("UPDATE clips SET reviewed = ?2 WHERE id = ?1", params![id, reviewed as i64])?;
        Ok(())
    }

    /// Mark every clip as not yet reviewed, so cleanup rounds can pick them again.
    pub fn reset_reviewed(&self) -> Result<()> {
        self.conn().execute("UPDATE clips SET reviewed = 0", [])?;
        Ok(())
    }

    /// How many clips a cleanup round can still pick from: not starred, not reviewed, not a
    /// completion, and no tag from before tags were automatic.
    pub fn cleanup_remaining(&self) -> Result<usize> {
        self.cleanup_remaining_older(None)
    }

    /// Like `cleanup_remaining`, but only clips recorded more than `days` days ago.
    pub fn cleanup_remaining_older(&self, days: Option<u32>) -> Result<usize> {
        let n: i64 = self.conn().query_row(
            concat!("SELECT COUNT(*) FROM clips
             WHERE status != 'missing' AND pending_delete = 0 AND favorite = 0 AND reviewed = 0
               AND ", untouched_sql!(), "
               AND (?1 IS NULL OR created_at_ms < ?1)"),
            [days.map(cutoff_ms)],
            |row| row.get(0),
        )?;
        Ok(n as usize)
    }

    /// How many clips a cleanup round can pick from, and how many bytes they take up.
    pub fn cleanup_pool(&self, days: Option<u32>) -> Result<(usize, i64)> {
        let (n, bytes): (i64, i64) = self.conn().query_row(
            concat!("SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM clips
             WHERE status != 'missing' AND pending_delete = 0 AND favorite = 0 AND reviewed = 0
               AND ", untouched_sql!(), "
               AND (?1 IS NULL OR created_at_ms < ?1)"),
            [days.map(cutoff_ms)],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        Ok((n as usize, bytes))
    }

    /// Up to `count` random clips for a cleanup round: not starred, not reviewed.
    pub fn cleanup_batch(&self, count: usize) -> Result<Vec<Clip>> {
        self.cleanup_batch_older(count, None)
    }

    /// Like `cleanup_batch`, but only clips recorded more than `days` days ago.
    pub fn cleanup_batch_older(&self, count: usize, days: Option<u32>) -> Result<Vec<Clip>> {
        let sql = format!(
            "SELECT {CLIP_COLUMNS} FROM {CLIP_FROM}
             WHERE status != 'missing' AND pending_delete = 0 AND favorite = 0 AND reviewed = 0
               AND {}
               AND (?2 IS NULL OR created_at_ms < ?2)
             ORDER BY RANDOM() LIMIT ?1",
            untouched_sql!()
        );
        let conn = self.conn();
        let mut stmt = conn.prepare(&sql)?;
        let clips = stmt
            .query_map(params![count as i64, days.map(cutoff_ms)], clip_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(clips)
    }

    pub fn set_notes(&self, id: i64, notes: &str) -> Result<()> {
        // A note stays short: anything past the limit is cut off.
        let notes: String = notes.trim().chars().take(MAX_NOTE_CHARS).collect();
        self.conn()
            .execute("UPDATE clips SET notes = ?2 WHERE id = ?1", params![id, notes])?;
        Ok(())
    }

    /// How much space the library takes, broken down several ways.
    pub fn storage_overview(&self) -> Result<Storage> {
        let conn = self.conn();
        let live = "status != 'missing' AND pending_delete = 0";
        let (total_clips, total_bytes): (i64, i64) = conn.query_row(
            &format!("SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM clips WHERE {live}"),
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        let by_game = conn
            .prepare(&format!(
                "SELECT game, COUNT(*), COALESCE(SUM(size_bytes), 0) FROM clips WHERE {live}
                 GROUP BY game ORDER BY SUM(size_bytes) DESC"
            ))?
            .query_map([], |row| Ok(Usage { name: row.get(0)?, clips: row.get(1)?, bytes: row.get(2)? }))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let by_month = conn
            .prepare(&format!(
                "SELECT strftime('%Y-%m', created_at_ms / 1000, 'unixepoch', 'localtime') AS m,
                        COUNT(*), COALESCE(SUM(size_bytes), 0)
                 FROM clips WHERE {live} GROUP BY m ORDER BY m DESC"
            ))?
            .query_map([], |row| Ok(Usage { name: row.get(0)?, clips: row.get(1)?, bytes: row.get(2)? }))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let largest = conn
            .prepare(&format!("SELECT {CLIP_COLUMNS} FROM {CLIP_FROM} WHERE {live} ORDER BY size_bytes DESC LIMIT 10"))?
            .query_map([], clip_from_row)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut aged = Vec::new();
        for days in [30u32, 90, 180, 365] {
            let (clips, bytes): (i64, i64) = conn.query_row(
                &format!(
                    "SELECT COUNT(*), COALESCE(SUM(size_bytes), 0) FROM clips
                     WHERE {live} AND favorite = 0 AND created_at_ms < ?1"
                ),
                [cutoff_ms(days)],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            aged.push(AgeBucket { days, clips, bytes });
        }
        Ok(Storage { total_clips, total_bytes, by_game, by_month, largest, aged })
    }

    /// Clips without a game that can be given one: their file name starts with a known
    /// game, or (failing that) the folder they sit in under `root` is a game folder.
    pub fn suggest_games(&self, root: &Path) -> Result<Vec<GameSuggestion>> {
        let known = self.games()?;
        let rows: Vec<(i64, String, String)> = {
            let conn = self.conn();
            let mut stmt = conn.prepare(
                "SELECT id, path, file_name FROM clips
                 WHERE status != 'missing' AND pending_delete = 0 AND (game IS NULL OR game = '')",
            )?;
            let found = stmt
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            found
        };
        let mut groups: Vec<GameSuggestion> = Vec::new();
        for (id, path, file_name) in rows {
            let folder = Path::new(&path)
                .strip_prefix(root)
                .ok()
                .and_then(|rest| rest.components().next())
                .filter(|_| Path::new(&path).parent() != Some(root))
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                // Where "Join runs" saves; not a game.
                .filter(|folder| folder != crate::join_runs::FOLDER);
            let by_name = || {
                let lower = file_name.to_lowercase();
                known
                    .iter()
                    .filter(|g| {
                        let g = g.to_lowercase();
                        lower.starts_with(&g)
                            && lower[g.len()..].chars().next().is_none_or(|c| !c.is_alphanumeric())
                    })
                    .max_by_key(|g| g.len())
                    .cloned()
            };
            let (game, reason) = match (folder, by_name()) {
                (_, Some(name)) => (name, "name"),
                (Some(folder), None) => (folder, "folder"),
                (None, None) => continue,
            };
            match groups.iter_mut().find(|g| g.game.eq_ignore_ascii_case(&game)) {
                Some(group) => group.clip_ids.push(id),
                None => groups.push(GameSuggestion { game, reason: reason.to_string(), clip_ids: vec![id] }),
            }
        }
        groups.sort_by_key(|g| std::cmp::Reverse(g.clip_ids.len()));
        Ok(groups)
    }

    /// Clips in a folder called Geometry Dash (in the clips folder, or being it)
    /// are that game's, unless they have one or the player chose none. With
    /// `only`, just that clip.
    pub(crate) fn adopt_gd_folder(&self, only: Option<i64>) -> Result<()> {
        let Some(root) = self.source_dir()? else { return Ok(()) };
        let extra: Vec<PathBuf> = self.include_folders()?.into_iter().map(|i| PathBuf::from(i.path)).collect();
        let games = self.games()?;
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        // One clip is looked up by its key, not by reading them all.
        let one = if only.is_some() { "id = ?1" } else { "?1 IS NULL" };
        let clips = tx
            .prepare(&format!("SELECT id, path FROM clips WHERE (game IS NULL OR game = '') AND game_by_hand = 0 AND {one}"))?
            .query_map([only], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (id, path) in clips {
            if std::iter::once(&root).chain(&extra).any(|r| in_gd_folder(r, Path::new(&path), &games)) {
                tx.execute("UPDATE clips SET game = ?2 WHERE id = ?1", params![id, crate::gd::GAME_NAME])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Give every clip in `ids` the same game (or none).
    pub fn set_games(&self, ids: &[i64], game: Option<&str>) -> Result<usize> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let mut changed = 0;
        for id in ids {
            changed += tx.execute("UPDATE clips SET game = ?2, game_by_hand = 1 WHERE id = ?1", params![id, game])?;
        }
        tx.commit()?;
        Ok(changed)
    }

    /// Hide a clip because it is waiting to be deleted (or bring it back).
    pub fn set_pending_delete(&self, id: i64, pending: bool) -> Result<()> {
        self.conn()
            .execute("UPDATE clips SET pending_delete = ?2 WHERE id = ?1", params![id, pending as i64])?;
        Ok(())
    }

    /// Bring back every clip waiting to be deleted (a cleanup round left unfinished).
    pub fn clear_pending_deletes(&self) -> Result<usize> {
        Ok(self.conn().execute("UPDATE clips SET pending_delete = 0 WHERE pending_delete = 1", [])?)
    }

    /// Clips waiting to be deleted.
    pub fn pending_deletes(&self) -> Result<Vec<Clip>> {
        let sql = format!("SELECT {CLIP_COLUMNS} FROM {CLIP_FROM} WHERE pending_delete = 1");
        let conn = self.conn();
        let mut stmt = conn.prepare(&sql)?;
        let clips = stmt.query_map([], clip_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(clips)
    }

    /// Change a clip's display name. The file on disk is never touched.
    pub fn set_title(&self, id: i64, title: &str) -> Result<()> {
        // Clearing a run's name gives it back the one a capture would give.
        self.conn().execute(
            concat!(
                "UPDATE clips SET title = CASE WHEN ?2 != '' THEN ?2 ELSE COALESCE(\
                    (SELECT gd_levels.level_name || ' ' || ",
                run_label_sql!(),
                " FROM gd_shown AS gd_runs JOIN gd_levels USING (level_id) WHERE gd_runs.clip_id = clips.id), title) END \
                 WHERE id = ?1"
            ),
            params![id, title.trim()],
        )?;
        Ok(())
    }

    /// Whether any clip, including a missing one, is stored at this path.
    pub(crate) fn set_importing(&self, path: &Path, on: bool) {
        let mut importing = self.importing.lock().unwrap();
        importing.retain(|p| p != path);
        if on {
            importing.push(path.to_path_buf());
        }
    }

    pub(crate) fn is_importing(&self, path: &Path) -> bool {
        self.importing.lock().unwrap().iter().any(|p| p == path)
    }

    pub fn id_of_path(&self, path: &str) -> Result<Option<i64>> {
        Ok(self
            .conn()
            .query_row("SELECT id FROM clips WHERE path = ?1 COLLATE NOCASE", [path], |row| row.get(0))
            .optional()?)
    }

    pub fn has_path(&self, path: &str) -> Result<bool> {
        let count: i64 = self
            .conn()
            .query_row("SELECT COUNT(*) FROM clips WHERE path = ?1", [path], |row| row.get(0))?;
        Ok(count > 0)
    }

    /// Record that a clip's file now lives at `path` (the file itself was moved elsewhere).
    pub fn set_path(&self, id: i64, path: &str, file_name: &str) -> Result<()> {
        self.conn()
            .execute("UPDATE clips SET path = ?2, file_name = ?3 WHERE id = ?1", params![id, path, file_name])?;
        Ok(())
    }

    pub fn set_favorite(&self, id: i64, favorite: bool) -> Result<()> {
        self.conn()
            .execute("UPDATE clips SET favorite = ?2 WHERE id = ?1", params![id, favorite as i64])?;
        Ok(())
    }

    /// Every game name used by at least one clip, sorted.
    pub fn games(&self) -> Result<Vec<String>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT DISTINCT game FROM clips WHERE game IS NOT NULL AND game != '' ORDER BY game COLLATE NOCASE",
        )?;
        let games = stmt.query_map([], |row| row.get(0))?.collect::<std::result::Result<Vec<String>, _>>()?;
        Ok(games)
    }

    /// Rename a game on all its clips, and for future clips from its programs.
    /// Returns how many clips changed.
    pub fn rename_game(&self, old: &str, new: &str) -> Result<usize> {
        // Level linking and the Geometry Dash pages find their clips by this name.
        if old == crate::gd::GAME_NAME && new != old {
            let why = format!("{old} can't be renamed: its levels and runs are linked by that name.");
            return Err(crate::Error::Io(std::io::Error::other(why)));
        }
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        tx.execute("UPDATE games SET name = ?2 WHERE name = ?1", params![old, new])?;
        let changed = tx.execute("UPDATE clips SET game = ?2 WHERE game = ?1", params![old, new])?;
        tx.commit()?;
        Ok(changed)
    }

    /// True if this exact file (same path, size and modified time) is already
    /// fully indexed.
    pub fn is_indexed(&self, path: &str, size_bytes: u64, file_mtime_ms: i64) -> Result<bool> {
        let found: Option<i64> = self
            .conn()
            .query_row(
                "SELECT id FROM clips
                 WHERE path = ?1 AND size_bytes = ?2 AND file_mtime_ms = ?3 AND status = 'ready'",
                params![path, size_bytes, file_mtime_ms],
                |row| row.get(0),
            )
            .optional()?;
        Ok(found.is_some())
    }

    // --- used by the scanner ------------------------------------------------

    /// Follow a file renamed or moved outside New Best. If `path` is new to the
    /// library and exactly one clip with this size and modified time has lost its
    /// file, that clip now lives here, keeping everything stored with it.
    /// Returns its id.
    pub fn relink_moved(&self, path: &Path, size_bytes: u64, file_mtime_ms: i64) -> Result<Option<i64>> {
        let new_path = path.to_string_lossy();
        if self.has_path(&new_path)? {
            return Ok(None);
        }
        let mut gone = {
            let conn = self.conn();
            let mut stmt = conn
                .prepare("SELECT id, path, file_name, title FROM clips WHERE size_bytes = ?1 AND file_mtime_ms = ?2")?;
            let rows = stmt.query_map(params![size_bytes, file_mtime_ms], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?, row.get::<_, String>(3)?))
            })?;
            rows.collect::<rusqlite::Result<Vec<_>>>()?
        };
        // A change of letter case only still "exists" under the old name on Windows.
        gone.retain(|(_, old, ..)| !Path::new(old).is_file() || old.to_lowercase() == new_path.to_lowercase());
        // Copies share size and time: tell them apart by file name, then folder.
        let folder = |p: &str| Path::new(p).parent().and_then(Path::file_name).map(|n| n.to_string_lossy().to_lowercase());
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_lowercase();
        if gone.len() > 1 && gone.iter().any(|(_, _, old, _)| old.to_lowercase() == name) {
            gone.retain(|(_, _, old, _)| old.to_lowercase() == name);
        }
        if gone.len() > 1 && gone.iter().any(|(_, old, ..)| folder(old) == folder(&new_path)) {
            gone.retain(|(_, old, ..)| folder(old) == folder(&new_path));
        }
        let [(id, _, old_name, title)] = gone.as_slice() else {
            return Ok(None); // none, or no telling which one it is
        };
        let stem = |name: &str| Path::new(name).file_stem().unwrap_or_default().to_string_lossy().into_owned();
        let file_name = path.file_name().unwrap_or_default().to_string_lossy();
        // A title that was only ever the file's name follows the new name.
        let title = if *title == stem(old_name) { stem(&file_name) } else { title.clone() };
        let conn = self.conn();
        crate::gd_cleanup::clip_returned(&conn, *id)?;
        conn.execute(
            "UPDATE clips SET path = ?2, file_name = ?3, title = ?4, status = 'ready' WHERE id = ?1",
            params![id, new_path, file_name, title],
        )?;
        Ok(Some(*id))
    }

    /// Clips whose thumbnail is missing or was made an earlier way: id, file,
    /// length, thumbnail.
    pub(crate) fn old_thumbnails(&self) -> Result<Vec<(i64, PathBuf, u64, PathBuf)>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(
            "SELECT id, path, duration_ms, thumb_path FROM clips WHERE status = 'ready' AND thumb_path IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get(0)?, PathBuf::from(row.get::<_, String>(1)?), row.get(2)?, PathBuf::from(row.get::<_, String>(3)?)))
        })?;
        let mut all: Vec<(i64, PathBuf, u64, PathBuf)> = rows.collect::<rusqlite::Result<_>>()?;
        // A frame the player picked stays.
        all.retain(|(id, _, _, thumb)| {
            !thumb.is_file() || (*thumb != self.thumb_path(*id) && crate::media::thumbnail::chosen_at_ms(thumb).is_none())
        });
        Ok(all)
    }

    /// Every indexed file, keyed by path.
    pub fn known_files(&self) -> Result<HashMap<String, KnownFile>> {
        let conn = self.conn();
        let mut stmt =
            conn.prepare("SELECT path, id, size_bytes, file_mtime_ms, status, thumb_path IS NOT NULL FROM clips")?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                KnownFile {
                    id: row.get(1)?,
                    size_bytes: row.get(2)?,
                    file_mtime_ms: row.get(3)?,
                    status: ClipStatus::parse(&row.get::<_, String>(4)?),
                    has_thumb: row.get(5)?,
                },
            ))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Insert a newly probed clip, or refresh one whose file changed.
    /// An existing title is kept. Returns the clip's id.
    pub fn upsert(&self, info: &ClipInfo, file_mtime_ms: i64, created_at_ms: i64) -> Result<i64> {
        let title = Path::new(&info.file_name)
            .file_stem()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| info.file_name.clone());

        let conn = self.conn();
        let missing: Option<i64> = conn
            .query_row("SELECT id FROM clips WHERE path = ?1 AND status = 'missing'", [&info.path], |r| r.get(0))
            .optional()?;
        if let Some(id) = missing {
            crate::gd_cleanup::clip_returned(&conn, id)?;
        }
        let id = conn.query_row(
            "INSERT INTO clips (
                path, file_name, title, size_bytes, file_mtime_ms, created_at_ms,
                imported_at_ms, duration_ms, width, height, fps_num, fps_den,
                video_codec, container, bit_rate, audio_tracks, thumb_path, status
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16,
                       NULL, 'pending')
             ON CONFLICT(path) DO UPDATE SET
                file_name = excluded.file_name,
                size_bytes = excluded.size_bytes,
                file_mtime_ms = excluded.file_mtime_ms,
                created_at_ms = excluded.created_at_ms,
                duration_ms = excluded.duration_ms,
                width = excluded.width,
                height = excluded.height,
                fps_num = excluded.fps_num,
                fps_den = excluded.fps_den,
                video_codec = excluded.video_codec,
                container = excluded.container,
                bit_rate = excluded.bit_rate,
                audio_tracks = excluded.audio_tracks,
                status = 'pending'
             RETURNING id",
            params![
                info.path,
                info.file_name,
                title,
                info.size_bytes,
                file_mtime_ms,
                created_at_ms,
                now_ms(),
                info.duration_ms,
                info.video.width,
                info.video.height,
                info.video.fps_num,
                info.video.fps_den,
                info.video.codec,
                info.container,
                info.bit_rate,
                info.audio.len() as u32,
            ],
            |row| row.get(0),
        )?;
        crate::gd_cleanup::link_restored(&conn, id)?;
        drop(conn);
        self.adopt_gd_folder(Some(id))?;
        Ok(id)
    }

    /// Mark a clip as fully processed. `thumb` is None if the thumbnail failed.
    pub fn mark_ready(&self, id: i64, thumb: Option<&Path>) -> Result<()> {
        self.conn().execute(
            "UPDATE clips SET status = 'ready', thumb_path = ?2 WHERE id = ?1",
            params![id, thumb.map(|p| p.to_string_lossy().into_owned())],
        )?;
        Ok(())
    }

    /// A clip whose file is missing isn't listed, so its run is kept without it.
    pub fn set_status(&self, id: i64, status: ClipStatus) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if status == ClipStatus::Missing {
            crate::gd_cleanup::keep_run_of(&tx, id)?;
        }
        tx.execute(
            "UPDATE clips SET status = ?2 WHERE id = ?1",
            params![id, status.as_str()],
        )?;
        tx.commit()?;
        Ok(())
    }
}

/// Whether a clip is in a folder called Geometry Dash, in the clips folder or
/// being it. `games` are the games in use: in a clips folder that is itself
/// Geometry Dash's, their folders are theirs.
pub(crate) fn in_gd_folder(root: &Path, path: &Path, games: &[String]) -> bool {
    let is_gd = |name: &std::ffi::OsStr| {
        name.to_string_lossy().to_lowercase().replace([' ', '-', '_'], "") == "geometrydash"
    };
    crate::organize::inside(root, path)
        && path.parent().is_some_and(|p| {
            let mut below = p.components().skip(root.components().count()).map(|c| c.as_os_str()).peekable();
            let theirs = below.peek().is_some_and(|f| games.iter().any(|g| !is_gd(g.as_ref()) && f.eq_ignore_ascii_case(g)));
            below.any(is_gd) || root.file_name().is_some_and(is_gd) && !theirs
        })
}

pub(crate) const CLIP_COLUMNS: &str = concat!("id, path, file_name, title, size_bytes, created_at_ms, duration_ms, \
     width, height, fps_num, fps_den, video_codec, container, bit_rate, audio_tracks, \
     thumb_path, status, game, favorite, \
     (SELECT group_concat(tag, char(31)) FROM auto_tags WHERE auto_tags.clip_id = clips.id), \
     reviewed, notes, \
     gd_runs.level_id, gd_levels.level_name, gd_levels.creator, gd_levels.stars, \
     gd_runs.attempt, gd_runs.start_percent, gd_runs.end_percent, gd_runs.practice, \
     gd_runs.start_pos, gd_runs.result, gd_runs.new_best, COALESCE(gd_levels.difficulty, ''), \
     COALESCE(gd_levels.challenge, 0), \
     ",
    aredl_rank_of!("gd_levels.level_id"),
    ", COALESCE(gd_runs.noclip, 0), ",
    // A title is the player's own unless it is empty, a recorder's file name
    // (stamped with date and time), or "<level> <run>" as a capture names its clip.
    concat!(
        "title != '' \
         AND title NOT GLOB '*[0-9][0-9][0-9][0-9][-._][0-9][0-9][-._][0-9][0-9]*[0-9][0-9][-.][0-9][0-9][-.][0-9][0-9]*' \
         AND NOT EXISTS (SELECT 1 FROM gd_levels n WHERE title = n.level_name || ' ' || ",
        run_label_sql!(),
        ")"
    ),
    ", COALESCE(gd_runs.by_hand, 0)"
);

/// Clips with their Geometry Dash run, if they have one.
pub(crate) const CLIP_FROM: &str = "clips \
     LEFT JOIN gd_shown AS gd_runs ON gd_runs.clip_id = clips.id \
     LEFT JOIN gd_levels ON gd_levels.level_id = gd_runs.level_id";

pub(crate) fn clip_from_row(row: &Row<'_>) -> rusqlite::Result<Clip> {
    Ok(Clip {
        id: row.get(0)?,
        path: row.get(1)?,
        file_name: row.get(2)?,
        title: row.get(3)?,
        titled: row.get(37)?,
        size_bytes: row.get(4)?,
        created_at_ms: row.get(5)?,
        duration_ms: row.get(6)?,
        width: row.get(7)?,
        height: row.get(8)?,
        fps_num: row.get(9)?,
        fps_den: row.get(10)?,
        video_codec: row.get(11)?,
        container: row.get(12)?,
        bit_rate: row.get(13)?,
        audio_tracks: row.get(14)?,
        thumb_path: row.get(15)?,
        status: ClipStatus::parse(&row.get::<_, String>(16)?),
        game: row.get(17)?,
        favorite: row.get::<_, i64>(18)? != 0,
        tags: row
            .get::<_, Option<String>>(19)?
            .map(|joined| joined.split('\u{1f}').map(str::to_string).collect())
            .unwrap_or_default(),
        reviewed: row.get::<_, i64>(20)? != 0,
        notes: row.get(21)?,
        run: match row.get::<_, Option<i64>>(22)? {
            None => None,
            Some(level_id) => Some(GdRun {
                level: GdLevel {
                    level_id,
                    name: row.get(23)?,
                    creator: row.get(24)?,
                    stars: row.get(25)?,
                    length: 0,
                    difficulty: row.get(33)?,
                    challenge: row.get(34)?,
                    aredl_rank: row.get(35)?,
                },
                attempt: row.get(26)?,
                start_percent: row.get(27)?,
                end_percent: row.get(28)?,
                practice: row.get::<_, i64>(29)? != 0,
                start_pos: row.get::<_, i64>(30)? != 0,
                result: row.get(31)?,
                new_best: row.get::<_, i64>(32)? != 0,
                noclip: row.get(36)?,
                by_hand: row.get(38)?,
            }),
        },
    })
}

const SEPARATOR: char = std::path::MAIN_SEPARATOR;

/// A folder path that ends in exactly one separator, for prefix matching.
fn dir_prefix(dir: &str) -> String {
    format!("{}{SEPARATOR}", dir.trim_end_matches(SEPARATOR))
}

/// Turn user text into a "contains" LIKE pattern, treating % and _ literally.
fn like_pattern(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 2);
    out.push('%');
    for c in text.chars() {
        if matches!(c, '%' | '_' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out.push('%');
    out
}

pub(crate) fn now_ms() -> i64 {
    system_time_ms(SystemTime::now())
}

pub(crate) fn system_time_ms(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Add or update the run's level, then store the run (one transaction is the caller's).
const LEVEL_COLUMNS: &str = "level_id, level_name, creator, stars, level_length, difficulty, challenge";

fn level_from_row(row: &rusqlite::Row) -> rusqlite::Result<GdLevel> {
    Ok(GdLevel {
        level_id: row.get(0)?,
        name: row.get(1)?,
        creator: row.get(2)?,
        stars: row.get(3)?,
        length: row.get(4)?,
        difficulty: row.get(5)?,
        challenge: row.get(6)?,
        // Not read here: nothing that uses these rows shows a rank.
        aredl_rank: None,
    })
}

pub(crate) fn level_row(tx: &rusqlite::Transaction, level_id: i64) -> Result<Option<GdLevel>> {
    let sql = format!("SELECT {LEVEL_COLUMNS} FROM gd_levels WHERE level_id = ?1");
    Ok(tx.query_row(&sql, [level_id], level_from_row).optional()?)
}

fn next_name_only_id(tx: &rusqlite::Transaction) -> Result<i64> {
    Ok(tx.query_row("SELECT MIN(COALESCE(MIN(level_id), 0), 0) - 1 FROM gd_levels", [], |row| row.get(0))?)
}

/// The level row a player's choice means, adding it if needed. A bare name
/// (ID 0) is never taken to mean one of the real levels of that name.
fn resolve_level(tx: &rusqlite::Transaction, level: &GdLevel) -> Result<GdLevel> {
    if level.level_id > 0 {
        upsert_gd_level(tx, level, 0)?;
        return Ok(level.clone());
    }
    if level.level_id < 0 {
        if let Some(row) = level_row(tx, level.level_id)? {
            return Ok(row);
        }
    }
    let sql = format!(
        "SELECT {LEVEL_COLUMNS} FROM gd_levels WHERE level_name = ?1 COLLATE NOCASE AND level_id < 0 AND creator = ''"
    );
    if let Some(row) = tx.query_row(&sql, [&level.name], level_from_row).optional()? {
        return Ok(row);
    }
    let new = GdLevel { level_id: next_name_only_id(tx)?, creator: String::new(), ..level.clone() };
    upsert_gd_level(tx, &new, 0)?;
    Ok(new)
}

/// The name-only row of one local copy (name and creator).
fn local_copy(tx: &rusqlite::Transaction, level: &GdLevel) -> Result<GdLevel> {
    // Without a creator it would pass for an importer's bare name.
    let creator = if level.creator.is_empty() { "you".to_string() } else { level.creator.clone() };
    let found: Option<i64> = tx
        .query_row(
            "SELECT level_id FROM gd_levels WHERE level_id < 0
             AND level_name = ?1 COLLATE NOCASE AND creator = ?2 COLLATE NOCASE",
            [&level.name, &creator],
            |row| row.get(0),
        )
        .optional()?;
    let level_id = match found {
        Some(id) => id,
        None => next_name_only_id(tx)?,
    };
    Ok(GdLevel { level_id, creator, ..level.clone() })
}

/// What a copy is remembered by: its own ID, or name and creator for a local one.
fn alias_key(level: &GdLevel) -> (i64, &str, &str) {
    if level.level_id > 0 { (level.level_id, "", "") } else { (0, &level.name, &level.creator) }
}

pub(crate) fn alias_of(tx: &rusqlite::Transaction, level: &GdLevel) -> Result<Option<GdLevel>> {
    let (id, name, creator) = alias_key(level);
    let target: Option<i64> = tx
        .query_row(
            "SELECT target_id FROM gd_aliases WHERE source_id = ?1 AND name = ?2 AND (?1 = 0 OR creator = ?3)
             ORDER BY creator = ?3 DESC LIMIT 1",
            params![id, name, creator],
            |row| row.get(0),
        )
        .optional()?;
    match target {
        Some(target) => level_row(tx, target),
        None => Ok(None),
    }
}

/// Drop a level added by hand that nothing refers to any more.
pub(crate) fn forget_unused_level(conn: &rusqlite::Connection, level_id: i64) -> Result<()> {
    conn.execute(
        "DELETE FROM gd_levels WHERE level_id = ?1 AND last_played_ms = 0
            AND own_best IS NULL AND rating IS NULL AND youtube = '' AND thoughts = '' AND level_favorite = 0 AND cleaned = 0
            AND COALESCE(working, 0) = 0 AND removed = 0
            AND NOT EXISTS (SELECT 1 FROM gd_runs WHERE level_id = ?1)
            AND NOT EXISTS (SELECT 1 FROM gd_aliases WHERE target_id = ?1)
            AND NOT EXISTS (SELECT 1 FROM gd_todo WHERE level_id = ?1)
            AND NOT EXISTS (SELECT 1 FROM gd_level_videos WHERE level_id = ?1)",
        [level_id],
    )?;
    Ok(())
}

pub(crate) fn set_removed(conn: &rusqlite::Connection, level_id: i64, removed: bool) -> Result<()> {
    conn.execute("UPDATE gd_levels SET removed = ?2 WHERE level_id = ?1", params![level_id, removed])?;
    Ok(())
}

fn set_challenge(tx: &rusqlite::Transaction, level_id: i64, on: bool) -> Result<()> {
    tx.execute("UPDATE gd_levels SET challenge = ?2 WHERE level_id = ?1", params![level_id, on])?;
    Ok(())
}

/// A level whose clips all moved hands what was chosen for it ("Working on",
/// the beaten date, rating, video, its place to beat) to where they went,
/// unless that one has its own.
fn carry_choices(tx: &rusqlite::Transaction, from: i64, to: i64) -> Result<()> {
    tx.execute(
        "UPDATE gd_levels SET working = COALESCE(working, (SELECT working FROM gd_levels WHERE level_id = ?1)),
            attempts_fix = CASE WHEN attempts_fix != 0 THEN attempts_fix
                ELSE COALESCE((SELECT attempts_fix FROM gd_levels WHERE level_id = ?1), 0) END,
            beaten_date = COALESCE(beaten_date, (SELECT beaten_date FROM gd_levels WHERE level_id = ?1)),
            rating = COALESCE(rating, (SELECT rating FROM gd_levels WHERE level_id = ?1)),
            youtube = COALESCE(NULLIF(youtube, ''), (SELECT youtube FROM gd_levels WHERE level_id = ?1), ''),
            thoughts = COALESCE(NULLIF(thoughts, ''), (SELECT thoughts FROM gd_levels WHERE level_id = ?1), ''),
            level_favorite = MAX(level_favorite, COALESCE((SELECT level_favorite FROM gd_levels WHERE level_id = ?1), 0))
         WHERE level_id = ?2 AND NOT EXISTS (SELECT 1 FROM gd_runs WHERE level_id = ?1)",
        params![from, to],
    )?;
    tx.execute(
        "UPDATE gd_level_videos SET level_id = ?2
         WHERE level_id = ?1 AND NOT EXISTS (SELECT 1 FROM gd_runs WHERE level_id = ?1)",
        params![from, to],
    )?;
    // To a confirmed level only: the list holds no others.
    if to > 0 {
        tx.execute(
            "UPDATE OR IGNORE gd_todo SET level_id = ?2
             WHERE level_id = ?1 AND NOT EXISTS (SELECT 1 FROM gd_runs WHERE level_id = ?1)",
            params![from, to],
        )?;
    }
    // Whatever is left of an emptied level's entry would list the wrong one.
    tx.execute("DELETE FROM gd_todo WHERE level_id = ?1 AND NOT EXISTS (SELECT 1 FROM gd_runs WHERE level_id = ?1)", [from])?;
    tx.execute(
        "UPDATE OR REPLACE gd_not_copies SET target_id = ?2
         WHERE target_id = ?1 AND NOT EXISTS (SELECT 1 FROM gd_runs WHERE level_id = ?1)",
        params![from, to],
    )?;
    Ok(())
}

fn move_runs(tx: &rusqlite::Transaction, clip_ids: &[i64], level: &GdLevel, remember: bool) -> Result<GdLevel> {
    let target = resolve_level(tx, level)?;
    // A level's video only changes which level it belongs to.
    let mut runs = Vec::new();
    for &clip in clip_ids {
        if tx.execute("UPDATE gd_level_videos SET level_id = ?2 WHERE clip_id = ?1", params![clip, target.level_id])? == 0 {
            runs.push(clip);
        }
    }
    let clip_ids = runs.as_slice();
    if clip_ids.is_empty() {
        return Ok(target);
    }
    // Choosing a remembered copy itself undoes that: its clips stay with it from now on.
    let (id, name, creator) = alias_key(&target);
    tx.execute("DELETE FROM gd_aliases WHERE source_id = ?1 AND name = ?2 AND creator = ?3", params![id, name, creator])?;
    let mut clips = clip_ids.to_vec();
    let mut sources = Vec::new();
    for &clip in clip_ids {
        let source: Option<i64> = tx
            .query_row("SELECT level_id FROM gd_runs WHERE clip_id = ?1", [clip], |row| row.get(0))
            .optional()?;
        let Some(source) = source.filter(|&s| s != target.level_id && !sources.contains(&s)) else { continue };
        sources.push(source);
    }
    // A clip given a level anew is no longer just where a link put it.
    for &clip in clip_ids {
        tx.execute("DELETE FROM gd_moved WHERE clip_id = ?1", [clip])?;
    }
    for &source in &sources {
        let Some(row) = level_row(tx, source)? else { continue };
        // Name-only with a creator: a local copy, so its runs are practice.
        let local = source < 0 && !row.creator.is_empty();
        if !(remember || local) {
            continue;
        }
        let theirs = tx
            .prepare("SELECT clip_id FROM gd_runs WHERE level_id = ?1")?
            .query_map([source], |r| r.get(0))?
            .collect::<rusqlite::Result<Vec<i64>>>()?;
        if remember {
            let (id, name, creator) = alias_key(&row);
            tx.execute(
                "INSERT OR REPLACE INTO gd_aliases (source_id, name, creator, target_id) VALUES (?1, ?2, ?3, ?4)",
                params![id, name, creator, target.level_id],
            )?;
            // Copies remembered as belonging to this one follow it along.
            tx.execute("UPDATE gd_aliases SET target_id = ?2 WHERE target_id = ?1", params![source, target.level_id])?;
            clips.extend(theirs.iter().copied().filter(|c| !clips.contains(c)).collect::<Vec<_>>());
            for &clip in &theirs {
                tx.execute(
                    "INSERT OR REPLACE INTO gd_moved
                     SELECT r.clip_id, ?2, r.level_id, r.start_pos, r.local_copy, r.hand_start, r.hand_end, r.noclip,
                            c.game IS NULL, 0, 0, r.hand_practice
                     FROM gd_runs r JOIN clips c ON c.id = r.clip_id WHERE r.clip_id = ?1",
                    params![clip, target.level_id],
                )?;
            }
        }
        for clip in theirs.iter().filter(|c| clips.contains(c)) {
            tx.execute("UPDATE gd_runs SET start_pos = 1, local_copy = 1 WHERE clip_id = ?1", [clip])?;
        }
    }
    for &clip in &clips {
        let moved = tx.execute("UPDATE gd_runs SET level_id = ?2 WHERE clip_id = ?1", params![clip, target.level_id])?;
        if moved == 0 {
            tx.execute("INSERT INTO gd_runs (clip_id, level_id) VALUES (?1, ?2)", params![clip, target.level_id])?;
        }
        tx.execute(
            "UPDATE clips SET game = ?2 WHERE id = ?1 AND game IS NULL",
            params![clip, crate::gd::GAME_NAME],
        )?;
    }
    // A level whose clips all moved (it was the wrong one) takes its copies along.
    for &source in &sources {
        carry_choices(tx, source, target.level_id)?;
        tx.execute(
            "UPDATE gd_aliases SET target_id = ?2 WHERE target_id = ?1
             AND NOT EXISTS (SELECT 1 FROM gd_runs WHERE level_id = ?1)",
            params![source, target.level_id],
        )?;
    }
    // Name-only rows nothing points at would linger in the level lists.
    tx.execute(
        "DELETE FROM gd_levels WHERE level_id < 0 AND creator = ''
         AND level_id NOT IN (SELECT level_id FROM gd_runs) AND level_id NOT IN (SELECT target_id FROM gd_aliases)
         AND level_id NOT IN (SELECT level_id FROM gd_level_videos)",
        [],
    )?;
    Ok(target)
}

pub(crate) fn upsert_gd_level(tx: &rusqlite::Transaction, l: &GdLevel, played_ms: i64) -> Result<()> {
    tx.execute(
        "INSERT INTO gd_levels (level_id, level_name, creator, stars, level_length, last_played_ms, difficulty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(level_id) DO UPDATE SET
            level_name = excluded.level_name,
            creator = CASE WHEN excluded.creator != '' THEN excluded.creator ELSE creator END,
            stars = CASE WHEN excluded.stars > 0 THEN excluded.stars ELSE stars END,
            level_length = CASE WHEN excluded.level_length > 0 THEN excluded.level_length ELSE level_length END,
            last_played_ms = max(last_played_ms, excluded.last_played_ms),
            difficulty = CASE WHEN excluded.difficulty != '' THEN excluded.difficulty ELSE difficulty END",
        params![l.level_id, l.name, l.creator, l.stars, l.length, played_ms, l.difficulty],
    )?;
    Ok(())
}

/// A level played with the mod takes over the clips linked to its name only.
/// Never done for the importer, where several levels can share a name.
pub(crate) fn absorb_name_only(tx: &rusqlite::Transaction, l: &GdLevel) -> Result<()> {
    if l.level_id <= 0 {
        return Ok(());
    }
    // Clips linked by name only (importer) before the level was played with the mod.
    let named = tx
        .prepare("SELECT level_id FROM gd_levels WHERE level_id < 0 AND creator = '' AND level_name = ?1 COLLATE NOCASE")?
        .query_map([&l.name], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<i64>>>()?;
    tx.execute(
        "UPDATE gd_runs SET level_id = ?1 WHERE level_id IN
            (SELECT level_id FROM gd_levels WHERE level_id < 0 AND creator = '' AND level_name = ?2 COLLATE NOCASE)",
        params![l.level_id, l.name],
    )?;
    tx.execute(
        "UPDATE gd_aliases SET target_id = ?1 WHERE target_id IN
            (SELECT level_id FROM gd_levels WHERE level_id < 0 AND creator = '' AND level_name = ?2 COLLATE NOCASE)",
        params![l.level_id, l.name],
    )?;
    for source in named {
        carry_choices(tx, source, l.level_id)?;
    }
    // Taken off the list under its name, it stays off under its ID.
    tx.execute(
        "UPDATE gd_levels SET removed = 1 WHERE level_id = ?1 AND EXISTS
            (SELECT 1 FROM gd_levels WHERE level_id < 0 AND creator = '' AND level_name = ?2 COLLATE NOCASE AND removed)",
        params![l.level_id, l.name],
    )?;
    tx.execute("DELETE FROM gd_levels WHERE level_id < 0 AND creator = '' AND level_name = ?1 COLLATE NOCASE", [&l.name])?;
    Ok(())
}

/// "2025", "2025-03" or "2025-03-14".
fn is_rough_date(date: &str) -> bool {
    let parts: Vec<&str> = date.split('-').collect();
    let number = |i: usize, len: usize, max: u32| {
        parts.get(i).map_or(true, |p| {
            p.len() == len && p.bytes().all(|b| b.is_ascii_digit()) && p.parse().is_ok_and(|n: u32| n >= 1 && n <= max)
        })
    };
    parts.len() <= 3 && number(0, 4, 9999) && number(1, 2, 12) && number(2, 2, 31)
}

fn write_gd_run(tx: &rusqlite::Transaction, clip_id: i64, run: &GdRun, played_ms: i64) -> Result<()> {
    let l = &run.level;
    upsert_gd_level(tx, l, played_ms)?;
    // A noclip mark already on the clip is the player's, so it is not replaced.
    tx.execute(
        "INSERT INTO gd_runs
            (clip_id, level_id, attempt, start_percent, end_percent, practice, start_pos, result, new_best, noclip)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(clip_id) DO UPDATE SET
            level_id = excluded.level_id, attempt = excluded.attempt,
            start_percent = excluded.start_percent, end_percent = excluded.end_percent,
            practice = excluded.practice, start_pos = excluded.start_pos,
            result = excluded.result, new_best = excluded.new_best",
        params![
            clip_id, l.level_id, run.attempt, run.start_percent, run.end_percent,
            run.practice, run.start_pos, run.result, run.new_best, run.noclip
        ],
    )?;
    Ok(())
}

#[cfg(test)]
mod gd_tests {
    use super::*;

    #[test]
    fn levels_can_be_added_without_clips_and_clips_join_them() {
        let root = std::env::temp_dir().join(format!("newbest-gdown-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let level = run(5, None).level;
        assert!(library.set_gd_progress(&run(0, None).level, 100, None).is_err());
        library.set_gd_progress(&level, 100, Some(7)).unwrap();
        let summary = || library.gd_overview().unwrap().levels.pop();
        let added = summary().unwrap();
        assert_eq!((added.clips, added.best_percent, added.latest_ms), (0, Some(100), 7));

        // A worse run on clip joins the level without lowering the best.
        let clip = add_clip(&library, "C:\\clips\\a.mp4");
        library.set_gd_run(clip, &run(5, Some(40)), 1).unwrap();
        let joined = summary().unwrap();
        assert_eq!((joined.clips, joined.best_percent, joined.own_best), (1, Some(100), Some(100)));

        library.clear_gd_progress(5).unwrap();
        assert_eq!(summary().unwrap().best_percent, Some(40));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_beaten_date_stays_the_first_one_until_set_by_hand() {
        let root = std::env::temp_dir().join(format!("newbest-gddate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let date = || library.gd_overview().unwrap().levels[0].beaten_date.clone();
        let complete = |path: &str, ms: i64| {
            let clip = add_clip(&library, path);
            library.conn().execute("UPDATE clips SET created_at_ms = ?2, imported_at_ms = ?2, file_mtime_ms = ?2 WHERE id = ?1", params![clip, ms]).unwrap();
            let mut done = run(5, Some(100));
            done.result = Some("completed".into());
            library.set_gd_run(clip, &done, ms).unwrap();
        };
        const MARCH_2025: i64 = 1_741_953_600_000; // midday UTC, the 14th

        complete("C:\\clips\\a.mp4", MARCH_2025);
        complete("C:\\clips\\b.mp4", MARCH_2025 + 40 * 86_400_000);
        assert_eq!(date().as_deref(), Some("2025-03-14"));
        // A video brought in long after its file date doesn't date anything.
        complete("C:\\clips\\old.mp4", MARCH_2025);
        library
            .conn()
            .execute("UPDATE clips SET created_at_ms = 1000, imported_at_ms = ?1 WHERE path LIKE '%old.mp4'", [MARCH_2025])
            .unwrap();
        library.conn().execute("UPDATE gd_runs SET attempt = NULL", []).unwrap();
        assert_eq!(date().as_deref(), Some("2025-03-14"));

        library.set_gd_beaten_date(5, Some("2024-11")).unwrap();
        assert_eq!(date().as_deref(), Some("2024-11"));
        library.set_gd_beaten_date(5, Some("")).unwrap();
        assert_eq!(date(), None);
        library.set_gd_beaten_date(5, None).unwrap();
        assert_eq!(date().as_deref(), Some("2025-03-14"));
        for wrong in ["24", "2024-13", "2024-1-05", "2024-01-05-1"] {
            assert!(library.set_gd_beaten_date(5, Some(wrong)).is_err(), "{wrong}");
        }

        // Entered as beaten without a date: a later video doesn't date it.
        library.set_gd_progress(&run(5, None).level, 100, None).unwrap();
        assert_eq!(date(), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn working_on_goes_by_runs_from_zero_until_chosen() {
        let root = std::env::temp_dir().join(format!("newbest-gdwork-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let clip = add_clip(&library, "C:\\clips\\a.mp4");
        let mut part = run(5, Some(64));
        part.start_percent = Some(16);
        part.start_pos = true;
        library.set_gd_run(clip, &part, 1).unwrap();
        let working = || library.gd_overview().unwrap().levels[0].working;
        assert!(!working());
        library.set_gd_working(5, Some(true)).unwrap();
        assert!(working());
        let clip = add_clip(&library, "C:\\clips\\b.mp4");
        library.set_gd_run(clip, &run(5, Some(40)), 2).unwrap();
        library.set_gd_working(5, Some(false)).unwrap();
        assert!(!working());
        let _ = std::fs::remove_dir_all(&root);
    }

    fn add_clip(library: &Library, path: &str) -> i64 {
        let conn = library.conn();
        conn.execute(
            "INSERT INTO clips (path, file_name, title, size_bytes, file_mtime_ms, created_at_ms, imported_at_ms,
                duration_ms, width, height, fps_num, fps_den, video_codec, container, audio_tracks, status)
             VALUES (?1, 'a.mp4', 'a', 1, 0, 0, 0, 1000, 1920, 1080, 60, 1, 'h264', 'mp4', 1, 'ok')",
            [path],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    #[test]
    fn a_geometry_dash_folder_sets_the_game_but_never_over_the_player() {
        let root = std::env::temp_dir().join(format!("newbest-gdfolder-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        library.set_source_dir(&root).unwrap();
        let path = |parts: &[&str]| parts.iter().fold(root.clone(), |p, part| p.join(part)).to_string_lossy().into_owned();
        let inside = add_clip(&library, &path(&["geometry dash", "deep", "a.mp4"]));
        let loose = add_clip(&library, &path(&["b.mp4"]));
        let named = add_clip(&library, &path(&["Geometry Dash.mp4"]));
        let other = add_clip(&library, &path(&["Geometry Dash", "c.mp4"]));
        let cleared = add_clip(&library, &path(&["Geometry Dash", "d.mp4"]));
        library.set_game(other, Some("Minecraft")).unwrap();
        library.set_game(cleared, None).unwrap();

        library.adopt_gd_folder(None).unwrap();

        let game = |id| library.get(id).unwrap().unwrap().game;
        assert_eq!(game(inside).as_deref(), Some(crate::gd::GAME_NAME));
        assert_eq!((game(loose), game(named), game(cleared)), (None, None, None));
        assert_eq!(game(other).as_deref(), Some("Minecraft"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn clips_without_a_game_are_suggested_only_when_they_clearly_fit() {
        let root = std::env::temp_dir().join(format!("newbest-gdloose-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        std::fs::create_dir_all(&root).unwrap();
        library.set_source_dir(&root).unwrap();
        let add = |parts: &[&str], title: &str| {
            let path = parts.iter().fold(root.clone(), |p, part| p.join(part)).to_string_lossy().into_owned();
            let id = add_clip(&library, &path);
            library.conn().execute("UPDATE clips SET title = ?2, status = 'ready' WHERE id = ?1", params![id, title]).unwrap();
            id
        };
        let clear = add(&["a.mp4"], "56-100Shukketsu");
        add(&["b.mp4"], "Shukketsu");
        add(&["c.mp4"], "ace 56%");
        add(&["Valorant", "d.mp4"], "Shukketsu 56%");
        let other = add(&["Valorant", "e.mp4"], "e");
        library.set_game(other, Some("Valorant")).unwrap();
        let old = add(&["Geometry Dash", "f.mp4"], "whatever");
        let official = add(&["g.mp4"], "Jumper 56%");

        let known = [GdLevel { name: "Shukketsu".into(), ..run(9000000, None).level }];
        let known = crate::gd_import::known_levels(known.to_vec(), Vec::new());
        let rows = crate::gd_import::rows(&library, &known).unwrap();
        let got: Vec<_> = rows.iter().map(|r| (r.clip.id, r.unsure)).collect();
        assert_eq!(got.len(), 3, "{got:?}");
        assert!(got.contains(&(clear, false)) && got.contains(&(old, true)) && got.contains(&(official, true)), "{got:?}");

        let link = crate::gd_import::GdLink { clip_id: clear, level: known[0].clone(), start_percent: Some(56), end_percent: Some(100), noclip: false };
        assert_eq!(library.link_gd_clips(&[link]).unwrap(), 1);
        assert_eq!(library.get(clear).unwrap().unwrap().game.as_deref(), Some(crate::gd::GAME_NAME));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn runs_are_tagged_and_name_only_levels_can_be_confirmed() {
        let root = std::env::temp_dir().join(format!("newbest-gdtags-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let (a, b) = (add_clip(&library, "C:\\clips\\a.mp4"), add_clip(&library, "C:\\clips\\b.mp4"));
        library.set_gd_run(a, &run(-1, Some(100)), 1).unwrap();
        library.set_gd_run(b, &run(-1, Some(40)), 2).unwrap();
        let tags = |id| library.get(id).unwrap().unwrap().tags;
        assert!(tags(a).contains(&"Completion".to_string()) && !tags(b).contains(&"Completion".to_string()));
        // Only the run is still up for cleanup.
        assert_eq!(library.cleanup_remaining().unwrap(), 1);

        let real = GdLevel { level_id: 5, name: "Wave X".into(), creator: "Z".into(), stars: 0, length: 0, difficulty: String::new(), challenge: false, aredl_rank: None };
        library.confirm_gd_level(-1, &real).unwrap();
        assert_eq!(library.get(a).unwrap().unwrap().run.unwrap().level.level_id, 5);
        // The copy keeps its row, so it can be chosen again.
        assert_eq!(library.gd_levels().unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn copies_can_be_pointed_at_the_real_level() {
        let root = std::env::temp_dir().join(format!("newbest-gdcopy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let ids: Vec<i64> = (0..3).map(|i| add_clip(&library, &format!("C:\\clips\\{i}.mp4"))).collect();
        let level_of = |id| library.get(id).unwrap().unwrap().run.unwrap();
        let mut copy = run(0, Some(100));
        copy.level.name = "Wave Start".into();
        let mut other = copy.clone();
        other.level.name = "Other Start".into();
        library.set_gd_run(ids[0], &copy, 1).unwrap();
        library.set_gd_run(ids[1], &other, 2).unwrap();
        // Local copies (ID 0) stay apart.
        assert_ne!(level_of(ids[0]).level.level_id, level_of(ids[1]).level.level_id);

        let real = GdLevel { challenge: true, ..run(7, None).level };
        library.set_gd_level(&ids[..1], &real, true).unwrap();
        let moved = level_of(ids[0]);
        assert!(moved.level.level_id == 7 && moved.level.challenge && moved.start_pos);
        assert!(library.get(ids[0]).unwrap().unwrap().tags.is_empty());
        // The next clip of that copy goes straight to the real level.
        library.set_gd_run(ids[2], &copy, 3).unwrap();
        assert_eq!(level_of(ids[2]).level.level_id, 7);
        // Choosing the copy again undoes it.
        let back = library.gd_levels().unwrap().into_iter().find(|l| l.name == "Wave Start").unwrap();
        library.set_gd_level(&ids[2..], &back, false).unwrap();
        library.set_gd_run(ids[2], &copy, 4).unwrap();
        assert_eq!(level_of(ids[2]).level.level_id, back.level_id);
        assert_eq!(library.gd_overview().unwrap().levels.iter().map(|l| l.completions).sum::<i64>(), 0);
        let _ = std::fs::remove_dir_all(&root);
    }

    fn run(level_id: i64, end: Option<i64>) -> GdRun {
        GdRun {
            level: GdLevel { level_id, name: "Wave".into(), creator: "M".into(), stars: 2, length: 1, difficulty: "Easy".into(), challenge: false, aredl_rank: None },
            attempt: end.map(|_| 12),
            start_percent: end.map(|_| 0),
            end_percent: end,
            practice: false,
            start_pos: false,
            result: end.map(|_| "died".into()),
            new_best: true,
            noclip: false,
            by_hand: false,
        }
    }

    #[test]
    fn tags_follow_each_levels_history() {
        let root = std::env::temp_dir().join(format!("newbest-autotags-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        // A clip of a level recorded on a given day, as the mod saw it.
        let play = |level: i64, day: i64, start: i64, end: i64| {
            let id = add_clip(&library, &format!("C:\\clips\\{level}-{day}-{start}-{end}.mp4"));
            library.conn().execute("UPDATE clips SET created_at_ms = ?2 WHERE id = ?1", params![id, day * 86_400_000]).unwrap();
            let mut run = run(level, Some(end));
            run.start_percent = Some(start);
            run.start_pos = start > 0;
            run.result = Some(if end == 100 { "completed" } else { "died" }.into());
            library.set_gd_run(id, &run, day).unwrap();
            id
        };
        let tags = |id| library.get(id).unwrap().unwrap().tags;

        let (early, win) = (play(1, 10, 0, 40), play(1, 20, 0, 100));
        assert_eq!(tags(early), ["Worst fail"]);
        assert_eq!(tags(win), ["Completion", "Fluke"]);
        // Beating it again is neither.
        assert_eq!(tags(play(1, 30, 0, 100)), ["Completion"]);
        // A practice run is no progress, and marking one corrects the others.
        library.set_gd_practice(&[early], true).unwrap();
        assert!(tags(early).is_empty());
        assert_eq!(tags(win), ["Completion"], "no earlier best is known");

        // From 50% or more it is no fluke; dying at 90% or later is a choke.
        let close = play(2, 10, 0, 93);
        assert_eq!(tags(close), ["New best", "Choke"]);
        assert_eq!(tags(play(2, 20, 0, 100)), ["Completion"]);
        assert_eq!(tags(close), ["Worst fail", "Choke"]);
        assert_eq!(tags(play(2, 30, 60, 95)), ["Start position"]);

        // An older video's date says nothing about the order.
        let (first, last) = (play(3, 10, 0, 20), play(3, 20, 0, 100));
        library.conn().execute("UPDATE gd_runs SET attempt = NULL, new_best = 0 WHERE clip_id = ?1", [first]).unwrap();
        library.conn().execute("UPDATE clips SET imported_at_ms = 999999999999 WHERE id = ?1", [first]).unwrap();
        assert_eq!(tags(first), ["Worst fail"]);
        assert_eq!(tags(last), ["Completion"]);

        // The game's own previous best settles it when the clips can't: here a
        // further attempt was never clipped.
        let (early, win) = (play(4, 10, 0, 30), play(4, 20, 0, 100));
        assert_eq!(tags(win), ["Completion", "Fluke"]);
        library.set_gd_best_before(win, Some(90)).unwrap();
        assert_eq!(tags(win), ["Completion"]);
        assert_eq!(tags(early), ["Worst fail"], "the game saw further, but no clip did");
        let short = play(4, 15, 0, 60);
        library.set_gd_best_before(short, Some(90)).unwrap();
        assert_eq!(tags(short), ["Worst fail"]);
        assert!(tags(early).is_empty());
        // Without any clip before it, the game's best is enough for a fluke.
        let only = play(5, 10, 0, 100);
        library.set_gd_best_before(only, Some(40)).unwrap();
        assert_eq!(tags(only), ["Completion", "Fluke"]);
        library.set_gd_best_before(only, Some(0)).unwrap();
        assert_eq!(tags(only), ["Completion"]);

        // One clip a level: the furthest fail before the win, the first of
        // equals. Start positions and deaths after beating it never count.
        let (low, high) = (play(6, 10, 0, 64), play(6, 11, 0, 87));
        let again = play(6, 12, 0, 87);
        assert_eq!(tags(high), ["New best"]);
        assert!(tags(low).is_empty() && tags(again).is_empty());
        play(6, 13, 50, 99);
        play(6, 20, 0, 100);
        assert!(tags(play(6, 30, 0, 98)).iter().all(|t| t == "Choke"));
        assert_eq!(tags(high), ["Worst fail"]);
        // Recorded runs that went further without a clip take nothing away.
        let recorded = "INSERT INTO gd_plays (start_ms, end_ms, source_id, length, start_percent, end_percent,
            practice, start_pos, noclip, result) VALUES (?1, ?1, 6, 3, 0, ?2, 0, 0, 0, 'died')";
        library.conn().execute(recorded, params![14 * 86_400_000_i64, 87]).unwrap();
        library.conn().execute(recorded, params![25 * 86_400_000_i64, 99]).unwrap();
        assert_eq!(tags(high), ["Worst fail"]);
        library.conn().execute(recorded, params![15 * 86_400_000_i64, 93]).unwrap();
        assert_eq!(tags(high), ["Worst fail"]);
        // A clip whose file is gone leaves the tag to the next one.
        library.conn().execute("UPDATE clips SET status = 'missing' WHERE id = ?1", [high]).unwrap();
        assert_eq!(tags(again), ["Worst fail"]);

        // Tags from before stay hidden, and still keep a clip out of cleanup.
        let before = library.cleanup_remaining().unwrap();
        library.conn().execute_batch("INSERT INTO tags (name) VALUES ('Funny');").unwrap();
        library.conn().execute("INSERT INTO clip_tags SELECT ?1, id FROM tags WHERE name = 'Funny'", [close]).unwrap();
        assert_eq!(library.cleanup_remaining().unwrap(), before - 1);
        assert!(!tags(close).contains(&"Funny".to_string()));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn percentages_set_by_hand_win_until_cleared() {
        let root = std::env::temp_dir().join(format!("newbest-percent-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let id = add_clip(&library, "C:\\clips\\a.mp4");
        library.set_gd_run(id, &run(7, Some(49)), 1).unwrap();
        library.set_title(id, "").unwrap();
        let got = || library.get(id).unwrap().unwrap();
        let best = || library.gd_overview().unwrap().levels[0].best_percent;
        let done = || library.gd_overview().unwrap().levels[0].completions;

        library.set_gd_percent(id, Some((0, 100))).unwrap();
        assert_eq!((got().title.as_str(), got().titled, best(), done()), ("Wave 100%", false, Some(100), 1));
        assert_eq!(got().tags, ["Completion"]);
        // A later automatic read does not take it back.
        library.set_gd_run(id, &run(7, Some(60)), 2).unwrap();
        assert_eq!(got().run.unwrap().end_percent, Some(100));
        // From a start position: no completion and no best.
        library.set_gd_percent(id, Some((80, 100))).unwrap();
        assert_eq!((got().title.as_str(), best(), done()), ("Wave 80-100%", None, 0));
        assert!(library.set_gd_percent(id, Some((50, 50))).is_err());

        // A run from a local copy of the level never counts.
        library.conn().execute("UPDATE gd_runs SET local_copy = 1", []).unwrap();
        library.set_gd_percent(id, Some((0, 100))).unwrap();
        assert_eq!((best(), done()), (None, 0));

        library.set_gd_percent(id, None).unwrap();
        let run = got().run.unwrap();
        assert_eq!((run.start_percent, run.end_percent, run.by_hand, best()), (Some(0), Some(60), false, Some(60)));
        // A stored title, as a run on a copy has, gets the new percentages too.
        library.set_title(id, "Wave Startpos 60%").unwrap();
        library.set_gd_percent(id, Some((16, 72))).unwrap();
        assert_eq!(got().title, "Wave Startpos 16-72%");
        library.set_title(id, "my best one 16-72%").unwrap();
        library.set_gd_percent(id, None).unwrap();
        assert_eq!(got().title, "my best one 16-72%");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn unlinking_a_copy_puts_its_clips_back() {
        let root = std::env::temp_dir().join(format!("newbest-unlink-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let (a, b) = (add_clip(&library, "C:\\clips\\a.mp4"), add_clip(&library, "C:\\clips\\b.mp4"));
        let c = add_clip(&library, "C:\\clips\\c.mp4");
        library.set_gd_run(c, &run(7, Some(49)), 10).unwrap();
        let level = library.get(c).unwrap().unwrap().run.unwrap().level;
        library.set_gd_run(a, &run(8, Some(100)), 20).unwrap();
        library.set_gd_run(b, &run(8, Some(30)), 30).unwrap();
        let state = |id| {
            let clip = library.get(id).unwrap().unwrap();
            let run = clip.run.unwrap();
            let mut tags = clip.tags.clone();
            tags.sort();
            (run.level.level_id, run.start_pos, format!("{tags:?}"), clip.game)
        };
        let before = (state(a), state(b));
        let copy = crate::gd_stats::GdCopy { source_id: 8, ..Default::default() };

        library.set_gd_copy(level.level_id, &copy, true).unwrap();
        assert_eq!((state(a).0, state(a).1), (7, true));
        // One recorded while linked goes to the copy too; a hand change stays.
        let d = add_clip(&library, "C:\\clips\\d.mp4");
        library.set_gd_run(d, &run(8, Some(60)), 40).unwrap();
        library.set_gd_percent(b, Some((10, 30))).unwrap();
        library.set_gd_practice(&[c], true).unwrap();
        library.set_gd_copy(level.level_id, &copy, false).unwrap();
        assert_eq!(state(a), before.0);
        assert_eq!(state(b).0, 7);
        assert_eq!((state(d).0, state(d).1), (8, false));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn demon_ranks_match_by_level_id() {
        let root = std::env::temp_dir().join(format!("newbest-aredl-{}", std::process::id()));
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let day = 24 * 60 * 60 * 1000;
        assert!(!library.aredl_is_stale(day, day).unwrap(), "no levels, nothing to fetch");
        let id = add_clip(&library, "C:\\clips\\a.mp4");
        library.set_gd_run(id, &run(7, Some(49)), 10).unwrap();
        assert!(library.aredl_is_stale(day, day).unwrap(), "never fetched");
        let rank = || library.get(id).unwrap().unwrap().run.unwrap().level.aredl_rank;
        assert_eq!(rank(), None);

        let entry = |two_player, rank| crate::aredl::Entry { level_id: 7, name: "Seven".into(), two_player, rank };
        library.set_aredl_ranks(&[entry(true, Some(900)), entry(false, Some(85))], day).unwrap();
        assert_eq!(rank(), Some(85), "solo, not two-player");
        assert_eq!(library.gd_overview().unwrap().levels[0].level.aredl_rank, Some(85));
        assert_eq!(library.gd_levels().unwrap()[0].aredl_rank, Some(85));
        assert!(!library.aredl_is_stale(day + 1, day).unwrap());
        assert!(library.aredl_is_stale(2 * day, day).unwrap());

        // Solo moved to the legacy list: no rank, rather than the two-player one.
        library.set_aredl_ranks(&[entry(true, Some(900)), entry(false, None)], day).unwrap();
        assert_eq!(rank(), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn noclip_runs_never_count_and_typed_titles_are_told_apart() {
        let root = std::env::temp_dir().join(format!("newbest-noclip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let id = add_clip(&library, "C:\\clips\\a.mp4");
        let full = GdRun { result: Some("completed".into()), ..run(7, Some(100)) };
        library.set_gd_run(id, &full, 1).unwrap();
        let clip = || library.get(id).unwrap().unwrap();
        let totals = || {
            let o = library.gd_overview().unwrap();
            (o.levels[0].best_percent, o.levels[0].completions)
        };
        assert_eq!(totals(), (Some(100), 1));

        library.set_gd_noclip(&[id], true).unwrap();
        assert_eq!(totals(), (None, 0));
        assert_eq!(clip().tags, Vec::<String>::new());
        // Saving the run again keeps the mark.
        library.set_gd_run(id, &full, 2).unwrap();
        assert!(clip().run.unwrap().noclip);
        library.set_gd_noclip(&[id], false).unwrap();
        library.set_gd_practice(&[id], true).unwrap();
        assert!(clip().run.unwrap().practice);
        library.set_gd_practice(&[id], false).unwrap();
        assert!(!clip().run.unwrap().practice);
        assert_eq!(totals(), (Some(100), 1));
        assert!(clip().tags.contains(&"Completion".to_string()));

        for (title, typed) in [("Wave 100%", false), ("Replay 2026-11-08 23-05-49", false), ("Geometry Dash 2026.11.04 - 21.45.09.02", false), ("verify 2026-12-01", true), ("first try", true), ("Wave 99%", true)] {
            library.set_title(id, title).unwrap();
            assert_eq!(clip().titled, typed, "{title}");
        }
        library.set_title(id, "").unwrap();
        assert_eq!((clip().title.as_str(), clip().titled), ("Wave 100%", false));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn level_clips_can_be_left_out_of_lists_and_folders() {
        let root = std::env::temp_dir().join(format!("newbest-outside-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let dir = root.join("clips");
        let path = |name: &str| dir.join(name).join("a.mp4").to_string_lossy().into_owned();
        let linked = add_clip(&library, &path("Levels"));
        library.set_gd_run(linked, &run(7, Some(49)), 1).unwrap();
        let unlinked = add_clip(&library, &path("Other"));
        library.set_game(unlinked, Some(crate::gd::GAME_NAME)).unwrap();

        let listed = |outside_levels| {
            let query = ClipQuery { outside_levels, ..Default::default() };
            library.list(&query).unwrap().len()
        };
        assert_eq!((listed(false), listed(true)), (2, 1));
        let names = |outside_levels| {
            let folders = library.folders(&dir.to_string_lossy(), outside_levels).unwrap();
            folders.into_iter().map(|f| f.name).collect::<Vec<_>>()
        };
        assert_eq!(names(false), ["Levels", "Other"]);
        assert_eq!(names(true), ["Other"]);
        // A folder made this session is not "empty" just because its clips are left out.
        std::fs::create_dir_all(dir.join("Levels")).unwrap();
        library.new_folders.lock().unwrap().push(dir.join("Levels"));
        assert_eq!(names(true), ["Other"]);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn geometry_dash_keeps_its_name() {
        let dir = std::env::temp_dir().join(format!("newbest-gdname-{}", std::process::id()));
        let library = Library::open(&dir.join("t.db"), &dir.join("thumbs")).unwrap();
        assert!(library.rename_game(crate::gd::GAME_NAME, "GD").is_err());
        assert!(library.rename_game("Valorant", "Val").is_ok());
        drop(library);
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn run_round_trip_replace_and_cascade() {
        let root = std::env::temp_dir().join(format!("newbest-gdrun-{}", std::process::id()));
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        let id = add_clip(&library, "C:\\clips\\a.mp4");
        assert_eq!(library.get(id).unwrap().unwrap().run, None);

        library.set_gd_run(id, &run(7, Some(49)), 10).unwrap();
        let got = library.get(id).unwrap().unwrap().run.unwrap();
        assert_eq!((got.level.level_id, got.end_percent, got.attempt), (7, Some(49), Some(12)));
        assert_eq!(got.level.length, 0, "length is not loaded with clips");
        assert!(library.list(&ClipQuery::default()).unwrap().iter().any(|c| c.run.is_some()));

        // The GD section: one level, best 49%, and one unlinked GD clip.
        let other = add_clip(&library, "C:\\clips\\b.mp4");
        library.set_game(other, Some(crate::gd::GAME_NAME)).unwrap();
        let overview = library.gd_overview().unwrap();
        assert_eq!(overview.levels.len(), 1);
        assert_eq!((overview.levels[0].clips, overview.levels[0].best_percent), (1, Some(49)));
        assert_eq!(overview.unlinked, 1);
        assert_eq!(library.gd_level_clips(Some(7)).unwrap().len(), 1);
        assert_eq!(library.gd_level_clips(None).unwrap()[0].id, other);

        // A level saved without a difficulty gets it from GD's save; a known one is kept.
        library.conn().execute("UPDATE gd_levels SET difficulty = ''", []).unwrap();
        let known = |difficulty: &str| vec![GdLevel { difficulty: difficulty.into(), ..run(7, None).level }];
        library.fill_gd_difficulties(|| known("Hard")).unwrap();
        library.fill_gd_difficulties(|| unreachable!("nothing left to fill in")).unwrap();
        assert_eq!(library.gd_levels().unwrap()[0].difficulty, "Hard");

        // Importer: a name-only level, merged into the real one when it is played.
        let by_name = |name: &str| GdLevel { level_id: 0, name: name.into(), creator: String::new(), stars: 0, length: 0, difficulty: String::new(), challenge: false, aredl_rank: None };
        let link = |clip_id, level| crate::gd_import::GdLink { clip_id, level, start_percent: Some(56), end_percent: Some(72), noclip: false };
        let (c1, c2, c3) = (add_clip(&library, "C:\\c\\1.mp4"), add_clip(&library, "C:\\c\\2.mp4"), add_clip(&library, "C:\\c\\3.mp4"));
        let level_of = |id| library.get(id).unwrap().unwrap().run.unwrap().level;
        assert_eq!(library.link_gd_clips(&[link(c1, by_name("Aerial Gleam")), link(c1, by_name("Again"))]).unwrap(), 1);
        assert!(level_of(c1).level_id < 0 && library.get(c1).unwrap().unwrap().run.unwrap().start_pos);
        // A bare name is never taken to mean a real level of that name.
        library.link_gd_clips(&[link(c2, by_name("WAVE"))]).unwrap();
        assert!(level_of(c2).level_id < 0);
        library.confirm_gd_level(level_of(c2).level_id, &run(7, None).level).unwrap();
        assert_eq!(level_of(c2).level_id, 7);
        library.link_gd_clips(&[link(c3, by_name("aerial gleam"))]).unwrap();
        assert_eq!(level_of(c3).level_id, level_of(c1).level_id);
        let mut real = run(99, Some(10));
        real.level.name = "Aerial Gleam".into();
        library.set_gd_run(other, &real, 30).unwrap();
        assert_eq!((level_of(c1).level_id, level_of(c3).level_id), (99, 99));
        assert!(library.gd_levels().unwrap().iter().all(|l| l.level_id > 0));

        // Replacing keeps one run per clip.
        library.set_gd_run(id, &run(7, None), 20).unwrap();
        assert_eq!(library.get(id).unwrap().unwrap().run.unwrap().end_percent, None);

        // Deleting the clip deletes its run.
        library.delete(id).unwrap();
        let runs: i64 = library.conn().query_row("SELECT COUNT(*) FROM gd_runs WHERE clip_id = ?1", [id], |r| r.get(0)).unwrap();
        assert_eq!(runs, 0);
        drop(library);
        let _ = std::fs::remove_dir_all(&root);
    }
}
