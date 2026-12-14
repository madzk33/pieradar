/**
 * Yahoo Finance access for the research engine. Real data only: there is no
 * synthetic fallback here. A failure is reported as missing data and surfaces
 * in the run as "unavailable".
 */

const UA = { "User-Agent": "Mozilla/5.0 (compatible; PieRadar/2.0)" };
const BASE = "https://query1.finance.yahoo.com";

export async function yahooJson<T>(path: string, attempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(BASE + path, { headers: UA, signal: AbortSignal.timeout(15_000) });
      if (res.status === 429 || res.status >= 500) throw new Error(`Yahoo HTTP ${res.status}`);
      if (!res.ok) throw Object.assign(new Error(`Yahoo HTTP ${res.status}`), { permanent: true });
      return (await res.json()) as T;
    } catch (err) {
      lastErr = err;
      if ((err as { permanent?: boolean }).permanent) break;
      await new Promise((r) => setTimeout(r, 600 * 2 ** i));
    }
  }
  throw lastErr;
}

type ChartResult = {
  chart: {
    result?: {
      meta: { currency?: string; exchangeName?: string; regularMarketPrice?: number; chartPreviousClose?: number; regularMarketTime?: number };
      timestamp?: number[];
      indicators: { quote: { close: (number | null)[]; volume?: (number | null)[] }[]; adjclose?: { adjclose: (number | null)[] }[] };
    }[];
  };
};

export interface DailyBar {
  day: string;
  close: number;
  volume: number | null;
}

/** Adjusted daily closes from `fromUnix` (seconds) to today, excluding today's partial bar. */
export async function yahooDaily(symbol: string, fromUnix: number) {
  const to = Math.floor(Date.now() / 1000);
  const json = await yahooJson<ChartResult>(
    `/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${fromUnix}&period2=${to}&interval=1d&events=div,split`,
  );
  const r = json.chart.result?.[0];
  const today = new Date().toISOString().slice(0, 10);
  const bars: DailyBar[] = [];
  if (r?.timestamp) {
    const closes = r.indicators.adjclose?.[0]?.adjclose ?? r.indicators.quote[0].close;
    const vols = r.indicators.quote[0].volume ?? [];
    r.timestamp.forEach((ts, i) => {
      const c = closes[i];
      const day = new Date(ts * 1000).toISOString().slice(0, 10);
      if (c != null && Number.isFinite(c) && day < today) bars.push({ day, close: c, volume: vols[i] ?? null });
    });
  }
  return { bars, currency: r?.meta.currency ?? null, exchange: r?.meta.exchangeName ?? null };
}

export interface LiveQuote {
  price: number;
  prevClose: number;
  at: string;
}

/** Batched live quotes (20 symbols per request). Missing symbols are simply absent. */
export async function yahooQuotes(symbols: string[]): Promise<Map<string, LiveQuote>> {
  const out = new Map<string, LiveQuote>();
  for (let i = 0; i < symbols.length; i += 20) {
    const chunk = symbols.slice(i, i + 20);
    try {
      const json = await yahooJson<Record<string, { close?: (number | null)[]; chartPreviousClose?: number; timestamp?: number[] }>>(
        `/v8/finance/spark?symbols=${encodeURIComponent(chunk.join(","))}&range=1d&interval=1d`,
        2,
      );
      for (const [sym, r] of Object.entries(json)) {
        const price = r?.close?.filter((c): c is number => c != null).at(-1);
        if (price && r.chartPreviousClose) {
          out.set(sym, { price, prevClose: r.chartPreviousClose, at: new Date((r.timestamp?.at(-1) ?? Date.now() / 1000) * 1000).toISOString() });
        }
      }
    } catch {
      // missing quotes are reported per symbol by the caller
    }
  }
  return out;
}

/** Fundamental + valuation series this engine uses (Yahoo "fundamentals-timeseries"). */
export const FUNDAMENTAL_METRICS = [
  // income statement
  "annualTotalRevenue",
  "annualGrossProfit",
  "annualOperatingIncome",
  "annualNetIncome",
  "annualEBITDA",
  "annualDilutedEPS",
  "annualDilutedAverageShares",
  // cash flow & balance sheet
  "annualFreeCashFlow",
  "annualTotalDebt",
  "annualCashAndCashEquivalents",
  "annualStockholdersEquity",
  "annualInvestedCapital",
  "annualCashDividendsPaid", // reported as a negative cash flow
  // trailing twelve months
  "trailingTotalRevenue",
  "trailingNetIncome",
  "trailingFreeCashFlow",
  // valuation measures (quarterly history)
  "trailingMarketCap",
  "trailingEnterpriseValue",
  "trailingPeRatio",
  "trailingForwardPeRatio", // derived from analyst estimates
  "trailingPsRatio",
  "trailingPbRatio",
  "trailingEnterprisesValueEBITDARatio",
] as const;
export type FundamentalMetric = (typeof FUNDAMENTAL_METRICS)[number];

type TimeseriesResult = {
  timeseries: {
    result?: { meta: { type: string[] }; [k: string]: unknown }[];
  };
};

export interface FundamentalPoint {
  metric: FundamentalMetric;
  asOf: string;
  value: number;
  currency: string | null;
}

export async function yahooFundamentals(symbol: string): Promise<FundamentalPoint[]> {
  const p1 = Math.floor(Date.UTC(new Date().getUTCFullYear() - 6, 0, 1) / 1000);
  const p2 = Math.floor(Date.now() / 1000) + 86_400;
  const json = await yahooJson<TimeseriesResult>(
    `/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(symbol)}?type=${FUNDAMENTAL_METRICS.join(",")}&period1=${p1}&period2=${p2}`,
  );
  const out: FundamentalPoint[] = [];
  for (const series of json.timeseries.result ?? []) {
    const metric = series.meta.type[0] as FundamentalMetric;
    const points = (series[metric] as ({ asOfDate: string; currencyCode?: string; reportedValue?: { raw?: number } } | null)[] | undefined) ?? [];
    for (const p of points) {
      const v = p?.reportedValue?.raw;
      if (p && typeof v === "number" && Number.isFinite(v)) out.push({ metric, asOf: p.asOfDate, value: v, currency: p.currencyCode ?? null });
    }
  }
  return out;
}

/** Spot FX rate: 1 unit of `from` in `to`. Handles pence (GBp/GBX). */
export async function yahooFx(from: string, to: string): Promise<number> {
  const pence = (c: string) => c === "GBp" || c === "GBX";
  const f = pence(from) ? "GBP" : from.toUpperCase();
  const t = pence(to) ? "GBP" : to.toUpperCase();
  let rate = 1;
  if (f !== t) {
    const json = await yahooJson<ChartResult>(`/v8/finance/chart/${f}${t}=X?range=1d&interval=1d`, 2);
    const p = json.chart.result?.[0]?.meta.regularMarketPrice;
    if (!p) throw new Error(`No FX rate for ${f}/${t}`);
    rate = p;
  }
  if (pence(from)) rate /= 100;
  if (pence(to)) rate *= 100;
  return rate;
}

export const quotePageUrl = (symbol: string) => `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}`;
export const financialsPageUrl = (symbol: string) => `https://finance.yahoo.com/quote/${encodeURIComponent(symbol)}/financials`;
