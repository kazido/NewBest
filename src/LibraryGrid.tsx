import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type Clip, type Folder } from "./api";
import { ClipCard, FolderCard } from "./LibraryCards";
import { plural } from "./format";
import type { Selection } from "./useClipSelection";

const MIN_CARD_WIDTH = 190;
const GAP = 24;
const CARD_TEXT_HEIGHT = 32;
export type Item = { kind: "clip"; clip: Clip };
export interface Section {
  title?: string;
  count?: number;
  items: Item[];
  /** A shelf: one row of this folder's newest clips under its name. */
  folder?: Folder;
  /** Folder tiles, side by side, for folders too small for a shelf. */
  folders?: Folder[];
  /** The game this section is named after, so its clips leave out the game icon. */
  hideGame?: string;
}
type Row =
  | { kind: "hero" }
  | { kind: "header"; title: string; count?: number; folder?: Folder; more?: boolean }
  | { kind: "items"; items: Item[]; hideGame?: string }
  | { kind: "folders"; folders: Folder[] };
const HEADER_HEIGHT = 56;

/** A grid that only renders the rows currently on screen. */
export function Grid({
  sections,
  onOpen,
  onOpenFolder,
  onClipChange,
  selection,
  focusClipId,
  onFocused,
  hero,
  onColumns,
}: {
  /** Told how many cards fit in a row, so the library can decide which folders get a shelf. */
  onColumns?: (columns: number) => void;
  /** A banner shown edge to edge above the first row, scrolling with the grid. */
  hero?: { node: ReactNode; height: number };
  focusClipId: number | null;
  onFocused?: () => void;
  sections: Section[];
  onOpen: (clip: Clip) => void;
  onOpenFolder: (path: string) => void;
  onClipChange: (clip: Clip) => void;
  selection: Selection;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth - GAP * 2);
    // Measure now, before the first paint (and before a page transition takes
    // its picture), not only when the observer first reports a frame later.
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const columns = Math.max(1, Math.floor((width + GAP) / (MIN_CARD_WIDTH + GAP)));
  const cardWidth = (width - GAP * (columns - 1)) / columns;
  const rowHeight = Math.round((cardWidth * 9) / 16) + CARD_TEXT_HEIGHT + GAP;
  // Before paint, so the library re-sorts folders into tiles and shelves without a visible jump.
  useLayoutEffect(() => {
    if (width > 0) onColumns?.(columns);
  }, [columns, width, onColumns]);

  const rows = useMemo(() => {
    const out: Row[] = hero ? [{ kind: "hero" }] : [];
    for (const section of sections) {
      if (section.folders) {
        if (section.title) out.push({ kind: "header", title: section.title, count: section.folders.length });
        for (let at = 0; at < section.folders.length; at += columns) {
          out.push({ kind: "folders", folders: section.folders.slice(at, at + columns) });
        }
        continue;
      }
      if (section.folder) {
        // A shelf shows one row; "See all" opens the folder for the rest.
        const folder = section.folder;
        out.push({ kind: "header", title: folder.name, count: folder.clipCount, folder, more: folder.clipCount > columns });
        if (section.items.length > 0) out.push({ kind: "items", items: section.items, hideGame: section.hideGame });
        continue;
      }
      if (section.title) out.push({ kind: "header", title: section.title, count: section.count });
      for (let at = 0; at < section.items.length; at += columns) {
        out.push({ kind: "items", items: section.items.slice(at, at + columns), hideGame: section.hideGame });
      }
    }
    return out;
  }, [sections, columns, !!hero]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    // The banner starts in the top padding (it bleeds to the edges), so it takes that much less room.
    estimateSize: (i) => (rows[i].kind === "hero" ? (hero?.height ?? 0) - GAP + 8 : rows[i].kind === "header" ? HEADER_HEIGHT : rowHeight),
    overscan: 3,
  });

  useEffect(() => virtualizer.measure(), [rowHeight, rows, virtualizer, hero?.height]);

  // Coming back from the player: bring the clip you were just watching into view and focus it.
  useEffect(() => {
    if (focusClipId === null || width === 0) return;
    const at = rows.findIndex((r) => r.kind === "items" && r.items.some((i) => i.kind === "clip" && i.clip.id === focusClipId));
    if (at < 0) return;
    virtualizer.scrollToIndex(at, { align: "center" });
    const timer = setTimeout(() => {
      const card = document.querySelector<HTMLElement>(`[data-clip-id="${focusClipId}"]`);
      card?.focus({ preventScroll: true });
      onFocused?.();
    }, 80);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusClipId, width, rows.length]);

  return (
    <div className="grid-scroll" ref={scrollRef}>
      {width > 0 && (
        <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {virtualizer.getVirtualItems().map((vrow) => {
            const row = rows[vrow.index];
            if (!row) return null;
            if (row.kind === "hero") return (
              <div key={vrow.key} className="grid-hero" style={{ height: hero?.height, transform: `translateY(${vrow.start}px)` }}>
                {hero?.node}
              </div>
            );
            if (row.kind === "header" && row.folder) {
              const folder = row.folder;
              return (
                <div key={vrow.key} className="grid-row section-title shelf-head" data-drop-dir={folder.path} title={folder.path}
                  style={{ transform: `translateY(${vrow.start}px)`, display: "flex" }}>
                  <button className="shelf-name" onClick={() => onOpenFolder(folder.path)}>{folder.name}</button>
                  <span className="muted">{plural(folder.clipCount, "clip")}</span>
                  {row.more && <button className="shelf-all" onClick={() => onOpenFolder(folder.path)}>See all</button>}
                </div>
              );
            }
            return row.kind === "header" ? (
              <div key={vrow.key} className="grid-row section-title" style={{ transform: `translateY(${vrow.start}px)`, display: "flex" }}>
                {row.title}
                {row.count !== undefined && <span className="muted">{row.count}</span>}
              </div>
            ) : (
              <div
                key={vrow.key}
                className="grid-row"
                style={{
                  transform: `translateY(${vrow.start}px)`,
                  gridTemplateColumns: `repeat(${columns}, 1fr)`,
                }}
              >
                {row.kind === "folders"
                  ? row.folders.map((folder) => <FolderCard key={folder.path} folder={folder} onOpen={onOpenFolder} />)
                  : row.items.map((item) => (
                      <ClipCard key={item.clip.id} clip={item.clip} onOpen={onOpen} onChange={onClipChange} selection={selection} hideGame={row.hideGame} />
                    ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
