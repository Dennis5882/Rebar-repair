import type { VercelRequest, VercelResponse } from "@vercel/node";
import { fetchMidas, resolveBase, setCorsPost } from "../server/midas.js";
// Pure CC/WC-TABLE parsers live in src/lib so they're unit-tested; imported here
// with the mandatory explicit .js extension (see the ESM notes in server/midas.ts).
import { parseColumnRows, parseWallRows, parseBraceRows } from "../src/lib/memberCheck.js";
import { buildReportArgument, type ReportRequest } from "../src/lib/reportArgs.js";
import { parseServiceMoments } from "../src/lib/gbCrack.js";
import { BC_DETAIL_COLUMNS, bcDetailFromRow, type BcDetail } from "../src/lib/bcDetail.js";

// Reads already-computed Mu/Vu demand from Gen NX's BC-TABLE (manual §55,
// DESIGN/RC/KDS-41-20-2022/BC-TABLE) — a read of results the user already
// generated in Gen NX's own UI. Handles BOTH a single element (`elemKey`, for
// the per-section "결과값 불러오기") and a batch (`elemKeys[]`, for the board-
// wide "전 단면 결과값 불러오기"). The batch path reads up to BATCH_CHUNK
// elements per call and splits the rows by MEMB (Gen NX 2027, live 2026-12-12:
// 98 elements in one call = 5.7 s and each element's rows equal its own
// single-element read; one call per element cost ~0.7 s each and ran past the
// budget). A chunk that fails falls back to one call per element.
//
// Beam single + batch AND the column/wall member checks all live in ONE
// function on purpose: the Hobby plan caps a deployment at 12 Serverless
// Functions, and a separate route plus a shared lib module (which Vercel also
// compiles into its own function) pushed us over. Keeping the parse helpers
// inline here avoids extra functions. `member` selects the path: BEAM (default,
// per-element/per-station BC-TABLE) | COLUMN (CC-TABLE, one row per element,
// grouped by SECT) | WALL (WC-TABLE, one row per WID+Story, grouped by WID).
//
// *-ANAL was long documented as a Gen NX crash risk but live re-verified
// 2026-07-25 to run cleanly on current builds (see genxn-api-schema-findings);
// it runs only when the caller passes `recheck`.
//
// Each path/literal below is its own constant, not derived from ENDPOINTS, so a
// future edit there can't silently break this file — all in the KDS-41-20-2022
// namespace. Despite the name, BC-TABLE also returns a GB/T50010-10 model's
// check results (live 2026-10-12); a model with no results returns empty.
const BC_TABLE_PATH = "/DESIGN/RC/KDS-41-20-2022/BC-TABLE";

// The design-check PERFORM endpoint. Long documented as a Gen NX crash risk,
// but live re-verified 2026-07-25 to run cleanly on current builds (see
// genxn-api-schema-findings) — used only when the caller explicitly asks for a
// recheck. PERFORM_TYPE "ALL" re-checks the whole model in ~2s; reading is
// still per-element below. Kept as its own literal in the same KDS namespace.
const BC_ANAL_PATH = "/DESIGN/RC/KDS-41-20-2022/BC-ANAL";
// Column check (CC-ANAL/CC-TABLE) and wall check (WC-ANAL/WC-TABLE). CC-TABLE is
// keyed per element with an explicit SECT column; WC-TABLE per WID+Story — so
// each is a single read (no per-element loop), unlike beams.
const CC_ANAL_PATH = "/DESIGN/RC/KDS-41-20-2022/CC-ANAL";
const CC_TABLE_PATH = "/DESIGN/RC/KDS-41-20-2022/CC-TABLE";
const WC_ANAL_PATH = "/DESIGN/RC/KDS-41-20-2022/WC-ANAL";
const WC_TABLE_PATH = "/DESIGN/RC/KDS-41-20-2022/WC-TABLE";
// Brace check (BRC-ANAL/BRC-TABLE) — same shape as the column check (MEMB+SECT,
// single position), but the ratio columns are HYPHENATED like walls (Rat-P/…).
const BRC_ANAL_PATH = "/DESIGN/RC/KDS-41-20-2022/BRC-ANAL";
const BRC_TABLE_PATH = "/DESIGN/RC/KDS-41-20-2022/BRC-TABLE";
const ANAL_TIMEOUT_MS = 25000;

