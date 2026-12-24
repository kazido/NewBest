//! Outlines of Geometry Dash's cubes and ships, for New Best's page
//! background. Made from the player's own copy of the game: they are its
//! artwork, so New Best does not ship them.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use crate::gd_faces::{modified, Sprite};
use crate::media::tools::{command, run, Tools};
use crate::Result;

/// How many pictures are made at once.
const TOGETHER: usize = 8;

/// An icon is drawn in layers, bottom first.
const LAYERS: &[&str] = &["_001", "_2_001", "_3_001", "_extra_001"];

/// Keeps only an icon's dark lines, as white on see-through.
const OUTLINE: &str = "geq=r=255:g=255:b=255:a='alpha(X,Y)*clip((110-(r(X,Y)+g(X,Y)+b(X,Y))/3)/60,0,1)'";

/// Up to `count` outline pictures, each a different icon, drawn at random from
/// every cube and ship the game has. Made in `dir` the first time an icon comes
/// up and again after the game's artwork changes. (Use a new `dir` when the way
/// they are made changes.) `exe` is the game's program. An icon that can't be
/// made is left out, unless it was made before; with the game's icons gone,
/// the pictures already made serve.
pub fn outlines(tools: &Tools, exe: &Path, dir: &Path, count: usize) -> Result<Vec<PathBuf>> {
    // Two pages asking at once must not write the same files.
    static MAKING: Mutex<()> = Mutex::new(());
    let _making = MAKING.lock().unwrap_or_else(|e| e.into_inner());

    std::fs::create_dir_all(dir)?;
    let icons = exe.with_file_name("Resources").join("icons");
    let mut names = icon_names(&icons, "-uhd.plist");
    if names.is_empty() {
        names = icon_names(dir, ".png");
    }
    let seed = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(1);
    shuffle(&mut names, seed);
    names.truncate(count);

    let mut made = Vec::new();
    for group in names.chunks(TOGETHER) {
        std::thread::scope(|scope| {
            let making: Vec<_> = group
                .iter()
                .map(|name| {
                    let icons = &icons;
                    scope.spawn(move || {
                        let picture = dir.join(format!("{name}.png"));
                        // A failure leaves any picture made before in place.
                        let _ = make(tools, icons, name, &picture);
                        picture.is_file().then_some(picture)
                    })
                })
                .collect();
            made.extend(making.into_iter().filter_map(|icon| icon.join().ok().flatten()));
        });
    }
    Ok(made)
}

/// The cubes and ships that have a file ending in `suffix` in `folder`.
fn icon_names(folder: &Path, suffix: &str) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| entry.ok()?.file_name().into_string().ok())
        .filter_map(|file| file.strip_suffix(suffix).filter(|name| is_cube_or_ship(name)).map(str::to_string))
        .collect()
}

/// `player_12` or `ship_07`, not `player_ball_01` or any other kind.
fn is_cube_or_ship(name: &str) -> bool {
    ["player_", "ship_"]
        .iter()
        .filter_map(|kind| name.strip_prefix(kind))
        .any(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
}

/// Fisher-Yates with a xorshift generator: plenty for picking decorations.
fn shuffle<T>(items: &mut [T], seed: u64) {
    let mut state = seed | 1;
    for i in (1..items.len()).rev() {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        items.swap(i, (state % (i as u64 + 1)) as usize);
    }
}

fn make(tools: &Tools, icons: &Path, name: &str, picture: &Path) -> Result<()> {
    let sheet = icons.join(format!("{name}-uhd.png"));
    let list = icons.join(format!("{name}-uhd.plist"));
    let changed = modified(&sheet)?.max(modified(&list)?);
    if modified(picture).is_ok_and(|made| made >= changed) {
        return Ok(());
    }

    let Some(filters) = filters(&std::fs::read_to_string(&list)?, name) else {
        return Ok(());
    };
    // Written aside first, so an interrupted run never leaves half a picture.
    let aside = picture.with_extension("making.png");
    let mut ffmpeg = command(&tools.ffmpeg);
    ffmpeg.args(["-v", "error", "-y", "-i"]).arg(&sheet);
    ffmpeg.args(["-filter_complex", &filters, "-map", "[out]", "-frames:v", "1"]).arg(&aside);
    run("ffmpeg", &mut ffmpeg)?;
    std::fs::rename(aside, picture)?;
    Ok(())
}

/// The FFmpeg filters that stack an icon's layers on a square just big enough
/// and keep their outline. None if the list has none of the layers.
fn filters(list: &str, name: &str) -> Option<String> {
    let sprites: Vec<_> =
        LAYERS.iter().filter_map(|layer| Sprite::find(list, &format!("{name}{layer}.png"))).collect();
    let side = sprites.iter().map(Sprite::reach).max()? + 8;

    let mut filters = format!("[0:v]format=rgba,split={}", sprites.len());
    (0..sprites.len()).for_each(|i| filters += &format!("[s{i}]"));
    for (i, sprite) in sprites.iter().enumerate() {
        filters += &format!(";[s{i}]{}[l{i}]", sprite.filter((side, side)));
    }
    let mut stack = "[l0]".to_string();
    for i in 1..sprites.len() {
        filters += &format!(";{stack}[l{i}]overlay=format=auto[o{i}]");
        stack = format!("[o{i}]");
    }
    filters += &format!(";{stack}format=rgba,{OUTLINE}[out]");
    Some(filters)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_only_cubes_and_ships() {
        for name in ["player_01", "player_485", "ship_169"] {
            assert!(is_cube_or_ship(name), "{name}");
        }
        for name in ["player_ball_01", "bird_01", "ship_", "player_01.making", "dart_02"] {
            assert!(!is_cube_or_ship(name), "{name}");
        }
    }

    #[test]
    fn stacks_the_layers_the_list_has() {
        let entry = |key: &str, size: &str| {
            format!(
                "<key>{key}</key><dict><key>spriteOffset</key><string>{{0,3}}</string>
                <key>textureRect</key><string>{{{{2,2}},{{{size}}}}}</string>
                <key>textureRotated</key><false/></dict>"
            )
        };
        let list = entry("a_001.png", "20,30") + &entry("a_2_001.png", "10,10");
        let filters = filters(&list, "a").unwrap();
        assert!(filters.starts_with("[0:v]format=rgba,split=2[s0][s1];"));
        assert!(filters.contains("[s0]crop=20:30:2:2,pad=44:44:12:4:color=black@0[l0]"));
        assert!(filters.contains("[l0][l1]overlay=format=auto[o1];[o1]format=rgba,geq"));
        assert_eq!(super::filters(&list, "b"), None);
    }

    /// Makes the outlines from this machine's game:
    /// `GD_EXE=... OUTLINES_DIR=... cargo test real_outlines -- --ignored`.
    #[test]
    #[ignore]
    fn real_outlines() {
        let var = |name| PathBuf::from(std::env::var_os(name).unwrap());
        let tools = Tools::locate(&[]).unwrap();
        let mut made = outlines(&tools, &var("GD_EXE"), &var("OUTLINES_DIR"), 54).unwrap();
        made.sort();
        made.dedup();
        assert_eq!(made.len(), 54);
    }
}
