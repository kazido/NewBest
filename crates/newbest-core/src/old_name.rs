//! The app was called ClipDeck before 1.0. This is the one place that still knows that name: it
//! brings a ClipDeck library over to New Best's folders, once, and finds the folder shared with a
//! mod that hasn't been updated yet.
//!
//! The old folders are only read. New Best's data folder appears in one rename, after everything
//! in it has been copied and checked, so an interrupted move simply starts again next time.

use std::io::Read;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

use crate::own_obs::{self, OwnObs};
use crate::recording::{ini_get, ini_set};

pub const OLD_IDENTIFIER: &str = "com.bryson.clipdeck";
const OLD_NAME: &str = "ClipDeck";
const OLD_DB: &str = "clipdeck.db";

/// The folder in `%LOCALAPPDATA%` shared with the Geometry Dash mod. A mod from before the rename
/// still writes to the old one. The new mod copies it to the new folder, the log last, so the log
/// being there means the new mod is in charge.
pub fn shared_dir(local_app_data: &Path) -> PathBuf {
    let [new, old] = shared_dirs(local_app_data);
    let log = crate::gd::LOG_FILE;
    if !new.join(log).exists() && old.join(log).exists() {
        old
    } else {
        new
    }
}

/// Both places the shared folder can be: the current one first.
pub fn shared_dirs(local_app_data: &Path) -> [PathBuf; 2] {
    [local_app_data.join("NewBest"), local_app_data.join(OLD_NAME)]
}

/// Where the app keeps things, under its old name and its new one.
pub struct Folders {
    /// In `%APPDATA%`: the database, thumbnails, sounds, New Best's OBS.
    pub old_data: PathBuf,
    pub new_data: PathBuf,
    /// In `%LOCALAPPDATA%`: the web view's own storage (theme, view choices).
    pub old_web: PathBuf,
    pub new_web: PathBuf,
}

/// Bring the old library over, if there is one and it hasn't been. True when it moved now.
pub fn move_over(folders: &Folders) -> Result<bool, String> {
    if to_move(folders) && old_app_running() {
        return Err("ClipDeck is still running. Quit it from the tray, then open New Best again.".into());
    }
    move_folders(folders)
}

fn to_move(folders: &Folders) -> bool {
    !folders.new_data.join(crate::db::FILE).exists() && folders.old_data.join(OLD_DB).is_file()
}

fn move_folders(folders: &Folders) -> Result<bool, String> {
    let Folders { old_data, new_data, old_web, new_web } = folders;
    if !to_move(folders) {
        return Ok(false);
    }
    close_old_obs(&old_data.join("obs"))?;

    let mut staging = new_data.as_os_str().to_owned();
    staging.push(".moving");
    let staging = PathBuf::from(staging);
    // Only ever a half-made copy of our own.
    remove_dir(&staging)?;
    copy_tree(old_data, &staging, &left_behind)?;
    copy_database(&old_data.join(OLD_DB), &staging.join(crate::db::FILE), old_data, new_data)?;
    rename_in_obs(&staging.join("obs")).map_err(|e| format!("Could not update OBS's settings: {e}"))?;

    let storage = Path::new("EBWebView").join("Default").join("Local Storage");
    if old_web.join(&storage).is_dir() {
        remove_dir(&new_web.join(&storage))?;
        // LOCK is held for a moment after the old app closes, and holds nothing.
        copy_tree(&old_web.join(&storage), &new_web.join(&storage), &|path| path.ends_with("LOCK"))?;
    }

    // Anything already there (e.g. the dev launcher's note) comes along.
    if new_data.is_dir() {
        for entry in std::fs::read_dir(new_data).map_err(|e| said(new_data, e))? {
            let entry = entry.map_err(|e| said(new_data, e))?;
            let target = staging.join(entry.file_name());
            if !target.exists() {
                std::fs::rename(entry.path(), &target).map_err(|e| said(&entry.path(), e))?;
            }
        }
        // Whatever is left has a namesake in the copy. It is set aside, not deleted.
        if std::fs::remove_dir(new_data).is_err() {
            rename_when_free(new_data, &free_name(new_data, "before-move"))?;
        }
    }
    rename_when_free(&staging, new_data)?;
    Ok(true)
}

