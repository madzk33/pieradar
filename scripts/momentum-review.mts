/**
 * Twice-yearly review of the live momentum portfolio, with the rules fixed in
 * src/lib/research/longtest/momentum.ts. Adds one review to
 * src/lib/research/momentum-model.json, which the Allocate page and the live
 * record read. Earlier reviews are never changed.
 *
 *   npm run research:momentum      # early April and early October
 *
 * Uses prices and SEC filings up to the last finished March or September.
 * Needs SEC_CONTACT in .env.local. Touches no database.
 */
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import nextEnv from "@next/env";

nextEnv.loadEnvConfig(process.cwd());
const now = new Date();
const today = now.toISOString().slice(0, 10);
// Fresh downloads for each run day: the back-test's own cache is never refreshed.
process.env.LONGTEST_CACHE_DIR = path.join(".data", "momentum-review", today);
const { loadSp500Data } = await import("../src/lib/research/longtest/data");
const { candidatesAt, selectWithBuffer, targetWeights, RULES } = await import("../src/lib/research/longtest/momentum");
const { dataSymbol } = await import("../src/lib/research/longtest/identity");
type Model = import("../src/lib/research/momentum-model").MomentumModel;

const FILE = "src/lib/research/momentum-model.json";
/** Fewer rankable stocks than this means a source failed: stop instead of recording a partial list. */
const MIN_CANDIDATES = 440;

const model = JSON.parse(await fs.readFile(FILE, "utf8").catch(() => '{"reviews":[]}')) as Model;
const data = await loadSp500Data({ from: new Date(now.getTime() - 2 * 366 * 86_400_000).toISOString().slice(0, 10), to: today, liveMembers: true }, console.log);
const days = data.benches.get("^GSPC")!.days;
const asOf = days.filter((d, i) => days[i + 1] && days[i + 1].slice(0, 7) !== d.slice(0, 7) && (RULES.months as readonly string[]).includes(d.slice(5, 7))).at(-1)!;
const last = model.reviews.at(-1);
if (last && last.asOf >= asOf) {
  console.log(`Already reviewed for ${last.asOf}; nothing to do.`);
  process.exit(0);
}

const xs = candidatesAt(data, asOf);
console.log(`${asOf}: ${xs.length} stocks ranked, ${data.missingAt!(asOf)} members without data`);
if (xs.length < MIN_CANDIDATES) throw new Error(`Only ${xs.length} stocks could be ranked; not recording a partial review.`);
// A held stock whose ticker has since changed keeps its place under the new one.
const held = new Set(last?.picks.map((p) => dataSymbol(p.id, asOf) ?? p.id));
const picks = new Set(selectWithBuffer(xs.map((x) => x.id), held));
const weights = targetWeights(xs, picks);

const t212 = JSON.parse(readFileSync(".data/t212-instruments.json", "utf8")) as { ticker: string; shortName: string; name: string; type: string }[];
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
const onT212 = new Map(t212.filter((i) => i.type === "STOCK" && /_US_EQ$/.test(i.ticker)).map((i) => [norm(i.shortName), i]));
/** SEC industry codes put these in the wrong sector. */
const SECTOR_FIX: Record<string, string> = { BE: "Industrials", CNC: "Health Care", ILMN: "Health Care", KEYS: "Technology" };
const info = new Map(data.universe.map((u) => [u.id, u]));

model.reviews.push({
  asOf,
  recordedAt: new Date().toISOString(),
  ranked: xs.length,
  picks: [...weights]
    .map(([id, weight]) => ({ id, name: onT212.get(norm(id))?.name ?? info.get(id)!.name, sector: SECTOR_FIX[id] ?? info.get(id)!.sector, t212Ticker: onT212.get(norm(id))?.ticker ?? null, rank: xs.findIndex((x) => x.id === id) + 1, weight: Number(weight.toFixed(6)) }))
    .sort((a, b) => b.weight - a.weight),
  dropped: [...held].filter((id) => !picks.has(id)),
});
await fs.writeFile(FILE, JSON.stringify(model, null, 1) + "\n");
for (const p of model.reviews.at(-1)!.picks) console.log(`${String(p.rank).padStart(4)}  ${p.id.padEnd(6)} ${(p.weight * 100).toFixed(2).padStart(5)}%  ${p.t212Ticker ?? "NOT ON TRADING 212"}  ${p.sector}  ${p.name}`);
process.exit(0);
