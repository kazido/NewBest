//! Keeping every clip and video of a Geometry Dash level in that level's own
//! folder, `<clips folder>\Geometry Dash\<level>\`.
//!
//! One pass compares where each linked clip is with where it belongs, so every
//! way of linking a clip is covered without knowing about it. A clip is moved
//! when it is first seen, when its level changes, and when its level is renamed;
//! one moved somewhere else by hand stays there. Nothing is ever overwritten,
//! files in use are left for a later pass, and every move is written down before
//! it happens (`file_moves`), so a cut-off one can be finished and all of them
//! can be undone.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};

use crate::games::safe_file_name;
use crate::library::{now_ms, Library};
use crate::organize::inside;
use crate::scan::FileStamp;
use crate::Result;

const SETTING: &str = "gd_level_folders";
/// Characters of the level's name in its folder's name.
const NAME_MAX: usize = 60;
/// Longest path a clip is moved to: FFmpeg, mpv and the Recycle Bin stop at 260.
const PATH_MAX: usize = 250;
/// What a half-copied file is called; the watcher and scan don't see it.
const PARTIAL: &str = ".moving";

/// One file to move.
#[derive(Debug, Clone, PartialEq)]
pub struct Move {
    pub clip_id: i64,
    pub from: PathBuf,
    pub to: PathBuf,
    /// The level whose folder `to` is in; None for a clip that lost its level.
    level_id: Option<i64>,
}

/// What a pass would do.
#[derive(Debug, Default)]
pub struct Plan {
    pub moves: Vec<Move>,
    /// Linked clips outside the clips folder, which are left alone.
    pub outside: Vec<PathBuf>,
    /// Clips whose new path would be too long, which are left alone.
    pub too_long: Vec<PathBuf>,
    /// Clips already where they belong, to remember as filed there.
    settled: Vec<(i64, Option<i64>, PathBuf)>,
    /// Each level's folder name, with the level name it was made from.
    names: Vec<(i64, String, String)>,
}

#[derive(Debug, Default)]
pub struct PutBack {
    pub restored: usize,
    /// Files that could not go back, with why.
    pub left: Vec<String>,
}

struct Row {
    id: i64,
    path: PathBuf,
    /// None for a filed clip that no longer has a level.
    level_id: Option<i64>,
    filed: Option<(i64, PathBuf)>,
}

pub fn is_on(library: &Library) -> Result<bool> {
    Ok(library.setting(SETTING)?.as_deref() == Some("on"))
}

pub fn set_on(library: &Library, on: bool) -> Result<()> {
    library.set_setting(SETTING, if on { "on" } else { "off" })
}

/// Work out what has to move. Changes nothing.
pub fn plan(library: &Library, root: &Path) -> Result<Plan> {
    let mut plan = Plan { names: folder_names(library)?, ..Plan::default() };
    let names: HashMap<i64, &str> = plan.names.iter().map(|(id, name, _)| (*id, name.as_str())).collect();
    let game_dir = child_dir(root, &safe_file_name(crate::gd::GAME_NAME));
    // Paths already promised to an earlier move of this pass.
    let mut promised = HashSet::new();
    // Each level's folder, looked for once: this runs every few seconds.
    let mut folders: HashMap<i64, PathBuf> = HashMap::new();

    for row in rows(library)? {
        if !inside(root, &row.path) {
            if row.level_id.is_some() {
                plan.outside.push(row.path);
            }
            continue;
        }
        if !row.path.is_file() {
            continue;
        }
        let Some(parent) = row.path.parent().map(Path::to_path_buf) else { continue };
        let folder = match row.level_id {
            Some(level) => {
                let Some(name) = names.get(&level) else { continue };
                let folder = folders.entry(level).or_insert_with(|| child_dir(&game_dir, name)).clone();
                let wanted = match &row.filed {
                    None => true,
                    Some((filed_level, _)) if *filed_level != level => true,
                    // The level was renamed; a clip moved elsewhere by hand stays.
                    Some((_, filed)) => same(&parent, filed),
                };
                if !wanted && !same(&parent, &folder) {
                    continue;
                }
                folder
            }
            // The level was taken off the clip: out of that level's folder.
            None => match &row.filed {
                Some((_, filed)) if same(&parent, filed) => game_dir.clone(),
                _ => parent.clone(),
            },
        };
        if same(&parent, &folder) {
            let unchanged = row.filed.as_ref().is_some_and(|(l, f)| Some(*l) == row.level_id && same(f, &folder));
            if !unchanged {
                plan.settled.push((row.id, row.level_id, folder));
            }
            continue;
        }
        let Some(to) = free_target(library, &folder, &row.path, &promised)? else { continue };
        if to.to_string_lossy().encode_utf16().count() > PATH_MAX {
            plan.too_long.push(row.path);
            continue;
        }
        promised.insert(lower(&to));
        plan.moves.push(Move { clip_id: row.id, from: row.path, to, level_id: row.level_id });
    }
    Ok(plan)
}

