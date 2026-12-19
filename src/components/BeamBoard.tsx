import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { useConn } from "../context/ConnContext";
import { useDesignCode } from "../context/DesignCodeContext";
import { useLoadAll } from "../context/LoadAllContext";
import { getAllBeamDesignResults, listBeamSections, runAnalysis, runBeamCheck, runBeamCheckSection, saveRebar, sectionGroupLabel, type BeamSectionGroup } from "../lib/api";
import { formulaFamily } from "../lib/rcBeamCheck";
import { lenToMm as coverToMm, lenToModel as coverToModel, mmPerUnit } from "../lib/units";
import {
  beamFormIssue,
  buildBeamPayload,
  detectInputMode,
  fillFromPayload,
  sectorsEqual,
  type BeamInputMode,
  type SectorFormValues,
} from "../lib/beamRebarForm";
import { hasSecondLayer } from "../lib/beamSteel";
import { genVerdictFromDemand, judgeSection, type DemandBySector, type GenVerdict, type MatProps } from "../lib/beamBoard";
import { kdsBeamDetailing } from "../lib/kdsDetailing";
import { gbBeamDetailing } from "../lib/gbDetailing";
import { twBeamDetailing } from "../lib/twDetailing";
import { DevLengthBlock } from "./DevLengthBlock";
import { CrackBlock } from "./CrackBlock";
import { GenDetailBlock } from "./GenDetailBlock";
import { GEN_COVERED_KINDS } from "../lib/bcDetail";
import { beamPingfa, beamPingfaLine, type BeamPingfa } from "../lib/pingfa";
import { toModelDiameter } from "../data/rcCodePresets";
import type { IssueBase } from "../lib/detailIssues";
import { statusClass, statusText, type StatusMsg } from "../lib/statusMsg";
import { compressKeyRanges } from "../lib/keyRange";
import { SectionPreview } from "./SectionPreview";
import { ReportDrawer, reportVerdict, type ReportLists, type ReportTargets } from "./ReportDrawer";
import { BarSelect } from "./BarSelect";
import { JudgeBar } from "./JudgeBar";
import { BoardEmptyState, BoardSummaryPlaceholder } from "./BoardEmpty";
import { SECTORS, type SectorKey } from "../types/rebar";

// A detailing warning ready to render: KDS and GB rules share one list UI.
type ShownIssue = IssueBase & { sectors: SectorKey[]; msgKey: string };
// complete=false: GB strength-dependent rules were skipped (grade outside the
// GB tables), so the panel must not say "all rules met".
// genCovered: the items Gen NX's CHK_RBR also checks were dropped (its values are shown instead).
type ShownDetail = { issues: ShownIssue[]; complete: boolean; genCovered?: boolean };

// The BEAM tab's primary interface: every beam section on one board (row =
// section), with live φMn/φVn OK-NG judgment and inline editing — see
// memory/beam-board-redesign.md for why this replaced the old scattered
// single-record form. Deliberately NOT a clone of Gen NX's one-section-at-a-
// time modal; the point is to beat it (whole-model view + instant verdict).

interface RowState {
  sectors: Record<SectorKey, SectorFormValues>;
  dt: string;
  db: string;
  b: string; // section width, mm
  h: string; // section depth, mm
  mode: BeamInputMode;
  dirty: boolean;
}

// The verdict actually rendered for a section, plus where it came from:
// "gennx" = Gen NX's own design check (authoritative), "formula" = the
// in-browser φMn/φVn estimate (fallback/preview), "none" = no verdict yet.
type EffVerdict = { ok?: boolean; source: "gennx" | "formula" | "none"; ratFlex?: number; ratShear?: number };

const DEFAULT_B = "400";
const DEFAULT_H = "600";

function rowFromGroup(grp: BeamSectionGroup, defB: string, defH: string, lengthUnit: string): RowState {
  const filled = fillFromPayload(grp.payload);
  return {
    sectors: shearDistToMm(filled.sectors, lengthUnit),
    // REBB stores cover (DT/DB) in the model's native length unit (e.g. 0.0635
    // when the model is in metres = 63.5 mm). The whole UI works in mm — same
    // as B/H — so convert on the way in and back out again only at save time.
    // Without this, a user typing "100" (thinking mm) into a metre-unit model
    // silently wrote 100 m of cover; and the section diagram, which treats
    // DT/DB as mm, drew a near-zero inset for the raw 0.0635 value.
    dt: coverToMm(filled.dt, lengthUnit),
    db: coverToMm(filled.db, lengthUnit),
    // Dims come from /db/SECT (vSIZE, converted to mm by the backend); fall
    // back to a default only for section shapes we can't read (non-SB).
    b: grp.dimB != null ? String(Math.round(grp.dimB)) : defB,
    h: grp.dimH != null ? String(Math.round(grp.dimH)) : defH,
    mode: detectInputMode(filled.sectors),
    dirty: false,
  };
}

function n(s: string): number {
  const v = Number(s);
  return Number.isFinite(v) ? v : 0;
}
// Shear spacing (SHEAR_BAR.DIST) is stored in the model's native length unit
// just like cover. The board works entirely in mm, so convert each sector's
// shearDist on the same load/save boundary as cover — mm in RowState, model
// unit only in the REBB write payload. (These reuse coverToMm/coverToModel,
// which are generic length-string converters despite the "cover" name.)
function shearDistToMm(sectors: Record<SectorKey, SectorFormValues>, unit: string): Record<SectorKey, SectorFormValues> {
  const out = {} as Record<SectorKey, SectorFormValues>;
  for (const k of SECTORS) out[k] = { ...sectors[k], shearDist: coverToMm(sectors[k].shearDist, unit) };
  return out;
}
function shearDistToModel(sectors: Record<SectorKey, SectorFormValues>, unit: string): Record<SectorKey, SectorFormValues> {
  const out = {} as Record<SectorKey, SectorFormValues>;
  for (const k of SECTORS) out[k] = { ...sectors[k], shearDist: coverToModel(sectors[k].shearDist, unit) };
  return out;
}
// Copy of a loaded payload with its cover converted model-unit -> mm, so the
// "before" diagram (which reads DT/DB as mm) matches the "after" diagram built
// from the mm-based form state.
function payloadCoverToMm(p: BeamSectionGroup["payload"], unit: string): BeamSectionGroup["payload"] {
  const it = p.ITEMS?.[0];
  if (!it) return p;
  const dt = it.DT != null ? Number(it.DT) * mmPerUnit(unit) : it.DT;
  const db = it.DB != null ? Number(it.DB) * mmPerUnit(unit) : it.DB;
  return { ...p, ITEMS: [{ ...it, DT: dt, DB: db }] };
}

