/**
 * Walk-forward back-test of the research engine; saves the result.
 *   npm run research:backtest                 recent window, current universe (all markets)
 *   npm run research:longtest                 closed out-of-sample window, S&P 500 members at the time (US)
 *   npm run research:backtest -- '{"start":"2024-06-01","risk":"medium"}'
 * The long test needs SEC_CONTACT (a contact email SEC requires from automated clients) in .env.local.
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import nextEnv from "@next/env";
import { getDb, schema } from "../src/lib/db/client";
import { loadCurrentData, runBacktestOn, type BacktestParams, type BacktestResult, type SeriesStats } from "../src/lib/research/backtest";
import { loadSp500Data } from "../src/lib/research/longtest/data";

nextEnv.loadEnvConfig(process.cwd());
const overrides = JSON.parse(process.argv[2] ?? "{}") as Partial<BacktestParams>;
const params: BacktestParams = { start: "2024-06-01", modes: ["sip", "dip", "upside"], risk: "medium", costRate: 0.002, randomPaths: 200, ...overrides };
const t = Date.now();
const log = (m: string) => console.log(m);
const long = params.dataset === "sp500-pit";
// Opened first: if the site is running, stop here rather than after the whole test.
const db = await getDb();

/**
 * Plain-file ledger of every run on the closed window (the local database can be rebuilt, this shouldn't be).
 * Rules are fingerprinted from the engine's source, so any change to it counts as another try.
 */
const LEDGER = path.join(process.cwd(), ".data", "longtest", "runs.jsonl");
type Run = { event: "started" | "finished"; at: string; rules: string; params: BacktestParams; resultFile?: string };
const sources = (await fs.readdir("src/lib/research", { recursive: true })).filter((f) => f.endsWith(".ts") && !f.includes("track-record")).sort();
const rules = createHash("sha256");
for (const f of sources) rules.update(f).update(await fs.readFile(path.join("src/lib/research", f)));
const rulesHash = rules.update(JSON.stringify({ ...params, start: undefined, end: undefined })).digest("hex").slice(0, 12);
const note = (e: Omit<Run, "at" | "rules" | "params">) => fs.appendFile(LEDGER, JSON.stringify({ ...e, at: new Date().toISOString(), rules: rulesHash, params }) + "\n");
if (long) await note({ event: "started" });

