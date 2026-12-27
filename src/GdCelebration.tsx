// The first time you come back after beating a level: its row rises off the
// list, the percentage climbs to 100, it shrinks away and Completed sparkles.
// For a level beaten before, it starts without noticing there is no card, stops,
// and goes to find the level in Completed.

import { percentColor } from "./percentColor";
import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { gdOverview, gdWins, gdWinSeen, onGdChanged, type GdWin } from "./api";
import { isBeaten, TAB_NAMES } from "./gdLevelSort";
import { addFreshWins, blockInput, onReplay, setStage } from "./gdWins";
import { playWinPart } from "./uiSounds";

/** Settling: quick to start, long to come to rest. */
const EASE = "cubic-bezier(0.22, 0.9, 0.24, 1)";
/** Travelling: gathers speed and slows again, like something with weight. */
const SWING = "cubic-bezier(0.55, 0, 0.18, 1)";
/** Input comes back after this however far things got. */
const LIMIT_MS = 12_000;
const SPARKS = 18;
/** Screens with work that leaving would lose. */
export const BUSY = "dialog[open], .trim-panel, .cleanup, [data-busy]";

const still = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";

class Stopped extends Error {}

/** The list's contents, and what else on the page follows from a win. */
const LIST = ".gd-list > :not(.gd-list-tools)";
const AROUND = ".gd-side > *, .player-bar";

/** Make a change to the page behind without anything popping: what matches
 *  `dip` fades out first, then it and whatever is new fade in. Never stopped
 *  halfway, so it also serves on the way out of a skip. */
async function shift(change: () => void, dip: string) {
  if (still()) return change();
  const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const all = () => [...document.querySelectorAll<HTMLElement>(`${LIST}, ${AROUND}`)];
  const come = (el: HTMLElement) => el.animate({ opacity: [0, 1], translate: ["0 6px", "0 0"] }, { duration: 320, easing: EASE });
  const before = new Set(all());
  const fresh = new Set<HTMLElement>();
  const out = [...document.querySelectorAll<HTMLElement>(dip)].map((el) => el.animate({ opacity: 0 }, { duration: 180, easing: "ease-in", fill: "forwards" }));
  await pause(190);
  // Whatever arrives starts unseen, before it is ever painted.
  const watch = new MutationObserver(() => {
    for (const el of all()) if (!before.has(el) && !fresh.has(el)) { fresh.add(el); come(el); }
  });
  watch.observe(document.querySelector(".shell") ?? document.body, { childList: true, subtree: true });
  change();
  await pause(60);
  watch.disconnect();
  out.forEach((a) => a.cancel());
  for (const el of all()) if (!fresh.has(el) && el.matches(dip)) come(el);
}

/** What to dip as a level is let go: the lines under the list too, when it
 *  is about to empty and they would leave with it. */
const released = () => (document.querySelectorAll(".gd-list .gd-row-box").length > 1 ? AROUND : `${AROUND}, .gd-list > .gd-list-none`);

/** What to dip when the list is about to show another tab than `tab`. */
const unlessOn = (tab: string) => (document.querySelector(".gd-tabs .on")?.textContent === tab ? AROUND : `${LIST}, ${AROUND}`);

type Move = (el: Element, frames: Keyframe[] | PropertyIndexedKeyframes, ms: number, easing?: string) => Promise<void>;

/** First wins still show as they were; a level beaten again already is in Completed. */
const unbeaten = (wins: GdWin[]) => new Map(wins.filter((w) => !w.again).map((w) => [w.levelId, w.fromPercent]));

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

