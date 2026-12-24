//! What you want to beat next, and your own rating and video of a level.

use std::collections::HashSet;
use std::sync::Arc;

use rusqlite::params;

use crate::gd_import::known_levels;
use crate::library::{forget_unused_level, set_removed, upsert_gd_level, GdLevel, GdLevelSummary, GdOverview, Library};
use crate::{Error, Result};

impl GdLevelSummary {
    pub fn beaten(&self) -> bool {
        self.completions > 0 || self.best_percent == Some(100)
    }
}

impl GdOverview {
    /// Beaten in the game counts too, even with no clip or entry of it.
    /// `read` gives the levels the game's save shows as beaten.
    pub fn leave_out_beaten(&mut self, read: impl FnOnce() -> Arc<HashSet<i64>>) {
        if !self.todo.is_empty() {
            let beaten = read();
            self.todo.retain(|l| !beaten.contains(&l.level.level_id));
        }
    }
}

fn refuse(why: &str) -> Error {
    Error::GdProgress(why.into())
}

/// The most that is kept of a level's thoughts: what fits a video description.
const MAX_THOUGHTS_CHARS: usize = 5000;

/// The address if it is an https YouTube one, the only kind ever opened.
pub fn youtube_url(text: &str) -> Option<&str> {
    let text = text.trim();
    let rest = text.strip_prefix("https://")?;
    if text.len() > 200 || !text.bytes().all(|b| b.is_ascii_graphic() && b != b'\\') {
        return None;
    }
    let (host, path) = rest.split_once('/')?;
    let youtube = ["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"];
    (youtube.iter().any(|h| host.eq_ignore_ascii_case(h)) && !path.is_empty()).then_some(text)
}

impl Library {
    /// The levels to offer for the to-beat list: known, not beaten, not listed.
    /// On the levels side only rated ones; challenges are mostly unrated.
    pub fn gd_todo_choices(&self, saved: Vec<GdLevel>, beaten_in_game: &HashSet<i64>, challenges: bool) -> Result<Vec<GdLevel>> {
        let overview = self.gd_overview()?;
        let mut taken: HashSet<i64> = beaten_in_game.clone();
        taken.extend(overview.todo.iter().map(|l| l.level.level_id));
        taken.extend(overview.levels.iter().chain(&overview.others).filter(|l| l.beaten()).map(|l| l.level.level_id));
        let mut choices = known_levels(self.gd_levels()?, saved);
        // Listed once, as known, even when the demon list has it too.
        let known: HashSet<i64> = choices.iter().map(|l| l.level_id).collect();
        choices.retain(|l| {
            l.level_id > 0 && !taken.contains(&l.level_id) && l.challenge == challenges && (challenges || l.stars > 0)
        });
        choices.sort_by_cached_key(|l| (l.stars == 0, l.name.to_lowercase()));
        if !challenges {
            choices.extend(self.demon_list()?.into_iter().filter(|l| !known.contains(&l.level_id) && !taken.contains(&l.level_id)));
        }
        Ok(choices)
    }

    /// The saved extreme demon list, hardest first, ones without a rank last.
    /// A level also ranked for two players is listed once, as played alone.
    fn demon_list(&self) -> Result<Vec<GdLevel>> {
        let conn = self.conn();
        let mut stmt = conn.prepare("SELECT level_id, name, rank FROM aredl_ranks WHERE name <> '' ORDER BY two_player")?;
        let rows = stmt.query_map([], |row| {
            let name: String = row.get(1)?;
            Ok(GdLevel {
                level_id: row.get(0)?,
                name: name.strip_suffix(" (Solo)").unwrap_or(&name).to_string(),
                creator: String::new(),
                stars: 10,
                length: 0,
                difficulty: "Extreme Demon".into(),
                challenge: false,
                aredl_rank: row.get(2)?,
            })
        })?;
        let mut levels = rows.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut seen = HashSet::new();
        levels.retain(|l| seen.insert(l.level_id));
        levels.sort_by_key(|l| (l.aredl_rank.is_none(), l.aredl_rank));
        Ok(levels)
    }

    /// Drop unrated levels nothing is kept about any more, such as one whose
    /// clips were all deleted. Rated ones stay, to be offered by name.
    pub fn forget_unrated_leftovers(&self) -> Result<()> {
        self.conn().execute(
            "DELETE FROM gd_levels WHERE stars = 0 AND difficulty LIKE 'Unrated%'
                AND own_best IS NULL AND own_ms IS NULL AND rating IS NULL AND youtube = '' AND thoughts = '' AND level_favorite = 0
                AND working IS NULL AND beaten_date IS NULL AND attempts_fix = 0 AND removed = 0
                AND level_id NOT IN (SELECT level_id FROM gd_runs)
                AND level_id NOT IN (SELECT level_id FROM gd_todo)
                AND level_id NOT IN (SELECT level_id FROM gd_level_videos)
                AND level_id NOT IN (SELECT target_id FROM gd_aliases)
                AND level_id NOT IN (SELECT source_id FROM gd_aliases)
                AND level_id NOT IN (SELECT target_id FROM gd_moved)
                AND level_id NOT IN (SELECT source_id FROM gd_moved)",
            [],
        )?;
        Ok(())
    }

