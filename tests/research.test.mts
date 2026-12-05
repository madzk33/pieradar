/** Unit tests for the deterministic research engine (synthetic inputs, no network). */
import assert from "node:assert/strict";
import { rsi, computeTechnicals } from "../src/lib/research/engine/technicals";
import { classifyDip, computeFundamentals } from "../src/lib/research/engine/fundamentals";
import { assessValuation } from "../src/lib/research/engine/valuation";
import { buildScenarios } from "../src/lib/research/engine/scenarios";
import { modeScore, percentileRanks } from "../src/lib/research/engine/scoring";
import { allocate, validateEdits, type AllocCandidate, type AllocConstraints } from "../src/lib/research/engine/allocate";
import { covariance } from "../src/lib/research/engine/covariance";
import type { FundamentalProfile, Technicals, Factors } from "../src/lib/research/engine/types";
import type { FundamentalSeries, PriceSeries } from "../src/lib/research/data/store";
import { Book } from "../src/lib/research/engine/book";
import { pointInTimeFundamentals } from "../src/lib/research/engine/pit";
import { checkEligibility } from "../src/lib/research/engine/eligibility";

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

await test("scenarios: bear < base < bull, probability-weighted expected return; unavailable without inputs", () => {
  const v = assessValuation(raw(), { pe: 22, ps: 4 }, 0.05);
  const s = buildScenarios(100, fund(), v, 1);
  assert.ok(s.available && s.bear!.return < s.base!.return && s.base!.return < s.bull!.return);
  const expected = 0.25 * s.bull!.return + 0.5 * s.base!.return + 0.25 * s.bear!.return;
  assert.ok(Math.abs(s.expectedReturn! - expected) < 1e-12);
  assert.ok(s.assumptions.some((a) => a.includes("model assumptions")));
  const none = buildScenarios(100, fund(), assessValuation(raw({ pe: null, ps: null, peHistory: [], psHistory: [] }), { pe: null, ps: null }, null), 1);
  assert.equal(none.available, false);
});

await test("scoring: percentile ranks share ties; missing factors are left out, not invented", () => {
  assert.deepEqual(percentileRanks([1, 2, 2, 3]), [0, 50, 50, 100]);
  const f: Factors = { quality: 80, growth: null, financialStrength: 60, consistency: null, valuation: 70, momentum: null, risk: null, riskAdjustedUpside: null, downsideRisk: null, catalysts: null, news: null };
  const s = modeScore(f, "dip");
  // dip weights with data: quality 10, financialStrength 10, valuation 20 → (800 + 600 + 1400) / 40 = 70
  assert.equal(s.score, 70);
  assert.ok(s.coverage < 0.6, "coverage reflects the missing factors");
  assert.ok(s.contributions.find((c) => c.factor === "news")!.notYetAssessed);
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

console.log(`\n${passed} passed`);
process.exit(0);
