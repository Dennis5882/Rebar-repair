import type { SectorKey } from "../types/rebar";
import { SECTORS } from "../types/rebar";
import { TENSION_FACE } from "./detailIssues";
import { faceSteel } from "./beamSteel";
import { barArea_mm2, flexuralCapacity, shearCapacity, type RcFormulaFamily } from "./rcBeamCheck";
import { toModelDiameter } from "../data/rcCodePresets";
import type { SectorFormValues } from "./beamRebarForm";
import type { BcDetail } from "./bcDetail";

// Per-section capacity + OK/NG judgment for the BEAM board. Reuses the exact
// same verified capacity formulas the single-beam check panel uses
// (rcBeamCheck.ts) — the board just runs them for every section at once and
// reduces the three stations (I/M/J) to one governing (worst) result per
// section, so a whole model's flexural/shear adequacy reads at a glance.

export interface SectorDemand {
  muNeg?: number; // hogging (top steel) demand, kN·m
  muPos?: number; // sagging (bottom steel) demand, kN·m
  vu?: number; // shear demand, kN
  // Gen NX's own design-check verdict for this station, read from BC-TABLE
  // (present only on a KDS model after a check has run). chk/chkRbr = CHK_STR/
  // CHK_RBR; ratN/ratP/ratV = demand/capacity ratios (neg moment/pos/shear).
  chk?: string;
  chkRbr?: string;
  ratN?: number;
  ratP?: number;
  ratV?: number;
  rbr?: BcDetail; // Gen NX detailing values behind CHK_RBR (ρ, spacing, Av/s)
}
export type DemandBySector = Partial<Record<SectorKey, SectorDemand>>;

// Gen NX's authoritative verdict for a section, reduced from its I/M/J stations
// — the worst (max) ratio across stations, OK only if every station's strength
// AND rebar-detail check passed. Returns null when the demand carries no Gen NX
// verdict at all (non-KDS model, or check not yet run) so the board can fall
// back to the in-browser formula. Kept pure + exported for unit testing.
export interface GenVerdict {
  ok: boolean;
  ratFlex?: number;
  ratShear?: number;
}
// Same rule as the column/wall reducer (memberCheck.ts): "OK…" passes, and any
// other meaningful value fails. Gen NX writes a failure as a mode code, not "NG":
// CHK_STR "PM-"/"V-", and CHK_RBR "V" for a too-wide stirrup (live 2026-12-19,
// GB dummy, d20 @400 > s.max 350) or "P" (TWN). Placeholders "-", "----", "N/A"
// and "" count as neither, since treating them as NG would flag a passing member.
const isPlaceholder = (s: string): boolean => { const t = s.trim(); return t === "" || /^-+$/.test(t) || /^n\/?a$/i.test(t); };
const isOk = (s?: string): boolean => s != null && /^ok/i.test(s.trim());
const isNg = (s?: string): boolean => s != null && !isPlaceholder(s) && !isOk(s);
export function genVerdictFromDemand(demand: DemandBySector): GenVerdict | null {
  let sawChk = false;
  let anyNg = false;
  let ratFlex: number | undefined;
  let ratShear: number | undefined;
  for (const key of SECTORS) {
    const d = demand[key];
    if (!d) continue;
    if (isOk(d.chk) || isNg(d.chk)) sawChk = true; // a recognizable verdict
    if (isNg(d.chk)) anyNg = true;
    if (isNg(d.chkRbr)) anyNg = true;
    if (d.ratN != null) ratFlex = Math.max(ratFlex ?? 0, d.ratN);
    if (d.ratP != null) ratFlex = Math.max(ratFlex ?? 0, d.ratP);
    if (d.ratV != null) ratShear = Math.max(ratShear ?? 0, d.ratV);
  }
  if (!sawChk) return null;
  return { ok: !anyNg, ratFlex, ratShear };
}

export interface MatProps {
  fck: number;
  fy: number;
  fyt: number;
}

export interface SectorCap {
  phiMnNeg: number | null; // top-steel flexural capacity
  phiMnPos: number | null; // bottom-steel flexural capacity
  phiVn: number | null;
}

function num(s: string): number {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
}