const MODE_LABEL: Record<BeamInputMode, string> = { all: "beam.modeAll", endCenter: "beam.modeEndCenter", each: "beam.modeEach" };

export function BeamBoard() {
  const { t } = useI18n();
  const { payload: conn, lengthUnit } = useConn();
  const { designCode, materialDB, gbGrade, twSmf, stressUnit, modelInfo } = useDesignCode();
  // fck/fy/fyt state is MPa; kgf/cm² (Taiwan) is the code-paired ×10 view of it.
  const sk = stressUnit === "kgf/cm2" ? 10 : 1;
  const showStress = (v: string) => (v === "" || sk === 1 ? v : String(Math.round(Number(v) * sk * 1e6) / 1e6));
  const stressLabel = (s: string) => (sk === 10 ? s.replace("MPa", "kgf/cm²") : s);
  const readStress = (v: string) => (v === "" || sk === 1 ? v : String(Math.round((Number(v) / sk) * 1e9) / 1e9));
  const { nonce: loadAllNonce } = useLoadAll();

  const [sections, setSections] = useState<Record<string, BeamSectionGroup>>({});
  // Length unit for cover/spacing conversion. The /api/beam-sections response
  // carries the model's own unit, which is authoritative here — ConnContext's
  // lengthUnit is only populated by the connection drawer's "connect" button,
  // so loading sections with just a pasted key (no explicit connect) would
  // otherwise leave it "" and mis-convert every cover. Fall back to lengthUnit.
  const [boardUnit, setBoardUnit] = useState("");
  const [listLoading, setListLoading] = useState(false);
  const [listLoadedOnce, setListLoadedOnce] = useState(false);
  const [status, setStatus] = useState<StatusMsg | null>(null);

  async function handleList() {
    setListLoading(true);
    try {
      const res = await listBeamSections(conn);
      if (!res.ok) {
        setStatus({ ok: false, kind: "listFail", res });
        return;
      }
      setSections(res.sections);
      setBoardUnit(res.unit || "");
      setListLoadedOnce(true);
      setStatus({ ok: true, kind: "sectionsLoaded", count: Object.keys(res.sections).length });
    } catch (e) {
      setStatus({ ok: false, kind: "listError", error: String(e) });
    } finally {
      setListLoading(false);
    }
  }

  // Respond to the Project Review "모든 정보 한번에 불러오기" button.
  useEffect(() => {
    if (loadAllNonce > 0) handleList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadAllNonce]);

  const [fck, setFckState] = useState("24");
  const [fy, setFyState] = useState("400");
  const [fyt, setFytState] = useState("400");
  // Until the user types a material value, follow the design code's usual
  // starting grades (KDS C24/SD400, Taiwan f'c 280 kgf/cm² ≈ 28 MPa / SD420,
  // GB C30/HRB400) instead of leaving the KDS numbers on a Taiwan model.
  const matTouched = useRef(false);
  const setFck = (v: string) => { matTouched.current = true; setFckState(v); };
  const setFy = (v: string) => { matTouched.current = true; setFyState(v); };
  const setFyt = (v: string) => { matTouched.current = true; setFytState(v); };
  const [defB] = useState(DEFAULT_B);
  const [defH] = useState(DEFAULT_H);

  const [rows, setRows] = useState<Record<string, RowState>>({});
  const [order, setOrder] = useState<string[]>([]);
  const [demand, setDemand] = useState<Record<string, DemandBySector>>({});
  const [selectedSid, setSelectedSid] = useState<string | null>(null);
  const [savingSid, setSavingSid] = useState<string | null>(null);
  const [checkingSid, setCheckingSid] = useState<string | null>(null);
  const [fetchingAll, setFetchingAll] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  // Per-section action feedback (save / analyze / fetch results). Kept
  // separate from the top-of-board `status` (which only reports the list
  // load) so the message shows next to the action bar down in the detail
  // panel, not scrolled far away at the toolbar.
  const [actionMsg, setActionMsg] = useState<StatusMsg | null>(null);

  // Board filter/sort — the table height is capped and scrolls (see
  // .table-scroll), so a many-section model doesn't stretch the page; these
  // let the user jump to what matters (search by name, NG-only, reorder)
  // instead of paging, which would hide off-page NG rows.
  const [query, setQuery] = useState("");
  const [ngOnly, setNgOnly] = useState(false);
  const [sortKey, setSortKey] = useState<"default" | "name" | "verdict" | "members">("default");

  // The model's length unit for all cover/spacing math on this board. See the
  // boardUnit declaration above for why the endpoint's unit wins over context.
  const unit = boardUnit || lengthUnit;

  // Rebuild working rows whenever a fresh list arrives. Section grouping and
  // the "one section = identical rebar across its elements" rule come from
  // the backend (api/beam-sections.ts); here each group's representative
  // payload seeds one editable row.
  useEffect(() => {
    const sids = Object.keys(sections);
    const next: Record<string, RowState> = {};
    for (const sid of sids) next[sid] = rowFromGroup(sections[sid], defB, defH, unit);
    setRows(next);
    setOrder(sids);
    setDemand({});
    setSelectedSid(sids.length ? sids[0] : null);
  }, [sections, defB, defH, unit]);

  // Save/demand feedback is section-specific, so drop it when the selected
  // section changes — a stale "saved"/"loaded N" message must not appear to
  // describe a different section the user just clicked into.
  useEffect(() => setActionMsg(null), [selectedSid]);

  const family = formulaFamily(designCode);
  // Gen NX's own BC-TABLE values follow the MODEL's design code (DCON), not the
  // panel pick: St_Av_* changes meaning per code (bcDetail.ts avPerMm), so a
  // hand-picked panel code must not decide how they are read.
  const genFamily = modelInfo?.knownCode ? formulaFamily(modelInfo.dgnCode) : family;
  useEffect(() => {
    if (matTouched.current) return;
    const d = family === "TWN_ACI" ? ["28", "420", "420"] : family === "GB" ? ["30", "400", "400"] : ["24", "400", "400"];
    setFckState(d[0]);
    setFyState(d[1]);
    setFytState(d[2]);
  }, [family]);
  const mat: MatProps = useMemo(() => ({ fck: n(fck), fy: n(fy), fyt: n(fyt) }), [fck, fy, fyt]);

  const judgments = useMemo(() => {
    const out: Record<string, ReturnType<typeof judgeSection>> = {};
    if (!family) return out;
    for (const sid of order) {
      const r = rows[sid];
      if (!r) continue;
      out[sid] = judgeSection(
        family,
        mat,
        materialDB,
        n(r.b),
        n(r.h),
        n(r.dt), // cover + spacing are already mm in row state
        n(r.db),
        r.sectors,
        demand[sid] || {}
      );
    }
    return out;
  }, [family, order, rows, mat, materialDB, demand]);

  // Gen NX detail values exist for a saved (clean) row → shown in the drawer.
  const genDetailShown = (sid: string) => !rows[sid]?.dirty && SECTORS.some((k) => demand[sid]?.[k]?.rbr);

  // Rebar-detailing warnings — KDS (stirrup spacing, Av,min, 1.2Mcr) or GB
  // (ρmin, 表9.2.9 spacing, ρsv, diameters). Advisory, never folded into OK/NG.
  const detailing = useMemo(() => {
    const out: Record<string, ShownDetail> = {};
    if (family !== "KDS" && family !== "GB" && family !== "TWN_ACI") return out;
    for (const sid of order) {
      const r = rows[sid];
      if (!r) continue;
      const args = [mat, materialDB, n(r.b), n(r.h), n(r.dt), n(r.db), r.sectors, demand[sid] || {}] as const;
      // Once Gen NX's own detail values are on screen (saved + re-checked row),
      // drop the app warnings that duplicate a CHK_RBR item; they stay as the
      // preview before a save/re-check.
      // Only when Gen NX checked against the same code the app warnings use.
      const covered = genDetailShown(sid) && genFamily === family ? GEN_COVERED_KINDS[family] : null;
      const keep = <T extends { kind: string }>(d: T) => !covered?.has(d.kind);
      if (family === "KDS") {
        const issues = kdsBeamDetailing(...args).filter(keep).map((d) => ({ ...d, msgKey: d.kind === "sMax" && d.halved ? "board.detail.sMaxHalved" : `board.detail.${d.kind}` }));
        out[sid] = { issues, complete: true, genCovered: !!covered };
      } else if (family === "TWN_ACI") {
        const issues = twBeamDetailing(...args, twSmf).filter(keep).map((d) => ({ ...d, msgKey: `board.twDetail.${d.kind}` }));
        out[sid] = { issues, complete: true, genCovered: !!covered };
      } else {
        const gb = gbBeamDetailing(...args, gbGrade || undefined);
        out[sid] = { issues: gb.issues.filter(keep).map((d) => ({ ...d, msgKey: `board.gbDetail.${d.kind}` })), complete: gb.complete, genCovered: !!covered };
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [family, genFamily, order, rows, mat, materialDB, demand, gbGrade, twSmf]);

  // 平法 (22G101-1) notation — GB models only; adds one board column.
  const showPingfa = family === "GB";
  const boardColCount = 8 + (showPingfa ? 1 : 0);
  const pingfa = useMemo(() => {
    const out: Record<string, BeamPingfa | null> = {};
    if (family !== "GB") return out;
    const dia = (label: string) => toModelDiameter(materialDB, label, "mm");
    for (const sid of order) {
      const r = rows[sid];
      if (r) out[sid] = beamPingfa(r.sectors, n(r.b), n(r.h), mat.fy, mat.fyt, dia);
    }
    return out;
  }, [family, order, rows, mat, materialDB]);

  // Gen NX's own verdict per section, derived from the fetched BC-TABLE data
  // (null when the model isn't KDS or no check has run yet).
  const genVerdicts = useMemo(() => {
    const out: Record<string, GenVerdict | null> = {};
    for (const sid of order) out[sid] = genVerdictFromDemand(demand[sid] || {});
    return out;
  }, [order, demand]);

  // Effective verdict shown per section. Gen NX's is authoritative when present
  // and the row isn't mid-edit — an unsaved edit makes the last Gen NX result
  // stale, so fall back to the in-browser formula "estimate" until re-saved and
  // re-checked. Otherwise the formula verdict; otherwise none.
  const verdicts = useMemo(() => {
    const out: Record<string, EffVerdict> = {};
    for (const sid of order) {
      const dirty = rows[sid]?.dirty;
      const gv = !dirty ? genVerdicts[sid] : null;
      if (gv) {
        out[sid] = { ok: gv.ok, source: "gennx", ratFlex: gv.ratFlex, ratShear: gv.ratShear };
        continue;
      }
      const j = judgments[sid];
      if (j?.ok != null) out[sid] = { ok: j.ok, source: "formula", ratFlex: j.ratioFlex, ratShear: j.ratioShear };
      else out[sid] = { source: "none" };
    }
    return out;
  }, [order, rows, genVerdicts, judgments]);

  const summary = useMemo(() => {
    let ok = 0;
    let ng = 0;
    let judged = 0;
    let dirty = 0;
    for (const sid of order) {
      const v = verdicts[sid];
      if (v?.ok === true) ok++;
      else if (v?.ok === false) ng++;
      if (v?.ok != null) judged++;
      if (rows[sid]?.dirty) dirty++;
    }
    return { total: order.length, ok, ng, judged, dirty };
  }, [order, verdicts, rows]);

  // Filtered + sorted view of `order`. `order` stays the canonical model
  // order; only what the table renders changes. Verdict rank puts NG first
  // (what needs attention), then OK, then not-yet-judged.
  const visibleOrder = useMemo(() => {
    const q = query.trim().toLowerCase();
    let list = order.filter((sid) => {
      if (ngOnly && verdicts[sid]?.ok !== false) return false;
      if (q) {
        const name = (sections[sid]?.name || sid.replace(/^elem:/, "")).toLowerCase();
        if (!name.includes(q)) return false;
      }
      return true;
    });
    if (sortKey !== "default") {
      const rank = (sid: string) => {
        const ok = verdicts[sid]?.ok;
        return ok === false ? 0 : ok === true ? 1 : 2; // NG, OK, unjudged
      };
      list = [...list].sort((a, b) => {
        if (sortKey === "name")
          return (sections[a]?.name || a).localeCompare(sections[b]?.name || b, undefined, { numeric: true });
        if (sortKey === "members")
          return (sections[b]?.elementKeys.length || 0) - (sections[a]?.elementKeys.length || 0);
        return rank(a) - rank(b); // verdict
      });
    }
    return list;
  }, [order, query, ngOnly, sortKey, verdicts, sections]);

  function patchRow(sid: string, patch: Partial<RowState>) {
    setRows((prev) => ({ ...prev, [sid]: { ...prev[sid], ...patch, dirty: true } }));
  }

  function updateSector(sid: string, key: SectorKey, field: keyof SectorFormValues, value: string) {
    setRows((prev) => {
      const r = prev[sid];
      const nextSec = { ...r.sectors, [key]: { ...r.sectors[key], [field]: value } };
      let synced = nextSec;
      // Keep linked stations identical for the collapsed modes — the saved
      // payload has three independent sector objects, so the linkage must be
      // maintained here rather than at save time.
      if (r.mode === "all") synced = { I: nextSec[key], M: nextSec[key], J: nextSec[key] };
      else if (r.mode === "endCenter" && (key === "I" || key === "J")) synced = { ...nextSec, I: nextSec[key], J: nextSec[key] };
      return { ...prev, [sid]: { ...r, sectors: synced, dirty: true } };
    });
  }

  function changeMode(sid: string, mode: BeamInputMode) {
    const r = rows[sid];
    if (!r) return;
    const wouldDiscard =
      (mode === "all" && !(sectorsEqual(r.sectors.I, r.sectors.M) && sectorsEqual(r.sectors.M, r.sectors.J))) ||
      (mode === "endCenter" && !sectorsEqual(r.sectors.I, r.sectors.J));
    if (wouldDiscard && !window.confirm(t("beam.modeChangeConfirm"))) return;
    setRows((prev) => {
      const cur = prev[sid];
      let sectors = cur.sectors;
      if (mode === "all") sectors = { I: cur.sectors.M, M: cur.sectors.M, J: cur.sectors.M };
      else if (mode === "endCenter") sectors = { I: cur.sectors.I, M: cur.sectors.M, J: cur.sectors.I };
      return { ...prev, [sid]: { ...cur, mode, sectors, dirty: true } };
    });
  }

  async function saveGroup(sid: string) {
    const r = rows[sid];
    const grp = sections[sid];
    if (!r || !grp) return;
    const issue = beamFormIssue(r.sectors);
    if (issue) return setActionMsg({ ok: false, kind: "saveInvalid", issue });
    // Row cover AND shear spacing are mm; REBB expects the model's native
    // length unit, so convert both back on the way out.
    const payload = buildBeamPayload(shearDistToModel(r.sectors, unit), coverToModel(r.dt, unit), coverToModel(r.db, unit));
    setSavingSid(sid);
    setActionMsg({ ok: true, kind: "saving" });
    try {
      // REBB is keyed by SECTION number (see api/beam-sections.ts), so this
      // is a single write with the section id as the key — Gen NX applies it
      // to every element using that section automatically. The payload is the
      // canonical read shape (MAIN_BAR_TOP object + DT/DB); the server accepts
      // exactly that on write (live-verified 2026-07-24) and silently drops
      // the old `vMAIN_BAR_TOP` legacy shape, so we do NOT call toWritePayload.
      const res = await saveRebar("BEAM", sid, payload, conn);
      if (!res.ok) {
        setActionMsg({ ok: false, kind: "saveFail", res });
        return;
      }
      setActionMsg({ ok: true, kind: "saveDone" });
      setRows((prev) => ({ ...prev, [sid]: { ...prev[sid], dirty: false } }));
      // The saved rebar invalidates the last Gen NX verdict, but the row is now
      // clean (not dirty). Strip only the Gen NX check fields (keep Mu/Vu demand)
      // so the section falls back to the fresh formula estimate instead of
      // re-showing a stale "Gen NX" OK/NG until the user re-checks.
      setDemand((prev) => {
        const d = prev[sid];
        if (!d) return prev;
        const stripped: DemandBySector = {};
        for (const key of SECTORS) {
          const p = d[key];
          if (!p) continue;
          stripped[key] = { muNeg: p.muNeg, muPos: p.muPos, vu: p.vu }; // demand only, drop Gen NX verdict
        }
        return { ...prev, [sid]: stripped };
      });
    } catch (e) {
      setActionMsg({ ok: false, kind: "saveError", error: String(e) });
    } finally {
      setSavingSid(null);
    }
  }

  // "이 단면 검토 실행": re-run the Gen NX design check for just this section
  // (BC-ANAL scoped to it) and read back its verdict — near-instant, and gives
  // OK/NG directly, so no separate "load results" step is needed. Updates only
  // this section's demand, so genVerdict recomputes for this row alone.
  async function handleSectionRecheck(sid: string) {
    const grp = sections[sid];
    if (!grp) return;
    // BC-TABLE reads are keyed per element, so read back a representative
    // element (lowest id, deterministic) of the section group.
    const repKey = [...grp.elementKeys].sort((a, b) => Number(a) - Number(b))[0];
    setCheckingSid(sid);
    setActionMsg({ ok: true, kind: "sectionChecking" });
    try {
      const res = await runBeamCheckSection(repKey, sid, conn);
      if (!res.ok) {
        setActionMsg(
          res.code === "need_load_comb"
            ? { ok: false, kind: "needLoadComb" }
            : res.code === "need_analysis"
              ? { ok: false, kind: "needAnalysis" }
              : { ok: false, kind: "recheckFail", res }
        );
        return;
      }
      setDemand((prev) => ({ ...prev, [sid]: res.bySector }));
      const hasVerdict = Object.values(res.bySector).some((p) => p?.chk != null);
      setActionMsg(hasVerdict ? { ok: true, kind: "sectionChecked" } : { ok: false, kind: "recheckEmpty" });
    } catch (e) {
      setActionMsg({ ok: false, kind: "recheckFail", res: { ok: false, error: String(e) } });
    } finally {
      setCheckingSid(null);
    }
  }

  // Board-wide demand fetch: one representative element (lowest id) per
  // section — same choice as the single fetch above — sent as one batch. The
  // backend queries each element separately (BC-TABLE's MEMB can't demux a
  // multi-element response), so a many-section model takes a few seconds.
  // Merges into existing demand so a section the batch skips keeps whatever
  // was already loaded for it.
  // One representative element (lowest id) per section — the deterministic key
  // used for every board-wide BC-TABLE read (demand fetch and recheck alike).
  function collectReps(): { repBySid: Record<string, string>; repKeys: string[] } {
    const repBySid: Record<string, string> = {};
    const repKeys: string[] = [];
    for (const sid of order) {
      const grp = sections[sid];
      if (!grp || !grp.elementKeys.length) continue;
      const rep = [...grp.elementKeys].sort((a, b) => Number(a) - Number(b))[0];
      repBySid[sid] = rep;
      repKeys.push(rep);
    }
    return { repBySid, repKeys };
  }

  // Map a per-element batch response back onto section ids, keeping only the
  // sections the batch actually returned data for.
  function mapByElemToSid(byElem: Record<string, DemandBySector>, repBySid: Record<string, string>) {
    const next: Record<string, DemandBySector> = {};
    let loaded = 0;
    for (const sid of order) {
      const rep = repBySid[sid];
      const bySector = rep ? byElem[rep] : undefined;
      if (bySector && Object.keys(bySector).length) {
        next[sid] = bySector;
        loaded++;
      }
    }
    return { next, loaded };
  }

  async function fetchAllDemand() {
    if (!order.length) return;
    const { repBySid, repKeys } = collectReps();
    if (!repKeys.length) return;
    setFetchingAll(true);
    setStatus({ ok: true, kind: "demandAllLoading" });
    try {
      const res = await getAllBeamDesignResults(repKeys, conn);
      if (!res.ok) {
        setStatus({ ok: false, kind: "demandFail", res });
        return;
      }
      const { next, loaded } = mapByElemToSid(res.byElem, repBySid);
      setDemand((prev) => ({ ...prev, ...next }));
      setStatus({ ok: true, kind: "demandAllLoaded", loaded, total: order.length });
    } catch (e) {
      setStatus({ ok: false, kind: "demandFail", res: { ok: false, error: String(e) } });
    } finally {
      setFetchingAll(false);
    }
  }

  // "Gen NX 재검토": re-run the beam design check (BC-ANAL "ALL") and read every
  // section's verdict in one round-trip, then merge into demand — genVerdicts
  // recomputes and those sections switch to Gen NX's authoritative OK/NG. KDS
  // models only; on a non-KDS model the read comes back empty and rows keep
  // their in-browser formula estimate.
  async function handleRecheck() {
    if (!order.length) return;
    const { repBySid, repKeys } = collectReps();
    if (!repKeys.length) return;
    setRechecking(true);
    setStatus({ ok: true, kind: "recheckRunning" });
    try {
      const res = await runBeamCheck(repKeys, conn);
      if (!res.ok) {
        setStatus({ ok: false, kind: "recheckFail", res });
        return;
      }
      const { next, loaded } = mapByElemToSid(res.byElem, repBySid);
      setDemand((prev) => ({ ...prev, ...next }));
      setStatus(
        loaded
          ? { ok: true, kind: "recheckDone", loaded, total: order.length }
          : res.needLoadComb ? { ok: false, kind: "needLoadComb" } : res.needAnalysis
            ? { ok: false, kind: "needAnalysis" }
            : { ok: false, kind: "recheckEmpty" }
      );
    } catch (e) {
      setStatus({ ok: false, kind: "recheckFail", res: { ok: false, error: String(e) } });
    } finally {
      setRechecking(false);
    }
  }

  // Run the whole model's structural analysis (/doc/ANAL) so the design-check
  // results the "결과값 불러오기" button reads are up to date. Confirmed first
  // because it refreshes/invalidates the model's existing analysis results.
  // A long solve can outlast the serverless function: code "timeout"
  // (our abort) or "parse_error" (a raw platform 504) means the solve is
  // likely still running in Gen NX, not that it failed.
  async function runModelAnalysis() {
    if (!window.confirm(t("board.analyzeConfirm"))) return;
    setAnalyzing(true);
    setActionMsg({ ok: true, kind: "analyzing" });
    try {
      const res = await runAnalysis(conn);
      if (res.ok) {
        setActionMsg({ ok: true, kind: "analyzeDone" });
      } else if (res.code === "timeout" || res.code === "parse_error") {
        setActionMsg({ ok: false, kind: "analyzeRunning" });
      } else {
        setActionMsg({ ok: false, kind: "analyzeFail", res });
      }
    } catch (e) {
      setActionMsg({ ok: false, kind: "analyzeFail", res: { ok: false, error: String(e) } });
    } finally {
      setAnalyzing(false);
    }
  }

  const selected = selectedSid ? rows[selectedSid] : null;
  const [reportOpen, setReportOpen] = useState(false);
  const closeReport = useCallback(() => setReportOpen(false), []);
  const reportLists = useMemo<ReportLists>(
    () => ({
      memb: order.flatMap((sid) =>
        [...(sections[sid]?.elementKeys || [])]
          .sort((a, b) => Number(a) - Number(b))
          .map((ek) => ({ key: ek, label: `#${ek}`, sub: sectionGroupLabel(t, sid, sections[sid]), ...reportVerdict(verdicts[sid]) })),
      ),
      prop: order
        .filter((sid) => /^\d+$/.test(sid))
        .map((sid) => ({ key: sid, label: sectionGroupLabel(t, sid, sections[sid]), ...reportVerdict(verdicts[sid]) })),
    }),
    [order, sections, t, verdicts],
  );
  const reportSel = useMemo<ReportTargets | null>(
    () =>
      selectedSid && sections[selectedSid]
        ? { label: sectionGroupLabel(t, selectedSid, sections[selectedSid]), elemKeys: sections[selectedSid].elementKeys, sectionIds: [selectedSid] }
        : null,
    [selectedSid, sections, t],
  );
  const selectedGrp = selectedSid ? sections[selectedSid] : null;
  const selectedJudge = selectedSid ? judgments[selectedSid] : null;
  const selectedVerdict = selectedSid ? verdicts[selectedSid] : null;
  // Stable reference (SectionPreview memoizes on `before` identity) with cover
  // normalized to mm so the loaded diagram matches the current one.
  const beforePreview = useMemo(
    () => (selectedGrp ? payloadCoverToMm(selectedGrp.payload, unit) : null),
    [selectedGrp, unit]
  );

  const visibleSectors: { key: SectorKey; labelKey: string }[] =
    selected?.mode === "all"
      ? [{ key: "M", labelKey: "beam.modeAllLabel" }]
      : selected?.mode === "endCenter"
        ? [
            { key: "I", labelKey: "beam.modeEndLabel" },
            { key: "M", labelKey: "js.sectorTitle.M" },
          ]
        : SECTORS.map((key) => ({ key, labelKey: `js.sectorTitle.${key}` }));

  function repSector(r: RowState): SectorFormValues {
    return r.sectors.M;
  }

  return (
    <div className="beam-board">
      <ReportDrawer member="BEAM" open={reportOpen} onClose={closeReport} conn={conn} selected={reportSel} lists={reportLists} />
      {/* --- toolbar: connection-driven load + global materials --- */}
      <div className="board-toolbar panel">
        <div className="board-toolbar-row">
          <button className="btn primary" type="button" onClick={handleList} disabled={listLoading}>
            {listLoading ? t("board.loadingBtn") : t("board.loadBtn")}
          </button>
          {order.length > 0 && (
            <button className="btn primary board-recheck" type="button" onClick={handleRecheck} disabled={rechecking} title={t("board.recheckHint")}>
              {rechecking ? t("board.rechecking") : t("board.recheckBtn")}
            </button>
          )}
          {order.length > 0 && (
            <button className="btn board-fetch-all" type="button" onClick={fetchAllDemand} disabled={fetchingAll}>
              {fetchingAll ? t("board.fetchingAll") : t("board.fetchAllBtn")}
            </button>
          )}
          {order.length > 0 && (
            <button className="btn" type="button" onClick={() => setReportOpen(true)}>
              {t("report.openBtn")}
            </button>
          )}
          <div className="board-mat">
            <span className="board-mat-title">{t("board.materialTitle")}</span>
            <label className="board-mat-fld">{stressLabel(t("beam.fck"))}<input type="number" step="any" value={showStress(fck)} onChange={(e) => setFck(readStress(e.target.value))} /></label>
            <label className="board-mat-fld">{stressLabel(t("beam.fy"))}<input type="number" step="any" value={showStress(fy)} onChange={(e) => setFy(readStress(e.target.value))} /></label>
            <label className="board-mat-fld">{stressLabel(t("beam.fyt"))}<input type="number" step="any" value={showStress(fyt)} onChange={(e) => setFyt(readStress(e.target.value))} /></label>
          </div>
        </div>
        {status && (
          <div className={"status show " + statusClass(status)} style={{ marginTop: 8 }}>
            {statusText(t, status)}
          </div>
        )}
        {!family && listLoadedOnce && (
          <div className="hint" style={{ marginTop: 6, marginBottom: 0 }}>
            {t("board.unsupportedCode")}
          </div>
        )}
        {family === "GB" && (
          <div className="hint" style={{ marginTop: 6, marginBottom: 0 }}>
            {t("board.gbMaterialHint")}
          </div>
        )}
      </div>

      {/* --- summary strip (dashed stand-ins until the board has data) --- */}
      {order.length === 0 && <BoardSummaryPlaceholder totalLabel={t("board.summaryTotal")} />}
      {order.length > 0 && (
        <div className="board-summary">
          <div className="stat"><div className="k">{t("board.summaryTotal")}</div><div className="v">{summary.total}</div></div>
          <div className={"stat " + (summary.ng ? "ng" : summary.judged ? "ok" : "")}>
            <div className="k">{t("board.summaryOk")}</div>
            <div className="v">{summary.ok}<small> / {summary.judged} {t("board.judgedSuffix")}</small></div>
          </div>
          <div className={"stat " + (summary.ng ? "ng" : "")}><div className="k">{t("board.summaryNg")}</div><div className="v">{summary.ng}</div></div>
          <div className="stat"><div className="k">{t("board.summaryChanged")}</div><div className="v">{summary.dirty}</div></div>
        </div>
      )}

      {/* --- board table --- */}
      <div className="board-wrap">
        <div className="board-head">
          <h2>
            {t("board.title")}{" "}
            {order.length > 0 && (
              <span className="board-count">
                {visibleOrder.length === order.length
                  ? `(${order.length})`
                  : `(${t("board.countFiltered", { shown: visibleOrder.length, total: order.length })})`}
              </span>
            )}
          </h2>
          {order.length > 0 && <span className="board-hint">{t("board.tableHint")}</span>}
        </div>
        {order.length > 0 && (
          <div className="board-filter">
            <input
              className="board-search"
              type="search"
              placeholder={t("board.searchPlaceholder")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              type="button"
              className={"board-ng-toggle" + (ngOnly ? " on" : "")}
              onClick={() => setNgOnly((v) => !v)}
              aria-pressed={ngOnly}
            >
              {t("board.ngOnly")}
            </button>
            <label className="board-sort">
              <span>{t("board.sortLabel")}</span>
              <select value={sortKey} onChange={(e) => setSortKey(e.target.value as typeof sortKey)}>
                <option value="default">{t("board.sortDefault")}</option>
                <option value="name">{t("board.sortName")}</option>
                <option value="verdict">{t("board.sortVerdict")}</option>
                <option value="members">{t("board.sortMembers")}</option>
              </select>
            </label>
          </div>
        )}
        {order.length === 0 ? (
          <BoardEmptyState
            kind="beam"
            title={listLoadedOnce ? t("board.emptyList") : t("board.notLoaded")}
            loadedOnce={listLoadedOnce}
            onLoad={handleList}
            loading={listLoading}
            loadLabel={listLoading ? t("board.loadingBtn") : t("board.loadBtn")}
          />
        ) : (
        <div className="table-scroll">
          <table className="board-table">
            <thead>
              <tr>
                <th>{t("board.colSection")}</th>
                <th>{t("board.colElements")}</th>
                <th>{t("board.colMode")}</th>
                <th>{t("js.topSpec")}</th>
                <th>{t("js.botSpec")}</th>
                <th>{t("js.stirrupSpec")}</th>
                <th>{t("board.colCover")}</th>
                {showPingfa && <th>{t("board.colPingfa")}</th>}
                <th>{t("board.colVerdict")}</th>
              </tr>
            </thead>
            <tbody>
              {visibleOrder.map((sid) => {
                const r = rows[sid];
                const grp = sections[sid];
                if (!r || !grp) return null;
                const rep = repSector(r);
                const v = verdicts[sid];
                const srcTag = v.source === "gennx" ? t("board.verdictGenNx") : v.source === "formula" ? t("board.verdictEstimate") : "";
                const verdict =
                  v.ok == null ? (
                    <span className="verdict none">—</span>
                  ) : (
                    <span className={"verdict " + (v.ok ? "ok" : "ng")} title={srcTag}>
                      {v.ok ? "OK" : "NG"} <span className="rr">{(v.ratFlex ?? 0).toFixed(2)}/{(v.ratShear ?? 0).toFixed(2)}</span>
                      <span className={"vsrc " + v.source}>{srcTag}</span>
                    </span>
                  );
                return (
                  <tr key={sid} className={sid === selectedSid ? "sel" : ""} onClick={() => setSelectedSid(sid)}>
                    <td className="cell-section">
                      <span className="dirty-dot" style={{ visibility: r.dirty ? "visible" : "hidden" }} />
                      <span className="sect-nm">{grp.name || sid.replace(/^elem:/, "")}</span>
                    </td>
                    <td><span className="elem-badge" title={compressKeyRanges(grp.elementKeys)}>{t("board.memberCount", { count: grp.elementKeys.length })}</span></td>
                    <td><span className="mode-chip">{t(MODE_LABEL[r.mode])}</span></td>
                    <td className="mono">{rep.topNum && rep.topName ? <><b>{rep.topNum}{Number(rep.top2Num) > 0 && `+${rep.top2Num}`}</b>×<span className="bar-main">{rep.topName}{Number(rep.top2Num) > 0 && rep.top2Name && rep.top2Name !== rep.topName && `/${rep.top2Name}`}</span></> : "—"}</td>
                    <td className="mono">{rep.botNum && rep.botName ? <><b>{rep.botNum}{Number(rep.bot2Num) > 0 && `+${rep.bot2Num}`}</b>×<span className="bar-main">{rep.botName}{Number(rep.bot2Num) > 0 && rep.bot2Name && rep.bot2Name !== rep.botName && `/${rep.bot2Name}`}</span></> : "—"}</td>
                    <td className="mono">{rep.shearName ? <><span className="bar-stir">{rep.shearName}</span>@{rep.shearDist || "?"}</> : "—"}</td>
                    <td className="mono">{r.dt || "?"}/{r.db || "?"}</td>
                    {showPingfa && <td className="mono cell-pingfa">{pingfa[sid] ? beamPingfaLine(pingfa[sid]!) || "—" : "—"}</td>}
                    <td>
                      {verdict}
                      {(detailing[sid]?.issues.length ?? 0) > 0 && (
                        <span className="detail-warn" title={t("board.detailWarn", { count: detailing[sid].issues.length })}>
                          ⚠ {detailing[sid].issues.length}
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {visibleOrder.length === 0 && (
                <tr>
                  <td colSpan={boardColCount} className="board-empty">{t("board.filterEmpty")}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        )}
      </div>

      {/* --- detail drawer --- */}
      {selected && selectedGrp && selectedSid && (
        <div className="board-detail">
          <div className="panel board-preview-card">
            <div className="board-detail-head">
              <div>
                <div className="detail-nm">{sectionGroupLabel(t, selectedSid, selectedGrp)}</div>
                <div className="detail-el">{t("board.appliesTo", { count: selectedGrp.elementKeys.length, keys: compressKeyRanges(selectedGrp.elementKeys) })}</div>
              </div>
            </div>
            <SectionPreview
              type="BEAM"
              titleKey="beam.previewTitle"
              before={beforePreview}
              after={buildBeamPayload(selected.sectors, selected.dt, selected.db)}
              dims={{ B: selected.b, H: selected.h }}
              sectorKeys={SECTORS}
              legend={
                <>
                  <span><i className="dot" style={{ background: "var(--main-bar)" }} />{t("common.mainBar")}</span>
                  <span><i className="dot" style={{ background: "var(--hoop)" }} />{t("beam.stirrup")}</span>
                </>
              }
            />
          </div>

          <div className="panel board-editor-card">
            <div className="board-detail-head">
              <div className="modeseg">
                {(["all", "endCenter", "each"] as BeamInputMode[]).map((m) => (
                  <button key={m} type="button" className={selected.mode === m ? "on" : ""} onClick={() => changeMode(selectedSid, m)}>
                    {t(MODE_LABEL[m])}
                  </button>
                ))}
              </div>
            </div>

            {visibleSectors.map(({ key, labelKey }) => (
              <div key={key} className="seg-edit">
                <div className="seg-title">{t(labelKey)}</div>
                <div className="row2">
                  <div className="field">
                    <label>{t("js.topSpec")}</label>
                    <BarSelect id={`bd-${key}-top`} placeholder="D22" value={selected.sectors[key].topName} onChange={(v) => updateSector(selectedSid, key, "topName", v)} />
                  </div>
                  <div className="field">
                    <label>{t("js.topCount")}</label>
                    <input type="number" value={selected.sectors[key].topNum} onChange={(e) => updateSector(selectedSid, key, "topNum", e.target.value)} />
                  </div>
                </div>
                <div className="row2">
                  <div className="field">
                    <label>{t("js.top2Spec")}</label>
                    <BarSelect id={`bd-${key}-top2`} placeholder={selected.sectors[key].topName || "D22"} value={selected.sectors[key].top2Name} onChange={(v) => updateSector(selectedSid, key, "top2Name", v)} />
                  </div>
                  <div className="field">
                    <label>{t("js.top2Count")}</label>
                    <input type="number" min={0} value={selected.sectors[key].top2Num} onChange={(e) => updateSector(selectedSid, key, "top2Num", e.target.value)} />
                  </div>
                </div>
                <div className="row2">
                  <div className="field">
                    <label>{t("js.botSpec")}</label>
                    <BarSelect id={`bd-${key}-bot`} placeholder="D22" value={selected.sectors[key].botName} onChange={(v) => updateSector(selectedSid, key, "botName", v)} />
                  </div>
                  <div className="field">
                    <label>{t("js.botCount")}</label>
                    <input type="number" value={selected.sectors[key].botNum} onChange={(e) => updateSector(selectedSid, key, "botNum", e.target.value)} />
                  </div>
                </div>
                <div className="row2">
                  <div className="field">
                    <label>{t("js.bot2Spec")}</label>
                    <BarSelect id={`bd-${key}-bot2`} placeholder={selected.sectors[key].botName || "D22"} value={selected.sectors[key].bot2Name} onChange={(v) => updateSector(selectedSid, key, "bot2Name", v)} />
                  </div>
                  <div className="field">
                    <label>{t("js.bot2Count")}</label>
                    <input type="number" min={0} value={selected.sectors[key].bot2Num} onChange={(e) => updateSector(selectedSid, key, "bot2Num", e.target.value)} />
                  </div>
                </div>
                <div className="row3">
                  <div className="field">
                    <label>{t("js.stirrupSpec")}</label>
                    <BarSelect id={`bd-${key}-stir`} placeholder="D13" value={selected.sectors[key].shearName} onChange={(v) => updateSector(selectedSid, key, "shearName", v)} />
                  </div>
                  <div className="field">
                    <label>{t("js.legCount")}</label>
                    <input type="number" value={selected.sectors[key].shearLeg} onChange={(e) => updateSector(selectedSid, key, "shearLeg", e.target.value)} />
                  </div>
                  <div className="field">
                    <label>{t("common.dist")} (mm)</label>
                    <input type="number" value={selected.sectors[key].shearDist} onChange={(e) => updateSector(selectedSid, key, "shearDist", e.target.value)} />
                  </div>
                </div>
              </div>
            ))}

            <div className="seg-title">{t("board.geomTitle")}</div>
            <div className="row2">
              <div className="field"><label>{t("beam.dtLabel")} (mm)</label>
                <input type="number" step="any" value={selected.dt} onChange={(e) => patchRow(selectedSid, { dt: e.target.value })} /></div>
              <div className="field"><label>{t("beam.dbLabel")} (mm)</label>
                <input type="number" step="any" value={selected.db} onChange={(e) => patchRow(selectedSid, { db: e.target.value })} /></div>
            </div>
            <div className="row2">
              <div className="field"><label>{t("common.widthB")}</label>
                <input type="number" value={selected.b} onChange={(e) => patchRow(selectedSid, { b: e.target.value })} /></div>
              <div className="field"><label>{t("common.heightH")}</label>
                <input type="number" value={selected.h} onChange={(e) => patchRow(selectedSid, { h: e.target.value })} /></div>
            </div>

            {SECTORS.some((k) => hasSecondLayer(selected.sectors[k])) && (
              <div className="hint">{t("board.layerClearNote", { clear: family === "GB" ? "max(25 mm, d)" : "25 mm" })}</div>
            )}

            {/* --- action bar: save · run analysis · re-check this section.
                   The 3-step workflow: a rebar save invalidates Gen NX's solve,
                   so 해석 실행 (whole-model, once) must run before 검토 실행. --- */}
            <div className="board-actions">
              <button className="btn primary" type="button" onClick={() => saveGroup(selectedSid)} disabled={savingSid === selectedSid}>
                {t("board.saveGroupBtn", { count: selectedGrp.elementKeys.length })}
              </button>
              <button className="btn" type="button" onClick={runModelAnalysis} disabled={analyzing}>
                {analyzing ? t("board.analyzing") : t("board.runAnalysisBtn")}
              </button>
              <button className="btn" type="button" onClick={() => handleSectionRecheck(selectedSid)} disabled={checkingSid === selectedSid}>
                {checkingSid === selectedSid ? t("board.checkingSection") : t("board.checkSectionBtn")}
              </button>
              <span className="hint save-note">{selected.dirty ? t("board.unsavedNote") : t("board.savedNote")}</span>
            </div>
            <div className="hint board-actions-hint">{t("board.checkSectionHint")}</div>
            {actionMsg && <div className={"status show " + statusClass(actionMsg)}>{statusText(t, actionMsg)}</div>}

            {/* --- judgment: Gen NX verdict when available, else formula estimate --- */}
            {selectedSid && selectedVerdict && selectedVerdict.source !== "none" && (
              <div className="judge-block">
                <div className="judge-title">
                  {t("board.judgeTitle")}
                  <span className={"judge-src " + selectedVerdict.source}>
                    {selectedVerdict.source === "gennx" ? t("board.verdictGenNx") : t("board.verdictEstimate")}
                  </span>
                </div>
                {selectedVerdict.source === "gennx" ? (
                  <>
                    <JudgeBar label={t("board.flexLabel")} sym="Rat" ratio={selectedVerdict.ratFlex} cap={null} unit="" t={t} />
                    <JudgeBar label={t("board.shearLabel")} sym="Rat" ratio={selectedVerdict.ratShear} cap={null} unit="" t={t} />
                  </>
                ) : (
                  <>
                    <JudgeBar label={t("board.flexLabel")} sym="φMn" ratio={selectedJudge?.ratioFlex} cap={selectedJudge?.phiMnPos ?? selectedJudge?.phiMnNeg ?? null} unit="kN·m" t={t} />
                    <JudgeBar label={t("board.shearLabel")} sym="φVn" ratio={selectedJudge?.ratioShear} cap={selectedJudge?.phiVn ?? null} unit="kN" t={t} />
                  </>
                )}
              </div>
            )}

            {/* --- 平法 notation (GB models only) --- */}
            {family === "GB" && selectedSid && (
              <div className="judge-block pingfa-block">
                <div className="judge-title">{t("board.pingfaTitle")}</div>
                {pingfa[selectedSid] ? (
                  <>
                    <div className="pingfa-sub">{t("board.pingfaJizhong")}</div>
                    <div className="pingfa-lines mono">
                      <div>{selectedGrp.name ? `${selectedGrp.name} ` : ""}{pingfa[selectedSid]!.section}</div>
                      {pingfa[selectedSid]!.stirrup && <div>{pingfa[selectedSid]!.stirrup}</div>}
                      {pingfa[selectedSid]!.longitudinal && <div>{pingfa[selectedSid]!.longitudinal}</div>}
                    </div>
                    {pingfa[selectedSid]!.inSitu.length > 0 && (
                      <>
                        <div className="pingfa-sub">{t("board.pingfaYuanwei")}</div>
                        <ul className="pingfa-insitu">
                          {pingfa[selectedSid]!.inSitu.map((x) => (
                            <li key={x.at + x.face}>
                              <span className="pingfa-at">{t(`board.pingfaAt.${x.at}${x.face}`)}</span>
                              <span className="mono">{x.text}</span>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    <div className="hint detail-note">{t("board.pingfaNote")}</div>
                  </>
                ) : (
                  <div className="hint detail-note">{t("board.pingfaNone")}</div>
                )}
              </div>
            )}

            {/* --- Gen NX's own detailing values (CHK_RBR), saved + re-checked rows --- */}
            {selectedSid && genDetailShown(selectedSid) && <GenDetailBlock demand={demand[selectedSid] || {}} family={genFamily} />}

            {/* --- detailing rules (advisory; KDS or GB models) --- */}
            {(family === "KDS" || family === "GB" || family === "TWN_ACI") && selectedSid && detailing[selectedSid] && (
              <div className="judge-block detail-block">
                <div className="judge-title">{t(family === "GB" ? "board.gbDetailTitle" : family === "TWN_ACI" ? "board.twDetailTitle" : "board.detailTitle")}</div>
                {!detailing[selectedSid].complete && <div className="hint detail-note">{t("board.gbDetailPartial")}</div>}
                {detailing[selectedSid].issues.length === 0 ? (
                  detailing[selectedSid].complete && <div className="detail-ok">{t(family === "GB" ? "board.gbDetailOk" : family === "TWN_ACI" ? "board.twDetailOk" : "board.detailOk")}</div>
                ) : (
                  <ul className="detail-list">
                    {detailing[selectedSid].issues.map((d, i) => (
                      <li key={i}>
                        <span className="detail-st">{d.sectors.join("·")}</span>
                        {t(d.msgKey, { actual: d.actual, limit: d.limit })}
                        {!d.demandKnown && <span className="detail-nd">{t("board.detail.noDemand")}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {detailing[selectedSid].genCovered && <div className="hint detail-note">{t("board.gd.coveredNote")}</div>}
                <div className="hint detail-note">
                  {family === "TWN_ACI" ? t(twSmf ? "board.twDetailNoteSmf" : "board.twDetailNote") : family !== "GB" ? t("board.detailNote") : gbGrade ? t("board.gbDetailNoteSeis", { grade: t(`designCode.gbGrade${gbGrade}`) }) : t("board.gbDetailNote")}
                </div>
              </div>
            )}

            {/* --- Taiwan development / lap lengths (標準圖 RC02 equations), cm --- */}
            {family === "TWN_ACI" && selectedSid && rows[selectedSid] && (
              <DevLengthBlock
                fck={mat.fck}
                fy={mat.fy}
                materialDB={materialDB}
                bars={SECTORS.flatMap((k) => [rows[selectedSid].sectors[k].topName, rows[selectedSid].sectors[k].botName])}
              />
            )}

            {/* --- crack width (GB 50010 7.1.2), service moment read from Gen NX --- */}
            {family === "GB" && selectedSid && rows[selectedSid] && (
              <CrackBlock
                conn={conn}
                elemKeys={selectedGrp.elementKeys}
                sectors={rows[selectedSid].sectors}
                b={n(rows[selectedSid].b)}
                h={n(rows[selectedSid].h)}
                dt={n(rows[selectedSid].dt)}
                db={n(rows[selectedSid].db)}
                fcuk={mat.fck}
                materialDB={materialDB}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
