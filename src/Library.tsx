import { useCallback, useEffect, useMemo, useState } from "react";
import { useMenu } from "./ContextMenu";
import { useNotice } from "./Notice";
import * as mpv from "./mpv";
import { ConfirmDelete, GameDialog, NewFolderDialog, SelectionBar, TagDialog } from "./BulkActions";
import { AddClipsDialog } from "./MoveDialogs";
import { FilterMenu } from "./FilterMenu";
import { errorMessage, createFolder, deleteClips, listClips, listGames, listTagInfos, setClipGame, setClipTags, type Clip, type ClipQuery, type Folder } from "./api";
import { Grid, type Item, type Section } from "./LibraryGrid";
import { useClipSelection } from "./useClipSelection";
import { BANNER_HEIGHT, LibraryBanner, useLatestClip } from "./LibraryBanner";
import { plural } from "./format";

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
  onOpenFolder: (path: string) => void;
  layout: "folders" | "all";
  onLayoutChange: (layout: "folders" | "all") => void;
  filters: Filters;
  onFiltersChange: (filters: Filters) => void;
  /** Tells the app the clips in the order they are shown, for the player's arrows. */
  onOrder: (clips: Clip[]) => void;
  /** The clip that was just closed in the player: scrolled to and highlighted on return. */
  focusClipId?: number | null;
  /** Called once the clip has been focused, so it is not focused again. */
  onFocused?: () => void;
  /** Reload the lists after clips were removed. */
  onRefresh: () => void;
  /** True while the lists are being fetched. */
  loading?: boolean;
}

export type GroupBy = "none" | "game" | "month";
const NO_GAME = "\u0000none"; // clips without a game only match when no game is selected

/** What the Filters popup controls. An empty `games` list means every game. */
export interface Filters {
  games: string[];
  tags: string[];
  favoritesOnly: boolean;
  groupBy: GroupBy;
}
export const DEFAULT_FILTERS: Filters = { games: [], tags: [], favoritesOnly: false, groupBy: "none" };

