import { useEffect, useId, useMemo, useState } from "react";
import { errorMessage, fileUrl, gdImport, gdLinkClips, type GdLevel, type GdLink, type ImportRow } from "./api";
import { formatDate, formatDuration, plural } from "./format";
import { holdTransition } from "./navigation";
import { useNotice } from "./Notice";

/** One clip as the player is editing it. */
interface Draft {
  row: ImportRow;
  include: boolean;
  levelName: string;
  start: string;
  end: string;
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
  const listId = useId();
  const [drafts, setDrafts] = useState<Draft[] | null>(null);
  const [levels, setLevels] = useState<GdLevel[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let current = true;
    const release = holdTransition();
    gdImport()
      .then(({ rows, levels }) => {
        if (!current) return;
        setLevels(levels);
        setDrafts(
          rows.map((row) => ({
            row,
            include: row.level !== null && !row.fromSession,
            levelName: row.level?.name ?? "",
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

  /** "Level for all": applied when you press Enter or leave the box; empty does nothing. */
  const setForAll = (indexes: number[], name: string) => {
    if (name.trim() !== "") edit(indexes, { levelName: name.trim(), include: true });
  };

  /** The level a typed name means: a known level of that name, or a new one by name. */
  const levelFor = (name: string): GdLevel => {
    const known = levels.find((l) => l.name.toLowerCase() === name.trim().toLowerCase());
    return known ?? { levelId: 0, name: name.trim(), creator: "", stars: 0, difficulty: "" };
  };

  const ready = (drafts ?? []).filter((d) => d.include && d.levelName.trim() !== "");
  const invalid = ready.filter((d) => parsePercent(d.start) === undefined || parsePercent(d.end) === undefined);

  async function link() {
    const links: GdLink[] = ready.map((d) => ({
      clipId: d.row.clip.id,
      level: levelFor(d.levelName),
      startPercent: parsePercent(d.start) ?? null,
      endPercent: parsePercent(d.end) ?? null,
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

  if (problem) return <div className="gd"><p className="muted">{problem}</p></div>;
  if (!drafts) return <div className="gd" />;

  return (
    <div className="gd gd-import">
      <header className="gd-head">
        <h1>Link clips to levels</h1>
        <p className="muted">
          Guessed from each clip's name. Check the level and run, untick clips to skip them. Files are not renamed or
          moved.
        </p>
      </header>
      <datalist id={listId}>
        {levels.map((l) => (
          <option key={l.levelId} value={l.name}>
            {l.creator ? `by ${l.creator}` : ""}
          </option>
        ))}
      </datalist>

      {drafts.length === 0 && <p className="gd-empty muted">Every Geometry Dash clip is linked to a level.</p>}

      {sessions.map((indexes) => {
        const first = drafts[indexes[0]].row.clip;
        return (
          <section key={indexes[0]} className="gd-import-session">
            <div className="gd-import-session-head">
              <h2>
                {formatDate(first.createdAtMs)} <span className="muted small">{plural(indexes.length, "clip")}</span>
              </h2>
              <input
                className="gd-import-all"
                list={listId}
                placeholder="Level for all of these"
                aria-label={`Level for all clips from ${formatDate(first.createdAtMs)}`}
                title="Type a level, then press Enter to use it for every clip in this group"
                onBlur={(e) => setForAll(indexes, e.currentTarget.value)}
                onKeyDown={(e) => e.key === "Enter" && setForAll(indexes, e.currentTarget.value)}
              />
            </div>
            {indexes.map((i) => {
              const d = drafts[i];
              const done = parsePercent(d.end) === 100;
              return (
                <div key={d.row.clip.id} className={d.include ? "gd-import-row" : "gd-import-row skipped"}>
                  <input
                    type="checkbox"
                    checked={d.include}
                    onChange={(e) => edit([i], { include: e.target.checked })}
                    aria-label={`Link ${d.row.clip.title}`}
                  />
                  <span className="gd-import-thumb">
                    {d.row.clip.thumbPath && <img src={fileUrl(d.row.clip.thumbPath)} alt="" loading="lazy" />}
                    <span className="gd-duration">{formatDuration(d.row.clip.durationMs)}</span>
                  </span>
                  <span className="gd-import-title" title={d.row.clip.fileName}>
                    {d.row.clip.title}
                  </span>
                  <input
                    list={listId}
                    value={d.levelName}
                    placeholder="Level"
                    aria-label="Level"
                    onChange={(e) => edit([i], { levelName: e.target.value, include: e.target.value.trim() !== "" })}
                  />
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

      {drafts.length > 0 && (
        <footer className="gd-import-foot">
          {invalid.length > 0 && <span className="muted">Fix the % on {plural(invalid.length, "clip")} (0 to 100).</span>}
          <button className="primary" disabled={saving || ready.length === 0 || invalid.length > 0} onClick={link}>
            Link {plural(ready.length, "clip")}
          </button>
        </footer>
      )}
    </div>
  );
}