/// The folder a new file of this level belongs in; None while level folders
/// are off.
pub fn folder_for(library: &Library, root: &Path, level_id: i64) -> Result<Option<PathBuf>> {
    if !is_on(library)? {
        return Ok(None);
    }
    let names = folder_names(library)?;
    let Some((_, name, _)) = names.iter().find(|(id, ..)| *id == level_id) else { return Ok(None) };
    let folder = child_dir(&child_dir(root, &safe_file_name(crate::gd::GAME_NAME)), name);
    save_names(library, &names)?;
    Ok(Some(folder))
}

/// Leave the clips in `dir`, a folder the player sorted by hand, where they
/// are: as if moved there after filing, so only a change of level moves one.
/// Returns how many there were.
pub fn leave_in(library: &Library, root: &Path, dir: &Path) -> Result<usize> {
    let plan = plan(library, root)?;
    save_names(library, &plan.names)?;
    let mut left = 0;
    for step in plan.moves.iter().filter(|m| m.from.parent().is_some_and(|p| same(p, dir))) {
        if let Some(folder) = step.to.parent() {
            remember(library, step.clip_id, step.level_id, folder)?;
            left += 1;
        }
    }
    Ok(left)
}

/// Move every clip that isn't in its level's folder. Returns each one moved and
/// its new path. One that is in use or can't be moved is tried again next time.
pub fn file_clips(library: &Library, root: &Path) -> Result<Vec<(i64, PathBuf)>> {
    if !root.is_dir() {
        return Ok(Vec::new());
    }
    recover(library)?;
    let plan = plan(library, root)?;
    save_names(library, &plan.names)?;
    for (clip, level, folder) in &plan.settled {
        remember(library, *clip, *level, folder)?;
    }
    let game_dir = child_dir(root, &safe_file_name(crate::gd::GAME_NAME));
    let mut moved = Vec::new();
    for step in &plan.moves {
        let left_behind = filed_folder(library, step.clip_id)?;
        if move_one(library, step, "moving", "done")?.is_err() {
            continue;
        }
        if let Some(folder) = step.to.parent() {
            remember(library, step.clip_id, step.level_id, folder)?;
        }
        // The folder it was filed in, once nothing is left there.
        if let Some(old) = left_behind.filter(|old| inside(&game_dir, old) && !same(old, &game_dir)) {
            let _ = std::fs::remove_dir(old);
        }
        moved.push((step.clip_id, step.to.clone()));
    }
    Ok(moved)
}

/// Move one clip's file, writing it down first. The inner error is why it has
/// to wait or can't go.
fn move_one(library: &Library, step: &Move, pending: &str, finished: &str) -> Result<std::result::Result<(), String>> {
    // A scan, trim, join or delete is working with clip files.
    let Some(_files) = library.try_move_files() else { return Ok(Err("clips are being worked on".into())) };
    if !library.get(step.clip_id)?.is_some_and(|c| Path::new(&c.path) == step.from) {
        return Ok(Err("it has changed since".into()));
    }
    if step.to.exists() || library.id_of_path(&step.to.to_string_lossy())?.is_some_and(|id| id != step.clip_id) {
        return Ok(Err("another file is where it would go".into()));
    }
    if !not_in_use(&step.from) {
        return Ok(Err("it is in use".into()));
    }
    let Some(folder) = step.to.parent() else { return Ok(Err("no folder to go to".into())) };
    if let Err(e) = std::fs::create_dir_all(folder) {
        eprintln!("level folders: could not make {}: {e}", folder.display());
        return Ok(Err(e.to_string()));
    }
    let entry = write_down(library, step.clip_id, &step.from, &step.to, pending)?;
    // The file first: if this stops here, the next pass (or the folder scan)
    // finds the file under its new name and nowhere else.
    if let Err(e) = move_file(&step.from, &step.to) {
        eprintln!("level folders: left {} where it is: {e}", step.from.display());
        forget_entry(library, entry)?;
        let _ = std::fs::remove_dir(folder);
        return Ok(Err(e.to_string()));
    }
    set_path(library, step.clip_id, &step.to)?;
    finish_entry(library, entry, finished)?;
    Ok(Ok(()))
}

