/**
 * Runs the pre-registered momentum strategy (src/lib/research/longtest/momentum.ts).
 *   npx tsx scripts/momentum-test.mts 2024-06-01 2026-06-30   # code check on recent months
 *   npx tsx scripts/momentum-test.mts 2012-01-01 2024-05-31   # the closed window: meant to be run once
 * Needs SEC_CONTACT in .env.local. Writes only to .data/longtest, not to any database.
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import nextEnv from "@next/env";
import { loadSp500Data } from "../src/lib/research/longtest/data";
import { runMomentum } from "../src/lib/research/longtest/momentum";

nextEnv.loadEnvConfig(process.cwd());
const [start, end] = process.argv.slice(2);
if (!start || !end) throw new Error("Usage: momentum-test.mts <start> <end>");
const rules = createHash("sha256").update(await fs.readFile("src/lib/research/longtest/momentum.ts")).digest("hex").slice(0, 12);
const note = (e: object) =>
  fs.appendFile(".data/longtest/runs.jsonl", JSON.stringify({ ...e, at: new Date().toISOString(), rules, params: { strategy: "momentum-50", dataset: "sp500-pit", start, end } }) + "\n");

const from = new Date(Date.parse(start) - 2 * 366 * 86_400_000).toISOString().slice(0, 10);
const data = await loadSp500Data({ from, to: end }, console.log);
await note({ event: "started" });
const r = runMomentum(data, { start, end });
const resultFile = `momentum-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
await fs.writeFile(`.data/longtest/${resultFile}`, JSON.stringify(r));
await note({ event: "finished", resultFile });

const p = (x: number | null | undefined) => (x == null ? "n/a" : `${(x * 100).toFixed(1)}%`).padStart(7);
console.log(`\n${r.window.start} → ${r.window.end}, ${r.window.months} months (halves split at ${r.window.split}), rules ${rules}`);
for (const s of [r.strategy, r.sp500, r.sizeWeighted, r.equalWeighted]) console.log(`${s.label.padEnd(36)} CAGR ${p(s.cagr)}  total ${p(s.totalReturn)}  vol ${p(s.vol)}  worst fall ${p(s.maxDrawdown)}`);
console.log(`halves: strategy ${r.halves.strategy.map(p).join(" /")}   S&P 500 ${r.halves.sp500.map(p).join(" /")}`);
for (const [l, c] of [["vs S&P 500", r.vsSp500], ["vs every candidate by size", r.vsSizeWeighted]] as const) console.log(`${l}: ${p(c?.annual)} a year, 90% range ${p(c?.lo)} to ${p(c?.hi)}, P(>0) ${p(c?.pPositive)}`);
console.log(`random (${r.random.paths}): p5 ${p(r.random.p5)} p50 ${p(r.random.p50)} p95 ${p(r.random.p95)} → beats ${p(r.random.beaten)}`);
console.log(`turnover ${p(r.turnoverPerYear)} a year (buys + sells)`);
for (const b of r.rebalances) console.log(`  ${b.date}  ${b.candidates} candidates  ${b.replaced} new  top: ${b.top.map(([id, w]) => `${id} ${(w * 100).toFixed(1)}%`).join(", ")}`);
console.log(`\nPASS MARK (S&P 500 beaten in both halves, ≥90% of random beaten): ${r.passed ? "PASSED" : "FAILED"}`);
process.exit(0);
