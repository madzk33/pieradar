/**
 * Versioned scoring configuration. These weights are starting proposals from
 * the product spec, NOT empirically validated predictive coefficients; change
 * them here and bump the version so every saved run records what produced it.
 */
import type { FactorKey, Mode } from "./types";

export const CONFIG_VERSION = "scoring-v2.1";

export type Weights = Partial<Record<FactorKey, number>>;

/**
 * v1.0 (locked in release 2.1.0): hand-set from the product spec. Kept so the
 * back-test can compare against it. Catalysts/news were placeholders and the
 * scenario model was counted twice (upside and downside).
 */
export const WEIGHTS_V1: Record<Mode, Weights> = {
  dip: { quality: 10, financialStrength: 10, valuation: 20, riskAdjustedUpside: 20, catalysts: 15, news: 10, momentum: 5, downsideRisk: 10 },
  upside: { growth: 25, quality: 15, valuation: 15, riskAdjustedUpside: 15, catalysts: 10, financialStrength: 10, downsideRisk: 10 },
  sip: { quality: 25, financialStrength: 20, valuation: 15, consistency: 15, risk: 15, growth: 10 },
};

/**
 * v2.0 starting weights, set from published evidence before looking at our
 * back-test: value, 12-month momentum, profitability/quality and low volatility
 * are the factors with the longest out-of-sample record. Rules:
 *  - only factors we can actually measure (no placeholders for news/catalysts);
 *  - the scenario model counts once (≤10%), since it is built from the same
 *    multiples as valuation;
 *  - no factor above 35%.
 * Dip keeps 12-month momentum small on purpose: buying recent losers runs
 * against momentum, so the dip case rests on quality and price.
 */
export const PRIOR_WEIGHTS_V2: Record<Mode, Weights> = {
  sip: { quality: 25, financialStrength: 15, valuation: 15, longMomentum: 15, risk: 15, consistency: 10, growth: 5 },
  dip: { quality: 25, financialStrength: 20, valuation: 25, riskAdjustedUpside: 10, risk: 10, longMomentum: 10 },
  upside: { growth: 25, quality: 20, longMomentum: 20, valuation: 15, riskAdjustedUpside: 10, financialStrength: 10 },
};

/**
 * v2.0 live weights, chosen per strategy by a rule fixed before the results
 * were seen: a new weight set replaces v1.0 only if it beats v1.0 in both
 * halves of the back-test window and beats most random portfolios.
 *  - SIP and Upside: the research-based weights passed.
 *  - Dip: they failed (weak first half), so Dip keeps v1.0's effective
 *    weights, with the news/catalyst placeholders removed explicitly. Scores
 *    are identical to v1.0 (weights are re-normalised either way).
 * No factor reached statistical significance in the 29-month window, so these
 * are evidence-informed, not proven. The back-test page shows the evidence.
 */
export const WEIGHTS_V2: Record<Mode, Weights> = {
  sip: PRIOR_WEIGHTS_V2.sip,
  upside: PRIOR_WEIGHTS_V2.upside,
  // v1.0's dip weights without news/catalysts (75 points), scaled exactly to 100.
  dip: Object.fromEntries(Object.entries(WEIGHTS_V1.dip).filter(([k]) => k !== "news" && k !== "catalysts").map(([k, v]) => [k, (v * 100) / 75])) as Weights,
};

/** Weights used by live runs. */
export const MODE_WEIGHTS: Record<Mode, Weights> = WEIGHTS_V2;

/** Factors that require research step 2 (news & catalysts). */
export const NOT_YET_ASSESSED: FactorKey[] = ["catalysts", "news"];

export const FACTOR_LABELS: Record<FactorKey, string> = {
  quality: "Business quality",
  growth: "Growth",
  financialStrength: "Financial strength",
  consistency: "Consistency",
  valuation: "Valuation",
  momentum: "Momentum",
  longMomentum: "12-month momentum",
  risk: "Low risk",
  riskAdjustedUpside: "Risk-adjusted upside",
  downsideRisk: "Downside protection",
  catalysts: "Catalysts",
  news: "News & situation",
};

/** Minimum share of a mode's factor weight that must be backed by data. */
export const MIN_COVERAGE = 0.6;

export const THRESHOLDS: Record<Mode, { minScore: number; deepDipMinScore: number }> = {
  sip: { minScore: 55, deepDipMinScore: 55 },
  dip: { minScore: 60, deepDipMinScore: 70 },
  upside: { minScore: 60, deepDipMinScore: 60 },
};

/** Scenario probabilities: model assumptions, shown to the user as such. */
export const SCENARIO_PROBABILITIES = { bull: 0.25, base: 0.5, bear: 0.25 };

/**
 * Scenario model v2: bear / base / bull are the 10th / 50th / 90th percentile
 * of the 12-month total return, so the claim is testable: about 10% of
 * outcomes should land below bear and 10% above bull. The expected return is
 * the fundamental estimate itself (the range's average), so volatility never
 * raises it.
 */
export const SCENARIO_MODEL: "v1" | "v2" = "v2";
export const SCENARIO_V2 = {
  /** Long-run nominal growth that one-year growth fades toward. */
  longRunGrowth: 0.05,
  /** Share of the gap to long-run growth that persists for one year (growth rates mean-revert fast). */
  growthPersistence: 0.5,
  /** Share of EPS growth in the growth estimate when valuing on P/E (EPS is noisier than revenue). */
  epsShare: 0.25,
  /**
   * Range width: multiple of the stock's own 1-year volatility (1 = lognormal at past volatility).
   * 1.2 = the width that held 80% of 12-month outcomes in the back-test's scenario check
   * (Jul 2024 – Nov 2025 decisions); one market year, so re-check as outcomes accumulate.
   */
  width: 1.2,
  /** Volatility floor, so a recently calm stock doesn't get an implausibly narrow range. */
  minVol: 0.15,
};

export const RISK_PROFILES = {
  low: { maxPosition: 0.1, maxSector: 0.25, maxVol: 0.35, allowDeepDips: false },
  medium: { maxPosition: 0.15, maxSector: 0.3, maxVol: 0.55, allowDeepDips: true },
  high: { maxPosition: 0.2, maxSector: 0.4, maxVol: 1.0, allowDeepDips: true },
} as const;
export type RiskTolerance = keyof typeof RISK_PROFILES;

export const DEFAULT_MAX_HOLDINGS: Record<Mode, number> = { sip: 15, dip: 10, upside: 10 };

/** Minimum liquidity: average daily traded value, in USD equivalent. */
export const MIN_DAILY_TRADED_USD = 5_000_000;
/** Minimum market capitalisation, in USD equivalent. */
export const MIN_MARKET_CAP_USD = 2_000_000_000;
