//! Whether the Recycle Bin can take a file.
//!
//! When it can't (too big for it, switched off, or a drive without one),
//! Windows deletes the file for good without a word, so this is asked first
//! and such a file is left where it is.

use std::os::windows::ffi::OsStrExt;
use std::path::Path;

use windows_sys::Win32::Storage::FileSystem::{
    GetDiskFreeSpaceExW, GetDriveTypeW, GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
};
use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows_sys::Win32::UI::Shell::{SHQueryRecycleBinW, SHQUERYRBINFO};

const FIXED_DRIVE: u32 = 3;

/// An error says why the bin would not keep `path`.
pub fn check(path: &Path) -> Result<(), String> {
    fits(path, false)
}

/// The same, and also refused if it would not fit beside what is in the bin
/// already: a full bin drops its oldest files for good, which for many clips
/// moved at once can be the first of them.
pub fn check_room(path: &Path) -> Result<(), String> {
    fits(path, true)
}

fn fits(path: &Path, beside_the_rest: bool) -> Result<(), String> {
    let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
    let path = std::path::absolute(path).map_err(|e| e.to_string())?;
    let no_bin = || "its drive has no Recycle Bin, so it was not deleted".to_string();

    let mut mount = [0u16; 512];
    // SAFETY: every buffer is given with its length, and strings end in 0.
    let found = unsafe { GetVolumePathNameW(wide(path.as_os_str()).as_ptr(), mount.as_mut_ptr(), mount.len() as u32) };
    if found == 0 || unsafe { GetDriveTypeW(mount.as_ptr()) } != FIXED_DRIVE {
        return Err(no_bin());
    }
    let mut volume = [0u16; 64];
    if unsafe { GetVolumeNameForVolumeMountPointW(mount.as_ptr(), volume.as_mut_ptr(), volume.len() as u32) } == 0 {
        return Err(no_bin());
    }
    // "\\?\Volume{id}\": the bin's settings are filed under the id.
    let volume = String::from_utf16_lossy(&volume);
    let id = volume.find('{').zip(volume.find('}')).map(|(a, b)| &volume[a..=b]).ok_or_else(no_bin)?;
    let key = format!("Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\{id}");
    if setting(&key, "NukeOnDelete") == Some(1) {
        return Err("the Recycle Bin is turned off for its drive, so it was not deleted".into());
    }
    let room = match setting(&key, "MaxCapacity") {
        Some(megabytes) => u64::from(megabytes) << 20,
        // Not set up yet: less than any size Windows would give it.
        None => {
            let mut total = 0u64;
            unsafe { GetDiskFreeSpaceExW(mount.as_ptr(), std::ptr::null_mut(), &mut total, std::ptr::null_mut()) };
            total / 20
        }
    };
    if size >= room {
        return Err("it is too big for the Recycle Bin, so it was not deleted".into());
    }
    if beside_the_rest {
        let mut bin = SHQUERYRBINFO { cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32, i64Size: 0, i64NumItems: 0 };
        // SAFETY: the structure says its own size.
        let asked = unsafe { SHQueryRecycleBinW(mount.as_ptr(), &mut bin) };
        if asked != 0 || size.saturating_add(bin.i64Size.max(0) as u64) >= room {
            return Err("the Recycle Bin is too full to keep it, so it was not moved. Empty the bin and try again".into());
        }
    }
    Ok(())
}

fn wide(text: impl AsRef<std::ffi::OsStr>) -> Vec<u16> {
    text.as_ref().encode_wide().chain([0]).collect()
}

fn setting(key: &str, name: &str) -> Option<u32> {
    let mut value = 0u32;
    let mut size = 4u32;
    // SAFETY: room for the one DWORD asked for.
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            wide(key).as_ptr(),
            wide(name).as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut value as *mut u32).cast(),
            &mut size,
        )
    };
    (status == 0).then_some(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_small_file_fits_and_a_huge_one_does_not() {
        let path = std::env::temp_dir().join(format!("new-best-bin-test-{}.bin", std::process::id()));
        std::fs::write(&path, "made up").unwrap();
        let small = check(&path);
        // Sparse, so its terabyte takes no room on the disk.
        let sparse = std::process::Command::new("fsutil").args(["sparse", "setflag"]).arg(&path).status().unwrap();
        assert!(sparse.success());
        std::fs::File::options().write(true).open(&path).unwrap().set_len(1 << 40).unwrap();
        let huge = check(&path);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(small, Ok(()));
        assert!(huge.unwrap_err().contains("too big"));
    }
}
