//! A made-up library with real little videos. A scan after every step checks
//! that no clip turns up twice or as missing.

use std::process::Command;

use super::*;
use crate::library::{ClipQuery, GdLevel};
use crate::media::Tools;
use crate::scan::scan;

struct Fixture {
    dir: PathBuf,
    clips: PathBuf,
    library: Library,
    tools: Tools,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Fixture {
    fn new(name: &str) -> Option<Self> {
        let tools = Tools::locate(&[]).ok()?;
        let dir = std::env::temp_dir().join(format!("clipdeck-levels-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let clips = dir.join("clips");
        std::fs::create_dir_all(&clips).unwrap();
        let status = Command::new("ffmpeg")
            .args(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=1"])
            .args(["-c:v", "libx264", "-pix_fmt", "yuv420p"])
            .arg(dir.join("seed.mp4"))
            .status()
            .unwrap();
        assert!(status.success());
        let library = Library::open(&dir.join("t.db"), &dir.join("thumbs")).unwrap();
        Some(Self { dir, clips, library, tools })
    }

    /// A clip at `at` (under the clips folder), linked to `level` if given.
    /// Each gets its own time, as recordings do.
    fn clip(&self, at: &str, level: Option<&GdLevel>) -> i64 {
        let path = at.split('/').fold(self.clips.clone(), |p, part| p.join(part));
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::copy(self.dir.join("seed.mp4"), &path).unwrap();
        let nth = self.videos() as u64;
        let time = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000 + nth * 60);
        std::fs::File::options().write(true).open(&path).unwrap().set_modified(time).unwrap();
        self.scan();
        let id = self.library.id_of_path(&path.to_string_lossy()).unwrap().unwrap();
        self.library.set_game(id, Some(crate::gd::GAME_NAME)).unwrap();
        if let Some(level) = level {
            self.library.set_gd_level(&[id], level, false).unwrap();
        }
        id
    }

    fn scan(&self) {
        let summary = scan(&self.library, &self.tools, &self.clips, &|_| {}).unwrap();
        assert_eq!(summary.missing, 0);
    }

    fn file(&self) -> usize {
        let moved = file_clips(&self.library, &self.clips).unwrap().len();
        let before = self.library.list(&ClipQuery::default()).unwrap().len();
        self.scan();
        assert_eq!(self.library.list(&ClipQuery::default()).unwrap().len(), before);
        moved
    }

    /// Where a clip is, under the clips folder; its file must be there.
    fn at(&self, id: i64) -> String {
        let clip = self.library.get(id).unwrap().unwrap();
        assert!(Path::new(&clip.path).is_file(), "{}", clip.path);
        Path::new(&clip.path).strip_prefix(&self.clips).unwrap().to_string_lossy().replace('\\', "/")
    }

    fn videos(&self) -> usize {
        fn count(dir: &Path) -> usize {
            std::fs::read_dir(dir)
                .unwrap()
                .flatten()
                .map(|e| if e.path().is_dir() { count(&e.path()) } else { 1 })
                .sum()
        }
        count(&self.clips)
    }
}

fn level(id: i64, name: &str, creator: &str) -> GdLevel {
    serde_json::from_value(serde_json::json!({
        "levelId": id, "name": name, "creator": creator, "stars": 10, "difficulty": "", "challenge": false
    }))
    .unwrap()
}

#[test]
fn folder_names_windows_accepts() {
    assert_eq!(folder_name("Bloodbath", 1), "Bloodbath");
    assert_eq!(folder_name(" a<b>:c\"d/e\\f|g?h*i. . ", 1), "abcdefghi");
    assert_eq!(folder_name("...", 7), "Level 7");
    assert_eq!(folder_name("???", -3), "Level 3");
    assert_eq!(folder_name("Other", 1), "Other");
    for reserved in ["CON", "nul", "Com1", "LPT9.old", "aux "] {
        assert!(folder_name(reserved, 1).starts_with('_'), "{reserved}");
    }
    assert_eq!(folder_name("Console", 1), "Console");
    assert_eq!(folder_name(&"x".repeat(300), 1).len(), NAME_MAX);
    assert_eq!(folder_name(&format!("{} . tail", "y".repeat(NAME_MAX - 2)), 1), "y".repeat(NAME_MAX - 2));
}

#[test]
fn clips_are_filed_by_level_and_follow_it() {
    let Some(f) = Fixture::new("file") else { return };
    let one = level(5, "Flat Major", "ann");
    let namesake = level(6, "Flat Major", "bo");
    let device = level(7, "CON", "cy");
    let root_clip = f.clip("a.mp4", Some(&one));
    let sorted = f.clip("Geometry Dash/b.mp4", Some(&one));
    let same_name_file = f.clip("Geometry Dash/old/a.mp4", Some(&one));
    let other = f.clip("c.mp4", Some(&namesake));
    let reserved = f.clip("d.mp4", Some(&device));
    let loose = f.clip("e.mp4", None);
    let elsewhere = f.dir.join("outside.mp4");
    std::fs::copy(f.dir.join("seed.mp4"), &elsewhere).unwrap();
    let stamp = crate::scan::FileStamp::of(&std::fs::metadata(&elsewhere).unwrap());
    let outside = crate::scan::index_one(&f.library, &f.tools, &elsewhere, &stamp).unwrap();
    f.library.set_gd_level(&[outside], &one, false).unwrap();
    f.library.set_title(root_clip, "My title").unwrap();
    f.library.set_favorite(root_clip, true).unwrap();
    f.library.set_notes(root_clip, "keeper").unwrap();

    // Listing changes nothing.
    let listed = plan(&f.library, &f.clips).unwrap();
    assert_eq!((listed.moves.len(), listed.outside.len()), (5, 1));
    assert_eq!(f.at(root_clip), "a.mp4");

    assert_eq!(f.file(), 5);
    let mut both = [f.at(root_clip), f.at(same_name_file)];
    both.sort();
    assert_eq!(both, ["Geometry Dash/Flat Major/a (2).mp4", "Geometry Dash/Flat Major/a.mp4"]);
    assert_eq!(f.at(sorted), "Geometry Dash/Flat Major/b.mp4");
    assert_eq!(f.at(other), "Geometry Dash/Flat Major (bo)/c.mp4");
    assert_eq!(f.at(reserved), "Geometry Dash/_CON/d.mp4");
    assert_eq!(f.at(loose), "e.mp4");
    assert!(elsewhere.is_file());
    let kept = f.library.get(root_clip).unwrap().unwrap();
    assert_eq!((kept.title.as_str(), kept.favorite, kept.notes.as_str()), ("My title", true, "keeper"));
    assert_eq!(f.videos(), 6);
    assert_eq!(f.file(), 0);

    // Moved by hand (and found by the scan): it stays where it was put.
    std::fs::create_dir_all(f.clips.join("Favorites")).unwrap();
    let held = f.library.get(sorted).unwrap().unwrap().path;
    std::fs::rename(held, f.clips.join("Favorites/b.mp4")).unwrap();
    f.scan();
    assert_eq!(f.file(), 0);
    assert_eq!(f.at(sorted), "Favorites/b.mp4");

    // Given another level, it follows that level.
    f.library.set_gd_level(&[reserved], &namesake, false).unwrap();
    assert_eq!(f.file(), 1);
    assert_eq!(f.at(reserved), "Geometry Dash/Flat Major (bo)/d.mp4");
    assert!(!f.clips.join("Geometry Dash/_CON").exists());

    // A renamed level takes its folder's clips along, but not the one moved by hand.
    f.library.conn().execute("UPDATE gd_levels SET level_name = 'Sharp Minor' WHERE level_id = 5", []).unwrap();
    assert_eq!(f.file(), 2);
    assert!(f.at(root_clip).starts_with("Geometry Dash/Sharp Minor/"));
    assert_eq!(f.at(sorted), "Favorites/b.mp4");
    assert!(!f.clips.join("Geometry Dash/Flat Major").exists());

    // Everything goes back where it started, and stays.
    let back = put_back(&f.library).unwrap();
    // The one moved by hand is named, not moved.
    assert_eq!(back.left.len(), 1, "{:?}", back.left);
    f.scan();
    assert_eq!(f.at(root_clip), "a.mp4");
    assert_eq!(f.at(same_name_file), "Geometry Dash/old/a.mp4");
    assert_eq!(f.at(other), "c.mp4");
    assert_eq!(f.at(reserved), "d.mp4");
    assert_eq!(f.at(sorted), "Favorites/b.mp4");
    assert_eq!(f.videos(), 6);
    assert!(!is_on(&f.library).unwrap());
}

#[test]
fn a_folder_sorted_by_hand_can_be_left_alone() {
    let Some(f) = Fixture::new("keep") else { return };
    let one = level(5, "Flat Major", "ann");
    let sorted = f.clip("Geometry Dash/waves/a.mp4", Some(&one));
    let loose = f.clip("b.mp4", Some(&one));
    assert_eq!(leave_in(&f.library, &f.clips, &f.clips.join("Geometry Dash").join("waves")).unwrap(), 1);
    assert_eq!(f.file(), 1);
    assert_eq!(f.at(sorted), "Geometry Dash/waves/a.mp4");
    assert_eq!(f.at(loose), "Geometry Dash/Flat Major/b.mp4");
    // Given another level, it goes there like any clip.
    f.library.set_gd_level(&[sorted], &level(6, "Sharp Minor", "bo"), false).unwrap();
    assert_eq!(f.file(), 1);
    assert_eq!(f.at(sorted), "Geometry Dash/Sharp Minor/a.mp4");
}

#[test]
fn level_videos_live_with_their_level() {
    use crate::join_runs::{join_runs, Item};
    let Some(f) = Fixture::new("video") else { return };
    set_on(&f.library, true).unwrap();
    f.library.set_source_dir(&f.clips).unwrap();
    let one = level(5, "Flat Major", "ann");
    let a = f.clip("a.mp4", Some(&one));
    let b = f.clip("b.mp4", Some(&one));
    let old = f.clip("Geometry Dash/done.mp4", None);
    assert!(f.library.set_level_video(old, 5).unwrap());
    assert_eq!(f.file(), 3);
    assert_eq!(f.at(old), "Geometry Dash/Flat Major/done.mp4");

    // A new one is saved straight into the level's folder.
    let items = [Item::Whole { id: a }, Item::Whole { id: b }];
    let never = std::sync::atomic::AtomicBool::new(false);
    let made = join_runs(&f.library, &f.tools, &items, "Flat Major video", &never, &|_| {}, Some(5)).unwrap();
    assert_eq!(f.at(made), "Geometry Dash/Flat Major/Flat Major video.mp4");
    assert_eq!(f.library.gd_level_videos(5).unwrap().len(), 2);
    assert_eq!(f.library.gd_level_clips(Some(5)).unwrap().len(), 2);
    assert_eq!(f.file(), 0);

    // Renamed by hand and by a level rename, it stays attached.
    let held = f.library.get(made).unwrap().unwrap().path;
    std::fs::rename(&held, held.replace("Flat Major video", "upload")).unwrap();
    f.scan();
    f.library.conn().execute("UPDATE gd_levels SET level_name = 'Sharp Minor' WHERE level_id = 5", []).unwrap();
    assert_eq!(f.file(), 4);
    assert_eq!(f.at(made), "Geometry Dash/Sharp Minor/upload.mp4");
    assert_eq!(f.library.gd_level_videos(5).unwrap().len(), 2);
}

#[test]
fn busy_files_wait() {
    let Some(f) = Fixture::new("busy") else { return };
    let one = level(5, "Flat Major", "ann");
    let clip = f.clip("a.mp4", Some(&one));

    // A trim or join holds the files.
    let held = f.library.hold_files();
    assert_eq!(f.file(), 0);
    drop(held);

    // A player has the file open.
    #[cfg(windows)]
    {
        let open = std::fs::File::open(f.clips.join("a.mp4")).unwrap();
        assert_eq!(f.file(), 0);
        assert_eq!(f.at(clip), "a.mp4");
        drop(open);
    }
    assert!(!f.clips.join("Geometry Dash/Flat Major").exists());
    assert_eq!(f.file(), 1);
    assert_eq!(f.at(clip), "Geometry Dash/Flat Major/a.mp4");
}

#[test]
fn cut_off_moves_are_finished_or_taken_back() {
    let Some(f) = Fixture::new("cut") else { return };
    let one = level(5, "Flat Major", "ann");
    let folder = f.clips.join("Geometry Dash").join("Flat Major");
    std::fs::create_dir_all(&folder).unwrap();
    let names = ["a.mp4", "b.mp4", "c.mp4", "d.mp4"];
    let [a, b, c, d] = names.map(|name| f.clip(name, Some(&one)));
    let at = |name: &str| (f.clips.join(name), folder.join(name));

    // Stopped after writing it down, before the file moved.
    let (from, to) = at("a.mp4");
    write_down(&f.library, a, &from, &to, "moving").unwrap();
    // Stopped after the file moved, before the library heard.
    let (from, to) = at("b.mp4");
    write_down(&f.library, b, &from, &to, "moving").unwrap();
    std::fs::rename(&from, &to).unwrap();
    // To another drive: copied, the original not yet removed, and a scan has
    // since taken the copy for a new clip.
    let (c_from, to) = at("c.mp4");
    write_down(&f.library, c, &c_from, &to, "moving").unwrap();
    std::fs::copy(&c_from, &to).unwrap();
    f.scan();
    // To another drive: stopped half way through the copy.
    let (from, to) = at("d.mp4");
    write_down(&f.library, d, &from, &to, "moving").unwrap();
    let partial = folder.join(format!("d.mp4{PARTIAL}"));
    std::fs::write(&partial, b"half").unwrap();

    recover(&f.library).unwrap();
    assert_eq!(f.at(a), "a.mp4");
    assert_eq!(f.at(b), "Geometry Dash/Flat Major/b.mp4");
    assert_eq!(f.at(c), "Geometry Dash/Flat Major/c.mp4");
    assert!(!c_from.exists() && !partial.exists());
    assert_eq!(f.at(d), "d.mp4");
    assert!(entries(&f.library, "moving").unwrap().is_empty());
    f.scan();
    assert_eq!(f.videos(), 4);
    assert_eq!(f.library.list(&ClipQuery::default()).unwrap().len(), 4);
    assert_eq!(f.file(), 2);
    assert_eq!(f.videos(), 4);

    // The one finished by recovery can be undone like the rest.
    assert_eq!(put_back(&f.library).unwrap().restored, 4);
    f.scan();
    for (id, name) in [a, b, c, d].into_iter().zip(names) {
        assert_eq!(f.at(id), name);
    }
}

#[test]
fn old_entries_never_touch_another_clip() {
    let Some(f) = Fixture::new("stale") else { return };
    let one = level(5, "Flat Major", "ann");
    let folder = f.clips.join("Geometry Dash").join("Flat Major");
    let (from, to) = (f.clips.join("a.mp4"), folder.join("a.mp4"));
    // Written down, never carried out, and the file then moved by hand.
    let old = f.clip("a.mp4", Some(&one));
    write_down(&f.library, old, &from, &to, "moving").unwrap();
    std::fs::rename(&from, f.clips.join("kept.mp4")).unwrap();
    // Another clip later takes the name the old entry points at.
    std::fs::create_dir_all(&folder).unwrap();
    let new = f.clip("Geometry Dash/Flat Major/a.mp4", Some(&one));
    f.library.set_favorite(new, true).unwrap();
    recover(&f.library).unwrap();
    assert!(f.library.get(new).unwrap().unwrap().favorite);
    assert_eq!(f.at(new), "Geometry Dash/Flat Major/a.mp4");
    assert_eq!(f.at(old), "kept.mp4");
    assert!(entries(&f.library, "moving").unwrap().is_empty());
}

#[test]
fn an_undo_cut_off_is_finished_as_an_undo() {
    let Some(f) = Fixture::new("undo") else { return };
    let one = level(5, "Flat Major", "ann");
    let clip = f.clip("a.mp4", Some(&one));
    assert_eq!(f.file(), 1);
    let (filed, home) = (f.clips.join("Geometry Dash").join("Flat Major").join("a.mp4"), f.clips.join("a.mp4"));
    write_down(&f.library, clip, &filed, &home, "returning").unwrap();
    std::fs::rename(&filed, &home).unwrap();
    let back = put_back(&f.library).unwrap();
    assert!(back.left.is_empty(), "{:?}", back.left);
    assert_eq!(f.at(clip), "a.mp4");
    // Nothing left to undo, so a second go doesn't move it out again.
    assert_eq!(put_back(&f.library).unwrap().restored, 0);
    assert_eq!(f.at(clip), "a.mp4");
}

#[test]
fn a_move_to_another_drive_keeps_times_and_takes_nothing() {
    let Some(f) = Fixture::new("copy") else { return };
    let (from, to) = (f.dir.join("seed.mp4"), f.dir.join("moved.mp4"));
    let stamp = |p: &Path| crate::scan::FileStamp::of(&std::fs::metadata(p).unwrap());
    let before = stamp(&from);
    std::fs::write(&to, b"someone's").unwrap();
    assert!(copy_then_remove(&from, &to).is_err());
    assert!(rename_new(&from, &to).is_err());
    assert_eq!(std::fs::read(&to).unwrap(), b"someone's");
    assert!(from.is_file());
    std::fs::remove_file(&to).unwrap();
    copy_then_remove(&from, &to).unwrap();
    let after = stamp(&to);
    assert!(!from.exists());
    assert_eq!((before.size_bytes, before.mtime_ms, before.created_ms), (after.size_bytes, after.mtime_ms, after.created_ms));
}
