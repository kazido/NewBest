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
///
/// The furthest failed run from zero of a level, up to when it was first beaten,
/// is its 'New best', and its 'Worst fail' once it is beaten. One clip a level,
/// the first that got there; none when anything known went further without one:
/// a recorded run, the game's own best, or progress entered by hand.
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

     -- Every known run from zero of a level: its clips, and the level's own
     -- recorded runs that no clip shows (see gd_plays.rs; linked copies never
     -- count from zero).
     CREATE TEMP VIEW zero_runs AS
     SELECT clip_id, level_id, reached, best_before, dated, at_ms, day FROM run_facts WHERE from_zero
     UNION ALL
     SELECT NULL, l.level_id, p.end_percent, p.best_before, 1, p.end_ms,
            strftime('%Y-%m-%d', p.end_ms / 1000, 'unixepoch', 'localtime')
     FROM gd_levels l JOIN gd_plays p
       ON p.source_id = MAX(l.level_id, 0) AND (l.level_id > 0 OR p.name = l.level_name)
     WHERE p.practice = 0 AND p.start_pos = 0 AND p.start_percent = 0 AND p.noclip IS 0 AND p.length != 5
       AND NOT EXISTS (SELECT 1 FROM gd_runs r JOIN clips c ON c.id = r.clip_id
                        WHERE r.play_ms = p.start_ms AND COALESCE(r.end_percent, 100) >= p.end_percent
                          AND c.status != 'missing' AND c.pending_delete = 0)
       AND NOT EXISTS (SELECT 1 FROM gd_aliases a WHERE a.source_id = p.source_id AND (p.source_id > 0 OR a.name = p.name));

     -- The failed ones from before the level was first beaten. A clip of
     -- unknown date is taken to be from before.
     CREATE TEMP VIEW failed_runs AS
     SELECT f.clip_id, f.level_id, f.reached, f.at_ms
     FROM zero_runs f JOIN gd_levels l USING (level_id)
     WHERE f.reached BETWEEN 1 AND 99 AND COALESCE(f.best_before, 0) < 100
       AND NOT (f.dated AND (
             EXISTS (SELECT 1 FROM zero_runs w WHERE w.level_id = f.level_id AND w.reached = 100
                       AND w.dated AND w.at_ms < f.at_ms)
             OR COALESCE(l.own_best = 100 AND date(l.own_ms / 1000, 'unixepoch', 'localtime') < f.day, 0)
             OR COALESCE(l.beaten_date != '' AND l.beaten_date < substr(f.day, 1, length(l.beaten_date)), 0)));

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
     -- The furthest failed run: see above.
     SELECT m.clip_id,
            CASE WHEN l.own_best = 100
                   OR EXISTS (SELECT 1 FROM zero_runs w WHERE w.level_id = m.level_id AND w.reached = 100)
                 THEN 'Worst fail' ELSE 'New best' END
     FROM failed_runs m JOIN gd_levels l USING (level_id)
     WHERE m.clip_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM failed_runs o WHERE o.level_id = m.level_id
                         AND (o.reached > m.reached OR o.reached = m.reached AND (o.at_ms, o.clip_id) < (m.at_ms, m.clip_id)))
       AND NOT EXISTS (SELECT 1 FROM zero_runs o WHERE o.level_id = m.level_id
                         AND o.best_before BETWEEN m.reached + 1 AND 99)
       AND NOT COALESCE(l.own_best BETWEEN m.reached + 1 AND 99, 0)
     UNION ALL
     SELECT clip_id, 'Choke' FROM run_facts WHERE from_zero AND reached BETWEEN 90 AND 99
     UNION ALL
     SELECT clip_id, 'Start position' FROM run_facts
     WHERE practice = 0 AND (start_percent > 0 OR (start_percent IS NULL AND start_pos));"
);
