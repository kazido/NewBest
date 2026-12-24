//! Where a level is died on: deaths from 0 at each percent, and the runs from
//! 0 that got to the end, so how often a part is passed can be told.
//!
//! Two records say this. The runs the mod logs are dated; the game's save only
//! counts, from further back, and is written when the game closes. They
//! overlap, so they are never added up: all time is the save's count and the
//! runs logged after it was written, or the logged runs alone if that is more.

use std::time::SystemTime;

use rusqlite::params;
use serde::Serialize;

use crate::gd_plays::PLATFORMER;
use crate::gd_stats::SaveLevel;
use crate::library::Library;
use crate::Result;

/// How far back "recent" goes.
const RECENT_MS: i64 = 7 * 24 * 60 * 60 * 1000;

/// Deaths at each percent, 0 to 99.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdDeaths {
    pub all: Vec<i64>,
    /// Only the dated deaths of the last week.
    pub week: Vec<i64>,
    /// Runs from 0 that completed the level.
    pub cleared: i64,
    pub cleared_week: i64,
    /// Deaths that weren't from 0 of the level, at the percent they happened:
    /// start positions, and every run on a copy.
    pub other: Vec<i64>,
    pub other_week: Vec<i64>,
}

/// Where completions are counted, after the percents.
const CLEARED: usize = 100;

fn time_ms(time: SystemTime) -> i64 {
    time.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

impl Library {
    /// The level's deaths, from 0 and otherwise. Practice and noclip runs count
    /// as neither. `saved_at` is when the save was written.
    pub fn gd_level_deaths(
        &self,
        level_id: i64,
        save: &[SaveLevel],
        saved_at: Option<SystemTime>,
        now: SystemTime,
    ) -> Result<GdDeaths> {
        let saved_at = saved_at.map_or(i64::MIN, time_ms);
        let week_from = time_ms(now) - RECENT_MS;
        let (mut all, mut week) = (vec![0; CLEARED + 1], vec![0; CLEARED + 1]);
        let (mut other, mut other_week) = (vec![0; CLEARED], vec![0; CLEARED]);
        let sources = self.gd_sources(&[level_id], save)?;
        let conn = self.conn();
        for source in sources.iter().flat_map(|(_, s)| s) {
            // An online level can sit in several of the save's lists, which
            // repeat it; local levels sharing a name really are several.
            let mut counted = [0i64; CLEARED + 1];
            let own = save.iter().filter(|l| l.id == source.id && (l.id > 0 || l.name.to_lowercase() == source.name));
            for &(percent, count) in own.flat_map(|l| &l.deaths) {
                if let Some(at) = counted.get_mut(percent as usize) {
                    *at = if source.id > 0 { (*at).max(count) } else { *at + count };
                }
            }

            // What was played from its own 0, then what started further in.
            let mut stmt = conn.prepare(&format!(
                "SELECT IIF(result = 'completed', {CLEARED}, end_percent) AS at, start_pos = 0 AND start_percent = 0,
                        COUNT(*), SUM(end_ms > ?3), SUM(end_ms > ?4)
                 FROM gd_plays
                 WHERE source_id = ?1 AND (?1 > 0 OR name = ?2) AND practice = 0
                   AND noclip IS 0 AND length != {PLATFORMER}
                   AND (result = 'completed' OR (result = 'died' AND end_percent BETWEEN 0 AND 99))
                 GROUP BY 1, 2"
            ))?;
            let mut logged = [(0i64, 0i64, 0i64); CLEARED + 1];
            let mut further = [(0i64, 0i64); CLEARED + 1];
            let rows = stmt.query_map(params![source.id, source.name, saved_at, week_from], |r| {
                Ok((r.get::<_, usize>(0)?, r.get::<_, bool>(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })?;
            for row in rows {
                let (at, from_zero, total, unsaved, recent) = row?;
                if from_zero {
                    logged[at] = (total, unsaved, recent);
                } else {
                    further[at] = (total, recent);
                }
            }
            for (at, (total, unsaved, recent)) in logged.into_iter().enumerate() {
                let zero = total.max(counted[at] + unsaved);
                // A copy's 0 is not the level's, and finishing one is not either.
                if !source.copy {
                    all[at] += zero;
                    week[at] += recent;
                } else if at < CLEARED {
                    other[at] += zero;
                    other_week[at] += recent;
                }
                if at < CLEARED {
                    other[at] += further[at].0;
                    other_week[at] += further[at].1;
                }
            }
        }
        let (cleared, cleared_week) = (all[CLEARED], week[CLEARED]);
        all.truncate(CLEARED);
        week.truncate(CLEARED);
        Ok(GdDeaths { all, week, cleared, cleared_week, other, other_week })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::GdLevel;
    use std::time::Duration;

    #[test]
    fn the_save_and_the_log_are_not_added_up() {
        let dir = std::env::temp_dir().join(format!("clipdeck-deaths-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let line = |start_ms: i64, to: i64, extra: &str| {
            format!(
                r#"{{"type":"attempt","level_id":7,"level_name":"L","start_ms":{start_ms},"end_ms":{start_ms},"end_percent":{to},"result":"died","noclip":false{extra}}}"#
            ) + "\n"
        };
        let day = 24 * 60 * 60 * 1000;
        let now = 30 * day;
        let log = [
            line(day, 10, ""),                          // old, in the save
            line(now - 3 * day, 10, ""),                // this week, in the save
            line(now - day, 10, ""),                    // since the save
            line(now - day + 1, 40, ""),                // since the save, unknown to it
            line(now - day + 2, 50, r#","practice":true"#),
            line(now - day + 3, 60, r#","start_percent":30,"start_pos":true"#),
            line(now - day + 4, 100, "").replace("died", "completed"),
        ]
        .concat();
        std::fs::write(dir.join("log.jsonl"), log).unwrap();
        let library = Library::open(&dir.join("db.sqlite"), &dir.join("thumbs")).unwrap();
        library.set_gd_progress(&GdLevel { level_id: 7, name: "L".into(), ..GdLevel::default() }, 10, None).unwrap();
        library.read_gd_plays(&dir.join("log.jsonl")).unwrap();

        let entry = SaveLevel { id: 7, deaths: vec![(10, 5), (90, 1), (100, 1)], ..SaveLevel::default() };
        let copy = SaveLevel { id: 9, name: "L copy".into(), original: 7, deaths: vec![(20, 8)], ..SaveLevel::default() };
        let save = [entry.clone(), entry, copy];
        let at = |ms: i64| SystemTime::UNIX_EPOCH + Duration::from_millis(ms as u64);
        let deaths = library.gd_level_deaths(7, &save, Some(at(now - 2 * day)), at(now)).unwrap();

        assert_eq!((deaths.all[10], deaths.week[10]), (6, 2));
        assert_eq!((deaths.all[40], deaths.all[90], deaths.all[20]), (1, 1, 0));
        assert_eq!(deaths.all.iter().sum::<i64>(), 8);
        // The start position run, and the linked copy's counted deaths.
        assert_eq!((deaths.other[60], deaths.other[20], deaths.other.iter().sum::<i64>()), (1, 8, 9));
        assert_eq!((deaths.cleared, deaths.cleared_week), (2, 1));
        // Without a save the log stands alone.
        assert_eq!(library.gd_level_deaths(7, &[], None, at(now)).unwrap().all[10], 3);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
