/**
 * Data for the long, out-of-sample back-test: US stocks that were in the
 * S&P 500 at each point in time (not today's survivors), with financials as
 * first filed with the SEC and valuations computed month by month from them.
 *
 * Sources (all free):
 *  - Index membership: github.com/fja05680/sp500 (MIT), point-in-time S&P 500
 *    member lists since 1996, from Andreas Clenow's dataset and Wikipedia.
 *  - Prices: Yahoo daily chart (dividend-adjusted closes for returns, raw
 *    closes plus split history for market values).
 *  - Financials: SEC EDGAR company facts (see edgar.ts).
 *
 * Yahoo only has prices for symbols that still trade, so members that were
 * later delisted or taken over have no data. They can't be tested and are
 * counted month by month as a coverage gap. Renamed companies are followed to
 * their current symbol, and reused tickers are excluded (identity.ts).
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { yahooJson } from "../data/yahoo";
import type { FundamentalSeries, PriceSeries } from "../data/store";
import { UNIVERSE_BY_ID, type UniverseEntry } from "../universe";
import type { BacktestData } from "../backtest";
import { edgarCompany, sectorFromSic, tickerToCik, type EdgarPoint } from "./edgar";
import { dataSymbol, PREDECESSOR_CIKS, shareRatio, SHARE_UNIT } from "./identity";
import { bringUpToDate } from "./recent-members";

/** The twice-yearly momentum review points this at a fresh folder: files here are never refreshed. */
const CACHE = path.resolve(process.env.LONGTEST_CACHE_DIR ?? path.join(process.cwd(), ".data", "longtest"));
const MEMBERSHIP_URL = "https://raw.githubusercontent.com/fja05680/sp500/master/S%26P%20500%20Historical%20Components%20%26%20Changes%20(Updated).csv";
const PRICE_FROM = "2007-01-01";

async function cached<T>(file: string, load: () => Promise<T>): Promise<T> {
  const full = path.join(CACHE, file);
  try {
    return JSON.parse(await fs.readFile(full, "utf8")) as T;
  } catch {
    const v = await load();
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, JSON.stringify(v));
    return v;
  }
}

/** Point-in-time S&P 500 member lists: [date, symbols] rows, symbols in Yahoo/SEC format (BRK.B → BRK-B). */
export async function sp500Membership(): Promise<{ date: string; symbols: string[] }[]> {
  const csv = await cached("sp500-membership.json", async () => {
    const res = await fetch(MEMBERSHIP_URL, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`S&P 500 membership download failed: HTTP ${res.status}`);
    return res.text();
  });
  return parseMembership(csv);
}

