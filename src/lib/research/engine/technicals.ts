import type { PriceSeries } from "../data/store";
import type { Technicals } from "./types";

const TRADING_DAYS = 252;

function sma(values: number[], n: number): number | null {
  if (values.length < n) return null;
  let s = 0;
  for (let i = values.length - n; i < values.length; i++) s += values[i];
  return s / n;
}

/** Wilder's RSI over `n` periods. */
export function rsi(closes: number[], n = 14): number | null {
  if (closes.length < n + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= n;
  loss /= n;
  for (let i = n + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
  }
  if (loss === 0) return 100;
  return 100 - 100 / (1 + gain / loss);
}

function ema(values: number[], n: number): number[] {
  const k = 2 / (n + 1);
  const out: number[] = [];
  values.forEach((v, i) => out.push(i === 0 ? v : v * k + out[i - 1] * (1 - k)));
  return out;
}

/** MACD histogram (12/26/9) at the last bar. */
export function macdHist(closes: number[]): number | null {
  if (closes.length < 35) return null;
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);
  const macd = e12.map((v, i) => v - e26[i]);
  const signal = ema(macd, 9);
  return macd[macd.length - 1] - signal[signal.length - 1];
}

export function logReturns(closes: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < closes.length; i++) out.push(Math.log(closes[i] / closes[i - 1]));
  return out;
}

export function annualVol(closes: number[]): number | null {
  const r = logReturns(closes);
  if (r.length < 60) return null;
  const mean = r.reduce((a, b) => a + b, 0) / r.length;
  const v = r.reduce((a, b) => a + (b - mean) ** 2, 0) / (r.length - 1);
  return Math.sqrt(v * TRADING_DAYS);
}

export function maxDrawdown(closes: number[]): number | null {
  if (closes.length < 2) return null;
  let peak = closes[0];
  let mdd = 0;
  for (const c of closes) {
    peak = Math.max(peak, c);
    mdd = Math.min(mdd, c / peak - 1);
  }
  return mdd;
}

function retOver(closes: number[], bars: number): number | null {
  if (closes.length <= bars) return null;
  return closes[closes.length - 1] / closes[closes.length - 1 - bars] - 1;
}

/** Aligns two series on common days and returns paired daily log returns. */
export function pairedReturns(a: PriceSeries, b: PriceSeries, lastN: number): [number[], number[]] {
  const bByDay = new Map(b.days.map((d, i) => [d, b.closes[i]]));
  const pairs: [number, number][] = [];
  for (let i = 0; i < a.days.length; i++) {
    const bc = bByDay.get(a.days[i]);
    if (bc != null) pairs.push([a.closes[i], bc]);
  }
  const tail = pairs.slice(-(lastN + 1));
  const ra: number[] = [];
  const rb: number[] = [];
  for (let i = 1; i < tail.length; i++) {
    ra.push(Math.log(tail[i][0] / tail[i - 1][0]));
    rb.push(Math.log(tail[i][1] / tail[i - 1][1]));
  }
  return [ra, rb];
}

/**
 * Technical profile from adjusted daily closes (oldest first). `livePrice`, when
 * given, marks the latest point to the current quote.
 */
export function computeTechnicals(series: PriceSeries, benchmark: PriceSeries | undefined, livePrice?: number): Technicals | null {
  if (!series.closes.length) return null;
  const closes = livePrice ? [...series.closes, livePrice] : series.closes;
  const year = closes.slice(-TRADING_DAYS - 1);
  const lastClose = closes[closes.length - 1];

  let high52w = -Infinity;
  let highIdx = 0;
  year.forEach((c, i) => {
    if (c >= high52w) {
      high52w = c;
      highIdx = i;
    }
  });
  const daysSinceHigh = year.length - 1 - highIdx;
  const drawdownFromHigh = 1 - lastClose / high52w;
  const volAnnual = annualVol(year);

  // Dip size relative to the stock's own typical move over the time since the high
  // (at least a quarter), so a 15% fall means more for a utility than a chip maker.
  const horizon = Math.max(daysSinceHigh, 63) / TRADING_DAYS;
  const dipZ = volAnnual ? drawdownFromHigh / (volAnnual * Math.sqrt(horizon)) : null;

  let beta: number | null = null;
  let relStrength6m: number | null = null;
  if (benchmark && benchmark.closes.length > 130) {
    const [ra, rb] = pairedReturns(series, benchmark, TRADING_DAYS);
    if (ra.length > 120) {
      const ma = ra.reduce((a, b) => a + b, 0) / ra.length;
      const mb = rb.reduce((a, b) => a + b, 0) / rb.length;
      let cov = 0;
      let varB = 0;
      for (let i = 0; i < ra.length; i++) {
        cov += (ra[i] - ma) * (rb[i] - mb);
        varB += (rb[i] - mb) ** 2;
      }
      beta = varB > 0 ? cov / varB : null;
    }
    const r6 = retOver(closes, 126);
    const b6 = retOver(benchmark.closes, 126);
    if (r6 != null && b6 != null) relStrength6m = r6 - b6;
  }

  const vols = series.volumes.slice(-63);
  const cls = series.closes.slice(-63);
  const traded = vols.map((v, i) => (v != null ? v * cls[i] : null)).filter((x): x is number => x != null && x > 0);
  const avgTradedValue = traded.length > 20 ? traded.reduce((a, b) => a + b, 0) / traded.length : null;

  return {
    lastClose,
    lastDay: series.days[series.days.length - 1],
    historyDays: series.closes.length,
    ret1m: retOver(closes, 21),
    ret3m: retOver(closes, 63),
    ret6m: retOver(closes, 126),
    ret1y: retOver(closes, TRADING_DAYS),
    high52w,
    drawdownFromHigh,
    daysSinceHigh,
    sma50: sma(closes, 50),
    sma200: sma(closes, 200),
    rsi14: rsi(closes.slice(-120)),
    macdHist: macdHist(closes.slice(-200)),
    volAnnual,
    maxDrawdown1y: maxDrawdown(year),
    beta,
    relStrength6m,
    mom12_1: closes.length > TRADING_DAYS ? closes[closes.length - 22] / closes[closes.length - 1 - TRADING_DAYS] - 1 : null,
    dipZ,
    avgTradedValue,
  };
}
