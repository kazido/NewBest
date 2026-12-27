// node --test scripts/splice.test.mjs: which runs a level video shows, and where it cuts.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

// The app's imports name no file extension.
registerHooks({
  resolve: (name, context, next) => next(/^\.\.?\/[^.]*$/.test(name) ? `${name}.ts` : name, context),
});
const { cover } = await import("../src/gdCoverage.ts");
const { planSplice, spliceItems } = await import("../src/gdSplice.ts");

const any = () => 0;
const range = ([from, to]) => ({ from, to });
const shown = (...runs) => cover(runs.map(range), any).map((s) => [s.from, s.to]);
/** A run that takes one second for each percent, after two seconds of lead-in. */
const run = (id, from, to) => ({
  clip: { id, durationMs: (to - from + 6) * 1000, createdAtMs: id },
  from,
  to,
  points: [[2, from], [2 + to - from, to]],
  estimated: false,
});

test("the run to 100 and the longer run play whole, the shorter one fills", () => {
  assert.deepEqual(shown([0, 35], [35, 61], [52, 75], [65, 100]), [[0, 35], [35, 61], [61, 65], [65, 100]]);
});

test("a gap stays a gap", () => {
  assert.deepEqual(shown([0, 30], [50, 100]), [[0, 30], [50, 100]]);
  const plan = planSplice([run(1, 0, 30), run(2, 50, 100)]);
  assert.deepEqual(plan.map((p) => [p.kind, p.from, p.to]), [["run", 0, 30], ["gap", 30, 50], ["run", 50, 100]]);
});

test("of equally few runs, the longer ones are taken", () => {
  assert.deepEqual(shown([0, 40], [30, 70], [10, 70], [60, 100]), [[0, 10], [10, 60], [60, 100]]);
});

test("equal lengths: the earlier one plays whole, and one of two alike is used", () => {
  assert.deepEqual(shown([0, 30], [20, 50], [40, 100]), [[0, 30], [30, 40], [40, 100]]);
  assert.deepEqual(shown([0, 100], [0, 100]), [[0, 100]]);
});

test("a very short filler starts earlier and lasts 3 seconds", () => {
  const items = spliceItems(planSplice([run(1, 0, 50), run(2, 40, 62), run(3, 51, 100)]));
  const fill = items[1];
  assert.equal(fill.id, 2);
  assert.ok(Math.abs(fill.to - fill.from - 3) < 1e-9, `${fill.from} to ${fill.to}`);
  assert.ok(fill.from >= 2);
});
