// First-time setup: a rail of steps down the left, one step on the right.
// Where it stands is saved as it goes, so closing it resumes at the same step.

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  errorMessage,
  gdImportTracker,
  gdOverview,
  gdTrackerStatus,
  getObsSettings,
  installOwnObs,
  launchObs,
  listClips,
  ownObsDownload,
  ownObsStatus,
  pickFolder,
  pickGameExe,
  revealInFolder,
  saveSetup,
  setObsSettings,
  applyObsSetup,
  setupChooseGame,
  setupFixBlack,
  setupFolders,
  setupGame,
  setupGetGeode,
  setupImportLevels,
  setupInstallWhenClosed,
  setupLatestRun,
  setupLevels,
  setupOpenGame,
  setupRecording,
  setupSignals,
  setupStartRecorder,
  setupState,
  setupTestClip,
  setupUseFolder,
  gdInstallMod,
  type ClipsStep,
  type Include,
  type Monitor,
  type ObsStatus,
  type SavedProgress,
  type SetupState,
} from "./api";
import { APP_NAME } from "./appName";

const STEPS = [
  ["welcome", "Welcome"],
  ["game", "Geometry Dash"],
  ["levels", "Your levels"],
  ["clips", "Clips"],
  ["recording", "Recording"],
  ["mod", "Mod"],
  ["connect", "Connect"],
  ["tour", "In game"],
  ["test", "Test"],
  ["done", "Done"],
] as const;
type Step = (typeof STEPS)[number][0];

const stepsFor = (trackOnly: boolean) => STEPS.filter(([id]) => !(trackOnly && (id === "clips" || id === "recording")));

/** The steps still to do, for the "Finish setup" card. */
export const stepsLeft = (s: SetupState) =>
  stepsFor(s.trackOnly).filter(([id]) => id !== "welcome" && id !== "done" && !s.done.includes(id));

type Props = {
  obsStatus: ObsStatus | null;
  /** Leave setup: for the tracker, or to link the clips that were found. */
  onClose: (review: boolean) => void;
};

/** What a step needs to run when Continue is pressed. */
type Leave = () => Promise<void> | void;
type StepProps = { onLeave: (leave: Leave) => void };

