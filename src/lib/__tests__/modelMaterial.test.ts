import { describe, expect, it } from "vitest";
import { barFamily, detectMaterialDb } from "../modelMaterial";

describe("barFamily", () => {
  it("classifies the label families Gen NX bar DBs use", () => {
    expect(["D22", "d20", "P20", "#6", "#19M", "20M", "Ø16", "X1"].map(barFamily)).toEqual(["D", "d", "P", "#", "#M", "M", "Ø", null]);
  });
});

describe("detectMaterialDb", () => {
  it("bar names win over the concrete standard (live 2026-12-12: KS19(RC) model took only d20)", () => {
    expect(detectMaterialDb({ dgnCode: "KDS 41 20 : 2022", rebarCodes: ["KS19(RC)"], labels: ["d20", "d10"] })).toEqual({
      materialDB: "GB/T 1499.2",
      basis: "labels",
      evidence: "d20, d10",
    });
  });
  it("splits the D family by MATD's rebar code (Taiwan model: CNS560-18(RC), D22)", () => {
    expect(detectMaterialDb({ dgnCode: "TWN-USD112", rebarCodes: ["CNS560-18(RC)"], labels: ["D22", "D13"] }).materialDB).toBe("CNS 560");
  });
  it("then by the design code's default, then the first DB of the family", () => {
    expect(detectMaterialDb({ dgnCode: "AIJ-WSD99", rebarCodes: [], labels: ["D19"] }).materialDB).toBe("JIS G3112");
    expect(detectMaterialDb({ dgnCode: "", rebarCodes: [], labels: ["D19"] }).materialDB).toBe("KS D 3504");
  });
  it("without rebar records falls back to MATD, then to the design code", () => {
    expect(detectMaterialDb({ dgnCode: "KDS 41 20 : 2022", rebarCodes: ["CNS560-18(RC)"], labels: [] })).toEqual({ materialDB: "CNS 560", basis: "matd", evidence: "CNS560-18(RC)" });
    expect(detectMaterialDb({ dgnCode: "GB/T50010-10", rebarCodes: [], labels: [] })).toEqual({ materialDB: "GB/T 1499.2", basis: "code", evidence: "GB/T50010-10" });
    expect(detectMaterialDb({ dgnCode: "", rebarCodes: [], labels: [] }).materialDB).toBeNull();
  });
});
