import { GdName } from "./GdName";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { GdLevelSummary } from "./api";
import { isBeaten } from "./gdLevelSort";

const ROW = 40;
const SPINS = 24;

type Entry = { id: number; name: string; rank?: number };

/** The unbeaten levels a spin can land on, in progress or not; null when there are none. */
export function rouletteLevels(levels: GdLevelSummary[]): Entry[] | null {
  const found = levels.filter((l) => !isBeaten(l)).map((l) => ({ id: l.level.levelId, name: l.level.name, rank: l.level.aredlRank }));
  return found.length > 0 ? found : null;
}

const anyOf = (list: Entry[]) => list[Math.floor(Math.random() * list.length)];

// The last level landed on, so coming back shows it.
let rememberedId: number | null = null;

export function GdRoulette({ list, onOpen }: { list: Entry[]; onOpen: (levelId: number) => void }) {
  const [spin, setSpin] = useState<Entry[] | null>(null);
  const [landed, setLanded] = useState(rememberedId);
  const reel = useRef<HTMLSpanElement>(null);
  // Only the name landed on; nothing at all until the first spin.
  const found = list.find((e) => e.id === landed);
  const rows = spin ?? (found ? [found] : []);

  const land = (id: number) => {
    setLanded((rememberedId = id));
    setSpin(null);
  };

  const go = () => {
    const winner = anyOf(list.length > 1 ? list.filter((e) => e.id !== found?.id) : list);
    const still = document.documentElement.dataset.motion === "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still) return land(winner.id);
    const strip = [found ?? anyOf(list), ...Array.from({ length: SPINS }, () => anyOf(list)), winner];
    flushSync(() => setSpin(strip));
    const run = reel.current!.animate([{ translate: "0 0" }, { translate: `0 ${-(strip.length - 1) * ROW}px` }], {
      duration: 2600,
      easing: "cubic-bezier(.12,.75,.15,1.02)",
      fill: "forwards",
    });
    run.onfinish = () => {
      flushSync(() => land(winner.id));
      run.cancel();
      (reel.current?.children[0] as HTMLElement | undefined)?.animate([{ scale: 1 }, { scale: 1.12 }, { scale: 1 }], 320);
    };
  };

  return (
    <>
      <div className={rows.length > 0 ? "gd-reel-box open" : "gd-reel-box"}>
        <div>
          {rows.length > 0 && (
            <button className="gd-reel" aria-label={spin ? "Spinning" : `Open ${rows[0].name}`} disabled={spin !== null} onClick={() => onOpen(rows[0].id)}>
              <span ref={reel}>
                {rows.map((e, i) => (
                  <span key={i}>
                    <GdName name={e.name} rank={e.rank} />
                  </span>
                ))}
              </span>
            </button>
          )}
        </div>
      </div>
      {/* Drawn on the heading's line (gd-columns.css). */}
      <button className="gd-spin" disabled={spin !== null} onClick={go}>
        Spin
      </button>
      <span className="gd-said" aria-live="polite">
        {spin === null && found ? found.name : ""}
      </span>
    </>
  );
}
