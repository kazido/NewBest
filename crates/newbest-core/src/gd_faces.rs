//! Geometry Dash's difficulty faces, cut out of the player's own copy of the
//! game. They are the game's artwork, so New Best does not ship them.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use crate::media::tools::{command, run, Tools};
use crate::{Error, Result};

const SHEET: &str = "GJ_GameSheet03-uhd";

/// Every face is centred on a canvas of the largest one's size (Extreme Demon,
/// with its horns), so all of them show at the same scale.
const CANVAS: (i32, i32) = (160, 144);

/// A difficulty as New Best stores it, and its picture in the sheet.
const FACES: &[(&str, &str)] = &[
    ("Unrated", "diffIcon_00_btn_001.png"),
    ("Auto", "diffIcon_auto_btn_001.png"),
    ("Easy", "diffIcon_01_btn_001.png"),
    ("Normal", "diffIcon_02_btn_001.png"),
    ("Hard", "diffIcon_03_btn_001.png"),
    ("Harder", "diffIcon_04_btn_001.png"),
    ("Insane", "diffIcon_05_btn_001.png"),
    ("Hard Demon", "diffIcon_06_btn_001.png"),
    ("Easy Demon", "diffIcon_07_btn_001.png"),
    ("Medium Demon", "diffIcon_08_btn_001.png"),
    ("Insane Demon", "diffIcon_09_btn_001.png"),
    ("Extreme Demon", "diffIcon_10_btn_001.png"),
    // Not faces: the player card's totals, cut in the same run.
    ("Stars", "GJ_starsIcon_001.png"),
    ("Moons", "GJ_moonsIcon_001.png"),
    ("Big Star", "GJ_bigStar_001.png"),
    ("Big Moon", "GJ_bigMoon_001.png"),
];

/// The big star and moon don't fit a face's canvas.
const BIG_CANVAS: (i32, i32) = (200, 200);

/// The faces by difficulty, made in `dir` on first use and again after the
/// game's artwork changes. `exe` is the game's program. Faces made before are
/// still used when the game is gone or its artwork can't be read.
pub fn faces(tools: &Tools, exe: &Path, dir: &Path) -> Result<HashMap<&'static str, PathBuf>> {
    // Two pages asking at once must not write the same files.
    static MAKING: Mutex<()> = Mutex::new(());
    let _making = MAKING.lock().unwrap_or_else(|e| e.into_inner());

    let refreshed = refresh(tools, &exe.with_file_name("Resources"), dir);
    let made: HashMap<_, _> =
        FACES.iter().map(|&(name, _)| (name, dir.join(file_name(name)))).filter(|(_, file)| file.is_file()).collect();
    if made.is_empty() {
        refreshed?;
    }
    Ok(made)
}

/// The game's own spike, cut from the player's copy into `file` on first use
/// and again after the game's artwork changes. None if it can't be had. A cut
/// made before is still used when the game is gone.
pub fn spike(tools: &Tools, exe: &Path, file: &Path) -> Option<PathBuf> {
    static MAKING: Mutex<()> = Mutex::new(());
    let _making = MAKING.lock().unwrap_or_else(|e| e.into_inner());
    // A failure leaves the last cut, or nothing: the bar then draws its own.
    let _ = cut_spike(tools, &exe.with_file_name("Resources"), file);
    file.is_file().then(|| file.to_path_buf())
}

fn cut_spike(tools: &Tools, resources: &Path, file: &Path) -> Result<()> {
    const PICTURE: &str = "spike_01_001.png";
    let sheet = resources.join("GJ_GameSheet-uhd.png");
    let list = resources.join("GJ_GameSheet-uhd.plist");
    let changed = modified(&sheet)?.max(modified(&list)?);
    if modified(file).is_ok_and(|made| made >= changed) {
        return Ok(());
    }
    let sprite = Sprite::find(&std::fs::read_to_string(&list)?, PICTURE).ok_or_else(|| Error::ToolFailed {
        tool: "Geometry Dash art",
        message: format!("{PICTURE} is not in the game's files"),
    })?;
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir)?;
    }
    // Written aside first, so half a picture is never left behind.
    let aside = file.with_extension("making.png");
    let side = sprite.reach();
    let mut ffmpeg = command(&tools.ffmpeg);
    ffmpeg.args(["-v", "error", "-y", "-i"]).arg(&sheet);
    ffmpeg.args(["-vf", &format!("format=rgba,{}", sprite.filter((side, side))), "-frames:v", "1"]).arg(&aside);
    run("ffmpeg", &mut ffmpeg)?;
    std::fs::rename(&aside, file)?;
    Ok(())
}

/// Cut the faces again if any is missing or older than the game's files.
fn refresh(tools: &Tools, resources: &Path, dir: &Path) -> Result<()> {
    let sheet = resources.join(format!("{SHEET}.png"));
    let list = resources.join(format!("{SHEET}.plist"));
    // Both count: a game update may replace one a moment before the other.
    let changed = modified(&sheet)?.max(modified(&list)?);
    if FACES.iter().all(|(name, _)| modified(&dir.join(file_name(name))).is_ok_and(|made| made >= changed)) {
        return Ok(());
    }
    cut(tools, &sheet, &std::fs::read_to_string(&list)?, dir)
}

pub(crate) fn modified(file: &Path) -> std::io::Result<SystemTime> {
    std::fs::metadata(file)?.modified()
}

fn file_name(difficulty: &str) -> String {
    format!("{}.png", difficulty.to_lowercase().replace(' ', "-"))
}