/** The next screen frame, so the climbing number moves evenly. */
async function frame(stop: AbortSignal) {
  await Promise.race([new Promise((r) => requestAnimationFrame(r)), wait(50, stop)]);
  if (stop.aborted) throw new Stopped();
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

    /** One level. `pace` shortens the ones after the first. False if its row never
     *  showed. What it leaves on screen is put away by `tidy`, once unseen. */
    async function celebrate(win: GdWin, waiting: Map<number, number>, pace: number, stop: AbortSignal, tidy: (() => void)[]) {
      const box = stageBox.current!;
      const part = <T extends HTMLElement>(name: string) => box.querySelector<T>(`.win-${name}`)!;
      const row = `[data-level="${win.levelId}"]`;
      const moves: Animation[] = [];
      const move = (el: Element, frames: Keyframe[] | PropertyIndexedKeyframes, ms: number, easing = EASE) => {
        const animation = el.animate(frames, { duration: ms * pace, easing, fill: "forwards" });
        moves.push(animation);
        const done = wait(ms * pace, stop);
        // Many are never awaited, and a skip rejects them all.
        done.catch(() => {});
        return done;
      };
      const title = part("title");
      title.textContent = win.again ? "Beaten again" : "Level complete";
      tidy.push(() => moves.splice(0).forEach((a) => a.cancel()));

      showList.current();
      await shift(() => setStage({ levelId: win.levelId, tab: win.again ? (still() ? "beaten" : "working") : undefined }, new Map(waiting)), unlessOn(win.again && still() ? TAB_NAMES.beaten : TAB_NAMES.working));
      if (win.again && !still()) {
        await confused(part, pace, stop, move);
        await shift(() => setStage({ levelId: win.levelId, tab: "beaten" }, new Map(waiting)), unlessOn(TAB_NAMES.beaten));
      }
      return await finish();

      /** The part with the card, on the level's own row. */
      async function finish() {
      const source = await find(row, stop);
      if (!source) return false;
      await wait(250, stop);
      source.scrollIntoView({ block: "center", behavior: still() ? "auto" : "smooth" });
      // The scroll, and a switch of tab, are seen before anything covers them.
      await wait(450, stop);
      const from = source.getBoundingClientRect();

      const card = part<HTMLDivElement>("card");
      const copy = source.cloneNode(true) as HTMLElement;
      copy.querySelector(".gd-row-more")?.remove();
      copy.removeAttribute("data-level");
      copy.classList.remove("fresh", "leaving");
      // Ready before it covers the row, or the picture would blink.
      const picture = copy.querySelector("img");
      if (picture) {
        picture.loading = "eager";
        await Promise.race([picture.decode().catch(() => {}), wait(300, stop)]);
      }
      card.replaceChildren(copy);
      Object.assign(card.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px` });
      const percent = copy.querySelector<HTMLElement>(".gd-row-best")!;
      const bar = part("bar").firstElementChild as HTMLElement;
      const show = (value: number) => {
        const done = value >= 100;
        percent.textContent = done ? "\u2713 100%" : `${value}%`;
        percent.className = done ? "gd-row-best done" : "gd-row-best";
        percent.style.color = done ? "" : percentColor(value);
        bar.style.width = `${value}%`;
      };
      show(win.fromPercent);
      source.style.visibility = "hidden";
      tidy.push(() => {
        source.style.visibility = "";
        card.replaceChildren();
        card.style.transform = "";
      });
      // The first paint of the stage can be slow: nothing moves until it is past.
      await frame(stop);
      await frame(stop);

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
          playWinPart("win");
          void move(card, { opacity: [0, 1] }, 200);
          void move(part("title"), { opacity: [0, 1] }, 200);
          await wait(1600, stop);
          void move(card, { opacity: 0 }, 250);
          void move(part("title"), { opacity: 0 }, 250);
          await move(part("shade"), { opacity: 0 }, 250);
          await shift(() => setStage({ levelId: win.levelId }, without(waiting, win.levelId)), released());
          return true;
        }

        playWinPart("rise");
        void move(part("shine"), { opacity: [0, 1], scale: [0.5, 1] }, 1400);
        // A small dip first, a little past the top, then at rest.
        const rise = move(
          card,
          [
            { transform: "translate(0, 0) scale(1)" },
            { transform: "translate(0, 5px) scale(0.975)", offset: 0.16 },
            { transform: `${raised} scale(1.035)`, offset: 0.76 },
            { transform: raised },
          ],
          950,
          "cubic-bezier(0.45, 0, 0.25, 1)",
        );
        await wait(620 * pace, stop);
        void move(part("bar"), { opacity: [0, 1], translate: ["-50% 10px", "-50% 0"] }, 450);

        // The climb starts before the rise has ended: slow, fast, slow. A level
        // already at 100 has nowhere to climb.
        const length = win.fromPercent >= 100 ? 0 : 1700 * pace;
        const began = performance.now();
        let shown = win.fromPercent;
        let ticked = 0;
        for (let t = length ? 0 : 1; t < 1; ) {
          await frame(stop);
          t = Math.min(1, (performance.now() - began) / length);
          const eased = t * t * t * (t * (t * 6 - 15) + 10);
          const value = Math.round(win.fromPercent + (100 - win.fromPercent) * eased);
          bar.style.width = `${win.fromPercent + (100 - win.fromPercent) * eased}%`;
          if (value !== shown) {
            percent.textContent = `${(shown = value)}%`;
            if (performance.now() - ticked > 75 && value < 100) {
              ticked = performance.now();
              playWinPart("tick", eased);
            }
          }
        }
        await rise;
        show(100);
        playWinPart("win");
        void move(card, [{ transform: raised }, { transform: `${raised} scale(1.06)`, offset: 0.3 }, { transform: `${raised} scale(0.99)`, offset: 0.68 }, { transform: raised }], 700, "ease-in-out");
        void move(percent, [{ scale: 1, opacity: 0.35 }, { scale: 1.28, opacity: 1, offset: 0.35 }, { scale: 1, opacity: 1 }], 650, "ease-in-out");
        void move(part("title"), { opacity: [0, 1], translate: ["0 18px", "0 0"] }, 600);
        void move(part("ring"), { opacity: [0.7, 0], scale: [0.4, 2.4] }, 1200);
        sparkle(box, window.innerWidth / 2, window.innerHeight / 2, 190, 1200, move);
        await wait(1500 * pace, stop);

        // Back down to its place. A new one shrinks away there and the list
        // closes up; one beaten again stays.
        for (const name of ["shine", "bar", "title"]) void move(part(name), { opacity: 0 }, 450, "ease-in-out");
        const clear = move(part("shade"), { opacity: 0 }, 900, "ease-in-out");
        // It settles flat again as it lands.
        void move(copy, { boxShadow: "0 0 0 rgb(0 0 0 / 0)" }, 750, "ease-in");
        playWinPart("fall");
        const home = move(card, [{ transform: raised }, { transform: "translate(0, 0) scale(1)" }], 750, SWING);
        if (win.again) {
          await home;
          await clear;
          // Swapped back while the two look the same, before the stage fades.
          source.style.visibility = "";
          card.replaceChildren();
          return true;
        }
        await wait(520 * pace, stop);
        void move(card, [{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.55 }], 480, "cubic-bezier(0.5, 0, 0.75, 0.4)");
        await wait(200 * pace, stop);
        // The negative margin takes the list's own gap with it.
        await move(source, { height: [`${from.height}px`, "0px"], marginBottom: ["0px", "-4px"], overflow: ["clip", "clip"] }, 520, SWING);
        await home;
        await shift(() => setStage({ levelId: win.levelId }, without(waiting, win.levelId)), released());

        const tab = [...document.querySelectorAll<HTMLElement>(".gd-tabs button")].find((b) => b.textContent === TAB_NAMES.beaten);
        if (tab) {
          tab.scrollIntoView({ block: "nearest", behavior: "smooth" });
          await wait(300, stop);
          const at = tab.getBoundingClientRect();
          playWinPart("sparkle");
          void tab.animate([{ color: "var(--muted)" }, { color: "var(--good)", offset: 0.25 }, { color: "var(--good)", offset: 0.6 }, { color: "var(--muted)" }], { duration: 1400, easing: "ease-in-out" });
          sparkle(box, at.left + at.width / 2, at.top + at.height / 2, 46, 900, move);
          await wait(1000 * pace, stop);
        }
        return true;
      }
    }

    /** The celebration starting around an empty spot, then noticing. */
    async function confused(part: <T extends HTMLElement>(name: string) => T, pace: number, stop: AbortSignal, move: Move) {
      // Once the list is there, so it is the list that sits behind.
      await find(".gd-list-tools", stop);
      await wait(250, stop);
      part("shine").style.top = "50%";
      part("lost").style.top = `${window.innerHeight / 2 - 40}px`;
      playWinPart("rise");
      void move(part("shade"), { opacity: [0, 1] }, 300);
      void move(part("shine"), { opacity: [0, 1], scale: [0.5, 0.95] }, 950);
      await wait(950 * pace, stop);
      // Everything stops, and it looks about.
      part("shine").style.animationPlayState = "paused";
      await wait(350 * pace, stop);
      playWinPart("confused");
      void move(part("lost"), [{ opacity: 0, rotate: "0deg", scale: 0.6 }, { opacity: 1, rotate: "-14deg", scale: 1.1, offset: 0.25 }, { opacity: 1, rotate: "12deg", scale: 1, offset: 0.6 }, { opacity: 1, rotate: "0deg", scale: 1 }], 800, "ease-in-out");
      await wait(1150 * pace, stop);
      void move(part("lost"), { opacity: 0 }, 250, "ease-in-out");
      void move(part("shade"), { opacity: 0 }, 350, "ease-in-out");
      await move(part("shine"), { opacity: 0 }, 350, "ease-in-out");
      part("shine").style.animationPlayState = "";
    }

    /** A burst of dots around a point, reaching about `far` pixels. */
    function sparkle(box: HTMLElement, x: number, y: number, far: number, ms: number, move: Move) {
      box.querySelectorAll<HTMLElement>(".win-spark").forEach((spark, i) => {
        const angle = (i / SPARKS) * Math.PI * 2;
        const reach = far * (1 + (i % 3) * 0.35);
        spark.style.left = `${x - 3}px`;
        spark.style.top = `${y - 3}px`;
        const end = `${Math.cos(angle) * reach}px ${Math.sin(angle) * reach * 0.7}px`;
        void move(spark, [{ opacity: 0, translate: "0 0", scale: 0.4 }, { opacity: 1, scale: 1.2, offset: 0.2 }, { opacity: 0, translate: end, scale: 0.3 }], ms + (i % 4) * 90, EASE);
      });
    }

    async function run(wins: GdWin[], real: boolean) {
      if (running || wins.length === 0) return;
      running = true;
      const stop = (current = new AbortController());
      const limit = setTimeout(() => stop.abort(), LIMIT_MS * wins.length);
      const tidy: (() => void)[] = [];
      const putAway = () => tidy.splice(0).forEach((t) => t());
      const app = document.querySelector<HTMLElement>(".shell");
      const waiting = unbeaten(wins);
      blockInput(() => stop.abort());
      if (app) app.inert = true;
      stageBox.current!.hidden = false;
      // Skipped or not, each glows the next time Completed is opened.
      addFreshWins(wins.map((w) => w.levelId));
      try {
        for (const [i, win] of wins.entries()) {
          const shown = await celebrate(win, waiting, i === 0 ? 1 : 0.6, stop.signal, tidy);
          // The last one stays put until the whole stage has faded.
          if (i < wins.length - 1) putAway();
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
        const box = stageBox.current;
        // Everything leaves together, however it ended.
        const fade = box?.animate({ opacity: [1, 0] }, { duration: 240, easing: "ease-in-out", fill: "forwards" });
        await new Promise((r) => setTimeout(r, 250));
        if (box) {
          box.hidden = true;
          // A skip can leave the rays stopped.
          box.querySelector<HTMLElement>(".win-shine")!.style.animationPlayState = "";
        }
        fade?.cancel();
        // A skip releases every level at once.
        // After a skip the rows jump too; otherwise nothing is left to change.
        // What was being moved goes back while the list is faded out.
        const release = () => {
          putAway();
          setStage(null, new Map());
        };
        if (stop.signal.aborted) await shift(release, `${LIST}, ${AROUND}`);
        else release();
        blockInput(null);
        if (app) app.inert = false;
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
        const wins = await listed((await gdWins().catch(() => [])).filter((w) => !missed.has(w.levelId)));
        if (running || wins.length === 0) return;
        // Held as soon as they are known, so the list never shows them beaten first.
        setStage(null, unbeaten(wins));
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
      <div className="win-title" />
      <div className="win-lost">?</div>
      <div className="win-card" />
      <div className="win-bar">
        <div />
      </div>
      <p className="win-skip">Esc to skip</p>
    </div>,
    document.body,
  );
}

/** Without rebeats of levels the library doesn't list as completed (beaten
 *  in the game long ago): there is no row to go to, so they are dropped. */
async function listed(wins: GdWin[]) {
  if (!wins.some((w) => w.again)) return wins;
  const overview = await gdOverview().catch(() => null);
  // Can't tell now: left for next time.
  if (!overview) return wins.filter((w) => !w.again);
  const completed = new Set(overview.levels.filter(isBeaten).map((l) => l.level.levelId));
  const unlisted = wins.filter((w) => w.again && !completed.has(w.levelId));
  await Promise.all(unlisted.map((w) => gdWinSeen(w.levelId).catch(() => {})));
  return wins.filter((w) => !unlisted.includes(w));
}

function without(map: Map<number, number>, key: number) {
  const next = new Map(map);
  next.delete(key);
  return next;
}
