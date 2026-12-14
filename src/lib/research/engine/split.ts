/**
 * How new money is split between an index fund and the momentum stocks. Pure
 * and deterministic.
 *
 *  - Everything you own counts. Targets and limits apply to existing holdings
 *    plus the new money, not to the new money alone.
 *  - New money goes to whatever is furthest below its target. Nothing is sold.
 *  - Individual stocks of any kind use up the momentum share (20% at most),
 *    so new money never takes all of them together above it. That is stricter
 *    than a separate limit per sector, so there isn't one. No stock is bought
 *    beyond its own target (at most about 9% of the momentum share).
 *  - With whole shares, rounding can put a stock up to half a share above its
 *    own target; the momentum share as a whole is never exceeded.
 *  - Any money the stocks can't take goes to the fund. Money is left over only
 *    when it can't buy anything, always with a reason.
 */

export const LIMITS = {
  /** Smallest order, in the account currency (Trading 212's published minimum when last confirmed). */
  minOrder: 1,
  /** A first momentum purchase further from the tested weights than this goes to the fund instead. */
  maxMismatch: 0.1,
  /** Stocks already held within this distance of the tested weights count as an existing momentum part, which any amount may top up. */
  inPlace: 0.5,
} as const;

export interface SplitStock {
  id: string;
  /** Share of the momentum part (all stocks together: 1). */
  weight: number;
  /** Price of one share in the account currency. */
  price: number;
}

export interface SplitHolding {
  id: string;
  value: number;
  kind: "fund" | "stock";
}

export interface SplitInput {
  amount: number;
  /** Target share of the whole portfolio in momentum stocks (0–0.2). */
  momentumShare: number;
  fund: { id: string; price: number };
  stocks: SplitStock[];
  existing: SplitHolding[];
  fractional: boolean;
}

export interface SplitOrder {
  id: string;
  kind: "fund" | "stock";
  amount: number;
  shares: number;
}

export interface SplitResult {
  orders: SplitOrder[];
  invested: number;
  idle: number;
  /** Whole portfolio after the orders. */
  after: { total: number; fund: number; momentum: number; otherStocks: number };
  /** True when the momentum part was too small to follow the tested weights and went to the fund. */
  momentumTooSmall: boolean;
  notes: string[];
}

const pence = (v: number) => Math.floor(v * 100 + 1e-6) / 100;
const sum = (xs: Iterable<number>) => [...xs].reduce((a, b) => a + b, 0);

