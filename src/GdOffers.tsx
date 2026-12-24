import { GdName } from "./GdName";
import { useEffect, useState } from "react";
import { errorMessage, gdAnswerOffer, gdOffers, type GdOffer } from "./api";
import { plural } from "./format";
import { Difficulty, type Faces } from "./GdDifficulty";
import { useNotice } from "./Notice";

/** Levels played enough to be worth listing, asked about together on the front
 *  page. `version` changes when the game has told something new. */
export function GdOffers({ version, faces, onAdded }: { version: number; faces: Faces | null; onAdded: () => void }) {
  const [offers, setOffers] = useState<GdOffer[]>([]);
  const notify = useNotice();
  useEffect(() => {
    let current = true;
    gdOffers()
      .then((found) => current && setOffers(found))
      .catch((e) => notify(errorMessage(e), "bad"));
    return () => {
      current = false;
    };
  }, [version]);

  const answer = (offer: GdOffer, add: boolean) =>
    gdAnswerOffer(offer.level, add)
      .then(() => {
        setOffers((all) => all.filter((o) => o !== offer));
        if (add) onAdded();
      })
      .catch((e) => notify(errorMessage(e), "bad"));

  if (offers.length === 0) return null;
  return (
    <section className="gd-offers">
      <h2>Add to your list?</h2>
      <ul>
        {offers.map((offer) => (
          <li key={offer.level.levelId}>
            <Difficulty name={offer.level.difficulty} faces={faces} />
            <GdName className="gd-offer-name" name={offer.level.name} rank={offer.level.aredlRank} />
            <span className="muted small">
              {[offer.best !== null && `${offer.best}%`, offer.attempts !== null && plural(offer.attempts, "attempt")].filter(Boolean).join(" \u00b7 ")}
            </span>
            <button className="primary" onClick={() => answer(offer, true)}>
              Add
            </button>
            <button onClick={() => answer(offer, false)}>No</button>
          </li>
        ))}
      </ul>
    </section>
  );
}
