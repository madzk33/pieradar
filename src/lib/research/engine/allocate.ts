/**
 * Capital allocation. Pure and deterministic, so it also runs in the browser
 * for manual edits.
 *
 * 1. Take the qualifying candidates (best score first, up to maxHoldings).
 * 2. Risk budgeting: each holding's share of portfolio risk is set in
 *    proportion to its conviction (score above the qualification bar), using
 *    the shrunk covariance matrix. Risky or highly correlated names therefore
 *    get less money for the same conviction.
 * 3. Caps: position, sector (including existing holdings) and correlated-
 *    cluster limits, enforced by water-filling. Money that no qualifying
 *    holding can absorb stays UNALLOCATED. Standards are never lowered to
 *    spend the whole budget.
 * 4. Orders: convert to each instrument's currency, apply whole-share rounding
 *    if fractional shares are off, and drop orders below the minimum size.
 */

export interface AllocCandidate {
  id: string;
  sector: string;
  score: number;
  price: number; // instrument currency
  currency: string;
  /** Value of 1 unit of the instrument's currency in the base currency. */
  fxToBase: number;
}

export interface AllocConstraints {
  maxPosition: number; // fraction of budget
  maxSector: number;
  maxHoldings: number;
  minScore: number;
  /** Pairs more correlated than this are treated as one cluster. */
  clusterCorrelation: number;
  clusterCap: number;
  fractional: boolean;
  minOrderBase: number;
  /** Existing holdings by sector, in base currency (counted against sector caps). */
  existingSectorBase?: Record<string, number>;
}

export interface Position {
  id: string;
  weight: number;
  amountBase: number;
  amountLocal: number;
  shares: number;
  riskContribution: number;
  binding: ("position cap" | "sector cap" | "correlation cap" | "whole-share rounding" | "manual")[];
  clusterWith: string[];
}

export interface AllocationOutcome {
  status: "fully_allocated" | "partially_allocated" | "no_qualifying_opportunities";
  budget: number;
  allocated: number;
  unallocated: number;
  positions: Position[];
  portfolioVol: number | null;
  reasons: string[];
  warnings: string[];
}

function riskBudgetWeights(budgets: number[], cov: number[][], iters = 400): number[] {
  let w = budgets.map((b, i) => b / Math.sqrt(cov[i][i] || 1e-6));
  const norm = (v: number[]) => {
    const s = v.reduce((a, b) => a + b, 0) || 1;
    return v.map((x) => x / s);
  };
  w = norm(w);
  for (let k = 0; k < iters; k++) {
    const sw = cov.map((row) => row.reduce((a, c, j) => a + c * w[j], 0));
    const total = w.reduce((a, x, i) => a + x * sw[i], 0) || 1e-12;
    const rc = w.map((x, i) => (x * sw[i]) / total);
    w = norm(w.map((x, i) => x * Math.sqrt(budgets[i] / Math.max(rc[i], 1e-12))));
  }
  return w;
}

function clusters(ids: string[], corr: number[][], threshold: number): number[] {
  const parent = ids.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (corr[i][j] > threshold) parent[find(i)] = find(j);
  return ids.map((_, i) => find(i));
}

export function riskContributions(weights: number[], cov: number[][]): number[] {
  const sw = cov.map((row) => row.reduce((a, c, j) => a + c * weights[j], 0));
  const total = weights.reduce((a, x, i) => a + x * sw[i], 0);
  return weights.map((x, i) => (total > 0 ? (x * sw[i]) / total : 0));
}

