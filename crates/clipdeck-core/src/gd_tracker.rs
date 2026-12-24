//! Importing the history of Death Tracker, another Geode mod.
//!
//! Its files are only read. A level is a folder: `general.dt` holds every death
//! it has ever counted, and `sessions/` says when most of them happened. So the
//! totals come from `general.dt` alone and the sessions only date them, which
//! can't count anything twice. What is imported is kept in one table of its
//! own, so taking it out again touches nothing else.

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::library::Library;
use crate::Result;

/// Before this day the game did not count where you die (update 2.209), so a
/// death dated earlier can't also be in the save's counts.
pub(crate) const SAVE_COUNTS_FROM_MS: i64 = 1_792_022_400_000; // 2026-10-15

/// Death Tracker writes percentages as millionths.
const UNITS: i64 = 1_000_000;

/// Deaths alike in everything: how far, from where and when.
#[derive(Debug, Clone, PartialEq)]
struct Row {
    /// None for a run from 0 in normal mode. Otherwise it began further in, at
    /// a start position or a practice checkpoint (Death Tracker mixes them).
    start: Option<i64>,
    /// 100 is a completion.
    end: i64,
    deaths: i64,
    /// Between which times they happened, if it says.
    when: Option<(i64, i64)>,
}

#[derive(Debug, Clone, PartialEq)]
struct Level {
    /// Death Tracker's folder name, which an import replaces as a whole.
    key: String,
    /// 0 for a level of your own, told apart by `name`.
    id: i64,
    name: String,
    rows: Vec<Row>,
}

/// What Death Tracker has on this PC.
#[derive(Debug, Clone, Default)]
pub struct TrackerData {
    levels: Vec<Level>,
    /// Levels whose files could not be read.
    pub unreadable: usize,
    /// Levels still in Death Tracker 2's format, which it converts when asked.
    pub old_format: usize,
}

/// How much history, found or imported.
#[derive(Debug, Clone, Copy, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdTrackerCount {
    pub levels: i64,
    /// Deaths on runs from 0.
    pub from_zero: i64,
    /// Deaths on runs that began further in.
    pub other: i64,
}

impl TrackerData {
    pub fn count(&self) -> GdTrackerCount {
        let mut count = GdTrackerCount { levels: self.levels.len() as i64, ..Default::default() };
        for row in self.levels.iter().flat_map(|l| &l.rows).filter(|r| r.end < 100) {
            match row.start {
                None => count.from_zero += row.deaths,
                Some(_) => count.other += row.deaths,
            }
        }
        count
    }
}

/// Death Tracker's folder among the mods' saved data.
pub fn mod_dir() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(|d| PathBuf::from(d).join("GeometryDash").join("geode").join("mods").join("elohmrow.death_tracker"))
}

/// Where its levels are: it can be told to keep them somewhere else.
fn levels_dir(mod_dir: &Path) -> PathBuf {
    read_json(&mod_dir.join("settings.json"))
        .and_then(|s| s["save-path-new"].as_str().filter(|p| !p.is_empty()).map(PathBuf::from))
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| mod_dir.join("levels"))
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// Read everything Death Tracker has kept. None if it isn't there.
pub fn read(mod_dir: &Path) -> Option<TrackerData> {
    let mut data = TrackerData::default();
    for entry in std::fs::read_dir(levels_dir(mod_dir)).ok()?.flatten() {
        let path = entry.path();
        let key = entry.file_name().to_string_lossy().into_owned();
        if path.is_file() {
            data.old_format += usize::from(key.ends_with(".json"));
            continue;
        }
        match read_level(&path, key) {
            Some(Some(level)) => data.levels.push(level),
            Some(None) => {}
            None => data.unreadable += 1,
        }
    }
    Some(data)
}

#[derive(Deserialize)]
struct Entry {
    #[serde(rename = "startUnits")]
    start: Option<i64>,
    #[serde(rename = "endUnits")]
    end: i64,
    deaths: i64,
    #[serde(default)]
    occurrences: Vec<Occurrence>,
}

#[derive(Deserialize)]
struct Occurrence {
    #[serde(rename = "runStartTimestamp")]
    start: Option<i64>,
    #[serde(rename = "runEndTimestamp")]
    end: Option<i64>,
    #[serde(default)]
    cheated: bool,
}

/// A run's stretch: where it began (None in the list of runs from 0) and ended.
type Stretch = (Option<i64>, i64);

