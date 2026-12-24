//! Joining several clips into one new video.
//!
//! Each clip is first turned into a temporary piece with the same shape: its
//! video (copied as it is when every clip matches, otherwise re-encoded to one
//! size and frame rate) and the same number of audio tracks, lossless and cut
//! to exactly the video's length. The pieces are then strung together without
//! touching the video again, and the audio is encoded in one go, so there are no
//! gaps or clicks at the joins and sound never drifts.

use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

use serde::Deserialize;

use super::probe::track_title;
use super::tools::{command, run, Tools};
use crate::{Error, Result};

/// The share of the progress bar given to the last step, against 1 for the pieces.
const FINAL_SHARE: f64 = 0.15;
const MAX_FPS: f64 = 360.0;
/// The last step of every piece's sound. The fixed block size matters: the
/// pieces are read back as one FLAC stream, set up from the first one, and a
/// later piece with bigger blocks cannot be decoded.
const SOUND: &str = "sample_fmts=s16:sample_rates=48000:channel_layouts=stereo,asetnsamples=n=4096:p=0";

/// One stretch of the new video.
pub enum Part {
    Clip {
        path: PathBuf,
        /// Only these seconds of the clip, or all of it. Cut this way, the
        /// video is re-encoded, so the cut lands exactly.
        range: Option<(f64, f64)>,
        texts: Vec<Text>,
        /// Seconds at the start over which picture and sound come out of black.
        fade_in: f64,
        /// Seconds at the end over which picture and sound fade out; 0 for none.
        fade_out: f64,
        /// How loud its sound is, 1 as recorded, 0 silent.
        volume: f64,
    },
    /// Black with no sound, with this text on it, fading out over its last
    /// `fade_out` seconds.
    Card { texts: Vec<Text>, seconds: f64, fade_out: f64 },
}

/// A line of text on the picture. `x` and `y` are where its middle goes, as
/// fractions of the picture, and `size` its height as a fraction of the picture's.
#[derive(Debug, Clone, Deserialize)]
pub struct Text {
    pub value: String,
    pub x: f64,
    pub y: f64,
    pub size: f64,
    /// When it shows, in seconds from the start of its stretch; to the end
    /// where `to` is missing.
    #[serde(default)]
    pub from: f64,
    #[serde(default)]
    pub to: Option<f64>,
}

/// The filters that draw `texts`. Each goes through a file next to the pieces,
/// so it never needs escaping.
fn drawn(texts: &[Text], piece: usize, height: u32, work: &Path) -> Result<String> {
    let mut chain = String::new();
    for (n, text) in texts.iter().enumerate() {
        let file = format!("{piece}-{n}.txt");
        std::fs::write(work.join(&file), &text.value)?;
        let size = (f64::from(height) * text.size.clamp(0.01, 0.3)).round().max(8.0);
        let (x, y) = (text.x.clamp(0.0, 1.0), text.y.clamp(0.0, 1.0));
        chain.push_str(&format!(
            ",drawtext=fontfile='{FONT}':textfile={file}:expansion=none:fontsize={size}:fontcolor=white:\
             box=1:boxcolor=black@0.55:boxborderw={}:x=w*{x:.4}-tw/2:y=h*{y:.4}-th/2:enable='gte(t,{:.3})*lt(t,{:.3})'",
            (size * 0.3).round(),
            text.from.max(0.0),
            text.to.unwrap_or(1e9),
        ));
    }
    Ok(chain)
}

/// Windows' own bold interface font, written the way a filter graph needs it.
const FONT: &str = r"C\:/Windows/Fonts/segoeuib.ttf";

/// What matters about one input.
struct Input {
    path: PathBuf,
    /// Where to start reading, when only part of the clip is wanted.
    start: Option<f64>,
    /// Length of the picture in seconds.
    seconds: f64,
    width: u32,
    height: u32,
    /// Frame rate as FFmpeg writes it, such as "60000/1001".
    rate: String,
    /// Everything that must be equal for the video to be copied unchanged.
    shape: String,
    /// The name of each audio track, where it has one.
    tracks: Vec<Option<String>>,
}

#[derive(Deserialize)]
struct Probe {
    streams: Vec<Stream>,
    format: Format,
}

#[derive(Deserialize)]
struct Format {
    duration: Option<String>,
}

