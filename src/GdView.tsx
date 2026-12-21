import { useEffect, useMemo, useState } from "react";
import {
  errorMessage,
  fileUrl,
  gdLevelClips,
  gdOverview,
  onLiveEvent,
  type Clip,
  type GdLevelSummary,
  type GdOverview,
} from "./api";
import { formatDate, formatDuration, formatRun, plural } from "./format";
import { holdTransition, type GdPage } from "./navigation";

interface Props {
  /** The level page open, or null for the section's front page. */
  page: Exclude<GdPage, "import"> | null;
  onOpenPage: (page: GdPage | null) => void;
  onOpenClip: (clip: Clip) => void;
  /** The clips in the order shown, for the player's previous/next. */
  onOrder: (clips: Clip[]) => void;
}

/** The Geometry Dash section: a card per level, and a page per level with its runs. */
export function GdView({ page, onOpenPage, onOpenClip, onOrder }: Props) {
  const [overview, setOverview] = useState<GdOverview | null>(null);
  const [clips, setClips] = useState<Clip[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);

  // New clips (a Capture, Alt+S in a level) show up without leaving the page.
  useEffect(() => {
    const off = onLiveEvent((e) => {
      if (e.kind === "added") setReloads((n) => n + 1);
    });
    return () => void off.then((stop) => stop());
  }, []);

  useEffect(() => {
    let current = true;
    // A page transition waits for this, so the new page slides in already filled.
    const release = holdTransition();
    const levelId = page === null ? undefined : page === "none" ? null : page;
    Promise.all([gdOverview(), levelId === undefined ? Promise.resolve(null) : gdLevelClips(levelId)])
      .then(([o, c]) => {
        if (!current) return;
        setOverview(o);
        setClips(c);
        setProblem(null);
      })
      .catch((e) => current && setProblem(errorMessage(e)))
      .finally(release);
    return () => {
      current = false;
      release();
    };
  }, [page, reloads]);

  const level = typeof page === "number" ? overview?.levels.find((l) => l.level.levelId === page) : undefined;
  const groups = useMemo(() => groupRuns(clips ?? []), [clips]);

  useEffect(() => {
    onOrder(page === null ? [] : groups.flatMap((g) => g.clips));
  }, [groups, page, onOrder]);

  if (problem) return <div className="gd"><p className="muted">{problem}</p></div>;
  if (!overview) return <div className="gd" />;

  if (page === null) {
    return (
      <div className="gd">
        <header className="gd-head">
          <h1>Geometry Dash</h1>
          <p className="muted">
            {plural(overview.levels.length, "level")} · {plural(totalClips(overview), "clip")}
          </p>
        </header>
        {overview.levels.length === 0 && overview.unlinked === 0 ? (
          <p className="gd-empty muted">
            No Geometry Dash clips yet. Pause after a good run and press <strong>Capture</strong>, or press your
            clip hotkey while you play a level.
          </p>
        ) : (
          <div className="gd-levels">
            {overview.levels.map((l) => (
              <LevelCard key={l.level.levelId} level={l} onOpen={() => onOpenPage(l.level.levelId)} />
            ))}
            {overview.unlinked > 0 && (
              <button className="gd-level unlinked" onClick={() => onOpenPage("none")}>
                <Cover path={overview.unlinkedCover} />
                <span className="gd-level-body">
                  <span className="gd-level-name">No level</span>
                  <span className="muted small">GD clips not linked to a level</span>
                  <span className="gd-level-foot muted small">{plural(overview.unlinked, "clip")}</span>
                </span>
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="gd">
      <header className="gd-head">
        <h1>{page === "none" ? "No level" : (level?.level.name ?? clips?.[0]?.run?.level.name ?? "Level")}</h1>
        {level && (
          <div className="gd-level-facts">
            {level.level.creator && <span className="muted">by {level.level.creator}</span>}
            <Difficulty name={level.level.difficulty} stars={level.level.stars} />
            <BestBar percent={level.bestPercent} />
            <span className="muted small">
              {plural(level.clips, "clip")}
              {level.completions > 0 && ` · ${plural(level.completions, "completion")}`}
            </span>
          </div>
        )}
        {page === "none" && (
          <div className="gd-level-facts">
            <span className="muted">Geometry Dash clips that aren't linked to a level yet.</span>
            {groups.length > 0 && (
              <button className="primary" onClick={() => onOpenPage("import")}>
                Link to levels
              </button>
            )}
          </div>
        )}
      </header>
      {groups.length === 0 && <p className="gd-empty muted">No clips here anymore.</p>}
      {groups.map((g) => (
        <section key={g.title} className="gd-group">
          <h2>
            {g.title} <span className="muted small">{g.clips.length}</span>
          </h2>
          <div className="gd-clips">
            {g.clips.map((c) => (
              <RunCard key={c.id} clip={c} onOpen={() => onOpenClip(c)} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

const totalClips = (o: GdOverview) => o.levels.reduce((n, l) => n + l.clips, 0) + o.unlinked;

/** Completions first, then runs best first, then clips that only know their level. */
function groupRuns(clips: Clip[]): { title: string; clips: Clip[] }[] {
  // Practice and start-position completions are runs, not completions of the level.
  const completions = clips.filter((c) => c.run?.result === "completed" && !c.run.practice && !c.run.startPos);
  const runs = clips
    .filter((c) => c.run && !completions.includes(c) && (c.run.endPercent !== null || c.run.result === "completed"))
    .sort((a, b) => runEnd(b) - runEnd(a) || b.createdAtMs - a.createdAtMs);
  const shown = new Set([...completions, ...runs]);
  const other = clips.filter((c) => !shown.has(c));
  return [
    { title: "Completions", clips: completions },
    { title: "Runs", clips: runs },
    { title: completions.length + runs.length > 0 ? "Other clips" : "Clips", clips: other },
  ].filter((g) => g.clips.length > 0);
}

const runEnd = (c: Clip) => (c.run?.result === "completed" ? 100 : (c.run?.endPercent ?? 0));

function Cover({ path }: { path: string | null }) {
  return <span className="gd-cover">{path && <img src={fileUrl(path)} alt="" loading="lazy" />}</span>;
}

/** "Extreme Demon ★10": the difficulty in its tier color, then the stars. */
function Difficulty({ name, stars }: { name: string; stars: number }) {
  if (!name && stars <= 0) return null;
  const tier = name.includes("Demon") ? "demon" : name.replace("Unrated ", "").toLowerCase();
  return (
    <span className={`gd-difficulty ${tier}`}>
      {name}
      {stars > 0 && <span className="gd-stars"> ★{stars}</span>}
    </span>
  );
}

function BestBar({ percent }: { percent: number | null }) {
  if (percent === null) return null;
  return (
    <span className="gd-best" title={`Best: ${percent}%`}>
      <span className="gd-best-track">
        <span className={percent === 100 ? "gd-best-fill done" : "gd-best-fill"} style={{ width: `${percent}%` }} />
      </span>
      <span className="gd-best-label">
        {percent === 100 && <span className="gd-check" aria-label="Completed">✓ </span>}
        {percent}%
      </span>
    </span>
  );
}

function LevelCard({ level, onOpen }: { level: GdLevelSummary; onOpen: () => void }) {
  const { name, creator, stars, difficulty } = level.level;
  return (
    <button className="gd-level" onClick={onOpen}>
      <Cover path={level.cover} />
      <span className="gd-level-body">
        <span className="gd-level-name">{name}</span>
        <span className="muted small">
          {creator && `by ${creator}`}
          {creator && (difficulty || stars > 0) && " · "}
          <Difficulty name={difficulty} stars={stars} />
        </span>
        <BestBar percent={level.bestPercent} />
        <span className="gd-level-foot muted small">
          {plural(level.clips, "clip")}
          {level.completions > 0 && ` · ${plural(level.completions, "completion")}`} · {formatDate(level.latestMs)}
        </span>
      </span>
    </button>
  );
}

function RunCard({ clip, onOpen }: { clip: Clip; onOpen: () => void }) {
  const run = clip.run;
  const label = run ? formatRun(run) : null;
  const tags = [run?.newBest && "New best", run?.practice && "Practice", run?.startPos && "Start pos"].filter(Boolean);
  return (
    <button className={run?.practice ? "gd-run practice" : "gd-run"} onClick={onOpen} title={clip.title}>
      <span className="gd-thumb">
        {clip.thumbPath && <img src={fileUrl(clip.thumbPath)} alt="" loading="lazy" />}
        <span className="gd-duration">{formatDuration(clip.durationMs)}</span>
      </span>
      <span className="gd-run-body">
        <span className={run?.result === "completed" ? "gd-run-label done" : "gd-run-label"}>{label ?? clip.title}</span>
        <span className="muted small">
          {run?.attempt != null && `Attempt ${run.attempt} · `}
          {formatDate(clip.createdAtMs)}
        </span>
        {tags.length > 0 && (
          <span className="gd-tags">
            {tags.map((t) => (
              <span key={String(t)} className="gd-tag">
                {t}
              </span>
            ))}
          </span>
        )}
      </span>
    </button>
  );
}