export function SetupView({ obsStatus, onClose }: Props) {
  const [state, setState] = useState<SetupState | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const leave = useRef<Leave>(() => {});

  useEffect(() => {
    setupState().then(setState).catch((e) => setProblem(errorMessage(e)));
  }, []);

  if (!state) return <div className="setup">{problem && <p className="bad">{problem}</p>}</div>;

  const steps = stepsFor(state.trackOnly);
  const found = steps.findIndex(([id]) => id === state.step);
  const at = found < 0 ? 0 : found;
  const step: Step = steps[at][0];

  function keep(next: SetupState) {
    setState(next);
    void saveSetup(next).catch((e) => setProblem(errorMessage(e)));
  }

  function show(id: string, changes: Partial<SetupState> = {}) {
    leave.current = () => {};
    setProblem(null);
    keep({ ...state!, ...changes, step: id });
  }

  async function next() {
    setBusy(true);
    setProblem(null);
    try {
      await leave.current();
      const done = state!.done.includes(step) ? state!.done : [...state!.done, step];
      const id = steps[at + 1][0];
      show(id, { done, finished: state!.finished || id === "done", skipped: false });
    } catch (e) {
      setProblem(errorMessage(e));
    }
    setBusy(false);
  }

  const onLeave = (run: Leave) => (leave.current = run);

  return (
    <div className="setup">
      <nav className="setup-rail" aria-label="Setup steps">
        {steps.map(([id, label], i) => (
          <button key={id} className={id === step ? "on" : ""} aria-current={id === step ? "step" : undefined} onClick={() => show(id)} disabled={busy || (i > at && !state.done.includes(id))}>
            <i aria-hidden="true">{state.done.includes(id) ? "\u2713" : "\u00b7"}</i>
            {label}
          </button>
        ))}
      </nav>
      <div className="setup-pane">
        <div className="setup-content" key={step}>
          {step === "welcome" && <Welcome trackOnly={state.trackOnly} onPick={(trackOnly) => keep({ ...state, trackOnly })} />}
          {step === "game" && <Game />}
          {step === "levels" && <Levels onLeave={onLeave} />}
          {step === "clips" && <Clips onLeave={onLeave} />}
          {step === "recording" && <Recording obsStatus={obsStatus} onLeave={onLeave} />}
          {step === "mod" && <Mod />}
          {step === "connect" && <Connect />}
          {step === "tour" && <Tour />}
          {step === "test" && <Test obsStatus={obsStatus} trackOnly={state.trackOnly} />}
          {step === "done" && <Done trackOnly={state.trackOnly} onReview={() => onClose(true)} />}
          {problem && <p className="bad">{problem}</p>}
        </div>
        <div className="setup-foot">
          {at > 0 && step !== "done" && (
            <button className="setup-quiet" onClick={() => show(steps[at - 1][0])} disabled={busy}>
              Back
            </button>
          )}
          {step !== "done" && (
            <button
              className="setup-quiet"
              disabled={busy}
              onClick={() => {
                keep({ ...state, skipped: true });
                onClose(false);
              }}
            >
              Skip setup
            </button>
          )}
          <span className="setup-space">{step !== "recording" && <DownloadLine />}</span>
          <button className="primary" onClick={step === "done" ? () => onClose(false) : next} disabled={busy}>
            {busy ? "Working\u2026" : step === "welcome" ? "Start" : step === "done" ? "Open Tracker" : "Continue"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <>
      <h1>{title}</h1>
      <p className="muted setup-sub">{children}</p>
    </>
  );
}

function Card({ title, sub, tone, children }: { title: ReactNode; sub?: ReactNode; tone?: "ok" | "note" | "err"; children?: ReactNode }) {
  return (
    <div className={tone ? `setup-card ${tone}` : "setup-card"}>
      <div>
        {title}
        {sub && <small>{sub}</small>}
      </div>
      {children}
    </div>
  );
}

function Pick({ title, sub, checked, radio, onChange, children }: { title: ReactNode; sub?: ReactNode; checked: boolean; radio?: string; onChange: (on: boolean) => void; children?: ReactNode }) {
  return (
    <label className="setup-card">
      <input type={radio ? "radio" : "checkbox"} name={radio} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <div>
        {title}
        {sub && <small>{sub}</small>}
      </div>
      {children}
    </label>
  );
}

/** Ask again every `ms` while the step is open. */
function usePoll<T>(ask: () => Promise<T>, ms: number): [T | null, () => void] {
  const [value, setValue] = useState<T | null>(null);
  const look = useRef(() => {});
  look.current = () => void ask().then(setValue).catch(() => {});
  useEffect(() => {
    look.current();
    const timer = setInterval(() => look.current(), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return [value, () => look.current()];
}

const mb = (bytes: number) => Math.round(bytes / 1e6);

/** The recorder's download carries on whichever step is open. */
function DownloadLine() {
  const [download] = usePoll(ownObsDownload, 1000);
  if (download?.error) return <span className="bad small">Recorder download failed</span>;
  return download?.busy ? <span className="muted small">Downloading recorder: {mb(download.bytes)} MB</span> : null;
}

function Welcome({ trackOnly, onPick }: { trackOnly: boolean; onPick: (trackOnly: boolean) => void }) {
  return (
    <>
      <Heading title={`Welcome to ${APP_NAME}`}>Tracks your Geometry Dash progress and saves your best runs.</Heading>
      <Pick radio="mode" title="Track and clip" sub="About 3 minutes, one 236 MB download" checked={!trackOnly} onChange={() => onPick(false)} />
      <Pick radio="mode" title="Just track" sub="No recording. Add it any time." checked={trackOnly} onChange={() => onPick(true)} />
    </>
  );
}

function Game() {
  const [game, look] = usePoll(setupGame, 4000);
  const [problem, setProblem] = useState<string | null>(null);
  async function choose() {
    const exe = await pickGameExe();
    if (!exe) return;
    setProblem(null);
    await setupChooseGame(exe).catch((e) => setProblem(errorMessage(e)));
    look();
  }
  if (!game) return <Heading title="Looking for Geometry Dash" />;
  return (
    <>
      {game.path ? (
        <>
          <Heading title="Found Geometry Dash" />
          <Card tone="ok" title="Geometry Dash" sub={game.path.replace(/\//g, "\\")}>
            <button onClick={choose}>Change</button>
          </Card>
        </>
      ) : (
        <>
          <Heading title="Where is Geometry Dash?">Not found in your Steam libraries.</Heading>
          <Card tone="note" title="Not installed, or not from Steam" sub="Choose GeometryDash.exe, or continue and add levels by hand.">
            <button className="primary" onClick={choose}>
              Choose
            </button>
          </Card>
        </>
      )}
      {problem && <p className="bad">{problem}</p>}
    </>
  );
}

function Levels({ onLeave }: StepProps) {
  const [levels, setLevels] = useState<SavedProgress[] | null>(null);
  const [off, setOff] = useState<ReadonlySet<number>>(new Set());
  const [open, setOpen] = useState<"beaten" | "progress" | null>(null);
  const [tracker, setTracker] = useState(false);
  const [useTracker, setUseTracker] = useState(true);

  useEffect(() => {
    setupLevels().then(setLevels).catch(() => setLevels([]));
    gdTrackerStatus()
      .then((t) => setTracker(!!t.found && t.imported.levels === 0))
      .catch(() => {});
  }, []);

  onLeave(async () => {
    const wanted = (levels ?? []).filter((l) => !off.has(l.level.levelId));
    if (wanted.length) await setupImportLevels(wanted);
    if (tracker && useTracker) await gdImportTracker();
  });

  if (!levels) return <Heading title="Reading your game save" />;
  const groups = [
    { key: "beaten" as const, title: "beaten levels", list: levels.filter((l) => l.best === 100) },
    { key: "progress" as const, title: "levels in progress", list: levels.filter((l) => l.best < 100) },
  ].filter((g) => g.list.length > 0);
  const toggle = (ids: number[], on: boolean) => {
    const next = new Set(off);
    ids.forEach((id) => (on ? next.delete(id) : next.add(id)));
    setOff(next);
  };

  return (
    <>
      {groups.length > 0 ? (
        <Heading title="Bring your levels">Read from your game save. Untick any you don't want.</Heading>
      ) : (
        <>
          <Heading title="Your levels">Nothing new to bring over.</Heading>
          <Card title="Your runs show up by themselves" sub="Play any level and it appears." />
        </>
      )}
      {groups.map(({ key, title, list }) => {
        const ids = list.map((l) => l.level.levelId);
        const ticked = ids.filter((id) => !off.has(id)).length;
        return (
          <div key={key}>
            <Pick title={`${ticked} ${title}`} checked={ticked > 0} onChange={(on) => toggle(ids, on)}>
              <button onClick={(e) => (e.preventDefault(), setOpen(open === key ? null : key))}>{open === key ? "Hide" : "List"}</button>
            </Pick>
            {open === key && (
              <div className="setup-list">
                {list.map(({ level, best }) => (
                  <label key={level.levelId}>
                    <input type="checkbox" checked={!off.has(level.levelId)} onChange={(e) => toggle([level.levelId], e.target.checked)} />
                    <span>{level.name}</span>
                    <span className="muted small">{best}%</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        );
      })}
      {tracker && <Pick title="Death Tracker history found" sub="Adds your past deaths per level" checked={useTracker} onChange={setUseTracker} />}
    </>
  );
}

const gb = (bytes: number) => Math.floor(bytes / 1e9);

function Clips({ onLeave }: StepProps) {
  const [folder, setFolder] = useState<string | null>(null);
  const [info, setInfo] = useState<ClipsStep | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [added, setAdded] = useState<Include[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setInfo(null);
    setupFolders(folder)
      .then((found) => {
        if (!current) return;
        setInfo(found);
        const before = found.included.map((i) => i.path);
        setTicked(new Set(before.length ? before : found.found.filter((f) => f.geometryDash).map((f) => f.path)));
        setAdded(found.included.filter((i) => !found.found.some((f) => f.path === i.path)));
      })
      .catch((e) => current && setProblem(errorMessage(e)));
    return () => {
      current = false;
    };
  }, [folder]);

  onLeave(async () => {
    if (!info) throw new Error("Still looking through your folders.");
    const include = [...info.found, ...added].filter((f) => ticked.has(f.path)).map(({ path, looseOnly }) => ({ path, looseOnly }));
    await setupUseFolder(info.folder, include);
  });

  const tick = (path: string, on: boolean) => {
    const next = new Set(ticked);
    if (on) next.add(path);
    else next.delete(path);
    setTicked(next);
  };
  const pickClips = async () => {
    const picked = await pickFolder(info?.folder);
    if (picked) setFolder(picked);
  };
  async function addAnother() {
    const path = await pickFolder();
    if (!path || info?.found.some((f) => f.path === path)) return path && tick(path, true);
    setAdded([...added.filter((a) => a.path !== path), { path, looseOnly: false }]);
    tick(path, true);
  }

  if (!info) return problem ? <p className="bad">{problem}</p> : <Heading title="Looking for videos" />;
  const low = info.freeBytes !== null && info.freeBytes < 10e9;
  return (
    <>
      <Heading title="Your clips">Old videos stay where they are.</Heading>
      <Card tone="ok" title={<>New clips: {info.folder}</>} sub={info.freeBytes === null ? null : `${gb(info.freeBytes)} GB free`}>
        <button onClick={pickClips}>Change</button>
      </Card>
      {info.oneDrive && (
        <Card tone="note" title="This folder is in OneDrive" sub="Online-only files are left alone. A local folder avoids uploading every clip.">
          {info.localFolder && <button onClick={() => setFolder(info.localFolder)}>Use local folder</button>}
        </Card>
      )}
      {low && (
        <Card tone="note" title="Not much space" sub="Clips take about 100 MB a minute.">
          <button onClick={pickClips}>Another drive</button>
        </Card>
      )}
      {info.found.map((f) => (
        <Pick key={f.path} title={f.name} sub={f.videos === 1 ? "1 video" : `${f.videos} videos`} checked={ticked.has(f.path)} onChange={(on) => tick(f.path, on)} />
      ))}
      {added.map((a) => (
        <Pick key={a.path} title={a.path} checked={ticked.has(a.path)} onChange={(on) => tick(a.path, on)} />
      ))}
      <button onClick={addAnother}>Add another folder</button>
      <p className="muted small">Videos stay where they are. New ones in these folders show up the next time the library is scanned.</p>
    </>
  );
}

function Recording({ obsStatus, onLeave }: StepProps & { obsStatus: ObsStatus | null }) {
  const [choice, setChoice] = useState<"own" | "mine">("own");
  const [ready, setReady] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [pc, setPc] = useState<{ monitors: Monitor[]; softwareEncoder: boolean } | null>(null);
  const [screen, setScreen] = useState<string | undefined>();
  const [port, setPort] = useState(4455);
  const [password, setPassword] = useState("");
  const [changes, setChanges] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [download] = usePoll(ownObsDownload, 700);
  const connected = obsStatus?.state === "connected";

  useEffect(() => {
    Promise.all([getObsSettings(), ownObsStatus(), setupRecording(), setupState()])
      .then(([s, own, info, saved]) => {
        // New Best's own recorder unless they already picked theirs.
        setChoice(s.own || (saved.fresh && !saved.obsChosen) ? "own" : "mine");
        setReady(true);
        setInstalled(own.installed);
        setPort(s.port);
        setPassword(s.password);
        setPc(info);
      })
      .catch((e) => setProblem(errorMessage(e)));
  }, []);

  async function useOwn() {
    const settings = await getObsSettings();
    if (installed) {
      await setObsSettings({ ...settings, own: true });
      await launchObs().catch(() => {});
    } else {
      // Not waited for: it carries on while setup does.
      void installOwnObs(screen ?? pc?.monitors[0]?.id).catch(() => {});
    }
  }
  onLeave(async () => {
    if (!ready) return;
    if (choice === "own") await useOwn();
    else await setObsSettings({ ...(await getObsSettings()), own: false });
  });

  async function connect() {
    setProblem(null);
    try {
      await setObsSettings({ ...(await getObsSettings()), port, password, own: false });
      await launchObs().catch(() => {});
    } catch (e) {
      setProblem(errorMessage(e));
    }
  }
  async function apply() {
    setProblem(null);
    try {
      const report = await applyObsSetup(60, true);
      setChanges([...(report.changes.length ? report.changes : ["Everything was already there."]), ...report.notes]);
    } catch (e) {
      setProblem(errorMessage(e));
    }
  }

  return (
    <>
      <Heading title="Recording">Saves a clip when you want one, or by itself when you beat a level.</Heading>
      <Pick radio="rec" title={<>{APP_NAME}'s recorder <span className="good">· Recommended</span></>} sub="Separate from any OBS you have" checked={choice === "own"} onChange={() => setChoice("own")} />
      <Pick radio="rec" title="My own OBS" sub="For people who stream or record already" checked={choice === "mine"} onChange={() => setChoice("mine")} />
      {choice === "own" ? (
        <>
          {download?.busy && <Card title={`Downloading: ${mb(download.bytes)} of 236 MB`} sub="Keeps going while you continue." />}
          {download?.error && (
            <Card tone="err" title="Download failed" sub={download.error}>
              <button className="primary" onClick={() => void installOwnObs(screen ?? pc?.monitors[0]?.id).catch(() => {})}>
                Retry
              </button>
            </Card>
          )}
          {!installed && pc && pc.monitors.length > 1 && (
            <Card tone="note" title="Which screen is the game on?">
              <div className="setup-buttons">
                {pc.monitors.map((m, i) => (
                  <button key={m.id} className={(screen ?? pc.monitors[0].id) === m.id ? "on" : ""} aria-pressed={(screen ?? pc.monitors[0].id) === m.id} onClick={() => setScreen(m.id)}>
                    {i + 1} · {m.width}×{m.height}
                  </button>
                ))}
              </div>
            </Card>
          )}
          {pc?.softwareEncoder && <Card tone="note" title="No video encoder on your graphics card" sub="Recording may make the game stutter. It starts at 720p; Just track (first step) records nothing." />}
          {installed && <Card tone="ok" title="Recorder ready" />}
        </>
      ) : (
        <>
          <Card title={`${APP_NAME} adds only what is missing`} sub="Replay buffer, Alt+S to save, game capture and desktop sound. Clips and recordings save to your clips folder. Nothing changes while you stream or record." />
          <p className="muted small">In OBS: Tools → WebSocket Server Settings → Enable, then copy the password from Show Connect Info.</p>
          <div className="setup-buttons">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="OBS password" aria-label="OBS WebSocket password" />
            <input className="narrow" type="number" value={port} onChange={(e) => setPort(Number(e.target.value) || 4455)} aria-label="Port" />
            <button onClick={connect}>Connect</button>
            <button className="primary" onClick={apply} disabled={!connected}>
              Apply
            </button>
          </div>
          <p className={connected ? "good small" : "muted small"}>{connected ? "Connected to OBS." : "Not connected yet."}</p>
          {changes?.map((c) => (
            <p key={c} className="small">
              {c}
            </p>
          ))}
        </>
      )}
      {problem && <p className="bad">{problem}</p>}
    </>
  );
}

function Mod() {
  const [game, look] = usePoll(setupGame, 2000);
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  function install() {
    setProblem(null);
    gdInstallMod()
      .then(look)
      .catch(async (e) => {
        // The game is open: install once they close it, never close it for them.
        if ((await setupSignals()).running) {
          await setupInstallWhenClosed();
          setWaiting(true);
        } else setProblem(errorMessage(e));
      });
  }

  const state = game?.mod;
  return (
    <>
      <Heading title="Connect the game" />
      {state === "noGame" && <Card tone="note" title="Geometry Dash wasn't found" sub="Choose it in the Geometry Dash step, or continue without it." />}
      {state === "noGeode" && (
        <Card tone="note" title="Geode is needed first" sub="It loads mods into the game. This screen checks again by itself.">
          <button className="primary" onClick={() => void setupGetGeode()}>
            Get Geode
          </button>
        </Card>
      )}
      {(state === "missing" || state === "different") &&
        (waiting ? (
          <Card tone="note" title="Geometry Dash is open" sub={`It installs when you close it. ${APP_NAME} won't close it for you.`}>
            <span className="muted">Waiting</span>
          </Card>
        ) : (
          <Card title={`${APP_NAME} mod`} sub="Counts your runs. Nothing shows while you play.">
            <button className="primary" onClick={install}>
              {state === "different" ? "Update" : "Install"}
            </button>
          </Card>
        ))}
      {state === "installed" && <Card tone="ok" title="Mod installed" />}
      {state === "notBundled" && <Card tone="note" title="This build doesn't include the mod" />}
      {(problem ?? game?.error) && <p className="bad">{problem ?? game?.error}</p>}
    </>
  );
}

const TOO_LONG_MS = 60_000;
/** How recent a word from an open game counts. */
const RECENT_MS = 10 * 60_000;

function Connect() {
  const [since, setSince] = useState(() => Date.now());
  const [signals] = usePoll(setupSignals, 2000);
  const [game] = usePoll(setupGame, 5000);
  const [problem, setProblem] = useState<string | null>(null);
  const heard = signals?.heardMs ?? 0;
  // Only a fresh word counts: an old file doesn't mean the mod is there now.
  const connected = heard >= since || (!!signals?.running && heard > Date.now() - RECENT_MS && game?.mod === "installed");
  const late = !connected && Date.now() - since > TOO_LONG_MS;
  const geode = !!signals?.geodeMs && signals.geodeMs > Date.now() - RECENT_MS;

  return (
    <>
      <Heading title="Open Geometry Dash">Stop on the main menu.</Heading>
      {connected ? (
        <Card tone="ok" title="Connected" sub="Heard from the game just now" />
      ) : (
        <Card title={signals?.running ? "Waiting for the mod" : "Waiting for the game"}>
          {!signals?.running && (
            <button className="primary" onClick={() => setupOpenGame().then(() => setSince(Date.now())).catch((e) => setProblem(errorMessage(e)))}>
              Open Geometry Dash
            </button>
          )}
        </Card>
      )}
      {late && (
        <>
          <Card tone={game?.mod === "installed" ? "ok" : "err"} title={game?.mod === "installed" ? "Mod installed" : "Mod not installed: go back a step"} />
          <Card tone={signals?.running ? "ok" : "err"} title={signals?.running ? "Game open" : "Game not open"} />
          <Card tone={geode ? "ok" : "err"} title={geode ? "Geode loaded" : "Geode not seen"} />
          <Card tone="err" title="No word from the mod" sub="Update Geode and Geometry Dash: open the game, let Geode update, close it and open it again.">
            <button onClick={() => setSince(Date.now())}>Retry</button>
          </Card>
        </>
      )}
      {problem && <p className="bad">{problem}</p>}
    </>
  );
}

function Tour() {
  return (
    <>
      <Heading title="In the game">A short tour is waiting on Geometry Dash's main menu.</Heading>
      <Card title="Start positions" sub="Q and E switch between them. Hold V to mark a favorite, C jumps to it." />
      <Card title="Capture" sub="Saves your last run as a clip, from the pause and end screens." />
      <Card title="Level page" sub={`The ${APP_NAME} button on a level opens it here.`} />
    </>
  );
}

type Clip = { state: "waiting" | "saving" | "noclip" } | { state: "ok" | "black"; path: string };

function Test({ obsStatus, trackOnly }: { obsStatus: ObsStatus | null; trackOnly: boolean }) {
  const [since] = useState(() => Date.now());
  const [run] = usePoll(() => setupLatestRun(since), 2000);
  const [clip, setClip] = useState<Clip>({ state: "waiting" });
  const [problem, setProblem] = useState<string | null>(null);
  const ready = obsStatus?.state === "connected" && obsStatus.replayBufferActive;

  // Once a run is in and the recorder is ready, one clip is saved and looked at.
  const save = !trackOnly && !!run && ready && clip.state === "waiting";
  useEffect(() => {
    if (!save) return;
    // A moment, so a recorder just started has something to save.
    const timer = setTimeout(() => {
      setClip({ state: "saving" });
      setupTestClip()
        .then((c) => setClip(c ? { state: c.black ? "black" : "ok", path: c.path } : { state: "noclip" }))
        .catch((e) => (setProblem(errorMessage(e)), setClip({ state: "noclip" })));
    }, 3000);
    return () => clearTimeout(timer);
  }, [save]);

  const retry = (fix: () => Promise<void>) => {
    setProblem(null);
    fix()
      .then(() => setClip({ state: "waiting" }))
      .catch((e) => setProblem(errorMessage(e)));
  };

  return (
    <>
      <Heading title="Try it">Play any level for a few seconds, then die.</Heading>
      {run ? <Card tone="ok" title="Run tracked" sub={`${run.name} · ${run.percent}%`} /> : <Card title="Waiting for a run" />}
      {!trackOnly && run && clip.state === "waiting" && !ready && (
        <Card title="Waiting for the recorder" sub="It may still be downloading.">
          <button onClick={() => retry(setupStartRecorder)}>Start it</button>
        </Card>
      )}
      {clip.state === "saving" && <Card title="Saving a test clip" />}
      {clip.state === "ok" && (
        <Card tone="ok" title="Test clip saved" sub="The picture is there">
          <button onClick={() => revealInFolder(clip.path).catch((e) => setProblem(errorMessage(e)))}>Show</button>
        </Card>
      )}
      {clip.state === "black" && (
        <Card tone="err" title="The clip is black" sub="Recording the screen instead usually fixes it.">
          <button className="primary" onClick={() => retry(setupFixBlack)}>
            Fix and retry
          </button>
        </Card>
      )}
      {clip.state === "noclip" && (
        <Card tone="err" title="No clip arrived" sub="The recorder may not be running.">
          <button className="primary" onClick={() => retry(setupStartRecorder)}>
            Start and retry
          </button>
        </Card>
      )}
      {problem && <p className="bad">{problem}</p>}
    </>
  );
}

function Done({ trackOnly, onReview }: { trackOnly: boolean; onReview: () => void }) {
  const [found, setFound] = useState<{ clips: number; levels: number; waiting: number } | null>(null);
  const [run] = usePoll(() => setupLatestRun(0), 5000);
  useEffect(() => {
    const load = async () => {
      const [overview, game] = await Promise.all([gdOverview(), setupFolders(null)]);
      const clips = trackOnly ? [] : await listClips({ search: "", sort: "date", ascending: false }, game.folder, true, false);
      setFound({ clips: clips.length, levels: overview.levels.length, waiting: overview.unlinked });
    };
    void load().catch(() => {});
    // The scan of old videos may still be going.
    const timer = setInterval(() => void load().catch(() => {}), 4000);
    return () => clearInterval(timer);
  }, [trackOnly]);

  return (
    <>
      <Heading title="You're set" />
      {found && found.clips > 0 && (
        <div className="setup-card glow">
          <div>
            <span className="setup-big">{found.clips} clips found</span>
            {found.waiting > 0 && <small>{found.waiting} need a level</small>}
          </div>
          {found.waiting > 0 && (
            <button className="primary" onClick={onReview}>
              Review
            </button>
          )}
        </div>
      )}
      {found && found.levels > 0 && <Card title={<span className="setup-big">{found.levels} levels</span>} />}
      {run && <Card title="Latest run" sub={`${run.name} · ${run.percent}%`} />}
    </>
  );
}
