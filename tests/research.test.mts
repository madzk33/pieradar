/** Unit tests for the deterministic research engine (synthetic inputs, no network). */
import assert from "node:assert/strict";
import { rsi, computeTechnicals } from "../src/lib/research/engine/technicals";
import { classifyDip, computeFundamentals } from "../src/lib/research/engine/fundamentals";
import { assessValuation, rawValuation } from "../src/lib/research/engine/valuation";
import { buildScenarios, Z90 } from "../src/lib/research/engine/scenarios";
import { modeScore, percentileRanks } from "../src/lib/research/engine/scoring";
import { allocate, validateEdits, type AllocCandidate, type AllocConstraints } from "../src/lib/research/engine/allocate";
import { covariance } from "../src/lib/research/engine/covariance";
import type { FundamentalProfile, Technicals, Factors } from "../src/lib/research/engine/types";
import type { FundamentalSeries, PriceSeries } from "../src/lib/research/data/store";
import { Book } from "../src/lib/research/engine/book";
import { pointInTimeFundamentals } from "../src/lib/research/engine/pit";
import { checkEligibility } from "../src/lib/research/engine/eligibility";
import { deriveWeights, normaliseCapped, overlapT, spearman, summariseIc } from "../src/lib/research/engine/weights";
import { MODE_WEIGHTS, SCENARIO_V2, WEIGHTS_V1 } from "../src/lib/research/engine/config";

import { blockBootstrap, deflatedSharpe, verdict } from "../src/lib/research/engine/stats";
import { parseMembership, splitAdjusted, valuationSnapshots } from "../src/lib/research/longtest/data";
import { deriveSeries } from "../src/lib/research/longtest/edgar";
import { dataSymbol, shareRatio } from "../src/lib/research/longtest/identity";
import { scoreTrackRecord, SPX, type Snapshot } from "../src/lib/research/track-record";
import { cappedWeights, riskAdjustedMomentum, runMomentum, selectWithBuffer } from "../src/lib/research/longtest/momentum";
import type { BacktestData } from "../src/lib/research/backtest";
import { prng } from "../src/lib/research/engine/stats";
import { LIMITS, smallestWorkableAmount, splitMoney, type SplitInput } from "../src/lib/research/engine/split";
import { buyablePicks, classifyHolding, nextReview, PlanParamsSchema, sinceReview } from "../src/lib/research/plan";
import { rememberPlan, savedPlanIds } from "../src/lib/saved-plans";
import { parseHoldings, parseMoney } from "../src/lib/money-input";
import { disagreement, parseChanges, parseCurrentMembers, withRecentChanges } from "../src/lib/research/longtest/recent-members";
import { MOMENTUM_MODEL } from "../src/lib/research/momentum-model";
import { scoreMomentum } from "../src/lib/research/track-record";

let passed = 0;
const test = async (name: string, fn: () => void | Promise<void>) => {
  await fn();
  passed++;
  console.log(`  ✓ ${name}`);
};

const days = (n: number) => Array.from({ length: n }, (_, i) => new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString().slice(0, 10));
const seriesFrom = (closes: number[]): PriceSeries => ({ days: days(closes.length), closes, volumes: closes.map(() => 1e6) });
/** Deterministic pseudo-random walk. */
const walk = (n: number, seed: number, drift = 0.0003, vol = 0.015) => {
  let x = 100;
  let s = seed;
  return Array.from({ length: n }, () => {
    s = (s * 9301 + 49297) % 233280;
    x *= Math.exp(drift + vol * ((s / 233280) * 2 - 1) * 1.7);
    return x;
  });
};

const fund = (over: Partial<FundamentalProfile> = {}): FundamentalProfile => ({
  latestAnnual: "2025-12-31", years: 4, revenue: 1e9, revenueGrowthYoY: 0.08, revenueCagr3y: 0.07, growthVolatility: 0.03,
  grossMargin: 0.5, operatingMargin: 0.2, netMargin: 0.15, operatingMarginTrend: 0.01, fcfMargin: 0.12, epsGrowth: 0.1,
  netDebtToEbitda: 1, roe: 0.18, roic: 0.14, dilution: 0, positiveEarningsYears: 4, fcfTurnedNegative: false, ...over,
});

await test("RSI: steady rises read 100, alternating moves read ~50", () => {
  assert.equal(rsi(Array.from({ length: 30 }, (_, i) => 100 + i)), 100);
  const alt = Array.from({ length: 60 }, (_, i) => 100 + (i % 2));
  assert.ok(Math.abs(rsi(alt)! - 50) < 5);
});

await test("technicals: drawdown from the 52-week high and a volatility-scaled dip size", () => {
  const up = walk(300, 7, 0.001, 0.01);
  const fall = up.at(-1)! * 0.75;
  const closes = [...up, ...Array.from({ length: 20 }, (_, i) => up.at(-1)! - ((up.at(-1)! - fall) * (i + 1)) / 20)];
  const t = computeTechnicals(seriesFrom(closes), undefined)!;
  assert.ok(Math.abs(t.drawdownFromHigh - 0.25) < 0.02, `drawdown ${t.drawdownFromHigh}`);
  assert.ok(t.dipZ! > 1, "a 25% fall is large relative to this stock's volatility");
  assert.ok(t.volAnnual! > 0 && t.maxDrawdown1y! < -0.2);
});

const tech = (over: Partial<Technicals>): Technicals => ({
  lastClose: 100, lastDay: "2026-01-01", historyDays: 600, ret1m: 0, ret3m: 0, ret6m: 0, ret1y: 0, high52w: 120, drawdownFromHigh: 0.2,
  daysSinceHigh: 60, sma50: 100, sma200: 105, rsi14: 40, macdHist: 0.1, volAnnual: 0.25, maxDrawdown1y: -0.2, beta: 1, relStrength6m: 0, dipZ: 1.6,
  avgTradedValue: 1e8, ...over,
});

await test("dip classes: quality dip, deep dip, value trap, not a dip", () => {
  assert.equal(classifyDip(tech({}), fund(), "Technology").class, "quality_dip");
  assert.equal(classifyDip(tech({ drawdownFromHigh: 0.45, dipZ: 3 }), fund(), "Technology").class, "deep_dip");
  const trap = classifyDip(tech({}), fund({ revenueGrowthYoY: -0.12, operatingMarginTrend: -0.06 }), "Technology");
  assert.equal(trap.class, "value_trap");
  assert.equal(trap.deteriorationSignals.length, 2);
  assert.equal(classifyDip(tech({ drawdownFromHigh: 0.05, dipZ: 0.3 }), fund(), "Technology").class, "not_a_dip");
});

