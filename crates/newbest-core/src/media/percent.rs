//! Reading Geometry Dash's percentage off the recording, to know which moment
//! of a clip shows which part of the level.
//!
//! The game draws it at the top of the screen, either alone in the middle or to
//! the right of the progress bar. Both places are cut out of a few frames a
//! second and read with the text recognition built into Windows. Misreadings
//! are expected; only readings that fit one steadily advancing attempt are kept.
//!
//! The result is a [`Curve`], whatever it was made from: when the game mod
//! records the percentage itself, that only has to produce the same thing.

use std::io::Read;
use std::path::Path;
use std::process::Stdio;

use super::tools::{command, Tools};
use crate::{Error, Result};

/// (seconds into the clip, percent of the level), both only ever rising.
pub type Curve = Vec<(f64, f64)>;

const READS_PER_SECOND: f64 = 4.0;
/// The picture handed to text recognition: the two places, one above the other.
const WIDTH: usize = 640;
const HEIGHT: usize = 192;
/// Keeps only the white of the digits, as black on white. Windows finds nothing
/// in a few characters on their own ("83%"), so each row starts with a word.
const FILTER: &str = "fps=4:round=up,scale=1920:1080:flags=bicubic,format=gbrp,extractplanes=r,split[a][b];\
    [a]crop=220:56:850:0,lut=y='if(gt(val,215),0,255)',pad=640:96:220:20:white[c];\
    [b]crop=170:56:1325:0,lut=y='if(gt(val,215),0,255)',pad=640:96:220:20:white[r];\
    [c]drawtext=fontfile='C\\:/Windows/Fonts/arialbd.ttf':text=Progress:fontsize=44:fontcolor=black:x=20:y=30[c2];\
    [r]drawtext=fontfile='C\\:/Windows/Fonts/arialbd.ttf':text=Progress:fontsize=44:fontcolor=black:x=20:y=30[r2];\
    [c2][r2]vstack";

/// No level moves faster than this, in percent per second.
const MAX_SPEED: f64 = 15.0;
/// Rounding and uneven frame times.
const SLACK: f64 = 0.5;
/// Readings further apart than this are not taken to be one attempt.
const MAX_HOLE: f64 = 8.0;
/// Two readings are not one attempt when this many between them fall outside
/// them: the level started over. Misreadings here and there are fewer.
const RESTART_READINGS: usize = 4;
/// Fewer readings than this say nothing.
const MIN_READINGS: usize = 8;

