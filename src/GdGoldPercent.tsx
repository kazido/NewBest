/** "100%" in shaded gold, for a beaten level. */
export function GdGoldPercent() {
  return (
    <svg className="gd-gold" viewBox="0 0 84 40" role="img" aria-label="100%">
      <defs>
        <linearGradient id="gd-gold-shade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff789" />
          <stop offset="0.45" stopColor="#ffd52e" />
          <stop offset="1" stopColor="#ff8c00" />
        </linearGradient>
      </defs>
      <text x="41" y="33" textAnchor="middle" fill="rgb(0 0 0 / 0.6)" stroke="rgb(0 0 0 / 0.6)" dx="1.5" dy="1.5">100%</text>
      <text x="41" y="33" textAnchor="middle" fill="url(#gd-gold-shade)" stroke="#000">100%</text>
    </svg>
  );
}
