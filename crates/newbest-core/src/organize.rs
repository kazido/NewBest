//! Moving clips between folders, so the folders on the drive match what the app shows.

use std::path::{Component, Path, PathBuf};

use crate::games::safe_file_name;
use crate::library::Library;
use crate::media::Tools;
use crate::scan::{index_one, is_video, FileStamp};
use crate::{Error, Result};

/// True if `path` is `root` or inside it, with no ".." tricks to climb back out.
/// Whole folder names are compared, ignoring case as Windows does, so
/// `C:\ClipsBackup` is not inside `C:\Clips` but `c:\clips\x` is.
pub(crate) fn inside(root: &Path, path: &Path) -> bool {
    if path.components().any(|c| c == Component::ParentDir) {
        return false;
    }
    let lower = |p: &Path| p.components().map(|c| c.as_os_str().to_string_lossy().to_lowercase()).collect::<Vec<_>>();
    let (root, path) = (lower(root), lower(path));
    path.len() >= root.len() && path[..root.len()] == root[..]
}

#[cfg(test)]
mod inside_tests {
    use super::inside;
    use std::path::Path;

    #[test]
    fn whole_folder_names_ignoring_case() {
        assert!(inside(Path::new(r"C:\Clips"), Path::new(r"C:\Clips")));
        assert!(inside(Path::new(r"C:\Clips"), Path::new(r"c:\clips\Valorant")));
        assert!(!inside(Path::new(r"C:\Clips"), Path::new(r"C:\ClipsBackup")));
        assert!(!inside(Path::new(r"C:\Clips"), Path::new(r"C:\Clips\..\Other")));
    }
}

/// Bring a video into the library for `game`. One from elsewhere is copied into
/// the game's folder, and the original is left exactly as it is; one already in
/// the clips folder is used where it is. Returns the clip's id.
pub fn import_video(library: &Library, tools: &Tools, root: &Path, file: &Path, game: &str) -> Result<i64> {
    if !is_video(file) {
        return Err(Error::FileNotFound(file.to_path_buf()));
    }
    let source = FileStamp::of(&std::fs::metadata(file)?);
    if inside(root, file) {
        return match library.id_of_path(&file.to_string_lossy())? {
            Some(id) => Ok(id),
            None => index_one(library, tools, file, &source),
        };
    }
    let folder = root.join(safe_file_name(game));
    std::fs::create_dir_all(&folder)?;
    let stem = file.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let extension = file.extension().map(|e| e.to_string_lossy().into_owned()).unwrap_or_default();
    let mut target = folder.join(format!("{stem}.{extension}"));
    let mut copy = 2;
    while target.exists() || library.has_path(&target.to_string_lossy())? {
        target = folder.join(format!("{stem} ({copy}).{extension}"));
        copy += 1;
    }
    library.set_importing(&target, true);
    let added = copy_in(library, tools, file, &source, &target, game);
    library.set_importing(&target, false);
    added
}

fn copy_in(library: &Library, tools: &Tools, file: &Path, source: &FileStamp, target: &Path, game: &str) -> Result<i64> {
    // Copied under another extension, so the watcher only sees the whole file.
    let partial = target.with_extension("adding");
    let copied = std::fs::copy(file, &partial)
        // Dated by when the original was recorded, on the file too, so it stays
        // that way if the clip is ever read again.
        .and_then(|_| set_created(&partial, source.created_ms.min(source.mtime_ms)))
        .and_then(|_| std::fs::rename(&partial, target));
    if let Err(e) = copied {
        let _ = std::fs::remove_file(&partial);
        return Err(e.into());
    }
    let stamp = FileStamp::of(&std::fs::metadata(target)?);
    match index_one(library, tools, target, &stamp) {
        Ok(id) => {
            library.set_game(id, Some(game))?;
            Ok(id)
        }
        Err(e) => {
            // Our own copy: nothing is lost by taking it back.
            let _ = std::fs::remove_file(target);
            Err(e)
        }
    }
}

#[cfg(windows)]
fn set_created(path: &Path, ms: i64) -> std::io::Result<()> {
    use std::os::windows::fs::FileTimesExt;
    let at = std::time::UNIX_EPOCH + std::time::Duration::from_millis(ms.max(0) as u64);
    let file = std::fs::File::options().write(true).open(path)?;
    file.set_times(std::fs::FileTimes::new().set_created(at))
}

#[cfg(not(windows))]
fn set_created(_: &Path, _: i64) -> std::io::Result<()> {
    Ok(())
}

/// Make a folder called `name` inside `parent` (which must be `root` or inside it).
/// An existing folder of that name is fine. Returns its path.
pub fn create_folder(root: &Path, parent: &Path, name: &str) -> Result<PathBuf> {
    if !inside(root, parent) {
        return Err(Error::NotADirectory(parent.to_path_buf()));
    }
    let folder = parent.join(safe_file_name(name));
    std::fs::create_dir_all(&folder)?;
    Ok(folder)
}

/// Move clips into `dest` (which must be `root` or inside it), on the drive and in the
/// library. Each file is named after the clip's title. A clip never overwrites a file already there: it gets "(2)" and so on.
/// Returns the ids that were moved.
pub fn move_clips(library: &Library, root: &Path, ids: &[i64], dest: &Path) -> Result<Vec<i64>> {
    if !inside(root, dest) {
        return Err(Error::NotADirectory(dest.to_path_buf()));
    }
    std::fs::create_dir_all(dest)?;
    let _files = library.hold_files();
    let mut moved = Vec::new();
    for &id in ids {
        let Some(clip) = library.get(id)? else { continue };
        let from = PathBuf::from(&clip.path);
        if from.parent() == Some(dest) || !from.exists() {
            continue;
        }
        // The file takes the name the user gave the clip in the editor.
        let stem = safe_file_name(&clip.title);
        let extension = from.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        let mut target = dest.join(format!("{stem}{extension}"));
        let mut copy = 2;
        // A clip deleted outside New Best still owns its path in the library.
        while target.exists() || library.has_path(&target.to_string_lossy())? {
            target = dest.join(format!("{stem} ({copy}){extension}"));
            copy += 1;
        }
        let new_name = target.file_name().unwrap_or_default().to_string_lossy().into_owned();
        // The library learns the new place first, so the folder watcher sees a clip it
        // already knows rather than a new one.
        library.set_path(id, &target.to_string_lossy(), &new_name)?;
        if let Err(e) = std::fs::rename(&from, &target) {
            library.set_path(id, &clip.path, &clip.file_name)?;
            return Err(e.into());
        }
        library.adopt_gd_folder(Some(id))?;
        moved.push(id);
    }
    Ok(moved)
}