/// `<folder>.<ending>`, numbered if that is taken.
fn free_name(folder: &Path, ending: &str) -> PathBuf {
    let mut number = 1;
    loop {
        let mut name = folder.as_os_str().to_owned();
        name.push(if number == 1 { format!(".{ending}") } else { format!(".{ending}-{number}") });
        if !Path::new(&name).exists() {
            return name.into();
        }
        number += 1;
    }
}

/// A virus scanner reading the programs just copied can hold a folder for a few seconds.
fn rename_when_free(from: &Path, to: &Path) -> Result<(), String> {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
    loop {
        match std::fs::rename(from, to) {
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied && std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
            result => return result.map_err(|e| said(to, e)),
        }
    }
}

/// Removes the old app's "start with Windows" entry. True if there was one, so the caller can
/// make one for New Best.
#[cfg(windows)]
pub fn take_old_startup_entry() -> bool {
    use windows_sys::Win32::System::Registry::{RegDeleteKeyValueW, HKEY_CURRENT_USER};
    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
    let (key, value) = (wide(r"Software\Microsoft\Windows\CurrentVersion\Run"), wide(OLD_NAME));
    // SAFETY: both strings are terminated and outlive the call.
    unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key.as_ptr(), value.as_ptr()) == 0 }
}

#[cfg(not(windows))]
pub fn take_old_startup_entry() -> bool {
    false
}

/// A plain message box, for a start that can't go on. Only for a start a person asked for.
#[cfg(windows)]
pub fn tell(message: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONWARNING, MB_SETFOREGROUND};
    let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<u16>>();
    // SAFETY: both strings are terminated and outlive the call.
    unsafe {
        MessageBoxW(std::ptr::null_mut(), wide(message).as_ptr(), wide("New Best").as_ptr(), MB_ICONWARNING | MB_SETFOREGROUND);
    }
}

#[cfg(not(windows))]
pub fn tell(_message: &str) {}

fn said(path: &Path, problem: std::io::Error) -> String {
    format!("{}: {problem}", path.display())
}

fn remove_dir(path: &Path) -> Result<(), String> {
    match std::fs::remove_dir_all(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(said(path, e)),
        _ => Ok(()),
    }
}

/// What stays in the old data folder, by its path inside it. The database is copied on its own;
/// old database backups and logs are history.
fn left_behind(path: &Path) -> bool {
    let top = path.components().next().map(|c| c.as_os_str().to_string_lossy().into_owned()).unwrap_or_default();
    let obs = Path::new("obs").join("config").join("obs-studio");
    top.starts_with(OLD_DB)
        || top.starts_with("clipdeck-before-")
        || top.starts_with("backup-")
        || ["startup.log", "window-hidden", "opened-by-hand", "obs-download.zip", "obs-unpacking"].contains(&top.as_str())
        || ["logs", "crashes", "profiler_data"].iter().any(|dir| path == obs.join(dir))
}

/// Copy a folder and compare every file with its original. `skip` gets paths inside the folder.
fn copy_tree(from: &Path, to: &Path, skip: &dyn Fn(&Path) -> bool) -> Result<(), String> {
    let mut folders = vec![PathBuf::new()];
    while let Some(inside) = folders.pop() {
        let (source, target) = (from.join(&inside), to.join(&inside));
        std::fs::create_dir_all(&target).map_err(|e| said(&target, e))?;
        for entry in std::fs::read_dir(&source).map_err(|e| said(&source, e))? {
            let entry = entry.map_err(|e| said(&source, e))?;
            let path = inside.join(entry.file_name());
            if skip(&path) {
                continue;
            }
            if entry.file_type().map_err(|e| said(&entry.path(), e))?.is_dir() {
                folders.push(path);
                continue;
            }
            let (original, copy) = (entry.path(), to.join(&path));
            std::fs::copy(&original, &copy).map_err(|e| said(&original, e))?;
            if !same_contents(&original, &copy).map_err(|e| said(&copy, e))? {
                return Err(format!("{} did not copy correctly.", original.display()));
            }
        }
    }
    Ok(())
}