// Batch needs headroom: a many-section model runs one BC-TABLE call per
// section. Query timeout stays short; the whole loop stops before the
// function ceiling and returns a clean partial result.
const PER_CALL_TIMEOUT_MS = 7000;
// CC/WC/BRC-TABLE: Gen NX 2027 checks on read, so the first read after an
// analysis can take several seconds (a 7 s cap timed out live 2026-12-12).
const MEMBER_TABLE_TIMEOUT_MS = 20000;
const TOTAL_BUDGET_MS = 55000;
export const config = { maxDuration: 60 };

const SECTORS = ["I", "M", "J"] as const;
type SectorKey = (typeof SECTORS)[number];

interface DemandPoint {
  muNeg?: number;
  muPos?: number;
  vu?: number;
  // Gen NX's own design-check verdict for this position (read straight from
  // BC-TABLE, no in-browser formula). `chk` = CHK_STR (strength), `chkRbr` =
  // CHK_RBR (rebar detailing); ratN/ratP/ratV = demand/capacity ratios for
  // negative moment / positive moment / shear.
  chk?: string;
  chkRbr?: string;
  ratN?: number;
  ratP?: number;
  ratV?: number;
  // Gen NX's rebar-detailing values behind CHK_RBR (ρ %, spacing mm, Av/s mm²/mm).
  rbr?: BcDetail;
}

// The single-element BC-TABLE request body. Requesting UNIT explicitly makes
// the response come back in kN·mm / kN regardless of the model's display unit.
// DIST is MM (not M) so the detail spacings and Av/s keep their precision:
// under M, St_Av_* round to 0 (live 2026-12-13). parseBcTable scales the
// moments back to kN·m.
function bcTableBody(elemNums: number | number[]) {
  return {
    Argument: {
      TABLE_TYPE: "MEMB",
      PRI_SORT: 1,
      ELEMS: { KEYS: Array.isArray(elemNums) ? elemNums : [elemNums] },
      RESULT: 0,
      UNIT: { FORCE: "KN", DIST: "MM" },
      // COMPONENTS is a strict column filter: anything parseBcTable reads must
      // be listed here or BC-TABLE never returns it. The verdict columns were
      // missing from 2026-07-25 to 2026-10-12, so beams only ever showed the
      // in-browser "예상" estimate, never Gen NX's own verdict (found live on a
      // GB model; the same KDS-path table serves GB/T50010-10 results too).
      COMPONENTS: ["MEMB", "POS", "Neg_Mu", "Pos_Mu", "Sh_Vu", "CHK_STR", "CHK_RBR", "Rat-N", "Rat-P", "Rat-V", ...BC_DETAIL_COLUMNS],
    },
  };
}

// `Number("")` is 0 (not NaN) in JS, so a blank/whitespace cell would parse as
// a real, finite 0 — indistinguishable from a genuinely reported zero and
// liable to silently overwrite a typed demand value with 0 on merge. Reject
// blank cells explicitly.
function readAbsNum(row: string[], idx: number): number | undefined {
  if (idx < 0) return undefined;
  const raw = row[idx];
  if (raw == null || raw.trim() === "") return undefined;
  const v = Math.abs(Number(raw));
  return Number.isFinite(v) ? v : undefined;
}

// String cell (CHK_STR/CHK_RBR), trimmed; undefined when blank or absent.
function readStr(row: string[], idx: number): string | undefined {
  if (idx < 0) return undefined;
  const raw = row[idx];
  if (raw == null || String(raw).trim() === "") return undefined;
  return String(raw).trim();
}

