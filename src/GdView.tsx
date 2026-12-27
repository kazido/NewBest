import { useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import {
  gdUnmarked,
  errorMessage,
  fileUrl,
  clipPoster,
  gdFaces,
  gdLevelClips,
  gdLevelVideos,
  gdLevelDeaths,
  gdLevelPlays,
  type GdDeaths,
  gdOverview,
  gdSetChallenge,
  gdSetMergeStarts,
  gdSetFavorite,
  gdAttempts,
  gdSetWorking,
  gdSetRemoved,
  gdMarkWorking,
  gdOpenYoutube,
  listClips,
  onLiveEvent,
  onScanFinished,
  onScanProgress,
  onGdChanged,
  gdUseCurrentKit,
  type Clip,
  type GdLevel,
  type GdOverview,
  type GdPlays,
  type GdLevelSummary,
  gdTodoAdd,
  gdTodoChoices,
  gdTodoOrder,
  gdTodoRemove,
} from "./api";
import { GdAddLevel, GdProgress } from "./GdAddLevel";
import { GdAttempts, GdStatsDialog, useLevelStats } from "./GdStats";
import { GdConfirmLevel } from "./GdConfirmLevel";
import { formatDate, formatDuration, clipNameInLevel, formatRun, isCompletion, plural } from "./format";
import { GdAddVideo } from "./GdAddVideo";
import { GdBanner } from "./GdBanner";
import { GdBeatenDate } from "./GdDate";
import { GdPlayerBar } from "./GdPlayerBar";
import { knownLevelColor, prepareLevelColors, useLevelAccent, type Color } from "./gdBannerPick";
import { GdColumns } from "./GdColumns";
import { SetupNotice } from "./SetupNotice";
import { GdOffers } from "./GdOffers";
import { GdRecap } from "./GdRecap";
import { GdCoverageBar, GdProgressBar } from "./GdCoverageBar";
import { GdKit, useGdKit } from "./GdKit";
import { coveredParts } from "./gdCoverage";
import { GdDeathMap, hasDeaths } from "./GdDeathMap";
import { isBeaten, TAB_NAMES } from "./gdLevelSort";
import { Difficulty, type Faces } from "./GdDifficulty";
import { GdTimeline } from "./GdTimeline";
import { groupRuns, OPENED, PROGRESS, progressTimeline, type RunGroup } from "./gdRunGroups";
import { forgetCleanup, GdCleanup, rememberedCleanup } from "./GdCleanup";
import { GdLevelList } from "./GdLevelList";
import { GdLevelMenu } from "./GdLevelMenu";
import type { MenuItem, MenuSwitch } from "./ContextMenu";
import { VideoEditor } from "./VideoEditor";
import { GdSection } from "./GdSection";
import { GdPlayList } from "./GdPlayList";
import { useShowUnclipped } from "./gdShowUnclipped";
import { GdLevelDetails } from "./GdLevelDetails";
import { GdGoldPercent } from "./GdGoldPercent";
import { tagStyle } from "./tags";
import { GdLevelSearch } from "./GdLevelSearch";
import { GdTodoList } from "./GdTodoList";
import { useNotice } from "./Notice";
import { SelectionTools } from "./SelectionTools";
import { useClipActions } from "./useClipActions";
import { useClipSelection, type Selection } from "./useClipSelection";
import { holdTransition, type GdPage } from "./navigation";
import { playUiSound } from "./uiSounds";
import { holdWins, useHeldWins, useWinStage } from "./gdWins";

// The level page sections that are open. Kept while the app runs, so watching a
// clip and coming back does not close them.
let rememberedOpen: ReadonlySet<string> = new Set();
// Whether the front page lists challenges, so coming back shows the same list.
let rememberedChallenges = false;

/** The level pages' narrow view, chosen in their settings. */
const NARROW = "gd-page-narrow";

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
  /** Set when the game asked for this page: it offers to list the level, and
   *  names one with nothing saved yet. */
  fromGame: GdLevel | null;
}

