//! Geometry Dash: reads the attempt log the ClipDeck Geode mod writes, and
//! works out which part of a saved replay is the captured attempt.
//!
//! The mod appends one JSON line per event to `%LOCALAPPDATA%\ClipDeck\gd-attempts.jsonl`.
//! Lines with `"type":"capture"` mean the player pressed Capture in game.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::library::{GdLevel, GdRun};

/// The game name ClipDeck uses for Geometry Dash clips.
pub const GAME_NAME: &str = "Geometry Dash";

/// Lead-in before the attempt when the end of the attempt before it is unknown.
const LEAD_IN_MS: i64 = 1_500;
/// How much of the end is kept when the capture time is unknown.
const TAIL_MS: i64 = 3_000;
/// The clip ends at the Capture press, but at most this long after the attempt
/// ended (or the pause menu opened), so sitting in a menu isn't recorded.
const MAX_TAIL_MS: i64 = 5_000;
/// A previous attempt that ended longer ago than this before the captured one
/// started isn't "the attempt before it" (first attempt in a level, alt-tabbing
/// in between), so the clip starts just before the attempt instead.
const MAX_RESPAWN_GAP_MS: i64 = 4_000;

/// How much of the log's end is read at startup, to learn the level being
/// played and recent attempt ends.
const STARTUP_READ_BYTES: u64 = 64 * 1024;

/// One attempt the player asked to clip.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct Capture {
    pub start_ms: i64,
    pub end_ms: i64,
    #[serde(default)]
    pub captured_ms: i64,
    #[serde(default)]
    pub level_id: i64,
    #[serde(default)]
    pub level_name: String,
    #[serde(default)]
    pub creator: String,
    #[serde(default)]
    pub stars: i64,
    #[serde(default)]
    pub length: i64,
    #[serde(default)]
    pub attempt: i64,
    #[serde(default)]
    pub practice: bool,
    #[serde(default)]
    pub start_pos: bool,
    #[serde(default)]
    pub start_percent: i64,
    #[serde(default)]
    pub end_percent: i64,
    #[serde(default)]
    pub result: String,
    #[serde(default)]
    pub new_best: bool,
    /// When the attempt before this one ended (filled in from the log).
    #[serde(default)]
    pub prev_end_ms: Option<i64>,
}

impl Capture {
    /// The run as players say it: "100%" for a completion, "34-87%" for a run
    /// from a start position, "49%" otherwise.
    pub fn run_label(&self) -> String {
        if self.result == "completed" {
            "100%".to_string()
        } else if self.start_percent > 0 {
            format!("{}-{}%", self.start_percent, self.end_percent)
        } else {
            format!("{}%", self.end_percent)
        }
    }

    /// The run to store with the captured clip.
    pub fn to_run(&self) -> GdRun {
        GdRun {
            level: GdLevel {
                level_id: self.level_id,
                name: self.level_name.clone(),
                creator: self.creator.clone(),
                stars: self.stars,
                length: self.length,
            },
            attempt: Some(self.attempt),
            start_percent: Some(self.start_percent),
            end_percent: Some(if self.result == "completed" { 100 } else { self.end_percent }),
            practice: self.practice,
            start_pos: self.start_pos,
            result: Some(self.result.clone()),
            new_best: self.new_best,
        }
    }
}

/// Where the mod writes its log.
pub fn log_path() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("ClipDeck").join("gd-attempts.jsonl"))
}

/// A level as the mod writes it on entering.
#[derive(Deserialize)]
struct LevelLine {
    level_id: i64,
    #[serde(default)]
    level_name: String,
    #[serde(default)]
    creator: String,
    #[serde(default)]
    stars: i64,
    #[serde(default)]
    length: i64,
}

impl From<LevelLine> for GdLevel {
    fn from(l: LevelLine) -> Self {
        GdLevel { level_id: l.level_id, name: l.level_name, creator: l.creator, stars: l.stars, length: l.length }
    }
}

