import type { FundamentalSeries } from "../data/store";
import type { DipAssessment, FundamentalProfile, Technicals } from "./types";

type Pt = { asOf: string; value: number };

const series = (f: FundamentalSeries | undefined, metric: string): Pt[] => (f?.get(metric) ?? []).map((p) => ({ asOf: p.asOf, value: p.value }));
const last = (s: Pt[]) => s[s.length - 1]?.value ?? null;
const byYear = (s: Pt[]) => new Map(s.map((p) => [p.asOf.slice(0, 4), p.value]));

function ratio(a: number | null, b: number | null): number | null {
  if (a == null || b == null || b === 0) return null;
  return a / b;
}

function growthSeries(s: Pt[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < s.length; i++) if (s[i - 1].value > 0) out.push(s[i].value / s[i - 1].value - 1);
  return out;
}

const stdev = (xs: number[]) => {
  if (xs.length < 2) return null;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};

/** Derives a fundamental profile from annual statements (latest fiscal year last). */
export function computeFundamentals(f: FundamentalSeries | undefined): FundamentalProfile {
  const rev = series(f, "annualTotalRevenue");
  const gross = series(f, "annualGrossProfit");
  const op = series(f, "annualOperatingIncome");
  const net = series(f, "annualNetIncome");
  const ebitda = series(f, "annualEBITDA");
  const eps = series(f, "annualDilutedEPS");
  const shares = series(f, "annualDilutedAverageShares");
  const fcf = series(f, "annualFreeCashFlow");
  const debt = series(f, "annualTotalDebt");
  const cash = series(f, "annualCashAndCashEquivalents");
  const equity = series(f, "annualStockholdersEquity");
  const invested = series(f, "annualInvestedCapital");

  const revenue = last(rev);
  const growth = growthSeries(rev);
  const revenueGrowthYoY = growth.length ? growth[growth.length - 1] : null;
  const revenueCagr3y =
    rev.length >= 4 && rev[rev.length - 4].value > 0 ? Math.pow(rev[rev.length - 1].value / rev[rev.length - 4].value, 1 / 3) - 1 : null;

  const opByYear = byYear(op);
  const revByYear = byYear(rev);
  const opMargins = [...revByYear.entries()]
    .filter(([y]) => opByYear.has(y))
    .map(([y, r]) => ({ y, m: r > 0 ? opByYear.get(y)! / r : null }))
    .filter((x): x is { y: string; m: number } => x.m != null)
    .sort((a, b) => a.y.localeCompare(b.y));
  const operatingMarginTrend = opMargins.length >= 3 ? opMargins[opMargins.length - 1].m - opMargins[opMargins.length - 3].m : null;

  const epsG = growthSeries(eps);
  const netDebt = last(debt) != null && last(cash) != null ? last(debt)! - last(cash)! : null;
  const fcfLast = last(fcf);
  const fcfPrev = fcf.length >= 2 ? fcf[fcf.length - 2].value : null;

  return {
    latestAnnual: rev[rev.length - 1]?.asOf ?? null,
    years: rev.length,
    revenue,
    revenueGrowthYoY,
    revenueCagr3y,
    growthVolatility: stdev(growth),
    grossMargin: ratio(last(gross), revenue),
    operatingMargin: ratio(last(op), revenue),
    netMargin: ratio(last(net), revenue),
    operatingMarginTrend,
    fcfMargin: ratio(fcfLast, revenue),
    epsGrowth: epsG.length ? epsG[epsG.length - 1] : null,
    netDebtToEbitda: last(ebitda) != null && last(ebitda)! > 0 && netDebt != null ? netDebt / last(ebitda)! : null,
    roe: last(equity) != null && last(equity)! > 0 ? ratio(last(net), last(equity)) : null,
    roic: last(invested) != null && last(invested)! > 0 ? ratio(last(op) != null ? last(op)! * 0.79 : null, last(invested)) : null, // after a 21% notional tax
    dilution: shares.length >= 2 && shares[shares.length - 2].value > 0 ? shares[shares.length - 1].value / shares[shares.length - 2].value - 1 : null,
    positiveEarningsYears: net.filter((n) => n.value > 0).length,
    fcfTurnedNegative: fcfLast != null && fcfPrev != null && fcfLast < 0 && fcfPrev > 0,
  };
}

/** Evidence that a business is deteriorating (used to separate dips from value traps). */
export function deteriorationSignals(fp: FundamentalProfile, sector: string): string[] {
  const out: string[] = [];
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  if (fp.revenueGrowthYoY != null && fp.revenueGrowthYoY < -0.05) out.push(`Revenue fell ${pct(-fp.revenueGrowthYoY)} last year`);
  if (fp.operatingMarginTrend != null && fp.operatingMarginTrend < -0.03)
    out.push(`Operating margin down ${(-fp.operatingMarginTrend * 100).toFixed(1)} points over two years`);
  if (fp.epsGrowth != null && fp.epsGrowth < -0.2) out.push(`Earnings per share fell ${pct(-fp.epsGrowth)} last year`);
  if (sector !== "Financials" && fp.netDebtToEbitda != null && fp.netDebtToEbitda > 3.5)
    out.push(`High leverage: net debt ${fp.netDebtToEbitda.toFixed(1)}× EBITDA`);
  if (fp.dilution != null && fp.dilution > 0.05) out.push(`Share count up ${pct(fp.dilution)} (dilution)`);
  if (fp.fcfTurnedNegative) out.push("Free cash flow turned negative last year");
  return out;
}

/**
 * Separates quality dips, deep dips and value traps. A dip is "meaningful" only
 * relative to the stock's own volatility, never by one fixed percentage.
 */
export function classifyDip(t: Technicals, fp: FundamentalProfile, sector: string): DipAssessment {
  const signals = deteriorationSignals(fp, sector);
  const meaningful = t.dipZ != null && t.dipZ >= 1 && t.drawdownFromHigh >= 0.08;
  if (!meaningful) return { class: "not_a_dip", meaningful, deteriorationSignals: signals };
  if (signals.length >= 2) return { class: "value_trap", meaningful, deteriorationSignals: signals };
  const deep = t.drawdownFromHigh >= 0.4 || (t.dipZ ?? 0) >= 2.5;
  return { class: deep ? "deep_dip" : "quality_dip", meaningful, deteriorationSignals: signals };
}
