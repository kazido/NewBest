//! What New Best and its Geometry Dash mod tell each other, apart from captures:
//! what the mod reads about each level (`gd-levels.json`), the icon kits levels
//! were beaten with, and the marks and card requests made in the game.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::gd_stats::SaveLevel;
use crate::library::Library;

/// The icon kinds, in the game's order.
pub const ICON_TYPES: [&str; 9] = ["cube", "ship", "ball", "ufo", "wave", "robot", "spider", "swing", "jetpack"];
/// The folder of kit pictures, under the mod's folder.
pub const KIT_DIR: &str = "gd-kits";
/// The folder of card pictures the mod shows.
pub const CARD_DIR: &str = "gd-cards";
/// What the mod reads about levels.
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

/// What the mod is told about one level.
#[derive(Debug, Default, Serialize)]
struct LevelInfo {
    attempts: Option<i64>,
    played_ms: i64,
    /// The levels counted as copies of this one, so the mod's practice spot set
    /// in a copy works in the level.
    copies: Vec<CopyInfo>,
    /// The copies' start positions are not to be added to this level.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    own_starts_only: bool,
}

/// A copy as the game knows it: by ID, or by name for one made on this PC.
#[derive(Debug, Serialize)]
struct CopyInfo {
    id: i64,
    name: String,
}

impl Library {
    /// The kit the game says a level was just beaten with. Never replaces one
    /// chosen by hand, or brings back one removed by hand.
    pub fn set_gd_kit(&self, level_id: i64, kit: &Kit, at_ms: i64) -> Result<()> {
        if level_id <= 0 || !kit.is_sound() {
            return Ok(());
        }
        let json = serde_json::to_string(kit).expect("a kit is plain data");
        self.conn().execute(
            "INSERT INTO gd_kits (level_id, kit, at_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT(level_id) DO UPDATE SET kit = excluded.kit, at_ms = excluded.at_ms
             WHERE json_extract(gd_kits.kit, '$.chosen') IS NOT 1",
            params![level_id, json, at_ms],
        )?;
        Ok(())
    }

    /// The kit chosen by hand for a level; None for no icons at all.
    pub fn choose_gd_kit(&self, level_id: i64, kit: Option<&Kit>, at_ms: i64) -> Result<()> {
        if level_id <= 0 || kit.is_some_and(|k| !k.is_sound()) {
            return Ok(());
        }
        let mut json = match kit {
            Some(kit) => serde_json::to_value(kit).expect("a kit is plain data"),
            None => serde_json::json!({}),
        };
        // The mark `set_gd_kit` leaves alone. Without a kit it is all there is.
        json["chosen"] = true.into();
        self.conn().execute(
            "INSERT INTO gd_kits (level_id, kit, at_ms) VALUES (?1, ?2, ?3)
             ON CONFLICT(level_id) DO UPDATE SET kit = excluded.kit, at_ms = excluded.at_ms",
            params![level_id, json.to_string(), at_ms],
        )?;
        Ok(())
    }

    /// The kit a level shows, if it has one.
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

    /// What the mod is told about levels, by level ID.
    pub fn gd_ingame_info(&self, save: &[SaveLevel]) -> Result<serde_json::Value> {
        let overview = self.gd_overview()?;
        let totals = self.gd_totals(save)?;
        let ids: Vec<i64> =
            overview.levels.iter().chain(&overview.others).chain(&overview.todo).map(|l| l.level.level_id).collect();
        // The game knows a level made on this PC by no ID.
        let mut levels: BTreeMap<i64, LevelInfo> =
            ids.iter().filter(|id| **id > 0).map(|id| (*id, LevelInfo::default())).collect();
        for (id, total) in &totals {
            if *id > 0 {
                let info = levels.entry(*id).or_default();
                info.attempts = total.attempts;
                info.played_ms = total.played_ms;
            }
        }
        for (id, sources) in self.gd_sources(&ids, save)? {
            if let Some(info) = levels.get_mut(&id) {
                info.copies =
                    sources.into_iter().filter(|s| s.copy).map(|s| CopyInfo { id: s.id, name: s.name }).collect();
            }
        }
        let unmerged: Vec<i64> = self
            .conn()
            .prepare("SELECT level_id FROM gd_levels WHERE merge_starts = 0")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for id in unmerged {
            if let Some(info) = levels.get_mut(&id) {
                info.own_starts_only = true;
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
    
    #[test]
    fn takes_in_what_the_game_logs_and_tells_it_back() {
        let dir = std::env::temp_dir().join(format!("newbest-gd-ingame-{}", std::process::id()));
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
        assert!(info["levels"]["7"].is_object());
        let overview = library.gd_overview().unwrap();
        assert!(overview.todo.iter().any(|l| l.level.level_id == 6));
        assert!(overview.levels.iter().any(|l| l.level.level_id == 7 && l.working));
        // A linked copy is named, for the practice spot.
        let level = library.gd_overview().unwrap().levels.into_iter().find(|l| l.level.level_id == 7).unwrap().level;
        let copy = crate::gd_stats::GdCopy { name: "SP Seven".into(), ..Default::default() };
        library.set_gd_copy(7, &copy, true).unwrap();
        let info = library.gd_ingame_info(&[]).unwrap();
        assert_eq!(info["levels"][level.level_id.to_string()]["copies"], serde_json::json!([{ "id": 0, "name": "sp seven" }]));
        // Merging is on until switched off, which keeps the copy linked.
        assert!(library.gd_level_stats(7, &[]).unwrap().merge_starts);
        assert!(info["levels"]["7"]["own_starts_only"].is_null());
        library.set_gd_merge_starts(7, false).unwrap();
        let info = library.gd_ingame_info(&[]).unwrap();
        assert_eq!(info["levels"]["7"]["own_starts_only"], true);
        assert_eq!(info["levels"]["7"]["copies"].as_array().unwrap().len(), 1);
        assert!(!library.gd_level_stats(7, &[]).unwrap().merge_starts);
        // In progress with no clip yet still has its page listed.
        library.forget_unrated_leftovers().unwrap();
        assert!(library.gd_overview().unwrap().levels.iter().any(|l| l.level.level_id == 7));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_kit_chosen_by_hand_stays() {
        let dir = std::env::temp_dir().join(format!("newbest-gd-kit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let library = Library::open(&dir.join("test.db"), &dir.join("thumbs")).unwrap();
        let kit = |look: &str| Kit {
            look: look.into(),
            icons: [("cube".to_string(), 3)].into(),
            primary: 1,
            secondary: 2,
            glow: None,
            main: "cube".into(),
        };
        let look = |level| library.gd_kit(level).unwrap().map(|k| k.look);

        library.set_gd_kit(5, &kit("first"), 1).unwrap();
        library.choose_gd_kit(5, Some(&kit("mine")), 2).unwrap();
        library.set_gd_kit(5, &kit("beatagain"), 3).unwrap();
        assert_eq!(look(5).as_deref(), Some("mine"));

        library.choose_gd_kit(5, None, 4).unwrap();
        library.set_gd_kit(5, &kit("beatagain"), 5).unwrap();
        assert_eq!(look(5), None);

        library.choose_gd_kit(5, Some(&kit("new")), 6).unwrap();
        assert_eq!(look(5).as_deref(), Some("new"));
        library.set_gd_kit(6, &kit("other"), 7).unwrap();
        assert_eq!(look(6).as_deref(), Some("other"));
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
