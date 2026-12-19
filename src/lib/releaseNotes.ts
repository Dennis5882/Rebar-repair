import releases from "../data/releases.json";
import notes from "../data/releaseNotes.json";
import type { LangCode } from "../i18n/types";

// Release history, newest first. releases.json lists the versions
// ({version,date,time,id,items}); releaseNotes.json holds each version's notes
// per language ({id: {ko,en,zh-TW,zh-CN: string[]}}). New entries are added
// only by `npm run release` (scripts/release.mjs), and
// scripts/release-check.mjs (run in `npm run build`) fails the build unless the
// top entry's version equals package.json's and every note is written in all
// four languages — so a version bump can never ship without its release notes.
export interface Release {
  version: string;
  date: string; // YYYY-MM-DD (KST)
  time: string; // HH:MM (KST)
  id: string; // key into releaseNotes.json
  items: number;
}
export const RELEASES: Release[] = releases;

const BOOK = notes as Record<string, Partial<Record<LangCode, string[]>>>;

/** A version's notes in the UI language (Korean if that language is missing). */
export function releaseLines(id: string, lang: LangCode): string[] {
  return BOOK[id]?.[lang] ?? BOOK[id]?.ko ?? [];
}

// The footer version opens the Guide drawer straight on its release tab. The
// drawer owns its open state, so this is a window event rather than lifted state.
export const OPEN_RELEASE_NOTES = "quickrebar:open-release-notes";
export function openReleaseNotes(): void {
  window.dispatchEvent(new Event(OPEN_RELEASE_NOTES));
}
