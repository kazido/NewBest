//! Runs too small to be worth naming. Lists leave them out; attempts, deaths,
//! playtime and the level's own best still count every one. A percent is more
//! play on a longer level, so the time it takes counts too.

/// A run without a clip is one if it covers more than this much of the level,
const RUN_PERCENT: i64 = 5;
/// or takes about this long.
const RUN_MS: i64 = 10_000;
/// A new or recent best from 0 counts from this percent,
const BEST_PERCENT: i64 = 10;
/// or once it takes this long to reach.
const BEST_MS: i64 = 20_000;
/// Shorter runs say too little about how long the level is.
const SAMPLE_PERCENT: i64 = 10;

/// What a level's runs say about how long it is.
#[derive(Default)]
pub(crate) struct Pace {
    /// The whole level's time, as each long enough run has it.
    samples: Vec<i64>,
    /// The game's length number, 0 (tiny) to 4 (XL).
    category: i64,
}

impl Pace {
    pub(crate) fn add(&mut self, percent: i64, ms: i64, category: i64) {
        self.category = self.category.max(category);
        if percent >= SAMPLE_PERCENT && ms > 0 {
            self.samples.push(ms * 100 / percent);
        }
    }

    /// The middle sample, so a pause in one run changes nothing.
    pub(crate) fn length(&self) -> Length {
        let mut samples = self.samples.clone();
        let ms = if samples.is_empty() {
            [8_000, 20_000, 45_000, 90_000, 150_000][self.category.clamp(0, 4) as usize]
        } else {
            let middle = (samples.len() - 1) / 2;
            *samples.select_nth_unstable(middle).1
        };
        Length(ms)
    }
}

/// How long a level takes from start to end.
#[derive(Clone, Copy)]
pub(crate) struct Length(i64);

impl Length {
    fn ms(self, percent: i64) -> i64 {
        self.0.saturating_mul(percent) / 100
    }

    /// Whether a stretch of the level is worth naming as a run.
    pub(crate) fn is_run(self, percent: i64) -> bool {
        percent > RUN_PERCENT || self.ms(percent) >= RUN_MS
    }

    /// Whether a best from 0 is worth naming.
    pub(crate) fn is_best(self, percent: i64) -> bool {
        percent >= BEST_PERCENT || self.ms(percent) >= BEST_MS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn level(seconds: i64) -> Length {
        let mut pace = Pace::default();
        pace.add(50, seconds * 500, 2);
        pace.length()
    }

    #[test]
    fn percent_decides_on_a_short_level() {
        let short = level(30);
        assert!(!short.is_run(5) && short.is_run(6));
        assert!(!short.is_best(9) && short.is_best(10));
    }

    #[test]
    fn a_long_level_counts_time_too() {
        let long = level(300);
        assert!(!long.is_run(3) && long.is_run(4));
        assert!(!long.is_best(6) && long.is_best(7));
    }

    #[test]
    fn one_paused_run_does_not_stretch_the_level() {
        let mut pace = Pace::default();
        for ms in [30_000, 30_000, 600_000] {
            pace.add(100, ms, 1);
        }
        assert!(!pace.length().is_run(5));
    }

    #[test]
    fn the_length_category_stands_in_with_nothing_to_measure() {
        let mut xl = Pace::default();
        xl.add(2, 3_000, 4);
        assert!(!xl.length().is_best(9) && xl.length().is_best(14) && !xl.length().is_run(5));
    }
}