#[derive(Deserialize)]
struct Stream {
    codec_type: String,
    codec_name: Option<String>,
    width: Option<u32>,
    height: Option<u32>,
    pix_fmt: Option<String>,
    r_frame_rate: Option<String>,
    time_base: Option<String>,
    sample_aspect_ratio: Option<String>,
    color_range: Option<String>,
    color_space: Option<String>,
    color_transfer: Option<String>,
    /// The codec's own setup data: differs between recordings made with different settings.
    extradata_hash: Option<String>,
    duration: Option<String>,
    #[serde(default)]
    tags: std::collections::HashMap<String, String>,
}

fn read(tools: &Tools, path: &Path, range: Option<(f64, f64)>) -> Result<Input> {
    if !path.is_file() {
        return Err(Error::FileNotFound(path.to_path_buf()));
    }
    let out = run(
        "ffprobe",
        command(&tools.ffprobe)
            .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
            .args(["-show_data_hash", "sha256"])
            .arg(path),
    )?;
    let probe: Probe = serde_json::from_slice(&out.stdout).map_err(|e| Error::BadProbeOutput(e.to_string()))?;
    let video = probe
        .streams
        .iter()
        .find(|s| s.codec_type == "video")
        .ok_or_else(|| Error::NoVideoStream(path.to_path_buf()))?;
    let number = |text: &Option<String>| text.as_deref().and_then(|t| t.parse::<f64>().ok()).filter(|n| *n > 0.0);
    // MKV keeps each stream's length in a tag. The file's own length is that of
    // its longest stream, which can be the sound's.
    let tagged = video.tags.iter().find(|(key, _)| key.eq_ignore_ascii_case("DURATION")).and_then(|(_, v)| clock(v));
    let seconds = number(&video.duration)
        .or(tagged)
        .or_else(|| number(&probe.format.duration))
        .ok_or_else(|| Error::BadProbeOutput(format!("no length for {}", path.display())))?;
    let (start, seconds) = match range {
        Some((from, to)) => {
            let from = from.clamp(0.0, seconds);
            let length = to.min(seconds) - from;
            if length <= 0.0 {
                return Err(Error::Join(format!("Nothing to take from {}.", path.display())));
            }
            (Some(from), length)
        }
        None => (None, seconds),
    };
    let shape = [
        &video.codec_name,
        &video.pix_fmt,
        &video.r_frame_rate,
        &video.time_base,
        &video.sample_aspect_ratio,
        &video.color_range,
        &video.color_space,
        &video.color_transfer,
        &video.extradata_hash,
    ]
    .map(|v| v.as_deref().unwrap_or(""))
    .join("|");
    let (width, height) = (video.width.unwrap_or(0), video.height.unwrap_or(0));
    let tracks = probe
        .streams
        .iter()
        .filter(|s| s.codec_type == "audio")
        .map(|s| track_title(&s.tags))
        .collect();
    Ok(Input {
        path: path.to_path_buf(),
        start,
        seconds,
        width,
        height,
        rate: video.r_frame_rate.clone().unwrap_or_default(),
        shape: format!("{width}x{height}|{shape}"),
        tracks,
    })
}

/// "00:01:02.500000000" in seconds.
fn clock(text: &str) -> Option<f64> {
    text.split(':')
        .try_fold(0.0, |total, part| Some(total * 60.0 + part.trim().parse::<f64>().ok()?))
        .filter(|seconds| *seconds > 0.0)
}

fn fps(rate: &str) -> Option<f64> {
    let (num, den) = rate.split_once('/')?;
    let value = num.parse::<f64>().ok()? / den.parse::<f64>().ok()?;
    (value > 0.0 && value <= MAX_FPS).then_some(value)
}

/// The picture every clip is re-encoded to: the largest size and the highest
/// frame rate among them.
struct Target {
    width: u32,
    height: u32,
    rate: String,
    fps: f64,
}

fn target(inputs: &[&Input]) -> Target {
    let largest = inputs.iter().max_by_key(|i| u64::from(i.width) * u64::from(i.height));
    let (width, height) = largest.map_or((1920, 1080), |i| (i.width & !1, i.height & !1));
    let fastest = inputs
        .iter()
        .filter_map(|i| Some((fps(&i.rate)?, i.rate.clone())))
        .max_by(|a, b| a.0.total_cmp(&b.0));
    let (fps, rate) = fastest.unwrap_or((60.0, "60/1".to_string()));
    Target { width, height, rate, fps }
}

