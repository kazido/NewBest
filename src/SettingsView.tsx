import { useEffect, useId, useState } from "react";
import { UI_SCALES } from "./useUiScale";
import { Select, type SelectOption } from "./Select";
import { useFontChoices, THEMES, THEME_GROUPS, type FxQuality, type ThemeName } from "./useTheme";
import { assignGames, pickProgramFile, suggestGames, type GameSuggestion } from "./api";
import { useGameIcons } from "./GameIcons";
import { plural } from "./format";
import { storedStartPage, storeStartPage, type StartPage } from "./navigation";
import {
  errorMessage,
  getAppPrefs,
  getObsSettings,
  installOwnObs,
  launchObs,
  onOwnObsProgress,
  ownObsStatus,
  recordingInfo,
  recordingSizes,
  setRecording,
  showObs,
  listGames,
  renameGame,
  importSound,
  openSoundsFolder,
  pickAudioFile,
  type SoundEvent,
  pauseHotkey,
  setHotkey,
  setObsSettings,
  setPopupOptions,
  setPopups,
  setStartWithWindows,
  setStartupSound,
  testPopup,
  type AppPrefs,
  type ObsSettings,
  type OwnObsStatus,
  type Priority,
  type Quality,
  type Recording,
  type RecordingInfo,
  type PopupOptions,
  type PopupSize,
} from "./api";
import type { ScanSummary, Settings, ToolStatus } from "./api";

interface Props {
  settings: Settings | null;
  tools: ToolStatus | null;
  toolError: string | null;
  lastScan: ScanSummary | null;
  scanning: boolean;
  onChooseFolder: () => void;
  onRescan: () => void;
  onSortByGameChange: (enabled: boolean) => void;
  onGamesChanged: () => void;
  page: SettingsPage;
  onPageChange: (page: SettingsPage) => void;
  font: string;
  onFontChange: (key: string) => void;
  motion: boolean;
  onMotionChange: (on: boolean) => void;
  fxQuality: FxQuality;
  onFxQualityChange: (q: FxQuality) => void;
  theme: ThemeName;
  onThemeChange: (theme: ThemeName) => void;
  uiScale: number;
  onUiScaleChange: (scale: number) => void;
}

export type SettingsPage = "recording" | "app" | "games";
export const SETTINGS_PAGES: { key: SettingsPage; label: string }[] = [
  { key: "recording", label: "Recording" },
  { key: "app", label: "App" },
  { key: "games", label: "Games" },
];

