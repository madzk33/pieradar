/**
 * 12-month bull / base / bear price scenarios from explicit assumptions:
 *   future price = per-share earnings (or sales) × (1 + growth) × multiple
 * Deliberately conservative:
 *  - growth comes from the company's own reported revenue history;
 *  - the base case keeps today's multiple, drifting only a quarter of the way
 *    toward the LOWER of its own 2-year median and its sector median (a stock
 *    that fell is not assumed to bounce back to past valuations);
 *  - the bull case caps re-rating at +25%;
 *  - the bear case always de-rates by at least 20%.
 * Probabilities are model assumptions. Without the inputs, scenarios are
 * reported as unavailable — never invented.
 */
import { SCENARIO_MODEL, SCENARIO_PROBABILITIES, SCENARIO_V2 } from "./config";
import type { FundamentalProfile, Scenarios, ValuationProfile } from "./types";

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export interface ScenarioOptions {
  model?: "v1" | "v2";
  /** The stock's annualised volatility (v2 range width). */
  vol?: number | null;
  /** Override of the v2 range width (back-test calibration). */
  width?: number;
}

export function buildScenarios(price: number, fp: FundamentalProfile | null, val: ValuationProfile | null, horizonYears: number, opts: ScenarioOptions = {}): Scenarios {
  return (opts.model ?? SCENARIO_MODEL) === "v2" ? buildScenariosV2(price, fp, val, opts) : buildScenariosV1(price, fp, val, horizonYears);
}

/** v1.0 (release 2.1.0): kept for comparison in the back-test. */
export function buildScenariosV1(price: number, fp: FundamentalProfile | null, val: ValuationProfile | null, horizonYears: number): Scenarios {
  void horizonYears; // scenarios are always 12-month so stocks are comparable
  const H = 1;
  const assumptions: string[] = [];
  if (!fp || !val || !val.history || !val.historyMultiple) {
    return { available: false, reason: "Not enough valuation history or earnings data to model scenarios", horizonYears: H, assumptions };
  }
  const current = val.historyMultiple === "pe" ? val.pe : val.ps;
  const g1 = fp.revenueGrowthYoY;
  const g3 = fp.revenueCagr3y;
  if (!current || (g1 == null && g3 == null)) {
    return { available: false, reason: "Missing current multiple or revenue growth history", horizonYears: H, assumptions };
  }

  const gBase = clamp(g3 != null && g1 != null ? 0.5 * g3 + 0.5 * g1 : (g3 ?? g1)!, -0.15, 0.3);
  const spread = Math.max(0.05, fp.growthVolatility ?? 0.05);
  const gBull = clamp(gBase + spread, -0.1, 0.4);
  const gBear = clamp(gBase - Math.max(0.07, spread), -0.3, 0.25);

  const { p25, p50 } = val.history;
  const sectorMedian = val.historyMultiple === "pe" ? val.sectorMedianPe : val.sectorMedianPs;
  const anchor = Math.min(p50, sectorMedian ?? p50);
  const mBase = current + 0.25 * (anchor - current);
  const mBull = Math.min(current * 1.25, current + 0.5 * Math.max(anchor - current, 0) + current * 0.1);
  const mBear = Math.min(current * 0.8, p25);

  const perShare = price / current; // earnings (or sales) per share implied by today's multiple
  const mk = (g: number, m: number) => {
    const p = perShare * Math.pow(1 + g, H) * m;
    return { price: p, return: p / price - 1, growth: g, multiple: m };
  };
  const bull = mk(gBull, mBull);
  const base = mk(gBase, mBase);
  const bear = mk(gBear, mBear);
  const probabilities = SCENARIO_PROBABILITIES;
  const expectedReturn = probabilities.bull * bull.return + probabilities.base * base.return + probabilities.bear * bear.return;

  const label = val.historyMultiple === "pe" ? "P/E" : "price-to-sales";
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  assumptions.push(
    `Method: ${label} × projected ${val.historyMultiple === "pe" ? "earnings" : "sales"} per share, 12 months ahead`,
    `${val.historyMultiple === "pe" ? "Earnings" : "Sales"} grow in line with revenue: base ${pct(gBase)}/yr (blend of last year and 3-year average), bull ${pct(gBull)}, bear ${pct(gBear)}`,
    `Multiple today ${current.toFixed(1)}×. Base ${mBase.toFixed(1)}× (a quarter of the way toward ${anchor.toFixed(1)}×, the lower of its 2-year median ${p50.toFixed(1)}× and the sector median${sectorMedian ? ` ${sectorMedian.toFixed(1)}×` : ""}); bull ${mBull.toFixed(1)}× (re-rating capped at +25%); bear ${mBear.toFixed(1)}× (at least a 20% de-rating)`,
    `Probabilities ${probabilities.bull * 100}/${probabilities.base * 100}/${probabilities.bear * 100} (bull/base/bear) are model assumptions, not measured odds`,
    "Margins assumed stable; dividends and currency moves not included",
  );
  if (base.return > 0.4)
    assumptions.push(
      `⚠ Large modelled upside: the base case assumes recent revenue growth of ${pct(gBase)} continues for another year. Fast growth rarely persists unchanged; treat this as low confidence.`,
    );

  return {
    available: true,
    method: val.historyMultiple,
    horizonYears: H,
    bull,
    base,
    bear,
    probabilities,
    expectedReturn,
    assumptions,
  };
}

/** z-score of the 90th percentile of a normal distribution. */
export const Z90 = 1.2815515655446004;

