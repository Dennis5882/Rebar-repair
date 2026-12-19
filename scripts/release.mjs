// Opens a new version: `npm run release -- patch|minor|major [--items N]`.
// Bumps package.json (+ package-lock.json), prepends the entry to
// src/data/releases.json ({version,date,time,id,items}; date + time = now KST)
// and adds EMPTY notes for ko / en / zh-TW / zh-CN to src/data/releaseNotes.json.
// The build stays red (release-check) until every note is written, so the bump
// and its release notes always land in the same commit. Run it once per push,
// right before pushing, so the date/time is the release time.
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const level = process.argv[2];
const itemsArg = process.argv.indexOf("--items");
const items = itemsArg > 0 ? Number(process.argv[itemsArg + 1]) : 3;
if (!["patch", "minor", "major"].includes(level) || !(items >= 1)) {
  console.error("usage: npm run release -- patch|minor|major [--items N]");
  process.exit(1);
}

const pkgPath = new URL("package.json", root);
const pkgTxt = readFileSync(pkgPath, "utf8");
let [ma, mi, pa] = JSON.parse(pkgTxt).version.split(".").map(Number);
if (level === "major") [ma, mi, pa] = [ma + 1, 0, 0];
else if (level === "minor") [mi, pa] = [mi + 1, 0];
else pa += 1;
const version = `${ma}.${mi}.${pa}`;
const id = "v" + version.replace(/\./g, "_");
const now = new Date(Date.now() + 9 * 3600 * 1000).toISOString(); // KST
const kst = now.slice(0, 10), kstTime = now.slice(11, 16);

const setVersion = (txt) => txt.replace(/("version":\s*")[^"]+(")/, `$1${version}$2`);
writeFileSync(pkgPath, setVersion(pkgTxt));
try {
  const lockPath = new URL("package-lock.json", root);
  let lock = setVersion(readFileSync(lockPath, "utf8"));
  lock = lock.replace(/("packages":\s*\{\s*"":\s*\{[^}]*?"version":\s*")[^"]+(")/, `$1${version}$2`);
  writeFileSync(lockPath, lock);
} catch { /* no lock file */ }

const relPath = new URL("src/data/releases.json", root);
const rel = JSON.parse(readFileSync(relPath, "utf8"));
rel.unshift({ version, date: kst, time: kstTime, id, items });
writeFileSync(relPath, "[\n" + rel.map((r) => "  " + JSON.stringify(r).replace(/,"/g, ', "').replace(/":/g, '": ').replace(/^\{/, "{ ").replace(/\}$/, " }")).join(",\n") + "\n]\n");

const notesPath = new URL("src/data/releaseNotes.json", root);
const notes = JSON.parse(readFileSync(notesPath, "utf8"));
const blank = () => Array.from({ length: items }, () => "");
const fresh = { ko: blank(), en: blank(), "zh-TW": blank(), "zh-CN": blank() };
writeFileSync(notesPath, JSON.stringify({ [id]: fresh, ...notes }, null, 2) + "\n");

console.log(`v${version} (${kst} ${kstTime} KST) opened with ${items} empty note(s): src/data/releaseNotes.json["${id}"]`);
console.log("Write ko first, then en / zh-TW / zh-CN, one user-facing line each. The build fails until every note is filled.");
