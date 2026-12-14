/**
 * Research data cache in Postgres: incremental daily prices and fundamentals,
 * with per-symbol fetch records for freshness checks.
 */
import { and, eq, inArray, max, min, sql } from "drizzle-orm";
import { getDb, schema } from "../../db/client";
import { mapLimit } from "../../market";
import { yahooDaily, yahooFundamentals } from "./yahoo";

const { researchPrices, researchFundamentals, researchFetches } = schema;

const HOUR = 3_600_000;
/** Failed fetches are retried after this long rather than on every request. */
const ERROR_RETRY_MS = 2 * HOUR;

const isStale = (r: { status: string; fetchedAt: Date } | undefined, maxAgeMs: number) =>
  !r || Date.now() - r.fetchedAt.getTime() > (r.status === "error" ? ERROR_RETRY_MS : maxAgeMs);

/** One fetch per symbol and kind at a time within this process; concurrent callers share it. */
const g = globalThis as unknown as { __researchInflight?: Map<string, Promise<void>> };
const inflight = (g.__researchInflight ??= new Map());
function once(key: string, fn: () => Promise<void>): Promise<void> {
  const running = inflight.get(key);
  if (running) return running;
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}
const PRICE_YEARS = 5;
/** When FUNDAMENTAL_METRICS last changed (annualCashDividendsPaid added). */
const FUNDAMENTAL_METRICS_SINCE = new Date("2026-12-05T00:00:00Z");

async function fetchRecords(symbols: string[], kind: "prices" | "fundamentals") {
  const db = await getDb();
  const rows = symbols.length
    ? await db.select().from(researchFetches).where(and(eq(researchFetches.kind, kind), inArray(researchFetches.symbol, symbols)))
    : [];
  return new Map(rows.map((r) => [r.symbol, r]));
}

async function recordFetch(symbol: string, kind: "prices" | "fundamentals", status: string, error: string | null, meta?: Record<string, string | number | null>) {
  const db = await getDb();
  const values = { symbol, kind, fetchedAt: new Date(), status, error, meta: meta ?? null };
  await db
    .insert(researchFetches)
    .values(values)
    .onConflictDoUpdate({ target: [researchFetches.symbol, researchFetches.kind], set: { fetchedAt: values.fetchedAt, status, error, ...(meta ? { meta } : {}) } });
}

export interface SyncStats {
  checked: number;
  fetched: number;
  failed: string[];
}

/**
 * Bring daily prices up to date for symbols not refreshed within `maxAgeHours`.
 *
 * Prices are dividend/split-adjusted, and the provider rescales the whole
 * history after each event. Incremental fetches overlap the stored data by a
 * week; if the overlapping closes no longer match, history was rescaled and
 * the symbol's full history is re-downloaded (otherwise every dividend or
 * split would appear as a fake price jump at the join).
 */
export async function syncResearchPrices(symbols: string[], maxAgeHours = 12, concurrency = 4, opts: { full?: boolean; years?: number } = {}): Promise<SyncStats> {
  const db = await getDb();
  const records = await fetchRecords(symbols, "prices");
  const stale = opts.full ? symbols : symbols.filter((s) => isStale(records.get(s), maxAgeHours * HOUR));
  const lastDays = stale.length
    ? await db
        .select({ symbol: researchPrices.symbol, last: max(researchPrices.day) })
        .from(researchPrices)
        .where(inArray(researchPrices.symbol, stale))
        .groupBy(researchPrices.symbol)
    : [];
  const lastBy = new Map(lastDays.map((l) => [l.symbol, l.last]));
  const failed: string[] = [];
  let fetched = 0;
  await mapLimit(stale, concurrency, (symbol) => once(`prices:${symbol}`, async () => {
    try {
      const last = opts.full ? undefined : lastBy.get(symbol);
      const fullFrom = Math.floor(Date.now() / 1000) - (opts.years ?? PRICE_YEARS) * 365 * 86_400;
      const from = last ? Math.floor(new Date(last + "T00:00:00Z").getTime() / 1000) - 7 * 86_400 : fullFrom;
      let { bars, currency, exchange } = await yahooDaily(symbol, from);
      let rebuild = !last;
      if (last && bars.length) {
        const stored = await db
          .select({ day: researchPrices.day, close: researchPrices.close })
          .from(researchPrices)
          .where(and(eq(researchPrices.symbol, symbol), sql`${researchPrices.day} >= ${bars[0].day}`, sql`${researchPrices.day} <= ${last}`));
        const byDay = new Map(stored.map((r) => [r.day, r.close]));
        const rescaled = bars.some((b) => {
          const old = byDay.get(b.day);
          return old != null && Math.abs(b.close / old - 1) > 0.0005;
        });
        if (rescaled) {
          // Rebuild over at least the history already stored, so a dividend never shortens a longer download.
          const [{ first }] = await db.select({ first: min(researchPrices.day) }).from(researchPrices).where(eq(researchPrices.symbol, symbol));
          const firstSec = first ? Math.floor(new Date(first + "T00:00:00Z").getTime() / 1000) : fullFrom;
          ({ bars, currency, exchange } = await yahooDaily(symbol, Math.min(fullFrom, firstSec)));
          rebuild = true;
        }
      }
      // Upserts overwrite every day the provider returned; on a rebuild, rows older than the new
      // window are then removed. Readers never see an empty history (no delete-then-insert gap),
      // and no explicit transaction is needed (the local embedded database runs one connection).
      for (let i = 0; i < bars.length; i += 1000) {
        await db
          .insert(researchPrices)
          .values(bars.slice(i, i + 1000).map((b) => ({ symbol, day: b.day, close: b.close, volume: b.volume })))
          .onConflictDoUpdate({
            target: [researchPrices.symbol, researchPrices.day],
            set: { close: sql`excluded.close`, volume: sql`excluded.volume` },
          });
      }
      if (rebuild && bars.length) await db.delete(researchPrices).where(and(eq(researchPrices.symbol, symbol), sql`${researchPrices.day} < ${bars[0].day}`));
      await recordFetch(symbol, "prices", bars.length ? "ok" : "empty", null, { currency, exchange });
      fetched++;
    } catch (err) {
      failed.push(symbol);
      await recordFetch(symbol, "prices", "error", String((err as Error).message ?? err).slice(0, 200));
    }
  }));
  return { checked: symbols.length, fetched, failed };
}