/// Finish or take back moves that were cut off part way.
pub fn recover(library: &Library) -> Result<()> {
    for (pending, finished) in [("moving", "done"), ("returning", "undone")] {
        for (entry, clip, from, to) in entries(library, pending)? {
            let Some(_files) = library.try_move_files() else { return Ok(()) };
            // What the library knows this clip's file by. An entry about a clip
            // that is gone, or has gone elsewhere since, says nothing any more.
            let Some((path, size, mtime)) = known_as(library, clip)? else {
                forget_entry(library, entry)?;
                continue;
            };
            if !same(&path, &from) && !same(&path, &to) {
                forget_entry(library, entry)?;
                continue;
            }
            // Another file may since have taken either name.
            let is_clip = |file: &Path| {
                std::fs::metadata(file).is_ok_and(|m| {
                    let stamp = FileStamp::of(&m);
                    stamp.size_bytes == size && stamp.mtime_ms == mtime
                })
            };
            let mut partial = to.as_os_str().to_owned();
            partial.push(PARTIAL);
            match (from.is_file(), to.is_file()) {
                (false, true) if is_clip(&to) => {
                    arrived(library, clip, &to)?;
                    finish_entry(library, entry, finished)?;
                }
                // Copied to another drive but the original not removed yet.
                (true, true) if is_clip(&from) && same_contents(&from, &to).unwrap_or(false) => {
                    if keep_times(&from, &to).and_then(|()| std::fs::remove_file(&from)).is_ok() {
                        arrived(library, clip, &to)?;
                        finish_entry(library, entry, finished)?;
                    }
                }
                // Neither is there (a drive unplugged, say): look again later.
                (false, false) => {}
                // It never left, or what is at the new name isn't it.
                (at_old, _) => {
                    if at_old {
                        let _ = std::fs::remove_file(&partial);
                        set_path(library, clip, &from)?;
                    }
                    forget_entry(library, entry)?;
                }
            }
        }
    }
    Ok(())
}

/// Record a move that was cut off after the file got there.
fn arrived(library: &Library, clip: i64, to: &Path) -> Result<()> {
    // A scan may have met the file first and taken it for a new one; the path
    // was free when the move was written down, so it can only be this clip.
    if let Some(other) = library.id_of_path(&to.to_string_lossy())? {
        if other != clip {
            library.delete(other)?;
        }
    }
    set_path(library, clip, to)
}

/// Undo every recorded move, newest first, and switch level folders off.
pub fn put_back(library: &Library) -> Result<PutBack> {
    set_on(library, false)?;
    recover(library)?;
    let mut result = PutBack::default();
    let mut stuck = HashSet::new();
    let mut moves = entries(library, "done")?;
    moves.reverse();
    for (entry, clip, from, to) in moves {
        // Deleted since, or an earlier step of one that could not go back.
        let Some((path, ..)) = known_as(library, clip)? else { continue };
        if stuck.contains(&clip) {
            continue;
        }
        // Already back: an undo that was cut off got this far.
        if same(&path, &from) {
            finish_entry(library, entry, "undone")?;
            continue;
        }
        let back = Move { clip_id: clip, from: to.clone(), to: from, level_id: None };
        let outcome = if same(&path, &to) {
            // Spelled as the library has it now.
            let back = Move { from: path, ..back };
            move_one(library, &back, "returning", "undone")?
        } else {
            Err("it has been moved since".into())
        };
        match outcome {
            Ok(()) => {
                finish_entry(library, entry, "undone")?;
                if let Some(folder) = to.parent() {
                    let _ = std::fs::remove_dir(folder); // only if nothing is in it
                }
                result.restored += 1;
            }
            Err(why) => {
                stuck.insert(clip);
                result.left.push(format!("{}: {why}", to.display()));
            }
        }
    }
    library.conn().execute_batch("DELETE FROM gd_filed; DELETE FROM gd_level_folders;")?;
    Ok(result)
}

// --- names ------------------------------------------------------------------

