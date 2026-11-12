import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useMenu } from "./ContextMenu";
import { errorMessage, fileUrl, renameClip, revealInFolder, setFavorite, type Clip, type ClipQuery, type Folder, type SortKey } from "./api";
import { formatBytes, formatDate, formatDuration, formatFps } from "./format";

const MIN_CARD_WIDTH = 260;
const GAP = 16;
const CARD_TEXT_HEIGHT = 60;

const SORTS: { key: SortKey; label: string }[] = [
  { key: "date", label: "Date" },
  { key: "name", label: "Name" },
  { key: "duration", label: "Duration" },
  { key: "size", label: "File size" },
];

interface Props {
  clips: Clip[];
  /** Subfolders of the current folder. Hidden while searching. */
  folders: Folder[];
  /** The clips folder chosen in Settings. */
  rootDir: string;
  /** The folder being shown: `rootDir` or something inside it. */
  currentDir: string;
  query: ClipQuery;
  onQueryChange: (query: ClipQuery) => void;
  onOpen: (clip: Clip) => void;
  onClipChange: (clip: Clip) => void;
  onEditClip: (clip: Clip) => void;
  onOpenFolder: (path: string) => void;
  layout: "folders" | "all";
  groupBy: GroupBy;
  onGroupByChange: (g: GroupBy) => void;
  /** "" for every game, NO_GAME for clips without one, or a game name. */
  gameFilter: string;
  onGameFilterChange: (game: string) => void;
  /** Tells the app the clips in the order they are shown, for the player's arrows. */
  onOrder: (clips: Clip[]) => void;
}

type GroupBy = "none" | "game" | "month";
const NO_GAME = "\u0000none";

type Item = { kind: "folder"; folder: Folder } | { kind: "clip"; clip: Clip };
interface Section {
  title?: string;
  count?: number;
  items: Item[];
}

