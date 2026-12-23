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
use crate::media::percent::{read_curve, shows_completion};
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
    /// The video shows the level being completed. None until looked for.
    #[serde(default)]
    pub completed: Option<bool>,
    /// A mod record not yet lined up with the picture.
    #[serde(default)]
    unaligned: bool,
}

/// A completion can stop the on-screen percentage this far short of 100.
const NEAR_END: f64 = 90.0;
/// An attempt has to be in a clip at least this long to count as its own.
const MIN_OVERLAP_MS: i64 = 3_000;
/// The mod's record is never off by more than this.
const MAX_SHIFT: f64 = 3.0;
/// Old enough that the mod has long written the attempt.
const LOG_FINAL_MS: u128 = 24 * 60 * 60 * 1000;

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
    store(&cache_path(library, clip), &Curve { source: Source::Mod, points, completed: None, unaligned: true })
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
    // Only where the number on screen changes: a whole-number percentage stays
    // up for seconds, and only its first moment says when it was reached.
    let changes = screen.windows(2).filter(|w| w[1].1 > w[0].1).map(|w| w[1]);
    let mut differences: Vec<f64> = changes.filter_map(|(t, p)| Some(t - time_of(record, p)?)).collect();
    differences.sort_by(f64::total_cmp);
    differences.get(differences.len() / 2).copied().filter(|d| d.abs() <= MAX_SHIFT)
}

/// The percentage curve of clip `id`, worked out once and then kept.
pub fn curve_for(library: &Library, tools: &Tools, id: i64, log: Option<&Path>) -> Result<Curve> {
    let clip = library.get(id)?.ok_or_else(|| Error::Join("This clip is no longer in the library.".into()))?;
    let cache = cache_path(library, &clip);
    let mut curve = percent_of(tools, &clip, &cache, log)?;
    // Only worth looking when the run got close to the end.
    if curve.completed.is_none() && curve.points.last().is_some_and(|&(_, percent)| percent >= NEAR_END) {
        if let Ok(completed) = shows_completion(tools, Path::new(&clip.path)) {
            curve.completed = Some(completed);
            if !curve.unaligned {
                store(&cache, &curve)?;
            }
        }
    }
    Ok(curve)
}

fn percent_of(tools: &Tools, clip: &Clip, cache: &Path, log: Option<&Path>) -> Result<Curve> {
    let kept: Option<Curve> = std::fs::read(cache).ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
    if let Some(curve) = kept.as_ref().filter(|c| !c.unaligned) {
        return Ok(curve.clone());
    }
    let record = match kept {
        Some(curve) => curve.points,
        None => log.map_or_else(Vec::new, |log| from_log(log, clip.created_at_ms, clip.duration_ms)),
    };
    let screen = match read_curve(tools, Path::new(&clip.path)) {
        Ok(screen) => screen,
        // The record alone will do for now; it is lined up another time.
        Err(_) if !record.is_empty() => return Ok(Curve { source: Source::Mod, points: record, completed: None, unaligned: true }),
        Err(e) => return Err(e),
    };
    let curve = choose(record, screen);
    // "Nothing found" is only kept once the mod can't still be about to write it.
    let age = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
    if curve.source != Source::None || age.saturating_sub(clip.created_at_ms.max(0) as u128) > LOG_FINAL_MS {
        store(cache, &curve)?;
    }
    Ok(curve)
}

/// The mod's record moved to match the picture, or what was read off the
/// picture when there is no record, or the two disagree too much to be of one
/// attempt.
fn choose(record: Vec<(f64, f64)>, screen: Vec<(f64, f64)>) -> Curve {
    let by = if screen.is_empty() { Some(0.0) } else { shift(&record, &screen) };
    match by.filter(|_| !record.is_empty()) {
        Some(by) => {
            let points = record.iter().map(|&(t, p)| (t + by, p)).filter(|&(t, _)| t >= 0.0).collect();
            Curve { source: Source::Mod, points, completed: None, unaligned: false }
        }
        None => {
            let source = if screen.is_empty() { Source::None } else { Source::Screen };
            Curve { source, points: screen, completed: None, unaligned: false }
        }
    }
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
        assert_eq!(choose(record.clone(), screen).source, Source::Mod);
        // A record of some other attempt is not believed over the picture.
        let other: Vec<(f64, f64)> = record.iter().map(|&(t, p)| (t + 9.0, p)).collect();
        assert_eq!(choose(record.clone(), other).source, Source::Screen);
        assert_eq!(choose(record, Vec::new()).source, Source::Mod);
        let _ = std::fs::remove_file(&log);
    }
}
