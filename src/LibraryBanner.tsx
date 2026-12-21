import { useEffect, useState } from "react";
import { clipBanner, fileUrl, listClips, type Clip } from "./api";
import { useGameIcons } from "./GameIcons";
import { plural, timeAgo } from "./format";

export const BANNER_HEIGHT = 320;

/** The newest clip in `dir` and everything below it, and how many clips that is. */
export function useLatestClip(dir: string, enabled: boolean, refresh: unknown) {
  const [found, setFound] = useState<{ dir: string; latest: Clip | null; total: number } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    listClips({ sort: "date", ascending: false, search: "" }, dir, true)
      .then((all) => live && setFound({ dir, latest: all[0] ?? null, total: all.length }))
      .catch(() => live && setFound({ dir, latest: null, total: 0 }));
    return () => { live = false; };
  }, [dir, enabled, refresh]);
  return enabled && found?.dir === dir ? found : null;
}

/** The big picture at the top of the library: its newest clip, the folder name and "Watch latest". */
export function LibraryBanner({
  latest,
  name,
  total,
  folderCount,
  onWatch,
}: {
  latest: Clip;
  name: string;
  total: number;
  folderCount: number;
  onWatch: () => void;
}) {
  const { icon } = useGameIcons();
  const gameIcon = icon(latest.game);
  // Start with the small thumbnail and swap in the sharp banner frame once it is ready.
  const [sharp, setSharp] = useState<{ id: number; url: string } | null>(null);
  useEffect(() => {
    let live = true;
    clipBanner(latest.id)
      .then((path) => {
        const url = fileUrl(path);
        const img = new Image();
        img.onload = () => live && setSharp({ id: latest.id, url });
        img.src = url;
      })
      .catch(() => {});
    return () => { live = false; };
  }, [latest.id, latest.sizeBytes]);
  const picture = sharp?.id === latest.id ? sharp.url : latest.thumbPath ? fileUrl(latest.thumbPath) : null;

  return (
    <section className="lib-hero" aria-label={name}>
      {picture && <img className="lib-hero-img" src={picture} alt="" draggable={false} />}
      <div className="lib-hero-text">
        <h1>{name}</h1>
        <p className="lib-hero-sub">
          {gameIcon && <img src={gameIcon} alt="" />}
          {plural(total, "clip")}
          {folderCount > 0 && ` in ${plural(folderCount, "folder")}`}
          {" · latest saved "}
          {timeAgo(latest.createdAtMs)}
        </p>
        <div className="lib-hero-actions">
          <button className="hero-primary" onClick={onWatch} title={`Play “${latest.title}”`}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" /></svg>
            Watch latest
          </button>
        </div>
      </div>
    </section>
  );
}
