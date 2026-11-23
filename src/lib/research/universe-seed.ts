/**
 * Research universe seed: large, liquid companies in the markets Trading 212
 * offers (US, UK, DE, FR, NL, ES, CH, CA, BE, AT, PT). This is a curated list,
 * not a claim of index membership. `npm run research:universe` validates every
 * entry against Trading 212's live instrument list and Yahoo price data and
 * writes the usable subset to universe.generated.json.
 *
 * Sectors follow GICS-style top-level names.
 */
export type Market = "US" | "UK" | "DE" | "FR" | "NL" | "ES" | "CH" | "CA" | "BE" | "AT" | "PT";
export type Sector =
  | "Technology"
  | "Communication Services"
  | "Consumer Discretionary"
  | "Consumer Staples"
  | "Health Care"
  | "Financials"
  | "Industrials"
  | "Energy"
  | "Materials"
  | "Utilities"
  | "Real Estate";

const TECH: Sector = "Technology";
const COMM: Sector = "Communication Services";
const DISC: Sector = "Consumer Discretionary";
const STAP: Sector = "Consumer Staples";
const HLTH: Sector = "Health Care";
const FIN: Sector = "Financials";
const IND: Sector = "Industrials";
const NRG: Sector = "Energy";
const MAT: Sector = "Materials";
const UTIL: Sector = "Utilities";
const RE: Sector = "Real Estate";

