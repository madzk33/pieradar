/**
 * The plan behind the Allocate page: an index fund as the core, with an
 * optional small momentum part. Stocks come from the twice-yearly review
 * (momentum-model.json); the split is engine/split.ts. Nothing is forecast.
 *
 * Output is general research for the user to review. Nothing here places orders.
 */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "../db/client";
import { loadCurrencies, loadPriceSeries, syncResearchPrices, type PriceSeries } from "./data/store";
import { yahooFx, yahooQuotes } from "./data/yahoo";
import { closeAt } from "./engine/pit";
import { LIMITS, smallestWorkableAmount, splitMoney, type SplitHolding } from "./engine/split";
import { annualVol, maxDrawdown } from "./engine/technicals";
import { MOMENTUM_MODEL, type MomentumPick, type MomentumReview } from "./momentum-model";
import { stageTracker } from "./run";
import { UNIVERSE, UNIVERSE_BY_ID } from "./universe";

/** Core funds by choice and account currency. All are on Trading 212 and reinvest dividends. */
export const CORE_FUNDS = {
  world: {
    GBP: { id: "VWRP.L", name: "Vanguard FTSE All-World (Acc)", t212Ticker: "VWRPl_EQ", currency: "GBP" },
    EUR: { id: "VWCE.DE", name: "Vanguard FTSE All-World (Acc)", t212Ticker: "VWCEd_EQ", currency: "EUR" },
    USD: { id: "VWRA.L", name: "Vanguard FTSE All-World (Acc)", t212Ticker: "VWRAl_EQ", currency: "USD" },
  },
  sp500: {
    GBP: { id: "VUAG.L", name: "Vanguard S&P 500 (Acc)", t212Ticker: "VUAGl_EQ", currency: "GBP" },
    EUR: { id: "SXR8.DE", name: "iShares Core S&P 500 (Acc)", t212Ticker: "SXR8d_EQ", currency: "EUR" },
    USD: { id: "VUAA.L", name: "Vanguard S&P 500 (Acc)", t212Ticker: "VUAAl_EQ", currency: "USD" },
  },
} as const;

/** Index funds recognised among existing holdings (without exchange suffix). SPXS is left out: in the US it is a 3x inverse fund. */
const INDEX_FUNDS = new Set(
  (
    "VWRP VWRL VWRD VWCE VWRA VGWL FWRG FWIA FWRA ACWI SSAC ISAC IUSQ SPYY SPYI WEBG WEBN VT " + // all-world
    "SWDA IWDA EUNL IWDG HMWO VHVG VHVE VEVE VGVF XDWD XMWD SWLD MXWO WRDA URTH " + // developed world
    "VUAG VUSA VUAA SXR8 CSPX CSP1 IUSA SPYL SPXP SPX5 IGUS VOO VTI SPY IVV VNRT VNRA " + // US
    "EIMI EMIM VFEM VFEG VDEM XMME IEMM VEUR VERE VAPX VGEK VJPN ISF CUKX VUKE VMID EQQQ CNDX XNAS VHYL" // regions and others
  ).split(" "),
);

export const PlanParamsSchema = z.object({
  kind: z.literal("plan"),
  amount: z.number().positive().max(10_000_000),
  currency: z.enum(["GBP", "EUR", "USD"]),
  core: z.enum(["world", "sp500"]).default("world"),
  /** Percent of the whole portfolio in momentum stocks. */
  momentum: z.number().min(0).max(20).default(0),
  fractional: z.boolean().default(true),
  excludeTickers: z.array(z.string().max(20)).max(100).default([]),
  existing: z.array(z.object({ id: z.string().min(1).max(20), value: z.number().min(0).max(100_000_000) })).max(100).default([]),
});
export type PlanParams = z.infer<typeof PlanParamsSchema>;

export interface PlanOrder {
  id: string;
  name: string;
  kind: "fund" | "stock";
  t212Ticker: string;
  sector: string | null;
  /** Momentum rank at the last review. */
  rank: number | null;
  amount: number;
  shares: number;
  price: number;
  priceCurrency: string;
  /** Has its own page on this site. */
  hasPage: boolean;
}

