
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use super::tools::{command, run, Tools};
use crate::Result;

pub const DEFAULT_WIDTH: u32 = 480;

pub const BANNER_MAX_WIDTH: u32 = 2560;

pub const POSTER_MAX_WIDTH: u32 = 1600;
const POSTER_SUFFIX: &str = "-poster.jpg";

const BANNER_SUFFIX: &str = "-banner-mid.jpg";
const COLOUR_SUFFIX: &str = "-colour.txt";

const SAMPLES: u32 = 8;
const SKIP_START_SECS: f64 = 3.0;
const SKIP_END_SECS: f64 = 5.0;
const GRID: (usize, usize) = (64, 36);

pub fn pick_timestamp_secs(duration_ms: u64) -> f64 {
    let duration = duration_ms as f64 / 1000.0;
    (duration * 0.15).min(10.0)
}

const CHOSEN_MARK: &str = "-at";

pub fn chosen_name(clip_id: i64, at_ms: u64) -> String {
    format!("{clip_id}{CHOSEN_MARK}{at_ms}.jpg")
}

pub fn chosen_at_ms(thumb: &Path) -> Option<u64> {
    thumb.file_stem()?.to_str()?.split_once(CHOSEN_MARK)?.1.parse().ok()
}

pub fn generate(
    tools: &Tools,
    input: &Path,
    output: &Path,
    at_secs: f64,
    width: u32,
) -> Result<()> {
    frame(tools, input, output, at_secs, &width.to_string(), 3)
}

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

const HUD_ROWS: usize = 4;
const HUES: usize = 24;
const MIN_VIVID: f64 = 0.03;

#[derive(Default)]
struct Palette {
    hues: [(f64, [f64; 3]); HUES],
    pixels: usize,
    vivid: usize,
}

impl Palette {
    fn add(&mut self, rgb: &[u8]) {
        for pixel in rgb.chunks_exact(3).skip(GRID.0 * HUD_ROWS) {
            self.pixels += 1;
            let [r, g, b] = [pixel[0], pixel[1], pixel[2]].map(|v| f64::from(v) / 255.0);
            let (max, min) = (r.max(g).max(b), r.min(g).min(b));
            let saturation = if max > 0.0 { (max - min) / max } else { 0.0 };
            if max < 0.2 || saturation < 0.25 {
                continue;
            }
            self.vivid += 1;
            let weight = saturation * max;
            let bin = &mut self.hues[(hue(r, g, b) * HUES as f64) as usize % HUES];
            bin.0 += weight;
            for (sum, v) in bin.1.iter_mut().zip([r, g, b]) {
                *sum += v * weight;
            }
        }
    }

    fn colour(&self) -> Option<[u8; 3]> {
        if (self.vivid as f64) < self.pixels as f64 * MIN_VIVID || self.vivid == 0 {
            return None;
        }
        // Neighbouring groups count together, so a hue on a boundary is not split.
        let near = |i: usize| [(i + HUES - 1) % HUES, i, (i + 1) % HUES];
        let total = |i: usize| near(i).iter().map(|&j| self.hues[j].0).sum::<f64>();
        let best = (0..HUES).max_by(|&a, &b| total(a).total_cmp(&total(b)))?;
        let mut sums = [0.0; 3];
        for j in near(best) {
            for (sum, v) in sums.iter_mut().zip(self.hues[j].1) {
                *sum += v;
            }
        }
        let [r, g, b] = sums.map(|v| v / total(best));
        let (max, min) = (r.max(g).max(b), r.min(g).min(b));
        let lightness = (max + min) / 2.0;
        let saturation = (max - min) / (1.0 - (2.0 * lightness - 1.0).abs()).max(f64::EPSILON);
        // Blues look darker than other hues at the same lightness.
        let h = hue(r, g, b);
        let floor = if (0.6..0.8).contains(&h) { 0.68 } else { 0.6 };
        Some(from_hsl(h, saturation.clamp(0.5, 0.85), lightness.clamp(floor, 0.72)))
    }
}

fn hue(r: f64, g: f64, b: f64) -> f64 {
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let span = max - min;
    if span == 0.0 {
        return 0.0;
    }
    let sixths = if max == r {
        ((g - b) / span).rem_euclid(6.0)
    } else if max == g {
        (b - r) / span + 2.0
    } else {
        (r - g) / span + 4.0
    };
    sixths / 6.0
}

fn from_hsl(hue: f64, saturation: f64, lightness: f64) -> [u8; 3] {
    let amount = saturation * lightness.min(1.0 - lightness);
    [0.0, 8.0, 4.0].map(|n| {
        let k = (n + hue * 12.0) % 12.0;
        ((lightness - amount * (k - 3.0).min(9.0 - k).clamp(-1.0, 1.0)) * 255.0).round() as u8
    })
}

fn sample_times(duration_ms: u64) -> impl Iterator<Item = f64> {
    let duration = duration_ms as f64 / 1000.0;
    let start = SKIP_START_SECS.min(duration / 2.0);
    let end = (duration - SKIP_END_SECS).max(start);
    (0..SAMPLES).map(move |i| start + (end - start) * f64::from(i) / f64::from(SAMPLES - 1))
}

static LOOKING: Mutex<()> = Mutex::new(());

