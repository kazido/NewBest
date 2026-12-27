
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::gd_ingame::Kit;
use crate::library::{level_row, GdLevel, Library};
use crate::Result;

const LOG_OFFSET: &str = "gd_log_offset";
const PLAYED_UNTIL_MS: &str = "gd_played_until_ms";
const LOG_HEAD: &str = "gd_log_head";

#[derive(Debug, Clone, Default, PartialEq)]
pub struct SaveLevel {
    pub id: i64,
    pub name: String,
    pub creator: String,
    pub attempts: i64,
    pub original: i64,
    pub deaths: Vec<(i64, i64)>,
    pub length: Option<i64>,
    pub song: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub(crate) enum Key {
    Online(i64),
    Local(String),
}

impl Key {
    pub(crate) fn of(id: i64, name: &str) -> Key {
        if id > 0 {
            Key::Online(id)
        } else {
            Key::Local(name.to_lowercase())
        }
    }
}

pub(crate) struct Source {
    pub id: i64,
    pub name: String,
    pub copy: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GdCopy {
    pub source_id: i64,
    pub name: String,
    pub creator: String,
    pub attempts: i64,
    pub played_ms: i64,
    pub by_game: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdLevelStats {
    pub attempts: Option<i64>,
    pub known: bool,
    pub corrected: bool,
    pub played_ms: i64,
    pub merge_starts: bool,
    pub copies: Vec<GdCopy>,
    pub suggestions: Vec<GdCopy>,
    pub others: Vec<GdCopy>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GdTotal {
    pub attempts: Option<i64>,
    pub played_ms: i64,
}

#[derive(Deserialize)]
struct BeatenLine {
    level_id: i64,
    kit: Kit,
    at_ms: i64,
}

#[derive(Deserialize)]
struct MarkLine {
    list: String,
    on: bool,
    at_ms: i64,
    #[serde(flatten)]
    level: crate::gd::LevelLine,
}

#[derive(Deserialize)]
struct PlayedLine {
    #[serde(rename = "type")]
    kind: String,
    level_id: i64,
    #[serde(default)]
    level_name: String,
    #[serde(default)]
    creator: String,
    ms: i64,
    #[serde(default)]
    attempts: i64,
    at_ms: i64,
}

pub(crate) struct Copies {
    pub(crate) known: BTreeMap<Key, (GdCopy, i64)>,
    pub(crate) links: HashMap<Key, i64>,
    by_original: HashMap<i64, Vec<Key>>,
}

impl Copies {
    pub(crate) fn load(tx: &rusqlite::Transaction, save: &[SaveLevel]) -> Result<Copies> {
        // Everything known about each level, from the save and the mod together.
        let mut known: BTreeMap<Key, (GdCopy, i64)> = BTreeMap::new();
        // The same online level can be in several of the save's lists, which
        // would count twice; local levels that share a name really are several.
        for s in save {
            let (copy, original) = known.entry(Key::of(s.id, &s.name)).or_default();
            fill(copy, s.id, &s.name, &s.creator);
            copy.attempts = if s.id > 0 { copy.attempts.max(s.attempts) } else { copy.attempts + s.attempts };
            if s.original != s.id {
                *original = (*original).max(s.original);
            }
        }
        let logged = tx
            .prepare("SELECT source_id, name, creator, ms, attempts FROM gd_playtime")?
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?, r.get::<_, i64>(4)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (id, name, creator, ms, attempts) in logged {
            let key = Key::of(id, &name);
            // A local level the save no longer has was renamed or deleted:
            // counting its attempts would count a renamed one twice.
            let gone = id == 0 && !save.is_empty() && !known.contains_key(&key);
            let (copy, _) = known.entry(key).or_default();
            fill(copy, id, &name, &creator);
            if !gone {
                copy.attempts = copy.attempts.max(attempts);
            }
            copy.played_ms += ms;
        }

        // The save keeps few names of online levels: fill in those New Best knows.
        let mut name_of = tx.prepare("SELECT level_name FROM gd_levels WHERE level_id = ?1")?;
        for (copy, _) in known.values_mut().filter(|(c, _)| c.name.is_empty() && c.source_id > 0) {
            copy.name = name_of.query_row([copy.source_id], |r| r.get(0)).optional()?.unwrap_or_default();
        }
        drop(name_of);

        let links: HashMap<Key, i64> = tx
            .prepare("SELECT source_id, name, creator, target_id FROM gd_aliases")?
            .query_map([], |r| {
                let (id, name, creator): (i64, String, String) = (r.get(0)?, r.get(1)?, r.get(2)?);
                Ok(((id, name, creator), r.get::<_, i64>(3)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .map(|((id, name, creator), target)| {
                let key = Key::of(id, &name);
                // A copy linked before anything else is known about it.
                let (copy, _) = known.entry(key.clone()).or_default();
                fill(copy, id, &name, &creator);
                (key, target)
            })
            .collect();

        let mut by_original: HashMap<i64, Vec<Key>> = HashMap::new();
        for (key, (_, original)) in known.iter().filter(|(_, (_, original))| *original > 0) {
            by_original.entry(*original).or_default().push(key.clone());
        }
        Ok(Copies { known, links, by_original })
    }
}

fn members(
    level_id: i64,
    own: &Key,
    links: &HashMap<Key, i64>,
    by_original: &HashMap<i64, Vec<Key>>,
    refused: &HashSet<Key>,
) -> HashMap<Key, bool> {
    let linked = links.iter().filter(|(_, &target)| target == level_id).map(|(key, _)| key);
    let mut members: HashMap<Key, bool> = linked.map(|key| (key.clone(), false)).collect();
    members.insert(own.clone(), false);
    let mut next: Vec<Key> = members.keys().cloned().collect();
    // Copies of copies too: the game can name a copy as the original.
    while let Some(key) = next.pop() {
        let Key::Online(id) = key else { continue };
        for copy in by_original.get(&id).into_iter().flatten() {
            if !members.contains_key(copy) && !links.contains_key(copy) && !refused.contains(copy) {
                members.insert(copy.clone(), true);
                next.push(copy.clone());
            }
        }
    }
    members
}

impl Library {
    pub fn read_gd_log(&self, log: &Path) -> Result<bool> {
        let Ok(mut file) = std::fs::File::open(log) else { return Ok(false) };
        let len = file.metadata().map(|m| m.len()).unwrap_or(0);
        let number = |key: &str| -> Result<i64> {
            let value: Option<String> =
                self.conn().query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).optional()?;
            Ok(value.and_then(|v| v.parse().ok()).unwrap_or(0))
        };
        let mut offset = number(LOG_OFFSET)? as u64;
        let head = crate::gd::log_head(&mut file);
        let replaced = head.is_some() && self.setting(LOG_HEAD)?.is_some_and(|old| head.as_ref() != Some(&old));
        // Set when lines counted before may be in front of us again.
        let reread = offset > 0 && (len < offset || replaced);
        if reread {
            offset = 0; // the log was cleared or replaced
        }
        let mut bytes = Vec::new();
        if len == offset || file.seek(SeekFrom::Start(offset)).is_err() || file.read_to_end(&mut bytes).is_err() {
            return Ok(false);
        }
        // An unfinished last line waits for next time.
        let Some(end) = bytes.iter().rposition(|&b| b == b'\n') else { return Ok(false) };
        let text = String::from_utf8_lossy(&bytes[..=end]).into_owned();
        // Guards against counting a line twice if the log is rewritten. Lines
        // added to the same log are new whatever the PC's clock says.
        let counted_until = number(PLAYED_UNTIL_MS)?;
        let newer = |at_ms: i64| !reread || at_ms > counted_until;
        let mut until = if reread { counted_until } else { 0 };
        let (mut played, mut beaten, mut marks) = (Vec::new(), Vec::new(), Vec::new());
        let mut wins = Vec::new();
        for line in text.lines() {
            if let Some(w) = crate::gd_wins::WinLine::parse(line) {
                // Its "beaten" line may already be counted, at the same millisecond.
                if !reread || w.end_ms >= counted_until {
                    until = until.max(w.end_ms);
                    wins.push(w);
                }
            } else if line.contains("\"type\":\"beaten\"") {
                if let Ok(b) = serde_json::from_str::<BeatenLine>(line) {
                    if newer(b.at_ms) {
                        until = until.max(b.at_ms);
                        beaten.push(b);
                    }
                }
            } else if line.contains("\"type\":\"mark\"") {
                if let Ok(m) = serde_json::from_str::<MarkLine>(line) {
                    if newer(m.at_ms) {
                        until = until.max(m.at_ms);
                        marks.push(m);
                    }
                }
            } else if line.contains("\"played\"") {
                let Ok(p) = serde_json::from_str::<PlayedLine>(line) else { continue };
                if p.kind == "played" && newer(p.at_ms) && p.ms >= 0 {
                    until = until.max(p.at_ms);
                    played.push(p);
                }
            }
        }
        // Attempt lines alone leave nothing to remember: they are read again
        // until something counts, rather than changing the library each time.
        if played.is_empty() && beaten.is_empty() && marks.is_empty() && wins.is_empty() {
            return Ok(false);
        }
        // Kits and lists first: applying one twice does no harm, so the place
        // in the log is only saved once they are in.
        let changed = !beaten.is_empty() || !marks.is_empty() || !wins.is_empty();
        for win in wins {
            self.note_gd_win(win)?;
        }
        for b in beaten {
            self.set_gd_kit(b.level_id, &b.kit, b.at_ms)?;
        }
        for mark in marks {
            let level = crate::library::GdLevel::from(mark.level);
            let done = match (mark.list.as_str(), mark.on) {
                ("wishlist", true) => self.add_gd_todo(&level, &HashSet::new()),
                ("wishlist", false) => self.remove_gd_todo(level.level_id),
                ("working", on) => self.mark_gd_working(&level, on),
                _ => Ok(()),
            };
            // One that no longer applies (beaten since) mustn't stop the rest.
            if let Err(e) = done {
                eprintln!("could not apply a list change from the game: {e}");
            }
        }
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        for p in played {
            let (name, creator) =
                if p.level_id > 0 { ("", "") } else { (p.level_name.as_str(), p.creator.as_str()) };
            tx.execute(
                "INSERT INTO gd_playtime (source_id, name, creator, ms, attempts) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(source_id, name, creator) DO UPDATE SET
                    ms = ms + excluded.ms, attempts = max(attempts, excluded.attempts)",
                params![p.level_id.max(0), name, creator, p.ms, p.attempts],
            )?;
        }
        let saved = [
            (PLAYED_UNTIL_MS, Some(until.to_string())),
            (LOG_OFFSET, Some((offset + end as u64 + 1).to_string())),
            (LOG_HEAD, head),
        ];
        for (key, value) in saved {
            let Some(value) = value else { continue };
            tx.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?;
        }
        tx.commit()?;
        Ok(changed)
    }

    pub fn gd_attempts(&self, save: &[SaveLevel]) -> Result<HashMap<i64, i64>> {
        Ok(self.gd_totals(save)?.into_iter().filter_map(|(id, t)| Some((id, t.attempts?))).collect())
    }

    pub fn gd_totals(&self, save: &[SaveLevel]) -> Result<HashMap<i64, GdTotal>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let Copies { known, links, by_original } = Copies::load(&tx, save)?;
        let mut refused: HashMap<i64, HashSet<Key>> = HashMap::new();
        let mut stmt = tx.prepare("SELECT target_id, source_id, name FROM gd_not_copies")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, Key::of(r.get(1)?, &r.get::<_, String>(2)?))))? {
            let (target, key) = row?;
            refused.entry(target).or_default().insert(key);
        }
        let none = HashSet::new();
        let mut stmt = tx.prepare("SELECT level_id, level_name, creator, attempts_fix FROM gd_levels")?;
        let levels = stmt.query_map([], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?))
        })?;
        let mut totals = HashMap::new();
        for level in levels {
            let (id, name, creator, fix) = level?;
            // A level known by name only could be any level of that name.
            if id < 0 && creator.is_empty() {
                continue;
            }
            let own = Key::of(id, &name);
            let (mut counted, mut played_ms) = (0, 0);
            for (copy, _) in members(id, &own, &links, &by_original, refused.get(&id).unwrap_or(&none))
                .keys()
                .filter_map(|key| known.get(key))
            {
                counted += copy.attempts;
                played_ms += copy.played_ms;
            }
            let attempts = (counted > 0 || fix != 0).then(|| (counted + fix).max(0));
            if attempts.is_some() || played_ms > 0 {
                totals.insert(id, GdTotal { attempts, played_ms });
            }
        }
        Ok(totals)
    }

