//! Every run the mod records, clip or not.
//!
//! The mod's log has a line for each finished attempt, written whether or not
//! New Best is open. They are kept here as they are, by the level that was
//! played, so copies linked or unlinked later take their runs with them. A
//! clip names the run it shows by its start (`gd_runs.play_ms`), and that run
//! is then told by the clip alone, so nothing is counted twice.

use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::gd_stats::{SaveLevel, Source};
use crate::gd_tiny::Pace;
use crate::library::Library;
use crate::Result;

const OFFSET: &str = "gd_plays_offset";
/// The game's length number for a platformer level, where percentages mean nothing.
pub(crate) const PLATFORMER: i64 = 5;

/// A run that can be listed: it has a stretch of the level.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdPlay {
    pub from: i64,
    pub to: i64,
    /// Not a run from 0: a start position, or a copy of the level.
    pub start_pos: bool,
    pub at_ms: i64,
    /// The game's own count of the attempt, where the log gave one.
    pub attempt: Option<i64>,
    /// Far enough from 0 to be listed as progress (see gd_tiny.rs).
    pub progress: bool,
}

/// What a level's recorded runs add to its clips.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdPlays {
    /// The furthest run without a clip from each start.
    pub best: Vec<GdPlay>,
    /// Runs without a clip that were a new best from 0, oldest first.
    pub new_bests: Vec<GdPlay>,
}

