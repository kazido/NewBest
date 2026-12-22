import { useEffect, useState } from "react";
import { clipBanner, fileUrl, type Clip } from "./api";
import { useGameIcons } from "./GameIcons";
import { plural, timeAgo } from "./format";

/** The big picture at the top of the Geometry Dash page: its newest clip and "Watch latest". */
export function GdBanner({
  latest,
  total,
  levelCount,
  onWatch,
}: {
  latest: Clip;
  total: number;
  levelCount: number;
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
    <section className="gd-hero" aria-label="Geometry Dash">
      {picture && <img className="gd-hero-img" src={picture} alt="" draggable={false} />}
      <div className="gd-hero-text">
        <h1>Geometry Dash</h1>
        <p className="gd-hero-sub">
          {gameIcon && <img src={gameIcon} alt="" />}
          {plural(total, "clip")}
          {levelCount > 0 && ` · ${plural(levelCount, "level")}`}
          {" · latest saved "}
          {timeAgo(latest.createdAtMs)}
        </p>
        <div className="gd-hero-actions">
          <button className="gd-hero-primary" onClick={onWatch} title={`Play “${latest.title}”`}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" /></svg>
            Watch latest
          </button>
        </div>
      </div>
    </section>
  );
}
