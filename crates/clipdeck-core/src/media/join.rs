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
const SOUND: &str = "sample_fmts=s16:sample_rates=48000:channel_layouts=stereo";

/// One stretch of one clip.
pub struct Part {
    pub path: PathBuf,
    /// Only these seconds of the clip, or all of it. A part cut this way is
    /// always re-encoded, so the cut lands exactly (splicing runs by percent
    /// will need this; "Join runs" takes whole clips).
    pub range: Option<(f64, f64)>,
}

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

fn read(tools: &Tools, part: &Part) -> Result<Input> {
    let path = part.path.as_path();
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
    let (start, seconds) = match part.range {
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

fn target(inputs: &[Input]) -> Target {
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
fn piece_command(tools: &Tools, input: &Input, target: Option<&Target>, tracks: usize, seconds: f64) -> Command {
    let mut filters = Vec::new();
    if let Some(t) = target {
        let (w, h, rate) = (t.width, t.height, &t.rate);
        filters.push(format!(
            "[0:v:0]scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,\
             setsar=1,fps={rate},format=yuv420p[v]"
        ));
    }
    for track in 0..tracks {
        let source = if track < input.tracks.len() {
            format!("[0:a:{track}]aresample=48000:async=1:first_pts=0,apad")
        } else {
            "anullsrc=r=48000:cl=stereo".to_string() // this clip has no such track: silence
        };
        // Every piece's sound has to be exactly alike, silence included.
        filters.push(format!("{source},atrim=0:{seconds:.6},aformat={SOUND}[a{track}]"));
    }

    let mut cmd = command(&tools.ffmpeg);
    if let Some(start) = input.start {
        cmd.args(["-ss", &format!("{start:.6}")]);
    }
    cmd.arg("-i").arg(&input.path);
    if !filters.is_empty() {
        cmd.args(["-filter_complex", &filters.join(";")]);
    }
    if target.is_some() {
        cmd.args(["-map", "[v]", "-c:v", "libx264", "-preset", "fast", "-crf", "18", "-t", &format!("{seconds:.6}")]);
    } else {
        cmd.args(["-map", "0:v:0", "-c:v", "copy"]);
    }
    for track in 0..tracks {
        cmd.args(["-map", &format!("[a{track}]")]);
    }
    cmd.args(["-c:a", "flac", "-strict", "-2", "-video_track_timescale", "90000", "-f", "mp4"]);
    cmd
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
    let inputs = parts.iter().map(|p| read(tools, p)).collect::<Result<Vec<_>>>()?;
    let same_video = inputs.iter().all(|i| i.start.is_none() && i.shape == inputs[0].shape);
    let target = (!same_video).then(|| target(&inputs));
    // The clip with the most tracks names them.
    let names = inputs.iter().map(|i| &i.tracks).rev().max_by_key(|t| t.len()).cloned().unwrap_or_default();

    // A re-encoded picture ends on a whole frame, and the sound must match it.
    let lengths: Vec<f64> = inputs
        .iter()
        .map(|i| target.as_ref().map_or(i.seconds, |t| (i.seconds * t.fps).round() / t.fps))
        .collect();
    let total: f64 = lengths.iter().sum();
    let whole = total * (1.0 + FINAL_SHARE);

    let mut list = String::new();
    let mut done = 0.0;
    for (n, (input, &seconds)) in inputs.iter().zip(&lengths).enumerate() {
        let piece = work.join(format!("{n}.piece"));
        let cmd = piece_command(tools, input, target.as_ref(), names.len(), seconds);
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