export function SettingsView(props: Props) {
  const fontOptions = useFontChoices().map((f) => ({ value: f.key, label: f.label }));
  const { settings, tools, toolError, lastScan, scanning } = props;
  return (
    <div className="settings">
      <h1>Settings</h1>
      <nav className="settings-tabs">
        {SETTINGS_PAGES.map((p) => (
          <button key={p.key} className={p.key === props.page ? "active" : ""} onClick={() => props.onPageChange(p.key)}>
            {p.label}
          </button>
        ))}
      </nav>

      <section hidden={props.page !== "recording"}>
        <Heading>Clips</Heading>

        <Line label="Clips folder" hint="The folder OBS saves replays to. Subfolders are included.">
          <code className="path">{settings?.sourceDir ?? "Not set"}</code>
          <button data-hint="Pick a different folder. Nothing is moved or deleted." onClick={props.onChooseFolder}>
            Change…
          </button>
          <button
            data-hint="Look through the folder again for clips that were added, changed or removed."
            onClick={props.onRescan}
            disabled={scanning || !settings?.sourceDir}
          >
            {scanning ? "Scanning…" : "Rescan"}
          </button>
        </Line>
        {lastScan && (
          <p className="muted small">
            Last scan: {lastScan.found} video files found, {lastScan.indexed} newly indexed,{" "}
            {lastScan.missing} missing, {lastScan.failed.length} unreadable.
          </p>
        )}
        {lastScan && lastScan.failed.length > 0 && (
          <ul className="failed">
            {lastScan.failed.map((f) => (
              <li key={f.path}>
                <code>{f.path}</code>
                <span className="muted"> {f.reason}</span>
              </li>
            ))}
          </ul>
        )}

        <StartPageLine />

        <Line
          label="Sort new clips by game"
          hint="Moves each new clip into a folder named after the game you were playing, and puts the game in its name."
        >
          <Toggle checked={settings?.sortByGame ?? true} onChange={props.onSortByGameChange} />
        </Line>

        <Line label="Video tools" hint="The tool ClipDeck uses to read clips and make thumbnails.">
          {tools && (
            <span className="tool-found" data-hint={`${tools.version.split(" Copyright")[0]}\n${displayPath(tools.ffmpegPath)}`}>
              FFmpeg found <span className="good">✓</span>
            </span>
          )}
          {toolError && <span className="bad">{toolError}</span>}
          {!tools && !toolError && <span className="muted">Checking…</span>}
        </Line>
      </section>

      <section hidden={props.page !== "recording"}>
        <Heading hint={'ClipDeck talks to OBS through its WebSocket server. Turn it on once in OBS under Tools > WebSocket Server Settings, and copy the password from "Show Connect Info".'}>
          OBS
        </Heading>
        <ObsSettingsForm />
      </section>

      <section hidden={props.page !== "app"}>
        <Heading>General</Heading>
        <AppPrefsForm />
      </section>

      <section hidden={props.page !== "app"}>
        <Heading>Playback</Heading>
        <DefaultAudioSetting />
      </section>

      <section hidden={props.page !== "app"}>
        <Heading>Display</Heading>

        <Line label="Theme" hint="Colors for the whole app. Premium themes also have a special effect.">
          <Select value={props.theme} options={THEME_OPTIONS} onChange={props.onThemeChange} />
        </Line>

        <Line label="Font" hint="Let each theme pick its own look, or choose one. Those marked headings leave small text as it is.">
          <Select value={props.font} options={fontOptions} onChange={props.onFontChange} />
        </Line>

        <Line label="Animations" hint="Fades, slides and hover shines. Turn off to keep everything still.">
          <Toggle checked={props.motion} onChange={props.onMotionChange} />
        </Line>

        <Line
          label="Effect quality"
          hint="For the premium themes' moving backgrounds. High is the smoothest and adds extra large, soft particles (drifting ash, mist, glowing orbs, big petals). Balanced keeps the standard particles at 30 fps. Light skips the particles and shows only soft moving colors, the easiest on your graphics card. Any of them drops to 30 fps while ClipDeck is in the background, and ClipDeck lowers the setting by itself if your computer struggles."
        >
          <Select value={props.fxQuality} options={FX_OPTIONS} onChange={props.onFxQualityChange} />
        </Line>

        <Line label="Interface size" hint="Or press Ctrl and + or -, or hold Ctrl and use the mouse wheel. Ctrl and 0 resets.">
          <Select
            value={String(props.uiScale)}
            options={UI_SCALES.map((v) => ({ value: String(v), label: `${Math.round(v * 100)}%${v === 1 ? " (normal)" : ""}` }))}
            onChange={(v) => props.onUiScaleChange(Number(v))}
          />
        </Line>
      </section>

      <section hidden={props.page !== "games"}>
        <Heading>Games</Heading>
        <AutoGames onChanged={props.onGamesChanged} />
        <div className="group-label" data-hint="Rename a game on all its clips. Future clips from the same program use the new name. Files are not renamed or moved.">
          Your games
        </div>
        <GamesList onChanged={props.onGamesChanged} />
      </section>
    </div>
  );
}

const THEME_OPTIONS: SelectOption<ThemeName>[] = THEME_GROUPS.flatMap((group) =>
  THEMES.filter((t) => t.group === group).map((t) => ({ value: t.key, label: t.label, group })),
);
const FX_OPTIONS: SelectOption<FxQuality>[] = [
  { value: "high", label: "High (60 fps, extra particles)" },
  { value: "balanced", label: "Balanced (30 fps, standard particles)" },
  { value: "light", label: "Light (soft gradients only)" },
];

/** Windows' long-path prefix (\\?\C:\...) means nothing to a person; show the plain path. */
const displayPath = (path: string) => path.replace(/^\\\\\?\\/, "");

