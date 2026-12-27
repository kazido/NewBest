//! Linking old Geometry Dash clips to levels: guesses the level and run from
//! each clip's title, and knows the levels saved in GD's own save file.

use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use std::io::Read;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::library::{in_gd_folder, Clip, GdLevel, Library};
use crate::Result;

/// Clips further apart than this are separate play sessions.
const SESSION_GAP_MS: i64 = 2 * 60 * 60 * 1000;

/// Words people add to clip names that are not part of the level's name.
const FILLER: &[&str] = &["lol", "again", "idk", "fail", "raw", "footage", "me", "end", "clip", "w", "nb", "pb"];

/// Words that say the level was beaten.
const BEATEN: &[&str] = &["beat", "beating", "complete", "completed", "victory"];

/// Words that say it wasn't, after all.
const NOT_BEATEN: &[&str] = &["almost", "nearly", "cant", "can't", "cannot", "not", "never", "failed", "didnt", "didn't", "trying", "to"];

/// What a number before or after these counts, instead of percent.
const COUNTED: &[&str] = &["att", "attempt", "attempts", "fps", "hz"];

/// What a clip's title says about its run.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TitleGuess {
    pub level_name: Option<String>,
    pub start_percent: Option<i64>,
    pub end_percent: Option<i64>,
    pub completed: bool,
    /// The percentage may be part of the level's name ("Wave2"), so it is only suggested.
    pub unsure: bool,
}

/// A stretch of a title that is all digits, all letters, all spaces, or one other character.
struct Token<'a> {
    text: &'a str,
    at: usize,
}

impl Token<'_> {
    fn first(&self) -> char {
        self.text.chars().next().unwrap_or(' ')
    }
    fn is_number(&self) -> bool {
        self.first().is_ascii_digit()
    }
    fn is_word(&self) -> bool {
        self.first().is_alphabetic()
    }
    fn is_space(&self) -> bool {
        self.first().is_whitespace()
    }
    fn is(&self, chars: &str) -> bool {
        chars.contains(self.first()) && !self.is_word() && !self.is_number()
    }
    fn end(&self) -> usize {
        self.at + self.text.len()
    }
}

fn tokens(text: &str) -> Vec<Token<'_>> {
    let class = |c: char| {
        if c.is_ascii_digit() {
            1
        } else if c.is_alphabetic() || c == '\'' {
            2
        } else if c.is_whitespace() {
            3
        } else {
            0
        }
    };
    let mut out = Vec::new();
    let mut from = 0;
    let mut chars = text.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        let next = chars.peek().map(|&(_, n)| n);
        if next.is_none_or(|n| class(c) == 0 || class(n) != class(c)) {
            let end = at + c.len_utf8();
            out.push(Token { text: &text[from..end], at: from });
            from = end;
        }
    }
    out
}

fn blank(text: &str, spans: &[(usize, usize)]) -> String {
    text.char_indices().map(|(at, c)| if spans.iter().any(|&(a, b)| at >= a && at < b) { ' ' } else { c }).collect()
}

