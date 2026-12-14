/**
 * Deterministic factor scoring. Every factor is a percentile rank (0–100) of
 * transparent metrics within the scored set; fundamentals and valuation are
 * ranked within the company's sector when the sector is large enough. The
 * final score is a weighted mean over the factors that have data, and the
 * share of weight with data is reported as coverage.
 */
import { MODE_WEIGHTS, NOT_YET_ASSESSED, type Weights } from "./config";
import type { FactorKey, Factors, FundamentalProfile, Mode, Scenarios, Technicals, ValuationProfile } from "./types";

export interface ScoringInput {
  id: string;
  sector: string;
  kind: "stock" | "etf";
  tech: Technicals;
  fund: FundamentalProfile | null;
  val: ValuationProfile | null;
  scen: Scenarios | null;
}

type Metric = (x: ScoringInput) => number | null;

/** Percentile rank of each value among the non-null values (higher value = higher rank). */
export function percentileRanks(values: (number | null)[]): (number | null)[] {
  const present = values.map((v, i) => ({ v, i })).filter((x): x is { v: number; i: number } => x.v != null && Number.isFinite(x.v));
  if (present.length < 3) return values.map(() => null);
  const sorted = [...present].sort((a, b) => a.v - b.v);
  const out: (number | null)[] = values.map(() => null);
  let k = 0;
  while (k < sorted.length) {
    let j = k;
    while (j + 1 < sorted.length && sorted[j + 1].v === sorted[k].v) j++;
    const rank = ((k + j) / 2 / (sorted.length - 1)) * 100; // ties share the mean rank
    for (let m = k; m <= j; m++) out[sorted[m].i] = rank;
    k = j + 1;
  }
  return out;
}

const neg = (m: Metric): Metric => (x) => {
  const v = m(x);
  return v == null ? null : -v;
};

/** Ranks within sector when the sector has ≥ 6 members with data, else across all. */
function rankBy(items: ScoringInput[], metric: Metric, sectorRelative: boolean): (number | null)[] {
  const all = percentileRanks(items.map(metric));
  if (!sectorRelative) return all;
  const bySector = new Map<string, number[]>();
  items.forEach((x, i) => {
    const arr = bySector.get(x.sector) ?? [];
    arr.push(i);
    bySector.set(x.sector, arr);
  });
  const out = [...all];
  for (const idx of bySector.values()) {
    const vals = idx.map((i) => metric(items[i]));
    if (vals.filter((v) => v != null).length < 6) continue;
    const r = percentileRanks(vals);
    idx.forEach((i, k) => (out[i] = r[k]));
  }
  return out;
}

function mean(parts: (number | null)[], minParts: number): number | null {
  const ok = parts.filter((p): p is number => p != null);
  return ok.length >= minParts ? ok.reduce((a, b) => a + b, 0) / ok.length : null;
}

const notFinancials = (x: ScoringInput) => x.sector !== "Financials";

