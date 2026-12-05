/**
 * Walk-forward back-test of the research engine; saves the result.
 *   npm run research:backtest
 *   npm run research:backtest -- '{"start":"2024-06-01","risk":"medium"}'
 */
import { getDb, schema } from "../src/lib/db/client";
import { runBacktest, type BacktestParams, type SeriesStats } from "../src/lib/research/backtest";

const overrides = JSON.parse(process.argv[2] ?? "{}") as Partial<BacktestParams>;
const params: BacktestParams = { start: "2024-06-01", modes: ["sip", "dip", "upside"], risk: "medium", costRate: 0.002, randomPaths: 200, ...overrides };
const t = Date.now();
const r = await runBacktest(params, (m) => console.log(m));
const db = await getDb();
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
console.log("\nDIP CLASSIFIER (forward returns vs equal-weight universe)");
for (const d of r.dip)
  console.log(`  ${d.class.padEnd(12)} 3m: n=${String(d.n3m).padStart(5)} avg ${p(d.avg3m)} excess ${p(d.excess3m)} beat ${p(d.hit3m, 0)} | 6m: n=${String(d.n6m).padStart(5)} avg ${p(d.avg6m)} excess ${p(d.excess6m)} beat ${p(d.hit6m, 0)}`);
process.exit(0);