/// Turn one input into a piece. `target` is None when its video can be copied.
fn piece_command(
    tools: &Tools,
    input: &Input,
    target: Option<&Target>,
    tracks: usize,
    seconds: f64,
    drawn: &str,
    fades: (f64, f64),
    volume: f64,
) -> Command {
    // `fade` is "fade" for the picture and "afade" for sound.
    let faded = |fade: &str| {
        let mut chain = String::new();
        let into = fades.0.min(seconds);
        if into > 0.0 {
            chain.push_str(&format!(",{fade}=t=in:st=0:d={into:.3}"));
        }
        let out = fades.1.min(seconds);
        if out > 0.0 {
            chain.push_str(&format!(",{fade}=t=out:st={:.6}:d={out:.3}", seconds - out));
        }
        chain
    };
    let mut filters = Vec::new();
    if let Some(t) = target {
        let (w, h, rate) = (t.width, t.height, &t.rate);
        filters.push(format!(
            "[0:v:0]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,\
             setsar=1,fps={rate},setpts=PTS-STARTPTS,format=yuv420p{drawn}{}[v]",
            faded("fade")
        ));
    }
    for track in 0..tracks {
        let source = if track < input.tracks.len() {
            format!("[0:a:{track}]aresample=48000:async=1:first_pts=0,apad")
        } else {
            "anullsrc=r=48000:cl=stereo".to_string() // this clip has no such track: silence
        };
        // Every piece's sound has to be exactly alike, silence included.
        filters.push(format!("{source},atrim=0:{seconds:.6},volume={:.3}{},aformat={SOUND}[a{track}]", volume.clamp(0.0, 1.0), faded("afade")));
    }

    let mut cmd = command(&tools.ffmpeg);
    if let Some(start) = input.start {
        cmd.args(["-ss", &format!("{start:.6}")]);
    }
    cmd.arg("-i").arg(&input.path);
    if !filters.is_empty() {
        cmd.args(["-filter_complex", &filters.join(";")]);
    }
    if let Some(t_fps) = target.map(|t| t.fps) {
        cmd.args(["-map", "[v]", "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-frames:v", &format!("{}", (seconds * t_fps).round())]);
    } else {
        cmd.args(["-map", "0:v:0", "-c:v", "copy"]);
    }
    finish_piece(&mut cmd, tracks);
    cmd
}

/// A title card shaped like the other pieces.
fn card_command(tools: &Tools, t: &Target, tracks: usize, seconds: f64, drawn: &str, fade_out: f64) -> Command {
    let out = fade_out.min(seconds);
    let fade = if out > 0.0 { format!(",fade=t=out:st={:.6}:d={out:.3}", seconds - out) } else { String::new() };
    let mut filters = vec![format!(
        "color=c=black:s={}x{}:r={}:d={seconds:.6}{drawn}{fade},setsar=1,format=yuv420p[v]",
        t.width, t.height, t.rate
    )];
    filters.extend((0..tracks).map(|track| format!("anullsrc=r=48000:cl=stereo,atrim=0:{seconds:.6},aformat={SOUND}[a{track}]")));
    let mut cmd = command(&tools.ffmpeg);
    cmd.args(["-filter_complex", &filters.join(";"), "-map", "[v]"]);
    cmd.args(["-c:v", "libx264", "-preset", "fast", "-crf", "18"]);
    finish_piece(&mut cmd, tracks);
    cmd
}

fn finish_piece(cmd: &mut Command, tracks: usize) {
    for track in 0..tracks {
        cmd.args(["-map", &format!("[a{track}]")]);
    }
    cmd.args(["-c:a", "flac", "-strict", "-2", "-video_track_timescale", "90000", "-f", "mp4"]);
}

/// Run FFmpeg, reporting how many seconds of output it has written, and killing
/// it as soon as `cancel` is set.
fn run_watched(mut cmd: Command, output: &Path, cancel: &AtomicBool, on_time: &mut dyn FnMut(f64)) -> Result<()> {
    cmd.args(["-v", "error", "-nostats", "-progress", "pipe:1", "-y"])
        .arg(output)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd.spawn()?;
    let stdout = child.stdout.take().expect("stdout is piped");
    let mut stderr = child.stderr.take().expect("stderr is piped");
    // Read on the side, so a chatty FFmpeg never blocks on a full pipe.
    let errors = std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = stderr.read_to_end(&mut text);
        String::from_utf8_lossy(&text).into_owned()
    });
    // FFmpeg reports about twice a second, so cancelling is prompt.
    for line in BufReader::new(stdout).lines().map_while(std::result::Result::ok) {
        if cancel.load(Ordering::SeqCst) {
            break;
        }
        if let Some(micros) = line.strip_prefix("out_time_us=").and_then(|v| v.parse::<f64>().ok()) {
            on_time((micros / 1_000_000.0).max(0.0));
        }
    }
    if cancel.load(Ordering::SeqCst) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(Error::Cancelled);
    }
    let status = child.wait()?;
    let errors = errors.join().unwrap_or_default();
    if status.success() {
        return Ok(());
    }
    let message = errors.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("unknown error");
    Err(Error::ToolFailed { tool: "ffmpeg", message: message.trim().to_string() })
}

