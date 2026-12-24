//! Joining clips, against a real FFmpeg. Skipped when FFmpeg is absent.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::AtomicBool;

use clipdeck_core::join_runs::Item;
use clipdeck_core::media::join::Text;

fn text(value: &str) -> Text {
    Text { value: value.into(), x: 0.14, y: 0.92, size: 0.04, from: 0.1, to: Some(0.3) }
}
use clipdeck_core::library::Library;
use clipdeck_core::media::join::{join, Part};
use clipdeck_core::media::{probe, Tools};
use clipdeck_core::Error;

/// A two second test clip with `audio` tracks.
fn sample(dir: &Path, name: &str, size: &str, fps: u32, pix: &str, audio: usize, hz: u32) -> PathBuf {
    let out = dir.join(name);
    let mut cmd = Command::new("ffmpeg");
    cmd.args(["-v", "error", "-y", "-f", "lavfi", "-i", &format!("testsrc2=size={size}:rate={fps}:duration=2")]);
    for n in 0..audio {
        cmd.args(["-f", "lavfi", "-i", &format!("sine=frequency={}:sample_rate={hz}:duration=2", 300 + n * 200)]);
    }
    for n in 0..=audio {
        cmd.args(["-map", &n.to_string()]);
    }
    for n in 0..audio {
        cmd.args([format!("-metadata:s:a:{n}"), format!("handler_name=Track {}", n + 1)]);
    }
    cmd.args(["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", pix, "-c:a", "aac"]).arg(&out);
    assert!(cmd.status().expect("run ffmpeg").success());
    out
}

fn folder(name: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!("clipdeck-join-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(dir.join("work")).unwrap();
    dir
}

fn whole(paths: &[&PathBuf]) -> Vec<Part> {
    paths.iter().map(|p| Part::Clip { path: (*p).clone(), range: None, texts: Vec::new(), fade_in: 0.0, fade_out: 0.0, volume: 1.0 }).collect()
}

/// Video frames, and the seconds of each audio track.
fn measure(tools: &Tools, path: &Path) -> (usize, Vec<f64>) {
    let ask = |args: &[&str]| {
        let out = Command::new(&tools.ffprobe).args(["-v", "error", "-of", "csv=p=0"]).args(args).arg(path).output().unwrap();
        String::from_utf8_lossy(&out.stdout).lines().map(|l| l.trim_end_matches(',').to_string()).collect::<Vec<_>>()
    };
    let frames = ask(&["-select_streams", "v:0", "-show_entries", "packet=pts"]).len();
    let audio = ask(&["-select_streams", "a", "-show_entries", "stream=duration"]);
    (frames, audio.iter().map(|d| d.parse().unwrap()).collect())
}

/// The file decodes from start to end without a complaint.
fn assert_clean(tools: &Tools, path: &Path) {
    let out = Command::new(&tools.ffmpeg).args(["-v", "error", "-i"]).arg(path).args(["-map", "0", "-f", "null", "-"]).output().unwrap();
    let errors = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success() && errors.trim().is_empty(), "{errors}");
}

