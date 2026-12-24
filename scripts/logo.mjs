// Draws the two New Best marks into brand/. Split is the logo; Line is its outline.
// Every edge is at 30, 60 or 90 degrees; the mark is 240 high and convex corners are rounded.
// After a change: `node scripts/logo.mjs`, copy the two paths into src/logoShapes.ts, then
// `npx tauri icon brand/icon.svg` (delete the android and ios folders it adds) and copy
// src-tauri/icons/128x128.png to public/icon.png.
import { writeFileSync } from "node:fs";

const INK = "#e6f5f0", ACCENT = "#5cf2b0", GROUND = "#163042";
const ROUND = 3, LINE = 15, WIDTH = 225.85;

// The play tip stands 18 off the N's right stem, the same gap everywhere.
const N = [[0, 0], [44, 25.4], [87.82, 101.3], [87.82, 189.3], [44, 113.4], [44, 214.6], [0, 240]];
const TIP = [[105.82, 50.7], [225.85, 120], [105.82, 189.3]];

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
const unit = (v) => { const l = Math.hypot(...v); return [v[0] / l, v[1] / l]; };
const along = (p, d, t) => [p[0] + d[0] * t, p[1] + d[1] * t];
const fmt = (p) => p.map((n) => +n.toFixed(2)).join(" ");
const turns = (pts) => Math.sign(pts.reduce((sum, p, i) => sum + cross(p, pts[(i + 1) % pts.length]), 0));

/** A closed path with the outward corners rounded; inward ones stay sharp. */
function rounded(pts) {
  const way = turns(pts);
  return pts.map((p, i) => {
    const before = unit(sub(pts.at(i - 1), p)), after = unit(sub(pts[(i + 1) % pts.length], p));
    const join = i ? "L" : "M";
    if (Math.sign(cross(before, after)) === way) return `${join}${fmt(p)}`;
    const angle = Math.acos(before[0] * after[0] + before[1] * after[1]);
    const t = ROUND / Math.tan(angle / 2);
    return `${join}${fmt(along(p, before, t))}A${ROUND} ${ROUND} 0 0 ${way > 0 ? 1 : 0} ${fmt(along(p, after, t))}`;
  }).join("") + "Z";
}

/** The same polygon with every edge moved `by` inwards. */
function inset(pts, by) {
  const way = turns(pts);
  const edges = pts.map((p, i) => {
    const d = unit(sub(pts[(i + 1) % pts.length], p));
    return { from: along(p, [-d[1] * way, d[0] * way], by), d };
  });
  return edges.map((edge, i) => {
    const prev = edges.at(i - 1);
    return along(edge.from, edge.d, cross(sub(prev.from, edge.from), prev.d) / cross(edge.d, prev.d));
  });
}

const sharp = (pts) => "M" + pts.map(fmt).join("L") + "Z";
const marks = {
  split: [N, TIP].map(rounded),
  line: [N, TIP].map((pts) => rounded(pts) + sharp(inset(pts, LINE).reverse())),
};

const paths = ([n, tip]) => `<path fill="${INK}" fill-rule="evenodd" d="${n}"/><path fill="${ACCENT}" fill-rule="evenodd" d="${tip}"/>`;
const svg = (view, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}">${body}</svg>\n`;
for (const [name, mark] of Object.entries(marks)) {
  writeFileSync(`brand/${name}.svg`, svg(`-6 -8 ${Math.ceil(WIDTH) + 12} 256`, paths(mark)));
}
// The app icon: a little left of dead center, because the N is heavier than the tip.
const scale = (0.68 * 1024) / 240;
const middle = (WIDTH / 2 + 100) / 2;
writeFileSync("brand/icon.svg", svg("0 0 1024 1024", `<rect width="1024" height="1024" rx="224" fill="${GROUND}"/>`
  + `<g transform="translate(${(512 - middle * scale).toFixed(1)} ${(512 - 120 * scale).toFixed(1)}) scale(${scale.toFixed(4)})">${paths(marks.split)}</g>`));
// The Geometry Dash mod's button: the logo on the app icon's ground, in a round button made
// like the game's own (white rim, black ring, drop shadow; 184x190 at the game's best quality).
// Render: `npx tauri icon brand/mod-button.svg --png 760 -o <dir>`, shrink that to 190x190 and
// keep the middle 184 across as gd-mod/resources/newbest.png.
const ring = (r, fill) => `<circle cx="95" cy="94" r="${r}" fill="${fill}"/>`;
const small = 88 / 240;
writeFileSync("brand/mod-button.svg", svg("0 0 190 190",
  `<defs><linearGradient id="face" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b5470"/><stop offset="1" stop-color="#11212e"/></linearGradient></defs>`
  + `<circle cx="97" cy="99" r="86" fill="#000" opacity=".4"/>${ring(86, "#fff")}${ring(79, "#000")}${ring(71.5, "url(#face)")}`
  + `<g transform="translate(${(95 - middle * small).toFixed(2)} ${94 - 120 * small}) scale(${small.toFixed(5)})">`
  + marks.split.map((d) => `<path d="${d}" fill="none" stroke="#000" stroke-width="28" stroke-linejoin="round"/>`).join("")
  + `${paths(marks.split)}</g>`));
console.log(marks.split.join("\n"));