/// The title without what a recorder or Windows added: the game's name, dates,
/// times, copy numbers and attempt counts.
fn tidy(title: &str) -> String {
    const MONTHS: [&str; 23] = [
        "jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec", "january", "february", "march",
        "april", "june", "july", "august", "september", "october", "november", "december",
    ];
    let mut title = title.replace('_', " ");
    // Clips named after the game would otherwise all match the level "Dash".
    for game in ["geometry dash", "geometrydash"] {
        while let Some(at) = title.to_ascii_lowercase().find(game) {
            title.replace_range(at..at + game.len(), " ");
        }
    }
    let t = tokens(&title);
    let digits = |i: usize, min: usize, max: usize| t.get(i).is_some_and(|x| x.is_number() && (min..=max).contains(&x.text.len()));
    let joint = |i: usize| t.get(i).is_some_and(|x| x.is("-./:"));
    let three = |i: usize, a: (usize, usize), b: (usize, usize), c: (usize, usize)| {
        digits(i, a.0, a.1) && joint(i + 1) && digits(i + 2, b.0, b.1) && joint(i + 3) && digits(i + 4, c.0, c.1)
    };
    let mut spans = Vec::new();
    let mut i = 0;
    while i < t.len() {
        let mut last = None;
        let word = |i: usize, list: &[&str]| t.get(i).is_some_and(|x| list.iter().any(|w| x.text.eq_ignore_ascii_case(w)));
        let spaced = |i: usize| if t.get(i).is_some_and(Token::is_space) { i + 1 } else { i };
        if three(i, (4, 4), (1, 2), (1, 2)) || three(i, (1, 2), (1, 2), (4, 4)) || three(i, (1, 2), (1, 2), (2, 2)) && !three(i, (2, 2), (2, 2), (2, 2)) || three(i, (1, 1), (1, 2), (2, 2)) {
            last = Some(i + 4);
        } else if three(i, (2, 2), (2, 2), (2, 2)) {
            // A time, perhaps with hundredths.
            last = Some(if joint(i + 5) && digits(i + 6, 1, 3) { i + 6 } else { i + 4 });
        } else if digits(i, 6, usize::MAX) {
            last = Some(i);
        } else if t[i].text == "(" && digits(i + 1, 1, 3) && t.get(i + 2).is_some_and(|x| x.text == ")") {
            last = Some(i + 2);
        } else if word(i, COUNTED) && digits(spaced(i + 1), 1, usize::MAX) && !word(i, &["fps", "hz"]) {
            last = Some(spaced(i + 1));
        } else if t[i].is_number() && word(spaced(i + 1), COUNTED) {
            last = Some(spaced(i + 1));
        } else if word(i, &MONTHS) && digits(spaced(i + 1), 1, 2) {
            last = Some(spaced(i + 1));
        }
        match last {
            Some(last) => {
                spans.push((t[i].at, t[last].end()));
                i = last + 1;
            }
            None => i += 1,
        }
    }
    blank(&title, &spans)
}

struct Run {
    start: Option<i64>,
    end: i64,
    span: (usize, usize),
    /// 0 is a range, 1 has a "%", 2 stands alone, 3 is stuck to a word.
    kind: u8,
    unsure: bool,
}

fn runs(text: &str) -> Vec<Run> {
    let t = tokens(text);
    let percent = |i: usize| {
        let x: &Token = t.get(i)?;
        (x.is_number() && x.text.len() <= 3).then(|| x.text.parse::<i64>().ok()).flatten().filter(|p| *p <= 100)
    };
    let skip = |i: usize| if t.get(i).is_some_and(Token::is_space) { i + 1 } else { i };
    let sign = |i: usize| t.get(skip(i)).is_some_and(|x| x.text == "%").then(|| skip(i));
    let mut found = Vec::new();
    let mut i = 0;
    while i < t.len() {
        let Some(n) = percent(i) else {
            i += 1;
            continue;
        };
        let after = sign(i + 1).map_or(i + 1, |at| at + 1);
        let mut join = skip(after);
        let word_to = t.get(join).is_some_and(|x| x.text.eq_ignore_ascii_case("to"));
        let marks = t[join.min(t.len())..].iter().take_while(|x| x.is("-\u{2013}\u{2014}~>/")).count();
        if word_to || marks > 0 {
            join = skip(join + marks.max(1));
            if let Some(b) = percent(join).filter(|b| n < *b) {
                let last = sign(join + 1).unwrap_or(join);
                // "1-5" and "12/26" may be a day.
                let unsure = (1..=12).contains(&n) && b <= 31;
                found.push(Run { start: Some(n), end: b, span: (t[i].at, t[last].end()), kind: 0, unsure });
                i = last + 1;
                continue;
            }
        }
        // "56.7%" is 56.
        let decimal = t.get(i + 1).is_some_and(|x| x.text == ".") && t.get(i + 2).is_some_and(Token::is_number);
        let signed = sign(if decimal { i + 3 } else { i + 1 });
        if let Some(at) = signed {
            found.push(Run { start: None, end: n, span: (t[i].at, t[at].end()), kind: 1, unsure: false });
            i = at + 1;
            continue;
        }
        // "56.7" is 56, but "12.26" may be something else.
        if decimal {
            found.push(Run { start: None, end: n, span: (t[i].at, t[i + 2].end()), kind: 2, unsure: true });
            i += 3;
            continue;
        }
        let before = i.checked_sub(1).map(|b| &t[b]).filter(|x| x.is_word());
        let behind = t.get(i + 1).filter(|x| x.is_word());
        let part_of_word = |x: &Token| ["st", "nd", "rd", "th", "x", "v", "p", "k", "fps", "hz"].iter().any(|w| x.text.eq_ignore_ascii_case(w));
        if !before.is_some_and(part_of_word) && !behind.is_some_and(part_of_word) {
            let glued = before.is_some() || behind.is_some();
            // A small number is often a sequel: "Sonic Wave 2", "Bloodbath #3".
            let span = (t[i].at, t[i].end());
            found.push(Run { start: None, end: n, span, kind: if glued { 3 } else { 2 }, unsure: glued || n < 10 });
        }
        i += 1;
    }
    found
}