/// A folder name Windows accepts, made from a level's name.
fn folder_name(level_name: &str, level_id: i64) -> String {
    let trimmed = |s: &str| s.trim().trim_end_matches(|c: char| c == '.' || c.is_whitespace()).to_string();
    let cleaned = safe_file_name(level_name);
    let short = trimmed(&trimmed(&cleaned).chars().take(NAME_MAX).collect::<String>());
    // `safe_file_name` calls a name with nothing usable "Other".
    let nothing = short.is_empty() || (cleaned == "Other" && level_name.trim() != "Other");
    if nothing {
        return format!("Level {}", level_id.unsigned_abs());
    }
    // Device names are refused with any extension too.
    let stem = short.split('.').next().unwrap_or_default().trim_end().to_uppercase();
    let numbered = |p: &str| stem.strip_prefix(p).is_some_and(|n| n.chars().count() == 1 && "0123456789¹²³".contains(n));
    let reserved = ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"].contains(&stem.as_str()) || numbered("COM") || numbered("LPT");
    if reserved {
        format!("_{short}")
    } else {
        short
    }
}

/// The folder name of every level with clips. A level keeps the one it has until
/// it is renamed; levels sharing a name are told apart by their creator.
fn folder_names(library: &Library) -> Result<Vec<(i64, String, String)>> {
    type Level = (i64, String, String, Option<(String, String)>);
    let levels: Vec<Level> = {
        let conn = library.conn();
        let mut stmt = conn.prepare(
            "SELECT l.level_id, l.level_name, l.creator, f.name, f.level_name
             FROM gd_levels l LEFT JOIN gd_level_folders f ON f.level_id = l.level_id
             JOIN (SELECT level_id, COUNT(*) AS clips
                   FROM (SELECT level_id FROM gd_runs UNION ALL SELECT level_id FROM gd_level_videos)
                   GROUP BY level_id) r ON r.level_id = l.level_id
             ORDER BY l.level_id < 0, r.clips DESC, l.level_id",
        )?;
        let rows = stmt.query_map([], |row| {
            let kept = row.get::<_, Option<String>>(3)?.zip(row.get::<_, Option<String>>(4)?);
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, kept))
        })?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    let mut taken = HashSet::new();
    let mut names = Vec::new();
    let mut unnamed = Vec::new();
    for (id, level_name, creator, kept) in levels {
        match kept {
            Some((name, from)) if from == level_name => {
                taken.insert(name.to_lowercase());
                names.push((id, name, level_name));
            }
            _ => unnamed.push((id, level_name, creator)),
        }
    }
    for (id, level_name, creator) in unnamed {
        let base = folder_name(&level_name, id);
        let creator: String = safe_file_name(&creator).chars().take(30).collect();
        let by_creator = (creator != "Other").then(|| format!("{base} ({})", creator.trim()));
        let name = std::iter::once(base.clone())
            .chain(by_creator)
            .chain((2..).map(|n| format!("{base} ({n})")))
            .find(|name| !taken.contains(&name.to_lowercase()))
            .unwrap_or_else(|| base.clone());
        taken.insert(name.to_lowercase());
        names.push((id, name, level_name));
    }
    Ok(names)
}

// --- paths ------------------------------------------------------------------

fn lower(path: &Path) -> String {
    path.to_string_lossy().to_lowercase()
}

/// The same place as Windows sees it.
fn same(a: &Path, b: &Path) -> bool {
    lower(a) == lower(b)
}

/// `parent\name`, spelled as the folder already there is.
fn child_dir(parent: &Path, name: &str) -> PathBuf {
    let wanted = name.to_lowercase();
    std::fs::read_dir(parent)
        .into_iter()
        .flatten()
        .flatten()
        .find(|e| e.file_name().to_string_lossy().to_lowercase() == wanted && e.path().is_dir())
        .map_or_else(|| parent.join(name), |e| e.path())
}

/// Where a file of this name can go in `folder` without taking anyone's place.
fn free_target(library: &Library, folder: &Path, from: &Path, promised: &HashSet<String>) -> Result<Option<PathBuf>> {
    let Some(name) = from.file_name() else { return Ok(None) };
    let stem = from.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    let extension = from.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let mut target = folder.join(name);
    let mut copy = 2;
    // A clip deleted outside the app still owns its path in the library.
    while target.exists() || promised.contains(&lower(&target)) || library.id_of_path(&target.to_string_lossy())?.is_some() {
        target = folder.join(format!("{stem} ({copy}){extension}"));
        copy += 1;
    }
    Ok(Some(target))
}

