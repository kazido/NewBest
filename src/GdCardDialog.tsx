import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { save } from "@tauri-apps/plugin-dialog";
import { errorMessage, fileUrl, gdCard, gdCardFavorite, gdCardSave, gdOverview, type CardLevel, type GdLevel } from "./api";
import { CARDS, loadCardFont, type CardData, type Spot } from "./gdCardDraw";
import type { Faces } from "./GdDifficulty";
import { levelPicture } from "./gdLevelPictures";
import { GdLevelSearch } from "./GdLevelSearch";
import { useGdProfile, useTypedName } from "./gdProfile";
import { useNotice } from "./Notice";
import { useDialog } from "./useDialog";
import { playUiSound } from "./uiSounds";
import { storedMotion } from "./useTheme";

/** A picture ready to draw, or null if it can't be had. Fetched rather than put
 *  in an <img>, so the canvas can still be read back. */
async function bitmap(url: string | null | undefined): Promise<ImageBitmap | null> {
  if (!url) return null;
  try {
    const answer = await fetch(url);
    return answer.ok ? await createImageBitmap(await answer.blob()) : null;
  } catch {
    return null;
  }
}

const pictureOf = async (level: CardLevel | null | undefined) =>
  level ? bitmap((await levelPicture(level.levelId)) ?? (level.cover && fileUrl(level.cover))) : null;

/** The levels ClipDeck knows, for picking a favorite. */
async function knownLevels(): Promise<GdLevel[]> {
  const { levels, others, todo } = await gdOverview();
  const byId = new Map([...levels, ...others, ...todo].map((l) => [l.level.levelId, l]));
  return (
    [...byId.values()]
      // Not the name-only ones: they become another level once confirmed.
      // Challenges never count on the card.
      .filter((l) => l.level.levelId > 0 && !l.level.challenge)
      // Levels marked as favorites first: the likely picks.
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.level.name.localeCompare(b.level.name))
      .map((l) => l.level)
  );
}

const png = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((done, fail) => canvas.toBlob((blob) => (blob ? done(blob) : fail(new Error("Couldn't make the picture."))), "image/png"));

