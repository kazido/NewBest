import { useEffect, useMemo, useState } from "react";
import {
  errorMessage,
  fileUrl,
  gdFaces,
  gdLevelClips,
  gdOverview,
  gdSetChallenge,
  listClips,
  onLiveEvent,
  type Clip,
  type GdLevelSummary,
  type GdOverview,
} from "./api";
import { GdConfirmLevel } from "./GdConfirmLevel";
import { formatDate, formatDuration, formatRun, isCompletion, plural } from "./format";
import { GdBanner } from "./GdBanner";
import { GdColumns } from "./GdColumns";
import { Difficulty, type Faces } from "./GdDifficulty";
import { SelectionTools } from "./SelectionTools";
import { useClipActions } from "./useClipActions";
import { useClipSelection, type Selection } from "./useClipSelection";
import { holdTransition, type GdPage } from "./navigation";

interface Props {
  /** The level page open, or null for the section's front page. */
  page: Exclude<GdPage, "import"> | null;
  onOpenPage: (page: GdPage | null) => void;
  onOpenClip: (clip: Clip) => void;
  /** The clips in the order shown, for the player's previous/next. */
  onOrder: (clips: Clip[]) => void;
  /** The clips folder, for "Move to…". */
  rootDir: string;
  onClipChange: (clip: Clip) => void;
}

