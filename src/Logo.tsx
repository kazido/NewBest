import { CLIP_COLORS, glyphs, LETTER, LOGO_WIDTH, PEN, PLAY, WORD_AT } from "./logoShapes";

/** The stacked-clips logo, with its letters in the theme's text color. */
export function Logo() {
  return (
    <svg className="logo" viewBox={`0 0 ${LOGO_WIDTH} 42`} role="img" aria-label="New Best">
      {CLIP_COLORS.map((color, i) => (
        <rect key={color} x={i * 5} y={10 - i * 5} width="30" height="30" rx="7" fill={color} stroke="var(--panel)" strokeWidth="2" />
      ))}
      <path d={PLAY} fill="var(--panel)" stroke="var(--panel)" strokeWidth="2.2" strokeLinejoin="round" />
      <g transform={`translate(${WORD_AT} 1) scale(${LETTER})`} strokeWidth={PEN} strokeLinecap="round" strokeLinejoin="round">
        {glyphs.map(({ at, green, strokes }) => {
          const color = green ? CLIP_COLORS[2] : "var(--text)";
          return (
            <g key={at} transform={`translate(${at} 0)`}>
              <path d={strokes} fill="none" stroke={color} />
            </g>
          );
        })}
      </g>
    </svg>
  );
}
