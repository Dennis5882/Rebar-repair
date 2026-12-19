// Reads a /doc/ANAL answer. Gen NX reports a failed or skipped analysis as
// HTTP 200 with no `error` object, in the same `message` key a success uses
// (MIDAS-API-NX-SDK doc.analyze, live 2026-07-26 / 10-29 / 11-26):
//   "MIDAS GEN NX command complete"        → solved
//   "MIDAS … Analysis failed."             → solver failed
//   "MIDAS GEN NX Analysis is not allowed." → model the product won't analyse
//   ""                                      → nothing analysed (no supports, slab not generated…)
// Only "command complete" counts as success. Pure; imported by api/model.ts.

export type AnalysisOutcome =
  | { ok: true }
  | { ok: false; code: "analysis_empty" }
  | { ok: false; error: string };

export function classifyAnalysis(data: unknown): AnalysisOutcome {
  const d = data as { error?: { message?: unknown }; message?: unknown } | null;
  if (d && typeof d === "object" && d.error && d.error.message) return { ok: false, error: String(d.error.message) };
  const msg = d && typeof d === "object" && typeof d.message === "string" ? d.message.trim() : null;
  if (msg != null && /command complete\.?$/i.test(msg)) return { ok: true };
  if (!msg) return { ok: false, code: "analysis_empty" };
  return { ok: false, error: msg };
}