/// Reads titles like "aerial gleam 74-100", "56-100Shukketsu", "shukketsu_56to100",
/// "Firewall 100%", "86 again" or "me beating Forsaken Neon". Default names
/// ("Geometry Dash 2026.11.04 - 21.45.09.02", "Replay 2026-11-08 23-05-49") say
/// nothing.
pub fn parse_title(title: &str) -> TitleGuess {
    let lower = title.to_lowercase();
    if lower.starts_with("geometry dash 20") || lower.starts_with("replay 20") {
        return TitleGuess::default();
    }
    let text = tidy(title);
    let found = runs(&text);
    let kind = found.iter().map(|r| r.kind).min();
    // The first range or "%", else the last bare number: "Sonic Wave 2 56".
    let mut of_kind = found.iter().filter(|r| Some(r.kind) == kind);
    let run = if kind >= Some(2) { of_kind.next_back() } else { of_kind.next() };
    // Another bare number that could be a percent leaves it in doubt. Two side
    // by side ("56 100") are offered as a run.
    let others: Vec<&Run> = found.iter().filter(|r| kind >= Some(2) && Some(r.span) != run.map(|x| x.span) && r.end >= 10).collect();
    let pair = run.and_then(|r| {
        let first = *others.first().filter(|_| others.len() == 1)?;
        let between = text.get(first.span.1..r.span.0)?;
        (first.end < r.end && !between.is_empty() && between.trim().is_empty()).then_some(first)
    });
    // Other runs are dropped; other bare numbers belong to the name.
    let spans: Vec<_> = found
        .iter()
        .filter(|r| r.kind < 2 || Some(r.span) == run.map(|x| x.span) || Some(r.span) == pair.map(|x| x.span))
        .map(|r| r.span)
        .collect();

    let mut guess = TitleGuess {
        start_percent: pair.map(|p| p.end).or(run.and_then(|r| r.start)),
        end_percent: run.map(|r| r.end),
        unsure: run.is_some_and(|r| r.unsure) || !others.is_empty(),
        ..Default::default()
    };
    let rest = blank(&text, &spans);
    let words: Vec<&str> = rest
        .split_whitespace()
        .map(|w| w.trim_matches(|c: char| "-\u{2013}\u{2014}~>%.,()[]+|#".contains(c)))
        .filter(|w| !w.is_empty())
        .collect();
    let is = |w: &str, list: &[&str]| list.iter().any(|x| w.eq_ignore_ascii_case(x));
    let mut name = Vec::new();
    let mut i = 0;
    while i < words.len() {
        if is(words[i], &["new"]) && words.get(i + 1).is_some_and(|w| is(w, &["best"])) {
            i += 2;
            continue;
        }
        if is(words[i], BEATEN) {
            guess.completed |= !words[..i].iter().any(|w| is(w, NOT_BEATEN));
        } else if !is(words[i], FILLER) {
            name.push(words[i]);
        }
        i += 1;
    }
    if guess.end_percent == Some(100) {
        guess.completed = true;
    } else if guess.end_percent.is_some() {
        guess.completed = false;
    } else if guess.completed {
        guess.end_percent = Some(100);
    }
    if !name.is_empty() {
        guess.level_name = Some(title_case(&name.join(" ")));
    }
    guess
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
    /// The level or percentage is a guess (a typo, a number that may be part of
    /// the name, the folder's name), so it is left unticked too.
    pub unsure: bool,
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
    let names = Names::new(known);
    let mut rows: Vec<ImportRow> = Vec::with_capacity(clips.len());
    let mut session = 0;
    for clip in clips {
        if rows.last().is_some_and(|r| clip.created_at_ms - r.clip.created_at_ms > SESSION_GAP_MS) {
            session += 1;
        }
        let (level, guess, unsure) = read_clip(&clip, &names);
        rows.push(ImportRow {
            clip,
            level,
            start_percent: guess.start_percent,
            end_percent: guess.end_percent,
            session,
            from_session: false,
            unsure,
        });
    }
    for s in 0..=session {
        let mut named = rows.iter().filter(|r| r.session == s).filter_map(|r| r.level.as_ref());
        let Some(first) = named.next().cloned() else { continue };
        if named.all(|l| l.name.eq_ignore_ascii_case(&first.name)) {
            for row in rows.iter_mut().filter(|r| r.session == s && r.level.is_none()) {
                row.level = Some(first.clone());
                row.from_session = true;
            }
        }
    }
    rows
}

