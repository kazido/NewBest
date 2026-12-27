//! What the front page's cards show of the past: when each level was played,
//! and when its best from 0 went up. Read only.

use std::collections::{BTreeMap, HashMap};

use serde::Serialize;

use crate::gd_plays::PLATFORMER;
use crate::gd_stats::SaveLevel;
use crate::gd_tiny::Pace;
use crate::library::Library;
use crate::Result;

const HOUR_MS: i64 = 60 * 60 * 1000;

/// A level played within one hour. The page makes days of these in local time.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdMark {
    pub at_ms: i64,
    /// The listed level it counts for, if it is listed.
    pub level_id: Option<i64>,
    /// Empty when only the playtime is known.
    pub name: String,
    /// Runs the mod logged; 0 where only a clip or an imported record says so.
    pub attempts: i64,
}

/// A best from 0 that beat the one before it, far enough in to be worth naming.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdRise {
    pub level_id: i64,
    pub at_ms: i64,
    pub percent: i64,
    /// False for the game's own best from before the runs were recorded, whose
    /// time is only just before the first of them.
    pub dated: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GdHistory {
    pub marks: Vec<GdMark>,
    /// By level, then in time.
    pub rises: Vec<GdRise>,
}

impl Library {
    pub fn gd_history(&self, save: &[SaveLevel]) -> Result<GdHistory> {
        let (owners, names) = self.gd_owners(save)?;
        let conn = self.conn();
        // One mark per hour and level.
        let mut marks: BTreeMap<(i64, Option<i64>, String), GdMark> = BTreeMap::new();
        let mut mark = |at_ms: i64, level_id: Option<i64>, name: &str, attempts: i64| {
            let name = level_id.and_then(|id| names.get(&id)).map_or(name, String::as_str);
            let key = (at_ms / HOUR_MS, level_id, if level_id.is_some() { String::new() } else { name.to_lowercase() });
            let found = marks.entry(key).or_insert_with(|| GdMark { at_ms, level_id, name: name.to_string(), attempts: 0 });
            found.attempts += attempts;
        };
        let owner = |source_id: i64, name: &str| {
            let local = if source_id > 0 { String::new() } else { name.to_lowercase() };
            owners.get(&(source_id, local)).copied()
        };
        // Level to (time, percent, dated) of each run from 0 that counts.
        let mut runs: HashMap<i64, Vec<(i64, i64, bool)>> = HashMap::new();

        let mut paces: HashMap<i64, Pace> = HashMap::new();

        let mut stmt = conn.prepare(&format!(
            "SELECT start_ms, source_id, name, end_percent, best_before, NOT kept,
                    start_percent = 0 AND start_pos = 0 AND practice = 0 AND noclip IS 0
                        AND length != {PLATFORMER} AND end_percent > 0,
                    end_percent - start_percent, end_ms - start_ms, length
             FROM gd_plays ORDER BY start_ms"
        ))?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let (at, source_id, name): (i64, i64, String) = (r.get(0)?, r.get(1)?, r.get(2)?);
            let level = owner(source_id, &name);
            if r.get(5)? {
                mark(at, level.map(|o| o.0), &name, 1);
            }
            if let Some((level_id, _)) = level {
                paces.entry(level_id).or_default().add(r.get(7)?, r.get(8)?, r.get(9)?);
            }
            if let Some((level_id, false)) = level {
                if r.get(6)? {
                    let runs = runs.entry(level_id).or_default();
                    // The game's own best says where the climb stood before the log.
                    if let (true, Some(before @ 1..)) = (runs.is_empty(), r.get::<_, Option<i64>>(4)?) {
                        runs.push((at - 1, before, false));
                    }
                    runs.push((at, r.get(3)?, true));
                }
            }
        }

        let mut stmt = conn.prepare("SELECT at_ms FROM gd_played")?;
        for at in stmt.query_map([], |r| r.get(0))? {
            mark(at?, None, "", 0);
        }

        // An imported record only dates a day when it spans less than one.
        let mut stmt = conn.prepare(
            "SELECT from_ms, source_id, name FROM gd_tracker_deaths
             WHERE from_ms IS NOT NULL AND to_ms - from_ms < ?1",
        )?;
        let mut rows = stmt.query([24 * HOUR_MS])?;
        while let Some(r) = rows.next()? {
            let name: String = r.get(2)?;
            mark(r.get(0)?, owner(r.get(1)?, &name).map(|o| o.0), &name, 0);
        }

        let mut stmt = conn.prepare(
            "SELECT c.created_at_ms, r.level_id, r.end_percent,
                    r.practice = 0 AND r.start_pos = 0 AND r.noclip = 0 AND COALESCE(r.start_percent, 0) = 0
             FROM gd_runs r JOIN clips c ON c.id = r.clip_id",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let (at, level_id): (i64, i64) = (r.get(0)?, r.get(1)?);
            mark(at, Some(level_id), "", 0);
            if let (true, Some(percent)) = (r.get(3)?, r.get::<_, Option<i64>>(2)?) {
                runs.entry(level_id).or_default().push((at, percent, true));
            }
        }

        let mut rises = Vec::new();
        let mut levels: Vec<_> = runs.into_iter().collect();
        levels.sort_by_key(|l| l.0);
        for (level_id, mut runs) in levels {
            runs.sort_unstable();
            let mut best = 0;
            let level = paces.remove(&level_id).unwrap_or_default().length();
            for (at_ms, percent, dated) in runs {
                if percent > best {
                    best = percent;
                    if level.is_best(percent) {
                        rises.push(GdRise { level_id, at_ms, percent, dated });
                    }
                }
            }
        }
        Ok(GdHistory { marks: marks.into_values().collect(), rises })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::GdLevel;

    #[test]
    fn marks_and_rises() {
        let dir = std::env::temp_dir().join(format!("newbest-history-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let run = |at: i64, to: i64, extra: &str| {
            format!(
                r#"{{"type":"attempt","level_id":7,"level_name":"L7","start_ms":{at},"end_ms":{},"start_percent":0,"end_percent":{to},"result":"died","noclip":false{extra}}}"#,
                at + 500
            ) + "\n"
        };
        let log = run(1000, 30, r#","best_before":40"#) + &run(2000, 55, "") + &run(3000, 50, "") + &run(4000, 90, r#","practice":true"#);
        let path = dir.join("log.jsonl");
        std::fs::write(&path, log).unwrap();
        let library = Library::open(&dir.join("db.sqlite"), &dir.join("thumbs")).unwrap();
        library.set_gd_progress(&GdLevel { level_id: 7, name: "Seven".into(), ..GdLevel::default() }, 10, None).unwrap();
        library.read_gd_plays(&path).unwrap();

        let history = library.gd_history(&[]).unwrap();
        assert_eq!(history.rises.iter().map(|r| r.percent).collect::<Vec<_>>(), [40, 55]);
        assert_eq!(history.rises.iter().map(|r| r.dated).collect::<Vec<_>>(), [false, true]);
        assert_eq!(history.marks, [GdMark { at_ms: 1000, level_id: Some(7), name: "Seven".into(), attempts: 4 }]);
    }
}
