import { useEffect, useMemo, useState } from "react";
import { errorMessage, fileUrl, gdFaces, gdImport, gdLinkClips, type GdLevel, type GdLink, type Clip, type ImportRow } from "./api";
import { formatDate, formatDuration, plural } from "./format";
import { GdClipPreview } from "./GdClipPreview";
import { GdLevelInput } from "./GdLevelInput";
import { GdLevelSearch } from "./GdLevelSearch";
import { Difficulty, type Faces } from "./GdDifficulty";
import { holdTransition } from "./navigation";
import { useNotice } from "./Notice";
import { useLevelMatch, type Match } from "./gdLevelMatch";

/** The clips a level is being chosen for; `session` when it is their "level for all" box. */
interface Target {
  indexes: number[];
  session?: number;
}

/** One clip as the player is editing it. */
interface Draft {
  row: ImportRow;
  /** Ticked or unticked by hand; null leaves it to whether the level is confirmed. */
  include: boolean | null;
  levelName: string;
  /** The level chosen in the online search; counts while the name still matches. */
  picked: GdLevel | null;
  /** The Challenge box; null keeps what the level already says. */
  challenge: boolean | null;
  noclip: boolean;
  start: string;
  end: string;
}

/** The line under a level box: who made it, or why it isn't confirmed. */
function MatchNote({ match, onChoose }: { match: Match; onChoose: () => void }) {
  const { state, level } = match;
  if (state === "confirmed") {
    return (
      <span className="gd-match ok" title={`Level ID ${level.levelId}`}>
        ✓ {level.name} by {level.creator || "unknown"}
      </span>
    );
  }
  if (state === "checking") return <span className="gd-match">Checking…</span>;
  if (state === "several") {
    return (
      <button className="gd-match warn" onClick={onChoose}>
        Not confirmed: more than one level may have this name. Choose…
      </button>
    );
  }
  return (
    <span className="gd-match warn">
      Not confirmed: {state === "none" ? "no level found with this name" : "couldn't check online"}
    </span>
  );
}

function SearchButton({ onClick }: { onClick: () => void }) {
  return (
    <button className="gd-find" onClick={onClick} aria-label="Search all levels" title="Search every level online">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="M15.5 15.5L20 20" />
      </svg>
    </button>
  );
}

const percentText = (p: number | null) => (p === null ? "" : String(p));
/** "" → null, "49" → 49; anything else (or out of 0-100) is invalid. */
function parsePercent(text: string): number | null | undefined {
  if (text.trim() === "") return null;
  const n = Number(text);
  return Number.isInteger(n) && n >= 0 && n <= 100 ? n : undefined;
}

/**
 * Links old Geometry Dash clips to levels. Each clip comes with a guess from
 * its title (level name, run %); clips recorded in one sitting are grouped so
 * one level can be set for all of them.
 */
