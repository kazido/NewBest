//! Linking old Geometry Dash clips to levels: guesses the level and run from
//! each clip's title, and knows the levels saved in GD's own save file.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use std::io::Read;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::library::{Clip, GdLevel};

/// Clips further apart than this are separate play sessions.
const SESSION_GAP_MS: i64 = 2 * 60 * 60 * 1000;

/// Words people add to clip names that are not part of the level's name.
const FILLER: &[&str] = &["lol", "again", "idk", "fail", "raw", "footage", "me", "beating", "beat", "end", "clip", "w"];

/// What a clip's title says about its run.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleGuess {
    pub level_name: Option<String>,
    pub start_percent: Option<i64>,
    pub end_percent: Option<i64>,
    pub completed: bool,
}

/// Reads titles like "aerial gleam 74-100", "Firewall 100%", "86 again",
/// "me beating Forsaken Neon" or "56-72". Default names ("Geometry Dash
/// 2026.11.04 - 21.45.09.02", "Replay 2026-11-08 23-05-49") say nothing.
pub fn parse_title(title: &str) -> TitleGuess {
    let lower = title.to_lowercase();
    if lower.starts_with("geometry dash 20") || lower.starts_with("replay 20") {
        return TitleGuess::default();
    }
    let mut guess = TitleGuess { completed: lower.split_whitespace().any(|w| w == "beat" || w == "beating"), ..Default::default() };
    let mut name_words = Vec::new();
    for word in title.split_whitespace() {
        match parse_run(word) {
            Some((start, end)) if guess.end_percent.is_none() => {
                guess.start_percent = start;
                guess.end_percent = Some(end);
            }
            Some(_) => {}
            None if FILLER.contains(&word.to_lowercase().as_str()) => {}
            None => name_words.push(word),
        }
    }
    if guess.end_percent == Some(100) {
        guess.completed = true;
    } else if guess.completed && guess.end_percent.is_none() {
        guess.end_percent = Some(100);
    }
    if !name_words.is_empty() {
        guess.level_name = Some(title_case(&name_words.join(" ")));
    }
    guess
}

/// "49", "49%", "34-87", "34-87%" → (start, end).
fn parse_run(word: &str) -> Option<(Option<i64>, i64)> {
    let word = word.strip_suffix('%').unwrap_or(word);
    let percent = |s: &str| s.parse::<i64>().ok().filter(|p| (0..=100).contains(p) && !s.is_empty() && s.len() <= 3);
    match word.split_once('-') {
        Some((a, b)) => {
            let (a, b) = (percent(a)?, percent(b)?);
            (a < b).then_some((Some(a), b))
        }
        None => Some((None, percent(word)?)),
    }
}

