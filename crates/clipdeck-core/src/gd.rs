//! Geometry Dash: reads the attempt log the ClipDeck Geode mod writes, and
//! works out which part of a saved replay is the captured attempt.
//!
//! The mod appends one JSON line per event to `%LOCALAPPDATA%\ClipDeck\gd-attempts.jsonl`.
//! Lines with `"type":"capture"` mean the player pressed Capture in game.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

/// Seconds kept before the attempt starts and after it ends.
pub const PAD_BEFORE_S: f64 = 3.0;
pub const PAD_AFTER_S: f64 = 3.0;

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
    pub attempt: i64,
    #[serde(default)]
    pub practice: bool,
    #[serde(default)]
    pub start_percent: i64,
    #[serde(default)]
    pub end_percent: i64,
    #[serde(default)]
    pub result: String,
    #[serde(default)]
    pub new_best: bool,
}

/// Where the mod writes its log.
pub fn log_path() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("ClipDeck").join("gd-attempts.jsonl"))
}

/// The capture in one log line, if it is one.
pub fn parse_capture(line: &str) -> Option<Capture> {
    let value: serde_json::Value = serde_json::from_str(line).ok()?;
    if value.get("type")?.as_str()? != "capture" {
        return None;
    }
    serde_json::from_value(value).ok()
}

/// Reads lines added to the log since the last look. Starts at the end of the
/// file, so captures from before ClipDeck started are ignored.
pub struct LogTail {
    path: PathBuf,
    offset: u64,
    partial: String,
}

impl LogTail {
    pub fn new(path: PathBuf) -> Self {
        let offset = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        Self { path, offset, partial: String::new() }
    }

    /// New captures since the last call.
    pub fn poll(&mut self) -> Vec<Capture> {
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
        let mut added = String::new();
        let Ok(read) = file.read_to_string(&mut added) else { return Vec::new() };
        self.offset += read as u64;
        self.partial.push_str(&added);

        // Keep an unfinished last line for next time.
        let complete = match self.partial.rfind('\n') {
            Some(i) => self.partial.drain(..=i).collect::<String>(),
            None => return Vec::new(),
        };
        complete.lines().filter_map(parse_capture).collect()
    }
}

/// The part of a saved replay (in seconds from its start) that covers the
/// attempt plus padding. `clip_end_ms` is when the replay ends (when OBS was
/// asked to save). None if the attempt is not inside the replay at all.
pub fn trim_window(capture: &Capture, clip_end_ms: i64, clip_duration_ms: u64) -> Option<(f64, f64)> {
    let duration = clip_duration_ms as f64 / 1000.0;
    let clip_start_ms = clip_end_ms - clip_duration_ms as i64;
    let from = (capture.start_ms - clip_start_ms) as f64 / 1000.0 - PAD_BEFORE_S;
    let to = (capture.end_ms - clip_start_ms) as f64 / 1000.0 + PAD_AFTER_S;
    let (from, to) = (from.max(0.0), to.min(duration));
    (to - from >= 1.0).then_some((from, to))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn capture(start_ms: i64, end_ms: i64) -> Capture {
        parse_capture(&format!(r#"{{"type":"capture","start_ms":{start_ms},"end_ms":{end_ms},"level_name":"X"}}"#)).unwrap()
    }

    #[test]
    fn ignores_attempt_lines() {
        assert!(parse_capture(r#"{"type":"attempt","start_ms":1,"end_ms":2}"#).is_none());
        assert!(parse_capture("not json").is_none());
    }

    #[test]
    fn window_pads_and_clamps() {
        // 60 s replay ending at t=100 s; attempt from 70 s to 80 s.
        let w = trim_window(&capture(70_000, 80_000), 100_000, 60_000).unwrap();
        assert_eq!(w, (27.0, 43.0));
        // Attempt started before the replay: clamp to 0. Ends 1 s before save: clamp to end.
        let w = trim_window(&capture(30_000, 99_000), 100_000, 60_000).unwrap();
        assert_eq!(w, (0.0, 60.0));
        // Attempt entirely before the replay.
        assert!(trim_window(&capture(1_000, 2_000), 100_000, 60_000).is_none());
    }

    #[test]
    fn tail_reads_only_new_complete_lines() {
        let dir = std::env::temp_dir().join(format!("clipdeck-gd-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("log.jsonl");
        std::fs::write(&path, "{\"type\":\"capture\",\"start_ms\":1,\"end_ms\":2}\n").unwrap();
        let mut tail = LogTail::new(path.clone());
        assert!(tail.poll().is_empty()); // old lines ignored

        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        write!(f, "{{\"type\":\"attempt\",\"start_ms\":3,\"end_ms\":4}}\n{{\"type\":\"capture\",\"start_ms\":5,").unwrap();
        assert!(tail.poll().is_empty()); // second line unfinished
        writeln!(f, "\"end_ms\":6}}").unwrap();
        let got = tail.poll();
        assert_eq!(got.len(), 1);
        assert_eq!((got[0].start_ms, got[0].end_ms), (5, 6));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
