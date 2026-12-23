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
  type GdOverview,
} from "./api";
import { GdConfirmLevel } from "./GdConfirmLevel";
import { formatDate, formatDuration, clipNameInLevel, formatRun, isCompletion, plural } from "./format";
import { GdBanner } from "./GdBanner";
import { GdColumns } from "./GdColumns";
import { Difficulty, type Faces } from "./GdDifficulty";
import { GdTimeline } from "./GdTimeline";
import { groupRuns, progressTimeline, type RunGroup } from "./gdRunGroups";
import { GdLevelList } from "./GdLevelList";
import { SelectionTools } from "./SelectionTools";
import { useClipActions } from "./useClipActions";
import { useClipSelection, type Selection } from "./useClipSelection";
import { holdTransition, type GdPage } from "./navigation";

// The level page sections that are open. Kept while the app runs, so watching a
// clip and coming back does not close them.
let rememberedOpen: ReadonlySet<string> = new Set();

interface Props {
  /** The level page open, "challenges", or null for the section's front page. */
  page: Exclude<GdPage, "import"> | null;
  onOpenPage: (page: GdPage | null) => void;
  onOpenClip: (clip: Clip) => void;
  /** The clips in the order shown, for the player's previous/next. */
  onOrder: (clips: Clip[]) => void;
  /** The clips folder, for "Move to…". */
  rootDir: string;
  onClipChange: (clip: Clip) => void;
}

