/**
 * Plain-English explanations built only from computed metrics, so every
 * sentence traces back to a number in the report. (AI-written narrative,
 * news and catalysts arrive in research step 2.)
 */
import { FACTOR_LABELS } from "./config";
import type { ModeScore } from "./scoring";
import type { DipAssessment, FundamentalProfile, Mode, Scenarios, Technicals, ValuationProfile } from "./types";
import type { Position } from "./allocate";

const pct = (x: number | null | undefined, d = 1) => (x == null ? "n/a" : `${x >= 0 ? "" : "−"}${Math.abs(x * 100).toFixed(d)}%`);
const ordinal = (n: number) => {
  const r = Math.round(n);
  const s = r % 100 >= 11 && r % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[r % 10] ?? "th";
  return `${r}${s}`;
};
const signed = (x: number | null | undefined, d = 1) => (x == null ? "n/a" : `${x >= 0 ? "+" : "−"}${Math.abs(x * 100).toFixed(d)}%`);

export interface ExplainInput {
  mode: Mode;
  name: string;
  sector: string;
  tech: Technicals;
  fund: FundamentalProfile | null;
  val: ValuationProfile | null;
  dip: DipAssessment | null;
  scen: Scenarios | null;
  score: ModeScore;
  sectorMedians: { opMargin: number | null; growth: number | null };
}

export function whyThisStock(x: ExplainInput): string[] {
  const out: string[] = [];
  const top = x.score.contributions
    .filter((c) => c.value != null && !c.notYetAssessed)
    .sort((a, b) => b.weight * (b.value! - 50) - a.weight * (a.value! - 50))
    .slice(0, 2)
    .filter((c) => c.value! >= 60);
  if (top.length)
    out.push(`Strongest factors for this strategy: ${top.map((c) => `${FACTOR_LABELS[c.factor].toLowerCase()} (${ordinal(c.value!)} percentile)`).join(" and ")}.`);
  const f = x.fund;
  if (f?.operatingMargin != null)
    out.push(
      `Operating margin ${pct(f.operatingMargin)}${x.sectorMedians.opMargin != null ? ` vs a ${x.sector.toLowerCase()} median of ${pct(x.sectorMedians.opMargin)}` : ""}${f.roe != null ? `; return on equity ${pct(f.roe)}` : ""}.`,
    );
  if (f?.revenueGrowthYoY != null)
    out.push(`Revenue ${signed(f.revenueGrowthYoY)} last fiscal year${f.revenueCagr3y != null ? ` (${signed(f.revenueCagr3y)} a year over three years)` : ""}.`);
  if (x.sector !== "Financials" && f?.fcfMargin != null && f.fcfMargin > 0) out.push(`Converts ${pct(f.fcfMargin)} of sales into free cash flow.`);
  if (f?.netDebtToEbitda != null && x.sector !== "Financials")
    out.push(f.netDebtToEbitda <= 0 ? "Holds more cash than debt." : `Net debt is ${f.netDebtToEbitda.toFixed(1)}× EBITDA.`);
  if (x.val && x.val.label !== "difficult to value") out.push(`Valuation looks ${x.val.label}: ${x.val.reasons.join("; ") || "in line with its history and sector"}.`);
  return out;
}

export function whyNow(x: ExplainInput): string[] {
  const t = x.tech;
  const out: string[] = [];
  if (x.dip?.meaningful)
    out.push(
      `Trading ${pct(t.drawdownFromHigh)} below its 52-week high, ${t.dipZ!.toFixed(1)}× its own typical move over that period: a ${x.dip.class === "deep_dip" ? "deep" : "meaningful"} decline for this stock.`,
    );
  else if (t.drawdownFromHigh < 0.05) out.push("Trading near its 52-week high.");
  if (x.dip && x.dip.class !== "not_a_dip")
    out.push(
      x.dip.deteriorationSignals.length
        ? `One fundamental warning sign: ${x.dip.deteriorationSignals[0].toLowerCase()}.`
        : "No fundamental deterioration signals in the latest reported figures, consistent with a decline driven by price rather than the business.",
    );
  if (t.relStrength6m != null) out.push(`${t.relStrength6m >= 0 ? "Outperformed" : "Underperformed"} its home market by ${pct(Math.abs(t.relStrength6m))} over six months.`);
  if (t.macdHist != null && x.mode === "dip") out.push(t.macdHist > 0 ? "Short-term momentum has turned up (MACD above signal)." : "Short-term momentum is still falling (MACD below signal).");
  if (t.rsi14 != null && (t.rsi14 < 30 || t.rsi14 > 70)) out.push(`RSI ${t.rsi14.toFixed(0)}: ${t.rsi14 < 30 ? "oversold" : "overbought"} territory.`);
  return out;
}

