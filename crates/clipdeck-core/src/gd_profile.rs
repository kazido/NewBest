//! The player as the mod last saw them: name, icons as pictures the game drew,
//! and the hardest demons beaten (`gd-player.json` beside the mod's log).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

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

/// The order the game lists them in.
const ICON_TYPES: [&str; 9] = ["cube", "ship", "ball", "ufo", "wave", "robot", "spider", "swing", "jetpack"];

/// The folder the icon pictures are in, under the mod's folder.
pub const ICON_DIR: &str = "gd-player";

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
            // The rest of a difficulty go by name, the same every time.
            .min_by_key(|l| (library.aredl_rank(l.level_id).unwrap_or(i64::MAX), l.level_name.to_lowercase()))
            .map(|l| l.level_name)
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
        let _ = std::fs::remove_dir_all(&dir);
    }
}
