import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, gdBeatenInGame, gdClearProgress, gdLookup, gdSetBeatenDate, gdSetProgress, type GdLevel, type GdLevelSummary } from "./api";
import { Segmented } from "./FilterMenu";
import { GdDateInput, toDateInput } from "./GdDate";
import { Difficulty, type Faces } from "./GdDifficulty";
import { GdLevelSearch } from "./GdLevelSearch";
import { difficultyTiers, tierOf } from "./gdLevelSort";
import { useDialog } from "./useDialog";
import { useNotice } from "./Notice";

/** Add a level without a clip: find it, then say how far you got. */
export function GdAddLevel({
  levels,
  faces,
  onDone,
  onClose,
}: {
  /** The levels already listed. */
  levels: GdLevelSummary[];
  faces: Faces | null;
  onDone: () => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<GdLevel | null>(null);
  // Picked from the game's beaten demons, so already known to be beaten.
  const [beatenInGame, setBeatenInGame] = useState(false);
  if (picked) {
    // One already listed is edited, so what was entered before isn't lost unseen.
    const own = levels.find((l) => l.level.levelId === picked.levelId);
    return <GdProgress level={picked} own={own} beatenInGame={beatenInGame} faces={faces} onDone={onDone} onClose={onClose} />;
  }
  return (
    <GdLevelSearch title="Add level" name="" faces={faces} onPick={setPicked} onClose={onClose}>
      <BeatenInGame
        faces={faces}
        onPick={(level) => {
          setBeatenInGame(true);
          setPicked(level);
        }}
      />
    </GdLevelSearch>
  );
}

const PAGE = 50;

/** The demons the game's save shows as beaten that aren't listed as beaten,
 *  one difficulty at a time, once asked for. Shows nothing without any. */
function BeatenInGame({ faces, onPick }: { faces: Faces | null; onPick: (level: GdLevel) => void }) {
  const [levels, setLevels] = useState<GdLevel[]>([]);
  const [chosen, setTier] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Naming them asks the level server, so only on a click.
  const [asked, setAsked] = useState(false);

  useEffect(() => {
    // Only a suggestion: without a readable save there is just the search.
    gdBeatenInGame()
      .then((found) => setLevels(found.sort((a, b) => Number(!a.name) - Number(!b.name) || a.name.localeCompare(b.name))))
      .catch(() => {});
  }, []);

  // A page at a time: someone may have beaten thousands.
  const [count, setCount] = useState(PAGE);
  const tiers = difficultyTiers(levels.map((level) => ({ level })));
  const tier = chosen ?? tiers[0];
  // Ordered once, when they arrive, so rows don't jump as names come in.
  const inTier = levels.filter((l) => tierOf(l) === tier);
  const shown = inTier.slice(0, count);
  const unnamed = shown.filter((l) => !l.name).map((l) => l.levelId);

  // The save names few levels; the rest are asked for when their difficulty is shown.
  useEffect(() => {
    setProblem(null);
    if (!asked || unnamed.length === 0) return;
    let live = true;
    gdLookup(unnamed)
      .then((found) => {
        if (!live) return;
        const byId = new Map(found.map((l) => [l.levelId, l]));
        // Ones the server doesn't know are dropped: there is no name to list them by.
        setLevels((all) => all.flatMap((l) => byId.get(l.levelId) ?? (unnamed.includes(l.levelId) ? [] : [l])));
      })
      .catch((e) => live && setProblem(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [asked, tier, count, levels.length]);

  if (!tier) return null;
  if (!asked) return <button onClick={() => setAsked(true)}>Completed in your game</button>;
  return (
    <>
      <h4>Completed in your game</h4>
      {tiers.length > 1 && (
        <Segmented label="Difficulty" options={tiers.map((t) => ({ key: t, label: t.replace(" Demon", "") }))} value={tier}
          onChange={(t) => {
            setTier(t);
            setCount(PAGE);
          }}
        />
      )}
      {problem && <p className="bad">{problem}</p>}
      {shown.map((level) => (
        <button key={level.levelId} className="gd-search-result" disabled={!level.name} onClick={() => onPick(level)}>
          <span>
            <Difficulty name={level.difficulty} faces={faces} />
          </span>
          <span>
            <strong>{level.name || "…"}</strong>
            <span className="muted small">{level.creator && ` by ${level.creator}`}</span>
          </span>
          <span />
        </button>
      ))}
      {inTier.length > count && <button onClick={() => setCount(count + PAGE)}>More</button>}
    </>
  );
}

/** How far you got on a level, and when. `own` is what was entered before. */
export function GdProgress({
  level,
  own,
  beatenInGame,
  faces,
  onDone,
  onClose,
}: {
  level: GdLevel;
  own?: Pick<GdLevelSummary, "ownBest" | "ownMs" | "beatenDate">;
  beatenInGame?: boolean;
  faces: Faces | null;
  onDone: () => void;
  onClose: () => void;
}) {
  const notify = useNotice();
  const editing = own?.ownBest != null;
  // null until chosen, so pressing Add alone never marks a level beaten.
  const [beaten, setBeaten] = useState(editing ? own.ownBest === 100 : beatenInGame ? true : null);
  const [percent, setPercent] = useState(editing && own.ownBest! < 100 ? String(own.ownBest) : "");
  const [date, setDate] = useState(own?.ownMs ? toDateInput(own.ownMs) : "");
  const [beatenDate, setBeatenDate] = useState(own?.beatenDate ?? "");
  useDialog(onClose);

  const run = (change: Promise<void>) =>
    change.then(onDone).catch((e) => notify(errorMessage(e), "bad"));

  async function save() {
    if (beaten) {
      await gdSetProgress(level, 100, own?.ownBest === 100 ? own.ownMs : null);
      // Left blank from the start, the videos still say when.
      if (beatenDate || own?.beatenDate) await gdSetBeatenDate(level.levelId, beatenDate);
      return;
    }
    const [y, m, d] = date.split("-").map(Number);
    // Midday, so it stays that day in any time zone.
    await gdSetProgress(level, Number(percent), date ? new Date(y, m - 1, d, 12).getTime() : null);
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    run(save());
  }

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <form className="modal gd-progress" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>
          <Difficulty name={level.difficulty} faces={faces} /> {level.name}
        </h2>
        <Segmented
          label="Progress"
          options={[{ key: "beaten", label: "Completed" }, { key: "best", label: "Best %" }]}
          value={beaten === null ? null : beaten ? "beaten" : "best"}
          onChange={(v) => setBeaten(v === "beaten")}
        />
        {beaten === false && (
          <label>
            Best %
            <input type="number" min={1} max={99} required autoFocus value={percent} onChange={(e) => setPercent(e.target.value)} />
          </label>
        )}
        {beaten ? (
          <GdDateInput value={beatenDate} onChange={setBeatenDate} />
        ) : (
          <label>
            Date
            <input type="date" value={date} max={toDateInput(Date.now())} onChange={(e) => setDate(e.target.value)} />
          </label>
        )}
        <div className="modal-actions">
          {editing && (
            <button type="button" onClick={() => run(gdClearProgress(level.levelId))}>
              Remove
            </button>
          )}
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={beaten === null}>{editing ? "Save" : "Add"}</button>
        </div>
      </form>
    </div>
  );
}
