import { useEffect, useRef, useState } from "react";
import { gdSearch, type Clip, type GdLevel } from "./api";

export const isGdClip = (clip: Clip) => clip.run !== null || clip.game === "Geometry Dash";

/** Level names compare without case, spaces or punctuation ("Cant Let Go" is "Can't let go"). */
const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "") || name.trim().toLowerCase();
export const sameName = (level: GdLevel, name: string) => plain(level.name) === plain(name);

/** What the online search says about a name. */
type Check = { found: "one"; level: GdLevel } | { found: "several" | "none" | "failed" };

/** How sure ClipDeck is of the level a row names. Only "confirmed" has a real level. */
export type Match = { state: "confirmed"; level: GdLevel } | { state: "checking" | "several" | "none" | "failed"; level: GdLevel };

/** Long enough that a name still being typed isn't searched for. */
const SETTLE_MS = 900;
/** The most levels one search returns. A full answer may be hiding another of the same name. */
const PAGE = 10;

/**
 * Matches level names to real levels: one ClipDeck already knows, else the only
 * level of that name the online search returns. Several of one name are never
 * chosen between. Names are searched one at a time, each only once.
 */
export function useLevelMatch(levels: GdLevel[], names: string[]) {
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const asked = useRef(new Set<string>());
  const known = (name: string) => levels.filter((l) => l.levelId > 0 && sameName(l, name));

  const unknown = [...new Set(names.map((n) => n.trim()).filter((n) => n.length > 0 && known(n).length === 0))];
  const key = JSON.stringify(unknown);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      for (const name of JSON.parse(key) as string[]) {
        if (!current) return;
        const id = plain(name);
        if (asked.current.has(id)) continue;
        asked.current.add(id);
        let check: Check;
        try {
          const { levels: results } = await gdSearch(name);
          const same = results.filter((l) => sameName(l, name));
          const only = same.length === 1 && results.length < PAGE;
          check = only ? { found: "one", level: same[0] } : { found: same.length ? "several" : "none" };
        } catch {
          check = { found: "failed" };
          asked.current.delete(id); // tried again when the names next change
        }
        // Kept even if the names changed meanwhile: it is still true of this one.
        setChecks((all) => ({ ...all, [id]: check }));
      }
    }, SETTLE_MS);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [key]);

  /** `picked` is the level chosen for this row by hand; it counts while the name still matches. */
  return (name: string, picked: GdLevel | null): Match => {
    const byName: GdLevel = { levelId: 0, name: name.trim(), creator: "", stars: 0, difficulty: "" };
    if (picked && sameName(picked, name)) return { state: "confirmed", level: picked };
    const local = known(name);
    if (local.length === 1) return { state: "confirmed", level: local[0] };
    if (local.length > 1) return { state: "several", level: byName };
    const check = checks[plain(name)];
    if (check?.found === "one") return { state: "confirmed", level: check.level };
    return { state: check?.found ?? "checking", level: byName };
  };
}
