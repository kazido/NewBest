//! "Join runs": several clips of the library become one new video.
//!
//! The result goes into the folder most of its clips are in, and is an ordinary
//! clip with no game and no Geometry Dash run, so level pages, bests and
//! timelines never count it. The originals are only read. It is put together in
//! `<clips folder>\Joined\.joining` first.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;

use serde::Deserialize;

use crate::level_folders;
use crate::library::Library;
use crate::media::join::{Part, Text};
use crate::media::Tools;
use crate::scan::{index_one, FileStamp};
use crate::{games, Error, Result};

pub(crate) const FOLDER: &str = "Joined";
/// Longer names are cut, well inside what Windows allows for a path.
const MAX_NAME: usize = 100;
/// Temporary files live in here. Nothing in it has a video extension, so the
/// folder watcher and scans pass over it.
const WORK: &str = ".joining";

fn as_recorded() -> f64 {
    1.0
}

fn card_seconds() -> f64 {
    1.5
}

/// What the new video is made of, in order.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Item {
    /// A whole clip.
    Whole { id: i64 },
    /// Some seconds of a clip, maybe with text, maybe fading from or to black.
    Stretch {
        id: i64,
        from: f64,
        to: f64,
        #[serde(default)]
        texts: Vec<Text>,
        #[serde(default, rename = "fadeIn")]
        fade_in: f64,
        #[serde(default, rename = "fadeOut")]
        fade_out: f64,
        #[serde(default = "as_recorded")]
        volume: f64,
    },
    /// A black card with text, such as what is missing.
    Gap {
        texts: Vec<Text>,
        #[serde(default = "card_seconds")]
        seconds: f64,
        #[serde(default, rename = "fadeOut")]
        fade_out: f64,
    },
}

/// Remove what a join that was cut off (a crash, a power cut) left behind.
pub fn clean_up(library: &Library) -> Result<()> {
    if let Some(root) = library.source_dir()? {
        let folder = root.join(FOLDER);
        let _ = std::fs::remove_dir_all(folder.join(WORK));
        let _ = std::fs::remove_dir(folder); // only if nothing is in it
    }
    Ok(())
}

/// Make a new clip called `name` out of `items`. Returns its id.
pub fn join_runs(
    library: &Library,
    tools: &Tools,
    items: &[Item],
    name: &str,
    cancel: &AtomicBool,
    progress: &dyn Fn(f64),
    level: Option<i64>,
) -> Result<i64> {
    if items.iter().filter(|i| !matches!(i, Item::Gap { .. })).count() == 0
        || matches!(items, [Item::Whole { .. }])
    {
        return Err(Error::Join("Pick at least two clips to join.".into()));
    }
    let _files = library.hold_files();
    let path_of = |id: i64| {
        let clip = library.get(id)?.ok_or_else(|| Error::Join("One of these clips is no longer in the library.".into()))?;
        let path = PathBuf::from(&clip.path);
        if !path.is_file() {
            return Err(Error::Join(format!("The file for \"{}\" is missing. Take it out and try again.", clip.title)));
        }
        Ok(path)
    };
    // The folder of each clip used, to save the new one beside most of them.
    let mut homes: Vec<PathBuf> = Vec::new();
    let mut path_of = |id: i64| {
        let path = path_of(id)?;
        homes.extend(path.parent().map(Path::to_path_buf));
        Ok::<_, Error>(path)
    };
    let parts = items
        .iter()
        .map(|item| {
            Ok(match item {
                Item::Whole { id } => {
                    Part::Clip { path: path_of(*id)?, range: None, texts: Vec::new(), fade_in: 0.0, fade_out: 0.0, volume: 1.0 }
                }
                Item::Stretch { id, from, to, texts, fade_in, fade_out, volume } => Part::Clip {
                    path: path_of(*id)?,
                    range: Some((*from, *to)),
                    texts: texts.clone(),
                    fade_in: *fade_in,
                    fade_out: *fade_out,
                    volume: *volume,
                },
                Item::Gap { texts, seconds, fade_out } => Part::Card { texts: texts.clone(), seconds: *seconds, fade_out: *fade_out },
            })
        })
        .collect::<Result<Vec<_>>>()?;

    let root = library.source_dir()?.ok_or_else(|| Error::Join("Choose a clips folder in Settings first.".into()))?;
    let staging = root.join(FOLDER);
    let work = staging.join(WORK);
    // A level's video is saved straight into the level's folder.
    let filed = match level {
        Some(level) => level_folders::folder_for(library, &root, level)?,
        None => None,
    };
    let folder = filed.unwrap_or_else(|| most_common(&homes).unwrap_or(&staging).to_path_buf());
    clean_up(library)?;
    std::fs::create_dir_all(&work)?;

    let title = name.trim();
    let title = if title.is_empty() { "Joined runs" } else { title };
    let partial = work.join("result.part");
    let joined = crate::media::join::join(tools, &parts, &work, &partial, cancel, progress)
        .and_then(|()| {
            let short: String = title.chars().take(MAX_NAME).collect();
            std::fs::create_dir_all(&folder)?;
            let output = unused_path(library, &folder, &games::safe_file_name(&short))?;
            std::fs::rename(&partial, &output)?;
            Ok(output)
        });
    let _ = std::fs::remove_dir_all(&work);
    let output = match joined {
        Ok(output) => output,
        Err(e) => {
            let _ = std::fs::remove_dir(&staging); // only if nothing is in it
            return Err(e);
        }
    };
    let _ = std::fs::remove_dir(&staging);

    // Indexed at once, so the folder watcher does not announce it as a new save.
    let id = index_one(library, tools, &output, &FileStamp::of(&std::fs::metadata(&output)?))?;
    library.set_title(id, title)?;
    if let Some(level) = level {
        library.set_level_video(id, level)?;
    }
    Ok(id)
}

/// The folder named most often; of equals, the one named last, which is where
/// the furthest run lives.
fn most_common(folders: &[PathBuf]) -> Option<&Path> {
    folders.iter().max_by_key(|f| folders.iter().filter(|other| other == f).count()).map(PathBuf::as_path)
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