/** [local ticker, sector] per market. */
export const UNIVERSE_SEED: Record<Market, [string, Sector][]> = {
  US: [
    ["AAPL", TECH], ["MSFT", TECH], ["NVDA", TECH], ["AVGO", TECH], ["ORCL", TECH], ["CRM", TECH], ["AMD", TECH], ["ADBE", TECH],
    ["CSCO", TECH], ["ACN", TECH], ["INTU", TECH], ["TXN", TECH], ["QCOM", TECH], ["IBM", TECH], ["NOW", TECH], ["AMAT", TECH],
    ["MU", TECH], ["LRCX", TECH], ["KLAC", TECH], ["ADI", TECH], ["PANW", TECH], ["CRWD", TECH], ["SNPS", TECH], ["CDNS", TECH],
    ["ANET", TECH], ["INTC", TECH], ["MRVL", TECH], ["PLTR", TECH], ["ADP", IND],
    ["GOOGL", COMM], ["META", COMM], ["NFLX", COMM], ["TMUS", COMM], ["VZ", COMM], ["T", COMM], ["CMCSA", COMM], ["DIS", COMM],
    ["AMZN", DISC], ["TSLA", DISC], ["HD", DISC], ["MCD", DISC], ["LOW", DISC], ["BKNG", DISC], ["SBUX", DISC], ["NKE", DISC],
    ["TJX", DISC], ["ABNB", DISC], ["UBER", IND], ["GM", DISC], ["F", DISC], ["CMG", DISC], ["ORLY", DISC],
    ["WMT", STAP], ["COST", STAP], ["PG", STAP], ["KO", STAP], ["PEP", STAP], ["PM", STAP], ["MO", STAP], ["MDLZ", STAP], ["CL", STAP],
    ["LLY", HLTH], ["UNH", HLTH], ["JNJ", HLTH], ["ABBV", HLTH], ["MRK", HLTH], ["TMO", HLTH], ["ABT", HLTH], ["DHR", HLTH],
    ["ISRG", HLTH], ["AMGN", HLTH], ["PFE", HLTH], ["SYK", HLTH], ["BMY", HLTH], ["GILD", HLTH], ["MDT", HLTH], ["VRTX", HLTH],
    ["ELV", HLTH], ["CVS", HLTH], ["REGN", HLTH], ["BSX", HLTH],
    ["BRK.B", FIN], ["JPM", FIN], ["V", FIN], ["MA", FIN], ["BAC", FIN], ["WFC", FIN], ["GS", FIN], ["MS", FIN], ["AXP", FIN],
    ["SPGI", FIN], ["BLK", FIN], ["C", FIN], ["SCHW", FIN], ["CB", FIN], ["MMC", FIN], ["PGR", FIN], ["PYPL", FIN], ["USB", FIN],
    ["CAT", IND], ["GE", IND], ["RTX", IND], ["HON", IND], ["UNP", IND], ["BA", IND], ["DE", IND], ["LMT", IND], ["UPS", IND],
    ["GD", IND], ["ETN", IND], ["EMR", IND], ["FDX", IND], ["WM", IND], ["NOC", IND],
    ["XOM", NRG], ["CVX", NRG], ["COP", NRG], ["EOG", NRG], ["SLB", NRG], ["PSX", NRG],
    ["LIN", MAT], ["SHW", MAT], ["APD", MAT], ["FCX", MAT], ["NEM", MAT], ["ECL", MAT],
    ["NEE", UTIL], ["SO", UTIL], ["DUK", UTIL], ["CEG", UTIL], ["AEP", UTIL],
    ["PLD", RE], ["AMT", RE], ["EQIX", RE], ["O", RE], ["SPG", RE],
  ],
  UK: [
    ["AZN", HLTH], ["GSK", HLTH], ["HLN", STAP], ["SN.", HLTH],
    ["SHEL", NRG], ["BP.", NRG],
    ["HSBA", FIN], ["LLOY", FIN], ["BARC", FIN], ["NWG", FIN], ["STAN", FIN], ["PRU", FIN], ["LGEN", FIN], ["AV.", FIN], ["LSEG", FIN],
    ["III", FIN], ["SDR", FIN], ["ADM", FIN],
    ["ULVR", STAP], ["DGE", STAP], ["BATS", STAP], ["IMB", STAP], ["RKT", STAP], ["TSCO", STAP], ["SBRY", STAP], ["ABF", STAP],
    ["RIO", MAT], ["GLEN", MAT], ["AAL", MAT], ["ANTO", MAT], ["CRDA", MAT], ["MNDI", MAT],
    ["REL", IND], ["RR.", IND], ["BA.", IND], ["EXPN", IND], ["AHT", IND], ["BNZL", IND], ["SMIN", IND], ["ITRK", IND], ["IAG", IND],
    ["WTB", DISC], ["IHG", DISC], ["NXT", DISC], ["CPG", DISC], ["ENT", DISC], ["KGF", DISC], ["JD.", DISC], ["PSON", DISC],
    ["VOD", COMM], ["BT.A", COMM], ["WPP", COMM], ["AUTO", COMM], ["RMV", COMM],
    ["NG.", UTIL], ["SSE", UTIL], ["UU.", UTIL], ["SVT", UTIL],
    ["SGE", TECH], ["HLMA", TECH],
    ["LAND", RE], ["SGRO", RE],
  ],
  DE: [
    ["SAP", TECH], ["IFX", TECH],
    ["SIE", IND], ["AIR", IND], ["DHL", IND], ["MTX", IND], ["RHM", IND], ["DTG", IND], ["HNR1", FIN],
    ["ALV", FIN], ["MUV2", FIN], ["DBK", FIN], ["DB1", FIN], ["CBK", FIN],
    ["DTE", COMM],
    ["MBG", DISC], ["BMW", DISC], ["VOW3", DISC], ["P911", DISC], ["ADS", DISC], ["ZAL", DISC], ["CON", DISC],
    ["BAS", MAT], ["HEI", MAT], ["SY1", MAT],
    ["BAYN", HLTH], ["MRK", HLTH], ["FRE", HLTH], ["SHL", HLTH], ["SRT3", HLTH], ["QIA", HLTH],
    ["HEN3", STAP], ["BEI", STAP],
    ["RWE", UTIL], ["EOAN", UTIL], ["ENR", IND],
    ["VNA", RE],
  ],
  FR: [
    ["MC", DISC], ["RMS", DISC], ["KER", DISC], ["EL", DISC], ["ML", DISC], ["AC", DISC], ["RNO", DISC],
    ["OR", STAP], ["BN", STAP], ["RI", STAP], ["CA", STAP],
    ["TTE", NRG],
    ["SAN", HLTH], ["ERF", HLTH],
    ["AIR", IND], ["SU", IND], ["SAF", IND], ["DG", IND], ["SGO", IND], ["LR", IND], ["HO", IND], ["AM", IND], ["BVI", IND],
    ["AI", MAT],
    ["BNP", FIN], ["CS", FIN], ["GLE", FIN], ["ACA", FIN],
    ["ENGI", UTIL], ["VIE", UTIL],
    ["ORA", COMM], ["PUB", COMM], ["VIV", COMM],
    ["CAP", TECH], ["DSY", TECH], ["STMPA", TECH],
  ],
  NL: [
    ["ASML", TECH], ["ASM", TECH], ["BESI", TECH], ["ADYEN", FIN], ["INGA", FIN], ["ABN", FIN], ["NN", FIN], ["EXO", FIN],
    ["PRX", COMM], ["UMG", COMM], ["KPN", COMM], ["WKL", IND], ["RAND", IND], ["IMCD", MAT], ["AKZA", MAT], ["MT", MAT],
    ["HEIA", STAP], ["AD", STAP], ["PHIA", HLTH],
  ],
  ES: [
    ["ITX", DISC], ["SAN", FIN], ["BBVA", FIN], ["CABK", FIN], ["IBE", UTIL], ["ELE", UTIL], ["NTGY", UTIL], ["TEF", COMM],
    ["CLNX", COMM], ["AMS", TECH], ["REP", NRG], ["FER", IND], ["AENA", IND], ["ACS", IND], ["GRF", HLTH],
  ],
  CH: [
    ["NESN", STAP], ["NOVN", HLTH], ["ROG", HLTH], ["LONN", HLTH], ["ALC", HLTH], ["SOON", HLTH],
    ["UBSG", FIN], ["ZURN", FIN], ["SREN", FIN], ["PGHN", FIN], ["SLHN", FIN],
    ["CFR", DISC], ["UHR", DISC], ["ABBN", IND], ["SCHP", IND], ["GEBN", IND], ["KNIN", IND],
    ["SIKA", MAT], ["GIVN", MAT], ["HOLN", MAT], ["LOGN", TECH], ["SCMN", COMM],
  ],
  CA: [
    ["RY", FIN], ["TD", FIN], ["BMO", FIN], ["BNS", FIN], ["CM", FIN], ["MFC", FIN], ["SLF", FIN], ["BN", FIN], ["IFC", FIN],
    ["SHOP", TECH], ["CSU", TECH], ["GIB.A", TECH],
    ["ENB", NRG], ["CNQ", NRG], ["SU", NRG], ["TRP", NRG], ["CVE", NRG],
    ["CNR", IND], ["CP", IND], ["WCN", IND], ["TRI", IND],
    ["ATD", STAP], ["L", STAP], ["QSR", DISC],
    ["NTR", MAT], ["ABX", MAT], ["AEM", MAT], ["WPM", MAT],
    ["FTS", UTIL],
  ],
  BE: [["ABI", STAP], ["KBC", FIN], ["UCB", HLTH], ["AGS", FIN], ["SOLB", MAT], ["ARGX", HLTH]],
  AT: [["EBS", FIN], ["OMV", NRG], ["VER", UTIL], ["VOE", MAT]],
  PT: [["EDP", UTIL], ["GALP", NRG], ["JMT", STAP]],
};

