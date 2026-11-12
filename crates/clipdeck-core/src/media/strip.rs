//! A "filmstrip": many tiny frames of a clip packed into one picture, so the
//! player can show what is at any moment while you drag, without decoding video.

use std::path::Path;

use serde::Serialize;

use super::tools::{command, run, Tools};
use crate::Result;

pub const FRAME_WIDTH: u32 = 256;
pub const FRAME_HEIGHT: u32 = 144;
const COLUMNS: u32 = 12;
/// A frame every 0.2 seconds, but never more than this many frames in total.
const MIN_INTERVAL: f64 = 0.2;
const MAX_FRAMES: f64 = 360.0;
/// The cache folder is trimmed to this size, oldest files first.
const MAX_CACHE_BYTES: u64 = 300 * 1024 * 1024;

/// Where the frames are inside the picture.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    pub columns: u32,
    pub rows: u32,
    pub frame_width: u32,
    pub frame_height: u32,
    /// Seconds between frames. Frame `n` shows the clip at `n * interval`.
    pub interval: f64,
    pub frames: u32,
}

pub fn layout(duration_secs: f64) -> Layout {
    let interval = (duration_secs / MAX_FRAMES).max(MIN_INTERVAL);
    let frames = ((duration_secs / interval).ceil() as u32).max(1);
    Layout {
        columns: COLUMNS,
        rows: frames.div_ceil(COLUMNS),
        frame_width: FRAME_WIDTH,
        frame_height: FRAME_HEIGHT,
        interval,
        frames,
    }
}

/// Make the filmstrip of `input` at `output`, unless it already exists.
pub fn ensure(tools: &Tools, input: &Path, output: &Path, duration_secs: f64) -> Result<Layout> {
    let layout = layout(duration_secs);
    if output.is_file() {
        return Ok(layout);
    }
    if let Some(folder) = output.parent() {
        std::fs::create_dir_all(folder)?;
        prune(folder, output);
    }

    let filter = format!(
        "fps=1/{interval},scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,tile={cols}x{rows}",
        interval = layout.interval,
        w = FRAME_WIDTH,
        h = FRAME_HEIGHT,
        cols = layout.columns,
        rows = layout.rows,
    );
    // Written under another name first, so a half-finished picture is never used.
    let partial = output.with_extension("part");
    let made = run(
        "ffmpeg",
        command(&tools.ffmpeg)
            .args(["-v", "error", "-y"])
            .arg("-i")
            .arg(input)
            .args(["-an", "-vf", &filter])
            .args(["-frames:v", "1", "-q:v", "8", "-f", "image2"])
            .arg(&partial),
    );
    if let Err(e) = made {
        let _ = std::fs::remove_file(&partial);
        return Err(e);
    }
    std::fs::rename(&partial, output)?;
    Ok(layout)
}

/// Delete leftovers of older layouts, then the oldest files while the folder is over the size limit.
fn prune(folder: &Path, keep: &Path) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_lowercase();
        let old_layout = name.ends_with(".jpg") && !name.ends_with("-v2.jpg");
        if (old_layout || name.ends_with(".part")) && entry.path() != keep {
            let _ = std::fs::remove_file(entry.path());
        }
    }
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    let mut files: Vec<(std::time::SystemTime, u64, std::path::PathBuf)> = entries
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok()?;
            meta.is_file().then(|| (meta.modified().unwrap_or(std::time::UNIX_EPOCH), meta.len(), e.path()))
        })
        .collect();
    let mut total: u64 = files.iter().map(|f| f.1).sum();
    files.sort_by_key(|f| f.0);
    for (_, size, path) in files {
        if total <= MAX_CACHE_BYTES {
            break;
        }
        if path != keep && std::fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(size);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layout_follows_the_length() {
        let short = layout(10.0);
        assert_eq!((short.interval, short.frames, short.rows), (0.2, 50, 5));
        let long = layout(600.0);
        assert!(long.frames <= 361 && long.interval > 1.5, "{long:?}");
        assert_eq!(long.rows, long.frames.div_ceil(12));
    }
}
