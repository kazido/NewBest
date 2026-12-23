/** Pushes ascending positions at least `gap` apart, staying between `min` and
 *  `max`; the gap shrinks when they could not all fit. */
export function spreadOut(positions: number[], gap: number, min: number, max: number): number[] {
  const space = Math.min(gap, (max - min) / Math.max(1, positions.length - 1));
  const out = [...positions];
  for (let i = 1; i < out.length; i++) out[i] = Math.max(out[i], out[i - 1] + space);
  for (let i = out.length - 1; i >= 0; i--) out[i] = Math.min(out[i], i === out.length - 1 ? max : out[i + 1] - space);
  return out;
}
