import { Fragment, type ReactNode } from "react";
import type { View } from "./navigation";
import { Select } from "./Select";
import { THEME_OPTIONS, type ThemeName } from "./useTheme";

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

/** The slim bar down the left: the tracker first, then everything else. */
export function SideRail({ view, theme, onThemeChange, onProgress, onClips, onOpen }: {
  view: View;
  theme: ThemeName;
  onThemeChange: (theme: ThemeName) => void;
  onProgress: () => void;
  onClips: () => void;
  onOpen: (view: View) => void;
}) {
  return (
    <nav className="rail">
      <button className={view === "gd" ? "rail-item active" : "rail-item"} onClick={onProgress}>
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 4v16h16M8 15l3.5-5 3 3L20 6" />
        </svg>
        Tracker
      </button>
      {ITEMS.map((item) => (
        <Fragment key={item.view}>
          {/* The theme, Guide and Settings sit at the bottom. */}
          {item.view === "guide" && (
            <>
            {/* The front page puts its Cards button here (GdSidePanels). */}
            <div id="rail-slot" className="low" />
            <Select
              className="rail-item"
              title="Theme"
              aria-label="Theme"
              icon={<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1l11 11-11 11L1 12z" fill="var(--accent)" /></svg>}
              value={theme}
              options={THEME_OPTIONS}
              onChange={onThemeChange}
            />
            </>
          )}
          <button
            className={view === item.view ? "rail-item active" : "rail-item"}
            onClick={() => (item.view === "library" ? onClips() : onOpen(item.view))}
          >
            {item.icon}
            {item.label}
          </button>
        </Fragment>
      ))}
    </nav>
  );
}