/** The Geometry Dash section: a card per level, and a page per level with its runs. */
export function GdView({ page, onOpenPage, onOpenClip, onOrder, rootDir, onClipChange }: Props) {
  const [overview, setOverview] = useState<GdOverview | null>(null);
  const [clips, setClips] = useState<Clip[] | null>(null);
  // The clips the front page's banner picks from, newest first. Kept while a
  // level page is open, so the banner is already there on the way back.
  const [newest, setNewest] = useState<Clip[]>([]);
  const [faces, setFaces] = useState<Faces | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);

  // On their own, so the first time (when they are made) never holds up the page.
  useEffect(() => {
    gdFaces().then(setFaces).catch(() => setFaces({}));
  }, []);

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
    const load = async () => {
      const o = await gdOverview();
      if (levelId !== undefined) return { o, c: await gdLevelClips(levelId), front: null };
      return { o, c: null, front: await allGdClips() };
    };
    load()
      .then(({ o, c, front }) => {
        if (!current) return;
        setOverview(o);
        setClips(c);
        if (front) setNewest(front);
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

  const shownClips = useMemo(() => (page === null ? [] : groups.flatMap((g) => g.clips)), [groups, page]);
  useEffect(() => {
    onOrder(shownClips);
  }, [shownClips, onOrder]);

  const changeClip = (updated: Clip) => {
    setClips((all) => all && all.map((c) => (c.id === updated.id ? updated : c)));
    onClipChange(updated);
    // "No level" lists by game, so a clip given another game has to drop off.
    if (page === "none") reload();
  };
  const reload = () => setReloads((n) => n + 1);
  const selectionTools = useClipSelection(shownClips, rootDir, rootDir, onOpenClip, changeClip, reload);

  if (problem) return <div className="gd"><p className="muted">{problem}</p></div>;
  if (!overview) return <div className="gd" />;

  if (page === null) {
    const latest = newest.length > 0 ? newest[0] : null;
    const picture = bannerClip(newest);
    // The player's previous/next then walk these clips.
    const watchLatest = (clip: Clip) => {
      onOrder(newest);
      onOpenClip(clip);
    };
    const empty = overview.levels.length === 0 && overview.unlinked === 0;
    return (
      <div className={latest ? "gd gd-home" : "gd"}>
        {latest && picture ? (
          <GdBanner latest={latest} picture={picture} total={totalClips(overview)} levelCount={overview.levels.length} onWatch={() => watchLatest(latest)} />
        ) : (
          <header className="gd-head">
            <h1>Geometry Dash</h1>
          </header>
        )}
        {empty ? (
          <p className="gd-empty muted">
            No Geometry Dash clips yet. Pause after a good run and press <strong>Capture</strong>, or press your
            clip hotkey while you play a level.
          </p>
        ) : (
          <GdColumns
            className={latest ? "gd-home-body" : undefined}
            levels={overview.levels}
            completions={overview.latestCompletions}
            faces={faces}
            onOpenLevel={onOpenPage}
            onOpenClip={(clip, list) => {
              onOrder(list);
              onOpenClip(clip);
            }}
          >
          <div className="gd-levels">
            {overview.levels.map((l) => (
              <LevelCard key={l.level.levelId} level={l} faces={faces} onOpen={() => onOpenPage(l.level.levelId)} />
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
          </GdColumns>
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
            {level.level.levelId < 0 && <GdConfirmLevel level={level.level} faces={faces} onDone={onOpenPage} />}
            <Difficulty name={level.level.difficulty} faces={faces} />
            <label className="gd-challenge">
              <input
                type="checkbox"
                checked={level.level.challenge ?? false}
                onChange={(e) =>
                  gdSetChallenge(level.level.levelId, e.target.checked)
                    .then(reload)
                    .catch((err) => setProblem(errorMessage(err)))
                }
              />
              Challenge
            </label>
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
              <RunCard key={c.id} clip={c} onOpen={onOpenClip} onChange={changeClip} selection={selectionTools.selection} />
            ))}
          </div>
        </section>
      ))}
      <SelectionTools tools={selectionTools} onClipChange={changeClip} onRefresh={reload} />
    </div>
  );
}

const totalClips = (o: GdOverview) => o.levels.reduce((n, l) => n + l.clips, 0) + o.unlinked;

/** Every GD clip in the library, newest first: the ones the overview counts. */
async function allGdClips(): Promise<Clip[]> {
  const all = await listClips({ sort: "date", ascending: false, search: "" }, null, true);
  return all.filter((c) => c.run !== null || c.game === "Geometry Dash");
}

/** The banner's picture: the newest sharp clip, 1440p before 1080p, so a small
 *  or low-bitrate recording is not stretched across the page. */
function bannerClip(clips: Clip[]): Clip | null {
  const sharp = (minHeight: number) => clips.find((c) => c.height >= minHeight && (c.bitRate ?? 0) >= BANNER_MIN_BIT_RATE);
  return sharp(1440) ?? sharp(1080) ?? (clips.length > 0 ? clips[0] : null);
}
const BANNER_MIN_BIT_RATE = 20_000_000;

/** Completions first, then runs best first, then clips that only know their level. */
function groupRuns(clips: Clip[]): { title: string; clips: Clip[] }[] {
  // Practice and start-position completions are runs, not completions of the level.
  const completions = clips.filter((c) => c.run && isCompletion(c.run));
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

function BestBar({ percent }: { percent: number | null }) {
  if (percent === null) return null;
  if (percent === 100) {
    return (
      <span className="gd-best gd-complete">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        Complete
        <span className="gd-best-label">100%</span>
      </span>
    );
  }
  return (
    <span className="gd-best" title={`Best: ${percent}%`}>
      <span className="gd-best-track">
        <span className="gd-best-fill" style={{ width: `${percent}%` }} />
      </span>
      <span className="gd-best-label">{percent}%</span>
    </span>
  );
}

function LevelCard({ level, faces, onOpen }: { level: GdLevelSummary; faces: Faces | null; onOpen: () => void }) {
  const { name, creator, difficulty } = level.level;
  return (
    <button className="gd-level" onClick={onOpen}>
      <Cover path={level.cover} />
      <span className="gd-level-body">
        <span className="gd-level-title">
          <span className="gd-level-name">{name}</span>
          <span className="muted small">{level.level.levelId < 0 ? "Not confirmed" : creator && `by ${creator}`}</span>
          <Difficulty name={difficulty} faces={faces} />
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

function RunCard({
  clip,
  onOpen,
  onChange,
  selection,
}: {
  clip: Clip;
  onOpen: (clip: Clip) => void;
  onChange: (clip: Clip) => void;
  selection: Selection;
}) {
  const { isSelected, renaming, renameInput, onContextMenu, onKeyDown } = useClipActions(clip, onOpen, onChange, selection);
  const run = clip.run;
  const label = run ? formatRun(run) : null;
  const tags = [run?.newBest && "New best", run?.practice && "Practice", run?.startPos && "Start pos"].filter(Boolean);
  return (
    <div
      className={["gd-run", run?.practice && "practice", isSelected && "selected"].filter(Boolean).join(" ")}
      role="button"
      tabIndex={0}
      onClick={(e) => selection.click(clip, e)}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      title={clip.title}
    >
      <span className="gd-thumb">
        {clip.thumbPath && <img src={fileUrl(clip.thumbPath)} alt="" loading="lazy" />}
        <span className="gd-duration">{formatDuration(clip.durationMs)}</span>
        {clip.favorite && <span className="gd-favorite" title="Favorite">{"\u2605"}</span>}
      </span>
      <span className="gd-run-body">
        {renaming ? (
          <input {...renameInput} />
        ) : (
          <span className={run && isCompletion(run) ? "gd-run-label done" : "gd-run-label"}>{label ?? clip.title}</span>
        )}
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
    </div>
  );
}
