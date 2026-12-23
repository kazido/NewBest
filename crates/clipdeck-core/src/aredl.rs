//! Ranks from the All Rated Extreme Demons List (aredl.net), matched to levels
//! by GD level ID. The whole list comes in one public request (no key, nothing
//! about the user is sent) and is kept in the database, so ranks work offline.

use std::time::Duration;

use serde::Deserialize;
use ureq::Agent;

use crate::library::Library;
use crate::{Error, Result};

const LIST_URL: &str = "https://api.aredl.net/v2/api/aredl/levels";
const TIMEOUT: Duration = Duration::from_secs(30);
/// How old the saved list may get before it is fetched again.
const MAX_AGE_MS: i64 = 24 * 60 * 60 * 1000;

/// One level of the list, as saved.
#[derive(Debug, PartialEq)]
pub struct Entry {
    pub level_id: i64,
    pub name: String,
    pub two_player: bool,
    /// None when the level is not ranked (moved to the legacy list, say).
    pub rank: Option<i64>,
}

fn parse(body: &str) -> serde_json::Result<Vec<Entry>> {
    #[derive(Deserialize)]
    struct Level {
        level_id: i64,
        #[serde(default)]
        name: String,
        two_player: bool,
        position: Option<i64>,
        status: String,
    }
    let levels: Vec<Level> = serde_json::from_str(body)?;
    Ok(levels
        .into_iter()
        .map(|l| Entry {
            level_id: l.level_id,
            name: l.name,
            two_player: l.two_player,
            // Legacy levels keep a position on the site, but it is not a rank.
            rank: l.position.filter(|_| l.status == "MainList"),
        })
        .collect())
}

fn fetch() -> Result<Vec<Entry>> {
    let agent: Agent = Agent::config_builder().timeout_global(Some(TIMEOUT)).user_agent("ClipDeck").build().into();
    let failed = |e: String| Error::Online(format!("Couldn't get the demon list: {e}"));
    let body = agent
        .get(LIST_URL)
        .call()
        .and_then(|mut response| response.body_mut().read_to_string())
        .map_err(|e| failed(e.to_string()))?;
    let entries = parse(&body).map_err(|e| failed(e.to_string()))?;
    // An empty or changed answer must not wipe the saved ranks.
    if entries.iter().all(|e| e.rank.is_none()) {
        return Err(failed("the answer had no ranked levels".into()));
    }
    Ok(entries)
}

/// Fetch the list if it is wanted (the library has Geometry Dash levels) and
/// the saved one is missing or a day old. On failure the saved one stays.
/// Blocks on the network: call it off the UI thread.
pub fn refresh_if_stale(library: &Library, now_ms: i64) -> Result<()> {
    if library.aredl_is_stale(now_ms, MAX_AGE_MS)? {
        library.set_aredl_ranks(&fetch()?, now_ms)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ranks_and_drops_legacy_positions() {
        let body = r#"[
            {"name":"GRIEF","level_id":149992717,"two_player":false,"position":1,"status":"MainList","tags":[]},
            {"name":"Old","level_id":5,"two_player":true,"position":1680,"status":"Legacy"},
            {"name":"Unplaced","level_id":6,"two_player":false,"position":null,"status":"Pending"}
        ]"#;
        let entry = |level_id, name: &str, two_player, rank| Entry { level_id, name: name.into(), two_player, rank };
        assert_eq!(
            parse(body).unwrap(),
            vec![entry(149992717, "GRIEF", false, Some(1)), entry(5, "Old", true, None), entry(6, "Unplaced", false, None)]
        );
        assert!(parse("<html>down</html>").is_err());
    }
}