/// Cut every face in one FFmpeg run. They are written aside first, so a run
/// that is interrupted never leaves half a picture behind.
fn cut(tools: &Tools, sheet: &Path, list: &str, dir: &Path) -> Result<()> {
    let aside = dir.join("making");
    std::fs::create_dir_all(&aside)?;

    let mut filters = format!("[0:v]format=rgba,split={}", FACES.len());
    (0..FACES.len()).for_each(|i| filters += &format!("[s{i}]"));
    for (i, (_, picture)) in FACES.iter().enumerate() {
        let sprite = Sprite::find(list, picture).ok_or_else(|| Error::ToolFailed {
            tool: "Geometry Dash icons",
            message: format!("{picture} is not in the game's files"),
        })?;
        let canvas = if picture.starts_with("GJ_big") { BIG_CANVAS } else { CANVAS };
        filters += &format!(";[s{i}]{}[f{i}]", sprite.filter(canvas));
    }

    let mut ffmpeg = command(&tools.ffmpeg);
    ffmpeg.args(["-v", "error", "-y", "-i"]).arg(sheet).args(["-filter_complex", &filters]);
    for (i, (name, _)) in FACES.iter().enumerate() {
        ffmpeg.args(["-map", &format!("[f{i}]"), "-frames:v", "1"]).arg(aside.join(file_name(name)));
    }
    run("ffmpeg", &mut ffmpeg)?;

    for (name, _) in FACES {
        std::fs::rename(aside.join(file_name(name)), dir.join(file_name(name)))?;
    }
    let _ = std::fs::remove_dir(&aside);
    Ok(())
}

/// Where a picture sits in the sheet, as the sheet's .plist describes it.
#[derive(Debug, PartialEq)]
pub(crate) struct Sprite {
    x: i32,
    y: i32,
    /// Size when upright.
    width: i32,
    height: i32,
    /// Stored turned a quarter clockwise.
    rotated: bool,
    /// How far the picture's centre was from its original's (up is positive).
    offset: (i32, i32),
}

impl Sprite {
    pub(crate) fn find(list: &str, picture: &str) -> Option<Self> {
        let entry = list.split_once(&format!("<key>{picture}</key>"))?.1.split_once("</dict>")?.0;
        let field = |key: &str| Some(entry.split_once(&format!("<key>{key}</key>"))?.1.trim_start());
        let numbers = |key: &str| -> Option<Vec<i32>> {
            let text = field(key)?.strip_prefix("<string>")?.split_once("</string>")?.0;
            text.split(',').map(|n| n.trim_matches(|c: char| "{} ".contains(c)).parse().ok()).collect()
        };
        let &[x, y, width, height] = numbers("textureRect")?.as_slice() else { return None };
        let &[right, up] = numbers("spriteOffset")?.as_slice() else { return None };
        Some(Self { x, y, width, height, rotated: field("textureRotated")?.starts_with("<true"), offset: (right, up) })
    }

    /// The canvas side that holds it whole when centred, offset included.
    pub(crate) fn reach(&self) -> i32 {
        (self.width + 2 * self.offset.0.abs()).max(self.height + 2 * self.offset.1.abs())
    }

    /// The FFmpeg filter that cuts it out, upright and centred on the canvas.
    pub(crate) fn filter(&self, canvas: (i32, i32)) -> String {
        let Self { x, y, width, height, .. } = self;
        let cut = if self.rotated {
            format!("crop={height}:{width}:{x}:{y},transpose=cclock")
        } else {
            format!("crop={width}:{height}:{x}:{y}")
        };
        let left = (canvas.0 - width) / 2 + self.offset.0;
        let top = (canvas.1 - height) / 2 - self.offset.1;
        format!("{cut},pad={}:{}:{left}:{top}:color=black@0", canvas.0, canvas.1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_turned_sprite_from_the_list() {
        let list = "<key>a.png</key><dict><key>spriteOffset</key><string>{9,9}</string></dict>
            <key>b.png</key> <dict><key>aliases</key><array/>
            <key>spriteOffset</key> <string>{0,5}</string>
            <key>textureRect</key> <string>{{3655,902},{160,134}}</string>
            <key>textureRotated</key> <true/></dict>";
        let sprite = Sprite::find(list, "b.png").unwrap();
        assert_eq!(sprite, Sprite { x: 3655, y: 902, width: 160, height: 134, rotated: true, offset: (0, 5) });
        assert_eq!(sprite.filter(CANVAS), "crop=134:160:3655:902,transpose=cclock,pad=160:144:0:0:color=black@0");
        assert_eq!(Sprite::find(list, "a.png"), None, "an entry never borrows the next one's fields");
        assert_eq!(Sprite::find(list, "c.png"), None);
    }

    /// Cuts the faces from this machine's game:
    /// `GD_EXE=... FACES_DIR=... cargo test real_faces -- --ignored`.
    #[test]
    #[ignore]
    fn real_faces() {
        let var = |name| PathBuf::from(std::env::var_os(name).unwrap());
        let (exe, dir) = (var("GD_EXE"), var("FACES_DIR"));
        let tools = Tools::locate(&[]).unwrap();
        let made = faces(&tools, &exe, &dir).unwrap();
        assert_eq!(made.len(), FACES.len());
        let gone = faces(&tools, Path::new("C:\\no such game\\GeometryDash.exe"), &dir).unwrap();
        assert_eq!(gone, made, "faces made before outlive the game");
    }
}
