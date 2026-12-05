/**
 * Data for the single-stock page. Works for any stock the site knows about:
 * one held by an indexed pie (instruments table) or one in the research
 * universe. Prices and financials come from the research data cache, which is
 * refreshed on view when stale (prices every 12h, financials every 3 days),
 * and the quote is fetched live. Stocks outside the research universe are
 * downloaded the first time they're viewed, capped per hour so crawlers can't
 * trigger unlimited provider calls; beyond the cap the page uses the pie
 * index's own price history.
 */
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import { getDb, schema } from "./db/client";
import { cached } from "./cache";
import { UNIVERSE, UNIVERSE_BY_ID, BENCHMARKS, DEFAULT_CURRENCY, MARKET_LABELS, type UniverseEntry, type Market } from "./research/universe";
import { MARKETS } from "./research/universe-seed";
import { fetchTimes, loadCurrencies, loadFundamentals, loadPriceSeries, syncResearchFundamentals, syncResearchPrices } from "./research/data/store";
import { quotePageUrl, financialsPageUrl, yahooQuotes, type LiveQuote } from "./research/data/yahoo";
import { computeTechnicals } from "./research/engine/technicals";
import { classifyDip, computeFundamentals } from "./research/engine/fundamentals";
import { assessValuation, median, rawValuation } from "./research/engine/valuation";
import type { DipAssessment, FundamentalProfile, Technicals, ValuationProfile } from "./research/engine/types";

const { instruments, instrumentPrices, pies, pieHoldings, pieMetrics } = schema;

/** First-time downloads for stocks outside the research universe, per process per hour. */
const FIRST_FETCHES_PER_HOUR = 30;
const quota = ((globalThis as unknown as { __stockFirstFetch?: { hour: number; n: number } }).__stockFirstFetch ??= { hour: 0, n: 0 });
function takeFirstFetch(): boolean {
  const hour = Math.floor(Date.now() / 3_600_000);
  if (quota.hour !== hour) Object.assign(quota, { hour, n: 0 });
  if (quota.n >= FIRST_FETCHES_PER_HOUR) return false;
  quota.n++;
  return true;
}

export interface StockPieRow {
  id: string;
  name: string;
  creatorName: string;
  weight: number;
  y1: number | null;
}

export interface StockPageData {
  /** Market-data symbol (Yahoo format), used for quotes and source links. */
  symbol: string;
  /** Short display ticker. */
  ticker: string;
  /** Ticker used in pie holdings, when the stock is held by indexed pies. */
  pieTicker: string | null;
  name: string;
  exchange: string | null;
  market: string | null;
  currency: string;
  sector: string;
  domain: string | null;
  color: string | null;
  quote: LiveQuote | null;
  history: { day: string; close: number }[];
  tech: Technicals | null;
  fund: FundamentalProfile | null;
  val: ValuationProfile | null;
  /** Currency the market value is reported in. */
  valCurrency: string | null;
  dip: DipAssessment | null;
  inResearchUniverse: boolean;
  /** Funds/ETFs have no company financials. */
  isFund: boolean;
  pies: { total: number; top: StockPieRow[] };
  sources: { quote: string; financials: string };
  pricesThrough: string | null;
}

function marketOf(symbol: string): Market | null {
  const dot = symbol.lastIndexOf(".");
  const suffix = dot > 0 ? symbol.slice(dot) : "";
  for (const [m, v] of Object.entries(MARKETS)) if (v.yahooSuffix === suffix) return m as Market;
  return null;
}