/**
 * v2: the expected 12-month total return is
 *   (1 + faded growth) × (base multiple / today's multiple) − 1 + dividend yield.
 * Growth fades halfway toward a long-run 5% (one year of sales growth predicts
 * the next only weakly), and blends in EPS growth when valuing on P/E. Bear
 * and bull are the 10th and 90th percentiles (base the 50th) of a lognormal
 * whose average is the expected return, scaled to the stock's own volatility:
 * most of a stock's 12-month
 * range comes from price moves, not from revenue wobble. The back-test checks
 * whether about 10% of outcomes really fall outside each end.
 */
export function buildScenariosV2(price: number, fp: FundamentalProfile | null, val: ValuationProfile | null, opts: ScenarioOptions = {}): Scenarios {
  const H = 1;
  const P = SCENARIO_V2;
  const assumptions: string[] = [];
  if (!fp || !val || !val.history || !val.historyMultiple) {
    return { available: false, reason: "Not enough valuation history or earnings data to model scenarios", horizonYears: H, assumptions };
  }
  const isPe = val.historyMultiple === "pe";
  const current = isPe ? val.pe : val.ps;
  const g1 = fp.revenueGrowthYoY;
  const g3 = fp.revenueCagr3y;
  if (!current || (g1 == null && g3 == null) || !(price > 0)) {
    return { available: false, reason: "Missing current multiple or revenue growth history", horizonYears: H, assumptions };
  }

  const revG = clamp(g3 != null && g1 != null ? 0.5 * g3 + 0.5 * g1 : (g3 ?? g1)!, -0.3, 0.6);
  const useEps = isPe && fp.epsGrowth != null;
  const g0 = useEps ? (1 - P.epsShare) * revG + P.epsShare * clamp(fp.epsGrowth!, -0.5, 0.6) : revG;
  const g = clamp(P.longRunGrowth + P.growthPersistence * (g0 - P.longRunGrowth), -0.2, 0.3);

  const { p50 } = val.history;
  const sectorMedian = isPe ? val.sectorMedianPe : val.sectorMedianPs;
  // Neutral anchor: valuations revert toward the midpoint of own history and sector, not systematically
  // toward the lower of the two (v1's rule marked nearly every stock down and under-predicted returns).
  const anchor = sectorMedian ? (p50 + sectorMedian) / 2 : p50;
  const mBase = current + 0.25 * (anchor - current);
  const dy = clamp(val.dividendYield ?? 0, 0, 0.08);

  // The fundamental estimate is the expected (average) return. The lognormal range is centred so its
  // average equals that estimate: volatility widens the range but never raises the expected return.
  const estimate = clamp((1 + g) * (mBase / current) - 1 + dy, -0.6, 1.5);
  const vol = Math.max(opts.vol ?? 0.3, P.minVol);
  const sigma = (opts.width ?? P.width) * vol;
  const lnMed = Math.log(1 + estimate) - (sigma * sigma) / 2;
  const ret = { bear: Math.exp(lnMed - Z90 * sigma) - 1, base: Math.exp(lnMed) - 1, bull: Math.exp(lnMed + Z90 * sigma) - 1 };

  // Story behind each case: the growth assumed, and the multiple that (with that growth) gives the case's price.
  const spread = Math.max(0.05, fp.growthVolatility ?? 0.05);
  const perShare = price / current;
  const mk = (r: number, growth: number) => {
    const p = price * (1 + r - dy);
    return { price: p, return: r, growth, multiple: Math.max(0, p / (perShare * (1 + growth))) };
  };
  const bull = mk(ret.bull, clamp(g + spread, -0.1, 0.4));
  const base = mk(ret.base, g);
  const bear = mk(ret.bear, clamp(g - Math.max(0.07, spread), -0.3, 0.25));
  const expectedReturn = estimate;

  const label = isPe ? "P/E" : "price-to-sales";
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  assumptions.push(
    `Expected return ${pct(estimate)}: ${label} × projected ${isPe ? "earnings" : "sales"} per share 12 months ahead, plus dividends`,
    `Growth ${pct(g)}: ${useEps ? "revenue and earnings-per-share growth" : "recent revenue growth"} (${pct(g0)}) faded halfway toward a long-run ${pct(P.longRunGrowth)}, because a year of fast or slow growth rarely repeats unchanged`,
    `Multiple today ${current.toFixed(1)}×, base ${mBase.toFixed(1)}× (a quarter of the way toward ${anchor.toFixed(1)}×, ${sectorMedian ? `midway between its 2-year median ${p50.toFixed(1)}× and the sector median ${sectorMedian.toFixed(1)}×` : `its 2-year median`})`,
    val.dividendYield == null ? "Dividend unknown (no recent cash-flow statement): none assumed" : dy > 0 ? `Dividends add ${pct(dy)} (last year's payout ÷ market value)` : "No dividend paid last year",
    `Bear, base and bull are the 10%, 50% and 90% outcomes of a range sized to the stock's own volatility (${pct(vol)} a year): roughly 1 in 10 outcomes should land below bear and 1 in 10 above bull. The range is centred on the expected return; higher volatility widens it but doesn't raise the expectation`,
    "Market-wide moves aren't forecast: in a strong or weak year for the whole market, outcomes shift together",
    "Margins assumed stable; currency moves not included",
  );
  if (estimate > 0.4) assumptions.push(`⚠ Large modelled upside (${pct(estimate)} expected). Treat this as low confidence.`);

  return { available: true, method: val.historyMultiple, horizonYears: H, bull, base, bear, expectedReturn, assumptions };
}