/// "aerial gleam" → "Aerial Gleam"; words with capitals are kept as typed.
fn title_case(name: &str) -> String {
    name.split(' ')
        .map(|w| {
            if w.chars().any(char::is_uppercase) {
                return w.to_string();
            }
            let mut chars = w.chars();
            chars.next().map(|c| c.to_uppercase().chain(chars).collect()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// One unlinked clip with what the importer suggests for it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRow {
    pub clip: Clip,
    /// The level to link it to: a known level (with its ID), or a name only
    /// (level_id 0). None when nothing points to a level.
    pub level: Option<GdLevel>,
    pub start_percent: Option<i64>,
    pub end_percent: Option<i64>,
    /// Clips with the same number were recorded in one sitting.
    pub session: usize,
    /// The level comes from the session, not this clip's own title, so the
    /// importer leaves it unticked until the player checks it.
    pub from_session: bool,
}

/// Whether RobTop made the level. The game gives its own levels fixed numbers:
/// 1-22 for the main ones, and the thousands for The Tower, The Challenge and the
/// spin-off games. Very old online levels share the thousands, but name a creator.
pub fn is_robtop_level(level_id: i64, creator: &str) -> bool {
    (1..=22).contains(&level_id)
        || (1000..6000).contains(&level_id) && (creator.is_empty() || creator.eq_ignore_ascii_case("RobTop"))
}

/// The levels that come with the game (IDs 1-22). The level servers don't list them.
pub fn official_levels() -> Vec<GdLevel> {
    const LEVELS: [(&str, &str); 22] = [
        ("Stereo Madness", "Easy"),
        ("Back On Track", "Easy"),
        ("Polargeist", "Normal"),
        ("Dry Out", "Normal"),
        ("Base After Base", "Hard"),
        ("Cant Let Go", "Hard"),
        ("Jumper", "Harder"),
        ("Time Machine", "Harder"),
        ("Cycles", "Harder"),
        ("xStep", "Insane"),
        ("Clutterfunk", "Insane"),
        ("Theory of Everything", "Insane"),
        ("Electroman Adventures", "Insane"),
        ("Clubstep", "Hard Demon"),
        ("Electrodynamix", "Insane"),
        ("Hexagon Force", "Insane"),
        ("Blast Processing", "Harder"),
        ("Theory of Everything 2", "Hard Demon"),
        ("Geometrical Dominator", "Harder"),
        ("Deadlocked", "Hard Demon"),
        ("Fingerdash", "Insane"),
        ("Dash", "Insane"),
    ];
    (1..)
        .zip(LEVELS)
        .map(|(level_id, (name, difficulty))| GdLevel {
            level_id,
            name: name.to_string(),
            creator: "RobTop".to_string(),
            stars: 0,
            length: 0,
            difficulty: difficulty.to_string(),
            challenge: false,
            aredl_rank: None,
        })
        .collect()
}

/// Suggestions for unlinked clips, oldest first. A title naming a known level
/// gets that level; a clip with no level name gets the level of its session
/// when the session names exactly one.
pub fn suggest(mut clips: Vec<Clip>, known: &[GdLevel]) -> Vec<ImportRow> {
    clips.sort_by_key(|c| c.created_at_ms);
    let mut rows: Vec<ImportRow> = Vec::with_capacity(clips.len());
    let mut session = 0;
    for clip in clips {
        if rows.last().is_some_and(|r| clip.created_at_ms - r.clip.created_at_ms > SESSION_GAP_MS) {
            session += 1;
        }
        // A known level's name first, so "Level 2" or "The End" stay whole.
        let (level, guess) = match find_known(&clip.title, known) {
            Some((level, rest)) => (Some(level.clone()), parse_title(&rest)),
            None => {
                let guess = parse_title(&clip.title);
                let level = guess.level_name.clone().map(|name| GdLevel {
                    level_id: 0,
                    name,
                    creator: String::new(),
                    stars: 0,
                    length: 0,
                    difficulty: String::new(),
                    challenge: false,
                    aredl_rank: None,
                });
                (level, guess)
            }
        };
        rows.push(ImportRow {
            clip,
            level,
            start_percent: guess.start_percent,
            end_percent: guess.end_percent,
            session,
            from_session: false,
        });
    }
    for s in 0..=session {
        let mut names = rows.iter().filter(|r| r.session == s).filter_map(|r| r.level.as_ref());
        let Some(first) = names.next().cloned() else { continue };
        if names.all(|l| l.name.eq_ignore_ascii_case(&first.name)) {
            for row in rows.iter_mut().filter(|r| r.session == s && r.level.is_none()) {
                row.level = Some(first.clone());
                row.from_session = true;
            }
        }
    }
    rows
}

/// The known level whose whole name appears in the title (the longest, if
/// several), and the title without it.
fn find_known<'a>(title: &str, known: &'a [GdLevel]) -> Option<(&'a GdLevel, String)> {
    // Clips named after the game would otherwise all match the level "Dash".
    let title = title.to_ascii_lowercase().find("geometry dash").map_or_else(
        || title.to_string(),
        |at| format!("{}{}", title.get(..at).unwrap_or_default(), title.get(at + "geometry dash".len()..).unwrap_or_default()),
    );
    let words: Vec<&str> = title.split_whitespace().collect();
    let lower: Vec<String> = words.iter().map(|w| w.to_lowercase()).collect();
    let mut best: Option<(&GdLevel, usize, usize)> = None; // level, first word, word count
    for level in known {
        let name: Vec<String> = level.name.split_whitespace().map(str::to_lowercase).collect();
        // A name that is only numbers ("1", "2-3") would match every run.
        if name.is_empty() || name.iter().all(|w| parse_run(w).is_some()) || best.is_some_and(|b| b.2 >= name.len()) {
            continue;
        }
        if let Some(at) = lower.windows(name.len()).position(|w| w == name.as_slice()) {
            best = Some((level, at, name.len()));
        }
    }
    best.map(|(level, at, n)| (level, [&words[..at], &words[at + n..]].concat().join(" ")))
}

/// A clip the player chose to link, from the importer.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GdLink {
    pub clip_id: i64,
    /// level_id 0 links by name: to a known level of that name, or a new one.
    pub level: GdLevel,
    pub start_percent: Option<i64>,
    pub end_percent: Option<i64>,
    #[serde(default)]
    pub noclip: bool,
}

/// The levels New Best offers by name: its own, the rated ones GD's save names,
/// and the game's own. An unrated level from the save is offered only to give
/// one of its own the real ID.
pub fn known_levels(own: Vec<GdLevel>, saved: Vec<GdLevel>) -> Vec<GdLevel> {
    let mut levels = own;
    for level in saved {
        // A saved level replaces a name-only one of the same name (its real ID).
        match levels.iter().position(|l| l.level_id == level.level_id || (l.level_id < 0 && l.name.eq_ignore_ascii_case(&level.name))) {
            Some(i) if levels[i].level_id < 0 => levels[i] = GdLevel { challenge: levels[i].challenge, ..level },
            Some(_) => {}
            None if level.stars > 0 => levels.push(level),
            None => {}
        }
    }
    for level in official_levels() {
        if !levels.iter().any(|l| l.level_id == level.level_id) {
            levels.push(level);
        }
    }
    levels
}

// ----- GD's save file -----

/// Where Geometry Dash keeps its save.
pub fn save_path() -> Option<PathBuf> {
    std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("GeometryDash").join("CCGameManager.dat"))
}

