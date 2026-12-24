/** The one set of line icons for menus and Settings: same grid, same weight. */
const PATHS = {
  star: <path d="m12 3 2.7 5.8 6.3.7-4.7 4.3 1.3 6.2-5.6-3.2L6.4 20l1.3-6.2L3 9.5l6.3-.7z" />,
  copy: <path d="M9 9h11v11H9zM5 15H4V4h11v1" />,
  pencil: <path d="M4 20l1-4L16 5l3 3L8 19zM14 7l3 3" />,
  folder: <path d="M3 6h6l2 2h10v11H3z" />,
  folderPlus: <path d="M3 6h6l2 2h10v11H3zM12 11v5M9.5 13.5h5" />,
  move: <path d="M3 6h6l2 2h10v11H3zM8 13.5h7M12.5 11l2.5 2.5-2.5 2.5" />,
  link: <path d="M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.700-5.700l-1.500 1.500M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.700 5.700l1.500-1.500" />,
  refresh: <path d="M20 11a8 8 0 1 0-2.3 6.7M20 5v6h-6" />,
  undo: <path d="M9 7 4 12l5 5M4 12h11a5 5 0 0 1 0 10" />,
  trash: <path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13" />,
  select: <path d="M4 4h16v16H4zM8 12l3 3 5-6" />,
  flag: <path d="M5 21V4h13l-3 4.5 3 4.5H5" />,
  percent: <path d="M19 5 5 19M7 5a2 2 0 1 0 0 4 2 2 0 0 0 0-4M17 15a2 2 0 1 0 0 4 2 2 0 0 0 0-4" />,
  play: <path d="M7 4v16l13-8z" />,
  repeat: <path d="M17 3l4 4-4 4M3 11V9a2 2 0 0 1 2-2h16M7 21l-4-4 4-4M21 13v2a2 2 0 0 1-2 2H3" />,
  remove: <path d="M6 6l12 12M18 6 6 18" />,
  plus: <path d="M12 5v14M5 12h14" />,
  sparkle: <path d="M12 3l1.8 7.2L21 12l-7.2 1.8L12 21l-1.8-7.2L3 12l7.2-1.8z" />,
  chart: <path d="M4 4v16h16M7 15l4-4 3 3 5-6" />,
  film: <path d="M3 5h18v14H3zM7 5v14M17 5v14M3 12h18" />,
  image: <path d="M3 5h18v14H3zM3 17l5-5 4 4 3-3 6 5M15.5 9.500h.01" />,
  swap: <path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4" />,
  bars: <path d="M5 20v-6M10 20V6M15 20v-9M20 20V9" />,
  mirror: <path d="M5 10v4M10 4v16M15 7v10M20 9v6" />,
  wave: <path d="M3 13c3-9 6-9 9 0s6 9 9 0" />,
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, filled }: { name: IconName; filled?: boolean }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
