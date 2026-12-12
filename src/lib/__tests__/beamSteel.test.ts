import { describe, expect, it } from "vitest";
import { LAYER_CLEAR_MM, faceSteel } from "../beamSteel";
import { emptySectors } from "../beamRebarForm";

const dia = (label: string) => Number(label.slice(1)) || null;
const area = (d: number) => (Math.PI / 4) * d * d;

describe("faceSteel", () => {
  it("one layer: centroid stays at the cover", () => {
    const r = faceSteel({ ...emptySectors().I, topName: "D20", topNum: "4" }, "top", dia, 60);
    expect(r.as).toBeCloseTo(4 * area(20), 6);
    expect(r).toMatchObject({ n: 4, dias: [20], dEq: 20, dc: 60 });
  });
  it("two layers: areas add and the centroid moves inward", () => {
    const r = faceSteel({ ...emptySectors().I, topName: "D20", topNum: "3", top2Name: "D20", top2Num: "2" }, "top", dia, 60);
    expect(r.as).toBeCloseTo(5 * area(20), 6);
    expect(r.n).toBe(5);
    expect(r.dc).toBeCloseTo(60 + (2 / 5) * (LAYER_CLEAR_MM + 20), 6);
  });
  it("GB layer gap is max(25, d) with the largest bar (GB 50010 9.2.1)", () => {
    const s = { ...emptySectors().I, botName: "D32", botNum: "2", bot2Name: "D28", bot2Num: "2" };
    const a1 = area(32), a2 = area(28);
    expect(faceSteel(s, "bot", dia, 60, true).dc).toBeCloseTo(60 + (a2 / (a1 + a2)) * (32 + 30), 6);
    expect(faceSteel(s, "bot", dia, 60).dc).toBeCloseTo(60 + (a2 / (a1 + a2)) * (25 + 30), 6);
  });
  it("is empty without bars", () => {
    expect(faceSteel(emptySectors().I, "bot", dia, 60)).toEqual({ as: 0, n: 0, dias: [], dEq: 0, dc: 60 });
  });
});