/// An "attempt" line of the mod's log.
#[derive(Deserialize)]
struct AttemptLine {
    start_ms: i64,
    end_ms: i64,
    level_id: i64,
    #[serde(default)]
    level_name: String,
    #[serde(default)]
    creator: String,
    #[serde(default)]
    stars: i64,
    #[serde(default)]
    difficulty: String,
    #[serde(default)]
    length: i64,
    #[serde(default)]
    start_percent: i64,
    end_percent: i64,
    #[serde(default)]
    practice: bool,
    #[serde(default)]
    start_pos: bool,
    /// Missing from a mod too old to tell.
    noclip: Option<bool>,
    #[serde(default)]
    result: String,
    best_before: Option<i64>,
    attempt: Option<i64>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum Line {
    Attempt(AttemptLine),
    Capture(crate::gd::Capture),
    /// Time in a level since the last such line, pauses left out.
    Played { at_ms: i64, ms: i64 },
    #[serde(other)]
    Other,
}

/// A clip captured before runs were recorded here is told apart from another
/// session's by when it was made.
const CAPTURE_WITHIN_MS: i64 = 10 * 60 * 1000;

/// The clips that show all of a run `p`. One captured from the pause menu
/// stops short of a run that was played on, so it doesn't stand for it.
pub(crate) const CLIPS_OF_RUN: &str = "SELECT r.clip_id FROM gd_runs r JOIN clips c ON c.id = r.clip_id
    WHERE r.play_ms = p.start_ms AND max(COALESCE(r.end_percent, 100), COALESCE(r.hand_end, 0)) >= p.end_percent
      AND c.status != 'missing' AND c.pending_delete = 0";

struct Row {
    play: GdPlay,
    best_before: i64,
    counts: bool,
    clipped: bool,
    had_clip: bool,
    ms: i64,
    length: i64,
}

impl Library {
    /// Keep the runs the mod has logged since the last time, whenever that was.
    /// True if there were any.
    pub fn read_gd_plays(&self, log: &Path) -> Result<bool> {
        let Ok(mut file) = std::fs::File::open(log) else { return Ok(false) };
        let len = file.metadata().map(|m| m.len()).unwrap_or(0);
        let saved: Option<String> = self.setting(OFFSET)?;
        let mut offset: u64 = saved.and_then(|v| v.parse().ok()).unwrap_or(0);
        if len < offset {
            offset = 0; // the log was cleared or replaced
        }
        let mut bytes = Vec::new();
        if len == offset || file.seek(SeekFrom::Start(offset)).is_err() || file.read_to_end(&mut bytes).is_err() {
            return Ok(false);
        }
        // An unfinished last line waits for next time.
        let Some(end) = bytes.iter().rposition(|&b| b == b'\n') else { return Ok(false) };
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let (mut added, mut linked) = (0, 0);
        for line in String::from_utf8_lossy(&bytes[..=end]).lines() {
            match serde_json::from_str::<Line>(line) {
                Ok(Line::Attempt(a)) => {
                    if a.level_id > 0 {
                        added += note_level(&tx, &a)?;
                    }
                    let new = tx.execute(
                        "INSERT OR IGNORE INTO gd_plays (start_ms, end_ms, source_id, name, creator, length,
                            start_percent, end_percent, practice, start_pos, noclip, result, best_before, attempt)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)",
                        params![
                            a.start_ms, a.end_ms, a.level_id.max(0), a.level_name, a.creator, a.length,
                            a.start_percent, a.end_percent, a.practice, a.start_pos, a.noclip, a.result, a.best_before, a.attempt
                        ],
                    )?;
                    // So a level listed without clips sorts by when it was played.
                    if new > 0 {
                        tx.execute(
                            "UPDATE gd_levels SET last_played_ms = max(last_played_ms, ?2) WHERE level_id = ?1",
                            params![a.level_id, a.end_ms],
                        )?;
                    }
                    added += new;
                    // A run kept before its number was.
                    if new == 0 {
                        added += tx.execute(
                            "UPDATE gd_plays SET attempt = ?4
                             WHERE start_ms = ?1 AND source_id = ?2 AND name = ?3 AND attempt IS NULL AND ?4 IS NOT NULL",
                            params![a.start_ms, a.level_id.max(0), a.level_name, a.attempt],
                        )?;
                    }
                }
                // Links clips captured before this was kept. A new capture's
                // clip doesn't exist yet: `set_gd_play` links it.
                // Not by level: the clip may be filed under another than was played.
                Ok(Line::Capture(c)) => {
                    // A captured run had a clip, whether or not it is still there.
                    // It counted then, so one from a mod too old to say isn't noclip.
                    linked += tx.execute(
                        "UPDATE gd_plays SET had_clip = 1, noclip = COALESCE(noclip,
                            (SELECT max(noclip) FROM gd_runs WHERE play_ms = ?1), 0)
                         WHERE start_ms = ?1 AND NOT had_clip",
                        [c.start_ms],
                    )?;
                    linked += tx.execute(
                        "UPDATE gd_runs SET play_ms = ?1
                         WHERE play_ms IS NULL AND attempt = ?2 AND start_percent = ?3 AND end_percent = ?4
                           AND clip_id IN (SELECT id FROM clips WHERE abs(created_at_ms - ?5) < ?6)",
                        params![
                            c.start_ms, c.attempt, c.start_percent,
                            if c.result == "completed" { 100 } else { c.end_percent },
                            c.captured_ms, CAPTURE_WITHIN_MS
                        ],
                    )?;
                }
                Ok(Line::Played { at_ms, ms }) if ms > 0 => {
                    added += tx.execute("INSERT OR IGNORE INTO gd_played (at_ms, ms) VALUES (?1, ?2)", [at_ms, ms])?;
                }
                _ => {}
            }
        }
        // Lines with nothing to keep are read again next time, rather than
        // changing the library (and redrawing everything) for them.
        if added + linked > 0 {
            tx.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![OFFSET, (offset + end as u64 + 1).to_string()],
            )?;
        }
        tx.commit()?;
        Ok(added + linked > 0)
    }

    /// Note which recorded run a clip shows.
    pub fn set_gd_play(&self, clip_id: i64, start_ms: i64) -> Result<()> {
        self.conn().execute("UPDATE gd_runs SET play_ms = ?2 WHERE clip_id = ?1", params![clip_id, start_ms])?;
        Ok(())
    }

    /// Whether the mod saw (nearly) all of a level's `attempts`, so that the time
    /// it logged is the whole time and not only what came after it was installed.
    /// A few attempts never get a line, hence not all of them.
    pub fn gd_time_is_whole(&self, level_id: i64, attempts: i64, save: &[SaveLevel]) -> Result<bool> {
        // A level not listed has no linked copies to add.
        let sources = self.gd_sources(&[level_id], save)?.pop().map(|(_, s)| s);
        let sources = sources.unwrap_or_else(|| vec![Source { id: level_id, name: String::new(), copy: false }]);
        let conn = self.conn();
        let mut seen = 0;
        for source in sources {
            seen += conn.query_row(
                "SELECT count(*) FROM gd_plays WHERE source_id = ?1 AND (?1 > 0 OR name = ?2) AND NOT kept",
                params![source.id, source.name],
                |r| r.get::<_, i64>(0),
            )?;
        }
        Ok(attempts > 0 && seen * 5 >= attempts * 4)
    }

    /// The recorded runs of one level and its linked copies.
    pub fn gd_level_plays(&self, level_id: i64, save: &[SaveLevel]) -> Result<GdPlays> {
        Ok(self.gd_plays_of(&[level_id], save)?.remove(&level_id).unwrap_or_default())
    }

    /// The same for many levels at once. Levels with no runs are left out.
    pub(crate) fn gd_plays_of(&self, level_ids: &[i64], save: &[SaveLevel]) -> Result<HashMap<i64, GdPlays>> {
        let sources = self.gd_sources(level_ids, save)?;
        let conn = self.conn();
        let mut all = HashMap::new();
        for (level_id, sources) in sources {
            let mut rows = Vec::new();
            for source in &sources {
                read_rows(&conn, level_id, source, &mut rows)?;
            }
            if !rows.is_empty() {
                all.insert(level_id, gather(rows));
            }
        }
        Ok(all)
    }
}