// --- files ------------------------------------------------------------------

/// True if no program has the file open, so it isn't being written or played.
fn not_in_use(path: &Path) -> bool {
    crate::live::writer_has_finished(path)
}

/// Move a file, never over another one.
fn move_file(from: &Path, to: &Path) -> std::io::Result<()> {
    match rename_new(from, to) {
        // ERROR_NOT_SAME_DEVICE: a folder that leads to another drive.
        Err(e) if e.raw_os_error() == Some(17) => copy_then_remove(from, to),
        other => other,
    }
}

/// Rename that fails if `to` exists (`std::fs::rename` replaces it on Windows).
#[cfg(windows)]
fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    let wide = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<u16>>();
    let (from, to) = (wide(from), wide(to));
    // SAFETY: both are NUL-terminated and live through the call.
    let done = unsafe { windows_sys::Win32::Storage::FileSystem::MoveFileExW(from.as_ptr(), to.as_ptr(), 0) };
    if done == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(not(windows))]
fn rename_new(from: &Path, to: &Path) -> std::io::Result<()> {
    if to.exists() {
        return Err(std::io::ErrorKind::AlreadyExists.into());
    }
    std::fs::rename(from, to)
}

/// Move across drives: copy aside, compare, put in place, then remove.
fn copy_then_remove(from: &Path, to: &Path) -> std::io::Result<()> {
    let mut partial = to.as_os_str().to_owned();
    partial.push(PARTIAL);
    let partial = PathBuf::from(partial);
    let copied = std::fs::copy(from, &partial)
        .and_then(|_| match same_contents(from, &partial)? {
            true => rename_new(&partial, to),
            false => Err(std::io::Error::other("the copy came out different")),
        });
    if let Err(e) = copied {
        let _ = std::fs::remove_file(&partial);
        return Err(e);
    }
    // Times last: Windows gives a reused name the times of the file that had it.
    if let Err(e) = keep_times(from, to).and_then(|()| std::fs::remove_file(from)) {
        // Never two of one clip: our copy goes, the original stays.
        let _ = std::fs::remove_file(to);
        return Err(e);
    }
    Ok(())
}

/// The library knows a clip by its times too.
fn keep_times(from: &Path, to: &Path) -> std::io::Result<()> {
    // A read-only mark comes along with a copy and would refuse the change.
    let mut access = std::fs::metadata(to)?.permissions();
    let locked = access.readonly();
    if locked {
        access.set_readonly(false);
        std::fs::set_permissions(to, access.clone())?;
    }
    let meta = std::fs::metadata(from)?;
    let times = std::fs::FileTimes::new().set_modified(meta.modified()?);
    #[cfg(windows)]
    let times = {
        use std::os::windows::fs::FileTimesExt;
        match meta.created() {
            Ok(created) => times.set_created(created),
            Err(_) => times,
        }
    };
    std::fs::File::options().write(true).open(to)?.set_times(times)?;
    if locked {
        access.set_readonly(true);
        std::fs::set_permissions(to, access)?;
    }
    Ok(())
}

fn same_contents(a: &Path, b: &Path) -> std::io::Result<bool> {
    let (mut a, mut b) = (std::fs::File::open(a)?, std::fs::File::open(b)?);
    if a.metadata()?.len() != b.metadata()?.len() {
        return Ok(false);
    }
    let (mut left, mut right) = (vec![0; 1 << 20], vec![0; 1 << 20]);
    loop {
        let read = a.read(&mut left)?;
        if read == 0 {
            return Ok(true);
        }
        b.read_exact(&mut right[..read])?;
        if left[..read] != right[..read] {
            return Ok(false);
        }
    }
}

// --- records ----------------------------------------------------------------

