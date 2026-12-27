//! Levels just beaten in the game, kept until the app has celebrated them.
//!
//! Only the mod's log adds to this (a normal run from 0 that finished), so
//! imports and dates entered by hand never do.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::library::{GdLevel, Library};
use crate::Result;

const WINS: &str = "gd_wins";
/// The saved list is read, changed and written back by two threads.
static SAVING: Mutex<()> = Mutex::new(());
/// A completion clip this much older than a win means the level was beaten before.
const EARLIER_MS: i64 = 10 * 60 * 1000;
/// A win older than this is no longer news.
const STALE_MS: i64 = 30 * 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GdWin {
    pub level_id: i64,
    /// The game's best before the run that beat it.
    pub from_percent: i64,
    pub at_ms: i64,
    /// A level beaten before, beaten again. Not a first completion.
    #[serde(default)]
    pub again: bool,
}

/// A finished attempt of the mod's log, if it is a real completion.
#[derive(Deserialize)]
pub(crate) struct WinLine {
    #[serde(rename = "type")]
    kind: String,
    result: String,
    #[serde(default)]
    practice: bool,
    #[serde(default)]
    start_pos: bool,
    #[serde(default)]
    noclip: bool,
    #[serde(default)]
    start_percent: i64,
    #[serde(default)]
    best_before: i64,
    pub(crate) end_ms: i64,
    #[serde(flatten)]
    level: crate::gd::LevelLine,
}

impl WinLine {
    pub(crate) fn parse(line: &str) -> Option<WinLine> {
        let w: WinLine = serde_json::from_str(line).ok()?;
        let real = w.kind == "attempt" && w.result == "completed" && !w.practice && !w.start_pos && !w.noclip;
        (real && w.start_percent == 0).then_some(w)
    }
}

impl Library {
    /// Keep a completion to be celebrated, marked if the level was beaten
    /// before. A first one with no clip is also entered as progress, so it lists
    /// as completed.
    pub(crate) fn note_gd_win(&self, win: WinLine) -> Result<()> {
        let level = GdLevel::from(win.level);
        if level.level_id <= 0 {
            return Ok(());
        }
        // Not counting recorded runs: this very completion may already be one.
        let overview = self.gd_overview_clips()?;
        let known = overview.levels.iter().chain(&overview.others).find(|l| l.level.level_id == level.level_id);
        let earlier: bool = self.conn().query_row(
            "SELECT EXISTS(SELECT 1 FROM gd_runs r JOIN clips c ON c.id = r.clip_id
             WHERE r.level_id = ?1 AND r.result = 'completed' AND r.practice = 0 AND r.start_pos = 0 AND r.noclip = 0
               AND COALESCE(r.start_percent, 0) = 0 AND c.created_at_ms < ?2)",
            [level.level_id, win.end_ms - EARLIER_MS],
            |row| row.get(0),
        )?;
        let again = win.best_before >= 100 || earlier || known.is_some_and(|l| l.own_best == Some(100));
        if !again && !known.is_some_and(|l| l.beaten()) {
            self.set_gd_progress(&level, 100, Some(win.end_ms))?;
        }
        // Off the list, it has no row to celebrate on.
        let removed: bool = self.conn().query_row(
            "SELECT EXISTS(SELECT 1 FROM gd_levels WHERE level_id = ?1 AND removed)",
            [level.level_id],
            |row| row.get(0),
        )?;
        if removed {
            return Ok(());
        }
        let _saving = SAVING.lock().unwrap();
        let mut wins = self.saved_wins()?;
        if wins.iter().all(|w| w.level_id != level.level_id) {
            wins.push(GdWin { level_id: level.level_id, from_percent: win.best_before.max(0), at_ms: win.end_ms, again });
            self.save_wins(&wins)?;
        }
        Ok(())
    }

    /// The wins still to be celebrated, oldest first.
    pub fn gd_wins(&self, now_ms: i64) -> Result<Vec<GdWin>> {
        let mut wins = self.saved_wins()?;
        wins.retain(|w| now_ms - w.at_ms < STALE_MS);
        wins.sort_by_key(|w| w.at_ms);
        Ok(wins)
    }

    pub fn gd_win_seen(&self, level_id: i64) -> Result<()> {
        let _saving = SAVING.lock().unwrap();
        let mut wins = self.saved_wins()?;
        wins.retain(|w| w.level_id != level_id);
        self.save_wins(&wins)
    }

    fn saved_wins(&self) -> Result<Vec<GdWin>> {
        Ok(self.setting(WINS)?.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default())
    }

    fn save_wins(&self, wins: &[GdWin]) -> Result<()> {
        self.set_setting(WINS, &serde_json::to_string(wins).unwrap_or_default())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(id: i64, before: i64, start: i64, at: i64) -> String {
        format!(
            r#"{{"type":"attempt","level_id":{id},"level_name":"L{id}","result":"completed","start_percent":{start},"best_before":{before},"end_ms":{at}}}"#
        )
    }

    #[test]
    fn completions_from_the_start_say_whether_they_are_the_first() {
        let root = std::env::temp_dir().join(format!("newbest-wins-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("db"), &root.join("thumbs")).unwrap();
        assert!(WinLine::parse(&line(1, 40, 30, 5)).is_none());
        let practice = line(1, 40, 0, 5).replace("\"result\"", "\"practice\":true,\"result\"");
        assert!(WinLine::parse(&practice).is_none());
        for l in [line(1, 62, 0, 5), line(1, 62, 0, 6), line(2, 100, 0, 7)] {
            library.note_gd_win(WinLine::parse(&l).unwrap()).unwrap();
        }
        assert_eq!(library.gd_wins(10).unwrap(), [
            GdWin { level_id: 1, from_percent: 62, at_ms: 5, again: false },
            GdWin { level_id: 2, from_percent: 100, at_ms: 7, again: true },
        ]);
        assert!(library.gd_overview().unwrap().levels.iter().any(|l| l.level.level_id == 1 && l.beaten()));
        library.gd_win_seen(1).unwrap();
        library.gd_win_seen(2).unwrap();
        // Beaten again is told apart from the first time.
        library.note_gd_win(WinLine::parse(&line(1, 62, 0, 8)).unwrap()).unwrap();
        assert!(library.gd_wins(10).unwrap()[0].again);
        let _ = std::fs::remove_dir_all(&root);
    }
}