async function resolve(param: string) {
  const db = await getDb();
  // An exact ticker match wins over a market-symbol match (a short ticker can equal another listing's symbol).
  const [inst] = await db
    .select()
    .from(instruments)
    .where(or(eq(instruments.ticker, param), eq(instruments.providerSymbol, param)))
    .orderBy(sql`case when ${instruments.ticker} = ${param} then 0 else 1 end`, asc(instruments.ticker))
    .limit(1);
  const research: UniverseEntry | undefined = UNIVERSE_BY_ID.get(inst?.providerSymbol ?? param) ?? UNIVERSE.find((u) => u.t212Ticker === param);
  if (!inst && !research) return null;
  const symbol = inst?.providerSymbol ?? research!.id;
  // Every pie ticker that maps to this listing (several can share one market symbol).
  const listings = await db.select().from(instruments).where(eq(instruments.providerSymbol, symbol)).orderBy(asc(instruments.ticker));
  const primary = inst ?? listings[0];
  const pieTickers = [...new Set([...(inst ? [inst.ticker] : []), ...listings.map((l) => l.ticker)])];
  return { inst: primary, research, symbol, pieTickers };
}

/** Sector median P/E and P/S across the research universe (latest stored values). */
async function sectorMedians() {
  return cached("stock:sector-medians", 3600, async () => {
    const db = await getDb();
    const rows = await db.execute(sql`
      select distinct on (symbol, metric) symbol, metric, value
      from ${schema.researchFundamentals}
      where metric in ('trailingPeRatio', 'trailingPsRatio')
      order by symbol, metric, as_of desc
    `);
    const list = (Array.isArray(rows) ? rows : (rows as unknown as { rows: unknown[] }).rows) as { symbol: string; metric: string; value: number }[];
    const by = new Map<string, { pe: number[]; ps: number[] }>();
    for (const r of list) {
      const u = UNIVERSE_BY_ID.get(r.symbol);
      if (!u || u.kind !== "stock" || !(r.value > 0)) continue;
      const e = by.get(u.sector) ?? { pe: [], ps: [] };
      (r.metric === "trailingPeRatio" ? e.pe : e.ps).push(Number(r.value));
      by.set(u.sector, e);
    }
    return Object.fromEntries([...by].map(([s, v]) => [s, { pe: median(v.pe), ps: median(v.ps) }])) as Record<string, { pe: number | null; ps: number | null }>;
  });
}

async function piesHolding(tickers: string[]) {
  const db = await getDb();
  const visible = and(eq(pies.status, "active"), isNotNull(pies.lastSyncedAt));
  const where = and(inArray(pieHoldings.ticker, tickers), visible);
  const [{ total }] = await db
    .select({ total: sql<number>`count(distinct ${pieHoldings.pieId})::int` })
    .from(pieHoldings)
    .innerJoin(pies, eq(pies.id, pieHoldings.pieId))
    .where(where);
  const top = await db
    .select({
      id: pies.id,
      name: pies.name,
      creatorName: pies.creatorName,
      weight: pieHoldings.targetWeight,
      y1: pieMetrics.y1,
    })
    .from(pieHoldings)
    .innerJoin(pies, eq(pies.id, pieHoldings.pieId))
    .leftJoin(pieMetrics, eq(pieMetrics.pieId, pies.id))
    .where(where)
    .orderBy(desc(pieHoldings.targetWeight), desc(pies.copiers))
    .limit(10);
  return {
    total,
    top: top.map((r) => ({ ...r, y1: r.y1 == null ? null : Number(r.y1) })),
  };
}

/** Market-data symbol for a ticker/symbol the site knows about, or null. */
export async function resolveStockSymbol(param: string): Promise<string | null> {
  return (await resolve(param))?.symbol ?? null;
}

/** Live quote (cached 20s so a busy page doesn't hammer the provider). */
export async function getStockQuote(symbol: string): Promise<LiveQuote | null> {
  return cached(`stock:quote:${symbol}`, 20, async () => (await yahooQuotes([symbol])).get(symbol) ?? null);
}

