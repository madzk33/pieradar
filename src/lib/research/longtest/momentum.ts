/**
 * One pre-registered strategy, tested once on the closed 2012–2024 window:
 * a diversified momentum portfolio modelled on the S&P 500 Momentum Index.
 *
 * RULES and PASS_MARK were fixed on 2026-12-14 before the first run on that
 * window. Don't tune them to its result: a second try on the same years
 * proves nothing. (Not a blind test: momentum funds were already known to
 * have done well in part of the window.)
 *
 * The live Allocate page uses the same functions, through the twice-yearly
 * review in scripts/momentum-review.mts.
 */
import { annualise, quantile, ret, stats, yearsBetween, type BacktestData, type SeriesStats } from "../backtest";
import { Book } from "../engine/book";
import { blockBootstrap, prng, type BootstrapCi } from "../engine/stats";

export const RULES = {
  /** Stocks held. */
  holdings: 50,
  /** A holding is kept until it ranks below this (the index's own cut is the top 100). */
  keepUntilRank: 100,
  /** Momentum: return over 12 months ending one month ago, divided by daily volatility over the same days. */
  lookbackDays: 252,
  skipDays: 21,
  /** z-scores are limited to ±3; weight = market value × score, score = 1+z (z ≥ 0) or 1/(1−z). */
  zLimit: 3,
  maxWeight: 0.09,
  /** Month-ends traded: March and September (plus the first month, to get invested). */
  months: ["03", "09"],
  /** One-way trading cost, as in every other test. */
  costRate: 0.002,
  /** Market values older than this aren't used (days). */
  maxMarketCapAgeDays: 45,
} as const;

export const PASS_MARK = {
  beatsSp500InBothHalves: true,
  minShareOfRandomBeaten: 0.9,
} as const;

/** Second share classes of a company already in the index: its market value must not count twice. */
const SECOND_CLASS: Record<string, string> = { GOOG: "GOOGL", FOX: "FOXA", NWS: "NWSA", UA: "UAA" };

export interface Candidate {
  id: string;
  momentum: number;
  marketCap: number;
}

/** Risk-adjusted 12-month momentum from daily closes up to the decision day; null without enough history. */
export function riskAdjustedMomentum(closes: number[], lookback: number = RULES.lookbackDays, skip: number = RULES.skipDays): number | null {
  const end = closes.length - 1 - skip;
  const start = end - lookback;
  if (start < 0) return null;
  const rs: number[] = [];
  for (let i = start + 1; i <= end; i++) rs.push(closes[i] / closes[i - 1] - 1);
  const m = rs.reduce((a, b) => a + b, 0) / rs.length;
  const sd = Math.sqrt(rs.reduce((a, x) => a + (x - m) ** 2, 0) / (rs.length - 1));
  return sd > 0 ? (closes[end] / closes[start] - 1) / sd : null;
}

/** Holdings kept while they rank inside the buffer, then the best-ranked newcomers up to the target count. */
export function selectWithBuffer(ranked: string[], held: Set<string>, n: number = RULES.holdings, keep: number = RULES.keepUntilRank): string[] {
  const kept = ranked.slice(0, keep).filter((id) => held.has(id)).slice(0, n);
  const chosen = new Set(kept);
  for (const id of ranked) {
    if (chosen.size >= n) break;
    chosen.add(id);
  }
  return [...chosen];
}

/** Scale to 100% with no weight above `cap`; the excess is spread over the rest. */
export function cappedWeights(raw: Map<string, number>, cap: number = RULES.maxWeight): Map<string, number> {
  const limit = Math.max(cap, 1 / raw.size);
  const out = new Map<string, number>();
  let free = [...raw];
  let budget = 1;
  while (free.length) {
    const total = free.reduce((a, [, v]) => a + v, 0);
    const over = free.filter(([, v]) => (v / total) * budget > limit + 1e-12);
    if (!over.length) {
      for (const [id, v] of free) out.set(id, (v / total) * budget);
      break;
    }
    for (const [id] of over) out.set(id, limit);
    budget -= limit * over.length;
    free = free.filter(([id]) => !out.has(id));
  }
  return out;
}