await test("fundamentals: growth, margins and dilution from annual statements", () => {
  const s = (vals: number[]) => vals.map((value, i) => ({ asOf: `${2022 + i}-12-31`, value, currency: "USD" }));
  const f = computeFundamentals(
    new Map([
      ["annualTotalRevenue", s([100, 110, 121, 133.1])],
      ["annualOperatingIncome", s([20, 22, 24.2, 30])],
      ["annualNetIncome", s([10, 11, 12, 15])],
      ["annualDilutedAverageShares", s([100, 100, 100, 110])],
    ]),
  );
  assert.ok(Math.abs(f.revenueGrowthYoY! - 0.1) < 1e-9);
  assert.ok(Math.abs(f.revenueCagr3y! - 0.1) < 1e-9);
  assert.ok(Math.abs(f.operatingMargin! - 30 / 133.1) < 1e-9);
  assert.ok(Math.abs(f.dilution! - 0.1) < 1e-9);
});

const raw = (over: object = {}) => ({
  asOf: "2026-11-01", marketCap: 1e11, pe: 15, forwardPe: 14, ps: 3, pb: 2, evEbitda: 10, fcfYield: 0.07,
  peHistory: [18, 20, 22, 24, 19, 21, 23, 25], psHistory: [3, 3.2, 3.4, 3.6], ...over,
});

await test("valuation: cheap vs own history and sector → relatively undervalued; no data → difficult", () => {
  const v = assessValuation(raw(), { pe: 22, ps: 4 }, 0.05);
  assert.equal(v.label, "relatively undervalued");
  assert.equal(v.ownHistoryPercentile, 0);
  const none = assessValuation(raw({ pe: null, ps: null, peHistory: [], psHistory: [] }), { pe: 22, ps: 4 }, 0.05);
  assert.equal(none.label, "difficult to value");
});

await test("scenarios v1: bear < base < bull, probability-weighted expected return; unavailable without inputs", () => {
  const v = assessValuation(raw(), { pe: 22, ps: 4 }, 0.05);
  const s = buildScenarios(100, fund(), v, 1, { model: "v1" });
  assert.ok(s.available && s.bear!.return < s.base!.return && s.base!.return < s.bull!.return);
  const expected = 0.25 * s.bull!.return + 0.5 * s.base!.return + 0.25 * s.bear!.return;
  assert.ok(Math.abs(s.expectedReturn! - expected) < 1e-12);
  assert.ok(s.assumptions.some((a) => a.includes("model assumptions")));
  const none = buildScenarios(100, fund(), assessValuation(raw({ pe: null, ps: null, peHistory: [], psHistory: [] }), { pe: null, ps: null }, null), 1);
  assert.equal(none.available, false);
});

await test("scenarios v2: 10/50/90% range around the expected return; volatility widens it but never raises the expectation", () => {
  const v = assessValuation(raw(), { pe: 22, ps: 4 }, 0.05);
  const calm = buildScenarios(100, fund(), v, 1, { model: "v2", vol: 0.2 });
  const wild = buildScenarios(100, fund(), v, 1, { model: "v2", vol: 0.6 });
  assert.ok(calm.available && calm.bear!.return < calm.base!.return && calm.base!.return < calm.bull!.return);
  assert.ok(Math.abs(calm.expectedReturn! - wild.expectedReturn!) < 1e-12, "expected return doesn't depend on volatility");
  assert.ok(wild.bull!.return - wild.bear!.return > calm.bull!.return - calm.bear!.return, "wider range for the volatile stock");
  // Bear and bull sit symmetrically around the median in log terms, at ±1.28 σ (σ = width × vol).
  const lb = Math.log(1 + calm.bear!.return), lm = Math.log(1 + calm.base!.return), lu = Math.log(1 + calm.bull!.return);
  assert.ok(Math.abs(lu - lm - (lm - lb)) < 1e-9);
  assert.ok(Math.abs((lu - lb) / (2 * Z90) - SCENARIO_V2.width * 0.2) < 1e-9);
  // The lognormal's mean equals the expected return: median × e^{σ²/2}.
  const sigma = SCENARIO_V2.width * 0.2;
  assert.ok(Math.abs((1 + calm.base!.return) * Math.exp((sigma * sigma) / 2) - (1 + calm.expectedReturn!)) < 1e-9);
  // Dividends add their yield to the expected return; volatility below the floor is floored.
  const paying = buildScenarios(100, fund(), { ...v, dividendYield: 0.03 }, 1, { model: "v2", vol: 0.2 });
  assert.ok(Math.abs(paying.expectedReturn! - calm.expectedReturn! - 0.03) < 1e-9);
  const tiny = buildScenarios(100, fund(), v, 1, { model: "v2", vol: 0.01 });
  assert.ok(Math.abs((Math.log(1 + tiny.bull!.return) - Math.log(1 + tiny.bear!.return)) / (2 * Z90) - SCENARIO_V2.width * SCENARIO_V2.minVol) < 1e-9);
});

await test("scenarios v2: one year of fast growth is faded toward the long-run rate", () => {
  const v = assessValuation(raw(), { pe: 22, ps: 4 }, 0.05);
  const fast = buildScenarios(100, fund({ revenueGrowthYoY: 0.4, revenueCagr3y: 0.4, epsGrowth: null }), v, 1, { model: "v2", vol: 0.2 });
  const g = fast.base!.growth;
  assert.ok(Math.abs(g - (SCENARIO_V2.longRunGrowth + SCENARIO_V2.growthPersistence * (0.4 - SCENARIO_V2.longRunGrowth))) < 1e-9, `growth ${g}`);
});

await test("dividend yield: from the latest cash-flow statement; unknown is never silently 0%", () => {
  const pt = (metric: string, value: number, currency: string, asOf = "2025-12-31") => [metric, [{ asOf, value, currency }]] as const;
  const fp = computeFundamentals(new Map());
  const asOf = new Date("2026-06-30T00:00:00Z");
  const series = (...pts: (readonly [string, { asOf: string; value: number; currency: string }[]])[]) => new Map(pts) as unknown as FundamentalSeries;
  const mc = pt("trailingMarketCap", 1000, "GBP");
  const cf = pt("annualFreeCashFlow", 50, "EUR");
  const conv = (v: number, from: string | null, to: string) => (from === "EUR" && to === "GBP" ? v * 0.85 : from === to ? v : null);
  const paying = series(mc, cf, pt("annualCashDividendsPaid", -40, "EUR"));
  assert.ok(Math.abs(rawValuation(paying, fp, conv, asOf).dividendYield! - 0.034) < 1e-9, "converted to the market value's currency");
  assert.equal(rawValuation(paying, fp, undefined, asOf).dividendYield, null, "unconvertible → unknown");
  assert.equal(rawValuation(series(mc, cf), fp, conv, asOf).dividendYield, 0, "statement without a dividend line → none paid");
  assert.equal(rawValuation(series(mc, pt("annualCashDividendsPaid", -40, "GBP")), fp, conv, asOf).dividendYield, null, "no cash-flow statement → unknown");
  const old = series(mc, pt("annualFreeCashFlow", 50, "GBP", "2024-06-30"), pt("annualCashDividendsPaid", -40, "GBP", "2024-06-30"));
  assert.equal(rawValuation(old, fp, conv, asOf).dividendYield, null, "statement over ~18 months old → unknown");
  const lapsed = series(mc, cf, pt("annualCashDividendsPaid", -40, "EUR", "2024-12-31"));
  assert.equal(rawValuation(lapsed, fp, conv, asOf).dividendYield, 0, "an older year's payout isn't carried forward");
});

