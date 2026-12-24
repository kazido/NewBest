import { GdName } from "./GdName";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { GdLevelSummary } from "./api";
import { isBeaten, TAB_NAMES } from "./gdLevelSort";

const ROW = 40;
const SPINS = 24;

type Pool = "working" | "fun";
type Entry = { id: number; name: string; rank?: number };
export type Pools = Record<Pool, Entry[]>;

/** The unbeaten levels a spin can land on; null when there are none. */
export function roulettePools(levels: GdLevelSummary[]): Pools | null {
  const of = (working: boolean) =>
    levels.filter((l) => !isBeaten(l) && l.working === working).map((l) => ({ id: l.level.levelId, name: l.level.name, rank: l.level.aredlRank }));
  const pools = { working: of(true), fun: of(false) };
  return pools.working.length + pools.fun.length > 0 ? pools : null;
}

const anyOf = (list: Entry[]) => list[Math.floor(Math.random() * list.length)];

// The last pool and level landed on, so coming back shows them.
let rememberedPool: Pool = "working";
let rememberedId: number | null = null;

/** Three rows around one of the pool's levels. */
function around(list: Entry[], id: number | null): Entry[] {
  const at = Math.max(0, list.findIndex((e) => e.id === id));
  return [-1, 0, 1].map((by) => list[(at + by + list.length) % list.length]);
}

export function GdRoulette({ pools, onOpen }: { pools: Pools; onOpen: (levelId: number) => void }) {
  const [chosen, setPool] = useState(rememberedPool);
  const pool: Pool = pools[chosen].length > 0 ? chosen : chosen === "working" ? "fun" : "working";
  const list = pools[pool];
  const [spin, setSpin] = useState<Entry[] | null>(null);
  const [landed, setLanded] = useState(rememberedId);
  const reel = useRef<HTMLSpanElement>(null);
  const rows = spin ?? around(list, landed);

  const land = (id: number) => {
    setLanded((rememberedId = id));
    setSpin(null);
  };

  const go = () => {
    const now = rows[1];
    const winner = anyOf(list.length > 1 ? list.filter((e) => e.id !== now.id) : list);
    const still = document.documentElement.dataset.motion === "off" || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still) return land(winner.id);
    const [before, , after] = around(list, winner.id);
    const strip = [...rows, ...Array.from({ length: SPINS }, () => anyOf(list)), before, winner, after];
    flushSync(() => setSpin(strip));
    const run = reel.current!.animate([{ translate: "0 0" }, { translate: `0 ${-(strip.length - 3) * ROW}px` }], {
      duration: 2600,
      easing: "cubic-bezier(.12,.75,.15,1.02)",
      fill: "forwards",
    });
    run.onfinish = () => {
      flushSync(() => land(winner.id));
      run.cancel();
      (reel.current?.children[1] as HTMLElement | undefined)?.animate([{ scale: 1 }, { scale: 1.12 }, { scale: 1 }], 320);
    };
  };

  return (
    <>
      <div className="gd-pools">
        {(["working", "fun"] as const).map((p) => (
          <button
            key={p}
            aria-pressed={p === pool}
            disabled={pools[p].length === 0 || spin !== null}
            onClick={() => {
              setPool((rememberedPool = p));
              setLanded((rememberedId = null));
            }}
          >
            {TAB_NAMES[p]}
          </button>
        ))}
      </div>
      <button className="gd-reel" aria-label={spin ? "Spinning" : `Open ${rows[1].name}`} disabled={spin !== null} onClick={() => onOpen(rows[1].id)}>
        <span ref={reel}>
          {rows.map((e, i) => (
            <span key={i}>
              <GdName name={e.name} rank={e.rank} />
            </span>
          ))}
        </span>
      </button>
      <button className="gd-spin" disabled={spin !== null} onClick={go}>
        Spin
      </button>
      <span className="gd-said" aria-live="polite">
        {spin === null && landed !== null ? rows[1].name : ""}
      </span>
    </>
  );
}
