//! Opening the SQLite database and keeping its schema up to date.

use std::path::Path;

use rusqlite::Connection;

use crate::Result;

/// The library's file in the app's data folder.
pub const FILE: &str = "newbest.db";

/// Schema changes, oldest first. Never edit an entry that has shipped;
/// append a new one instead. `PRAGMA user_version` records how many ran.
const MIGRATIONS: &[&str] = &[
    // 1: clip index and key/value settings
    "CREATE TABLE clips (
        id             INTEGER PRIMARY KEY,
        path           TEXT NOT NULL UNIQUE,
        file_name      TEXT NOT NULL,
        title          TEXT NOT NULL,
        size_bytes     INTEGER NOT NULL,
        file_mtime_ms  INTEGER NOT NULL,
        created_at_ms  INTEGER NOT NULL,
        imported_at_ms INTEGER NOT NULL,
        duration_ms    INTEGER NOT NULL,
        width          INTEGER NOT NULL,
        height         INTEGER NOT NULL,
        fps_num        INTEGER NOT NULL,
        fps_den        INTEGER NOT NULL,
        video_codec    TEXT NOT NULL,
        container      TEXT NOT NULL,
        bit_rate       INTEGER,
        audio_tracks   INTEGER NOT NULL,
        thumb_path     TEXT,
        status         TEXT NOT NULL
    );
    CREATE INDEX clips_created ON clips(created_at_ms);
    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );",
    // 2: which game each clip is from, and the name to use for each program
    "ALTER TABLE clips ADD COLUMN game TEXT;
    CREATE INDEX clips_game ON clips(game);
    CREATE TABLE games (
        exe  TEXT PRIMARY KEY,
        name TEXT NOT NULL
    );",
    // 3: favourite clips
    "ALTER TABLE clips ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;",
    // 4: tags
    "CREATE TABLE tags (
        id   INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE
    );
    CREATE TABLE clip_tags (
        clip_id INTEGER NOT NULL REFERENCES clips(id) ON DELETE CASCADE,
        tag_id  INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (clip_id, tag_id)
    );
    CREATE INDEX clip_tags_tag ON clip_tags(tag_id);",
    // 5: clips already looked at in a cleanup round
    "ALTER TABLE clips ADD COLUMN reviewed INTEGER NOT NULL DEFAULT 0;",
    // 6: clips marked for deletion in a cleanup round, removed when the round ends
    "ALTER TABLE clips ADD COLUMN pending_delete INTEGER NOT NULL DEFAULT 0;",
    // 7: a free-text note on each clip
    "ALTER TABLE clips ADD COLUMN notes TEXT NOT NULL DEFAULT '';",
    // 8: where each game's program lives, so its icon can be shown
    "ALTER TABLE games ADD COLUMN exe_path TEXT;",
    // 9: a color for each tag
    "ALTER TABLE tags ADD COLUMN color TEXT;",
    // 10: Geometry Dash levels, and the run each GD clip shows
    "CREATE TABLE gd_levels (
        level_id       INTEGER PRIMARY KEY,
        level_name     TEXT NOT NULL,
        creator        TEXT NOT NULL DEFAULT '',
        stars          INTEGER NOT NULL DEFAULT 0,
        level_length   INTEGER NOT NULL DEFAULT 0,
        last_played_ms INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE gd_runs (
        clip_id       INTEGER PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE,
        level_id      INTEGER NOT NULL REFERENCES gd_levels(level_id),
        attempt       INTEGER,
        start_percent INTEGER,
        end_percent   INTEGER,
        practice      INTEGER NOT NULL DEFAULT 0,
        start_pos     INTEGER NOT NULL DEFAULT 0,
        result        TEXT,
        new_best      INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX gd_runs_level ON gd_runs(level_id);",
    // 11: a level's difficulty as the game shows it ("Insane", "Extreme Demon")
    "ALTER TABLE gd_levels ADD COLUMN difficulty TEXT NOT NULL DEFAULT '';",
    // 12: the saved All Rated Extreme Demons List (see aredl.rs)
    "CREATE TABLE aredl_ranks (
        level_id   INTEGER NOT NULL,
        two_player INTEGER NOT NULL,
        rank       INTEGER,
        PRIMARY KEY (level_id, two_player)
    );",
    // 13: challenge levels; copies the player pointed at another level; local
    // copies (which the game gives ID 0) become their own name-only level; and
    // a start position run is never a completion
    "ALTER TABLE gd_levels ADD COLUMN challenge INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE gd_aliases (
        source_id INTEGER NOT NULL,
        name      TEXT NOT NULL COLLATE NOCASE DEFAULT '',
        creator   TEXT NOT NULL COLLATE NOCASE DEFAULT '',
        target_id INTEGER NOT NULL,
        PRIMARY KEY (source_id, name, creator)
    );
    INSERT INTO gd_levels (level_id, level_name, creator, stars, level_length, last_played_ms, difficulty)
        SELECT (SELECT MIN(COALESCE(MIN(level_id), 0), 0) - 1 FROM gd_levels),
               level_name, creator, stars, level_length, last_played_ms, difficulty
        FROM gd_levels WHERE level_id = 0;
    UPDATE gd_runs SET level_id = (SELECT MIN(level_id) FROM gd_levels) WHERE level_id = 0;
    DELETE FROM gd_levels WHERE level_id = 0;
    DELETE FROM clip_tags
        WHERE tag_id IN (SELECT id FROM tags WHERE name = 'Completion')
          AND clip_id IN (SELECT clip_id FROM gd_runs WHERE practice = 1 OR start_pos = 1 OR start_percent > 0);
    UPDATE clips SET title = substr(title, 1, length(title) - 4)
            || (SELECT start_percent FROM gd_runs WHERE clip_id = clips.id) || '-100%'
        WHERE title LIKE '% 100#%' ESCAPE '#'
          AND id IN (SELECT clip_id FROM gd_runs WHERE start_percent > 0 AND end_percent = 100);",
    // 14: a run made with noclip, marked by hand
    "ALTER TABLE gd_runs ADD COLUMN noclip INTEGER NOT NULL DEFAULT 0;",
    // 15: the demon list's names, fetched again at once to fill them
    "ALTER TABLE aredl_ranks ADD COLUMN name TEXT NOT NULL DEFAULT '';
    DELETE FROM settings WHERE key = 'aredl_fetched_ms';",
    // 16: progress entered by hand, for levels without a clip of it
    "ALTER TABLE gd_levels ADD COLUMN own_best INTEGER;
    ALTER TABLE gd_levels ADD COLUMN own_ms INTEGER;",
    // 17: "Working on" (1) or "For fun" (0) chosen by hand; NULL goes by
    // whether the level has a run from 0
    "ALTER TABLE gd_levels ADD COLUMN working INTEGER;",
    // 18: the day a level was beaten, when set by hand: "2025", "2025-03" or
    // "2025-03-14", or "" for none. NULL goes by the clips or the entry.
    "ALTER TABLE gd_levels ADD COLUMN beaten_date TEXT;",
    // 19: percentages set by hand, beside the ones read automatically. Runs are
    // read through the view, so the player's own always win.
    "ALTER TABLE gd_runs ADD COLUMN hand_start INTEGER;
    ALTER TABLE gd_runs ADD COLUMN hand_end INTEGER;
    -- A run on a local copy of a level never counts, whatever its percentages.
    ALTER TABLE gd_runs ADD COLUMN local_copy INTEGER NOT NULL DEFAULT 0;
    UPDATE gd_runs SET local_copy = 1 WHERE start_pos = 1 AND COALESCE(start_percent, 0) = 0;
    CREATE VIEW gd_shown AS SELECT clip_id, level_id, attempt,
        CASE WHEN hand_end IS NULL THEN start_percent ELSE hand_start END AS start_percent,
        COALESCE(hand_end, end_percent) AS end_percent,
        practice,
        CASE WHEN hand_end IS NULL THEN start_pos ELSE hand_start > 0 OR local_copy END AS start_pos,
        CASE WHEN hand_end IS NULL THEN result WHEN hand_end = 100 THEN 'completed' ELSE 'died' END AS result,
        CASE WHEN hand_end IS NULL THEN new_best ELSE 0 END AS new_best,
        noclip,
        hand_end IS NOT NULL AS by_hand
    FROM gd_runs;",
    // 20: levels to beat next (source '' is added by hand, leaving room for the
    // game's own lists), and your rating and video of a level
    "ALTER TABLE gd_levels ADD COLUMN rating INTEGER;
    ALTER TABLE gd_levels ADD COLUMN youtube TEXT NOT NULL DEFAULT '';
    CREATE TABLE gd_todo (
        source   TEXT NOT NULL DEFAULT '',
        level_id INTEGER NOT NULL REFERENCES gd_levels(level_id),
        position INTEGER NOT NULL,
        PRIMARY KEY (source, level_id)
    );",
    // 21: attempts and playtime: what the mod counted, copies the player said
    // no to, and a hand correction of a level's attempts
    "ALTER TABLE gd_levels ADD COLUMN attempts_fix INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE gd_playtime (
        source_id INTEGER NOT NULL,
        name      TEXT NOT NULL COLLATE NOCASE DEFAULT '',
        creator   TEXT NOT NULL COLLATE NOCASE DEFAULT '',
        ms        INTEGER NOT NULL,
        attempts  INTEGER NOT NULL,
        PRIMARY KEY (source_id, name, creator)
    );
    CREATE TABLE gd_not_copies (
        source_id INTEGER NOT NULL,
        name      TEXT NOT NULL COLLATE NOCASE DEFAULT '',
        target_id INTEGER NOT NULL,
        PRIMARY KEY (source_id, name, target_id)
    );",
    // 22: how a linked copy's clips were before, so unlinking can put them
    // back. What was set by hand is kept to tell whether it has changed since.
    "CREATE TABLE gd_moved (
        clip_id        INTEGER PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE,
        target_id      INTEGER NOT NULL,
        source_id      INTEGER NOT NULL,
        start_pos      INTEGER NOT NULL,
        local_copy     INTEGER NOT NULL,
        hand_start     INTEGER,
        hand_end       INTEGER,
        noclip         INTEGER NOT NULL,
        game_set       INTEGER NOT NULL,
        had_completion INTEGER NOT NULL,
        had_run        INTEGER NOT NULL
    );",
    // 23: practice can be set by hand too
    "ALTER TABLE gd_runs ADD COLUMN hand_practice INTEGER;
    DROP VIEW gd_shown;
    CREATE VIEW gd_shown AS SELECT clip_id, level_id, attempt,
        CASE WHEN hand_end IS NULL THEN start_percent ELSE hand_start END AS start_percent,
        COALESCE(hand_end, end_percent) AS end_percent,
        COALESCE(hand_practice, practice) AS practice,
        CASE WHEN hand_end IS NULL THEN start_pos ELSE hand_start > 0 OR local_copy END AS start_pos,
        CASE WHEN hand_end IS NULL THEN result WHEN hand_end = 100 THEN 'completed' ELSE 'died' END AS result,
        CASE WHEN hand_end IS NULL THEN new_best ELSE 0 END AS new_best,
        noclip,
        hand_end IS NOT NULL AS by_hand
    FROM gd_runs;",
    // 24: a practice switch flipped since a link also keeps a clip where it is
    "ALTER TABLE gd_moved ADD COLUMN hand_practice INTEGER;",
    // 25: the game's own best from 0 just before a captured attempt, from the
    // mod. NULL for runs it didn't capture.
    "ALTER TABLE gd_runs ADD COLUMN best_before INTEGER;",
    // 26: levels marked as favorites
    "ALTER TABLE gd_levels ADD COLUMN level_favorite INTEGER NOT NULL DEFAULT 0;",
    // 27: the icons and colors each level was last beaten with. Not tied to
    // gd_levels: a level can be beaten before it has a page.
    "CREATE TABLE gd_kits (
        level_id INTEGER PRIMARY KEY,
        kit      TEXT NOT NULL,
        at_ms    INTEGER NOT NULL
    );",
    // 28: every run the mod records, clip or not, by the level that was played
    // (see gd_plays.rs), and which of them a clip shows. A NULL noclip is from
    // a mod too old to tell.
    "CREATE TABLE gd_plays (
        start_ms      INTEGER NOT NULL,
        end_ms        INTEGER NOT NULL,
        source_id     INTEGER NOT NULL,
        name          TEXT NOT NULL COLLATE NOCASE DEFAULT '',
        creator       TEXT NOT NULL COLLATE NOCASE DEFAULT '',
        length        INTEGER NOT NULL,
        start_percent INTEGER NOT NULL,
        end_percent   INTEGER NOT NULL,
        practice      INTEGER NOT NULL,
        start_pos     INTEGER NOT NULL,
        noclip        INTEGER,
        result        TEXT NOT NULL,
        best_before   INTEGER,
        PRIMARY KEY (start_ms, source_id, name, creator)
    );
    CREATE INDEX gd_plays_source ON gd_plays(source_id, name);
    ALTER TABLE gd_runs ADD COLUMN play_ms INTEGER;
    CREATE INDEX gd_runs_play ON gd_runs(play_ms);",
    // 29: what the mod says about each online level played, to offer adding
    // the ones not in the list (see gd_offers.rs), and the answer: 1 added,
    // 0 turned down, NULL not answered.
    // The log is read again from the start to fill it.
    "CREATE TABLE gd_seen (
        level_id     INTEGER PRIMARY KEY,
        level_name   TEXT NOT NULL,
        creator      TEXT NOT NULL,
        stars        INTEGER NOT NULL,
        level_length INTEGER NOT NULL,
        difficulty   TEXT NOT NULL,
        answer       INTEGER
    );
    DELETE FROM settings WHERE key = 'gd_plays_offset';",
    // 30: what you thought of a level, written after beating it
    "ALTER TABLE gd_levels ADD COLUMN thoughts TEXT NOT NULL DEFAULT '';",
    // 31: deaths imported from the Death Tracker mod (see gd_tracker.rs), by the
    // level that was played. A NULL start is a run from 0; NULL times, one the
    // mod didn't date.
    "CREATE TABLE gd_tracker_deaths (
        level_key     TEXT NOT NULL,
        source_id     INTEGER NOT NULL,
        name          TEXT NOT NULL COLLATE NOCASE,
        start_percent INTEGER,
        end_percent   INTEGER NOT NULL,
        deaths        INTEGER NOT NULL,
        from_ms       INTEGER,
        to_ms         INTEGER
    );
    CREATE INDEX gd_tracker_source ON gd_tracker_deaths(source_id, name);",
    // 32: when the game was being played, from the mod, for the session recap
    // (see gd_recap.rs). The log is read again from the start to fill it.
    "CREATE TABLE gd_played (
        at_ms INTEGER PRIMARY KEY,
        ms    INTEGER NOT NULL
    );
    DELETE FROM settings WHERE key = 'gd_plays_offset';",
    // 33: a level taken off the list by hand. Nothing kept about it is touched;
    // it stays off until the player adds it again.
    "ALTER TABLE gd_levels ADD COLUMN removed INTEGER NOT NULL DEFAULT 0;",
    // 34: a folder per level (see level_folders.rs): each level's folder name,
    // where each clip was last filed, and every file move, to finish or undo it.
    "CREATE TABLE gd_level_folders (
        level_id   INTEGER PRIMARY KEY,
        name       TEXT NOT NULL,
        level_name TEXT NOT NULL
    );
    CREATE TABLE gd_filed (
        clip_id  INTEGER PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE,
        level_id INTEGER NOT NULL,
        folder   TEXT NOT NULL
    );
    CREATE TABLE file_moves (
        id        INTEGER PRIMARY KEY,
        clip_id   INTEGER NOT NULL,
        from_path TEXT NOT NULL,
        to_path   TEXT NOT NULL,
        at_ms     INTEGER NOT NULL,
        state     TEXT NOT NULL
    );",
    // 35: a level's cleanup (see gd_cleanup.rs). Runs it added for clips the
    // mod never logged are `kept`, and a cleaned level stays listed.
    "ALTER TABLE gd_plays ADD COLUMN kept INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE gd_levels ADD COLUMN cleaned INTEGER NOT NULL DEFAULT 0;",
    // 36: videos made for a level (see level_videos.rs). Not runs: they have no
    // percent and count toward nothing.
    "CREATE TABLE gd_level_videos (
        clip_id  INTEGER PRIMARY KEY REFERENCES clips(id) ON DELETE CASCADE,
        level_id INTEGER NOT NULL
    );",
    // 37: what linking copies by name has already compared (see
    // gd_name_links.rs): copies by their key, and levels by ID (`level` 1).
    "CREATE TABLE gd_name_checks (
        level INTEGER NOT NULL,
        id    INTEGER NOT NULL,
        name  TEXT NOT NULL,
        PRIMARY KEY (level, id, name)
    ) WITHOUT ROWID;",
    // 38: a run stays when its clip goes (see gd_cleanup.rs). `had_clip` runs
    // keep their place in the history, and `gd_gone` remembers a deleted clip's
    // run so that restoring its file links them again. The log is read again
    // from the start to mark the runs that were captured.
    "ALTER TABLE gd_plays ADD COLUMN had_clip INTEGER NOT NULL DEFAULT 0;
    UPDATE gd_plays SET had_clip = 1 WHERE kept = 1;
    -- A run kept for a clip whose date is only its file's: it dates no win.
    ALTER TABLE gd_plays ADD COLUMN undated INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE gd_gone (
        path          TEXT NOT NULL COLLATE NOCASE PRIMARY KEY,
        size_bytes    INTEGER NOT NULL,
        file_mtime_ms INTEGER NOT NULL,
        level_id      INTEGER NOT NULL,
        attempt       INTEGER,
        start_percent INTEGER,
        end_percent   INTEGER,
        practice      INTEGER NOT NULL,
        start_pos     INTEGER NOT NULL,
        result        TEXT,
        new_best      INTEGER NOT NULL,
        noclip        INTEGER NOT NULL,
        hand_start    INTEGER,
        hand_end      INTEGER,
        local_copy    INTEGER NOT NULL,
        hand_practice INTEGER,
        best_before   INTEGER,
        play_ms       INTEGER
    );
    DELETE FROM settings WHERE key = 'gd_plays_offset';",
    // A game set or cleared by the player, which a folder's name never overrides.
    "ALTER TABLE clips ADD COLUMN game_by_hand INTEGER NOT NULL DEFAULT 0;",
    // Whether an older clip's game was cleared or never set can't be told apart,
    // so every one without a game is left alone (and only suggested).
    "UPDATE clips SET game_by_hand = 1 WHERE game IS NULL OR game = '';",
    // Whether the game adds the linked copies' start positions to a level.
    "ALTER TABLE gd_levels ADD COLUMN merge_starts INTEGER NOT NULL DEFAULT 1;",
    // The game's number for a recorded run. The log is read again from the
    // start to fill it in for the runs already kept.
    "ALTER TABLE gd_plays ADD COLUMN attempt INTEGER;
    DELETE FROM settings WHERE key = 'gd_plays_offset';",
];

pub fn open(path: &Path) -> Result<Connection> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    backup_before_migrating(&conn, path)?;
    migrate(&mut conn)?;
    conn.execute_batch(crate::auto_tags::VIEWS)?;
    Ok(conn)
}

/// Keeps a copy of an existing library as it was before a schema change.
fn backup_before_migrating(conn: &Connection, path: &Path) -> Result<()> {
    let done: usize = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if done == 0 || done >= MIGRATIONS.len() {
        return Ok(());
    }
    let backup = path.with_file_name(format!("newbest-before-v{}.db", MIGRATIONS.len()));
    if !backup.exists() {
        // Written aside first, so a half-written copy is never taken for a backup.
        let partial = backup.with_extension("partial");
        let _ = std::fs::remove_file(&partial);
        conn.execute("VACUUM INTO ?1", [partial.to_string_lossy()])?;
        std::fs::rename(&partial, &backup)?;
    }
    Ok(())
}

fn migrate(conn: &mut Connection) -> Result<()> {
    let done: usize = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(done) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", index + 1)?;
        tx.commit()?;
    }
    Ok(())
}
