import { useI18n } from "../i18n/useI18n";
import { bcDetailFlags, type BcDetail } from "../lib/bcDetail";
import type { DemandBySector } from "../lib/beamBoard";
import { SECTORS } from "../types/rebar";

// Gen NX's own beam detailing check (BC-TABLE CHK_RBR + the values behind it)
// per station I/M/J: main-bar ρ against ρmin–ρmax, main-bar and stirrup spacing
// against s.max, stirrup Av/s against Av,min/s. Values are Gen NX's, not the
// app's — shown only for a saved row that has been re-checked.

const f = (v: number | undefined, dp: number) => (v == null ? "–" : v.toFixed(dp));

type Line = {
  key: string;
  unit: string;
  cell: (d: BcDetail) => string;
  bad: (fl: ReturnType<typeof bcDetailFlags>) => boolean;
};

const LINES: Line[] = [
  { key: "topRho", unit: "%", cell: (d) => `${f(d.top.rhoUse, 3)} (${f(d.top.rhoMin, 3)}–${f(d.top.rhoMax, 3)})`, bad: (x) => x.topRhoLow || x.topRhoHigh },
  { key: "botRho", unit: "%", cell: (d) => `${f(d.bot.rhoUse, 3)} (${f(d.bot.rhoMin, 3)}–${f(d.bot.rhoMax, 3)})`, bad: (x) => x.botRhoLow || x.botRhoHigh },
  { key: "topS", unit: "mm", cell: (d) => `${f(d.top.sUse, 0)} ≤ ${f(d.top.sMax, 0)}`, bad: (x) => x.topS },
  { key: "botS", unit: "mm", cell: (d) => `${f(d.bot.sUse, 0)} ≤ ${f(d.bot.sMax, 0)}`, bad: (x) => x.botS },
  { key: "stS", unit: "mm", cell: (d) => `${f(d.sUse, 0)} ≤ ${f(d.sMax, 0)}`, bad: (x) => x.stS },
  { key: "av", unit: "mm²/mm", cell: (d) => `${f(d.avUse, 2)} ≥ ${f(d.avMin, 2)}`, bad: (x) => x.av },
];

export function GenDetailBlock({ demand }: { demand: DemandBySector }) {
  const { t } = useI18n();
  const st = SECTORS.filter((k) => demand[k]?.rbr);
  if (!st.length) return null;
  const flags = Object.fromEntries(st.map((k) => [k, bcDetailFlags(demand[k]!.rbr!)]));
  return (
    <div className="judge-block">
      <div className="judge-title">
        {t("board.gd.title")}
        <span className="judge-src gennx">{t("board.verdictGenNx")}</span>
      </div>
      <table className="dev-table gen-detail">
        <thead>
          <tr>
            <th />
            {st.map((k) => (
              <th key={k}>{k}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>CHK_RBR</td>
            {st.map((k) => {
              const c = demand[k]?.chkRbr ?? "–";
              return (
                <td key={k} className={/^ok/i.test(c) || c === "–" ? "" : "ng"}>
                  {c}
                </td>
              );
            })}
          </tr>
          {LINES.map((l) => (
            <tr key={l.key}>
              <td>
                {t(`board.gd.${l.key}`)} <small>{l.unit}</small>
              </td>
              {st.map((k) => (
                <td key={k} className={l.bad(flags[k]) ? "ng" : ""}>
                  {l.cell(demand[k]!.rbr!)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="hint detail-note">{t("board.gd.note")}</div>
    </div>
  );
}