/// One line of the mod's log.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum LogLine {
    Attempt {
        end_ms: i64,
        /// Attempt lines name their level too, so the level is known even when
        /// its "level_enter" line is older than the part read at startup.
        #[serde(flatten)]
        level: Option<LevelLine>,
    },
    Capture(Capture),
    LevelEnter(LevelLine),
    LevelExit,
    #[serde(other)]
    Other,
}

/// Reads lines added to the log since the last look. Captures written before
/// ClipDeck started are ignored, but the end of the log is read at startup to
/// know the level being played and where recent attempts ended.
pub struct LogTail {
    path: PathBuf,
    offset: u64,
    /// Bytes after the last complete line, kept for the next read.
    partial: Vec<u8>,
    /// End times of recent attempts, to find where the one before a capture ended.
    recent_ends: Vec<i64>,
    /// The level open in the game right now, if any.
    current_level: Option<GdLevel>,
}

impl LogTail {
    pub fn new(path: PathBuf) -> Self {
        let len = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let start = len.saturating_sub(STARTUP_READ_BYTES);
        let mut tail = Self { path, offset: start, partial: Vec::new(), recent_ends: Vec::new(), current_level: None };
        let mut lines = tail.read_new_lines();
        if start > 0 && !lines.is_empty() {
            lines.remove(0); // probably cut in the middle
        }
        for line in &lines {
            tail.apply(line); // old captures are dropped
        }
        tail
    }

    /// The level open in the game right now, as far as the log says.
    pub fn current_level(&self) -> Option<&GdLevel> {
        self.current_level.as_ref()
    }

    /// New captures since the last call.
    pub fn poll(&mut self) -> Vec<Capture> {
        self.read_new_lines().iter().filter_map(|line| self.apply(line)).collect()
    }

    /// Note what one line says; returns it if it is a capture.
    fn apply(&mut self, line: &str) -> Option<Capture> {
        match serde_json::from_str::<LogLine>(line).ok()? {
            LogLine::Attempt { end_ms, level } => {
                if let Some(l) = level {
                    self.current_level = Some(l.into());
                }
                self.recent_ends.push(end_ms);
                if self.recent_ends.len() > 50 {
                    self.recent_ends.remove(0);
                }
                None
            }
            LogLine::Capture(mut capture) => {
                capture.prev_end_ms = self.recent_ends.iter().copied().filter(|&e| e <= capture.start_ms).max();
                Some(capture)
            }
            LogLine::LevelEnter(l) => {
                self.current_level = Some(l.into());
                None
            }
            LogLine::LevelExit => {
                self.current_level = None;
                None
            }
            LogLine::Other => None,
        }
    }

    /// Complete lines added since the last read; an unfinished last line waits.
    fn read_new_lines(&mut self) -> Vec<String> {
        let Ok(mut file) = File::open(&self.path) else { return Vec::new() };
        let len = file.metadata().map(|m| m.len()).unwrap_or(0);
        if len < self.offset {
            // The log was cleared or replaced: start over from its beginning.
            self.offset = 0;
            self.partial.clear();
        }
        if len == self.offset || file.seek(SeekFrom::Start(self.offset)).is_err() {
            return Vec::new();
        }
        let Ok(read) = file.read_to_end(&mut self.partial) else { return Vec::new() };
        self.offset += read as u64;
        // Decode only complete lines, so a character split between reads stays whole.
        match self.partial.iter().rposition(|&b| b == b'\n') {
            Some(i) => {
                let complete: Vec<u8> = self.partial.drain(..=i).collect();
                String::from_utf8_lossy(&complete).lines().map(str::to_string).collect()
            }
            None => Vec::new(),
        }
    }
}

