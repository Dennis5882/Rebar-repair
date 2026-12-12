import { barArea_mm2 } from "./rcBeamCheck";
import type { SectorFormValues } from "./beamRebarForm";

export type DiaOf = (label: string) => number | null;

// Clear distance between the two bar layers, mm. REBB has no field for it, so
// the code minimum is assumed: KDS 14 20 50 4.2.2(2) and Taiwan 25.2.2 = 25 mm;
// GB 50010 9.2.1 = max(25 mm, d) with d the largest bar diameter.
export const LAYER_CLEAR_MM = 25;
export const layerClear = (dMax: number, gb: boolean): number => (gb ? Math.max(LAYER_CLEAR_MM, dMax) : LAYER_CLEAR_MM);

export const hasSecondLayer = (s: SectorFormValues): boolean => count(s.top2Num) > 0 || count(s.bot2Num) > 0;

export interface FaceSteel {
  as: number; // total area of both layers, mm²
  n: number; // total bar count
  dias: number[]; // diameter of each layer that has bars (outer layer first)
  dEq: number; // equivalent diameter Σnd²/Σnd, mm (0 without bars)
  dc: number; // concrete face → centroid of all the bars, mm
}

const count = (s: string): number => {
  const n = Number(s);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

// Main bars of one beam face, both layers together. `cover` is DT/DB in mm,
// taken as concrete face → centre of the OUTER layer.
export function faceSteel(s: SectorFormValues, face: "top" | "bot", dia: DiaOf, cover: number, gb = false): FaceSteel {
  const name1 = face === "top" ? s.topName : s.botName;
  const name2 = (face === "top" ? s.top2Name : s.bot2Name) || name1;
  const layers = [
    { d: name1 ? dia(name1) : null, n: count(face === "top" ? s.topNum : s.botNum) },
    { d: name2 ? dia(name2) : null, n: count(face === "top" ? s.top2Num : s.bot2Num) },
  ];
  const [a1, a2] = layers.map((l) => (l.d ? barArea_mm2(l.d) * l.n : 0));
  const used = layers.filter((l): l is { d: number; n: number } => !!l.d && l.n > 0);
  const as = a1 + a2;
  const [d1, d2] = layers.map((l) => l.d ?? 0);
  const pitch = layerClear(Math.max(d1, d2), gb) + (d1 + d2) / 2;
  const nd = used.reduce((sum, l) => sum + l.n * l.d, 0);
  return {
    as,
    n: used.reduce((sum, l) => sum + l.n, 0),
    dias: used.map((l) => l.d),
    dEq: nd > 0 ? used.reduce((sum, l) => sum + l.n * l.d * l.d, 0) / nd : 0,
    dc: as > 0 ? cover + (a2 / as) * pitch : cover,
  };
}