function monthLabel(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

const GROUP_LABELS: Record<Exclude<GroupBy, "none">, string> = { game: "Grouped by game", month: "Grouped by month" };

function lastPart(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

/** Folders first (small ones as tiles, ones that fill a row as shelves), then favourites,
 *  then the rest (grouped if asked). `folderName` is the open folder's name, if any. */
function buildSections(
  folders: Folder[], clips: Clip[], filters: Filters, shelves: Map<string, Clip[]>, columns: number, folderName?: string,
): Section[] {
  const { groupBy, games, favoritesOnly } = filters;
  const wantedTags = filters.tags ?? [];
  const filtering = games.length > 0 || wantedTags.length > 0 || favoritesOnly;
  const shown = clips.filter(
    (c) =>
      (games.length === 0 || games.includes(c.game ?? NO_GAME)) &&
      (wantedTags.length === 0 || c.tags.some((t) => wantedTags.includes(t))) &&
      (!favoritesOnly || c.favorite),
  );
  const sections: Section[] = [];
  const asItems = (list: Clip[]) => list.map((clip): Item => ({ kind: "clip", clip }));
  const shelved = folders.length > 0 && !filtering;
  if (shelved) {
    const small = folders.filter((f) => f.clipCount < columns);
    if (small.length > 0) sections.push({ title: "Folders", folders: small, items: [] });
    for (const folder of folders) {
      if (folder.clipCount < columns) continue;
      const items = asItems((shelves.get(folder.path) ?? []).slice(0, columns));
      sections.push({ folder, items, hideGame: folder.name });
    }
  }
  const favorites = shown.filter((c) => c.favorite);
  const rest = shown.filter((c) => !c.favorite);
  if (favorites.length > 0) {
    sections.push({ title: "\u2605 Favorites", count: favorites.length, items: asItems(favorites), hideGame: folderName });
  }

  if (groupBy === "none") {
    if (rest.length > 0) {
      const title = favorites.length > 0 ? "All clips" : shelved ? "Clips in this folder" : undefined;
      sections.push({ title, count: rest.length, items: asItems(rest), hideGame: folderName });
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
  for (const key of keys) {
    const items = asItems(groups.get(key)!);
    const hideGame = groupBy === "game" ? key : folderName;
    sections.push({ title: key, count: items.length, items, hideGame });
  }
  return sections;
}

export function Library(props: Props) {
  const { clips, rootDir, currentDir, query, onQueryChange, onOpen, onOpenFolder, onClipChange } = props;
  const { filters, onFiltersChange, onOrder } = props;
  const searching = query.search.trim() !== "";
  const folders = useMemo(() => searching ? [] : props.folders, [searching, props.folders]);
  // The filter lists cover the whole library, not just the clips on this page.
  const [games, setGames] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  useEffect(() => {
    listGames().then(setGames).catch(() => {});
    listTagInfos().then((all) => setTags(all.filter((t) => t.clips > 0).map((t) => t.name))).catch(() => {});
  }, [clips]);
  // Each subfolder's clips, newest first (or in the chosen sort), for its shelf.
  const [shelves, setShelves] = useState<Map<string, Clip[]>>(new Map());
  useEffect(() => {
    if (props.layout !== "folders" || folders.length === 0) return;
    let live = true;
    Promise.all(
      folders.map((f) =>
        listClips({ ...query, search: "" }, f.path, true)
          .then((list) => [f.path, list] as const)
          .catch(() => [f.path, [] as Clip[]] as const),
      ),
    ).then((entries) => live && setShelves(new Map(entries)));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folders, query.sort, query.ascending, clips, props.layout]);
  // How many cards fit in a row: a folder with fewer clips than that is a tile, not a shelf.
  const [columns, setColumns] = useState(1);
  const onColumns = useCallback((n: number) => setColumns(n), []);
  const inFolder = props.layout === "folders" && currentDir !== rootDir;
  const sections = useMemo(
    () => buildSections(folders, clips, filters, shelves, columns, inFolder ? lastPart(currentDir) : undefined),
    [folders, clips, filters, shelves, columns, inFolder, currentDir],
  );
  // Every clip on the page (shelves first), for selection and the player's arrows.
  const shownClips = useMemo(() => sections.flatMap((s) => s.items.map((i) => i.clip)), [sections]);
  const looseCount = useMemo(() => sections.filter((s) => !s.folder && !s.folders).reduce((n, s) => n + s.items.length, 0), [sections]);
  useEffect(() => {
    onOrder(shownClips);
  });
  const empty = sections.length === 0;
  const filtered = filters.games.length > 0 || filters.tags.length > 0 || filters.favoritesOnly;

  const [pickingGame, setPickingGame] = useState(false);
  const [pickingTags, setPickingTags] = useState(false);
  const [adding, setAdding] = useState(false);
  const [newFolder, setNewFolder] = useState(false);
  const showBackMenu = useMenu();
  const notify = useNotice();
  const { selected, setSelected, chosen, selection, drag, chooseAndMove, moveInto,
    toDelete, setToDelete, favoriteSelected } = useClipSelection(shownClips, rootDir, currentDir, onOpen, onClipChange, props.onRefresh);

  // The newest clip in this folder (and its subfolders), in Folders view while not searching:
  // a big banner at the top of the library, a "Watch latest" button inside a folder.
  const latest = useLatestClip(currentDir, props.layout === "folders", clips);
  const newest = latest?.latest ?? null;
  const hero = latest && newest && !inFolder && !filtered && !searching
    ? {
        height: BANNER_HEIGHT,
        node: (
          <LibraryBanner
            latest={newest}
            name={lastPart(currentDir)}
            total={latest.total}
            folderCount={folders.length}
            onWatch={() => onOpen(newest)}
          />
        ),
      }
    : undefined;

  return (
    <>
      {inFolder ? (
        <header className="folder-head">
          <Breadcrumbs rootDir={rootDir} currentDir={currentDir} onOpenFolder={onOpenFolder} />
          <div className="folder-head-actions">
            {newest && (
              <button onClick={() => onOpen(newest)} title={`Play \u201c${newest.title}\u201d`}>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" /></svg>
                Watch latest
              </button>
            )}
            <button onClick={() => setAdding(true)} title="Pick clips from your library to move into this folder">
              Add clips
            </button>
          </div>
        </header>
      ) : (
        props.layout === "folders" && !hero && <Breadcrumbs rootDir={rootDir} currentDir={currentDir} onOpenFolder={onOpenFolder} />
      )}
      <div className="toolbar">
        <input
          type="search"
          data-tour="search"
          placeholder={currentDir === rootDir || props.layout === "all" ? "Search all clips" : "Search this folder"}
          value={query.search}
          onChange={(e) => onQueryChange({ ...query, search: e.target.value })}
        />
        <span className="count">
          {folders.length > 0 && `${plural(folders.length, "folder")}, `}
          {plural(looseCount, "clip")}
        </span>
        {filters.groupBy !== "none" && (
          <span className="group-chip">
            {GROUP_LABELS[filters.groupBy]}
            <button onClick={() => onFiltersChange({ ...filters, groupBy: "none" })} aria-label="Stop grouping" title="Stop grouping">
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1 1l8 8M9 1L1 9" stroke="currentColor" strokeWidth="1.6" /></svg>
            </button>
          </span>
        )}
        <div className="layout-toggle" role="group" aria-label="Library view">
          <button className={props.layout === "folders" ? "on" : ""} onClick={() => props.onLayoutChange("folders")} title="Folders, as on your drive">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"><path d="M3 6a1 1 0 011-1h5l2 2h9a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1z" /></svg>
            Folders
          </button>
          <button className={props.layout === "all" ? "on" : ""} onClick={() => props.onLayoutChange("all")} title="Every clip together">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></svg>
            All clips
          </button>
        </div>
        <FilterMenu
          filters={filters}
          onFiltersChange={onFiltersChange}
          games={games}
          tags={tags}
          query={query}
          onQueryChange={onQueryChange}
        />
      </div>

      <div
        style={{ display: "contents" }}
        onContextMenu={(e) => {
          if (props.layout === "folders") showBackMenu(e, [{ label: "New folder…", onClick: () => setNewFolder(true) }]);
        }}
      >
      {empty && props.loading ? (
        <div className="empty loading-hint">
          <p>Loading clips…</p>
        </div>
      ) : empty ? (
        <div className="empty">
          {searching || filtered ? (
            <>
              <p>No clips match.</p>
              <div className="empty-actions">
                {searching && <button onClick={() => onQueryChange({ ...query, search: "" })}>Clear search</button>}
                {filtered && (
                  <button onClick={() => onFiltersChange({ ...filters, games: [], tags: [], favoritesOnly: false })}>Clear filters</button>
                )}
              </div>
            </>
          ) : (
            <>
              <p>No clips in this folder yet.</p>
            </>
          )}
        </div>
      ) : (
        <Grid
          sections={sections}
          onOpen={onOpen}
          onOpenFolder={onOpenFolder}
          onClipChange={onClipChange}
          selection={selection}
          focusClipId={props.focusClipId ?? null}
          onFocused={props.onFocused}
          hero={hero}
          onColumns={onColumns}
        />
      )}
      </div>

      {newFolder && (
        <NewFolderDialog
          onCancel={() => setNewFolder(false)}
          onSave={async (name) => {
            await createFolder(currentDir || rootDir, name);
            setNewFolder(false);
            props.onRefresh();
            notify(`Made folder ${name}.`);
          }}
        />
      )}
      {selected.size > 0 && (
        <SelectionBar
          count={selected.size}
          allFavorite={chosen.every((c) => c.favorite)}
          onFavorite={() => favoriteSelected().catch((e) => notify(errorMessage(e), "bad"))}
          onGame={() => setPickingGame(true)}
          onMove={() => chooseAndMove(chosen)}
          onTags={() => setPickingTags(true)}
          onDelete={() => setToDelete(chosen)}
          onClear={() => setSelected(new Set())}
        />
      )}
      {toDelete && (
        <ConfirmDelete
          clips={toDelete}
          onCancel={() => setToDelete(null)}
          onConfirm={async () => {
            // The player may still have the file open, which would block the delete.
            await mpv.stop().catch(() => {});
            await deleteClips(toDelete.map((c) => c.id));
            setToDelete(null);
            setSelected(new Set());
            props.onRefresh();
          }}
          onForce={async () => {
            await mpv.stop().catch(() => {});
            await deleteClips(toDelete.map((c) => c.id), true);
            setToDelete(null);
            setSelected(new Set());
            props.onRefresh();
          }}
        />
      )}
      {adding && (
        <AddClipsDialog
          folder={currentDir}
          onCancel={() => setAdding(false)}
          onAdd={async (ids) => {
            await moveInto(ids, currentDir);
            setAdding(false);
          }}
        />
      )}
      {drag && (
        <div className="drag-ghost" style={{ left: drag.x + 14, top: drag.y + 14 }}>
          {drag.count === 1 ? "Move 1 clip" : `Move ${drag.count} clips`}
        </div>
      )}
      {pickingTags && (
        <TagDialog
          count={chosen.length}
          onCancel={() => setPickingTags(false)}
          onSave={async (added) => {
            for (const clip of chosen) {
              const merged = [...clip.tags];
              for (const t of added) if (!merged.some((x) => x.toLowerCase() === t.toLowerCase())) merged.push(t);
              if (merged.length !== clip.tags.length) onClipChange(await setClipTags(clip.id, merged));
            }
            setPickingTags(false);
          }}
        />
      )}
      {pickingGame && (
        <GameDialog
          count={chosen.length}
          onCancel={() => setPickingGame(false)}
          onSave={async (game) => {
            for (const clip of chosen) onClipChange(await setClipGame(clip.id, game));
            setPickingGame(false);
          }}
        />
      )}
    </>
  );
}

/** "Videos › Rocket League › Montage", each part clickable. */
function Breadcrumbs({ rootDir, currentDir, onOpenFolder }: Pick<Props, "rootDir" | "currentDir" | "onOpenFolder">) {
  const separator = rootDir.includes("\\") ? "\\" : "/";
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
            <button className="crumb" data-drop-dir={crumb.path} onClick={() => onOpenFolder(crumb.path)}>
              {crumb.name}
            </button>
            <span className="muted"> › </span>
          </span>
        ),
      )}
    </nav>
  );
}
