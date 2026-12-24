//! Looks up any Geometry Dash level online, by name or ID, for the importer.
//!
//! Asks the game's own level server first, and the GDHistory archive when that
//! fails or finds nothing. Neither is a promised API, so anything unexpected is
//! an error or an empty result, never a guess. Only the search text is sent (or,
//! to name beaten levels, their IDs).

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use ureq::Agent;

use crate::library::GdLevel;
use crate::{Error, Result};

const OFFICIAL_URL: &str = "https://www.boomlings.com/database/getGJLevels21.php";
/// The key every GD client sends to read level lists. It is public.
const OFFICIAL_SECRET: &str = "Wmfd2893gb7";
const ARCHIVE_URL: &str = "https://history.geometrydash.eu/api/v1/search/level/advanced/";

const TIMEOUT: Duration = Duration::from_secs(8);
/// Least time between two searches, to stay well under the servers' limits.
const MIN_GAP: Duration = Duration::from_millis(600);
const MAX_QUERY_CHARS: usize = 64;

#[derive(Debug, Serialize)]
pub struct Found {
    pub levels: Vec<GdLevel>,
    /// The levels came from the archive, which can be out of date.
    pub archive: bool,
}

/// Levels matching a name or an ID, best match first.
pub fn search(query: &str) -> Result<Found> {
    let query: String = query.trim().chars().take(MAX_QUERY_CHARS).collect();
    if query.is_empty() {
        return Ok(Found { levels: Vec::new(), archive: false });
    }
    let mut found = online(&query);
    let builtin = builtin(&query);
    match &mut found {
        Ok(found) => {
            found.levels.splice(0..0, builtin);
        }
        Err(_) if !builtin.is_empty() => return Ok(Found { levels: builtin, archive: false }),
        Err(_) => {}
    }
    found
}

/// The levels with these IDs, for their names. Ones the game's server doesn't
/// know are left out; a failed request fails the whole lookup, so a missing one
/// always means unknown.
pub fn lookup(ids: &[i64]) -> Result<Vec<GdLevel>> {
    let agent = agent();
    let mut levels = Vec::new();
    // The server answers ten at a time.
    for chunk in ids.chunks(10) {
        wait_turn();
        let list = chunk.iter().map(i64::to_string).collect::<Vec<_>>().join(",");
        let found = official(&agent, &list, "10")
            .map_err(|_| Error::Online("Couldn't reach the level server. Check your connection.".into()))?;
        levels.extend(found.unwrap_or_default());
    }
    Ok(levels)
}

// An empty User-Agent: the official server turns away the usual ones.
fn agent() -> Agent {
    Agent::config_builder().timeout_global(Some(TIMEOUT)).user_agent("").build().into()
}

/// The game's own levels matching a name; the servers don't have them.
fn builtin(query: &str) -> Vec<GdLevel> {
    let plain = |s: &str| s.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_lowercase();
    let query = plain(query);
    if query.len() < 3 {
        return Vec::new();
    }
    crate::gd_import::official_levels().into_iter().filter(|l| plain(&l.name).contains(&query)).collect()
}

fn online(query: &str) -> Result<Found> {
    wait_turn();
    let agent = agent();
    let official = official(&agent, query, "0");
    if let Ok(Some(levels)) = &official {
        return Ok(Found { levels: levels.clone(), archive: false });
    }
    match archive(&agent, query) {
        Ok(levels) if !levels.is_empty() => Ok(Found { levels, archive: true }),
        // The official server answering "nothing" still counts as an answer.
        _ if official.is_ok() => Ok(Found { levels: Vec::new(), archive: false }),
        Ok(_) => Ok(Found { levels: Vec::new(), archive: true }),
        Err(_) => Err(Error::Online(
            "Couldn't reach the level servers. Check your connection, or type the level's name by hand.".into(),
        )),
    }
}

