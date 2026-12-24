/* The New Best logo: the Split mark and lettering of its own, drawn as shapes
 * rather than taken from a font. Its units are a 32-high box. The player cards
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
/** Letters stand from the top of the mark to its foot, and start this far in. */
export const LETTER = 0.3;
export const WORD_AT = 40;

let end = 0;
/** "newbest" placed letter by letter; the second word takes the accent. */
export const glyphs = [..."newbest"].map((ch, n) => {
  const glyph = { ...LETTERS[ch], at: end, accent: n >= 3 };
  end += glyph.width + SPACE;
  return glyph;
});

/** From the logo's left edge to the end of the last letter's stroke. */
export const LOGO_WIDTH = WORD_AT + LETTER * (glyphs[glyphs.length - 1].at + 35 + PEN / 2);

/** The Split mark: an N and the play tip moved off it, 240 units high. Both paths
 * come from scripts/logo.mjs, which also draws its outline version (brand/line.svg). */
export const MARK_N = "M0 5.2A3 3 0 0 1 4.5 2.6L43.3 25A3 3 0 0 1 44.4 26.1L87.42 100.6A3 3 0 0 1 87.82 102.1L87.82 178.1A3 3 0 0 1 82.22 179.6L44 113.4L44 212.87A3 3 0 0 1 42.5 215.47L4.5 237.4A3 3 0 0 1 0 234.8Z";
export const MARK_TIP = "M105.82 55.9A3 3 0 0 1 110.32 53.3L221.35 117.4A3 3 0 0 1 221.35 122.6L110.32 186.7A3 3 0 0 1 105.82 184.1Z";
/** Brings the mark to the logo's 32 units. */
export const MARK_SCALE = 32 / 240;
export const ACCENT = "#5cf2b0";
