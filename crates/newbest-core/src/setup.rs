//! First-time setup: what has been done of it, the video folders that are read
//! besides the clips folder, and the checks its steps make.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::library::{GdLevel, Library};
use crate::organize::inside;
use crate::media::tools::{command, Tools};
use crate::scan::is_video;
use crate::Result;

const SETUP_KEY: &str = "setup";
const INCLUDE_KEY: &str = "include_folders";
const GD_EXE_KEY: &str = "gd_exe";

/// Where setup stands. Kept from the first start on.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Setup {
    /// New Best was new on this PC when setup was first looked at.
    pub fresh: bool,
    pub finished: bool,
    /// Left with "Skip setup": it never opens by itself again.
    pub skipped: bool,
    /// The step it was closed on.
    pub step: String,
    /// The steps gone through.
    pub done: Vec<String>,
    /// "Just track": no recording.
    pub track_only: bool,
    /// The screen picked for New Best's recorder.
    pub monitor: Option<String>,
}

/// A folder of videos read besides the clips folder. They stay where they are.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Include {
    pub path: String,
    /// Only the videos directly in it, not those in its folders.
    pub loose_only: bool,
}

/// A folder with videos, offered in setup.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderFound {
    pub path: String,
    pub name: String,
    pub videos: usize,
    pub loose_only: bool,
    /// Looks like Geometry Dash's, so it starts ticked.
    pub geometry_dash: bool,
}

/// An included folder that would read the clips folder's files a second time.
pub fn overlaps(clips: &Path, include: &Include) -> bool {
    let extra = Path::new(&include.path);
    inside(clips, extra) || (!include.loose_only && inside(extra, clips))
}

impl Library {
    /// Look once, at startup, whether this is a new install. Anyone who already
    /// chose a clips folder is never taken through setup.
    pub fn begin_setup(&self) -> Result<()> {
        if self.setting(SETUP_KEY)?.is_none() {
            // Anything already kept means this isn't a new install.
            let used: bool = self.conn().query_row(
                "SELECT EXISTS(SELECT 1 FROM clips) OR EXISTS(SELECT 1 FROM gd_levels) OR EXISTS(SELECT 1 FROM gd_plays)",
                [],
                |r| r.get(0),
            )?;
            let fresh = !used && !self.obs_chosen()? && self.source_dir()?.is_none();
            self.save_setup(&Setup { fresh, finished: !fresh, ..Setup::default() })?;
        }
        Ok(())
    }

    pub fn setup(&self) -> Result<Setup> {
        Ok(self
            .setting(SETUP_KEY)?
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or(Setup { finished: true, ..Setup::default() }))
    }

    pub fn save_setup(&self, setup: &Setup) -> Result<()> {
        self.set_setting(SETUP_KEY, &serde_json::to_string(setup).expect("plain data is valid JSON"))
    }

    /// On a new install an OBS of the person's own is left alone until they
    /// have chosen how to record: not started, and no replay buffer turned on.
    pub fn obs_held(&self) -> Result<bool> {
        Ok(self.setup()?.fresh && !self.obs_chosen()?)
    }

    pub fn include_folders(&self) -> Result<Vec<Include>> {
        Ok(self.setting(INCLUDE_KEY)?.and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default())
    }

    pub fn set_include_folders(&self, folders: &[Include]) -> Result<()> {
        self.set_setting(INCLUDE_KEY, &serde_json::to_string(folders).expect("plain data is valid JSON"))
    }

    /// The folder that moves into `path` are checked against: the included one
    /// holding it, else the clips folder.
    pub fn folder_root(&self, clips: &Path, path: &Path) -> Result<PathBuf> {
        if inside(clips, path) {
            return Ok(clips.to_path_buf());
        }
        let included = self.include_folders()?.into_iter().find(|i| !i.loose_only && inside(Path::new(&i.path), path));
        Ok(included.map_or_else(|| clips.to_path_buf(), |i| PathBuf::from(i.path)))
    }

