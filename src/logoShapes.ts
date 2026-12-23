/* The New Best logo: stacked clips and lettering of its own, drawn as shapes
 * rather than taken from a font. Its units are a 40-high box. The player cards
 * paint it (gdCardDraw.ts) and the title bar shows it (Logo.tsx). */

/** A letter: its width and its lines (an SVG path, 100 high). */
type Letter = { width: number; strokes: string };
const LETTERS: Record<string, Letter> = {
  n: { width: 58, strokes: "M6 46V96M6 70A23 23 0 0 1 52 70V96" },
  e: { width: 58, strokes: "M3 70H54M54 70A26 26 0 1 0 47.02 87.72" },
  w: { width: 80, strokes: "M4 46L22 96L40 52L58 96L76 46" },
  b: { width: 60, strokes: "M6 4V96M58 70A26 26 0 1 1 6 70A26 26 0 1 1 58 70" },
  s: { width: 48, strokes: "M39 52C32 43 9 43 9 57C9 71 41 68 41 83C41 98 14 99 6 89" },
  t: { width: 42, strokes: "M15 16V82Q15 96 34 95M2 46H35" },
};

/** Line thickness and space between letters, in the letters' own units. */
export const PEN = 15;
const SPACE = 12 + PEN / 2;
/** Letters are 30 of the logo's 40 units high, and start this far in. */
export const LETTER = 0.3;
export const WORD_AT = 50;

let end = 0;
/** "newbest" placed letter by letter; the second word is green. */
export const glyphs = [..."newbest"].map((ch, n) => {
  const glyph = { ...LETTERS[ch], at: end, green: n >= 3 };
  end += glyph.width + SPACE;
  return glyph;
});

/** From the logo's left edge to the end of the last letter's stroke. */
export const LOGO_WIDTH = WORD_AT + LETTER * (glyphs[glyphs.length - 1].at + 35 + PEN / 2);

/** The three stacked clips, back to front, and the play mark on the front one. */
export const CLIP_COLORS = ["#1f5c40", "#2f8f5f", "#46d08a"];
export const PLAY = "M20.6 8.6L31.8 15L20.6 21.4Z";
