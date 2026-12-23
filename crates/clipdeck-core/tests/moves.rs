//! Clips renamed or moved outside ClipDeck keep what the user gave them.

use std::path::Path;
use std::process::Command;
use std::sync::{mpsc, Arc};
use std::time::Duration;

use clipdeck_core::library::{ClipQuery, Library};
use clipdeck_core::live::{LiveEvent, LiveIngest};
use clipdeck_core::media::Tools;
use clipdeck_core::scan::scan;

fn make_clip(path: &Path, seconds: u32) {
    let status = Command::new("ffmpeg")
        .args(["-v", "error", "-y", "-f", "lavfi", "-i"])
        .arg(format!("testsrc2=size=320x180:rate=30:duration={seconds}"))
        .args(["-c:v", "libx264", "-pix_fmt", "yuv420p"])
        .arg(path)
        .status()
        .unwrap();
    assert!(status.success());
}

#[test]
fn renamed_and_moved_clips_keep_their_details() {
    let Ok(tools) = Tools::locate(&[]) else {
        eprintln!("ffmpeg not installed, skipping");
        return;
    };
    let root = std::env::temp_dir().join(format!("clipdeck-moves-{}", std::process::id()));
    let clips = root.join("clips");
    std::fs::create_dir_all(clips.join("Old")).unwrap();
    make_clip(&clips.join("Old/first.mp4"), 1);
    make_clip(&clips.join("second.mp4"), 2);
    let library = Arc::new(Library::open(&root.join("test.db"), &root.join("thumbs")).unwrap());
    scan(&library, &tools, &clips, &|_| {}).unwrap();

    let find = |name: &str| {
        let all = library.list(&ClipQuery::default()).unwrap();
        all.into_iter().find(|c| c.file_name == name).unwrap()
    };
    let first = find("first.mp4");
    let second = find("second.mp4");
    library.set_title(first.id, "My best one").unwrap();
    library.set_favorite(first.id, true).unwrap();
    library.set_tags(first.id, &["keeper".to_string()]).unwrap();

    // A renamed folder, found by a rescan. A file-named title follows the file.
    std::fs::rename(clips.join("Old"), clips.join("New")).unwrap();
    std::fs::rename(clips.join("second.mp4"), clips.join("renamed.mp4")).unwrap();
    let summary = scan(&library, &tools, &clips, &|_| {}).unwrap();
    assert_eq!((summary.indexed, summary.missing), (0, 0));
    let now = find("first.mp4");
    assert_eq!((now.id, now.title.as_str(), now.favorite), (first.id, "My best one", true));
    assert_eq!(now.tags, ["keeper"]);
    assert_eq!(find("renamed.mp4").id, second.id);
    assert_eq!(find("renamed.mp4").title, "renamed");

    // Moved while nothing was watching, then while the watcher runs.
    std::fs::rename(clips.join("New/first.mp4"), clips.join("closed.mp4")).unwrap();
    let (tx, rx) = mpsc::channel();
    let _live = LiveIngest::start(library.clone(), tools, clips.clone(), Arc::new(|| None), move |e| {
        let _ = tx.send(e);
    })
    .unwrap();
    let expect_move = |id: i64| match rx.recv_timeout(Duration::from_secs(30)).unwrap() {
        LiveEvent::Moved { id: got, .. } => assert_eq!(got, id),
        other => panic!("{other:?}"),
    };
    expect_move(first.id);
    std::fs::rename(clips.join("closed.mp4"), clips.join("New/live.mp4")).unwrap();
    expect_move(first.id);
    std::fs::rename(clips.join("New"), clips.join("Newer")).unwrap();
    expect_move(first.id);
    assert_eq!(library.list(&ClipQuery::default()).unwrap().len(), 2);
    assert_eq!(find("live.mp4").title, "My best one");

    drop(_live);

    // Identical copies renamed together with their folder: matched by name.
    std::fs::copy(clips.join("Newer/live.mp4"), clips.join("Newer/copy.mp4")).unwrap();
    let tools = Tools::locate(&[]).unwrap();
    scan(&library, &tools, &clips, &|_| {}).unwrap();
    let copy = find("copy.mp4").id;
    std::fs::rename(clips.join("Newer"), clips.join("Last")).unwrap();
    scan(&library, &tools, &clips, &|_| {}).unwrap();
    assert_eq!((find("live.mp4").id, find("copy.mp4").id), (first.id, copy));
    std::fs::remove_dir_all(&root).ok();
}