/// The deaths at each stretch, in either of the two ways they are written:
/// a list of entries, or the older `"57": 3` and `"30-57": 3`.
fn death_map(value: &Value, runs: bool) -> Option<BTreeMap<Stretch, (i64, Vec<i64>)>> {
    let mut map: BTreeMap<Stretch, (i64, Vec<i64>)> = BTreeMap::new();
    if value.is_null() {
        return Some(map);
    }
    if let Some(entries) = value.get("entries") {
        for e in Vec::<Entry>::deserialize(entries).ok()? {
            let at = map.entry((e.start.map(|s| s / UNITS), e.end / UNITS)).or_default();
            let cheated = e.occurrences.iter().filter(|o| o.cheated).count() as i64;
            at.0 += (e.deaths - cheated).max(0);
            at.1.extend(e.occurrences.iter().filter(|o| !o.cheated).filter_map(|o| o.end.or(o.start)));
        }
    } else {
        let percent = |text: &str| text.parse::<f64>().ok().map(|p| p.floor() as i64);
        for (key, count) in value.as_object()? {
            let stretch = if runs {
                let (from, to) = key.split_once('-')?;
                (Some(percent(from)?), percent(to)?)
            } else {
                (None, percent(key)?)
            };
            map.entry(stretch).or_default().0 += count.as_i64()?.max(0);
        }
    }
    Some(map)
}

struct Session {
    from_s: i64,
    to_s: i64,
    deaths: BTreeMap<Stretch, (i64, Vec<i64>)>,
}

/// The sessions that carry their own counts, newest first. Newer ones carry
/// none: their deaths are dated one by one. A broken one only loses its dates.
fn sessions(dir: &Path) -> Vec<Session> {
    let mut all: Vec<Session> = std::fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|f| f.path().extension().is_some_and(|e| e == "dt"))
        .filter_map(|f| {
            // Counts edited by hand hold deaths that are already dated one by one.
            let json = read_json(&f.path()).filter(|j| j["dataIsOverride"] != true)?;
            let from_s = json["sessionStartDate"].as_i64().filter(|&s| s > 0)?;
            let to_s = json["lastPlayed"].as_i64().unwrap_or(from_s).max(from_s);
            let data = if json["legacyData"].is_null() { &json["data"] } else { &json["legacyData"] };
            let mut deaths = death_map(&data["deaths"], false)?;
            deaths.extend(death_map(&data["runs"], true)?);
            Some(Session { from_s, to_s, deaths })
        })
        .collect();
    all.sort_by_key(|s| std::cmp::Reverse(s.from_s));
    all
}

/// Which level a folder is for. A level of your own has no lasting ID, only its name.
fn identify(dir: &Path, key: &str) -> Option<(i64, String)> {
    let name = read_json(&dir.join("metadata"))
        .and_then(|m| m["levelName"].as_str().map(str::to_owned))
        .unwrap_or_default();
    if key.contains("-editor") {
        return (!name.is_empty()).then_some((0, name));
    }
    let id: i64 = key.split('-').next()?.parse().ok().filter(|&id| id > 0)?;
    Some((id, name))
}

/// None if the level can't be read, Some(None) if there is nothing in it.
fn read_level(dir: &Path, key: String) -> Option<Option<Level>> {
    let general = dir.join("general.dt");
    if !general.exists() {
        return Some(None);
    }
    let general = read_json(&general)?;
    let mut totals = death_map(&general["deaths"], false)?;
    totals.extend(death_map(&general["runs"], true)?);
    let (id, name) = identify(dir, &key)?;
    let sessions = sessions(&dir.join("sessions"));

    let mut rows = Vec::new();
    for (stretch, (total, mut times)) in totals {
        let (start, end) = stretch;
        // A run from 0 among the runs was practice or cheated: neither counts.
        if start.is_some_and(|s| s <= 0 || s > 100) || !(0..=100).contains(&end) {
            continue;
        }
        let mut left = total;
        let mut add = |left: &mut i64, deaths: i64, when: Option<(i64, i64)>| {
            let deaths = deaths.min(*left);
            if deaths > 0 {
                *left -= deaths;
                rows.push(Row { start, end, deaths, when });
            }
        };
        times.sort_unstable_by_key(|&t| std::cmp::Reverse(t));
        for t in times.into_iter().filter(|&t| t > 0) {
            add(&mut left, 1, Some((t * 1000, t * 1000)));
        }
        for session in &sessions {
            if let Some(&(count, _)) = session.deaths.get(&stretch) {
                add(&mut left, count, Some((session.from_s * 1000, session.to_s * 1000)));
            }
        }
        let undated = left;
        add(&mut left, undated, None);
    }
    Some((!rows.is_empty()).then_some(Level { key, id, name, rows }))
}