pub fn clip_colour(tools: &Tools, input: &Path, duration_ms: u64, dir: &Path, clip_id: i64, size_bytes: u64) -> Result<Option<[u8; 3]>> {
    let path = dir.join(format!("{clip_id}-{size_bytes}{COLOUR_SUFFIX}"));
    // "-" is a clip with no clear colour.
    let saved = || std::fs::read_to_string(&path).ok().map(|text| {
        let color = u32::from_str_radix(text.trim(), 16).ok();
        color.map(|c| [(c >> 16) as u8, (c >> 8) as u8, c as u8])
    });
    // What is already known never waits for a clip being looked at.
    if let Some(color) = saved() {
        return Ok(color);
    }
    let _looking = LOOKING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(color) = saved() {
        return Ok(color);
    }

    let mut palette = Palette::default();
    let mut failed = None;
    for at_secs in sample_times(duration_ms) {
        let small = run(
            "ffmpeg",
            command(&tools.ffmpeg)
                .args(["-v", "error", "-noaccurate_seek", "-ss", &format!("{at_secs:.3}")])
                .arg("-i")
                .arg(input)
                .args(["-frames:v", "1", "-vf", &format!("scale={}:{}", GRID.0, GRID.1)])
                .args(["-pix_fmt", "rgb24", "-f", "rawvideo", "-"]),
        );
        match small {
            Ok(out) => palette.add(&out.stdout),
            Err(e) => failed = Some(e),
        }
    }
    if palette.pixels == 0 {
        if let Some(e) = failed {
            return Err(e);
        }
    }
    std::fs::create_dir_all(dir)?;
    remove_older(dir, clip_id, COLOUR_SUFFIX);
    let color = palette.colour();
    let text = color.map_or_else(|| "-".into(), |[r, g, b]| format!("{r:02x}{g:02x}{b:02x}"));
    std::fs::write(&path, text)?;
    Ok(color)
}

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

pub fn banner(tools: &Tools, input: &Path, duration_ms: u64, chosen_ms: Option<u64>, dir: &Path, clip_id: i64, size_bytes: u64) -> Result<PathBuf> {
    let mark = chosen_ms.map_or_else(String::new, |ms| format!("{CHOSEN_MARK}{ms}"));
    let path = dir.join(format!("{clip_id}-{size_bytes}{mark}{BANNER_SUFFIX}"));
    if !path.is_file() {
        // Also the pictures made the earlier ways, which are not used any more.
        for old in [BANNER_SUFFIX, "-banner.jpg", "-banner-full.jpg", "-banner-busy.jpg", "-art-busy.jpg", "-busy.txt"] {
            remove_older(dir, clip_id, old);
        }
        let width = format!("'min({BANNER_MAX_WIDTH},iw)'");
        // A trim may have left the clip shorter than the picked moment.
        let at_secs = chosen_ms
            .filter(|&ms| ms < duration_ms)
            .map_or_else(|| duration_ms as f64 / 2000.0, |ms| ms as f64 / 1000.0);
        frame(tools, input, &path, at_secs, &width, 2)?;
    }
    Ok(path)
}

pub fn poster(tools: &Tools, input: &Path, duration_ms: u64, chosen_ms: Option<u64>, dir: &Path, clip_id: i64, size_bytes: u64) -> Result<PathBuf> {
    let mark = chosen_ms.map_or_else(String::new, |ms| format!("{CHOSEN_MARK}{ms}"));
    let path = dir.join(format!("{clip_id}-{size_bytes}{mark}{POSTER_SUFFIX}"));
    if !path.is_file() {
        remove_older(dir, clip_id, POSTER_SUFFIX);
        let width = format!("'min({POSTER_MAX_WIDTH},iw)'");
        // A trim may have left the clip shorter than the picked moment.
        let at_secs = chosen_ms
            .filter(|&ms| ms < duration_ms)
            .map_or_else(|| pick_timestamp_secs(duration_ms), |ms| ms as f64 / 1000.0);
        frame(tools, input, &path, at_secs, &width, 2)?;
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takes_the_vivid_hue_and_keeps_it_readable() {
        let frame = |pixel: [u8; 3]| pixel.repeat(GRID.0 * GRID.1);
        let colour = |pixel| {
            let mut palette = Palette::default();
            palette.add(&frame(pixel));
            palette.colour()
        };
        assert_eq!(colour([10, 10, 10]), None, "black says nothing");
        assert_eq!(colour([200, 200, 200]), None, "nor does grey");
        let [r, g, b] = colour([90, 0, 0]).unwrap();
        assert!(r > 180 && g == b && g < r, "a dim red comes out as a readable red: {r} {g} {b}");
    }

    #[test]
    fn knows_a_picked_thumbnail_by_its_name() {
        assert_eq!(chosen_at_ms(Path::new(&chosen_name(7, 12_500))), Some(12_500));
        assert_eq!(chosen_at_ms(Path::new("7.jpg")), None);
    }

    #[test]
    fn looks_away_from_both_ends() {
        let times: Vec<_> = sample_times(60_000).collect();
        assert_eq!((times.len(), times[0], times[times.len() - 1]), (SAMPLES as usize, 3.0, 55.0));
        assert!(sample_times(2_000).all(|t| t == 1.0));
    }
}
