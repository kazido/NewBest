//! Grabbing a single frame from a clip as a JPEG.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::tools::{command, run, Tools};
use crate::Result;

/// Default thumbnail width in pixels. Height follows the clip's aspect ratio.
pub const DEFAULT_WIDTH: u32 = 480;

/// Widest frame kept for a banner. Narrower clips keep their own width.
pub const BANNER_MAX_WIDTH: u32 = 2560;

/// Ends a banner's file name. Changed whenever banners are made differently,
/// so the old ones are replaced.
const BANNER_SUFFIX: &str = "-banner-busy.jpg";

/// Width of a level row's picture.
const ART_WIDTH: u32 = 720;
const ART_SUFFIX: &str = "-art-busy.jpg";
/// Remembers where a clip's busiest frame is, so it is only looked for once.
const BUSY_SUFFIX: &str = "-busy.txt";

/// Frames looked at to find the busiest one.
const SAMPLES: u32 = 8;
/// Clips often stutter for a moment at the start, and end on a pause or death
/// screen, so neither end is looked at.
const SKIP_START_SECS: f64 = 3.0;
const SKIP_END_SECS: f64 = 5.0;
/// Size of the grey copy a frame is judged on.
const GRID: (usize, usize) = (64, 36);
/// Below this average brightness a frame counts for less.
const DIM: f64 = 45.0;

/// The busiest frame of a clip: when it is, and how much there is to see.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Moment {
    pub at_secs: f64,
    pub score: f64,
}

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
    frame(tools, input, output, at_secs, &width.to_string(), 3, false)
}