#[test]
fn matching_clips_are_copied_and_different_ones_are_brought_together() {
    let Ok(tools) = Tools::locate(&[]) else { return };
    let dir = folder("mix");
    let work = dir.join("work");
    let a = sample(&dir, "it's a é.mp4", "640x360", 30, "yuv420p", 2, 48000);
    let b = sample(&dir, "b.mkv", "640x360", 30, "yuv420p", 2, 48000);
    let small = sample(&dir, "small.mp4", "320x240", 60, "yuv444p", 1, 44100);
    let silent = sample(&dir, "silent.mp4", "640x360", 30, "yuv420p", 0, 48000);
    let go = AtomicBool::new(false);

    let same = dir.join("same.mp4");
    let seen = std::cell::RefCell::new(Vec::new());
    join(&tools, &whole(&[&a, &a, &a]), &work, &same, &go, &|f| seen.borrow_mut().push(f)).unwrap();
    assert_clean(&tools, &same);
    let (frames, audio) = measure(&tools, &same);
    assert_eq!(frames, 180);
    assert_eq!(audio.len(), 2);
    assert!(audio.iter().all(|d| (d - 6.0).abs() < 0.05), "{audio:?}");
    let seen = seen.into_inner();
    assert!(seen.windows(2).all(|w| w[0] <= w[1] + 1e-9) && seen.last() == Some(&1.0), "{seen:?}");

    // Different size, rate, pixel format and audio: the largest size and fastest rate.
    let mixed = dir.join("mixed.mp4");
    join(&tools, &whole(&[&b, &small, &silent]), &work, &mixed, &go, &|_| {}).unwrap();
    assert_clean(&tools, &mixed);
    let info = probe(&tools, &mixed).unwrap();
    assert_eq!((info.video.width, info.video.height, info.audio.len()), (640, 360, 2));
    assert_eq!(info.audio[1].title.as_deref(), Some("Track 2"));
    assert!((info.video.fps() - 60.0).abs() < 0.1, "{}", info.video.fps());
    let (frames, audio) = measure(&tools, &mixed);
    assert!((358..=362).contains(&frames), "{frames}");
    assert!(audio.iter().all(|d| (d - 6.0).abs() < 0.1), "{audio:?}");

    // Stretches of clips with labels, and a card for a gap, as a splice uses.
    let cut = dir.join("cut.mp4");
    let stretch = |range, label: &str| Part::Clip { path: a.clone(), range: Some(range), texts: vec![text(label)], fade_in: 0.35, fade_out: 0.5, volume: 0.5 };
    let parts = [stretch((0.513, 1.004), "Run 1: 0-18%"), Part::Card { seconds: 1.5, fade_out: 0.5, texts: vec![text("18 to 25% missing: it's gone"), Text { value: "%{x}: 'a',b".into(), x: 1.0, y: 0.0, size: 0.1, from: 0.0, to: None }] }, stretch((1.0, 9.0), "Run 2: 25-59%")];
    join(&tools, &parts, &work, &cut, &go, &|_| {}).unwrap();
    assert_clean(&tools, &cut);
    // Every frame follows the one before by the same step, across the joins too.
    let times = Command::new(&tools.ffprobe)
        .args(["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=dts", "-of", "csv=p=0"])
        .arg(&cut)
        .output()
        .unwrap();
    let times: Vec<i64> = String::from_utf8_lossy(&times.stdout).lines().filter_map(|l| l.trim_end_matches(',').parse().ok()).collect();
    assert!(times.windows(2).all(|w| w[1] - w[0] == times[1] - times[0]), "{times:?}");
    assert_eq!(measure(&tools, &cut).0, 90);

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn the_new_clip_is_no_run_and_failures_leave_nothing() {
    let Ok(tools) = Tools::locate(&[]) else { return };
    let dir = folder("library");
    let clips = dir.join("clips");
    std::fs::create_dir_all(&clips).unwrap();
    let level = clips.join("level");
    std::fs::create_dir_all(&level).unwrap();
    let a = sample(&level, "a.mp4", "320x240", 30, "yuv420p", 1, 48000);
    let b = sample(&level, "b.mp4", "320x240", 30, "yuv420p", 1, 48000);
    let library = Library::open(&dir.join("db.sqlite"), &dir.join("thumbs")).unwrap();
    library.set_source_dir(&clips).unwrap();
    clipdeck_core::scan::scan(&library, &tools, &clips, &|_| {}).unwrap();
    let ids: Vec<i64> = library.list(&Default::default()).unwrap().iter().map(|c| c.id).collect();
    assert_eq!(ids.len(), 2);
    let before = std::fs::read(&a).unwrap();
    let run = |ids: &[i64], stop: bool| {
        let items: Vec<Item> = ids.iter().map(|&id| Item::Whole { id }).collect();
        clipdeck_core::join_runs::join_runs(&library, &tools, &items, "My: runs?", &AtomicBool::new(stop), &|_| {}, None)
    };

    assert!(matches!(run(&ids[..1], false), Err(Error::Join(_))));
    assert!(matches!(run(&ids, true), Err(Error::Cancelled)));
    assert!(!clips.join("Joined").exists(), "a cancelled join leaves nothing behind");

    let first = library.get(run(&ids, false).unwrap()).unwrap().unwrap();
    let second = library.get(run(&ids, false).unwrap()).unwrap().unwrap();
    assert_eq!(first.title, "My: runs?");
    assert_ne!(first.path, second.path, "an existing video is never overwritten");
    assert!(first.game.is_none() && first.run.is_none());
    assert_eq!(Path::new(&first.path).parent(), Some(level.as_path()), "beside the clips it was made from");
    assert_eq!(std::fs::read(&a).unwrap(), before);
    assert!(!clips.join("Joined").exists());

    // A deleted video's name is not reused: its row would hand over its tags.
    std::fs::remove_file(&second.path).unwrap();
    let third = library.get(run(&ids, false).unwrap()).unwrap().unwrap();
    assert_ne!(third.path, second.path);

    std::fs::remove_file(&b).unwrap();
    let e = run(&ids, false).unwrap_err();
    assert!(e.to_string().contains("missing"), "{e}");
    let _ = std::fs::remove_dir_all(&dir);
}