/** Refresh fundamentals for symbols not refreshed within `maxAgeDays`. */
export async function syncResearchFundamentals(symbols: string[], maxAgeDays = 3, concurrency = 4): Promise<SyncStats> {
  const db = await getDb();
  const records = await fetchRecords(symbols, "fundamentals");
  // Records fetched before the metric list last changed lack the new metrics: refetch them now.
  const stale = symbols.filter((s) => isStale(records.get(s), maxAgeDays * 24 * HOUR) || records.get(s)!.fetchedAt < FUNDAMENTAL_METRICS_SINCE);
  const failed: string[] = [];
  let fetched = 0;
  await mapLimit(stale, concurrency, (symbol) => once(`fundamentals:${symbol}`, async () => {
    try {
      const points = await yahooFundamentals(symbol);
      for (let i = 0; i < points.length; i += 500) {
        await db
          .insert(researchFundamentals)
          .values(points.slice(i, i + 500).map((p) => ({ symbol, metric: p.metric, asOf: p.asOf, value: p.value, currency: p.currency })))
          .onConflictDoUpdate({
            target: [researchFundamentals.symbol, researchFundamentals.metric, researchFundamentals.asOf],
            set: { value: sql`excluded.value`, currency: sql`excluded.currency` },
          });
      }
      await recordFetch(symbol, "fundamentals", points.length ? "ok" : "empty", null);
      fetched++;
    } catch (err) {
      failed.push(symbol);
      await recordFetch(symbol, "fundamentals", "error", String((err as Error).message ?? err).slice(0, 200));
    }
  }));
  return { checked: symbols.length, fetched, failed };
}

export interface PriceSeries {
  days: string[];
  closes: number[];
  volumes: (number | null)[];
}

export async function loadPriceSeries(symbols: string[], sinceDay: string): Promise<Map<string, PriceSeries>> {
  const db = await getDb();
  const rows = symbols.length
    ? await db
        .select()
        .from(researchPrices)
        .where(and(inArray(researchPrices.symbol, symbols), sql`${researchPrices.day} >= ${sinceDay}`))
        .orderBy(researchPrices.symbol, researchPrices.day)
    : [];
  const out = new Map<string, PriceSeries>();
  for (const r of rows) {
    let s = out.get(r.symbol);
    if (!s) out.set(r.symbol, (s = { days: [], closes: [], volumes: [] }));
    s.days.push(r.day);
    s.closes.push(r.close);
    s.volumes.push(r.volume);
  }
  return out;
}

export type FundamentalSeries = Map<string, { asOf: string; value: number; currency: string | null; filed?: string }[]>;

export async function loadFundamentals(symbols: string[]): Promise<Map<string, FundamentalSeries>> {
  const db = await getDb();
  const rows = symbols.length
    ? await db.select().from(researchFundamentals).where(inArray(researchFundamentals.symbol, symbols)).orderBy(researchFundamentals.asOf)
    : [];
  const out = new Map<string, FundamentalSeries>();
  for (const r of rows) {
    let m = out.get(r.symbol);
    if (!m) out.set(r.symbol, (m = new Map()));
    let arr = m.get(r.metric);
    if (!arr) m.set(r.metric, (arr = []));
    arr.push({ asOf: r.asOf, value: r.value, currency: r.currency });
  }
  return out;
}

/** Trading currency per symbol, as reported by the price provider. */
export async function loadCurrencies(symbols: string[]): Promise<Map<string, string>> {
  const records = await fetchRecords(symbols, "prices");
  const out = new Map<string, string>();
  for (const [s, r] of records) if (typeof r.meta?.currency === "string") out.set(s, r.meta.currency);
  return out;
}

export async function fetchTimes(symbols: string[], kind: "prices" | "fundamentals") {
  const records = await fetchRecords(symbols, kind);
  return new Map([...records].map(([s, r]) => [s, { at: r.fetchedAt.toISOString(), status: r.status }]));
}
