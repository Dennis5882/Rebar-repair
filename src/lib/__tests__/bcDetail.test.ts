import { describe, expect, it } from "vitest";
import { bcDetailFlags, bcDetailFromRow, BC_DETAIL_COLUMNS, GEN_COVERED_KINDS } from "../bcDetail";

// Live BC-TABLE row (tw_rebb_ST, TWN-USD112, Gen NX 2027, UNIT KN/MM, 2026-12-13):
// element 1, station I, 2-D13 @100.
const HEAD = ["MEMB", "POS", "CHK_RBR", ...BC_DETAIL_COLUMNS];
const ROW = ["1", "I", "OK", "2.726", "1.088", "0.333", "247.75", "68.000", "2.885", "0.936", "0.333", "247.75", "90.667", "25.400", "5.0000", "133.20", "100.00"];

describe("bcDetailFromRow", () => {
  it("reads ρ (%), spacing (mm) and Av/s scaled from Gen NX's mm²/cm to mm²/mm", () => {
    const d = bcDetailFromRow(HEAD, ROW)!;
    expect(d.top).toEqual({ rhoMax: 2.726, rhoUse: 1.088, rhoMin: 0.333, sMax: 247.75, sUse: 68 });
    expect(d.bot.rhoUse).toBe(0.936);
    expect(d.bot.sUse).toBeCloseTo(90.667, 6);
    // 2-D13 = 2 × 126.7 mm² = 253.4 mm² over 100 mm ≈ 2.53 mm²/mm
    expect(d.avUse).toBeCloseTo(2.54, 6);
    expect(d.avMin).toBeCloseTo(0.5, 6);
    expect(d.sMax).toBeCloseTo(133.2, 6);
    expect(d.sUse).toBe(100);
  });

  it("returns undefined when the table has no detail columns (old request shape)", () => {
    expect(bcDetailFromRow(["MEMB", "POS", "CHK_STR"], ["1", "I", "OK"])).toBeUndefined();
  });

  it("leaves blank cells undefined instead of 0", () => {
    const row = [...ROW];
    row[HEAD.indexOf("St_Av_use")] = " ";
    expect(bcDetailFromRow(HEAD, row)!.avUse).toBeUndefined();
  });
});

describe("bcDetailFlags", () => {
  it("flags nothing on the live passing row", () => {
    const fl = bcDetailFlags(bcDetailFromRow(HEAD, ROW)!);
    expect(Object.values(fl).some(Boolean)).toBe(false);
  });

  it("flags low ρ, wide stirrups and low Av/s; a zero use is left to CHK_RBR", () => {
    const d = bcDetailFromRow(HEAD, ROW)!;
    const fl = bcDetailFlags({ ...d, top: { ...d.top, rhoUse: 0.2 }, bot: { ...d.bot, rhoUse: 0 }, sUse: 150, avUse: 0.4 });
    expect(fl.topRhoLow).toBe(true);
    expect(fl.botRhoLow).toBe(false);
    expect(fl.stS).toBe(true);
    expect(fl.av).toBe(true);
  });
});

describe("GEN_COVERED_KINDS", () => {
  it("never hides 1.2Mcr (Gen NX has no such column)", () => {
    expect(GEN_COVERED_KINDS.KDS.has("mcrTop")).toBe(false);
    expect(GEN_COVERED_KINDS.KDS.has("sMax")).toBe(true);
  });
});