/// The levels saved in GD that have a name (most entries are only an ID and
/// progress). Empty if the save can't be read: these are only suggestions.
pub fn saved_levels(path: &Path) -> Vec<GdLevel> {
    std::fs::read(path).ok().and_then(|bytes| decode_save(&bytes)).map(|xml| levels_in_save(&xml)).unwrap_or_default()
}

/// Every level in GD's save that has attempts or a name, from the played lists
/// and the levels made on this PC. Only reads. Empty if unreadable.
pub fn save_levels(game_manager: &Path) -> Vec<crate::gd_stats::SaveLevel> {
    type Stamp = [Option<(std::time::SystemTime, u64)>; 2];
    static LAST: std::sync::Mutex<Option<(PathBuf, Stamp, Vec<crate::gd_stats::SaveLevel>)>> = std::sync::Mutex::new(None);
    let local = game_manager.with_file_name("CCLocalLevels.dat");
    let stamp = [game_manager, &local].map(|p| std::fs::metadata(p).ok().and_then(|m| Some((m.modified().ok()?, m.len()))));
    let mut last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((path, seen, levels)) = last.as_ref() {
        if path == game_manager && *seen == stamp {
            return levels.clone();
        }
    }
    let read = |path: &Path| std::fs::read(path).ok().and_then(|bytes| decode_save(&bytes));
    // Without the played levels the totals would be wrong, not just short.
    let Some(played) = read(game_manager) else { return Vec::new() };
    let levels = levels_with_attempts(&played, &read(&local).unwrap_or_default());
    *last = Some((game_manager.to_path_buf(), stamp, levels.clone()));
    levels
}

