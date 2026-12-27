import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { errorMessage, gdHistory, type Clip, type GdLevelSummary, type GdMark, type GdRise } from "./api";
import { useActivityCard } from "./GdActivity";
import { bestsCard, closestCard, completionsCard, useResumeCard, type Completion } from "./GdCards";
import { useLevelColorChanges } from "./gdBannerPick";
import type { Faces } from "./GdDifficulty";
import { GdRoulette, rouletteLevels } from "./GdRoulette";
import { GdSidePanels, type SidePanel } from "./GdSidePanels";
import { useNotice } from "./Notice";
import { useFillWindow } from "./useFillWindow";

interface Props {
  className?: string;
  /** Changes when the game has told something new. */
  version: number;
  /** Showing the challenges rather than the levels. */
  challenges: boolean;
  levels: GdLevelSummary[];
  /** Levels and challenges alike, for the calendar. */
  allLevels: GdLevelSummary[];
  /** Attempts by level ID. */
  attempts: Record<number, number>;
  /** The levels beaten last, newest first, each with its completion video if any. */
  completions: Completion[];
  /** The wishlist, on the pages that have one. */
  todo?: ReactNode;
  faces: Faces | null;
  onOpenLevel: (levelId: number) => void;
  /** Open a clip; `list` is what the player's previous/next walk. */
  onOpenClip: (clip: Clip, list: Clip[]) => void;
  /** The level list. */
  children: ReactNode;
}

type History = { marks: GdMark[]; rises: GdRise[] };

// Kept so the cards are there at once on coming back.
let remembered: History | null = null;

/** The front page's two columns: the levels, and beside them the cards. Narrow
 *  windows put the cards underneath. */
export function GdColumns({ className, version, challenges, levels, allLevels, attempts, completions, todo, faces, onOpenLevel, onOpenClip, children }: Props) {
  const [history, setHistory] = useState(remembered);
  const notify = useNotice();
  useEffect(() => {
    let current = true;
    gdHistory()
      .then((found) => current && setHistory((remembered = found)))
      .catch((e) => notify(errorMessage(e), "bad"));
    return () => {
      current = false;
    };
  }, [version, notify]);

  useLevelColorChanges();
  const box = useRef<HTMLDivElement>(null);
  const fill = useFillWindow(box);
  const activity = useActivityCard(version, history?.marks, allLevels, onOpenLevel);
  const resume = useResumeCard(levels, history?.marks, onOpenLevel);
  const spinnable = challenges ? null : rouletteLevels(levels);
  const panels = [
    closestCard(levels, faces, onOpenLevel),
    completionsCard(completions, attempts, onOpenLevel, onOpenClip),
    todo ? { id: "todo" as const, body: todo } : null,
    activity,
    history && bestsCard(levels, history.rises, onOpenLevel),
    resume,
    spinnable && { id: "roulette" as const, body: <GdRoulette list={spinnable} onOpen={onOpenLevel} /> },
  ].filter((p): p is SidePanel => !!p);

  return (
    <div ref={box} className={["gd-columns-box", fill && "filled", className].filter(Boolean).join(" ")} style={fill ? ({ "--fill": `${fill}px` } as CSSProperties) : undefined}>
      <div className="gd-columns">
        {children}
        <GdSidePanels panels={panels} />
      </div>
    </div>
  );
}
