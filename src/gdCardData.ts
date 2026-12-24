// Gathers what a card shows: the numbers, and the pictures ready to draw.

import { fileUrl, gdCard, gdTimeIsWhole, type CardLevel, type GdProfile } from "./api";
import { loadCardFont, type BeatenData, type CardData } from "./gdCardDraw";
import type { Faces } from "./GdDifficulty";
import { levelPicture } from "./gdLevelPictures";
import type { CardRequest } from "./api";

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

const faceOf = (faces: Faces | null, name: string) => bitmap(faces?.[name] && fileUrl(faces[name]));

const iconsOf = async (profile: GdProfile | null) =>
  (await Promise.all((profile?.iconPaths ?? []).map((path) => bitmap(`${fileUrl(path)}?v=${profile?.updatedMs}`)))).filter((i) => i !== null);

/** The player cards' data. */
export async function loadCardData(faces: Faces | null, profile: GdProfile | null, typedName: string): Promise<CardData> {
  const stats = await gdCard();
  const [art, favoriteArt, starIcon, moonIcon, tierIcons, icons] = await Promise.all([
    pictureOf(stats.hardest),
    pictureOf(stats.favorite),
    faceOf(faces, "Big Star"),
    faceOf(faces, "Big Moon"),
    Promise.all(stats.tiers.map((t) => faceOf(faces, `${t.name} Demon`))),
    iconsOf(profile),
    loadCardFont(),
  ]);
  return {
    name: profile?.name || typedName,
    icons,
    tierIcons,
    stars: profile?.stars ?? null,
    moons: profile?.moons ?? null,
    starIcon,
    moonIcon,
    art,
    favoriteArt,
    stats,
  };
}

/** The card for a level just beaten, from what the game says about it. */
export async function loadBeatenData(level: CardRequest, faces: Faces | null, profile: GdProfile | null, typedName: string): Promise<BeatenData> {
  const [wholeTime, art, face, icons] = await Promise.all([
    gdTimeIsWhole(level.levelId, level.attempts).catch(() => false),
    levelPicture(level.levelId).then(bitmap),
    faceOf(faces, level.difficulty),
    iconsOf(profile),
    loadCardFont(),
  ]);
  return { ...level, playedMs: wholeTime ? level.playedMs : 0, name: profile?.name || typedName, art, face, icons };
}
