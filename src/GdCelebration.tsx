// The first time you come back after beating a level: its row rises off the
// list, the percentage climbs to 100, and it moves into Completed.

import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { gdWins, gdWinSeen, onGdChanged, type GdWin } from "./api";
import { TAB_NAMES } from "./gdLevelSort";
import { blockInput, onReplay, setStage } from "./gdWins";
import { playUiSound, playWinPart } from "./uiSounds";

const EASE = "cubic-bezier(0.22, 0.8, 0.2, 1)";
/** Input comes back after this however far things got. */
const LIMIT_MS = 12_000;
const SPARKS = 18;
/** Screens with work that leaving would lose. */
const BUSY = "dialog[open], .trim-panel, .cleanup, [data-busy]";

const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";

class Stopped extends Error {}

function wait(ms: number, stop: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (stop.aborted) return reject(new Stopped());
    const off = () => {
      clearTimeout(timer);
      reject(new Stopped());
    };
    const timer = setTimeout(() => {
      stop.removeEventListener("abort", off);
      resolve();
    }, ms);
    stop.addEventListener("abort", off, { once: true });
  });
}

/** An element once it is on screen, or null if it never is. */
async function find(selector: string, stop: AbortSignal) {
  for (let i = 0; i < 80; i++) {
    const found = document.querySelector<HTMLElement>(selector);
    if (found) return found;
    await wait(50, stop);
  }
  return null;
}