await test("scoring: percentile ranks share ties; missing factors are left out, not invented", () => {
  assert.deepEqual(percentileRanks([1, 2, 2, 3]), [0, 50, 50, 100]);
  const f: Factors = { quality: 80, growth: null, financialStrength: 60, consistency: null, valuation: 70, momentum: null, longMomentum: null, risk: null, riskAdjustedUpside: null, downsideRisk: null, catalysts: null, news: null };
  const s = modeScore(f, "dip");
  // dip weights with data: quality 13.3, financialStrength 13.3, valuation 26.7 → ≈ 70
  assert.ok(Math.abs(s.score! - 70) < 0.05, `score ${s.score}`);
  assert.ok(s.coverage < 0.6, "coverage reflects the missing factors");
  // v1.0 gives the same score: its placeholders carried no data and were re-normalised away.
  assert.ok(Math.abs(modeScore(f, "dip", 0, WEIGHTS_V1.dip).score! - s.score!) < 0.05);
});

await test("v2 weights: no placeholders, each strategy sums to 100 and respects the 35% cap", () => {
  for (const [m, w] of Object.entries(MODE_WEIGHTS)) {
    const total = Object.values(w).reduce((a, b) => a + (b ?? 0), 0);
    assert.ok(Math.abs(total - 100) < 0.5, `${m} sums to ${total}`);
    assert.ok(!("catalysts" in w) && !("news" in w), `${m} has placeholders`);
    assert.ok(Object.values(w).every((v) => (v ?? 0) <= 35), `${m} over cap`);
  }
});

await test("factor evidence: Spearman, IC summary and the weight rule", () => {
  assert.equal(spearman([1, 2, 3, 4, 5], [10, 20, 30, 40, 50], 3), 1);
  assert.equal(spearman([1, 2, 3, 4, 5], [5, 4, 3, 2, 1], 3), -1);
  assert.equal(spearman([1, 2, null, 4], [1, 2, 3, 4], 5), null, "too few pairs");
  const sum = summariseIc([0.05, 0.03, 0.04, 0.06]);
  assert.ok(sum.tStat! > 5 && sum.hitRate === 1);
  // Overlapping 12-month readings: worst-case t = plain t / √12.
  assert.ok(Math.abs(overlapT([0.05, 0.03, 0.04, 0.06], 12)! - sum.tStat! / 2) < 1e-9, "capped at √n when fewer readings than the overlap");
  const xs = Array.from({ length: 20 }, (_, i) => 0.05 + 0.02 * Math.sin(i));
  assert.ok(Math.abs(overlapT(xs, 12)! - summariseIc(xs).tStat! / Math.sqrt(12)) < 1e-9);
  const prior = { quality: 50, valuation: 50 };
  // No evidence (or too little) leaves the starting weights alone.
  assert.deepEqual(deriveWeights(prior, {}), { quality: 50, valuation: 50 });
  // Strong evidence for valuation, against quality: shifts weight, within the cap, half-anchored to the prior.
  const ev = { valuation: { months: 24, meanIc: 0.05, tStat: 3, hitRate: 0.7 }, quality: { months: 24, meanIc: -0.05, tStat: -3, hitRate: 0.3 } };
  const w = deriveWeights(prior, ev, { minMonths: 12, priorShare: 0.5, cap: 1 });
  assert.deepEqual(w, { quality: 25, valuation: 75 });
  assert.deepEqual(normaliseCapped({ a: 80, b: 10, c: 10 }, 0.35), { a: 35, b: 32.5, c: 32.5 });
});

// Allocation fixtures: four independent stocks with different volatility.
const ids = ["A", "B", "C", "D"];
const series = new Map(ids.map((id, i) => [id, seriesFrom(walk(400, 11 + i * 17, 0.0002, [0.01, 0.015, 0.02, 0.03][i]))]));
const cov = covariance(ids, series);
const cands = (scores: number[]): AllocCandidate[] =>
  ids.map((id, i) => ({ id, sector: i < 2 ? "Technology" : "Health Care", score: scores[i], price: 50, currency: "USD", fxToBase: 0.8 }));
const base: AllocConstraints = { maxPosition: 0.4, maxSector: 0.6, maxHoldings: 10, minScore: 60, clusterCorrelation: 0.8, clusterCap: 0.6, fractional: true, minOrderBase: 1 };

await test("allocation never exceeds the budget and respects position and sector caps", () => {
  const o = allocate(cands([80, 75, 70, 65]), cov, 10_000, base);
  assert.ok(o.allocated <= 10_000 + 1e-6);
  for (const p of o.positions) assert.ok(p.weight <= 0.4 + 1e-9);
  const tech = o.positions.filter((p) => p.id === "A" || p.id === "B").reduce((a, p) => a + p.weight, 0);
  assert.ok(tech <= 0.6 + 1e-9);
});

await test("lower-volatility stocks get more capital at the same conviction", () => {
  const o = allocate(cands([70, 70, 70, 70]), cov, 10_000, { ...base, maxPosition: 1, maxSector: 1, clusterCap: 1 });
  const w = Object.fromEntries(o.positions.map((p) => [p.id, p.weight]));
  assert.ok(w.A > w.D, `A ${w.A} vs D ${w.D}`);
});

await test("money stays unallocated when too few candidates qualify — standards aren't lowered", () => {
  const o = allocate(cands([80, 50, 40, 30]), cov, 10_000, { ...base, maxPosition: 0.15 });
  assert.equal(o.status, "partially_allocated");
  assert.equal(o.positions.length, 1);
  assert.ok(Math.abs(o.allocated - 1500) < 1e-6);
  assert.ok(o.reasons.some((r) => r.includes("Only 1 candidate qualified")));
  const none = allocate(cands([10, 20, 30, 40]), cov, 10_000, base);
  assert.equal(none.status, "no_qualifying_opportunities");
  assert.equal(none.unallocated, 10_000);
});

await test("whole shares: rounding leaves a remainder; unaffordable shares are left out with a warning", () => {
  const pricey = cands([80, 75, 70, 65]).map((c, i) => ({ ...c, price: i === 0 ? 100_000 : 37 }));
  const o = allocate(pricey, cov, 1_000, { ...base, fractional: false });
  assert.ok(!o.positions.some((p) => p.id === "A"));
  assert.ok(o.warnings.some((w) => w.startsWith("A:")));
  for (const p of o.positions) assert.equal(p.shares, Math.floor(p.shares));
  assert.ok(o.unallocated > 0);
});

