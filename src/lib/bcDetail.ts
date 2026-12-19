// Gen NX's own rebar-detailing values for a beam station, read from the BC-TABLE
// columns behind CHK_RBR (main-bar ρ min/use/max and spacing, stirrup Av and
// spacing). Pure; imported by api/beam-design-result.ts and the beam board.
//
// Units (Gen NX 2027, request UNIT {FORCE:"KN", DIST:"MM"}): ρ in %, s in mm.
// St_Av_use / St_Av_min MEAN DIFFERENT THINGS PER DESIGN CODE (live, same
// 2-d20 @150 stirrup on the dummy, and 2-D13 @100 on the TWN model):
//   KDS 41 20      4.1893 = Av/s in mm²/mm            (live 2026-12-19)
//   TWN-USD112     25.4   = Av/s with s in cm (÷10)   (live 2026-12-13)
//   GB/T50010-10   628.4  = Av in mm², no spacing     (live 2026-12-19; no Av,min)
// So the server passes the raw MM values on and the board converts them with
// `avPerMm` once it knows the design code. Other codes: not checked ⇒ hidden.

export const BC_DETAIL_COLUMNS = [
  "Top_rho_max", "Top_rho_use", "Top_rho_min", "Top_s_max", "Top_s_use",
  "Bot_rho_max", "Bot_rho_use", "Bot_rho_min", "Bot_s_max", "Bot_s_use",
  "St_Av_use", "St_Av_min", "St_s_max", "St_s_use",
] as const;

export type DetailFamily = "KDS" | "TWN_ACI" | "GB";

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
  avUseRaw?: number; // St_Av_use as Gen NX sent it under DIST MM (meaning depends on the code)
  avMinRaw?: number;
  sMax?: number; // mm, stirrup spacing
  sUse?: number;
}

function cell(head: string[], row: string[], name: string): number | undefined {
  const i = head.indexOf(name);
  if (i < 0) return undefined;
  const raw = row[i];
  if (raw == null || String(raw).trim() === "") return undefined;
  const v = Number(raw); // "-" (not applicable) ⇒ NaN ⇒ undefined
  return Number.isFinite(v) ? v : undefined;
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
    avUseRaw: cell(head, row, "St_Av_use"),
    avMinRaw: cell(head, row, "St_Av_min"),
    sMax: cell(head, row, "St_s_max"),
    sUse: cell(head, row, "St_s_use"),
  };
}

// Stirrup Av/s in mm²/mm for the model's design code (see the table above);
// undefined where the code's meaning has not been verified.
export function avPerMm(d: BcDetail, family: DetailFamily | null | undefined): { use?: number; min?: number } {
  const conv = (v?: number): number | undefined => {
    if (v == null) return undefined;
    if (family === "KDS") return v;
    if (family === "TWN_ACI") return v / 10;
    if (family === "GB") return d.sUse && d.sUse > 0 ? v / d.sUse : undefined;
    return undefined;
  };
  return { use: conv(d.avUseRaw), min: conv(d.avMinRaw) };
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
export function bcDetailFlags(d: BcDetail, family: DetailFamily | null | undefined): BcDetailFlags {
  const av = avPerMm(d, family);
  return {
    topRhoLow: lt(d.top.rhoUse, d.top.rhoMin),
    topRhoHigh: gt(d.top.rhoUse, d.top.rhoMax),
    topS: gt(d.top.sUse, d.top.sMax),
    botRhoLow: lt(d.bot.rhoUse, d.bot.rhoMin),
    botRhoHigh: gt(d.bot.rhoUse, d.bot.rhoMax),
    botS: gt(d.bot.sUse, d.bot.sMax),
    av: lt(av.use, av.min),
    stS: gt(d.sUse, d.sMax),
  };
}

// App detailing warnings that duplicate a Gen NX CHK_RBR item, per formula
// family. When Gen NX detail values are on screen (saved, re-checked row) these
// app warnings are hidden; the rest (1.2Mcr, seismic, bar diameters) stay.
export const GEN_COVERED_KINDS: Record<DetailFamily, ReadonlySet<string>> = {
  KDS: new Set(["sMax", "avMin"]),
  TWN_ACI: new Set(["sMax", "avMin", "asMinTop", "asMinBot"]),
  // GB: Gen NX reports no Av,min, so svMin (ρsv ≥ 0.24ft/fyv) stays with the app.
  GB: new Set(["sMax", "rhoMinTop", "rhoMinBot"]),
};
