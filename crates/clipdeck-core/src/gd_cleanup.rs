//! A run stays when its clip goes.
//!
//! A clip's run is known from the clip itself. Before a clip is deleted, cleaned
//! up or found missing from disk, it is made sure to be among the recorded runs
//! (`gd_plays`), marked `had_clip` so bests, history and bars still have it. One
//! the mod never logged is added marked `kept`: it is no new information about
//! deaths, sessions or time played, which skip it.
//!
//! A deleted clip's run is also set aside (`gd_gone`), so that restoring its
//! file from the Recycle Bin links them again.

use rusqlite::{params, Connection, OptionalExtension, Transaction};

use crate::auto_tags::dated_sql;
use crate::library::Library;
use crate::Result;

/// A clip's run as the clip shows it, and the level it was played on.
struct Shown {
    level_id: i64,
    source_id: i64,
    name: String,
    creator: String,
    length: i64,
    play_ms: Option<i64>,
    start: Option<i64>,
    end: Option<i64>,
    /// How far the clip itself was captured, before any correction.
    clip_end: Option<i64>,
    start_pos: bool,
    practice: bool,
    noclip: bool,
    result: Option<String>,
    by_hand: bool,
    best_before: Option<i64>,
    at_ms: i64,
    duration_ms: i64,
    dated: bool,
}

/// What `gd_runs` says about a clip, apart from which clip.
const RUN_COLUMNS: &str = "level_id, attempt, start_percent, end_percent, practice, start_pos, result, new_best,
    noclip, hand_start, hand_end, local_copy, hand_practice, best_before, play_ms";

impl Library {
    /// Forget a clip, keeping its run in the level's history. The file itself
    /// is not touched.
    pub fn delete(&self, clip_id: i64) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        keep_run_of(&tx, clip_id)?;
        tx.execute(
            &format!(
                "INSERT OR REPLACE INTO gd_gone (path, size_bytes, file_mtime_ms, {RUN_COLUMNS})
                 SELECT c.path, c.size_bytes, c.file_mtime_ms, {RUN_COLUMNS}
                 FROM gd_runs JOIN clips c ON c.id = gd_runs.clip_id WHERE c.id = ?1"
            ),
            [clip_id],
        )?;
        tx.execute("DELETE FROM clips WHERE id = ?1", [clip_id])?;
        tx.commit()?;
        Ok(())
    }
}

/// Give a file that is back the run its clip had when it was deleted.
pub(crate) fn link_restored(conn: &Connection, clip_id: i64) -> Result<()> {
    let same = "FROM gd_gone g JOIN clips c ON c.path = g.path AND c.size_bytes = g.size_bytes
        AND c.file_mtime_ms = g.file_mtime_ms WHERE c.id = ?1";
    let linked = conn.execute(
        &format!(
            "INSERT OR IGNORE INTO gd_runs (clip_id, {RUN_COLUMNS})
             SELECT c.id, {RUN_COLUMNS} {same} AND level_id IN (SELECT level_id FROM gd_levels)"
        ),
        [clip_id],
    )?;
    if linked > 0 {
        conn.execute(&format!("DELETE FROM gd_gone WHERE path IN (SELECT g.path {same})"), [clip_id])?;
    }
    Ok(())
}

/// A missing clip is back and tells its run itself again, so the row added for
/// it goes: it would stay behind if the clip were then corrected or moved.
/// Call while the clip still says it is missing.
pub(crate) fn clip_returned(conn: &Connection, clip_id: i64) -> Result<()> {
    let its_run = "SELECT r.play_ms FROM gd_runs r JOIN clips c ON c.id = r.clip_id
        WHERE c.id = ?1 AND c.status = 'missing'";
    let dropped = conn.execute(&format!("DELETE FROM gd_plays WHERE kept AND start_ms IN ({its_run})"), [clip_id])?;
    if dropped > 0 {
        conn.execute("UPDATE gd_runs SET play_ms = NULL WHERE clip_id = ?1", [clip_id])?;
    }
    Ok(())
}

