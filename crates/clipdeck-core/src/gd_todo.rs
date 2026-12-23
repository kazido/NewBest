//! What you want to beat next, and your own rating and video of a level.

use std::collections::HashSet;
use std::sync::Arc;

use rusqlite::params;

use crate::library::{forget_unused_level, upsert_gd_level, GdLevel, GdLevelSummary, GdOverview, Library};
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
    /// Put a level at the end of the to-beat list, adding the level if needed.
    pub fn add_gd_todo(&self, level: &GdLevel, beaten_in_game: &HashSet<i64>) -> Result<()> {
        if level.level_id <= 0 {
            return Err(refuse("Only a confirmed level can be listed."));
        }
        if beaten_in_game.contains(&level.level_id)
            || self.gd_overview()?.levels.iter().any(|l| l.level.level_id == level.level_id && l.beaten()) {
            return Err(refuse("Already beaten."));
        }
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        upsert_gd_level(&tx, level, 0)?;
        tx.execute(
            "INSERT OR IGNORE INTO gd_todo (source, level_id, position)
             VALUES ('', ?1, (SELECT COALESCE(MAX(position), 0) + 1 FROM gd_todo))",
            [level.level_id],
        )?;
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

    #[test]
    fn to_beat_list_keeps_its_order_and_drops_beaten_levels() {
        let root = std::env::temp_dir().join(format!("clipdeck-gdtodo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let library = Library::open(&root.join("t.db"), &root.join("thumbs")).unwrap();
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
        let second = library.gd_overview().unwrap().todo.pop().unwrap();
        assert_eq!((second.rating, second.youtube.as_str()), (Some(7), "https://youtu.be/abc"));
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