/** The Geometry Dash section: a list of levels or of challenges, and a page per level with its runs. */
export function GdView({ page, onOpenPage, onOpenClip, onOrder, rootDir, onClipChange, fromGame }: Props) {
  const [loaded, setOverview] = useState<GdOverview | null>(null);
  // A level about to be celebrated shows as it was until its row moves.
  const held = useHeldWins();
  const stage = useWinStage();
  const overview = useMemo(() => loaded && holdWins(loaded, held), [loaded, held]);
  const [clips, setClips] = useState<Clip[] | null>(null);
  // Videos made for the level: shown on its page, but not its runs.
  const [videos, setVideos] = useState<Clip[]>([]);
  // The level page's recorded runs without a clip.
  const [plays, setPlays] = useState<GdPlays | null>(null);
  const [deaths, setDeaths] = useState<(GdDeaths & { page: number }) | null>(null);
  // The clips the front page's banner picks from, newest first. Kept while a
  // level page is open, so the banner is already there on the way back.
  const [newest, setNewest] = useState<Clip[] | null>(null);
  const [faces, setFaces] = useState<Faces | null>(null);
  // Kept while a level page is open, like the list itself.
  const [attempts, setAttempts] = useState<Record<number, number>>({});
  const [problem, setProblem] = useState<string | null>(null);
  // Clips with no game that the importer would offer.
  const [unmarked, setUnmarked] = useState(0);
  const notify = useNotice();
  const [reloads, setReloads] = useState(0);
  const kit = useGdKit(typeof page === "number" ? page : undefined, reloads);
  const [opened, setOpened] = useState(rememberedOpen);
  const [challenges, setChallenges] = useState(rememberedChallenges);
  const [narrow, setNarrow] = useState(() => localStorage.getItem(NARROW) === "on");
  // Fades the new list in, but only after the switch itself.
  const [switched, setSwitched] = useState(false);
  const [accent, setAccent] = useState<{ page: number; color: Color | null } | null>(null);
  // The dialog open: adding a level (listed, or to the wishlist), or one about the level
  // on the page.
  const [entering, setEntering] = useState<"add" | "progress" | "todo" | "date" | "video" | "join" | "attempts" | null>(null);

  // The known levels offered when adding one to the wishlist.
  const [choices, setChoices] = useState<GdLevel[]>([]);
  useEffect(() => {
    if (entering !== "todo") return;
    let current = true;
    setChoices([]);
    gdTodoChoices(challenges)
      // Only a suggestion: without it there is still the search.
      .then((found) => current && setChoices(found))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [entering, challenges]);

  // On their own, so the first time (when they are made) never holds up the page.
  useEffect(() => {
    gdFaces().then(setFaces).catch(() => setFaces({}));
  }, []);

  const front = page === null;

  // After the list itself, so counting never holds it up.
  useEffect(() => {
    if (!front) return;
    let current = true;
    gdAttempts()
      .then((found) => current && setAttempts(found))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [front, reloads]);

  // Going back or forward closes it.
  useEffect(() => setEntering(null), [page]);

  // New clips (a Capture, Alt+S in a level) show up without leaving the page.
  useEffect(() => {
    const off = onLiveEvent((e) => {
      if (e.kind === "added") setReloads((n) => n + 1);
    });
    // And while a folder is scanned, so what it finds is there at once.
    let read = 0;
    const scanning = onScanProgress(() => {
      if (Date.now() - read < 1500) return;
      read = Date.now();
      setReloads((n) => n + 1);
    });
    const scanned = onScanFinished(() => setReloads((n) => n + 1));
    // So do lists and kits changed from inside the game.
    const offGame = onGdChanged(() => setReloads((n) => n + 1));
    return () => {
      void off.then((stop) => stop());
      void offGame.then((stop) => stop());
      void scanning.then((stop) => stop());
      void scanned.then((stop) => stop());
    };
  }, []);

  useEffect(() => {
    let current = true;
    // A page transition waits for this, so the new page slides in already filled.
    const release = holdTransition();
    const levelId = front ? undefined : page === "none" ? null : page;
    const load = async () => {
      const o = await gdOverview();
      if (typeof levelId === "number") {
        const [c, p, d, v] = await Promise.all([gdLevelClips(levelId), gdLevelPlays(levelId), gdLevelDeaths(levelId), gdLevelVideos(levelId)]);
        return { o, c, p, d, v, all: null };
      }
      if (levelId !== undefined) return { o, c: await gdLevelClips(levelId), p: null, d: null, v: [], all: null };
      return { o, c: null, p: null, d: null, v: [], all: await allGdClips() };
    };
    load()
      .then(({ o, c, p, d, v, all }) => {
        if (!current) return;
        setOverview(o);
        setClips(c);
        setVideos(v);
        setPlays(p);
        setDeaths(d && { page: levelId as number, ...d });
        if (typeof levelId === "number") {
          // Only what is ready now: the colour never changes on an open page.
          const color = knownLevelColor(levelId);
          setAccent((old) => (old?.page === levelId ? old : { page: levelId, color }));
        } else setAccent(null);
        void prepareLevelColors(all ?? c ?? []);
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

  useEffect(() => {
    if (!front) return;
    let current = true;
    gdUnmarked()
      .then((n) => current && setUnmarked(n))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [front, reloads]);

  // A level without progress (only on the wishlist, rated…) has a page too.
  const level =
    typeof page === "number" ? [...(overview?.levels ?? []), ...(overview?.others ?? [])].find((l) => l.level.levelId === page) : undefined;
  const stats = useLevelStats(level ? level.level.levelId : null, level?.clips ?? 0);
  // A copy to check is pointed out on the settings, where copies are linked.
  const newCopies = !!stats.stats && stats.stats.suggestions.length > 0;
  const onTodo = !!level && !!overview?.todo.some((l) => l.level.levelId === level.level.levelId);
  const [showUnclipped] = useShowUnclipped();
  const parts = useMemo(() => (typeof page === "number" ? coveredParts(clips ?? [], plays?.best) : []), [clips, plays, page]);

  useLevelAccent(accent && accent.page === page ? accent.color : null);
  const beatenDate = level?.beatenDate ?? null;
  const timeline = useMemo(
    () => (typeof page === "number" ? progressTimeline(clips ?? [], beatenDate, plays?.newBests) : []),
    [clips, plays, page, beatenDate],
  );

  const sectionKey = (g: RunGroup) => `${page}:${g.title}`;
  // The History chart starts hidden; it is remembered open like the sections.
  const historyKey = `${page}:history chart`;
  const historyOpen = opened.has(historyKey);
  // Another page's deaths never show on this one.
  const levelDeaths = level && deaths?.page === page && hasDeaths(deaths) ? deaths : null;
  const charts = timeline.length > 1 || levelDeaths !== null;
  const shownIn = (g: RunGroup) => (opened.has(sectionKey(g)) ? g.all : g.best);
  const beaten = !!level && isBeaten(level);
  // Once beaten, the runs without a clip are no longer listed.
  const groups = useMemo(() => groupRuns(clips ?? [], beaten ? null : plays, level?.bestPercent ?? null), [clips, plays, beaten, level?.bestPercent]);
  // The bar draws only what clips show, unless the rest is asked for.
  const drawn = useMemo(() => (showUnclipped || typeof page !== "number" ? parts : coveredParts(clips ?? [])), [parts, clips, page, showUnclipped]);
  // Kept while a clip is watched from the cleanup, so it comes back as left.
  const [cleaning, setCleaning] = useState(() => page !== null && rememberedCleanup() === page);
  useEffect(() => {
    if (page === null) forgetCleanup();
    setCleaning(rememberedCleanup() === page);
  }, [page]);
  const completion = useMemo(
    () =>
      beaten
        ? (clips ?? []).filter((c) => c.run && isCompletion(c.run)).sort((a, b) => b.createdAtMs - a.createdAtMs)[0]
        : undefined,
    [beaten, clips],
  );
  const headline = !!completion || (beaten && !!level?.youtube);
  // The completion is not listed again under More clips.
  const listed = useMemo(
    () =>
      completion
        ? groups.flatMap((g) => {
            const all = g.all.filter((c) => c.id !== completion.id);
            const best = g.best.filter((c) => c.id !== completion.id);
            return all.length ? [{ ...g, all, best: best.length ? best : all.slice(0, 1) }] : [];
          })
        : groups,
    [groups, completion],
  );
  const moreKey = `${page}:more clips`;
  const showRest = !headline || opened.has(moreKey);
  const shownClips = useMemo(
    () => (front ? [] : [...(completion ? [completion] : []), ...videos, ...(showRest ? listed.flatMap(shownIn) : [])]),
    [listed, completion, videos, showRest, front, opened],
  );
  useEffect(() => {
    onOrder(shownClips);
  }, [shownClips, onOrder]);

  const changeClip = (updated: Clip) => {
    setClips((all) => all && all.map((c) => (c.id === updated.id ? updated : c)));
    setVideos((all) => all.map((c) => (c.id === updated.id ? updated : c)));
    setNewest((all) => all && all.map((c) => (c.id === updated.id ? updated : c)));
    onClipChange(updated);
    // "No level" lists by game, so a clip given another game has to drop off.
    if (page === "none") reload();
  };
  const reload = () => setReloads((n) => n + 1);
  // A change to the wishlist, then the page shows it.
  const changeTodo = (change: Promise<void>) => change.then(reload).catch((e) => notify(errorMessage(e), "bad"));
  // Off the list from the level's own page: with nothing else of it, the page is gone.
  const unlist = (summary: GdLevelSummary) => {
    const gone = summary.clips === 0 && summary.ownBest == null && summary.rating == null && !summary.youtube;
    void changeTodo(gdTodoRemove(summary.level.levelId).then(() => (gone ? onOpenPage(null) : undefined)));
  };
  // Shown at once, then read again from the library.
  const mark = (levelId: number, change: Partial<GdLevelSummary>, save: Promise<void>) => {
    setOverview((o) => o && { ...o, levels: o.levels.map((l) => (l.level.levelId === levelId ? { ...l, ...change } : l)) });
    // Whether it was saved.
    return save.then(
      () => (reload(), true),
      (err) => (setProblem(errorMessage(err)), false),
    );
  };
  // Null hands the choice back to the runs; the reload says which tab that is.
  const setWorking = (levelId: number, on: boolean | null) => mark(levelId, on === null ? {} : { working: on }, gdSetWorking(levelId, on));
  const setRemoved = (levelId: number, removed: boolean) =>
    gdSetRemoved(levelId, removed).then(
      () => (reload(), true),
      (err) => (notify(errorMessage(err), "bad"), false),
    );
  const setFavorite = (levelId: number, on: boolean) => {
    if (on) playUiSound("favorite");
    return mark(levelId, { favorite: on }, gdSetFavorite(levelId, on));
  };
  // From the latest set: a section finishes closing a moment after its click.
  const toggleOpened = (key: string) =>
    setOpened((old) => {
      const next = new Set(old);
      if (!next.delete(key)) next.add(key);
      rememberedOpen = next;
      return next;
    });
  const selectionTools = useClipSelection(shownClips, rootDir, rootDir, onOpenClip, changeClip, reload);

  if (problem) return <div className="gd"><p className="muted">{problem}</p></div>;
  if (!overview) return <div className="gd" />;

  if (page === null) {
    // The list and the side boxes show either the levels or the challenges. The
    // banner and the player bar stay the same for both.
    const staged = stage && overview.levels.find((l) => l.level.levelId === stage.levelId);
    if (staged && !!staged.level.challenge !== challenges) setChallenges((rememberedChallenges = !challenges));
    const challengeIds = new Set(overview.levels.filter((l) => l.level.challenge).map((l) => l.level.levelId));
    const levels = overview.levels.filter((l) => challengeIds.has(l.level.levelId) === challenges);
    const unlinked = challenges ? 0 : overview.unlinked + unmarked;
    const mine = (newest ?? []).filter((c) => (c.run !== null && challengeIds.has(c.run.level.levelId)) === challenges);
    const completions = levels
      .filter((l) => l.beatenDate)
      .sort((a, b) => b.beatenDate!.localeCompare(a.beatenDate!))
      // The first video of it, which is the one the date is about.
      .map((summary) => ({
        summary,
        clip: mine.filter((c) => c.run?.level.levelId === summary.level.levelId && isCompletion(c.run)).pop(),
      }));
    const bannerLevels = overview.levels.filter((l) => !challengeIds.has(l.level.levelId));
    const bannerClips = (newest ?? []).filter((c) => c.run === null || !challengeIds.has(c.run.level.levelId));
    const banner = bannerClips.length > 0 || bannerLevels.length > 0;
    const todo = overview.todo.filter((l) => l.level.challenge === challenges);
    const empty = overview.levels.length === 0 && overview.todo.length === 0 && overview.unlinked + unmarked === 0;
    const switchList = () => {
      setChallenges((rememberedChallenges = !challenges));
      setSwitched(true);
    };
    // A level first added from the challenges side is a challenge. One already
    // kept as a normal level stays one.
    const addTodo = async (picked: GdLevel) => {
      const known = [...overview.levels, ...overview.others].find((l) => l.level.levelId === picked.levelId);
      await gdTodoAdd(picked);
      if (!challenges) return;
      if (!known) await gdSetChallenge(picked.levelId, true);
      else if (!known.level.challenge) notify(`${picked.name} is a normal level, so it is listed with the levels.`);
    };
    return (
      <div className={banner ? "gd gd-home" : "gd"}>
        {banner ? (
          <GdBanner clips={bannerClips} levels={newest ? bannerLevels : []} onOpen={onOpenPage} />
        ) : (
          <header className="gd-head">
            <h1>Geometry Dash</h1>
          </header>
        )}
        <div className={banner ? "gd-home-body gd-bar-over" : "gd-bar-box"}>
          <GdPlayerBar
            levels={overview.levels}
            others={overview.others}
            faces={faces}
            onOpen={onOpenPage}
            recap={
                <GdRecap
                  version={reloads}
                  levels={[...overview.levels, ...overview.others]}
                  clips={newest ?? []}
                  faces={faces}
                  onOpenLevel={onOpenPage}
                  onOpenClip={(clip, list) => {
                    onOrder(list);
                    onOpenClip(clip);
                  }}
                />
            }
          />
        </div>
        <SetupNotice />
        {!challenges && <GdOffers version={reloads} faces={faces} onAdded={reload} />}
        {empty ? (
          <div className="gd-empty muted">
            <button onClick={() => setEntering("add")}>Add level</button>
            <button onClick={() => setEntering("todo")}>Add to wishlist</button>
            <p>
              No Geometry Dash clips yet. Pause after a good run and press <strong>Capture</strong>, or press your
              clip hotkey while you play a level.
            </p>
          </div>
        ) : (
          <GdColumns
            key={challenges ? "challenges" : "levels"}
            version={reloads}
            challenges={challenges}
            allLevels={overview.levels}
            attempts={attempts}
            className={[banner && "gd-home-body", switched && "gd-switched"].filter(Boolean).join(" ")}
            levels={levels}
            completions={completions}
            todo={
                <GdTodoList
                  levels={todo}
                  clips={clips ?? []}
                  onOpen={onOpenPage}
                  onAdd={() => setEntering("todo")}
                  onRemove={(id) => void changeTodo(gdTodoRemove(id))}
                  onOrder={(ids) => {
                    // Shown at once, so the row stays where it was dropped. The other
                    // list's rows keep their order among themselves.
                    const rest = overview.todo.filter((l) => !ids.includes(l.level.levelId));
                    const moved = ids.flatMap((id) => todo.find((l) => l.level.levelId === id) ?? []);
                    setOverview({ ...overview, todo: [...moved, ...rest] });
                    void changeTodo(gdTodoOrder([...moved, ...rest].map((l) => l.level.levelId)));
                  }}
                />
            }
            faces={faces}
            onOpenLevel={onOpenPage}
            onOpenClip={(clip, list) => {
              onOrder(list);
              onOpenClip(clip);
            }}
          >
            <GdLevelList
              challenges={challenges}
              onSwitch={switchList}
              levels={levels}
              clips={newest ?? []}
              unlinked={unlinked}
              unmarked={challenges ? 0 : unmarked}
              faces={faces}
              onOpenPage={onOpenPage}
              onAdd={challenges ? undefined : () => setEntering("add")}
              onWorking={setWorking}
              onFavorite={setFavorite}
              onRemoved={setRemoved}
              wished={new Set(overview.todo.map((l) => l.level.levelId))}
              onWish={(summary, on) => void changeTodo(on ? gdTodoAdd(summary.level) : gdTodoRemove(summary.level.levelId))}
              attempts={attempts}
            />
          </GdColumns>
        )}
        {entering === "todo" && (
          <GdLevelSearch
            title="Wishlist ✨"
            known={choices}
            name=""
            faces={faces}
            onClose={() => setEntering(null)}
            onPick={(picked) => {
              setEntering(null);
              void changeTodo(addTodo(picked));
            }}
          />
        )}
        {entering === "add" && (
          <GdAddLevel
            levels={overview.levels}
            faces={faces}
            onClose={() => setEntering(null)}
            onDone={() => {
              setEntering(null);
              reload();
            }}
          />
        )}
      </div>
    );
  }

  // A level known only by name has no online facts to hang these on.
  const known = !!level && level.level.levelId > 0;
  const switches: MenuSwitch[] = [];
  const actions: MenuItem[] = [];
  if (level) {
    if (!beaten && (level.clips > 0 || level.ownBest != null))
      switches.push({
        label: TAB_NAMES.working,
        hint: `Off lists it under ${TAB_NAMES.fun}`,
        on: level.working,
        onChange: async (on) => void (await setWorking(level.level.levelId, on)),
      });
    switches.push({
      label: "Challenge",
      hint: "Challenges are listed under the Challenges button",
      on: level.level.challenge ?? false,
      onChange: (on) =>
        gdSetChallenge(level.level.levelId, on)
          .then(reload)
          .catch((err) => setProblem(errorMessage(err))),
    });
    if (stats.stats && stats.stats.copies.length > 0)
      switches.push({
        label: "Merge start positions",
        hint: "Adds your linked copies' start positions to this level in the game. A change applies the next time you open the level there.",
        on: stats.stats.mergeStarts,
        onChange: (on) =>
          gdSetMergeStarts(level.level.levelId, on)
            .then(stats.load)
            .catch((e) => notify(errorMessage(e), "bad")),
      });
    if (known && !beaten)
      switches.push({
        label: "Wishlist",
        hint: "In the wishlist on the front page",
        on: onTodo,
        onChange: async (on) => (on ? changeTodo(gdTodoAdd(level.level)) : unlist(level)),
      });
    actions.push({ label: "Add video", icon: "plus", onClick: () => setEntering("video") });
    if (stats.stats) actions.push({ label: "Attempts and copies", icon: "link", dot: newCopies, onClick: () => setEntering("attempts") });
    if (beaten && known && kit === null)
      actions.push({
        label: "Use my current icons",
        icon: "refresh",
        onClick: () =>
          void gdUseCurrentKit(level.level.levelId)
            .then(reload)
            .catch((e) => notify(errorMessage(e), "bad")),
      });
    if (known) {
      actions.push({ label: "Progress", icon: "chart", onClick: () => setEntering("progress") });
    }
    if (clips && clips.length > 0) {
      actions.push({ label: "Level video", icon: "film", onClick: () => setEntering("join") });
      actions.push({ label: "Thumbnail", icon: "image", hint: "Coming soon", disabled: true, onClick: () => {} });
      actions.push({ label: "Change level", icon: "swap", divider: true, onClick: () => selectionTools.setToLevel(clips) });
    }
  }

  const best = level?.bestPercent ?? null;
  // Grows or shrinks to the other width, staying in the middle.
  async function toggleNarrow() {
    const box = document.querySelector<HTMLElement>(".gd-page");
    const from = box?.offsetWidth ?? 0;
    flushSync(() => setNarrow(!narrow));
    localStorage.setItem(NARROW, narrow ? "off" : "on");
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";
    if (!box || still) return;
    box.getAnimations().forEach((a) => a.cancel());
    box.animate({ width: [`${from}px`, `${box.offsetWidth}px`], maxWidth: ["none", "none"] }, { duration: 320, easing: "cubic-bezier(0.2, 0.7, 0.2, 1)" });
  }
  return (
    <div className="gd">
      {level && (
        <div className="gd-corner">
          <button className="gd-tool" onClick={toggleNarrow} aria-pressed={narrow} aria-label="Narrow view" title={narrow ? "Wide view" : "Narrow view"}>
            <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={narrow ? "M9 12H3M6 9l-3 3 3 3M15 12h6M18 9l3 3-3 3" : "M3 12h6M6 9l3 3-3 3M21 12h-6M18 9l-3 3 3 3"} />
            </svg>
          </button>
          <GdLevelMenu switches={switches} items={actions} dot={newCopies} />
        </div>
      )}
      <div className={["gd-page", narrow && "narrow", level && "level"].filter(Boolean).join(" ")}>
      <header className="gd-head">
        <div className="gd-title">
          {level && <Difficulty name={level.level.difficulty} faces={faces} />}
          <h1>
            {page === "none" ? "No level" : (level?.level.name ?? fromGame?.name ?? clips?.[0]?.run?.level.name ?? "Level")}
          </h1>
          {best !== null && (
            <span className="gd-title-percent">
              <span className="gd-title-rule" aria-hidden="true" />
              {beaten ? <GdGoldPercent /> : `${best}%`}
            </span>
          )}
        </div>
        {level && (
          <>
            {level.level.aredlRank != null && (
              <div className="gd-aredl" title="Its place on the All Rated Extreme Demons List">AREDL #{level.level.aredlRank}</div>
            )}
            <div className="gd-level-counts">
              {level.level.creator && <span>by {level.level.creator}</span>}
              {level.level.levelId < 0 && <GdConfirmLevel level={level.level} faces={faces} onDone={onOpenPage} />}
              {(stats.stats || charts) && (
                <GdAttempts stats={stats.stats} open={charts ? historyOpen : null} onToggle={() => toggleOpened(historyKey)} />
              )}
              {level.clips > 0 && <span>{plural(level.clips, "clip")}</span>}
              {level.completions > 0 && <span>{plural(level.completions, "completion")}</span>}
              {level.ownMs != null && level.ownBest !== 100 && <span>{`${level.ownBest}% ${formatDate(level.ownMs)}`}</span>}
            </div>
            {charts && (
              <div key={`history-${page}`} className={historyOpen ? "gd-history open" : "gd-history"}>
                <div>
                  <div className="gd-charts">
                    {timeline.length > 1 && (
                      <GdTimeline
                        steps={timeline}
                        onOpen={(clip) => {
                          // The player's previous/next then walk the timeline.
                          onOrder(timeline.flatMap((s) => s.clip ?? []));
                          onOpenClip(clip);
                        }}
                      />
                    )}
                    {levelDeaths && <GdDeathMap deaths={levelDeaths} />}
                  </div>
                </div>
              </div>
            )}
            {kit && <GdKit key={level.level.levelId} levelId={level.level.levelId} kit={kit} version={reloads} onChange={reload} />}
          </>
        )}
        {fromGame && overview && !(level && isBeaten(level)) && (
          <div className="gd-level-facts">
            {!level && (
              <>
                {fromGame.creator && <span className="muted">by {fromGame.creator}</span>}
                <Difficulty name={fromGame.difficulty} faces={faces} />
                <span className="muted">Not in your list</span>
              </>
            )}
            <button
              className="gd-tool"
              aria-pressed={!!level?.working}
              onClick={() => void changeTodo(gdMarkWorking(level?.level ?? fromGame, !level?.working))}
            >
              {level?.working ? "✓ In progress" : "Add to In progress"}
            </button>
            <button
              className="gd-tool"
              aria-pressed={onTodo}
              onClick={() => (onTodo && level ? unlist(level) : void changeTodo(gdTodoAdd(fromGame)))}
            >
              {onTodo ? "✓ In Wishlist" : "Add to Wishlist"}
            </button>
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
      {groups.length === 0 && <p className="gd-empty muted">No clips</p>}
      {level && entering === "progress" && (
        <GdProgress
          level={level.level}
          own={level}
          faces={faces}
          onClose={() => setEntering(null)}
          onDone={() => {
            setEntering(null);
            // Removing the progress of a level without clips removes the level.
            gdOverview().then((o) => ([...o.levels, ...o.others].some((l) => l.level.levelId === page) ? reload() : onOpenPage(null)));
          }}
        />
      )}
      {level && entering === "attempts" && stats.stats && (
        <GdStatsDialog
          key={`copies-${page}`}
          levelId={level.level.levelId}
          stats={stats.stats}
          onClose={() => setEntering(null)}
          onChanged={() => {
            stats.load();
            reload();
          }}
        />
      )}
      {level && entering === "join" && (
        <VideoEditor key={`join-${page}`} levelId={Number(page)} clips={clips ?? []} levelName={level.level.name} onClose={() => (setEntering(null), reload())} />
      )}
      {level && entering === "date" && (
        <GdBeatenDate
          level={level}
          onClose={() => setEntering(null)}
          onDone={() => {
            setEntering(null);
            reload();
          }}
        />
      )}
      {level && entering === "video" && (
        <GdAddVideo
          level={level}
          onClose={() => setEntering(null)}
          onDone={() => {
            setEntering(null);
            reload();
          }}
        />
      )}
      {level && (
        <GdLevelDetails
          key={`details-${level.level.levelId}`}
          summary={level}
          faces={faces}
          known={known}
          beaten={beaten}
          onChange={reload}
          onDate={() => setEntering("date")}
          onFavorite={level.clips > 0 || level.ownBest != null ? (on) => void setFavorite(level.level.levelId, on) : undefined}
        />
      )}
      {completion ? (
        <div className="gd-win">
          <RunCard key={completion.id} large clip={completion} extra={false} onOpen={onOpenClip} onChange={changeClip} selection={selectionTools.selection} />
        </div>
      ) : (
        headline &&
        level && (
          <button
            className="gd-win gd-win-video"
            onClick={() => gdOpenYoutube(level.level.levelId).catch((e) => notify(errorMessage(e), "bad"))}
          >
            <svg viewBox="0 0 24 24" width="56" height="56" fill="currentColor" aria-hidden="true">
              <path d="M8 5v14l11-7z" />
            </svg>
            Watch on YouTube
          </button>
        )
      )}
      {level && videos.length > 0 && (
        <GdSection title={videos.length === 1 ? "Video" : "Videos"} open>
          {videos.map((clip) => (
            <RunCard key={clip.id} clip={clip} extra={false} onOpen={onOpenClip} onChange={changeClip} selection={selectionTools.selection} />
          ))}
        </GdSection>
      )}
      {level && (
        <div className="gd-more-row">
          {headline && listed.length > 0 && (
            <button className="gd-more" aria-expanded={showRest} onClick={() => toggleOpened(moreKey)}>
              {showRest ? "Hide clips" : "More clips"}
            </button>
          )}
          {/* A level known by name only reads no recorded runs, so its history would go. */}
          {beaten && (level.level.levelId > 0 || !!level.level.creator) && showRest && !!clips?.some((c) => !(c.run && isCompletion(c.run))) && (
            <button className="gd-more" onClick={() => setCleaning(true)}>
              Clean up…
            </button>
          )}
        </div>
      )}
      {level && beaten && cleaning && !!clips && (
        <GdCleanup
          key={`cleanup-${level.level.levelId}`}
          levelId={level.level.levelId}
          clips={clips}
          hasVideo={!!level.youtube}
          onOpen={(clip) => {
            onOrder(clips);
            onOpenClip(clip);
          }}
          onChange={changeClip}
          onRemoved={reload}
          onClose={() => setCleaning(false)}
        />
      )}
      <div className={headline ? "gd-rest" : undefined}>
      {showRest && listed.map((g) => {
        // Start positions with no clip at all have nothing to show. From 0
        // stays: its bar is the best, whether or not that run has a clip.
        if (!showUnclipped && g.title === OPENED && g.all.length === 0) return null;
        const toggles = g.best.length < g.all.length;
        return (
          <GdSection
            key={sectionKey(g)}
            title={g.title}
            count={g.all.length || undefined}
            open={opened.has(sectionKey(g))}
            onToggle={toggles ? () => toggleOpened(sectionKey(g)) : undefined}
            bar={
              g.title === PROGRESS && best !== null ? (
                // Unbeaten, the number is already at the top of the page.
                <GdProgressBar percent={best} labelled={beaten} />
              ) : g.title === OPENED && parts.length > 0 ? (
                <GdCoverageBar
                  parts={drawn}
                  runs={parts}
                  unclipped={showUnclipped}
                  onOpen={(clip) => {
                    // The player's previous/next then walk the bar.
                    onOrder([...new Set(drawn.flatMap((p) => p.clips[0] ?? []))]);
                    onOpenClip(clip);
                  }}
                />
              ) : undefined
            }
          >
            {shownIn(g).map((clip) => (
              <RunCard
                key={clip.id}
                clip={clip}
                extra={toggles && !g.best.includes(clip)}
                onOpen={onOpenClip}
                onChange={changeClip}
                selection={selectionTools.selection}
              />
            ))}
            {showUnclipped && g.plays.length > 0 && <GdPlayList plays={g.plays} />}
          </GdSection>
        );
      })}
      </div>
      </div>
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


/** Every GD clip in the library, newest first: the ones the overview counts. */
async function allGdClips(): Promise<Clip[]> {
  const all = await listClips({ sort: "date", ascending: false, search: "" }, null, true);
  return all.filter((c) => c.run !== null || c.game === "Geometry Dash");
}

function RunCard({
  clip,
  extra,
  onOpen,
  onChange,
  selection,
  large,
}: {
  clip: Clip;
  large?: boolean;
  /** Only there while its section is open. */
  extra: boolean;
  onOpen: (clip: Clip) => void;
  onChange: (clip: Clip) => void;
  selection: Selection;
}) {
  const { isSelected, renaming, renameInput, onContextMenu, onKeyDown } = useClipActions(clip, onOpen, onChange, selection);
  const run = clip.run;
  const label = run ? formatRun(run) : null;
  // A large card gets a sharp picture; the small one stands in while it is made.
  const [poster, setPoster] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    setPoster(null);
    if (large) clipPoster(clip.id).then((path) => current && setPoster(path), () => {});
    return () => {
      current = false;
    };
  }, [large, clip.id, clip.thumbPath, clip.sizeBytes]);
  const picture = poster ?? clip.thumbPath;
  const tags = [run?.noclip && "Noclip", ...clip.tags].filter((t): t is string => !!t);
  return (
    <div
      className={["gd-run", isSelected && "selected"].filter(Boolean).join(" ")}
      data-extra={extra || undefined}
      role="button"
      tabIndex={0}
      onClick={(e) => selection.click(clip, e)}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      title={clipNameInLevel(clip)}
    >
      <span className="gd-thumb">
        {picture && <img src={fileUrl(picture)} alt="" loading="lazy" />}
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
        <span className="gd-run-meta">
          <span className="muted small">
            {run?.attempt != null && `Attempt ${run.attempt} · `}
            {formatDate(clip.createdAtMs)}
          </span>
          {tags.map((t) => (
            <span key={t} className="gd-tag" style={tagStyle(t)}>
              {t}
            </span>
          ))}
        </span>
      </span>
    </div>
  );
}