export async function getStockPage(param: string): Promise<StockPageData | null> {
  const r = await resolve(param);
  if (!r) return null;
  const { inst, research, symbol, pieTickers } = r;
  const market = research?.market ?? marketOf(symbol);
  const bench = market ? BENCHMARKS[market] : null;
  const isEtf = research?.kind === "etf" || /etf|fund|trust/i.test(inst?.sector ?? "");

  // Bring the cached data up to date (no-ops when fresh, failures back off); a provider outage shouldn't break the page.
  const known = research || (await fetchTimes([symbol], "prices")).has(symbol);
  if (known || takeFirstFetch()) {
    await Promise.allSettled([syncResearchPrices(bench ? [symbol, bench] : [symbol]), isEtf ? null : syncResearchFundamentals([symbol])]);
  }

  const since = new Date(Date.now() - 5.5 * 365 * 86_400_000).toISOString().slice(0, 10);
  const [prices, funds, currencies, quote, medians, held] = await Promise.all([
    loadPriceSeries(bench ? [symbol, bench] : [symbol], since),
    isEtf ? new Map() : loadFundamentals([symbol]),
    loadCurrencies([symbol]),
    getStockQuote(symbol).catch(() => null),
    research
      ? sectorMedians().catch(() => ({}) as Record<string, { pe: number | null; ps: number | null }>)
      : Promise.resolve({} as Record<string, { pe: number | null; ps: number | null }>),
    pieTickers.length ? piesHolding(pieTickers) : Promise.resolve({ total: 0, top: [] }),
  ]);

  // Fall back to the pie index's own daily closes when the research cache has nothing yet.
  let series = prices.get(symbol);
  if (!series && inst) {
    const db = await getDb();
    const rows = await db
      .select({ day: instrumentPrices.day, close: instrumentPrices.close })
      .from(instrumentPrices)
      .where(and(eq(instrumentPrices.ticker, inst.ticker), sql`${instrumentPrices.day} >= ${since}`))
      .orderBy(asc(instrumentPrices.day));
    if (rows.length) series = { days: rows.map((x) => x.day), closes: rows.map((x) => x.close), volumes: rows.map(() => null) };
  }
  const tech = series ? computeTechnicals(series, bench ? prices.get(bench) : undefined, quote?.price) : null;
  const f = funds.get(symbol);
  const fp = f ? computeFundamentals(f) : null;
  const sector = research?.sector ?? inst?.sector ?? "Other";
  let val: ValuationProfile | null = null;
  let dip: DipAssessment | null = null;
  if (fp && f) {
    const raw = rawValuation(f, fp);
    const m = medians[sector] ?? { pe: null, ps: null };
    val = assessValuation(raw, research ? m : { pe: null, ps: null }, fp.revenueCagr3y ?? fp.revenueGrowthYoY, sector);
    if (tech) dip = classifyDip(tech, fp, sector);
  }

  const history = series ? series.days.map((day, i) => ({ day, close: series.closes[i] })) : [];
  // Mark the chart to the live price so it ends where the quote is.
  const today = new Date().toISOString().slice(0, 10);
  if (quote && history.length && history[history.length - 1].day < today) history.push({ day: today, close: quote.price });

  return {
    symbol,
    ticker: inst?.ticker ?? research!.local,
    pieTicker: inst?.ticker ?? null,
    name: inst?.name ?? research!.name,
    exchange: inst?.exchange ?? null,
    market: market ? MARKET_LABELS[market] : null,
    // Yahoo quotes London prices in pence ("GBp"); the site formats pence as GBX.
    currency: ((c) => (c === "GBp" ? "GBX" : c))(currencies.get(symbol) ?? inst?.currency ?? (market ? DEFAULT_CURRENCY[market] : "USD")),
    sector,
    domain: inst?.logoDomain ?? null,
    color: inst?.brandColor ?? null,
    quote,
    history,
    tech,
    fund: fp && fp.years ? fp : null,
    val,
    valCurrency: f?.get("trailingMarketCap")?.at(-1)?.currency ?? null,
    dip,
    inResearchUniverse: !!research,
    isFund: isEtf,
    pies: held,
    sources: {
      quote: quotePageUrl(symbol),
      financials: financialsPageUrl(symbol),
    },
    pricesThrough: series?.days.at(-1) ?? null,
  };
}
