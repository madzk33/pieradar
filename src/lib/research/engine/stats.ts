/**
 * Statistics for judging back-test evidence.
 *
 *  - Block bootstrap: resamples runs of consecutive months (keeping their
 *    autocorrelation) to put a confidence interval on an average return.
 *  - Deflated Sharpe ratio (Bailey & López de Prado, 2014): the probability
 *    that a strategy's true Sharpe ratio is above zero, after allowing for
 *    the best of several tried variants looking good by luck, short samples,
 *    and fat tails.
 */

/** Deterministic PRNG (mulberry32) so reports are reproducible. */
export function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export interface BootstrapCi {
  /** Annualised mean (monthly mean × 12). */
  annual: number;
  lo: number;
  hi: number;
  /** Share of resamples with a positive mean. */
  pPositive: number;
}

/** Circular block bootstrap of the mean of monthly values; 90% interval, annualised (×12). */
export function blockBootstrap(xs: number[], block = 6, resamples = 2000, seed = 7): BootstrapCi | null {
  const n = xs.length;
  if (n < 12) return null;
  const rand = prng(seed);
  const means: number[] = [];
  for (let r = 0; r < resamples; r++) {
    let sum = 0;
    let k = 0;
    while (k < n) {
      const start = Math.floor(rand() * n);
      for (let j = 0; j < block && k < n; j++, k++) sum += xs[(start + j) % n];
    }
    means.push((sum / n) * 12);
  }
  means.sort((a, b) => a - b);
  return {
    annual: mean(xs) * 12,
    lo: means[Math.floor(0.05 * resamples)],
    hi: means[Math.floor(0.95 * resamples) - 1],
    pPositive: means.filter((m) => m > 0).length / resamples,
  };
}

/** Standard normal CDF (Abramowitz–Stegun 7.1.26 via erf). */
export function normCdf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}

/** Inverse standard normal CDF (Acklam's algorithm). */
export function normInv(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lo = 0.02425;
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  if (p < lo) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lo) return -normInv(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** Per-period Sharpe ratio (mean / sd), skewness and kurtosis (not excess). */
export function moments(xs: number[]) {
  const n = xs.length;
  const m = mean(xs);
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (n - 1));
  const z = xs.map((x) => (x - m) / (sd || 1));
  return { sr: sd > 0 ? m / sd : 0, skew: mean(z.map((x) => x ** 3)), kurt: mean(z.map((x) => x ** 4)) };
}

/**
 * Probability that the true (per-period) Sharpe ratio exceeds the best one
 * expected from `trials` tries of zero-skill strategies with Sharpe variance
 * `trialVar`. Above 0.95 is the usual bar.
 */
export function deflatedSharpe(xs: number[], trials: number, trialVar: number): number | null {
  const T = xs.length;
  if (T < 12) return null;
  const { sr, skew, kurt } = moments(xs);
  const gamma = 0.5772156649; // Euler–Mascheroni
  const N = Math.max(1, trials);
  const sr0 = N > 1 ? Math.sqrt(Math.max(trialVar, 0)) * ((1 - gamma) * normInv(1 - 1 / N) + gamma * normInv(1 - 1 / (N * Math.E))) : 0;
  const denom = Math.sqrt(Math.max(1e-9, 1 - skew * sr + ((kurt - 1) / 4) * sr * sr));
  return normCdf(((sr - sr0) * Math.sqrt(T - 1)) / denom);
}

export type Verdict = "shown" | "plausible" | "not shown" | "underperformed";

/**
 * Plain-language verdict on beating a baseline:
 *  shown: the 90% interval is above zero and the deflated Sharpe ratio ≥ 0.95;
 *  plausible: positive in at least 80% of resamples;
 *  underperformed: positive in at most 20%;
 *  not shown: anything else.
 */
export function verdict(ci: BootstrapCi | null, dsr: number | null): Verdict {
  if (!ci) return "not shown";
  if (ci.lo > 0 && (dsr ?? 0) >= 0.95) return "shown";
  if (ci.pPositive >= 0.8) return "plausible";
  if (ci.pPositive <= 0.2) return "underperformed";
  return "not shown";
}