fn wait_turn() {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(wait) = last.and_then(|at| MIN_GAP.checked_sub(at.elapsed())) {
        std::thread::sleep(wait);
    }
    *last = Some(Instant::now());
}

/// `None` when the server has no match (it answers "-1").
fn official(agent: &Agent, query: &str, kind: &str) -> std::result::Result<Option<Vec<GdLevel>>, ureq::Error> {
    let body = agent
        .post(OFFICIAL_URL)
        .send_form([("str", query), ("type", kind), ("secret", OFFICIAL_SECRET)])?
        .body_mut()
        .read_to_string()?;
    if body.trim() == "-1" {
        return Ok(None);
    }
    let levels = parse_official(&body);
    if levels.is_empty() {
        // Not the format we know: treat it as a failure, so the archive is asked.
        return Err(ureq::Error::Other("unexpected answer from the level server".into()));
    }
    Ok(Some(levels))
}

/// The answer is `levels#creators#songs#page#hash`: levels and creators are
/// separated by `|`, and a level is `key:value:key:value...`.
fn parse_official(body: &str) -> Vec<GdLevel> {
    let mut parts = body.split('#');
    let levels = parts.next().unwrap_or_default();
    // Each creator is "playerID:name:accountID".
    let creators: Vec<(&str, &str)> = parts
        .next()
        .unwrap_or_default()
        .split('|')
        .filter_map(|c| {
            let mut fields = c.split(':');
            Some((fields.next()?, fields.next()?))
        })
        .collect();
    levels
        .split('|')
        .filter_map(|level| {
            let fields: Vec<&str> = level.split(':').collect();
            let get = |key: &str| fields.chunks_exact(2).find(|pair| pair[0] == key).map(|pair| pair[1]);
            let number = |key: &str| get(key).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
            let level_id = get("1")?.parse().ok().filter(|&id| id > 0)?;
            let stars = number("18");
            let face = if get("25") == Some("1") {
                "Auto"
            } else if get("17") == Some("1") {
                match number("43") {
                    3 => "Easy Demon",
                    4 => "Medium Demon",
                    5 => "Insane Demon",
                    6 => "Extreme Demon",
                    _ => "Hard Demon",
                }
            } else if number("8") == 0 {
                ""
            } else {
                match number("9") / 10 {
                    1 => "Easy",
                    2 => "Normal",
                    3 => "Hard",
                    4 => "Harder",
                    5 => "Insane",
                    _ => "",
                }
            };
            Some(GdLevel {
                level_id,
                name: get("2")?.to_string(),
                creator: creators.iter().find(|(id, _)| Some(*id) == get("6")).map_or_else(String::new, |c| c.1.to_string()),
                stars,
                length: number("15"),
                difficulty: difficulty(face, stars),
                challenge: false,
                aredl_rank: None,
            })
        })
        .collect()
}

/// The names the game and the mod use: a level with a face but no stars is "Unrated".
fn difficulty(face: &str, stars: i64) -> String {
    if stars == 0 && !face.is_empty() {
        format!("Unrated {face}")
    } else {
        face.to_string()
    }
}

#[derive(Deserialize)]
struct ArchiveAnswer {
    hits: Vec<ArchiveHit>,
}

#[derive(Deserialize)]
struct ArchiveHit {
    online_id: i64,
    cache_level_name: Option<String>,
    cache_username: Option<String>,
    cache_stars: Option<i64>,
    cache_length: Option<i64>,
    cache_filter_difficulty: Option<i64>,
}

fn archive(agent: &Agent, query: &str) -> std::result::Result<Vec<GdLevel>, ureq::Error> {
    let body = agent.get(ARCHIVE_URL).query("query", query).query("limit", "10").call()?.body_mut().read_to_string()?;
    parse_archive(&body, query).map_err(|e| ureq::Error::Other(Box::new(e)))
}