/// The curve of the clip's longest attempt, or an empty one when the
/// percentage can't be read (hidden in the game, say).
pub fn read_curve(tools: &Tools, path: &Path) -> Result<Curve> {
    if !path.is_file() {
        return Err(Error::FileNotFound(path.to_path_buf()));
    }
    let reader = ocr::Reader::new()?;
    let mut child = command(&tools.ffmpeg)
        .args(["-v", "error", "-i"])
        .arg(path)
        .args(["-an", "-filter_complex", &format!("[0:v:0]{FILTER}")])
        .args(["-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut frames = child.stdout.take().expect("stdout is piped");
    let mut frame = vec![0u8; WIDTH * HEIGHT];
    let mut readings = Vec::new();
    let mut n = 0u32;
    while frames.read_exact(&mut frame).is_ok() {
        let text = match reader.read(&frame, WIDTH as i32, HEIGHT as i32) {
            Ok(text) => text,
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        };
        if let Some(percent) = parse(&text) {
            readings.push((f64::from(n) / READS_PER_SECOND, percent));
        }
        n += 1;
    }
    if !child.wait()?.success() {
        return Err(Error::ToolFailed { tool: "ffmpeg", message: format!("could not read {}", path.display()) });
    }
    Ok(steady(&readings))
}

/// Where "LEVEL COMPLETE" and then the end screen's "Attempts:" and "Jumps:"
/// appear, at half size.
const BANNER: &str = "fps=3,scale=1920:1080,crop=1500:330:210:270,scale=750:165";
const BANNER_SIZE: (usize, usize) = (750, 165);
/// The finish comes near the end of a saved replay.
const BANNER_WITHIN: &str = "-30";

/// Whether the end of the clip says the level was completed. The percentage on
/// screen can't tell: on some levels it stops at 97 or 98 at the finish.
pub fn shows_completion(tools: &Tools, path: &Path) -> Result<bool> {
    let reader = ocr::Reader::new()?;
    let mut child = command(&tools.ffmpeg)
        .args(["-v", "error", "-sseof", BANNER_WITHIN, "-i"])
        .arg(path)
        .args(["-an", "-vf", BANNER, "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut frames = child.stdout.take().expect("stdout is piped");
    let (width, height) = BANNER_SIZE;
    let mut frame = vec![0u8; width * height];
    let mut found = false;
    while !found && frames.read_exact(&mut frame).is_ok() {
        found = reader.read(&frame, width as i32, height as i32).is_ok_and(|text| says_complete(&text));
    }
    let _ = child.kill();
    let _ = child.wait();
    Ok(found)
}

/// The banner, or the end screen when a texture pack's banner can't be read.
/// "Attempt 5" at the start of a level has no colon.
fn says_complete(text: &str) -> bool {
    let upper = text.to_uppercase().replace('0', "O");
    ["OMPLETE", "COMPLET", "JUMPS"].iter().any(|word| upper.contains(word))
        || upper.split_once("ATTE").is_some_and(|(_, rest)| rest.chars().take(8).any(|c| c == ':'))
}

/// The percentage in recognised text: "41.99%", with the slips text recognition
/// makes on this font ("%" as "0/0", a lost or doubled-up point).
fn parse(text: &str) -> Option<f64> {
    text.split_whitespace().find_map(|word| {
        let number = ["0/0", "o/o", "%"].iter().find_map(|sign| word.strip_suffix(sign))?;
        let mut digits = String::new();
        let mut decimals = false;
        for c in number.chars() {
            match c {
                '0'..='9' => digits.push(c),
                'O' => digits.push('0'),
                'l' => digits.push('1'),
                '.' | ',' | '\'' => decimals = true,
                _ => return None,
            }
        }
        // Shown whole ("83%") or with two decimals; four or five digits without
        // a point have simply lost it.
        let scale = match (decimals, digits.len()) {
            (false, 1..=3) => 1.0,
            (true, 3..=5) | (false, 4..=5) => 100.0,
            _ => return None,
        };
        let percent = digits.parse::<f64>().ok()? / scale;
        (percent <= 100.0).then_some(percent)
    })
}

/// The longest chain of readings that one attempt could have produced. That
/// drops misread digits, and earlier attempts that the clip also shows.
fn steady(readings: &[(f64, f64)]) -> Curve {
    let fits = |a: (f64, f64), b: (f64, f64)| {
        let (time, gain) = (b.0 - a.0, b.1 - a.1);
        time <= MAX_HOLE && gain >= 0.0 && gain <= MAX_SPEED * time + SLACK
    };
    // For each reading: the length of the best chain ending there, and the one before it.
    let mut chain: Vec<(usize, Option<usize>)> = Vec::with_capacity(readings.len());
    for (i, &reading) in readings.iter().enumerate() {
        let before = (0..i)
            .rev()
            .take_while(|&j| reading.0 - readings[j].0 <= MAX_HOLE)
            .filter(|&j| fits(readings[j], reading))
            .filter(|&j| {
                let between = readings[j].1 - SLACK..=reading.1 + SLACK;
                readings[j + 1..i].iter().filter(|r| !between.contains(&r.1)).count() < RESTART_READINGS
            })
            .max_by_key(|&j| chain[j].0);
        chain.push((before.map_or(1, |j| chain[j].0 + 1), before));
    }
    let mut at = (0..chain.len()).max_by_key(|&i| chain[i].0).filter(|&i| chain[i].0 >= MIN_READINGS);
    let mut curve = Curve::new();
    while let Some(i) = at {
        curve.push(readings[i]);
        at = chain[i].1;
    }
    curve.reverse();
    curve
}

#[cfg(windows)]
mod ocr {
    use windows::Graphics::Imaging::{BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;

    use crate::{Error, Result};

    pub struct Reader(OcrEngine);

    fn failed(e: windows::core::Error) -> Error {
        Error::Join(format!("Windows text recognition isn't working: {}", e.message()))
    }

    impl Reader {
        pub fn new() -> Result<Self> {
            OcrEngine::TryCreateFromUserProfileLanguages().map(Reader).map_err(failed)
        }

        /// The text in a grayscale picture.
        pub fn read(&self, pixels: &[u8], width: i32, height: i32) -> Result<String> {
            let recognise = || -> windows::core::Result<String> {
                let writer = DataWriter::new()?;
                writer.WriteBytes(pixels)?;
                let bitmap =
                    SoftwareBitmap::CreateCopyFromBuffer(&writer.DetachBuffer()?, BitmapPixelFormat::Gray8, width, height)?;
                Ok(self.0.RecognizeAsync(&bitmap)?.join()?.Text()?.to_string())
            };
            recognise().map_err(failed)
        }
    }
}

#[cfg(not(windows))]
mod ocr {
    use crate::{Error, Result};

    pub struct Reader;

    impl Reader {
        pub fn new() -> Result<Self> {
            Err(Error::Join("Reading the percentage needs Windows.".into()))
        }

        pub fn read(&self, _: &[u8], _: i32, _: i32) -> Result<String> {
            Ok(String::new())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentages_are_read_through_the_usual_slips() {
        assert_eq!(parse("41.99%"), Some(41.99));
        assert_eq!(parse("41.990/0"), Some(41.99));
        assert_eq!(parse("junk 6428%"), Some(64.28));
        assert_eq!(parse(",81.160/0"), Some(81.16));
        assert_eq!(parse("so.54%"), None); // could be 8 or 5: better no reading
        assert_eq!(parse("83%"), Some(83.0));
        assert_eq!(parse("830/0"), Some(83.0));
        assert_eq!(parse("100%"), Some(100.0));
        assert_eq!(parse("2024"), None);
        assert_eq!(parse("341.00%"), None);
    }

    #[test]
    fn the_completion_banner_is_recognised() {
        assert!(says_complete("LEVEL C0MPLETE!"));
        assert!(says_complete("LEVE OMPLETE"));
        assert!(says_complete("ATTERPTS: IS"));
        assert!(!says_complete("Attempt 5"));
        assert!(!says_complete("NEW BEST! 99%"));
    }

    #[test]
    fn only_one_steady_attempt_is_kept() {
        // An earlier attempt, then the real one with one wild misreading.
        let mut readings: Vec<(f64, f64)> = (0..10).map(|n| (f64::from(n) * 0.25, 16.0 + f64::from(n) * 2.0)).collect();
        readings.extend((0..40).map(|n| (3.0 + f64::from(n) * 0.25, 16.0 + f64::from(n) * 0.5)));
        readings[20].1 = 91.0;
        let curve = steady(&readings);
        assert_eq!(curve.len(), 39);
        assert!(curve.iter().all(|&(t, p)| t >= 3.0 && p < 40.0));
        assert!(steady(&readings[..3]).is_empty());
    }
}
