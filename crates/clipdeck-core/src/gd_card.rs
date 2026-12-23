//! The numbers on the shareable profile card. Only what is really known: a
//! stat without data is None, and the card leaves it out.

use std::collections::{HashMap, HashSet};

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use crate::gd_stats::SaveLevel;
use crate::library::{GdLevel, GdLevelSummary, Library};
use crate::Result;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardLevel {
    pub level_id: i64,
    pub name: String,
    /// Empty if unknown.
    pub creator: String,
    pub difficulty: String,
    pub rank: Option<i64>,
    pub attempts: Option<i64>,
    /// A clip's thumbnail, for a level without a picture of its own.
    pub cover: Option<String>,
}

/// The one level the player picked as their all-time favorite.
#[derive(Debug, Serialize)]
pub struct Favorite {
    pub level: CardLevel,
    pub rating: Option<i64>,
}

/// The setting holding the picked level, whole: it may be one not in the library.
const FAVORITE: &str = "gd_card_favorite";

/// The furthest a run from 0% got without finishing, 90% or more.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Choke {
    pub level: CardLevel,
    pub percent: i64,
    pub beaten: bool,
    /// Days from the choke to the win, when both days are known.
    pub days_to_beat: Option<i64>,
}

#[derive(Debug, Serialize)]
pub struct Fluke {
    pub level: CardLevel,
    /// The best before the winning run.
    pub from: i64,
}

#[derive(Debug, Serialize)]
pub struct Closest {
    pub level: CardLevel,
    pub percent: i64,
}

#[derive(Debug, Serialize)]
pub struct Tier {
    pub name: &'static str,
    pub count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GdCard {
    pub hardest: Option<CardLevel>,
    /// Beaten demons, easiest tier first.
    pub tiers: Vec<Tier>,
    pub favorite: Option<Favorite>,
    pub choke: Option<Choke>,
    pub fluke: Option<Fluke>,
    /// The level with the most attempts.
    pub grind: Option<CardLevel>,
    pub closest: Option<Closest>,
    /// The level with the most clips, and how many.
    pub most_clipped: Option<(CardLevel, i64)>,
}

const TIERS: [&str; 5] = ["Easy", "Medium", "Hard", "Insane", "Extreme"];

/// 0 for Easy Demon up to 4; None for anything that isn't a rated demon.
fn tier_of(difficulty: &str) -> Option<usize> {
    let tier = difficulty.strip_suffix(" Demon")?;
    TIERS.iter().position(|t| *t == tier)
}

impl Library {
    /// Pick the all-time favorite level, or with None have none.
    pub fn set_gd_card_favorite(&self, level: Option<&GdLevel>) -> Result<()> {
        let value = level.map(|l| serde_json::to_string(l).unwrap_or_default()).unwrap_or_default();
        self.set_setting(FAVORITE, &value)
    }

