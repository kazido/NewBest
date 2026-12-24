//! Levels played with the mod that aren't in the list, offered to be added once
//! they have been worked on enough. A level turned down is not offered again,
//! and RobTop's own levels are never offered.

use std::collections::HashSet;

use rusqlite::params;
use serde::Serialize;

use crate::gd_import::is_robtop_level;
use crate::gd_plays::PLATFORMER;
use crate::gd_stats::{looks_like_copy, SaveLevel};
use crate::library::{absorb_name_only, set_removed, upsert_gd_level, GdLevel, Library};
use crate::Result;

/// A run from 0 past this is worth asking about.
const PASSED: i64 = 30;
/// As are more attempts than this.
const ATTEMPTS: i64 = 1000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdOffer {
    pub level: GdLevel,
    /// The furthest run from 0, if any.
    pub best: Option<i64>,
    pub attempts: Option<i64>,
}

struct Seen {
    level: GdLevel,
    best: Option<i64>,
    /// Most of its runs began at a start position, which rated levels don't have.
    from_start_positions: bool,
}

impl Library {
    /// The levels to ask about, last played first. `save` is what GD's save holds.
    pub fn gd_offers(&self, save: &[SaveLevel]) -> Result<Vec<GdOffer>> {
        let listed: HashSet<i64> = self.gd_overview()?.levels.iter().map(|l| l.level.level_id).collect();
        let seen = self.seen_unlisted(&listed)?;
        if seen.is_empty() {
            return Ok(Vec::new());
        }
        let ids: Vec<i64> = seen.iter().map(|s| s.level.level_id).collect();
        let attempts = self.gd_attempts_of(&ids, save)?;
        // Every level a copy could be a copy of.
        let names: Vec<(i64, String)> = {
            let conn = self.conn();
            let mut stmt = conn.prepare("SELECT level_id, level_name FROM gd_levels UNION SELECT level_id, level_name FROM gd_seen")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let copy = |s: &Seen| {
            let id = s.level.level_id;
            // A rating is never copied, so a rated level is the real one.
            s.level.stars == 0
                && (s.from_start_positions
                    || save.iter().any(|l| l.id == id && l.original > 0 && l.original != id)
                    || names.iter().any(|(other, name)| *other != id && looks_like_copy(name, id, &s.level.name)))
        };
        Ok(seen
            .into_iter()
            .filter(|s| !is_robtop_level(s.level.level_id, &s.level.creator) && !copy(s))
            .filter_map(|s| {
                let attempts = attempts.get(&s.level.level_id).copied();
                let enough = s.best.is_some_and(|b| b > PASSED) || attempts.is_some_and(|a| a > ATTEMPTS);
                enough.then(|| {
                    let aredl_rank = self.aredl_rank(s.level.level_id);
                    GdOffer { level: GdLevel { aredl_rank, ..s.level }, best: s.best, attempts }
                })
            })
            .collect())
    }

    /// Levels with recorded runs that are not listed, turned down or counted as
    /// another level, last played first.
    fn seen_unlisted(&self, listed: &HashSet<i64>) -> Result<Vec<Seen>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(&format!(
            "SELECT s.level_id, s.level_name, s.creator, s.stars, s.level_length, s.difficulty,
                    MAX(CASE WHEN p.practice = 0 AND p.start_pos = 0 AND p.start_percent = 0 AND p.noclip IS 0
                              AND p.length != {PLATFORMER} AND p.end_percent > 0 THEN p.end_percent END),
                    SUM(p.start_pos) * 2 > COUNT(*)
             FROM gd_seen s JOIN gd_plays p ON p.source_id = s.level_id
             WHERE s.answer IS NULL AND NOT EXISTS (SELECT 1 FROM gd_aliases a WHERE a.source_id = s.level_id)
               AND NOT EXISTS (SELECT 1 FROM gd_levels l WHERE l.removed AND (l.level_id = s.level_id
                   -- or taken off while it was known by name only
                   OR l.level_id < 0 AND l.creator = '' AND l.level_name = s.level_name COLLATE NOCASE))
             GROUP BY s.level_id
             ORDER BY MAX(p.end_ms) DESC"
        ))?;
        let rows = stmt.query_map([], |r| {
            Ok(Seen {
                level: GdLevel {
                    level_id: r.get(0)?,
                    name: r.get(1)?,
                    creator: r.get(2)?,
                    stars: r.get(3)?,
                    length: r.get(4)?,
                    difficulty: r.get(5)?,
                    ..GdLevel::default()
                },
                best: r.get(6)?,
                from_start_positions: r.get(7)?,
            })
        })?;
        let all = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(all.into_iter().filter(|s| !listed.contains(&s.level.level_id)).collect())
    }

