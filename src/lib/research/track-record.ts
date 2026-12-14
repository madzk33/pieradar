/**
 * Live track record: once a calendar month, the engine's picks for each
 * strategy are written down before their outcome exists, then scored against
 * the same baselines as the back-test. Unlike a back-test, this can't be
 * tuned to fit.
 *
 * One JSON file per month under .data/track-record, created once and never
 * overwritten. Files rather than the local database, because that is a
 * rebuildable cache that gets set aside if it can't be opened.
 *
 * Picks are bought at the first close after the day they were recorded and
 * held until the next snapshot's first close (a month the site isn't running
 * simply extends the previous period). If the rules change, the count towards
 * a verdict starts again, so a verdict always judges one rule set.
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { configHash } from "./backtest";
import { loadPriceSeries, syncResearchPrices, type PriceSeries } from "./data/store";
import { Book } from "./engine/book";
import { closeAt, truncateSeries } from "./engine/pit";
import { CONFIG_VERSION } from "./engine/config";
import { blockBootstrap, deflatedSharpe, verdict, type Verdict } from "./engine/stats";
import type { Mode } from "./engine/types";
import { MOMENTUM_MODEL, type MomentumModel } from "./momentum-model";
import { sinceReview } from "./plan";
import { computeAllocation, ResearchParamsSchema } from "./run";

const DIR = path.resolve(process.env.TRACK_RECORD_DIR ?? path.join(process.cwd(), ".data", "track-record"));
export const SPX = "^SP500TR";
const MODES: Mode[] = ["sip", "dip", "upside"];
const COST_RATE = 0.002;
/** Same floor on the variance of trial Sharpe ratios as the back-test; the trials here are the three strategies. */
const TRIAL_SR_VAR = 0.0025;
/** Fewer eligible stocks than this means the data was incomplete: try again later instead of recording it. */
const MIN_ELIGIBLE = 200;
/** Finished periods under the same rules needed before a verdict: with fewer, luck passes the test too often. */
export const MIN_PERIODS = 36;
/** Days between snapshots, so a record made late in one month isn't followed by a one-day "month". */
const MIN_GAP_DAYS = 25;

export interface Snapshot {
  month: string; // YYYY-MM
  recordedAt: string;
  configVersion: string;
  configHash: string;
  /** Fraction of the budget per stock; the rest is cash. */
  picks: Record<Mode, { id: string; name: string; weight: number }[]>;
  /** Every stock that was eligible at the time: the equal-weight baseline. */
  eligible: string[];
}