export function GdImport({ onDone }: { onDone: () => void }) {
  const notify = useNotice();
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [levels, setLevels] = useState<GdLevel[]>([]);
  /** Levels picked here: offered in the lists, but never used to match another row by name. */
  const [picks, setPicks] = useState<GdLevel[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [faces, setFaces] = useState<Faces | null>(null);
  /** The "level for all" boxes, by session. */
  const [groupNames, setGroupNames] = useState<Record<number, string>>({});
  /** The open level search. */
  const [search, setSearch] = useState<(Target & { name: string }) | null>(null);
  const [preview, setPreview] = useState<Clip | null>(null);

  useEffect(() => {
    let current = true;
    gdFaces()
      .then((f) => current && setFaces(f))
      .catch(() => current && setFaces({})); // names are shown instead
    const release = holdTransition();
    gdImport()
      .then(({ rows, levels }) => {
        if (!current) return;
        setLevels(levels);
        setDrafts(
          rows.map((row) => ({
            row,
            include: row.fromSession || row.unsure || row.level === null ? false : null,
            levelName: row.level?.name ?? "",
            picked: null,
            challenge: null,
            noclip: false,
            start: row.startPercent ? String(row.startPercent) : "",
            end: percentText(row.endPercent),
          })),
        );
      })
      .catch((e) => current && setProblem(errorMessage(e)))
      .finally(release);
    return () => {
      current = false;
      release();
    };
  }, []);

  const sessions = useMemo(() => {
    const groups = new Map<number, number[]>();
    drafts?.forEach((d, i) => groups.set(d.row.session, [...(groups.get(d.row.session) ?? []), i]));
    return [...groups.values()];
  }, [drafts]);

  const edit = (indexes: number[], change: Partial<Draft>) =>
    setDrafts((all) => all && all.map((d, i) => (indexes.includes(i) ? { ...d, ...change } : d)));

  /** "Level for all": only on Enter or a pick, so clicking away never overwrites clips. */
  const setForAll = (indexes: number[], name: string) => {
    if (name.trim() !== "") edit(indexes, { levelName: name.trim(), include: true });
  };

  const match = useLevelMatch(
    levels,
    (drafts ?? []).map((d) => d.levelName),
  );
  const matchFor = (d: Draft) => match(d.levelName, d.picked);
  const ticked = (d: Draft) => d.include ?? matchFor(d).state === "confirmed";

  function pick({ indexes, session }: Target, level: GdLevel) {
    setDrafts(
      (all) =>
        all &&
        all.map((d, i) =>
          indexes.includes(i)
            ? { ...d, levelName: level.name, picked: level, include: indexes.length > 1 && session === undefined ? d.include : true }
            : d,
        ),
    );
    setPicks((all) => (all.some((l) => l.levelId === level.levelId) ? all : [...all, level]));
    if (session !== undefined) setGroupNames((names) => ({ ...names, [session]: level.name }));
    setSearch(null);
  }

  const ready = (drafts ?? []).filter((d) => ticked(d) && d.levelName.trim() !== "");
  const unconfirmed = ready.filter((d) => matchFor(d).state !== "confirmed");
  const invalid = ready.filter((d) => parsePercent(d.start) === undefined || parsePercent(d.end) === undefined);

  async function link() {
    const links: GdLink[] = ready.map((d) => ({
      clipId: d.row.clip.id,
      level: { ...matchFor(d).level, challenge: isChallenge(d) },
      startPercent: parsePercent(d.start) ?? null,
      endPercent: parsePercent(d.end) ?? null,
      noclip: d.noclip,
    }));
    setSaving(true);
    try {
      const linked = await gdLinkClips(links);
      notify(`Linked ${plural(linked, "clip")} to levels.`);
      onDone();
    } catch (e) {
      notify(errorMessage(e), "bad");
      setSaving(false);
    }
  }

  /** One choice for every clip still waiting on the same name. */
  function chooseFor(row: number) {
    const name = drafts![row].levelName;
    const indexes = drafts!.flatMap((d, i) =>
      i === row || (d.levelName.trim().toLowerCase() === name.trim().toLowerCase() && matchFor(d).state !== "confirmed") ? [i] : [],
    );
    setSearch({ indexes, name });
  }

  const isChallenge = (d: Draft) => d.challenge ?? matchFor(d).level.challenge ?? false;

  const offered = [...levels, ...picks.filter((p) => !levels.some((l) => l.levelId === p.levelId))];

  if (problem) return <div className="gd"><p className="muted">{problem}</p></div>;
  if (!drafts) return <div className="gd" />;

  return (
    <div className="gd gd-import" data-busy>
      <header className="gd-head">
        <h1>Link clips to levels</h1>
        <p className="muted">
          Guessed from each clip's name; only confirmed levels it is sure of start ticked. Click a picture to watch the clip. Check the level and run, and untick clips to
          skip them. Use the magnifier to find any level. Files are not renamed or moved.
        </p>
      </header>
      {drafts.length === 0 && <p className="gd-empty muted">Every Geometry Dash clip is linked to a level.</p>}

      {sessions.map((indexes) => {
        const { session, clip: first } = drafts[indexes[0]].row;
        const groupName = groupNames[session] ?? "";
        return (
          <section key={indexes[0]} className="gd-import-session">
            <div className="gd-import-session-head">
              <h2>
                {formatDate(first.createdAtMs)} <span className="muted small">{plural(indexes.length, "clip")}</span>
              </h2>
              <span className="gd-import-find">
              <GdLevelInput
                className="gd-import-all"
                value={groupName}
                levels={offered}
                faces={faces}
                onType={(text) => setGroupNames((names) => ({ ...names, [session]: text }))}
                onPick={(level) => pick({ indexes, session }, level)}
                onSearch={() => setSearch({ indexes, session, name: groupName })}
                placeholder="Level for all of these"
                aria-label={`Level for all clips from ${formatDate(first.createdAtMs)}`}
                title="Choose or type a level, then press Enter to use it for every clip in this group"
                onKeyDown={(e) => e.key === "Enter" && setForAll(indexes, e.currentTarget.value)}
              />
                <SearchButton onClick={() => setSearch({ indexes, session, name: groupName })} />
              </span>
            </div>
            {indexes.map((i) => {
              const d = drafts[i];
              const done = parsePercent(d.end) === 100;
              const found = d.levelName.trim() === "" ? null : matchFor(d);
              const level = found?.state === "confirmed" ? found.level : null;
              return (
                <div key={d.row.clip.id} className={ticked(d) ? "gd-import-row" : "gd-import-row skipped"}>
                  <input
                    type="checkbox"
                    checked={ticked(d)}
                    onChange={(e) => edit([i], { include: e.target.checked })}
                    aria-label={`Link ${d.row.clip.title}`}
                  />
                  <button
                    className="gd-import-thumb"
                    onClick={() => setPreview(d.row.clip)}
                    title="Watch this clip"
                    aria-label={`Watch ${d.row.clip.title}`}
                  >
                    {d.row.clip.thumbPath && <img src={fileUrl(d.row.clip.thumbPath)} alt="" loading="lazy" />}
                    <span className="gd-duration">{formatDuration(d.row.clip.durationMs)}</span>
                  </button>
                  <span className="gd-import-title" title={d.row.clip.fileName}>
                    {d.row.clip.title}
                  </span>
                  <span className="gd-import-find">
                    <GdLevelInput
                      value={d.levelName}
                      levels={offered}
                      faces={faces}
                      onType={(text) => edit([i], { levelName: text, include: text.trim() !== "" })}
                      onPick={(picked) => pick({ indexes: [i] }, picked)}
                      onSearch={() => setSearch({ indexes: [i], name: d.levelName })}
                      placeholder="Level"
                      aria-label="Level"
                    />
                    <SearchButton onClick={() => setSearch({ indexes: [i], name: d.levelName })} />
                    <span className="gd-import-face">{level && <Difficulty name={level.difficulty} faces={faces} />}</span>
                    {found && <MatchNote match={found} onChoose={() => chooseFor(i)} />}
                    {d.row.unsure && !ticked(d) && <span className="gd-match warn">A guess from the name: check and tick</span>}
                    {found && (
                      <label className="gd-challenge">
                        <input
                          type="checkbox"
                          checked={isChallenge(d)}
                          onChange={(e) => edit([i], { challenge: e.target.checked, include: e.target.checked || d.include })}
                        />
                        Challenge
                      </label>
                    )}
                    {found && (
                      <label className="gd-challenge">
                        <input
                          type="checkbox"
                          checked={d.noclip}
                          onChange={(e) => edit([i], { noclip: e.target.checked, include: e.target.checked || d.include })}
                        />
                        Noclip
                      </label>
                    )}
                  </span>
                  <span className="gd-import-run">
                    <input
                      inputMode="numeric"
                      value={d.start}
                      placeholder="0"
                      aria-label="From %"
                      title="From % (start position runs)"
                      className={parsePercent(d.start) === undefined ? "invalid" : undefined}
                      onChange={(e) => edit([i], { start: e.target.value })}
                    />
                    –
                    <input
                      inputMode="numeric"
                      value={d.end}
                      placeholder="%"
                      aria-label="To %"
                      title="Where the run ended; 100 for a completion"
                      className={parsePercent(d.end) === undefined ? "invalid" : undefined}
                      onChange={(e) => edit([i], { end: e.target.value })}
                    />
                    <span className={done ? "gd-check" : "gd-check hidden"} aria-label={done ? "Completed" : undefined}>
                      ✓
                    </span>
                  </span>
                </div>
              );
            })}
          </section>
        );
      })}

      {search && (
        <GdLevelSearch name={search.name} faces={faces} onPick={(level) => pick(search, level)} onClose={() => setSearch(null)} />
      )}
      {preview && <GdClipPreview clip={preview} onClose={() => setPreview(null)} />}

      {drafts.length > 0 && (
        <footer className="gd-import-foot">
          {unconfirmed.length > 0 && (
            <span className="muted">{plural(unconfirmed.length, "ticked clip")} will be linked by name only (not confirmed).</span>
          )}
          {invalid.length > 0 && <span className="muted">Fix the % on {plural(invalid.length, "clip")} (0 to 100).</span>}
          <button className="primary" disabled={saving || ready.length === 0 || invalid.length > 0} onClick={link}>
            Link {plural(ready.length, "clip")}
          </button>
        </footer>
      )}
    </div>
  );
}
