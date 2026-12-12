import type { BeamItem, BeamPayload, BeamSector, RebarLayer, SectorKey } from "../types/rebar";
import { SECTORS } from "../types/rebar";

// Shared by BeamForm.tsx (one element at a time) and BeamRebarTable.tsx
// (many elements as a spreadsheet) — both edit the same BeamPayload shape
// via the same plain-string form fields, so the read<->form<->write
// conversions live here once instead of being duplicated per view.

export interface SectorFormValues {
  topName: string;
  topNum: string;
  top2Name: string; // 2nd (inner) layer
  top2Num: string;
  botName: string;
  botNum: string;
  bot2Name: string;
  bot2Num: string;
  shearName: string;
  shearLeg: string;
  shearDist: string;
  skinName: string;
  skinNum: string;
}

const EMPTY_SECTOR: SectorFormValues = {
  topName: "",
  topNum: "",
  top2Name: "",
  top2Num: "",
  botName: "",
  botNum: "",
  bot2Name: "",
  bot2Num: "",
  shearName: "",
  shearLeg: "",
  shearDist: "",
  skinName: "",
  skinNum: "",
};

export function emptySectors(): Record<SectorKey, SectorFormValues> {
  return { I: { ...EMPTY_SECTOR }, M: { ...EMPTY_SECTOR }, J: { ...EMPTY_SECTOR } };
}

// Practitioners rarely give I/M/J fully independent rebar (that's reserved
// for cases needing real attention) — for constructability, most beams use
// either one value for the whole span ("All Section") or one value at both
// ends with a separate one at the center ("Both End & Center", since I and
// J are normally symmetric). Detecting which of the three shapes a loaded
// record actually is lets the form default to the simpler input mode
// instead of always showing all three blocks like Gen NX's own "Each End &
// Center" — its least-used option — every time.
export type BeamInputMode = "all" | "endCenter" | "each";

export function sectorsEqual(a: SectorFormValues, b: SectorFormValues): boolean {
  return (
    a.topName === b.topName &&
    a.topNum === b.topNum &&
    a.top2Name === b.top2Name &&
    a.top2Num === b.top2Num &&
    a.botName === b.botName &&
    a.botNum === b.botNum &&
    a.bot2Name === b.bot2Name &&
    a.bot2Num === b.bot2Num &&
    a.shearName === b.shearName &&
    a.shearLeg === b.shearLeg &&
    a.shearDist === b.shearDist &&
    a.skinName === b.skinName &&
    a.skinNum === b.skinNum
  );
}

export function detectInputMode(sectors: Record<SectorKey, SectorFormValues>): BeamInputMode {
  if (sectorsEqual(sectors.I, sectors.M) && sectorsEqual(sectors.M, sectors.J)) return "all";
  if (sectorsEqual(sectors.I, sectors.J)) return "endCenter";
  return "each";
}

export function num(s: string): number | undefined {
  return s === "" ? undefined : Number(s);
}
export function toStr(v: unknown): string {
  return v === undefined || v === null ? "" : String(v);
}
// A 2nd layer of 0 bars is the same as no 2nd layer (see mainBar below).
function secondLayer(obj?: Record<string, RebarLayer>): RebarLayer {
  const l = obj?.LAYER2;
  return l && Number(l.NUM) > 0 ? l : {};
}

// A count of exactly 0 is a valid, meaningful value (e.g. "no top bars at
// this station") — checking `topNum` for truthiness would treat it the same
// as "not entered" and silently drop the field, since 0 is falsy in JS.
function isRealCount(n: number | undefined): n is number {
  return n !== undefined && !Number.isNaN(n);
}

// LAYER2 is always sent: a PUT without it keeps the 2nd layer already in the
// model, and only NUM 0 removes it (live-verified 2026-12-12, Gen NX 2027).
function mainBar(name1: string, num1: string, name2: string, num2: string): Record<string, RebarLayer> | undefined {
  const n1 = num(num1);
  if (!name1 || !isRealCount(n1)) return undefined;
  const n2 = num(num2);
  return { LAYER1: { NAME: name1, NUM: n1 }, LAYER2: { NAME: name2 || name1, NUM: isRealCount(n2) ? n2 : 0 } };
}

