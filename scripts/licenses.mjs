// Writes the notices shown in Settings > Licenses: everything ClipDeck ships or
// downloads, with license texts. Run after changing dependencies or updating the
// bundled FFmpeg or mpv (then check the versions in scripts/licenses-ships.txt):
//
//   npm run licenses

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const read = (path) => readFileSync(path, "utf8").replace(/\r\n/g, "\n").trim();
const rule = "\n\n" + "=".repeat(78) + "\n\n";

/** License, notice and copying files at the top of a package folder. */
const licenseFiles = (dir) =>
  readdirSync(dir)
    .filter((name) => /^(licen[cs]e|copying|copyright|notice|unlicense)/i.test(name))
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile());

/** Rust crates that end up in the Windows app (not test or build tools). */
function crates() {
  const meta = JSON.parse(
    execFileSync("cargo", ["metadata", "--format-version", "1", "--filter-platform", "x86_64-pc-windows-msvc", "--manifest-path", "src-tauri/Cargo.toml"], { maxBuffer: 1 << 28 }),
  );
  const packages = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set([meta.resolve.root]);
  for (const id of seen) {
    for (const dep of nodes.get(id).deps) {
      if (dep.dep_kinds.some((k) => k.kind === null)) seen.add(dep.pkg);
    }
  }
  return [...seen]
    .map((id) => packages.get(id))
    .filter((p) => !p.name.startsWith("clipdeck"))
    .map((p) => ({ name: `${p.name} ${p.version}`, license: p.license ?? "see text", by: p.authors.join(", "), dir: dirname(p.manifest_path) }));
}

/** JavaScript packages that are built into the screen (not build tools). */
function npmPackages() {
  const lock = JSON.parse(read("package-lock.json"));
  // tauri-plugin-libmpv-api's other dependencies belong to its setup-lib command,
  // which runs while building and is not part of the app.
  const names = new Set(Object.keys(lock.packages[""].dependencies));
  for (const name of names) {
    if (name === "tauri-plugin-libmpv-api") continue;
    for (const dep of Object.keys(lock.packages[`node_modules/${name}`].dependencies ?? {})) names.add(dep);
  }
  return [...names]
    .map((name) => [`node_modules/${name}`, lock.packages[`node_modules/${name}`]])
    .map(([path, p]) => {
      const pkg = JSON.parse(read(join(path, "package.json")));
      const by = typeof pkg.author === "string" ? pkg.author : (pkg.author?.name ?? "");
      return { name: `${path.split("node_modules/").pop()} ${p.version}`, license: pkg.license ?? "see text", by, dir: path };
    });
}

// The setup scripts download the latest FFmpeg and mpv, so check that the page
// still names the versions that would be shipped.
const ships = read("scripts/licenses-ships.txt");
function checkVersion(what, found) {
  if (found && !ships.includes(found)) console.warn(`WARNING: ${what} here is ${found}; update scripts/licenses-ships.txt.`);
}
if (existsSync("src-tauri/bin/ffmpeg.exe")) {
  checkVersion("FFmpeg", /version (\d[\d.]*)/.exec(execFileSync("src-tauri/bin/ffmpeg.exe", ["-version"]).toString())?.[1]);
}
if (existsSync("src-tauri/lib/libmpv-2.dll")) {
  checkVersion("mpv", /mpv v(\d[\w.-]*)/.exec(readFileSync("src-tauri/lib/libmpv-2.dll", "latin1"))?.[1]);
}

const all = [...npmPackages(), ...crates()].sort((a, b) => a.name.localeCompare(b.name));
const list = all.map((p) => `${p.name} — ${p.license}${p.by ? ` — ${p.by}` : ""}`).join("\n");

// The same text is printed once, under every package it came with.
const texts = new Map();
for (const p of all) {
  for (const path of existsSync(p.dir) ? licenseFiles(p.dir) : []) {
    const text = read(path);
    if (!texts.has(text)) texts.set(text, new Set());
    texts.get(text).add(p.name);
  }
}

const full = ["GPL-3.0", "LGPL-3.0", "LGPL-2.1", "MPL-2.0", "Apache-2.0", "OFL-1.1"];
const fonts = "src/assets/fonts";
const out = [
  ships,
  "SOUNDS\n\nThe level-beaten celebration uses recordings from Soundza's sound effects pack,\ncut and tuned for New Best.",
  `LIBRARIES BUILT INTO NEW BEST\n\n${list}`,
  ...full.map((name) => `FULL TEXT: ${name}\n\n${read(`licenses/${name}.txt`)}`),
  `FONT LICENSES\n\n${read(`${fonts}/LICENSE.txt`)}\n\n${read(`${fonts}/GUST-FONT-LICENSE.txt`)}`,
  // Packages that ship no file of their own are covered by the standard texts.
  `THE MIT LICENSE (for packages listed as MIT that include no text of their own)\n\n${read("licenses/MIT.txt")}`,
  ...[...texts].map(([text, names]) => `Used by: ${[...names].join(", ")}\n\n${text}`),
].join(rule);

writeFileSync("src/assets/third-party-notices.txt", out + "\n");
console.log(`${all.length} packages, ${texts.size} license texts, ${Math.round(out.length / 1024)} KB.`);
