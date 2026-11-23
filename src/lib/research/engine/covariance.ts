/**
 * Annualised covariance of daily log returns, shrunk toward a constant-
 * correlation target. Sample covariances of many stocks over one year are
 * noisy; shrinkage keeps the optimiser from chasing that noise.
 */
import type { PriceSeries } from "../data/store";

export const SHRINKAGE = 0.4;

export interface Covariance {
  ids: string[];
  /** Annualised covariance matrix, row-major. */
  matrix: number[][];
  /** Correlation matrix (same order). */
  corr: number[][];
  days: number;
}

export function covariance(ids: string[], series: Map<string, PriceSeries>, lookback = 252): Covariance {
  // Union calendar across markets; forward-fill each instrument over its own holidays.
  const calendar = [...new Set(ids.flatMap((id) => series.get(id)?.days.slice(-(lookback + 30)) ?? []))].sort().slice(-(lookback + 1));
  const filled = ids.map((id) => {
    const s = series.get(id);
    const byDay = new Map(s ? s.days.map((d, i) => [d, s.closes[i]]) : []);
    let last: number | null = null;
    return calendar.map((d) => {
      const v = byDay.get(d);
      if (v != null) last = v;
      return last;
    });
  });
  const start = calendar.findIndex((_, t) => filled.every((col) => col[t] != null));
  const rets = filled.map((col) => {
    const out: number[] = [];
    for (let t = Math.max(start, 0) + 1; t < calendar.length; t++) out.push(Math.log(col[t]! / col[t - 1]!));
    return out;
  });
  const n = ids.length;
  const T = rets[0]?.length ?? 0;
  const means = rets.map((r) => r.reduce((a, b) => a + b, 0) / Math.max(r.length, 1));
  const S: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++)
    for (let j = i; j < n; j++) {
      let c = 0;
      for (let t = 0; t < T; t++) c += (rets[i][t] - means[i]) * (rets[j][t] - means[j]);
      S[i][j] = S[j][i] = T > 1 ? (c / (T - 1)) * 252 : 0;
    }
  // Constant-correlation target.
  let rSum = 0;
  let rN = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const d = Math.sqrt(S[i][i] * S[j][j]);
      if (d > 0) {
        rSum += S[i][j] / d;
        rN++;
      }
    }
  const rBar = rN ? rSum / rN : 0;
  const matrix = S.map((row, i) =>
    row.map((s, j) => (i === j ? s : SHRINKAGE * rBar * Math.sqrt(S[i][i] * S[j][j]) + (1 - SHRINKAGE) * s)),
  );
  const corr = matrix.map((row, i) => row.map((c, j) => (i === j ? 1 : c / Math.sqrt(matrix[i][i] * matrix[j][j] || 1))));
  return { ids, matrix, corr, days: T };
}

export function portfolioVol(weights: number[], matrix: number[][]): number {
  let v = 0;
  for (let i = 0; i < weights.length; i++) for (let j = 0; j < weights.length; j++) v += weights[i] * weights[j] * matrix[i][j];
  return Math.sqrt(Math.max(v, 0));
}

/** Sub-matrix for a subset of ids (order of `subset`). */
export function subCovariance(cov: Covariance, subset: string[]): number[][] {
  const idx = subset.map((id) => cov.ids.indexOf(id));
  return idx.map((i) => idx.map((j) => (i >= 0 && j >= 0 ? cov.matrix[i][j] : 0)));
}
