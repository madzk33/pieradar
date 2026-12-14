/**
 * A portfolio that rebalances to target weights. Turnover is measured against
 * the holdings as they drifted with prices since the last rebalance (cash
 * earns 0%), and both sides of every trade pay `costRate`.
 */
export class Book {
  private held = new Map<string, number>();
  constructor(private costRate: number) {}
  step(target: Map<string, number>, r: (id: string) => number) {
    let turnover = 0;
    for (const id of new Set([...target.keys(), ...this.held.keys()])) turnover += Math.abs((target.get(id) ?? 0) - (this.held.get(id) ?? 0));
    const cost = turnover * this.costRate;
    let gross = 0;
    for (const [id, w] of target) gross += w * r(id);
    const end = 1 + gross;
    this.held = new Map([...target].map(([id, w]) => [id, end > 0 ? (w * (1 + r(id))) / end : 0]));
    return { ret: gross - cost, turnover };
  }
  /** A period without trading: holdings drift with prices, no costs. */
  hold(r: (id: string) => number) {
    return this.step(new Map(this.held), r);
  }
}