fn levels_with_attempts(played: &str, made: &str) -> Vec<crate::gd_stats::SaveLevel> {
    let local = made.find("<k>LLM_01</k>").map_or("", |start| {
        let end = made[start..].find("<k>LLM_02</k>").map_or(made.len(), |i| start + i);
        &made[start..end]
    });
    PLAYED_LISTS
        .into_iter()
        .flat_map(|list| entries(played, list))
        .chain(local.split("<k>kCEK</k>").skip(1))
        .filter_map(|level| {
            let number = |key: &str| value(level, key).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
            let text = |key: &str| value(level, key).map(|v| unescape(&v)).unwrap_or_default();
            let found = crate::gd_stats::SaveLevel {
                id: number("k1"),
                name: text("k2"),
                creator: text("k5"),
                attempts: number("k18"),
                original: number("k42"),
                deaths: pairs(&text("k134")),
                length: value(level, "k23").and_then(|v| v.parse().ok()),
                // A chosen song, else the game's own track (kept apart).
                song: match number("k45") {
                    0 => value(level, "k8").and_then(|v| v.parse::<i64>().ok()).map(|track| -1 - track),
                    custom => Some(custom),
                },
            };
            (found.id > 0 || !found.name.is_empty()).then_some(found)
        })
        .collect()
}

/// A save list of "number,number,..." as pairs.
fn pairs(list: &str) -> Vec<(i64, i64)> {
    let mut numbers = list.split(',').map(|n| n.parse().ok());
    std::iter::from_fn(|| Some((numbers.next()??, numbers.next()??))).collect()
}

/// GD saves are XOR 11, then URL-safe base64, then gzip.
fn decode_save(bytes: &[u8]) -> Option<String> {
    use base64::engine::{general_purpose::GeneralPurpose, DecodePaddingMode, GeneralPurposeConfig};
    let text: Vec<u8> = bytes.iter().map(|b| b ^ 11).take_while(|&b| b != 0).collect();
    let engine = GeneralPurpose::new(
        &base64::alphabet::URL_SAFE,
        GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
    );
    let packed = engine.decode(text.trim_ascii()).ok()?;
    let mut xml = Vec::new();
    flate2::read::GzDecoder::new(packed.as_slice()).read_to_end(&mut xml).ok()?;
    Some(String::from_utf8_lossy(&xml).into_owned())
}

/// The named levels in the save's "saved online levels" list (GLM_03).
fn levels_in_save(xml: &str) -> Vec<GdLevel> {
    entries(xml, "GLM_03").filter_map(read_level).filter(|l| !l.name.is_empty()).collect()
}

/// Every demon the save shows as beaten in normal mode. Most have no name in
/// the save (it is then empty); the game's own levels get theirs.
pub fn beaten_demons(path: &Path) -> Vec<GdLevel> {
    std::fs::read(path).ok().and_then(|bytes| decode_save(&bytes)).map(|xml| demons_in_save(&xml)).unwrap_or_default()
}

/// The save's lists of played levels: the game's own, online, daily, gauntlet.
const PLAYED_LISTS: [&str; 4] = ["GLM_01", "GLM_03", "GLM_10", "GLM_16"];

fn demons_in_save(xml: &str) -> Vec<GdLevel> {
    let official = official_levels();
    let mut found: Vec<GdLevel> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for level in PLAYED_LISTS.into_iter().flat_map(|list| entries(xml, list)) {
        // k19 is the normal mode %, k25 the demon mark.
        if value(level, "k19").as_deref() != Some("100") || !level.contains("<k>k25</k><t />") {
            continue;
        }
        let Some(level) = read_level(level) else { continue };
        if seen.insert(level.level_id) {
            found.push(official.iter().find(|o| o.level_id == level.level_id).cloned().unwrap_or(level));
        }
    }
    found
}