await test("existing holdings count toward sector limits", () => {
  const o = allocate(cands([80, 75, 70, 65]), cov, 10_000, { ...base, existingSectorBase: { Technology: 6_000 } });
  const tech = o.positions.filter((p) => p.id === "A" || p.id === "B").reduce((a, p) => a + p.amountBase, 0);
  assert.ok(6_000 + tech <= 0.6 * 16_000 + 1e-6, `tech ${tech}`);
});

await test("manual edits are validated against the same limits", () => {
  const problems = validateEdits(
    [
      { id: "A", sector: "Technology", amountBase: 5_000 },
      { id: "B", sector: "Technology", amountBase: 2_000 },
    ],
    10_000,
    { maxPosition: 0.4, maxSector: 0.6 },
  );
  assert.ok(problems.some((p) => p.includes("A exceeds")));
  assert.ok(problems.some((p) => p.includes("Technology exceeds")));
});

// ─── back-test accounting & point-in-time data ───────────────────────────────

await test("back-test book: costs follow what actually trades, including drift", () => {
  const b = new Book(0.002);
  const first = b.step(new Map([["A", 0.5], ["B", 0.5]]), (id) => (id === "A" ? 0.1 : -0.1));
  assert.ok(Math.abs(first.turnover - 1) < 1e-12, "initial buy trades 100%");
  assert.ok(Math.abs(first.ret - (0 - 0.002)) < 1e-12);
  // Holdings drifted to 55/45; rebalancing back to 50/50 trades 10%, not 0%.
  const second = b.step(new Map([["A", 0.5], ["B", 0.5]]), () => 0);
  assert.ok(Math.abs(second.turnover - 0.1) < 1e-9, `turnover ${second.turnover}`);
  // Selling everything into cash costs the full sale; a small new book doesn't inflate it.
  const third = b.step(new Map([["C", 0.02]]), () => 0);
  assert.ok(Math.abs(third.turnover - 1.02) < 1e-9);
  assert.ok(Math.abs(third.ret + 1.02 * 0.002) < 1e-12);
});

await test("point-in-time valuation: rolled forward by price, dated when usable, staleness still visible", () => {
  const prices: PriceSeries = { days: ["2024-01-02", "2024-06-03", "2025-06-02"], closes: [100, 120, 150], volumes: [1, 1, 1] };
  const f: FundamentalSeries = new Map([
    ["trailingPeRatio", [{ asOf: "2024-01-02", value: 20, currency: null }]],
    ["annualTotalRevenue", [{ asOf: "2023-12-31", value: 1, currency: "USD" }, { asOf: "2024-12-31", value: 2, currency: "USD" }]],
  ]);
  const pit = pointInTimeFundamentals(f, new Date("2024-06-03T23:59:59Z"), prices)!;
  const pe = pit.get("trailingPeRatio")!;
  assert.equal(pe.length, 1);
  assert.ok(Math.abs(pe[0].value - 24) < 1e-9, "P/E scales with price");
  assert.equal(pe[0].asOf, "2024-01-09", "dated a week after the snapshot, not the evaluation date");
  assert.equal(pit.get("annualTotalRevenue")!.length, 1, "FY2024 not yet published in June 2024");
  // A year and a half later the same snapshot is stale for live rules but accepted by a looser back-test limit.
  const later = pointInTimeFundamentals(f, new Date("2025-06-02T23:59:59Z"), prices)!.get("trailingPeRatio")!;
  const val = { asOf: later[0].asOf } as Parameters<typeof checkEligibility>[0]["val"];
  const tech = { lastDay: "2025-06-02", historyDays: 400, avgTradedValue: null } as unknown as Technicals;
  const fund = { years: 3, latestAnnual: "2024-12-31" } as FundamentalProfile;
  const base = { kind: "stock" as const, tech, fund, val, hasLiveQuote: true, fxToUsd: 1, marketCapUsd: 1e11, excludedReasons: [], asOf: new Date("2025-06-02") };
  assert.equal(checkEligibility(base).status, "insufficient_evidence");
  assert.equal(checkEligibility({ ...base, maxValuationAgeDays: 600 }).status, "eligible");
});

await test("verdict: a steady lead is shown, noise isn't, and many tries raise the bar", () => {
  const noise = walk(150, 11, 0, 0.02).map((x, i, a) => (i ? x / a[i - 1] - 1 : 0));
  const mean = noise.reduce((a, b) => a + b, 0) / noise.length;
  const flat = noise.map((x) => x - mean);
  const lead = flat.map((x) => x + 0.01);
  const ci = blockBootstrap(lead)!;
  assert.ok(ci.lo > 0 && Math.abs(ci.annual - 0.12) < 1e-9);
  assert.equal(verdict(ci, deflatedSharpe(lead, 8, 0.0025)), "shown");
  assert.equal(verdict(blockBootstrap(flat), deflatedSharpe(flat, 8, 0.0025)), "not shown");
  assert.equal(verdict(blockBootstrap(flat.map((x) => x - 0.01)), 0), "underperformed");
  assert.ok(deflatedSharpe(lead, 100, 0.0025)! < deflatedSharpe(lead, 1, 0.0025)!);
  assert.equal(blockBootstrap(lead.slice(0, 11)), null, "under a year gives no interval");
});

await test("long test: market value doesn't jump at a stock split", () => {
  // 4-for-1 split on 15 Feb; closes are split-adjusted, the filed count (1,000) is from before it.
  const px = { days: ["2020-01-31", "2020-02-28", "2020-03-31"], adj: [100, 100, 100], close: [100, 100, 100], volume: [1, 1, 1], splits: [{ day: "2020-02-15", ratio: 4 }] };
  const pt = (value: number, asOf: string, filed: string) => ({ value, asOf, filed });
  const caps = (s: Parameters<typeof valuationSnapshots>[0]) => valuationSnapshots("X", s, px).get("trailingMarketCap")!.map((p) => p.value);
  assert.deepEqual(caps({ _sharesCover: [pt(1000, "2020-01-20", "2020-01-25"), pt(4000, "2020-03-10", "2020-03-15")] }), [400_000, 400_000, 400_000]);
  // A diluted average filed after the split is already restated.
  assert.deepEqual(caps({ _sharesDiluted: [pt(1000, "2019-12-31", "2020-01-25"), pt(4000, "2020-01-31", "2020-02-20")] }), [400_000, 400_000, 400_000]);
});

await test("long test: a spin-off moves the price, not the share count", () => {
  // Price 140 → 100 on a spin-off; Yahoo shows 100 throughout with a "split" of 1.4.
  const px = { days: ["2022-01-31", "2022-02-28"], adj: [100, 100], close: [100, 100], volume: [1, 1], splits: [{ day: "2022-02-02", ratio: 1.4 }] };
  const caps = valuationSnapshots("X", { _sharesCover: [{ value: 10, asOf: "2022-01-10", filed: "2022-01-15" }] }, px).get("trailingMarketCap")!;
  assert.deepEqual(caps.map((p) => Math.round(p.value)), [1400, 1000]);
  assert.equal(shareRatio("X", { day: "2022-02-02", ratio: 1.4 }), 1);
  assert.equal(shareRatio("X", { day: "2022-02-02", ratio: 0.125 }), 0.125);
});

