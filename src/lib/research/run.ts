/**
 * Research run orchestrator: universe → data → analysis → scenarios → scoring →
 * allocation → report. Each stage is written to the run record as it starts
 * and finishes, and the UI shows exactly those records — no simulated progress.
 *
 * Output is general research and a model allocation for the user to review.
 * Nothing here places orders.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db/client";
import { fetchTimes, loadCurrencies, loadFundamentals, loadPriceSeries, syncResearchFundamentals, syncResearchPrices, type PriceSeries } from "./data/store";
import { financialsPageUrl, quotePageUrl, yahooFx, yahooQuotes, type LiveQuote } from "./data/yahoo";
import { ALL_MARKETS, BENCHMARKS, UNIVERSE, UNIVERSE_BY_ID, UNIVERSE_VERSION, type UniverseEntry } from "./universe";
import { CONFIG_VERSION, DEFAULT_MAX_HOLDINGS, MIN_COVERAGE, RISK_PROFILES, THRESHOLDS } from "./engine/config";
import { computeTechnicals, maxDrawdown } from "./engine/technicals";
import { classifyDip, computeFundamentals } from "./engine/fundamentals";
import { assessValuation, median, rawValuation } from "./engine/valuation";
import { checkEligibility } from "./engine/eligibility";
import { buildScenarios } from "./engine/scenarios";
import { computeFactors, modeScore, type ModeScore, type ScoringInput } from "./engine/scoring";
import { covariance } from "./engine/covariance";
import { allocate, type AllocationOutcome, type AllocConstraints } from "./engine/allocate";
import { risks, whyNow, whyThisAmount, whyThisStock } from "./engine/explain";
import type { DipAssessment, Eligibility, FundamentalProfile, Mode, Scenarios, Technicals, ValuationProfile } from "./engine/types";

// ─── inputs ──────────────────────────────────────────────────────────────────

const MarketEnum = z.enum(ALL_MARKETS as [string, ...string[]]);

export const ResearchParamsSchema = z
  .object({
    amount: z.number().positive().max(10_000_000),
    currency: z.enum(["GBP", "EUR", "USD"]),
    mode: z.enum(["sip", "dip", "upside", "combined"]),
    split: z.object({ sip: z.number().min(0).max(100), dip: z.number().min(0).max(100), upside: z.number().min(0).max(100) }).optional(),
    horizonYears: z.union([z.literal(1), z.literal(3), z.literal(5), z.literal(10)]).default(3),
    risk: z.enum(["low", "medium", "high"]).default("medium"),
    markets: z.array(MarketEnum).min(1).default(ALL_MARKETS),
    excludeSectors: z.array(z.string().max(40)).max(20).default([]),
    excludeTickers: z.array(z.string().max(20)).max(100).default([]),
    preferSectors: z.array(z.string().max(40)).max(11).default([]),
    maxHoldings: z.number().int().min(3).max(30).optional(),
    maxPosition: z.number().min(0.03).max(0.5).optional(),
    maxSector: z.number().min(0.1).max(1).optional(),
    fractional: z.boolean().default(true),
    existing: z.array(z.object({ id: z.string().max(20), value: z.number().min(0) })).max(100).default([]),
  })
  .superRefine((p, ctx) => {
    if (p.mode === "combined") {
      const s = p.split;
      if (!s) ctx.addIssue({ code: "custom", message: "Combined mode needs a split between strategies" });
      else if (Math.abs(s.sip + s.dip + s.upside - 100) > 0.01) ctx.addIssue({ code: "custom", message: "Strategy split must add up to 100%" });
    }
  });
export type ResearchParams = z.infer<typeof ResearchParamsSchema>;

// ─── outputs ─────────────────────────────────────────────────────────────────

export interface Source {
  title: string;
  publisher: string;
  url: string;
  asOf: string | null;
  finding: string;
}

export interface CandidateDetail {
  id: string;
  name: string;
  local: string;
  market: string;
  sector: string;
  t212Ticker: string;
  currency: string;
  quote: (LiveQuote & { change: number }) | null;
  tech: Technicals;
  fund: FundamentalProfile | null;
  val: ValuationProfile | null;
  dip: DipAssessment | null;
  scen: Scenarios | null;
  scores: Partial<Record<Mode, ModeScore>>;
  qualification: Partial<Record<Mode, { qualified: boolean; reasons: string[] }>>;
  confidence: "High" | "Medium" | "Low";
  riskClass: "Lower" | "Moderate" | "Higher" | "High";
  sources: Source[];
}

export interface ReportPosition {
  id: string;
  amountBase: number;
  amountLocal: number;
  shares: number;
  weight: number;
  riskContribution: number;
  binding: string[];
  whyStock: string[];
  whyNow: string[];
  whyAmount: string[];
  risks: string[];
  invalidation: string[];
}

export interface Sleeve {
  mode: Mode;
  budget: number;
  minScore: number;
  constraints: AllocConstraints;
  outcome: Omit<AllocationOutcome, "positions">;
  positions: ReportPosition[];
  /** Best qualifying candidates that weren't selected, for "add a stock". */
  alternates: string[];
}

