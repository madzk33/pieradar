/**
 * Versioned scoring configuration. These weights are starting proposals from
 * the product spec, NOT empirically validated predictive coefficients; change
 * them here and bump the version so every saved run records what produced it.
 */
import type { FactorKey, Mode } from "./types";

export const CONFIG_VERSION = "scoring-v1.0";

export const MODE_WEIGHTS: Record<Mode, Partial<Record<FactorKey, number>>> = {
  dip: {
    // "Fundamental strength" = quality + balance sheet.
    quality: 10,
    financialStrength: 10,
    valuation: 20,
    riskAdjustedUpside: 20,
    catalysts: 15, // research step 2 (news + catalyst analysis)
    news: 10, // research step 2
    momentum: 5,
    downsideRisk: 10,
  },
  upside: {
    growth: 25,
    quality: 15, // margins / returns on capital as a proxy for competitive advantage
    valuation: 15,
    riskAdjustedUpside: 15,
    catalysts: 10, // research step 2
    financialStrength: 10,
    downsideRisk: 10,
  },
  sip: {
    quality: 25,
    financialStrength: 20,
    valuation: 15,
    consistency: 15,
    risk: 15,
    growth: 10,
  },
};

/** Factors that require research step 2 (news & catalysts). */
export const NOT_YET_ASSESSED: FactorKey[] = ["catalysts", "news"];

export const FACTOR_LABELS: Record<FactorKey, string> = {
  quality: "Business quality",
  growth: "Growth",
  financialStrength: "Financial strength",
  consistency: "Consistency",
  valuation: "Valuation",
  momentum: "Momentum",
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
