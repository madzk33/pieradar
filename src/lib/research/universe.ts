import generated from "./universe.generated.json";
import { MARKETS, type Market } from "./universe-seed";

export interface UniverseEntry {
  /** Provider (Yahoo) symbol, the research engine's primary key. */
  id: string;
  local: string;
  market: Market;
  kind: "stock" | "etf";
  sector: string;
  name: string;
  t212Ticker: string;
}

export const UNIVERSE = generated as UniverseEntry[];
export const UNIVERSE_BY_ID = new Map(UNIVERSE.map((u) => [u.id, u]));
export const UNIVERSE_VERSION = `u${UNIVERSE.length}`;

export const BENCHMARKS: Record<Market, string> = Object.fromEntries(
  Object.entries(MARKETS).map(([m, v]) => [m, v.benchmark]),
) as Record<Market, string>;

export const ALL_MARKETS = Object.keys(MARKETS) as Market[];
export const MARKET_LABELS = Object.fromEntries(Object.entries(MARKETS).map(([m, v]) => [m, v.label])) as Record<Market, string>;
export const SECTORS = [...new Set(UNIVERSE.filter((u) => u.kind === "stock").map((u) => u.sector))].sort();

/** Trading currency by market, used when the provider hasn't told us yet (London trades in pence). */
export const DEFAULT_CURRENCY: Record<Market, string> = { US: "USD", UK: "GBp", DE: "EUR", FR: "EUR", NL: "EUR", ES: "EUR", CH: "CHF", CA: "CAD", BE: "EUR", AT: "EUR", PT: "EUR" } as Record<Market, string>;

export type { Market };
