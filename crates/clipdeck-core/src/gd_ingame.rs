//! What New Best and its Geometry Dash mod tell each other, apart from captures:
//! the info the mod shows on a level (`gd-levels.json`), the icon kits levels
//! were beaten with, and the marks and card requests made in the game.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::gd_plays::GdPlay;
use crate::gd_stats::SaveLevel;
use crate::library::{Clip, Library};

/// The icon kinds, in the game's order.
pub const ICON_TYPES: [&str; 9] = ["cube", "ship", "ball", "ufo", "wave", "robot", "spider", "swing", "jetpack"];
/// The folder of kit pictures, under the mod's folder.
pub const KIT_DIR: &str = "gd-kits";
/// The folder of card pictures the mod shows.
pub const CARD_DIR: &str = "gd-cards";
/// The info the mod reads for its level popup.
pub const INFO_FILE: &str = "gd-levels.json";

/// The icons and colours someone played with, as the game numbers them.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
pub struct Kit {
    /// Names the folder of its pictures; the mod makes it from the rest.
    pub look: String,
    pub icons: BTreeMap<String, i64>,
    pub primary: i64,
    pub secondary: i64,
    /// None when glow is off.
    #[serde(default)]
    pub glow: Option<i64>,
    /// The kind shown as their profile icon.
    #[serde(default)]
    pub main: String,
}

impl Kit {
    /// The mod's file is only trusted as far as this: `look` becomes a folder name.
    pub fn is_sound(&self) -> bool {
        (1..=32).contains(&self.look.len())
            && self.look.bytes().all(|b| b.is_ascii_alphanumeric())
            && !self.icons.is_empty()
            && self.icons.keys().all(|k| ICON_TYPES.contains(&k.as_str()))
    }

    /// The pictures there are of it, with their kinds, in the game's order.
    pub fn pictures(&self, shared_dir: &Path) -> Vec<(&'static str, PathBuf)> {
        if !self.is_sound() {
            return Vec::new();
        }
        let dir = shared_dir.join(KIT_DIR).join(&self.look);
        ICON_TYPES
            .into_iter()
            .filter(|kind| self.icons.contains_key(*kind))
            .map(|kind| (kind, dir.join(format!("{kind}.png"))))
            .filter(|(_, path)| path.is_file())
            .collect()
    }
}

/// A run's stretch of the level, for choosing what goes on the progress bar.
struct Stretch {
    from: i64,
    to: i64,
    clipped: bool,
    at_ms: i64,
}

/// The covered stretches of a level, as `[from, to]`, and the run chosen for
/// each, as "33-97%". The same choice as the app's progress bar (`cover` in
/// src/gdCoverage.ts): as few runs as possible, the one that gets furthest
/// each time, of equals one with a clip and then the newest. `plays` are the
/// recorded runs without a clip. Change both together.
pub fn bar(clips: &[Clip], plays: &[GdPlay]) -> (Vec<[i64; 2]>, Vec<String>) {
    let mut runs: Vec<Stretch> = clips
        .iter()
        .filter_map(|clip| {
            let run = clip.run.as_ref()?;
            let to = if run.result.as_deref() == Some("completed") { 100 } else { run.end_percent? };
            let from = run.start_percent.or(if run.start_pos { None } else { Some(0) })?;
            (!run.noclip && !run.practice && to > from).then_some(Stretch { from, to, clipped: true, at_ms: clip.created_at_ms })
        })
        .collect();
    runs.extend(plays.iter().map(|p| Stretch { from: p.from, to: p.to, clipped: false, at_ms: p.at_ms }));
    let (mut parts, mut names) = (Vec::new(), Vec::new());
    let mut at = 0;
    while at < 100 {
        let best = runs.iter().filter(|r| r.from <= at && r.to > at).max_by_key(|r| (r.to, r.clipped, r.at_ms));
        at = match best {
            Some(run) => {
                parts.push([at, run.to.min(100)]);
                names.push(format!("{}-{}%", run.from, run.to));
                run.to
            }
            None => runs.iter().filter(|r| r.from > at).map(|r| r.from).min().unwrap_or(100),
        };
    }
    (parts, names)
}

/// What the mod can show about one level.
#[derive(Debug, Default, Serialize)]
struct LevelInfo {
    parts: Vec<[i64; 2]>,
    runs: Vec<String>,
    best: Option<i64>,
    beaten: bool,
    attempts: Option<i64>,
    played_ms: i64,
    working: bool,
    wishlist: bool,
    kit: Option<Kit>,
    /// The levels counted as copies of this one, so the mod's practice spot set
    /// in a copy works in the level.
    copies: Vec<CopyInfo>,
}

