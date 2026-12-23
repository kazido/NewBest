//! Pictures of Geometry Dash levels from the Level Thumbnails service
//! (levelthumbs.prevter.me), the one behind the Geode mod of that name. Only
//! the level's ID is sent. Each picture is fetched once and kept.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use ureq::Agent;

use crate::Result;

const URL: &str = "https://levelthumbs.prevter.me/thumbnail";
const TIMEOUT: Duration = Duration::from_secs(8);
/// How long a level without a picture is left before asking again.
const RETRY_MISSING: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// How long nothing is asked after the service could not be reached.
const PAUSE: Duration = Duration::from_secs(5 * 60);

/// One request at a time, and when the last one failed.
static FETCHING: Mutex<Option<Instant>> = Mutex::new(None);

/// The saved picture or the known lack of one; None when it has to be asked for.
fn saved(dir: &Path, level_id: i64) -> Option<Option<PathBuf>> {
    let picture = dir.join(format!("{level_id}.webp"));
    if picture.is_file() {
        return Some(Some(picture));
    }
    let missing = std::fs::metadata(dir.join(format!("{level_id}.none"))).and_then(|m| m.modified());
    let fresh = missing.is_ok_and(|t| t.elapsed().map_or(true, |age| age < RETRY_MISSING));
    fresh.then_some(None)
}

/// The picture of a level, kept in `dir`. None if it has none, or for now if the
/// service can't be reached.
pub fn level_picture(dir: &Path, level_id: i64) -> Result<Option<PathBuf>> {
    // Levels only known by name have negative IDs.
    if level_id <= 0 {
        return Ok(None);
    }
    // What is already saved never waits for another level's request.
    if let Some(known) = saved(dir, level_id) {
        return Ok(known);
    }
    let mut failed = FETCHING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(known) = saved(dir, level_id) {
        return Ok(known);
    }
    if failed.is_some_and(|at| at.elapsed() < PAUSE) {
        return Ok(None);
    }

    let agent: Agent = Agent::config_builder().timeout_global(Some(TIMEOUT)).user_agent("ClipDeck").build().into();
    let answer = agent
        .get(format!("{URL}/{level_id}"))
        .call()
        .and_then(|mut response| response.body_mut().read_to_vec());
    std::fs::create_dir_all(dir)?;
    match answer {
        Ok(bytes) if is_webp(&bytes) => {
            // Written aside first, so a half-written picture is never kept.
            let part = dir.join(format!("{level_id}.part"));
            let picture = dir.join(format!("{level_id}.webp"));
            std::fs::write(&part, bytes)?;
            std::fs::rename(&part, &picture)?;
            Ok(Some(picture))
        }
        // An answer about this level only: not asked again for a while.
        Ok(_) => remember_missing(dir, level_id),
        Err(ureq::Error::StatusCode(code)) if code < 500 && code != 429 => remember_missing(dir, level_id),
        // The service is down, busy or out of reach.
        Err(_) => {
            *failed = Some(Instant::now());
            Ok(None)
        }
    }
}

fn remember_missing(dir: &Path, level_id: i64) -> Result<Option<PathBuf>> {
    std::fs::write(dir.join(format!("{level_id}.none")), "")?;
    Ok(None)
}

fn is_webp(bytes: &[u8]) -> bool {
    bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_what_is_saved_without_asking() {
        let dir = std::env::temp_dir().join(format!("clipdeck-pictures-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("5.webp"), "x").unwrap();
        std::fs::write(dir.join("6.none"), "").unwrap();
        assert_eq!(level_picture(&dir, 5).unwrap(), Some(dir.join("5.webp")));
        assert_eq!(level_picture(&dir, 6).unwrap(), None);
        assert_eq!(level_picture(&dir, -3).unwrap(), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_keeps_pictures() {
        assert!(is_webp(b"RIFF1234WEBPVP8 "));
        assert!(!is_webp(b"<html>not a picture</html>"));
    }
}