// Response top-level key is the requested TABLE_NAME but has been observed to
// vary ("Result Table") — read the first value. Column positions come from
// HEAD at runtime, not hardcoded indices.
function parseBcTable(data: any): Record<SectorKey, DemandPoint> {
  const out: Record<SectorKey, DemandPoint> = {} as Record<SectorKey, DemandPoint>;
  const table = data && typeof data === "object" ? Object.values(data)[0] : null;
  const head: string[] = (table as any)?.HEAD || [];
  const rows: string[][] = (table as any)?.DATA || [];
  if (!head.length || !rows.length) return out;

  const posIdx = head.indexOf("POS");
  const negMuIdx = head.indexOf("Neg_Mu");
  const posMuIdx = head.indexOf("Pos_Mu");
  const vuIdx = head.indexOf("Sh_Vu");
  // Gen NX verdict columns (live HEAD 2026-07-25): CHK_STR / CHK_RBR and the
  // demand/capacity ratios Rat-N (neg moment) / Rat-P (pos moment) / Rat-V
  // (shear). Note the hyphens — not underscores.
  const chkIdx = head.indexOf("CHK_STR");
  const chkRbrIdx = head.indexOf("CHK_RBR");
  const ratNIdx = head.indexOf("Rat-N");
  const ratPIdx = head.indexOf("Rat-P");
  const ratVIdx = head.indexOf("Rat-V");
  if (posIdx < 0) return out;

  for (const row of rows) {
    const pos = row[posIdx];
    if (!SECTORS.includes(pos as SectorKey)) continue;
    const point: DemandPoint = {};
    // Requested in kN·mm (DIST MM) → kN·m.
    const muNeg = readAbsNum(row, negMuIdx);
    if (muNeg !== undefined) point.muNeg = muNeg / 1000;
    const muPos = readAbsNum(row, posMuIdx);
    if (muPos !== undefined) point.muPos = muPos / 1000;
    const vu = readAbsNum(row, vuIdx);
    if (vu !== undefined) point.vu = vu;
    const chk = readStr(row, chkIdx);
    if (chk !== undefined) point.chk = chk;
    const chkRbr = readStr(row, chkRbrIdx);
    if (chkRbr !== undefined) point.chkRbr = chkRbr;
    const ratN = readAbsNum(row, ratNIdx);
    if (ratN !== undefined) point.ratN = ratN;
    const ratP = readAbsNum(row, ratPIdx);
    if (ratP !== undefined) point.ratP = ratP;
    const ratV = readAbsNum(row, ratVIdx);
    if (ratV !== undefined) point.ratV = ratV;
    const rbr = bcDetailFromRow(head, row);
    if (rbr) point.rbr = rbr;
    out[pos as SectorKey] = point;
  }
  return out;
}

// Multi-element BC-TABLE: rows split by their MEMB cell, each group parsed as
// a single-element table.
function parseBcTableByMemb(data: any): Record<string, Record<SectorKey, DemandPoint>> {
  const table = data && typeof data === "object" ? (Object.values(data)[0] as any) : null;
  const head: string[] = table?.HEAD || [];
  const rows: string[][] = table?.DATA || [];
  const membIdx = head.indexOf("MEMB");
  if (membIdx < 0) return {};
  const groups: Record<string, string[][]> = {};
  for (const row of rows) (groups[String(row[membIdx]).trim()] ??= []).push(row);
  const out: Record<string, Record<SectorKey, DemandPoint>> = {};
  for (const [memb, g] of Object.entries(groups)) out[memb] = parseBcTable({ T: { HEAD: head, DATA: g } });
  return out;
}

const BATCH_CHUNK = 50;
const BATCH_CALL_TIMEOUT_MS = 20000;

// Up to BATCH_CHUNK elements in one BC-TABLE call; null when the call fails
// (timeout, error body such as a deleted element) so the caller can fall back.
async function fetchMany(base: string, apiKey: string, elemNums: number[]): Promise<Record<string, Record<SectorKey, DemandPoint>> | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), BATCH_CALL_TIMEOUT_MS);
  try {
    const result = await fetchMidas(`${base}${BC_TABLE_PATH}`, apiKey, { method: "POST", signal: controller.signal, body: bcTableBody(elemNums) });
    if (!result.ok || bcTableErrorMessage(result.data)) return null;
    return parseBcTableByMemb(result.data);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

// BC-TABLE returns HTTP 200 even for a real error (e.g. an orphaned element:
// `{"error":{"message":"Element N does not exist."}}`). Returns the message
// when the body is that error shape, else null.
function bcTableErrorMessage(data: any): string | null {
  if (data && data.error && data.error.message) return String(data.error.message);
  return null;
}

// One element's demand, or null on any failure/timeout/error-body — used by
// the batch loop, where a bad element just means "no demand for this one",
// never a whole-batch failure.
async function fetchOne(base: string, apiKey: string, elemNum: number): Promise<Record<SectorKey, DemandPoint> | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PER_CALL_TIMEOUT_MS);
  try {
    const result = await fetchMidas(`${base}${BC_TABLE_PATH}`, apiKey, {
      method: "POST",
      signal: controller.signal,
      body: bcTableBody(elemNum),
    });
    if (!result.ok) return null;
    if (bcTableErrorMessage(result.data)) return null;
    return parseBcTable(result.data);
  } catch {
    return null; // includes AbortError — a slow element is treated as "no data"
  } finally {
    clearTimeout(timeout);
  }
}

