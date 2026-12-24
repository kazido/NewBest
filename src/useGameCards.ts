// Draws the cards asked for from inside Geometry Dash, with nothing on screen
// here: the game shows the picture, or says it was copied.

import { useEffect } from "react";
import { gdCardFailed, gdCardReady, gdFaces, gdProfile, onGdCardRequest, type CardRequest } from "./api";
import { loadBeatenData, loadCardData } from "./gdCardData";
import { BEATEN_CARD, CARDS, drawBeaten } from "./gdCardDraw";
import { png } from "./gdCardPng";
import { storedName } from "./gdProfile";

async function draw(request: CardRequest) {
  const [faces, profile] = await Promise.all([gdFaces().catch(() => null), gdProfile().catch(() => null)]);
  const canvas = document.createElement("canvas");
  const context = () => canvas.getContext("2d")!;
  const size = (of: { width: number; height: number }) => {
    canvas.width = of.width;
    canvas.height = of.height;
  };
  if (request.card === "beaten") {
    size(BEATEN_CARD);
    drawBeaten(context(), await loadBeatenData(request, faces, profile, storedName()));
  } else {
    const card = CARDS.find((c) => c.id === request.card);
    if (!card) return;
    size(card);
    card.draw(context(), await loadCardData(faces, profile, storedName()), false);
  }
  const blob = await png(canvas);
  await gdCardReady(request.card, request.copy, new Uint8Array(await blob.arrayBuffer()));
}

export function useGameCards() {
  useEffect(() => {
    // One at a time, so a preview asked for first never lands after a share.
    let last: Promise<unknown> = Promise.resolve();
    const off = onGdCardRequest((request) => {
      last = last
        .then(() => draw(request))
        .catch((e) => {
          console.error("card for the game", e);
          // Only worth saying for a share: a preview just stays as it was.
          if (request.copy) return gdCardFailed();
        });
    });
    return () => void off.then((stop) => stop());
  }, []);
}