export function GdCelebration({ onShowList }: { onShowList: () => void }) {
  const stageBox = useRef<HTMLDivElement>(null);
  const showList = useRef(onShowList);
  showList.current = onShowList;

  useEffect(() => {
    let running = false;
    let current: AbortController | null = null;
    // Wins that could not be shown: left alone until you come back again.
    const missed = new Set<number>();

    /** One level. `pace` shortens the ones after the first. False if its row never showed. */
    async function celebrate(win: GdWin, waiting: Map<number, number>, pace: number, stop: AbortSignal) {
      const box = stageBox.current!;
      const part = <T extends HTMLElement>(name: string) => box.querySelector<T>(`.win-${name}`)!;
      const row = `[data-level="${win.levelId}"]`;
      setStage({ levelId: win.levelId, moved: false }, new Map(waiting));
      showList.current();
      const source = await find(row, stop);
      if (!source) return false;
      await wait(250, stop);
      source.scrollIntoView({ block: "center" });
      const from = source.getBoundingClientRect();

      const card = part<HTMLDivElement>("card");
      const copy = source.cloneNode(true) as HTMLElement;
      copy.querySelector(".gd-row-more")?.remove();
      copy.removeAttribute("data-level");
      card.replaceChildren(copy);
      Object.assign(card.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px` });
      const percent = copy.querySelector<HTMLElement>(".gd-row-best")!;
      const bar = part("bar").firstElementChild as HTMLElement;
      const show = (value: number) => {
        const done = value >= 100;
        percent.textContent = done ? "\u2713 100%" : `${value}%`;
        percent.className = done ? "gd-row-best done" : "gd-row-best";
        bar.style.width = `${value}%`;
      };
      show(win.fromPercent);
      source.style.visibility = "hidden";

      const moves: Animation[] = [];
      const move = (el: Element, frames: Keyframe[] | PropertyIndexedKeyframes, ms: number, easing = EASE) => {
        const animation = el.animate(frames, { duration: ms * pace, easing, fill: "forwards" });
        moves.push(animation);
        const done = wait(ms * pace, stop);
        // Many are never awaited, and a skip rejects them all.
        done.catch(() => {});
        return done;
      };
      try {
        const scale = Math.min(1.35, (window.innerWidth * 0.82) / from.width);
        const middle = { x: window.innerWidth / 2 - (from.left + from.width / 2), y: window.innerHeight / 2 - (from.top + from.height / 2) };
        const raised = `translate(${middle.x}px, ${middle.y}px) scale(${scale})`;
        const centred = (name: string, offset: number) => (part(name).style.top = `${window.innerHeight / 2 + offset}px`);
        centred("title", -(from.height * scale) / 2 - 66);
        centred("bar", (from.height * scale) / 2 + 22);
        part("bar").style.width = `${from.width * scale}px`;
        part("shine").style.top = "50%";
        void move(part("shade"), { opacity: [0, 1] }, 300);

        if (still()) {
          show(100);
          card.style.transform = raised;
          playUiSound("win");
          void move(card, { opacity: [0, 1] }, 200);
          void move(part("title"), { opacity: [0, 1] }, 200);
          await wait(1600, stop);
          await move(box, { opacity: [1, 0] }, 250);
          setStage({ levelId: win.levelId, moved: true }, without(waiting, win.levelId));
          return true;
        }

        playWinPart("rise");
        void move(part("shine"), { opacity: [0, 1], scale: [0.4, 1] }, 700);
        void move(part("bar"), { opacity: [0, 1] }, 500);
        await move(card, [{ transform: "none" }, { transform: raised }], 650);

        // The climb, slowing as it nears the end.
        const length = 1500 * pace;
        const began = performance.now();
        let shown = win.fromPercent;
        let ticked = 0;
        for (let t = 0; t < 1; ) {
          await wait(16, stop);
          t = Math.min(1, (performance.now() - began) / length);
          const value = Math.round(win.fromPercent + (100 - win.fromPercent) * (1 - (1 - t) ** 2.4));
          if (value !== shown) {
            show((shown = value));
            if (performance.now() - ticked > 70 && value < 100) {
              ticked = performance.now();
              playWinPart("tick", t);
            }
          }
        }
        show(100);
        playUiSound("win");
        void move(part("title"), { opacity: [0, 1], translate: ["0 14px", "0 0"] }, 400);
        void move(part("ring"), { opacity: [0.9, 0], scale: [0.3, 2.4] }, 800);
        box.querySelectorAll<HTMLElement>(".win-spark").forEach((spark, i) => {
          const angle = (i / SPARKS) * Math.PI * 2;
          const far = 190 + (i % 3) * 70;
          void move(spark, [{ opacity: 1, translate: "0 0" }, { opacity: 0, translate: `${Math.cos(angle) * far}px ${Math.sin(angle) * far * 0.7}px` }], 900);
        });
        void move(card, [{ transform: raised }, { transform: `${raised} scale(1.07)`, offset: 0.35 }, { transform: raised }], 450);
        await wait(1200 * pace, stop);

        // Into the Completed tab, then down to its place there.
        const tab = [...document.querySelectorAll<HTMLElement>(".gd-tabs button")].find((b) => b.textContent === TAB_NAMES.beaten);
        const at = (to: DOMRect, size: number) =>
          `translate(${to.left + to.width / 2 - (from.left + from.width / 2)}px, ${to.top + to.height / 2 - (from.top + from.height / 2)}px) scale(${size})`;
        for (const name of ["shine", "bar", "title"]) void move(part(name), { opacity: 0 }, 250);
        void move(part("shade"), { opacity: 0.35 }, 500);
        let above = raised;
        if (tab) {
          tab.scrollIntoView({ block: "nearest" });
          above = at(tab.getBoundingClientRect(), 0.14);
          playWinPart("fly");
          await move(card, [{ transform: raised }, { transform: above }], 550, "cubic-bezier(0.5, 0, 0.3, 1)");
          void tab.animate({ scale: [1, 1.25, 1] }, { duration: 320, easing: EASE });
        }
        setStage({ levelId: win.levelId, moved: true }, without(waiting, win.levelId));
        await wait(80, stop);
        const landing = await find(`${row} .gd-row`, stop);
        if (!landing) return true;
        const slot = landing.parentElement!;
        slot.style.visibility = "hidden";
        slot.scrollIntoView({ block: "center" });
        try {
          await move(card, [{ transform: above }, { transform: at(slot.getBoundingClientRect(), slot.offsetWidth / from.width) }], 600);
        } finally {
          slot.style.visibility = "";
        }
        playWinPart("land");
        slot.animate({ boxShadow: ["0 0 0 2px var(--good), 0 0 28px var(--good)", "0 0 0 2px transparent, 0 0 28px transparent"] }, { duration: 1300, easing: "ease-out" });
        card.replaceChildren();
        await move(part("shade"), { opacity: 0 }, 250, "linear");
        return true;
      } finally {
        source.style.visibility = "";
        card.replaceChildren();
        card.style.transform = "";
        moves.forEach((a) => a.cancel());
      }
    }

    async function run(wins: GdWin[], real: boolean) {
      if (running || wins.length === 0) return;
      running = true;
      const stop = (current = new AbortController());
      const limit = setTimeout(() => stop.abort(), LIMIT_MS * wins.length);
      const app = document.querySelector<HTMLElement>(".shell");
      const waiting = new Map(wins.map((w) => [w.levelId, w.fromPercent]));
      blockInput(() => stop.abort());
      if (app) app.inert = true;
      stageBox.current!.hidden = false;
      try {
        for (const [i, win] of wins.entries()) {
          const shown = await celebrate(win, waiting, i === 0 ? 1 : 0.6, stop.signal);
          waiting.delete(win.levelId);
          // One that couldn't be shown waits for next time.
          if (real && shown) await gdWinSeen(win.levelId);
          if (!shown) missed.add(win.levelId);
        }
      } catch (e) {
        if (!(e instanceof Stopped)) console.error("celebration", e);
        // Skipped or broken: none of these comes round again.
        if (real) await Promise.all([...waiting.keys()].map((id) => gdWinSeen(id).catch(() => {})));
      } finally {
        clearTimeout(limit);
        blockInput(null);
        if (app) app.inert = false;
        if (stageBox.current) stageBox.current.hidden = true;
        setStage(null, new Map());
        running = false;
      }
      // A replay, or a level beaten while this played.
      if (!real || current?.signal.aborted === false) check();
    }

    // Only once the app is really in front, so nothing plays behind the game.
    let pending = 0;
    function check(delay = 400) {
      clearTimeout(pending);
      pending = window.setTimeout(async () => {
        const wins = (await gdWins().catch(() => [])).filter((w) => !missed.has(w.levelId));
        if (running || wins.length === 0) return;
        // Held as soon as they are known, so the list never shows them beaten first.
        setStage(null, new Map(wins.map((w) => [w.levelId, w.fromPercent])));
        if (!document.hasFocus()) return;
        // Never over a dialog or unsaved work: looked at again shortly.
        if (document.querySelector(BUSY)) return check(2000);
        void run(wins, true);
      }, delay);
    }
    const onFocus = () => {
      missed.clear();
      check();
    };
    window.addEventListener("focus", onFocus);
    const off = onGdChanged(onFocus);
    onReplay((win) => void run([win], false));
    check(0);
    return () => {
      current?.abort();
      clearTimeout(pending);
      window.removeEventListener("focus", onFocus);
      onReplay(null);
      void off.then((stop) => stop());
    };
  }, []);

  return createPortal(
    <div ref={stageBox} className="win" hidden aria-live="polite">
      <div className="win-shade" />
      <div className="win-shine" />
      <div className="win-ring" />
      {Array.from({ length: SPARKS }, (_, i) => (
        <span key={i} className="win-spark" />
      ))}
      <div className="win-title">Level complete</div>
      <div className="win-card" />
      <div className="win-bar">
        <div />
      </div>
      <p className="win-skip">Esc to skip</p>
    </div>,
    document.body,
  );
}

function without(map: Map<number, number>, key: number) {
  const next = new Map(map);
  next.delete(key);
  return next;
}
