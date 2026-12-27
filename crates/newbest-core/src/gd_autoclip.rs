//! Saving a clip by itself: every level beaten, and if asked for, long runs and
//! new bests. The runs come from the mod's log; the clip is then saved and cut
//! like a Capture.

use std::collections::VecDeque;

use serde::{Deserialize, Serialize};

use crate::gd::Capture;
use crate::gd_plays::PLATFORMER;
use crate::library::{self, Library};
use crate::Result;

const KEY: &str = "gd_autoclip";

/// How long after a run ends the replay is saved, so the clip has its ending.
const TAIL_MS: i64 = 3_000;
/// The same for a completion, which has its animation and end screen.
const COMPLETION_TAIL_MS: i64 = 5_000;
/// A line this old when read is not a run just played.
const OLD_LINE_MS: i64 = 30_000;
/// Play this long ago may have left the replay buffer (three minutes unless
/// changed).
const BUFFER_MS: i64 = 150_000;
/// How long a due save waits for OBS, which may still be connecting after a
/// restart.
const WAIT_FOR_OBS_MS: i64 = 15_000;

/// Whether a run's line was written just now, so is worth looking at.
pub fn is_recent(run: &Capture, now_ms: i64) -> bool {
    now_ms - run.end_ms <= OLD_LINE_MS
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Autoclip {
    pub long_on: bool,
    /// How much of the level a run has to cover.
    pub long_percent: i64,
    pub best_on: bool,
    /// A new best short of this is left alone.
    pub best_percent: i64,
}

impl Default for Autoclip {
    fn default() -> Self {
        Self { long_on: false, long_percent: 50, best_on: false, best_percent: 30 }
    }
}

/// How far a run got, 100 for a completion.
pub fn reached(run: &Capture) -> i64 {
    if run.result == "completed" { 100 } else { run.end_percent }
}

/// Beating the level: from 0 to the end, played for real. A linked copy is not
/// the level.
fn is_win(run: &Capture, copy: bool) -> bool {
    !copy && run.result == "completed" && run.start_percent == 0 && !run.start_pos && !run.practice && !run.noclip
}

impl Autoclip {
    /// Whether this run gets a clip. A linked copy's run is a start position's:
    /// its best is the copy's, not the level's.
    pub fn wants(&self, run: &Capture, copy: bool) -> bool {
        if is_win(run, copy) {
            return true; // whatever is switched on
        }
        if run.noclip || run.length == PLATFORMER || reached(run) <= run.start_percent {
            return false;
        }
        let long = self.long_on && reached(run) - run.start_percent >= self.long_percent;
        // `new_best` is never practice or a start position. A run left from the
        // pause menu gets no new best from the game.
        let ended = run.result == "died" || run.result == "completed";
        let best = self.best_on && !copy && !run.practice && ended && run.new_best && reached(run) >= self.best_percent;
        long || best
    }
}

/// When the run's play stopped. One left from the pause menu (quit or restart)
/// is logged when left, however long the game was paused before that.
fn played_end_ms(run: &Capture) -> i64 {
    if run.result != "quit" && run.result != "restart" {
        return run.end_ms;
    }
    // The last sample is taken when the line is written; the one before it is
    // from the last moment actually played.
    match run.samples.len().checked_sub(2).map(|i| run.samples[i].0) {
        Some(ms) if run.end_ms - (run.start_ms + ms) > 1_000 => run.start_ms + ms,
        _ => run.end_ms,
    }
}

/// Runs waiting for their tail before the replay is saved.
#[derive(Default)]
pub struct Queue(VecDeque<(Capture, i64)>);

/// What `Queue::next` has for the caller.
#[derive(Debug)]
pub enum Due {
    Save(Capture),
    /// Too long ago to still be in the replay buffer.
    Missed(Capture),
}

impl Queue {
    pub const fn new() -> Self {
        Self(VecDeque::new())
    }

    pub fn push(&mut self, mut run: Capture, now_ms: i64) {
        if !is_recent(&run, now_ms) {
            return;
        }
        let end = played_end_ms(&run);
        let tail = if run.result == "completed" { COMPLETION_TAIL_MS } else { TAIL_MS };
        run.end_ms = end;
        run.captured_ms = end + tail;
        run.auto = true;
        let due = run.captured_ms.max(now_ms);
        self.0.push_back((run, due));
    }

    /// Whether a run waiting here shows all of this one.
    pub fn covers(&self, run: &Capture) -> bool {
        self.0.iter().any(|(waiting, _)| waiting.shows_all_of(run))
    }

    /// The next run whose time has come. One at a time, and none while `busy`:
    /// two saves asked of OBS close together can come out as one file.
    pub fn next(&mut self, now_ms: i64, busy: bool, ready: bool) -> Option<Due> {
        let &(ref run, due) = self.0.front()?;
        let late = now_ms - run.end_ms > BUFFER_MS;
        let hold = busy || (!ready && now_ms - due < WAIT_FOR_OBS_MS);
        if now_ms < due || (hold && !late) {
            return None;
        }
        let (run, _) = self.0.pop_front()?;
        Some(if late { Due::Missed(run) } else { Due::Save(run) })
    }
}

impl Library {
    pub fn gd_autoclip(&self) -> Result<Autoclip> {
        Ok(self.setting(KEY)?.and_then(|json| serde_json::from_str(&json).ok()).unwrap_or_default())
    }

    /// Save the choices, kept within their limits. Returns what was stored.
    pub fn set_gd_autoclip(&self, choices: &Autoclip) -> Result<Autoclip> {
        let mut clean = *choices;
        clean.long_percent = clean.long_percent.clamp(1, 100);
        clean.best_percent = clean.best_percent.clamp(0, 100);
        self.set_setting(KEY, &serde_json::to_string(&clean).expect("plain data is valid JSON"))?;
        Ok(clean)
    }

    /// Whether this run should be clipped by itself.
    pub fn gd_wants_autoclip(&self, run: &Capture) -> Result<bool> {
        let choices = self.gd_autoclip()?;
        if !choices.long_on && !choices.best_on && !is_win(run, false) {
            return Ok(false);
        }
        let copy = {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            library::alias_of(&tx, &run.to_run().level)?.is_some()
        };
        Ok(choices.wants(run, copy))
    }

    /// Whether a clip already shows all of this run.
    pub fn gd_run_has_clip(&self, run: &Capture) -> Result<bool> {
        Ok(self.conn().query_row(
            "SELECT EXISTS (SELECT 1 FROM gd_runs r JOIN clips c ON c.id = r.clip_id
             WHERE r.play_ms = ?1 AND COALESCE(r.end_percent, 100) >= ?2
               AND c.status != 'missing' AND c.pending_delete = 0)",
            [run.start_ms, reached(run)],
            |r| r.get(0),
        )?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(start: i64, end: i64) -> Capture {
        Capture {
            start_ms: 1_000_000,
            end_ms: 1_060_000,
            start_percent: start,
            end_percent: end,
            start_pos: start > 0,
            result: "died".into(),
            ..serde_json::from_str(r#"{"start_ms":0,"end_ms":0}"#).unwrap()
        }
    }

    const BOTH: Autoclip = Autoclip { long_on: true, long_percent: 60, best_on: true, best_percent: 30 };

    #[test]
    fn long_runs_go_by_how_much_is_covered() {
        assert!(BOTH.wants(&run(0, 60), false));
        assert!(BOTH.wants(&run(30, 90), false));
        assert!(!BOTH.wants(&run(30, 89), false));
        // A completion from a start position reaches 100.
        assert!(BOTH.wants(&Capture { result: "completed".into(), ..run(40, 0) }, false));
        assert!(!Autoclip::default().wants(&run(0, 99), false));
    }

    #[test]
    fn beating_a_level_is_clipped_with_nothing_switched_on() {
        let off = Autoclip::default();
        let win = Capture { result: "completed".into(), ..run(0, 100) };
        assert!(off.wants(&win, false));
        // Platformers are beaten too.
        assert!(off.wants(&Capture { length: PLATFORMER, ..win.clone() }, false));
        assert!(!off.wants(&win, true), "a copy");
        assert!(!off.wants(&Capture { practice: true, ..win.clone() }, false));
        assert!(!off.wants(&Capture { noclip: true, ..win.clone() }, false));
        assert!(!off.wants(&Capture { start_pos: true, ..win.clone() }, false));
        assert!(!off.wants(&Capture { start_percent: 40, ..win }, false));
    }

    #[test]
    fn noclip_and_platformers_never_clip() {
        // Practice is a start position run: long ones clip, never as a new best.
        assert!(BOTH.wants(&Capture { practice: true, ..run(0, 90) }, false));
        assert!(!BOTH.wants(&Capture { practice: true, new_best: true, ..run(60, 90) }, false));
        assert!(!BOTH.wants(&Capture { noclip: true, ..run(0, 90) }, false));
        assert!(!BOTH.wants(&Capture { length: PLATFORMER, ..run(0, 90) }, false));
    }

    #[test]
    fn new_bests_need_the_lowest_percent_and_the_real_level() {
        let best = |end| Capture { new_best: true, ..run(0, end) };
        assert!(!BOTH.wants(&Capture { result: "restart".into(), ..best(45) }, false), "no best was saved");
        assert!(BOTH.wants(&best(30), false));
        assert!(!BOTH.wants(&best(29), false));
        assert!(!BOTH.wants(&best(45), true), "a copy's best is not the level's");
        assert!(!Autoclip { best_on: false, ..BOTH }.wants(&best(45), false));
    }

    #[test]
    fn a_run_is_saved_after_its_tail_and_one_at_a_time() {
        let mut queue = Queue::new();
        queue.push(run(0, 70), 1_060_200);
        queue.push(Capture { start_ms: 1_060_500, end_ms: 1_061_000, ..run(0, 80) }, 1_061_100);
        assert!(queue.next(1_062_000, false, true).is_none(), "the tail isn't recorded yet");
        assert!(matches!(queue.next(1_063_000, false, true), Some(Due::Save(r)) if r.auto && r.captured_ms == 1_063_000));
        assert!(queue.next(1_065_000, true, true).is_none(), "the first save isn't in yet");
        assert!(matches!(queue.next(1_066_000, false, true), Some(Due::Save(r)) if r.end_percent == 80));
        assert!(queue.next(1_070_000, false, true).is_none());
    }

    #[test]
    fn a_long_pause_before_quitting_is_not_part_of_the_run() {
        let mut queue = Queue::new();
        let quit = |paused_at| Capture {
            result: "quit".into(),
            samples: vec![(0, 0.0), (paused_at, 70.0), (200_000, 70.0)],
            end_ms: 1_200_000,
            ..run(0, 70)
        };
        // Played until 40 s before it was quit: the replay still holds it.
        queue.push(quit(160_000), 1_200_100);
        assert!(matches!(queue.next(1_200_100, false, true), Some(Due::Save(r)) if r.end_ms == 1_160_000));
        queue.push(quit(20_000), 1_200_100);
        assert!(matches!(queue.next(1_200_100, false, true), Some(Due::Missed(_))));
    }

    #[test]
    fn a_due_save_waits_a_while_for_obs() {
        let mut queue = Queue::new();
        queue.push(run(0, 70), 1_060_100);
        assert!(queue.next(1_070_000, false, false).is_none());
        assert!(matches!(queue.next(1_079_000, false, false), Some(Due::Save(_))));
    }

    #[test]
    fn old_lines_are_not_runs_just_played() {
        let mut queue = Queue::new();
        queue.push(run(0, 70), 1_200_000);
        assert!(queue.next(1_300_000, false, true).is_none());
    }
}