/// Join `parts`, in order, into the MP4 file `output`. `work` is an empty
/// folder for the temporary pieces; the caller removes it. `progress` goes
/// from 0 to 1.
pub fn join(
    tools: &Tools,
    parts: &[Part],
    work: &Path,
    output: &Path,
    cancel: &AtomicBool,
    progress: &dyn Fn(f64),
) -> Result<()> {
    let inputs = parts
        .iter()
        .map(|part| match part {
            Part::Clip { path, range, .. } => read(tools, path, *range).map(Some),
            Part::Card { .. } => Ok(None),
        })
        .collect::<Result<Vec<_>>>()?;
    let clips: Vec<&Input> = inputs.iter().flatten().collect();
    if clips.is_empty() {
        return Err(Error::Join("There is nothing to join.".into()));
    }
    // Copying needs every piece to be a whole clip of one shape.
    let plain = parts
        .iter()
        .all(|p| matches!(p, Part::Clip { range: None, texts, fade_in, fade_out, volume, .. }
            if texts.is_empty() && *fade_in == 0.0 && *fade_out == 0.0 && *volume == 1.0));
    let same_video = plain && clips.iter().all(|i| i.shape == clips[0].shape);
    let target = (!same_video).then(|| target(&clips));
    // The clip with the most tracks names them.
    let names = clips.iter().map(|i| &i.tracks).rev().max_by_key(|t| t.len()).cloned().unwrap_or_default();

    // A re-encoded picture ends on a whole frame, and the sound must match it.
    let lengths: Vec<f64> = inputs
        .iter()
        .zip(parts)
        .map(|(input, part)| {
            let seconds = match (input, part) {
                (Some(input), _) => input.seconds,
                (None, Part::Card { seconds, .. }) => *seconds,
                (None, Part::Clip { .. }) => 0.0,
            };
            target.as_ref().map_or(seconds, |t| (seconds * t.fps).round() / t.fps)
        })
        .collect();
    let total: f64 = lengths.iter().sum();
    let whole = total * (1.0 + FINAL_SHARE);

    let mut list = String::new();
    let mut done = 0.0;
    for (n, ((part, input), &seconds)) in parts.iter().zip(&inputs).zip(&lengths).enumerate() {
        let piece = work.join(format!("{n}.piece"));
        let texts = match part {
            Part::Clip { texts, .. } => texts,
            Part::Card { texts, .. } => texts,
        };
        let drawn = drawn(texts, n, target.as_ref().map_or(0, |t| t.height), work)?;
        let mut cmd = match (input, target.as_ref()) {
            (Some(input), target) => {
                let (fades, volume) = match part {
                    Part::Clip { fade_in, fade_out, volume, .. } => ((*fade_in, *fade_out), *volume),
                    Part::Card { .. } => ((0.0, 0.0), 1.0),
                };
                piece_command(tools, input, target, names.len(), seconds, &drawn, fades, volume)
            }
            (None, Some(target)) => {
                let fade_out = match part {
                    Part::Card { fade_out, .. } => *fade_out,
                    Part::Clip { .. } => 0.0,
                };
                card_command(tools, target, names.len(), seconds, &drawn, fade_out)
            }
            (None, None) => unreachable!("a card always means re-encoding"),
        };
        cmd.current_dir(work);
        run_watched(cmd, &piece, cancel, &mut |at| progress((done + at.min(seconds)) / whole))?;
        done += seconds;
        // Relative to the list, so no path ever needs escaping.
        list.push_str(&format!("file '{n}.piece'\nduration {seconds:.6}\n"));
    }
    let list_path = work.join("pieces.txt");
    std::fs::write(&list_path, list)?;

    let mut cmd = command(&tools.ffmpeg);
    cmd.args(["-f", "concat", "-safe", "0", "-i"])
        .arg(&list_path)
        .args(["-map", "0:v:0", "-map", "0:a?", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k"]);
    for (track, name) in names.iter().enumerate() {
        if let Some(name) = name {
            for key in ["title", "handler_name"] {
                cmd.arg(format!("-metadata:s:a:{track}")).arg(format!("{key}={name}"));
            }
        }
    }
    cmd.args(["-movflags", "+faststart", "-f", "mp4"]);
    run_watched(cmd, output, cancel, &mut |at| progress((total + at.min(total) * FINAL_SHARE) / whole))?;
    progress(1.0);
    Ok(())
}
