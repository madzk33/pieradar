/**
 * Evidence for factor weights.
 *
 * Information coefficient (IC): each month, the rank correlation between a
 * factor's scores and the stocks' next-month returns. A factor that helps
 * picks stocks has a positive average IC that is consistent across months
 * (t-statistic well above ~2). Monthly ICs of 0.02–0.05 are typical for
 * factors that work; anything much larger on a short sample is likely luck.
 *
 * `deriveWeights` turns starting (research-based) weights plus measured
 * evidence into weights by a fixed rule, so nobody hand-tunes them to the
 * back-test. Evidence can at most double or remove a factor's starting weight,
 * the result is blended 50/50 with the starting weights, and no factor may
 * exceed the cap.
 */
import type { Weights } from "./config";
import type { FactorKey } from "./types";

/** Average ranks (1..n), ties sharing the mean rank. */
function ranks(xs: number[]): number[] {
  const idx = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(xs.length);
  for (let i = 0; i < idx.length; ) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[idx[k][1]] = r;
    i = j + 1;
  }
  return out;
}

/** Spearman rank correlation over pairs where both values exist; null with fewer than `minN` pairs. */
export function spearman(a: (number | null)[], b: (number | null)[], minN = 20): number | null {
  const pa: number[] = [];
  const pb: number[] = [];
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x != null && y != null && Number.isFinite(x) && Number.isFinite(y)) {
      pa.push(x);
      pb.push(y);
    }
  }
  if (pa.length < minN) return null;
  const ra = ranks(pa);
  const rb = ranks(pb);
  const n = ra.length;
  const ma = (n + 1) / 2;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (ra[i] - ma) * (rb[i] - ma);
    da += (ra[i] - ma) ** 2;
    db += (rb[i] - ma) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : null;
}

export interface IcSummary {
  months: number;
  meanIc: number | null;
  /** Mean / standard error across months. */
  tStat: number | null;
  /** Share of months with a positive IC. */
  hitRate: number | null;
}

export function summariseIc(ics: (number | null)[]): IcSummary {
  const xs = ics.filter((x): x is number => x != null);
  const n = xs.length;
  if (n < 2) return { months: n, meanIc: n ? xs[0] : null, tStat: null, hitRate: n ? (xs[0] > 0 ? 1 : 0) : null };
  const mean = xs.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  return { months: n, meanIc: mean, tStat: sd > 0 ? mean / (sd / Math.sqrt(n)) : null, hitRate: xs.filter((x) => x > 0).length / n };
}

export interface DeriveOptions {
  /** Months of evidence needed before it changes anything. */
  minMonths: number;
  /** Share of the final weight that stays on the starting weights. */
  priorShare: number;
  /** Largest weight any one factor may get (fraction of 100). */
  cap: number;
}

export const DEFAULT_DERIVE: DeriveOptions = { minMonths: 12, priorShare: 0.5, cap: 0.35 };

/** Scale weights to sum to 100 with no factor above `cap` (excess spread over the rest). */
export function normaliseCapped(w: Weights, cap: number): Weights {
  const keys = (Object.keys(w) as FactorKey[]).filter((k) => (w[k] ?? 0) > 0);
  if (!keys.length) return {};
  const out: Record<string, number> = {};
  let free = [...keys];
  let budget = 100;
  // A cap below an equal split can't be met (e.g. two factors at 35% each); fall back to equal.
  const limit = Math.max(cap, 1 / keys.length) * 100;
  // Water-filling: fix capped factors, re-spread the remainder.
  for (let iter = 0; iter < keys.length; iter++) {
    const total = free.reduce((a, k) => a + (w[k] ?? 0), 0);
    const over = free.filter((k) => ((w[k] ?? 0) / total) * budget > limit);
    if (!over.length) {
      for (const k of free) out[k] = ((w[k] ?? 0) / total) * budget;
      break;
    }
    for (const k of over) out[k] = limit;
    budget -= limit * over.length;
    free = free.filter((k) => !over.includes(k));
    if (!free.length) break;
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, Math.round(v * 10) / 10]));
}

/**
 * Starting weights adjusted by evidence. Each factor's multiplier is
 * 1 + t/2, clamped to [0, 2] (t clamped to ±2): a factor with t = +2 doubles,
 * t = −2 drops out, no evidence leaves it unchanged. Then blended with the
 * starting weights and capped.
 */
export function deriveWeights(prior: Weights, evidence: Partial<Record<FactorKey, IcSummary>>, opts: DeriveOptions = DEFAULT_DERIVE): Weights {
  const adjusted: Weights = {};
  for (const [k, w] of Object.entries(prior) as [FactorKey, number][]) {
    const e = evidence[k];
    const t = e && e.months >= opts.minMonths && e.tStat != null ? Math.max(-2, Math.min(2, e.tStat)) : 0;
    adjusted[k] = w * Math.max(0, Math.min(2, 1 + t / 2));
  }
  const p = normaliseCapped(prior, 1);
  const a = normaliseCapped(adjusted, 1);
  const blended: Weights = {};
  for (const k of Object.keys(prior) as FactorKey[]) blended[k] = opts.priorShare * (p[k] ?? 0) + (1 - opts.priorShare) * (a[k] ?? 0);
  return normaliseCapped(blended, opts.cap);
}

/**
 * Conservative t-statistic for a mean of overlapping readings (e.g. monthly
 * readings of 12-month returns share 11 of their 12 months). Assumes the worst
 * case, that each reading is as correlated with its neighbours as the overlap
 * allows: the plain t-statistic divided by √overlap. Too few readings for a
 * stable Newey–West estimate make this bound the honest choice.
 */
export function overlapT(xs: number[], overlap: number): number | null {
  const t = summariseIc(xs).tStat;
  return t == null ? null : t / Math.sqrt(Math.max(1, Math.min(overlap, xs.length)));
}