function AutoGames({ onChanged }: { onChanged: () => void }) {
  const [found, setFound] = useState<GameSuggestion[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  async function look() {
    setBusy(true);
    setProblem(null);
    setMessage(null);
    try {
      setFound(await suggestGames());
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function apply(items: GameSuggestion[]) {
    setBusy(true);
    setProblem(null);
    try {
      let n = 0;
      for (const item of items) n += await assignGames(item.clipIds, item.game);
      setMessage(`Gave a game to ${n} clip${n === 1 ? "" : "s"}.`);
      setFound((f) => (f ? f.filter((g) => !items.includes(g)) : f));
      onChanged();
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Line
        label="Find games for clips"
        hint="Looks at clips that have no game. A clip whose file name starts with a game you already use gets that game; otherwise a clip inside a game's folder gets that folder's name. You choose what to apply."
      >
        {found && found.length > 1 && (
          <button className="primary" onClick={() => apply(found)} disabled={busy}>
            Apply all
          </button>
        )}
        <button onClick={look} disabled={busy}>
          {busy ? "Looking…" : found ? "Look again" : "Look for clips without a game"}
        </button>
      </Line>
      {found && found.length === 0 && <p className="muted">Nothing to suggest. Every clip either has a game or gives no clue.</p>}
      {found?.map((g) => (
        <div className="setting-row" key={g.game}>
          <span className="suggestion-text">
            <strong>{g.game}</strong> <span className="muted">{plural(g.clipIds.length, "clip")}, from the {g.reason === "folder" ? "folder they're in" : "start of their file names"}</span>
          </span>
          <span className="spacer" />
          <button onClick={() => apply([g])} disabled={busy}>
            Apply
          </button>
        </div>
      ))}
      {message && <p className="good">{message}</p>}
      {problem && <p className="bad">{problem}</p>}
    </>
  );
}

function GamesList({ onChanged }: { onChanged: () => void }) {
  const [games, setGames] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const icons = useGameIcons();

  const load = () => listGames().then(setGames).catch((e) => setProblem(errorMessage(e)));
  useEffect(() => {
    load();
  }, []);

  async function save(old: string) {
    try {
      if (name.trim() && name.trim() !== old) {
        await renameGame(old, name.trim());
        onChanged();
      }
      setEditing(null);
      load();
      icons.reload();
    } catch (e) {
      setProblem(errorMessage(e));
    }
  }

  if (games.length === 0) return <p className="muted">No clips have a game yet.</p>;
  return (
    <div className="games-list">
      {games.map((game) =>
        editing === game ? (
          <div className="setting-row" key={game}>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && save(game)}
              aria-label={`New name for ${game}`}
              autoFocus
            />
            <button onClick={() => save(game)}>Save</button>
            <button onClick={() => setEditing(null)}>Cancel</button>
          </div>
        ) : (
          <div className="setting-row game-row" key={game}>
            {icons.icon(game) ? (
              <img className="game-icon" src={icons.icon(game)} alt="" />
            ) : (
              <span className="game-icon placeholder" aria-hidden>
                {[...game][0]?.toUpperCase()}
              </span>
            )}
            <span className="game-name">
              {game}
              {icons.program(game) && <span className="muted small"> {icons.program(game)}</span>}
            </span>
            <span className="spacer" />
            <span className="row-actions">
              <button
                data-hint="Pick the game's program (.exe). ClipDeck then shows its icon, and clips made while it is in front are sorted into this game."
                onClick={async () => {
                  try {
                    setProblem(null);
                    const file = await pickProgramFile();
                    if (file) {
                      await icons.link(game, file);
                      icons.reload();
                    }
                  } catch (e) {
                    setProblem(errorMessage(e));
                  }
                }}
              >
                Link program…
              </button>
              {/* Level linking finds its clips by this name, so it stays. */}
              {game !== "Geometry Dash" && (
                <button
                  onClick={() => {
                    setEditing(game);
                    setName(game);
                  }}
                >
                  Rename
                </button>
              )}
            </span>
          </div>
        ),
      )}
      {problem && <p className="bad">{problem}</p>}
    </div>
  );
}

type ObsChoice = "own" | "mine";
const OBS_OPTIONS: SelectOption<ObsChoice>[] = [
  { value: "own", label: "ClipDeck's own OBS" },
  { value: "mine", label: "My OBS installation" },
];

function ObsSettingsForm() {
  const [saved, setSaved] = useState<ObsSettings | null>(null);
  const [draft, setDraft] = useState<ObsSettings | null>(null);
  const [own, setOwn] = useState<OwnObsStatus | null>(null);
  // "own" chosen but not set up yet: shows the set-up button.
  const [choice, setChoice] = useState<ObsChoice | null>(null);
  const [downloaded, setDownloaded] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    Promise.all([getObsSettings(), ownObsStatus()])
      .then(([s, o]) => {
        setSaved(s);
        setDraft(s);
        setOwn(o);
        setChoice(s.own && o.installed ? "own" : "mine");
      })
      .catch((e) => setProblem(errorMessage(e)));
    const off = onOwnObsProgress(setDownloaded);
    return () => void off.then((stop) => stop());
  }, []);

  if (!draft || !saved || !own || !choice) return problem ? <p className="bad">{problem}</p> : null;

  const validPort = Number.isInteger(draft.port) && draft.port >= 1 && draft.port <= 65535;
  const changed = draft.port !== saved.port || draft.password !== saved.password;
  const usingOwn = saved.own && own.installed;
  const mb = (bytes: number) => Math.round(bytes / 1_000_000);

  /** Resolves true once saved (a failure is shown on the page). */
  function save(next: ObsSettings): Promise<boolean> {
    setProblem(null);
    return setObsSettings(next)
      .then(() => {
        setSaved(next);
        return true;
      })
      .catch((e) => {
        setProblem(errorMessage(e));
        return false;
      });
  }

  function choose(next: ObsChoice) {
    setChoice(next);
    // Switching needs no set-up when ClipDeck's OBS is already there.
    if (next === "mine" || own?.installed) {
      // Then start ClipDeck's OBS right away (an error just means it is already running).
      void save({ ...saved!, own: next === "own" }).then((ok) => {
        if (ok && next === "own") launchObs().catch(() => {});
      });
    }
  }

  function setUp() {
    setProblem(null);
    setDownloaded(0);
    installOwnObs()
      .then(() => {
        setOwn((o) => o && { ...o, installed: true });
        setSaved((s) => s && { ...s, own: true });
      })
      .catch((e) => setProblem(errorMessage(e)))
      .finally(() => setDownloaded(null));
  }

  return (
    <>
      <Line
        label="OBS"
        hint="ClipDeck's own OBS is a separate copy just for clipping: its own settings, scenes and audio, nothing from an OBS you stream with. Change its picture size, frame rate or audio in its own settings."
      >
        <Select value={choice} options={OBS_OPTIONS} onChange={choose} disabled={downloaded !== null} />
      </Line>
      {choice === "own" && !own.installed && (
        <Line
          label="Set up"
          hint={`Downloads OBS ${own.version} (${mb(own.downloadBytes)} MB) from OBS's official page and sets it up for clipping: your screen size, 60 fps, a 3-minute replay buffer. An OBS you installed yourself is not changed.`}
        >
          {downloaded === null ? (
            <button className="primary" onClick={setUp}>
              Set up ClipDeck's OBS
            </button>
          ) : (
            <span className="muted">
              {downloaded < own.downloadBytes
                ? `Downloading OBS: ${mb(downloaded)} of ${mb(own.downloadBytes)} MB`
                : "Setting up OBS…"}
            </span>
          )}
        </Line>
      )}
      {usingOwn && (
        <Line label="Overlays and more" hint="Opens ClipDeck's OBS itself, for things ClipDeck doesn't set, such as text or images on screen.">
          <button onClick={() => showObs().catch((e) => setProblem(errorMessage(e)))}>Open ClipDeck's OBS</button>
        </Line>
      )}
      {choice === "mine" && (
        <>
          <Line label="Port" hint="The port shown in OBS's WebSocket Server Settings. 4455 unless you changed it.">
            <input
              className="narrow"
              inputMode="numeric"
              value={draft.port || ""}
              onChange={(e) => setDraft({ ...draft, port: Number(e.target.value.replace(/\D/g, "")) })}
            />
          </Line>
          <Line label="Password" hint={'The server password from "Show Connect Info" in OBS. Leave empty if authentication is off.'}>
            <input
              type="password"
              value={draft.password}
              onChange={(e) => setDraft({ ...draft, password: e.target.value })}
              placeholder="Leave empty if OBS has none"
            />
            <button
              className="primary"
              onClick={() => save({ ...saved, port: draft.port, password: draft.password })}
              disabled={!changed || !validPort}
            >
              Save and connect
            </button>
          </Line>
        </>
      )}
      <Line label="Keep OBS ready" hint="When ClipDeck starts, opens OBS in the background if it isn't running and turns the replay buffer on.">
        <Toggle
          checked={saved.autostart}
          onChange={(autostart) => {
            // Applies immediately; it does not need the Save button.
            setDraft({ ...draft, autostart });
            save({ ...saved, autostart });
          }}
        />
      </Line>
      {problem && <p className="bad">{problem}</p>}
      {usingOwn && <RecordingForm />}
    </>
  );
}

const PRIORITY_OPTIONS: SelectOption<Priority>[] = [
  { value: "balanced", label: "Balanced" },
  { value: "smooth", label: "Smoother (more frames)" },
  { value: "sharp", label: "Sharper (more detail)" },
];
const FPS_OPTIONS: SelectOption<string>[] = [
  { value: "30", label: "30 fps" },
  { value: "60", label: "60 fps" },
  { value: "120", label: "120 fps (smooth)" },
  { value: "144", label: "144 fps" },
  { value: "240", label: "240 fps (needs a strong PC)" },
];
const REPLAY_OPTIONS: SelectOption<string>[] = [
  { value: "30", label: "30 seconds" },
  { value: "60", label: "1 minute" },
  { value: "120", label: "2 minutes" },
  { value: "180", label: "3 minutes" },
  { value: "300", label: "5 minutes" },
];
const QUALITY_LABEL: Record<Quality, string> = { standard: "Standard", high: "High", max: "Very high" };
const TIER_LABEL = { high: "great for recording", mid: "good for recording", low: "basic for recording" };

/** The options, plus the current value if it isn't one of them (set in OBS itself). */
function withCurrent(options: SelectOption<string>[], value: number, label: (v: number) => string) {
  if (options.some((o) => o.value === String(value))) return options;
  return [...options, { value: String(value), label: label(value) }].sort((a, b) => Number(a.value) - Number(b.value));
}

const summary = (r: Recording) => `${r.height}p · ${r.fps} fps · ${QUALITY_LABEL[r.quality]}`;

/** Picture size, frame rate, quality and replay length of ClipDeck's OBS. */
function RecordingForm() {
  const [info, setInfo] = useState<RecordingInfo | null>(null);
  const [draft, setDraft] = useState<Recording | null>(null);
  const [priority, setPriority] = useState<Priority>("balanced");
  const [applying, setApplying] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [mbPerMinute, setMbPerMinute] = useState<Partial<Record<Quality, number>>>({});

  const load = () =>
    recordingInfo()
      .then((i) => {
        setInfo(i);
        setDraft(i.current);
      })
      .catch((e) => setProblem(errorMessage(e)));
  useEffect(() => {
    load();
  }, []);
  useEffect(() => {
    if (!info || !draft) return;
    recordingSizes(info.hardware, draft.height, draft.fps)
      .then((list) => setMbPerMinute(Object.fromEntries(list)))
      .catch(() => setMbPerMinute({}));
  }, [info, draft?.height, draft?.fps]);

  if (!info || !draft) return problem ? <p className="bad">{problem}</p> : null;
  const { hardware } = info;
  const recommended = info[priority];
  const changed = JSON.stringify(draft) !== JSON.stringify(info.current);
  const sizes = [...new Set([hardware.height, 2160, 1440, 1080, 720].filter((h) => h <= hardware.height))];
  const sizeOptions: SelectOption<string>[] = sizes.map((h) => ({
    value: String(h),
    label: h === hardware.height ? `${h}p (your screen)` : `${h}p`,
  }));
  const qualityOptions: SelectOption<Quality>[] = (["standard", "high", "max"] as Quality[]).map((q) => ({
    value: q,
    label: mbPerMinute[q] ? `${QUALITY_LABEL[q]} (about ${mbPerMinute[q]} MB per minute)` : QUALITY_LABEL[q],
  }));

  function apply() {
    if (!draft) return;
    setApplying(true);
    setProblem(null);
    setRecording(draft)
      .then(load) // shows what was really saved (e.g. a size capped to the screen)
      .catch((e) => setProblem(errorMessage(e)))
      .finally(() => setApplying(false));
  }

  return (
    <>
      <Heading hint="How ClipDeck's OBS records. Applying restarts it, which takes a few seconds and starts the replay buffer over.">
        Recording quality
      </Heading>
      <Line label="Your PC" hint="Recording is done by the graphics card, so it decides what your PC can record smoothly.">
        <span>
          {hardware.gpu} <span className="muted">({TIER_LABEL[hardware.tier]})</span>
          <span className="muted"> · screen {hardware.width}×{hardware.height} at {hardware.refresh} Hz</span>
        </span>
      </Line>
      <Line label="Recommended" hint={`For your PC: ${summary(recommended)}. Smoother favours frames per second, sharper favours picture detail.`}>
        <Select value={priority} options={PRIORITY_OPTIONS} onChange={setPriority} />
        <button onClick={() => setDraft({ ...recommended, replaySeconds: draft.replaySeconds })} disabled={applying}>
          Use {summary(recommended)}
        </button>
      </Line>
      <Line label="Picture size" hint="How many pixels clips have. Smaller than your screen means smaller files and an easier job for your PC.">
        <Select value={String(draft.height)} options={sizeOptions} onChange={(h) => setDraft({ ...draft, height: Number(h) })} />
      </Line>
      <Line label="Frame rate" hint="Frames per second. Higher looks smoother, especially in fast games, but makes bigger files and needs a stronger PC.">
        <Select value={String(draft.fps)} options={withCurrent(FPS_OPTIONS, draft.fps, (f) => `${f} fps`)} onChange={(f) => setDraft({ ...draft, fps: Number(f) })} />
      </Line>
      <Line label="Quality" hint="How much detail is kept. Higher means fewer blocky patches in fast motion, and bigger files.">
        <Select value={draft.quality} options={qualityOptions} onChange={(quality) => setDraft({ ...draft, quality })} />
      </Line>
      <Line label="Replay length" hint="How far back a saved clip can go. Longer uses more memory while OBS runs.">
        <Select
          value={String(draft.replaySeconds)}
          options={withCurrent(REPLAY_OPTIONS, draft.replaySeconds, (s) => `${s} seconds`)}
          onChange={(s) => setDraft({ ...draft, replaySeconds: Number(s) })}
        />
      </Line>
      <Line label="" hint="Restarts ClipDeck's OBS with these settings (a few seconds).">
        <button className="primary" onClick={apply} disabled={!changed || applying}>
          {applying ? "Applying…" : "Apply"}
        </button>
        {changed && !applying && (
          <button className="text-btn" onClick={() => setDraft(info.current)}>
            Undo changes
          </button>
        )}
      </Line>
      {problem && <p className="bad">{problem}</p>}
    </>
  );
}

const SOUND_SLOTS: { key: "sound" | "soundReady" | "soundStopped"; label: string; event: SoundEvent; hint: string }[] = [
  { key: "sound", label: "Clip saved", event: "saved", hint: "Played when a clip is saved. It plays even when a fullscreen game hides the popup." },
  { key: "soundReady", label: "Ready to clip", event: "ready", hint: "Played when the replay buffer starts, so you know OBS is ready." },
  { key: "soundStopped", label: "Not recording", event: "stopped", hint: "Played when the replay buffer stops or OBS closes, so you know clips won't be saved." },
];

function AppPrefsForm() {
  const [prefs, setPrefs] = useState<AppPrefs | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    getAppPrefs()
      .then(setPrefs)
      .catch((e) => setProblem(errorMessage(e)));
  }, []);

  if (!prefs) return problem ? <p className="bad">{problem}</p> : null;

  // Apply a change, and only show it as applied once the app has accepted it.
  function change(action: Promise<void>, applied: Partial<AppPrefs>) {
    setProblem(null);
    action
      .then(() => setPrefs((p) => p && { ...p, ...applied }))
      .catch((e) => setProblem(errorMessage(e)));
  }

  // Popup options save as soon as they are changed.
  function changePopup(patch: Partial<PopupOptions>) {
    if (!prefs) return;
    setProblem(null);
    setPopupOptions({ ...prefs.popupOptions, ...patch })
      .then((saved) => setPrefs((p) => p && { ...p, popupOptions: saved }))
      .catch((e) => setProblem(errorMessage(e)));
  }

  return (
    <>
      <Line
        label="Show / hide hotkey"
        hint="Shows or hides ClipDeck from anywhere. Click the button, then press the keys you want, such as Alt+Z. Escape cancels; Backspace removes the hotkey."
      >
        <HotkeyRecorder
          hotkey={prefs.hotkey}
          onChange={(hotkey) => change(setHotkey(hotkey), { hotkey })}
          onProblem={setProblem}
        />
      </Line>

      <Line label="Show popups" hint="A small note in the top right of the screen when a clip is saved, or recording starts or stops.">
        <Toggle checked={prefs.popups} onChange={(popups) => change(setPopups(popups), { popups })} />
      </Line>
      <div className="option-group">
        <Line label="Stay for" hint="How long each popup stays on screen, from 0.5 to 15 seconds.">
          <NumberBox
            label="Seconds each popup stays"
            value={prefs.popupOptions.durationMs / 1000}
            min={0.5}
            max={15}
            step={0.5}
            onCommit={(seconds) => changePopup({ durationMs: Math.round(seconds * 1000) })}
          />
          <span className="unit">seconds</span>
        </Line>
        <Line label="Size" hint="How big the popup is.">
          <Select value={prefs.popupOptions.size} options={POPUP_SIZES} onChange={(size) => changePopup({ size })} />
        </Line>

        {SOUND_SLOTS.map(({ key, label, event, hint }) => (
          <Line label={label} hint={hint} key={key}>
            <Select
              aria-label={`${label} sound`}
              value={prefs.popupOptions[key]}
              options={[
                { value: "", label: "None" },
                ...prefs.sounds.map((name) => ({
                  value: name,
                  label: `${name.replace(/\.wav$/i, "").replace(/_+$/, "")}${prefs.defaultSounds[key] === name ? " (default)" : ""}`,
                })),
              ]}
              onChange={(name) => changePopup({ [key]: name })}
            />
            <button
              className="frame-btn"
              data-hint="Plays this sound with a sample popup."
              aria-label={`Test the ${label} sound`}
              onClick={() => testPopup(event).catch((e) => setProblem(errorMessage(e)))}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                <path d="M7 4v16l13-8z" />
              </svg>
            </button>
          </Line>
        ))}

        <Line label="Volume" hint="How loud the popup sounds are.">
          <VolumeSlider
            value={prefs.popupOptions.volume}
            disabled={SOUND_SLOTS.every(({ key }) => prefs.popupOptions[key] === "")}
            onCommit={(volume) => changePopup({ volume })}
          />
        </Line>
        <Line label="Your sounds" hint="Any .wav in the sounds folder can be picked above.">
          <button
            data-hint="Pick an audio file (MP3, WAV, OGG and more). It is converted and added to the list, keeping the first 8 seconds."
            onClick={async () => {
              try {
                const file = await pickAudioFile();
                if (!file) return;
                await importSound(file);
                setPrefs(await getAppPrefs());
              } catch (e) {
                setProblem(errorMessage(e));
              }
            }}
          >
            Add sound…
          </button>
          <button
            data-hint="Opens the folder of sound files. Any .wav you put there can be chosen too."
            onClick={() => openSoundsFolder().catch((e) => setProblem(errorMessage(e)))}
          >
            Sounds folder
          </button>
        </Line>
      </div>

      <Line
        label="Start with Windows"
        hint="Opens ClipDeck hidden in the system tray when you sign in. Only works from an installed copy, not the development build."
      >
        <Toggle
          checked={prefs.startWithWindows}
          onChange={(startWithWindows) => change(setStartWithWindows(startWithWindows), { startWithWindows })}
        />
      </Line>
      <Line label="Sound when ClipDeck opens" hint="Plays a short sound as ClipDeck opens, while the window fades in. It uses the popup volume.">
        <Toggle
          checked={prefs.startupSound}
          onChange={(startupSound) => change(setStartupSound(startupSound), { startupSound })}
        />
      </Line>
      {problem && <p className="bad">{problem}</p>}
    </>
  );
}

