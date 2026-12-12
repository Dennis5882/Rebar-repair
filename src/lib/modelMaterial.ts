import { DESIGN_CODES, MATERIAL_DBS } from "../data/rcCodePresets";

// Which rebar material DB (MATERIAL_DBS key) the open Gen NX model actually
// uses, read from the model instead of picked by hand. A model's bar-name
// family (D19 / d20 / P20 / #6 …) is fixed per FILE when it is created and is
// NOT the concrete standard (live 2026-12-12: a model with KS19(RC) concrete
// took only GB "d20" labels), so the bar names already stored in REBB/REBC/
// REBR/REBW are the strongest evidence. MATD's rebar code and the design code
// only break ties inside a family (D = KS / CNS / JIS, P = EN / BS) or stand in
// when the model has no rebar yet.

export interface ModelCodes {
  dgnCode: string; // /db/DCON DGNCODE, "" when none
  rebarCodes: string[]; // /db/MATD REBAR_CODENAME (distinct)
  labels: string[]; // bar names found in REBB/REBC/REBR/REBW (distinct, sample)
}

export type MaterialBasis = "labels" | "matd" | "code";

export interface DetectedMaterial {
  materialDB: string | null;
  basis: MaterialBasis | null;
  evidence: string; // shown to the user, e.g. "D22, D13" or "CNS560-18(RC)"
}

const FAMILY_RULES: [RegExp, string][] = [
  [/^#\d+M$/, "#M"],
  [/^#\d+$/, "#"],
  [/^\d+M$/, "M"],
  [/^D\d+$/, "D"],
  [/^d\d+$/, "d"],
  [/^P\d+$/, "P"],
  [/^Ø\d+$/, "Ø"],
];

/** Bar-name family of one label ("D22" → "D", "d20" → "d"), or null. */
export function barFamily(label: string): string | null {
  const l = label.trim();
  for (const [re, fam] of FAMILY_RULES) if (re.test(l)) return fam;
  return null;
}

const dbsOfFamily = (fam: string) => Object.keys(MATERIAL_DBS).filter((k) => MATERIAL_DBS[k].system === fam);
const dbOfRebarCode = (code: string) => Object.keys(MATERIAL_DBS).find((k) => MATERIAL_DBS[k].dbName.includes(code)) ?? null;

export function detectMaterialDb(m: ModelCodes): DetectedMaterial {
  const codeDb = DESIGN_CODES[m.dgnCode]?.materialDB ?? null;
  const matdDbs = m.rebarCodes.map(dbOfRebarCode).filter((x): x is string => !!x);

  const counts: Record<string, number> = {};
  for (const l of m.labels) {
    const f = barFamily(l);
    if (f) counts[f] = (counts[f] ?? 0) + 1;
  }
  const fam = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
  if (fam) {
    const cands = dbsOfFamily(fam);
    const pick = matdDbs.find((d) => cands.includes(d)) ?? (codeDb && cands.includes(codeDb) ? codeDb : null) ?? cands[0] ?? null;
    if (pick) return { materialDB: pick, basis: "labels", evidence: m.labels.filter((l) => barFamily(l) === fam).slice(0, 3).join(", ") };
  }
  if (matdDbs.length) return { materialDB: matdDbs[0], basis: "matd", evidence: m.rebarCodes.find((c) => dbOfRebarCode(c) === matdDbs[0]) ?? "" };
  if (codeDb) return { materialDB: codeDb, basis: "code", evidence: m.dgnCode };
  return { materialDB: null, basis: null, evidence: "" };
}