// Run a design check (BC-ANAL / CC-ANAL / WC-ANAL — `analPath` picks which).
// `arg` selects the scope: whole model (PERFORM_TYPE "ALL", the board-wide
// "전체 재검토") or a single section/element (SECTIONS/ELEMS, the per-section
// recheck — far faster). Returns the ANAL error message if it reported one
// (notably " Please perform analysis." — HTTP 200 with an error body — when a
// rebar/member change has invalidated the model's analysis results), else null.
// A hang/timeout returns null: the check may have committed anyway, so the
// caller reads the *-TABLE regardless (see genxn-api-schema-findings).
async function runAnal(base: string, apiKey: string, analPath: string, arg: Record<string, unknown> = { PERFORM_TYPE: "ALL" }): Promise<string | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), ANAL_TIMEOUT_MS);
  try {
    const r = await fetchMidas(`${base}${analPath}`, apiKey, {
      method: "POST",
      signal: controller.signal,
      body: { Argument: arg },
    });
    const msg = !r.ok ? r.error : r.data?.error?.message ? String(r.data.error.message) : null;
    // Gen NX 2027 runs the KDS-path *-ANAL for KDS 41 20 models only: a TWN/GB
    // model answers 400 "Current design code is not KDS 41 20 : 2022." (live
    // 2026-12-12). Not a failure: BC-TABLE re-checks on read with the current
    // rebar and analysis (a weakened beam read NG with no *-ANAL), so read on.
    if (msg && /design code is not KDS/i.test(msg)) return null;
    return msg;
  } catch {
    return null; // hang/timeout: results may already be committed
  } finally {
    clearTimeout(timeout);
  }
}

// BC-ANAL's "please perform analysis" precondition error — a rebar/member edit
// invalidated the last solve, so the FE analysis ("해석 실행" /doc/ANAL) must run
// again before the design check can produce results. The board surfaces this as
// a prompt to press "해석 실행" (the middle button in the detail drawer).
const needsAnalysis = (msg: string | null): boolean => !!msg && /perform analysis/i.test(msg);
// *-ANAL with no design load combinations answers 200 {"error":"failed:LoadCombination"}
// (live 2026-10-13). /ope/LCOM-CONC auto-generation works for KDS 41 20 only,
// so the board tells the user to generate the combos in Gen NX's GUI.
const needsLoadComb = (msg: string | null): boolean => !!msg && /LoadCombination/i.test(msg);

// --- COLUMN / WALL member checks. The CC/WC-TABLE column-name mapping + row
// grouping is pure and lives in src/lib/memberCheck.ts (parseColumnRows /
// parseWallRows), unit-tested there; this file only builds the request bodies,
// extracts HEAD/DATA, and runs the ANAL/read round-trip.

// Extract the HEAD/DATA table (top key varies, e.g. "Result Table").
function tableHeadRows(data: any): { head: string[]; rows: string[][] } {
  const first = data && typeof data === "object" ? Object.values(data)[0] : undefined;
  const head: string[] = (first as any)?.HEAD ?? [];
  const rows: string[][] = (first as any)?.DATA ?? [];
  return { head, rows };
}

