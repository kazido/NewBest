import { ACCENT, glyphs, LETTER, LOGO_WIDTH, MARK_N, MARK_SCALE, MARK_TIP, PEN, WORD_AT } from "./logoShapes";

/** The logo, with its N and first word in the theme's text color. */
export function Logo() {
  return (
    <svg className="logo" viewBox={`0 0 ${LOGO_WIDTH} 32`} role="img" aria-label="New Best">
      <g transform={`scale(${MARK_SCALE})`}>
        <path d={MARK_N} fill="var(--text)" />
        <path d={MARK_TIP} fill={ACCENT} />
      </g>
      <g transform={`translate(${WORD_AT} 1) scale(${LETTER})`} strokeWidth={PEN} strokeLinecap="round" strokeLinejoin="round">
        {glyphs.map(({ at, accent, strokes }) => {
          const color = accent ? ACCENT : "var(--text)";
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