export async function loadSnapshots(): Promise<Snapshot[]> {
  let files: string[];
  try {
    files = await fs.readdir(DIR);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const own = files.filter((f) => /^\d{4}-\d{2}\.json$/.test(f)).sort();
  const read = await Promise.all(
    own.map(async (f) => {
      try {
        return JSON.parse(await fs.readFile(path.join(DIR, f), "utf8")) as Snapshot;
      } catch (err) {
        console.error(`[track-record] ${f} can't be read and is left out:`, err);
        return null;
      }
    }),
  );
  return read.filter((s): s is Snapshot => !!s);
}

/** Record this month's picks if that hasn't happened yet, and keep the prices of recorded stocks current. */
export async function updateTrackRecord(now = new Date()) {
  const month = now.toISOString().slice(0, 7);
  let snaps = await loadSnapshots();
  let recorded = 0;
  // Prices first, so earlier picks stay up to date even if recording fails.
  const { fetched } = await syncResearchPrices([...new Set([...symbolsOf(snaps), ...momentumSymbols()])], 20);
  const last = snaps.at(-1);
  const due = !last || (last.month !== month && now.getTime() - Date.parse(last.recordedAt) >= MIN_GAP_DAYS * 86_400_000);
  if (due) {
    const picks = {} as Snapshot["picks"];
    let eligible: string[] = [];
    for (const mode of MODES) {
      const r = await computeAllocation(ResearchParamsSchema.parse({ amount: 10_000, currency: "GBP", mode }));
      eligible = r.screened.filter((s) => s.status === "eligible").map((s) => s.id);
      if (eligible.length < MIN_ELIGIBLE) throw new Error(`Only ${eligible.length} eligible stocks; not recording picks on incomplete data.`);
      picks[mode] = r.sleeves.flatMap((s) => s.positions).map((p) => ({ id: p.id, name: r.candidates[p.id].name, weight: p.weight }));
    }
    // Stamped when the calculation finished, so no price it used is later than the record.
    const snap: Snapshot = { month, recordedAt: new Date().toISOString(), configVersion: CONFIG_VERSION, configHash: configHash(), picks, eligible };
    await fs.mkdir(DIR, { recursive: true });
    // Written in full first, then linked into place: never half-written, and an existing month is never replaced.
    const tmp = path.join(DIR, `.${month}.${process.pid}.tmp`);
    await fs.writeFile(tmp, JSON.stringify(snap, null, 1));
    try {
      await fs.link(tmp, path.join(DIR, `${month}.json`));
    } finally {
      await fs.unlink(tmp);
    }
    snaps = [...snaps, snap];
    recorded = 1;
  }
  return { recorded, snapshots: snaps.length, pricesRefreshed: fetched };
}

const symbolsOf = (snaps: Snapshot[]) => [...new Set([SPX, ...snaps.flatMap((s) => [...s.eligible, ...MODES.flatMap((m) => s.picks[m].map((p) => p.id))])])];

export interface TrackPeriod {
  month: string;
  from: string;
  to: string;
  /** False for the period still running. */
  complete: boolean;
  modes: Record<Mode, number>;
  universe: number;
  sp500: number;
}

export interface TrackRecord {
  snapshots: Snapshot[];
  periods: TrackPeriod[];
  total: { modes: Record<Mode, number>; universe: number; sp500: number } | null;
  /** Finished periods recorded under the current rules. */
  finished: number;
  /** Picks vs the equal-weight baseline; null until there are enough finished periods. */
  verdicts: Record<Mode, Verdict> | null;
}

/** Index of the first close after `day`, or -1. */
const firstAfter = (s: PriceSeries, day: string) => s.days.findIndex((d) => d > day);

/** Pure scoring, exported for tests. `snaps` must be in month order. */
export function scoreTrackRecord(snaps: Snapshot[], series: Map<string, PriceSeries>): TrackRecord {
  const spx = series.get(SPX);
  const books = Object.fromEntries([...MODES, "universe"].map((k) => [k, new Book(COST_RATE)])) as Record<Mode | "universe", Book>;
  const periods: TrackPeriod[] = [];
  snaps.forEach((s, i) => {
    const start = s.recordedAt.slice(0, 10);
    const next = snaps[i + 1]?.recordedAt.slice(0, 10);
    // Last close of the period: the next snapshot's entry, or the latest close while it's still running.
    const span = (p: PriceSeries) => {
      const a = firstAfter(p, start);
      const b = next ? firstAfter(p, next) : -1;
      return a < 0 ? null : { a, b: b < 0 ? p.days.length - 1 : b };
    };
    const ret = (id: string) => {
      const p = series.get(id);
      const x = p && span(p);
      return x ? p.closes[x.b] / p.closes[x.a] - 1 : 0;
    };
    const x = spx && span(spx);
    if (!x || x.b <= x.a) return; // nothing to score yet
    const priced = s.eligible.filter((id) => {
      const p = series.get(id);
      return !!p && span(p) != null;
    });
    const modes = Object.fromEntries(MODES.map((m) => [m, books[m].step(new Map(s.picks[m].map((p) => [p.id, p.weight])), ret).ret])) as Record<Mode, number>;
    const universe = books.universe.step(new Map(priced.map((id) => [id, 1 / priced.length])), ret).ret;
    const complete = !!next && firstAfter(spx, next) >= 0;
    periods.push({ month: s.month, from: spx.days[x.a], to: spx.days[x.b], complete, modes, universe, sp500: ret(SPX) });
  });
  const chain = (f: (p: TrackPeriod) => number) => periods.reduce((a, p) => a * (1 + f(p)), 1) - 1;
  const rules = snaps.at(-1)?.configHash;
  const since = snaps.findLastIndex((s) => s.configHash !== rules) + 1;
  const current = new Set(snaps.slice(since).map((s) => s.month));
  const done = periods.filter((p) => p.complete && current.has(p.month));
  const judge = (m: Mode) => {
    const lead = done.map((p) => p.modes[m] - p.universe);
    return verdict(blockBootstrap(lead), deflatedSharpe(lead, MODES.length, TRIAL_SR_VAR));
  };
  const perMode = <T,>(f: (m: Mode) => T) => Object.fromEntries(MODES.map((m) => [m, f(m)])) as Record<Mode, T>;
  return {
    snapshots: snaps,
    periods,
    total: periods.length ? { modes: perMode((m) => chain((p) => p.modes[m])), universe: chain((p) => p.universe), sp500: chain((p) => p.sp500) } : null,
    finished: done.length,
    verdicts: done.length >= MIN_PERIODS ? perMode(judge) : null,
  };
}

export async function getTrackRecord(): Promise<TrackRecord> {
  const snaps = await loadSnapshots();
  if (!snaps.length) return { snapshots: [], periods: [], total: null, finished: 0, verdicts: null };
  return scoreTrackRecord(snaps, await loadPriceSeries(symbolsOf(snaps), snaps[0].recordedAt.slice(0, 10)));
}

// ─── momentum ────────────────────────────────────────────────────────────────

const momentumSymbols = () => [...new Set([SPX, ...MOMENTUM_MODEL.reviews.flatMap((r) => r.picks.map((p) => p.id))])];

/** Keeps the live record scoreable on the hosted site, where nothing else refreshes these prices. */
export const syncMomentumPrices = () => syncResearchPrices(momentumSymbols(), 20);

export interface MomentumRecord {
  recordedAt: string | null;
  listAsOf: string | null;
  /** What the first list did between its price date and being written down; never part of the record. */
  before: { from: string; momentum: number; sp500: number } | null;
  months: { month: string; momentum: number; sp500: number; complete: boolean }[];
  total: { momentum: number; sp500: number } | null;
  finished: number;
  verdict: Verdict | null;
}

/**
 * The live momentum portfolio from the first close after each list was written
 * down, against the S&P 500 with dividends. Trades only at reviews, costs
 * included. Pure, exported for tests.
 */
export function scoreMomentum(model: MomentumModel, series: Map<string, PriceSeries>): MomentumRecord {
  const first = model.reviews[0];
  const empty: MomentumRecord = { before: null, recordedAt: first?.recordedAt ?? null, listAsOf: model.reviews.at(-1)?.asOf ?? null, months: [], total: null, finished: 0, verdict: null };
  const spx = series.get(SPX);
  if (!first || !spx) return empty;
  const cut = (day: string) => new Map([...series].map(([id, s]) => [id, truncateSeries(s, day)] as const).filter((x): x is [string, PriceSeries] => !!x[1]));
  const written = first.recordedAt.slice(0, 10);
  const early = sinceReview(first, cut(written)).ret;
  const [spxThen, spxWritten] = [closeAt(spx, first.asOf), closeAt(spx, written)];
  if (early != null && spxThen && spxWritten) empty.before = { from: first.asOf, momentum: early, sp500: spxWritten / spxThen - 1 };
  const entry = (recordedAt: string) => firstAfter(spx, recordedAt.slice(0, 10));
  const start = entry(first.recordedAt);
  if (start < 0 || start >= spx.days.length - 1) return empty;
  const trades = new Map(model.reviews.map((r) => [entry(r.recordedAt), r] as const).filter(([i]) => i >= 0));
  const book = new Book(COST_RATE);
  const byMonth = new Map<string, { momentum: number; sp500: number }>();
  for (let i = start; i < spx.days.length - 1; i++) {
    const [from, to] = [spx.days[i], spx.days[i + 1]];
    const r = (id: string) => {
      const a = closeAt(series.get(id), from);
      const b = closeAt(series.get(id), to);
      return a && b ? b / a - 1 : 0;
    };
    const review = trades.get(i);
    const known = review && cut(from);
    const ret = review ? book.step(sinceReview(review, known!).weights, r).ret : book.hold(r).ret;
    const m = byMonth.get(to.slice(0, 7)) ?? { momentum: 1, sp500: 1 };
    byMonth.set(to.slice(0, 7), { momentum: m.momentum * (1 + ret), sp500: m.sp500 * (1 + r(SPX)) });
  }
  const lastMonth = spx.days[spx.days.length - 1].slice(0, 7);
  const startMonth = spx.days[start].slice(0, 7);
  // The month it started in is only partly covered, and the latest month is still running.
  const months = [...byMonth].map(([month, v]) => ({ month, momentum: v.momentum - 1, sp500: v.sp500 - 1, complete: month !== lastMonth && month !== startMonth }));
  const done = months.filter((m) => m.complete);
  const lead = done.map((m) => m.momentum - m.sp500);
  const chain = (f: (m: (typeof months)[number]) => number) => months.reduce((a, m) => a * (1 + f(m)), 1) - 1;
  return {
    ...empty,
    months,
    total: { momentum: chain((m) => m.momentum), sp500: chain((m) => m.sp500) },
    finished: done.length,
    // Four strategies have been tried: this one and the three retired ones.
    verdict: done.length >= MIN_PERIODS ? verdict(blockBootstrap(lead), deflatedSharpe(lead, 4, TRIAL_SR_VAR)) : null,
  };
}

export async function getMomentumRecord(): Promise<MomentumRecord> {
  const since = MOMENTUM_MODEL.reviews[0]?.asOf;
  return scoreMomentum(MOMENTUM_MODEL, since ? await loadPriceSeries(momentumSymbols(), new Date(Date.parse(since) - 10 * 86_400_000).toISOString().slice(0, 10)) : new Map());
}
