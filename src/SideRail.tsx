import type { ReactNode } from "react";
import { useGameIcons } from "./GameIcons";
import type { View } from "./navigation";

const ITEMS: { view: View; label: string; icon: ReactNode }[] = [
  {
    view: "library",
    label: "Clips",
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
        <rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" />
        <rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" />
      </svg>
    ),
  },
  {
    view: "cleanup",
    label: "Cleanup",
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 5h17M3 11h8M3 17h5M12 16l3 3 6-8" />
      </svg>
    ),
  },
  {
    view: "storage",
    label: "Storage",
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <ellipse cx="12" cy="6" rx="8" ry="3" />
        <path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" />
      </svg>
    ),
  },
  {
    view: "guide",
    label: "Guide",
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="9" /><path d="M9.5 9.5a2.5 2.5 0 114 2c-.9.6-1.5 1.1-1.5 2.2M12 17h0" />
      </svg>
    ),
  },
  {
    view: "settings",
    label: "Settings",
    icon: (
      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h12M20 18h0" /><circle cx="16" cy="6" r="2" /><circle cx="8" cy="12" r="2" /><circle cx="18" cy="18" r="2" />
      </svg>
    ),
  },
];

/** The slim bar down the left: Geometry Dash first, then everything else. */
export function SideRail({ view, onProgress, onClips, onOpen, children }: {
  view: View;
  onProgress: () => void;
  onClips: () => void;
  onOpen: (view: View) => void;
  /** Shown under the buttons. */
  children?: ReactNode;
}) {
  const gameIcon = useGameIcons().icon("Geometry Dash");
  return (
    <nav className="rail">
      <button className={view === "gd" ? "rail-item rail-main active" : "rail-item rail-main"} onClick={onProgress}>
        {gameIcon ? (
          <img src={gameIcon} alt="" draggable={false} />
        ) : (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
            <rect x="4" y="4" width="16" height="16" rx="1" /><rect x="9" y="9" width="6" height="6" />
          </svg>
        )}
        Geometry Dash
      </button>
      {ITEMS.map((item) => (
        <button
          key={item.view}
          data-tour={`nav-${item.view}`}
          // Guide and Settings sit at the bottom.
          className={["rail-item", view === item.view && "active", item.view === "guide" && "low"].filter(Boolean).join(" ")}
          onClick={() => (item.view === "library" ? onClips() : onOpen(item.view))}
        >
          {item.icon}
          {item.label}
        </button>
      ))}
      {children}
    </nav>
  );
}
