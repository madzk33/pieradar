/**
 * Walk-forward back-test of the research engine.
 *
 * At each month-end the engine's scoring and qualification rules (the shared
 * pipeline in engine/evaluate.ts, the same code live runs use) are applied to
 * point-in-time data, the allocator sizes positions, and the following
 * month's real returns are measured after costs. Differences from a live run:
 * one strategy at a time (no combined sleeves) and month-end closes instead
 * of live quotes.
 * Weights and thresholds come from the versioned config. The v2.0 live
 * weights were chosen between candidate sets using this same window (by a
 * rule fixed in advance), so the "v2.0 live" row is in-sample.
 *
 * Compared against: the S&P 500, a world index, an equal-weight portfolio of
 * every eligible stock, random portfolios of the same size, and the same
 * picks sized equally or by inverse volatility (to isolate the allocator).
 * Every portfolio built from stocks pays the same trading costs, computed
 * from what actually has to be traded (holdings drift with prices between
 * rebalances). Indices pay none.
 */
import { createHash } from "node:crypto";
import { DEFAULT_MAX_HOLDINGS, RISK_PROFILES, THRESHOLDS, CONFIG_VERSION, MODE_WEIGHTS, SCENARIO_MODEL, SCENARIO_V2, PRIOR_WEIGHTS_V2, WEIGHTS_V1, WEIGHTS_V2, FACTOR_LABELS, type RiskTolerance, type Weights } from "./engine/config";
import { deriveWeights, overlapT, spearman, summariseIc, type IcSummary } from "./engine/weights";
import { buildScenarios, Z90 } from "./engine/scenarios";
import { blockBootstrap, deflatedSharpe, moments, verdict, type BootstrapCi, type Verdict } from "./engine/stats";
import { analyseUniverse, scoreAndQualify, withScenarios } from "./engine/evaluate";
import { covariance } from "./engine/covariance";
import { allocate } from "./engine/allocate";
import { closeAt, pointInTimeFundamentals, truncateSeries } from "./engine/pit";
import { Book } from "./engine/book";
import { loadCurrencies, loadFundamentals, loadPriceSeries, syncResearchPrices, type FundamentalSeries, type PriceSeries } from "./data/store";
import { yahooFx } from "./data/yahoo";
import { BENCHMARKS, DEFAULT_CURRENCY, UNIVERSE, UNIVERSE_VERSION, type UniverseEntry } from "./universe";
import type { DipClass, FactorKey, Mode, Scenarios } from "./engine/types";

export interface BacktestParams {
  start: string; // first rebalance on/after this date
  modes: Mode[];
  risk: RiskTolerance;
  /** One-way cost per unit traded: FX fee (0.15% on non-base currencies) + spread. */
  costRate: number;
  randomPaths: number;
  /** Which data to run on (set by the script; informational). */
  dataset?: BacktestData["id"];
  /** Last month-end to include (default: latest). */
  end?: string;
  /** Scenario model used for scoring (defaults to the live config). */
  scenarioModel?: "v1" | "v2";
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
  /** Is the edge real? Bootstrap intervals for monthly excess returns (fully invested) and a verdict. */
  evidence?: ModeEvidence;
}

