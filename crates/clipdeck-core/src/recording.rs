//! Recording settings for ClipDeck's own OBS, in plain terms (picture size,
//! frame rate, quality, replay length), with recommendations for this PC.
//!
//! The source of truth is that OBS's own profile files, so a change made in
//! OBS itself shows up here too. Changes are written while OBS is closed (the
//! encoder only reads its settings when OBS starts).

use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// How much detail the recording keeps (the bitrate, in plain words).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Quality {
    Standard,
    High,
    Max,
}

impl Quality {
    pub const ALL: [Quality; 3] = [Quality::Standard, Quality::High, Quality::Max];

    fn name(self) -> &'static str {
        match self {
            Quality::Standard => "standard",
            Quality::High => "high",
            Quality::Max => "max",
        }
    }

    fn factor(self) -> f64 {
        match self {
            Quality::Standard => 0.7,
            Quality::High => 1.0,
            Quality::Max => 1.5,
        }
    }
}

/// What to favour when recommending settings.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Priority {
    Balanced,
    /// More frames per second.
    Smooth,
    /// More pixels and detail.
    Sharp,
}

/// How strong the PC is at recording (the graphics card does the encoding).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Tier {
    High,
    Mid,
    Low,
}

/// The section of the profile holding what only this app reads.
pub(crate) const OWN_SECTION: &str = "NewBest";

/// The settings shown in ClipDeck.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Recording {
    /// Height of the recorded picture (e.g. 1080); the width follows the screen's shape.
    pub height: u32,
    pub fps: u32,
    pub quality: Quality,
    pub replay_seconds: u32,
}

/// This PC, as far as recording goes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hardware {
    /// The graphics card used for recording, as Windows names it.
    pub gpu: String,
    pub tier: Tier,
    pub width: u32,
    pub height: u32,
    /// The main screen's refresh rate (Hz).
    pub refresh: u32,
    /// OBS's ID of the encoder to use.
    pub encoder: &'static str,
}

impl Hardware {
    pub fn new(gpus: &str, width: u32, height: u32, refresh: u32, encoder: &'static str) -> Self {
        let names: Vec<&str> = gpus.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
        let (gpu, tier) = names
            .iter()
            .map(|n| (n.to_string(), tier_of(n)))
            .min_by_key(|(_, t)| *t as u8)
            .unwrap_or_else(|| ("Unknown graphics".into(), Tier::Low));
        Hardware { gpu, tier, width, height, refresh, encoder }
    }

    /// Recommended settings for this PC.
    pub fn recommend(&self, priority: Priority) -> Recording {
        let native = self.height;
        let (height, fps, quality) = match (self.tier, priority) {
            (Tier::High, Priority::Balanced) => (native.min(1440), 120, Quality::High),
            (Tier::High, Priority::Smooth) => (native.min(1080), 240, Quality::High),
            (Tier::High, Priority::Sharp) => (native.min(2160), 60, Quality::Max),
            (Tier::Mid, Priority::Balanced) => (native.min(1080), 60, Quality::High),
            (Tier::Mid, Priority::Smooth) => (native.min(1080), 120, Quality::Standard),
            (Tier::Mid, Priority::Sharp) => (native.min(1440), 60, Quality::High),
            (Tier::Low, Priority::Balanced) => (native.min(1080), 60, Quality::Standard),
            (Tier::Low, Priority::Smooth) => (native.min(720), 120, Quality::Standard),
            (Tier::Low, Priority::Sharp) => (native.min(1080), 60, Quality::High),
        };
        // Recording faster than the screen shows is rarely worth it (never below 60).
        let fps = FPS_CHOICES.iter().copied().filter(|&f| f <= fps && f <= self.refresh.max(60)).max().unwrap_or(60);
        Recording { height, fps, quality, replay_seconds: 180 }
    }
}

/// Frame rates ClipDeck offers.
pub const FPS_CHOICES: [u32; 5] = [30, 60, 120, 144, 240];

/// Rough strength of a graphics card at recording, from its name.
fn tier_of(name: &str) -> Tier {
    let n = name.to_lowercase();
    let has = |s: &str| n.contains(s);
    if has("nvidia") {
        if has("rtx 50") || has("rtx 40") || has("rtx 3080") || has("rtx 3090") {
            Tier::High
        } else if has("rtx") || has("gtx 16") {
            Tier::Mid
        } else {
            Tier::Low
        }
    } else if has("amd") || has("radeon") {
        if has("rx 9") || has("rx 7") {
            Tier::High
        } else if has("rx 6") || has("rx 5") {
            Tier::Mid
        } else {
            Tier::Low // built into the processor
        }
    } else if has("arc") {
        Tier::Mid
    } else {
        Tier::Low
    }
}

/// Recording bitrate in kbit/s: about 30 Mbit/s for 1080p60 at High, scaled by
/// picture size, frame rate and quality.
pub fn bitrate_kbps(width: u32, height: u32, fps: u32, quality: Quality) -> u32 {
    let scale = f64::from(width) * f64::from(height) * f64::from(fps) / (1920.0 * 1080.0 * 60.0);
    // Higher frame rates need less than twice the bits for twice the frames.
    let scale = if fps > 60 { scale * 0.75 } else { scale };
    ((30_000.0 * scale * quality.factor()) as u32).clamp(10_000, 150_000) / 1000 * 1000
}