fn same_contents(a: &Path, b: &Path) -> std::io::Result<bool> {
    let (mut a, mut b) = (std::fs::File::open(a)?, std::fs::File::open(b)?);
    let length = a.metadata()?.len();
    if length != b.metadata()?.len() {
        return Ok(false);
    }
    let (mut left, mut right) = (vec![0u8; 1 << 20], vec![0u8; 1 << 20]);
    let mut done = 0;
    while done < length {
        let size = (length - done).min(left.len() as u64) as usize;
        a.read_exact(&mut left[..size])?;
        b.read_exact(&mut right[..size])?;
        if left[..size] != right[..size] {
            return Ok(false);
        }
        done += size as u64;
    }
    Ok(true)
}

/// A whole copy of the database (with what is still in its write-ahead log), pointing at the
/// thumbnails in their new folder, with as many rows in every table as the original.
fn copy_database(from: &Path, to: &Path, old_data: &Path, new_data: &Path) -> Result<(), String> {
    let run = || -> rusqlite::Result<bool> {
        let old = Connection::open_with_flags(from, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        old.execute("VACUUM INTO ?1", [to.to_string_lossy()])?;
        let new = Connection::open(to)?;
        let (was, now) = (folder_prefix(old_data), folder_prefix(new_data));
        new.execute(
            "UPDATE clips SET thumb_path = ?2 || substr(thumb_path, ?3 + 1)
             WHERE lower(substr(thumb_path, 1, ?3)) = lower(?1)",
            rusqlite::params![was, now, was.chars().count() as i64],
        )?;
        Ok(row_counts(&old)? == row_counts(&new)?)
    };
    match run() {
        Ok(true) => Ok(()),
        Ok(false) => Err("The copy of the library does not match the original.".into()),
        Err(e) => Err(format!("Could not copy the library: {e}")),
    }
}

fn folder_prefix(folder: &Path) -> String {
    format!("{}{}", folder.display(), std::path::MAIN_SEPARATOR)
}

fn row_counts(db: &Connection) -> rusqlite::Result<Vec<(String, i64)>> {
    let tables: Vec<String> = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")?
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    tables
        .into_iter()
        .map(|table| {
            let count = db.query_row(&format!("SELECT count(*) FROM \"{table}\""), [], |row| row.get(0))?;
            Ok((table, count))
        })
        .collect()
}

/// Give the profile and scene collection in New Best's own OBS its new name. Ones the person made
/// or renamed themselves stay as they are.
fn rename_in_obs(root: &Path) -> std::io::Result<()> {
    let config = root.join("config").join("obs-studio");
    let name = own_obs::NAME;
    let profile = config.join("basic").join("profiles").join(name);
    let old_profile = profile.with_file_name(OLD_NAME);
    if old_profile.is_dir() {
        std::fs::rename(&old_profile, &profile)?;
        let ini_path = profile.join("basic.ini");
        if let Ok(mut ini) = std::fs::read_to_string(&ini_path) {
            if ini_get(&ini, "General", "Name") == Some(OLD_NAME) {
                ini = ini_set(&ini, "General", "Name", name);
            }
            let ini = ini.replace(&format!("[{OLD_NAME}]"), &format!("[{}]", crate::recording::OWN_SECTION));
            std::fs::write(&ini_path, ini)?;
        }
    }

    let scenes = config.join("basic").join("scenes");
    for ending in ["json", "json.bak"] {
        let old = scenes.join(format!("{OLD_NAME}.{ending}"));
        let Ok(text) = std::fs::read_to_string(&old) else { continue };
        let mut collection: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
        if collection["name"] == OLD_NAME {
            collection["name"] = name.into();
            std::fs::write(scenes.join(format!("{name}.{ending}")), collection.to_string())?;
            std::fs::remove_file(&old)?;
        }
    }

    for file in ["global.ini", "user.ini"] {
        let path = config.join(file);
        let Ok(mut ini) = std::fs::read_to_string(&path) else { continue };
        for key in ["Profile", "ProfileDir", "SceneCollection", "SceneCollectionFile"] {
            let new = match ini_get(&ini, "Basic", key) {
                Some(value) if value == OLD_NAME => name.to_string(),
                Some(value) if value.strip_suffix(".json") == Some(OLD_NAME) => format!("{name}.json"),
                _ => continue,
            };
            ini = ini_set(&ini, "Basic", key, &new);
        }
        std::fs::write(&path, ini)?;
    }
    Ok(())
}

/// The OBS run from the old folder (still recording if the app restarted around it) has to close:
/// New Best starts its own from the new folder, on the same port.
fn close_old_obs(root: &Path) -> Result<(), String> {
    OwnObs::new(root.to_path_buf()).quit();
    if crate::games::processes_in("obs64.exe", root).is_empty() {
        Ok(())
    } else {
        Err("The old OBS is still open. Close it, then open New Best again.".into())
    }
}

/// The old app holds this while it runs (tauri-plugin-single-instance's name for it). Test copies
/// have names of their own.
#[cfg(windows)]
fn old_app_running() -> bool {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::OpenMutexW;
    const SYNCHRONIZE: u32 = 0x0010_0000;
    let name: Vec<u16> = format!("{OLD_IDENTIFIER}-sim\0").encode_utf16().collect();
    // SAFETY: a terminated name; the handle is closed.
    unsafe {
        let mutex = OpenMutexW(SYNCHRONIZE, 0, name.as_ptr());
        if mutex.is_null() {
            return false;
        }
        CloseHandle(mutex);
        true
    }
}

#[cfg(not(windows))]
fn old_app_running() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folders(name: &str) -> (PathBuf, Folders) {
        let root = std::env::temp_dir().join(format!("newbest-move-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let folders = Folders {
            old_data: root.join("roaming").join(OLD_IDENTIFIER),
            new_data: root.join("roaming").join("new"),
            old_web: root.join("local").join(OLD_IDENTIFIER),
            new_web: root.join("local").join("new"),
        };
        (root, folders)
    }

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn old_library(f: &Folders) -> Connection {
        std::fs::create_dir_all(&f.old_data).unwrap();
        let db = Connection::open(f.old_data.join(OLD_DB)).unwrap();
        db.pragma_update(None, "journal_mode", "WAL").unwrap();
        db.execute_batch("CREATE TABLE clips (id INTEGER, thumb_path TEXT); CREATE TABLE other (x TEXT);").unwrap();
        let thumb = f.old_data.join("thumbs").join("1.jpg");
        db.execute("INSERT INTO clips VALUES (1, ?1), (2, NULL)", [thumb.to_string_lossy()]).unwrap();
        db.execute_batch("INSERT INTO other VALUES ('a'), ('b'), ('c')").unwrap();
        db
    }

    fn thumb(f: &Folders) -> String {
        let db = Connection::open(f.new_data.join(crate::db::FILE)).unwrap();
        db.query_row("SELECT thumb_path FROM clips WHERE id = 1", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn moves_everything_and_leaves_the_old_folder() {
        let (root, f) = folders("all");
        // Kept open, so the rows are still in the write-ahead log.
        let db = old_library(&f);
        write(&f.old_data.join("thumbs").join("1.jpg"), "picture");
        write(&f.old_data.join("sounds").join("Pop.wav"), "sound");
        write(&f.old_data.join("clipdeck-before-v3.db"), "backup");
        let obs = f.old_data.join("obs").join("config").join("obs-studio");
        write(&obs.join("logs").join("today.txt"), "ClipDeck");
        write(&obs.join("user.ini"), "[Basic]\r\nProfile=ClipDeck\r\nSceneCollectionFile=ClipDeck.json\r\n");
        let profile = obs.join("basic").join("profiles").join(OLD_NAME);
        write(&profile.join("basic.ini"), "[General]\r\nName=ClipDeck\r\n[ClipDeck]\r\nQuality=High\r\n");
        write(&obs.join("basic").join("scenes").join("ClipDeck.json"), r#"{"name":"ClipDeck","sources":[1]}"#);
        let storage = Path::new("EBWebView").join("Default").join("Local Storage").join("leveldb");
        write(&f.old_web.join(&storage).join("000003.log"), "theme");
        write(&f.new_data.join("opened-by-hand"), "");

        assert_eq!(move_folders(&f), Ok(true));

        assert_eq!(thumb(&f), f.new_data.join("thumbs").join("1.jpg").to_string_lossy());
        let read = |p: PathBuf| std::fs::read_to_string(p).unwrap();
        assert_eq!(read(f.new_data.join("sounds").join("Pop.wav")), "sound");
        assert!(f.new_data.join("opened-by-hand").exists());
        assert!(!f.new_data.join("clipdeck-before-v3.db").exists());
        let new_obs = f.new_data.join("obs").join("config").join("obs-studio");
        assert!(!new_obs.join("logs").exists());
        assert!(read(new_obs.join("user.ini")).contains("Profile=New Best\r\nSceneCollectionFile=New Best.json"));
        let ini = read(new_obs.join("basic").join("profiles").join("New Best").join("basic.ini"));
        assert_eq!(ini, "[General]\r\nName=New Best\r\n[NewBest]\r\nQuality=High\r\n");
        let scenes = read(new_obs.join("basic").join("scenes").join("New Best.json"));
        assert!(scenes.contains(r#""name":"New Best""#) && scenes.contains("[1]"));
        assert!(!new_obs.join("basic").join("scenes").join("ClipDeck.json").exists());
        assert_eq!(read(f.new_web.join(&storage).join("000003.log")), "theme");
        // The old folders are as they were.
        assert_eq!(read(obs.join("user.ini")).lines().nth(1), Some("Profile=ClipDeck"));
        assert!(profile.join("basic.ini").exists());

        // Done once: what New Best has since is never overwritten.
        write(&f.new_data.join("sounds").join("Pop.wav"), "changed");
        assert_eq!(move_folders(&f), Ok(false));
        assert_eq!(read(f.new_data.join("sounds").join("Pop.wav")), "changed");
        drop(db);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_interrupted_move_starts_again() {
        let (root, f) = folders("cut");
        drop(old_library(&f));
        let mut staging = f.new_data.as_os_str().to_owned();
        staging.push(".moving");
        write(&PathBuf::from(&staging).join(crate::db::FILE), "half a database");
        assert_eq!(move_folders(&f), Ok(true));
        assert!(thumb(&f).starts_with(&*f.new_data.to_string_lossy()));
        assert!(!PathBuf::from(staging).exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_failed_move_leaves_no_new_library() {
        let (root, f) = folders("bad");
        write(&f.old_data.join(OLD_DB), "not a database");
        assert!(move_folders(&f).is_err());
        assert!(!f.new_data.join(crate::db::FILE).exists());
        assert!(f.old_data.join(OLD_DB).exists());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn nothing_to_move_for_someone_new() {
        let (root, f) = folders("new");
        assert_eq!(move_folders(&f), Ok(false));
        assert!(!f.new_data.exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn shared_folder_follows_the_mod() {
        let (root, _) = folders("shared");
        let [new, old] = shared_dirs(&root);
        assert_eq!(shared_dir(&root), new);
        write(&old.join(crate::gd::LOG_FILE), "{}");
        assert_eq!(shared_dir(&root), old);
        write(&new.join(crate::gd::LOG_FILE), "{}");
        assert_eq!(shared_dir(&root), new);
        std::fs::remove_dir_all(root).unwrap();
    }

    /// `set NEWBEST_TRY=<folder holding copies: roaming\com.bryson.clipdeck, local\com.bryson.clipdeck>`
    /// then `cargo test --release tries_the_move -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn tries_the_move_on_a_copy() {
        let root = PathBuf::from(std::env::var_os("NEWBEST_TRY").expect("NEWBEST_TRY"));
        let f = Folders {
            old_data: root.join("roaming").join(OLD_IDENTIFIER),
            new_data: root.join("roaming").join("com.bry400.newbest"),
            old_web: root.join("local").join(OLD_IDENTIFIER),
            new_web: root.join("local").join("com.bry400.newbest"),
        };
        let started = std::time::Instant::now();
        println!("moved: {:?} in {:?}", move_folders(&f), started.elapsed());
        let db = Connection::open(f.new_data.join(crate::db::FILE)).unwrap();
        println!("{:?}", row_counts(&db).unwrap());
    }
}