export interface ModeEvidence {
  /** vs the equal-weight portfolio of every eligible stock: stock-picking skill. */
  vsUniverse: BootstrapCi | null;
  /** vs the S&P 500. */
  vsSp500: BootstrapCi | null;
  /** Deflated Sharpe ratio of the excess over the universe (probability the edge is real after `trials` tries). */
  deflatedSharpe: number | null;
  trials: number;
  verdict: Verdict;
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

export interface FactorEvidence extends IcSummary {
  factor: string;
  label: string;
  /** Mean 3-month IC (overlapping windows, so no t-statistic). */
  meanIc3m: number | null;
}

export interface ScenarioModelCheck {
  id: "v1" | "v2" | "v2wf";
  label: string;
  description: string;
  months: number;
  observations: number;
  /** Share of 12-month outcomes below the bear case, between bear and bull, above bull. */
  below: number | null;
  inside: number | null;
  above: number | null;
  /** What the model claims those shares should be (null: not defined for v1). */
  target: { below: number; inside: number; above: number } | null;
  /** Monthly rank correlation of expected return with the 12-month outcome. */
  meanIc: number | null;
  /** Conservative t-statistic: the 12-month outcomes overlap, so the plain t is divided by √12. */
  tStat: number | null;
  avgExpected: number | null;
  avgRealised: number | null;
}

export interface ScenarioCheck {
  from: string;
  to: string;
  months: number;
  observations: number;
  models: ScenarioModelCheck[];
  /** Range width (× volatility) that would have put 80% of outcomes between bear and bull over the whole study. */
  fittedWidth: number | null;
  liveWidth: number;
  /** Ranking by volatility alone over the same stock-months (reference). */
  volatilityIc: { meanIc: number | null; tStat: number | null };
}

export interface WeightVariant {
  id: "v1" | "v2prior" | "v2adaptive" | "v2";
  label: string;
  description: string;
  /** Weights in force at the last rebalance (adaptive ones change month to month). */
  weights: Partial<Record<Mode, Weights>>;
  modes: Partial<Record<Mode, ModeResult>>;
}

export interface BacktestResult {
  configVersion: string;
  /** Scenario model used for scoring (v1.0 row always uses v1). */
  scenarioModel?: "v1" | "v2";
  universeVersion: string;
  generatedAt: string;
  params: BacktestParams;
  /** Fingerprint of every rule the engine used (weights, thresholds, risk limits, scenario settings). */
  configHash?: string;
  /** For a closed out-of-sample window: how many different rule sets have been run on it (1 = untouched until now). */
  holdout?: { ruleSetsRun: number; firstRunAt: string };
  /** Which data the test ran on (older saved results lack this: the current universe). */
  dataset?: { id: BacktestData["id"]; label: string; avgMembers: number | null; avgMissing: number | null };
  window: { start: string; end: string; months: number };
  modes: Partial<Record<Mode, ModeResult>>;
  baselines: { sp500: SeriesStats; world: SeriesStats | null; equalWeightUniverse: SeriesStats };
  dip: DipStats[];
  /** Which weight set produced `modes` (the one live runs use). */
  liveVariant: WeightVariant["id"];
  variants: WeightVariant[];
  /** Factor track record inside the strategy window (all factors, monthly IC vs next-month returns). */
  factorEvidence: FactorEvidence[];
  /** Longer record for the price-only factors, from the full price history. */
  priceFactorEvidence: { from: string; to: string; stocks: number; rows: FactorEvidence[] } | null;
  /** Scenario model vs real 12-month outcomes (null if too little data). */
  scenarioCheck: ScenarioCheck | null;
  assumptions: string[];
  limitations: string[];
}

const WORLD = "URTH"; // iShares MSCI World (US-listed)
const SPX_TR = "^SP500TR"; // S&P 500 total return (dividends reinvested)
const BACKTEST_MAX_VALUATION_AGE_DAYS = 400;
/**
 * Configurations tried per strategy before settling on the live one (4 weight sets × 2 scenario models),
 * a lower bound: earlier hand-tuning isn't counted.
 */
const TRIALS = 8;
/** Floor on the variance of trial Sharpe ratios (monthly): similar variants understate how much luck varies. */
const MIN_TRIAL_SR_VAR = 0.0025;
/** Earliest month-end for the scenario check (months without enough point-in-time data are skipped). */
const SCENARIO_STUDY_START = "2021-01-01";

const YEAR_MS = 365.25 * 86_400_000;
const avgOf = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
export const yearsBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / YEAR_MS;
const growth = (xs: number[]) => xs.reduce((a, x) => a * (1 + x), 1);
/** Annualised return of a run of period returns spanning `years`. */
export const annualise = (xs: number[], years: number) => (xs.length && years > 0 ? Math.pow(growth(xs), 1 / years) - 1 : 0);

export function stats(label: string, monthly: { date: string; ret: number }[], years: number, bench?: number[]): SeriesStats {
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

export const quantile = (sorted: number[], q: number) => {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
};

export const ret = (s: PriceSeries | undefined, from: string, to: string) => {
  const a = closeAt(s, from);
  const b = closeAt(s, to);
  return a && b ? b / a - 1 : null;
};

/** Fingerprint of the engine's rules, so a closed test window can record how many rule sets were run on it. */
export function configHash(): string {
  const rules = {
    CONFIG_VERSION,
    WEIGHTS_V1,
    PRIOR_WEIGHTS_V2,
    WEIGHTS_V2,
    THRESHOLDS,
    RISK_PROFILES,
    SCENARIO_MODEL,
    SCENARIO_V2,
    DEFAULT_MAX_HOLDINGS,
  };
  return createHash("sha256").update(JSON.stringify(rules)).digest("hex").slice(0, 12);
}

/** Everything a back-test needs; built from the current universe or from a historical dataset. */
export interface BacktestData {
  id: "current" | "sp500-pit";
  label: string;
  universe: UniverseEntry[];
  series: Map<string, PriceSeries>;
  benches: Map<string, PriceSeries>;
  funds: Map<string, FundamentalSeries>;
  currencies: Map<string, string>;
  toUsd: Record<string, number>;
  /** Stocks investable on a day (point-in-time index membership); every universe stock when absent. */
  membersAt?: (day: string) => Set<string>;
  /** Index members on a day with no usable data (no prices or filings): shown as a coverage gap. */
  missingAt?: (day: string) => number;
  /** Valuation snapshots older than this are ignored (days). */
  maxValuationAgeDays: number;
  /** Run the price-only factor study over the whole price history. */
  priceStudy: boolean;
  assumptions: string[];
  limitations: string[];
}

export async function runBacktest(params: BacktestParams, log: (msg: string) => void = () => {}): Promise<BacktestResult> {
  return runBacktestOn(await loadCurrentData(log), params, log);
}

/** The current research universe (today's large companies, 11 markets) from the local data cache. */
export async function loadCurrentData(log: (msg: string) => void = () => {}): Promise<BacktestData> {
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
  return {
    id: "current",
    label: `Current universe: ${universe.length} of today's large companies in ${new Set(universe.map((u) => u.market)).size} markets`,
    universe,
    series,
    benches,
    funds,
    currencies,
    toUsd,
    maxValuationAgeDays: BACKTEST_MAX_VALUATION_AGE_DAYS,
    priceStudy: true,
    assumptions: [
      `Point-in-time data: annual results usable 120 days after year end, trailing figures after 75 days, valuation snapshots after 7 days (then rolled forward with price, accepted up to ${BACKTEST_MAX_VALUATION_AGE_DAYS} days old).`,
    ],
    limitations: [
      "Survivorship bias: the universe is today's large companies. Companies that shrank, were taken over or delisted are missing, which flatters every stock-picking result, including the baselines built from the same universe.",
      "Financial statements are today's versions: any later restatements are applied to past years (minor look-ahead).",
      `Historical valuation snapshots are sparse, so the back-test accepts ones up to ${BACKTEST_MAX_VALUATION_AGE_DAYS} days old (live runs: 150) and rolls them forward with price. Earnings changes since the snapshot are missed, and multiples drift slightly low for dividend payers.`,
      "Currency moves against an investor's base currency are not included.",
      "Size and liquidity floors use today's exchange rates.",
    ],
  };
}

export async function runBacktestOn(data: BacktestData, params: BacktestParams, log: (msg: string) => void = () => {}): Promise<BacktestResult> {
  const { universe, series, benches, funds, currencies, toUsd } = data;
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
  const fullMonthEnds = [...monthEnds];
  // The current month is incomplete: keep it as a final period only if it's at least three weeks long.
  const lastDay = spx.days[spx.days.length - 1];
  if (monthEnds.length && yearsBetween(monthEnds[monthEnds.length - 1], lastDay) * 365.25 >= 21) monthEnds.push(lastDay);
  const dates = monthEnds.filter((d) => d >= params.start && (!params.end || d <= params.end));
  const rebalances = dates.slice(0, -1);
  if (rebalances.length < 2) throw new Error(`Not enough history after ${params.start} for a back-test (need at least two monthly periods)`);
  const years = yearsBetween(dates[0], dates[dates.length - 1]);
  log(`Back-testing ${rebalances.length} monthly rebalances from ${rebalances[0]} to ${dates[dates.length - 1]}`);

  /** Point-in-time inputs for every universe stock as of month-end `t`. */
  const itemsAt = (t: string) => {
    const asOf = new Date(t + "T23:59:59Z");
    const members = data.membersAt?.(t);
    return (members ? universe.filter((u) => members.has(u.id)) : universe).map((u) => {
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
  };

  const scenarioModel = params.scenarioModel ?? SCENARIO_MODEL;
  const profile = RISK_PROFILES[params.risk];
  const book = () => new Book(params.costRate);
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
    held: Map<string, { months: number; weight: number }>;
    sectors: Map<string, number>;
  };
  const newState = (): ModeState => ({
    alloc: [],
    inv: [],
    ew: [],
    iv: [],
    holdings: [],
    invested: [],
    turnover: [],
    picks: [],
    books: { alloc: book(), inv: book(), ew: book(), iv: book() },
    empty: 0,
    held: new Map(),
    sectors: new Map(),
  });

  // Factor evidence collected month by month (IC vs next-month returns), used by the adaptive weights
  // only once the month's forward return is known, i.e. strictly before the month being scored.
  const FACTORS = Object.keys(FACTOR_LABELS).filter((f) => f !== "catalysts" && f !== "news") as FactorKey[];
  const icByMonth: Partial<Record<FactorKey, number | null>>[] = [];
  const ic3ByMonth: Partial<Record<FactorKey, number | null>>[] = [];
  const evidenceBefore = (k: number) =>
    Object.fromEntries(FACTORS.map((f) => [f, summariseIc(icByMonth.slice(0, k).map((m) => m[f] ?? null))])) as Record<FactorKey, IcSummary>;

  const variantDefs: { id: WeightVariant["id"]; label: string; description: string; weights: (k: number) => Partial<Record<Mode, Weights>> }[] = [
    {
      id: "v1",
      label: "v1.0 (hand-set)",
      description: "The release 2.1.0 engine: weights from the original spec and the v1.0 scenario model.",
      weights: () => WEIGHTS_V1,
    },
    {
      id: "v2prior",
      label: "v2.0 research-based",
      description: "Set from published factor evidence before looking at these results; no placeholders, scenario model counted once.",
      weights: () => PRIOR_WEIGHTS_V2,
    },
    {
      id: "v2",
      label: "v2.0 live",
      description: `What live runs use: research-based weights where they beat v1.0 in both halves of the recent window (SIP, Upside); v1.0's weights without placeholders where they didn't (Dip). ${data.id === "current" ? "Chosen using this window, so this row is in-sample." : "Chosen on the recent window, not this one."}`,
      weights: () => WEIGHTS_V2,
    },
    {
      id: "v2adaptive",
      label: "v2.0 + our evidence",
      description: "Research-based weights adjusted each month by how each factor actually predicted returns in earlier months (walk-forward: never uses the future).",
      weights: (k) => {
        const ev = evidenceBefore(k);
        return Object.fromEntries(params.modes.map((m) => [m, deriveWeights(PRIOR_WEIGHTS_V2[m], ev)]));
      },
    },
  ];
  const liveVariant: WeightVariant["id"] = MODE_WEIGHTS === WEIGHTS_V1 ? "v1" : MODE_WEIGHTS === WEIGHTS_V2 ? "v2" : "v2prior";
  const state = new Map<string, ModeState>();
  const key = (v: string, m: Mode) => `${v}|${m}`;
  for (const v of variantDefs) for (const m of params.modes) state.set(key(v.id, m), newState());
  const lastWeights = new Map<string, Partial<Record<Mode, Weights>>>();

  const ewUniverseBook = book();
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
    const items = itemsAt(t);
    // The provider's historical valuation snapshots are sparse (gaps of up to ~11 months), so the
    // live 150-day freshness rule would empty whole months; allow older snapshots rolled forward by price.
    const analysed = withScenarios(analyseUniverse(items, { asOf, convert, maxValuationAgeDays: data.maxValuationAgeDays }), 1, { model: scenarioModel });
    const base = scoreAndQualify(analysed, params.modes, params.risk, [], WEIGHTS_V1);
    // The v1.0 row replays release 2.1.0 exactly, including its scenario model.
    let v1Cache: ReturnType<typeof withScenarios<(typeof analysed)[number]>> | null = null;
    const analysedV1 = () => (v1Cache ??= withScenarios(analysed, 1, { model: "v1" }));
    const eligible = base.map((x) => x.u.id);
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

    // Factor evidence: rank correlation of each factor with next-month (and 3-month) returns.
    const i3 = k + 3 < dates.length ? dates[k + 3] : null;
    const fwdList = base.map((x) => fwd.get(x.u.id) ?? null);
    const fwd3List = i3 ? base.map((x) => ret(series.get(x.u.id), t, i3)) : null;
    icByMonth.push(Object.fromEntries(FACTORS.map((f) => [f, spearman(base.map((x) => x.factors[f]), fwdList)])));
    ic3ByMonth.push(Object.fromEntries(FACTORS.map((f) => [f, fwd3List ? spearman(base.map((x) => x.factors[f]), fwd3List) : null])));

    // Dip classifier: forward 3- and 6-month returns vs the equal-weight universe.
    const i6 = k + 6 < dates.length ? dates[k + 6] : null;
    const uni3 = i3 ? eligible.map((id) => ret(series.get(id), t, i3)).filter((x): x is number => x != null) : [];
    const uni6 = i6 ? eligible.map((id) => ret(series.get(id), t, i6)).filter((x): x is number => x != null) : [];
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const u3 = mean(uni3);
    const u6 = mean(uni6);
    for (const x of base) {
      if (!x.dip) continue;
      dipObs.push({ class: x.dip.class, r3: i3 ? ret(series.get(x.u.id), t, i3) : null, r6: i6 ? ret(series.get(x.u.id), t, i6) : null, u3, u6 });
    }

    for (const v of variantDefs) {
      const weights = v.weights(k);
      lastWeights.set(v.id, weights);
      const scored =
        v.id === "v1" ? (scenarioModel === "v1" ? base : scoreAndQualify(analysedV1(), params.modes, params.risk, [], WEIGHTS_V1)) : scoreAndQualify(analysed, params.modes, params.risk, [], weights);
      for (const m of params.modes) {
        const st = state.get(key(v.id, m))!;
        const ranked = scored
          .filter((x) => x.qualification[m]?.qualified)
          .sort((a, b) => (b.scores[m]?.score ?? 0) - (a.scores[m]?.score ?? 0))
          .slice(0, 40);
        const truncated = new Map(ranked.map((x) => [x.u.id, x.series!]));
        const cov = covariance(
          ranked.map((x) => x.u.id),
          truncated,
        );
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
          const h = st.held.get(id) ?? { months: 0, weight: 0 };
          st.held.set(id, { months: h.months + 1, weight: h.weight + wt });
          const sec = sectorOf.get(id) ?? "Other";
          st.sectors.set(sec, (st.sectors.get(sec) ?? 0) + wt);
        }

        // Each comparison portfolio holds the same picks and pays costs the same way.
        const full = new Map(picks.map((id) => [id, w.get(id)! / invested]));
        const vols = picks.map((id) => ranked.find((x) => x.u.id === id)!.tech!.volAnnual ?? 0.3);
        const ivw = vols.map((vv) => 1 / Math.max(vv, 0.05));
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
    }
    log(`  ${t}: ${eligible.length} eligible · ${params.modes.map((m) => `${m} ${state.get(key(liveVariant, m))!.holdings.at(-1)}`).join(" · ")}`);
  }

  const months = rebalances.map((d, i) => ({ date: dates[i + 1], d }));
  const series_ = (xs: number[]) => months.map((m, i) => ({ date: m.date, ret: xs[i] }));
  const fwdRet = (k: number) => (id: string) => ret(series.get(id), rebalances[k], dates[k + 1]) ?? 0;

  const modeResult = (st: ModeState): ModeResult => {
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
    const exU = st.inv.map((x, k) => x - ewUniverse[k]);
    const vsUniverse = blockBootstrap(exU);
    const h = Math.floor(st.inv.length / 2);
    const split = dates[h];
    const y1 = yearsBetween(dates[0], split);
    const y2 = yearsBetween(split, dates[dates.length - 1]);
    return {
      asAllocated: stats("Engine allocation (cash held when nothing qualifies)", series_(st.alloc), years, spxRet),
      fullyInvested: inv,
      equalWeightPicks: stats("Same picks, equal weight", series_(st.ew), years, spxRet),
      inverseVolPicks: stats("Same picks, inverse-volatility weight", series_(st.iv), years, spxRet),
      avgHoldings: st.holdings.reduce((a, b) => a + b, 0) / Math.max(st.holdings.length, 1),
      mostHeld: [...st.held]
        .map(([id, hh]) => ({ id, name: nameOf.get(id) ?? id, sector: sectorOf.get(id) ?? "Other", months: hh.months, avgWeight: hh.weight / rebalances.length }))
        .sort((a, b) => b.avgWeight - a.avgWeight)
        .slice(0, 12),
      halves: {
        split,
        engine: [annualise(st.inv.slice(0, h), y1), annualise(st.inv.slice(h), y2)],
        universe: [annualise(ewUniverse.slice(0, h), y1), annualise(ewUniverse.slice(h), y2)],
      },
      sectorWeights: [...st.sectors].map(([sector, vv]) => ({ sector, weight: vv / rebalances.length })).sort((a, b) => b.weight - a.weight),
      avgInvested: st.invested.reduce((a, b) => a + b, 0) / Math.max(st.invested.length, 1),
      avgTurnover: st.turnover.reduce((a, b) => a + b, 0) / Math.max(st.turnover.length, 1),
      monthsWithoutPicks: st.empty,
      // Deflated Sharpe and the verdict are filled in once every weight set has run (they depend on all of them).
      evidence: { vsUniverse, vsSp500: blockBootstrap(st.inv.map((x, k) => x - spxRet[k])), deflatedSharpe: null, trials: TRIALS, verdict: verdict(vsUniverse, null) },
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
  };

  const variants: WeightVariant[] = variantDefs.map((v) => ({
    id: v.id,
    label: v.label,
    description: v.description,
    weights: lastWeights.get(v.id) ?? {},
    modes: Object.fromEntries(params.modes.map((m) => [m, modeResult(state.get(key(v.id, m))!)])),
  }));
  // Deflated Sharpe: each weight set's excess over the universe, judged against the spread of all of them.
  for (const m of params.modes) {
    const excess = variantDefs.map((v) => {
      const st = state.get(key(v.id, m))!;
      return st.inv.map((x, k) => x - ewUniverse[k]);
    });
    const srs = excess.map((xs) => moments(xs).sr);
    const srMean = srs.reduce((a, b) => a + b, 0) / srs.length;
    const srVar = Math.max(srs.reduce((a, x) => a + (x - srMean) ** 2, 0) / Math.max(srs.length - 1, 1), MIN_TRIAL_SR_VAR);
    variants.forEach((v, i) => {
      const ev = v.modes[m]?.evidence;
      if (!ev) return;
      ev.deflatedSharpe = deflatedSharpe(excess[i], TRIALS, srVar);
      ev.verdict = verdict(ev.vsUniverse, ev.deflatedSharpe);
    });
  }
  const modes = variants.find((v) => v.id === liveVariant)!.modes;

  const factorEvidence: FactorEvidence[] = FACTORS.map((f) => {
    const sum = summariseIc(icByMonth.map((m) => m[f] ?? null));
    const ic3 = ic3ByMonth.map((m) => m[f]).filter((x): x is number => x != null);
    return { factor: f, label: FACTOR_LABELS[f], ...sum, meanIc3m: ic3.length ? ic3.reduce((a, b) => a + b, 0) / ic3.length : null };
  });
  const priceFactorEvidence = data.priceStudy ? priceFactorStudy(series, benches, universe, spx, BENCHMARKS) : null;
  log("Factor evidence computed.");

  /**
   * Scenario calibration. At every month-end with enough point-in-time data, each eligible stock's
   * scenarios are built from what was known then and compared with its actual 12-month total
   * return. Uses all history, not just the strategy window, because 12-month outcomes need it.
   */
  function scenarioStudy(): ScenarioCheck | null {
    // L: log outcome relative to the expected return; s: the stock's volatility (floored). For a range
    // width w the model's median sits at L = −(w·s)²/2 and bear/bull at that ∓ 1.28·w·s.
    type Obs = { m: number; r: number; v1: Scenarios; v2: Scenarios; L: number; s: number };
    const obs: Obs[] = [];
    const studyMonths: { t: string; end: string }[] = [];
    for (let i = 0; i + 12 < fullMonthEnds.length; i++) {
      const t = fullMonthEnds[i];
      if (t < (params.start < SCENARIO_STUDY_START ? params.start : SCENARIO_STUDY_START)) continue;
      const end = fullMonthEnds[i + 12];
      // A closed test window: no outcome may reach past its end.
      if (params.end && end > params.end) break;
      const asOf = new Date(t + "T23:59:59Z");
      const analysed = analyseUniverse(itemsAt(t), { asOf, convert, maxValuationAgeDays: data.maxValuationAgeDays });
      const rows: Omit<Obs, "m">[] = [];
      for (const x of analysed) {
        if (x.eligibility.status !== "eligible" || !x.tech) continue;
        const r = ret(series.get(x.u.id), t, end);
        if (r == null || !(r > -1)) continue;
        const v1 = buildScenarios(x.tech.lastClose, x.fund, x.val, 1, { model: "v1" });
        const v2 = buildScenarios(x.tech.lastClose, x.fund, x.val, 1, { model: "v2", vol: x.tech.volAnnual });
        if (!v1.available || !v2.available) continue;
        const s = Math.max(x.tech.volAnnual ?? 0.3, SCENARIO_V2.minVol);
        rows.push({ r, v1, v2, L: Math.log(1 + r) - Math.log(1 + v2.expectedReturn!), s });
      }
      // Months with too few modelled stocks would add noise, not evidence.
      if (rows.length < 30) continue;
      const m = studyMonths.length;
      studyMonths.push({ t, end });
      for (const row of rows) obs.push({ m, ...row });
    }
    if (studyMonths.length < 6) return null;

    const byMonth = studyMonths.map((_, m) => obs.filter((o) => o.m === m));
    const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const outside = (o: Obs, w: number) => {
      const sig = w * o.s;
      const mid = -(sig * sig) / 2;
      return o.L < mid - Z90 * sig ? "below" : o.L > mid + Z90 * sig ? "above" : null;
    };
    // Width at which 80% of these outcomes fall between bear and bull (bisection; coverage rises with width).
    const fitWidth = (os: Obs[]) => {
      if (!os.length) return null;
      const inside = (w: number) => os.filter((o) => outside(o, w) == null).length / os.length;
      let lo = 0.1;
      let hi = 4;
      if (inside(hi) < 0.8) return hi;
      for (let i = 0; i < 40; i++) {
        const mid = (lo + hi) / 2;
        if (inside(mid) >= 0.8) hi = mid;
        else lo = mid;
      }
      return hi;
    };
    const ic = (pick: (o: Obs) => number) => {
      const ics = byMonth.map((os) => spearman(os.map(pick), os.map((o) => o.r))).filter((x): x is number => x != null);
      return { meanIc: avg(ics), tStat: overlapT(ics, 12) };
    };
    const shares = (os: Obs[], lo: (o: Obs) => number, hi: (o: Obs) => number) => {
      const n = os.length;
      if (!n) return { below: null, inside: null, above: null };
      const below = os.filter((o) => o.r < lo(o)).length / n;
      const above = os.filter((o) => o.r > hi(o)).length / n;
      return { below, inside: 1 - below - above, above };
    };
    const target = { below: 0.1, inside: 0.8, above: 0.1 };

    // Walk-forward width: at each month, the width that would have held 80% of the outcomes already
    // known then (decisions at least 12 months earlier). Starts once 3 such months exist, so it is a
    // thin check until more outcomes accumulate.
    const wf: Obs[] = [];
    const wfWidth = new Map<Obs, number>();
    for (let m = 0; m < studyMonths.length; m++) {
      const known = new Set(studyMonths.map((sm, j) => (sm.end <= studyMonths[m].t ? j : -1)).filter((j) => j >= 0));
      if (known.size < 3) continue;
      const w = fitWidth(obs.filter((o) => known.has(o.m)));
      if (w == null) continue;
      for (const o of byMonth[m]) {
        wf.push(o);
        wfWidth.set(o, w);
      }
    }
    const wfMonths = new Set(wf.map((o) => o.m)).size;
    const live = SCENARIO_V2.width;
    const fitted = fitWidth(obs);
    // Reference: ranking by volatility alone. In a rising market riskier stocks tend to win, which can
    // make any model that leans toward them look skilful.
    const volIc = ic((o) => o.s);

    const models: ScenarioModelCheck[] = [
      {
        id: "v1",
        label: "v1.0",
        description: "Fixed 25/50/25 odds; bear and bull from revenue-growth and multiple assumptions.",
        months: studyMonths.length,
        observations: obs.length,
        ...shares(obs, (o) => o.v1.bear!.return, (o) => o.v1.bull!.return),
        target: null,
        ...ic((o) => o.v1.expectedReturn!),
        avgExpected: avg(obs.map((o) => o.v1.expectedReturn!)),
        avgRealised: avg(obs.map((o) => o.r)),
      },
      {
        id: "v2",
        label: "v2.0",
        description: `Faded growth, EPS and dividends; 10%/90% range sized to each stock's volatility (width ${live}×), centred on the expected return.`,
        months: studyMonths.length,
        observations: obs.length,
        ...shares(obs, (o) => o.v2.bear!.return, (o) => o.v2.bull!.return),
        target,
        ...ic((o) => o.v2.expectedReturn!),
        avgExpected: avg(obs.map((o) => o.v2.expectedReturn!)),
        avgRealised: avg(obs.map((o) => o.r)),
      },
      {
        id: "v2wf",
        label: "v2.0, width learned as it goes",
        description: "Same model, but the range width at each month is set from outcomes already known then (walk-forward).",
        months: wfMonths,
        observations: wf.length,
        ...((n) => {
          if (!n) return { below: null, inside: null, above: null };
          const below = wf.filter((o) => outside(o, wfWidth.get(o)!) === "below").length / n;
          const above = wf.filter((o) => outside(o, wfWidth.get(o)!) === "above").length / n;
          return { below, inside: 1 - below - above, above };
        })(wf.length),
        target,
        meanIc: null,
        tStat: null,
        avgExpected: null,
        avgRealised: avg(wf.map((o) => o.r)),
      },
    ];
    return {
      from: studyMonths[0].t,
      to: studyMonths[studyMonths.length - 1].t,
      months: studyMonths.length,
      observations: obs.length,
      models,
      fittedWidth: fitted,
      liveWidth: live,
      volatilityIc: volIc,
    };
  }

  log("Checking the scenario model against 12-month outcomes…");
  const scenarioCheck = scenarioStudy();
  log("Scenario check done.");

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
    configHash: configHash(),
    scenarioModel,
    universeVersion: UNIVERSE_VERSION,
    generatedAt: new Date().toISOString(),
    params,
    dataset: {
      id: data.id,
      label: data.label,
      avgMembers: avgOf(rebalances.map((t) => data.membersAt?.(t).size ?? universe.length)),
      avgMissing: data.missingAt ? avgOf(rebalances.map((t) => data.missingAt!(t))) : null,
    },
    window: { start: rebalances[0], end: dates[dates.length - 1], months: rebalances.length },
    modes,
    baselines: {
      sp500: stats(spxTr ? "S&P 500 (total return)" : "S&P 500 (price index)", series_(spxRet), years),
      world: benches.get(WORLD) ? stats("MSCI World (URTH)", series_(worldRet), years) : null,
      equalWeightUniverse: stats("Equal weight, every eligible stock (after costs)", series_(ewUniverse), years, spxRet),
    },
    dip,
    liveVariant,
    variants,
    factorEvidence,
    priceFactorEvidence,
    scenarioCheck,
    assumptions: [
      "Monthly rebalancing at month-end closes; positions held one month. Returns are annualised over the real elapsed time.",
      `Costs: ${(params.costRate * 100).toFixed(2)}% of each amount bought or sold (FX fee + spread), charged the same way to the engine, the same-picks comparisons, the equal-weight universe and the random portfolios. Trades are measured against holdings as they drifted with prices since the last rebalance.`,
      `Risk setting "${params.risk}" with default limits; thresholds from config ${CONFIG_VERSION}. Four weight sets are compared: v1.0 (hand-set), v2.0 research-based (set from published research before seeing these results), v2.0 adjusted month by month with evidence from earlier months only, and v2.0 live, picked per strategy from the first two using ${data.id === "current" ? "this same window (so its row is in-sample, not an independent test)" : "the recent window only, so this test is out-of-sample for it"}.`,
      "Scenario check: from each month-end with enough point-in-time data, every eligible stock's scenarios are compared with its actual 12-month total return. Scenario model v2.0 (live) puts bear and bull at the 10% and 90% outcomes, so about 1 in 10 should land outside each end.",
      "Factor evidence = information coefficient: each month, the rank correlation between a factor's scores and next-month returns across eligible stocks. The t-statistic is the average divided by its standard error; about 2 or more suggests the factor isn't just noise.",
      ...data.assumptions,
      `Returns in each stock's trading currency with dividends reinvested; the S&P 500 is ${spxTr ? "its total-return index (dividends reinvested)" : "a price index (no dividends; total-return index unavailable)"}; MSCI World is an ETF price (no dividends).`,
    ],
    limitations: [
      ...data.limitations,
      ...(data.id === "current"
        ? ["The scenario model's range width and neutral valuation anchor were set after looking at the scenario check, so its v2.0 figures are in-sample; only the walk-forward row is out-of-sample."]
        : []),
      ...(rebalances.length < 60
        ? [`Short window: ${rebalances.length} months. Enough to catch something clearly broken, not enough to prove an edge; one market regime dominates.`]
        : []),
    ],
  };
}

/**
 * Price-only factors over the full stored price history (they need no
 * financial statements, so they can be tested back much further). Same
 * survivorship caveat: today's large companies only.
 */
function priceFactorStudy(
  series: Map<string, PriceSeries>,
  benches: Map<string, PriceSeries>,
  universe: { id: string; market: keyof typeof BENCHMARKS }[],
  calendar: PriceSeries,
  benchOf: typeof BENCHMARKS,
): BacktestResult["priceFactorEvidence"] {
  const ends: string[] = [];
  calendar.days.forEach((d, i) => {
    const next = calendar.days[i + 1];
    if (next && next.slice(0, 7) !== d.slice(0, 7)) ends.push(d);
  });
  const idx = (s: PriceSeries, day: string) => {
    let lo = 0;
    let hi = s.days.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (s.days[mid] <= day) lo = mid + 1;
      else hi = mid;
    }
    return lo - 1; // last index on or before day
  };
  const defs: { factor: string; label: string; f: (s: PriceSeries, i: number, b?: PriceSeries, bi?: number) => number | null }[] = [
    { factor: "mom12_1", label: "12-month momentum (skip last month)", f: (s, i) => (i >= 252 ? s.closes[i - 21] / s.closes[i - 252] - 1 : null) },
    {
      factor: "rel6m",
      label: "6-month return vs home market",
      f: (s, i, b, bi) => (i >= 126 && b && bi != null && bi >= 126 ? s.closes[i] / s.closes[i - 126] - b.closes[bi] / b.closes[bi - 126] : null),
    },
    {
      factor: "lowVol",
      label: "Low volatility (1 year)",
      f: (s, i) => {
        if (i < 252) return null;
        let m = 0;
        let q = 0;
        for (let j = i - 251; j <= i; j++) {
          const r = Math.log(s.closes[j] / s.closes[j - 1]);
          m += r;
          q += r * r;
        }
        m /= 252;
        return -Math.sqrt(q / 252 - m * m);
      },
    },
    {
      factor: "shallowDd",
      label: "Small worst fall (1 year)",
      f: (s, i) => {
        if (i < 252) return null;
        let peak = 0;
        let mdd = 0;
        for (let j = i - 252; j <= i; j++) {
          peak = Math.max(peak, s.closes[j]);
          mdd = Math.min(mdd, s.closes[j] / peak - 1);
        }
        return mdd;
      },
    },
    { factor: "reversal1m", label: "Last month's losers (short-term reversal)", f: (s, i) => (i >= 21 ? -(s.closes[i] / s.closes[i - 21] - 1) : null) },
    {
      factor: "dip",
      label: "Distance below 52-week high",
      f: (s, i) => {
        if (i < 252) return null;
        let hi = 0;
        for (let j = i - 252; j <= i; j++) hi = Math.max(hi, s.closes[j]);
        return 1 - s.closes[i] / hi;
      },
    },
  ];
  const ics = defs.map(() => [] as (number | null)[]);
  let first: string | null = null;
  let last: string | null = null;
  const stocks = new Set<string>();
  for (let k = 0; k + 1 < ends.length; k++) {
    const t = ends[k];
    const tn = ends[k + 1];
    const rows: { vals: (number | null)[]; fwd: number }[] = [];
    for (const u of universe) {
      const s = series.get(u.id);
      if (!s) continue;
      const i = idx(s, t);
      const j = idx(s, tn);
      if (i < 252 || j <= i || t.slice(0, 7) !== s.days[i].slice(0, 7)) continue;
      const b = benches.get(benchOf[u.market]);
      const bi = b ? idx(b, t) : undefined;
      rows.push({ vals: defs.map((d) => d.f(s, i, b, bi)), fwd: s.closes[j] / s.closes[i] - 1 });
      stocks.add(u.id);
    }
    if (rows.length < 50) continue;
    first ??= t;
    last = tn;
    defs.forEach((_, d) => ics[d].push(spearman(rows.map((r) => r.vals[d]), rows.map((r) => r.fwd))));
  }
  if (!first || !last) return null;
  return {
    from: first,
    to: last,
    stocks: stocks.size,
    rows: defs.map((d, n) => ({ factor: d.factor, label: d.label, ...summariseIc(ics[n]), meanIc3m: null })),
  };
}