    /// Stop including folders that the clips folder is, holds or sits in.
    pub fn drop_overlapping_includes(&self, clips: &Path) -> Result<()> {
        let mut folders = self.include_folders()?;
        let before = folders.len();
        folders.retain(|i| !overlaps(clips, i));
        if folders.len() != before {
            self.set_include_folders(&folders)?;
        }
        Ok(())
    }

    /// The newest clip made since `since_ms`.
    pub fn newest_clip_since(&self, since_ms: i64) -> Result<Option<PathBuf>> {
        use rusqlite::OptionalExtension;
        Ok(self
            .conn()
            .query_row("SELECT path FROM clips WHERE created_at_ms >= ?1 ORDER BY created_at_ms DESC LIMIT 1", [since_ms], |r| {
                r.get::<_, String>(0)
            })
            .optional()?
            .map(PathBuf::from))
    }

    /// The GeometryDash.exe the person picked, for a copy Steam doesn't list.
    pub fn gd_exe(&self) -> Result<Option<PathBuf>> {
        Ok(self.setting(GD_EXE_KEY)?.filter(|p| !p.is_empty()).map(PathBuf::from))
    }

    pub fn set_gd_exe(&self, exe: &Path) -> Result<()> {
        self.set_setting(GD_EXE_KEY, &exe.to_string_lossy())
    }

    /// The level and end percent of the newest run that ended after `since_ms`.
    pub fn latest_run(&self, since_ms: i64) -> Result<Option<(String, i64)>> {
        use rusqlite::OptionalExtension;
        Ok(self
            .conn()
            .query_row(
                "SELECT name, end_percent FROM gd_plays WHERE end_ms >= ?1 ORDER BY end_ms DESC LIMIT 1",
                [since_ms],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?)
    }

    /// Levels from the game's save worth listing that aren't listed yet: the
    /// rated ones beaten, and ones got well into or played a lot.
    pub fn setup_levels(&self, saved: Vec<(GdLevel, i64, i64)>) -> Result<Vec<SavedProgress>> {
        let known: std::collections::HashSet<i64> = self.gd_levels()?.into_iter().map(|l| l.level_id).collect();
        let mut found: Vec<SavedProgress> = saved
            .into_iter()
            .filter(|(level, best, attempts)| {
                let worth = match best {
                    100 => level.stars > 0,
                    _ => (level.stars > 0 && *best >= 30) || *attempts >= 1000,
                };
                worth && level.level_id > 0 && *best > 0 && !level.name.is_empty() && !known.contains(&level.level_id)
            })
            .map(|(level, best, _)| SavedProgress { level, best })
            .collect();
        found.sort_by(|a, b| b.level.stars.cmp(&a.level.stars).then_with(|| a.level.name.cmp(&b.level.name)));
        found.dedup_by_key(|p| p.level.level_id);
        Ok(found)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedProgress {
    pub level: GdLevel,
    pub best: i64,
}

/// A file OneDrive (or the like) keeps online only: reading it would download it.
#[cfg(windows)]
pub fn is_online_only(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    // Offline, recall on open, recall on data access.
    meta.file_attributes() & (0x1000 | 0x40000 | 0x400000) != 0
}

#[cfg(not(windows))]
pub fn is_online_only(_: &std::fs::Metadata) -> bool {
    false
}

fn looks_like_gd(name: &str) -> bool {
    let name = name.to_lowercase().replace([' ', '-', '_'], "");
    name.contains("geometrydash") || name == "gd"
}

fn count_videos(dir: &Path, deeper: bool) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() && deeper => count_videos(&entry.path(), true),
            Ok(kind) if kind.is_file() && is_video(&entry.path()) => 1,
            _ => 0,
        })
        .sum()
}