/// Keep what the mod says about a level. The number of rows that changed.
fn note_level(conn: &Connection, a: &AttemptLine) -> Result<usize> {
    let mut stmt = conn.prepare_cached(
        "INSERT INTO gd_seen (level_id, level_name, creator, stars, level_length, difficulty)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(level_id) DO UPDATE SET level_name = excluded.level_name, creator = excluded.creator,
            stars = excluded.stars, level_length = excluded.level_length, difficulty = excluded.difficulty
         WHERE excluded.difficulty != ''
           AND (level_name, stars, difficulty) IS NOT (excluded.level_name, excluded.stars, excluded.difficulty)",
    )?;
    Ok(stmt.execute(params![a.level_id, a.level_name, a.creator, a.stars, a.length, a.difficulty])?)
}

/// A clip filed under another level (a copy the game names keeps its own)
/// isn't on this level's page, so its run still shows here.
fn read_rows(conn: &Connection, level_id: i64, source: &Source, rows: &mut Vec<Row>) -> Result<()> {
    let mut stmt = conn.prepare_cached(&format!(
        "SELECT start_percent, end_percent, start_pos OR practice, end_ms, best_before,
                noclip IS 0 AND length != {PLATFORMER} AND end_percent > start_percent,
                EXISTS ({CLIPS_OF_RUN} AND r.level_id = ?3), had_clip, attempt,
                end_ms - start_ms, length
         FROM gd_plays p WHERE source_id = ?1 AND (?1 > 0 OR name = ?2)"
    ))?;
    let found = stmt.query_map(params![source.id, source.name, level_id], |r| {
        Ok(Row {
            play: GdPlay {
                from: r.get(0)?,
                to: r.get(1)?,
                // Neither a copy's run nor practice is one from the level's start.
                start_pos: r.get::<_, bool>(2)? || source.copy,
                at_ms: r.get(3)?,
                attempt: r.get(8)?,
                progress: false,
            },
            best_before: r.get::<_, Option<i64>>(4)?.unwrap_or(0),
            counts: r.get(5)?,
            clipped: r.get(6)?,
            had_clip: r.get(7)?,
            ms: r.get(9)?,
            length: r.get(10)?,
        })
    })?;
    for row in found {
        rows.push(row?);
    }
    Ok(())
}

fn gather(mut rows: Vec<Row>) -> GdPlays {
    rows.retain(|r| r.counts);
    rows.sort_by_key(|r| r.play.at_ms);
    let from_zero = |p: &GdPlay| p.from == 0 && !p.start_pos;
    let mut pace = Pace::default();
    for row in &rows {
        pace.add(row.play.to - row.play.from, row.ms, row.length);
    }
    let level = pace.length();
    let mut best: BTreeMap<(i64, bool), GdPlay> = BTreeMap::new();
    let mut new_bests = Vec::new();
    let mut reached = 0;
    for row in &rows {
        let mut play = row.play;
        play.progress = from_zero(&play) && level.is_best(play.to);
        if from_zero(&play) {
            // The game's own best counts runs from before they were recorded.
            // A run that had a clip keeps the place the clip gave it.
            let before = if row.had_clip { reached } else { reached.max(row.best_before) };
            if !row.clipped && play.to > before && play.progress {
                new_bests.push(play);
            }
            reached = reached.max(play.to);
        }
        if !row.clipped {
            // Oldest first, so the newest of equals is the one kept.
            let kept = best.entry((play.from, play.start_pos)).or_insert(play);
            if play.to >= kept.to {
                *kept = play;
            }
        }
    }
    GdPlays {
        best: best.into_values().filter(|p| level.is_run(p.to - p.from)).collect(),
        new_bests,
    }
}