export function whyThisAmount(
  p: Position,
  rank: number,
  of: number,
  scoreValue: number,
  vol: number | null,
  medianVol: number | null,
  maxPosition: number,
  maxSector: number,
  nameOf: (id: string) => string,
): string[] {
  const out = [`Score ${Math.round(scoreValue)} (${rank} of ${of} selected) sets its share of the portfolio's risk budget.`];
  if (vol != null && medianVol != null)
    out.push(
      vol < medianVol * 0.9
        ? `Volatility ${pct(vol, 0)} is below the selection's median (${pct(medianVol, 0)}), so it receives more capital per unit of risk.`
        : vol > medianVol * 1.1
          ? `Volatility ${pct(vol, 0)} is above the selection's median (${pct(medianVol, 0)}), so it receives less capital for the same conviction.`
          : `Volatility ${pct(vol, 0)} is close to the selection's median.`,
    );
  out.push(`Contributes ${pct(p.riskContribution, 0)} of estimated portfolio risk.`);
  if (p.binding.includes("position cap")) out.push(`Held at the ${Math.round(maxPosition * 100)}% per-holding limit.`);
  if (p.binding.includes("sector cap")) out.push(`Reduced so the sector stays within ${Math.round(maxSector * 100)}%.`);
  if (p.binding.includes("correlation cap"))
    out.push(`Shares a combined limit with highly correlated ${p.clusterWith.map(nameOf).join(", ")}.`);
  if (p.binding.includes("whole-share rounding")) out.push("Rounded down to whole shares.");
  return out;
}

export function risks(x: ExplainInput): { risks: string[]; invalidation: string[] } {
  const r: string[] = [];
  const inv: string[] = [];
  const t = x.tech;
  if (t.volAnnual != null && t.volAnnual > 0.4) r.push(`High volatility: ${pct(t.volAnnual, 0)} a year.`);
  if (t.maxDrawdown1y != null && t.maxDrawdown1y < -0.3) r.push(`Fell as much as ${pct(-t.maxDrawdown1y, 0)} peak-to-trough in the past year.`);
  if (t.beta != null && t.beta > 1.3) r.push(`Moves ${t.beta.toFixed(1)}× its home market on average (high beta).`);
  for (const s of x.dip?.deteriorationSignals ?? []) r.push(s + ".");
  if (x.val?.label === "relatively overvalued") r.push(`Valuation risk: ${x.val.reasons.join("; ")}.`);
  if (x.val?.forwardPe != null && x.val.pe != null && x.val.forwardPe < x.val.pe * 0.7)
    r.push(`Forward P/E (${x.val.forwardPe.toFixed(1)}) relies on analysts expecting a large earnings increase; if that doesn't arrive, the stock is pricier than it looks.`);
  if (x.dip?.class === "deep_dip") r.push("Deep decline: recovery is uncertain and the fall may reflect problems not yet visible in reported figures.");
  if (x.scen?.available && x.scen.bear) r.push(`Bear case: ${pct(x.scen.bear.return, 0)} over ${x.scen.horizonYears} year${x.scen.horizonYears > 1 ? "s" : ""} (${x.scen.bear.multiple.toFixed(1)}× multiple, ${pct(x.scen.bear.growth, 0)} growth).`);
  r.push("Not yet assessed in this version: recent news, upcoming catalysts and management changes.");

  const f = x.fund;
  if (f?.revenueGrowthYoY != null && x.scen?.bear) inv.push(`Revenue growth falls below ${pct(x.scen.bear.growth, 0)} a year (the bear-case assumption).`);
  if (f?.operatingMargin != null) inv.push(`Operating margin drops below ${pct(f.operatingMargin - 0.03)} (3 points below today).`);
  if (f?.netDebtToEbitda != null && x.sector !== "Financials") inv.push(`Net debt rises above ${Math.max(3, f.netDebtToEbitda + 1).toFixed(1)}× EBITDA.`);
  if (x.mode === "dip") inv.push("Price makes a new low below the current 52-week low without an improvement in reported results.");
  return { risks: r, invalidation: inv };
}
