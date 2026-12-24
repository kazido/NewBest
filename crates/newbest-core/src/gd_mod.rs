//! Putting New Best's Geode mod into Geometry Dash. The mod isn't in Geode's list, so the app
//! carries it and copies it into the game's mods folder when asked.

use std::path::{Path, PathBuf};

use serde::Serialize;

pub const MOD_FILE: &str = "bry400.newbest.geode";
const GAME_EXE: &str = "GeometryDash.exe";

#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ModState {
    /// This build doesn't carry the mod.
    NotBundled,
    NoGame,
    NoGeode,
    Missing,
    /// Installed, but not the copy this build carries.
    Different,
    Installed,
}

/// The game's folder: the one New Best has seen it run from, else one of Steam's libraries.
pub fn find_game(seen_exe: Option<&Path>, steam: Option<&Path>) -> Option<PathBuf> {
    let has_game = |dir: &Path| dir.join(GAME_EXE).is_file();
    if let Some(dir) = seen_exe.and_then(Path::parent).filter(|d| has_game(d)) {
        return Some(dir.to_path_buf());
    }
    let steam = steam?;
    let listed = std::fs::read_to_string(steam.join("steamapps").join("libraryfolders.vdf")).unwrap_or_default();
    std::iter::once(steam.to_path_buf())
        .chain(library_paths(&listed).collect::<Vec<_>>())
        .map(|library| library.join("steamapps").join("common").join("Geometry Dash"))
        .find(|dir| has_game(dir))
}

/// The `"path"  "D:\\Games"` lines of Steam's library list.
fn library_paths(vdf: &str) -> impl Iterator<Item = PathBuf> + '_ {
    vdf.lines().filter_map(|line| {
        let value = line.trim().strip_prefix("\"path\"")?.trim();
        let value = value.strip_prefix('"')?.strip_suffix('"')?;
        Some(PathBuf::from(value.replace("\\\\", "\\")))
    })
}

/// Where Steam is installed, as it notes in the registry.
pub fn steam_folder() -> Option<PathBuf> {
    let out = crate::media::tools::command(Path::new("reg"))
        .args(["query", r"HKCU\Software\Valve\Steam", "/v", "SteamPath"])
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let value = text.lines().find_map(|l| l.split_once("REG_SZ"))?.1.trim();
    (!value.is_empty()).then(|| PathBuf::from(value))
}

pub fn state(game: Option<&Path>, bundled: &Path) -> ModState {
    let Ok(ours) = std::fs::read(bundled) else {
        return ModState::NotBundled;
    };
    let Some(game) = game else {
        return ModState::NoGame;
    };
    let mods = game.join("geode").join("mods");
    // Geode makes the mods folder the first time the game starts with it.
    if !game.join("Geode.dll").is_file() && !mods.is_dir() {
        return ModState::NoGeode;
    }
    match std::fs::read(mods.join(MOD_FILE)) {
        Ok(theirs) if theirs == ours => ModState::Installed,
        Ok(_) => ModState::Different,
        Err(_) => ModState::Missing,
    }
}

/// Copy the mod into the game. The game reads its mods as it starts, so it has to be closed.
pub fn install(game: Option<&Path>, bundled: &Path, game_open: bool) -> Result<ModState, String> {
    let game = match (state(game, bundled), game) {
        (ModState::NotBundled, _) => return Err("This build doesn't include the mod.".into()),
        (ModState::NoGeode, _) => return Err("Geode isn't installed yet. Get it from geode-sdk.org, then try again.".into()),
        (ModState::NoGame, _) | (_, None) => return Err("Geometry Dash wasn't found on this PC.".into()),
        (_, Some(game)) => game,
    };
    if game_open {
        return Err("Close Geometry Dash first.".into());
    }
    let mods = game.join("geode").join("mods");
    // Written aside first, so a failure never leaves half a mod for the game to read.
    let part = mods.join(format!("{MOD_FILE}.part"));
    std::fs::create_dir_all(&mods)
        .and_then(|_| std::fs::copy(bundled, &part))
        .and_then(|_| std::fs::rename(&part, mods.join(MOD_FILE)))
        .map_err(|e| {
            let _ = std::fs::remove_file(&part);
            format!("Couldn't copy the mod into the game: {e}")
        })?;
    Ok(ModState::Installed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("newbest-gdmod-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn finds_the_game_in_another_steam_library() {
        let root = temp("find");
        let (steam, other) = (root.join("steam"), root.join("other"));
        let game = other.join("steamapps").join("common").join("Geometry Dash");
        std::fs::create_dir_all(steam.join("steamapps")).unwrap();
        std::fs::create_dir_all(&game).unwrap();
        std::fs::write(game.join(GAME_EXE), b"").unwrap();
        let listed = format!("\t\t\"path\"\t\t\"{}\"\n", other.to_string_lossy().replace('\\', "\\\\"));
        std::fs::write(steam.join("steamapps").join("libraryfolders.vdf"), listed).unwrap();
        assert_eq!(find_game(None, Some(&steam)), Some(game.clone()));
        assert_eq!(find_game(Some(&game.join(GAME_EXE)), None), Some(game));
        assert_eq!(find_game(Some(&root.join(GAME_EXE)), None), None);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn installs_only_into_geode_with_the_game_closed() {
        let root = temp("install");
        let bundled = root.join(MOD_FILE);
        let game = root.join("game");
        assert_eq!(state(Some(&game), &bundled), ModState::NotBundled);
        std::fs::write(&bundled, b"mod").unwrap();
        assert_eq!(state(None, &bundled), ModState::NoGame);
        assert!(install(Some(&game), &bundled, false).is_err());
        std::fs::create_dir_all(game.join("geode").join("mods")).unwrap();
        assert_eq!(state(Some(&game), &bundled), ModState::Missing);
        assert!(install(Some(&game), &bundled, true).is_err());
        assert_eq!(install(Some(&game), &bundled, false), Ok(ModState::Installed));
        assert_eq!(state(Some(&game), &bundled), ModState::Installed);
        std::fs::write(&bundled, b"newer mod").unwrap();
        assert_eq!(state(Some(&game), &bundled), ModState::Different);
        assert_eq!(install(Some(&game), &bundled, false), Ok(ModState::Installed));
        // Geode just installed, the game not opened yet: no mods folder.
        std::fs::remove_dir_all(game.join("geode")).unwrap();
        std::fs::write(game.join("Geode.dll"), b"").unwrap();
        assert_eq!(install(Some(&game), &bundled, false), Ok(ModState::Installed));
        let _ = std::fs::remove_dir_all(&root);
    }
}
