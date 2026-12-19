// Fails the build unless the version and its release notes move together:
//  - package.json "version" == the newest entry in src/data/releases.json
//  - versions unique, strictly descending semver; date YYYY-MM-DD + time HH:MM (KST), non-increasing
//  - src/data/releaseNotes.json[id][lang] has exactly `items` non-empty notes in all four
//    languages, no Hangul outside ko, and no notes for an id releases.json doesn't list
// New versions are opened only with `npm run release -- patch|minor|major`.
import { readFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (p) => JSON.parse(readFileSync(new URL(p, root), "utf8"));
const pkg = read("package.json");
const releases = read("src/data/releases.json");
const notes = read("src/data/releaseNotes.json");
const LANGS = ["ko", "en", "zh-TW", "zh-CN"];
const HANGUL = /[\uac00-\ud7a3]/;
const errors = [];

const sv = (v) => v.split(".").map(Number);
const cmp = (a, b) => { const x = sv(a), y = sv(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]; return 0; };

if (!releases.length) errors.push("releases.json is empty");
else if (releases[0].version !== pkg.version)
  errors.push(`package.json version ${pkg.version} != newest release ${releases[0].version} — run \`npm run release\` instead of editing either by hand`);

const ids = new Set();
releases.forEach((r, i) => {
  if (!/^\d+\.\d+\.\d+$/.test(r.version)) errors.push(`bad version "${r.version}"`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) errors.push(`${r.version}: bad date "${r.date}"`);
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time || "")) errors.push(`${r.version}: time (HH:MM, KST) required — "${r.time}"`);
  if (!(Number.isInteger(r.items) && r.items > 0)) errors.push(`${r.version}: items must be ≥ 1`);
  if (ids.has(r.id)) errors.push(`duplicate id ${r.id}`);
  ids.add(r.id);
  const next = releases[i + 1];
  if (next) {
    if (cmp(r.version, next.version) <= 0) errors.push(`${r.version} must be newer than ${next.version}`);
    if (`${r.date} ${r.time}` < `${next.date} ${next.time}`) errors.push(`${r.version} ${r.date} ${r.time} is before ${next.version}'s ${next.date} ${next.time}`);
  }
  for (const lang of LANGS) {
    const arr = notes[r.id]?.[lang];
    if (!Array.isArray(arr) || arr.length !== r.items) {
      errors.push(`${lang}: v${r.version} needs ${r.items} note(s) (has ${Array.isArray(arr) ? arr.length : "none"})`);
      continue;
    }
    arr.forEach((s, k) => {
      if (typeof s !== "string" || !s.trim()) errors.push(`${lang}: v${r.version} note ${k + 1} is empty`);
      else if (lang !== "ko" && HANGUL.test(s)) errors.push(`${lang}: v${r.version} note ${k + 1} contains Hangul — untranslated?`);
    });
  }
});
for (const k of Object.keys(notes)) if (!ids.has(k)) errors.push(`releaseNotes.json has notes for ${k}, which releases.json doesn't list`);

if (errors.length) {
  for (const e of errors) console.error("✗ " + e);
  console.error(`release: ${errors.length} error(s)`);
  process.exit(1);
}
console.log(`release: v${pkg.version} · ${releases.length} releases · notes complete in ${LANGS.length} languages`);
