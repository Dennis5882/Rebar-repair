import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { useEscapeClose } from "../lib/useEscapeClose";
import { CodeReferenceSection } from "./CodeReferenceSection";
import { OPEN_RELEASE_NOTES, RELEASES, releaseLines } from "../lib/releaseNotes";
import { useDesignCode } from "../context/DesignCodeContext";
import { rcCheckFamily, type RcFormulaFamily } from "../data/rcCodePresets";

// "What differs by design code" tabs — the three codes the app adds its own
// previews/advisory checks for. Labels are code names, not translated.
const CODE_TABS: { fam: RcFormulaFamily; label: string; key: string }[] = [
  { fam: "KDS", label: "KDS 41 20", key: "codesKds" },
  { fam: "TWN_ACI", label: "TWN-USD112", key: "codesTw" },
  { fam: "GB", label: "GB/T50010-10", key: "codesGb" },
];
const FAQ = [1, 2, 3, 4, 5, 6];

export function GuideDrawer() {
  const { t, lang } = useI18n();
  const { designCode } = useDesignCode();
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<"guide" | "release">("guide");
  const close = useCallback(() => setOpen(false), []);
  useEscapeClose(open, close);

  // The current (model-detected) code's tab opens first; the user can switch.
  const modelFam = rcCheckFamily(designCode);
  const [codeTab, setCodeTab] = useState<RcFormulaFamily>(modelFam ?? "KDS");
  useEffect(() => {
    if (modelFam) setCodeTab(modelFam);
  }, [modelFam]);
  const codeKey = (CODE_TABS.find((c) => c.fam === codeTab) ?? CODE_TABS[0]).key;

  // Footer version link (Byline) → open straight on the release tab.
  useEffect(() => {
    const show = () => {
      setSection("release");
      setOpen(true);
    };
    window.addEventListener(OPEN_RELEASE_NOTES, show);
    return () => window.removeEventListener(OPEN_RELEASE_NOTES, show);
  }, []);

  return (
    <>
      <button type="button" className={"guide-tab" + (open ? " tucked" : "")} onClick={() => setOpen(true)} aria-label={t("guide.openBtn")}>
        {t("guide.title")}
      </button>
      {/* Kept mounted so opening/closing can animate (see .guide-drawer). */}
      <div className={"guide-backdrop" + (open ? " open" : "")} onClick={() => setOpen(false)} />
      <aside className={"guide-drawer" + (open ? " open" : "")} aria-hidden={!open}>
        <div className="guide-drawer-header">
          <div className="guide-drawer-tabs">
            <button
              type="button"
              className={"tab-btn" + (section === "guide" ? " active" : "")}
              onClick={() => setSection("guide")}
            >
              {t("guide.title")}
            </button>
            <button
              type="button"
              className={"tab-btn" + (section === "release" ? " active" : "")}
              onClick={() => setSection("release")}
            >
              {t("guide.releaseTitle")}
            </button>
          </div>
          <button type="button" className="guide-close" onClick={() => setOpen(false)} aria-label={t("guide.closeBtn")}>
            ×
          </button>
        </div>

        <div className="guide-drawer-body">
          {section === "guide" ? (
            <>
              <p className="hint" style={{ marginTop: 0 }}>
                {t("guide.intro")}
              </p>

              <div className="subhead">{t("guide.startTitle")}</div>
              <ol className="guide-steps">
                <li>{t("guide.start1")}</li>
                <li>{t("guide.start2")}</li>
                <li>{t("guide.start3")}</li>
              </ol>

              <div className="subhead">{t("guide.flowTitle")}</div>
              <ol className="guide-steps">
                <li>{t("guide.flow1")}</li>
                <li>{t("guide.flow2")}</li>
                <li>{t("guide.flow3")}</li>
              </ol>
              <ul className="guide-steps">
                <li>{t("guide.flow4")}</li>
                <li>{t("guide.flow5")}</li>
                <li>{t("guide.flow6")}</li>
              </ul>

              <div className="subhead">{t("guide.codesTitle")}</div>
              <div className="guide-code-tabs" role="tablist">
                {CODE_TABS.map((c) => (
                  <button
                    key={c.fam}
                    type="button"
                    role="tab"
                    aria-selected={codeTab === c.fam}
                    className={"tab-btn" + (codeTab === c.fam ? " active" : "")}
                    onClick={() => setCodeTab(c.fam)}
                  >
                    {c.label}
                    {c.fam === modelFam && <span className="guide-code-mine"> ●</span>}
                  </button>
                ))}
              </div>
              <dl className="guide-code-rows">
                <dt>{t("guide.codesGen")}</dt>
                <dd>{t(`guide.${codeKey}.gen`)}</dd>
                <dt>{t("guide.codesApp")}</dt>
                <dd>{t(`guide.${codeKey}.app`)}</dd>
                <dt>{t("guide.codesSet")}</dt>
                <dd>{t(`guide.${codeKey}.set`)}</dd>
              </dl>
              <p className="hint">
                {t("guide.codesIntro")} {t("guide.codesOther")}
              </p>

              <div className="subhead">{t("guide.faqTitle")}</div>
              <div className="guide-faq">
                {FAQ.map((n) => (
                  <details key={n}>
                    <summary>{t(`guide.faq${n}.q`)}</summary>
                    <p>{t(`guide.faq${n}.a`)}</p>
                  </details>
                ))}
              </div>

              <div className="subhead">
                {t("guide.codeTableTitle")}
              </div>
              <CodeReferenceSection />
            </>
          ) : (
            <div className="release-notes">
              {RELEASES.map((r, i) => (
                <details className="release-entry" key={r.version} open={i === 0}>
                  <summary className="release-date">
                    <span className="release-ver">v{r.version}</span>
                    {r.version === __APP_VERSION__ && <span className="release-cur">{t("guide.releaseCurrent")}</span>}
                    <span className="release-when">{r.date} {r.time} KST</span>
                  </summary>
                  <ul>
                    {releaseLines(r.id, lang).map((line, k) => (
                      <li key={k}>{line}</li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
