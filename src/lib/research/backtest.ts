/**
 * Walk-forward back-test of the research engine.
 *
 * At each month-end the engine's scoring and qualification rules (the shared
 * pipeline in engine/evaluate.ts, the same code live runs use) are applied to
 * point-in-time data, the allocator sizes positions, and the following
 * month's real returns are measured after costs. Differences from a live run:
 * one strategy at a time (no combined sleeves) and month-end closes instead
 * of live quotes.
 * Nothing is tuned on these results: weights and thresholds come from the
 * versioned config.
 *
 * Compared against: the S&P 500, a world index, an equal-weight portfolio of
 * every eligible stock, random portfolios of the same size, and the same
 * picks sized equally or by inverse volatility (to isolate the allocator).
 * Every portfolio built from stocks pays the same trading costs, computed
 * from what actually has to be traded (holdings drift with prices between
 * rebalances). Indices pay none.
 */
import { DEFAULT_MAX_HOLDINGS, RISK_PROFILES, THRESHOLDS, CONFIG_VERSION, type RiskTolerance } from "./engine/config";
import { analyseUniverse, scoreAndQualify, withScenarios } from "./engine/evaluate";
import { covariance } from "./engine/covariance";
import { allocate } from "./engine/allocate";
import { closeAt, pointInTimeFundamentals, truncateSeries } from "./engine/pit";
import { Book } from "./engine/book";
import { loadCurrencies, loadFundamentals, loadPriceSeries, syncResearchPrices, type PriceSeries } from "./data/store";
import { yahooFx } from "./data/yahoo";
import { BENCHMARKS, DEFAULT_CURRENCY, UNIVERSE, UNIVERSE_VERSION } from "./universe";
import type { DipClass, Mode } from "./engine/types";

export interface BacktestParams {
  start: string; // first rebalance on/after this date
  modes: Mode[];
  risk: RiskTolerance;
  /** One-way cost per unit traded: FX fee (0.15% on non-base currencies) + spread. */
  costRate: number;
  randomPaths: number;
}

export interface SeriesStats {
  label: string;
  monthly: { date: string; ret: number }[];
  totalReturn: number;
  cagr: number;
  vol: number;
  ratio: number | null;
  maxDrawdown: number;
  beatBenchmarkMonths?: number;
}

export interface ModeResult {
  asAllocated: SeriesStats; // includes uninvested cash at 0%
  fullyInvested: SeriesStats; // same picks, allocator weights scaled to 100%
  equalWeightPicks: SeriesStats;
  inverseVolPicks: SeriesStats;
  avgHoldings: number;
  /** Stocks held most often, with the share of months held and average weight. */
  mostHeld: { id: string; name: string; sector: string; months: number; avgWeight: number }[];
  /** Average weight by sector across the window. */
  sectorWeights: { sector: string; weight: number }[];
  /** Annualised return in each half of the window vs the equal-weight universe: does the result hold up in both? */
  halves: { split: string; engine: [number, number]; universe: [number, number] };
  avgInvested: number;
  avgTurnover: number;
  monthsWithoutPicks: number;
  random: { paths: number; p5: number; p25: number; p50: number; p75: number; p95: number; percentileOfStrategy: number };
}

export interface DipStats {
  class: DipClass;
  n3m: number;
  avg3m: number | null;
  excess3m: number | null;
  hit3m: number | null;
  n6m: number;
  avg6m: number | null;
  excess6m: number | null;
  hit6m: number | null;
}

export interface BacktestResult {
  configVersion: string;
  universeVersion: string;
  generatedAt: string;
  params: BacktestParams;
  window: { start: string; end: string; months: number };
  modes: Partial<Record<Mode, ModeResult>>;
  baselines: { sp500: SeriesStats; world: SeriesStats | null; equalWeightUniverse: SeriesStats };
  dip: DipStats[];
  assumptions: string[];
  limitations: string[];
}