export interface PlanResult {
  kind: "plan";
  generatedAt: string;
  baseCurrency: string;
  fx: Record<string, number>;
  core: { choice: PlanParams["core"]; name: string };
  momentum: {
    asked: number;
    /** Date of the prices the list is based on. */
    reviewedAt: string | null;
    /** When the list was written down (absent in older saved plans). */
    recordedAt?: string | null;
    ranked: number;
    /** Stocks on the list, and how many of them could be bought now. */
    listed: number;
    available: number;
    /** Return of the list and of the S&P 500 (with dividends) since the review. */
    sinceReview: { momentum: number; sp500: number } | null;
    tooSmall: boolean;
    /** Smallest amount of new money that can start the momentum part as tested. */
    smallestAmount: number | null;
    unavailable: { id: string; name: string; reason: string }[];
  };
  orders: PlanOrder[];
  after: { total: number; fund: number; momentum: number; otherStocks: number };
  /** Holdings to consider selling (only just after a review). */
  review: { due: boolean; next: string; sell: { id: string; name: string; reason: string }[]; note: string | null };
  notes: string[];
  limitations: string[];
  summary: {
    budget: number;
    allocated: number;
    unallocated: number;
    holdings: number;
    portfolioVol: number | null;
    historicalMaxDrawdown: number | null;
    sectors: { sector: string; amount: number }[];
    expectedReturn: null;
  };
}

const DAY = 86_400_000;
const SP500 = "^SP500TR"; // with dividends
/** A list older than this has missed a review: no new momentum purchases from it. */
const MAX_REVIEW_AGE_DAYS = 215;
/** Selling suggestions are shown for this long after a review's price date. */
const REVIEW_WINDOW_DAYS = 45;
/** Without a live quote, a stored close up to this old is used instead (covers long weekends). */
const MAX_CLOSE_AGE_DAYS = 6;

/** The month the next review falls in, after a list based on end-March or end-September prices. */
export const nextReview = (asOf: string) => (asOf.slice(5, 7) === "03" ? `${asOf.slice(0, 4)}-10` : `${Number(asOf.slice(0, 4)) + 1}-04`);

/** The list held unchanged since its review: each pick's share of it now (as in the test), and its return so far. */
export function sinceReview(review: MomentumReview, series: Map<string, PriceSeries>): { weights: Map<string, number>; ret: number | null } {
  const rows = review.picks.flatMap((p) => {
    const s = series.get(p.id);
    const then = closeAt(s, review.asOf);
    return s && then ? [{ id: p.id, start: p.weight, now: (p.weight * s.closes[s.closes.length - 1]) / then }] : [];
  });
  const start = rows.reduce((a, r) => a + r.start, 0);
  const now = rows.reduce((a, r) => a + r.now, 0);
  return { weights: new Map(rows.map((r) => [r.id, r.now / now])), ret: start > 0.95 ? now / start - 1 : null };
}

const bare = (id: string) => id.toUpperCase().replace(/\.[A-Z]{1,2}$/, "").replace(/[^A-Z0-9]/g, "");

/** What an entered holding is: a broad index fund, a stock we know, or something we can't identify. */
export function classifyHolding(id: string, review: MomentumReview | undefined): Omit<SplitHolding, "value"> & { known: boolean } {
  const key = id.toUpperCase();
  const dashed = key.replace(/\./g, "-");
  const pick = review?.picks.find((p) => p.id === key || p.id === dashed);
  if (pick) return { id: pick.id, kind: "stock", known: true };
  if (INDEX_FUNDS.has(bare(key))) return { id: key, kind: "fund", known: true };
  const u = UNIVERSE_BY_ID.get(key) ?? UNIVERSE_BY_ID.get(dashed) ?? UNIVERSE.find((x) => x.local.toUpperCase() === key);
  if (u) return { id: u.id, kind: u.kind === "stock" ? "stock" : "fund", known: true };
  return { id: key, kind: "stock", known: false };
}

/** Share of the list (by weight) that must have a price; with less, the rest would no longer be the tested portfolio. */
const MIN_PRICED = 0.9;

/**
 * Which listed stocks can be bought now. When prices are missing for too much
 * of the list, none are: spreading the money over the rest would silently turn
 * it into a different portfolio. Stocks the user left out don't count as missing.
 */
export function buyablePicks(listed: MomentumPick[], priced: (id: string) => boolean, excluded: Set<string>) {
  const unavailable: PlanResult["momentum"]["unavailable"] = [];
  let missing = 0;
  const buyable = listed.filter((x) => {
    const reason = excluded.has(x.id) ? "excluded by you" : !x.t212Ticker ? "not on Trading 212" : !priced(x.id) ? "no price right now" : null;
    if (!reason) return true;
    unavailable.push({ id: x.id, name: x.name, reason });
    if (reason !== "excluded by you") missing += x.weight;
    return false;
  });
  const incomplete = missing > 1 - MIN_PRICED;
  return { buyable: incomplete ? [] : buyable, unavailable, incomplete };
}

