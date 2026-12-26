//! Links start position copies to their level by name, so the original need not
//! be saved in the game. Only when exactly one started level (on the list, in
//! any tab) fits and nothing speaks against it; anything doubtful is left to be
//! suggested on the level's page. Each pair is compared once.
//!
//! A copy the game itself names the original of already counts as that level,
//! so its clips are filed there too.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, OptionalExtension};

use crate::gd_stats::{Copies, GdCopy, Key, SaveLevel};
use crate::library::{upsert_gd_level, GdLevel, GdLevelSummary, Library};
use crate::Result;

/// The longest name the game keeps.
const MAX_NAME: usize = 20;

/// A copy's name read as the names it may be a copy of.
#[derive(Debug, Default)]
struct Name {
    /// Words run together, so spaces and capitals don't count.
    whole: String,
    /// Without "copy", "startpos" and the like (and then a trailing number).
    stripped: Option<String>,
}

fn words(name: &str) -> Vec<String> {
    name.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect()
}

/// `name` without what people add to a copy's name, and whether it had any.
/// A number alone is only dropped from a level of this PC (`local`): online,
/// "Name 2" is usually another level.
fn read_name(name: &str, local: bool) -> Name {
    let all = words(name);
    let marker = |word: &str| {
        let word = word.trim_end_matches(|c: char| c.is_ascii_digit());
        matches!(word, "copy" | "sp" | "startpos" | "startposes" | "startposition" | "startpositions")
    };
    let mut kept = Vec::new();
    let mut i = 0;
    while i < all.len() {
        if all[i] == "start" && all.get(i + 1).is_some_and(|w| ["pos", "position", "positions"].contains(&w.as_str())) {
            i += 2;
        } else {
            if !marker(&all[i]) {
                kept.push(all[i].clone());
            }
            i += 1;
        }
    }
    // The game stops a name at 20 characters: "Broken Signal StartP".
    if name.chars().count() >= MAX_NAME && kept.len() > 1 {
        let cut = kept.last().is_some_and(|w| "startpos".starts_with(w.as_str()) || "copy".starts_with(w.as_str()));
        if cut {
            kept.pop();
        }
    }
    let marked = kept.len() < all.len();
    let mut short = kept.concat();
    // Written onto the name: "Rustcopy", "Ruststartpos".
    let glued = ["startpos", "copy"].iter().find_map(|end| short.strip_suffix(end).map(str::to_string));
    if let Some(rest) = &glued {
        short = rest.clone();
    }
    if marked || glued.is_some() || local {
        while kept.len() > 1 && kept.last().is_some_and(|w| w.bytes().all(|b| b.is_ascii_digit())) {
            let number = kept.pop().unwrap_or_default();
            short.truncate(short.len().saturating_sub(number.len()));
        }
    }
    let whole = all.concat();
    // An online level with the very same name is a different level.
    let stripped = (!short.is_empty() && (short != whole || local)).then_some(short);
    Name { whole, stripped }
}

impl Name {
    /// Whether this is a copy's name for the level `level`, run together.
    fn fits(&self, level: &str, local: bool) -> bool {
        self.stripped.as_deref() == Some(level) || (local && self.whole == level)
    }
}

/// Both known and not the same.
fn differ(a: Option<i64>, b: Option<i64>) -> bool {
    matches!((a, b), (Some(a), Some(b)) if a != b)
}

