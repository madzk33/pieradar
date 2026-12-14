/**
 * What the whole Allocate plan would have returned: an index fund alone, or
 * with 10% or 20% in momentum. Uses the monthly returns saved by the one-time
 * momentum test, so that strategy isn't run again.
 *   npx tsx scripts/plan-test.mts .data/longtest/<momentum run>.json
 * World = ACWI (a real fund, after fees; VWRP only started in 2019), S&P 500 = IVV.
 * Writes only to .data/longtest.
 */
import { promises as fs } from "node:fs";
import { stats } from "../src/lib/research/backtest";
import { Book } from "../src/lib/research/engine/book";
import { closeAt } from "../src/lib/research/engine/pit";
import { blockBootstrap } from "../src/lib/research/engine/stats";
import { rawPrices } from "../src/lib/research/longtest/data";
import type { MomentumResult } from "../src/lib/research/longtest/momentum";

const COST = 0.002;
const SHARES = [0, 0.1, 0.2];
const START = 10_000;
const MONTHLY = 200;

const file = process.argv[2];
if (!file) throw new Error("Usage: plan-test.mts <saved momentum run>");
const saved = JSON.parse(await fs.readFile(file, "utf8")) as MomentumResult;
const dates = [saved.window.start, ...saved.strategy.monthly.map((m) => m.date)];
const momentum = saved.strategy.monthly.map((m) => m.ret);
const n = momentum.length;
const yearsOf = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / (365.25 * 86_400_000);
const years = yearsOf(dates[0], dates[n]);

const monthly = async (symbol: string) => {
  const p = await rawPrices(symbol);
  if (!p || p.days[0] > dates[0] || p.days.at(-1)! < dates[n]) throw new Error(`${symbol}: prices don't cover the window`);
  const s = { days: p.days, closes: p.adj, volumes: p.volume };
  return dates.slice(1).map((d, k) => closeAt(s, d)! / closeAt(s, dates[k])! - 1);
};
const funds = { World: await monthly("ACWI"), "S&P 500": await monthly("IVV") };
const pounds = await monthly("GBPUSD=X"); // a rising pound lowers returns measured in pounds

/** Back to target every March and September (and at the start). */
function rebalanced(core: number[], share: number) {
  const book = new Book(COST);
  return core.map((c, k) => {
    const r = (id: string) => (id === "core" ? c : momentum[k]);
    const trade = k === 0 || ["03", "09"].includes(dates[k].slice(5, 7));
    return (trade ? book.step(new Map([["core", 1 - share], ["momentum", share]]), r) : book.hold(r)).ret;
  });
}

/** £10,000 at the start, then £200 a month to whatever is furthest below target. Nothing is ever sold. */
function adding(core: number[], share: number) {
  let [c, m] = [0, 0];
  core.forEach((r, k) => {
    const cash = k === 0 ? START : MONTHLY;
    const toMomentum = Math.min(cash, Math.max(0, share * (c + m + cash) - m));
    m = (m + toMomentum * (1 - COST)) * (1 + momentum[k]);
    c = (c + (cash - toMomentum) * (1 - COST)) * (1 + r);
  });
  return { end: c + m, momentumShare: m / (c + m) };
}

const pc = (x: number, d = 1) => `${(x * 100).toFixed(d)}%`.padStart(7);
const out: object[] = [];
console.log(`${dates[0]} → ${dates[n]}, ${n} months; paid in: ${START + MONTHLY * (n - 1)}`);
for (const [name, core] of Object.entries(funds)) {
  const base = rebalanced(core, 0);
  for (const share of SHARES) {
    const rets = rebalanced(core, share);
    const row = (xs: number[]) => stats("", xs.map((ret, k) => ({ date: dates[k + 1], ret })), years);
    const usd = row(rets);
    const gbp = row(rets.map((r, k) => (1 + r) / (1 + pounds[k]) - 1));
    const h = Math.floor(n / 2);
    const half = (a: number, b: number) => Math.pow(rets.slice(a, b).reduce((x, r) => x * (1 + r), 1), 1 / yearsOf(dates[a], dates[b])) - 1;
    const lead = share ? blockBootstrap(rets.map((r, k) => r - base[k])) : null;
    const add = adding(core, share);
    // Rolling five-year periods in which the mix ended ahead of the fund alone.
    let [ahead, windows] = [0, 0];
    for (let i = 0; share && i + 60 <= n; i++, windows++) {
      const grow = (xs: number[]) => xs.slice(i, i + 60).reduce((x, r) => x * (1 + r), 1);
      if (grow(rets) > grow(base)) ahead++;
    }
    out.push({ fund: name, share, usd: { ...usd, monthly: undefined }, gbp: { ...gbp, monthly: undefined }, halves: [half(0, h), half(h, n)], lead, ahead, windows, adding: add });
    console.log(
      `${name.padEnd(8)} ${pc(share, 0)}  yr ${pc(usd.cagr, 2)}  vol ${pc(usd.vol)}  fall ${pc(usd.maxDrawdown)}  | £ yr ${pc(gbp.cagr, 2)} fall ${pc(gbp.maxDrawdown)} end ${(START * (1 + gbp.totalReturn)).toFixed(0)} | halves ${pc(half(0, h))} ${pc(half(h, n))} | lead ${lead ? `${pc(lead.annual, 2)} (${pc(lead.lo, 2)} to ${pc(lead.hi, 2)})` : "-"} | 5y ahead ${ahead}/${windows} | adding, $: ${add.end.toFixed(0)}, momentum ends at ${pc(add.momentumShare)}`,
    );
  }
}
await fs.writeFile(file.replace("momentum-", "plan-"), JSON.stringify({ from: file, window: saved.window, rows: out }, null, 1));
process.exit(0);