/** Broad index ETFs considered by Smart SIP only (no company fundamentals). */
export const ETF_SEED: [string, Market, string][] = [
  ["VUAG", "UK", "S&P 500 (Vanguard, Acc)"],
  ["VWRP", "UK", "FTSE All-World (Vanguard, Acc)"],
  ["SWDA", "UK", "MSCI World (iShares)"],
  ["EQQQ", "UK", "Nasdaq-100 (Invesco)"],
  ["EIMI", "UK", "MSCI Emerging Markets IMI (iShares)"],
  ["VHYL", "UK", "FTSE All-World High Dividend (Vanguard)"],
];

/** Market → Yahoo suffix, Trading 212 venue pattern, benchmark index. */
export const MARKETS: Record<Market, { yahooSuffix: string; t212: (t: string) => RegExp; benchmark: string; label: string }> = {
  US: { yahooSuffix: "", t212: (t) => new RegExp(`^${t}_US_EQ$`), benchmark: "^GSPC", label: "United States" },
  UK: { yahooSuffix: ".L", t212: (t) => new RegExp(`^${t}l_EQ$`), benchmark: "^FTSE", label: "United Kingdom" },
  DE: { yahooSuffix: ".DE", t212: (t) => new RegExp(`^${t}d_EQ$`), benchmark: "^GDAXI", label: "Germany" },
  FR: { yahooSuffix: ".PA", t212: (t) => new RegExp(`^${t}p_EQ$`), benchmark: "^FCHI", label: "France" },
  NL: { yahooSuffix: ".AS", t212: (t) => new RegExp(`^${t}a_EQ$`), benchmark: "^AEX", label: "Netherlands" },
  ES: { yahooSuffix: ".MC", t212: (t) => new RegExp(`^${t}e_EQ$`), benchmark: "^IBEX", label: "Spain" },
  CH: { yahooSuffix: ".SW", t212: (t) => new RegExp(`^${t}s_EQ$`), benchmark: "^SSMI", label: "Switzerland" },
  CA: { yahooSuffix: ".TO", t212: (t) => new RegExp(`^${t}_CA_EQ$`), benchmark: "^GSPTSE", label: "Canada" },
  BE: { yahooSuffix: ".BR", t212: (t) => new RegExp(`^${t}_BE_EQ$`), benchmark: "^BFX", label: "Belgium" },
  AT: { yahooSuffix: ".VI", t212: (t) => new RegExp(`^${t}_AT_EQ$`), benchmark: "^ATX", label: "Austria" },
  PT: { yahooSuffix: ".LS", t212: (t) => new RegExp(`^${t}_PT_EQ$`), benchmark: "PSI20.LS", label: "Portugal" },
};