await test("long test: splits don't read as dilution or an earnings collapse", () => {
  const splits = [{ day: "2020-08-31", ratio: 4 }];
  const pts = (a: number, b: number) => [{ asOf: "2019-12-31", value: a, filed: "2020-02-01" }, { asOf: "2020-12-31", value: b, filed: "2021-02-01" }];
  assert.deepEqual(splitAdjusted("X", "annualDilutedAverageShares", pts(100, 400), splits).map((p) => p.value), [400, 400]);
  assert.deepEqual(splitAdjusted("X", "annualDilutedEPS", pts(8, 2), splits).map((p) => p.value), [2, 2]);
  assert.deepEqual(splitAdjusted("X", "annualTotalRevenue", pts(8, 2), splits).map((p) => p.value), [8, 2]);
});

await test("long test: each past day sees the figures filed by then, compared within one report", () => {
  const f = (val: number, y: number, filed: string) => ({ start: `${y}-01-01`, end: `${y}-12-31`, val, filed });
  const s = deriveSeries({ facts: { "us-gaap": {
    RevenueFromContractWithCustomerExcludingAssessedTax: { units: { USD: [f(108, 2016, "2019-02-20"), f(130, 2018, "2019-02-20")] } },
    SalesRevenueNet: { units: { USD: [f(110, 2016, "2017-02-20")] } },
  } } });
  assert.deepEqual(s.annualTotalRevenue.map((p) => [p.value, p.filed]), [[110, "2017-02-20"], [108, "2019-02-20"], [130, "2019-02-20"]]);
  const funds: FundamentalSeries = new Map([["annualTotalRevenue", s.annualTotalRevenue.map((p) => ({ ...p, currency: "USD" }))]]);
  const seen = (day: string) => pointInTimeFundamentals(funds, new Date(`${day}T23:59:59Z`), undefined)!.get("annualTotalRevenue")!.map((p) => p.value);
  assert.deepEqual(seen("2017-02-20"), [], "not usable on the day it was filed");
  assert.deepEqual(seen("2018-06-01"), [110]);
  assert.deepEqual(seen("2019-02-21"), [108, 130]);
});

await test("long test: bank revenue, untagged revenue and mis-scaled share counts", () => {
  const f = (val: number) => ({ start: "2015-01-01", end: "2015-12-31", val, filed: "2016-02-20" });
  const rev = (g: Record<string, number>, financial = false) => deriveSeries({ facts: { "us-gaap": Object.fromEntries(Object.entries(g).map(([k, v]) => [k, { units: { USD: [f(v)] } }])) } }, { financial }).annualTotalRevenue.map((p) => p.value);
  assert.deepEqual(rev({ InterestIncomeExpenseNet: 60, NoninterestIncome: 40, RevenueFromContractWithCustomerExcludingAssessedTax: 10 }, true), [100]);
  assert.deepEqual(rev({ InterestIncomeExpenseNet: 6, NoninterestIncome: 4, RevenueFromContractWithCustomerExcludingAssessedTax: 900 }), [900], "other income isn't a shop's revenue");
  assert.deepEqual(rev({ Revenues: 0.1, SalesRevenueNet: 500 }), [500], "a small item tagged as revenue isn't the total");
  assert.deepEqual(rev({ CostsAndExpenses: 80, OperatingIncomeLoss: 20 }), [100]);
  const px = { days: ["2020-05-29"], adj: [10], close: [10], volume: [1], splits: [] };
  const n = (value: number, asOf: string) => ({ value, asOf, filed: asOf });
  const cap = valuationSnapshots("X", { _sharesCover: [n(100, "2019-10-20"), n(101, "2020-02-20"), n(101_000, "2020-04-20")], _sharesDiluted: [n(102, "2019-12-31"), n(103, "2020-03-31")] }, px);
  assert.equal(cap.get("trailingMarketCap")![0].value, 1030, "the count reported 1,000 times too high is passed over");
});

await test("long test: tickers follow the company, not whoever holds the ticker now", () => {
  assert.equal(dataSymbol("FB", "2015-01-30"), "META");
  assert.equal(dataSymbol("IR", "2019-12-31"), "TT");
  assert.equal(dataSymbol("IR", "2020-03-31"), "IR");
  assert.equal(dataSymbol("GR", "2012-01-31"), null);
  assert.equal(dataSymbol("AAPL", "2012-01-31"), "AAPL");
});

await test("long test: membership rows are dated, sorted and use Yahoo symbols", () => {
  const rows = parseMembership('date,tickers\n2020-02-01,"AAPL,BRK.B"\n2019-01-01,"AAPL"\n');
  assert.deepEqual(rows, [{ date: "2019-01-01", symbols: ["AAPL"] }, { date: "2020-02-01", symbols: ["AAPL", "BRK-B"] }]);
});

await test("live record: bought at the first close after recording, costs included, no verdict early", () => {
  const d = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-02-03", "2026-02-04", "2026-02-05"];
  const s = (closes: number[]): PriceSeries => ({ days: d, closes, volumes: closes.map(() => 1) });
  // A jumps 50% on the day of recording (must not count), then 10%, then 20% in the second period.
  const series = new Map([["A", s([100, 150, 165, 165, 165, 198])], ["B", s([10, 10, 10, 10, 10, 10])], [SPX, s([1, 1, 1, 1, 1, 1])]]);
  const snap = (month: string, recordedAt: string): Snapshot => ({
    month, recordedAt, configVersion: "t", configHash: "t", eligible: ["A", "B"],
    picks: { sip: [{ id: "A", name: "A", weight: 1 }], dip: [], upside: [{ id: "A", name: "A", weight: 0.5 }] },
  });
  const r = scoreTrackRecord([snap("2026-01", "2026-01-05T09:00:00Z"), snap("2026-02", "2026-02-03T09:00:00Z")], series);
  assert.deepEqual(r.periods.map((p) => [p.from, p.to, p.complete]), [["2026-01-06", "2026-02-04", true], ["2026-02-04", "2026-02-05", false]]);
  assert.ok(Math.abs(r.periods[0].modes.sip - (0.1 - 0.002)) < 1e-9);
  assert.ok(Math.abs(r.periods[1].modes.sip - 0.2) < 1e-9, "holding the same stock costs nothing");
  assert.ok(Math.abs(r.periods[0].modes.upside - (0.05 - 0.001)) < 1e-9, "uninvested cash earns nothing");
  assert.equal(r.periods[0].modes.dip, 0);
  assert.ok(Math.abs(r.periods[0].universe - (0.05 - 0.002)) < 1e-9);
  assert.equal(r.verdicts, null);
  // Recorded, but no later close yet.
  assert.deepEqual(scoreTrackRecord([snap("2026-02", "2026-02-05T09:00:00Z")], series).periods, []);
});