/// Roughly how many MB a minute of recording takes.
pub fn mb_per_minute(width: u32, height: u32, fps: u32, quality: Quality) -> u32 {
    bitrate_kbps(width, height, fps, quality) * 60 / 8 / 1000
}

/// The recorded width for `height`, keeping the screen's shape (even, as encoders need).
pub fn width_for(height: u32, base_width: u32, base_height: u32) -> u32 {
    if base_height == 0 {
        return height * 16 / 9;
    }
    ((u64::from(base_width) * u64::from(height) / u64::from(base_height)) as u32) & !1
}

// ----- Reading and writing OBS's profile -----

/// The settings as ClipDeck's OBS has them now.
pub fn read(profile: &Path) -> Option<Recording> {
    let ini = std::fs::read_to_string(profile.join("basic.ini")).ok()?;
    let num = |section: &str, key: &str| ini_get(&ini, section, key).and_then(|v| v.parse::<u32>().ok());
    let height = num("Video", "OutputCY")?;
    let width = num("Video", "OutputCX").unwrap_or(height * 16 / 9);
    let fps = match num("Video", "FPSType") {
        Some(1) => num("Video", "FPSInt"),
        Some(2) => Some(num("Video", "FPSNum")? / num("Video", "FPSDen")?.max(1)),
        _ => ini_get(&ini, "Video", "FPSCommon").and_then(|v| v.split_whitespace().next()?.parse().ok()),
    }
    .unwrap_or(60);
    let bitrate = std::fs::read_to_string(profile.join("recordEncoder.json"))
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .and_then(|v| v["bitrate"].as_u64())
        .unwrap_or(0) as u32;
    // The quality chosen in ClipDeck, unless the bitrate was changed in OBS since:
    // then the quality whose bitrate is closest. (Very big or small pictures can
    // give two qualities the same bitrate, hence remembering the choice.)
    let chosen = ini_get(&ini, OWN_SECTION, "Quality").and_then(|n| Quality::ALL.into_iter().find(|q| q.name() == n));
    let quality = chosen.filter(|q| bitrate_kbps(width, height, fps, *q) == bitrate).unwrap_or_else(|| {
        Quality::ALL
            .into_iter()
            .min_by_key(|q| bitrate_kbps(width, height, fps, *q).abs_diff(bitrate))
            .unwrap_or(Quality::High)
    });
    Some(Recording { height, fps, quality, replay_seconds: num("AdvOut", "RecRBTime").unwrap_or(180) })
}

/// Write `wanted` into the profile, keeping everything else in it.
pub fn write(profile: &Path, wanted: &Recording) -> std::io::Result<()> {
    let ini_path = profile.join("basic.ini");
    let mut ini = std::fs::read_to_string(&ini_path)?;
    let num = |ini: &str, key: &str| ini_get(ini, "Video", key).and_then(|v| v.parse::<u32>().ok());
    let (base_w, base_h) = (num(&ini, "BaseCX").unwrap_or(1920), num(&ini, "BaseCY").unwrap_or(1080));
    let height = wanted.height.min(base_h);
    let width = width_for(height, base_w, base_h);
    for (section, key, value) in [
        ("Video", "OutputCX", width.to_string()),
        ("Video", "OutputCY", height.to_string()),
        ("Video", "FPSType", "1".to_string()),
        ("Video", "FPSInt", wanted.fps.to_string()),
        ("AdvOut", "RecRBTime", wanted.replay_seconds.to_string()),
        // Room for the replay at this bitrate (OBS estimates it itself for CBR).
        ("AdvOut", "RecRBSize", "4096".to_string()),
        (OWN_SECTION, "Quality", wanted.quality.name().to_string()),
    ] {
        ini = ini_set(&ini, section, key, &value);
    }
    std::fs::write(&ini_path, ini)?;

    let encoder_path = profile.join("recordEncoder.json");
    let mut encoder: Value = std::fs::read_to_string(&encoder_path)
        .ok()
        .and_then(|t| serde_json::from_str(&t).ok())
        .unwrap_or_else(|| serde_json::json!({}));
    encoder["rate_control"] = "CBR".into();
    encoder["bitrate"] = bitrate_kbps(width, height, wanted.fps, wanted.quality).into();
    encoder["keyint_sec"] = 1.into();
    std::fs::write(encoder_path, encoder.to_string())
}

/// The value of `key` in `[section]` of an INI text.
pub(crate) fn ini_get<'a>(ini: &'a str, section: &str, key: &str) -> Option<&'a str> {
    let mut in_section = false;
    for line in ini.trim_start_matches('\u{feff}').lines() {
        let line = line.trim();
        if line.starts_with('[') {
            in_section = line == format!("[{section}]");
        } else if in_section {
            if let Some(value) = line.strip_prefix(key).and_then(|rest| rest.strip_prefix('=')) {
                return Some(value);
            }
        }
    }
    None
}

