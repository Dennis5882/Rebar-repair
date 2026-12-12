import { useCallback, useEffect, useState } from "react";
import { useI18n } from "../i18n/useI18n";
import { useEscapeClose } from "../lib/useEscapeClose";
import { useConn } from "../context/ConnContext";
import { getModelCodes, getModelUnit, verifyConnection } from "../lib/api";
import { useDesignCode } from "../context/DesignCodeContext";
import { connStatusClass, connStatusText, type ConnStatus } from "../lib/statusMsg";

const PRODUCT_LABEL: Record<string, string> = { gen: "MIDAS GEN NX", civil: "MIDAS CIVIL NX" };

// Connection settings live in a right-side drawer (triggered by a status
// pill in the top-right corner) instead of an always-visible inline panel —
// same pattern as the MIDAS API settings drawer in the sibling `story`
// project (see [[story-3d-viewer-pattern]]), just mirrored to the right
// edge since GuideDrawer already owns the left edge.
export function ConnDrawer() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  useEscapeClose(open, close);
  const { mapiKey, product, baseUrl, setMapiKey, setProduct, setBaseUrl, payload, setLengthUnit, openNonce } = useConn();
  const { applyModelCodes } = useDesignCode();
  const [connStatus, setConnStatus] = useState<ConnStatus | null>(null);
  const [connected, setConnected] = useState(false);

  // An empty board's "API settings" link asks to open this drawer.
  useEffect(() => {
    if (openNonce > 0) setOpen(true);
  }, [openNonce]);

  async function handleVerify() {
    setConnStatus({ kind: "checking" });
    // Clear immediately, not just on failure — a slow/failed refetch below
    // must never leave a PREVIOUS model's unit silently applied to whatever
    // model this verify ends up connected to.
    setLengthUnit("");
    try {
      const res = await verifyConnection(payload);
      if (res.ok) {
        setConnStatus({ kind: "connOk", program: res.program || product });
        setConnected(true);
        getModelUnit(payload)
          .then((u) => {
            if (u.ok) setLengthUnit(u.unit);
          })
          .catch(() => {
            /* leave lengthUnit at "" — the beam board falls back to the unit
               returned by /api/beam-sections, so a failed fetch here is not fatal */
          });
        // Follow the model's own design code and bar-name family, so the bar
        // dropdowns offer names this model accepts (others fail as "Wrong Field").
        getModelCodes(payload)
          .then((c) => {
            if (c.ok) applyModelCodes({ dgnCode: c.dgnCode, rebarCodes: c.rebarCodes, labels: c.labels });
          })
          .catch(() => {
            /* keep the hand-picked code and material DB */
          });
      } else if (res.code === "disconnected") {
        setConnStatus({ kind: "connDisconnected" });
        setConnected(false);
      } else if (res.code === "mismatch") {
        setConnStatus({ kind: "connMismatch", program: res.program });
        setConnected(false);
      } else {
        setConnStatus({ kind: "connFail", res });
        setConnected(false);
      }
    } catch (e) {
      setConnStatus({ kind: "connError", error: String(e) });
      setConnected(false);
    }
  }

  return (
    <>
      <button type="button" className="conn-pill" onClick={() => setOpen(true)} aria-label={t("conn.openBtn")}>
        <span className={"conn-dot" + (connected ? " ok" : "")} />
        {t("conn.pillLabel")}
      </button>
      {/* Kept mounted so opening/closing can animate (see .guide-drawer). */}
      <div className={"guide-backdrop" + (open ? " open" : "")} onClick={() => setOpen(false)} />
      <aside className={"guide-drawer conn-drawer" + (open ? " open" : "")} aria-hidden={!open}>
        <div className="guide-drawer-header">
          <div>
            <h2 style={{ margin: 0, fontSize: 13, textTransform: "none", letterSpacing: "normal", color: "var(--ink)" }}>
              {t("conn.title")}
            </h2>
            <div className="hint" style={{ margin: 0 }}>
              {PRODUCT_LABEL[product] || PRODUCT_LABEL.gen}
            </div>
          </div>
          <button type="button" className="guide-close" onClick={() => setOpen(false)} aria-label={t("conn.closeBtn")}>
            ×
          </button>
        </div>
        <div className="guide-drawer-body">
          <div className="field">
            <label htmlFor="baseUrl" className="field-label-tech">BASE URL</label>
            <input
              id="baseUrl"
              type="text"
              placeholder={t("conn.baseUrlPlaceholder")}
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="mapiKey" className="field-label-tech">MAPI-KEY</label>
            <input
              id="mapiKey"
              type="password"
              placeholder={t("conn.mapiKeyPlaceholder")}
              value={mapiKey}
              onChange={(e) => setMapiKey(e.target.value)}
            />
            <div className="hint">{t("conn.hint")}</div>
          </div>
          <div className="field">
            <label htmlFor="product">{t("conn.product")}</label>
            <select id="product" value={product} onChange={(e) => setProduct(e.target.value)}>
              <option value="gen">Gen NX</option>
              <option value="civil">Civil NX</option>
            </select>
          </div>

          <div className="btn-row" style={{ marginTop: 0 }}>
            <button className="btn primary" type="button" onClick={handleVerify}>
              {t("conn.testBtn")}
            </button>
          </div>
          {connStatus && connStatus.kind === "checking" && (
            <div className="hint" style={{ margin: "8px 0 0" }}>
              {connStatusText(t, connStatus)}
            </div>
          )}
          {connStatus && connStatus.kind !== "checking" && (
            <div className={"status show " + connStatusClass(connStatus)}>{connStatusText(t, connStatus)}</div>
          )}

          <div className="btn-row">
            <button className="btn primary" type="button" onClick={() => setOpen(false)}>
              {t("conn.saveBtn")}
            </button>
            <button className="btn" type="button" onClick={() => setOpen(false)}>
              {t("conn.closeBtn")}
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
