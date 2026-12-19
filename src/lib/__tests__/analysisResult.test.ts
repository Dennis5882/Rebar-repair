import { describe, expect, it } from "vitest";
import { classifyAnalysis } from "../analysisResult";

describe("classifyAnalysis (/doc/ANAL answer)", () => {
  it("only 'command complete' is a success", () => {
    expect(classifyAnalysis({ message: "MIDAS GEN NX command complete" })).toEqual({ ok: true });
    expect(classifyAnalysis({ message: "MIDAS CIVIL NX command complete." })).toEqual({ ok: true });
  });

  it("a failed or refused analysis in `message` is a failure carrying that text", () => {
    expect(classifyAnalysis({ message: "MIDAS CIVIL NX Analysis failed." })).toEqual({ ok: false, error: "MIDAS CIVIL NX Analysis failed." });
    expect(classifyAnalysis({ message: "MIDAS GEN NX Analysis is not allowed." })).toEqual({ ok: false, error: "MIDAS GEN NX Analysis is not allowed." });
  });

  it("an empty message means nothing was analysed", () => {
    expect(classifyAnalysis({ message: "" })).toEqual({ ok: false, code: "analysis_empty" });
    expect(classifyAnalysis({})).toEqual({ ok: false, code: "analysis_empty" });
    expect(classifyAnalysis(null)).toEqual({ ok: false, code: "analysis_empty" });
  });

  it("an error body wins", () => {
    expect(classifyAnalysis({ error: { message: "Load information has not been entered for Analysis." } })).toEqual({
      ok: false,
      error: "Load information has not been entered for Analysis.",
    });
  });
});