/// Make sure a clip's run is recorded without the clip. The level stays listed.
pub(crate) fn keep_run_of(tx: &Transaction, clip_id: i64) -> Result<()> {
    // A clip of a linked copy was played on the copy.
    let shown = tx
        .query_row(
            concat!(
            "SELECT r.level_id, max(s.level_id, 0), s.level_name, s.creator, s.level_length, g.play_ms,
                    r.start_percent, r.end_percent, r.start_pos, r.practice, r.noclip, r.result, r.by_hand,
                    g.best_before, c.created_at_ms, c.duration_ms, g.end_percent, ",
            dated_sql!(),
            "
             FROM gd_shown r JOIN gd_runs g USING (clip_id) JOIN clips c ON c.id = r.clip_id
             LEFT JOIN gd_moved m ON m.clip_id = r.clip_id
             JOIN gd_levels s ON s.level_id = COALESCE((SELECT level_id FROM gd_levels WHERE level_id = m.source_id), r.level_id)
             WHERE r.clip_id = ?1"
            ),
            [clip_id],
            |r| {
                Ok(Shown {
                    level_id: r.get(0)?,
                    source_id: r.get(1)?,
                    name: r.get(2)?,
                    creator: r.get(3)?,
                    length: r.get(4)?,
                    play_ms: r.get(5)?,
                    start: r.get(6)?,
                    end: r.get(7)?,
                    start_pos: r.get(8)?,
                    practice: r.get(9)?,
                    noclip: r.get(10)?,
                    result: r.get(11)?,
                    by_hand: r.get(12)?,
                    best_before: r.get(13)?,
                    at_ms: r.get(14)?,
                    duration_ms: r.get(15)?,
                    clip_end: r.get(16)?,
                    dated: r.get(17)?,
                })
            },
        )
        .optional()?;
    let Some(run) = shown else { return Ok(()) };
    if let Some(start_ms) = keep_run(tx, &run)? {
        tx.execute("UPDATE gd_levels SET cleaned = 1 WHERE level_id = ?1", [run.level_id])?;
        // So a clip that comes back is known as this run, not a second one.
        tx.execute("UPDATE gd_runs SET play_ms = ?2 WHERE clip_id = ?1", params![clip_id, start_ms])?;
    }
    Ok(())
}

/// The start of the recorded run that now tells the clip's, if it has one to tell.
fn keep_run(tx: &Transaction, run: &Shown) -> Result<Option<i64>> {
    let Some(end) = (if run.result.as_deref() == Some("completed") { Some(100) } else { run.end }) else { return Ok(None) };
    // With no known start the stretch is left empty, so it is never counted.
    let start = run.start.unwrap_or(if run.start_pos { end } else { 0 });
    let result = if end == 100 { "completed" } else { run.result.as_deref().unwrap_or("") };
    // The mod's own line for it, if it is one this level's page reads.
    let logged: Option<(i64, i64)> = tx
        .query_row(
            "SELECT p.rowid, p.start_ms FROM gd_plays p WHERE p.start_ms = ?1
               AND ((p.source_id = ?2 AND (?2 > 0 OR p.name = ?3))
                 OR EXISTS (SELECT 1 FROM gd_aliases a WHERE a.source_id = p.source_id
                              AND (p.source_id > 0 OR a.name = p.name) AND a.target_id = ?4))",
            params![run.play_ms, run.source_id, run.name, run.level_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    if let Some((row, start_ms)) = logged {
        // What was corrected on the clip goes on the run, which now tells it.
        tx.execute(
            "UPDATE gd_plays SET had_clip = 1, noclip = max(COALESCE(noclip, 0), ?2) WHERE rowid = ?1",
            params![row, run.noclip],
        )?;
        // Not where the run went on after the clip was saved: it keeps its own.
        if run.by_hand {
            tx.execute(
                "UPDATE gd_plays SET start_percent = ?2, end_percent = ?3, start_pos = ?4, result = ?5
                 WHERE rowid = ?1 AND end_percent <= ?6",
                params![row, start, end, run.start_pos, result, run.clip_end.unwrap_or(100)],
            )?;
        }
        return Ok(Some(start_ms));
    }
    let mut start_ms = run.at_ms - run.duration_ms.max(0);
    // Two clips of one moment each keep their own run.
    while tx.execute(
        "INSERT OR IGNORE INTO gd_plays (start_ms, end_ms, source_id, name, creator, length, start_percent,
            end_percent, practice, start_pos, noclip, result, best_before, kept, had_clip, undated)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 1, 1, ?14)",
        params![
            start_ms, run.at_ms, run.source_id, run.name, run.creator, run.length, start, end,
            run.practice, run.start_pos, run.noclip, result, run.best_before, !run.dated
        ],
    )? == 0
    {
        start_ms -= 1;
    }
    Ok(Some(start_ms))
}

