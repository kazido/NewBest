//! The player as the mod last saw them: name, icons as pictures the game drew,
//! and the hardest demons beaten (`gd-player.json` beside the mod's log).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::gd_ingame::{Kit, ICON_TYPES};
use crate::library::Library;

#[derive(Deserialize)]
struct File {
    version: u32,
    #[serde(default)]
    updated_ms: i64,
    #[serde(default)]
    name: String,
    stars: Option<i64>,
    moons: Option<i64>,
    #[serde(default)]
    icons: HashMap<String, Icon>,
    hardest: Option<Hardest>,
    kit: Option<Kit>,
}

#[derive(Deserialize)]
struct Icon {
    file: String,
}

#[derive(Deserialize)]
struct Hardest {
    levels: Vec<Level>,
}

#[derive(Deserialize)]
struct Level {
    level_id: i64,
    level_name: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub name: String,
    /// The equipped icons' pictures, in the game's order.
    pub icon_paths: Vec<PathBuf>,
    pub hardest: Option<String>,
    /// The in-game totals; an older mod does not send them.
    pub stars: Option<i64>,
    pub moons: Option<i64>,
    /// Changes when the game rewrites the pictures.
    pub updated_ms: i64,
}

/// The folder the icon pictures are in, under the mod's folder.
pub const ICON_DIR: &str = "gd-player";

/// The icons and colors equipped now; None until a mod that sends them has run.
pub fn current_kit(dir: &Path) -> Option<Kit> {
    let text = std::fs::read_to_string(dir.join("gd-player.json")).ok()?;
    let file: File = serde_json::from_str(&text).ok()?;
    file.kit.filter(Kit::is_sound)
}

/// None until the game has written the file, or if it cannot be understood.
pub fn read(dir: &Path, library: &Library) -> Option<Profile> {
    let text = std::fs::read_to_string(dir.join("gd-player.json")).ok()?;
    let file: File = serde_json::from_str(&text).ok()?;
    if file.version != 1 {
        return None;
    }
    let icon_paths = ICON_TYPES
        .into_iter()
        .filter_map(|kind| {
            // Only the expected names, so the file cannot point anywhere else.
            let expected = format!("{ICON_DIR}/{kind}.png");
            file.icons.get(kind).filter(|i| i.file == expected)?;
            let path = dir.join(ICON_DIR).join(format!("{kind}.png"));
            path.is_file().then_some(path)
        })
        .collect();
    // The game keeps no order within a difficulty: the demon list's rank does.
    let hardest = file.hardest.and_then(|h| {
        h.levels
            .into_iter()
            .map(|l| {
                // The game doesn't always know the name of what was beaten.
                let name = Some(l.level_name).filter(|n| !n.trim().is_empty()).or_else(|| library.gd_level_name(l.level_id));
                (library.aredl_rank(l.level_id).unwrap_or(i64::MAX), name)
            })
            // The rest of a difficulty go by name, the same every time; a
            // nameless one only when nothing else is left.
            .min_by_key(|(rank, name)| (*rank, name.is_none(), name.as_ref().map(|n| n.to_lowercase())))
            .and_then(|(_, name)| name)
    });
    Some(Profile { name: file.name.trim().to_owned(), icon_paths, hardest, stars: file.stars, moons: file.moons, updated_ms: file.updated_ms })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_player_and_keeps_to_the_icon_folder() {
        let dir = std::env::temp_dir().join(format!("clipdeck-gd-profile-{}", std::process::id()));
        std::fs::create_dir_all(dir.join(ICON_DIR)).unwrap();
        for name in ["cube.png", "ship.png"] {
            std::fs::write(dir.join(ICON_DIR).join(name), b"png").unwrap();
        }
        let library = Library::open(&dir.join("test.db"), &dir.join("thumbs")).unwrap();
        assert!(read(&dir, &library).is_none());

        std::fs::write(
            dir.join("gd-player.json"),
            r#"{"version":1,"updated_ms":5,"name":" Zed ","main_icon":"ship","stars":12,
              "icons":{"cube":{"id":1,"file":"gd-player/cube.png"},"ship":{"id":2,"file":"gd-player/ship.png"},
                       "ball":{"id":3,"file":"../secret.png"}},
              "hardest":{"difficulty":"Extreme","levels":[{"level_id":7,"level_name":"Seven","creator":"x"}]}}"#,
        )
        .unwrap();
        let profile = read(&dir, &library).unwrap();
        assert_eq!(profile.name, "Zed");
        assert_eq!(profile.hardest.as_deref(), Some("Seven"));
        assert_eq!((profile.stars, profile.moons), (Some(12), None));
        assert_eq!(profile.icon_paths, vec![dir.join(ICON_DIR).join("cube.png"), dir.join(ICON_DIR).join("ship.png")]);

        // A nameless level still wins on rank, under the demon list's name.
        let entry = crate::aredl::Entry { level_id: 9, name: "Ninth".into(), two_player: false, rank: Some(3) };
        library.set_aredl_ranks(&[entry], 0).unwrap();
        let hardest = |levels: &str| {
            std::fs::write(dir.join("gd-player.json"), format!(r#"{{"version":1,"hardest":{{"levels":[{levels}]}}}}"#)).unwrap();
            read(&dir, &library).unwrap().hardest
        };
        let level = |id, name| format!(r#"{{"level_id":{id},"level_name":"{name}"}}"#);
        assert_eq!(hardest(&format!("{},{}", level(7, "Seven"), level(9, ""))).as_deref(), Some("Ninth"));
        assert_eq!(hardest(&format!("{},{}", level(8, ""), level(7, "Seven"))).as_deref(), Some("Seven"));
        assert_eq!(hardest(&level(8, "")), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