/** The Geometry Dash section: a list of levels, one of challenges, and a page per level with its runs. */
export function GdView({ page, onOpenPage, onOpenClip, onOrder, rootDir, onClipChange }: Props) {
  const [overview, setOverview] = useState<GdOverview | null>(null);
  const [clips, setClips] = useState<Clip[] | null>(null);
  // The clips the front page's banner picks from, newest first. Kept while a
  // level page is open, so the banner is already there on the way back.
  const [newest, setNewest] = useState<Clip[]>([]);
  const [faces, setFaces] = useState<Faces | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const [opened, setOpened] = useState(rememberedOpen);

  // On their own, so the first time (when they are made) never holds up the page.
  useEffect(() => {
    gdFaces().then(setFaces).catch(() => setFaces({}));
  }, []);

  const front = page === null || page === "challenges";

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
    const levelId = front ? undefined : page === "none" ? null : page;
    const load = async () => {
      const o = await gdOverview();
      if (levelId !== undefined) return { o, c: await gdLevelClips(levelId), all: null };
      return { o, c: null, all: await allGdClips() };
    };
    load()
      .then(({ o, c, all }) => {
        if (!current) return;
        setOverview(o);
        setClips(c);
        if (all) setNewest(all);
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

  const timeline = useMemo(() => (typeof page === "number" ? progressTimeline(clips ?? []) : []), [clips, page]);

  const sectionKey = (g: RunGroup) => `${page}:${g.title}`;
  const shownIn = (g: RunGroup) => (opened.has(sectionKey(g)) ? g.all : g.best);
  const shownClips = useMemo(() => (front ? [] : groups.flatMap(shownIn)), [groups, front, opened]);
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
  const toggleSection = (g: RunGroup) => {
    const next = new Set(opened);
    if (!next.delete(sectionKey(g))) next.add(sectionKey(g));
    rememberedOpen = next;
    setOpened(next);
  };
  const selectionTools = useClipSelection(shownClips, rootDir, rootDir, onOpenClip, changeClip, reload);

  if (problem) return <div className="gd"><p className="muted">{problem}</p></div>;
  if (!overview) return <div className="gd" />;

  if (page === null || page === "challenges") {
    // Challenges have their own page, so each page shows only its own levels and clips.
    const challenges = page === "challenges";
    const challengeIds = new Set(overview.levels.filter((l) => l.level.challenge).map((l) => l.level.levelId));
    const levels = overview.levels.filter((l) => challengeIds.has(l.level.levelId) === challenges);
    const unlinked = challenges ? 0 : overview.unlinked;
    const mine = newest.filter((c) => (c.run !== null && challengeIds.has(c.run.level.levelId)) === challenges);
    const completions = mine.filter((c) => c.run && isCompletion(c.run)).slice(0, LATEST_COMPLETIONS);
    const latest = mine.length > 0 ? mine[0] : null;
    const picture = bannerClip(mine);
    const title = challenges ? "Challenges" : "Geometry Dash";
    // The player's previous/next then walk these clips.
    const watchLatest = (clip: Clip) => {
      onOrder(mine);
      onOpenClip(clip);
    };
    // With only challenges, the main list stays, as it holds the way to them.
    const empty = challenges ? levels.length === 0 : overview.levels.length === 0 && unlinked === 0;
    const total = levels.reduce((n, l) => n + l.clips, 0) + unlinked;
    return (
      <div className={latest ? "gd gd-home" : "gd"}>
        {latest && picture ? (
          <GdBanner title={title} latest={latest} picture={picture} total={total} levelCount={levels.length} onWatch={() => watchLatest(latest)} />
        ) : (
          <header className="gd-head">
            <h1>{title}</h1>
          </header>
        )}
        {empty ? (
          <div className="gd-empty muted">
            {challenges ? (
              <>
                <p>No challenges yet. Open a level and tick <strong>Challenge</strong> to list it here.</p>
                <button onClick={() => onOpenPage(null)}>Back to levels</button>
              </>
            ) : (
              <p>
                No Geometry Dash clips yet. Pause after a good run and press <strong>Capture</strong>, or press your
                clip hotkey while you play a level.
              </p>
            )}
          </div>
        ) : (
          <GdColumns
            className={latest ? "gd-home-body" : undefined}
            levels={levels}
            completions={completions}
            faces={faces}
            onOpenLevel={onOpenPage}
            onOpenClip={(clip, list) => {
              onOrder(list);
              onOpenClip(clip);
            }}
          >
            <GdLevelList
              key={title}
              challenges={challenges}
              levels={levels}
              unlinked={unlinked}
              faces={faces}
              onOpenPage={onOpenPage}
            />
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
            {clips && clips.length > 0 && (
              <button onClick={() => selectionTools.setToLevel(clips)} title="Move every clip here to another level">
                Change level…
              </button>
            )}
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
      {timeline.length > 1 && (
        <GdTimeline
          steps={timeline}
          onOpen={(clip) => {
            // The player's previous/next then walk the timeline.
            onOrder(timeline.map((s) => s.clip));
            onOpenClip(clip);
          }}
        />
      )}
      {groups.map((g) => {
        const open = opened.has(sectionKey(g));
        const heading = (
          <>
            {g.title} <span className="muted small">{g.all.length}</span>
          </>
        );
        return (
          <section key={g.title} className="gd-group">
            <h2>
              {g.best.length < g.all.length ? (
                <button
                  className="gd-group-toggle"
                  onClick={() => toggleSection(g)}
                  aria-expanded={open}
                  title={open ? "Show only the best" : "Show every clip"}
                >
                  {heading}
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </button>
              ) : (
                heading
              )}
            </h2>
            <div className="gd-clips">
              {shownIn(g).map((c) => (
                <RunCard key={c.id} clip={c} onOpen={onOpenClip} onChange={changeClip} selection={selectionTools.selection} />
              ))}
            </div>
          </section>
        );
      })}
      <SelectionTools
        tools={selectionTools}
        onClipChange={changeClip}
        onRefresh={reload}
        // With the whole level moved, this page is empty: follow the clips.
        onLevelSet={(moved, levelId) => {
          if (typeof page === "number" && moved.length >= (clips?.length ?? 0) && levelId !== page) onOpenPage(levelId);
        }}
      />
    </div>
  );
}

const LATEST_COMPLETIONS = 3;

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
  const tags = [run?.noclip && "Noclip", run?.newBest && !run.noclip && "New best", run?.practice && "Practice", run?.startPos && "Start pos"].filter(Boolean);
  return (
    <div
      className={["gd-run", run?.practice && "practice", isSelected && "selected"].filter(Boolean).join(" ")}
      role="button"
      tabIndex={0}
      onClick={(e) => selection.click(clip, e)}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      title={clipNameInLevel(clip)}
    >
      <span className="gd-thumb">
        {clip.thumbPath && <img src={fileUrl(clip.thumbPath)} alt="" loading="lazy" />}
        <span className="gd-duration">{formatDuration(clip.durationMs)}</span>
        {label && <span className={run && isCompletion(run) ? "gd-percent done" : "gd-percent"}>{label}</span>}
        {clip.favorite && <span className="gd-favorite" title="Favorite">{"\u2605"}</span>}
      </span>
      <span className="gd-run-body">
        {renaming ? (
          <input {...renameInput} />
        ) : (
          <span className="gd-run-label">{clipNameInLevel(clip)}</span>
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