#[cfg(test)]
mod tests {
    use crate::library::{ClipStatus, GdLevel, GdRun, Library};

    fn library(name: &str) -> (Library, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("clipdeck-cleanup-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let library = Library::open(&dir.join("db.sqlite"), &dir.join("thumbs")).unwrap();
        (library, dir)
    }

    fn clip(library: &Library, n: i64, end: i64) -> i64 {
        let id = {
            let conn = library.conn();
            conn.execute(
                "INSERT INTO clips (path, file_name, title, size_bytes, file_mtime_ms, created_at_ms, imported_at_ms,
                    duration_ms, width, height, fps_num, fps_den, video_codec, container, audio_tracks, status)
                 VALUES (?1, 'a.mp4', 'a', 1, ?2, ?2, ?2, 1000, 1920, 1080, 60, 1, 'h264', 'mp4', 1, 'ok')",
                rusqlite::params![format!("C:\\clips\\{n}.mp4"), n * 100_000],
            )
            .unwrap();
            conn.last_insert_rowid()
        };
        let run = GdRun {
            level: GdLevel { level_id: 7, name: "L".into(), ..GdLevel::default() },
            attempt: None,
            start_percent: Some(0),
            end_percent: Some(end),
            practice: false,
            start_pos: false,
            result: Some(if end == 100 { "completed" } else { "died" }.into()),
            new_best: false,
            noclip: false,
            by_hand: false,
        };
        library.set_gd_run(id, &run, n * 100_000).unwrap();
        id
    }

    #[test]
    fn cleaned_runs_stay_in_the_history_once() {
        let (library, dir) = library("history");
        let log = dir.join("log.jsonl");
        std::fs::write(
            &log,
            concat!(
                r#"{"type":"attempt","level_id":7,"level_name":"L","start_ms":1000,"end_ms":2000,"start_percent":0,"end_percent":40,"result":"died","noclip":false}"#,
                "\n"
            ),
        )
        .unwrap();
        library.read_gd_plays(&log).unwrap();
        // One clip of the logged run, one the mod never saw, and the win.
        let logged = clip(&library, 1, 40);
        library.set_gd_play(logged, 1000).unwrap();
        let unlogged = clip(&library, 2, 60);
        clip(&library, 3, 100);
        library.delete(logged).unwrap();
        library.delete(unlogged).unwrap();
        assert!(library.get(logged).unwrap().is_none());
        let plays = library.gd_level_plays(7, &[]).unwrap();
        assert_eq!(plays.new_bests.iter().map(|p| p.to).collect::<Vec<_>>(), [40, 60]);
        let conn = library.conn();
        let count = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        assert_eq!(count("SELECT count(*) FROM gd_plays"), 2);
        assert_eq!(count("SELECT count(*) FROM gd_plays WHERE kept = 1"), 1);
    }

    #[test]
    fn a_correction_never_shortens_a_run_that_went_on() {
        let (library, dir) = library("went-on");
        let log = dir.join("log.jsonl");
        std::fs::write(
            &log,
            concat!(
                r#"{"type":"attempt","level_id":7,"level_name":"L","start_ms":1000,"end_ms":2000,"start_percent":0,"end_percent":98,"result":"died","noclip":false}"#,
                "\n"
            ),
        )
        .unwrap();
        library.read_gd_plays(&log).unwrap();
        let early = clip(&library, 1, 40);
        library.set_gd_play(early, 1000).unwrap();
        library.set_gd_percent(early, Some((0, 42))).unwrap();
        library.delete(early).unwrap();
        assert_eq!(library.gd_level_plays(7, &[]).unwrap().best[0].to, 98);
    }

