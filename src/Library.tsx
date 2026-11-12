import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useMenu } from "./ContextMenu";
import { errorMessage, fileUrl, renameClip, revealInFolder, type Clip, type ClipQuery, type Folder, type SortKey } from "./api";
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
}

type Item = { kind: "folder"; folder: Folder } | { kind: "clip"; clip: Clip };

export function Library(props: Props) {
  const { clips, rootDir, currentDir, query, onQueryChange, onOpen, onOpenFolder, onClipChange, onEditClip } = props;
  const searching = query.search.trim() !== "";
  const folders = searching ? [] : props.folders;
  const items: Item[] = [
    ...folders.map((folder): Item => ({ kind: "folder", folder })),
    ...clips.map((clip): Item => ({ kind: "clip", clip })),
  ];

  return (
    <>
      <Breadcrumbs rootDir={rootDir} currentDir={currentDir} onOpenFolder={onOpenFolder} />
      <div className="toolbar">
        <input
          type="search"
          placeholder={currentDir === rootDir ? "Search all clips" : "Search this folder"}
          value={query.search}
          onChange={(e) => onQueryChange({ ...query, search: e.target.value })}
        />
        <span className="count">
          {folders.length > 0 && `${plural(folders.length, "folder")}, `}
          {plural(clips.length, "clip")}
        </span>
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
          {query.ascending ? "↑" : "↓"}
        </button>
      </div>

      {items.length === 0 ? (
        <div className="empty">
          <p>{searching ? "No clips match your search." : "No clips in this folder yet."}</p>
        </div>
      ) : (
        <Grid items={items} onOpen={onOpen} onOpenFolder={onOpenFolder} onClipChange={onClipChange} onEditClip={onEditClip} />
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

/** A grid that only renders the rows currently on screen. */
function Grid({
  items,
  onOpen,
  onOpenFolder,
  onClipChange,
  onEditClip,
}: {
  items: Item[];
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
  const rowCount = Math.ceil(items.length / columns);

  const virtualizer = useVirtualizer({
    count: rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: 3,
  });

  useEffect(() => virtualizer.measure(), [rowHeight, virtualizer]);

  return (
    <div className="grid-scroll" ref={scrollRef}>
      {width > 0 && (
        <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
          {virtualizer.getVirtualItems().map((row) => (
            <div
              key={row.key}
              className="grid-row"
              style={{
                transform: `translateY(${row.start}px)`,
                gridTemplateColumns: `repeat(${columns}, 1fr)`,
              }}
            >
              {items.slice(row.index * columns, (row.index + 1) * columns).map((item) =>
                item.kind === "folder" ? (
                  <FolderCard key={item.folder.path} folder={item.folder} onOpen={onOpenFolder} />
                ) : (
                  <ClipCard key={item.clip.id} clip={item.clip} onOpen={onOpen} onChange={onClipChange} onEdit={onEditClip} />
                ),
              )}
            </div>
          ))}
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
  // Clips sit in a fixed stack. The one under the mouse lifts, and its
  // neighbours lift a little less, so a ripple follows the cursor.
  const [hover, setHover] = useState<number | null>(null);
  const n = folder.thumbs.length;
  const pick = (e: React.MouseEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setHover(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n))));
  };
  return (
    <button
      className="card folder"
      onClick={() => onOpen(folder.path)}
      onMouseMove={pick}
      onMouseLeave={() => setHover(null)}
      title={folder.path}
    >
      <div className="folder-art">
        {folder.thumbs.map((thumb, i) => {
          const depth = i;
          const lift = hover === null ? 0 : [1, 0.4, 0.12][Math.abs(i - hover)] ?? 0;
          return (
            <img
              key={thumb}
              className="folder-clip"
              style={{
                zIndex: lift === 1 ? 20 : 10 - depth,
                transform: `translate(${depth * 8}%, ${-depth * 4 - lift * 26}%) scale(${1 - depth * 0.05})`,
                filter: `brightness(${1 - depth * 0.18 + lift * 0.25})`,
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