await test("live record: a verdict needs 36 months under one rule set", () => {
  const n = 38;
  const month = (i: number) => new Date(Date.UTC(2026, i, 1)).toISOString();
  const d = Array.from({ length: n }, (_, i) => new Date(Date.UTC(2026, i, 2)).toISOString().slice(0, 10));
  // A gains 2–4% a month more than flat B.
  let v = 100;
  const a = d.map((_, i) => (v *= 1.03 + (i % 2 ? 0.01 : -0.01)));
  const series = new Map([["A", { days: d, closes: a, volumes: d.map(() => 1) }], ["B", { days: d, closes: d.map(() => 1), volumes: d.map(() => 1) }], [SPX, { days: d, closes: d.map(() => 1), volumes: d.map(() => 1) }]]);
  const snaps = (changeAt: number): Snapshot[] => d.map((_, i) => ({
    month: month(i).slice(0, 7), recordedAt: month(i), configVersion: "t", configHash: i < changeAt ? "old" : "new", eligible: ["A", "B"],
    picks: { sip: [{ id: "A", name: "A", weight: 1 }], dip: [{ id: "B", name: "B", weight: 1 }], upside: [{ id: "A", name: "A", weight: 1 }] },
  }));
  const r = scoreTrackRecord(snaps(0), series);
  assert.equal(r.finished, 37);
  assert.deepEqual([r.verdicts?.sip, r.verdicts?.dip], ["shown", "underperformed"]);
  const changed = scoreTrackRecord(snaps(10), series);
  assert.equal(changed.finished, 27);
  assert.equal(changed.verdicts, null, "months under the old rules don't count");
});

await test("momentum test: skips the latest month, keeps holdings inside the buffer, caps weights", () => {
  const up = Array.from({ length: 300 }, (_, i) => 100 * 1.001 ** i * (i % 2 ? 1.002 : 1));
  const crash = up.map((v, i) => (i >= 300 - 21 ? v / 2 : v));
  assert.equal(riskAdjustedMomentum(crash), riskAdjustedMomentum(up), "the last 21 days don't count");
  assert.equal(riskAdjustedMomentum(up.slice(0, 273)), null, "needs 13 months of prices");
  assert.deepEqual(selectWithBuffer(["a", "b", "c", "d", "e"], new Set(["c", "e"]), 2, 3), ["c", "a"], "c stays at rank 3; e is below the cut");
  const w = cappedWeights(new Map([["a", 90], ["b", 5], ["c", 5]]), 0.4);
  assert.ok(Math.abs(w.get("a")! - 0.4) < 1e-9 && Math.abs(w.get("b")! - 0.3) < 1e-9);
});

await test("momentum test: later prices can't change earlier decisions; holding costs nothing", () => {
  const days: string[] = [];
  for (let t = Date.UTC(2019, 0, 1); t < Date.UTC(2022, 1, 1); t += 86_400_000) if (![0, 6].includes(new Date(t).getUTCDay())) days.push(new Date(t).toISOString().slice(0, 10));
  const ids = Array.from({ length: 120 }, (_, i) => `S${i}`);
  const build = (changeFrom: string) => {
    const series = new Map(ids.map((id, i) => {
      let v = 100;
      const closes = days.map((d, j) => (v *= 1 + (d >= changeFrom ? -1 : 1) * (0.0002 + i * 0.00001) + 0.01 * Math.sin(j * (1 + i / 50))));
      return [id, { days, closes, volumes: days.map(() => 1) }];
    }));
    const flat = { days, closes: days.map(() => 1), volumes: days.map(() => 1) };
    const funds = new Map(ids.map((id, i) => [id, new Map([["trailingMarketCap", days.map((d) => ({ asOf: d, value: 1e9 * (i + 1), currency: "USD", filed: d }))]])]));
    return { series, funds, benches: new Map([["^GSPC", flat], ["^SP500TR", flat]]), membersAt: () => new Set(ids) } as unknown as BacktestData;
  };
  const w = { start: "2020-06-01", end: "2021-12-31" };
  const a = runMomentum(build("2099-01-01"), w, 20);
  const b = runMomentum(build("2021-06-01"), w, 20);
  const early = (r: typeof a) => r.rebalances.filter((x) => x.date < "2021-06-01");
  assert.equal(early(a).length, 3, "first month, then September and March");
  assert.deepEqual(early(a), early(b));
  const kept = a.strategy.monthly.filter((m) => m.date < "2021-06-01").map((m) => m.ret);
  assert.deepEqual(kept, b.strategy.monthly.filter((m) => m.date < "2021-06-01").map((m) => m.ret));
  const book = new Book(0.002);
  book.step(new Map([["x", 0.5], ["y", 0.5]]), (id) => (id === "x" ? 0.1 : 0));
  assert.ok(book.hold(() => 0).turnover < 1e-12, "drifted holdings aren't traded");
});

const splitBase = (over: Partial<SplitInput> = {}): SplitInput => ({
  amount: 10_000,
  momentumShare: 0.1,
  fund: { id: "FUND", price: 137.76 },
  stocks: Array.from({ length: 50 }, (_, i) => ({ id: `M${i}`, weight: (50 - i) / 1275, price: 20 + i * 7 })),
  existing: [],
  fractional: true,
  ...over,
});

await test("split: 90/10 to the penny; top-ups go to whatever is furthest below target; nothing is sold", () => {
  const first = splitMoney(splitBase());
  assert.equal(first.orders[0].id, "FUND");
  assert.ok(Math.abs(first.orders[0].amount - 9000) < 2, "only rounding and orders below the minimum move to the fund");
  assert.ok(Math.abs(first.after.momentum - 1000) < 2);
  assert.equal(first.orders.length, 50, "the smallest stock would be a 78p order, so it is left out");
  assert.ok(first.idle < 0.01);
  // Fund already above target: the stocks get the new money, and the other way round.
  assert.equal(splitMoney(splitBase({ amount: 500, existing: [{ id: "FUND", value: 10_000, kind: "fund" }] })).after.fund, 10_000);
  const heavy = splitMoney(splitBase({ amount: 500, existing: [{ id: "M0", value: 900, kind: "stock" }, { id: "FUND", value: 1000, kind: "fund" }] }));
  assert.deepEqual(heavy.orders.map((o) => o.id), ["FUND"]);
  assert.match(heavy.notes.join(" "), /already fill or exceed/);
});

await test("split: small budgets go to the fund, with the amount momentum would need", () => {
  for (const fractional of [true, false]) {
    const x = splitBase({ amount: 500, fractional });
    const r = splitMoney(x);
    assert.equal(r.momentumTooSmall, true);
    assert.deepEqual(r.orders.map((o) => o.kind), ["fund"]);
    const min = smallestWorkableAmount(x)!;
    assert.equal(splitMoney({ ...x, amount: min }).momentumTooSmall, false);
    const owner = { ...x, existing: [{ id: "FUND", value: 20 * min, kind: "fund" as const }] };
    const less = smallestWorkableAmount(owner)!;
    assert.ok(less < min / 2 && !splitMoney({ ...owner, amount: less }).momentumTooSmall, "someone who owns the fund needs far less new money");
  }
  const whole = splitMoney(splitBase({ amount: 500, fractional: false }));
  assert.ok(Math.abs(whole.idle - (500 - 3 * 137.76)) < 1e-6, "three shares, the rest explained");
  assert.match(whole.notes.join(" "), /less than one share of the fund/);
});

