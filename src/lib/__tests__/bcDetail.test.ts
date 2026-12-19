import { describe, expect, it } from "vitest";
import { avPerMm, bcDetailFlags, bcDetailFromRow, BC_DETAIL_COLUMNS, GEN_COVERED_KINDS } from "../bcDetail";

// Live BC-TABLE row (tw_rebb_ST, TWN-USD112, Gen NX 2027, UNIT KN/MM, 2026-12-13):
// element 1, station I, 2-D13 @100.
const HEAD = ["MEMB", "POS", "CHK_RBR", ...BC_DETAIL_COLUMNS];
const ROW = ["1", "I", "OK", "2.726", "1.088", "0.333", "247.75", "68.000", "2.885", "0.936", "0.333", "247.75", "90.667", "25.400", "5.0000", "133.20", "100.00"];

// Same stirrup 2-d20 @150 on the dummy, live 2026-12-19 (UNIT KN/MM).
const ST = ["St_Av_use", "St_Av_min", "St_s_max", "St_s_use"];
const kdsRow = bcDetailFromRow(ST, ["4.1893", "0.2625", "275", "150"])!;
const gbRow = bcDetailFromRow(ST, ["628.4", "-", "350", "150"])!;

describe("bcDetailFromRow", () => {
  it("reads ρ (%), spacing (mm) and the raw Av columns", () => {
    const d = bcDetailFromRow(HEAD, ROW)!;
    expect(d.top).toEqual({ rhoMax: 2.726, rhoUse: 1.088, rhoMin: 0.333, sMax: 247.75, sUse: 68 });
    expect(d.bot.rhoUse).toBe(0.936);
    expect(d.bot.sUse).toBeCloseTo(90.667, 6);
    expect(d.avUseRaw).toBe(25.4);
    expect(d.avMinRaw).toBe(5);
    expect(d.sMax).toBeCloseTo(133.2, 6);
    expect(d.sUse).toBe(100);
  });

  it("returns undefined when the table has no detail columns (old request shape)", () => {
    expect(bcDetailFromRow(["MEMB", "POS", "CHK_STR"], ["1", "I", "OK"])).toBeUndefined();
  });

  it("leaves blank and '-' cells undefined instead of 0", () => {
    const row = [...ROW];
    row[HEAD.indexOf("St_Av_use")] = " ";
    expect(bcDetailFromRow(HEAD, row)!.avUseRaw).toBeUndefined();
    expect(gbRow.avMinRaw).toBeUndefined();
  });
});

describe("avPerMm — the Av column means something different per code", () => {
  it("TWN: Av/s with s in cm ⇒ ÷10 (2-D13 @100 ≈ 2.53 mm²/mm)", () => {
    const a = avPerMm(bcDetailFromRow(HEAD, ROW)!, "TWN_ACI");
    expect(a.use).toBeCloseTo(2.54, 6);
    expect(a.min).toBeCloseTo(0.5, 6);
  });
  it("KDS: already mm²/mm (2-d20 @150 = 628.4/150)", () => {
    expect(avPerMm(kdsRow, "KDS").use).toBeCloseTo(4.1893, 4);
    expect(avPerMm(kdsRow, "KDS").min).toBeCloseTo(0.2625, 4);
  });
  it("GB: the area Av ⇒ ÷ stirrup spacing; no Av,min", () => {
    expect(avPerMm(gbRow, "GB").use).toBeCloseTo(4.1893, 4);
    expect(avPerMm(gbRow, "GB").min).toBeUndefined();
  });
  it("unverified codes show nothing", () => {
    expect(avPerMm(kdsRow, null)).toEqual({ use: undefined, min: undefined });
  });
});

describe("bcDetailFlags", () => {
  it("flags nothing on the live passing row", () => {
    const fl = bcDetailFlags(bcDetailFromRow(HEAD, ROW)!, "TWN_ACI");
    expect(Object.values(fl).some(Boolean)).toBe(false);
  });

  it("flags low ρ, wide stirrups and low Av/s; a zero use is left to CHK_RBR", () => {
    const d = bcDetailFromRow(HEAD, ROW)!;
    const fl = bcDetailFlags({ ...d, top: { ...d.top, rhoUse: 0.2 }, bot: { ...d.bot, rhoUse: 0 }, sUse: 150, avUseRaw: 4 }, "TWN_ACI");
    expect(fl.topRhoLow).toBe(true);
    expect(fl.botRhoLow).toBe(false);
    expect(fl.stS).toBe(true);
    expect(fl.av).toBe(true);
  });
});

describe("GEN_COVERED_KINDS", () => {
  it("never hides 1.2Mcr (no Gen NX column) or GB ρsv (no Gen NX Av,min)", () => {
    expect(GEN_COVERED_KINDS.KDS.has("mcrTop")).toBe(false);
    expect(GEN_COVERED_KINDS.KDS.has("sMax")).toBe(true);
    expect(GEN_COVERED_KINDS.GB.has("svMin")).toBe(false);
  });
});