    pub(crate) fn gd_attempts_of(&self, level_ids: &[i64], save: &[SaveLevel]) -> Result<HashMap<i64, i64>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let Copies { known, links, by_original } = Copies::load(&tx, save)?;
        let none = HashSet::new();
        Ok(level_ids
            .iter()
            .filter_map(|&id| {
                let found = members(id, &Key::Online(id), &links, &by_original, &none);
                let attempts: i64 = found.keys().filter_map(|key| known.get(key)).map(|(copy, _)| copy.attempts).sum();
                (attempts > 0).then_some((id, attempts))
            })
            .collect())
    }

    pub(crate) fn gd_sources(&self, level_ids: &[i64], save: &[SaveLevel]) -> Result<Vec<(i64, Vec<Source>)>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let Copies { known: _, links, by_original } = Copies::load(&tx, save)?;
        let mut all = Vec::new();
        for &level_id in level_ids {
            let Some(level) = level_row(&tx, level_id)? else { continue };
            if unconfirmed(&level) {
                continue;
            }
            let refused: HashSet<Key> = tx
                .prepare_cached("SELECT source_id, name FROM gd_not_copies WHERE target_id = ?1")?
                .query_map([level_id], |r| Ok(Key::of(r.get(0)?, &r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            let own = Key::of(level.level_id, &level.name);
            // A level that is itself pointed elsewhere keeps none of its own.
            let moved = links.get(&own).is_some_and(|&target| target != level_id);
            let sources = members(level_id, &own, &links, &by_original, &refused)
                .into_keys()
                .filter(|key| !(moved && *key == own))
                .map(|key| {
                    let copy = key != own;
                    match key {
                        Key::Online(id) => Source { id, name: String::new(), copy },
                        Key::Local(name) => Source { id: 0, name, copy },
                    }
                })
                .collect();
            all.push((level_id, sources));
        }
        Ok(all)
    }

    pub fn gd_level_stats(&self, level_id: i64, save: &[SaveLevel]) -> Result<GdLevelStats> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        let Some(level) = level_row(&tx, level_id)? else { return Ok(GdLevelStats::default()) };
        // A level known by name only could be any level of that name.
        if unconfirmed(&level) {
            return Ok(GdLevelStats::default());
        }
        let (fix, merge_starts): (i64, bool) = tx.query_row(
            "SELECT attempts_fix, merge_starts FROM gd_levels WHERE level_id = ?1",
            [level_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;

        let Copies { known, links, by_original } = Copies::load(&tx, save)?;
        let refused: HashSet<Key> = tx
            .prepare("SELECT source_id, name FROM gd_not_copies WHERE target_id = ?1")?
            .query_map([level_id], |r| Ok(Key::of(r.get(0)?, &r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<_>>()?;

        let own = Key::of(level.level_id, &level.name);
        let members = members(level_id, &own, &links, &by_original, &refused);
        let mut copies: Vec<GdCopy> = members
            .iter()
            .filter(|(key, _)| **key != own)
            .filter_map(|(key, &by_game)| known.get(key).map(|(copy, _)| GdCopy { by_game, ..copy.clone() }))
            .collect();

        let (mut suggestions, mut others): (Vec<GdCopy>, Vec<GdCopy>) = (Vec::new(), Vec::new());
        for (key, (copy, _)) in &known {
            if members.contains_key(key) || links.contains_key(key) || copy.attempts == 0 {
                continue;
            }
            // A "no" stops the suggestion; linking by hand stays possible.
            let list = if !refused.contains(key) && looks_like_copy(&level.name, copy.source_id, &copy.name) { &mut suggestions } else { &mut others };
            list.push(copy.clone());
        }
        suggestions.sort_by_key(|c| std::cmp::Reverse(c.attempts));
        others.sort_by_key(|c| std::cmp::Reverse(c.attempts));

        let own_stats = known.get(&own).map(|(c, _)| c.clone()).unwrap_or_default();
        let played_ms = own_stats.played_ms + copies.iter().map(|c| c.played_ms).sum::<i64>();
        let counted = own_stats.attempts + copies.iter().map(|c| c.attempts).sum::<i64>();
        copies.sort_by_key(|c| (std::cmp::Reverse(c.attempts), c.source_id, c.name.clone()));
        Ok(GdLevelStats {
            attempts: (counted > 0 || fix != 0).then(|| (counted + fix).max(0)),
            known: true,
            corrected: fix != 0,
            played_ms,
            merge_starts,
            copies,
            suggestions,
            others,
        })
    }

    pub fn set_gd_merge_starts(&self, level_id: i64, on: bool) -> Result<()> {
        self.conn().execute("UPDATE gd_levels SET merge_starts = ?2 WHERE level_id = ?1", params![level_id, on])?;
        Ok(())
    }

    pub fn set_gd_copy(&self, level_id: i64, copy: &GdCopy, linked: bool) -> Result<()> {
        let source = copy.source_id.max(0);
        let (name, creator) = if source > 0 { ("", "") } else { (copy.name.as_str(), copy.creator.as_str()) };
        // A total corrected by hand may or may not have had this copy in it.
        self.conn().execute("UPDATE gd_levels SET attempts_fix = 0 WHERE level_id = ?1", [level_id])?;
        if !linked {
            self.restore_gd_copy(level_id, source, name)?;
            let conn = self.conn();
            conn.execute(
                "DELETE FROM gd_aliases WHERE target_id = ?1 AND source_id = ?2 AND name = ?3",
                params![level_id, source, name],
            )?;
            conn.execute(
                "INSERT OR REPLACE INTO gd_not_copies (source_id, name, target_id) VALUES (?1, ?2, ?3)",
                params![source, name, level_id],
            )?;
            return Ok(());
        }
        // The copy may have clips, under its own level in the library.
        let (level, clips) = {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            let Some(level) = level_row(&tx, level_id)? else { return Ok(()) };
            tx.execute(
                "DELETE FROM gd_not_copies WHERE source_id = ?1 AND name = ?2 AND target_id = ?3",
                params![source, name, level_id],
            )?;
            let own: Option<i64> = if source > 0 {
                Some(source)
            } else {
                tx.query_row(
                    "SELECT level_id FROM gd_levels WHERE level_id < 0 AND level_name = ?1 COLLATE NOCASE
                     AND creator != '' ORDER BY creator = ?2 COLLATE NOCASE DESC",
                    [name, creator],
                    |r| r.get(0),
                )
                .optional()?
            };
            let clips = tx
                .prepare("SELECT clip_id FROM gd_runs WHERE level_id = ?1 AND level_id != ?2")?
                .query_map(params![own, level_id], |r| r.get(0))?
                .collect::<rusqlite::Result<Vec<i64>>>()?;
            tx.commit()?;
            (level, clips)
        };
        if !clips.is_empty() {
            self.set_gd_level(&clips, &level, true)?;
        }
        // Also under the game's own name for it, which the mod will report.
        self.conn().execute(
            "INSERT OR REPLACE INTO gd_aliases (source_id, name, creator, target_id) VALUES (?1, ?2, ?3, ?4)",
            params![source, name, creator, level_id],
        )?;
        Ok(())
    }

    pub fn set_gd_attempts(&self, level_id: i64, total: Option<i64>, save: &[SaveLevel]) -> Result<()> {
        // Against an unreadable save the difference would be the whole total.
        if total.is_some() && save.is_empty() {
            return Err(crate::Error::GdProgress("Geometry Dash's save can't be read right now. Try again.".into()));
        }
        let fix = match total {
            Some(total) => {
                self.set_gd_attempts(level_id, None, save)?;
                total.max(0) - self.gd_level_stats(level_id, save)?.attempts.unwrap_or(0)
            }
            None => 0,
        };
        self.conn().execute("UPDATE gd_levels SET attempts_fix = ?2 WHERE level_id = ?1", params![level_id, fix])?;
        Ok(())
    }
}

fn unconfirmed(level: &GdLevel) -> bool {
    level.level_id < 0 && level.creator.is_empty()
}

fn fill(copy: &mut GdCopy, id: i64, name: &str, creator: &str) {
    copy.source_id = id.max(0);
    if copy.name.is_empty() {
        copy.name = name.to_string();
    }
    if copy.creator.is_empty() {
        copy.creator = creator.to_string();
    }
}

pub(crate) fn looks_like_copy(level_name: &str, copy_id: i64, copy_name: &str) -> bool {
    let words = |name: &str| -> Vec<String> {
        name.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
    };
    let (wanted, theirs) = (words(level_name), words(copy_name));
    !wanted.is_empty()
        && theirs.windows(wanted.len()).any(|w| w == wanted)
        && (theirs.len() > wanted.len() || copy_id == 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saved(id: i64, name: &str, attempts: i64, original: i64) -> SaveLevel {
        SaveLevel { id, name: name.into(), attempts, original, ..Default::default() }
    }

    #[test]
    fn copies_add_up_once_and_stay_as_chosen() {
        let dir = std::env::temp_dir().join(format!("newbest-gd-stats-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let library = Library::open(&dir.join("test.db"), &dir.join("thumbs")).unwrap();
        let level = GdLevel {
            level_id: 10,
            name: "Frozen Cave".into(),
            creator: "x".into(),
            stars: 10,
            length: 3,
            difficulty: String::new(),
            challenge: false,
            aredl_rank: None,
        };
        library.set_gd_progress(&level, 50, None).unwrap();
        let save = [
            saved(10, "Frozen Cave", 100, 0),
            saved(10, "Frozen Cave", 90, 0),
            saved(11, "FC test", 20, 10),
            saved(12, "Frozen Cave Startpos", 5, 0),
            saved(0, "frozen cave sp", 3, 0),
            saved(13, "Frozen Cave", 1000, 0),
            saved(14, "Frozen Caves", 9, 0),
            saved(15, "SP Frozen Cave", 0, 0),
        ];
        let stats = library.gd_level_stats(10, &save).unwrap();
        assert_eq!(stats.attempts, Some(120));
        assert!(stats.copies.len() == 1 && stats.copies[0].by_game);
        // Not the unrelated level of the same name, part of a word, or one never
        // played; the first two can still be picked by hand.
        let ids = |list: &[GdCopy]| list.iter().map(|c| c.source_id).collect::<Vec<_>>();
        assert_eq!(ids(&stats.suggestions), [12, 0]);
        assert_eq!(ids(&stats.others), [13, 14]);
        // A "no" is remembered.
        library.set_gd_copy(10, &stats.suggestions[0], false).unwrap();
        assert_eq!(ids(&library.gd_level_stats(10, &save).unwrap().suggestions), [0]);

        for copy in &stats.suggestions {
            library.set_gd_copy(10, copy, true).unwrap();
        }
        assert_eq!(library.gd_level_stats(10, &save).unwrap().attempts, Some(128));
        library.set_gd_copy(10, &stats.copies[0], false).unwrap();
        assert_eq!(library.gd_level_stats(10, &save).unwrap().attempts, Some(108));

        library.set_gd_attempts(10, Some(500), &save).unwrap();
        let mut later = save.to_vec();
        later[0].attempts = 101;
        assert_eq!(library.gd_level_stats(10, &later).unwrap().attempts, Some(501));
        library.set_gd_attempts(10, None, &save).unwrap();

        // Playtime is counted once however often the log is read.
        let log = dir.join("log.jsonl");
        let line = |at: i64, id: i64, attempts: i64| {
            format!(r#"{{"type":"played","level_id":{id},"level_name":"Frozen Cave Startpos","ms":1000,"attempts":{attempts},"at_ms":{at}}}"#) + "\n"
        };
        std::fs::write(&log, line(1, 10, 130) + &line(2, 12, 7)).unwrap();
        library.read_gd_log(&log).unwrap();
        library.read_gd_log(&log).unwrap();
        let stats = library.gd_level_stats(10, &save).unwrap();
        assert_eq!((stats.played_ms, stats.attempts), (2000, Some(130 + 7 + 3)));
        // The level list counts each level the same way.
        assert_eq!(library.gd_attempts(&save).unwrap().get(&10), Some(&(130 + 7 + 3)));
        std::fs::write(&log, line(2, 12, 7)).unwrap();
        library.read_gd_log(&log).unwrap();
        assert_eq!(library.gd_level_stats(10, &save).unwrap().played_ms, 2000);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