const POPUP_SIZES: SelectOption<PopupSize>[] = [
  { value: "small", label: "Small" },
  { value: "medium", label: "Medium" },
  { value: "large", label: "Large" },
  { value: "xlarge", label: "Extra large" },
];

const AUDIO_CHOICES: SelectOption<string>[] = [
  { value: "first", label: "First track" },
  { value: "mix", label: "All tracks mixed" },
  { value: "track2", label: "Track 2" },
  { value: "track3", label: "Track 3" },
  { value: "track4", label: "Track 4" },
];

/** Which audio track the player starts on for clips with several tracks. */
function DefaultAudioSetting() {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem("defaultAudio") ?? "first";
    } catch {
      return "first";
    }
  });
  return (
    <Line
      label="Default audio track"
      hint="What you hear when a clip opens, if it has more than one audio track (for example game, microphone and Discord). You can still switch tracks in the player for any clip."
    >
      <Select
       
        value={value}
        options={AUDIO_CHOICES}
        onChange={(next) => {
          setValue(next);
          try {
            localStorage.setItem("defaultAudio", next);
          } catch {
            /* not saved */
          }
        }}
      />
    </Line>
  );
}

const START_OPTIONS: SelectOption<StartPage>[] = [
  { value: "gd", label: "Geometry Dash" },
  { value: "library", label: "Clips" },
];