// Every length this consumes is already in mm: b/h/cover come from RowState
// (converted on load), and shear spacing (s.shearDist) is now canonical mm on
// the board too — same as cover — so there is no model-unit↔mm conversion left
// here at all. The board is unit-agnostic; conversion happens only at the
// load/save boundary in BeamBoard.tsx.
export function sectorCapacity(
  family: RcFormulaFamily,
  mat: MatProps,
  materialDB: string,
  b_mm: number,
  h_mm: number,
  dt_mm: number,
  db_mm: number,
  s: SectorFormValues,
  station?: SectorKey
): SectorCap {
  const dia = (label: string) => toModelDiameter(materialDB, label, "mm");
  const top = faceSteel(s, "top", dia, dt_mm, family === "GB");
  const bot = faceSteel(s, "bot", dia, db_mm, family === "GB");
  const asTop = top.as;
  const asBot = bot.as;
  const dNeg = h_mm - top.dc; // top bars resist negative (hogging) moment
  const dPos = h_mm - bot.dc; // bottom bars resist positive (sagging) moment
  // The opposite face acts as compression steel (KDS/TWN strain-compatibility).
  const compNeg = asBot > 0 && db_mm > 0 ? { As: asBot, d: bot.dc } : undefined;
  const compPos = asTop > 0 && dt_mm > 0 ? { As: asTop, d: top.dc } : undefined;
  const neg = asTop > 0 ? flexuralCapacity(family, mat.fck, mat.fy, b_mm, dNeg, asTop, compNeg) : null;

  const pos = asBot > 0 ? flexuralCapacity(family, mat.fck, mat.fy, b_mm, dPos, asBot, compPos) : null;

  const shearDia = toModelDiameter(materialDB, s.shearName, "mm");
  const av = shearDia && s.shearLeg ? barArea_mm2(shearDia) * num(s.shearLeg) : 0;
  const dShear = Math.max(dNeg, dPos) || h_mm;
  // Tension steel at the station (top at the supports, bottom at mid-span) for
  // the Taiwan ρw-dependent Vc; without a station take the larger face.
  const asT = station ? (TENSION_FACE[station].top ? asTop : asBot) : Math.max(asTop, asBot);
  const shear = shearCapacity(family, mat.fck, mat.fyt, b_mm, dShear, av, num(s.shearDist), asT > 0 ? asT : undefined);

  return {
    phiMnNeg: neg ? neg.phiMn_kNm : null,
    phiMnPos: pos ? pos.phiMn_kNm : null,
    phiVn: shear ? shear.phiVn_kN : null,
  };
}

export interface BoardJudge {
  // Governing (minimum) capacities across the section's I/M/J stations.
  phiMnNeg: number | null;
  phiMnPos: number | null;
  phiVn: number | null;
  // Worst demand/capacity ratio across stations & actions — undefined when
  // no demand has been supplied yet (fetched or typed), so the board shows
  // capacity but withholds an OK/NG verdict rather than implying "OK" from
  // an absent demand.
  ratioFlex?: number;
  ratioShear?: number;
  ok?: boolean;
}

function minCap(a: number | null, b: number | null): number | null {
  if (a == null) return b;
  if (b == null) return a;
  return Math.min(a, b);
}

// Governs a section: minimum capacity across stations, worst ratio across
// stations where a demand exists. Flexural ratio folds both hogging and
// sagging (each against its own capacity); shear its own.
export function judgeSection(
  family: RcFormulaFamily,
  mat: MatProps,
  materialDB: string,
  b_mm: number,
  h_mm: number,
  dt_mm: number,
  db_mm: number,
  sectors: Record<SectorKey, SectorFormValues>,
  demand: DemandBySector
): BoardJudge {
  let govNeg: number | null = null;
  let govPos: number | null = null;
  let govV: number | null = null;
  let ratioFlex: number | undefined;
  let ratioShear: number | undefined;

  for (const key of SECTORS) {
    const cap = sectorCapacity(family, mat, materialDB, b_mm, h_mm, dt_mm, db_mm, sectors[key], key);
    govNeg = minCap(govNeg, cap.phiMnNeg);
    govPos = minCap(govPos, cap.phiMnPos);
    govV = minCap(govV, cap.phiVn);

    const d = demand[key];
    if (d) {
      if (d.muNeg != null && cap.phiMnNeg && cap.phiMnNeg > 0) ratioFlex = Math.max(ratioFlex ?? 0, d.muNeg / cap.phiMnNeg);
      if (d.muPos != null && cap.phiMnPos && cap.phiMnPos > 0) ratioFlex = Math.max(ratioFlex ?? 0, d.muPos / cap.phiMnPos);
      if (d.vu != null && cap.phiVn && cap.phiVn > 0) ratioShear = Math.max(ratioShear ?? 0, d.vu / cap.phiVn);
    }
  }

  const hasVerdict = ratioFlex != null || ratioShear != null;
  const ok = hasVerdict ? (ratioFlex ?? 0) <= 1 && (ratioShear ?? 0) <= 1 : undefined;
  return { phiMnNeg: govNeg, phiMnPos: govPos, phiVn: govV, ratioFlex, ratioShear, ok };
}