/// Linked clips, and clips once filed that have lost their level.
fn rows(library: &Library) -> Result<Vec<Row>> {
    let conn = library.conn();
    let mut stmt = conn.prepare(
        "SELECT c.id, c.path, COALESCE(r.level_id, v.level_id), f.level_id, f.folder
         FROM clips c
         LEFT JOIN gd_runs r ON r.clip_id = c.id
         LEFT JOIN gd_level_videos v ON v.clip_id = c.id
         LEFT JOIN gd_filed f ON f.clip_id = c.id
         WHERE c.status = 'ready' AND c.pending_delete = 0 AND (c.game IS NULL OR c.game = ?1)
           AND (r.clip_id IS NOT NULL OR v.clip_id IS NOT NULL OR f.clip_id IS NOT NULL)
         ORDER BY c.id",
    )?;
    let rows = stmt.query_map([crate::gd::GAME_NAME], |row| {
        let filed = row.get::<_, Option<i64>>(3)?.zip(row.get::<_, Option<String>>(4)?);
        Ok(Row {
            id: row.get(0)?,
            path: PathBuf::from(row.get::<_, String>(1)?),
            level_id: row.get(2)?,
            filed: filed.map(|(level, folder)| (level, PathBuf::from(folder))),
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

fn save_names(library: &Library, names: &[(i64, String, String)]) -> Result<()> {
    let mut conn = library.conn();
    let tx = conn.transaction()?;
    let kept = tx
        .prepare("SELECT level_id, name, level_name FROM gd_level_folders")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<rusqlite::Result<HashSet<(i64, String, String)>>>()?;
    if kept.len() == names.len() && names.iter().all(|n| kept.contains(n)) {
        return Ok(());
    }
    tx.execute("DELETE FROM gd_level_folders", [])?;
    for (id, name, level_name) in names {
        tx.execute(
            "INSERT INTO gd_level_folders (level_id, name, level_name) VALUES (?1, ?2, ?3)",
            params![id, name, level_name],
        )?;
    }
    tx.commit()?;
    Ok(())
}

fn remember(library: &Library, clip: i64, level: Option<i64>, folder: &Path) -> Result<()> {
    let conn = library.conn();
    match level {
        Some(level) => conn.execute(
            "INSERT OR REPLACE INTO gd_filed (clip_id, level_id, folder) VALUES (?1, ?2, ?3)",
            params![clip, level, folder.to_string_lossy()],
        )?,
        None => conn.execute("DELETE FROM gd_filed WHERE clip_id = ?1", [clip])?,
    };
    Ok(())
}

fn filed_folder(library: &Library, clip: i64) -> Result<Option<PathBuf>> {
    Ok(library
        .conn()
        .query_row("SELECT folder FROM gd_filed WHERE clip_id = ?1", [clip], |row| row.get::<_, String>(0))
        .optional()?
        .map(PathBuf::from))
}

fn set_path(library: &Library, clip: i64, path: &Path) -> Result<()> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    library.set_path(clip, &path.to_string_lossy(), &name)
}

/// A clip's path, size and modified time as the library has them.
fn known_as(library: &Library, clip: i64) -> Result<Option<(PathBuf, u64, i64)>> {
    Ok(library
        .conn()
        .query_row("SELECT path, size_bytes, file_mtime_ms FROM clips WHERE id = ?1", [clip], |row| {
            Ok((PathBuf::from(row.get::<_, String>(0)?), row.get(1)?, row.get(2)?))
        })
        .optional()?)
}

fn write_down(library: &Library, clip: i64, from: &Path, to: &Path, state: &str) -> Result<i64> {
    let conn = library.conn();
    conn.execute(
        "INSERT INTO file_moves (clip_id, from_path, to_path, at_ms, state) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![clip, from.to_string_lossy(), to.to_string_lossy(), now_ms(), state],
    )?;
    Ok(conn.last_insert_rowid())
}

fn finish_entry(library: &Library, entry: i64, state: &str) -> Result<()> {
    library.conn().execute("UPDATE file_moves SET state = ?2 WHERE id = ?1", params![entry, state])?;
    Ok(())
}

fn forget_entry(library: &Library, entry: i64) -> Result<()> {
    library.conn().execute("DELETE FROM file_moves WHERE id = ?1", [entry])?;
    Ok(())
}

/// Recorded moves in this state, oldest first: entry, clip, from, to.
fn entries(library: &Library, state: &str) -> Result<Vec<(i64, i64, PathBuf, PathBuf)>> {
    let conn = library.conn();
    let mut stmt = conn.prepare("SELECT id, clip_id, from_path, to_path FROM file_moves WHERE state = ?1 ORDER BY id")?;
    let rows = stmt.query_map([state], |row| {
        Ok((row.get(0)?, row.get(1)?, PathBuf::from(row.get::<_, String>(2)?), PathBuf::from(row.get::<_, String>(3)?)))
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
#[path = "level_folders_tests.rs"]
mod tests;