    #[test]
    fn a_level_with_every_clip_cleaned_stays_listed() {
        let (library, _) = library("listed");
        let only = clip(&library, 1, 80);
        library.delete(only).unwrap();
        let overview = library.gd_overview().unwrap();
        assert_eq!(overview.levels.len(), 1);
        assert_eq!(overview.levels[0].best_percent, Some(80));
    }

    const ATTEMPT: &str = r#"{"type":"attempt","level_id":7,"level_name":"L","start_ms":1000,"end_ms":2000,"start_percent":0,"end_percent":35,"result":"died","noclip":false,"best_before":92}"#;

    fn bests(library: &Library) -> Vec<i64> {
        library.gd_level_plays(7, &[]).unwrap().new_bests.iter().map(|p| p.to).collect()
    }

    #[test]
    fn a_deleted_clips_run_keeps_its_place_below_the_games_best() {
        let (library, dir) = library("deleted");
        let log = dir.join("log.jsonl");
        std::fs::write(&log, format!("{ATTEMPT}\n")).unwrap();
        library.read_gd_plays(&log).unwrap();
        // Without a clip it is under the game's best, so it is no new best.
        assert_eq!(bests(&library), [0i64; 0]);
        let id = clip(&library, 1, 35);
        library.set_gd_play(id, 1000).unwrap();
        library.delete(id).unwrap();
        assert_eq!(bests(&library), [35]);
        assert_eq!(library.gd_overview_clips().unwrap().levels.len(), 1);
    }

    #[test]
    fn a_run_captured_before_its_clip_was_deleted_is_found_in_the_log() {
        let (library, dir) = library("captured");
        let log = dir.join("log.jsonl");
        // From a mod too old to say whether it was noclip.
        let old = ATTEMPT.replace(r#","noclip":false"#, "");
        let capture = old.replace(r#""type":"attempt""#, r#""type":"capture","captured_ms":2500,"attempt":1,"new_best":false"#);
        std::fs::write(&log, format!("{old}\n{capture}\n")).unwrap();
        library.read_gd_plays(&log).unwrap();
        library.conn().execute("INSERT INTO gd_levels (level_id, level_name, creator, stars, level_length, last_played_ms) VALUES (7, 'L', '', 0, 0, 1)", []).unwrap();
        assert_eq!(bests(&library), [35]);
    }

    #[test]
    fn a_missing_or_restored_clip_is_the_same_run() {
        let (library, _dir) = library("restored");
        let id = clip(&library, 1, 40);
        library.set_gd_percent(id, Some((0, 55))).unwrap();
        library.set_status(id, ClipStatus::Missing).unwrap();
        library.set_status(id, ClipStatus::Missing).unwrap();
        assert_eq!(bests(&library), [55]);
        super::clip_returned(&library.conn(), id).unwrap();
        library.set_status(id, ClipStatus::Ready).unwrap();
        assert_eq!(library.conn().query_row("SELECT count(*) FROM gd_plays", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
        let count = |sql: &str| library.conn().query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
        // Deleted, then the same file back from the Recycle Bin.
        library.delete(id).unwrap();
        let back = {
            let conn = library.conn();
            conn.execute(
                "INSERT INTO clips (path, file_name, title, size_bytes, file_mtime_ms, created_at_ms, imported_at_ms,
                    duration_ms, width, height, fps_num, fps_den, video_codec, container, audio_tracks, status)
                 VALUES ('C:\\clips\\1.mp4', 'a.mp4', 'a', 1, 100000, 100000, 1, 1000, 1920, 1080, 60, 1, 'h264', 'mp4', 1, 'ok')",
                [],
            )
            .unwrap();
            conn.last_insert_rowid()
        };
        super::link_restored(&library.conn(), back).unwrap();
        let run = library.get(back).unwrap().unwrap().run.unwrap();
        assert_eq!((run.end_percent, run.by_hand), (Some(55), true));
        // The restored clip tells the run, so the row kept for it adds nothing.
        assert_eq!(bests(&library), [0i64; 0]);
        assert_eq!(count("SELECT count(*) FROM gd_gone"), 0);
        assert_eq!(count("SELECT count(*) FROM gd_plays"), 1);
    }
}