/// The INI text with `key` in `[section]` set to `value` (added if missing).
pub(crate) fn ini_set(ini: &str, section: &str, key: &str, value: &str) -> String {
    let header = format!("[{section}]");
    let mut out: Vec<String> = Vec::new();
    let (mut in_section, mut done, mut seen_section) = (false, false, false);
    // OBS writes some files with a byte-order mark first; kept as it was.
    let bom = if ini.starts_with('\u{feff}') { "\u{feff}" } else { "" };
    for line in ini.trim_start_matches('\u{feff}').lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            if in_section && !done {
                out.push(format!("{key}={value}"));
                done = true;
            }
            in_section = trimmed == header;
            seen_section |= in_section;
        } else if in_section && !done && trimmed.strip_prefix(key).is_some_and(|r| r.starts_with('=')) {
            out.push(format!("{key}={value}"));
            done = true;
            continue;
        }
        out.push(line.to_string());
    }
    if !done {
        if !seen_section {
            out.push(header);
        }
        out.push(format!("{key}={value}"));
    }
    format!("{bom}{}\r\n", out.join("\r\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiers_and_recommendations() {
        let pc = Hardware::new("AMD Radeon(TM) Graphics\r\nNVIDIA GeForce RTX 5080\r\n", 2560, 1440, 165, "obs_nvenc_h264_tex");
        assert_eq!((pc.gpu.as_str(), pc.tier), ("NVIDIA GeForce RTX 5080", Tier::High));
        assert_eq!(pc.recommend(Priority::Balanced), Recording { height: 1440, fps: 120, quality: Quality::High, replay_seconds: 180 });
        assert_eq!(pc.recommend(Priority::Smooth).fps, 144, "not above the 165 Hz screen");
        assert_eq!(pc.recommend(Priority::Smooth).height, 1080);
        let old = Hardware::new("NVIDIA GeForce RTX 2080", 1920, 1080, 60, "obs_nvenc_h264_tex");
        assert_eq!(old.tier, Tier::Mid);
        assert_eq!(old.recommend(Priority::Smooth).fps, 60, "60 Hz screen");
        assert_eq!(Hardware::new("", 1920, 1080, 60, "obs_x264").tier, Tier::Low);
    }

    #[test]
    fn bitrates() {
        assert_eq!(bitrate_kbps(1920, 1080, 60, Quality::High), 30_000);
        assert_eq!(bitrate_kbps(2560, 1440, 60, Quality::High), 53_000);
        assert_eq!(bitrate_kbps(2560, 1440, 120, Quality::High), 80_000);
        assert_eq!(width_for(1080, 2560, 1440), 1920);
        assert_eq!(width_for(1080, 3440, 1440), 2580);
    }

    #[test]
    fn ini_edits_keep_the_rest() {
        let ini = "[General]\r\nName=ClipDeck\r\n[Video]\r\nBaseCX=2560\r\nOutputCY=1440\r\n";
        let out = ini_set(ini, "Video", "OutputCY", "1080");
        assert_eq!(ini_get(&out, "Video", "OutputCY"), Some("1080"));
        assert_eq!(ini_get(&out, "Video", "BaseCX"), Some("2560"));
        let out = ini_set(&out, "Video", "FPSInt", "120");
        assert_eq!(ini_get(&out, "Video", "FPSInt"), Some("120"));
        let out = ini_set(&out, "AdvOut", "RecRBTime", "60");
        assert_eq!(ini_get(&out, "AdvOut", "RecRBTime"), Some("60"));
        assert_eq!(ini_get(&out, "General", "Name"), Some("ClipDeck"));
        assert!(ini_get(&out, "Video", "Output").is_none(), "whole key names only");
        let bom = "\u{feff}[General]\r\nConfirmOnExit=true\r\n";
        let out = ini_set(bom, "General", "ConfirmOnExit", "false");
        assert_eq!(out, "\u{feff}[General]\r\nConfirmOnExit=false\r\n");
    }

    #[test]
    fn write_then_read_round_trips() {
        let dir = std::env::temp_dir().join(format!("clipdeck-recording-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("basic.ini"), "[Video]\r\nBaseCX=2560\r\nBaseCY=1440\r\nOutputCX=2560\r\nOutputCY=1440\r\n").unwrap();
        std::fs::write(dir.join("recordEncoder.json"), r#"{"preset2":"p5","bitrate":53000}"#).unwrap();
        let wanted = Recording { height: 1080, fps: 120, quality: Quality::Max, replay_seconds: 60 };
        write(&dir, &wanted).unwrap();
        assert_eq!(read(&dir), Some(wanted));
        // Two qualities with the same (clamped) bitrate: the chosen one is remembered.
        let tiny = Recording { height: 360, fps: 30, quality: Quality::High, replay_seconds: 60 };
        write(&dir, &tiny).unwrap();
        assert_eq!(read(&dir), Some(tiny));
        let encoder = std::fs::read_to_string(dir.join("recordEncoder.json")).unwrap();
        assert!(encoder.contains("\"preset2\":\"p5\""), "other encoder settings kept");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
