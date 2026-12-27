
use std::path::Path;

use super::tools::{command, run, Tools};
use crate::Result;

pub fn keyframes(tools: &Tools, input: &Path) -> Result<Vec<f64>> {
    let out = run(
        "ffprobe",
        command(&tools.ffprobe)
            .args(["-v", "error", "-select_streams", "v:0"])
            .args(["-show_entries", "packet=pts_time,flags:format=start_time"])
            .args(["-of", "csv"])
            .arg(input),
    )?;
    let text = String::from_utf8_lossy(&out.stdout);
    // Players and `-ss` count from where the file starts, which isn't always 0.
    let start: f64 = text
        .lines()
        .find_map(|line| line.strip_prefix("format,")?.trim().parse().ok())
        .unwrap_or(0.0);
    let mut times: Vec<f64> = text
        .lines()
        .filter_map(|line| {
            let (time, flags) = line.strip_prefix("packet,")?.split_once(',')?;
            flags.contains('K').then(|| time.trim().parse::<f64>().ok()).flatten()
        })
        .map(|time| (time - start).max(0.0))
        .collect();
    times.sort_by(|a, b| a.total_cmp(b));
    times.dedup();
    Ok(times)
}

// A lossless cut begins on the keyframe at or before the time asked for. A time
// a hair short of one goes back a whole keyframe, and in MKV FFmpeg looks 0.13 s
// earlier than asked, so it is asked for a little after the keyframe wanted.
// TS files are the other way round: they go on to the next one.
const SEEK_MARGIN: f64 = 0.2;

fn seek_point(input: &Path, keys: &[f64], start: f64, end: f64) -> f64 {
    let Some(i) = keys.iter().rposition(|&key| key <= start + 0.001) else { return start };
    let key = keys[i];
    if input.extension().is_some_and(|e| e.eq_ignore_ascii_case("ts")) {
        return (key - 0.01).max(0.0);
    }
    let next = keys.get(i + 1).copied().unwrap_or(f64::MAX).min(end);
    key + SEEK_MARGIN.min((next - key).max(0.0) / 2.0)
}

pub fn cut(tools: &Tools, input: &Path, output: &Path, start: f64, end: f64, precise: bool) -> Result<()> {
    let start = if precise { start } else { seek_point(input, &keyframes(tools, input)?, start, end) };
    let length = (end - start).max(0.01);
    let mut cmd = command(&tools.ffmpeg);
    cmd.args(["-v", "error", "-y"])
        // Before -i, so FFmpeg jumps straight to the right spot.
        .args(["-ss", &format!("{start:.3}")])
        .arg("-i")
        .arg(input)
        .args(["-t", &format!("{length:.3}")])
        .args(["-map", "0:v:0", "-map", "0:a?", "-map_metadata", "0"]);
    if precise {
        cmd.args(["-c:v", "libx264", "-preset", "fast", "-crf", "17", "-pix_fmt", "yuv420p"])
            .args(["-c:a", "aac", "-b:a", "192k"]);
    } else {
        cmd.args(["-c", "copy", "-avoid_negative_ts", "make_zero"]);
    }
    // The container follows the original, whatever the output file is called.
    let format = match input.extension().and_then(|e| e.to_str()).map(str::to_lowercase).as_deref() {
        Some("mkv") => Some("matroska"),
        Some("mp4") | Some("m4v") => Some("mp4"),
        Some("mov") => Some("mov"),
        Some("webm") => Some("webm"),
        Some("flv") => Some("flv"),
        Some("ts") => Some("mpegts"),
        Some("avi") => Some("avi"),
        _ => None,
    };
    if let Some(format) = format {
        cmd.args(["-f", format]);
    }
    cmd.arg(output);
    run("ffmpeg", &mut cmd)?;
    Ok(())
}

pub fn unique_trim_path(original: &Path, taken: impl Fn(&Path) -> bool) -> std::path::PathBuf {
    let stem = original.file_stem().unwrap_or_default().to_string_lossy();
    let extension = original
        .extension()
        .map(|e| format!(".{}", e.to_string_lossy()))
        .unwrap_or_default();
    let folder = original.parent().unwrap_or(Path::new("."));
    let mut target = folder.join(format!("{stem} (trim){extension}"));
    let mut n = 2;
    while target.exists() || taken(&target) {
        target = folder.join(format!("{stem} (trim {n}){extension}"));
        n += 1;
    }
    target
}