/// Every level the save shows as beaten in normal mode, demon or not.
/// Kept until the save changes: it is asked for on every page, and is big.
pub fn beaten_levels(path: &Path) -> Arc<HashSet<i64>> {
    type Kept = (PathBuf, SystemTime, Arc<HashSet<i64>>);
    static KEPT: Mutex<Option<Kept>> = Mutex::new(None);
    let Ok(changed) = std::fs::metadata(path).and_then(|m| m.modified()) else { return Arc::default() };
    let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((from, at, levels)) = kept.as_ref() {
        if from == path && *at == changed {
            return levels.clone();
        }
    }
    // Unreadable (perhaps being written): tried again next time.
    let Some(xml) = std::fs::read(path).ok().and_then(|bytes| decode_save(&bytes)) else { return Arc::default() };
    let levels = Arc::new(levels_beaten_in(&xml));
    *kept = Some((path.to_owned(), changed, levels.clone()));
    levels
}

fn levels_beaten_in(xml: &str) -> HashSet<i64> {
    PLAYED_LISTS
        .into_iter()
        .flat_map(|list| entries(xml, list))
        .filter(|level| value(level, "k19").as_deref() == Some("100"))
        .filter_map(read_level)
        .map(|l| l.level_id)
        .collect()
}

/// The levels of one top-level list of the save.
fn entries<'a>(xml: &'a str, list: &str) -> impl Iterator<Item = &'a str> {
    let body = xml.find(&format!("<k>{list}</k>")).map_or("", |start| {
        // The list ends at the next top-level key.
        let end = xml[start + 1..].find("<k>GLM_").map_or(xml.len(), |i| start + 1 + i);
        &xml[start..end]
    });
    body.split("<k>kCEK</k>").skip(1)
}

/// One level of the save. Its name and creator are empty if not saved.
fn read_level(level: &str) -> Option<GdLevel> {
    let number = |key: &str| value(level, key).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
    let text = |key: &str| value(level, key).map(|v| unescape(&v)).unwrap_or_default();
    let stars = number("k26");
    Some(GdLevel {
        level_id: value(level, "k1")?.parse().ok()?,
        name: text("k2"),
        creator: text("k5"),
        stars,
        length: number("k23"),
        difficulty: difficulty(level.contains("<k>k25</k><t />"), number("k76"), stars),
        challenge: false,
        aredl_rank: None,
    })
}

/// The text of `<k>key</k><s>..</s>` or `<k>key</k><i>..</i>` in one level.
fn value(level: &str, key: &str) -> Option<String> {
    let at = level.find(&format!("<k>{key}</k><"))? + key.len() + 7;
    let rest = level.get(at..)?;
    let tag = rest.get(..3)?; // "<s>" or "<i>"
    if tag != "<s>" && tag != "<i>" {
        return None;
    }
    let body = &rest[3..];
    Some(body[..body.find('<')?].to_string())
}

fn unescape(s: &str) -> String {
    s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&")
}

