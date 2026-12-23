//! "Join runs": several clips of the library become one new video.
//!
//! The result goes to `<clips folder>\Joined\` and is an ordinary clip with no
//! game and no Geometry Dash run, so level pages, bests and timelines never
//! count it. The originals are only read.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use crate::library::Library;
use crate::media::join::Part;
use crate::media::Tools;
use crate::scan::{index_one, FileStamp};
use crate::{games, Error, Result};

pub(crate) const FOLDER: &str = "Joined";
/// Longer names are cut, well inside what Windows allows for a path.
const MAX_NAME: usize = 100;
/// Temporary files live in here. Nothing in it has a video extension, so the
/// folder watcher and scans pass over it.
const WORK: &str = ".joining";

/// Remove what a join that was cut off (a crash, a power cut) left behind.
pub fn clean_up(library: &Library) -> Result<()> {
    if let Some(root) = library.source_dir()? {
        let folder = root.join(FOLDER);
        let _ = std::fs::remove_dir_all(folder.join(WORK));
        let _ = std::fs::remove_dir(folder); // only if nothing is in it
    }
    Ok(())
}

/// Join the clips `ids`, in order, into a new clip called `name`. Returns its id.
pub fn join_runs(
    library: &Library,
    tools: &Tools,
    ids: &[i64],
    name: &str,
    cancel: &AtomicBool,
    progress: &dyn Fn(f64),
) -> Result<i64> {
    if ids.len() < 2 {
        return Err(Error::Join("Pick at least two clips to join.".into()));
    }
    let parts = ids
        .iter()
        .map(|&id| {
            let clip = library.get(id)?.ok_or_else(|| Error::Join("One of these clips is no longer in the library.".into()))?;
            let path = PathBuf::from(&clip.path);
            if !path.is_file() {
                return Err(Error::Join(format!("The file for \"{}\" is missing. Take it out and try again.", clip.title)));
            }
            Ok(Part { path, range: None })
        })
        .collect::<Result<Vec<_>>>()?;

    let root = library.source_dir()?.ok_or_else(|| Error::Join("Choose a clips folder in Settings first.".into()))?;
    let folder = root.join(FOLDER);
    let work = folder.join(WORK);
    clean_up(library)?;
    std::fs::create_dir_all(&work)?;

    let title = name.trim();
    let title = if title.is_empty() { "Joined runs" } else { title };
    let partial = work.join("result.part");
    let joined = crate::media::join::join(tools, &parts, &work, &partial, cancel, progress)
        .and_then(|()| {
            let short: String = title.chars().take(MAX_NAME).collect();
            let output = unused_path(library, &folder, &games::safe_file_name(&short))?;
            std::fs::rename(&partial, &output)?;
            Ok(output)
        });
    let _ = std::fs::remove_dir_all(&work);
    let output = match joined {
        Ok(output) => output,
        Err(e) => {
            let _ = std::fs::remove_dir(&folder); // only if nothing is in it
            return Err(e);
        }
    };

    // Indexed at once, so the folder watcher does not announce it as a new save.
    let id = index_one(library, tools, &output, &FileStamp::of(&std::fs::metadata(&output)?))?;
    library.set_title(id, title)?;
    Ok(id)
}

/// `<name>.mp4`, or `<name> (2).mp4` and so on: never an existing file, and
/// never the path of a clip that has gone missing, whose tags, favourite and
/// run the new video would take over.
fn unused_path(library: &Library, folder: &Path, name: &str) -> Result<PathBuf> {
    let mut path = folder.join(format!("{name}.mp4"));
    let mut n = 2;
    while path.exists() || library.has_path(&path.to_string_lossy())? {
        path = folder.join(format!("{name} ({n}).mp4"));
        n += 1;
    }
    Ok(path)
}
