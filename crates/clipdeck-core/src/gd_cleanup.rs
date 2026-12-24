//! Forgetting the clips a level's cleanup removed, without losing their runs.
//!
//! A clip's run is known from the clip itself. Before the clip is forgotten it
//! is made sure to be among the recorded runs (`gd_plays`), so bests, history
//! and bars still have it. One the mod never logged is added marked `kept`: it
//! is no new information about deaths, sessions or time played, which skip it.

use rusqlite::{params, OptionalExtension, Transaction};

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
}

impl Library {
    /// Forget a clip removed by a level's cleanup, keeping its run in the
    /// level's history. The file itself is not touched.
    pub fn forget_cleaned_clip(&self, clip_id: i64) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        // A clip of a linked copy was played on the copy.
        let shown = tx
            .query_row(
                "SELECT r.level_id, max(s.level_id, 0), s.level_name, s.creator, s.level_length, g.play_ms,
                        r.start_percent, r.end_percent, r.start_pos, r.practice, r.noclip, r.result, r.by_hand,
                        g.best_before, c.created_at_ms, c.duration_ms, g.end_percent
                 FROM gd_shown r JOIN gd_runs g USING (clip_id) JOIN clips c ON c.id = r.clip_id
                 LEFT JOIN gd_moved m ON m.clip_id = r.clip_id
                 JOIN gd_levels s ON s.level_id = COALESCE((SELECT level_id FROM gd_levels WHERE level_id = m.source_id), r.level_id)
                 WHERE r.clip_id = ?1",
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
                    })
                },
            )
            .optional()?;
        if let Some(run) = shown {
            tx.execute("UPDATE gd_levels SET cleaned = 1 WHERE level_id = ?1", [run.level_id])?;
            keep_run(&tx, &run)?;
        }
        tx.execute("DELETE FROM clips WHERE id = ?1", [clip_id])?;
        tx.commit()?;
        Ok(())
    }
}

fn keep_run(tx: &Transaction, run: &Shown) -> Result<()> {
    let Some(end) = (if run.result.as_deref() == Some("completed") { Some(100) } else { run.end }) else { return Ok(()) };
    // With no known start the stretch is left empty, so it is never counted.
    let start = run.start.unwrap_or(if run.start_pos { end } else { 0 });
    let result = if end == 100 { "completed" } else { run.result.as_deref().unwrap_or("") };
    // The mod's own line for it, if it is one this level's page reads.
    let logged: Option<i64> = tx
        .query_row(
            "SELECT p.rowid FROM gd_plays p WHERE p.start_ms = ?1
               AND ((p.source_id = ?2 AND (?2 > 0 OR p.name = ?3))
                 OR EXISTS (SELECT 1 FROM gd_aliases a WHERE a.source_id = p.source_id
                              AND (p.source_id > 0 OR a.name = p.name) AND a.target_id = ?4))",
            params![run.play_ms, run.source_id, run.name, run.level_id],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(row) = logged {
        // What was corrected on the clip goes on the run, which now tells it.
        tx.execute("UPDATE gd_plays SET noclip = COALESCE(noclip, ?2) WHERE rowid = ?1", params![row, run.noclip])?;
        // Not where the run went on after the clip was saved: it keeps its own.
        if run.by_hand {
            tx.execute(
                "UPDATE gd_plays SET start_percent = ?2, end_percent = ?3, start_pos = ?4, result = ?5
                 WHERE rowid = ?1 AND end_percent <= ?6",
                params![row, start, end, run.start_pos, result, run.clip_end.unwrap_or(100)],
            )?;
        }
        return Ok(());
    }
    let mut start_ms = run.at_ms - run.duration_ms.max(0);
    // Two clips of one moment each keep their own run.
    while tx.execute(
        "INSERT OR IGNORE INTO gd_plays (start_ms, end_ms, source_id, name, creator, length, start_percent,
            end_percent, practice, start_pos, noclip, result, best_before, kept)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, 1)",
        params![
            start_ms, run.at_ms, run.source_id, run.name, run.creator, run.length, start, end,
            run.practice, run.start_pos, run.noclip, result, run.best_before
        ],
    )? == 0
    {
        start_ms -= 1;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use crate::library::{GdLevel, GdRun, Library};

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
        library.forget_cleaned_clip(logged).unwrap();
        library.forget_cleaned_clip(unlogged).unwrap();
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
        library.forget_cleaned_clip(early).unwrap();
        assert_eq!(library.gd_level_plays(7, &[]).unwrap().best[0].to, 98);
    }

    #[test]
    fn a_level_with_every_clip_cleaned_stays_listed() {
        let (library, _) = library("listed");
        let only = clip(&library, 1, 80);
        library.forget_cleaned_clip(only).unwrap();
        let overview = library.gd_overview().unwrap();
        assert_eq!(overview.levels.len(), 1);
        assert_eq!(overview.levels[0].best_percent, Some(80));
    }
}