export function computeFactors(items: ScoringInput[]): Factors[] {
  const r = (m: Metric, sectorRel = false) => rankBy(items, m, sectorRel);

  const opMargin = r((x) => x.fund?.operatingMargin ?? null, true);
  const roe = r((x) => x.fund?.roe ?? null, true);
  const roic = r((x) => x.fund?.roic ?? null, true);
  // Free cash flow isn't meaningful for banks and insurers (deposits and loans flow through it).
  const fcfMargin = r((x) => (notFinancials(x) ? (x.fund?.fcfMargin ?? null) : null), true);
  const grossMargin = r((x) => x.fund?.grossMargin ?? null, true);

  const revCagr = r((x) => x.fund?.revenueCagr3y ?? null);
  const revYoY = r((x) => x.fund?.revenueGrowthYoY ?? null);
  const epsG = r((x) => x.fund?.epsGrowth ?? null);

  const leverage = r(neg((x) => (notFinancials(x) ? (x.fund?.netDebtToEbitda ?? null) : null)), true);
  const dilution = r(neg((x) => x.fund?.dilution ?? null));
  const fcfPositive = items.map((x) => (!notFinancials(x) || x.fund?.fcfMargin == null ? null : x.fund.fcfMargin > 0 ? 100 : 0));

  const steadyGrowth = r(neg((x) => x.fund?.growthVolatility ?? null));
  const profitableYears = items.map((x) => (x.fund && x.fund.years > 0 ? (x.fund.positiveEarningsYears / x.fund.years) * 100 : null));

  const cheapVsHistory = r(neg((x) => x.val?.ownHistoryPercentile ?? null));
  const cheapPe = r(neg((x) => x.val?.pe ?? null), true);
  const cheapPs = r(neg((x) => x.val?.ps ?? null), true);
  const cheapEv = r(neg((x) => (notFinancials(x) ? (x.val?.evEbitda ?? null) : null)), true);
  const fcfYield = r((x) => (notFinancials(x) ? (x.val?.fcfYield ?? null) : null), true);

  const rel6m = r((x) => x.tech.relStrength6m);
  const mom12 = r((x) => x.tech.mom12_1);
  const trend = items.map((x) => (x.tech.sma200 == null ? null : x.tech.lastClose > x.tech.sma200 ? 100 : 0));
  const stabilising = items.map((x) => (x.tech.macdHist == null ? null : x.tech.macdHist > 0 ? 100 : 0));

  const lowVol = r(neg((x) => x.tech.volAnnual));
  const shallowDd = r((x) => x.tech.maxDrawdown1y); // less negative = better
  const lowBeta = r(neg((x) => x.tech.beta));

  const upside = r((x) => {
    const s = x.scen;
    if (!s?.available || s.expectedReturn == null || !s.bear) return null;
    return s.expectedReturn / Math.max(Math.abs(Math.min(s.bear.return, 0)), 0.05);
  });
  const bearDepth = r((x) => (x.scen?.available && x.scen.bear ? x.scen.bear.return : null));

  return items.map((_, i) => ({
    quality: mean([opMargin[i], roe[i], roic[i], fcfMargin[i], grossMargin[i]], 2),
    growth: mean([revCagr[i], revYoY[i], epsG[i]], 2),
    financialStrength: mean([leverage[i], dilution[i], fcfPositive[i]], 2),
    consistency: mean([steadyGrowth[i], profitableYears[i], shallowDd[i]], 2),
    valuation: mean([cheapVsHistory[i], cheapPe[i], cheapPs[i], cheapEv[i], fcfYield[i]], 2),
    momentum: mean([rel6m[i], trend[i], stabilising[i]], 2),
    longMomentum: mom12[i],
    risk: mean([lowVol[i], shallowDd[i], lowBeta[i]], 2),
    riskAdjustedUpside: upside[i],
    downsideRisk: mean([bearDepth[i], shallowDd[i], leverage[i]], 2),
    catalysts: null,
    news: null,
  }));
}

export interface ModeScore {
  score: number | null;
  /** Share of this mode's factor weight that had data (0..1). */
  coverage: number;
  contributions: { factor: FactorKey; weight: number; value: number | null; notYetAssessed: boolean }[];
}

/** Weighted score for a mode; factors without data are left out and reported. */
export function modeScore(f: Factors, mode: Mode, preferenceBonus = 0, weights: Weights = MODE_WEIGHTS[mode]): ModeScore {
  let num = 0;
  let den = 0;
  const contributions: ModeScore["contributions"] = [];
  for (const [k, w] of Object.entries(weights) as [FactorKey, number][]) {
    const v = f[k];
    contributions.push({ factor: k, weight: w, value: v, notYetAssessed: NOT_YET_ASSESSED.includes(k) });
    if (v != null) {
      num += w * v;
      den += w;
    }
  }
  // Coverage ignores factors that the current research step can't assess yet,
  // so a run isn't marked "insufficient" just because news analysis is pending.
  const assessable = Object.entries(weights)
    .filter(([k]) => !NOT_YET_ASSESSED.includes(k as FactorKey))
    .reduce((a, [, w]) => a + (w ?? 0), 0);
  const coverage = assessable ? den / assessable : 0;
  return {
    score: den ? Math.min(100, num / den + preferenceBonus) : null,
    coverage,
    contributions: contributions.sort((a, b) => b.weight - a.weight),
  };
}