/// The same names the mod logs. Unrated levels in the save carry no vote, so
/// they have no difficulty here.
fn difficulty(demon: bool, demon_difficulty: i64, stars: i64) -> String {
    let name = if demon {
        match demon_difficulty {
            3 => "Easy Demon",
            4 => "Medium Demon",
            5 => "Insane Demon",
            6 => "Extreme Demon",
            _ => "Hard Demon",
        }
    } else {
        match stars {
            0 => "",
            1 => "Auto",
            2 => "Easy",
            3 => "Normal",
            4 | 5 => "Hard",
            6 | 7 => "Harder",
            _ => "Insane",
        }
    };
    name.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn guess(name: Option<&str>, start: Option<i64>, end: Option<i64>, completed: bool) -> TitleGuess {
        TitleGuess { level_name: name.map(str::to_string), start_percent: start, end_percent: end, completed }
    }

    #[test]
    fn reads_level_and_run_from_titles() {
        assert_eq!(parse_title("aerial gleam 74-100"), guess(Some("Aerial Gleam"), Some(74), Some(100), true));
        assert_eq!(parse_title("Firewall 100%"), guess(Some("Firewall"), None, Some(100), true));
        assert_eq!(parse_title("56-72"), guess(None, Some(56), Some(72), false));
        assert_eq!(parse_title("86 again"), guess(None, None, Some(86), false));
        assert_eq!(parse_title("me beating Forsaken Neon"), guess(Some("Forsaken Neon"), None, Some(100), true));
        assert_eq!(parse_title("cognition end idk"), guess(Some("Cognition"), None, None, false));
        assert_eq!(parse_title("ahna 69-89"), guess(Some("Ahna"), Some(69), Some(89), false));
        assert_eq!(parse_title("Geometry Dash 2026.11.04 - 21.45.09.02"), TitleGuess::default());
        assert_eq!(parse_title("Replay 2026-11-08 23-05-49"), TitleGuess::default());
    }

    #[test]
    fn known_names_win_and_sessions_fill_unticked() {
        let level = |id, name: &str| GdLevel { level_id: id, name: name.into(), creator: String::new(), stars: 0, length: 0, difficulty: String::new(), challenge: false, aredl_rank: None };
        let known = [level(1, "Level 2"), level(2, "The End"), level(3, "1")];
        let (l, rest) = find_known("level 2 34-87", &known).unwrap();
        assert_eq!((l.level_id, parse_title(&rest).end_percent), (1, Some(87)));
        assert_eq!(find_known("the end 100%", &known).unwrap().0.level_id, 2);
        assert!(find_known("1", &known).is_none());
    }

    #[test]
    fn reads_named_levels_from_a_save() {
        let xml = "<d><k>GLM_01</k><d></d><k>GLM_03</k><d>\
            <k>1</k><d><k>kCEK</k><i>4</i><k>k1</k><i>10565740</i><k>k19</k><i>26</i><k>k25</k><t /><k>k26</k><i>10</i>\
            <k>k76</k><i>6</i><k>k2</k><s>Blood &amp; bath</s><k>k5</k><s>Riot</s></d>\
            <k>2</k><d><k>kCEK</k><i>4</i><k>k1</k><i>116760828</i><k>k19</k><i>54</i></d>\
            </d><k>GLM_10</k><d><k>kCEK</k><i>4</i><k>k1</k><i>5</i><k>k2</k><s>Not saved</s></d></d>";
        let levels = levels_in_save(xml);
        assert_eq!(levels.len(), 1);
        assert_eq!((levels[0].level_id, levels[0].name.as_str()), (10565740, "Blood & bath"));
        assert_eq!((levels[0].creator.as_str(), levels[0].difficulty.as_str()), ("Riot", "Extreme Demon"));
    }

    #[test]
    fn finds_beaten_demons_in_a_save() {
        let level = |id: i64, percent: i64| format!("<k>x</k><d><k>kCEK</k><i>4</i><k>k1</k><i>{id}</i><k>k19</k><i>{percent}</i><k>k25</k><t /><k>k76</k><i>5</i></d>");
        let xml = format!("<k>GLM_01</k><d>{}</d><k>GLM_03</k><d>{}{}</d><k>GLM_10</k><d>{}</d>", level(14, 100), level(500, 100), level(600, 99), level(500, 100));
        let found = demons_in_save(&xml);
        assert_eq!(found.iter().map(|l| (l.level_id, l.name.as_str())).collect::<Vec<_>>(), [(14, "Clubstep"), (500, "")]);
    }
}

/// Reads this machine's real GD save: `cargo test real_save -- --ignored --nocapture`.
#[cfg(test)]
#[test]
#[ignore]
fn real_save() {
    let levels = saved_levels(&save_path().unwrap());
    println!("{} named levels: {:?}", levels.len(), levels.iter().map(|l| (&l.name, &l.difficulty)).collect::<Vec<_>>());
    assert!(!levels.is_empty());
}
