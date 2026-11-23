/**
 * Runs one research allocation from the CLI and prints a summary.
 *   npm run research:run -- '{"amount":10000,"currency":"GBP","mode":"dip"}'
 */
import { createRun, executeRun, getRun, ResearchParamsSchema, type ResearchResult } from "../src/lib/research/run";

const params = ResearchParamsSchema.parse(JSON.parse(process.argv[2] ?? '{"amount":10000,"currency":"GBP","mode":"dip"}'));
const t = Date.now();
const id = await createRun(params);
await executeRun(id, params);
const run = await getRun(id);
for (const s of run?.stages ?? []) {
  const ms = s.finishedAt ? Date.parse(s.finishedAt) - Date.parse(s.startedAt) : NaN;
  console.log(`  ${s.label.padEnd(46)} ${String(Math.round(ms / 100) / 10).padStart(6)}s  ${s.detail ?? ""}`);
}
if (run?.status !== "done") {
  console.log("FAILED:", run?.error);
  process.exit(1);
}
const r = run.result as ResearchResult;
const f = (x: number) => x.toLocaleString("en-GB", { maximumFractionDigits: 0 });
console.log(`\n${params.mode.toUpperCase()} ${params.currency} ${f(params.amount)} → allocated ${f(r.summary.allocated)}, unallocated ${f(r.summary.unallocated)} (${r.summary.status}) in ${((Date.now() - t) / 1000).toFixed(0)}s`);
console.log(`portfolio vol ${(100 * (r.summary.portfolioVol ?? 0)).toFixed(1)}% · 1y hist. max drawdown ${(100 * (r.summary.historicalMaxDrawdown ?? 0)).toFixed(1)}% · expected ${r.summary.expectedReturn ? (100 * r.summary.expectedReturn.value).toFixed(1) + "%" : "n/a"}`);
for (const s of r.sleeves) {
  console.log(`\n[${s.mode}] budget ${f(s.budget)} · ${s.outcome.reasons.join(" ")}`);
  for (const p of s.positions) {
    const c = r.candidates[p.id];
    console.log(`  ${p.id.padEnd(9)} ${c.name.slice(0, 26).padEnd(26)} ${f(p.amountBase).padStart(6)} (${(p.weight * 100).toFixed(1)}%) score ${Math.round(c.scores[s.mode]!.score!)} ${c.dip?.class ?? ""} ${c.val?.label ?? ""} · base ${c.scen?.available ? (c.scen.base!.return * 100).toFixed(0) + "%" : "n/a"} bear ${c.scen?.available ? (c.scen.bear!.return * 100).toFixed(0) + "%" : "n/a"} ${p.binding.join(",")}`);
  }
}
const st = r.screened.reduce((a: Record<string, number>, x) => ((a[x.status] = (a[x.status] ?? 0) + 1), a), {});
console.log("\nscreened:", JSON.stringify(st));
process.exit(0);