impl Library {
    /// Move the clips of copies the game names to their level. Once per copy:
    /// clips put back by hand afterwards stay there.
    fn file_gd_game_copies(&self, save: &[SaveLevel]) -> Result<Vec<String>> {
        let found = {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            let Copies { known, links, .. } = Copies::load(&tx, save)?;
            let refused: HashSet<Key> = tx
                .prepare("SELECT source_id, name FROM gd_not_copies")?
                .query_map([], |r| Ok(Key::of(r.get(0)?, &r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            // Levels with clips, and whether something marks them as levels of
            // their own (rated, beaten from 0, or filled in by hand).
            let clipped: HashMap<Key, bool> = tx
                .prepare(
                    "SELECT l.level_id, l.level_name,
                        l.stars > 0 OR l.challenge != 0 OR l.own_best IS NOT NULL OR l.rating IS NOT NULL
                        OR l.youtube != '' OR l.thoughts != ''
                        OR EXISTS (SELECT 1 FROM gd_level_videos v WHERE v.level_id = l.level_id)
                        OR EXISTS (SELECT 1 FROM gd_runs r WHERE r.level_id = l.level_id AND r.result = 'completed'
                                   AND r.practice = 0 AND r.start_pos = 0 AND r.noclip = 0 AND COALESCE(r.start_percent, 0) = 0)
                     FROM gd_levels l WHERE EXISTS (SELECT 1 FROM gd_runs r WHERE r.level_id = l.level_id)",
                )?
                .query_map([], |r| Ok((Key::of(r.get(0)?, &r.get::<_, String>(1)?), r.get::<_, bool>(2)?)))?
                .collect::<rusqlite::Result<_>>()?;

            let mut found = Vec::new();
            for (key, (copy, original)) in &known {
                if *original <= 0 || links.contains_key(key) || refused.contains(key) || clipped.get(key) != Some(&false) {
                    continue;
                }
                let mark = match key {
                    Key::Online(id) => (*id, "game".to_string()),
                    Key::Local(name) => (0, format!("game:{name}")),
                };
                let done: bool = tx.query_row(
                    "SELECT EXISTS (SELECT 1 FROM gd_name_checks WHERE level = 0 AND id = ?1 AND name = ?2)",
                    params![mark.0, mark.1],
                    |r| r.get(0),
                )?;
                // Copies of copies go to the first of them: up to one linked
                // elsewhere by hand, or one that is a level of its own.
                let mut id = *original;
                for _ in 0..8 {
                    let up = Key::Online(id);
                    if let Some(&target) = links.get(&up) {
                        id = target;
                        break;
                    }
                    match known.get(&up) {
                        Some((_, next)) if *next > 0 && !refused.contains(&up) && clipped.get(&up) != Some(&true) => id = *next,
                        _ => break,
                    }
                }
                if done || Key::Online(id) == *key {
                    continue;
                }
                let removed: Option<bool> = tx
                    .query_row("SELECT removed FROM gd_levels WHERE level_id = ?1", [id], |r| r.get(0))
                    .optional()?;
                match removed {
                    // Taken off the list: its clips would vanish with it.
                    Some(true) => continue,
                    Some(false) => {}
                    // Only the copy was ever clipped: the level comes from the save.
                    None => {
                        let Some(s) = save.iter().find(|s| s.id == id && !s.name.is_empty()) else { continue };
                        let level = GdLevel {
                            level_id: id,
                            name: s.name.clone(),
                            creator: s.creator.clone(),
                            stars: 0,
                            length: s.length.unwrap_or(0),
                            difficulty: String::new(),
                            challenge: false,
                            aredl_rank: None,
                        };
                        upsert_gd_level(&tx, &level, 0)?;
                    }
                }
                // A total corrected by hand stays: the game already counted this copy.
                let (level, fix): (String, i64) = tx.query_row(
                    "SELECT level_name, attempts_fix FROM gd_levels WHERE level_id = ?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                found.push((id, level, fix, mark, GdCopy { by_game: false, ..copy.clone() }));
            }
            tx.commit()?;
            found
        };

        let mut made = Vec::new();
        for (id, level, fix, mark, copy) in found {
            self.set_gd_copy(id, &copy, true)?;
            let conn = self.conn();
            conn.execute("UPDATE gd_levels SET attempts_fix = ?2 WHERE level_id = ?1", params![id, fix])?;
            conn.execute("INSERT OR IGNORE INTO gd_name_checks (level, id, name) VALUES (0, ?1, ?2)", params![mark.0, mark.1])?;
            let which = if copy.source_id > 0 { format!("ID {}", copy.source_id) } else { "on this PC".into() };
            made.push(format!("{} ({which}) -> {level} ({id})", copy.name));
        }
        Ok(made)
    }

    /// Link the copies the game names, then those that only one level's name
    /// fits. Gives a line for each link made. Moves clips between levels in the
    /// library; unlinking a copy puts them back.
    pub fn link_gd_copies_by_name(&self, save: &[SaveLevel]) -> Result<Vec<String>> {
        // Without the save there is nothing to speak against a link.
        if save.is_empty() {
            return Ok(Vec::new());
        }
        let mut made = self.file_gd_game_copies(save)?;
        let levels = self.gd_overview()?.levels;
        let tracked: Vec<&GdLevelSummary> = levels
            .iter()
            .filter(|l| !l.level.challenge)
            // Known by name only could be any level of that name.
            .filter(|l| l.level.level_id > 0 || !l.level.creator.is_empty())
            .collect();
        let online: HashSet<String> =
            tracked.iter().filter(|l| l.level.level_id > 0).map(|l| words(&l.level.name).concat()).collect();
        // A level of this PC, or an unrated one named like a copy, is no original.
        let targets: Vec<(&GdLevelSummary, String)> = tracked
            .iter()
            .map(|&l| (l, words(&l.level.name).concat()))
            .filter(|(l, name)| {
                let level = &l.level;
                if level.level_id < 0 {
                    return !online.contains(name) && read_name(&level.name, false).stripped.is_none();
                }
                level.stars > 0 || read_name(&level.name, false).stripped.is_none()
            })
            .collect();

        let found = {
            let mut conn = self.conn();
            let tx = conn.transaction()?;
            let Copies { known, links, .. } = Copies::load(&tx, save)?;
            let seen: HashSet<(bool, i64, String)> = tx
                .prepare("SELECT level, id, name FROM gd_name_checks")?
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .collect::<rusqlite::Result<_>>()?;
            let refused: HashSet<Key> = tx
                .prepare("SELECT source_id, name FROM gd_not_copies")?
                .query_map([], |r| Ok(Key::of(r.get(0)?, &r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            // Levels with a total set by hand: linking would reset it.
            let fixed: HashSet<i64> = tx
                .prepare("SELECT level_id FROM gd_levels WHERE attempts_fix != 0")?
                .query_map([], |r| r.get(0))?
                .collect::<rusqlite::Result<_>>()?;
            // What speaks for a level itself, rather than a copy of one.
            let own: HashMap<Key, bool> = tx
                .prepare(
                    "SELECT l.level_id, l.level_name,
                        l.stars > 0 OR l.own_best IS NOT NULL OR l.rating IS NOT NULL OR l.youtube != '' OR l.thoughts != ''
                        OR l.level_favorite != 0 OR l.working IS NOT NULL
                        OR EXISTS (SELECT 1 FROM gd_todo t WHERE t.level_id = l.level_id)
                        OR EXISTS (SELECT 1 FROM gd_level_videos v WHERE v.level_id = l.level_id)
                        OR EXISTS (SELECT 1 FROM gd_aliases a WHERE a.target_id = l.level_id)
                        OR EXISTS (SELECT 1 FROM gd_runs r WHERE r.level_id = l.level_id AND r.result = 'completed'
                                   AND r.practice = 0 AND r.start_pos = 0 AND r.noclip = 0 AND COALESCE(r.start_percent, 0) = 0)
                     FROM gd_levels l",
                )?
                .query_map([], |r| Ok((Key::of(r.get(0)?, &r.get::<_, String>(1)?), r.get::<_, bool>(2)?)))?
                .collect::<rusqlite::Result<_>>()?;
            let played: HashSet<Key> = tx
                .prepare(
                    "SELECT l.level_id, l.level_name FROM gd_levels l
                     WHERE EXISTS (SELECT 1 FROM gd_runs r WHERE r.level_id = l.level_id)",
                )?
                .query_map([], |r| Ok(Key::of(r.get(0)?, &r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            let saved = |id: i64| save.iter().filter(move |s| id > 0 && s.id == id);

            let mut found = Vec::new();
            let mut checked = Vec::new();
            for (key, (copy, original)) in &known {
                if copy.name.is_empty() || (copy.attempts == 0 && !played.contains(key)) {
                    continue;
                }
                if links.contains_key(key) || refused.contains(key) {
                    continue;
                }
                let local = copy.source_id == 0;
                let name = read_name(&copy.name, local);
                let row = match key {
                    Key::Online(id) => (false, *id, String::new()),
                    Key::Local(name) => (false, 0, name.clone()),
                };
                let fits: Vec<_> = targets
                    .iter()
                    .filter(|(l, level)| name.fits(level, local) && Key::of(l.level.level_id, &l.level.name) != *key)
                    .collect();
                let new = !seen.contains(&row) || fits.iter().any(|(l, _)| !seen.contains(&(true, l.level.level_id, String::new())));
                checked.push(row);
                let [(target, _)] = fits[..] else { continue };
                let id = target.level.level_id;
                if !new || fixed.contains(&id) || own.get(key) == Some(&true) {
                    continue;
                }
                // Already counted with a level: the game names it as the
                // original, directly or through another copy.
                let chain = std::iter::successors(Some(*original), |id| known.get(&Key::Online(*id)).map(|(_, o)| *o));
                if chain.take(8).take_while(|&up| up > 0).any(|up| own.contains_key(&Key::Online(up))) {
                    continue;
                }
                // The game naming another level as the original speaks against it.
                if *original > 0 {
                    let other = known.get(&Key::Online(*original)).map(|(c, _)| c.name.as_str()).unwrap_or_default();
                    if !other.is_empty() && !read_name(other, true).fits(&words(&target.level.name).concat(), true) {
                        continue;
                    }
                }
                let theirs = save.iter().filter(|s| Key::of(s.id, &s.name) == *key);
                let length = Some(target.level.length).filter(|&n| n > 0);
                if theirs.clone().any(|c| {
                    differ(c.length, length)
                        || saved(id).any(|t| differ(c.length, t.length) || differ(c.song, t.song))
                }) {
                    continue;
                }
                found.push((id, target.level.name.clone(), GdCopy { by_game: false, ..copy.clone() }));
            }
            checked.extend(targets.iter().map(|(l, _)| (true, l.level.level_id, String::new())));
            for (level, id, name) in checked {
                if !seen.contains(&(level, id, name.clone())) {
                    tx.execute("INSERT INTO gd_name_checks (level, id, name) VALUES (?1, ?2, ?3)", params![level, id, name])?;
                }
            }
            tx.commit()?;
            found
        };

        for (id, level, copy) in found {
            self.set_gd_copy(id, &copy, true)?;
            let which = if copy.source_id > 0 { format!("ID {}", copy.source_id) } else { "on this PC".into() };
            made.push(format!("{} ({which}) -> {level} ({id})", copy.name));
        }
        Ok(made)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copy_names_fit_only_their_level() {
        let fits = |copy: &str, local: bool| read_name(copy, local).fits("sonicwave", local);
        for copy in ["SonicWave copy", "sonic wave StartPos 2", "SP Sonic Wave", "Sonic Wave start pos", "sonicwavecopy"] {
            assert!(fits(copy, false), "{copy}");
        }
        assert!(fits("Sonic Wave", true) && fits("Sonic Wave 3", true));
        for copy in ["Sonic Wave", "Sonic Wave 2", "Sonic Wave Rebirth", "Sonic Waves copy"] {
            assert!(!fits(copy, false), "{copy}");
        }
        assert!(read_name("Rust 2", true).fits("rust2", true));
        assert!(read_name("Broken Signal StartP", false).fits("brokensignal", false));
        assert!(read_name("BRITNEY NO SCLEARS S", false).fits("britneynosclears", false));
    }

    #[test]
    fn links_once_and_never_again_after_unlinking() {
        let dir = std::env::temp_dir().join(format!("newbest-name-links-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let library = Library::open(&dir.join("test.db"), &dir.join("thumbs")).unwrap();
        let level = |level_id, name: &str| GdLevel {
            level_id,
            name: name.into(),
            creator: "x".into(),
            stars: 10,
            length: 3,
            difficulty: String::new(),
            challenge: false,
            aredl_rank: None,
        };
        library.set_gd_progress(&level(10, "Frozen Cave"), 50, None).unwrap();
        library.set_gd_progress(&level(20, "Rust"), 100, None).unwrap();
        library.set_gd_progress(&level(21, "Rust"), 100, None).unwrap();
        let saved = |id, name: &str, length| SaveLevel { id, name: name.into(), attempts: 5, length, ..Default::default() };
        let save = [
            saved(0, "frozen cave sp", None),
            saved(31, "Frozen Cave copy", Some(1)),
            saved(0, "Rust", None),
            // The game already says what this one copies.
            SaveLevel { original: 20, ..saved(0, "Frozen Cave 2", None) },
        ];
        let links = library.link_gd_copies_by_name(&save).unwrap();
        // Not the one of another length, nor the name two levels share.
        assert_eq!(links, ["frozen cave sp (on this PC) -> Frozen Cave (10)"]);
        let stats = library.gd_level_stats(10, &save).unwrap();
        assert!(stats.copies.len() == 1 && stats.attempts == Some(5));
        assert!(library.link_gd_copies_by_name(&save).unwrap().is_empty());
        library.set_gd_copy(10, &stats.copies[0], false).unwrap();
        library.conn().execute("DELETE FROM gd_name_checks", []).unwrap();
        assert!(library.link_gd_copies_by_name(&save).unwrap().is_empty());
    }

    #[test]
    fn clips_of_a_copy_the_game_names_move_to_its_level() {
        let dir = std::env::temp_dir().join(format!("newbest-gd-gamecopy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let library = Library::open(&dir.join("test.db"), &dir.join("thumbs")).unwrap();
        let clip = |path: &str| {
            let conn = library.conn();
            conn.execute(
                "INSERT INTO clips (path, file_name, title, size_bytes, file_mtime_ms, created_at_ms, imported_at_ms,
                    duration_ms, width, height, fps_num, fps_den, video_codec, container, audio_tracks, status)
                 VALUES (?1, 'a.mp4', 'a', 1, 0, 0, 0, 1000, 1920, 1080, 60, 1, 'h264', 'mp4', 1, 'ok')",
                [path],
            )
            .unwrap();
            conn.last_insert_rowid()
        };
        let level = |level_id, stars| GdLevel {
            level_id,
            name: "Shukketsu".into(),
            creator: "x".into(),
            stars,
            length: 3,
            difficulty: String::new(),
            challenge: false,
            aredl_rank: None,
        };
        let run = crate::library::GdRun {
            level: level(31, 0),
            attempt: Some(1),
            start_percent: Some(56),
            end_percent: Some(100),
            practice: false,
            start_pos: true,
            result: Some("completed".into()),
            new_best: false,
            noclip: false,
            by_hand: false,
        };
        // A fresh library: the copy is all that was clipped, and the level
        // itself is only in the game's save. The copy has the very same name,
        // so names alone never link it.
        let first = clip("a.mp4");
        library.set_gd_run(first, &run, 1).unwrap();
        let save = [
            SaveLevel { id: 10, name: "Shukketsu".into(), creator: "x".into(), attempts: 9, ..Default::default() },
            SaveLevel { id: 31, name: "Shukketsu".into(), attempts: 5, original: 10, ..Default::default() },
        ];
        assert_eq!(library.link_gd_copies_by_name(&save).unwrap().len(), 1);
        let cards = |library: &Library| {
            library.gd_overview().unwrap().levels.iter().map(|l| (l.level.level_id, l.clips)).collect::<Vec<_>>()
        };
        assert_eq!(cards(&library), [(10, 1)]);
        assert_eq!(library.set_gd_run(clip("b.mp4"), &run, 2).unwrap().level_id, 10);
        assert!(library.link_gd_copies_by_name(&save).unwrap().is_empty());

        // Unlinked, the clips go back and stay there.
        let copy = library.gd_level_stats(10, &save).unwrap().copies.remove(0);
        library.set_gd_copy(10, &copy, false).unwrap();
        assert!(library.link_gd_copies_by_name(&save).unwrap().is_empty());
        assert_eq!(cards(&library), [(31, 2)]);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