/** Stock orders worth at most `budget`, filling `gaps` (money each stock is below target). */
function buyStocks(budget: number, gaps: Map<string, number>, price: Map<string, number>, fractional: boolean): Map<string, number> {
  const open = [...gaps].filter(([, g]) => g > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const out = new Map<string, number>();
  if (!open.length || budget < LIMITS.minOrder) return out;
  if (fractional) {
    // Widest set of stocks, largest gaps first, for which every order reaches the minimum.
    for (let n = open.length; n > 0; n--) {
      const set = open.slice(0, n);
      const total = sum(set.map(([, g]) => g));
      const scale = Math.min(1, budget / total);
      if (pence(set[n - 1][1] * scale) < LIMITS.minOrder) continue;
      for (const [id, g] of set) out.set(id, pence(g * scale));
      return out;
    }
    return out;
  }
  // Whole shares: round down, then buy one more of whatever is still furthest below target.
  const scale = Math.min(1, budget / sum(open.map(([, g]) => g)));
  const shares = new Map(open.map(([id, g]) => [id, Math.floor((g * scale) / price.get(id)!)]));
  let left = budget - sum([...shares].map(([id, n]) => n * price.get(id)!));
  for (;;) {
    const next = open
      .map(([id, g]) => ({ id, p: price.get(id)!, short: g - shares.get(id)! * price.get(id)! }))
      .filter((x) => x.p <= left + 1e-9 && x.short >= x.p / 2)
      .sort((a, b) => b.short - a.short || a.id.localeCompare(b.id))[0];
    if (!next) break;
    shares.set(next.id, shares.get(next.id)! + 1);
    left -= next.p;
  }
  for (const [id, n] of shares) if (n > 0 && n * price.get(id)! >= LIMITS.minOrder) out.set(id, n * price.get(id)!);
  return out;
}

export function splitMoney(x: SplitInput): SplitResult {
  const notes: string[] = [];
  const held = new Map<string, number>();
  for (const h of x.existing) if (h.kind === "stock") held.set(h.id, (held.get(h.id) ?? 0) + h.value);
  const fundHeld = sum(x.existing.filter((h) => h.kind === "fund").map((h) => h.value));
  const stocksHeld = sum(held.values());
  const picks = new Set(x.stocks.map((s) => s.id));
  const pickHeld = sum([...held].filter(([id]) => picks.has(id)).map(([, v]) => v));
  const other = stocksHeld - pickHeld;
  const total = x.amount + fundHeld + stocksHeld;

  // 1. How far each momentum stock is below target. Stocks outside the list use up room but are never bought or sold.
  const room = Math.max(0, x.momentumShare * total - other);
  const gaps = new Map(x.stocks.map((s) => [s.id, Math.max(0, s.weight * room - (held.get(s.id) ?? 0))]));

  // 2. Stocks are topped up to their target; with too little money for that, the fund is already above its own.
  const stockGap = sum(gaps.values());
  const stockRoom = Math.max(0, x.momentumShare * total - stocksHeld);
  const budget = Math.min(x.amount, stockGap, stockRoom);
  const price = new Map(x.stocks.map((s) => [s.id, s.price]));
  let buys = buyStocks(budget, gaps, price, x.fractional);

  // 3. A first purchase must look like the tested portfolio; otherwise the fund is the better home.
  //    Owning one or two of the stocks already doesn't make it a top-up.
  const inPlace = pickHeld > 0 && sum(x.stocks.map((s) => Math.abs((held.get(s.id) ?? 0) / pickHeld - s.weight))) / 2 <= LIMITS.inPlace;
  let momentumTooSmall = false;
  if (budget > 0 && !inPlace) {
    const spent = sum(buys.values());
    const mismatch = spent > 0 ? sum(x.stocks.map((s) => Math.abs((buys.get(s.id) ?? 0) / spent - gaps.get(s.id)! / stockGap))) / 2 : 1;
    if (mismatch > LIMITS.maxMismatch) {
      momentumTooSmall = true;
      buys = new Map();
    }
  }

  // 4. Everything else goes to the fund.
  let rest = x.amount - sum(buys.values());
  const orders: SplitOrder[] = [];
  const fundAmount = x.fractional ? pence(rest) : Math.floor(rest / x.fund.price + 1e-9) * x.fund.price;
  if (fundAmount >= LIMITS.minOrder) {
    orders.push({ id: x.fund.id, kind: "fund", amount: fundAmount, shares: fundAmount / x.fund.price });
    rest -= fundAmount;
  }
  for (const [id, amount] of [...buys].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) orders.push({ id, kind: "stock", amount, shares: amount / price.get(id)! });

  const idle = Math.max(0, rest);
  if (idle >= 0.01)
    notes.push(
      x.fractional || rest < LIMITS.minOrder
        ? `The amount left over is below the minimum order of ${LIMITS.minOrder.toFixed(2)}.`
        : "The amount left over is less than one share of the fund. Turn on fractional shares to invest all of it.",
    );
  if (x.momentumShare > 0 && stockRoom <= 0) notes.push("Your individual stocks already fill or exceed the share set for momentum, so all the new money goes to the index fund.");
  const bought = sum(buys.values());
  return {
    orders,
    invested: x.amount - idle,
    idle,
    after: { total, fund: fundHeld + (orders.find((o) => o.kind === "fund")?.amount ?? 0), momentum: pickHeld + bought, otherStocks: other },
    momentumTooSmall,
    notes,
  };
}

/** Smallest amount of new money for which the momentum part can follow the tested weights, given what is already owned (rounded up); null if none up to £10m. */
export function smallestWorkableAmount(x: Omit<SplitInput, "amount">): number | null {
  if (!(x.momentumShare > 0) || !x.stocks.length) return null;
  const works = (amount: number) => {
    const r = splitMoney({ ...x, amount });
    return r.orders.some((o) => o.kind === "stock");
  };
  // Rounding makes this not quite monotonic, so accept an amount only if somewhat larger ones work too.
  for (let a = 10; a <= 10_000_000; a *= 1.1) {
    if ([1, 1.05, 1.2, 1.5].every((k) => works(a * k))) {
      const unit = Math.pow(10, Math.floor(Math.log10(a)) - 1);
      return Math.ceil(a / unit) * unit;
    }
  }
  return null;
}