/// What a level's runs from 0 say when they go further than its clips.
pub(crate) struct OwnBest {
    pub percent: i64,
    /// When it was first beaten, if it was.
    pub beaten_ms: Option<i64>,
}

/// The best from 0 of each level as played, without clips: by ID, or by name
/// for a local one. Copies counted as another level are left out, as a copy
/// never counts from 0.
pub(crate) fn own_bests(conn: &Connection) -> Result<HashMap<(i64, String), OwnBest>> {
    let mut stmt = conn.prepare(&format!(
        "SELECT source_id, CASE WHEN source_id > 0 THEN '' ELSE lower(name) END AS local, MAX(end_percent),
                MIN(CASE WHEN end_percent = 100 AND NOT undated THEN end_ms END)
         FROM gd_plays p
         WHERE practice = 0 AND start_pos = 0 AND start_percent = 0 AND noclip IS 0 AND length != {PLATFORMER}
           AND end_percent > 0 AND NOT EXISTS ({CLIPS_OF_RUN})
           AND NOT EXISTS (SELECT 1 FROM gd_aliases a WHERE a.source_id = p.source_id AND (p.source_id > 0 OR a.name = p.name))
         GROUP BY source_id, local"
    ))?;
    let bests = stmt
        .query_map([], |r| Ok(((r.get(0)?, r.get(1)?), OwnBest { percent: r.get(2)?, beaten_ms: r.get(3)? })))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(bests)
}