impl Library {
    /// Keep what Death Tracker has. A level imported before is replaced, so
    /// importing again adds only what is new.
    pub fn import_gd_tracker(&self, data: &TrackerData) -> Result<GdTrackerCount> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        for level in &data.levels {
            tx.execute("DELETE FROM gd_tracker_deaths WHERE level_key = ?1", [&level.key])?;
            let mut alike: HashMap<(Option<i64>, i64, Option<(i64, i64)>), i64> = HashMap::new();
            for row in &level.rows {
                *alike.entry((row.start, row.end, row.when)).or_default() += row.deaths;
            }
            let mut insert = tx.prepare_cached(
                "INSERT INTO gd_tracker_deaths (level_key, source_id, name, start_percent, end_percent, deaths, from_ms, to_ms)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?;
            for ((start, end, when), deaths) in alike {
                insert.execute(params![level.key, level.id, level.name, start, end, deaths, when.map(|w| w.0), when.map(|w| w.1)])?;
            }
        }
        tx.commit()?;
        drop(conn);
        self.gd_tracker_imported()
    }

    /// What has been imported.
    pub fn gd_tracker_imported(&self) -> Result<GdTrackerCount> {
        Ok(self.conn().query_row(
            "SELECT COUNT(DISTINCT level_key),
                    COALESCE(SUM(deaths) FILTER (WHERE end_percent < 100 AND start_percent IS NULL), 0),
                    COALESCE(SUM(deaths) FILTER (WHERE end_percent < 100 AND start_percent IS NOT NULL), 0)
             FROM gd_tracker_deaths",
            [],
            |r| Ok(GdTrackerCount { levels: r.get(0)?, from_zero: r.get(1)?, other: r.get(2)? }),
        )?)
    }

    /// Take out everything that was imported.
    pub fn remove_gd_tracker(&self) -> Result<()> {
        self.conn().execute("DELETE FROM gd_tracker_deaths", [])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(dir: &Path, file: &str, text: &str) {
        let path = dir.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn totals_come_from_general_and_sessions_only_date_them() {
        let dir = std::env::temp_dir().join(format!("clipdeck-tracker-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let dt = dir.join("dt");
        // The older format: 10 deaths at 5%, 4 of them in a dated session.
        write(&dt, "levels/7/general.dt", r#"{"deaths":{"5":10,"100":1},"runs":{"0-9":3,"30-40":2}}"#);
        write(&dt, "levels/7/metadata", r#"{"levelName":"L"}"#);
        write(&dt, "levels/7/sessions/100.dt", r#"{"sessionStartDate":100,"lastPlayed":200,"data":{"deaths":{"5":4},"runs":{}}}"#);
        // The newer one: 3 at 8%, one of them cheated and one dated.
        write(
            &dt,
            "levels/9-editor/general.dt",
            r#"{"deaths":{"entries":[{"endUnits":8500000,"deaths":3,"occurrences":[
                {"runEndTimestamp":300,"cheated":true},{"runEndTimestamp":400,"cheated":false}]}]},"runs":{"entries":[]}}"#,
        );
        write(&dt, "levels/9-editor/metadata", r#"{"levelName":"Mine"}"#);
        write(&dt, "levels/8/general.dt", "half a fi");
        write(&dt, "levels/6.json", "{}");

        let data = read(&dt).unwrap();
        assert_eq!(data.count(), GdTrackerCount { levels: 2, from_zero: 12, other: 2 });
        assert_eq!((data.unreadable, data.old_format), (1, 1));
        let seven = data.levels.iter().find(|l| l.id == 7).unwrap();
        let at = |deaths, when| Row { start: None, end: 5, deaths, when };
        assert!(seven.rows.contains(&at(4, Some((100_000, 200_000)))) && seven.rows.contains(&at(6, None)));

        let library = Library::open(&dir.join("db.sqlite"), &dir.join("thumbs")).unwrap();
        assert_eq!(library.import_gd_tracker(&data).unwrap(), data.count());
        assert_eq!(library.import_gd_tracker(&data).unwrap(), data.count(), "again adds nothing");
        library.remove_gd_tracker().unwrap();
        assert_eq!(library.gd_tracker_imported().unwrap(), GdTrackerCount::default());
        assert!(read(&dir.join("nowhere")).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