/// `width` is FFmpeg's width expression; `quality` its JPEG scale (lower is better).
/// `nearest_key` takes the keyframe before `at_secs`, as `busiest` judged it.
fn frame(tools: &Tools, input: &Path, output: &Path, at_secs: f64, width: &str, quality: u8, nearest_key: bool) -> Result<()> {
    if let Some(parent) = output.parent() {
        std::fs::create_dir_all(parent)?;
    }

    run(
        "ffmpeg",
        command(&tools.ffmpeg)
            .args(["-v", "error", "-y"])
            .args(if nearest_key { &["-noaccurate_seek"][..] } else { &[] })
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

/// How much there is to see in a grey frame of `GRID` size: the average step
/// between neighbouring pixels, marked down when the frame is dark.
fn detail(grey: &[u8]) -> f64 {
    let (w, h) = GRID;
    if grey.len() < w * h {
        return 0.0;
    }
    let (mut light, mut edges) = (0u64, 0u64);
    for y in 0..h {
        for x in 0..w {
            let here = grey[y * w + x];
            light += u64::from(here);
            if x > 0 {
                edges += u64::from(here.abs_diff(grey[y * w + x - 1]));
            }
            if y > 0 {
                edges += u64::from(here.abs_diff(grey[(y - 1) * w + x]));
            }
        }
    }
    let pixels = (w * h) as f64;
    edges as f64 / pixels * (light as f64 / pixels / DIM).min(1.0)
}

/// When to look, spread over the clip away from both ends.
fn sample_times(duration_ms: u64) -> impl Iterator<Item = f64> {
    let duration = duration_ms as f64 / 1000.0;
    let start = SKIP_START_SECS.min(duration / 2.0);
    let end = (duration - SKIP_END_SECS).max(start);
    (0..SAMPLES).map(move |i| start + (end - start) * f64::from(i) / f64::from(SAMPLES - 1))
}

/// Looking takes many FFmpeg runs; pages ask for many clips at once.
static LOOKING: Mutex<()> = Mutex::new(());

/// The busiest frame of a clip, remembered in `dir`. The file name carries the
/// clip's size, so a trimmed clip is looked at again.
pub fn busiest(tools: &Tools, input: &Path, duration_ms: u64, dir: &Path, clip_id: i64, size_bytes: u64) -> Result<Moment> {
    let name = format!("{clip_id}-{size_bytes}{BUSY_SUFFIX}");
    let _looking = LOOKING.lock().unwrap_or_else(|e| e.into_inner());
    let saved = std::fs::read_to_string(dir.join(&name)).ok().and_then(|text| {
        let (at, score) = text.trim().split_once(' ')?;
        Some(Moment { at_secs: at.parse().ok()?, score: score.parse().ok()? })
    });
    if let Some(moment) = saved {
        return Ok(moment);
    }

    let mut best: Option<Moment> = None;
    let mut failed = None;
    for at_secs in sample_times(duration_ms) {
        let grey = run(
            "ffmpeg",
            command(&tools.ffmpeg)
                .args(["-v", "error", "-noaccurate_seek", "-ss", &format!("{at_secs:.3}")])
                .arg("-i")
                .arg(input)
                .args(["-frames:v", "1", "-vf", &format!("scale={}:{}", GRID.0, GRID.1)])
                .args(["-pix_fmt", "gray", "-f", "rawvideo", "-"]),
        );
        match grey {
            Ok(out) => {
                let score = detail(&out.stdout);
                if best.is_none_or(|b| score > b.score) {
                    best = Some(Moment { at_secs, score });
                }
            }
            Err(e) => failed = Some(e),
        }
    }
    let Some(best) = best else {
        return Err(failed.expect("at least one frame was tried"));
    };
    std::fs::create_dir_all(dir)?;
    remove_older(dir, clip_id, BUSY_SUFFIX);
    std::fs::write(dir.join(name), format!("{:.3} {:.3}", best.at_secs, best.score))?;
    Ok(best)
}

/// Remove the clip's pictures of one kind made for an earlier size of it.
fn remove_older(dir: &Path, clip_id: i64, suffix: &str) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    let prefix = format!("{clip_id}-");
    for entry in entries.flatten() {
        let file = entry.file_name().to_string_lossy().into_owned();
        if file.starts_with(&prefix) && file.ends_with(suffix) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// The frame at a clip's busiest moment, made on first use and kept in `dir`.
#[allow(clippy::too_many_arguments)]
fn busy_picture(
    tools: &Tools,
    input: &Path,
    at_secs: f64,
    dir: &Path,
    clip_id: i64,
    size_bytes: u64,
    suffix: &str,
    width: u32,
) -> Result<PathBuf> {
    let path = dir.join(format!("{clip_id}-{size_bytes}{suffix}"));
    if !path.is_file() {
        remove_older(dir, clip_id, suffix);
        frame(tools, input, &path, at_secs, &format!("'min({width},iw)'"), 2, true)?;
    }
    Ok(path)
}

/// A level row's picture of this clip, and how much there is to see in it.
pub fn art(tools: &Tools, input: &Path, duration_ms: u64, dir: &Path, clip_id: i64, size_bytes: u64) -> Result<(PathBuf, f64)> {
    let moment = busiest(tools, input, duration_ms, dir, clip_id, size_bytes)?;
    let path = busy_picture(tools, input, moment.at_secs, dir, clip_id, size_bytes, ART_SUFFIX, ART_WIDTH)?;
    Ok((path, moment.score))
}

/// The large banner frame for a clip, at its busiest moment.
pub fn banner(tools: &Tools, input: &Path, duration_ms: u64, dir: &Path, clip_id: i64, size_bytes: u64) -> Result<PathBuf> {
    let moment = busiest(tools, input, duration_ms, dir, clip_id, size_bytes)?;
    // Banners made the earlier ways are not used any more.
    remove_older(dir, clip_id, "-banner.jpg");
    remove_older(dir, clip_id, "-banner-full.jpg");
    busy_picture(tools, input, moment.at_secs, dir, clip_id, size_bytes, BANNER_SUFFIX, BANNER_MAX_WIDTH)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_detailed_frame_beats_a_flat_or_dark_one() {
        let stripes = |low: u8, high: u8| (0..GRID.0 * GRID.1).map(|i| if i % 2 == 0 { low } else { high }).collect::<Vec<_>>();
        let flat = vec![128; GRID.0 * GRID.1];
        assert_eq!(detail(&flat), 0.0);
        assert!(detail(&stripes(60, 200)) > detail(&stripes(0, 30)));
        assert_eq!(detail(&[]), 0.0);
    }

    #[test]
    fn looks_away_from_both_ends() {
        let times: Vec<_> = sample_times(60_000).collect();
        assert_eq!((times.len(), times[0], times[times.len() - 1]), (SAMPLES as usize, 3.0, 55.0));
        assert!(sample_times(2_000).all(|t| t == 1.0));
    }
}