fn parse_archive(body: &str, query: &str) -> serde_json::Result<Vec<GdLevel>> {
    let answer: ArchiveAnswer = serde_json::from_str(body)?;
    // Searched by ID, the archive also lists levels that merely contain the number.
    let id: Option<i64> = query.parse().ok();
    let exact = id.filter(|id| answer.hits.iter().any(|h| h.online_id == *id));
    Ok(answer
        .hits
        .into_iter()
        .filter(|h| h.online_id > 0 && exact.is_none_or(|id| h.online_id == id))
        .filter_map(|h| {
            let stars = h.cache_stars.unwrap_or(0);
            let face = match h.cache_filter_difficulty.unwrap_or(0) {
                1 => "Auto",
                2 => "Easy",
                3 => "Normal",
                4 => "Hard",
                5 => "Harder",
                6 => "Insane",
                8 => "Easy Demon",
                9 => "Medium Demon",
                10 => "Hard Demon",
                11 => "Insane Demon",
                12 => "Extreme Demon",
                _ => "",
            };
            Some(GdLevel {
                level_id: h.online_id,
                name: h.cache_level_name?,
                creator: h.cache_username.unwrap_or_default(),
                stars,
                length: h.cache_length.unwrap_or(0),
                difficulty: difficulty(face, stars),
                challenge: false,
                aredl_rank: None,
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_official_answer() {
        let body = "1:10565740:2:Bloodbath:5:3:6:503085:8:10:9:50:17:1:43:6:25::18:10:15:3\
                    |1:7:2:Mine:6:9:8:10:9:30:17::43:3:25::18:0:15:1\
                    |1:8:2:New:6:9:8:0:9:0:17::25::18:0:15:0\
                    #503085:Riot:37415|1:x:2#songs#3:0:10#hash";
        let levels = parse_official(body);
        assert_eq!(levels.len(), 3);
        let first = &levels[0];
        assert_eq!((first.level_id, first.name.as_str(), first.creator.as_str()), (10565740, "Bloodbath", "Riot"));
        assert_eq!((first.difficulty.as_str(), first.stars, first.length), ("Extreme Demon", 10, 3));
        assert_eq!((levels[1].difficulty.as_str(), levels[1].creator.as_str()), ("Unrated Hard", ""));
        assert_eq!(levels[2].difficulty, "");
        assert!(parse_official("error code: 1005").is_empty());
    }

    #[test]
    fn reads_the_archive_and_keeps_only_an_exact_id() {
        let body = r#"{"hits":[
            {"online_id":10565740,"cache_level_name":"Bloodbath","cache_username":"Riot","cache_stars":10,"cache_length":3,"cache_filter_difficulty":12},
            {"online_id":77327439,"cache_level_name":"10565740 practice","cache_username":null,"cache_stars":0,"cache_length":0,"cache_filter_difficulty":4}]}"#;
        let by_name = parse_archive(body, "blood").unwrap();
        assert_eq!(by_name.len(), 2);
        assert_eq!(by_name[1].difficulty, "Unrated Hard");
        let by_id = parse_archive(body, "10565740").unwrap();
        assert_eq!(by_id.len(), 1);
        assert_eq!(by_id[0].difficulty, "Extreme Demon");
    }

    #[test]
    fn finds_built_in_levels() {
        assert_eq!(builtin("stereo mad")[0].level_id, 1);
        assert_eq!(builtin("Can't Let Go")[0].level_id, 6);
        assert!(builtin("da").is_empty());
    }

    /// Goes online: `cargo test real_search -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_search() {
        for query in ["Bloodbath", "10565740", "zzqx no such level 9q"] {
            let found = search(query).unwrap();
            println!("{query}: {} (archive: {}) {:?}", found.levels.len(), found.archive, found.levels.first());
        }
        let agent: Agent = Agent::config_builder().timeout_global(Some(TIMEOUT)).user_agent("").build().into();
        println!("archive: {:?}", archive(&agent, "Bloodbath").unwrap().first());
    }
}