/** One year of daily moves for the new purchases, each in its own currency. */
function pastRisk(orders: { id: string; amount: number }[], series: Map<string, PriceSeries>) {
  const rows = orders.map((o) => ({ amount: o.amount, s: series.get(o.id) })).filter((r): r is { amount: number; s: PriceSeries } => !!r.s && r.s.days.length >= 253);
  const total = orders.reduce((a, o) => a + o.amount, 0);
  if (!total || rows.reduce((a, r) => a + r.amount, 0) < 0.95 * total) return { vol: null, fall: null };
  const days = [...new Set(rows.flatMap((r) => r.s.days.slice(-253)))].sort().slice(-253);
  const at = rows.map((r) => days.map((d) => closeAt(r.s, d)));
  const nav = days.map((_, i) => rows.reduce((a, r, j) => a + r.amount * ((at[j][i] ?? at[j].find((v) => v != null)!) / at[j].find((v) => v != null)!), 0));
  return { vol: annualVol(nav), fall: maxDrawdown(nav) };
}

export async function createPlan(params: PlanParams): Promise<string> {
  const db = await getDb();
  const id = randomUUID();
  await db.insert(schema.researchRuns).values({ id, params, configVersion: "plan-v1", status: "running" });
  return id;
}

export async function executePlan(runId: string, params: PlanParams): Promise<void> {
  const db = await getDb();
  const done = (set: { status: string; result?: PlanResult; error?: string }) => db.update(schema.researchRuns).set(set).where(eq(schema.researchRuns.id, runId));
  try {
    await done({ status: "done", result: await plan(runId, params) });
  } catch (err) {
    await done({ status: "error", error: String((err as Error).message ?? err).slice(0, 500) });
  }
}