/** Momentum score from its z-score across all candidates (S&P's published formula). */
export function momentumScores(xs: Candidate[]): Map<string, number> {
  const m = xs.reduce((a, x) => a + x.momentum, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x.momentum - m) ** 2, 0) / Math.max(xs.length - 1, 1)) || 1;
  return new Map(
    xs.map((x) => {
      const z = Math.max(-RULES.zLimit, Math.min(RULES.zLimit, (x.momentum - m) / sd));
      return [x.id, z >= 0 ? 1 + z : 1 / (1 - z)];
    }),
  );
}

/** Stocks that can be ranked on day `t`, strongest momentum first, from what was known then. */
export function candidatesAt(data: BacktestData, t: string): Candidate[] {
  const members = data.membersAt!(t);
  const out: Candidate[] = [];
  for (const id of members) {
    if (SECOND_CLASS[id] && members.has(SECOND_CLASS[id])) continue;
    const s = data.series.get(id)!;
    let last = -1;
    for (let lo = 0, hi = s.days.length - 1; lo <= hi; ) {
      const mid = (lo + hi) >> 1;
      if (s.days[mid] <= t) {
        last = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (last < 0 || (Date.parse(t) - Date.parse(s.days[last])) / 86_400_000 > 7) continue;
    const momentum = riskAdjustedMomentum(s.closes.slice(0, last + 1));
    const cap = data.funds.get(id)?.get("trailingMarketCap")?.filter((p) => p.asOf <= t).at(-1);
    if (momentum == null || !cap || (Date.parse(t) - Date.parse(cap.asOf)) / 86_400_000 > RULES.maxMarketCapAgeDays) continue;
    out.push({ id, momentum, marketCap: cap.value });
  }
  return out.sort((a, b) => b.momentum - a.momentum);
}

/** Weights for a set of picks: market value × momentum score, capped. */
export function targetWeights(xs: Candidate[], picks: Set<string>): Map<string, number> {
  const score = momentumScores(xs);
  return cappedWeights(new Map(xs.filter((x) => picks.has(x.id)).map((x) => [x.id, x.marketCap * score.get(x.id)!])));
}

export interface MomentumResult {
  rules: typeof RULES;
  passMark: typeof PASS_MARK;
  window: { start: string; end: string; months: number; split: string };
  strategy: SeriesStats;
  sp500: SeriesStats;
  /** Every candidate weighted by market value on the same dates: the same coverage gaps, no stock picking. */
  sizeWeighted: SeriesStats;
  equalWeighted: SeriesStats;
  halves: { strategy: [number, number]; sp500: [number, number] };
  vsSp500: BootstrapCi | null;
  vsSizeWeighted: BootstrapCi | null;
  random: { paths: number; p5: number; p50: number; p95: number; beaten: number };
  /** Both sides of every trade, as a share of the portfolio per year. */
  turnoverPerYear: number;
  rebalances: { date: string; candidates: number; replaced: number; top: [string, number][] }[];
  passed: boolean;
}

export function runMomentum(data: BacktestData, window: { start: string; end: string }, randomPaths = 1000): MomentumResult {
  const spx = data.benches.get("^GSPC")!;
  const spxTr = data.benches.get("^SP500TR");
  const dates = spx.days.filter((d, i) => spx.days[i + 1] && spx.days[i + 1].slice(0, 7) !== d.slice(0, 7) && d >= window.start && d <= window.end);
  const n = dates.length - 1;
  const years = yearsBetween(dates[0], dates[n]);

  const months = Array.from({ length: n }, (_, k) => {
    const trades = k === 0 || (RULES.months as readonly string[]).includes(dates[k].slice(5, 7));
    const memo = new Map<string, number>();
    const r = (id: string) => {
      let v = memo.get(id);
      if (v == null) memo.set(id, (v = ret(data.series.get(id), dates[k], dates[k + 1]) ?? 0));
      return v;
    };
    return { candidates: trades ? candidatesAt(data, dates[k]) : null, r };
  });

  /** Run one portfolio: `target` is asked for new weights on trading dates only. */
  const run = (target: (xs: Candidate[], k: number) => Map<string, number>) => {
    const book = new Book(RULES.costRate);
    const rets: number[] = [];
    let turnover = 0;
    months.forEach(({ candidates, r }, k) => {
      const s = candidates ? book.step(target(candidates, k), r) : book.hold(r);
      rets.push(s.ret);
      turnover += s.turnover;
    });
    return { rets, turnover };
  };
  const bySize = (xs: Candidate[]) => cappedWeights(new Map(xs.map((x) => [x.id, x.marketCap])));

  const rebalances: MomentumResult["rebalances"] = [];
  const replacedAt = new Map<number, number>();
  let held = new Set<string>();
  const strategy = run((xs, k) => {
    const picks = new Set(selectWithBuffer(xs.map((x) => x.id), held));
    const w = targetWeights(xs, picks);
    const replaced = [...picks].filter((id) => !held.has(id)).length;
    replacedAt.set(k, replaced);
    rebalances.push({ date: dates[k], candidates: xs.length, replaced, top: [...w].sort((a, b) => b[1] - a[1]).slice(0, 5) });
    held = picks;
    return w;
  });

  // Random portfolios: same dates, same number of stocks, as many replaced each time, weighted by size.
  const rnd = prng(20261214);
  const cagrs: number[] = [];
  for (let p = 0; p < randomPaths; p++) {
    let own: string[] = [];
    const { rets } = run((xs, k) => {
      const byId = new Map(xs.map((x) => [x.id, x]));
      const stay = own.filter((id) => byId.has(id));
      while (stay.length > RULES.holdings - replacedAt.get(k)!) stay.splice(Math.floor(rnd() * stay.length), 1);
      const chosen = new Set(stay);
      const before = new Set(own);
      const pool = xs.filter((x) => !before.has(x.id));
      while (chosen.size < Math.min(RULES.holdings, xs.length)) chosen.add(pool[Math.floor(rnd() * pool.length)].id);
      own = [...chosen];
      return bySize(own.map((id) => byId.get(id)!));
    });
    cagrs.push(annualise(rets, years));
  }
  cagrs.sort((a, b) => a - b);

  const size = run(bySize);
  const even = run((xs) => new Map(xs.map((x) => [x.id, 1 / xs.length])));
  const index = months.map((_, k) => ret(spxTr, dates[k], dates[k + 1]) ?? ret(spx, dates[k], dates[k + 1]) ?? 0);
  const h = Math.floor(n / 2);
  const halves = (xs: number[]): [number, number] => [annualise(xs.slice(0, h), yearsBetween(dates[0], dates[h])), annualise(xs.slice(h), yearsBetween(dates[h], dates[n]))];
  const series = (label: string, xs: number[]) => stats(label, xs.map((x, k) => ({ date: dates[k + 1], ret: x })), years, index);
  const s = series("Momentum, 50 stocks", strategy.rets);
  const beaten = cagrs.filter((c) => c < s.cagr).length / Math.max(cagrs.length, 1);
  const [hs, hi] = [halves(strategy.rets), halves(index)];
  return {
    rules: RULES,
    passMark: PASS_MARK,
    window: { start: dates[0], end: dates[n], months: n, split: dates[h] },
    strategy: s,
    sp500: series("S&P 500 (total return)", index),
    sizeWeighted: series("Every candidate, weighted by size", size.rets),
    equalWeighted: series("Every candidate equally", even.rets),
    halves: { strategy: hs, sp500: hi },
    vsSp500: blockBootstrap(strategy.rets.map((x, k) => x - index[k])),
    vsSizeWeighted: blockBootstrap(strategy.rets.map((x, k) => x - size.rets[k])),
    random: { paths: randomPaths, p5: quantile(cagrs, 0.05), p50: quantile(cagrs, 0.5), p95: quantile(cagrs, 0.95), beaten },
    turnoverPerYear: strategy.turnover / years,
    rebalances,
    passed: hs[0] > hi[0] && hs[1] > hi[1] && beaten >= PASS_MARK.minShareOfRandomBeaten,
  };
}