    /// `demons` and `in_game` are what the game's save shows as beaten (the
    /// demons whole, then the ID of every level), `save` its attempts, and
    /// `hardest` the name the game gave for the hardest.
    pub fn gd_card(&self, demons: &[GdLevel], in_game: &HashSet<i64>, save: &[SaveLevel], hardest: Option<&str>) -> Result<GdCard> {
        let overview = self.gd_overview()?;
        let listed: Vec<&GdLevelSummary> = overview.levels.iter().chain(&overview.others).collect();
        let by_id: HashMap<i64, &GdLevelSummary> = listed.iter().map(|s| (s.level.level_id, *s)).collect();

        // Beaten anywhere: in ClipDeck, or in the game without a clip of it.
        let mut beaten: Vec<GdLevel> = overview
            .levels
            .iter()
            .filter(|s| s.beaten())
            .map(|s| GdLevel {
                level_id: s.level.level_id,
                name: s.level.name.clone(),
                creator: s.level.creator.clone(),
                difficulty: s.level.difficulty.clone(),
                aredl_rank: s.level.aredl_rank,
                ..GdLevel::default()
            })
            .collect();
        let mut seen: HashSet<i64> = beaten.iter().map(|l| l.level_id).collect();
        for demon in demons {
            if seen.insert(demon.level_id) {
                let mut demon = demon.clone();
                if demon.name.is_empty() {
                    demon.name = self.gd_level_name(demon.level_id).unwrap_or_default();
                }
                demon.aredl_rank = self.aredl_rank(demon.level_id);
                beaten.push(demon);
            }
        }

        let is_beaten = |id: i64| seen.contains(&id) || in_game.contains(&id);

        let mut tiers = TIERS.map(|name| Tier { name, count: 0 });
        for level in &beaten {
            if let Some(tier) = tier_of(&level.difficulty) {
                tiers[tier].count += 1;
            }
        }

        let attempts = |level_id: i64| -> Result<Option<i64>> {
            let linked = self.gd_level_stats(level_id, save)?.attempts;
            let saved = || save.iter().filter(|s| s.id == level_id && level_id > 0).map(|s| s.attempts).max();
            Ok(linked.or_else(saved).filter(|&a| a > 0))
        };
        let card_level = |level: &GdLevel| -> Result<CardLevel> {
            let summary = by_id.get(&level.level_id);
            Ok(CardLevel {
                level_id: level.level_id,
                name: level.name.clone(),
                creator: level.creator.clone(),
                difficulty: level.difficulty.clone(),
                rank: level.aredl_rank,
                attempts: attempts(level.level_id)?,
                cover: summary.and_then(|s| s.cover.clone()),
            })
        };
        let listed_level = |level_id: i64| -> Result<Option<CardLevel>> {
            let Some(s) = by_id.get(&level_id) else { return Ok(None) };
            let l = &s.level;
            card_level(&GdLevel {
                level_id,
                name: l.name.clone(),
                creator: l.creator.clone(),
                difficulty: l.difficulty.clone(),
                aredl_rank: l.aredl_rank,
                ..GdLevel::default()
            })
            .map(Some)
        };

        // The game's own answer first, so the card and the player bar agree;
        // else by demon list rank, then demon tier, then stars.
        let hardness = |l: &&GdLevel| {
            (l.aredl_rank.unwrap_or(i64::MAX), std::cmp::Reverse(tier_of(&l.difficulty)), std::cmp::Reverse(l.stars), l.name.to_lowercase())
        };
        let named = hardest.and_then(|name| beaten.iter().filter(|l| l.name == name).min_by_key(hardness));
        let hardest = named
            .or_else(|| beaten.iter().filter(|l| !l.name.is_empty()).min_by_key(hardness))
            .map(&card_level)
            .transpose()?;

        let picked = self.setting(FAVORITE)?.and_then(|json| serde_json::from_str::<GdLevel>(&json).ok());
        let favorite = match picked {
            Some(mut level) => {
                level.aredl_rank = self.aredl_rank(level.level_id);
                let rating = by_id.get(&level.level_id).filter(|s| s.beaten()).and_then(|s| s.rating);
                let level = match listed_level(level.level_id)? {
                    Some(listed) => listed,
                    None => card_level(&level)?,
                };
                Some(Favorite { level, rating })
            }
            None => None,
        };

        // A run from after the win is no choke. A day is only told from a date
        // that can be trusted.
        let choke: Option<(i64, i64, Option<String>)> = self
            .conn()
            .query_row(
                "SELECT f.level_id, f.reached, CASE WHEN f.dated THEN f.day END
                 FROM auto_tags t JOIN run_facts f USING (clip_id) JOIN gd_levels l ON l.level_id = f.level_id
                 WHERE t.tag = 'Choke'
                   AND NOT (f.dated AND COALESCE(l.beaten_date, '') != '' AND l.beaten_date < substr(f.day, 1, length(l.beaten_date)))
                 ORDER BY f.reached DESC, f.at_ms DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let choke = match choke {
            Some((level_id, percent, day)) => {
                let summary = by_id.get(&level_id);
                let beaten_date = summary.and_then(|s| s.beaten_date.as_deref()).filter(|d| d.len() == 10);
                let days: Option<i64> = match beaten_date.zip(day) {
                    Some((date, day)) => self.conn().query_row(
                        "SELECT CAST(julianday(?1) - julianday(?2) AS INTEGER)",
                        params![date, day],
                        |r| r.get(0),
                    )?,
                    None => None,
                };
                listed_level(level_id)?.map(|level| Choke {
                    level,
                    percent,
                    beaten: is_beaten(level_id),
                    days_to_beat: days.filter(|&d| d >= 0),
                })
            }
            None => None,
        };

        // The lowest earlier best is the biggest fluke.
        let fluke: Option<(i64, i64)> = self
            .conn()
            .query_row(
                "SELECT level_id, best FROM (
                     SELECT f.level_id, f.at_ms, COALESCE(f.best_before, NULLIF(MAX(
                              COALESCE((SELECT MAX(o.reached) FROM run_facts o WHERE o.level_id = f.level_id
                                          AND o.from_zero AND o.dated AND o.at_ms < f.at_ms), 0),
                              CASE WHEN l.own_best < 100 AND date(l.own_ms / 1000, 'unixepoch', 'localtime') < f.day
                                   THEN l.own_best ELSE 0 END), 0)) AS best
                     FROM auto_tags t JOIN run_facts f USING (clip_id) JOIN gd_levels l ON l.level_id = f.level_id
                     WHERE t.tag = 'Fluke')
                 WHERE best IS NOT NULL ORDER BY best, at_ms DESC LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let fluke = match fluke {
            Some((level_id, from)) => listed_level(level_id)?.map(|level| Fluke { level, from }),
            None => None,
        };

        let mut grind: Option<(i64, i64)> = None;
        for s in &listed {
            if let Some(count) = attempts(s.level.level_id)? {
                if grind.is_none_or(|(most, _)| count > most) {
                    grind = Some((count, s.level.level_id));
                }
            }
        }
        let grind = match grind {
            Some((_, level_id)) => listed_level(level_id)?,
            None => None,
        };

        let closest = overview
            .levels
            .iter()
            .filter(|s| !is_beaten(s.level.level_id))
            .filter_map(|s| Some((s.best_percent.filter(|&p| p > 0 && p < 100)?, s)))
            .max_by_key(|(percent, s)| (*percent, s.latest_ms));
        let closest = match closest {
            Some((percent, s)) => listed_level(s.level.level_id)?.map(|level| Closest { level, percent }),
            None => None,
        };

        let most_clipped = overview.levels.iter().filter(|s| s.clips > 1).max_by_key(|s| (s.clips, s.latest_ms));
        let most_clipped = match most_clipped {
            Some(s) => listed_level(s.level.level_id)?.map(|level| (level, s.clips)),
            None => None,
        };

        Ok(GdCard { hardest, tiers: tiers.into(), favorite, choke, fluke, grind, closest, most_clipped })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn demon(level_id: i64, name: &str, difficulty: &str) -> GdLevel {
        GdLevel { level_id, name: name.into(), difficulty: difficulty.into(), stars: 10, ..GdLevel::default() }
    }

    #[test]
    fn says_only_what_is_known() {
        let dir = std::env::temp_dir().join(format!("clipdeck-gd-card-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let library = Library::open(&dir.join("test.db"), &dir.join("thumbs")).unwrap();

        let empty = library.gd_card(&[], &HashSet::new(), &[], None).unwrap();
        assert!(empty.hardest.is_none() && empty.grind.is_none() && empty.choke.is_none() && empty.fluke.is_none());
        assert!(empty.tiers.iter().all(|t| t.count == 0));

        // Beaten only in the game: still counts, with the save's attempts.
        let demons = [demon(1, "Easy one", "Easy Demon"), demon(2, "Big one", "Extreme Demon")];
        let save = [SaveLevel { id: 2, attempts: 40, ..SaveLevel::default() }];
        let card = library.gd_card(&demons, &HashSet::new(), &save, None).unwrap();
        assert_eq!(card.tiers.iter().map(|t| t.count).collect::<Vec<_>>(), [1, 0, 0, 0, 1]);
        let hardest = card.hardest.unwrap();
        assert_eq!((hardest.name.as_str(), hardest.attempts), ("Big one", Some(40)));
        let named = library.gd_card(&demons, &HashSet::new(), &save, Some("Easy one")).unwrap();
        assert_eq!(named.hardest.unwrap().name, "Easy one");
        assert!(named_card(&library).favorite.is_none());
        library.set_gd_card_favorite(Some(&demon(7, "Not in the library", "Hard Demon"))).unwrap();
        assert_eq!(named_card(&library).favorite.unwrap().level.name, "Not in the library");
        library.set_gd_card_favorite(None).unwrap();
        assert!(named_card(&library).favorite.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    fn named_card(library: &Library) -> GdCard {
        library.gd_card(&[], &HashSet::new(), &[], None).unwrap()
    }
}