function monthLabel(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/** Folders first, then favourites, then the rest (grouped if asked). */
function buildSections(folders: Folder[], clips: Clip[], groupBy: GroupBy, gameFilter: string): Section[] {
  const shown = gameFilter
    ? clips.filter((c) => (gameFilter === NO_GAME ? !c.game : c.game === gameFilter))
    : clips;
  const sections: Section[] = [];
  if (folders.length > 0 && !gameFilter) {
    sections.push({ items: folders.map((folder): Item => ({ kind: "folder", folder })) });
  }
  const asItems = (list: Clip[]) => list.map((clip): Item => ({ kind: "clip", clip }));
  const favorites = shown.filter((c) => c.favorite);
  const rest = shown.filter((c) => !c.favorite);
  if (favorites.length > 0) sections.push({ title: "\u2605 Favorites", count: favorites.length, items: asItems(favorites) });

  if (groupBy === "none") {
    if (rest.length > 0) {
      const title = favorites.length > 0 ? "All clips" : undefined;
      sections.push({ title, count: rest.length, items: asItems(rest) });
    }
    return sections;
  }
  const groups = new Map<string, Clip[]>();
  for (const clip of rest) {
    const key = groupBy === "game" ? (clip.game ?? "No game") : monthLabel(clip.createdAtMs);
    groups.set(key, [...(groups.get(key) ?? []), clip]);
  }
  let keys = [...groups.keys()];
  if (groupBy === "game") {
    keys.sort((a, b) => (a === "No game" ? 1 : b === "No game" ? -1 : a.localeCompare(b)));
  }
  for (const key of keys) sections.push({ title: key, count: groups.get(key)!.length, items: asItems(groups.get(key)!) });
  return sections;
}

export function Library(props: Props) {
  const { clips, rootDir, currentDir, query, onQueryChange, onOpen, onOpenFolder, onClipChange, onEditClip } = props;
  const { groupBy, gameFilter, onOrder } = props;
  const searching = query.search.trim() !== "";
  const folders = searching ? [] : props.folders;
  const games = useMemo(
    () => [...new Set(clips.map((c) => c.game).filter((g): g is string => !!g))].sort((a, b) => a.localeCompare(b)),
    [clips],
  );
  const sections = useMemo(
    () => buildSections(folders, clips, groupBy, gameFilter),
    [folders, clips, groupBy, gameFilter],
  );
  const shownClips = sections.flatMap((s) => s.items.flatMap((i) => (i.kind === "clip" ? [i.clip] : [])));
  useEffect(() => {
    onOrder(shownClips);
  });
  const empty = sections.length === 0;

  return (
    <>
      {props.layout === "folders" && (
        <Breadcrumbs rootDir={rootDir} currentDir={currentDir} onOpenFolder={onOpenFolder} />
      )}
      <div className="toolbar">
        <input
          type="search"
          placeholder={currentDir === rootDir || props.layout === "all" ? "Search all clips" : "Search this folder"}
          value={query.search}
          onChange={(e) => onQueryChange({ ...query, search: e.target.value })}
        />
        <span className="count">
          {folders.length > 0 && `${plural(folders.length, "folder")}, `}
          {plural(shownClips.length, "clip")}
        </span>
        <label className="sort">
          Game
          <select value={gameFilter} onChange={(e) => props.onGameFilterChange(e.target.value)}>
            <option value="">All games</option>
            {games.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
            <option value={NO_GAME}>No game</option>
          </select>
        </label>
        <label className="sort">
          Group by
          <select value={groupBy} onChange={(e) => props.onGroupByChange(e.target.value as GroupBy)}>
            <option value="none">Nothing</option>
            <option value="game">Game</option>
            <option value="month">Month</option>
          </select>
        </label>
        <label className="sort">
          Sort by
          <select
            value={query.sort}
            onChange={(e) => onQueryChange({ ...query, sort: e.target.value as SortKey })}
          >
            {SORTS.map((s) => (
              <option key={s.key} value={s.key}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <button
          onClick={() => onQueryChange({ ...query, ascending: !query.ascending })}
          title={query.ascending ? "Ascending" : "Descending"}
          aria-label="Toggle sort direction"
        >
          {query.ascending ? "\u2191" : "\u2193"}
        </button>
      </div>

      {empty ? (
        <div className="empty">
          <p>{searching || gameFilter ? "No clips match." : "No clips in this folder yet."}</p>
        </div>
      ) : (
        <Grid
          sections={sections}
          onOpen={onOpen}
          onOpenFolder={onOpenFolder}
          onClipChange={onClipChange}
          onEditClip={onEditClip}
        />
      )}
    </>
  );
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/** "Videos › Rocket League › Montage", each part clickable. */
function Breadcrumbs({
  rootDir,
  currentDir,
  onOpenFolder,
}: Pick<Props, "rootDir" | "currentDir" | "onOpenFolder">) {
  const separator = rootDir.includes("\\") ? "\\" : "/";
  const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
  const inside = currentDir.startsWith(rootDir) ? currentDir.slice(rootDir.length) : "";

  const crumbs = [{ name: lastPart(rootDir), path: rootDir }];
  for (const part of inside.split(/[\\/]/).filter(Boolean)) {
    const parent = crumbs[crumbs.length - 1].path;
    crumbs.push({ name: part, path: `${parent}${separator}${part}` });
  }

  return (
    <nav className="breadcrumbs" aria-label="Folder">
      {crumbs.map((crumb, i) =>
        i === crumbs.length - 1 ? (
          <span key={crumb.path} className="crumb current">
            {crumb.name}
          </span>
        ) : (
          <span key={crumb.path}>
            <button className="crumb" onClick={() => onOpenFolder(crumb.path)}>
              {crumb.name}
            </button>
            <span className="muted"> › </span>
          </span>
        ),
      )}
    </nav>
  );
}

type Row = { kind: "header"; title: string; count?: number } | { kind: "items"; items: Item[] };
const HEADER_HEIGHT = 44;

/** A grid that only renders the rows currently on screen. */
function Grid({
  sections,
  onOpen,
  onOpenFolder,
  onClipChange,
  onEditClip,
}: {
  sections: Section[];
  onOpen: (clip: Clip) => void;
  onOpenFolder: (path: string) => void;
  onClipChange: (clip: Clip) => void;
  onEditClip: (clip: Clip) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth - GAP * 2));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const columns = Math.max(1, Math.floor((width + GAP) / (MIN_CARD_WIDTH + GAP)));
  const cardWidth = (width - GAP * (columns - 1)) / columns;
  const rowHeight = Math.round((cardWidth * 9) / 16) + CARD_TEXT_HEIGHT + GAP;

  const rows = useMemo(() => {
    const out: Row[] = [];
    for (const section of sections) {
      if (section.title) out.push({ kind: "header", title: section.title, count: section.count });
      for (let at = 0; at < section.items.length; at += columns) {
        out.push({ kind: "items", items: section.items.slice(at, at + columns) });
      }
    }
    return out;
  }, [sections, columns]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (rows[i].kind === "header" ? HEADER_HEIGHT : rowHeight),
    overscan: 3,
  });

  useEffect(() => virtualizer.measure(), [rowHeight, rows, virtualizer]);

  return (
    <div className="grid-scroll" ref={scrollRef}>
      {width > 0 && (
        <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {virtualizer.getVirtualItems().map((vrow) => {
            const row = rows[vrow.index];
            if (!row) return null;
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
                {row.items.map((item) =>
                  item.kind === "folder" ? (
                    <FolderCard key={item.folder.path} folder={item.folder} onOpen={onOpenFolder} />
                  ) : (
                    <ClipCard key={item.clip.id} clip={item.clip} onOpen={onOpen} onChange={onClipChange} onEdit={onEditClip} />
                  ),
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ClipCard({
  clip,
  onOpen,
  onChange,
  onEdit,
}: {
  clip: Clip;
  onOpen: (clip: Clip) => void;
  onChange: (clip: Clip) => void;
  onEdit: (clip: Clip) => void;
}) {
  const showMenu = useMenu();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(clip.title);

  async function saveName() {
    setRenaming(false);
    if (!name.trim() || name.trim() === clip.title) return;
    try {
      onChange(await renameClip(clip.id, name));
    } catch (e) {
      alert(errorMessage(e));
    }
  }

  return (
    <div
      className="card"
      role="button"
      tabIndex={0}
      onClick={() => onOpen(clip)}
      onKeyDown={(e) => e.target === e.currentTarget && e.key === "Enter" && onOpen(clip)}
      onContextMenu={(e) =>
        showMenu(e, [
          { label: "Open", onClick: () => onOpen(clip) },
          { label: clip.favorite ? "Remove from favorites" : "Add to favorites", onClick: () => setFavorite(clip.id, !clip.favorite).then(onChange).catch((err) => alert(errorMessage(err))) },
          { label: "Rename", onClick: () => { setName(clip.title); setRenaming(true); } },
          { label: "Name and game…", onClick: () => onEdit(clip) },
          { label: "Show in folder", onClick: () => revealInFolder(clip.path).catch((e) => alert(errorMessage(e))) },
        ])
      }
      title={clip.fileName}
    >
      <div className="card-thumb">
        {clip.thumbPath ? (
          <img src={fileUrl(clip.thumbPath)} alt="" loading="lazy" decoding="async" />
        ) : (
          <span className="muted">{clip.status === "pending" ? "Processing…" : "No thumbnail"}</span>
        )}
        <button
          className={clip.favorite ? "star on" : "star"}
          title={clip.favorite ? "Remove from favorites" : "Add to favorites"}
          aria-label="Favorite"
          onClick={(e) => {
            e.stopPropagation();
            setFavorite(clip.id, !clip.favorite).then(onChange).catch((err) => alert(errorMessage(err)));
          }}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill={clip.favorite ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
            <path d="M12 2.5l2.9 6.1 6.6.8-4.9 4.6 1.3 6.6L12 17.4l-5.9 3.2 1.3-6.6L2.5 9.4l6.6-.8z" />
          </svg>
        </button>
        <span className="badge duration">{formatDuration(clip.durationMs)}</span>
        {clip.audioTracks > 1 && <span className="badge tracks">{clip.audioTracks} audio</span>}
      </div>
      {renaming ? (
        <input
          className="card-title-input"
          value={name}
          autoFocus
          onFocus={(e) => e.target.select()}
          onChange={(e) => setName(e.target.value)}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") saveName();
            if (e.key === "Escape") setRenaming(false);
          }}
          onBlur={saveName}
        />
      ) : (
        <div
          className="card-title editable"
          title="Click to rename"
          onClick={(e) => {
            e.stopPropagation();
            setName(clip.title);
            setRenaming(true);
          }}
        >
          {clip.title}
        </div>
      )}
      <div className="card-meta">
        {clip.height}p{formatFps(clip)} · {formatBytes(clip.sizeBytes)} · {formatDate(clip.createdAtMs)}
      </div>
    </div>
  );
}

function FolderCard({ folder, onOpen }: { folder: Folder; onOpen: (path: string) => void }) {
  // The clips form a carousel: the one the mouse is over (left to right
  // across the card) slides to the middle, and the others fan out behind it.
  const [active, setActive] = useState(0);
  const n = folder.thumbs.length;
  const pick = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setActive(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n))));
  };
  return (
    <button
      className="card folder"
      onClick={() => onOpen(folder.path)}
      onMouseMove={pick}
      onMouseLeave={() => setActive(0)}
      title={folder.path}
    >
      <div className="folder-art">
        {folder.thumbs.map((thumb, i) => {
          const d = i - active;
          const away = Math.abs(d);
          return (
            <img
              key={thumb}
              className="folder-clip"
              style={{
                zIndex: 10 - away,
                transform: `translateX(${d * 30}%) scale(${1 - away * 0.12})`,
                filter: `brightness(${1 - away * 0.28})`,
              }}
              src={fileUrl(thumb)}
              alt=""
              loading="lazy"
              decoding="async"
            />
          );
        })}
      </div>
      <div className="card-title">{folder.name}</div>
      <div className="card-meta">{plural(folder.clipCount, "clip")}</div>
    </button>
  );
}
