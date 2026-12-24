//! Where a level is died on: deaths from 0 at each percent.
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
pub struct GdDeaths {
    pub all: Vec<i64>,
    /// Only the dated deaths of the last week.
    pub week: Vec<i64>,
}

fn time_ms(time: SystemTime) -> i64 {
    time.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

impl Library {
    /// The level's own deaths: start positions, practice, noclip and copies of
    /// the level are not from 0. `saved_at` is when the save was written.
    pub fn gd_level_deaths(
        &self,
        level_id: i64,
        save: &[SaveLevel],
        saved_at: Option<SystemTime>,
        now: SystemTime,
    ) -> Result<GdDeaths> {
        let saved_at = saved_at.map_or(i64::MIN, time_ms);
        let week_from = time_ms(now) - RECENT_MS;
        let mut deaths = GdDeaths { all: vec![0; 100], week: vec![0; 100] };
        let sources = self.gd_sources(&[level_id], save)?;
        let conn = self.conn();
        for source in sources.iter().flat_map(|(_, s)| s).filter(|s| !s.copy) {
            // An online level can sit in several of the save's lists, which
            // repeat it; local levels sharing a name really are several.
            let mut counted = [0i64; 100];
            let own = save.iter().filter(|l| l.id == source.id && (l.id > 0 || l.name.to_lowercase() == source.name));
            for &(percent, count) in own.flat_map(|l| &l.deaths) {
                if let Some(at) = counted.get_mut(percent as usize) {
                    *at = if source.id > 0 { (*at).max(count) } else { *at + count };
                }
            }

            let mut stmt = conn.prepare(&format!(
                "SELECT end_percent, COUNT(*), SUM(end_ms > ?3), SUM(end_ms > ?4)
                 FROM gd_plays
                 WHERE source_id = ?1 AND (?1 > 0 OR name = ?2) AND result = 'died' AND practice = 0
                   AND start_pos = 0 AND start_percent = 0 AND noclip IS 0 AND length != {PLATFORMER}
                   AND end_percent BETWEEN 0 AND 99
                 GROUP BY end_percent"
            ))?;
            let mut logged = [(0i64, 0i64, 0i64); 100];
            let rows = stmt.query_map(params![source.id, source.name, saved_at, week_from], |r| {
                Ok((r.get::<_, usize>(0)?, (r.get(1)?, r.get(2)?, r.get(3)?)))
            })?;
            for row in rows {
                let (percent, counts) = row?;
                logged[percent] = counts;
            }
            for (percent, (total, unsaved, week)) in logged.into_iter().enumerate() {
                deaths.all[percent] += total.max(counted[percent] + unsaved);
                deaths.week[percent] += week;
            }
        }
        Ok(deaths)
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
        // Without a save the log stands alone.
        assert_eq!(library.gd_level_deaths(7, &[], None, at(now)).unwrap().all[10], 3);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
