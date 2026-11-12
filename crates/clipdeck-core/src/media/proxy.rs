//! A small, every-frame-is-a-keyframe copy of a clip, used only for scrubbing.
//!
//! Jumping to an exact frame in a normal clip means decoding from the keyframe
//! before it, which is far too slow to follow a dragged playhead. In this copy
//! every frame stands alone, so a video element can show any frame at once.

use std::path::Path;

use super::tools::{command, run, Tools};
use crate::Result;

/// Oldest proxies are deleted once the folder grows past this.
const MAX_CACHE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// Make the scrubbing copy of `input` at `output`, unless it already exists.
pub fn ensure(tools: &Tools, input: &Path, output: &Path) -> Result<()> {
    if output.is_file() {
        return Ok(());
    }
    if let Some(folder) = output.parent() {
        std::fs::create_dir_all(folder)?;
        prune(folder, output);
    }

    // Written under another name first, so a half-finished file is never used.
    let partial = output.with_extension("part");
    let made = run(
        "ffmpeg",
        command(&tools.ffmpeg)
            .args(["-v", "error", "-y"])
            .arg("-i")
            .arg(input)
            .args(["-an", "-vf", "scale=-2:360"])
            .args(["-c:v", "libx264", "-preset", "ultrafast", "-crf", "28"])
            .args(["-g", "1", "-keyint_min", "1", "-pix_fmt", "yuv420p"])
            .args(["-movflags", "+faststart", "-f", "mp4"])
            .arg(&partial),
    );
    if let Err(e) = made {
        let _ = std::fs::remove_file(&partial);
        return Err(e);
    }
    std::fs::rename(&partial, output)?;
    Ok(())
}

/// Delete the oldest files in `folder` while it is over the size limit.
fn prune(folder: &Path, keep: &Path) {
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