/** The shareable profile cards, one per page, each shared on its own. */
export function GdCardDialog({ faces, onClose: closed }: { faces: Faces | null; onClose: () => void }) {
  // Closing fades the window out first (0.18s, in gd.css).
  const [closing, setClosing] = useState(false);
  const onClose = () => setClosing(true);
  const closedRef = useRef(closed);
  closedRef.current = closed;
  const closingRef = useRef(false);
  closingRef.current = closing;
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => closedRef.current(), storedMotion() ? 180 : 0);
    return () => clearTimeout(timer);
  }, [closing]);
  const [known, setKnown] = useState<GdLevel[] | null>(null);
  // While the level picker is open, Escape is its own.
  useDialog(known ? () => {} : onClose);
  const notify = useNotice();
  const profile = useGdProfile();
  const [typedName] = useTypedName();
  const [data, setData] = useState<CardData | null>(null);
  const [page, setPage] = useState(0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [changes, setChanges] = useState(0);
  const card = CARDS[page];

  // Read again only when the game says something new, not on every return.
  const player = JSON.stringify(profile);
  useEffect(() => {
    let live = true;
    const read = async () => {
      const stats = await gdCard();
      const face = (name: string) => bitmap(faces?.[name] && fileUrl(faces[name]));
      const [art, favoriteArt, starIcon, moonIcon, tierIcons, ...icons] = await Promise.all([
        pictureOf(stats.hardest),
        pictureOf(stats.favorite),
        face("Big Star"),
        face("Big Moon"),
        Promise.all(stats.tiers.map((t) => face(`${t.name} Demon`))),
        ...(profile?.iconPaths ?? []).map((path) => bitmap(`${fileUrl(path)}?v=${profile?.updatedMs}`)),
        loadCardFont().then(() => null),
      ]);
      if (!live) return;
      setData({
        name: profile?.name || typedName,
        icons: icons.filter((i) => i !== null),
        tierIcons,
        stars: profile?.stars ?? null,
        moons: profile?.moons ?? null,
        starIcon,
        moonIcon,
        art,
        favoriteArt,
        stats,
      });
    };
    read().catch((e) => live && notify(errorMessage(e), "bad"));
    return () => {
      live = false;
    };
  }, [player, typedName, faces, notify, changes]);

  useEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || !data) return;
    ctx.clearRect(0, 0, card.width, card.height);
    setSpot(card.draw(ctx, data, true));
  }, [card, data]);

  const tabs = useRef<HTMLDivElement>(null);
  /** Focus goes along, so only one page looks chosen. */
  function turn(by: number) {
    const next = (page + by + CARDS.length) % CARDS.length;
    setPage(next);
    (tabs.current?.children[next] as HTMLElement | undefined)?.focus();
  }

  /** The card as it is shared: without the invitation to pick a favorite. */
  function picture(): Promise<Blob> {
    const clean = document.createElement("canvas");
    clean.width = card.width;
    clean.height = card.height;
    card.draw(clean.getContext("2d")!, data!, false);
    return png(clean);
  }

  const choose = () => void knownLevels().then((all) => closingRef.current || setKnown(all)).catch((e) => notify(errorMessage(e), "bad"));

  function favorite(level: GdLevel) {
    setKnown(null);
    gdCardFavorite(level)
      .then(() => setChanges((n) => n + 1))
      .catch((e) => notify(errorMessage(e), "bad"));
  }

  async function share() {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": picture() })]);
      playUiSound("share");
      notify("Card copied. Paste it into Discord.");
    } catch (e) {
      notify(errorMessage(e), "bad");
    }
  }

  async function saveFile() {
    try {
      const blob = await picture();
      const path = await save({ defaultPath: `New Best ${card.name}.png`, filters: [{ name: "Picture", extensions: ["png"] }] });
      if (!path) return;
      await gdCardSave(path, new Uint8Array(await blob.arrayBuffer()));
      notify("Card saved.");
    } catch (e) {
      notify(errorMessage(e), "bad");
    }
  }

  const percent = (part: number, whole: number) => `${(100 * part) / whole}%`;

  // On the page itself: the bar it opens from would otherwise hold it in.
  return createPortal(
    <>
    <div className={closing ? "modal-back closing" : "modal-back"} onMouseDown={onClose}>
      <div
        className="modal gd-share"
        role="dialog"
        aria-label="Player card"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          // Not back or forward in the app.
          e.preventDefault();
          e.stopPropagation();
          turn(e.key === "ArrowLeft" ? -1 : 1);
        }}
      >
        <div className="gd-share-pages" ref={tabs}>
          {CARDS.map((c, i) => (
            <button key={c.id} className={i === page ? "chip on" : "chip"} aria-pressed={i === page} autoFocus={i === 0} onClick={() => setPage(i)}>
              {c.name}
            </button>
          ))}
        </div>
        <div className="gd-share-view">
          <button className="icon-only" title="Previous" aria-label="Previous card" onClick={() => turn(-1)}>
            ‹
          </button>
          <div className="gd-share-frame">
            <div className="gd-share-card" style={{ aspectRatio: `${card.width} / ${card.height}`, width: `min(100%, var(--card-height) * ${card.width / card.height})` }}>
              <canvas ref={canvas} width={card.width} height={card.height} aria-label={`${card.name} card`} />
              {data && spot && spot.w > 0 && (
                <button
                  className="gd-share-spot"
                  title={data.stats.favorite ? "Change your favorite level" : "Pick your favorite level"}
                  aria-label={data.stats.favorite ? "Change your favorite level" : "Pick your favorite level"}
                  style={{ left: percent(spot.x, card.width), top: percent(spot.y, card.height), width: percent(spot.w, card.width), height: percent(spot.h, card.height) }}
                  onClick={choose}
                />
              )}
            </div>
          </div>
          <button className="icon-only" title="Next" aria-label="Next card" onClick={() => turn(1)}>
            ›
          </button>
        </div>
        <div className="modal-actions">
          <button onClick={onClose}>Close</button>
          <button disabled={!data} onClick={() => void saveFile()}>
            Save
          </button>
          <button className="primary" disabled={!data} onClick={() => void share()}>
            Share
          </button>
        </div>
      </div>
    </div>
    {known && <GdLevelSearch title="Favorite level" known={known} name="" faces={faces} onPick={favorite} onClose={() => setKnown(null)} />}
    </>,
    document.body,
  );
}