/// A copy as the game knows it: by ID, or by name for one made on this PC.
#[derive(Debug, Serialize)]
struct CopyInfo {
    id: i64,
    name: String,
}

impl Library {
    pub fn set_gd_kit(&self, level_id: i64, kit: &Kit, at_ms: i64) -> Result<()> {
        if level_id <= 0 || !kit.is_sound() {
            return Ok(());
        }
        let json = serde_json::to_string(kit).expect("a kit is plain data");
        self.conn().execute(
            "INSERT INTO gd_kits (level_id, kit, at_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT(level_id) DO UPDATE SET kit = excluded.kit, at_ms = excluded.at_ms",
            params![level_id, json, at_ms],
        )?;
        Ok(())
    }

    /// The kit a level was beaten with, if one is known.
    pub fn gd_kit(&self, level_id: i64) -> Result<Option<Kit>> {
        let json: Option<String> = self
            .conn()
            .query_row("SELECT kit FROM gd_kits WHERE level_id = ?1", [level_id], |r| r.get(0))
            .optional()?;
        Ok(json.and_then(|j| serde_json::from_str(&j).ok()))
    }

    /// Changes whenever anything in the library does, to know when the mod's
    /// info is out of date.
    pub fn change_count(&self) -> Result<i64> {
        Ok(self.conn().query_row("SELECT total_changes()", [], |r| r.get(0))?)
    }

    /// Everything the mod shows about levels, by level ID.
    pub fn gd_ingame_info(&self, save: &[SaveLevel]) -> Result<serde_json::Value> {
        let overview = self.gd_overview()?;
        let totals = self.gd_totals(save)?;
        let wished: BTreeSet<i64> = overview.todo.iter().map(|l| l.level.level_id).collect();
        let kits: BTreeMap<i64, Kit> = {
            let conn = self.conn();
            let mut stmt = conn.prepare("SELECT level_id, kit FROM gd_kits")?;
            let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
            rows.filter_map(|row| row.ok().and_then(|(id, j)| Some((id, serde_json::from_str(&j).ok()?)))).collect()
        };
        let ids: Vec<i64> =
            overview.levels.iter().chain(&overview.others).chain(&overview.todo).map(|l| l.level.level_id).collect();
        let plays = self.gd_plays_of(&ids, save)?;
        let mut levels: BTreeMap<i64, LevelInfo> = BTreeMap::new();
        for summary in overview.levels.iter().chain(&overview.others).chain(&overview.todo) {
            let id = summary.level.level_id;
            // The game knows a level made on this PC by no ID.
            if id <= 0 || levels.contains_key(&id) {
                continue;
            }
            let clips = if summary.clips > 0 { self.gd_level_clips(Some(id))? } else { Vec::new() };
            let (parts, runs) = bar(&clips, plays.get(&id).map_or(&[][..], |p| &p.best));
            let beaten = summary.beaten();
            levels.insert(
                id,
                LevelInfo { parts, runs, best: summary.best_percent, beaten, working: summary.working, wishlist: wished.contains(&id), ..Default::default() },
            );
        }
        for (id, total) in &totals {
            if *id > 0 {
                let info = levels.entry(*id).or_default();
                info.attempts = total.attempts;
                info.played_ms = total.played_ms;
            }
        }
        for (id, kit) in kits {
            levels.entry(id).or_default().kit = Some(kit);
        }
        for (id, sources) in self.gd_sources(&ids, save)? {
            if let Some(info) = levels.get_mut(&id) {
                info.copies =
                    sources.into_iter().filter(|s| s.copy).map(|s| CopyInfo { id: s.id, name: s.name }).collect();
            }
        }
        Ok(serde_json::json!({ "version": 1, "levels": levels }))
    }
}