/** Which section ClipDeck shows when it opens. Takes effect next time it opens. */
function StartPageLine() {
  const [page, setPage] = useState(storedStartPage);
  return (
    <Line label="Open on" hint="The section ClipDeck shows when it opens.">
      <Select
        value={page}
        options={START_OPTIONS}
        onChange={(next) => {
          storeStartPage(next);
          setPage(next);
        }}
      />
    </Line>
  );
}

/** One setting: its name on the left (hover it for help), its controls on the right. */
function Line({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  // The name also names the controls for screen readers, so they need no label of their own.
  const id = useId();
  return (
    <div className="setting-line">
      <span className="line-label" id={id} data-hint={hint}>
        {label}
      </span>
      <div className="line-control" role="group" aria-labelledby={id}>
        {children}
      </div>
    </div>
  );
}

/** An on/off switch, named by the line it sits in. */
function Toggle({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="switch">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{checked ? "On" : "Off"}</span>
    </label>
  );
}

/** A section title. Hover it (or its "?" mark) to read what the section is for. */
function Heading({ hint, children }: { hint?: string; children: React.ReactNode }) {
  return (
    <h2 data-hint={hint}>
      {children}
      {hint && <span className="hint-mark">?</span>}
    </h2>
  );
}

/** A number field that saves when you press Enter or click away, kept within its limits. */
function NumberBox(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(props.value));
  useEffect(() => setText(String(props.value)), [props.value]);

  function commit() {
    const typed = Number(text);
    if (text.trim() === "" || Number.isNaN(typed)) return setText(String(props.value));
    const value = Math.min(Math.max(typed, props.min), props.max);
    setText(String(value));
    if (value !== props.value) props.onCommit(value);
  }

  return (
    <input
      className="tiny"
      type="number"
      aria-label={props.label}
      min={props.min}
      max={props.max}
      step={props.step}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
    />
  );
}

