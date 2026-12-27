//! Geometry Dash: reads the attempt log the New Best Geode mod writes, and
//! works out which part of a saved replay is the captured attempt.
//!
//! The mod appends one JSON line per event to `%LOCALAPPDATA%\NewBest\gd-attempts.jsonl`.
//! Lines with `"type":"capture"` mean the player pressed Capture in game.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::gd_ingame::Kit;
use crate::library::{GdLevel, GdRun};

/// The game name New Best uses for Geometry Dash clips.
pub const GAME_NAME: &str = "Geometry Dash";

/// The clip starts this long before the attempt. Everything from there on is
/// kept, pauses and alt-tabs included: Capture means "my last attempt", uncut.
const LEAD_IN_MS: i64 = 1_500;
/// How much of the end is kept when the capture time is unknown.
const TAIL_MS: i64 = 3_000;
/// The clip ends at the Capture press, but at most this long after the attempt
/// ended (or the pause menu opened), so sitting in a menu isn't recorded.
const MAX_TAIL_MS: i64 = 5_000;

/// How much of the log's end is read at startup, to learn the level being
/// played.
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
    /// The level's best from 0 as the game had it before this attempt.
    #[serde(default)]
    pub best_before: Option<i64>,
    /// The mod saw a hit that did not kill: noclip.
    #[serde(default)]
    pub noclip: bool,
    #[serde(default)]
    pub difficulty: String,
    /// (ms since `start_ms`, percent), about four a second.
    #[serde(default)]
    pub samples: Vec<(i64, f64)>,
    /// Saved by itself, not by the Capture button.
    #[serde(skip)]
    pub auto: bool,
}

impl Capture {
    /// Whether a clip of this shows everything `run` would. One captured in the
    /// middle of a run doesn't show how it went on to end.
    pub fn shows_all_of(&self, run: &Capture) -> bool {
        let stopped_short = self.result == "in_progress" && (run.result == "died" || run.result == "completed");
        self.start_ms == run.start_ms
            && crate::gd_autoclip::reached(self) >= crate::gd_autoclip::reached(run)
            && !stopped_short
    }

    /// The run as players say it: "100%" for a completion, "34-87%" for a run
    /// from a start position, "49%" otherwise.
    pub fn run_label(&self) -> String {
        if self.result == "completed" && self.start_percent == 0 {
            "100%".to_string()
        } else if self.start_percent > 0 {
            let end = if self.result == "completed" { 100 } else { self.end_percent };
            format!("{}-{end}%", self.start_percent)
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
                difficulty: self.difficulty.clone(),
                challenge: false,
                aredl_rank: None,
            },
            attempt: Some(self.attempt),
            start_percent: Some(self.start_percent),
            end_percent: Some(if self.result == "completed" { 100 } else { self.end_percent }),
            practice: self.practice,
            start_pos: self.start_pos,
            result: Some(self.result.clone()),
            new_best: self.new_best,
            noclip: self.noclip,
            by_hand: false,
        }
    }
}

pub const LOG_FILE: &str = "gd-attempts.jsonl";
/// The folder in %LOCALAPPDATA% that the mod and the app share.
pub const SHARED_FOLDER: &str = "NewBest";

/// Where the mod writes its log.
pub fn log_path() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join(SHARED_FOLDER).join(LOG_FILE))
}

/// Where New Best tells the mod whether a Capture would work.
pub fn status_path() -> Option<PathBuf> {
    log_path().map(|p| p.with_file_name("gd-status.json"))
}

/// Something for the mod to say or show, once. `id` is when it was made.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Message {
    pub id: i64,
    pub text: String,
}

/// A kit for the game to equip, asked for in the app.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Equip {
    pub id: i64,
    pub kit: Kit,
}

/// What New Best has to tell the mod, sent along with the status.
#[derive(Debug, Clone, Default, Serialize)]
pub struct GameMessages {
    /// A clip has been saved.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub saved: Option<Message>,
    /// The outcome of something asked for from the game.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<Message>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub equip: Option<Equip>,
    /// A card picture was drawn; `text` names it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub card: Option<Message>,
    /// A new install: the mod may show its short tour on the main menu.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub tour: bool,
}

