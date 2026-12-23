//! Clip tags, worked out from each Geometry Dash run rather than added by hand.
//! They are views, so they follow every change to percentages, dates and links.
//! Temporary ones: nothing is stored, and changing a rule needs no migration.

/// Whether a clip's date is when it was recorded: the mod saw the run, or the
/// clip was indexed within a day of its file being made. An old video brought in
/// later carries whatever date its file happens to have. For `gd_runs`/`gd_shown`
/// as `r` and `clips` as `c`.
macro_rules! dated_sql {
    () => {
        "(r.attempt IS NOT NULL OR (c.imported_at_ms - c.created_at_ms < 86400000
          AND c.created_at_ms - c.file_mtime_ms < 86400000))"
    };
}
pub(crate) use dated_sql;

/// Two clips with the same timestamp are one moment (a kept cut and its
/// original), so neither counts against the other.
///
/// `auto_tags(clip_id, tag)`. A run "from zero" is a normal-mode run from 0%
/// without noclip; only those are progress on a level.
pub(crate) const VIEWS: &str = concat!(
    "CREATE TEMP VIEW run_facts AS
     SELECT r.clip_id, r.level_id, r.practice, r.start_pos, r.start_percent, g.best_before,
            CASE WHEN r.result = 'completed' THEN 100 ELSE r.end_percent END AS reached,
            r.practice = 0 AND r.start_pos = 0 AND r.noclip = 0 AND COALESCE(r.start_percent, 0) = 0 AS from_zero,
            ", dated_sql!(), " AS dated,
            -- The game itself said this was no new best when the mod saw it.
            r.attempt IS NOT NULL AND NOT r.by_hand AND NOT r.new_best
              AND g.hand_practice IS NULL AS game_says_old,
            c.created_at_ms AS at_ms,
            strftime('%Y-%m-%d', c.created_at_ms / 1000, 'unixepoch', 'localtime') AS day
     FROM gd_shown r JOIN clips c ON c.id = r.clip_id JOIN gd_runs g ON g.clip_id = r.clip_id
     WHERE c.pending_delete = 0;

     -- Runs from zero whose place in a level's history can be trusted, and that
     -- nothing says came after the level was already beaten.
     CREATE TEMP VIEW ordered_runs AS
     SELECT f.* FROM run_facts f JOIN gd_levels l USING (level_id)
     WHERE f.from_zero AND f.dated AND f.reached IS NOT NULL AND NOT f.game_says_old
       AND NOT (COALESCE(l.beaten_date, '') != '' AND l.beaten_date < substr(f.day, 1, length(l.beaten_date)));

     CREATE TEMP VIEW auto_tags AS
     SELECT clip_id, 'Completion' AS tag FROM run_facts WHERE from_zero AND reached = 100
     UNION ALL
     -- 'Beaten' entered without a date is taken to be about the winning clip.
     -- Where the mod gave the game's own best from before the run, that says what
     -- came earlier, so only clips and entries known to be older can overrule it.
     -- A completion when the best before it was more than 50% short. It takes an
     -- earlier best that is known, and none of 50% or more that may be earlier.
     SELECT m.clip_id, 'Fluke' FROM ordered_runs m JOIN gd_levels l USING (level_id)
     WHERE m.reached = 100
       AND CASE WHEN m.best_before IS NOT NULL THEN m.best_before BETWEEN 1 AND 49
           ELSE EXISTS (SELECT 1 FROM run_facts o WHERE o.level_id = m.level_id AND o.from_zero
                          AND o.dated AND o.at_ms < m.at_ms AND o.reached < 50)
                OR COALESCE(l.own_best < 50 AND date(l.own_ms / 1000, 'unixepoch', 'localtime') < m.day, 0) END
       AND NOT EXISTS (SELECT 1 FROM run_facts o WHERE o.level_id = m.level_id AND o.clip_id != m.clip_id
                         AND o.from_zero AND o.reached >= 50 AND o.at_ms != m.at_ms AND (o.at_ms < m.at_ms AND o.dated OR NOT o.dated AND m.best_before IS NULL))
       AND NOT COALESCE(l.own_best >= 50
                        AND (date(l.own_ms / 1000, 'unixepoch', 'localtime') < m.day
                             OR l.own_ms IS NULL AND m.best_before IS NULL AND l.own_best < 100), 0)
     UNION ALL
     -- The furthest from zero at the time: nothing that may be earlier got as far.
     SELECT m.clip_id, 'New best' FROM ordered_runs m JOIN gd_levels l USING (level_id)
     WHERE m.reached > COALESCE(m.best_before, 0)
       AND NOT EXISTS (SELECT 1 FROM run_facts o WHERE o.level_id = m.level_id AND o.clip_id != m.clip_id
                         AND o.from_zero AND o.reached >= m.reached AND o.at_ms != m.at_ms AND (o.at_ms < m.at_ms AND o.dated OR NOT o.dated AND m.best_before IS NULL))
       AND NOT COALESCE(l.own_best >= m.reached
                        AND (date(l.own_ms / 1000, 'unixepoch', 'localtime') < m.day
                             OR l.own_ms IS NULL AND m.best_before IS NULL AND (l.own_best < 100 OR m.reached < 100)), 0)
     UNION ALL
     SELECT clip_id, 'Choke' FROM run_facts WHERE from_zero AND reached BETWEEN 90 AND 99
     UNION ALL
     SELECT clip_id, 'Start position' FROM run_facts
     WHERE practice = 0 AND (start_percent > 0 OR (start_percent IS NULL AND start_pos));"
);
