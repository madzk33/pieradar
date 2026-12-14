/**
 * Who was behind a ticker, and which "splits" really changed the share count.
 * Written by hand from public corporate actions, before any result of the long
 * test was seen, because free data sources get exactly these cases wrong.
 */

/**
 * Index tickers whose data today sits under another symbol (`to`), or belongs
 * to a different company that took over the ticker (`to: null` = treat as
 * missing). Applies to days before `until` (always, when absent).
 */
const TICKERS: { symbol: string; until?: string; to: string | null }[] = [
  // Same company, new ticker
  { symbol: "FB", to: "META" },
  { symbol: "LB", to: "BBWI" },
  { symbol: "SYMC", to: "GEN" },
  { symbol: "NLOK", to: "GEN" },
  { symbol: "WLTW", to: "WTW" },
  { symbol: "MMC", to: "MRSH" },
  { symbol: "BK", to: "BNY" },
  { symbol: "FI", to: "FISV" },
  { symbol: "ABC", to: "COR" },
  { symbol: "ANTM", to: "ELV" },
  { symbol: "ADS", to: "BFH" },
  { symbol: "ARNC", to: "HWM" },
  { symbol: "BLL", to: "BALL" },
  { symbol: "BHGE", to: "BKR" },
  { symbol: "CTL", to: "LUMN" },
  { symbol: "DWDP", to: "DD" },
  { symbol: "FBHS", to: "FBIN" },
  { symbol: "FLT", to: "CPAY" },
  { symbol: "GPS", to: "GAP" },
  { symbol: "HCP", to: "DOC" },
  { symbol: "PEAK", to: "DOC" },
  { symbol: "HRS", to: "LHX" },
  { symbol: "JEC", to: "J" },
  { symbol: "KORS", to: "CPRI" },
  { symbol: "PKI", to: "RVTY" },
  { symbol: "PX", to: "LIN" },
  { symbol: "RE", to: "EG" },
  { symbol: "TMK", to: "GL" },
  { symbol: "UTX", to: "RTX" },
  { symbol: "WYND", to: "TNL" },
  { symbol: "BBT", to: "TFC" },
  // Ingersoll-Rand became Trane (TT); Gardner Denver then took the IR ticker.
  { symbol: "IR", until: "2020-03-02", to: "TT" },
  // Ticker now used by someone else, or its history is another company's
  { symbol: "PARA", to: null },
  { symbol: "GR", to: null },
  { symbol: "EP", to: null },
  { symbol: "CPWR", to: null },
  { symbol: "GENZ", to: null },
  { symbol: "SUN", to: null },
  { symbol: "DD", until: "2019-06-03", to: null }, // E.I. du Pont; today's DD history is Dow Chemical's
  { symbol: "JCI", until: "2016-09-06", to: null }, // Johnson Controls Inc.; today's JCI history is Tyco's
];

/** The symbol whose data describes index member `symbol` on `day`; null when none does. */
export function dataSymbol(symbol: string, day: string): string | null {
  const t = TICKERS.find((x) => x.symbol === symbol && (!x.until || day < x.until));
  return t ? t.to : symbol;
}

/**
 * Earlier SEC registrants of the same business: a reorganisation (new holding
 * company, redomicile) starts a new SEC number, and filings before it stay
 * under the old one.
 */
export const PREDECESSOR_CIKS: Record<string, number[]> = {
  APA: [6769],
  AVGO: [1649338, 1441634], // Broadcom Ltd, Avago
  BG: [1144519],
  BKR: [808362], // Baker Hughes Inc.
  BLK: [1364742],
  CI: [701221],
  DIS: [1001039],
  DXC: [23082], // Computer Sciences Corp.
  ETN: [31277],
  EVRG: [54507], // Westar Energy
  FTI: [1135152], // FMC Technologies
  GOOG: [1288776],
  GOOGL: [1288776],
  ICE: [1174746],
  LIN: [884905], // Praxair
  MDT: [64670],
  PRGO: [820096],
  XOM: [34088],
  XRX: [108772],
};

/** True share-count change for events whose price ratio also contains a spin-off, or that only look like one. */
const SHARE_RATIO: Record<string, number> = {
  "GOOG:2014-03-27": 2, // class C dividend: the share count doubled
  "GOOGL:2014-04-03": 2,
  "DD:2019-06-03": 1 / 3, // 1-for-3 alongside the Corteva spin-off
  "HLT:2017-01-04": 1 / 3, // 1-for-3 alongside two spin-offs
  "LDOS:2013-09-30": 1 / 4, // 1-for-4 alongside the SAIC spin-off
  "WTW:2016-01-05": 1 / 2.649, // Towers Watson merger consolidation
  "JCI:2016-09-06": 0.955, // Tyco merger consolidation
};
const CLEAN = [1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 10, 15, 20, 25, 30, 50];

/**
 * How many new shares replaced each old one. Yahoo also lists spin-offs as
 * "splits" with odd ratios such as 1.402: those move the price but not the
 * share count, so they return 1.
 */
export function shareRatio(symbol: string, split: { day: string; ratio: number }): number {
  const known = SHARE_RATIO[`${symbol}:${split.day}`];
  if (known) return known;
  const r = split.ratio >= 1 ? split.ratio : 1 / split.ratio;
  return CLEAN.some((c) => Math.abs(r / c - 1) < 0.001) ? split.ratio : 1;
}

/** Shares reported in another unit than the traded class. Berkshire reports class A equivalents (1 A = 1,500 B). */
export const SHARE_UNIT: Record<string, number> = { "BRK-B": 1500 };