/// Write the status the mod's indicator shows. `ready` means OBS's replay
/// buffer is running. Written again every second: the mod takes a stale file to
/// mean New Best is closed (or crashed).
pub fn write_status(path: &std::path::Path, ready: bool, now_ms: i64, messages: &GameMessages) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut status = serde_json::to_value(messages).unwrap_or_default();
    status["ready"] = ready.into();
    status["at_ms"] = now_ms.into();
    std::fs::write(path, status.to_string())
}

/// A card the player asked for from inside the game.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
pub struct CardRequest {
    /// "hardest", "demons" or "beaten".
    pub card: String,
    /// Put it on the clipboard too, not just draw it.
    #[serde(default)]
    pub copy: bool,
    /// The level a "beaten" card is about, as the game has it.
    #[serde(default)]
    pub level_id: i64,
    #[serde(default)]
    pub level_name: String,
    #[serde(default)]
    pub creator: String,
    #[serde(default)]
    pub difficulty: String,
    #[serde(default)]
    pub attempts: i64,
    #[serde(default)]
    pub played_ms: i64,
}

/// A level as the mod writes it.
#[derive(Debug, Deserialize)]
pub(crate) struct LevelLine {
    level_id: i64,
    #[serde(default)]
    level_name: String,
    #[serde(default)]
    creator: String,
    #[serde(default)]
    stars: i64,
    #[serde(default)]
    length: i64,
    #[serde(default)]
    difficulty: String,
}

impl From<LevelLine> for GdLevel {
    fn from(l: LevelLine) -> Self {
        GdLevel {
            level_id: l.level_id,
            name: l.level_name,
            creator: l.creator,
            stars: l.stars,
            length: l.length,
            difficulty: l.difficulty,
            challenge: false,
            aredl_rank: None,
        }
    }
}

/// One line of the mod's log.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum LogLine {
    Attempt {
        /// Attempt lines name their level too, so the level is known even when
        /// its "level_enter" line is older than the part read at startup.
        #[serde(flatten)]
        level: Option<LevelLine>,
    },
    Capture(Capture),
    Card(CardRequest),
    LevelEnter(LevelLine),
    LevelExit,
    /// The mod's button on a level's page: show that level.
    Open(LevelLine),
    #[serde(other)]
    Other,
}

/// Reads lines added to the log since the last look. Captures written before
/// New Best started are ignored, but the end of the log is read at startup to
/// know the level being played and where recent attempts ended.
pub struct LogTail {
    path: PathBuf,
    offset: u64,
    /// Bytes after the last complete line, kept for the next read.
    partial: Vec<u8>,
    /// The level open in the game right now, if any.
    current_level: Option<GdLevel>,
    /// Cards asked for and not handed out yet.
    cards: Vec<CardRequest>,
    /// Finished attempts not handed out yet.
    attempts: Vec<Capture>,
    /// A level asked to be shown, and not handed out yet.
    opened: Option<GdLevel>,
}

impl LogTail {
    pub fn new(path: PathBuf) -> Self {
        let len = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let start = len.saturating_sub(STARTUP_READ_BYTES);
        let mut tail = Self {
            path,
            offset: start,
            partial: Vec::new(),
            current_level: None,
            cards: Vec::new(),
            attempts: Vec::new(),
            opened: None,
        };
        let mut lines = tail.read_new_lines();
        if start > 0 && !lines.is_empty() {
            lines.remove(0); // probably cut in the middle
        }
        for line in &lines {
            tail.apply(line); // old captures are dropped
        }
        tail.cards.clear(); // and old card requests
        tail.opened = None;
        tail
    }

    /// The log moved to `path`, a copy of the same lines: carry on from the same place.
    pub fn follow(&mut self, path: PathBuf) {
        self.path = path;
    }

    /// The level open in the game right now, as far as the log says.
    pub fn current_level(&self) -> Option<&GdLevel> {
        self.current_level.as_ref()
    }

