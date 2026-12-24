//! Videos made for a level, such as the one rendered to upload. One belongs to
//! its level (its page shows it, and it lives in the level's folder) without
//! being a run (no `gd_runs` row): it has no percent, counts toward nothing, is
//! never material for another video and no cleanup offers it.

use rusqlite::params;

use crate::library::{clip_from_row, Clip, Library, CLIP_COLUMNS, CLIP_FROM};
use crate::Result;

impl Library {
    /// The videos of a level, newest first.
    pub fn gd_level_videos(&self, level_id: i64) -> Result<Vec<Clip>> {
        let sql = format!(
            "SELECT {CLIP_COLUMNS} FROM {CLIP_FROM}
             WHERE status != 'missing' AND pending_delete = 0
               AND clips.id IN (SELECT clip_id FROM gd_level_videos WHERE level_id = ?1)
             ORDER BY created_at_ms DESC, id DESC"
        );
        let conn = self.conn();
        let mut stmt = conn.prepare(&sql)?;
        let clips = stmt.query_map([level_id], clip_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(clips)
    }

    /// Make a clip a video of a level. One that shows a run stays a run.
    pub fn set_level_video(&self, clip_id: i64, level_id: i64) -> Result<bool> {
        let conn = self.conn();
        let made = conn.execute(
            "INSERT OR REPLACE INTO gd_level_videos (clip_id, level_id)
             SELECT id, ?2 FROM clips WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM gd_runs WHERE clip_id = ?1)",
            params![clip_id, level_id],
        )?;
        if made > 0 {
            conn.execute("UPDATE clips SET game = ?2 WHERE id = ?1", params![clip_id, crate::gd::GAME_NAME])?;
        }
        Ok(made > 0)
    }

    /// A copy of a video (a trim kept beside it) is a video of the same level.
    pub(crate) fn copy_level_video(&self, from: i64, to: i64) -> Result<()> {
        self.conn().execute(
            "INSERT OR REPLACE INTO gd_level_videos (clip_id, level_id)
             SELECT ?2, level_id FROM gd_level_videos WHERE clip_id = ?1",
            params![from, to],
        )?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::library::{GdLevel, GdRun, Library};

    fn level(id: i64, name: &str) -> GdLevel {
        serde_json::from_value(serde_json::json!({
            "levelId": id, "name": name, "creator": "", "stars": 10, "difficulty": "", "challenge": false
        }))
        .unwrap()
    }

    fn clip(library: &Library, path: &str) -> i64 {
        let conn = library.conn();
        conn.execute(
            "INSERT INTO clips (path, file_name, title, size_bytes, file_mtime_ms, created_at_ms, imported_at_ms,
                duration_ms, width, height, fps_num, fps_den, video_codec, container, audio_tracks, status, game)
             VALUES (?1, 'a.mp4', 'a', 1, 0, 0, 0, 1000, 1920, 1080, 60, 1, 'h264', 'mp4', 1, 'ready', 'Geometry Dash')",
            [path],
        )
        .unwrap();
        conn.last_insert_rowid()
    }

    fn run(library: &Library, clip: i64, level: GdLevel) {
        let run = GdRun {
            level,
            attempt: None,
            start_percent: Some(0),
            end_percent: Some(100),
            practice: false,
            start_pos: false,
            result: Some("completed".into()),
            new_best: false,
            noclip: false,
            by_hand: false,
        };
        library.set_gd_run(clip, &run, 1000).unwrap();
    }

    #[test]
    fn a_video_belongs_to_its_level_without_being_a_run() {
        let dir = std::env::temp_dir().join(format!("clipdeck-videos-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let library = Library::open(&dir.join("t.db"), &dir.join("thumbs")).unwrap();
        let won = clip(&library, "C:\\c\\won.mp4");
        run(&library, won, level(5, "Diffuse"));
        let video = clip(&library, "C:\\c\\video.mp4");
        let summary = || library.gd_overview().unwrap().levels.into_iter().find(|l| l.level.level_id == 5).unwrap();
        let before = summary();

        assert!(library.set_level_video(video, 5).unwrap());
        assert!(!library.set_level_video(won, 5).unwrap(), "a run stays a run");
        assert_eq!(library.gd_level_videos(5).unwrap().len(), 1);
        assert_eq!(library.gd_level_clips(Some(5)).unwrap().len(), 1);
        assert!(library.gd_level_clips(None).unwrap().is_empty());
        let after = summary();
        assert_eq!((after.clips, after.completions, after.best_percent), (before.clips, before.completions, before.best_percent));
        assert_eq!(library.gd_overview().unwrap().unlinked, 0);
        let shown = &library.gd_level_videos(5).unwrap()[0];
        assert!(shown.run.is_none() && shown.tags.is_empty());
        assert_eq!(library.cleanup_batch(10).unwrap().len(), 0, "no cleanup offers a video, nor the win");

        // Given another level, it moves there and still isn't a run.
        library.set_gd_level(&[video], &level(6, "Other"), false).unwrap();
        assert!(library.gd_level_videos(5).unwrap().is_empty());
        assert_eq!(library.gd_level_videos(6).unwrap().len(), 1);
        assert!(library.gd_level_clips(Some(6)).unwrap().is_empty());

        // It follows its level when all of the level moves elsewhere.
        library.set_level_video(video, 5).unwrap();
        library.set_gd_level(&[won], &level(7, "Real Diffuse"), true).unwrap();
        assert_eq!(library.gd_level_videos(7).unwrap().len(), 1);
        library.delete(video).unwrap();
        assert!(library.gd_level_videos(7).unwrap().is_empty());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