export function parseMembership(csv: string): { date: string; symbols: string[] }[] {
  const rows: { date: string; symbols: string[] }[] = [];
  for (const line of csv.split(/\r?\n/).slice(1)) {
    const m = line.match(/^(\d{4}-\d{2}-\d{2}),"?([^"]*)"?$/);
    if (!m) continue;
    rows.push({ date: m[1], symbols: m[2].split(",").map((t) => t.trim().toUpperCase().replace(/\./g, "-")).filter(Boolean) });
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

interface RawPrices {
  days: string[];
  adj: number[];
  close: number[];
  volume: (number | null)[];
  /** Splits: day and ratio (new shares per old share). */
  splits: { day: string; ratio: number }[];
}

type Chart = {
  chart: {
    result?: {
      timestamp?: number[];
      events?: { splits?: Record<string, { date: number; numerator: number; denominator: number }> };
      indicators: { quote: { close: (number | null)[]; volume?: (number | null)[] }[]; adjclose?: { adjclose: (number | null)[] }[] };
    }[];
  };
};

export async function rawPrices(symbol: string): Promise<RawPrices | null> {
  return cached(`prices/${symbol.replace(/[^A-Za-z0-9^._-]/g, "_")}.json`, async () => {
    const from = Math.floor(Date.parse(PRICE_FROM) / 1000);
    const to = Math.floor(Date.now() / 1000);
    let json: Chart;
    try {
      json = await yahooJson<Chart>(`/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${from}&period2=${to}&interval=1d&events=split`);
    } catch (err) {
      // Only "no such symbol" is remembered; rate limits and timeouts must fail loudly, not shrink the universe.
      if (/HTTP (400|404)/.test(String((err as Error).message))) return null;
      throw err;
    }
    const r = json.chart.result?.[0];
    if (!r?.timestamp) return null;
    const today = new Date().toISOString().slice(0, 10);
    const q = r.indicators.quote[0];
    const adj = r.indicators.adjclose?.[0]?.adjclose ?? q.close;
    const out: RawPrices = { days: [], adj: [], close: [], volume: [], splits: [] };
    r.timestamp.forEach((ts, i) => {
      const day = new Date(ts * 1000).toISOString().slice(0, 10);
      const a = adj[i];
      const c = q.close[i];
      if (a != null && c != null && Number.isFinite(a) && Number.isFinite(c) && a > 0 && c > 0 && day < today) {
        out.days.push(day);
        out.adj.push(a);
        out.close.push(c);
        out.volume.push(q.volume?.[i] ?? null);
      }
    });
    out.splits = Object.values(r.events?.splits ?? {})
      .filter((s) => s.numerator > 0 && s.denominator > 0)
      .map((s) => ({ day: new Date(s.date * 1000).toISOString().slice(0, 10), ratio: s.numerator / s.denominator }))
      .sort((a, b) => a.day.localeCompare(b.day));
    return out.days.length ? out : null;
  });
}

async function mapLimit<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

/** Latest point filed before `day` (a filing made that day may have come after the close) (and, optionally, no older than `maxAgeDays`). */
function knownAt(pts: EdgarPoint[] | undefined, day: string, maxAgeDays = Infinity): EdgarPoint | null {
  if (!pts) return null;
  let best: EdgarPoint | null = null;
  for (const p of pts) if (p.filed < day && (!best || p.asOf >= best.asOf)) best = p;
  if (best && (Date.parse(day) - Date.parse(best.asOf)) / 86_400_000 > maxAgeDays) return null;
  return best;
}

/** New shares per share held on `day`, counting only real splits since then. */
const splitFactor = (symbol: string, splits: RawPrices["splits"], day: string) => splits.filter((s) => s.day > day).reduce((a, s) => a * shareRatio(symbol, s), 1);

/**
 * Shares outstanding as known on a day, on today's split basis. Filings
 * sometimes report counts in thousands or millions by mistake, so a count is
 * used only if something else backs it: net income ÷ earnings per share, or
 * another reported count. With neither, it must be near the recent median.
 */
function shareCounts(symbol: string, series: Record<string, EdgarPoint[]>, splits: RawPrices["splits"]): (day: string) => number | null {
  const unit = SHARE_UNIT[symbol] ?? 1;
  // Cover and balance-sheet counts are as of their own date; averages and EPS are restated for splits up to the filing.
  const normalise = (pts: EdgarPoint[] | undefined, countedOn: (p: EdgarPoint) => string, u = 1) =>
    (pts ?? []).map((p) => ({ ...p, value: p.value * u * splitFactor(symbol, splits, countedOn(p)) }));
  const sources = [
    normalise(series._sharesCover, (p) => p.asOf),
    normalise(series._sharesDiluted, (p) => p.filed, unit),
    normalise(series._sharesBalance, (p) => p.asOf),
  ];
  const all = sources.flat().sort((a, b) => a.asOf.localeCompare(b.asOf));
  const implied = (day: string) => {
    const eps = knownAt(series.annualDilutedEPS, day, 550);
    const net = eps && knownAt((series.annualNetIncome ?? []).filter((p) => p.asOf === eps.asOf), day);
    return eps && net && Math.abs(eps.value) >= 0.1 && net.value / eps.value > 0 ? (net.value / eps.value) * unit * splitFactor(symbol, splits, eps.filed) : null;
  };
  const near = (a: number, b: number | null, k: number) => b != null && a < b * k && a > b / k;
  return (day) => {
    const now = sources.map((src) => knownAt(src, day, 200)?.value ?? null);
    const ref = implied(day);
    const recent = all.filter((p) => p.filed < day).slice(-7).map((p) => p.value).sort((a, b) => a - b);
    const mid = recent[Math.floor(recent.length / 2)] ?? null;
    const first = (ok: (v: number, i: number) => boolean) => now.find((v, i): v is number => v != null && ok(v, i));
    return (
      first((v) => near(v, ref, 1.6)) ??
      first((v, i) => now.some((o, j) => j !== i && near(v, o, 1.5))) ?? // a merger can outdate last year's earnings per share
      ref ??
      first((v) => near(v, mid, 3)) ??
      null
    );
  };
}

/**
 * Month-end valuation snapshots from filed figures and that day's actual
 * actual price. Yahoo closes are adjusted for every later split and spin-off,
 * so those are undone; the reported share count is then adjusted for real
 * splits (not spin-offs) between the day it was counted and `day`.
 * Exported for tests.
 */
export function valuationSnapshots(symbol: string, series: Record<string, EdgarPoint[]>, px: RawPrices): Map<string, { asOf: string; value: number; currency: string; filed: string }[]> {
  const out = new Map<string, { asOf: string; value: number; currency: string; filed: string }[]>();
  const push = (metric: string, day: string, v: number | null) => {
    if (v == null || !Number.isFinite(v)) return;
    const list = out.get(metric) ?? [];
    list.push({ asOf: day, value: v, currency: "USD", filed: day });
    out.set(metric, list);
  };
  const countAt = shareCounts(symbol, series, px.splits);
  for (let i = 0; i < px.days.length; i++) {
    const day = px.days[i];
    const next = px.days[i + 1];
    if (next && next.slice(0, 7) === day.slice(0, 7)) continue; // month-ends only
    const normal = countAt(day);
    if (!normal) continue;
    // Actual price that day, and the share count on that day's basis.
    const price = px.close[i] * px.splits.filter((s) => s.day > day).reduce((a, s) => a * s.ratio, 1);
    const mc = (price * normal) / splitFactor(symbol, px.splits, day);
    if (!(mc > 0)) continue;
    const ni = knownAt(series.trailingNetIncome, day, 200)?.value ?? null;
    const rev = knownAt(series.trailingTotalRevenue, day, 200)?.value ?? null;
    const eq = knownAt(series._equity, day, 200)?.value ?? null;
    const debt = knownAt(series._debt, day, 200)?.value ?? 0;
    const cash = knownAt(series._cash, day, 200)?.value ?? 0;
    const ebitda = knownAt(series._ttmEbitda, day, 200)?.value ?? null;
    const ev = mc + debt - cash;
    push("trailingMarketCap", day, mc);
    push("trailingEnterpriseValue", day, ev);
    push("trailingPeRatio", day, ni != null && ni > 0 ? mc / ni : null);
    push("trailingPsRatio", day, rev != null && rev > 0 ? mc / rev : null);
    push("trailingPbRatio", day, eq != null && eq > 0 ? mc / eq : null);
    push("trailingEnterprisesValueEBITDARatio", day, ebitda != null && ebitda > 0 ? ev / ebitda : null);
  }
  return out;
}

/** Per-share figures on today's share basis, so a split doesn't read as dilution or an earnings collapse. */
export function splitAdjusted(symbol: string, metric: string, pts: EdgarPoint[], splits: RawPrices["splits"]): EdgarPoint[] {
  const dir = metric === "annualDilutedAverageShares" ? 1 : metric === "annualDilutedEPS" ? -1 : 0;
  if (!dir) return pts;
  return pts.map((p) => ({ ...p, value: p.value * Math.pow(splits.filter((s) => s.day > p.filed).reduce((a, s) => a * shareRatio(symbol, s), 1), dir) }));
}

const BENCH = ["^GSPC", "^SP500TR", "URTH"];

export async function loadSp500Data(window: { from: string; to: string; /** Add index changes newer than the membership file (live reviews only). */ liveMembers?: boolean }, log: (msg: string) => void = () => {}): Promise<BacktestData> {
  log("Loading S&P 500 membership history…");
  const file = await sp500Membership();
  const membership = window.liveMembers ? await bringUpToDate(file, log) : file;
  // Rows from a year before the window (the engine needs history) to the end of the window.
  const startRow = Math.max(0, membership.findIndex((r) => r.date > window.from) - 1);
  const rows = membership.slice(startRow).filter((r) => r.date <= window.to);
  const symbols = [...new Set(rows.flatMap((r) => r.symbols.map((s) => dataSymbol(s, r.date))).filter((s): s is string => !!s))].sort();
  log(`${new Set(rows.flatMap((r) => r.symbols)).size} tickers were S&P 500 members between ${window.from} and ${window.to}.`);

  const ciks = await tickerToCik();
  log("Fetching prices (cached after the first run)…");
  let done = 0;
  const prices = await mapLimit([...symbols, ...BENCH], 4, async (s) => {
    const p = await rawPrices(s);
    if (++done % 100 === 0) log(`  prices ${done}/${symbols.length + BENCH.length}`);
    return p;
  });
  const priceOf = new Map([...symbols, ...BENCH].map((s, i) => [s, prices[i]]));

  log("Fetching SEC filings (cached after the first run)…");
  done = 0;
  const withPrices = symbols.filter((s) => priceOf.get(s) && ciks.has(s));
  const companies = await mapLimit(withPrices, 2, async (s) => {
    const c = await edgarCompany(ciks.get(s)!, PREDECESSOR_CIKS[s], window.to);
    if (++done % 50 === 0) log(`  filings ${done}/${withPrices.length}`);
    return c;
  });

  const universe: UniverseEntry[] = [];
  const series = new Map<string, PriceSeries>();
  const funds = new Map<string, FundamentalSeries>();
  withPrices.forEach((s, i) => {
    const c = companies[i];
    const px = priceOf.get(s)!;
    if (!c || !c.series.annualTotalRevenue?.length) return;
    const f: FundamentalSeries = new Map();
    for (const [metric, pts] of Object.entries(c.series)) {
      if (metric.startsWith("_")) continue;
      f.set(metric, splitAdjusted(s, metric, pts, px.splits).map((p) => ({ asOf: p.asOf, value: p.value, currency: "USD", filed: p.filed })));
    }
    for (const [metric, pts] of valuationSnapshots(s, c.series, px)) f.set(metric, pts);
    funds.set(s, f);
    series.set(s, { days: px.days, closes: px.adj, volumes: px.volume });
    const known = UNIVERSE_BY_ID.get(s);
    universe.push({ id: s, local: s, market: "US", kind: "stock", sector: known?.sector ?? sectorFromSic(c.sic), name: known?.name ?? c.name, t212Ticker: known?.t212Ticker ?? "" });
  });
  const usable = new Set(universe.map((u) => u.id));
  log(`${usable.size} of ${symbols.length} symbols have prices and SEC filings.`);

  const benches = new Map<string, PriceSeries>();
  for (const b of BENCH) {
    const px = priceOf.get(b);
    if (px) benches.set(b, { days: px.days, closes: px.adj, volumes: px.volume });
  }

  const rowAt = (day: string) => {
    let lo = 0;
    let hi = membership.length - 1;
    let best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (membership[mid].date <= day) {
        best = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return best >= 0 ? membership[best].symbols : [];
  };
  // A member counts as covered on a day only if its price history reaches back to it.
  const covered = (s: string, day: string) => usable.has(s) && series.get(s)!.days[0] <= day;
  const memo = new Map<string, Set<string>>();
  const membersAt = (day: string) => {
    let m = memo.get(day);
    if (!m) memo.set(day, (m = new Set(rowAt(day).map((s) => dataSymbol(s, day)).filter((s): s is string => !!s && covered(s, day)))));
    return m;
  };

  return {
    id: "sp500-pit",
    label: "S&P 500 members at the time (US), financials as filed with the SEC up to then",
    universe,
    series,
    benches,
    funds,
    currencies: new Map(universe.map((u) => [u.id, "USD"])),
    toUsd: { USD: 1 },
    membersAt,
    missingAt: (day) => rowAt(day).length - membersAt(day).size,
    maxValuationAgeDays: 45,
    priceStudy: false,
    assumptions: [
      "Universe: the stocks in the S&P 500 at each month-end (point-in-time membership), not today's members.",
      "Financial figures as the company's SEC filings showed them at the time, usable from the day after filing; later restatements count only once filed. Valuations (P/E, P/S, P/B, EV/EBITDA) are computed each month-end from those figures and that day's price.",
    ],
    limitations: [
      "Most members later delisted or taken over are missing, because no free source keeps their prices. The equal-weight baseline has the same gap, so it mostly affects absolute returns; it flatters stock-picking only to the extent the engine would have picked companies that later failed.",
      "About 1–5% of covered members can't be scored in a given month because their filings lack a usable revenue or share count. Visa, Berkshire Hathaway and Constellation Brands are missing for most or all of the test for this reason.",
      "US stocks only: free point-in-time financials for other markets aren't available.",
      "Sectors for stocks outside today's research universe come from SEC industry codes (approximate). Debt is approximated from the reported debt lines.",
    ],
  };
}
