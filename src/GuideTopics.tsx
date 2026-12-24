import type { ReactNode } from "react";
import { APP_NAME } from "./appName";
import { prettyHotkey, type SettingsPage } from "./SettingsView";
import { Difficulty, type Faces } from "./GdDifficulty";
import { TAB_NAMES } from "./gdLevelSort";

export interface GuideLinks {
  onTracker: () => void;
  onClips: () => void;
  onSettings: (page: SettingsPage) => void;
}

interface Topic {
  title: string;
  /** A small made-up example of the thing, drawn in the app's own colors. */
  picture: ReactNode;
  text: ReactNode;
  link?: { label: string; go: () => void };
}

const row = (face: string, faces: Faces | null, name: string, best: string, done = false) => (
  <span className="ex-row">
    <span className="ex-face">
      <Difficulty name={face} faces={faces} />
    </span>
    <span className="ex-name">{name}</span>
    <span className={done ? "ex-best done" : "ex-best"}>{best}</span>
  </span>
);

const bar = (from: number, to: number) => (
  <span className="ex-bar">
    <span style={{ left: `${from}%`, width: `${to - from}%` }} />
  </span>
);

/** Short visual explanations of each part of the app. */
export function GuideTopics({ faces, hotkey, onTracker, onClips, onSettings }: GuideLinks & { faces: Faces | null; hotkey: string }) {
  const shortcut = prettyHotkey(hotkey);
  const tracker = { label: "Open the Tracker", go: onTracker };
  const topics: Topic[] = [
    {
      title: "Add your levels",
      picture: (
        <>
          {row("Hard Demon", faces, "A level you finished", "\u2713 100%", true)}
          {row("Insane", faces, "One in progress", "64%")}
        </>
      ),
      text: (
        <>
          Press <strong>Add level</strong>, search for it, then mark it completed or enter your best %. They are sorted into {TAB_NAMES.working}, {TAB_NAMES.fun} and {TAB_NAMES.beaten}.
        </>
      ),
      link: tracker,
    },
    {
      title: "Capture a run",
      picture: (
        <span className="ex-center">
          <span className="ex-button">Capture</span>
          <span className="muted">or</span>
          <kbd>Alt</kbd>+<kbd>S</kbd>
        </span>
      ),
      text: (
        <>
          Pause after a good run and press <strong>Capture</strong> to keep that attempt. Your save key (<span className="keys"><kbd>Alt</kbd>+<kbd>S</kbd></span> unless you changed it) keeps the last stretch of play.
        </>
      ),
    },
    {
      title: "Runs and progress",
      picture: (
        <>
          <span className="ex-label">Progress from 0</span>
          {bar(0, 64)}
          <span className="ex-label">Start positions and practice</span>
          {bar(48, 100)}
        </>
      ),
      text: "Open a level to see your runs. Click its attempts number to open the history chart, when there is one.",
      link: tracker,
    },
    {
      title: "Start position copies",
      picture: (
        <span className="ex-center">
          <span className="ex-chip">Level (startpos copy)</span>
          <span className="muted">{"\u2192"}</span>
          <span className="ex-chip on">Level</span>
        </span>
      ),
      text: (
        <>
          In a level's menu, open <strong>Attempts and copies</strong> and link the copy. Its clips then count as start position runs. A dot on the menu means there is one to check.
        </>
      ),
    },
    {
      title: "Tags add themselves",
      picture: (
        <span className="ex-chips">
          {["Completion", "New best", "Worst fail", "Fluke", "Choke", "Start position"].map((tag) => (
            <span key={tag} className="ex-chip">
              {tag}
            </span>
          ))}
        </span>
      ),
      text: `${APP_NAME} works these out from each run. There is nothing to type.`,
    },
    {
      title: "Wishlist and favorites",
      picture: (
        <>
          <span className="ex-label">Wishlist {"\u2728"}</span>
          {row("Extreme Demon", faces, "Some day", "\u2013")}
          <span className="ex-row">
            <span className="ex-star">{"\u2605"}</span>
            <span className="ex-name">A favorite</span>
          </span>
        </>
      ),
      text: "Right-click a level to make it a favorite or wish for it. Drag wishlist levels into the order you want to beat them.",
      link: tracker,
    },
    {
      title: "Videos of a level",
      picture: (
        <span className="ex-strip">
          <span style={{ flex: 2 }}>12%</span>
          <span style={{ flex: 3 }}>47%</span>
          <span style={{ flex: 5 }}>100%</span>
        </span>
      ),
      text: (
        <>
          <strong>Make level video</strong> in a level's menu joins your runs into one. <strong>Add video</strong> brings in old recordings, and <strong>YouTube link</strong> keeps your upload beside the name.
        </>
      ),
    },
    {
      title: "Player cards",
      picture: (
        <span className="ex-center">
          <span className="ex-card">Hardest</span>
          <span className="ex-card">Demons</span>
        </span>
      ),
      text: (
        <>
          Press <strong>Card</strong> on the player bar to copy or save a picture of your hardest level or your demons.
        </>
      ),
      link: tracker,
    },
    {
      title: "All your clips",
      picture: (
        <span className="ex-clips">
          {Array.from({ length: 6 }, (_, i) => (
            <span key={i} />
          ))}
        </span>
      ),
      text: "Clips holds every recording, other games too, sorted by game. Cleanup goes through them one at a time to keep or delete, and Storage shows what takes space.",
      link: { label: "Open Clips", go: onClips },
    },
    {
      title: "Themes and keys",
      picture: (
        <span className="ex-center">
          <kbd>{shortcut}</kbd>
          <kbd>Ctrl</kbd>+<kbd>+</kbd>
          <kbd>Ctrl</kbd>+<kbd>{"\u2212"}</kbd>
        </span>
      ),
      text: (
        <>
          The diamond above Guide changes the theme. <kbd>{shortcut}</kbd> shows or hides {APP_NAME}, and <kbd>Ctrl</kbd> with + or {"\u2212"} changes its size.
        </>
      ),
      link: { label: "Open Settings", go: () => onSettings("app") },
    },
  ];

  return (
    <div className="guide-topics">
      {topics.map((t) => (
        <section key={t.title} className="guide-topic">
          <div className="ex" aria-hidden>
            {t.picture}
          </div>
          <h3>{t.title}</h3>
          <p>{t.text}</p>
          {t.link && (
            <button className="link" onClick={t.link.go}>
              {t.link.label}
            </button>
          )}
        </section>
      ))}
    </div>
  );
}