/** A 0-100 slider that saves when you let go, not on every step of the drag. */
function VolumeSlider(props: { value: number; disabled: boolean; onCommit: (value: number) => void }) {
  const [value, setValue] = useState(props.value);
  useEffect(() => setValue(props.value), [props.value]);
  const commit = () => value !== props.value && props.onCommit(value);

  return (
    <>
      <input
        type="range"
        aria-label="Popup volume"
        min={0}
        max={100}
        value={value}
        disabled={props.disabled}
        onChange={(e) => setValue(Number(e.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
      />
      <span className="unit">{value}%</span>
    </>
  );
}

const MODIFIER_KEYS = ["Control", "Alt", "Shift", "Meta"];

/** "Alt+KeyZ" -> "Alt + Z" for display. */
function prettyHotkey(hotkey: string): string {
  if (!hotkey) return "None";
  return hotkey
    .split("+")
    .map((part) => part.replace(/^Key|^Digit/, "").replace(/^Arrow/, "").replace("Super", "Win"))
    .join(" + ");
}

/**
 * A button that listens for a key combination, like the keybind boxes in
 * Discord. Needs at least one of Ctrl, Alt, Shift or Win plus another key
 * (function keys are fine by themselves).
 */
function HotkeyRecorder(props: {
  hotkey: string;
  onChange: (hotkey: string) => void;
  onProblem: (message: string | null) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [held, setHeld] = useState("");

  useEffect(() => {
    if (!recording) return;
    // The current hotkey is switched off while recording, so pressing it
    // again is recorded instead of hiding the window.
    pauseHotkey(true).catch(() => {});
    const stop = () => {
      setRecording(false);
      setHeld("");
    };

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const mods = [
        e.ctrlKey && "Ctrl",
        e.altKey && "Alt",
        e.shiftKey && "Shift",
        e.metaKey && "Super",
      ].filter(Boolean) as string[];

      if (MODIFIER_KEYS.includes(e.key)) return setHeld(mods.join(" + "));
      if (e.key === "Escape" && mods.length === 0) return stop();
      if ((e.key === "Backspace" || e.key === "Delete") && mods.length === 0) {
        props.onChange("");
        return stop();
      }
      const functionKey = /^F\d{1,2}$/.test(e.code);
      if (mods.length === 0 && !functionKey) {
        props.onProblem("Hold Ctrl, Alt, Shift or Win together with another key.");
        return;
      }
      props.onProblem(null);
      // e.code names the physical key ("KeyZ"), which is what the app's hotkey system expects.
      props.onChange([...mods, e.code].join("+"));
      stop();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", stop);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", stop);
      pauseHotkey(false).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  return (
    <button
      className={recording ? "hotkey recording" : "hotkey"}
      onClick={() => setRecording((r) => !r)}
    >
      {recording ? (held ? `${held} + …` : "Press keys…") : prettyHotkey(props.hotkey)}
    </button>
  );
}