export interface ResearchResult {
  configVersion: string;
  universeVersion: string;
  generatedAt: string;
  dataAsOf: { latestClose: string | null; quotesAt: string | null; fundamentalsFetched: string | null };
  baseCurrency: string;
  fx: Record<string, number>;
  sleeves: Sleeve[];
  summary: {
    budget: number;
    allocated: number;
    unallocated: number;
    status: AllocationOutcome["status"];
    holdings: number;
    sectors: { sector: string; amount: number }[];
    portfolioVol: number | null;
    historicalMaxDrawdown: number | null;
    expectedReturn: { value: number; coverage: number } | null;
  };
  candidates: Record<string, CandidateDetail>;
  screened: { id: string; name: string; sector: string; status: Eligibility["status"]; reasons: string[]; scores: Partial<Record<Mode, number | null>> }[];
  covariance: { ids: string[]; matrix: number[][] };
  limitations: string[];
}

// ─── run lifecycle ───────────────────────────────────────────────────────────

export async function createRun(params: ResearchParams): Promise<string> {
  const db = await getDb();
  const id = randomUUID();
  await db.insert(schema.researchRuns).values({ id, params, configVersion: CONFIG_VERSION, status: "running" });
  return id;
}

async function stageTracker(runId: string) {
  const db = await getDb();
  const stages: { key: string; label: string; startedAt: string; finishedAt?: string; detail?: string }[] = [];
  const save = () => db.update(schema.researchRuns).set({ stages }).where(eq(schema.researchRuns.id, runId));
  return {
    async run<T>(key: string, label: string, fn: () => Promise<{ value: T; detail?: string }>): Promise<T> {
      const s: (typeof stages)[number] = { key, label, startedAt: new Date().toISOString() };
      stages.push(s);
      await save();
      const { value, detail } = await fn();
      s.finishedAt = new Date().toISOString();
      s.detail = detail;
      await save();
      return value;
    },
  };
}

const DEFAULT_CCY: Record<string, string> = { US: "USD", UK: "GBp", DE: "EUR", FR: "EUR", NL: "EUR", ES: "EUR", CH: "CHF", CA: "CAD", BE: "EUR", AT: "EUR", PT: "EUR" };
const isoDaysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);

export async function executeRun(runId: string, params: ResearchParams): Promise<void> {
  const db = await getDb();
  try {
    const result = await research(runId, params);
    await db.update(schema.researchRuns).set({ status: "done", result }).where(eq(schema.researchRuns.id, runId));
  } catch (err) {
    await db
      .update(schema.researchRuns)
      .set({ status: "error", error: String((err as Error).message ?? err).slice(0, 500) })
      .where(eq(schema.researchRuns.id, runId));
  }
}

