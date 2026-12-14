/** Shared types for the deterministic research engine. All returns/ratios are fractions. */

export type Mode = "sip" | "dip" | "upside";

export interface Technicals {
  lastClose: number;
  lastDay: string;
  historyDays: number;
  ret1m: number | null;
  ret3m: number | null;
  ret6m: number | null;
  ret1y: number | null;
  high52w: number;
  /** Fraction below the 52-week high (0.25 = 25% below). */
  drawdownFromHigh: number;
  daysSinceHigh: number;
  sma50: number | null;
  sma200: number | null;
  rsi14: number | null;
  macdHist: number | null;
  /** Annualised volatility of daily log returns (1y). */
  volAnnual: number | null;
  /** Worst peak-to-trough fall over the last year (negative). */
  maxDrawdown1y: number | null;
  beta: number | null;
  /** 6-month return minus the market benchmark's. */
  relStrength6m: number | null;
  /** Return from 12 months ago to 1 month ago (classic momentum; skips the latest month). */
  mom12_1: number | null;
  /** Drawdown measured in units of the stock's own typical 3-month move. */
  dipZ: number | null;
  /** Average daily traded value over 3 months, in the trading currency. */
  avgTradedValue: number | null;
}

export interface FundamentalProfile {
  latestAnnual: string | null;
  years: number;
  revenue: number | null;
  revenueGrowthYoY: number | null;
  revenueCagr3y: number | null;
  /** Standard deviation of yearly revenue growth (lower = steadier). */
  growthVolatility: number | null;
  grossMargin: number | null;
  operatingMargin: number | null;
  netMargin: number | null;
  /** Change in operating margin over the last 2 years (percentage points as a fraction). */
  operatingMarginTrend: number | null;
  fcfMargin: number | null;
  epsGrowth: number | null;
  netDebtToEbitda: number | null;
  roe: number | null;
  roic: number | null;
  /** Year-on-year change in diluted share count (positive = dilution). */
  dilution: number | null;
  positiveEarningsYears: number;
  fcfTurnedNegative: boolean;
}

export type ValuationLabel = "relatively undervalued" | "fairly valued" | "relatively overvalued" | "difficult to value";

export interface ValuationProfile {
  asOf: string | null;
  marketCap: number | null;
  pe: number | null;
  forwardPe: number | null;
  ps: number | null;
  pb: number | null;
  evEbitda: number | null;
  fcfYield: number | null;
  /** Cash dividends paid last reported year / market value (0 if none reported). */
  dividendYield: number | null;
  /** Where today's P/E (or P/S) sits within its own ~2-year history, 0..1 (0 = cheapest). */
  ownHistoryPercentile: number | null;
  historyMultiple: "pe" | "ps" | null;
  history: { p25: number; p50: number; p75: number; n: number } | null;
  sectorMedianPe: number | null;
  sectorMedianPs: number | null;
  label: ValuationLabel;
  reasons: string[];
}

export type DipClass = "not_a_dip" | "quality_dip" | "deep_dip" | "value_trap";

export interface DipAssessment {
  class: DipClass;
  meaningful: boolean;
  deteriorationSignals: string[];
}

export type FactorKey =
  | "quality"
  | "growth"
  | "financialStrength"
  | "consistency"
  | "valuation"
  | "momentum"
  | "longMomentum"
  | "risk"
  | "riskAdjustedUpside"
  | "downsideRisk"
  | "catalysts"
  | "news";

export type Factors = Record<FactorKey, number | null>;

export interface Scenario {
  price: number;
  return: number;
  growth: number;
  multiple: number;
}

export interface Scenarios {
  available: boolean;
  reason?: string;
  method?: "pe" | "ps";
  horizonYears: number;
  bull?: Scenario;
  base?: Scenario;
  bear?: Scenario;
  probabilities?: { bull: number; base: number; bear: number };
  expectedReturn?: number;
  assumptions: string[];
}

export type Eligibility =
  | { status: "eligible" }
  | { status: "insufficient_evidence"; reasons: string[] }
  | { status: "excluded"; reasons: string[] };
