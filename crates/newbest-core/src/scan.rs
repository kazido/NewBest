
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use serde::Serialize;

use crate::library::{system_time_ms, ClipStatus, Library};
use crate::media::{probe, thumbnail, Tools};
use crate::{Error, Result};

pub const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mkv", "mov", "webm", "flv", "ts", "m4v", "avi"];

const WORKERS: usize = 4;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub done: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanSummary {
    pub found: usize,
    pub indexed: usize,
    pub missing: usize,
    pub failed: Vec<ScanFailure>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanFailure {
    pub path: String,
    pub reason: String,
}

pub fn scan(
    library: &Library,
    tools: &Tools,
    dir: &Path,
    on_progress: &(dyn Fn(ScanProgress) + Sync),
) -> Result<ScanSummary> {
    if !dir.is_dir() {
        return Err(Error::NotADirectory(dir.to_path_buf()));
    }
    // No clip changes folders while the folders are being read.
    let _files = library.hold_files();
    // Clips indexed before their folder said what game they are.
    library.adopt_gd_folder(None)?;

    let mut files = Vec::new();
    collect_videos(dir, &mut files, true);
    for include in library.include_folders()? {
        collect_videos(Path::new(&include.path), &mut files, !include.loose_only);
    }
    // A folder may be both the clips folder's and an included one.
    files.sort();
    files.dedup();
    let known = library.known_files()?;

    // Work out what needs (re)processing.
    let mut todo = Vec::new();
    let mut on_disk = HashSet::new();
    let mut moved = HashSet::new();
    for path in files {
        let key = path.to_string_lossy().into_owned();
        let Ok(meta) = std::fs::metadata(&path) else {
            continue;
        };
        let stamp = FileStamp::of(&meta);
        let unchanged = known.get(&key).is_some_and(|k| {
            k.status == ClipStatus::Ready
                // A clip whose thumbnail failed is tried again, for example after FFmpeg is updated.
                && k.has_thumb
                && k.size_bytes == stamp.size_bytes
                && k.file_mtime_ms == stamp.mtime_ms
        });
        let relinked = if known.contains_key(&key) {
            None
        } else {
            library.relink_moved(&path, stamp.size_bytes, stamp.mtime_ms)?
        };
        if let Some(id) = relinked {
            moved.insert(id);
        } else if !unchanged
            && !crate::setup::is_online_only(&meta)
            // One still being recorded is the watcher's to announce once it is done.
            && (known.contains_key(&key) || !is_being_written(&path))
        {
            todo.push((path, stamp));
        }
        on_disk.insert(key);
    }

    let mut summary = ScanSummary {
        found: on_disk.len(),
        ..Default::default()
    };

    // Anything indexed that is no longer on disk (anywhere, not just in `dir`).
    for (path, file) in &known {
        if !moved.contains(&file.id) && !on_disk.contains(path) && !Path::new(path).exists() {
            // The watcher may have followed it to its new place since `known` was read.
            if library.get(file.id)?.is_some_and(|c| c.path != *path) {
                continue;
            }
            // Also for one already missing: it keeps its run.
            library.set_status(file.id, ClipStatus::Missing)?;
            summary.missing += 1;
        }
    }

    let total = todo.len();
    on_progress(ScanProgress { done: 0, total });

    let next = AtomicUsize::new(0);
    let done = AtomicUsize::new(0);
    let indexed = AtomicUsize::new(0);
    let failed = Mutex::new(Vec::new());

    std::thread::scope(|scope| {
        for _ in 0..WORKERS.min(total) {
            scope.spawn(|| loop {
                let Some((path, stamp)) = todo.get(next.fetch_add(1, Ordering::Relaxed)) else {
                    break;
                };
                match index_one(library, tools, path, stamp) {
                    Ok(_) => {
                        indexed.fetch_add(1, Ordering::Relaxed);
                    }
                    Err(e) => failed.lock().unwrap().push(ScanFailure {
                        path: path.to_string_lossy().into_owned(),
                        reason: e.to_string(),
                    }),
                }
                let done = done.fetch_add(1, Ordering::Relaxed) + 1;
                on_progress(ScanProgress { done, total });
            });
        }
    });

    remake_thumbnails(library, tools)?;

    summary.indexed = indexed.into_inner();
    summary.failed = failed.into_inner().unwrap();
    Ok(summary)
}

fn remake_thumbnails(library: &Library, tools: &Tools) -> Result<()> {
    for (id, path, duration_ms, old) in library.old_thumbnails()? {
        // A missing frame the player picked is taken from the same moment.
        let chosen_ms = thumbnail::chosen_at_ms(&old);
        let thumb = match chosen_ms {
            Some(ms) => library.thumbs_dir().join(thumbnail::chosen_name(id, ms)),
            None => library.thumb_path(id),
        };
        let at = chosen_ms.map_or_else(|| thumbnail::pick_timestamp_secs(duration_ms), |ms| ms as f64 / 1000.0);
        if thumbnail::generate(tools, &path, &thumb, at, thumbnail::DEFAULT_WIDTH).is_ok() && thumb.is_file() {
            library.mark_ready(id, Some(&thumb))?;
            if old != thumb {
                library.remove_thumbnail(&old);
            }
        }
    }
    Ok(())
}

// Unlike the watcher's check, one that another program is only reading passes.
#[cfg(windows)]
fn is_being_written(path: &Path) -> bool {
    use std::os::windows::fs::OpenOptionsExt;
    const SHARE_READ: u32 = 1;
    const SHARING_VIOLATION: i32 = 32;
    let opened = std::fs::OpenOptions::new().read(true).share_mode(SHARE_READ).open(path);
    opened.is_err_and(|e| e.raw_os_error() == Some(SHARING_VIOLATION))
}

#[cfg(not(windows))]
fn is_being_written(_: &Path) -> bool {
    false
}

pub(crate) fn follow_moves(library: &Library, dir: &Path) -> Result<Vec<(i64, PathBuf)>> {
    let _files = library.hold_files();
    let mut files = Vec::new();
    collect_videos(dir, &mut files, true);
    let mut moved = Vec::new();
    for path in files {
        let Ok(meta) = std::fs::metadata(&path) else { continue };
        let stamp = FileStamp::of(&meta);
        if let Some(id) = library.relink_moved(&path, stamp.size_bytes, stamp.mtime_ms)? {
            moved.push((id, path));
        }
    }
    Ok(moved)
}

pub fn set_thumbnail(library: &Library, tools: &Tools, id: i64, at_secs: Option<f64>) -> Result<()> {
    let clip = library.get(id)?.ok_or_else(|| Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
    // The very end of a file has no frame to take.
    let last_ms = clip.duration_ms.saturating_sub(100);
    let chosen_ms = at_secs.map(|secs| ((secs.max(0.0) * 1000.0) as u64).min(last_ms));
    let thumb = match chosen_ms {
        Some(ms) => library.thumbs_dir().join(thumbnail::chosen_name(id, ms)),
        None => library.thumb_path(id),
    };
    let at = chosen_ms.map_or_else(|| thumbnail::pick_timestamp_secs(clip.duration_ms), |ms| ms as f64 / 1000.0);
    thumbnail::generate(tools, Path::new(&clip.path), &thumb, at, thumbnail::DEFAULT_WIDTH)?;
    // FFmpeg succeeds without writing anything when there is no frame there.
    if !thumb.is_file() {
        return Err(Error::ToolFailed { tool: "ffmpeg", message: "there is no picture at that moment".into() });
    }
    library.mark_ready(id, Some(&thumb))?;
    if let Some(old) = clip.thumb_path.map(PathBuf::from).filter(|old| *old != thumb) {
        library.remove_thumbnail(&old);
    }
    Ok(())
}

pub(crate) fn index_one(
    library: &Library,
    tools: &Tools,
    path: &Path,
    stamp: &FileStamp,
) -> Result<i64> {
    let info = probe(tools, path)?;
    let id = library.upsert(&info, stamp.mtime_ms, stamp.created_ms)?;

    // A frame the player picked outlives changes to the file, a trim included.
    let picked = library
        .get(id)?
        .and_then(|c| c.thumb_path)
        .map(PathBuf::from)
        .filter(|t| thumbnail::chosen_at_ms(t).is_some() && t.is_file());
    if let Some(thumb) = picked {
        library.mark_ready(id, Some(&thumb))?;
        return Ok(id);
    }

    let thumb = library.thumb_path(id);
    let at = thumbnail::pick_timestamp_secs(info.duration_ms);
    let made = thumbnail::generate(tools, path, &thumb, at, thumbnail::DEFAULT_WIDTH);

    // A clip without a thumbnail is still a usable clip.
    library.mark_ready(id, made.is_ok().then_some(thumb.as_path()))?;
    Ok(id)
}

pub(crate) struct FileStamp {
    pub(crate) size_bytes: u64,
    pub(crate) mtime_ms: i64,
    pub(crate) created_ms: i64,
}

impl FileStamp {
    pub(crate) fn of(meta: &std::fs::Metadata) -> Self {
        let mtime_ms = meta.modified().map(system_time_ms).unwrap_or(0);
        Self {
            size_bytes: meta.len(),
            mtime_ms,
            // Creation time is not available on every filesystem.
            created_ms: meta.created().map(system_time_ms).unwrap_or(mtime_ms),
        }
    }
}

fn collect_videos(dir: &Path, out: &mut Vec<PathBuf>, deeper: bool) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return; // unreadable folder: skip it, keep scanning the rest
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            if deeper {
                collect_videos(&path, out, true);
            }
        } else if kind.is_file() && is_video(&path) {
            out.push(path);
        }
    }
}