// Pre-save check: a 2nd layer without a 1st one can't be sent (mainBar drops the
// whole face), so the save would silently lose bars the estimate still counts.
export type BeamFormIssue = "layer1Missing";
export function beamFormIssue(sectors: Record<SectorKey, SectorFormValues>): BeamFormIssue | null {
  const orphan = (name1: string, num1: string, num2: string) => Number(num2) > 0 && !(name1 && Number(num1) > 0);
  return SECTORS.some((k) => {
    const s = sectors[k];
    return orphan(s.topName, s.topNum, s.top2Num) || orphan(s.botName, s.botNum, s.bot2Num);
  })
    ? "layer1Missing"
    : null;
}

export function buildBeamSector(vals: SectorFormValues): BeamSector {
  const sector: BeamSector = {};
  const top = mainBar(vals.topName, vals.topNum, vals.top2Name, vals.top2Num);
  if (top) sector.MAIN_BAR_TOP = top;
  const bot = mainBar(vals.botName, vals.botNum, vals.bot2Name, vals.bot2Num);
  if (bot) sector.MAIN_BAR_BOT = bot;
  if (vals.shearName) sector.SHEAR_BAR = { NAME: vals.shearName, LEG: num(vals.shearLeg), DIST: num(vals.shearDist) };
  if (vals.skinName) {
    sector.SKIN_BAR_NAME = vals.skinName;
    sector.SKIN_BAR_NUM = num(vals.skinNum);
  }
  return sector;
}

export function buildBeamPayload(sectors: Record<SectorKey, SectorFormValues>, dt: string, db: string): BeamPayload {
  return {
    ITEMS: [
      {
        BAR_SECTOR_I: buildBeamSector(sectors.I),
        BAR_SECTOR_M: buildBeamSector(sectors.M),
        BAR_SECTOR_J: buildBeamSector(sectors.J),
        DT: num(dt),
        DB: num(db),
      },
    ],
  };
}

export function fillFromPayload(payload: BeamPayload): { sectors: Record<SectorKey, SectorFormValues>; dt: string; db: string } {
  const it: Partial<BeamItem> = payload.ITEMS?.[0] || {};
  const sectors = emptySectors();
  for (const key of SECTORS) {
    const sector: BeamSector = it[`BAR_SECTOR_${key}`] || {};
    const top = sector.MAIN_BAR_TOP?.LAYER1 ?? {};
    const top2 = secondLayer(sector.MAIN_BAR_TOP);
    const bot = sector.MAIN_BAR_BOT?.LAYER1 ?? {};
    const bot2 = secondLayer(sector.MAIN_BAR_BOT);
    const shear = sector.SHEAR_BAR || {};
    sectors[key] = {
      topName: toStr(top.NAME),
      topNum: toStr(top.NUM),
      top2Name: toStr(top2.NAME),
      top2Num: toStr(top2.NUM),
      botName: toStr(bot.NAME),
      botNum: toStr(bot.NUM),
      bot2Name: toStr(bot2.NAME),
      bot2Num: toStr(bot2.NUM),
      shearName: toStr(shear.NAME),
      shearLeg: toStr(shear.LEG),
      shearDist: toStr(shear.DIST),
      skinName: toStr(sector.SKIN_BAR_NAME),
      skinNum: toStr(sector.SKIN_BAR_NUM),
    };
  }
  return { sectors, dt: toStr(it.DT), db: toStr(it.DB) };
}

// NOTE: REBB is written back in the SAME canonical shape it is read in
// (MAIN_BAR_TOP:{LAYER1:{NAME,NUM}} object + item-level DT/DB), sent via PUT —
// live-verified 2026-07-24. The manual/SDK's `vMAIN_BAR_TOP`/`MAIN_BAR_DC_TOP`
// "legacy" write shape is silently dropped by the server for populated bars,
// so there is no read→write conversion: BeamBoard sends the BeamPayload from
// buildBeamPayload() directly. (The old toWritePayload/toWriteSector helpers
// were removed with the orphaned BeamForm/BeamRebarTable that used them.)