/// The clips with no game that look like Geometry Dash's: any in its folder,
/// else one whose name plainly gives a known level and a percent, outside the
/// folders of other games.
fn unmarked(library: &Library, names: &Names) -> Result<Vec<Clip>> {
    let Some(root) = library.source_dir()? else { return Ok(Vec::new()) };
    let games = library.games()?;
    let mut clips = library.clips_without_game()?;
    clips.retain(|clip| {
        let path = Path::new(&clip.path);
        let in_a_game = path.strip_prefix(&root).ok().and_then(Path::parent).is_some_and(|below| {
            below.components().any(|c| games.iter().any(|g| g != crate::gd::GAME_NAME && c.as_os_str().eq_ignore_ascii_case(g)))
        });
        in_gd_folder(&root, path, &games)
            || !in_a_game && names.find(&clip.title).is_some_and(|(_, rest)| {
                let guess = parse_title(&rest);
                guess.end_percent.is_some() && !guess.unsure
            })
    });
    Ok(clips)
}

/// How many clips with no game the importer would offer.
pub fn unmarked_count(library: &Library, known: &[GdLevel]) -> Result<usize> {
    Ok(unmarked(library, &Names::new(known))?.len())
}

/// What the importer lists: the unlinked Geometry Dash clips, and the clips with
/// no game that look like it.
pub fn rows(library: &Library, known: &[GdLevel]) -> Result<Vec<ImportRow>> {
    let mut clips = library.gd_level_clips(None)?;
    clips.extend(unmarked(library, &Names::new(known))?);
    let root = library.source_dir()?;
    let games = library.games()?;
    let mut rows = suggest(clips, known);
    // Without a game it may have been cleared on purpose, so one in the folder is
    // left unticked. So is a loose one named like a level of the game's own,
    // which are everyday words ("Jumper").
    for row in rows.iter_mut().filter(|r| r.clip.game.as_deref().is_none_or(str::is_empty)) {
        let folder = root.as_deref().is_some_and(|root| in_gd_folder(root, Path::new(&row.clip.path), &games));
        let own = row.level.as_ref().is_some_and(|l| is_robtop_level(l.level_id, &l.creator));
        row.unsure |= folder || own;
    }
    Ok(rows)
}

/// The level and run a clip points to, and whether that is only a guess.
fn read_clip(clip: &Clip, names: &Names) -> (Option<GdLevel>, TitleGuess, bool) {
    // A known level's name first, so "Level 2" or "The End" stay whole.
    if let Some((level, rest)) = names.find(&clip.title) {
        let guess = parse_title(&rest);
        let unsure = guess.unsure;
        return (Some(level.clone()), guess, unsure);
    }
    let guess = parse_title(&clip.title);
    if let Some(level) = guess.level_name.as_deref().and_then(|name| names.near(name)) {
        return (Some(level.clone()), guess, true);
    }
    if let Some(name) = guess.level_name.clone() {
        let level = GdLevel {
            level_id: 0,
            name,
            creator: String::new(),
            stars: 0,
            length: 0,
            difficulty: String::new(),
            challenge: false,
            aredl_rank: None,
        };
        let unsure = guess.unsure;
        return (Some(level), guess, unsure);
    }
    // A folder named after the level ("Geometry Dash\Shukketsu\56-100").
    let folder = Path::new(&clip.path).parent().and_then(Path::file_name).map(|n| n.to_string_lossy().into_owned());
    let level = folder.and_then(|f| names.find(&f).map(|(level, _)| level.clone()));
    let unsure = level.is_some() || guess.unsure;
    (level, guess, unsure)
}

/// A name without case, spaces or punctuation, with where each letter was.
fn compact(text: &str) -> (Vec<char>, Vec<usize>) {
    text.char_indices()
        .filter(|(_, c)| c.is_alphanumeric())
        .map(|(at, c)| (c.to_lowercase().next().unwrap_or(c), at))
        .unzip()
}

