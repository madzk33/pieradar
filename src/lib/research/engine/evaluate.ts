/**
 * Shared evaluation pipeline used by both live research runs and the
 * back-test, so both apply the same analysis, scoring and qualification rules.
 * Pure: all data and the evaluation date are passed in.
 */
import type { FundamentalSeries, PriceSeries } from "../data/store";
import type { UniverseEntry } from "../universe";
import { RISK_PROFILES, MIN_COVERAGE, THRESHOLDS, type RiskTolerance, type Weights } from "./config";
import { classifyDip, computeFundamentals } from "./fundamentals";
import { computeTechnicals } from "./technicals";
import { assessValuation, median, rawValuation, type Convert } from "./valuation";
import { checkEligibility } from "./eligibility";
import { buildScenarios, type ScenarioOptions } from "./scenarios";
import { computeFactors, modeScore, type ModeScore, type ScoringInput } from "./scoring";
import type { Factors, Mode, Scenarios } from "./types";

export interface EvalItem {
  u: UniverseEntry;
  excludedReasons: string[];
  series?: PriceSeries;
  bench?: PriceSeries;
  funds?: FundamentalSeries;
  /** Current price to mark the series to (live runs); omit to use the last close. */
  livePrice?: number;
  hasQuote: boolean;
  ccy: string;
  fxToUsd: number | null;
  fxToBase: number | null;
}

export function analyseUniverse<T extends EvalItem>(items: T[], opts: { asOf: Date; convert: Convert; maxValuationAgeDays?: number }) {
  const pre = items.map((x) => {
    const tech = x.series ? computeTechnicals(x.series, x.bench, x.livePrice) : null;
    const fund = computeFundamentals(x.funds);
    const raw = rawValuation(x.funds, fund, opts.convert, opts.asOf);
    return { ...x, tech, fund, raw };
  });
  // Sector medians for relative valuation and context.
  const bySector = (k: (x: (typeof pre)[number]) => number | null) => {
    const m = new Map<string, number[]>();
    for (const x of pre) {
      const v = k(x);
      if (v != null && Number.isFinite(v)) m.set(x.u.sector, [...(m.get(x.u.sector) ?? []), v]);
    }
    return (s: string) => median(m.get(s) ?? []);
  };
  const medPe = bySector((x) => x.raw.pe);
  const medPs = bySector((x) => x.raw.ps);
  const medOp = bySector((x) => x.fund.operatingMargin);
  const medGrowth = bySector((x) => x.fund.revenueCagr3y);
  return pre.map((x) => {
    const growth = x.fund.revenueCagr3y ?? x.fund.revenueGrowthYoY;
    const val = assessValuation(x.raw, { pe: medPe(x.u.sector), ps: medPs(x.u.sector) }, growth, x.u.sector);
    const dip = x.tech ? classifyDip(x.tech, x.fund, x.u.sector) : null;
    const eligibility = checkEligibility({
      kind: "stock",
      tech: x.tech,
      fund: x.fund.years ? x.fund : null,
      val,
      hasLiveQuote: x.hasQuote,
      fxToUsd: x.fxToUsd,
      marketCapUsd: x.raw.marketCapUsd,
      excludedReasons: [...x.excludedReasons, ...(x.fxToBase == null ? ["No exchange rate available for its currency"] : [])],
      asOf: opts.asOf,
      maxValuationAgeDays: opts.maxValuationAgeDays,
    });
    return { ...x, val, dip, eligibility, sectorMedians: { opMargin: medOp(x.u.sector), growth: medGrowth(x.u.sector) } };
  });
}
export type Analysed<T extends EvalItem = EvalItem> = ReturnType<typeof analyseUniverse<T>>[number];

export function withScenarios<T extends Analysed>(items: T[], horizonYears: number, opts: Omit<ScenarioOptions, "vol"> = {}) {
  return items.map((x) =>
    x.eligibility.status === "eligible" && x.tech
      ? { ...x, scen: buildScenarios(x.tech.lastClose, x.fund, x.val, horizonYears, { ...opts, vol: x.tech.volAnnual }) }
      : { ...x, scen: null as Scenarios | null },
  );
}

/** Strategy-specific qualification rules (in addition to the score threshold). */
export function qualify(
  m: Mode,
  x: { tech: NonNullable<Analysed["tech"]>; dip: Analysed["dip"]; scen: Scenarios | null },
  s: ModeScore,
  f: Factors,
  risk: RiskTolerance,
): string[] {
  const profile = RISK_PROFILES[risk];
  const th = THRESHOLDS[m];
  const reasons: string[] = [];
  if (s.coverage < MIN_COVERAGE) reasons.push(`Insufficient evidence: only ${Math.round(s.coverage * 100)}% of this strategy's factors have data`);
  if (s.score == null || s.score < th.minScore) reasons.push(`Score ${s.score == null ? "n/a" : Math.round(s.score)} below ${th.minScore}`);
  if (x.tech.volAnnual != null && x.tech.volAnnual > profile.maxVol) reasons.push(`Volatility above your risk setting (${Math.round(profile.maxVol * 100)}%)`);
  if (m === "dip") {
    if (!x.dip || x.dip.class === "not_a_dip") reasons.push("No meaningful price decline");
    if (x.dip?.class === "value_trap") reasons.push(`Possible value trap: ${x.dip.deteriorationSignals.join("; ")}`);
    if (x.dip?.class === "deep_dip") {
      if (!profile.allowDeepDips) reasons.push("Deep dips excluded at low risk tolerance");
      if ((s.score ?? 0) < th.deepDipMinScore) reasons.push(`Deep dips need a score of ${th.deepDipMinScore}+`);
      if ((f.financialStrength ?? 0) < 50) reasons.push("Deep dips need above-median financial strength");
    }
  }
  if (m === "upside" && (f.growth ?? 0) < 50) reasons.push("Growth below the universe median");
  if (x.scen?.available && (x.scen.expectedReturn ?? 0) < 0)
    reasons.push(`Scenario model expects a decline (expected ${((x.scen.expectedReturn ?? 0) * 100).toFixed(0)}% over 12 months)`);
  if (m === "sip" && x.dip?.class === "value_trap") reasons.push("Fundamental deterioration signals");
  return reasons;
}

export function scoreAndQualify<T extends Analysed & { scen: Scenarios | null }>(
  items: T[],
  modes: Mode[],
  risk: RiskTolerance,
  preferSectors: string[] = [],
  weights?: Partial<Record<Mode, Weights>>,
) {
  const pool = items.filter((x) => x.eligibility.status === "eligible" && x.tech);
  const inputs: ScoringInput[] = pool.map((x) => ({ id: x.u.id, sector: x.u.sector, kind: "stock", tech: x.tech!, fund: x.fund, val: x.val, scen: x.scen }));
  const factors = computeFactors(inputs);
  return pool.map((x, i) => {
    const scores: Partial<Record<Mode, ModeScore>> = {};
    const qualification: Partial<Record<Mode, { qualified: boolean; reasons: string[] }>> = {};
    for (const m of modes) {
      const s = modeScore(factors[i], m, preferSectors.includes(x.u.sector) ? 5 : 0, weights?.[m]);
      scores[m] = s;
      const reasons = qualify(m, { tech: x.tech!, dip: x.dip, scen: x.scen }, s, factors[i], risk);
      qualification[m] = { qualified: reasons.length === 0, reasons };
    }
    return { ...x, factors: factors[i], scores, qualification };
  });
}
