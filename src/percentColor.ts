// The level list's percent brightens into pink as it nears 100 ("Violet",
// picked by Bryson).
// Level rows are dark on every theme, so one set of colors does for all. Green
// is kept for completed levels.
const STOPS: [number, number, number, number][] = [
  [0, 0xa9, 0xb0, 0xbd],
  [35, 0xe6, 0xe3, 0xf5],
  [60, 0xc4, 0xb5, 0xff],
  [80, 0xcf, 0x94, 0xff],
  [93, 0xff, 0x82, 0xdd],
  [100, 0xff, 0x6f, 0xd2],
];

export function percentColor(percent: number): string {
  const i = Math.max(1, STOPS.findIndex(([at]) => percent <= at));
  const [from, ...a] = STOPS[i - 1];
  const [to, ...b] = STOPS[i];
  const t = (percent - from) / (to - from);
  return `rgb(${a.map((v, c) => Math.round(v + (b[c] - v) * t)).join(" ")})`;
}