/// Whether a word can end between these two neighbouring characters.
fn breaks(left: Option<char>, right: Option<char>) -> bool {
    let (Some(l), Some(r)) = (left, right) else { return true };
    !l.is_alphanumeric()
        || !r.is_alphanumeric()
        || l.is_numeric() != r.is_numeric()
        || l.is_lowercase() && r.is_uppercase()
}

/// The known levels, ready to be looked for in many titles.
struct Names<'a>(Vec<(Vec<char>, &'a GdLevel)>);

impl<'a> Names<'a> {
    fn new(known: &'a [GdLevel]) -> Self {
        let usable = |level: &'a GdLevel| {
            let (name, _) = compact(&level.name);
            let word: String = name.iter().collect();
            // A name that is only numbers ("1", "2-3") would match every run.
            let numbers = name.iter().all(|c| c.is_numeric());
            let common = FILLER.contains(&word.as_str()) || BEATEN.contains(&word.as_str());
            (!numbers && !common).then_some((name, level))
        };
        Names(known.iter().filter_map(usable).collect())
    }

    /// The known level whose whole name appears in the title (the longest, if
    /// several), however it is spaced, and the title without it.
    fn find(&self, title: &str) -> Option<(&'a GdLevel, String)> {
        let title = tidy(title);
        let (letters, at) = compact(&title);
        let mut best: Option<(&GdLevel, usize, (usize, usize))> = None;
        for (name, level) in &self.0 {
            if best.is_some_and(|b| b.1 >= name.len()) {
                continue;
            }
            let span = letters.windows(name.len()).enumerate().filter(|(_, w)| *w == name.as_slice()).find_map(|(i, _)| {
                let start = at[i];
                let last = at[i + name.len() - 1];
                let end = last + title[last..].chars().next()?.len_utf8();
                let whole = breaks(title[..start].chars().next_back(), title[start..].chars().next())
                    && breaks(title[..end].chars().next_back(), title[end..].chars().next());
                whole.then_some((start, end))
            });
            if let Some(span) = span {
                best = Some((level, name.len(), span));
            }
        }
        best.map(|(level, _, span)| (level, blank(&title, &[span])))
    }

    /// The one known level a small typo away from `name`.
    fn near(&self, name: &str) -> Option<&'a GdLevel> {
        let (name, _) = compact(name);
        let allowed = match name.len() {
            0..=4 => return None,
            5..=9 => 1,
            _ => 2,
        };
        let digits = |n: &[char]| n.iter().filter(|c| c.is_numeric()).copied().collect::<Vec<_>>();
        let mut best: Option<(usize, &[char], &GdLevel)> = None;
        let mut tied = false;
        for (other, level) in &self.0 {
            if other.len().abs_diff(name.len()) > allowed || digits(other) != digits(&name) {
                continue;
            }
            let d = distance(&name, other);
            if d > allowed || best.is_some_and(|b| d > b.0) {
                continue;
            }
            // Another level of the same name is no tie: the importer asks which.
            tied = best.is_some_and(|b| b.0 == d && (tied || b.1 != other.as_slice()));
            best = Some((d, other, level));
        }
        best.filter(|_| !tied).map(|b| b.2)
    }
}

