import { useI18n } from "../i18n/useI18n";
import { useDesignCode } from "../context/DesignCodeContext";
import { DESIGN_CODE_ORDER, DESIGN_CODES, MATERIAL_DBS, defaultMaterialDB, isVerified, rcCheckFamily } from "../data/rcCodePresets";
import type { GbSystem, SeismicGrade } from "../lib/gbSeismic";

const MATERIAL_DB_KEYS = Object.keys(MATERIAL_DBS);

// Drives every bar-size dropdown (BarSelect) across BEAM/COLUMN/WALL/BRACE —
// picking a country/design code here changes which rebar sizes those
// dropdowns offer everywhere in the app, not just the Guide drawer's
// read-only reference table (CodeReferenceSection reads the same context).
//
// Design code and rebar material standard are independent choices: a
// Eurocode design commonly defaults to EN 10080 rebar, but a project may
// still specify Korean (KS D 3504) rebar under that same design code — so
// the material dropdown here can be overridden away from its default.
export function DesignCodeSelector() {
  const { t } = useI18n();
  const { modelInfo, designCode, setDesignCode, materialDB, setMaterialDB, isOverride, gbGrade, setGbGrade, gbSystem, setGbSystem, twSmf, setTwSmf, stressUnit, setStressUnit } = useDesignCode();
  const isGb = rcCheckFamily(designCode) === "GB";
  const isTw = rcCheckFamily(designCode) === "TWN_ACI";

  return (
    <section className="panel">
      <div className="row2">
        <div className="field">
          <label htmlFor="designCode">{t("guide.codeDesignLabel")}</label>
          <select id="designCode" value={designCode} onChange={(e) => setDesignCode(e.target.value)}>
            {DESIGN_CODE_ORDER.map((code) => (
              <option key={code} value={code}>
                {code} {DESIGN_CODES[code]?.country ? `(${t(`country.${DESIGN_CODES[code]!.country}`)})` : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="materialDB">
            {t("guide.codeMaterialLabel")}{" "}
            <span className={"badge " + (isVerified(materialDB) ? "verified" : "unverified")}>
              {isVerified(materialDB) ? t("designCode.verifiedBadge") : t("designCode.unverifiedBadge")}
            </span>
          </label>
          <select id="materialDB" value={materialDB} onChange={(e) => setMaterialDB(e.target.value)}>
            {MATERIAL_DB_KEYS.map((key) => (
              <option key={key} value={key}>
                {MATERIAL_DBS[key].label} ({t(`country.${MATERIAL_DBS[key].country}`)})
              </option>
            ))}
          </select>
        </div>
      </div>
      {/* GB only: seismic grade + structure type drive the 审图-style seismic
          detailing checks on every board (Gen NX has no API field for them). */}
      {isGb && (
        <>
          <div className="row2 gb-seismic">
            <div className="field">
              <label htmlFor="gbGrade">{t("designCode.gbGradeLabel")}</label>
              <select id="gbGrade" value={gbGrade} onChange={(e) => setGbGrade(Number(e.target.value) as 0 | SeismicGrade)}>
                <option value={0}>{t("designCode.gbGrade0")}</option>
                {[1, 2, 3, 4].map((g) => (
                  <option key={g} value={g}>{t(`designCode.gbGrade${g}`)}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="gbSystem">{t("designCode.gbSystemLabel")}</label>
              <select id="gbSystem" value={gbSystem} disabled={gbGrade === 0} onChange={(e) => setGbSystem(e.target.value as GbSystem)}>
                {(["frame", "dual", "frameSupported"] as const).map((s) => (
                  <option key={s} value={s}>{t(`designCode.gbSystem.${s}`)}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="hint" style={{ marginTop: 0 }}>{t("designCode.gbSeismicHint")}</div>
        </>
      )}
      {/* TWN only: 特殊抗彎矩構架 turns on the 18.3 beam detailing rules. */}
      {isTw && (
        <>
          <div className="row2 gb-seismic">
            <div className="field">
              <label htmlFor="twFrame">{t("designCode.twFrameLabel")}</label>
              <select id="twFrame" value={twSmf ? "smf" : "none"} onChange={(e) => setTwSmf(e.target.value === "smf")}>
                <option value="none">{t("designCode.twFrameNone")}</option>
                <option value="smf">{t("designCode.twFrameSmf")}</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="stressUnit">{t("designCode.stressUnitLabel")}</label>
              <select id="stressUnit" value={stressUnit} onChange={(e) => setStressUnit(e.target.value as "MPa" | "kgf/cm2")}>
                <option value="MPa">MPa</option>
                <option value="kgf/cm2">kgf/cm²</option>
              </select>
            </div>
          </div>
          <div className="hint" style={{ marginTop: 0 }}>{t("designCode.twSeismicHint")}</div>
        </>
      )}
      {modelInfo && (modelInfo.dgnCode || modelInfo.materialDB) && (() => {
        const codeDiff = modelInfo.knownCode && modelInfo.dgnCode !== designCode;
        const dbDiff = !!modelInfo.materialDB && modelInfo.materialDB !== materialDB;
        return (
          <div className={"hint" + (codeDiff || dbDiff ? " warn" : "")} style={{ marginTop: 0 }}>
            {t("designCode.fromModel", {
              code: modelInfo.dgnCode || "—",
              db: modelInfo.materialDB ? MATERIAL_DBS[modelInfo.materialDB]?.label ?? modelInfo.materialDB : "—",
            })}
            {modelInfo.basis && <> {t(`designCode.fromModelBasis.${modelInfo.basis}`, { evidence: modelInfo.evidence })}</>}
            {modelInfo.dgnCode && !modelInfo.knownCode && <> {t("designCode.modelCodeUnlisted")}</>}
            {(codeDiff || dbDiff) && (
              <>
                {" "}{t("designCode.modelMismatch")}{" "}
                <button
                  type="button"
                  className="btn"
                  style={{ padding: "2px 8px", fontSize: 11 }}
                  onClick={() => {
                    if (codeDiff) setDesignCode(modelInfo.dgnCode);
                    if (modelInfo.materialDB) setMaterialDB(modelInfo.materialDB);
                  }}
                >
                  {t("designCode.useModelBtn")}
                </button>
              </>
            )}
          </div>
        );
      })()}
      {isOverride ? (
        <div className="hint" style={{ marginTop: 0 }}>
          {t("designCode.overrideHint")}{" "}
          <button
            type="button"
            className="btn"
            style={{ padding: "2px 8px", fontSize: 11 }}
            onClick={() => setMaterialDB(defaultMaterialDB(designCode) || materialDB)}
          >
            {t("designCode.resetBtn")}
          </button>
        </div>
      ) : (
        <div className="hint" style={{ marginTop: 0 }}>
          {t("designCode.hint")}
        </div>
      )}
    </section>
  );
}
