/**
 * Point-in-time views of the data for back-testing: what the engine could
 * have known on a past date, so results aren't flattered by look-ahead.
 *
 *  - Annual statements: only fiscal years that ended ≥ 120 days before the
 *    date (companies typically publish 1–3 months after year end).
 *  - Trailing-12-month figures: periods that ended ≥ 75 days before.
 *  - Valuation measures (P/E, P/S, market value…): the provider's snapshots
 *    are computed on their own (irregular) dates from figures already public
 *    then, so the latest one at least a week old is used, rolled forward to
 *    the date with the stock's own price change. The rolled point keeps the
 *    date it became usable (not the evaluation date), so its age is honest.
 *  - Figures with a filing date (SEC filings) are usable from the next day:
 *    many are filed after the close.
 */
import type { FundamentalSeries, PriceSeries } from "../data/store";

const DAY = 86_400_000;
export const VALUATION_LAG_DAYS = 7;

const VALUATION_METRICS = new Set([
  "trailingMarketCap",
  "trailingEnterpriseValue",
  "trailingPeRatio",
  "trailingForwardPeRatio",
  "trailingPsRatio",
  "trailingPbRatio",
  "trailingEnterprisesValueEBITDARatio",
]);

function lowerBound(days: string[], day: string): number {
  let lo = 0;
  let hi = days.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (days[mid] <= day) lo = mid + 1;
    else hi = mid;
  }
  return lo; // number of days ≤ day
}

/** Prices up to and including `day`. */
export function truncateSeries(s: PriceSeries | undefined, day: string): PriceSeries | undefined {
  if (!s) return undefined;
  const n = lowerBound(s.days, day);
  if (n === 0) return undefined;
  return { days: s.days.slice(0, n), closes: s.closes.slice(0, n), volumes: s.volumes.slice(0, n) };
}

/** Close on or before `day`. */
export function closeAt(s: PriceSeries | undefined, day: string): number | null {
  if (!s) return null;
  const n = lowerBound(s.days, day);
  return n > 0 ? s.closes[n - 1] : null;
}

export function pointInTimeFundamentals(f: FundamentalSeries | undefined, asOf: Date, prices: PriceSeries | undefined): FundamentalSeries | undefined {
  if (!f) return undefined;
  const day = asOf.toISOString().slice(0, 10);
  const cut = (days: number) => new Date(asOf.getTime() - days * DAY).toISOString().slice(0, 10);
  const annualCut = cut(120);
  const trailingCut = cut(75);
  const valuationCut = cut(VALUATION_LAG_DAYS);
  const priceNow = closeAt(prices, day);
  const out: FundamentalSeries = new Map();
  for (const [metric, pts] of f) {
    if (pts.some((p) => p.filed)) {
      // Filing dates known (SEC filings): usable from the day after filing, no lag guess. Valuations are
      // computed at that day's close from figures already filed, so they are usable the same day.
      const sameDay = VALUATION_METRICS.has(metric);
      const filed = pts.filter((p) => (sameDay ? (p.filed ?? p.asOf) <= day : (p.filed ?? p.asOf) < day));
      // A restated period appears once per version: keep the latest one known by then.
      const known = [...new Map(filed.map((p) => [p.asOf, p])).values()];
      const last = known[known.length - 1];
      if (sameDay && last) {
        const priceThen = closeAt(prices, last.asOf);
        if (priceNow && priceThen) known[known.length - 1] = { ...last, value: last.value * (priceNow / priceThen) };
      }
      out.set(metric, known);
    } else if (metric.startsWith("annual")) {
      out.set(metric, pts.filter((p) => p.asOf <= annualCut));
    } else if (VALUATION_METRICS.has(metric)) {
      const known = pts.filter((p) => p.asOf <= valuationCut);
      const last = known[known.length - 1];
      const priceThen = last ? closeAt(prices, last.asOf) : null;
      if (last && priceNow && priceThen) {
        // Roll the latest snapshot forward with the price move, dated when it became usable.
        const usable = new Date(Date.parse(last.asOf) + VALUATION_LAG_DAYS * DAY).toISOString().slice(0, 10);
        known[known.length - 1] = { asOf: usable < day ? usable : day, value: last.value * (priceNow / priceThen), currency: last.currency };
      }
      out.set(metric, known);
    } else {
      out.set(metric, pts.filter((p) => p.asOf <= trailingCut));
    }
  }
  return out;
}