async function plan(runId: string, p: PlanParams): Promise<PlanResult> {
  const stage = await stageTracker(runId);
  const now = new Date();
  const review = MOMENTUM_MODEL.reviews.at(-1);
  const fund = CORE_FUNDS[p.core][p.currency];
  const notes: string[] = [];
  const ageDays = review ? (now.getTime() - Date.parse(review.asOf)) / DAY : Infinity;
  const current = !!review && ageDays <= MAX_REVIEW_AGE_DAYS;
  const listed = p.momentum > 0 && current ? review.picks : [];
  if (p.momentum > 0 && !current) notes.push(review ? `The momentum list is from ${review.asOf} and has missed its review, so nothing new goes into it.` : "There is no momentum list yet, so everything goes to the index fund.");

  const ids = [fund.id, ...listed.map((x) => x.id)];
  const priced = listed.length ? [...ids, SP500] : ids;
  await stage.run("prices", "Updating prices", async () => {
    const r = await syncResearchPrices(priced);
    return { value: r, detail: `${priced.length - r.failed.length} of ${priced.length} up to date` };
  });

  const { quotes, fx, currencies } = await stage.run("quotes", "Fetching live prices and exchange rates", async () => {
    const quotes = await yahooQuotes(ids);
    const currencies = await loadCurrencies(ids);
    const fx: Record<string, number> = {};
    for (const c of new Set([fund.currency, ...listed.map((x) => currencies.get(x.id) ?? "USD")])) fx[c] = await yahooFx(c, p.currency);
    return { value: { quotes, fx, currencies }, detail: `${quotes.size} live prices` };
  });

  return stage.run("split", "Splitting the money", async () => {
    const series = await loadPriceSeries(priced, new Date(now.getTime() - 800 * DAY).toISOString().slice(0, 10));
    const oldest = new Date(now.getTime() - MAX_CLOSE_AGE_DAYS * DAY).toISOString().slice(0, 10);
    const priceNow = (id: string) => {
      const s = series.get(id);
      return quotes.get(id)?.price ?? (s && s.days[s.days.length - 1] >= oldest ? s.closes[s.closes.length - 1] : undefined);
    };
    const fundPrice = priceNow(fund.id);
    if (!fundPrice) throw new Error(`No price for ${fund.name} right now. Try again in a few minutes.`);

    // Momentum stocks that can be bought now, at their current share of the tested portfolio.
    const skip = new Set(p.excludeTickers.map((t) => classifyHolding(t, review).id));
    const since = listed.length ? sinceReview(review!, series) : null;
    const weights = since?.weights ?? new Map<string, number>();
    const index = series.get(SP500);
    const indexThen = review && closeAt(index, review.asOf);
    const { buyable, unavailable, incomplete } = buyablePicks(listed, (id) => weights.has(id) && priceNow(id) != null, skip);
    if (incomplete) notes.push("Prices are missing for too many of the momentum stocks right now, so all of the new money goes to the index fund. Try again later if you want the momentum part.");
    const weightTotal = buyable.reduce((a, x) => a + weights.get(x.id)!, 0);
    const priceOf = (id: string) => priceNow(id)!;
    const ccyOf = (id: string) => (id === fund.id ? fund.currency : (currencies.get(id) ?? "USD"));
    const stocks = buyable.map((x) => ({ id: x.id, weight: weights.get(x.id)! / weightTotal, price: priceOf(x.id) * fx[ccyOf(x.id)] }));
    if (skip.size && buyable.length && unavailable.some((x) => x.reason === "excluded by you")) notes.push("You excluded momentum stocks, so this part no longer matches the tested portfolio.");

    const existing = p.existing.filter((e) => e.value > 0).map((e) => ({ ...classifyHolding(e.id, review), value: e.value }));
    const unknown = existing.filter((e) => !e.known).map((e) => e.id);
    if (unknown.length) notes.push(`Not recognised, so counted as individual stocks: ${unknown.join(", ")}.`);

    const base = { momentumShare: p.momentum / 100, fund: { id: fund.id, price: fundPrice * fx[fund.currency] }, stocks, fractional: p.fractional };
    const split = splitMoney({ ...base, amount: p.amount, existing });
    const smallestAmount = split.momentumTooSmall ? smallestWorkableAmount({ ...base, existing }) : null;
    if (split.momentumTooSmall)
      notes.push(
        `This amount is too small to hold the momentum stocks in the tested proportions${p.fractional ? "" : " in whole shares"}, so all of it goes to the index fund.`,
      );
    notes.push(...split.notes);

    const byId = new Map(listed.map((x) => [x.id, x]));
    const orders: PlanOrder[] = split.orders.map((o) => {
      const x = byId.get(o.id);
      return {
        id: o.id,
        name: o.kind === "fund" ? fund.name : x!.name,
        kind: o.kind,
        t212Ticker: o.kind === "fund" ? fund.t212Ticker : x!.t212Ticker!,
        sector: x?.sector ?? null,
        rank: x?.rank ?? null,
        amount: o.amount,
        shares: o.shares,
        price: o.kind === "fund" ? fundPrice : priceOf(o.id),
        priceCurrency: ccyOf(o.id),
        hasPage: UNIVERSE_BY_ID.has(o.id) && o.kind === "stock",
      };
    });

    // Selling is only suggested just after a review, and only for former momentum holdings or an overgrown stock part.
    const due = !!review && ageDays <= REVIEW_WINDOW_DAYS;
    const picks = new Set(review?.picks.map((x) => x.id));
    const former = new Map(MOMENTUM_MODEL.reviews.flatMap((r) => r.picks.map((x) => [x.id, x.name] as const)).filter(([id]) => !picks.has(id)));
    const sell = due ? existing.filter((e) => former.has(e.id)).map((e) => ({ id: e.id, name: former.get(e.id)!, reason: "No longer on the momentum list" })) : [];
    const stockShare = (split.after.momentum + split.after.otherStocks) / split.after.total;
    const over = stockShare - p.momentum / 100;

    const risk = pastRisk(split.orders, series);
    const sectors = new Map<string, number>();
    for (const o of orders) if (o.sector) sectors.set(o.sector, (sectors.get(o.sector) ?? 0) + o.amount);
    const value: PlanResult = {
      kind: "plan",
      generatedAt: now.toISOString(),
      baseCurrency: p.currency,
      fx,
      core: { choice: p.core, name: fund.name },
      momentum: { asked: p.momentum, reviewedAt: review?.asOf ?? null, recordedAt: review?.recordedAt ?? null, ranked: review?.ranked ?? 0, listed: listed.length, available: buyable.length, sinceReview: since?.ret != null && index && indexThen ? { momentum: since.ret, sp500: index.closes[index.closes.length - 1] / indexThen - 1 } : null, tooSmall: split.momentumTooSmall, smallestAmount, unavailable },
      orders,
      after: split.after,
      review: {
        due,
        next: review ? nextReview(review.asOf) : "",
        sell,
        note: due && over > 0.05 ? `Individual stocks would be ${(stockShare * 100).toFixed(0)}% of the total, against ${p.momentum}% planned. Consider moving some into the fund.` : null,
      },
      notes,
      limitations: [
        "New money never takes your individual stocks, including ones you already own, above the momentum share you chose. Companies held inside the index fund aren't counted, so some are owned twice.",
        `Orders below ${LIMITS.minOrder} ${p.currency} are avoided. Check Trading 212's current minimum order and the number of holdings it allows in a pie.`,
        "US stocks bought from a pound or euro account are exposed to the dollar, and Trading 212 charges a currency conversion fee on them.",
        "Prices come from Yahoo Finance's free feed and may be delayed. Stock sectors are approximate.",
        "Past movement is measured in each holding's own currency and is not a forecast.",
      ],
      summary: {
        budget: p.amount,
        allocated: split.invested,
        unallocated: split.idle,
        holdings: orders.length,
        portfolioVol: risk.vol,
        historicalMaxDrawdown: risk.fall,
        sectors: [...sectors].map(([sector, amount]) => ({ sector, amount })).sort((a, b) => b.amount - a.amount),
        expectedReturn: null,
      },
    };
    return { value, detail: `${orders.length} holdings` };
  });
}
