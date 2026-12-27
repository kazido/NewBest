import { useCallback, useEffect, useRef, useState } from "react";
import {
  mainWindowPainted,
  mainWindowReady,
  checkTools,
  errorMessage,
  getSettings,
  listClips,
  listFolders,
  onLiveEvent,
  onScanFinished,
  onScanProgress,
  onWindowHidden,
  pickFolder,
  setSortByGame,
  setSourceDir,
  startScan,
  type Clip,
  type ClipQuery,
  type Folder,
  type ScanProgress,
  type ScanSummary,
  type Settings,
  type ToolStatus,
  type GdLevel,
  saveSetup,
  setupState,
} from "./api";
import { Library } from "./Library";
import { useObs } from "./useObs";
import { ObsStatusPanel } from "./ObsStatusPanel";
import { ClipPreview } from "./Player";
import { DEFAULT_FILTERS, type Filters } from "./Library";
import { MenuProvider } from "./ContextMenu";
import { GameIconProvider } from "./GameIcons";
import { SideRail } from "./SideRail";
import { NoticeProvider } from "./Notice";
import { StorageView } from "./StorageView";
import { CleanupView } from "./CleanupView";
import { PlayerView } from "./PlayerView";
import * as mpv from "./mpv";
import { TitleBar } from "./TitleBar";
import { useUiScale } from "./useUiScale";
import { Backdrop, forgetBackdrop } from "./Backdrop";
import { useFont, useFxQuality, useMotion, useTheme } from "./useTheme";
import { GuideView } from "./GuideView";
import { SetupView } from "./SetupView";
import { premium } from "./premiumThemes";
import { SettingsView, type SettingsPage } from "./SettingsView";
import { GD_HOME, HOME, holdTransition, useNavigation, type GdPage, type View } from "./navigation";
import { GdView } from "./GdView";
import { useGameCards } from "./useGameCards";
import { GdAutoclipNotes } from "./GdAutoclipNotes";
import { GdCelebration } from "./GdCelebration";
import { GdOpenFromGame } from "./GdOpenFromGame";
import { GdImport } from "./GdImport";

/** How often the grid refreshes while a scan is adding clips. */
const REFRESH_DURING_SCAN_MS = 800;