async function research(runId: string, p: ResearchParams): Promise<ResearchResult> {
  const stage = await stageTracker(runId);
  const modes: Mode[] = p.mode === "combined" ? (["sip", "dip", "upside"] as Mode[]).filter((m) => (p.split?.[m] ?? 0) > 0) : [p.mode];
  const profile = RISK_PROFILES[p.risk];
  const limitations: string[] = [
    "News, catalysts, analyst revisions and management changes are not yet assessed (research step 2); those factors are left out of scores and the remaining weights are re-normalised.",
    "Prices and fundamentals come from Yahoo Finance's free endpoints (unofficial, may be delayed or incomplete).",
    "Returns, volatility and correlations are measured in each stock's trading currency; currency moves against your base currency are not modelled.",
    "Index ETFs are not yet included in Smart SIP.",
  ];

  // 1. Universe
  const universe = await stage.run("universe", "Selecting the investment universe", async () => {
    const excluded = new Set(p.excludeTickers.map((t) => t.toUpperCase()));
    const items = UNIVERSE.filter((u) => u.kind === "stock" && p.markets.includes(u.market));
    const mark = (u: UniverseEntry) => {
      const reasons: string[] = [];
      if (p.excludeSectors.includes(u.sector)) reasons.push(`Sector ${u.sector} excluded by you`);
      if (excluded.has(u.id.toUpperCase()) || excluded.has(u.local.toUpperCase())) reasons.push("Excluded by you");
      return { u, excludedReasons: reasons };
    };
    const value = items.map(mark);
    return { value, detail: `${value.length} large-cap stocks across ${new Set(value.map((v) => v.u.market)).size} Trading 212 markets` };
  });
  const ids = universe.map((x) => x.u.id);
  const benchIds = [...new Set(universe.map((x) => BENCHMARKS[x.u.market]))];

  // 2–3. Data (cached; only stale symbols are fetched)
  await stage.run("prices", "Updating price history", async () => {
    const r = await syncResearchPrices([...ids, ...benchIds]);
    return { value: r, detail: `${r.fetched} refreshed, ${r.checked - r.fetched - r.failed.length} already current${r.failed.length ? `, ${r.failed.length} unavailable` : ""}` };
  });
  await stage.run("fundamentals", "Updating company financials", async () => {
    const r = await syncResearchFundamentals(ids);
    return { value: r, detail: `${r.fetched} refreshed, ${r.checked - r.fetched - r.failed.length} already current${r.failed.length ? `, ${r.failed.length} unavailable` : ""}` };
  });

  // 4. Quotes & FX
  const { quotes, currencies, fx } = await stage.run("quotes", "Fetching live prices and exchange rates", async () => {
    const quotes = await yahooQuotes(ids);
    const currencies = await loadCurrencies(ids);
    for (const x of universe) if (!currencies.has(x.u.id)) currencies.set(x.u.id, DEFAULT_CCY[x.u.market]);
    const reporting = await loadFundamentals(ids);
    const needed = new Set([...currencies.values(), "USD"]);
    for (const f of reporting.values())
      for (const pts of f.values()) for (const pt of pts.slice(-2)) if (pt.currency) needed.add(pt.currency);
    const fx: Record<string, number> = {};
    const usd: Record<string, number> = {};
    for (const c of needed) {
      try {
        fx[c] = await yahooFx(c, p.currency);
        usd[c] = await yahooFx(c, "USD");
      } catch {
        /* missing FX → those instruments can't be sized; reported below */
      }
    }
    return { value: { quotes, currencies, fx: { toBase: fx, toUsd: usd } }, detail: `${quotes.size} of ${ids.length} live quotes, ${Object.keys(fx).length} currencies` };
  });

  // 5. Analysis
  const analysed = await stage.run("analysis", "Analysing prices, financials and valuations", async () => {
    const convert = (v: number, from: string | null, to: string) => {
      if (!from) return null;
      if (from === to) return v;
      const a = fx.toUsd[from];
      const b = to === "USD" ? 1 : fx.toUsd[to];
      return a != null && b != null ? (v * a) / b : null;
    };
    const [series, benches, funds] = await Promise.all([loadPriceSeries(ids, isoDaysAgo(800)), loadPriceSeries(benchIds, isoDaysAgo(800)), loadFundamentals(ids)]);
    const pre = universe.map(({ u, excludedReasons }) => {
      const q = quotes.get(u.id);
      const s = series.get(u.id);
      const tech = s ? computeTechnicals(s, benches.get(BENCHMARKS[u.market]), q?.price) : null;
      const fund = computeFundamentals(funds.get(u.id));
      const raw = rawValuation(funds.get(u.id), fund, convert);
      return { u, excludedReasons, q, s, tech, fund, raw };
    });
    // Sector medians for relative valuation and context.
    const bySector = (k: (x: (typeof pre)[number]) => number | null) => {
      const m = new Map<string, number[]>();
      for (const x of pre) {
        const v = k(x);
        if (v != null && Number.isFinite(v)) m.set(x.u.sector, [...(m.get(x.u.sector) ?? []), v]);
      }
      return (s: string) => median(m.get(s) ?? []);
    };
    const medPe = bySector((x) => x.raw.pe);
    const medPs = bySector((x) => x.raw.ps);
    const medOp = bySector((x) => x.fund.operatingMargin);
    const medGrowth = bySector((x) => x.fund.revenueCagr3y);
    const value = pre.map((x) => {
      const growth = x.fund.revenueCagr3y ?? x.fund.revenueGrowthYoY;
      const val = assessValuation(x.raw, { pe: medPe(x.u.sector), ps: medPs(x.u.sector) }, growth, x.u.sector);
      const dip = x.tech ? classifyDip(x.tech, x.fund, x.u.sector) : null;
      const ccy = currencies.get(x.u.id)!;
      const eligibility = checkEligibility({
        kind: "stock",
        tech: x.tech,
        fund: x.fund.years ? x.fund : null,
        val,
        hasLiveQuote: !!x.q,
        fxToUsd: fx.toUsd[ccy] ?? null,
        marketCapUsd: x.raw.marketCapUsd,
        excludedReasons: [...x.excludedReasons, ...(fx.toBase[ccy] == null ? ["No exchange rate available for its currency"] : [])],
      });
      return { ...x, val, dip, eligibility, ccy, sectorMedians: { opMargin: medOp(x.u.sector), growth: medGrowth(x.u.sector) } };
    });
    const eligible = value.filter((x) => x.eligibility.status === "eligible").length;
    return { value, detail: `${eligible} eligible, ${value.filter((x) => x.eligibility.status === "insufficient_evidence").length} with insufficient evidence, ${value.filter((x) => x.eligibility.status === "excluded").length} excluded` };
  });

  // 6. Scenarios
  const withScen = await stage.run("scenarios", "Modelling bull, base and bear scenarios", async () => {
    const value = analysed.map((x) =>
      x.eligibility.status === "eligible" && x.tech ? { ...x, scen: buildScenarios(x.tech.lastClose, x.fund, x.val, p.horizonYears) } : { ...x, scen: null as Scenarios | null },
    );
    const n = value.filter((x) => x.scen?.available).length;
    return { value, detail: `${n} with scenario models, ${value.filter((x) => x.scen && !x.scen.available).length} without enough inputs` };
  });

  // 7. Scoring & qualification
  const scored = await stage.run("scoring", "Scoring opportunities", async () => {
    const pool = withScen.filter((x) => x.eligibility.status === "eligible" && x.tech);
    const inputs: ScoringInput[] = pool.map((x) => ({ id: x.u.id, sector: x.u.sector, kind: "stock", tech: x.tech!, fund: x.fund, val: x.val, scen: x.scen }));
    const factors = computeFactors(inputs);
    const value = pool.map((x, i) => {
      const scores: Partial<Record<Mode, ModeScore>> = {};
      const qualification: Partial<Record<Mode, { qualified: boolean; reasons: string[] }>> = {};
      for (const m of modes) {
        const s = modeScore(factors[i], m, p.preferSectors.includes(x.u.sector) ? 5 : 0);
        scores[m] = s;
        const reasons: string[] = [];
        const th = THRESHOLDS[m];
        if (s.coverage < MIN_COVERAGE) reasons.push(`Insufficient evidence: only ${Math.round(s.coverage * 100)}% of this strategy's factors have data`);
        if (s.score == null || s.score < th.minScore) reasons.push(`Score ${s.score == null ? "n/a" : Math.round(s.score)} below ${th.minScore}`);
        if (x.tech!.volAnnual != null && x.tech!.volAnnual > profile.maxVol) reasons.push(`Volatility above your risk setting (${Math.round(profile.maxVol * 100)}%)`);
        if (m === "dip") {
          if (!x.dip || x.dip.class === "not_a_dip") reasons.push("No meaningful price decline");
          if (x.dip?.class === "value_trap") reasons.push(`Possible value trap: ${x.dip.deteriorationSignals.join("; ")}`);
          if (x.dip?.class === "deep_dip") {
            if (!profile.allowDeepDips) reasons.push("Deep dips excluded at low risk tolerance");
            if ((s.score ?? 0) < th.deepDipMinScore) reasons.push(`Deep dips need a score of ${th.deepDipMinScore}+`);
            if ((factors[i].financialStrength ?? 0) < 50) reasons.push("Deep dips need above-median financial strength");
          }
        }
        if (m === "upside" && (factors[i].growth ?? 0) < 50) reasons.push("Growth below the universe median");
        if (x.scen?.available && (x.scen.expectedReturn ?? 0) < 0)
          reasons.push(`Scenario model expects a decline (probability-weighted ${((x.scen.expectedReturn ?? 0) * 100).toFixed(0)}% over 12 months)`);
        if (m === "sip" && x.dip?.class === "value_trap") reasons.push("Fundamental deterioration signals");
        qualification[m] = { qualified: reasons.length === 0, reasons };
      }
      return { ...x, factors: factors[i], scores, qualification };
    });
    const q = modes.map((m) => `${m.toUpperCase()}: ${value.filter((x) => x.qualification[m]?.qualified).length}`).join(", ");
    return { value, detail: `${value.length} scored; qualifying — ${q}` };
  });

  // 8. Allocation
  const fxBase = fx.toBase;
  const { sleeves, cov, detailIds } = await stage.run("allocation", "Calculating the allocation", async () => {
    const shortlist = new Map<Mode, string[]>();
    for (const m of modes) {
      const ranked = scored
        .filter((x) => x.qualification[m]?.qualified)
        .sort((a, b) => (b.scores[m]?.score ?? 0) - (a.scores[m]?.score ?? 0))
        .map((x) => x.u.id);
      shortlist.set(m, ranked.slice(0, 40));
    }
    const detailIds = [...new Set([...shortlist.values()].flat())];
    const cov = covariance(detailIds, new Map(detailIds.map((id) => [id, (scored.find((x) => x.u.id === id)!.s as PriceSeries)])));
    const existingSector: Record<string, number> = {};
    for (const e of p.existing) {
      const u = UNIVERSE_BY_ID.get(e.id) ?? UNIVERSE.find((x) => x.local.toUpperCase() === e.id.toUpperCase());
      existingSector[u?.sector ?? "Other"] = (existingSector[u?.sector ?? "Other"] ?? 0) + e.value;
    }
    const used = new Set<string>();
    const sleeves: { mode: Mode; budget: number; constraints: AllocConstraints; outcome: AllocationOutcome; alternates: string[] }[] = [];
    for (const m of modes) {
      const budget = p.mode === "combined" ? (p.amount * (p.split![m] ?? 0)) / 100 : p.amount;
      const maxPosition = p.maxPosition ?? profile.maxPosition;
      const maxSector = p.maxSector ?? profile.maxSector;
      const constraints: AllocConstraints = {
        maxPosition,
        maxSector,
        maxHoldings: p.maxHoldings ?? DEFAULT_MAX_HOLDINGS[m],
        minScore: THRESHOLDS[m].minScore,
        clusterCorrelation: 0.8,
        clusterCap: Math.min(maxSector, maxPosition * 1.5),
        fractional: p.fractional,
        minOrderBase: 1,
        existingSectorBase: existingSector,
      };
      const cands = (shortlist.get(m) ?? [])
        .filter((id) => !used.has(id))
        .map((id) => {
          const x = scored.find((s) => s.u.id === id)!;
          return { id, sector: x.u.sector, score: x.scores[m]!.score!, price: x.q!.price, currency: x.ccy, fxToBase: fxBase[x.ccy] };
        });
      const outcome = allocate(cands, cov, budget, constraints);
      outcome.positions.forEach((pos) => used.add(pos.id));
      const chosen = new Set(outcome.positions.map((x) => x.id));
      sleeves.push({ mode: m, budget, constraints, outcome, alternates: cands.filter((c) => !chosen.has(c.id)).slice(0, 15).map((c) => c.id) });
    }
    const n = sleeves.reduce((a, s) => a + s.outcome.positions.length, 0);
    return { value: { sleeves, cov, detailIds }, detail: `${n} holdings selected` };
  });

  // 9. Report
  return stage.run("report", "Writing the research report", async () => {
    const byId = new Map(scored.map((x) => [x.u.id, x]));
    const fundTimes = await fetchTimes(ids, "fundamentals");
    const fundamentalsFetched = [...fundTimes.values()].filter((t) => t.status === "ok").map((t) => t.at).sort()[0] ?? null;
    const candidates: Record<string, CandidateDetail> = {};
    for (const id of detailIds) {
      const x = byId.get(id)!;
      const vol = x.tech!.volAnnual ?? 0;
      const cov = Math.min(...modes.map((m) => x.scores[m]?.coverage ?? 0));
      candidates[id] = {
        id,
        name: x.u.name,
        local: x.u.local,
        market: x.u.market,
        sector: x.u.sector,
        t212Ticker: x.u.t212Ticker,
        currency: x.ccy,
        quote: x.q ? { ...x.q, change: x.q.price / x.q.prevClose - 1 } : null,
        tech: x.tech!,
        fund: x.fund,
        val: x.val,
        dip: x.dip,
        scen: x.scen,
        scores: x.scores,
        qualification: x.qualification,
        confidence: cov >= 0.85 ? "High" : cov >= 0.7 ? "Medium" : "Low",
        riskClass: x.dip?.class === "deep_dip" || vol >= 0.45 ? "High" : vol >= 0.32 ? "Higher" : vol >= 0.22 ? "Moderate" : "Lower",
        sources: [
          {
            title: `${x.u.name} (${x.u.id}) quote and price history`,
            publisher: "Yahoo Finance",
            url: quotePageUrl(id),
            asOf: x.q?.at ?? x.tech!.lastDay,
            finding: `Price ${x.q?.price ?? x.tech!.lastClose} ${x.ccy}; ${(x.tech!.drawdownFromHigh * 100).toFixed(1)}% below its 52-week high`,
          },
          {
            title: `${x.u.name} financial statements`,
            publisher: "Yahoo Finance",
            url: financialsPageUrl(id),
            asOf: x.fund.latestAnnual,
            finding: `Fiscal year to ${x.fund.latestAnnual ?? "n/a"}: revenue growth ${x.fund.revenueGrowthYoY == null ? "n/a" : (x.fund.revenueGrowthYoY * 100).toFixed(1) + "%"}, operating margin ${x.fund.operatingMargin == null ? "n/a" : (x.fund.operatingMargin * 100).toFixed(1) + "%"}`,
          },
          {
            title: `${x.u.name} on Trading 212 (${x.u.t212Ticker})`,
            publisher: "Trading 212 instrument list",
            url: "https://www.trading212.com/",
            asOf: null,
            finding: "Listed as available to invest on Trading 212",
          },
        ],
      };
    }

    const reportSleeves: Sleeve[] = sleeves.map((s) => {
      const vols = s.outcome.positions.map((p2) => byId.get(p2.id)!.tech!.volAnnual).filter((v): v is number => v != null);
      const medVol = median(vols);
      const ranked = [...s.outcome.positions].sort((a, b) => (byId.get(b.id)!.scores[s.mode]!.score ?? 0) - (byId.get(a.id)!.scores[s.mode]!.score ?? 0));
      const positions: ReportPosition[] = s.outcome.positions.map((pos) => {
        const x = byId.get(pos.id)!;
        const ex = { mode: s.mode, name: x.u.name, sector: x.u.sector, tech: x.tech!, fund: x.fund, val: x.val, dip: x.dip, scen: x.scen, score: x.scores[s.mode]!, sectorMedians: x.sectorMedians };
        const r = risks(ex);
        return {
          id: pos.id,
          amountBase: pos.amountBase,
          amountLocal: pos.amountLocal,
          shares: pos.shares,
          weight: pos.weight,
          riskContribution: pos.riskContribution,
          binding: pos.binding,
          whyStock: whyThisStock(ex),
          whyNow: whyNow(ex),
          whyAmount: whyThisAmount(
            pos,
            ranked.findIndex((y) => y.id === pos.id) + 1,
            ranked.length,
            x.scores[s.mode]!.score!,
            x.tech!.volAnnual,
            medVol,
            s.constraints.maxPosition,
            s.constraints.maxSector,
            (id) => byId.get(id)?.u.name ?? id,
          ),
          risks: r.risks,
          invalidation: r.invalidation,
        };
      });
      const { positions: _omit, ...outcome } = s.outcome;
      void _omit;
      return { mode: s.mode, budget: s.budget, minScore: s.constraints.minScore, constraints: s.constraints, outcome, positions, alternates: s.alternates };
    });

    const allPos = reportSleeves.flatMap((s) => s.positions);
    const allocated = allPos.reduce((a, x) => a + x.amountBase, 0);
    const sectorMap = new Map<string, number>();
    for (const x of allPos) sectorMap.set(byId.get(x.id)!.u.sector, (sectorMap.get(byId.get(x.id)!.u.sector) ?? 0) + x.amountBase);

    // Whole-portfolio volatility, historical drawdown and scenario-weighted return.
    const wIds = allPos.map((x) => x.id);
    const w = allPos.map((x) => x.amountBase / Math.max(allocated, 1e-9));
    let portfolioVol: number | null = null;
    if (wIds.length) {
      const m = wIds.map((a) => wIds.map((b) => cov.matrix[cov.ids.indexOf(a)][cov.ids.indexOf(b)]));
      portfolioVol = Math.sqrt(w.reduce((acc, wi, i) => acc + w.reduce((s2, wj, j) => s2 + wi * wj * m[i][j], 0), 0));
    }
    let historicalMaxDrawdown: number | null = null;
    if (wIds.length) {
      const ser = wIds.map((id) => byId.get(id)!.s as PriceSeries);
      const days = [...new Set(ser.flatMap((s2) => s2.days.slice(-253)))].sort().slice(-253);
      const lastVal = ser.map(() => null as number | null);
      const first = ser.map(() => null as number | null);
      const nav: number[] = [];
      for (const d of days) {
        ser.forEach((s2, i) => {
          const k = s2.days.indexOf(d);
          if (k >= 0) {
            lastVal[i] = s2.closes[k];
            if (first[i] == null) first[i] = s2.closes[k];
          }
        });
        if (lastVal.every((v) => v != null)) nav.push(w.reduce((a, wi, i) => a + wi * (lastVal[i]! / first[i]!), 0));
      }
      historicalMaxDrawdown = maxDrawdown(nav);
    }
    let erNum = 0;
    let erCov = 0;
    allPos.forEach((x, i) => {
      const sc = byId.get(x.id)!.scen;
      if (sc?.available && sc.expectedReturn != null) {
        erNum += w[i] * sc.expectedReturn;
        erCov += w[i];
      }
    });

    const status: AllocationOutcome["status"] =
      allocated <= 0 ? "no_qualifying_opportunities" : p.amount - allocated > 0.01 * p.amount ? "partially_allocated" : "fully_allocated";

    const value: ResearchResult = {
      configVersion: CONFIG_VERSION,
      universeVersion: UNIVERSE_VERSION,
      generatedAt: new Date().toISOString(),
      dataAsOf: {
        latestClose: scored.map((x) => x.tech!.lastDay).sort().at(-1) ?? null,
        quotesAt: [...quotes.values()].map((q) => q.at).sort().at(-1) ?? null,
        fundamentalsFetched,
      },
      baseCurrency: p.currency,
      fx: fxBase,
      sleeves: reportSleeves,
      summary: {
        budget: p.amount,
        allocated,
        unallocated: Math.max(0, p.amount - allocated),
        status,
        holdings: allPos.length,
        sectors: [...sectorMap].map(([sector, amount]) => ({ sector, amount })).sort((a, b) => b.amount - a.amount),
        portfolioVol,
        historicalMaxDrawdown,
        expectedReturn: erCov > 0 ? { value: erNum / erCov, coverage: erCov } : null,
      },
      candidates,
      screened: analysed.map((x) => {
        const sx = byId.get(x.u.id);
        return {
          id: x.u.id,
          name: x.u.name,
          sector: x.u.sector,
          status: x.eligibility.status,
          reasons: x.eligibility.status === "eligible" ? [] : x.eligibility.reasons,
          scores: Object.fromEntries(modes.map((m) => [m, sx?.scores[m]?.score ?? null])),
        };
      }),
      covariance: { ids: cov.ids, matrix: cov.matrix },
      limitations,
    };
    return { value, detail: `${allPos.length} holdings · ${(allocated / p.amount * 100).toFixed(0)}% allocated` };
  });
}

export async function getRun(id: string) {
  const db = await getDb();
  return db.query.researchRuns.findFirst({ where: eq(schema.researchRuns.id, id) });
}