    /// Yes adds the level to the list, with every run it has. No is remembered.
    pub fn answer_gd_offer(&self, level: &GdLevel, add: bool) -> Result<()> {
        if level.level_id <= 0 {
            return Ok(());
        }
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        if add {
            let last_ms: i64 = tx.query_row(
                "SELECT COALESCE(MAX(end_ms), 0) FROM gd_plays WHERE source_id = ?1",
                [level.level_id],
                |r| r.get(0),
            )?;
            upsert_gd_level(&tx, level, last_ms)?;
            tx.execute("UPDATE gd_levels SET working = COALESCE(working, 1) WHERE level_id = ?1", [level.level_id])?;
            absorb_name_only(&tx, level)?;
            set_removed(&tx, level.level_id, false)?;
        }
        // An added level stays listed however it is filed afterwards.
        tx.execute("UPDATE gd_seen SET answer = ?2 WHERE level_id = ?1", params![level.level_id, add])?;
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(start_ms: i64, level_id: i64, name: &str, stars: i64, from: i64, to: i64, practice: bool) -> String {
        format!(
            r#"{{"type":"attempt","level_id":{level_id},"level_name":"{name}","stars":{stars},"difficulty":"Easy","start_ms":{start_ms},"end_ms":{},"start_percent":{from},"end_percent":{to},"practice":{practice},"start_pos":{},"result":"died","noclip":false}}"#,
            start_ms + 1000,
            from > 0 && !practice,
        ) + "\n"
    }

    #[test]
    fn offers_levels_passed_30_or_played_a_lot_until_answered() {
        let dir = std::env::temp_dir().join(format!("newbest-offers-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let log = dir.join("log.jsonl");
        let lines = [
            line(1000, 101, "Far", 5, 0, 31, false),
            line(2000, 102, "Near", 5, 0, 30, false),
            line(3000, 103, "Practised", 5, 0, 90, true),
            line(4000, 104, "Grind", 5, 0, 5, false),
            line(5000, 105, "Far copy", 0, 0, 80, false),
            line(6000, 106, "Start Pos", 0, 60, 90, false),
            line(7000, 1, "Stereo Madness", 1, 0, 90, false),
            line(8000, 5001, "The Tower", 4, 0, 90, false),
        ]
        .concat();
        std::fs::write(&log, lines).unwrap();
        let library = Library::open(&dir.join("db.sqlite"), &dir.join("thumbs")).unwrap();
        library.read_gd_plays(&log).unwrap();
        let save = [
            SaveLevel { id: 104, attempts: 1001, ..SaveLevel::default() },
            SaveLevel { id: 106, attempts: 5000, ..SaveLevel::default() },
        ];
        let names = |l: &Library| l.gd_offers(&save).unwrap().into_iter().map(|o| o.level.name).collect::<Vec<_>>();
        assert_eq!(names(&library), ["Grind", "Far"]);

        let offers = library.gd_offers(&save).unwrap();
        library.answer_gd_offer(&offers[0].level, false).unwrap();
        library.answer_gd_offer(&offers[1].level, true).unwrap();
        assert!(names(&library).is_empty());
        let listed = library.gd_overview().unwrap().levels;
        assert_eq!((listed.len(), listed[0].best_percent, listed[0].latest_ms), (1, Some(31), 2000));
        // Filed elsewhere afterwards, it stays in the list.
        library.mark_gd_working(&listed[0].level, false).unwrap();
        assert_eq!(library.gd_overview().unwrap().levels.len(), 1);
        // Reading the log again forgets neither answer.
        library.set_setting("gd_plays_offset", "0").unwrap();
        library.read_gd_plays(&log).unwrap();
        assert!(names(&library).is_empty());
    }

    #[test]
    fn a_level_taken_off_the_list_stays_off_until_added_again() {
        let dir = std::env::temp_dir().join(format!("newbest-removed-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let library = Library::open(&dir.join("t.db"), &dir.join("thumbs")).unwrap();
        let level = GdLevel { level_id: 7, name: "Seven".into(), stars: 5, ..GdLevel::default() };
        library.set_gd_progress(&level, 40, None).unwrap();
        library.set_gd_thoughts(7, "Nice").unwrap();
        library.set_gd_removed(7, true).unwrap();
        // Entered again by the app itself (a completion from the mod's log), it stays off.
        library.set_gd_progress(&level, 100, Some(5)).unwrap();
        let overview = library.gd_overview().unwrap();
        assert!(overview.levels.is_empty());
        assert_eq!(overview.others[0].thoughts, "Nice");
        library.forget_unrated_leftovers().unwrap();
        library.clear_gd_progress(7).unwrap();
        library.mark_gd_working(&level, true).unwrap();
        assert_eq!(library.gd_overview().unwrap().levels[0].thoughts, "Nice");
    }
}