// The engine needs about two years of history before the first rebalance.
const from = new Date(Date.parse(params.start) - 2 * 366 * 86_400_000).toISOString().slice(0, 10);
const data = long ? await loadSp500Data({ from, to: params.end ?? new Date().toISOString().slice(0, 10) }, log) : await loadCurrentData(log);
const r: BacktestResult = await runBacktestOn(data, params, log);
if (long) {
  const resultFile = `result-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  await note({ event: "finished", resultFile });
  const runs = (await fs.readFile(LEDGER, "utf8")).trim().split("\n").map((l) => JSON.parse(l) as Run).filter((x) => x.event === "finished" && x.params.start === params.start && x.params.end === params.end);
  r.holdout = { ruleSetsRun: new Set(runs.map((x) => x.rules)).size, firstRunAt: runs[0].at };
  await fs.writeFile(path.join(path.dirname(LEDGER), resultFile), JSON.stringify(r));
}
await db.insert(schema.researchBacktests).values({ configVersion: r.configVersion, universeVersion: r.universeVersion, params, result: r });

const p = (x: number | null | undefined, d = 1) => (x == null ? "  n/a " : `${(x * 100).toFixed(d).padStart(6)}%`);
const row = (s: SeriesStats) =>
  `${s.label.slice(0, 50).padEnd(50)} total ${p(s.totalReturn)}  CAGR ${p(s.cagr)}  vol ${p(s.vol)}  ret/vol ${s.ratio == null ? " n/a" : s.ratio.toFixed(2).padStart(5)}  worst fall ${p(s.maxDrawdown)}${s.beatBenchmarkMonths != null ? `  beat S&P ${s.beatBenchmarkMonths}/${s.monthly.length}` : ""}`;
console.log(`\nWindow ${r.window.start} → ${r.window.end} (${r.window.months} months), config ${r.configVersion}, ${((Date.now() - t) / 1000).toFixed(0)}s\n`);
console.log("BASELINES");
console.log(row(r.baselines.sp500));
if (r.baselines.world) console.log(row(r.baselines.world));
console.log(row(r.baselines.equalWeightUniverse));
for (const [m, x] of Object.entries(r.modes)) {
  if (!x) continue;
  console.log(`\n${m.toUpperCase()}  avg ${x.avgHoldings.toFixed(1)} holdings · ${(x.avgInvested * 100).toFixed(0)}% invested · turnover ${(x.avgTurnover * 100).toFixed(0)}%/month · ${x.monthsWithoutPicks} months with no picks`);
  console.log(row(x.asAllocated));
  console.log(row(x.fullyInvested));
  console.log(row(x.equalWeightPicks));
  console.log(row(x.inverseVolPicks));
  console.log(`most held: ${x.mostHeld.slice(0, 8).map((h) => `${h.id} ${(h.avgWeight * 100).toFixed(1)}%`).join(", ")}`);
  console.log(`sectors: ${x.sectorWeights.slice(0, 5).map((s) => `${s.sector} ${(s.weight * 100).toFixed(0)}%`).join(", ")}`);
  console.log(`random ${x.random.paths} paths, CAGR p5 ${p(x.random.p5)} p50 ${p(x.random.p50)} p95 ${p(x.random.p95)} → engine beats ${(x.random.percentileOfStrategy * 100).toFixed(0)}% of random portfolios`);
}
console.log("\nWEIGHT SETS (fully invested; halves vs equal-weight universe; % of random portfolios beaten)");
for (const v of r.variants) {
  console.log(`  ${v.label}`);
  for (const [m, x] of Object.entries(v.modes)) {
    if (!x) continue;
    const h = x.halves;
    console.log(`    ${m.padEnd(7)} CAGR ${p(x.fullyInvested.cagr)}  ret/vol ${x.fullyInvested.ratio?.toFixed(2) ?? "n/a"}  halves ${p(h.engine[0])} /${p(h.engine[1])} vs ${p(h.universe[0])} /${p(h.universe[1])}  random ${(x.random.percentileOfStrategy * 100).toFixed(0)}%  turnover ${(x.avgTurnover * 100).toFixed(0)}%`);
  }
  console.log(`    weights: ${Object.entries(v.weights).map(([m, w]) => `${m} ${JSON.stringify(w)}`).join(" | ")}`);
}
console.log("\nEVIDENCE (fully invested excess per year, 90% interval; deflated Sharpe vs the universe)");
for (const v of r.variants) {
  console.log(`  ${v.label}`);
  for (const [m, mr] of Object.entries(v.modes)) {
    const e = mr?.evidence;
    if (!e) continue;
    const ci = (c: typeof e.vsUniverse) => (c ? `${p(c.annual)} [${p(c.lo)} … ${p(c.hi)}] P(>0) ${(c.pPositive * 100).toFixed(0)}%` : "n/a");
    console.log(`    ${m.padEnd(7)} vs universe ${ci(e.vsUniverse)}  vs S&P ${ci(e.vsSp500)}  DSR ${e.deflatedSharpe?.toFixed(2) ?? "n/a"}  → ${e.verdict}`);
  }
}
if (r.dataset) console.log(`\nDATASET ${r.dataset.label}: avg ${r.dataset.avgMembers?.toFixed(0)} members covered, ${r.dataset.avgMissing?.toFixed(0) ?? 0} missing a month`);
if (r.holdout) console.log(`HOLDOUT rule sets run on this window: ${r.holdout.ruleSetsRun} (first on ${r.holdout.firstRunAt.slice(0, 10)})`);
const fe = (rows: { label: string; months: number; meanIc: number | null; tStat: number | null; hitRate: number | null; meanIc3m?: number | null }[]) =>
  rows.forEach((f) => console.log(`  ${f.label.padEnd(42)} months ${String(f.months).padStart(3)}  IC ${f.meanIc == null ? "  n/a " : f.meanIc.toFixed(3).padStart(6)}  t ${f.tStat == null ? " n/a" : f.tStat.toFixed(2).padStart(5)}  positive ${f.hitRate == null ? "n/a" : (f.hitRate * 100).toFixed(0) + "%"}${f.meanIc3m != null ? `  IC3m ${f.meanIc3m.toFixed(3)}` : ""}`));
console.log("\nFACTOR EVIDENCE (strategy window, IC vs next-month return)");
fe(r.factorEvidence);
if (r.priceFactorEvidence) {
  console.log(`\nPRICE FACTORS, LONG HISTORY ${r.priceFactorEvidence.from} → ${r.priceFactorEvidence.to}, ${r.priceFactorEvidence.stocks} stocks`);
  fe(r.priceFactorEvidence.rows);
}
const sc = r.scenarioCheck;
if (sc) {
  console.log(`\nSCENARIO MODEL vs 12-MONTH OUTCOMES ${sc.from} → ${sc.to} (${sc.months} months, ${sc.observations} stock-months)`);
  for (const m of sc.models)
    console.log(
      `  ${m.label.padEnd(32)} months ${String(m.months).padStart(3)}  below bear ${p(m.below, 0)} inside ${p(m.inside, 0)} above bull ${p(m.above, 0)}  IC ${m.meanIc == null ? "  n/a" : m.meanIc.toFixed(3)} t ${m.tStat == null ? "n/a" : m.tStat.toFixed(2)}  avg expected ${p(m.avgExpected)} realised ${p(m.avgRealised)}`,
    );
  console.log(`  fitted width ${sc.fittedWidth?.toFixed(2) ?? "n/a"} (live ${sc.liveWidth})  volatility-alone IC ${sc.volatilityIc.meanIc?.toFixed(3)} t ${sc.volatilityIc.tStat?.toFixed(2)}`);
}
console.log("\nDIP CLASSIFIER (forward returns vs equal-weight universe)");
for (const d of r.dip)
  console.log(`  ${d.class.padEnd(12)} 3m: n=${String(d.n3m).padStart(5)} avg ${p(d.avg3m)} excess ${p(d.excess3m)} beat ${p(d.hit3m, 0)} | 6m: n=${String(d.n6m).padStart(5)} avg ${p(d.avg6m)} excess ${p(d.excess6m)} beat ${p(d.hit6m, 0)}`);
process.exit(0);
