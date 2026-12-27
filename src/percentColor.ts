// The level list's percent warms up as it nears 100 ("Heat", picked by Bryson).
// Level rows are dark on every theme, so one set of colors does for all. Green
// is kept for completed levels.
const STOPS: [number, number, number, number][] = [
  [0, 0xa9, 0xb0, 0xbd],
  [35, 0xf1, 0xe7, 0xe4],
  [60, 0xff, 0xc2, 0xb0],
  [80, 0xff, 0x9a, 0x85],
  [93, 0xff, 0x72, 0x80],
  [100, 0xff, 0x64, 0x78],
];

export function percentColor(percent: number): string {
  const i = Math.max(1, STOPS.findIndex(([at]) => percent <= at));
  const [from, ...a] = STOPS[i - 1];
  const [to, ...b] = STOPS[i];
  const t = (percent - from) / (to - from);
  return `rgb(${a.map((v, c) => Math.round(v + (b[c] - v) * t)).join(" ")})`;
}