export default function App() {
  useGameCards();
  const { place, go, back, reset } = useNavigation();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [tools, setTools] = useState<ToolStatus | null>(null);
  const [toolError, setToolError] = useState<string | null>(null);
  const [clips, setClips] = useState<Clip[]>([]);
  const [loading, setLoading] = useState(false);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [query, setQuery] = useState<ClipQuery>({ sort: "date", ascending: false, search: "" });
  const [progress, setProgress] = useState<ScanProgress | null>(null);
  const [lastScan, setLastScan] = useState<ScanSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const obs = useObs(setError, settings?.sourceDir === null || !!error);
  // Set when the mpv player failed to start; the basic player is used instead.
  const [mpvProblem, setMpvProblem] = useState<string | null>(null);

  // Library view preferences, remembered between runs.
  function usePref<T>(key: string, fallback: T): [T, (v: T) => void] {
    const [value, setValue] = useState<T>(() => {
      try {
        const stored = localStorage.getItem(key);
        return stored === null ? fallback : { ...fallback, ...JSON.parse(stored) };
      } catch {
        return fallback;
      }
    });
    return [
      value,
      (v: T) => {
        setValue(v);
        try {
          localStorage.setItem(key, JSON.stringify(v));
        } catch {
          /* not saved */
        }
      },
    ];
  }
  const [layoutPref, setLayoutPref] = usePref<{ v: "folders" | "all" }>("layout2", { v: "folders" });
  const layout = layoutPref.v;
  const setLayout = (v: "folders" | "all") => setLayoutPref({ v });
  const [filters, setFilters] = usePref<Filters>("filters2", DEFAULT_FILTERS);
  const [settingsPage, setSettingsPage] = useState<SettingsPage>("recording");
  const [uiScale, setUiScale] = useUiScale();
  const [theme, setTheme] = useTheme();
  const [motion, setMotion] = useMotion();
  const [fxQuality, setFxQuality] = useFxQuality();
  const [font, setFont] = useFont();
  const [cleanupPlaying, setCleanupPlaying] = useState(false);
  const shownOrder = useRef<Clip[]>([]);
  const updateClip = (updated: Clip) => {
    seenClips.current.set(updated.id, updated);
    shownOrder.current = shownOrder.current.map((c) => (c.id === updated.id ? updated : c));
    // A clip just linked to a level has moved to the Geometry Dash tab.
    setClips((all) => all.flatMap((c) => (c.id !== updated.id ? [c] : updated.run ? [] : [updated])));
  };

  // The clip before or after the open one, in the order the library shows them.
  const neighbour = (step: number) => {
    const list = shownOrder.current;
    const at = openClip ? list.findIndex((c) => c.id === openClip.id) : -1;
    const next = at >= 0 ? list[at + step] : undefined;
    return next ? () => showClip(next) : undefined;
  };

  const view = place.view;
  const rootDir = settings?.sourceDir ?? null;
  const currentDir = place.folder ?? rootDir;

  // History steps only carry a clip's id; this remembers the clips themselves.
  const seenClips = useRef(new Map<number, Clip>());

  // The last clip watched, so the library can find it again when you come back.
  const lastViewed = useRef<number | null>(null);
  if (place.clipId !== null) lastViewed.current = place.clipId;
  const openClip = place.clipId !== null ? (seenClips.current.get(place.clipId) ?? null) : null;

  const openGdPage = useCallback((level: GdPage | null) => go({ ...GD_HOME, level }), [go]);
  // A level opened from inside the game: its page offers to list it.
  const [fromGame, setFromGame] = useState<GdLevel | null>(null);
  useEffect(() => setFromGame((f) => (f && f.levelId === place.level ? f : null)), [place.level]);
  const openFromGame = useCallback(
    (level: GdLevel) => {
      setFromGame(level);
      openGdPage(level.levelId);
    },
    [openGdPage],
  );
  const openView = (next: View) => go({ view: next, folder: place.folder, clipId: null });
  const setShownOrder = useCallback((list: Clip[]) => (shownOrder.current = list), []);

  const showClip = (clip: Clip) => {
    seenClips.current.set(clip.id, clip);
    go({ ...place, clipId: clip.id });
  };

  // Back: close the clip, or go to the page or folder above this one.
  const rootDirRef = useRef(rootDir);
  rootDirRef.current = rootDir;
  const goBack = useCallback(() => back(rootDirRef.current), [back]);
  const clipIsOpen = useRef(false);
  clipIsOpen.current = place.clipId !== null;

  // The window is see-through, so the backend keeps it hidden until the first
  // render, and solid until that render is on screen. (The first report is not
  // made from requestAnimationFrame, which a hidden window may never run.)
  useEffect(() => {
    void mainWindowReady().then(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => void mainWindowPainted())),
    );
  }, []);

  // Escape goes back from anywhere. The mouse back button and Alt+Left send it too.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      // An open dialog handles its own Escape.
      if (document.querySelector('.modal, [aria-modal="true"], dialog[open]')) return;
      const focused = document.activeElement;
      // Escape in a text box or menu first just leaves it. The back button
      // (not a real key press) leaves it and goes back in one.
      if (focused instanceof HTMLInputElement || focused instanceof HTMLSelectElement) {
        focused.blur();
        if (e.isTrusted) return;
      }
      // A selection is cleared before leaving the page.
      if (document.querySelector(".sel-bar")) return;
      goBack();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goBack]);

  // Always fetch with the newest query and folder, and ignore out-of-date responses.
  const filtering = filters.games.length > 0 || filters.tags.length > 0 || filters.favoritesOnly;
  const wanted = { query, currentDir, layout, filtering };
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;
  const requestId = useRef(0);

  const refresh = useCallback(() => {
    const { query, currentDir, layout, filtering } = wantedRef.current;
    if (currentDir === null) return;
    const id = ++requestId.current;
    const release = holdTransition();
    // Searching and filtering look through subfolders as well; browsing shows one folder at a time.
    const searching = query.search.trim() !== "";
    const all = layout === "all";
    Promise.all([listClips(query, currentDir, searching || filtering || all, true), all ? Promise.resolve([]) : listFolders(currentDir, true)])
      .then(([clips, folders]) => {
        if (id !== requestId.current) return;
        setClips(clips);
        setFolders(folders);
      })
      .catch((e) => {
        if (id === requestId.current) setError(errorMessage(e));
      })
      .finally(() => {
        release();
        if (id === requestId.current) setLoading(false);
      });
    setLoading(true);
  }, []);

  // A changed run can change the tags of other clips of its level.
  useEffect(() => {
    const onTags = () => refresh();
    window.addEventListener("tags-changed", onTags);
    return () => window.removeEventListener("tags-changed", onTags);
  }, [refresh]);

  // Startup: settings, FFmpeg check, first page of clips.
  useEffect(() => {
    getSettings()
      .then((s) => {
        setSettings(s);
        if (s.scanning) setProgress({ done: 0, total: 0 });
      })
      .catch((e) => setError(errorMessage(e)));
    checkTools()
      .then(setTools)
      .catch((e) => setToolError(errorMessage(e)));
  }, []);

  // Re-query shortly after the search box, sort, direction or folder changes.
  useEffect(() => {
    // Held from now, so a page transition waits through the delay too.
    const release = holdTransition();
    const timer = setTimeout(() => {
      refresh(); // takes its own hold before this one is released
      release();
    }, 150);
    return () => {
      clearTimeout(timer);
      release();
    };
  }, [query, currentDir, layout, filtering, refresh]);

  // A new install opens setup by itself, until it is finished or skipped.
  // Someone who saw the old first-run guide is never taken through it.
  useEffect(() => {
    void setupState()
      .then((s) => {
        if (s.finished || s.skipped) return;
        if (localStorage.getItem("guideSeen")) return saveSetup({ ...s, finished: true });
        go({ view: "setup", folder: null, clipId: null });
      })
      .catch(() => {});
    const open = (e: Event) => {
      const step = (e as CustomEvent<string | undefined>).detail ?? "welcome";
      void setupState()
        .then((s) => saveSetup({ ...s, step, skipped: false }))
        .then(() => go({ view: "setup", folder: null, clipId: null }))
        .catch((e) => setError(errorMessage(e)));
    };
    window.addEventListener("open-setup", open);
    return () => window.removeEventListener("open-setup", open);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Coming back to the library (from cleanup, say) shows what is really there now.
  useEffect(() => {
    if (view === "library") refresh();
  }, [view, refresh]);

  // Follow background scans.
  useEffect(() => {
    let lastRefresh = 0;
    const unlistenProgress = onScanProgress((p) => {
      setProgress(p);
      const now = Date.now();
      if (now - lastRefresh > REFRESH_DURING_SCAN_MS) {
        lastRefresh = now;
        refresh();
      }
    });
    const unlistenFinished = onScanFinished((finished) => {
      setProgress(null);
      if (finished.summary) setLastScan(finished.summary);
      if (finished.error) setError(finished.error);
      refresh();
    });
    // New clips picked up while the app is running.
    // A renamed folder reports each clip: reload once for the lot.
    let reload: number | undefined;
    const unlistenLive = onLiveEvent((event) => {
      if (event.kind === "moved") {
        window.clearTimeout(reload);
        reload = window.setTimeout(refresh, 300);
      } else if (event.kind === "added") refresh();
      else setError(`${event.path}: ${event.reason}`);
    });
    return () => {
      unlistenProgress.then((off) => off());
      unlistenFinished.then((off) => off());
      unlistenLive.then((off) => off());
      window.clearTimeout(reload);
    };
  }, [refresh]);

  // Closing the window only hides it; make sure nothing keeps playing.
  useEffect(() => {
    const unlisten = onWindowHidden(() => {
      if (clipIsOpen.current) goBack();
      else mpv.setPaused(true).catch(() => {}); // Cleanup plays without opening a clip
    });
    return () => void unlisten.then((off) => off());
  }, [goBack]);

  async function chooseFolder() {
    const dir = await pickFolder();
    if (!dir) return;
    try {
      setError(null);
      await setSourceDir(dir);
      setSettings((s) => s && { ...s, sourceDir: dir, scanning: true });
      setProgress({ done: 0, total: 0 });
      reset(HOME);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  async function saveSortByGame(enabled: boolean) {
    try {
      await setSortByGame(enabled);
      setSettings((s) => s && { ...s, sortByGame: enabled });
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function rescan() {
    setProgress({ done: 0, total: 0 });
    startScan().catch((e) => setError(errorMessage(e)));
  }

  const scanning = progress !== null;
  const needsFolder = settings !== null && settings.sourceDir === null;
  // The basic player is only a stop-gap for one failure; try mpv again for the next clip.
  const openClipId = openClip?.id ?? null;
  useEffect(() => setMpvProblem(null), [openClipId]);

  const inPlayer = openClip !== null && mpvProblem === null;
  // The page is see-through where mpv draws behind it.
  const showingVideo = inPlayer || (view === "cleanup" && cleanupPlaying && mpvProblem === null);
  const gdFront = view === "gd" && place.level == null;
  useEffect(() => {
    if (gdFront) forgetBackdrop();
  }, [gdFront]);

  if (obs.starting && view !== "setup" && settings?.sourceDir !== null && !error) {
    const connected = obs.status?.state === "connected";
    return (
      <div className="shell startup">
        <TitleBar />
        <main>
          <div className="startup-inner">
            <img src="/icon.png" alt="" width="48" height="48" />
            <h1>New Best</h1>
            <p role="status">{!obs.managed ? "Opening library…" : connected ? "Starting replay buffer…" : "Connecting to OBS…"}</p>
            <div className="startup-steps" aria-hidden="true">
              <span className={settings ? "done" : ""} />
              <span className={connected ? "done" : ""} />
              <span />
            </div>
            <button className="link" onClick={obs.skip}>Open library now</button>
          </div>
        </main>
      </div>
    );
  }

  // OBS and anything going on, in the window's title bar.
  const status = (
    <>
      {scanning && (
        <div className="scan">
          <div>Scanning{progress.total > 0 ? ` ${progress.done} / ${progress.total}` : "…"}</div>
          <progress value={progress.done} max={Math.max(progress.total, 1)} />
        </div>
      )}
      {toolError && <div className="bad small">FFmpeg not found</div>}
      {view !== "setup" && <ObsStatusPanel status={obs.status} problem={obs.problem} onError={setError} onSettings={() => {
        setSettingsPage("recording");
        openView("settings");
      }} />}
    </>
  );

  return (
    <GameIconProvider>
    <>
    <NoticeProvider>
      <GdAutoclipNotes />
    <GdCelebration onShowList={() => openGdPage(null)} />
    <GdOpenFromGame onOpen={openFromGame} />
    {premium && <premium.Background theme={theme} motion={motion} paused={inPlayer || cleanupPlaying} quality={fxQuality} onSlow={setFxQuality} />}
    <MenuProvider>
    <div className="shell">
    <TitleBar onClose={inPlayer ? goBack : undefined}>{status}</TitleBar>
    <div className="app">
      {view !== "setup" && <SideRail view={view} theme={theme} onThemeChange={setTheme} onProgress={() => go(GD_HOME)} onClips={() => go(HOME)} onOpen={openView} />}

      <main className={showingVideo ? "content player-open" : "content"}>
        {/* The Geometry Dash front pages have no shapes, so their pictures stand alone. */}
        {!showingVideo && (gdFront || view === "setup" ? null : <Backdrop level={view === "gd" ? String(place.level) : ""} />)}
        {error && (
          <div className="banner">
            <span>{error}</span>
            <button onClick={() => setError(null)}>Dismiss</button>
          </div>
        )}

        {inPlayer && (
          <PlayerView
            clip={openClip}
            onChange={updateClip}
            onExported={(made) => {
              seenClips.current.set(made.id, made);
              refresh();
            }}
            onOpenClip={showClip}
            onDeleted={(gone) => {
              // Carry on with the next clip in the list, or the previous one, or go back to the library.
              const list = shownOrder.current;
              const at = list.findIndex((c) => c.id === gone.id);
              const next = list[at + 1] ?? list[at - 1];
              // It stays known until the next page is up: forgetting it now would close the
              // player for a moment, and the list behind would hand back the order with it in.
              shownOrder.current = list.filter((c) => c.id !== gone.id);
              refresh();
              if (next && next.id !== gone.id) showClip(next);
              else goBack();
            }}
            onPrev={neighbour(-1)}
            onNext={neighbour(1)}
            onClose={goBack}
            onUnavailable={setMpvProblem}
          />
        )}

        {!inPlayer && view === "library" && needsFolder && (
          <div className="empty">
            <h1>Choose your clips folder</h1>
            <p>Pick the folder OBS saves replays to. Nothing is moved, copied or changed.</p>
            <button className="primary" onClick={chooseFolder}>
              Choose folder
            </button>
          </div>
        )}

        {!inPlayer && view === "library" && !needsFolder && (
          <Library
            clips={clips}
            folders={folders}
            rootDir={rootDir ?? ""}
            currentDir={currentDir ?? ""}
            query={query}
            onQueryChange={setQuery}
            onOpen={showClip}
            onClipChange={updateClip}
            layout={layout}
            onLayoutChange={setLayout}
            filters={filters}
            onFiltersChange={setFilters}
            onOrder={(list) => (shownOrder.current = list)}
            onRefresh={refresh}
            loading={loading}
            focusClipId={lastViewed.current}
            onFocused={() => (lastViewed.current = null)}
            onOpenFolder={(path) =>
              go({ view: "library", folder: path === rootDir ? null : path, clipId: null })
            }
          />
        )}

        {!inPlayer && view === "gd" && place.level === "import" && <GdImport onDone={() => openGdPage(null)} />}
        {!inPlayer && view === "gd" && place.level !== "import" && (
          <GdView
            fromGame={fromGame && fromGame.levelId === place.level ? fromGame : null}
            page={place.level ?? null}
            onOpenPage={openGdPage}
            onOpenClip={showClip}
            onOrder={setShownOrder}
            rootDir={rootDir ?? ""}
            onClipChange={updateClip}
          />
        )}

        {!inPlayer && view === "setup" && (
          <SetupView
            obsStatus={obs.status}
            onClose={(review) => {
              // The folder may have been chosen during setup.
              void getSettings().then(setSettings).catch(() => {});
              go(review ? { ...GD_HOME, level: "import" } : GD_HOME);
            }}
          />
        )}

        {!inPlayer && view === "guide" && <GuideView
            obsStatus={obs.status}
            folderChosen={!!settings?.sourceDir}
            onTracker={() => go(GD_HOME)}
            onClips={() => go(HOME)}
            onSettings={(page) => {
              setSettingsPage(page);
              openView("settings");
            }}
          />}

        {!inPlayer && view === "storage" && (
          <StorageView
            onOpenClip={showClip}
            onReview={(days) => {
              try {
                localStorage.setItem("cleanupAge", String(days));
              } catch {
                /* not saved */
              }
              go({ view: "cleanup", folder: place.folder, clipId: null });
            }}
          />
        )}

        {view === "cleanup" && <CleanupView onUnavailable={setMpvProblem} onLeave={goBack} onPlayingChange={setCleanupPlaying} />}

        {!inPlayer && view === "settings" && (
          <SettingsView
            settings={settings}
            tools={tools}
            toolError={toolError}
            lastScan={lastScan}
            scanning={scanning}
            onChooseFolder={chooseFolder}
            onRescan={rescan}
            onSortByGameChange={saveSortByGame}
            onGamesChanged={refresh}
            page={settingsPage}
            onPageChange={setSettingsPage}
            font={font}
            onFontChange={setFont}
            motion={motion}
            onMotionChange={setMotion}
            fxQuality={fxQuality}
            onFxQualityChange={setFxQuality}
            theme={theme}
            onThemeChange={setTheme}
            uiScale={uiScale}
            onUiScaleChange={setUiScale}
          />
        )}
      </main>

      {openClip && mpvProblem !== null && (
        <ClipPreview clip={openClip} reason={mpvProblem} onClose={goBack} />
      )}

    </div>
    </div>
    </MenuProvider>
    </NoticeProvider>
    </>
    </GameIconProvider>
  );
}
