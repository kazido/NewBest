import { useEffect, useState, type FormEvent } from "react";
import { errorMessage, fileUrl, gdAddVideo, listClips, pickVideoFile, type Clip, type GdLevelSummary } from "./api";
import { Segmented } from "./FilterMenu";
import { formatDate } from "./format";
import { useNotice } from "./Notice";
import { useDialog } from "./useDialog";

const SHOWN = 40;

/** The video picked: a clip already in New Best, or a file from elsewhere. */
type Picked = { clip: Clip } | { file: string };

/** Put a video on a level: first pick it, then say what it shows. */
export function GdAddVideo({
  level: { level, bestPercent },
  onDone,
  onClose,
}: {
  level: GdLevelSummary;
  onDone: () => void;
  onClose: () => void;
}) {
  const notify = useNotice();
  const [clips, setClips] = useState<Clip[] | null>(null);
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [shows, setShows] = useState(bestPercent === 100 ? "full" : "best");
  const [percent, setPercent] = useState("");
  const [busy, setBusy] = useState(false);
  useDialog(onClose);

  // Clips not on a level yet, Geometry Dash ones first, newest first.
  useEffect(() => {
    listClips({ sort: "date", ascending: false, search: "" }, null, true)
      .then((all) => {
        const free = all.filter((c) => !c.run);
        const gd = (c: Clip) => Number(c.game === "Geometry Dash");
        setClips(free.sort((a, b) => gd(b) - gd(a)));
      })
      .catch((e) => notify(errorMessage(e), "bad"));
  }, []);

  const words = search.trim().toLowerCase();
  const matches = (clips ?? []).filter((c) => c.title.toLowerCase().includes(words));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!picked) return;
    setBusy(true);
    const end = shows === "full" ? 100 : shows === "best" ? Number(percent) : null;
    try {
      await gdAddVideo(
        { clipId: "clip" in picked ? picked.clip.id : 0, level, startPercent: end === null ? null : 0, endPercent: end },
        "file" in picked ? picked.file : null,
      );
      onDone();
    } catch (err) {
      notify(errorMessage(err), "bad");
      setBusy(false);
    }
  }

  return (
    <div className="modal-back" onMouseDown={onClose}>
      <form className="modal gd-progress gd-add-video" onSubmit={submit} onMouseDown={(e) => e.stopPropagation()}>
        <h2>Add video to {level.name}</h2>
        {!picked ? (
          <>
            <button
              type="button"
              className="primary"
              onClick={() => pickVideoFile().then((file) => file && setPicked({ file }))}
              title="It is copied into your clips folder; the original stays as it is"
            >
              Choose a file…
            </button>
            <input type="search" placeholder="Or search your clips" value={search} onChange={(e) => setSearch(e.target.value)} />
            <div className="gd-video-list">
              {matches.slice(0, SHOWN).map((c) => (
                <button type="button" key={c.id} className="gd-side-row" onClick={() => setPicked({ clip: c })}>
                  <span className="gd-side-thumb">{c.thumbPath && <img src={fileUrl(c.thumbPath)} alt="" loading="lazy" />}</span>
                  <span className="gd-side-text">
                    <span className="gd-side-name">{c.title}</span>
                    <span className="muted small">{formatDate(c.createdAtMs)}</span>
                  </span>
                </button>
              ))}
              {clips && matches.length === 0 && <p className="muted">No clips without a level</p>}
            </div>
          </>
        ) : (
          <>
            <p className="gd-video-picked">{"clip" in picked ? picked.clip.title : picked.file.split(/[\\/]/).pop()}</p>
            <Segmented
              label="What it shows"
              options={[{ key: "full", label: "Full run" }, { key: "best", label: "Best %" }, { key: "other", label: "Something else" }]}
              value={shows}
              onChange={setShows}
            />
            {shows === "best" && (
              <label>
                Reached %
                <input type="number" min={1} max={99} required autoFocus value={percent} onChange={(e) => setPercent(e.target.value)} />
              </label>
            )}
          </>
        )}
        <div className="modal-actions">
          {picked && (
            <button type="button" disabled={busy} onClick={() => setPicked(null)}>
              Back
            </button>
          )}
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          {picked && (
            <button className="primary" disabled={busy}>
              {busy ? "Adding…" : "Add"}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