/// Letters added, dropped, changed or swapped to get from one name to the other.
fn distance(a: &[char], b: &[char]) -> usize {
    let mut rows = vec![vec![0usize; b.len() + 1]; a.len() + 1];
    for (i, row) in rows.iter_mut().enumerate() {
        row[0] = i;
    }
    rows[0] = (0..=b.len()).collect();
    for i in 1..=a.len() {
        for j in 1..=b.len() {
            let mut d = (rows[i - 1][j] + 1).min(rows[i][j - 1] + 1).min(rows[i - 1][j - 1] + usize::from(a[i - 1] != b[j - 1]));
            if i > 1 && j > 1 && a[i - 1] == b[j - 2] && a[i - 2] == b[j - 1] {
                d = d.min(rows[i - 2][j - 2] + 1);
            }
            rows[i][j] = d;
        }
    }
    rows[a.len()][b.len()]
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

/// Every level played in normal mode as the save has it: (level, best %,
/// attempts). The game's own levels get their names.
pub fn progress_in_save(path: &Path) -> Vec<(GdLevel, i64, i64)> {
    let Some(xml) = std::fs::read(path).ok().and_then(|bytes| decode_save(&bytes)) else { return Vec::new() };
    let official = official_levels();
    PLAYED_LISTS
        .into_iter()
        .flat_map(|list| entries(&xml, list))
        .filter_map(|entry| {
            let number = |key: &str| value(entry, key).and_then(|v| v.parse::<i64>().ok()).unwrap_or(0);
            let level = read_level(entry)?;
            let level = official.iter().find(|o| o.level_id == level.level_id).cloned().unwrap_or(level);
            Some((level, number("k19").min(100), number("k18")))
        })
        .collect()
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
        TitleGuess { level_name: name.map(str::to_string), start_percent: start, end_percent: end, completed, unsure: false }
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
    fn reads_imperfect_names() {
        let run = |title: &str| {
            let g = parse_title(title);
            (g.level_name.unwrap_or_default(), g.start_percent, g.end_percent, g.unsure)
        };
        let shukketsu = |s, e| ("Shukketsu".to_string(), s, Some(e), false);
        for title in ["56-100Shukketsu", "Shukketsu56-100", "shukketsu_56to100", "Shukketsu 56% - 100%", "56 to 100 shukketsu", "56~100 Shukketsu (2)", "Shukketsu 56->100 2026-12-01"] {
            assert_eq!(run(title), shukketsu(Some(56), 100), "{title}");
        }
        for title in ["Shukketsu 56%", "56%shukketsu", "shukketsu new best 56", "Shukketsu att 4312 56", "56.7% Shukketsu", "Geometry Dash Shukketsu 56"] {
            assert_eq!(run(title), shukketsu(None, 56), "{title}");
        }
        for (title, start, end) in [("Bloodbath 56 100", Some(56), Some(100)), ("Bloodbath 12.26", None, Some(12)), ("Bloodbath #3", None, Some(3)), ("Bloodbath 12-26", Some(12), Some(26))] {
            assert_eq!(run(title), ("Bloodbath".into(), start, end, true), "{title}");
        }
        for (title, end) in [("Bloodbath 56 60 fps", Some(56)), ("Bloodbath 50 attempts", None), ("Bloodbath 1-5-26", None), ("Dec 26 Bloodbath", None)] {
            assert_eq!(parse_title(title).end_percent, end, "{title}");
        }
        assert_eq!(parse_title("Bloodbath 56/100").start_percent, Some(56));
        for title in ["cant beat Bloodbath", "Bloodbath almost complete", "Bloodbath 98 almost beat"] {
            assert!(!parse_title(title).completed, "{title}");
        }
        assert_eq!(run("Shukketsu56"), ("Shukketsu".into(), None, Some(56), true));
        assert_eq!(run("Sonic Wave 2"), ("Sonic Wave".into(), None, Some(2), true));
        assert_eq!(run("Sonic Wave 2 56"), ("Sonic Wave 2".into(), None, Some(56), false));
        assert_eq!(run("1st clip 144fps"), ("1st".into(), None, None, false));
        assert_eq!(run("2026-12-01 21-45-09"), (String::new(), None, None, false));
    }

    fn level(id: i64, name: &str) -> GdLevel {
        GdLevel { level_id: id, name: name.into(), creator: String::new(), stars: 0, length: 0, difficulty: String::new(), challenge: false, aredl_rank: None }
    }

    #[test]
    fn known_names_win_however_they_are_written() {
        let known = [level(1, "Level 2"), level(2, "The End"), level(3, "1"), level(4, "Sonic Wave"), level(5, "Shukketsu"), level(6, "Dash"), level(7, "Bloodbath")];
        let names = Names::new(&known);
        let found = |title: &str| {
            let (l, rest) = names.find(title)?;
            let g = parse_title(&rest);
            Some((l.level_id, g.start_percent, g.end_percent))
        };
        assert_eq!(found("level 2 34-87"), Some((1, Some(34), Some(87))));
        assert_eq!(found("the end 100%"), Some((2, None, Some(100))));
        assert_eq!(found("56-100Shukketsu"), Some((5, Some(56), Some(100))));
        assert_eq!(found("sonicwave_56"), Some((4, None, Some(56))));
        assert_eq!(found("SonicWave56to72"), Some((4, Some(56), Some(72))));
        assert_eq!(found("Geometry Dash 56"), None);
        assert_eq!(found("Bloodbathory 56"), None);
        assert_eq!(found("1"), None);
        assert_eq!(names.near("Shukkestu").map(|l| l.level_id), Some(5));
        assert_eq!(names.near("Bloodbat").map(|l| l.level_id), Some(7));
        assert!(names.near("Level 3").is_none());
        assert!(names.near("Dahs").is_none());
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
