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

const FOLDER: &str = "Joined";
/// Temporary files live in here. Nothing in it has a video extension, so the
/// folder watcher and scans pass over it.
const WORK: &str = ".joining";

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
    // Anything left there is from a join that was cut off.
    let _ = std::fs::remove_dir_all(&work);
    std::fs::create_dir_all(&work)?;

    let title = name.trim();
    let title = if title.is_empty() { "Joined runs" } else { title };
    let partial = work.join("result.part");
    let joined = crate::media::join::join(tools, &parts, &work, &partial, cancel, progress)
        .and_then(|()| {
            let output = unused_path(&folder, &games::safe_file_name(title));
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

/// `<name>.mp4`, or `<name> (2).mp4` and so on: never an existing file.
fn unused_path(folder: &Path, name: &str) -> PathBuf {
    let mut path = folder.join(format!("{name}.mp4"));
    let mut n = 2;
    while path.exists() {
        path = folder.join(format!("{name} ({n}).mp4"));
        n += 1;
    }
    path
}