// Whether a file that can't be found was really removed, so its clip may be
// forgotten: not while its drive, or a folder link on the way, leads nowhere.
pub fn is_gone(path: &Path) -> bool {
    matches!(path.try_exists(), Ok(false))
        && path.ancestors().find(|a| a.symlink_metadata().is_ok()).is_some_and(|a| a.metadata().is_ok())
}

pub fn is_video(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| VIDEO_EXTENSIONS.iter().any(|v| v.eq_ignore_ascii_case(e)))
}

pub fn export_trim(
    library: &Library,
    tools: &Tools,
    id: i64,
    start: f64,
    end: f64,
    precise: bool,
    replace: Option<&dyn Fn(&Path) -> Result<()>>,
) -> Result<i64> {
    let _files = library.hold_files();
    let original = library
        .get(id)?
        .ok_or_else(|| crate::Error::FileNotFound(PathBuf::from(format!("clip {id}"))))?;
    let input = Path::new(&original.path);

    // The cut is written under a name the folder watcher ignores, then moved into place.
    let output = match replace {
        Some(_) => {
            let mut name = input.as_os_str().to_owned();
            name.push(".trimming");
            PathBuf::from(name)
        }
        // A clip deleted outside New Best still owns its name, title and notes.
        None => crate::media::trim::unique_trim_path(input, |path| {
            library.has_path(&path.to_string_lossy()).unwrap_or(false)
        }),
    };
    if let Err(e) = crate::media::trim::cut(tools, input, &output, start, end, precise) {
        let _ = std::fs::remove_file(&output);
        return Err(e);
    }

    let final_path = match replace {
        Some(remove_original) => {
            // Never give up the original for a cut that can't be read.
            if let Err(e) = probe(tools, &output) {
                let _ = std::fs::remove_file(&output);
                return Err(e);
            }
            if let Err(e) = remove_original(input).and_then(|_| Ok(std::fs::rename(&output, input)?)) {
                // Keep the original if it is still there; drop the unfinished cut.
                if input.exists() {
                    let _ = std::fs::remove_file(&output);
                }
                return Err(e);
            }
            input.to_path_buf()
        }
        None => output,
    };

    // The result belongs to the month the moment was recorded, not to today.
    let when = std::time::UNIX_EPOCH + std::time::Duration::from_millis(original.created_at_ms.max(0) as u64);
    if let Ok(file) = std::fs::OpenOptions::new().write(true).open(&final_path) {
        let times = std::fs::FileTimes::new().set_modified(when);
        #[cfg(windows)]
        let times = {
            use std::os::windows::fs::FileTimesExt;
            times.set_created(when)
        };
        let _ = file.set_times(times);
    }

    let stamp = FileStamp::of(&std::fs::metadata(&final_path)?);
    // Same path means the same clip row: its name, game, tags and favourite stay.
    let new_id = index_one(library, tools, &final_path, &stamp)?;
    if replace.is_none() {
        library.set_game(new_id, original.game.as_deref())?;
        if let Some(run) = &original.run {
            // Hand-set percentages are stored as the copy's own read, which says
            // nothing about a new best; don't take that as the game saying no.
            let run = crate::library::GdRun { new_best: run.new_best || run.by_hand, ..run.clone() };
            library.set_gd_run(new_id, &run, original.created_at_ms)?;
        }
        library.copy_hidden(original.id, new_id)?;
    }
    if replace.is_none() {
        library.copy_level_video(original.id, new_id)?;
    }
    Ok(new_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_file_open_for_writing_is_still_being_recorded() {
        let path = std::env::temp_dir().join(format!("newbest-writing-{}.mkv", std::process::id()));
        let writer = std::fs::File::create(&path).unwrap();
        assert!(is_being_written(&path));
        drop(writer);
        let reader = std::fs::File::open(&path).unwrap();
        assert!(!is_being_written(&path));
        drop(reader);
        std::fs::remove_file(&path).unwrap();
    }

    #[test]
    fn a_file_is_gone_only_where_its_folder_can_be_reached() {
        let root = std::env::temp_dir().join(format!("newbest-gone-{}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        assert!(is_gone(&root.join("removed.mp4")));
        assert!(is_gone(&root.join("removed folder").join("a.mp4")));
        // No drive Q here: as good as unplugged.
        assert!(!is_gone(Path::new(r"Q:\clips\a.mp4")));
        // A folder link to a drive or folder that isn't there.
        let (away, link) = (root.join("away"), root.join("link"));
        std::fs::create_dir_all(&away).unwrap();
        let made = std::process::Command::new("cmd").args(["/c", "mklink", "/J"]).arg(&link).arg(&away).output().unwrap();
        assert!(made.status.success());
        std::fs::remove_dir(&away).unwrap();
        assert!(!is_gone(&link.join("a.mp4")));
        std::fs::remove_dir(&link).unwrap();
        std::fs::remove_dir_all(&root).unwrap();
    }
}