/// Write aside and swap in, so the mod never reads half a file.
pub fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let aside = path.with_extension("tmp");
    std::fs::write(&aside, bytes)?;
    std::fs::rename(&aside, path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::{ClipStatus, GdLevel, GdRun};

    fn clip(id: i64, start: Option<i64>, end: i64, result: &str) -> Clip {
        let run = GdRun {
            level: GdLevel::default(),
            attempt: None,
            start_percent: start,
            end_percent: Some(end),
            practice: false,
            start_pos: start.is_some_and(|s| s > 0),
            result: Some(result.into()),
            new_best: false,
            noclip: false,
            by_hand: false,
        };
        Clip {
            id,
            path: String::new(),
            file_name: String::new(),
            title: String::new(),
            titled: false,
            size_bytes: 0,
            created_at_ms: id,
            duration_ms: 0,
            width: 0,
            height: 0,
            fps_num: 0,
            fps_den: 0,
            video_codec: String::new(),
            container: String::new(),
            bit_rate: None,
            audio_tracks: 0,
            thumb_path: None,
            status: ClipStatus::Ready,
            game: None,
            favorite: false,
            tags: Vec::new(),
            reviewed: false,
            notes: String::new(),
            run: Some(run),
        }
    }

    #[test]
    fn covers_the_level_with_as_few_runs_as_it_can() {
        let clips = [
            clip(1, None, 86, "died"),
            clip(2, Some(33), 97, "died"),
            clip(3, Some(80), 100, "completed"),
            clip(4, Some(10), 30, "died"),
        ];
        let (parts, runs) = bar(&clips, &[]);
        assert_eq!(parts, [[0, 86], [86, 100]]);
        assert_eq!(runs, ["0-86%", "80-100%"]);
        // A gap is left where nothing shows the level.
        let (parts, _) = bar(&[clip(1, None, 20, "died"), clip(2, Some(50), 60, "died")], &[]);
        assert_eq!(parts, [[0, 20], [50, 60]]);
    }

    #[test]
    fn the_bar_takes_runs_without_a_clip_but_prefers_a_clip_of_equal_reach() {
        let play = |from, to| GdPlay { from, to, start_pos: from > 0, at_ms: 99 };
        let (parts, runs) = bar(&[clip(1, None, 40, "died")], &[play(0, 40), play(30, 70)]);
        assert_eq!(parts, [[0, 40], [40, 70]]);
        assert_eq!(runs, ["0-40%", "30-70%"]);
    }

    #[test]
    fn takes_in_what_the_game_logs_and_tells_it_back() {
        let dir = std::env::temp_dir().join(format!("clipdeck-gd-ingame-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let library = Library::open(&dir.join("test.db"), &dir.join("thumbs")).unwrap();
        let log = dir.join("gd-attempts.jsonl");
        let level = |id| format!(r#""level_id":{id},"level_name":"L{id}","creator":"c","stars":10,"length":3,"difficulty":"Hard Demon""#);
        let kit = r#"{"look":"ab","icons":{"cube":3},"primary":1,"secondary":2,"glow":null,"main":"cube"}"#;
        let lines = [
            format!(r#"{{"type":"beaten",{},"kit":{kit},"at_ms":10}}"#, level(5)),
            format!(r#"{{"type":"mark","list":"wishlist","on":true,{},"at_ms":11}}"#, level(6)),
            format!(r#"{{"type":"mark","list":"working","on":true,{},"at_ms":12}}"#, level(7)),
        ];
        std::fs::write(&log, format!("{}\n", lines.join("\n"))).unwrap();

        assert!(library.read_gd_log(&log).unwrap());
        assert!(!library.read_gd_log(&log).unwrap());
        assert_eq!(library.gd_kit(5).unwrap().unwrap().icons["cube"], 3);
        let info = library.gd_ingame_info(&[]).unwrap();
        assert_eq!(info["levels"]["5"]["kit"]["look"], "ab");
        assert_eq!(info["levels"]["6"]["wishlist"], true);
        assert_eq!(info["levels"]["7"]["working"], true);
        // A linked copy is named, for the practice spot.
        let level = library.gd_overview().unwrap().levels.into_iter().find(|l| l.level.level_id == 7).unwrap().level;
        let copy = crate::gd_stats::GdCopy { name: "SP Seven".into(), ..Default::default() };
        library.set_gd_copy(7, &copy, true).unwrap();
        let info = library.gd_ingame_info(&[]).unwrap();
        assert_eq!(info["levels"][level.level_id.to_string()]["copies"], serde_json::json!([{ "id": 0, "name": "sp seven" }]));
        // In progress with no clip yet still has its page listed.
        library.forget_unrated_leftovers().unwrap();
        assert!(library.gd_overview().unwrap().levels.iter().any(|l| l.level.level_id == 7));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_sound_kits_are_kept() {
        let mut kit = Kit {
            look: "ab12".into(),
            icons: BTreeMap::from([("cube".into(), 4)]),
            primary: 1,
            secondary: 2,
            glow: None,
            main: "cube".into(),
        };
        assert!(kit.is_sound());
        kit.look = "../x".into();
        assert!(!kit.is_sound());
    }
}