/// The local day of a time, as beaten dates are written.
pub(crate) fn local_day(conn: &Connection, ms: i64) -> Result<Option<String>> {
    Ok(conn
        .query_row("SELECT strftime('%Y-%m-%d', ?1 / 1000, 'unixepoch', 'localtime')", [ms], |r| r.get(0))
        .optional()?
        .flatten())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{GdLevel, GdRun};

    fn line(start_ms: i64, level_id: i64, from: i64, to: i64, extra: &str) -> String {
        let result = if to == 100 { "completed" } else { "died" };
        format!(
            r#"{{"type":"attempt","level_id":{level_id},"level_name":"L","start_ms":{start_ms},"end_ms":{},"start_percent":{from},"end_percent":{to},"result":"{result}","noclip":false{extra}}}"#,
            start_ms + 1000
        ) + "\n"
    }

    fn library(name: &str, log: &str) -> (Library, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("newbest-plays-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("log.jsonl");
        std::fs::write(&path, log).unwrap();
        let library = Library::open(&dir.join("db.sqlite"), &dir.join("thumbs")).unwrap();
        (library, path)
    }

    fn level(level_id: i64) -> GdLevel {
        GdLevel { level_id, name: "L".into(), ..GdLevel::default() }
    }

    #[test]
    fn time_is_whole_only_when_nearly_every_attempt_was_logged() {
        let log: String = (1..=8).map(|n| line(n * 1000, 7, 0, 50, "")).collect();
        let (library, path) = library("whole", &log);
        library.read_gd_plays(&path).unwrap();
        assert!(library.gd_time_is_whole(7, 10, &[]).unwrap());
        assert!(!library.gd_time_is_whole(7, 11, &[]).unwrap());
    }

    #[test]
    fn runs_are_read_once_and_a_half_line_waits() {
        let half = line(3000, 7, 0, 20, "");
        let log = line(1000, 7, 0, 50, "") + &half[..20];
        let (library, path) = library("once", &log);
        assert!(library.read_gd_plays(&path).unwrap());
        assert!(!library.read_gd_plays(&path).unwrap());
        std::fs::write(&path, line(1000, 7, 0, 50, "") + &half).unwrap();
        assert!(library.read_gd_plays(&path).unwrap());
        assert_eq!(library.gd_level_plays(7, &[]).unwrap().best.len(), 0, "not a level yet");
        library.set_gd_progress(&level(7), 10, None).unwrap();
        assert_eq!(library.gd_level_plays(7, &[]).unwrap().best[0].to, 50);
    }

    #[test]
    fn only_runs_that_count_are_listed() {
        let log = [
            line(1000, 7, 0, 40, r#","best_before":30"#),
            line(2000, 7, 0, 90, r#","practice":true"#),
            line(3000, 7, 0, 95, "").replace("\"noclip\":false", "\"noclip\":true"),
            line(4000, 7, 0, 96, "").replace(",\"noclip\":false", ""),
            line(5000, 7, 0, 85, r#","best_before":40"#),
            line(6000, 7, 0, 85, r#","best_before":85"#),
            line(7000, 7, 60, 100, r#","start_pos":true"#),
            line(8000, 7, 0, 35, r#","best_before":85"#),
            line(9000, 7, 0, 99, r#","length":5"#),
        ]
        .concat();
        let (library, path) = library("count", &log);
        library.set_gd_progress(&level(7), 10, None).unwrap();
        library.read_gd_plays(&path).unwrap();
        let plays = library.gd_level_plays(7, &[]).unwrap();
        let ends = |p: &[GdPlay]| p.iter().map(|p| (p.from, p.to)).collect::<Vec<_>>();
        // The practice run is listed, as one from a start position.
        assert_eq!(ends(&plays.best), [(0, 85), (0, 90), (60, 100)]);
        assert_eq!(plays.best[0].at_ms, 7000, "the newest of equals");
        assert_eq!(ends(&plays.new_bests), [(0, 40), (0, 85)]);
    }

    #[test]
    fn a_clipped_run_is_told_by_its_clip_alone() {
        let capture = r#"{"type":"capture","level_id":7,"start_ms":1000,"end_ms":2000,"captured_ms":2000,"attempt":3,"start_percent":0,"end_percent":88,"result":"died"}"#;
        let log = line(1000, 7, 0, 88, "") + capture + "\n";
        let (library, path) = library("clip", &log);
        library
            .conn()
            .execute(
                "INSERT INTO clips (id, path, file_name, title, size_bytes, file_mtime_ms, created_at_ms, imported_at_ms,
                    duration_ms, width, height, fps_num, fps_den, video_codec, container, audio_tracks, status)
                 VALUES (1, 'a.mp4', 'a', 'a', 1, 0, 2500, 0, 1000, 1920, 1080, 60, 1, 'h264', 'mp4', 1, 'ok')",
                [],
            )
            .unwrap();
        let clip = 1;
        let run = GdRun {
            level: level(7),
            attempt: Some(3),
            start_percent: Some(0),
            end_percent: Some(88),
            practice: false,
            start_pos: false,
            result: Some("died".into()),
            new_best: false,
            noclip: false,
            by_hand: false,
        };
        library.set_gd_run(clip, &run, 2000).unwrap();
        library.read_gd_plays(&path).unwrap();
        let plays = library.gd_level_plays(7, &[]).unwrap();
        assert!(plays.best.is_empty() && plays.new_bests.is_empty());
        // Without the clip it is still a run.
        library.delete(clip).unwrap();
        assert_eq!(library.gd_level_plays(7, &[]).unwrap().best[0].to, 88);
    }

    #[test]
    fn a_capture_mid_run_leaves_the_rest_of_it_and_a_noclip_mark_stays() {
        let (library, path) = library("mid", &line(1000, 7, 0, 98, ""));
        library
            .conn()
            .execute(
                "INSERT INTO clips (id, path, file_name, title, size_bytes, file_mtime_ms, created_at_ms, imported_at_ms,
                    duration_ms, width, height, fps_num, fps_den, video_codec, container, audio_tracks, status)
                 VALUES (1, 'a.mp4', 'a', 'a', 1, 0, 2500, 0, 1000, 1920, 1080, 60, 1, 'h264', 'mp4', 1, 'ok')",
                [],
            )
            .unwrap();
        let run = GdRun {
            level: level(7),
            attempt: Some(3),
            start_percent: Some(0),
            end_percent: Some(40),
            practice: false,
            start_pos: false,
            result: Some("in_progress".into()),
            new_best: false,
            noclip: false,
            by_hand: false,
        };
        library.set_gd_run(1, &run, 2000).unwrap();
        library.set_gd_play(1, 1000).unwrap();
        library.read_gd_plays(&path).unwrap();
        assert_eq!(library.gd_level_plays(7, &[]).unwrap().best[0].to, 98);
        library.set_gd_noclip(&[1], true).unwrap();
        library.delete(1).unwrap();
        assert_eq!(library.gd_level_plays(7, &[]).unwrap(), GdPlays::default());
    }

    #[test]
    fn tiny_runs_are_left_out_of_the_lists() {
        let log = line(1000, 7, 0, 8, "") + &line(3000, 7, 50, 53, r#","start_pos":true"#) + &line(5000, 7, 60, 68, r#","start_pos":true"#);
        let (library, path) = library("tiny", &log);
        library.read_gd_plays(&path).unwrap();
        library.set_gd_progress(&level(7), 8, None).unwrap();
        let plays = library.gd_level_plays(7, &[]).unwrap();
        assert!(plays.new_bests.is_empty(), "8% is no new best to name");
        let ends: Vec<_> = plays.best.iter().map(|p| (p.from, p.to, p.progress)).collect();
        assert_eq!(ends, [(0, 8, false), (60, 68, false)]);
    }

    #[test]
    fn practice_never_raises_the_best_or_beats_a_level() {
        let win = line(1000, 7, 0, 100, r#","practice":true"#).replace("died", "completed");
        let (library, path) = library("practice", &win);
        library.set_gd_progress(&level(7), 20, None).unwrap();
        library.read_gd_plays(&path).unwrap();
        let unbeaten = || {
            let levels = library.gd_overview().unwrap().levels;
            assert_eq!((levels[0].best_percent, levels[0].beaten_date.clone(), levels[0].completions), (Some(20), None, 0));
        };
        unbeaten();
        // It is listed as a start position run.
        let plays = library.gd_level_plays(7, &[]).unwrap();
        assert!(plays.best[0].start_pos && plays.new_bests.is_empty());

        // The same with a clip of it.
        library
            .conn()
            .execute(
                "INSERT INTO clips (id, path, file_name, title, size_bytes, file_mtime_ms, created_at_ms, imported_at_ms,
                    duration_ms, width, height, fps_num, fps_den, video_codec, container, audio_tracks, status)
                 VALUES (1, 'a.mp4', 'a', 'a', 1, 0, 2500, 0, 1000, 1920, 1080, 60, 1, 'h264', 'mp4', 1, 'ok')",
                [],
            )
            .unwrap();
        let run = GdRun {
            level: level(7),
            attempt: Some(3),
            start_percent: Some(0),
            end_percent: Some(100),
            practice: true,
            start_pos: false,
            result: Some("completed".into()),
            new_best: false,
            noclip: false,
            by_hand: false,
        };
        library.set_gd_run(1, &run, 2000).unwrap();
        unbeaten();
        assert_eq!(library.get(1).unwrap().unwrap().tags, ["Start position"]);
    }

    #[test]
    fn runs_from_0_raise_the_best_without_a_clip() {
        let (library, path) = library("best", &(line(1000, 7, 0, 60, "") + &line(2000, 8, 0, 100, "")));
        library.set_gd_progress(&level(7), 20, None).unwrap();
        library.set_gd_progress(&level(8), 20, None).unwrap();
        library.read_gd_plays(&path).unwrap();
        let levels = library.gd_overview().unwrap().levels;
        let find = |id| levels.iter().find(|l| l.level.level_id == id).unwrap();
        assert_eq!((find(7).best_percent, find(7).working), (Some(60), true));
        assert_eq!(find(8).best_percent, Some(100));
        assert!(find(8).beaten_date.is_some());
    }

    #[test]
    fn a_linked_copys_runs_count_for_its_level_but_never_from_0() {
        let (library, path) = library("copy", &line(1000, 9, 0, 100, ""));
        library.set_gd_progress(&level(7), 20, None).unwrap();
        library.read_gd_plays(&path).unwrap();
        let save = [SaveLevel { id: 9, name: "L copy".into(), original: 7, attempts: 1, ..SaveLevel::default() }];
        let plays = library.gd_level_plays(7, &save).unwrap();
        assert!(plays.best[0].start_pos && plays.new_bests.is_empty());
        assert_eq!(library.gd_overview().unwrap().levels[0].best_percent, Some(20));
    }
}
