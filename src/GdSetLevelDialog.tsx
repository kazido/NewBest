import { useEffect, useState } from "react";
import { errorMessage, gdFaces, gdImport, gdSetLevel, type Clip, type GdLevel } from "./api";
import { GdLevelInput } from "./GdLevelInput";
import { GdLevelSearch } from "./GdLevelSearch";
import { useLevelMatch } from "./gdLevelMatch";
import type { Faces } from "./GdDifficulty";
import { plural } from "./format";
import { useDialog } from "./useDialog";

interface Props {
  clips: Clip[];
  onClose: () => void;
  /** Saved; `levelId` is where the clips went. */
  onDone: (levelId: number) => void;
}

/** The level the clips are all under now, if it is one and the same. */
function commonLevel(clips: Clip[]): GdLevel | null {
  const first = clips[0]?.run?.level ?? null;
  return first && clips.every((c) => c.run?.level.levelId === first.levelId) ? first : null;
}

/** Choose which level some clips belong to, e.g. to file a practice copy under the real one. */
export function GdSetLevelDialog({ clips, onClose, onDone }: Props) {
  const [levels, setLevels] = useState<GdLevel[]>([]);
  const [faces, setFaces] = useState<Faces | null>(null);
  const [text, setText] = useState("");
  const [picked, setPicked] = useState<GdLevel | null>(null);
  const [searching, setSearching] = useState(false);
  /** The two boxes; null until touched. Kept here so a search doesn't reset them. */
  const [challenge, setChallenge] = useState<boolean | null>(null);
  const [remember, setRemember] = useState<boolean | null>(null);

  useEffect(() => {
    gdImport()
      .then((i) => setLevels(i.levels))
      .catch(() => {}); // the search still works
    gdFaces().then(setFaces).catch(() => setFaces({}));
  }, []);

  const choose = (level: GdLevel) => {
    setPicked(level);
    setText(level.name);
    setSearching(false);
  };

  // One dialog at a time, so Escape closes only the search.
  if (searching) return <GdLevelSearch name={text} faces={faces} onPick={choose} onClose={() => setSearching(false)} />;
  return (
    <Form
      {...{ clips, levels, faces, text, picked, onClose, onDone, challenge, setChallenge, remember, setRemember }}
      onType={setText}
      onPick={choose}
      onSearch={() => setSearching(true)}
    />
  );
}

function Form({
  clips,
  levels,
  faces,
  text,
  picked,
  onType,
  onPick,
  onSearch,
  onClose,
  onDone,
  challenge,
  setChallenge,
  remember,
  setRemember,
}: Props & {
  challenge: boolean | null;
  setChallenge: (on: boolean) => void;
  remember: boolean | null;
  setRemember: (on: boolean) => void;
  levels: GdLevel[];
  faces: Faces | null;
  text: string;
  picked: GdLevel | null;
  onType: (text: string) => void;
  onPick: (level: GdLevel) => void;
  onSearch: () => void;
}) {
  useDialog(onClose);
  const source = commonLevel(clips);
  const match = useLevelMatch(levels, [text])(text, picked);
  const named = text.trim() !== "";
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // A level the mod saw (it has a creator) that isn't the one chosen can be a copy of it.
  const canRemember = source !== null && source.creator !== "" && named && source.levelId !== match.level.levelId;
  const remembering = canRemember && (remember ?? source.levelId < 0);
  // An online result doesn't know the mark; the stored level of that ID does.
  const stored = levels.find((l) => l.levelId === match.level.levelId);
  const isChallenge = challenge ?? stored?.challenge ?? match.level.challenge ?? false;

  async function save() {
    setBusy(true);
    try {
      const levelId = await gdSetLevel(clips.map((c) => c.id), { ...match.level, challenge: isChallenge }, remembering);
      onDone(levelId);
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <div className="modal gd-set-level" onMouseDown={(e) => e.stopPropagation()}>
        <h2>{clips.some((c) => c.run) ? "Change" : "Set"} level for {plural(clips.length, "clip")}</h2>
        {source && <p className="muted small">Now: {source.name}</p>}
        <div className="gd-import-find">
          <GdLevelInput
            value={text}
            levels={levels}
            faces={faces}
            onType={onType}
            onPick={onPick}
            onSearch={onSearch}
            placeholder="Level"
            aria-label="Level"
            autoFocus
          />
          <button onClick={onSearch}>Search all</button>
        </div>
        {named && (
          <span className={match.state === "confirmed" ? "gd-match ok" : "gd-match warn"}>
            {match.state === "confirmed"
              ? `\u2713 ${match.level.name} by ${match.level.creator || "unknown"}`
              : match.state === "checking"
                ? "Checking\u2026"
                : "Not confirmed: it would be saved by name only"}
          </span>
        )}
        <label className="gd-challenge">
          <input type="checkbox" checked={isChallenge} onChange={(e) => setChallenge(e.target.checked)} />
          Challenge
        </label>
        {canRemember && (
          <label className="gd-challenge">
            <input type="checkbox" checked={remembering} onChange={(e) => setRemember(e.target.checked)} />
            Move every {source.name} clip here, now and in future (for practice copies)
          </label>
        )}
        {problem && <p className="bad">{problem}</p>}
        <div className="modal-actions">
          <button className="primary" disabled={busy || !named || match.state === "checking"} onClick={save}>
            Save
          </button>
          <button onClick={onClose} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
