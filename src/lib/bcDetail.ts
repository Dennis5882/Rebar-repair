// Gen NX's own rebar-detailing values for a beam station, read from the BC-TABLE
// columns behind CHK_RBR (main-bar ρ min/use/max and spacing, stirrup Av/s and
// spacing). Pure; imported by api/beam-design-result.ts and the beam board.
//
// Units (live 2026-12-13, Gen NX 2027, request UNIT {FORCE:"KN", DIST:"MM"}):
// ρ in %, s in mm. St_Av_use / St_Av_min are Av/s, but Gen NX divides an area in
// the requested unit by s in CM: 2-D13 @100 reads 25.4 under MM, 0.254 under CM
// (= 2.534 cm² / 10 cm) and 0 under M. So the MM value / 10 = mm²/mm.

export const BC_DETAIL_COLUMNS = [
  "Top_rho_max", "Top_rho_use", "Top_rho_min", "Top_s_max", "Top_s_use",
  "Bot_rho_max", "Bot_rho_use", "Bot_rho_min", "Bot_s_max", "Bot_s_use",
  "St_Av_use", "St_Av_min", "St_s_max", "St_s_use",
] as const;

const AV_MM_TO_MM2_PER_MM = 0.1;

export interface BcFaceDetail {
  rhoMin?: number; // %
  rhoUse?: number;
  rhoMax?: number;
  sMax?: number; // mm, main-bar spacing
  sUse?: number;
}
export interface BcDetail {
  top: BcFaceDetail;
  bot: BcFaceDetail;
  avUse?: number; // mm²/mm (Av/s)
  avMin?: number;
  sMax?: number; // mm, stirrup spacing
  sUse?: number;
}

function cell(head: string[], row: string[], name: string, scale = 1): number | undefined {
  const i = head.indexOf(name);
  if (i < 0) return undefined;
  const raw = row[i];
  if (raw == null || String(raw).trim() === "") return undefined;
  const v = Number(raw);
  return Number.isFinite(v) ? v * scale : undefined;
}

function face(head: string[], row: string[], p: "Top" | "Bot"): BcFaceDetail {
  return {
    rhoMin: cell(head, row, `${p}_rho_min`),
    rhoUse: cell(head, row, `${p}_rho_use`),
    rhoMax: cell(head, row, `${p}_rho_max`),
    sMax: cell(head, row, `${p}_s_max`),
    sUse: cell(head, row, `${p}_s_use`),
  };
}

// One BC-TABLE row (requested with DIST "MM") → detail; undefined when the
// table carried none of the detail columns.
export function bcDetailFromRow(head: string[], row: string[]): BcDetail | undefined {
  if (!BC_DETAIL_COLUMNS.some((c) => head.includes(c))) return undefined;
  return {
    top: face(head, row, "Top"),
    bot: face(head, row, "Bot"),
    avUse: cell(head, row, "St_Av_use", AV_MM_TO_MM2_PER_MM),
    avMin: cell(head, row, "St_Av_min", AV_MM_TO_MM2_PER_MM),
    sMax: cell(head, row, "St_s_max"),
    sUse: cell(head, row, "St_s_use"),
  };
}

// Which values break Gen NX's own limits — only for highlighting; the verdict
// itself is CHK_RBR. A zero "use" (no bars / no stirrups) is left to CHK_RBR.
export interface BcDetailFlags {
  topRhoLow: boolean;
  topRhoHigh: boolean;
  topS: boolean;
  botRhoLow: boolean;
  botRhoHigh: boolean;
  botS: boolean;
  av: boolean;
  stS: boolean;
}
const lt = (a?: number, b?: number) => a != null && b != null && a > 0 && a < b - 1e-9;
const gt = (a?: number, b?: number) => a != null && b != null && b > 0 && a > b + 1e-9;
export function bcDetailFlags(d: BcDetail): BcDetailFlags {
  return {
    topRhoLow: lt(d.top.rhoUse, d.top.rhoMin),
    topRhoHigh: gt(d.top.rhoUse, d.top.rhoMax),
    topS: gt(d.top.sUse, d.top.sMax),
    botRhoLow: lt(d.bot.rhoUse, d.bot.rhoMin),
    botRhoHigh: gt(d.bot.rhoUse, d.bot.rhoMax),
    botS: gt(d.bot.sUse, d.bot.sMax),
    av: lt(d.avUse, d.avMin),
    stS: gt(d.sUse, d.sMax),
  };
}

// App detailing warnings that duplicate a Gen NX CHK_RBR item, per formula
// family. When Gen NX detail values are on screen (saved, re-checked row) these
// app warnings are hidden; the rest (1.2Mcr, seismic, bar diameters) stay.
export const GEN_COVERED_KINDS: Record<"KDS" | "TWN_ACI" | "GB", ReadonlySet<string>> = {
  KDS: new Set(["sMax", "avMin"]),
  TWN_ACI: new Set(["sMax", "avMin", "asMinTop", "asMinBot"]),
  // svMin (ρsv ≥ 0.24ft/fyv) stays: not yet checked against Gen NX's St_Av_min on a GB model.
  GB: new Set(["sMax", "rhoMinTop", "rhoMinBot"]),
};
