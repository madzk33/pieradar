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
import { SCENARIO_PROBABILITIES } from "./config";
import type { FundamentalProfile, Scenarios, ValuationProfile } from "./types";

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function buildScenarios(price: number, fp: FundamentalProfile | null, val: ValuationProfile | null, horizonYears: number): Scenarios {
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
