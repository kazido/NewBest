import { useEffect, useState } from "react";
import { errorMessage, gdImportTracker, gdRemoveTracker, gdTrackerStatus, type GdTracker, type GdTrackerCount } from "./api";
import { plural } from "./format";
import { Heading, Line } from "./SettingsParts";

const amount = (c: GdTrackerCount) =>
  `${c.fromZero.toLocaleString()} deaths from 0 and ${c.other.toLocaleString()} from further in, on ${plural(c.levels, "level")}`;

/** Importing the history of the Death Tracker mod. Shows nothing without it. */
export function GdTrackerSettings() {
  const [tracker, setTracker] = useState<GdTracker | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const look = () => gdTrackerStatus().then(setTracker);
  useEffect(() => {
    look().catch((e) => setProblem(errorMessage(e)));
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setProblem(null);
    try {
      await action();
      await look();
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const found = tracker?.found;
  const imported = tracker && tracker.imported.levels > 0 ? tracker.imported : null;
  if (!problem && !imported && !found?.levels && !found?.oldFormat) return null;

  return (
    <section>
      <Heading hint="A Geometry Dash mod that records where you die. New Best can copy that history onto your levels' death maps. It only reads the mod's files.">
        Death Tracker
      </Heading>
      {!!found?.levels && (
        <Line label="Found" hint="Importing again only adds what is new.">
          <span className="muted">{amount(found)}</span>
          <button disabled={busy} onClick={() => run(gdImportTracker)}>
            {busy ? "Working…" : imported ? "Import again" : "Import"}
          </button>
        </Line>
      )}
      {imported && (
        <Line label="Imported" hint="Removing takes out only what was imported. Death Tracker keeps everything.">
          <span className="muted">{amount(imported)}</span>
          <button disabled={busy} onClick={() => run(gdRemoveTracker)}>
            Remove
          </button>
        </Line>
      )}
      {!!found?.oldFormat && (
        <p className="muted small">
          {plural(found.oldFormat, "level")} saved in an older format can't be read. Press "Convert old saves" in Death Tracker's settings, then
          import.
        </p>
      )}
      {!!found?.unreadable && (
        <p className="muted small">{plural(found.unreadable, "level")} couldn't be read. Close Geometry Dash and open this page again.</p>
      )}
      {problem && <p className="bad">{problem}</p>}
    </section>
  );
}