// `elems`, when given, scopes the read to those elements (the per-section
// recheck) so CC-TABLE returns only the section's rows, not the whole model.
const ccTableBody = (elems?: number[]) => ({
  Argument: {
    TABLE_TYPE: "MEMB",
    UNIT: { FORCE: "KN", DIST: "M" },
    ...(elems && elems.length ? { ELEMS: { KEYS: elems } } : {}),
    // Pu/fck/fy/fys feed the GB seismic checks (axial ratio, ρmin) — present on
    // every code's CC-TABLE (live 2026-10-13: unlisted/unknown names are ignored).
    COMPONENTS: ["MEMB", "SECT", "CHK_STR", "Rat_P", "Rat_M", "Rat_My", "Rat_Mz", "Rat_V_end", "Rat_V_mid", "Pu", "fck", "fy", "fys"],
  },
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const wcTableBody = (_elems?: number[]) => ({
  Argument: {
    TABLE_TYPE: "WID+STORY",
    UNIT: { FORCE: "KN", DIST: "M" },
    COMPONENTS: ["WID", "Story", "CHK_STR", "CHK_RBR", "Rat-Py", "Rat-Pz", "Rat-My", "Rat-Mz", "Rat-V", "Pu", "Lw", "hw", "fck", "fy", "fys", "rhoV.use(%)", "rhoH.use(%)", "V-Rebar", "H-Rebar", "BarLayer"],
  },
});

// BRC-TABLE: like CC but hyphenated ratio columns and single position. `elems`
// scopes the per-section read (same as columns).
const brcTableBody = (elems?: number[]) => ({
  Argument: {
    TABLE_TYPE: "MEMB",
    UNIT: { FORCE: "KN", DIST: "M" },
    ...(elems && elems.length ? { ELEMS: { KEYS: elems } } : {}),
    COMPONENTS: ["MEMB", "SECT", "CHK_STR", "Rat-P", "Rat-M", "Rat-My", "Rat-Mz", "Rat-V"],
  },
});

// Read a member table (already-committed results — no ANAL), or an error body.
async function readMemberTable(base: string, apiKey: string, tablePath: string, body: unknown): Promise<{ data?: any; error?: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), MEMBER_TABLE_TIMEOUT_MS);
  try {
    const r = await fetchMidas(`${base}${tablePath}`, apiKey, { method: "POST", signal: controller.signal, body });
    if (!r.ok) return { error: r.error };
    const em = bcTableErrorMessage(r.data);
    return em ? { error: em } : { data: r.data };
  } catch (e: any) {
    return { error: e?.name === "AbortError" ? "timeout" : String(e) };
  } finally {
    clearTimeout(timeout);
  }
}

// Per-member check config. `scoped` members (COLUMN/BRACE) support a fast
// section-scoped recheck (BC-ANAL SECTIONS + a table read filtered to the
// section's elements); WALL always re-runs ALL (cheap) and reads by WID+Story.
const MEMBER_CFG = {
  COLUMN: { anal: CC_ANAL_PATH, table: CC_TABLE_PATH, body: ccTableBody, parse: parseColumnRows, scoped: true },
  BRACE: { anal: BRC_ANAL_PATH, table: BRC_TABLE_PATH, body: brcTableBody, parse: parseBraceRows, scoped: true },
  WALL: { anal: WC_ANAL_PATH, table: WC_TABLE_PATH, body: wcTableBody, parse: parseWallRows, scoped: false },
} as const;

// COLUMN / WALL / BRACE check. `recheck` runs the corresponding *-ANAL first
// (whole model, or scoped to one section for column/brace), then reads the
// table. When the ANAL reports the "please perform analysis" precondition,
// return empty + needAnalysis (never surface stale rows as authoritative).
// Non-KDS / no-rebar models return an empty map → the board shows "판정 보류".
async function handleMemberCheck(
  member: "COLUMN" | "WALL" | "BRACE",
  base: string,
  apiKey: string,
  opts: { recheck?: boolean; sectionId?: unknown; elemKeys?: unknown },
  res: VercelResponse
) {
  const cfg = MEMBER_CFG[member];
  // Per-section recheck passes the section's element ids → read only those rows
  // instead of the whole model's table.
  const elems = cfg.scoped && Array.isArray(opts.elemKeys) ? opts.elemKeys.map(Number).filter(Number.isFinite) : [];
  const body = cfg.body(elems);

  if (opts.recheck) {
    const sn = Number(opts.sectionId);
    const arg = cfg.scoped && Number.isFinite(sn) ? { PERFORM_TYPE: "SECTIONS", SECTIONS: [sn] } : { PERFORM_TYPE: "ALL" };
    const analErr = await runAnal(base, apiKey, cfg.anal, arg);
    if (needsLoadComb(analErr)) return res.json({ ok: true, byKey: {}, needLoadComb: true });
    if (needsAnalysis(analErr)) return res.json({ ok: true, byKey: {}, needAnalysis: true });
  }

  const { data, error } = await readMemberTable(base, apiKey, cfg.table, body);
  if (error) {
    if (error === "timeout") return res.json({ ok: false, code: "timeout" });
    return res.json({ ok: false, error });
  }
  const { head, rows } = tableHeadRows(data);
  return res.json({ ok: true, byKey: cfg.parse(head, rows) });
}

