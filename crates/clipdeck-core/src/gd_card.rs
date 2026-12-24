//! What the shareable profile cards show. Only what is really known: a stat
//! without data is None, and the card leaves it out. Challenges never count.

use std::collections::{HashMap, HashSet};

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
    pub rank: Option<i64>,
    /// A clip's thumbnail, for a level without a picture of its own.
    pub cover: Option<String>,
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
    /// Attempts on the hardest.
    pub attempts: Option<i64>,
    /// Beaten demons, easiest tier first.
    pub tiers: Vec<Tier>,
    /// The one level the player picked as their all-time favorite.
    pub favorite: Option<CardLevel>,
}

/// The setting holding the picked level, whole: it may be one not in the library.
const FAVORITE: &str = "gd_card_favorite";

const TIERS: [&str; 5] = ["Easy", "Medium", "Hard", "Insane", "Extreme"];

/// 0 for Easy Demon up to 4; None for anything that isn't a rated demon.
fn tier_of(difficulty: &str) -> Option<usize> {
    let tier = difficulty.strip_suffix(" Demon")?;
    TIERS.iter().position(|t| *t == tier)
}

impl Library {
    /// Pick the all-time favorite level, or with None have none.
    pub fn set_gd_card_favorite(&self, level: Option<&GdLevel>) -> Result<()> {
        // The level search can offer one, and the card would then drop it.
        if let Some(level) = level {
            if self.gd_levels()?.iter().any(|l| l.challenge && l.level_id == level.level_id) {
                return Err(crate::Error::GdProgress("Challenges can't go on the card.".into()));
            }
        }
        let value = level.map(|l| serde_json::to_string(l).unwrap_or_default()).unwrap_or_default();
        self.set_setting(FAVORITE, &value)
    }

    /// `demons` are those the game's save shows as beaten, `save` its attempts,
    /// and `hardest` the name the game gave for the hardest.
    pub fn gd_card(&self, demons: &[GdLevel], save: &[SaveLevel], hardest: Option<&str>) -> Result<GdCard> {
        let overview = self.gd_overview()?;
        let listed: HashMap<i64, &GdLevelSummary> =
            overview.levels.iter().chain(&overview.others).map(|s| (s.level.level_id, s)).collect();
        let challenges: HashSet<i64> = self.gd_levels()?.iter().filter(|l| l.challenge).map(|l| l.level_id).collect();

        // Beaten anywhere: in ClipDeck, or in the game without a clip of it.
        let mut beaten: Vec<GdLevel> = overview
            .levels
            .iter()
            // Taking a level off the list doesn't undo beating it.
            .chain(&overview.others)
            .filter(|s| s.beaten())
            .map(|s| GdLevel {
                level_id: s.level.level_id,
                name: s.level.name.clone(),
                creator: s.level.creator.clone(),
                stars: s.level.stars,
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
        beaten.retain(|l| !challenges.contains(&l.level_id));

        let mut tiers = TIERS.map(|name| Tier { name, count: 0 });
        for level in &beaten {
            if let Some(tier) = tier_of(&level.difficulty) {
                tiers[tier].count += 1;
            }
        }

        let card_level = |level: &GdLevel| {
            // What the library knows of a level is newer than what was picked.
            let summary = listed.get(&level.level_id);
            let known = summary.map(|s| &s.level);
            CardLevel {
                level_id: level.level_id,
                name: known.map_or(&level.name, |l| &l.name).clone(),
                creator: known.map_or(&level.creator, |l| &l.creator).clone(),
                rank: self.aredl_rank(level.level_id),
                cover: summary.and_then(|s| s.cover.clone()),
            }
        };

        // The game's own answer first, so the card and the player bar agree;
        // else by demon list rank, then demon tier, then stars.
        let hardness = |l: &&GdLevel| {
            (l.aredl_rank.unwrap_or(i64::MAX), std::cmp::Reverse(tier_of(&l.difficulty)), std::cmp::Reverse(l.stars), l.name.to_lowercase())
        };
        let named = hardest.and_then(|name| beaten.iter().filter(|l| l.name == name).min_by_key(hardness));
        let hardest = named.or_else(|| beaten.iter().filter(|l| !l.name.is_empty()).min_by_key(hardness)).map(card_level);

        let attempts = match &hardest {
            Some(level) => {
                let linked = self.gd_level_stats(level.level_id, save)?.attempts;
                let saved = || save.iter().filter(|s| s.id == level.level_id && s.id > 0).map(|s| s.attempts).max();
                linked.or_else(saved).filter(|&a| a > 0)
            }
            None => None,
        };

        let favorite = self
            .setting(FAVORITE)?
            .and_then(|json| serde_json::from_str::<GdLevel>(&json).ok())
            .filter(|l| !challenges.contains(&l.level_id))
            .map(|l| card_level(&l));

        Ok(GdCard { hardest, attempts, tiers: tiers.into(), favorite })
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

        let empty = library.gd_card(&[], &[], None).unwrap();
        assert!(empty.hardest.is_none() && empty.attempts.is_none() && empty.favorite.is_none());
        assert!(empty.tiers.iter().all(|t| t.count == 0));

        // Beaten only in the game: still counts, with the save's attempts.
        let demons = [demon(1, "Easy one", "Easy Demon"), demon(2, "Big one", "Extreme Demon")];
        let save = [SaveLevel { id: 2, attempts: 40, ..SaveLevel::default() }];
        let card = library.gd_card(&demons, &save, None).unwrap();
        assert_eq!(card.tiers.iter().map(|t| t.count).collect::<Vec<_>>(), [1, 0, 0, 0, 1]);
        assert_eq!((card.hardest.unwrap().name.as_str(), card.attempts), ("Big one", Some(40)));
        let named = library.gd_card(&demons, &save, Some("Easy one")).unwrap();
        assert_eq!(named.hardest.unwrap().name, "Easy one");

        library.set_gd_card_favorite(Some(&demon(7, "Not in the library", "Hard Demon"))).unwrap();
        let favorite = |library: &Library| library.gd_card(&[], &[], None).unwrap().favorite;
        assert_eq!(favorite(&library).unwrap().name, "Not in the library");
        library.set_gd_card_favorite(None).unwrap();
        assert!(favorite(&library).is_none());

        // A challenge never counts, and can't be picked over the favorite.
        library.set_gd_card_favorite(Some(&demon(1, "Easy one", "Easy Demon"))).unwrap();
        library.add_gd_todo(&demons[1], &HashSet::new()).unwrap();
        library.set_gd_challenge(2, true).unwrap();
        assert!(library.set_gd_card_favorite(Some(&demons[1])).is_err());
        assert_eq!(favorite(&library).unwrap().name, "Easy one");
        assert_eq!(library.gd_card(&demons, &save, None).unwrap().tiers[4].count, 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
