//! Which percent of its level a clip shows at each moment, for splicing runs.
//!
//! Two sources. The game mod records the percentage as the attempt is played,
//! which is exact but has to be lined up with the video: where the video sits in
//! time is only known to within a moment. The percentage can also be read off
//! the video itself ([`crate::media::percent`]), which is used on its own for
//! older clips and to line the mod's record up. What is found is kept beside the
//! library, as the mod's log may not last.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::gd::Capture;
use crate::library::{Clip, Library};
use crate::media::percent::read_curve;
use crate::media::Tools;
use crate::{Error, Result};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Source {
    Mod,
    Screen,
    None,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Curve {
    pub source: Source,
    /// (seconds into the clip, percent).
    pub points: Vec<(f64, f64)>,
    /// A mod record not yet lined up with the picture.
    #[serde(default)]
    unaligned: bool,
}

/// An attempt has to be in a clip at least this long to count as its own.
const MIN_OVERLAP_MS: i64 = 3_000;
/// The mod's record is never off by more than this.
const MAX_SHIFT: f64 = 3.0;

fn cache_path(library: &Library, clip: &Clip) -> PathBuf {
    let data = library.thumbs_dir().parent().unwrap_or(Path::new("."));
    // The size changes when a clip is trimmed, which moves every moment in it.
    data.join("gd-curves").join(format!("{}-{}.json", clip.id, clip.size_bytes))
}

fn store(path: &Path, curve: &Curve) -> Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(path, serde_json::to_vec(curve).map_err(std::io::Error::other)?)?;
    Ok(())
}

/// The mod's samples as points of a video that began at `video_start_ms`.
fn on_video(samples: &[(i64, f64)], attempt_start_ms: i64, video_start_ms: i64, seconds: f64) -> Vec<(f64, f64)> {
    samples
        .iter()
        .map(|&(ms, percent)| ((attempt_start_ms + ms - video_start_ms) as f64 / 1000.0, percent))
        .filter(|&(t, _)| (0.0..=seconds).contains(&t))
        .collect()
}

/// Keep the record that came with a captured attempt, for the clip cut from it.
pub fn keep_capture(library: &Library, clip: &Clip, capture: &Capture, video_start_ms: i64) -> Result<()> {
    let seconds = clip.duration_ms as f64 / 1000.0;
    let points = on_video(&capture.samples, capture.start_ms, video_start_ms, seconds);
    if points.is_empty() {
        return Ok(());
    }
    store(&cache_path(library, clip), &Curve { source: Source::Mod, points, unaligned: true })
}

/// The mod's record of the attempt a replay shows, found by time: the one that
/// overlaps the video most. `created_ms` is when the replay was saved.
fn from_log(log: &Path, created_ms: i64, duration_ms: u64) -> Vec<(f64, f64)> {
    #[derive(Deserialize)]
    struct Line {
        #[serde(default)]
        start_ms: i64,
        #[serde(default)]
        samples: Vec<(i64, f64)>,
    }
    let Ok(text) = std::fs::read_to_string(log) else { return Vec::new() };
    let video_start = created_ms - duration_ms as i64;
    let overlap = |line: &Line| {
        let end = line.start_ms + line.samples.last().map_or(0, |s| s.0);
        end.min(created_ms) - line.start_ms.max(video_start)
    };
    text.lines()
        .filter(|l| l.contains("\"samples\""))
        .filter_map(|l| serde_json::from_str::<Line>(l).ok())
        .filter(|line| overlap(line) >= MIN_OVERLAP_MS)
        .max_by_key(|line| overlap(line))
        .map_or_else(Vec::new, |line| {
            on_video(&line.samples, line.start_ms, video_start, duration_ms as f64 / 1000.0)
        })
}

/// The first moment `points` reach `percent`.
fn time_of(points: &[(f64, f64)], percent: f64) -> Option<f64> {
    let after = points.iter().position(|&(_, p)| p >= percent)?;
    let (t1, p1) = points[after];
    let (t0, p0) = *points.get(after.checked_sub(1)?)?;
    Some(t0 + (t1 - t0) * (percent - p0) / (p1 - p0))
}

/// How many seconds the record has to move to match the picture.
fn shift(record: &[(f64, f64)], screen: &[(f64, f64)]) -> Option<f64> {
    let mut differences: Vec<f64> = screen.iter().filter_map(|&(t, p)| Some(t - time_of(record, p)?)).collect();
    differences.sort_by(f64::total_cmp);
    differences.get(differences.len() / 2).copied().filter(|d| d.abs() <= MAX_SHIFT)
}

/// The percentage curve of clip `id`, worked out once and then kept.
pub fn curve_for(library: &Library, tools: &Tools, id: i64, log: Option<&Path>) -> Result<Curve> {
    let clip = library.get(id)?.ok_or_else(|| Error::Join("This clip is no longer in the library.".into()))?;
    let cache = cache_path(library, &clip);
    let kept: Option<Curve> = std::fs::read(&cache).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
    if let Some(curve) = kept.as_ref().filter(|c| !c.unaligned) {
        return Ok(curve.clone());
    }
    let record = match kept {
        Some(curve) => curve.points,
        None => log.map_or_else(Vec::new, |log| from_log(log, clip.created_at_ms, clip.duration_ms)),
    };
    let screen = read_curve(tools, Path::new(&clip.path))?;
    let curve = if record.is_empty() {
        let source = if screen.is_empty() { Source::None } else { Source::Screen };
        Curve { source, points: screen, unaligned: false }
    } else {
        let by = shift(&record, &screen).unwrap_or(0.0);
        let points = record.iter().map(|&(t, p)| (t + by, p)).filter(|&(t, _)| t >= 0.0).collect();
        Curve { source: Source::Mod, points, unaligned: false }
    };
    // Nothing found is not kept: the mod may only write the attempt later.
    if curve.source != Source::None {
        store(&cache, &curve)?;
    }
    Ok(curve)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_mods_record_is_found_by_time_and_lined_up_with_the_picture() {
        let log = std::env::temp_dir().join(format!("clipdeck-curve-{}.jsonl", std::process::id()));
        let samples: Vec<(i64, f64)> = (0..40).map(|n| (n * 250, n as f64)).collect();
        let line = |start: i64| serde_json::json!({ "type": "attempt", "start_ms": start, "samples": samples }).to_string();
        // An old attempt, then the one inside a 20 s replay saved at 120 s.
        std::fs::write(&log, format!("{}\n{}\n{{\"type\":\"level_exit\"}}\n", line(10_000), line(105_000))).unwrap();
        let record = from_log(&log, 120_000, 20_000);
        assert_eq!((record[0], record.len()), ((5.0, 0.0), 40));
        assert!(from_log(&log, 500_000, 20_000).is_empty());

        // The picture shows every percent 0.4 s later than the record says.
        let screen: Vec<(f64, f64)> = record.iter().step_by(3).map(|&(t, p)| (t + 0.4, p)).collect();
        assert!((shift(&record, &screen).unwrap() - 0.4).abs() < 1e-9);
        assert_eq!(shift(&record, &[]), None);
        let _ = std::fs::remove_file(&log);
    }
}
