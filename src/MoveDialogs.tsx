import { useEffect, useMemo, useState } from "react";
import { createFolder, errorMessage, fileUrl, listClips, listDirs, type Clip } from "./api";

const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;
const sameDir = (a: string, b: string) => a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();

/** The folder a clip file sits in. */
const dirOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")));

/** Pick the folder to move clips into, or make a new one. */
export function MoveDialog({
  count,
  rootDir,
  startDir,
  onMove,
  onCancel,
}: {
  count: number;
  rootDir: string;
  /** The folder highlighted at first. */
  startDir: string;
  onMove: (dest: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [dirs, setDirs] = useState<string[]>([]);
  const [chosen, setChosen] = useState(startDir || rootDir);
  const [filter, setFilter] = useState("");
  const [newName, setNewName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    listDirs().then(setDirs).catch((e) => setProblem(errorMessage(e)));
  }, []);

  const label = (path: string) => (sameDir(path, rootDir) ? "Top of the clips folder" : path.slice(rootDir.length).replace(/^[\\/]+/, "").replace(/[\\/]/g, "  ›  "));
  const depth = (path: string) => path.slice(rootDir.length).split(/[\\/]/).filter(Boolean).length;
  const shown = useMemo(() => {
    const all = [rootDir, ...dirs];
    const f = filter.trim().toLowerCase();
    return f ? all.filter((d) => label(d).toLowerCase().includes(f)) : all;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirs, filter, rootDir]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setProblem(null);
    try {
      await action();
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  }

  async function makeFolder() {
    const name = newName.trim();
    if (!name) return;
    await run(async () => {
      const made = await createFolder(chosen, name);
      setDirs(await listDirs());
      setChosen(made);
      setNewName("");
      setBusy(false);
    });
  }

  return (
    <div className="modal-back" onMouseDown={onCancel}>
      <div className="modal move-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Move {count === 1 ? "1 clip" : `${count} clips`} to…</h2>
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onCancel())}
          placeholder="Search folders"
          aria-label="Search folders"
          autoFocus
        />
        <div className="move-list">
          {shown.map((d) => (
            <button
              key={d}
              className={sameDir(d, chosen) ? "move-row on" : "move-row"}
              style={{ paddingLeft: 10 + (filter ? 0 : depth(d)) * 16 }}
              onClick={() => setChosen(d)}
              onDoubleClick={() => run(() => onMove(d))}
            >
              {filter || sameDir(d, rootDir) ? label(d) : lastPart(d)}
            </button>
          ))}
          {shown.length === 0 && <p className="muted small">No folders match.</p>}
        </div>
        <div className="move-new">
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") makeFolder();
              if (e.key === "Escape") e.stopPropagation();
            }}
            placeholder={`New folder inside "${sameDir(chosen, rootDir) ? lastPart(rootDir) : lastPart(chosen)}"`}
            aria-label="New folder name"
          />
          <button onClick={makeFolder} disabled={busy || !newName.trim()}>
            Create
          </button>
        </div>
        {problem && <p className="bad">{problem}</p>}
        <div className="modal-actions">
          <button className="primary" disabled={busy} onClick={() => run(() => onMove(chosen))}>
            Move here
          </button>
          <button onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

/** Pick any clips from the whole library to put into one folder. */
export function AddClipsDialog({
  folder,
  onAdd,
  onCancel,
}: {
  folder: string;
  onAdd: (ids: number[]) => Promise<void>;
  onCancel: () => void;
}) {
  const [clips, setClips] = useState<Clip[]>([]);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    listClips({ sort: "date", ascending: false, search: "" }, null, true)
      .then((all) => setClips(all.filter((c) => !sameDir(dirOf(c.path), folder))))
      .catch((e) => setProblem(errorMessage(e)));
  }, [folder]);

  const shown = useMemo(() => {
    const f = search.trim().toLowerCase();
    return f ? clips.filter((c) => `${c.title} ${c.game ?? ""} ${c.tags.join(" ")}`.toLowerCase().includes(f)) : clips;
  }, [clips, search]);

  const toggle = (id: number) =>
    setPicked((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  async function add() {
    setBusy(true);
    try {
      await onAdd([...picked]);
    } catch (e) {
      setProblem(errorMessage(e));
      setBusy(false);
    }
  }

  return (
    <div className="modal-back" onMouseDown={onCancel}>
      <div className="modal add-dialog" onMouseDown={(e) => e.stopPropagation()}>
        <h2>Add clips to {lastPart(folder)}</h2>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onCancel())}
          placeholder="Search clips"
          aria-label="Search clips"
          autoFocus
        />
        <div className="add-grid">
          {shown.map((c) => (
            <button key={c.id} className={picked.has(c.id) ? "add-item on" : "add-item"} onClick={() => toggle(c.id)} title={c.fileName}>
              <div className="add-thumb">{c.thumbPath && <img src={fileUrl(c.thumbPath)} alt="" loading="lazy" decoding="async" />}</div>
              <span className="add-check">{picked.has(c.id) ? "✓" : ""}</span>
              <span className="add-name">{c.title}</span>
            </button>
          ))}
          {shown.length === 0 && <p className="muted small">No other clips to add.</p>}
        </div>
        {problem && <p className="bad">{problem}</p>}
        <div className="modal-actions">
          <button className="primary" disabled={busy || picked.size === 0} onClick={add}>
            {picked.size === 0 ? "Add" : `Add ${picked.size} clip${picked.size === 1 ? "" : "s"}`}
          </button>
          <button onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
