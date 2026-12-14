import type { FundamentalSeries } from "../data/store";
import type { FundamentalProfile, ValuationProfile } from "./types";

type Pt = { asOf: string; value: number };

const latest = (f: FundamentalSeries | undefined, m: string): Pt | null => {
  const s = f?.get(m);
  return s?.length ? s[s.length - 1] : null;
};

export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  return quantile([...xs].sort((a, b) => a - b), 0.5);
}

/** Positive values of a multiple over roughly the last two years (quarterly points). */
function multipleHistory(f: FundamentalSeries | undefined, metric: string, asOf: Date): number[] {
  const cutoff = new Date(asOf.getTime() - 2.2 * 365 * 86_400_000).toISOString().slice(0, 10);
  return (f?.get(metric) ?? []).filter((p) => p.asOf >= cutoff && p.value > 0).map((p) => p.value);
}

/** Converts an amount between currencies; returns null when no rate is known. */
export type Convert = (value: number, from: string | null, to: string) => number | null;

/**
 * Raw multiples for one company (sector context added by `assessValuation`).
 * Market value and cash flows can be reported in different currencies (a
 * London-listed company may report in USD), so amounts are converted before
 * being compared.
 */
export function rawValuation(f: FundamentalSeries | undefined, fp: FundamentalProfile, convert?: Convert, evalDate: Date = new Date()) {
  const pe = latest(f, "trailingPeRatio");
  const fpe = latest(f, "trailingForwardPeRatio");
  const ps = latest(f, "trailingPsRatio");
  const pb = latest(f, "trailingPbRatio");
  const ev = latest(f, "trailingEnterprisesValueEBITDARatio");
  const mc = latest(f, "trailingMarketCap");
  const fcfPt = f?.get("trailingFreeCashFlow")?.at(-1) ?? f?.get("annualFreeCashFlow")?.at(-1) ?? null;
  const mcPt = f?.get("trailingMarketCap")?.at(-1) ?? null;
  const marketCapUsd = mcPt && convert ? convert(mcPt.value, mcPt.currency, "USD") : null;
  const fcfInMcCcy =
    fcfPt && mcPt
      ? fcfPt.currency === mcPt.currency
        ? fcfPt.value
        : convert
          ? convert(fcfPt.value, fcfPt.currency, mcPt.currency ?? "USD")
          : null
      : null;
  // Dividends paid in the latest reported year, in the market value's currency. Taken from the same
  // cash-flow statement as the latest free cash flow: a statement with no dividend line means none paid;
  // no recent statement means unknown (never a silent 0%, and never an old payout carried forward).
  const cfPt = f?.get("annualFreeCashFlow")?.at(-1) ?? null;
  const cfRecent = !!cfPt && evalDate.getTime() - Date.parse(cfPt.asOf) <= 550 * 86_400_000;
  const divPt = cfRecent ? (f?.get("annualCashDividendsPaid")?.find((p) => p.asOf === cfPt!.asOf) ?? null) : null;
  const divInMcCcy =
    divPt && mcPt
      ? divPt.currency === mcPt.currency
        ? Math.abs(divPt.value)
        : convert
          ? convert(Math.abs(divPt.value), divPt.currency, mcPt.currency ?? "USD")
          : null
      : null;
  const asOf = [pe, ps, mc].map((x) => x?.asOf).filter(Boolean).sort().at(-1) ?? null;
  return {
    asOf,
    marketCap: mc?.value ?? null,
    marketCapUsd,
    // P/E only means something with positive earnings.
    pe: pe && pe.value > 0 && (fp.netMargin ?? 0) > 0 ? pe.value : null,
    forwardPe: fpe && fpe.value > 0 ? fpe.value : null,
    ps: ps && ps.value > 0 ? ps.value : null,
    pb: pb && pb.value > 0 ? pb.value : null,
    evEbitda: ev && ev.value > 0 ? ev.value : null,
    fcfYield: mc && mc.value > 0 && fcfInMcCcy != null ? fcfInMcCcy / mc.value : null,
    dividendYield: mc && mc.value > 0 && cfRecent ? (divPt ? (divInMcCcy != null ? divInMcCcy / mc.value : null) : 0) : null,
    peHistory: multipleHistory(f, "trailingPeRatio", evalDate),
    psHistory: multipleHistory(f, "trailingPsRatio", evalDate),
  };
}
export type RawValuation = ReturnType<typeof rawValuation>;