await test("split: thousands of random portfolios never break a limit or leave money idle without a reason", () => {
  const rnd = prng(42);
  let idle = 0, topUps = 0, limited = 0, wholeStocks = 0;
  for (let k = 0; k < 6000; k++) {
    const n = 5 + Math.floor(rnd() * 46);
    const raw = Array.from({ length: n }, () => rnd() ** 3 + 0.01);
    const rawSum = raw.reduce((a, b) => a + b, 0);
    const stocks = raw.map((w, i) => ({ id: `M${i}`, weight: w / rawSum, price: 1 + rnd() ** 3 * 900 }));
    const existing: SplitInput["existing"] = [];
    const wealth = 10 ** (1 + rnd() * 5);
    if (rnd() < 0.6) existing.push({ id: "FUND", value: wealth * rnd(), kind: "fund" });
    for (const s of stocks) if (rnd() < 0.2) existing.push({ id: s.id, value: wealth * rnd() * 0.05, kind: "stock" });
    for (let j = 0; j < 4; j++) if (rnd() < 0.2) existing.push({ id: `X${j}`, value: wealth * rnd() * 0.3, kind: "stock" });
    const x = splitBase({ amount: Math.round(10 ** (rnd() * 6) * 100) / 100, momentumShare: rnd() * 0.2, stocks, existing, fractional: rnd() < 0.5, fund: { id: "FUND", price: 5 + rnd() * 700 } });
    const r = splitMoney(x);
    const at = `case ${k}`;
    const spent = r.orders.reduce((a, o) => a + o.amount, 0);
    const total = x.amount + existing.reduce((a, e) => a + e.value, 0);
    assert.ok(spent <= x.amount + 1e-6 && Math.abs(spent + r.idle - x.amount) < 1e-6, `${at}: money adds up`);
    const heldOf = (id: string) => existing.filter((e) => e.id === id).reduce((a, e) => a + e.value, 0);
    for (const o of r.orders) {
      assert.ok(o.amount >= LIMITS.minOrder - 1e-9 && Number.isFinite(o.shares), `${at}: order size`);
      if (!x.fractional) assert.ok(Math.abs(o.shares - Math.round(o.shares)) < 1e-6, `${at}: whole shares`);
      const target = (stocks.find((s) => s.id === o.id)?.weight ?? 0) * x.momentumShare * total;
      if (o.kind === "stock") assert.ok(heldOf(o.id) + o.amount <= target + (x.fractional ? 0.01 : (o.amount / o.shares) / 2 + 0.01), `${at}: no stock beyond its target`);
    }
    const buys = r.orders.filter((o) => o.kind === "stock");
    const stocksAfter = existing.filter((e) => e.kind === "stock").reduce((a, e) => a + e.value, 0) + buys.reduce((a, o) => a + o.amount, 0);
    if (buys.length) assert.ok(stocksAfter <= x.momentumShare * total + 0.01, `${at}: momentum share`);
    if (x.fractional) assert.ok(r.idle < LIMITS.minOrder, `${at}: fractional leaves pennies at most`);
    else assert.ok(r.idle < x.fund.price, `${at}: less than one fund share left`);
    if (r.idle >= 0.01) {
      idle++;
      assert.ok(r.notes.length > 0, `${at}: leftover explained`);
    }
    if (buys.length && existing.length) topUps++;
    if (r.notes.some((m) => m.includes("already fill or exceed"))) limited++;
    if (!x.fractional && buys.length) wholeStocks++;
  }
  assert.ok(idle > 100 && topUps > 100 && limited > 100 && wholeStocks > 100, `every path was exercised (${[idle, topUps, limited, wholeStocks]})`);
});

await test("plan: holdings are recognised, weights drift with prices, reviews fall in April and October", () => {
  const review = { asOf: "2026-09-30", recordedAt: "2026-12-14T12:00:00Z", ranked: 486, dropped: [], picks: [{ id: "BRK-B", name: "B", sector: "Financials", t212Ticker: "B", rank: 1, weight: 0.5 }, { id: "MU", name: "M", sector: "Technology", t212Ticker: "M", rank: 2, weight: 0.5 }] };
  assert.equal(classifyHolding("brk.b", review).id, "BRK-B");
  assert.equal(classifyHolding("VWRP.L", review).kind, "fund");
  assert.equal(classifyHolding("VUSA", review).kind, "fund");
  assert.deepEqual(classifyHolding("AAPL", review), { id: "AAPL", kind: "stock", known: true });
  assert.equal(classifyHolding("ZZZZ", review).known, false);
  assert.deepEqual([nextReview("2026-09-30"), nextReview("2027-03-31")], ["2027-04", "2027-10"]);
  const px = (b: number) => ({ days: ["2026-09-30", "2026-12-11"], closes: [100, b], volumes: [1, 1] });
  const s = sinceReview(review, new Map([["BRK-B", px(150)], ["MU", px(50)]]));
  assert.ok(Math.abs(s.weights.get("BRK-B")! - 0.75) < 1e-9 && Math.abs(s.ret!) < 1e-9);
  for (const r of MOMENTUM_MODEL.reviews) {
    assert.equal(r.picks.length, 50);
    assert.ok(Math.abs(r.picks.reduce((a, p) => a + p.weight, 0) - 1) < 1e-4 && r.picks.every((p) => p.weight <= 0.0901));
    assert.ok(r.recordedAt.slice(0, 10) > r.asOf);
  }
});

await test("amounts: thousands and decimals are told apart, unclear ones are refused", () => {
  const ok: [string, number][] = [["1000", 1000], ["3,000", 3000], ["1,234,567.89", 1234567.89], ["1000,50", 1000.5], ["1.234,56", 1234.56], ["12,5", 12.5], ["£ 3 000", 3000], ["3 000.50", 3000.5], ["0.5", 0.5]];
  for (const [t, v] of ok) assert.equal(parseMoney(t), v, t);
  for (const t of ["", "abc", "1.000", "1,00,000", "1,2345", "12 34", "-5", "1200 GBP", "1e5"]) assert.equal(parseMoney(t), null, t);
  assert.deepEqual(parseHoldings("VWRP 3,000\n\nbrk.b: 1200,50").items, [{ id: "VWRP", value: 3000 }, { id: "BRK.B", value: 1200.5 }]);
  assert.match(parseHoldings("AAPL 1.000").error!, /AAPL 1\.000/);
});

