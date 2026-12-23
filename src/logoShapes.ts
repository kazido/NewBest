/* The ClipDeck logo: stacked clips and lettering of its own, drawn as shapes
 * rather than taken from a font. Its units are a 40-high box. The player cards
 * paint it (gdCardDraw.ts) and the title bar shows it (Logo.tsx). */

/** A letter: its width, its lines (an SVG path, 100 high) and the dot of an "i". */
type Letter = { width: number; strokes: string; dot?: [number, number, number] };
const LETTERS: Record<string, Letter> = {
  c: { width: 52, strokes: "M46.11 88.65A26 26 0 1 1 46.11 51.35" },
  l: { width: 12, strokes: "M6 4V96" },
  i: { width: 12, strokes: "M6 46V96", dot: [6, 20, 8] },
  p: { width: 60, strokes: "M6 46V126M58 70A26 26 0 1 1 6 70A26 26 0 1 1 58 70" },
  d: { width: 60, strokes: "M54 70A26 26 0 1 1 2 70A26 26 0 1 1 54 70M54 4V96" },
  e: { width: 58, strokes: "M3 70H54M54 70A26 26 0 1 0 47.02 87.72" },
  k: { width: 50, strokes: "M6 4V96M40 46L8 74M21 62L44 96" },
};

/** Line thickness and space between letters, in the letters' own units. */
export const PEN = 15;
const SPACE = 12 + PEN / 2;
/** Letters are 30 of the logo's 40 units high, and start this far in. */
export const LETTER = 0.3;
export const WORD_AT = 50;

let end = 0;
/** "clipdeck" placed letter by letter; the second half is green. */
export const glyphs = [..."clipdeck"].map((ch, n) => {
  const glyph = { ...LETTERS[ch], at: end, green: n >= 4 };
  end += glyph.width + SPACE;
  return glyph;
});

/** From the logo's left edge to the end of the last letter's stroke. */
export const LOGO_WIDTH = WORD_AT + LETTER * (glyphs[glyphs.length - 1].at + 44 + PEN / 2);

/** The three stacked clips, back to front, and the play mark on the front one. */
export const CLIP_COLORS = ["#1f5c40", "#2f8f5f", "#46d08a"];
export const PLAY = "M20.6 8.6L31.8 15L20.6 21.4Z";