    /// Put a level at the end of the to-beat list, adding the level if needed.
    pub fn add_gd_todo(&self, level: &GdLevel, beaten_in_game: &HashSet<i64>) -> Result<()> {
        if level.level_id <= 0 {
            return Err(refuse("Only a confirmed level can be listed."));
        }
        if beaten_in_game.contains(&level.level_id)
            || {
                let overview = self.gd_overview()?;
                overview.levels.iter().chain(&overview.others).any(|l| l.level.level_id == level.level_id && l.beaten())
            } {
            return Err(refuse("Already completed."));
        }
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        upsert_gd_level(&tx, level, 0)?;
        tx.execute(
            "INSERT OR IGNORE INTO gd_todo (source, level_id, position)
             VALUES ('', ?1, (SELECT COALESCE(MAX(position), 0) + 1 FROM gd_todo))",
            [level.level_id],
        )?;
        set_removed(&tx, level.level_id, false)?;
        tx.commit()?;
        Ok(())
    }

    pub fn remove_gd_todo(&self, level_id: i64) -> Result<()> {
        let conn = self.conn();
        conn.execute("DELETE FROM gd_todo WHERE level_id = ?1", [level_id])?;
        forget_unused_level(&conn, level_id)
    }

    /// Save the order the list was dragged into.
    pub fn order_gd_todo(&self, level_ids: &[i64]) -> Result<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        for (position, id) in level_ids.iter().enumerate() {
            tx.execute("UPDATE gd_todo SET position = ?2 WHERE level_id = ?1", params![id, position as i64])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Rate how much you enjoyed a level, 1 to 10; None clears it.
    pub fn set_gd_rating(&self, level_id: i64, rating: Option<i64>) -> Result<()> {
        if rating.is_some_and(|r| !(1..=10).contains(&r)) {
            return Err(refuse("A rating is 1 to 10."));
        }
        let conn = self.conn();
        conn.execute("UPDATE gd_levels SET rating = ?2 WHERE level_id = ?1", params![level_id, rating])?;
        forget_unused_level(&conn, level_id)
    }

    /// Keep what you wrote about a level, as typed; only blank space is nothing.
    pub fn set_gd_thoughts(&self, level_id: i64, text: &str) -> Result<()> {
        let text: String = if text.trim().is_empty() { String::new() } else { text.chars().take(MAX_THOUGHTS_CHARS).collect() };
        let conn = self.conn();
        conn.execute("UPDATE gd_levels SET thoughts = ?2 WHERE level_id = ?1", params![level_id, text])?;
        forget_unused_level(&conn, level_id)
    }

    /// Link your video of a level; empty takes the link away.
    pub fn set_gd_youtube(&self, level_id: i64, url: &str) -> Result<()> {
        let url = match url.trim() {
            "" => "",
            url => youtube_url(url).ok_or_else(|| refuse("Only https youtube.com or youtu.be links."))?,
        };
        let conn = self.conn();
        conn.execute("UPDATE gd_levels SET youtube = ?2 WHERE level_id = ?1", params![level_id, url])?;
        forget_unused_level(&conn, level_id)
    }

    /// The video linked to a level, checked again before it is opened.
    pub fn gd_youtube(&self, level_id: i64) -> Result<String> {
        let url: String =
            self.conn().query_row("SELECT youtube FROM gd_levels WHERE level_id = ?1", [level_id], |r| r.get(0))?;
        youtube_url(&url).map(str::to_owned).ok_or_else(|| refuse("No YouTube link."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn level(level_id: i64) -> GdLevel {
        GdLevel { level_id, name: format!("L{level_id}"), creator: "c".into(), stars: 0, length: 0, difficulty: String::new(), challenge: false, aredl_rank: None }
    }

    fn test_library(name: &str) -> (std::path::PathBuf, Library) {
        let root = std::env::temp_dir().join(format!("clipdeck-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
        (root, library)
    }

    #[test]
    fn to_beat_list_keeps_its_order_and_drops_beaten_levels() {
        let (root, library) = test_library("gdtodo");
        let none = HashSet::new();
        for id in [1, 2, 3] {
            library.add_gd_todo(&level(id), &none).unwrap();
        }
        library.add_gd_todo(&level(1), &none).unwrap();
        let listed = || library.gd_overview().unwrap().todo.iter().map(|l| l.level.level_id).collect::<Vec<_>>();
        assert_eq!(listed(), [1, 2, 3]);
        assert!(library.gd_overview().unwrap().levels.is_empty());
        library.order_gd_todo(&[3, 1, 2]).unwrap();
        assert_eq!(listed(), [3, 1, 2]);

        library.set_gd_progress(&level(1), 100, None).unwrap();
        assert_eq!(listed(), [3, 2]);
        assert!(library.add_gd_todo(&level(1), &none).is_err());
        assert!(library.add_gd_todo(&level(9), &HashSet::from([9])).is_err());

        library.set_gd_rating(2, Some(7)).unwrap();
        assert!(library.set_gd_rating(2, Some(11)).is_err());
        library.set_gd_youtube(2, " https://youtu.be/abc ").unwrap();
        library.set_gd_thoughts(2, "Fun.\nHard end.").unwrap();
        let second = library.gd_overview().unwrap().todo.pop().unwrap();
        assert_eq!((second.rating, second.youtube.as_str()), (Some(7), "https://youtu.be/abc"));
        assert_eq!(second.thoughts, "Fun.\nHard end.");
        // Removed from the list, what you said about it is kept.
        library.remove_gd_todo(2).unwrap();
        assert_eq!(listed(), [3]);
        assert_eq!(library.gd_youtube(2).unwrap(), "https://youtu.be/abc");
        assert!(library.gd_overview().unwrap().others.iter().any(|l| l.level.level_id == 2));
        // With nothing left to remember, the level is forgotten.
        library.remove_gd_todo(3).unwrap();
        assert!(library.gd_levels().unwrap().iter().all(|l| l.level_id != 3));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn only_rated_or_used_levels_are_kept_and_offered() {
        let (root, library) = test_library("choices");
        let level = |id: i64, stars: i64| GdLevel {
            level_id: id,
            name: format!("L{id}"),
            creator: "c".into(),
            stars,
            length: 0,
            difficulty: if stars > 0 { "Insane".into() } else { "Unrated Insane".into() },
            challenge: false,
            aredl_rank: None,
        };
        // A favorite is kept, unrated and unused as it may be.
        let tidy = |id| library.conn().query_row("SELECT COUNT(*) FROM gd_levels WHERE level_id = ?1", [id], |r| r.get::<_, i64>(0)).unwrap();
        library.set_gd_progress(&level(9, 0), 40, None).unwrap();
        library.set_gd_favorite(9, true).unwrap();
        library.conn().execute("UPDATE gd_levels SET own_best = NULL, own_ms = NULL WHERE level_id = 9", []).unwrap();
        library.forget_unrated_leftovers().unwrap();
        assert_eq!(tidy(9), 1);
        library.set_gd_favorite(9, false).unwrap();
        library.forget_unrated_leftovers().unwrap();
        assert_eq!(tidy(9), 0);
        let none = HashSet::new();
        // The demon list adds what isn't known, once each, hardest first.
        library
            .conn()
            .execute_batch(
                "INSERT INTO aredl_ranks (level_id, two_player, rank, name) VALUES
                    (200, 1, 1, 'Duo (2P)'), (200, 0, 9, 'Duo (Solo)'), (201, 0, NULL, 'Old'),
                    (202, 0, 3, 'Hard'), (2, 0, 4, 'Known'), (7, 0, 5, 'Beaten')",
            )
            .unwrap();
        library.set_gd_progress(&level(1, 8), 100, None).unwrap();
        library.set_gd_progress(&level(2, 8), 40, None).unwrap();
        library.set_gd_progress(&level(3, 0), 40, None).unwrap();
        library.add_gd_todo(&level(4, 8), &none).unwrap();
        let saved = vec![level(5, 8), level(6, 0), level(7, 8)];
        let ids: Vec<i64> = library
            .gd_todo_choices(saved, &HashSet::from([7]), false)
            .unwrap()
            .iter()
            .map(|l| l.level_id)
            .filter(|&id| (1..10).contains(&id))
            .collect();
        assert_eq!(ids.iter().filter(|&&id| id == 2).count(), 1);
        let demons: Vec<(i64, String)> = library
            .gd_todo_choices(Vec::new(), &HashSet::from([7]), false)
            .unwrap()
            .into_iter()
            .filter(|l| l.level_id >= 200)
            .map(|l| (l.level_id, l.name))
            .collect();
        assert_eq!(demons, [(202, "Hard".into()), (200, "Duo".into()), (201, "Old".into())]);
        // Not the beaten (1, 7), listed (4) or unrated (6) ones.
        assert!(ids.contains(&2) && ids.contains(&5));
        assert!(![1, 4, 6, 7].iter().any(|id| ids.contains(id)));
        // Clearing the only thing kept about an unrated level lets it go.
        library.conn().execute("UPDATE gd_levels SET own_best = NULL, own_ms = NULL WHERE level_id IN (2, 3)", []).unwrap();
        library.forget_unrated_leftovers().unwrap();
        let kept: Vec<i64> = library.gd_levels().unwrap().iter().map(|l| l.level_id).collect();
        assert!(kept.contains(&2) && !kept.contains(&3));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn only_https_youtube_links_pass() {
        for good in ["https://youtu.be/x", "https://www.youtube.com/watch?v=x", "https://m.youtube.com/watch?v=x", "https://YouTube.com/shorts/x"] {
            assert!(youtube_url(good).is_some(), "{good}");
        }
        for bad in [
            "http://youtube.com/watch?v=x", "https://youtube.com", "https://youtube.com/", "https://evil.com/youtu.be/x",
            "https://youtube.com.evil.com/x", "https://youtube.com@evil.com/x", "https://youtube.com:80/x",
            "https://youtube.com\\@evil.com/x", "https://youtu.be/a b", "file:///c:/x", "",
        ] {
            assert!(youtube_url(bad).is_none(), "{bad}");
        }
    }
}