const WORLD = "URTH"; // iShares MSCI World (US-listed)
const SPX_TR = "^SP500TR"; // S&P 500 total return (dividends reinvested)
const BACKTEST_MAX_VALUATION_AGE_DAYS = 400;

const YEAR_MS = 365.25 * 86_400_000;
const yearsBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / YEAR_MS;
const growth = (xs: number[]) => xs.reduce((a, x) => a * (1 + x), 1);
/** Annualised return of a run of period returns spanning `years`. */
const annualise = (xs: number[], years: number) => (xs.length && years > 0 ? Math.pow(growth(xs), 1 / years) - 1 : 0);

function stats(label: string, monthly: { date: string; ret: number }[], years: number, bench?: number[]): SeriesStats {
  let nav = 1;
  let peak = 1;
  let mdd = 0;
  for (const m of monthly) {
    nav *= 1 + m.ret;
    peak = Math.max(peak, nav);
    mdd = Math.min(mdd, nav / peak - 1);
  }
  const n = monthly.length;
  const mean = monthly.reduce((a, m) => a + m.ret, 0) / Math.max(n, 1);
  const sd = n > 1 ? Math.sqrt(monthly.reduce((a, m) => a + (m.ret - mean) ** 2, 0) / (n - 1)) : 0;
  const cagr = n && years > 0 ? Math.pow(nav, 1 / years) - 1 : 0;
  const vol = sd * Math.sqrt(n / Math.max(years, 1e-9));
  return {
    label,
    monthly,
    totalReturn: nav - 1,
    cagr,
    vol,
    ratio: vol > 0 ? cagr / vol : null,
    maxDrawdown: mdd,
    beatBenchmarkMonths: bench ? monthly.filter((m, i) => m.ret > bench[i]).length : undefined,
  };
}

