import { MIN_DAILY_TRADED_USD, MIN_MARKET_CAP_USD } from "./config";
import type { Eligibility, FundamentalProfile, Technicals, ValuationProfile } from "./types";

const DAY = 86_400_000;
const ageDays = (iso: string | null, now: number) => (iso ? (now - Date.parse(iso)) / DAY : Infinity);

export interface EligibilityInput {
  kind: "stock" | "etf";
  tech: Technicals | null;
  fund: FundamentalProfile | null;
  val: ValuationProfile | null;
  hasLiveQuote: boolean;
  /** Value of 1 unit of the trading currency in USD (for the liquidity floor). */
  fxToUsd: number | null;
  /** Market value already converted to USD from its reporting currency. */
  marketCapUsd: number | null;
  excludedReasons: string[];
  /** Evaluation date (defaults to now; the back-test passes past dates). */
  asOf?: Date;
  /** Oldest usable valuation snapshot, in days (default 150). */
  maxValuationAgeDays?: number;
}

/**
 * Mandatory checks before anything is scored. Missing or stale data gives
 * "insufficient_evidence" (with reasons), never a guessed score.
 */
export function checkEligibility(x: EligibilityInput): Eligibility {
  if (x.excludedReasons.length) return { status: "excluded", reasons: x.excludedReasons };
  const now = (x.asOf ?? new Date()).getTime();
  const missing: string[] = [];

  if (!x.tech) return { status: "insufficient_evidence", reasons: ["No price history available"] };
  if (x.tech.historyDays < 252) missing.push(`Only ${x.tech.historyDays} days of price history (need a year)`);
  if (ageDays(x.tech.lastDay, now) > 7) missing.push(`Latest price is from ${x.tech.lastDay}`);
  if (!x.hasLiveQuote) missing.push("No current quote available");

  if (x.kind === "stock") {
    if (!x.fund || x.fund.years < 2) missing.push("Fewer than two years of financial statements");
    else if (ageDays(x.fund.latestAnnual, now) > 548) missing.push(`Latest annual report is from ${x.fund.latestAnnual} (older than 18 months)`);
    if (!x.val?.asOf || ageDays(x.val.asOf, now) > (x.maxValuationAgeDays ?? 150)) missing.push("Valuation data is missing or out of date");
  }

  if (x.marketCapUsd != null && x.marketCapUsd < MIN_MARKET_CAP_USD) {
    return { status: "excluded", reasons: [`Market value below $${MIN_MARKET_CAP_USD / 1e9}bn`] };
  }
  if (x.fxToUsd != null) {
    if (x.tech.avgTradedValue != null && x.tech.avgTradedValue * x.fxToUsd < MIN_DAILY_TRADED_USD) {
      return { status: "excluded", reasons: [`Average daily trading below $${MIN_DAILY_TRADED_USD / 1e6}m (liquidity)`] };
    }
  }

  return missing.length ? { status: "insufficient_evidence", reasons: missing } : { status: "eligible" };
}