/**
 * Relative valuation: against the company's own recent history and its sector.
 * Uses P/E for profitable companies and P/S otherwise. Never claims a stock is
 * cheap from a single number, and labels it "difficult to value" without data.
 */
export function assessValuation(
  raw: RawValuation,
  sectorMedians: { pe: number | null; ps: number | null },
  growth: number | null,
  sector?: string,
): ValuationProfile {
  if (sector === "Financials") raw = { ...raw, fcfYield: null, evEbitda: null };
  const useMultiple: "pe" | "ps" | null = raw.pe != null && raw.peHistory.length >= 4 ? "pe" : raw.ps != null && raw.psHistory.length >= 4 ? "ps" : null;
  const current = useMultiple === "pe" ? raw.pe : useMultiple === "ps" ? raw.ps : null;
  const hist = useMultiple === "pe" ? raw.peHistory : useMultiple === "ps" ? raw.psHistory : [];
  const sorted = [...hist].sort((a, b) => a - b);
  const history = sorted.length >= 4 ? { p25: quantile(sorted, 0.25), p50: quantile(sorted, 0.5), p75: quantile(sorted, 0.75), n: sorted.length } : null;
  const ownHistoryPercentile = current != null && sorted.length >= 4 ? sorted.filter((v) => v < current).length / sorted.length : null;

  const sectorMedian = useMultiple === "pe" ? sectorMedians.pe : useMultiple === "ps" ? sectorMedians.ps : null;
  const vsSector = current != null && sectorMedian ? current / sectorMedian : null;

  const reasons: string[] = [];
  let cheap = 0;
  let dear = 0;
  if (ownHistoryPercentile != null) {
    if (ownHistoryPercentile <= 0.3) {
      cheap++;
      reasons.push(`${useMultiple === "pe" ? "P/E" : "P/S"} is near the low end of its ~2-year range`);
    } else if (ownHistoryPercentile >= 0.7) {
      dear++;
      reasons.push(`${useMultiple === "pe" ? "P/E" : "P/S"} is near the high end of its ~2-year range`);
    }
  }
  if (vsSector != null) {
    // Growth-adjusted: a faster grower can justify a premium to its sector.
    const premiumAllowance = growth != null ? Math.max(0, Math.min(growth, 0.3)) * 2 : 0;
    if (vsSector < 0.8) {
      cheap++;
      reasons.push(`${Math.round((1 - vsSector) * 100)}% below the sector median multiple`);
    } else if (vsSector > 1.25 + premiumAllowance) {
      dear++;
      reasons.push(`${Math.round((vsSector - 1) * 100)}% above the sector median multiple, more than its growth explains`);
    }
  }
  if (raw.fcfYield != null && raw.fcfYield > 0.06) {
    cheap++;
    reasons.push(`Free-cash-flow yield of ${(raw.fcfYield * 100).toFixed(1)}%`);
  }

  const label =
    useMultiple == null
      ? "difficult to value"
      : cheap >= 2 && dear === 0
        ? "relatively undervalued"
        : dear >= 2 || (dear >= 1 && cheap === 0 && (ownHistoryPercentile ?? 0.5) >= 0.85)
          ? "relatively overvalued"
          : "fairly valued";

  return {
    asOf: raw.asOf,
    marketCap: raw.marketCap,
    pe: raw.pe,
    forwardPe: raw.forwardPe,
    ps: raw.ps,
    pb: raw.pb,
    evEbitda: raw.evEbitda,
    fcfYield: raw.fcfYield,
    dividendYield: raw.dividendYield,
    ownHistoryPercentile,
    historyMultiple: useMultiple,
    history,
    sectorMedianPe: sectorMedians.pe,
    sectorMedianPs: sectorMedians.ps,
    label,
    reasons: label === "difficult to value" ? ["Not enough valuation history or positive earnings/sales data"] : reasons,
  };
}