await test("split: a few pounds of one listed stock doesn't turn a first purchase into a top-up", () => {
  const tiny = splitMoney(splitBase({ amount: 200, existing: [{ id: "M0", value: 5, kind: "stock" }] }));
  assert.equal(tiny.momentumTooSmall, true);
  assert.deepEqual(tiny.orders.map((o) => o.kind), ["fund"]);
  const need = smallestWorkableAmount(splitBase({ existing: [{ id: "M0", value: 5, kind: "stock" }] }))!;
  assert.ok(need > 200 && splitMoney(splitBase({ amount: need, existing: [{ id: "M0", value: 5, kind: "stock" }] })).orders.length > 1, "the amount shown really buys stocks");
  // A portfolio that already follows the list can be topped up with any amount.
  const full = splitBase().stocks.map((s) => ({ id: s.id, value: s.weight * 800, kind: "stock" as const }));
  const topUp = splitMoney(splitBase({ amount: 60, existing: [...full, { id: "FUND", value: 9200, kind: "fund" }] }));
  assert.equal(topUp.momentumTooSmall, false);
  assert.ok(topUp.orders.some((o) => o.kind === "stock"));
});

await test("plan: funds, share classes and exclusions are matched to the right company", () => {
  const pick = (id: string, weight: number, t212Ticker: string | null = id) => ({ id, name: id, sector: "T", t212Ticker, rank: 1, weight });
  const review = { asOf: "2026-09-30", recordedAt: "2026-12-14T12:00:00Z", ranked: 486, dropped: [], picks: [pick("MRK", 0.5), pick("BF-B", 0.3), pick("MU", 0.2)] };
  for (const f of ["EIMI", "VHYL.L", "EQQQ", "SPYL.DE", "IUSA", "VWRD", "XDWD", "SWLD", "IUSQ", "WEBG", "VFEM"]) assert.equal(classifyHolding(f, review).kind, "fund", f);
  assert.equal(classifyHolding("SPXS", review).known, false, "a 3x inverse fund in the US is not an index fund");
  const id = (t: string) => classifyHolding(t, review).id;
  assert.deepEqual([id("bf.b"), id("MRK"), id("MRK.DE")], ["BF-B", "MRK", "MRK.DE"]);
  const all = () => true;
  const without = buyablePicks(review.picks, all, new Set(["bf.b", "MRK.DE"].map(id)));
  assert.deepEqual(without.buyable.map((x) => x.id), ["MRK", "MU"], "excluding German Merck keeps the US company");
  assert.equal(without.incomplete, false, "leaving stocks out is the user's choice, not missing data");
  const broken = buyablePicks(review.picks, (x) => x !== "MU", new Set());
  assert.ok(broken.incomplete && !broken.buyable.length, "a fifth of the list without a price: buy none of it");
  assert.deepEqual(broken.unavailable.map((x) => x.reason), ["no price right now"]);
  assert.equal(buyablePicks([pick("A", 0.95), pick("B", 0.05)], (x) => x !== "B", new Set()).buyable.length, 1, "one small gap is fine");
});

await test("momentum review: index changes newer than the member file are added and checked", () => {
  const row = (...c: string[]) => `<tr>${c.map((x) => `<td><a>${x}</a></td>`).join("")}</tr>`;
  const changes = parseChanges(
    `<table><tr><th>Other</th></tr></table><table><tr><th>Effective Date</th></tr>${row("October 6, 2026", "", "", "CTVA", "Corteva", "x", "")}${row("September 21, 2026", "BE", "Bloom", "TAP", "Molson", "x", "")}${row("August 18, 2026", "OLD", "Old", "BRK.B", "B", "x", "")}</table>`,
  );
  assert.deepEqual(changes.map((c) => [c.date, c.added, c.removed]), [["2026-08-18", "OLD", "BRK-B"], ["2026-09-21", "BE", "TAP"], ["2026-10-06", null, "CTVA"]]);
  const rows = withRecentChanges([{ date: "2026-08-18", symbols: ["AAPL", "BRK-B", "CTVA", "TAP"] }], changes);
  assert.deepEqual(rows.map((r) => [r.date, [...r.symbols].sort()]), [
    ["2026-08-18", ["AAPL", "BRK-B", "CTVA", "TAP"]],
    ["2026-09-21", ["AAPL", "BE", "BRK-B", "CTVA"]],
    ["2026-10-06", ["AAPL", "BE", "BRK-B"]],
  ]);
  const current = parseCurrentMembers(`<table>${row("AAPL", "a", "b", "c", "d", "e", "f", "g")}${row("BRK.B", "a", "b", "c", "d", "e", "f", "g")}</table>`);
  assert.deepEqual(disagreement(rows, current), ["BE"]);
});

await test("plans: momentum is off unless chosen; saved plans are remembered only in this browser", () => {
  assert.equal(PlanParamsSchema.parse({ kind: "plan", amount: 1000, currency: "GBP" }).momentum, 0);
  assert.deepEqual(savedPlanIds(), [], "no storage: nothing listed, no crash");
  const store = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) } });
  const [a, b] = ["9f342343-43b6-4759-8da0-b8665319b2b1", "1f342343-43b6-4759-8da0-b8665319b2b2"];
  assert.ok(rememberPlan(a) && rememberPlan(b) && rememberPlan(a));
  assert.deepEqual(savedPlanIds(), [a, b], "newest first, no duplicates");
  store.set("pieradar.savedPlans", '["not-an-id", 5]');
  assert.deepEqual(savedPlanIds(), []);
});

await test("live momentum record: starts after the list was written down, trades only at reviews", () => {
  const days = Array.from({ length: 70 }, (_, i) => new Date(Date.UTC(2026, 11, 10 + i)).toISOString().slice(0, 10));
  const pick = (id: string, weight: number) => ({ id, name: id, sector: "T", t212Ticker: id, rank: 1, weight });
  const model = { reviews: [{ asOf: "2026-12-10", recordedAt: "2026-12-14T12:00:00Z", ranked: 486, dropped: [], picks: [pick("A", 0.5), pick("B", 0.5)] }] };
  const line = (f: (i: number) => number) => ({ days, closes: days.map((_, i) => f(i)), volumes: days.map(() => 1) });
  // A doubles the day after the list is written (day 5, the entry close) and then stays flat.
  const series = new Map([[SPX, line(() => 100)], ["A", line((i) => (i >= 5 ? 200 : 100))], ["B", line(() => 100)]]);
  const r = scoreMomentum(model, series);
  assert.ok(Math.abs(r.total!.momentum + 0.002) < 1e-9, "a rise before the entry close doesn't count; only the buying cost does");
  assert.deepEqual(r.before, { from: "2026-12-10", momentum: 0, sp500: 0 }, "the gap before recording is reported, not counted");
  assert.equal(r.verdict, null);
  assert.deepEqual(r.months.map((m) => m.complete), [false, true, false]);
  assert.equal(scoreMomentum(model, new Map([[SPX, { days: days.slice(0, 5), closes: [1, 1, 1, 1, 1], volumes: [1, 1, 1, 1, 1] }]])).total, null);
});

console.log(`\n${passed} passed`);
process.exit(0);