// Writes the report file(s) on the PC running Gen NX and returns where. A
// many-element Graphic export renders one page per member, so allow most of
// the function's budget. 200 {"error":…} / SUCCESS:false are failures too.
async function handleReport(base: string, apiKey: string, reqBody: ReportRequest, res: VercelResponse) {
  const built = buildReportArgument(reqBody);
  if (!built.ok) return res.status(400).json({ ok: false, code: `report_${built.code}` });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 50000);
  try {
    const r = await fetchMidas(`${base}${built.path}`, apiKey, { method: "POST", signal: controller.signal, body: { Argument: built.argument } });
    if (!r.ok) return res.json({ ok: false, error: r.error });
    const data = r.data || {};
    if (data.error) return res.json({ ok: false, error: data.error.message || "Unknown Error" });
    if (data.SUCCESS !== true) return res.json({ ok: false, error: data.MESSAGE || "Report export failed" });
    return res.json({ ok: true, filePath: String(data.FILE_PATH || ""), exportPath: built.argument.EXPORT_PATH });
  } catch (e: any) {
    if (e?.name === "AbortError") return res.json({ ok: false, code: "timeout" });
    return res.json({ ok: false, error: e.message });
  } finally {
    clearTimeout(timeout);
  }
}

// Crack-width support (GB 50010 7.1.2): list the model's SERVICE design combos
// (/db/LCOM-CONC ACTIVE "SERVICE") and, when `lc` is given, read each element's
// service moment My at I / mid / J from /post/TABLE BEAMFORCE — design combos
// are addressed as "NAME(CBC)" (live 2026-10-13; "(CB)" returns nothing).
async function handleService(base: string, apiKey: string, svc: { elemKeys?: unknown; lc?: unknown }, res: VercelResponse) {
  const comb = await fetchMidas(`${base}/db/LCOM-CONC`, apiKey, { method: "GET" });
  const recs = comb.ok ? (comb.data?.["LCOM-CONC"] ?? {}) : {};
  const combos = Object.values(recs as Record<string, any>)
    .filter((c) => String(c?.ACTIVE || "").toUpperCase() === "SERVICE" && c?.NAME)
    .map((c) => String(c.NAME));
  const lc = typeof svc.lc === "string" ? svc.lc : "";
  const keys = Array.isArray(svc.elemKeys) ? svc.elemKeys.map(Number).filter(Number.isFinite) : [];
  if (!lc || !keys.length) return res.json({ ok: true, combos });
  const r = await fetchMidas(`${base}/post/TABLE`, apiKey, {
    method: "POST",
    body: {
      Argument: {
        TABLE_NAME: "SVC",
        TABLE_TYPE: "BEAMFORCE",
        UNIT: { FORCE: "KN", DIST: "M" },
        NODE_ELEMS: { KEYS: keys },
        LOAD_CASE_NAMES: [`${lc}(CBC)`],
        PARTS: ["PartI", "Part2/4", "PartJ"],
        COMPONENTS: ["Elem", "Load", "Part", "Moment-y"],
      },
    },
  });
  if (!r.ok) return res.json({ ok: false, error: r.error });
  if (r.data?.error) return res.json({ ok: false, error: r.data.error.message || "Unknown Error" });
  const { head, rows } = tableHeadRows(r.data);
  return res.json({ ok: true, combos, byElem: parseServiceMoments(head, rows) });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setCorsPost(res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).end();

  const { product, apiKey, baseUrl, elemKey, elemKeys, recheck, sectionId, member, report, service } = req.body || {};
  const base = resolveBase(product, baseUrl);
  if (!apiKey) return res.status(400).json({ ok: false, code: "missing_key" });
  if (!base) return res.status(400).json({ ok: false, code: "unknown_product", product });

  // --- design-check report export (*-REPORT) — multiplexed here instead of a
  // new route to stay inside the Hobby function budget.
  if (report && typeof report === "object") return handleReport(base, apiKey, report as ReportRequest, res);

  // --- service-moment read for the GB crack-width check (combos + My at I/M/J)
  if (service && typeof service === "object") return handleService(base, apiKey, service, res);

  // --- COLUMN / WALL / BRACE member check (single read, grouped by SECT / WID)
  if (member === "COLUMN" || member === "WALL" || member === "BRACE") {
    return handleMemberCheck(member, base, apiKey, { recheck, sectionId, elemKeys }, res);
  }

  // --- batch mode: one element per call, sequentially, within a time budget
  if (Array.isArray(elemKeys)) {
    if (elemKeys.length === 0) return res.status(400).json({ ok: false, code: "missing_key_id" });
    const seen = new Set<string>();
    const targets: { key: string; num: number }[] = [];
    for (const raw of elemKeys) {
      const key = String(raw);
      if (seen.has(key)) continue;
      seen.add(key);
      const num = Number(raw);
      if (Number.isFinite(num)) targets.push({ key, num });
    }
    // Budget from here so BC-ANAL's own time counts against the total — the read
    // loop must fit under the function's maxDuration alongside a slow recheck.
    const start = Date.now();
    // Recheck once for the whole model before reading — one BC-ANAL "ALL" is
    // cheaper and more consistent than per-element checks.
    const analErr = recheck ? await runAnal(base, apiKey, BC_ANAL_PATH) : null;
    // A rebar/member edit invalidated the solve: BC-TABLE would only return the
    // stale pre-edit verdict, which must not be surfaced as authoritative. Skip
    // the (wasted) reads and tell the frontend to run "해석 실행" first.
    if (needsLoadComb(analErr)) return res.json({ ok: true, byElem: {}, needLoadComb: true });
    if (needsAnalysis(analErr)) return res.json({ ok: true, byElem: {}, needAnalysis: true });
    const byElem: Record<string, Record<SectorKey, DemandPoint>> = {};
    let partial = false;
    for (let i = 0; i < targets.length && !partial; i += BATCH_CHUNK) {
      const chunk = targets.slice(i, i + BATCH_CHUNK);
      const many = Date.now() - start > TOTAL_BUDGET_MS ? null : await fetchMany(base, apiKey, chunk.map((x) => x.num));
      for (const { key, num } of chunk) {
        if (Date.now() - start > TOTAL_BUDGET_MS) {
          partial = true; // out of time — return what we have
          break;
        }
        const bySector = many ? many[String(num)] : await fetchOne(base, apiKey, num);
        if (bySector && Object.keys(bySector).length > 0) byElem[key] = bySector;
      }
    }
    return res.json({ ok: true, byElem, partial });
  }

  // --- single mode
  if (!elemKey) return res.status(400).json({ ok: false, code: "missing_key_id" });
  const elemNum = Number(elemKey);
  if (!Number.isFinite(elemNum)) return res.status(400).json({ ok: false, code: "missing_key_id" });

  // Per-section recheck: re-run BC-ANAL for just this section (SECTIONS by
  // number) — or, when the id isn't a real numeric SECT (an "elem:" fallback),
  // for just this element (ELEMS). Either way it targets one member, not the
  // whole model, so it's near-instant.
  let analErr: string | null = null;
  if (recheck) {
    const sn = Number(sectionId);
    const arg = Number.isFinite(sn)
      ? { PERFORM_TYPE: "SECTIONS", SECTIONS: [sn] }
      : { PERFORM_TYPE: "ELEMS", ELEMS: { KEYS: [elemNum] } };
    analErr = await runAnal(base, apiKey, BC_ANAL_PATH, arg);
  }

  // Keep well under the platform timeout to return a clean, translatable error.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const result = await fetchMidas(`${base}${BC_TABLE_PATH}`, apiKey, {
      method: "POST",
      signal: controller.signal,
      body: bcTableBody(elemNum),
    });
    const tableErr = result.ok ? bcTableErrorMessage(result.data) : result.error;
    // A rebar edit invalidated the solve — surface a dedicated code so the UI
    // can tell the user to run "해석 실행" first, not a generic failure.
    if (needsLoadComb(analErr)) return res.json({ ok: false, code: "need_load_comb" });
    if (needsAnalysis(analErr) || needsAnalysis(tableErr)) return res.json({ ok: false, code: "need_analysis" });
    if (!result.ok) return res.json({ ok: false, error: result.error });
    if (tableErr) return res.json({ ok: false, error: tableErr });
    return res.json({ ok: true, bySector: parseBcTable(result.data) });
  } catch (e: any) {
    if (e?.name === "AbortError") return res.json({ ok: false, code: "timeout" });
    return res.json({ ok: false, error: e.message });
  } finally {
    clearTimeout(timeout);
  }
}