/// The part of a saved replay (in seconds from its start) to keep: from where
/// the attempt before ended (if it was just before), through the attempt, to
/// the Capture press (at most a few seconds after the attempt).
/// `clip_end_ms` is when the replay ends (when OBS was asked to save).
/// None if the attempt is not inside the replay at all.
pub fn trim_window(capture: &Capture, clip_end_ms: i64, clip_duration_ms: u64) -> Option<(f64, f64)> {
    let duration = clip_duration_ms as f64 / 1000.0;
    let clip_start_ms = clip_end_ms - clip_duration_ms as i64;
    let from_ms = capture
        .prev_end_ms
        .filter(|&prev| capture.start_ms - prev <= MAX_RESPAWN_GAP_MS)
        .unwrap_or(capture.start_ms - LEAD_IN_MS);
    let to_ms = if capture.captured_ms > capture.end_ms {
        capture.captured_ms.min(capture.end_ms + MAX_TAIL_MS)
    } else {
        capture.end_ms + TAIL_MS
    };
    let from = ((from_ms - clip_start_ms) as f64 / 1000.0).max(0.0);
    let to = ((to_ms - clip_start_ms) as f64 / 1000.0).min(duration);
    (to - from >= 1.0).then_some((from, to))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn capture(start_ms: i64, end_ms: i64) -> Capture {
        serde_json::from_str(&format!(r#"{{"start_ms":{start_ms},"end_ms":{end_ms},"level_name":"X"}}"#)).unwrap()
    }

    fn tail_with(dir_name: &str, text: &str) -> (LogTail, PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("clipdeck-gd-{dir_name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("log.jsonl");
        std::fs::write(&path, text).unwrap();
        (LogTail::new(path.clone()), path, dir)
    }

    #[test]
    fn tracks_the_current_level() {
        let (mut tail, path, dir) = tail_with(
            "level",
            "{\"type\":\"level_enter\",\"level_id\":7,\"level_name\":\"Wave\",\"creator\":\"M\"}\n",
        );
        assert_eq!(tail.current_level().map(|l| l.level_id), Some(7)); // read at startup
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(f, "{{\"type\":\"level_exit\"}}\nnot json\n{{\"type\":\"something_new\"}}").unwrap();
        assert!(tail.poll().is_empty());
        assert!(tail.current_level().is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn window_runs_from_previous_end_to_capture() {
        // 60 s replay ending at t=100 s; previous attempt ended at 69 s, this one 70-80 s, Capture at 83 s.
        let mut c = capture(70_000, 80_000);
        c.prev_end_ms = Some(69_000);
        c.captured_ms = 83_000;
        assert_eq!(trim_window(&c, 100_000, 60_000).unwrap(), (29.0, 43.0));
        // Capture long after the attempt: capped a few seconds after it ended.
        c.captured_ms = 99_000;
        assert_eq!(trim_window(&c, 100_000, 60_000).unwrap(), (29.0, 45.0));
        // Previous attempt long before (first attempt, alt-tabbed): short lead-in instead.
        c.prev_end_ms = Some(50_000);
        assert_eq!(trim_window(&c, 100_000, 60_000).unwrap().0, 28.5);
        // Unknown previous end and capture time: short lead-in and tail.
        let w = trim_window(&capture(70_000, 80_000), 100_000, 60_000).unwrap();
        assert_eq!(w, (28.5, 43.0));
        // Attempt started before the replay: clamp to 0. Ends 1 s before save: clamp to end.
        let w = trim_window(&capture(30_000, 99_000), 100_000, 60_000).unwrap();
        assert_eq!(w, (0.0, 60.0));
        // Attempt entirely before the replay.
        assert!(trim_window(&capture(1_000, 2_000), 100_000, 60_000).is_none());
    }

    #[test]
    fn tail_reads_only_new_complete_lines() {
        let (mut tail, path, dir) = tail_with("tail", "{\"type\":\"capture\",\"start_ms\":1,\"end_ms\":2}\n");
        assert!(tail.poll().is_empty()); // old captures ignored

        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(f, "{{\"type\":\"attempt\",\"start_ms\":3,\"end_ms\":4}}\n{{\"type\":\"capture\",\"start_ms\":5,").unwrap();
        assert!(tail.poll().is_empty()); // second line unfinished
        writeln!(f, "\"end_ms\":6}}").unwrap();
        let got = tail.poll();
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].start_ms, got[0].end_ms), (5, 6));
        assert_eq!(got[0].prev_end_ms, Some(4));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