/** Deterministic PRNG for reproducible random baselines. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const equal = (ids: string[]) => new Map(ids.map((id) => [id, 1 / ids.length]));

const quantile = (sorted: number[], q: number) => {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

const ret = (s: PriceSeries | undefined, from: string, to: string) => {
  const a = closeAt(s, from);
  const b = closeAt(s, to);
  return a && b ? b / a - 1 : null;
};

export async function runBacktest(params: BacktestParams, log: (msg: string) => void = () => {}): Promise<BacktestResult> {
  const universe = UNIVERSE.filter((u) => u.kind === "stock");
  const ids = universe.map((u) => u.id);
  const benchIds = [...new Set([...universe.map((u) => BENCHMARKS[u.market]), "^GSPC", SPX_TR, WORLD])];

  log("Updating price data…");
  await syncResearchPrices([...ids, ...benchIds]);
  const [series, benches, funds, currencies] = await Promise.all([
    loadPriceSeries(ids, "2000-01-01"),
    loadPriceSeries(benchIds, "2000-01-01"),
    loadFundamentals(ids),
    loadCurrencies(ids),
  ]);

  // FX for size/liquidity floors (today's rates — a documented approximation).
  const ccys = new Set<string>(["USD"]);
  for (const c of currencies.values()) ccys.add(c);
  for (const f of funds.values()) for (const pts of f.values()) for (const p of pts.slice(-1)) if (p.currency) ccys.add(p.currency);
  const toUsd: Record<string, number> = {};
  for (const c of ccys) {
    try {
      toUsd[c] = await yahooFx(c, "USD");
    } catch {
      /* unknown currency → instrument treated as having no FX */
    }
  }
  const convert = (v: number, from: string | null, to: string) => {
    if (!from) return null;
    if (from === to) return v;
    const a = toUsd[from];
    const b = to === "USD" ? 1 : toUsd[to];
    return a != null && b != null ? (v * a) / b : null;
  };

  // Month-end trading days (US calendar).
  const spx = benches.get("^GSPC")!;
  const spxTr = benches.get(SPX_TR);
  const monthEnds: string[] = [];
  spx.days.forEach((d, i) => {
    const next = spx.days[i + 1];
    if (next && next.slice(0, 7) !== d.slice(0, 7)) monthEnds.push(d);
  });
  // The current month is incomplete: keep it as a final period only if it's at least three weeks long.
  const lastDay = spx.days[spx.days.length - 1];
  if (monthEnds.length && yearsBetween(monthEnds[monthEnds.length - 1], lastDay) * 365.25 >= 21) monthEnds.push(lastDay);
  const dates = monthEnds.filter((d) => d >= params.start);
  const rebalances = dates.slice(0, -1);
  if (rebalances.length < 2) throw new Error(`Not enough history after ${params.start} for a back-test (need at least two monthly periods)`);
  const years = yearsBetween(dates[0], dates[dates.length - 1]);
  log(`Back-testing ${rebalances.length} monthly rebalances from ${rebalances[0]} to ${dates[dates.length - 1]}`);

  const profile = RISK_PROFILES[params.risk];
  type ModeState = {
    alloc: number[];
    inv: number[];
    ew: number[];
    iv: number[];
    holdings: number[];
    invested: number[];
    turnover: number[];
    picks: number[];
    books: { alloc: Book; inv: Book; ew: Book; iv: Book };
    empty: number;
  };
  const perMode = new Map<Mode, ModeState>();
  const book = () => new Book(params.costRate);
  for (const m of params.modes)
    perMode.set(m, { alloc: [], inv: [], ew: [], iv: [], holdings: [], invested: [], turnover: [], picks: [], books: { alloc: book(), inv: book(), ew: book(), iv: book() }, empty: 0 });
  const ewUniverseBook = book();
  const heldCount = new Map<Mode, Map<string, { months: number; weight: number }>>(params.modes.map((m) => [m, new Map()]));
  const sectorSum = new Map<Mode, Map<string, number>>(params.modes.map((m) => [m, new Map()]));
  const sectorOf = new Map(universe.map((u) => [u.id, u.sector]));
  const nameOf = new Map(universe.map((u) => [u.id, u.name]));
  const ewUniverse: number[] = [];
  const spxRet: number[] = [];
  const worldRet: number[] = [];
  const eligibleByMonth: string[][] = [];
  const dipObs: { class: DipClass; r3: number | null; r6: number | null; u3: number | null; u6: number | null }[] = [];

  for (let k = 0; k < rebalances.length; k++) {
    const t = rebalances[k];
    const tNext = dates[k + 1];
    const asOf = new Date(t + "T23:59:59Z");
    const items = universe.map((u) => {
      const s = truncateSeries(series.get(u.id), t);
      const ccy = currencies.get(u.id) ?? DEFAULT_CURRENCY[u.market];
      const fresh = !!s && (asOf.getTime() - Date.parse(s.days[s.days.length - 1])) / 86_400_000 <= 7;
      return {
        u,
        excludedReasons: [] as string[],
        series: s,
        bench: truncateSeries(benches.get(BENCHMARKS[u.market]), t),
        funds: pointInTimeFundamentals(funds.get(u.id), asOf, series.get(u.id)),
        hasQuote: fresh,
        ccy,
        fxToUsd: toUsd[ccy] ?? null,
        fxToBase: 1,
      };
    });
    // The provider's historical valuation snapshots are sparse (gaps of up to ~11 months), so the
    // live 150-day freshness rule would empty whole months; allow older snapshots rolled forward by price.
    const analysed = analyseUniverse(items, { asOf, convert, maxValuationAgeDays: BACKTEST_MAX_VALUATION_AGE_DAYS });
    const scored = scoreAndQualify(withScenarios(analysed, 1), params.modes, params.risk);
    const eligible = scored.map((x) => x.u.id);
    eligibleByMonth.push(eligible);

    const fwd = new Map<string, number>();
    for (const id of eligible) {
      const r = ret(series.get(id), t, tNext);
      if (r != null) fwd.set(id, r);
    }
    const rFwd = (id: string) => fwd.get(id) ?? 0;
    ewUniverse.push(ewUniverseBook.step(eligible.length ? equal(eligible) : new Map(), rFwd).ret);
    // Total-return index where it has data for the month, the price index otherwise.
    spxRet.push(ret(spxTr, t, tNext) ?? ret(spx, t, tNext) ?? 0);
    worldRet.push(ret(benches.get(WORLD), t, tNext) ?? 0);

    // Dip classifier: forward 3- and 6-month returns vs the equal-weight universe.
    const i3 = dates.indexOf(t) + 3 < dates.length ? dates[dates.indexOf(t) + 3] : null;
    const i6 = dates.indexOf(t) + 6 < dates.length ? dates[dates.indexOf(t) + 6] : null;
    const uni3 = i3 ? eligible.map((id) => ret(series.get(id), t, i3)).filter((x): x is number => x != null) : [];
    const uni6 = i6 ? eligible.map((id) => ret(series.get(id), t, i6)).filter((x): x is number => x != null) : [];
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const u3 = mean(uni3);
    const u6 = mean(uni6);
    for (const x of scored) {
      if (!x.dip) continue;
      dipObs.push({ class: x.dip.class, r3: i3 ? ret(series.get(x.u.id), t, i3) : null, r6: i6 ? ret(series.get(x.u.id), t, i6) : null, u3, u6 });
    }

    for (const m of params.modes) {
      const st = perMode.get(m)!;
      const ranked = scored
        .filter((x) => x.qualification[m]?.qualified)
        .sort((a, b) => (b.scores[m]?.score ?? 0) - (a.scores[m]?.score ?? 0))
        .slice(0, 40);
      const truncated = new Map(ranked.map((x) => [x.u.id, x.series!]));
      const cov = covariance(ranked.map((x) => x.u.id), truncated);
      const outcome = allocate(
        ranked.map((x) => ({ id: x.u.id, sector: x.u.sector, score: x.scores[m]!.score!, price: x.tech!.lastClose, currency: x.ccy, fxToBase: 1 })),
        cov,
        100_000,
        {
          maxPosition: profile.maxPosition,
          maxSector: profile.maxSector,
          maxHoldings: DEFAULT_MAX_HOLDINGS[m],
          minScore: THRESHOLDS[m].minScore,
          clusterCorrelation: 0.8,
          clusterCap: Math.min(profile.maxSector, profile.maxPosition * 1.5),
          fractional: true,
          minOrderBase: 1,
        },
      );
      const w = new Map(outcome.positions.map((p) => [p.id, p.weight]));
      const invested = [...w.values()].reduce((a, b) => a + b, 0);
      const picks = [...w.keys()];
      for (const [id, wt] of w) {
        const h = heldCount.get(m)!.get(id) ?? { months: 0, weight: 0 };
        heldCount.get(m)!.set(id, { months: h.months + 1, weight: h.weight + wt });
        const sec = sectorOf.get(id) ?? "Other";
        sectorSum.get(m)!.set(sec, (sectorSum.get(m)!.get(sec) ?? 0) + wt);
      }

      // Each comparison portfolio holds the same picks and pays costs the same way.
      const full = new Map(picks.map((id) => [id, w.get(id)! / invested]));
      const vols = picks.map((id) => ranked.find((x) => x.u.id === id)!.tech!.volAnnual ?? 0.3);
      const ivw = vols.map((v) => 1 / Math.max(v, 0.05));
      const ivs = ivw.reduce((a, b) => a + b, 0);
      const inverseVol = new Map(picks.map((id, i) => [id, ivw[i] / ivs]));
      const alloc = st.books.alloc.step(w, rFwd);

      st.alloc.push(alloc.ret);
      st.inv.push(st.books.inv.step(picks.length ? full : new Map(), rFwd).ret);
      st.ew.push(st.books.ew.step(picks.length ? equal(picks) : new Map(), rFwd).ret);
      st.iv.push(st.books.iv.step(picks.length ? inverseVol : new Map(), rFwd).ret);
      st.holdings.push(picks.length);
      st.invested.push(invested);
      st.turnover.push(alloc.turnover);
      st.picks.push(picks.length);
      if (!picks.length) st.empty++;
    }
    log(`  ${t}: ${eligible.length} eligible · ${params.modes.map((m) => `${m} ${perMode.get(m)!.holdings.at(-1)}`).join(" · ")}`);
  }

  const months = rebalances.map((d, i) => ({ date: dates[i + 1], d }));
  const series_ = (xs: number[]) => months.map((m, i) => ({ date: m.date, ret: xs[i] }));
  const fwdRet = (k: number) => (id: string) => ret(series.get(id), rebalances[k], dates[k + 1]) ?? 0;

  const modes: Partial<Record<Mode, ModeResult>> = {};
  for (const m of params.modes) {
    const st = perMode.get(m)!;
    // Random baseline: each month, the same number of holdings picked at random from the eligible set,
    // equal weight, paying costs on what actually changes (like the engine).
    const rnd = prng(20261204);
    const cagrs: number[] = [];
    for (let pth = 0; pth < params.randomPaths; pth++) {
      const b = book();
      const rets: number[] = [];
      for (let k = 0; k < rebalances.length; k++) {
        const pool = eligibleByMonth[k];
        const n = Math.min(st.picks[k], pool.length);
        const chosen = new Set<string>();
        while (chosen.size < n) chosen.add(pool[Math.floor(rnd() * pool.length)]);
        rets.push(b.step(n ? equal([...chosen]) : new Map(), fwdRet(k)).ret);
      }
      cagrs.push(annualise(rets, years));
    }
    cagrs.sort((a, b) => a - b);
    const inv = stats("Engine picks, fully invested", series_(st.inv), years, spxRet);
    modes[m] = {
      asAllocated: stats("Engine allocation (cash held when nothing qualifies)", series_(st.alloc), years, spxRet),
      fullyInvested: inv,
      equalWeightPicks: stats("Same picks, equal weight", series_(st.ew), years, spxRet),
      inverseVolPicks: stats("Same picks, inverse-volatility weight", series_(st.iv), years, spxRet),
      avgHoldings: st.holdings.reduce((a, b) => a + b, 0) / Math.max(st.holdings.length, 1),
      mostHeld: [...heldCount.get(m)!]
        .map(([id, h]) => ({ id, name: nameOf.get(id) ?? id, sector: sectorOf.get(id) ?? "Other", months: h.months, avgWeight: h.weight / rebalances.length }))
        .sort((a, b) => b.avgWeight - a.avgWeight)
        .slice(0, 12),
      halves: (() => {
        const h = Math.floor(st.inv.length / 2);
        const split = dates[h];
        const y1 = yearsBetween(dates[0], split);
        const y2 = yearsBetween(split, dates[dates.length - 1]);
        return {
          split,
          engine: [annualise(st.inv.slice(0, h), y1), annualise(st.inv.slice(h), y2)] as [number, number],
          universe: [annualise(ewUniverse.slice(0, h), y1), annualise(ewUniverse.slice(h), y2)] as [number, number],
        };
      })(),
      sectorWeights: [...sectorSum.get(m)!].map(([sector, v]) => ({ sector, weight: v / rebalances.length })).sort((a, b) => b.weight - a.weight),
      avgInvested: st.invested.reduce((a, b) => a + b, 0) / Math.max(st.invested.length, 1),
      avgTurnover: st.turnover.reduce((a, b) => a + b, 0) / Math.max(st.turnover.length, 1),
      monthsWithoutPicks: st.empty,
      random: {
        paths: params.randomPaths,
        p5: quantile(cagrs, 0.05),
        p25: quantile(cagrs, 0.25),
        p50: quantile(cagrs, 0.5),
        p75: quantile(cagrs, 0.75),
        p95: quantile(cagrs, 0.95),
        percentileOfStrategy: cagrs.filter((c) => c < inv.cagr).length / Math.max(cagrs.length, 1),
      },
    };
  }

  const classes: DipClass[] = ["quality_dip", "deep_dip", "value_trap", "not_a_dip"];
  const dip: DipStats[] = classes.map((c) => {
    const obs = dipObs.filter((o) => o.class === c);
    const o3 = obs.filter((o) => o.r3 != null && o.u3 != null);
    const o6 = obs.filter((o) => o.r6 != null && o.u6 != null);
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    return {
      class: c,
      n3m: o3.length,
      avg3m: avg(o3.map((o) => o.r3!)),
      excess3m: avg(o3.map((o) => o.r3! - o.u3!)),
      hit3m: o3.length ? o3.filter((o) => o.r3! > o.u3!).length / o3.length : null,
      n6m: o6.length,
      avg6m: avg(o6.map((o) => o.r6!)),
      excess6m: avg(o6.map((o) => o.r6! - o.u6!)),
      hit6m: o6.length ? o6.filter((o) => o.r6! > o.u6!).length / o6.length : null,
    };
  });

  return {
    configVersion: CONFIG_VERSION,
    universeVersion: UNIVERSE_VERSION,
    generatedAt: new Date().toISOString(),
    params,
    window: { start: rebalances[0], end: dates[dates.length - 1], months: rebalances.length },
    modes,
    baselines: {
      sp500: stats(spxTr ? "S&P 500 (total return)" : "S&P 500 (price index)", series_(spxRet), years),
      world: benches.get(WORLD) ? stats("MSCI World (URTH)", series_(worldRet), years) : null,
      equalWeightUniverse: stats("Equal weight, every eligible stock (after costs)", series_(ewUniverse), years, spxRet),
    },
    dip,
    assumptions: [
      "Monthly rebalancing at month-end closes; positions held one month. Returns are annualised over the real elapsed time.",
      `Costs: ${(params.costRate * 100).toFixed(2)}% of each amount bought or sold (FX fee + spread), charged the same way to the engine, the same-picks comparisons, the equal-weight universe and the random portfolios. Trades are measured against holdings as they drifted with prices since the last rebalance.`,
      `Risk setting "${params.risk}" with default limits; the engine, weights and thresholds are config ${CONFIG_VERSION}, not tuned on these results.`,
      `Point-in-time data: annual results usable 120 days after year end, trailing figures after 75 days, valuation snapshots after 7 days (then rolled forward with price, accepted up to ${BACKTEST_MAX_VALUATION_AGE_DAYS} days old).`,
      `Returns in each stock's trading currency with dividends reinvested; the S&P 500 is ${spxTr ? "its total-return index (dividends reinvested)" : "a price index (no dividends; total-return index unavailable)"}; MSCI World is an ETF price (no dividends).`,
    ],
    limitations: [
      "Survivorship bias: the universe is today's large companies. Companies that shrank, were taken over or delisted are missing, which flatters every stock-picking result, including the baselines built from the same universe.",
      `Short window: ${rebalances.length} months. Enough to catch something clearly broken, not enough to prove an edge; one market regime dominates.`,
      "Financial statements are today's versions: any later restatements are applied to past years (minor look-ahead).",
      `Historical valuation snapshots are sparse, so the back-test accepts ones up to ${BACKTEST_MAX_VALUATION_AGE_DAYS} days old (live runs: 150) and rolls them forward with price. Earnings changes since the snapshot are missed, and multiples drift slightly low for dividend payers.`,
      "Currency moves against an investor's base currency are not included.",
      "Size and liquidity floors use today's exchange rates.",
    ],
  };
}
