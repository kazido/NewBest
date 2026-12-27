import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  applyObsSetup,
  errorMessage,
  gdFaces,
  getAppPrefs,
  setupSignals,
  getObsSettings,
  ownObsStatus,
  showObs,
  readObsSetup,
  setObsSettings,
  setStreamShare,
  streamingInfo,
  type ObsSetup,
  type ObsSetupReport,
  type ObsStatus,
  type StreamingInfo,
  gdInstallMod,
  gdModState,
  type GdModState,
} from "./api";
import { APP_NAME } from "./appName";
import { openSetup } from "./SetupNotice";
import type { Faces } from "./GdDifficulty";
import { GuideTopics, type GuideLinks } from "./GuideTopics";
import { Select } from "./Select";

type Tab = "setup" | "how" | "stream";
const TABS: { key: Tab; label: string }[] = [
  { key: "setup", label: "Get set up" },
  { key: "how", label: "How it works" },
  { key: "stream", label: "Streaming" },
];

// Kept while the app runs, so following a link and coming back stays on the same part.
let lastTab: Tab = "setup";

type Props = GuideLinks & { obsStatus: ObsStatus | null; folderChosen: boolean };

/** First-run setup, then short visual topics about each part of the app. */
export function GuideView(props: Props) {
  const [tab, setTab] = useState<Tab>(lastTab);
  const [faces, setFaces] = useState<Faces | null>(null);
  const open = (next: Tab) => setTab((lastTab = next));
  const [hotkey, setHotkey] = useState("Alt+Z");
  useEffect(() => {
    getAppPrefs().then((p) => setHotkey(p.hotkey)).catch(() => {});
  }, []);
  // The difficulty faces from the person's own game; without them the names show.
  useEffect(() => {
    gdFaces().then(setFaces).catch(() => setFaces({}));
  }, []);
  return (
    <div className="guide">
      <h1>Welcome to {APP_NAME}</h1>
      <p className="muted">Your Geometry Dash progress, with the clips to go with it.</p>
      <div className="guide-tabs" role="tablist">
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? "on" : ""} onClick={() => open(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      {tab === "setup" && <Setup {...props} onNext={() => open("how")} />}
      {tab === "how" && <GuideTopics faces={faces} hotkey={hotkey} {...props} />}
      {tab === "stream" && <StreamGuide />}
    </div>
  );
}

function Check({ done, title, children }: { done: boolean | null; title: string; children: ReactNode }) {
  return (
    <section className="guide-check">
      <span className={done ? "guide-state done" : "guide-state"}>{done === null ? "Checking\u2026" : done ? "\u2713 Done" : "To do"}</span>
      <div>
        <h3>{title}</h3>
        {children}
      </div>
    </section>
  );
}

/** What has to be in place, and whether it is. */
function Setup({ obsStatus, folderChosen, onClips, onSettings, onNext }: Props & { onNext: () => void }) {
  // Whether the game's mod has been heard from; asked again while this is open.
  const [mod, setMod] = useState<boolean | null>(null);
  const [ownObs, setOwnObs] = useState<boolean | null>(null);
  const ready = obsStatus?.state === "connected" && obsStatus.replayBufferActive;

  useEffect(() => {
    // Heard from, and still in the game: an old file alone says nothing.
    const look = () =>
      void Promise.all([setupSignals(), gdModState()])
        .then(([s, state]) => setMod(s.heardMs !== null && (state === "installed" || state === "different" || state === "notBundled")))
        .catch(() => setMod(false));
    look();
    const timer = setInterval(look, 3000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    Promise.all([getObsSettings(), ownObsStatus()])
      .then(([s, o]) => setOwnObs(s.own && o.installed))
      .catch(() => setOwnObs(false));
  }, []);

  return (
    <div className="guide-body">
      <Check done={folderChosen} title="Choose where clips go">
        <p>Every recording is saved in this folder.</p>
        {!folderChosen && (
          <button className="link" onClick={onClips}>
            Choose a folder
          </button>
        )}
      </Check>

      <Check done={mod} title="Connect Geometry Dash">
        <p>
          {APP_NAME}'s mod adds the <strong>Capture</strong> button to the pause menu and tells the app about your runs.
        </p>
        <ModInstall seen={mod} />
        <p className="muted small">Without it you can still add levels by hand and save clips with your save key.</p>
      </Check>

      <Check done={obsStatus === null ? null : ready} title="Set up OBS for clips">
        {ownObs === null ? null : ownObs ? (
          <>
            <p>
              {APP_NAME} records with its own OBS, already set up. <kbd>Alt</kbd>+<kbd>S</kbd> saves a clip.
            </p>
            <div className="guide-row">
              {!ready && <button onClick={() => showObs().catch(() => {})}>Open OBS</button>}
              <button className="link" onClick={() => onSettings("recording")}>
                Recording settings
              </button>
            </div>
          </>
        ) : (
          <p>
            OBS is the free program that does the recording. Follow the steps below, or let {APP_NAME} set up its own copy in{" "}
            <button className="link" onClick={() => onSettings("recording")}>
              Recording settings
            </button>
            .
          </p>
        )}
      </Check>
      {ownObs === false && <ObsGuide status={obsStatus} />}

      <div className="guide-row">
        <button className="primary" onClick={onNext}>
          Next: how it works
        </button>
        <button className="link" onClick={() => openSetup()}>
          Run setup again
        </button>
      </div>
    </div>
  );
}

/** Puts the mod in the game, or says what is in the way. `seen` is whether it has been heard from. */
function ModInstall({ seen }: { seen: boolean | null }) {
  const [state, setState] = useState<GdModState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    const look = () => void gdModState().then(setState).catch(() => setState(null));
    look();
    const timer = setInterval(look, 3000);
    return () => clearInterval(timer);
  }, []);

  function install() {
    setProblem(null);
    gdInstallMod()
      .then(setState)
      .catch((e) => setProblem(errorMessage(e)));
  }

  if (state === null || state === "notBundled") return null;
  return (
    <>
      {state === "noGame" && <p>Geometry Dash wasn't found in your Steam libraries.</p>}
      {state === "noGeode" && (
        <p>
          First install <strong>Geode</strong> from <strong>geode-sdk.org</strong>. It is what loads mods into Geometry Dash.
        </p>
      )}
      {state === "missing" && (
        <div className="guide-row">
          <button onClick={install}>Install the mod</button>
        </div>
      )}
      {state === "installed" && !seen && <p className="good small">Installed. Open Geometry Dash once.</p>}
      {state === "different" && (
        <button className="link" onClick={install} title="Replaces the mod in the game with the one that came with this version">
          Update the mod
        </button>
      )}
      {problem && <p className="bad">{problem}</p>}
    </>
  );
}

function StreamGuide() {
  const [info, setInfo] = useState<StreamingInfo | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  // Asked again every two seconds: the page reports when the streaming OBS opens.
  useEffect(() => {
    const look = () =>
      void streamingInfo()
        .then((i) => {
          setInfo(i);
          setProblem(null);
        })
        .catch((e) => setProblem(errorMessage(e)));
    look();
    const timer = setInterval(look, 2000);
    return () => clearInterval(timer);
  }, []);

  function share(on: boolean) {
    setStreamShare(on)
      .then(() => setInfo((i) => i && { ...i, share: on }))
      .catch((e) => setProblem(errorMessage(e)));
  }

  if (!info) return problem ? <p className="bad">{problem}</p> : null;

  if (!info.ownObs) {
    return (
      <div className="guide-body">
        <p>
          {APP_NAME} clips with your installed OBS, so there is nothing extra to set up: press <strong>Start Streaming</strong> in OBS and keep clipping. Your clips have the same picture size and overlays as your
          stream.
        </p>
      </div>
    );
  }

  return (
    <div className="guide-body">
      <p>You can stream and clip at the same time. {APP_NAME} keeps clipping with its own OBS, and you stream with a second one.</p>
      <ol className="steps">
        <li>
          <h3>Open your streaming OBS</h3>
          <p>
            Open OBS from the Start menu (install it from <strong>obsproject.com</strong> if you don't have it). If it says OBS is already running, choose <strong>Launch Anyway</strong>.
          </p>
          {info.otherObsOpen ? <p className="good small">{APP_NAME} can see your streaming OBS is open.</p> : <p className="muted small">Not open yet.</p>}
        </li>
        <li>
          <h3>Check the picture and go live</h3>
          <p>
            Use your usual streaming scene and check the preview. If your game is black, restart the game. Then press <strong>Start Streaming</strong>.
          </p>
          <p className="muted small">Leave this OBS's replay buffer off. Your save key keeps saving clips to {APP_NAME}.</p>
        </li>
      </ol>
      <label className="guide-row">
        <input type="checkbox" checked={info.share} onChange={(e) => share(e.target.checked)} />
        <span>Let my streaming OBS capture the game (recommended)</span>
      </label>
      <p className="muted small">
        Two OBS can't both use Game Capture on one game. While your streaming OBS is open, your clips record your main screen instead, then switch back when you close it. The picture is the same when the game
        fills that screen, but anything on top of the game shows in the clip. If you untick this, use Window Capture for the game in your streaming OBS.
      </p>
      {info.gameHidden && <p className="good small">Your clips are recording the screen right now.</p>}
      {problem && <p className="bad">{problem}</p>}
    </div>
  );
}

const LENGTHS = [30, 60, 90, 120];

/** The guided setup of an OBS the person installed themselves. */
function ObsGuide({ status }: { status: ObsStatus | null }) {
  const [password, setPassword] = useState("");
  const [port, setPort] = useState(4455);
  const [seconds, setSeconds] = useState(60);
  const [current, setCurrent] = useState<ObsSetup | null>(null);
  const [report, setReport] = useState<ObsSetupReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const connected = status?.state === "connected";

  useEffect(() => {
    getObsSettings()
      .then((s) => {
        setPassword(s.password);
        setPort(s.port);
      })
      .catch(() => {});
  }, []);

  const look = useCallback(() => {
    readObsSetup()
      .then((c) => {
        setCurrent(c);
        if (c.replaySeconds > 0) setSeconds((old) => (LENGTHS.includes(c.replaySeconds) ? c.replaySeconds : old));
      })
      .catch(() => setCurrent(null));
  }, []);
  useEffect(() => {
    if (connected) look();
    else setCurrent(null);
  }, [connected, look]);

  async function connect() {
    setBusy(true);
    setProblem(null);
    try {
      const saved = await getObsSettings();
      await setObsSettings({ ...saved, port, password });
    } catch (e) {
      setProblem(errorMessage(e));
    }
    setBusy(false);
  }

  async function apply() {
    setBusy(true);
    setProblem(null);
    setReport(null);
    try {
      setReport(await applyObsSetup(seconds));
      look();
    } catch (e) {
      setProblem(errorMessage(e));
    }
    setBusy(false);
  }

  return (
    <>
      <ol className="steps">
        <li>
          <h3>Install OBS Studio</h3>
          <p>
            OBS is the free program that does the recording. Download it from <strong>obsproject.com</strong> and install it. You only do this once.
          </p>
        </li>

        <li>
          <h3>Let {APP_NAME} talk to OBS</h3>
          <p>
            In OBS, open <strong>Tools → WebSocket Server Settings</strong>. Tick <strong>Enable WebSocket server</strong>, press <strong>Show Connect Info</strong>, and copy the
            password. Paste it here.
          </p>
          <div className="guide-row">
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="OBS WebSocket password" aria-label="OBS WebSocket password" />
            <input className="narrow" type="number" value={port} onChange={(e) => setPort(Number(e.target.value) || 4455)} aria-label="Port" title="Leave this at 4455 unless you changed it in OBS" />
            <button onClick={connect} disabled={busy}>
              Connect
            </button>
            <button onClick={() => showObs().catch((e) => setProblem(errorMessage(e)))} title="Open OBS (starts it if needed)">
              Open OBS
            </button>
          </div>
          <p className={connected ? "good small" : "muted small"}>
            {status === null ? "Checking…" : status.state === "connected" ? "Connected to OBS." : `Not connected yet: ${status.reason}`}
          </p>
        </li>

        <li className={connected ? "" : "locked"}>
          <h3>Give OBS good settings</h3>
          <p>One click sets OBS up for clipping. It will:</p>
          <ul>
            <li>Turn on the replay buffer, which keeps the last moments of your game ready to save.</li>
            <li>Record at up to 1080p and 60 frames per second, which looks great and keeps clips a sensible size.</li>
            <li>Use high quality in the MKV format, which keeps clips safe even if OBS or your computer crashes.</li>
            <li>Save clips straight into your clips folder.</li>
          </ul>
          <p className="muted small">Audio tracks and the rest of OBS are left exactly as you have them.</p>
          <div className="guide-row">
            <span>Keep the last</span>
            <Select
              aria-label="Replay length"
              value={String(seconds)}
              options={LENGTHS.map((n) => ({ value: String(n), label: `${n} seconds` }))}
              onChange={(v) => setSeconds(Number(v))}
            />
            <button className="primary" onClick={apply} disabled={busy || !connected}>
              {busy ? "Working…" : "Set up OBS for me"}
            </button>
          </div>
          {current && (
            <p className="muted small">
              Right now OBS is at {current.width}×{current.height}, {current.fps} fps, replay buffer {current.replayBuffer ? `on (${current.replaySeconds} s)` : "off"}.
            </p>
          )}
          {report && (
            <div className="guide-report">
              {report.changes.length === 0 ? <p className="good">OBS already had these settings. Nothing needed changing.</p> : <p className="good">Done. Changed:</p>}
              <ul>
                {report.changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
              {report.notes.map((n) => (
                <p key={n} className="muted small">
                  {n}
                </p>
              ))}
            </div>
          )}
        </li>

        <li>
          <h3>Pick a save key</h3>
          <p>
            In OBS, open <strong>Settings → Hotkeys</strong>, find <strong>Save Replay</strong>, click its box and press the key you want, for example <kbd>Alt</kbd>+<kbd>S</kbd>. This is the key you press in
            game when something cool happens.
          </p>
        </li>

        <li>
          <h3>Try it</h3>
          <p>
            Start a game, press your save key, and a <strong>Clip saved</strong> popup appears. The clip lands under Clips, filed under the game. From now on {APP_NAME} can start OBS and the replay buffer for you
            whenever it opens.
          </p>
        </li>
      </ol>
      {problem && <p className="bad">{problem}</p>}
    </>
  );
}
