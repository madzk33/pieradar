/**
 * Builds src/lib/research/universe.generated.json from the curated seed:
 * keeps only instruments Trading 212 actually offers (from its instrument
 * list, cached in .data/t212-instruments.json) AND that Yahoo prices.
 *
 *   npm run research:universe
 */
import { readFileSync, writeFileSync } from "node:fs";
import { ETF_SEED, MARKETS, UNIVERSE_SEED, type Market } from "../src/lib/research/universe-seed";

type T212Instrument = { ticker: string; shortName: string; name: string; currencyCode: string; type: string };

const t212 = JSON.parse(readFileSync(".data/t212-instruments.json", "utf8")) as T212Instrument[];
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

function marketOf(t212Ticker: string): Market | null {
  const country = /_([A-Z]{2})_EQ$/.exec(t212Ticker)?.[1];
  if (country) return (({ US: "US", CA: "CA", BE: "BE", AT: "AT", PT: "PT" }) as Record<string, Market>)[country] ?? null;
  const venue = /^[A-Z0-9.]+?([a-z])_EQ$/.exec(t212Ticker)?.[1];
  return (({ l: "UK", d: "DE", p: "FR", a: "NL", e: "ES", s: "CH" }) as Record<string, Market>)[venue ?? ""] ?? null;
}

const index = new Map<string, T212Instrument>();
for (const i of t212) {
  const m = marketOf(i.ticker);
  if (m) index.set(`${m}|${i.type}|${norm(i.shortName)}`, i);
}

const yahooSymbol = (local: string, market: Market) =>
  local.replace(/\.$/, "").replace(".", "-") + MARKETS[market].yahooSuffix;

type Entry = { id: string; local: string; market: Market; kind: "stock" | "etf"; sector: string; name: string; t212Ticker: string };
const candidates: Entry[] = [];
const notOnT212: string[] = [];

for (const [market, rows] of Object.entries(UNIVERSE_SEED) as [Market, [string, string][]][]) {
  for (const [local, sector] of rows) {
    const hit = index.get(`${market}|STOCK|${norm(local)}`);
    if (!hit) notOnT212.push(`${local} (${market})`);
    else candidates.push({ id: yahooSymbol(local, market), local, market, kind: "stock", sector, name: hit.name, t212Ticker: hit.ticker });
  }
}
for (const [local, market, label] of ETF_SEED) {
  const hit = index.get(`${market}|ETF|${norm(local)}`);
  if (!hit) notOnT212.push(`${local} (${market} ETF)`);
  else candidates.push({ id: yahooSymbol(local, market), local, market, kind: "etf", sector: "ETF", name: label, t212Ticker: hit.ticker });
}

// Yahoo check: batch quotes (20 symbols per request).
const UA = { "User-Agent": "Mozilla/5.0 (compatible; PieRadar/1.0)" };
const priced = new Map<string, string>();
for (let i = 0; i < candidates.length; i += 20) {
  const chunk = candidates.slice(i, i + 20).map((c) => c.id);
  const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/spark?symbols=${encodeURIComponent(chunk.join(","))}&range=5d&interval=1d`, { headers: UA });
  const json = res.ok ? ((await res.json()) as Record<string, { close?: (number | null)[] }>) : {};
  for (const [sym, r] of Object.entries(json)) if (r?.close?.some((c) => c != null)) priced.set(sym, sym);
  await new Promise((r) => setTimeout(r, 300));
}
const noYahoo = candidates.filter((c) => !priced.has(c.id)).map((c) => `${c.id}`);
const universe = candidates.filter((c) => priced.has(c.id));

writeFileSync("src/lib/research/universe.generated.json", JSON.stringify(universe, null, 1) + "\n");
const byMarket: Record<string, number> = {};
for (const u of universe) byMarket[u.market] = (byMarket[u.market] ?? 0) + 1;
console.log(`universe: ${universe.length} instruments`, JSON.stringify(byMarket));
console.log(`not offered by Trading 212 (${notOnT212.length}):`, notOnT212.join(", ") || "none");
console.log(`no Yahoo prices (${noYahoo.length}):`, noYahoo.join(", ") || "none");