export function allocate(
  candidates: AllocCandidate[],
  cov: { ids: string[]; matrix: number[][]; corr: number[][] },
  budget: number,
  c: AllocConstraints,
): AllocationOutcome {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const qualified = candidates.filter((x) => x.score >= c.minScore).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  // Sector-aware selection: best scores first, but no more names per sector than
  // the sector limit can hold, so capped sectors don't leave money idle while
  // qualified candidates elsewhere go unused. Remaining slots fill by score.
  const perSector = Math.max(1, Math.floor(c.maxSector * c.maxHoldings));
  const chosen: AllocCandidate[] = [];
  const skipped: AllocCandidate[] = [];
  const count = new Map<string, number>();
  for (const x of qualified) {
    if (chosen.length >= c.maxHoldings) break;
    if ((count.get(x.sector) ?? 0) < perSector) {
      chosen.push(x);
      count.set(x.sector, (count.get(x.sector) ?? 0) + 1);
    } else skipped.push(x);
  }
  for (const x of skipped) if (chosen.length < c.maxHoldings) chosen.push(x);
  if (!chosen.length) {
    return {
      status: "no_qualifying_opportunities",
      budget,
      allocated: 0,
      unallocated: budget,
      positions: [],
      portfolioVol: null,
      reasons: ["No candidate met the eligibility and score requirements, so nothing was allocated."],
      warnings,
    };
  }
  if (qualified.length > chosen.length) reasons.push(`${qualified.length} candidates qualified; the top ${chosen.length} were kept (maximum holdings).`);

  const idx = chosen.map((x) => cov.ids.indexOf(x.id));
  const sub = idx.map((i) => idx.map((j) => cov.matrix[i][j]));
  const subCorr = idx.map((i) => idx.map((j) => cov.corr[i][j]));
  const budgets = chosen.map((x) => Math.pow(Math.max(x.score - c.minScore + 10, 1), 2));
  const bSum = budgets.reduce((a, b) => a + b, 0);
  let w = riskBudgetWeights(budgets.map((b) => b / bSum), sub);

  // Caps.
  const existing = c.existingSectorBase ?? {};
  const existingTotal = Object.values(existing).reduce((a, b) => a + b, 0);
  const sectorCap = (s: string) => Math.max(0, (c.maxSector * (budget + existingTotal) - (existing[s] ?? 0)) / budget);
  const clusterOf = clusters(chosen.map((x) => x.id), subCorr, c.clusterCorrelation);
  const binding = chosen.map(() => new Set<Position["binding"][number]>());
  const fixed = chosen.map(() => false);

  const groupCap = (members: number[], cap: number, label: Position["binding"][number]) => {
    const sum = members.reduce((a, i) => a + w[i], 0);
    if (sum <= cap + 1e-12) return 0;
    const scale = cap / sum;
    for (const i of members) {
      w[i] *= scale;
      fixed[i] = true;
      binding[i].add(label);
    }
    return sum - cap;
  };

  for (let iter = 0; iter < 60; iter++) {
    let excess = 0;
    w = w.map((x, i) => {
      if (x > c.maxPosition + 1e-12) {
        excess += x - c.maxPosition;
        fixed[i] = true;
        binding[i].add("position cap");
        return c.maxPosition;
      }
      return x;
    });
    const sectors = new Map<string, number[]>();
    chosen.forEach((x, i) => sectors.set(x.sector, [...(sectors.get(x.sector) ?? []), i]));
    for (const [s, members] of sectors) excess += groupCap(members, sectorCap(s), "sector cap");
    const groups = new Map<number, number[]>();
    clusterOf.forEach((g, i) => groups.set(g, [...(groups.get(g) ?? []), i]));
    for (const members of groups.values()) if (members.length > 1) excess += groupCap(members, c.clusterCap, "correlation cap");
    if (excess < 1e-9) break;
    const free = w.map((_, i) => i).filter((i) => !fixed[i]);
    if (!free.length) break; // nothing can take more: the rest stays unallocated
    const freeSum = free.reduce((a, i) => a + w[i], 0);
    for (const i of free) w[i] += excess * (freeSum > 0 ? w[i] / freeSum : 1 / free.length);
  }

  // Orders.
  const positions: Position[] = [];
  chosen.forEach((x, i) => {
    let amountBase = w[i] * budget;
    let amountLocal = amountBase / x.fxToBase;
    let shares = amountLocal / x.price;
    const b = binding[i];
    if (!c.fractional) {
      shares = Math.floor(shares);
      amountLocal = shares * x.price;
      amountBase = amountLocal * x.fxToBase;
      if (Math.abs(amountBase - w[i] * budget) > 0.005 * budget) b.add("whole-share rounding");
    }
    if (amountBase < c.minOrderBase || shares <= 0) {
      warnings.push(
        !c.fractional && shares <= 0
          ? `${x.id}: one share costs more than its allocation; left out (enable fractional shares to include it).`
          : `${x.id}: allocation below the minimum order size; left out.`,
      );
      return;
    }
    const cl = chosen.filter((_, j) => j !== i && clusterOf[j] === clusterOf[i]).map((y) => y.id);
    positions.push({ id: x.id, weight: amountBase / budget, amountBase, amountLocal, shares, riskContribution: 0, binding: [...b], clusterWith: cl });
  });

  const finalIds = positions.map((p) => p.id);
  const finalCov = finalIds.map((a) => finalIds.map((b2) => cov.matrix[cov.ids.indexOf(a)][cov.ids.indexOf(b2)]));
  const fw = positions.map((p) => p.weight);
  const rc = riskContributions(fw, finalCov);
  positions.forEach((p, i) => (p.riskContribution = rc[i]));
  const allocated = positions.reduce((a, p) => a + p.amountBase, 0);
  const unallocated = Math.max(0, budget - allocated);

  if (unallocated > 0.01 * budget) {
    if (qualified.length < 1 / c.maxPosition)
      reasons.push(
        `Only ${qualified.length} candidate${qualified.length === 1 ? "" : "s"} qualified; with a ${Math.round(c.maxPosition * 100)}% limit per holding, at most ${Math.round(qualified.length * c.maxPosition * 100)}% of the budget can be invested without concentrating risk.`,
      );
    if (positions.some((p) => p.binding.includes("sector cap"))) reasons.push(`Sector limit (${Math.round(c.maxSector * 100)}%) reached in at least one sector.`);
    if (positions.some((p) => p.binding.includes("correlation cap"))) reasons.push("Highly correlated holdings share one combined limit.");
    if (!c.fractional) reasons.push("Whole-share rounding left small amounts uninvested.");
    if (warnings.length) reasons.push("Some orders were below the minimum size.");
  }

  return {
    status: allocated <= 0 ? "no_qualifying_opportunities" : unallocated > 0.01 * budget ? "partially_allocated" : "fully_allocated",
    budget,
    allocated,
    unallocated,
    positions: positions.sort((a, b) => b.amountBase - a.amountBase),
    portfolioVol: positions.length ? Math.sqrt(fw.reduce((a, wi, i) => a + fw.reduce((s, wj, j) => s + wi * wj * finalCov[i][j], 0), 0)) : null,
    reasons,
    warnings,
  };
}

/** Validates a user-edited allocation against the same limits. Returns human-readable problems. */
export function validateEdits(
  positions: { id: string; sector: string; amountBase: number }[],
  budget: number,
  c: Pick<AllocConstraints, "maxPosition" | "maxSector">,
): string[] {
  const problems: string[] = [];
  const total = positions.reduce((a, p) => a + p.amountBase, 0);
  if (total > budget + 0.005) problems.push(`Allocations add up to more than the budget (${total.toFixed(2)} of ${budget.toFixed(2)}).`);
  for (const p of positions) if (p.amountBase / budget > c.maxPosition + 1e-9) problems.push(`${p.id} exceeds the ${Math.round(c.maxPosition * 100)}% per-holding limit.`);
  const bySector = new Map<string, number>();
  for (const p of positions) bySector.set(p.sector, (bySector.get(p.sector) ?? 0) + p.amountBase);
  for (const [s, v] of bySector) if (v / budget > c.maxSector + 1e-9) problems.push(`${s} exceeds the ${Math.round(c.maxSector * 100)}% sector limit.`);
  return problems;
}
