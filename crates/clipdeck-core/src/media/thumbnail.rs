//! Grabbing a single frame from a clip as a JPEG.

use std::path::{Path, PathBuf};

use super::tools::{command, run, Tools};
use crate::Result;

/// Default thumbnail width in pixels. Height follows the clip's aspect ratio.
pub const DEFAULT_WIDTH: u32 = 480;

/// Widest frame kept for a banner. Narrower clips keep their own width.
pub const BANNER_MAX_WIDTH: u32 = 2560;

/// Ends a banner's file name. Changed whenever banners are made differently,
/// so the old ones are replaced.
const BANNER_SUFFIX: &str = "-banner-full.jpg";

/// Clips often stutter for a moment at the start, so banners are taken later.
const BANNER_SKIP_SECS: f64 = 3.0;

/// Pick a timestamp that avoids black or loading frames at the very start.
pub fn pick_timestamp_secs(duration_ms: u64) -> f64 {
    let duration = duration_ms as f64 / 1000.0;
    (duration * 0.15).min(10.0)
}

/// Write one frame of `input`, taken at `at_secs`, to `output` as a JPEG.
pub fn generate(
    tools: &Tools,
    input: &Path,
    output: &Path,
    at_secs: f64,
    width: u32,
) -> Result<()> {
    frame(tools, input, output, at_secs, &width.to_string(), 3)
}

/// `width` is FFmpeg's width expression; `quality` its JPEG scale (lower is better).
fn frame(tools: &Tools, input: &Path, output: &Path, at_secs: f64, width: &str, quality: u8) -> Result<()> {
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)?;
    }

    run(
        "ffmpeg",
        command(&tools.ffmpeg)
            .args(["-v", "error", "-y"])
            // -ss before -i seeks by keyframe first, so this stays fast on big files.
            .args(["-ss", &format!("{at_secs:.3}")])
            .arg("-i")
            .arg(input)
            .args(["-frames:v", "1"])
            .args(["-vf", &format!("scale={width}:-2")])
            .args(["-q:v", &quality.to_string()])
            .arg(output),
    )?;

    Ok(())
}

/// The large banner frame for a clip, made on first use and kept in `dir`.
/// The file name carries the clip's size, so a trimmed clip gets a fresh
/// frame; older frames of the same clip are removed when a new one is made.
pub fn banner(
    tools: &Tools,
    input: &Path,
    duration_ms: u64,
    dir: &Path,
    clip_id: i64,
    size_bytes: u64,
) -> Result<PathBuf> {
    let name = format!("{clip_id}-{size_bytes}{BANNER_SUFFIX}");
    let path = dir.join(&name);
    if path.is_file() {
        return Ok(path);
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        let prefix = format!("{clip_id}-");
        for entry in entries.flatten() {
            let file = entry.file_name().to_string_lossy().into_owned();
            let is_banner = file.ends_with(BANNER_SUFFIX) || file.ends_with("-banner.jpg");
            if file.starts_with(&prefix) && is_banner && file != name {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    // Past the start, but never past the middle of a very short clip.
    let middle = duration_ms as f64 / 2000.0;
    let at = pick_timestamp_secs(duration_ms).max(BANNER_SKIP_SECS.min(middle));
    frame(tools, input, &path, at, &format!("'min({BANNER_MAX_WIDTH},iw)'"), 2)?;
    Ok(path)
}