/// The folders in `videos` that hold videos, and the loose ones, Geometry
/// Dash's first. `skip` is the clips folder, which is read anyway.
pub fn folders_with_videos(videos: &Path, skip: &Path) -> Vec<FolderFound> {
    let mut found: Vec<FolderFound> = std::fs::read_dir(videos)
        .map(|entries| entries.flatten().collect::<Vec<_>>())
        .unwrap_or_default()
        .into_iter()
        .filter(|e| e.file_type().is_ok_and(|k| k.is_dir()) && e.path() != skip)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let videos = count_videos(&e.path(), true);
            (videos > 0).then(|| FolderFound {
                path: e.path().to_string_lossy().into_owned(),
                geometry_dash: looks_like_gd(&name),
                name,
                videos,
                loose_only: false,
            })
        })
        .collect();
    found.sort_by_key(|f| (!f.geometry_dash, f.name.to_lowercase()));
    let loose = count_videos(videos, false);
    if loose > 0 && videos != skip {
        found.push(FolderFound {
            path: videos.to_string_lossy().into_owned(),
            name: "Loose files".into(),
            videos: loose,
            loose_only: true,
            geometry_dash: false,
        });
    }
    found
}

/// Free space on the drive holding `dir` (or its nearest folder that exists).
#[cfg(windows)]
pub fn free_bytes(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let there = dir.ancestors().find(|d| d.is_dir())?;
    let wide: Vec<u16> = there.as_os_str().encode_wide().chain([0]).collect();
    let mut free = 0u64;
    // SAFETY: the path ends in a zero, and only the first count is asked for.
    let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    (ok != 0).then_some(free)
}

#[cfg(not(windows))]
pub fn free_bytes(_: &Path) -> Option<u64> {
    None
}

/// Whether a video's picture is black all the way through (the first ten
/// seconds are looked at).
pub fn is_black(tools: &Tools, video: &Path) -> Option<bool> {
    let out = command(&tools.ffmpeg)
        .args(["-v", "error", "-t", "10", "-i"])
        .arg(video)
        .args(["-vf", "fps=2,scale=32:18,format=gray", "-f", "rawvideo", "pipe:1"])
        .output()
        .ok()?;
    // Video black is 16, not 0.
    (!out.stdout.is_empty()).then(|| out.stdout.iter().all(|&b| b < 24))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("newbest-setup-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn only_a_new_install_is_set_up_and_its_obs_is_held() {
        let root = temp("fresh");
        let library = Library::open(&root.join("db"), &root.join("thumbs")).unwrap();
        library.begin_setup().unwrap();
        assert!(library.setup().unwrap().fresh && !library.setup().unwrap().finished);
        assert!(library.obs_held().unwrap());
        // Choosing a folder during setup doesn't turn it into an old install.
        library.set_source_dir(&root).unwrap();
        library.begin_setup().unwrap();
        assert!(!library.setup().unwrap().finished);
        library.set_obs_settings(&library.obs_settings().unwrap()).unwrap();
        assert!(!library.obs_held().unwrap());

        let old = Library::open(&root.join("old.db"), &root.join("thumbs")).unwrap();
        old.set_source_dir(&root).unwrap();
        old.begin_setup().unwrap();
        assert!(old.setup().unwrap().finished && !old.obs_held().unwrap());
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn offers_folders_with_videos() {
        let root = temp("folders");
        for file in ["Geometry Dash/a.mp4", "Valorant/x/b.mkv", "Empty/n.txt", "NewBest/c.mp4", "loose.mp4"] {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"x").unwrap();
        }
        let found = folders_with_videos(&root, &root.join("NewBest"));
        let seen: Vec<_> = found.iter().map(|f| (f.name.as_str(), f.videos, f.geometry_dash)).collect();
        assert_eq!(seen, [("Geometry Dash", 1, true), ("Valorant", 1, false), ("Loose files", 1, false)]);
        let _ = std::fs::remove_dir_all(&root);
    }
}
