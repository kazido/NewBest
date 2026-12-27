//! What was done in each stretch of play, from the dated records alone: the
//! runs and the playtime the mod logged.
//!
//! A session ends at a long break. The game being closed leaves no mark in the
//! log, and a restart or a crash shouldn't split one anyway.

use std::collections::HashMap;

use serde::Serialize;

use crate::gd_plays::{CLIPS_OF_RUN, PLATFORMER};
use crate::gd_stats::SaveLevel;
use crate::gd_tiny::{Length, Pace};
use crate::library::Library;
use crate::Result;

/// A quieter stretch than this is still the same session.
const BREAK_MS: i64 = 30 * 60 * 1000;
/// A session with less than both of these, and no new best, isn't shown.
const ATTEMPTS: i64 = 10;
const PLAYED_MS: i64 = 5 * 60 * 1000;
/// Fewer deaths than this at one percent is no worst spot.
const SPOT_DEATHS: i64 = 3;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdRecapRun {
    pub from: i64,
    pub to: i64,
    /// The clip showing all of it, if there is one.
    pub clip_id: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdRecapLevel {
    /// The listed level it counts for, if it is listed.
    pub level_id: Option<i64>,
    pub name: String,
    pub attempts: i64,
    /// The time its runs took.
    pub played_ms: i64,
    /// The furthest run from 0.
    pub best: Option<GdRecapRun>,
    /// The longest run from further in, a start position or a copy.
    pub start_run: Option<GdRecapRun>,
    /// Set when `best` beat what had been reached before: that earlier best.
    pub new_best_from: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct GdSpot {
    /// Which of the session's levels.
    pub level: usize,
    pub percent: i64,
    pub count: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdSession {
    pub start_ms: i64,
    pub end_ms: i64,
    pub played_ms: i64,
    pub attempts: i64,
    /// New bests first, then by attempts.
    pub levels: Vec<GdRecapLevel>,
    /// Where most deaths from 0 were.
    pub worst: Option<GdSpot>,
}

/// One line of the two records, in time.
struct Event {
    start_ms: i64,
    end_ms: i64,
    what: What,
}

enum What {
    Run(Run),
    Played(i64),
}

struct Run {
    source_id: i64,
    name: String,
    from: i64,
    to: i64,
    start_pos: bool,
    died: bool,
    counts: bool,
    length: i64,
    best_before: Option<i64>,
    clip_id: Option<i64>,
}

/// A played level (ID, and name where the ID is 0) to the listed level it counts for.
pub(crate) type Owners = HashMap<(i64, String), (i64, bool)>;

struct Level {
    out: Option<GdRecapLevel>,
    /// The best from 0 before this session.
    before: i64,
    /// Deaths from 0 at each percent.
    deaths: HashMap<i64, i64>,
    length: Length,
}

/// The listed level a run counts for, or the level as played.
fn level_key(run: &Run, owners: &Owners) -> (i64, String) {
    let local = if run.source_id > 0 { String::new() } else { run.name.to_lowercase() };
    let owner = owners.get(&(run.source_id, local.clone())).copied();
    owner.map_or((run.source_id, local), |(id, _)| (id, String::new()))
}

impl Library {
    /// The sessions worth showing, the latest first. `save` is what GD's save holds.
    pub fn gd_sessions(&self, save: &[SaveLevel]) -> Result<Vec<GdSession>> {
        let (owners, names) = self.gd_owners(save)?;
        let events = self.recap_events()?;

        let mut reached: HashMap<(i64, String), i64> = HashMap::new();
        let mut paces: HashMap<(i64, String), Pace> = HashMap::new();
        for event in &events {
            if let What::Run(run) = &event.what {
                let key = level_key(run, &owners);
                paces.entry(key).or_default().add(run.to - run.from, event.end_ms - event.start_ms, run.length);
            }
        }
        let lengths: HashMap<_, _> = paces.into_iter().map(|(key, pace)| (key, pace.length())).collect();
        let mut sessions = Vec::new();
        let mut rest = events.as_slice();
        while let Some(first) = rest.first() {
            let mut end_ms = first.end_ms;
            let len = rest
                .iter()
                .take_while(|e| {
                    let same = e.start_ms - end_ms <= BREAK_MS;
                    if same {
                        end_ms = end_ms.max(e.end_ms);
                    }
                    same
                })
                .count();
            let (session, later) = rest.split_at(len);
            rest = later;

            let (mut played_ms, mut attempts) = (0, 0);
            let mut levels: Vec<Level> = Vec::new();
            let mut index: HashMap<(i64, String), usize> = HashMap::new();
            for event in session {
                let run = match &event.what {
                    What::Played(ms) => {
                        played_ms += ms;
                        continue;
                    }
                    What::Run(run) => run,
                };
                attempts += 1;
                let local = if run.source_id > 0 { String::new() } else { run.name.to_lowercase() };
                let owner = owners.get(&(run.source_id, local.clone())).copied();
                let key = level_key(run, &owners);
                let copy = owner.is_some_and(|o| o.1);
                let at = *index.entry(key.clone()).or_insert_with(|| {
                    let level_id = owner.map(|o| o.0);
                    levels.push(Level {
                        out: Some(GdRecapLevel {
                            level_id,
                            name: level_id.and_then(|id| names.get(&id).cloned()).unwrap_or_else(|| run.name.clone()),
                            attempts: 0,
                            played_ms: 0,
                            best: None,
                            start_run: None,
                            new_best_from: None,
                        }),
                        before: reached.get(&key).copied().unwrap_or(0),
                        length: lengths[&key],
                        deaths: HashMap::new(),
                    });
                    levels.len() - 1
                });
                let level = &mut levels[at];
                let Some(out) = level.out.as_mut() else { continue };
                out.attempts += 1;
                out.played_ms += (event.end_ms - event.start_ms).max(0);
                if !run.counts {
                    continue;
                }
                let this = GdRecapRun { from: run.from, to: run.to, clip_id: run.clip_id };
                if run.from == 0 && !run.start_pos && !copy {
                    // The game's own best counts runs from before they were recorded.
                    let before = level.before.max(run.best_before.unwrap_or(0));
                    if out.best.is_none() {
                        level.before = before;
                    }
                    if run.died {
                        *level.deaths.entry(run.to).or_default() += 1;
                    }
                    // Of equals, one with a clip.
                    if out.best.is_none_or(|b| (run.to, run.clip_id.is_some()) > (b.to, b.clip_id.is_some())) {
                        out.best = Some(this);
                    }
                    let seen = reached.entry(key).or_default();
                    *seen = (*seen).max(run.to);
                } else if out.start_run.is_none_or(|b| {
                    (run.to - run.from, run.to, run.clip_id.is_some()) > (b.to - b.from, b.to, b.clip_id.is_some())
                }) {
                    out.start_run = Some(this);
                }
            }

            for level in &mut levels {
                if let Some(out) = level.out.as_mut() {
                    out.new_best_from = out.best.filter(|b| b.to > level.before && level.length.is_best(b.to)).map(|_| level.before);
                }
            }
            let new_best = levels.iter().any(|l| l.out.as_ref().is_some_and(|o| o.new_best_from.is_some()));
            if attempts < ATTEMPTS && played_ms < PLAYED_MS && !new_best {
                continue;
            }
            levels.sort_by_key(|l| l.out.as_ref().map(|o| (o.new_best_from.is_none(), -o.attempts, o.name.to_lowercase())));
            let worst = levels
                .iter()
                .enumerate()
                .flat_map(|(at, l)| l.deaths.iter().map(move |(&percent, &count)| GdSpot { level: at, percent, count }))
                .filter(|s| s.count >= SPOT_DEATHS)
                // Of equals, the furthest into the level.
                .max_by_key(|s| (s.count, s.percent, std::cmp::Reverse(s.level)));
            sessions.push(GdSession {
                start_ms: first.start_ms,
                end_ms,
                played_ms,
                attempts,
                levels: levels.into_iter().filter_map(|l| l.out).collect(),
                worst,
            });
        }
        sessions.reverse();
        Ok(sessions)
    }

    /// Each played level or copy with the listed level it counts for (and whether
    /// it is a copy there), and the listed levels' names.
    pub(crate) fn gd_owners(&self, save: &[SaveLevel]) -> Result<(Owners, HashMap<i64, String>)> {
        let listed: Vec<(i64, String)> = {
            let conn = self.conn();
            let mut stmt = conn.prepare("SELECT level_id, level_name FROM gd_levels")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let ids: Vec<i64> = listed.iter().map(|l| l.0).collect();
        // Its own page wins over one it is a copy for.
        let mut owners = Owners::new();
        for (level_id, sources) in self.gd_sources(&ids, save)? {
            for source in sources {
                let owner = owners.entry((source.id, source.name)).or_insert((level_id, source.copy));
                if owner.1 && !source.copy {
                    *owner = (level_id, false);
                }
            }
        }
        Ok((owners, listed.into_iter().collect()))
    }

    /// The logged runs and playtime, oldest first.
    fn recap_events(&self) -> Result<Vec<Event>> {
        let conn = self.conn();
        let mut events = Vec::new();
        let mut stmt = conn.prepare(&format!(
            "SELECT start_ms, end_ms, source_id, name, start_percent, end_percent, start_pos OR practice, result = 'died',
                    noclip IS 0 AND length != {PLATFORMER} AND end_percent > start_percent,
                    best_before,
                    ({CLIPS_OF_RUN} LIMIT 1), length
             FROM gd_plays p WHERE NOT kept"
        ))?;
        let runs = stmt.query_map([], |r| {
            Ok(Event {
                start_ms: r.get(0)?,
                end_ms: r.get(1)?,
                what: What::Run(Run {
                    source_id: r.get(2)?,
                    name: r.get(3)?,
                    from: r.get(4)?,
                    to: r.get(5)?,
                    start_pos: r.get(6)?,
                    died: r.get(7)?,
                    counts: r.get(8)?,
                    best_before: r.get(9)?,
                    clip_id: r.get(10)?,
                    length: r.get(11)?,
                }),
            })
        })?;
        for run in runs {
            events.push(run?);
        }
        let mut stmt = conn.prepare("SELECT at_ms, ms FROM gd_played")?;
        let played = stmt.query_map([], |r| {
            let (at, ms): (i64, i64) = (r.get(0)?, r.get(1)?);
            Ok(Event { start_ms: at - ms, end_ms: at, what: What::Played(ms) })
        })?;
        for line in played {
            events.push(line?);
        }
        events.sort_by_key(|e| e.start_ms);
        // Before the mod timed play, a run's own length is all there is.
        let timed_from = events.iter().find(|e| matches!(e.what, What::Played(_))).map_or(i64::MAX, |e| e.start_ms);
        let untimed: Vec<Event> = events
            .iter()
            .filter(|e| matches!(e.what, What::Run(_)) && e.end_ms < timed_from)
            .map(|e| Event { start_ms: e.start_ms, end_ms: e.end_ms, what: What::Played((e.end_ms - e.start_ms).max(0)) })
            .collect();
        events.extend(untimed);
        events.sort_by_key(|e| e.start_ms);
        Ok(events)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::GdLevel;

    const MIN: i64 = 60_000;

    fn run(start_ms: i64, id: i64, from: i64, to: i64, extra: &str) -> String {
        format!(
            r#"{{"type":"attempt","level_id":{id},"level_name":"L{id}","start_ms":{start_ms},"end_ms":{},"start_percent":{from},"end_percent":{to},"result":"died","noclip":false{extra}}}"#,
            start_ms + 1000
        ) + "\n"
    }

    #[test]
    fn sessions_are_split_by_a_long_break() {
        let dir = std::env::temp_dir().join(format!("newbest-recap-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut log = String::new();
        // First: a level's first runs, timed by their own length.
        for i in 0..3 {
            log += &run(MIN + i * 2000, 7, 0, 40, "");
        }
        log += &run(MIN + 8000, 7, 0, 50, "");
        for i in 0..6 {
            log += &run(MIN + 10_000 + i * 2000, 7, 0, 5, "");
        }
        // Too little to show.
        log += &run(100 * MIN, 7, 0, 10, "");
        // Third: timed, with a start position and practice.
        let at = 200 * MIN;
        log += &run(at, 7, 0, 45, "");
        log += &run(at + 2000, 7, 0, 62, r#","best_before":50"#);
        log += &run(at + 4000, 7, 30, 90, r#","start_pos":true"#);
        log += &run(at + 6000, 8, 0, 99, r#","practice":true"#);
        log += &format!(r#"{{"type":"played","level_id":7,"ms":{},"at_ms":{}}}"#, 6 * MIN, at + 6 * MIN);
        log += "\n";
        let path = dir.join("log.jsonl");
        std::fs::write(&path, log).unwrap();
        let library = Library::open(&dir.join("db.sqlite"), &dir.join("thumbs")).unwrap();
        library.set_gd_progress(&GdLevel { level_id: 7, name: "Seven".into(), ..GdLevel::default() }, 10, None).unwrap();
        library.read_gd_plays(&path).unwrap();

        let sessions = library.gd_sessions(&[]).unwrap();
        assert_eq!(sessions.len(), 2);
        let (last, first) = (&sessions[0], &sessions[1]);
        assert_eq!((first.attempts, first.played_ms), (10, 10_000));
        assert_eq!(first.levels[0].new_best_from, Some(0));
        assert_eq!(first.worst, Some(GdSpot { level: 0, percent: 5, count: 6 }));
        assert_eq!((last.attempts, last.played_ms, last.levels.len()), (4, 6 * MIN, 2));
        let seven = &last.levels[0];
        assert_eq!((seven.name.as_str(), seven.level_id, seven.attempts), ("Seven", Some(7), 3));
        assert_eq!(seven.played_ms, 3000);
        assert_eq!((seven.best.map(|r| r.to), seven.new_best_from), (Some(62), Some(50)));
        assert_eq!(seven.start_run.map(|r| (r.from, r.to)), Some((30, 90)));
        let other = &last.levels[1];
        assert_eq!((other.level_id, other.best), (None, None), "practice is no progress");
        assert_eq!(other.start_run.map(|r| (r.from, r.to)), Some((0, 99)), "it is a start position run");
    }
}