    /// Cards asked for in the lines `poll` has read.
    pub fn take_cards(&mut self) -> Vec<CardRequest> {
        std::mem::take(&mut self.cards)
    }

    /// Attempts finished in the lines `poll` has read.
    pub fn take_attempts(&mut self) -> Vec<Capture> {
        std::mem::take(&mut self.attempts)
    }

    /// The level the game asked to have shown, in the lines `poll` has read.
    pub fn take_opened(&mut self) -> Option<GdLevel> {
        self.opened.take()
    }

    /// New captures since the last call.
    pub fn poll(&mut self) -> Vec<Capture> {
        self.read_new_lines().iter().filter_map(|line| self.apply(line)).collect()
    }

    /// Note what one line says; returns it if it is a capture.
    fn apply(&mut self, line: &str) -> Option<Capture> {
        match serde_json::from_str::<LogLine>(line).ok()? {
            LogLine::Attempt { level } => {
                if let Some(l) = level {
                    self.current_level = Some(l.into());
                }
                // An attempt's line says what a capture of it would.
                self.attempts.extend(serde_json::from_str::<Capture>(line));
                None
            }
            LogLine::Capture(capture) => Some(capture),
            LogLine::Card(card) => {
                self.cards.push(card);
                None
            }
            LogLine::LevelEnter(l) => {
                self.current_level = Some(l.into());
                None
            }
            LogLine::LevelExit => {
                self.current_level = None;
                None
            }
            LogLine::Open(l) => {
                self.opened = Some(l.into());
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

/// The part of a saved replay (in seconds from its start) to keep: from just
/// before the attempt, through it (pauses included), to the Capture press (at
/// most a few seconds after the attempt).
/// `clip_end_ms` is when the replay ends (when OBS was asked to save).
/// None if the attempt is not inside the replay at all.
pub fn trim_window(capture: &Capture, clip_end_ms: i64, clip_duration_ms: u64) -> Option<(f64, f64)> {
    let duration = clip_duration_ms as f64 / 1000.0;
    let clip_start_ms = clip_end_ms - clip_duration_ms as i64;
    let from_ms = capture.start_ms - LEAD_IN_MS;
    let to_ms = if capture.captured_ms > capture.end_ms {
        capture.captured_ms.min(capture.end_ms + MAX_TAIL_MS)
    } else {
        capture.end_ms + TAIL_MS
    };
    let from = ((from_ms - clip_start_ms) as f64 / 1000.0).max(0.0);
    let to = ((to_ms - clip_start_ms) as f64 / 1000.0).min(duration);
    (to - from >= 1.0).then_some((from, to))
}

/// OBS creates a replay's file within this long of being asked to save.
const FILE_WITHIN_MS: i64 = 10_000;
/// How far a file's time may read before the request that made it.
const CLOCK_SLACK_MS: i64 = 100;
/// How long a request is kept: longer than the folder watcher keeps trying a file.
const FORGET_AFTER_MS: i64 = 180_000;
/// How long a request is expected to still be on its way to a linked clip.
const UNDER_WAY_MS: i64 = 30_000;
/// After this long with no file, a save isn't coming.
const LOST_AFTER_MS: i64 = 60_000;

/// One replay asked of OBS for a run.
struct Pending {
    capture: Capture,
    asked_at_ms: i64,
    /// Its file has come.
    claimed: bool,
    /// Already told that it never did.
    reported: bool,
}

/// Whether a replay file made then can be the one asked for then.
fn answers(file_created_ms: i64, asked_at_ms: i64) -> bool {
    (-CLOCK_SLACK_MS..=FILE_WITHIN_MS).contains(&(file_created_ms - asked_at_ms))
}

/// Captures whose replay OBS was asked to save. Kept for a while after the file
/// comes, until the clip is linked to its run.
#[derive(Default)]
pub struct PendingSaves(Vec<Pending>);

impl PendingSaves {
    pub const fn new() -> Self {
        Self(Vec::new())
    }

    pub fn push(&mut self, capture: Capture, asked_at_ms: i64) {
        self.0.retain(|p| asked_at_ms - p.asked_at_ms < FORGET_AFTER_MS);
        self.0.push(Pending { capture, asked_at_ms, claimed: false, reported: false });
    }

    /// Whether a save is still waiting for its file.
    pub fn busy(&self, now_ms: i64) -> bool {
        self.0.iter().any(|p| !p.claimed && now_ms - p.asked_at_ms < UNDER_WAY_MS)
    }

    /// Whether a save just asked for shows all of this run already.
    pub fn covers(&self, run: &Capture, now_ms: i64) -> bool {
        self.0.iter().any(|p| p.capture.shows_all_of(run) && now_ms - p.asked_at_ms < UNDER_WAY_MS)
    }

    /// Whether this file is the replay of a clip nobody pressed anything for.
    pub fn is_autoclip(&self, file_created_ms: i64) -> bool {
        self.0.iter().any(|p| p.capture.auto && answers(file_created_ms, p.asked_at_ms))
    }

    /// Autoclips whose file never came, each told once.
    pub fn take_lost(&mut self, now_ms: i64) -> Vec<Capture> {
        let lost = self.0.iter_mut().filter(|p| {
            p.capture.auto && !p.claimed && !p.reported && now_ms - p.asked_at_ms >= LOST_AFTER_MS
        });
        lost.map(|p| {
            p.reported = true;
            p.capture.clone()
        })
        .collect()
    }

    /// The capture a new clip was saved for, with when OBS was asked. Goes by
    /// when the clip's file was created, so a replay saved just before the
    /// request (Alt+S) is never taken for it, however late it shows up.
    /// Clips can arrive out of order, so other requests are left waiting.
    pub fn claim(&mut self, file_created_ms: i64) -> Option<(Capture, i64)> {
        let found = self.0.iter_mut().rev().find(|p| !p.claimed && answers(file_created_ms, p.asked_at_ms))?;
        found.claimed = true;
        Some((found.capture.clone(), found.asked_at_ms))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn capture(start_ms: i64, end_ms: i64) -> Capture {
        serde_json::from_str(&format!(r#"{{"start_ms":{start_ms},"end_ms":{end_ms},"level_name":"X"}}"#)).unwrap()
    }

    #[test]
    fn a_replay_saved_before_the_capture_is_not_claimed_by_it() {
        // Alt+S, then Capture 2.4 s later; the Alt+S file is indexed first.
        let mut pending = PendingSaves::new();
        pending.push(capture(1_000, 2_000), 12_464);
        assert!(pending.claim(10_222).is_none());
        assert_eq!(pending.claim(12_600).map(|(_, asked)| asked), Some(12_464));
        assert!(pending.claim(12_600).is_none());
    }

    #[test]
    fn each_of_two_quick_captures_gets_its_own_replay() {
        let mut pending = PendingSaves::new();
        pending.push(capture(1_000, 2_000), 10_000);
        pending.push(capture(3_000, 4_000), 13_000);
        assert_eq!(pending.claim(10_500).unwrap().0.start_ms, 1_000);
        assert_eq!(pending.claim(13_500).unwrap().0.start_ms, 3_000);
    }

    #[test]
    fn captures_whose_clips_arrive_out_of_order_are_both_claimed() {
        let mut pending = PendingSaves::new();
        pending.push(capture(1_000, 2_000), 10_000);
        pending.push(capture(3_000, 4_000), 13_000);
        assert_eq!(pending.claim(13_500).unwrap().0.start_ms, 3_000);
        assert_eq!(pending.claim(10_500).unwrap().0.start_ms, 1_000);
    }

    #[test]
    fn a_save_that_never_produced_a_file_does_not_claim_a_later_clip() {
        let mut pending = PendingSaves::new();
        pending.push(capture(1_000, 2_000), 10_000);
        assert!(pending.claim(40_000).is_none());
    }

    fn tail_with(dir_name: &str, text: &str) -> (LogTail, PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("newbest-gd-{dir_name}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("log.jsonl");
        std::fs::write(&path, text).unwrap();
        (LogTail::new(path.clone()), path, dir)
    }

    #[test]
    fn status_is_written_for_the_mod() {
        let dir = std::env::temp_dir().join(format!("newbest-gd-status-{}", std::process::id()));
        let path = dir.join("new").join("gd-status.json");
        write_status(&path, true, 5, &GameMessages::default()).unwrap();
        let value: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(value, serde_json::json!({ "ready": true, "at_ms": 5 }));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn extra_fields_from_the_mod_are_ignored() {
        let (mut tail, path, dir) = tail_with("extra", "");
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        let samples = r#""samples":[[0,0.0],[250,3.14]]"#;
        writeln!(f, r#"{{"type":"attempt","level_id":7,{samples}}}"#).unwrap();
        writeln!(f, r#"{{"type":"capture","start_ms":1,"end_ms":2,{samples}}}"#).unwrap();
        assert_eq!(tail.poll().len(), 1);
        assert_eq!(tail.current_level().map(|l| l.level_id), Some(7));
        let _ = std::fs::remove_dir_all(&dir);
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
    fn window_runs_from_just_before_the_attempt_to_capture() {
        // 60 s replay ending at t=100 s; attempt 70-80 s, Capture at 83 s.
        let mut c = capture(70_000, 80_000);
        c.captured_ms = 83_000;
        assert_eq!(trim_window(&c, 100_000, 60_000).unwrap(), (28.5, 43.0));
        // Capture long after the attempt: capped a few seconds after it ended.
        c.captured_ms = 99_000;
        assert_eq!(trim_window(&c, 100_000, 60_000).unwrap(), (28.5, 45.0));
        // Unknown capture time: short tail.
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
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_save_covers_its_run_until_its_clip_can_be_linked() {
        let mut pending = PendingSaves::new();
        let run = Capture { end_percent: 70, ..capture(1_000, 2_000) };
        pending.push(run.clone(), 10_000);
        assert!(pending.busy(10_100) && pending.covers(&run, 10_100));
        assert!(!pending.covers(&Capture { end_percent: 90, ..run.clone() }, 10_100), "played on since");
        assert!(pending.claim(10_200).is_some());
        assert!(pending.claim(10_200).is_none(), "one file per save");
        assert!(!pending.busy(10_300));
        assert!(pending.covers(&run, 10_300), "still being cut");
        assert!(!pending.covers(&run, 50_000));
    }

    #[test]
    fn a_capture_from_the_middle_of_a_run_does_not_show_its_death() {
        let at = |result: &str| Capture { end_percent: 70, result: result.into(), ..capture(1_000, 2_000) };
        assert!(!at("in_progress").shows_all_of(&at("died")));
        assert!(at("in_progress").shows_all_of(&at("quit")), "left where it was paused");
        assert!(at("died").shows_all_of(&at("died")));
    }

    #[test]
    fn a_save_with_no_file_is_told_once() {
        let mut pending = PendingSaves::new();
        pending.push(Capture { auto: true, ..capture(1_000, 2_000) }, 10_000);
        assert!(pending.is_autoclip(10_500) && !pending.is_autoclip(5_000), "an Alt+S from before");
        assert!(pending.take_lost(20_000).is_empty());
        assert_eq!(pending.take_lost(80_000).len(), 1);
        assert!(pending.take_lost(90_000).is_empty());
    }

    #[test]
    fn finished_attempts_are_handed_out() {
        let path = std::env::temp_dir().join(format!("gd-attempts-tail-{}.jsonl", std::process::id()));
        let line = r#"{"type":"attempt","start_ms":1,"end_ms":2,"level_id":7,"end_percent":40}
"#;
        std::fs::write(&path, line).unwrap();
        let mut tail = LogTail::new(path.clone());
        // The one from just before a restart may still be worth clipping.
        assert!(tail.poll().is_empty() && tail.take_attempts().len() == 1);
        std::fs::write(&path, line.repeat(2)).unwrap();
        tail.poll();
        assert_eq!(tail.take_attempts().len(), 1);
        std::fs::remove_file(path).unwrap();
    }
}
