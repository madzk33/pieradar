/**
 * US company financials from SEC EDGAR (XBRL "company facts"), for the long
 * back-test. On any past day the series show what that company's filings up
 * to then said: the latest filing wins, so year-on-year comparisons use the
 * figures printed side by side in one report, and later restatements are
 * unknown until they were filed.
 *
 * SEC asks automated clients to identify themselves with a contact address in
 * the User-Agent and to stay under 10 requests a second. The address comes
 * from the SEC_CONTACT environment variable (never hard-coded).
 *
 * Raw company-facts files are large (several MB), so only the reported figures
 * used here are cached, under .data/longtest/edgar/.
 */
import { promises as fs } from "node:fs";
import path from "node:path";

const CACHE = path.join(path.resolve(process.env.LONGTEST_CACHE_DIR ?? path.join(process.cwd(), ".data", "longtest")), "edgar");
const MIN_GAP_MS = 125; // ≤ 8 requests a second
let nextSlot = 0;

function userAgent(): string {
  const contact = process.env.SEC_CONTACT?.trim();
  if (!contact) throw new Error("Set SEC_CONTACT (your contact email for SEC EDGAR) in .env.local or the environment before fetching SEC data.");
  return `PieRadar-research/1.0 ${contact}`;
}

async function secJson<T>(url: string, attempts = 4): Promise<T | null> {
  for (let i = 0; i < attempts; i++) {
    // Reserve a slot before waiting, so concurrent callers queue up instead of firing together.
    const at = Math.max(Date.now(), nextSlot);
    nextSlot = at + MIN_GAP_MS;
    await new Promise((r) => setTimeout(r, at - Date.now()));
    try {
      const res = await fetch(url, { headers: { "User-Agent": userAgent(), "Accept-Encoding": "gzip, deflate" }, signal: AbortSignal.timeout(60_000) });
      if (res.status === 404) return null;
      if (res.status === 429 || res.status >= 500) throw new Error(`SEC HTTP ${res.status}`);
      if (!res.ok) throw Object.assign(new Error(`SEC HTTP ${res.status} for ${url}`), { permanent: true });
      return (await res.json()) as T;
    } catch (err) {
      if ((err as { permanent?: boolean }).permanent || i === attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
    }
  }
  return null;
}

async function readCache<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(CACHE, file), "utf8")) as T;
  } catch {
    return null;
  }
}
async function writeCache(file: string, data: unknown) {
  const full = path.join(CACHE, file);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, JSON.stringify(data));
}

/** Ticker → CIK for currently listed companies (SEC's own list). Tickers use "-" for share classes (BRK-B). */
export async function tickerToCik(): Promise<Map<string, number>> {
  type Row = { cik_str: number; ticker: string; title: string };
  let rows = await readCache<Record<string, Row>>("company_tickers.json");
  if (!rows) {
    rows = await secJson<Record<string, Row>>("https://www.sec.gov/files/company_tickers.json");
    if (!rows) throw new Error("SEC ticker list unavailable");
    await writeCache("company_tickers.json", rows);
  }
  return new Map(Object.values(rows).map((r) => [r.ticker.toUpperCase(), r.cik_str]));
}

export interface EdgarPoint {
  asOf: string;
  value: number;
  filed: string;
}

export interface EdgarCompany {
  cik: number;
  name: string;
  sic: number | null;
  /** Engine metric name → points (asOf = period end, filed = when that value was published), revisions included. */
  series: Record<string, EdgarPoint[]>;
}

type Fact = { start?: string; end: string; val: number; filed: string; accn?: string };
type Facts = { facts?: Record<string, Record<string, { units: Record<string, Fact[]> }>> };

const DAY = 86_400_000;
const days = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / DAY;
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);

type Figures = (concept: string) => Fact[];

/** Adds two concepts reported for the same period in the same filing. */
function sum(a: Fact[], b: Fact[]): Fact[] {
  const key = (f: Fact) => `${f.start ?? ""}|${f.end}|${f.filed}`;
  const other = new Map(b.map((f) => [key(f), f.val]));
  return a.flatMap((f) => (other.has(key(f)) ? [{ ...f, val: f.val + other.get(key(f))! }] : []));
}

/**
 * One fact per period: from the latest filing that has it, and within that
 * filing the first source in the list. With `totals`, a source at least a
 * quarter larger wins instead: the first was only part of the total.
 */
function latest(sources: Fact[][], totals = false): Fact[] {
  const byPeriod = new Map<string, Fact>();
  for (const list of sources) {
    const own = new Map<string, Fact>();
    for (const f of list) {
      if (!Number.isFinite(f.val) || !f.end || !f.filed) continue;
      const key = `${f.start ?? ""}|${f.end}`;
      const prev = own.get(key);
      if (!prev || f.filed >= prev.filed) own.set(key, f);
    }
    for (const [k, f] of own) {
      const prev = byPeriod.get(k);
      if (!prev || f.filed > prev.filed || (totals && f.filed === prev.filed && f.val > prev.val * 1.25)) byPeriod.set(k, f);
    }
  }
  return [...byPeriod.values()];
}

/** Fiscal-year figures (duration ≈ 1 year), one per period end. */
function annual(fs_: Fact[]): Map<string, EdgarPoint> {
  const out = new Map<string, EdgarPoint>();
  for (const f of fs_) {
    if (!f.start) continue;
    const d = days(f.start, f.end);
    if (d < 340 || d > 390) continue;
    const prev = out.get(f.end);
    if (!prev || f.filed > prev.filed) out.set(f.end, { asOf: f.end, value: f.val, filed: f.filed });
  }
  return out;
}

/**
 * Trailing-twelve-month figures at each fiscal period end: the annual figure
 * at year ends, otherwise last fiscal year + this year-to-date − last
 * year's same year-to-date (10-Qs report year-to-date figures).
 */
function trailing(fs_: Fact[]): Map<string, EdgarPoint> {
  const ann = annual(fs_);
  const out = new Map(ann);
  const durs = fs_.filter((f) => f.start).map((f) => ({ ...f, d: days(f.start!, f.end) }));
  const near = (a: string, b: string, tol: number) => Math.abs(days(a, b)) <= tol;
  for (const p of durs) {
    if (p.d < 80 || p.d > 290 || out.has(p.end)) continue;
    // The fiscal year this year-to-date belongs to started at p.start: the previous year ended the day before.
    const fy = [...ann.values()].find((a) => near(a.asOf, addDays(p.start!, -1), 7));
    const prior = durs.find((q) => Math.abs(q.d - p.d) <= 12 && near(q.end, addDays(p.end, -365), 10));
    if (!fy || !prior) continue;
    const filed = [p.filed, fy.filed, prior.filed].sort().at(-1)!;
    out.set(p.end, { asOf: p.end, value: fy.value + p.val - prior.val, filed });
  }
  return out;
}

/** Balance-sheet figures (instants), one per date. */
function instants(fs_: Fact[]): Map<string, EdgarPoint> {
  const out = new Map<string, EdgarPoint>();
  for (const f of fs_) {
    if (f.start) continue;
    const prev = out.get(f.end);
    if (!prev || f.filed > prev.filed) out.set(f.end, { asOf: f.end, value: f.val, filed: f.filed });
  }
  return out;
}

/** Drops a year ten times smaller than its neighbour: a partial total or a figure filed in the wrong unit. */
function steady(m: Map<string, EdgarPoint>): Map<string, EdgarPoint> {
  const pts = [...m.values()].sort((a, b) => a.asOf.localeCompare(b.asOf));
  return new Map(pts.filter((p, i) => ![pts[i - 1], pts[i + 1]].some((q) => q && q.value > p.value * 10)).map((p) => [p.asOf, p]));
}

const sorted = (m: Map<string, EdgarPoint>) => [...m.values()].sort((a, b) => a.asOf.localeCompare(b.asOf));

/** Combine two series on the same period ends (filed = the later of the two). */
function combine(a: Map<string, EdgarPoint>, b: Map<string, EdgarPoint> | null, fn: (x: number, y: number | null) => number | null, needB = false) {
  const out = new Map<string, EdgarPoint>();
  for (const [end, x] of a) {
    const y = b?.get(end) ?? null;
    if (needB && !y) continue;
    const v = fn(x.value, y?.value ?? null);
    if (v != null && Number.isFinite(v)) out.set(end, { asOf: end, value: v, filed: y && y.filed > x.filed ? y.filed : x.filed });
  }
  return out;
}

const C = {
  /** Company totals under the names used over the years and by sector; parts of revenue come last. */
  revenue: ["Revenues", "RevenuesNetOfInterestExpense", "SalesRevenueNet"],
  revenueSector: [
    "RegulatedAndUnregulatedOperatingRevenue",
    "RealEstateRevenueNet",
    "HealthCareOrganizationRevenueNetOfPatientServiceRevenueProvisions",
    "HealthCareOrganizationRevenue",
    "UtilityRevenue",
    "RevenueMineralSales",
    "RevenueFromContractWithCustomerExcludingAssessedTax",
    "RevenueFromContractWithCustomerIncludingAssessedTax",
  ],
  revenueParts: ["SalesRevenueGoodsNet", "SalesRevenueServicesNet", "SalesRevenueServicesGross", "ElectricUtilityRevenue", "OperatingLeasesIncomeStatementLeaseRevenue"],
  netInterest: ["InterestIncomeExpenseNet"],
  nonInterest: ["NoninterestIncome"],
  costs: ["CostsAndExpenses"],
  gross: ["GrossProfit"],
  opInc: ["OperatingIncomeLoss"],
  net: ["NetIncomeLoss", "ProfitLoss", "NetIncomeLossAvailableToCommonStockholdersBasic"],
  eps: ["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted", "EarningsPerShareBasic"],
  dilShares: ["WeightedAverageNumberOfDilutedSharesOutstanding", "WeightedAverageNumberOfShareOutstandingBasicAndDiluted", "WeightedAverageNumberOfSharesOutstandingBasic"],
  ocf: ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"],
  capex: ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"],
  da: ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "DepreciationAmortizationAndAccretionNet", "Depreciation"],
  div: ["PaymentsOfDividendsCommonStock", "PaymentsOfDividends"],
  equity: ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
  cash: ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents", "Cash"],
  ltDebt: ["LongTermDebt", "LongTermDebtNoncurrent"],
  sharesOut: ["CommonStockSharesOutstanding"],
  stDebt: ["ShortTermBorrowings", "CommercialPaper", "LongTermDebtCurrent", "DebtCurrent"],
};

/** The engine's metric series from the facts given, newest filing first. */
function derive(facts: Facts, financial: boolean): Record<string, EdgarPoint[]> {
  const of =
    (unit: string): Figures =>
    (c) =>
      facts.facts?.["us-gaap"]?.[c]?.units?.[unit] ?? [];
  const usd = (cs: string[]) => latest(cs.map(of("USD")));
  const one = of("USD");
  const rev = latest([
    ...C.revenue.map(one),
    ...(financial ? [sum(one(C.netInterest[0]), one(C.nonInterest[0]))] : []), // banks: net interest + other income
    ...C.revenueSector.map(one),
    sum(one(C.costs[0]), one(C.opInc[0])), // no revenue line tagged: costs + operating income
    ...C.revenueParts.map(one),
  ], true);
  const net = usd(C.net);
  const ocf = usd(C.ocf);
  const capex = usd(C.capex);
  const opInc = usd(C.opInc);
  const da = usd(C.da);

  const annRev = steady(annual(rev));
  const annNet = annual(net);
  const annOcf = annual(ocf);
  const annCapex = annual(capex);
  const annOp = annual(opInc);
  const annDa = annual(da);
  const equity = instants(usd(C.equity));
  const cash = instants(usd(C.cash));
  const lt = instants(usd(C.ltDebt));
  const st = instants(usd(C.stDebt));
  const debt = new Map<string, EdgarPoint>();
  for (const end of new Set([...lt.keys(), ...st.keys()])) {
    const a = lt.get(end);
    const b = st.get(end);
    debt.set(end, { asOf: end, value: (a?.value ?? 0) + (b?.value ?? 0), filed: [a?.filed, b?.filed].filter(Boolean).sort().at(-1)! });
  }
  const yearEnds = new Set([...annRev.keys(), ...annNet.keys()]);
  const atYearEnds = (m: Map<string, EdgarPoint>) => new Map([...m].filter(([end]) => yearEnds.has(end)));

  const annFcf = combine(annOcf, annCapex, (o, c) => o - Math.abs(c ?? 0));
  const annEbitda = combine(annOp, annDa, (o, d) => o + (d ?? 0), true);
  const annEquity = atYearEnds(equity);
  const annDebt = atYearEnds(debt);
  const annCash = atYearEnds(cash);
  const invested = combine(annEquity, annDebt, (e, d) => e + (d ?? 0));
  const investedNet = combine(invested, annCash, (i, c) => i - (c ?? 0));

  const ttmRev = trailing(rev);
  const ttmNet = trailing(net);
  const ttmFcf = combine(trailing(ocf), trailing(capex), (o, c) => o - Math.abs(c ?? 0));
  const ttmEbitda = combine(trailing(opInc), trailing(da), (o, d) => o + (d ?? 0), true);

  // Shares: cover-page count (sum of share classes reported on the same date), else diluted weighted average.
  const cover = new Map<string, EdgarPoint>();
  for (const f of facts.facts?.dei?.EntityCommonStockSharesOutstanding?.units?.shares ?? []) {
    if (!(f.val > 0)) continue;
    const key = `${f.end}|${f.filed}|${f.accn ?? ""}`; // classes are summed within one filing only
    const prev = cover.get(key);
    cover.set(key, { asOf: f.end, value: (prev?.value ?? 0) + f.val, filed: f.filed });
  }
  // Keep the latest filing per cover date.
  const coverByEnd = new Map<string, EdgarPoint>();
  for (const p of cover.values()) {
    const prev = coverByEnd.get(p.asOf);
    if (!prev || p.filed > prev.filed) coverByEnd.set(p.asOf, p);
  }
  const shares = of("shares");
  const dil = latest(C.dilShares.map(shares)).filter((f) => f.start && f.val > 0);
  const dilByEnd = new Map<string, EdgarPoint>();
  // Shortest period first: the quarter's average is closest to today's count.
  for (const f of dil.sort((a, b) => days(a.start!, a.end) - days(b.start!, b.end))) if (!dilByEnd.has(f.end)) dilByEnd.set(f.end, { asOf: f.end, value: f.val, filed: f.filed });

  return {
    annualTotalRevenue: sorted(annRev),
    annualGrossProfit: sorted(annual(usd(C.gross))),
    annualOperatingIncome: sorted(annOp),
    annualNetIncome: sorted(annNet),
    annualEBITDA: sorted(annEbitda),
    annualDilutedEPS: sorted(annual(latest(C.eps.map(of("USD/shares"))))),
    annualDilutedAverageShares: sorted(steady(annual(latest(C.dilShares.map(shares))))),
    annualFreeCashFlow: sorted(annFcf),
    annualTotalDebt: sorted(annDebt),
    annualCashAndCashEquivalents: sorted(annCash),
    annualStockholdersEquity: sorted(annEquity),
    annualInvestedCapital: sorted(investedNet),
    annualCashDividendsPaid: sorted(new Map([...annual(usd(C.div))].map(([k, p]) => [k, { ...p, value: -Math.abs(p.value) }]))),
    trailingTotalRevenue: sorted(ttmRev),
    trailingNetIncome: sorted(ttmNet),
    trailingFreeCashFlow: sorted(ttmFcf),
    // Inputs for monthly valuation snapshots (not engine metrics themselves).
    _ttmEbitda: sorted(ttmEbitda),
    _equity: sorted(equity),
    _debt: sorted(debt),
    _cash: sorted(cash),
    _sharesCover: sorted(coverByEnd),
    _sharesDiluted: sorted(dilByEnd),
    _sharesBalance: sorted(instants(latest([shares(C.sharesOut[0])]).filter((f) => f.val > 0))),
  };
}

/**
 * Metric series with every revision: for each filing date, the figures as they
 * stood once that filing was out. A period appears again (same asOf, later
 * `filed`) only when its value changed. Exported for tests.
 */
export function deriveSeries(facts: Facts, { until = "9999", financial = false } = {}): Record<string, EdgarPoint[]> {
  const lists = Object.values(facts.facts ?? {}).flatMap((tax) => Object.values(tax).flatMap((c) => Object.values(c.units)));
  const dates = [...new Set(lists.flatMap((l) => l.map((f) => f.filed)))].filter((d) => d && d <= until).sort();
  const out: Record<string, EdgarPoint[]> = {};
  const lastValue = new Map<string, number>();
  for (const date of dates) {
    const known: Facts = { facts: {} };
    for (const [tax, concepts] of Object.entries(facts.facts ?? {}))
      known.facts![tax] = Object.fromEntries(
        Object.entries(concepts).map(([c, { units }]) => [c, { units: Object.fromEntries(Object.entries(units).map(([u, l]) => [u, l.filter((f) => f.filed <= date)])) }]),
      );
    for (const [metric, pts] of Object.entries(derive(known, financial))) {
      const list = (out[metric] ??= []);
      for (const p of pts) {
        const key = `${metric}|${p.asOf}`;
        if (lastValue.get(key) === p.value) continue;
        lastValue.set(key, p.value);
        list.push({ asOf: p.asOf, value: p.value, filed: date });
      }
    }
  }
  for (const l of Object.values(out)) l.sort((a, b) => a.asOf.localeCompare(b.asOf) || a.filed.localeCompare(b.filed));
  return out;
}

interface RawCompany {
  name: string;
  sic: number | null;
  facts: Facts;
}

/** Reported figures for one SEC registrant, from cache or SEC (null if SEC has none). */
async function rawCompany(cik: number): Promise<RawCompany | null> {
  const file = `raw/${cik}.json`;
  const cached = await readCache<RawCompany | { missing: true }>(file);
  if (cached) return "missing" in cached ? null : cached;
  const pad = String(cik).padStart(10, "0");
  const [doc, subs] = await Promise.all([
    secJson<Facts & { entityName?: string }>(`https://data.sec.gov/api/xbrl/companyfacts/CIK${pad}.json`),
    secJson<{ name?: string; sic?: string }>(`https://data.sec.gov/submissions/CIK${pad}.json`),
  ]);
  if (!doc?.facts) {
    await writeCache(file, { missing: true });
    return null;
  }
  const slim = (tax: string, concepts: string[]) =>
    Object.fromEntries(
      concepts.flatMap((c) => {
        const units = doc.facts?.[tax]?.[c]?.units;
        if (!units) return [];
        const kept = Object.fromEntries(Object.entries(units).map(([u, fs_]) => [u, fs_.map(({ start, end, val, filed, accn }) => ({ start, end, val, filed, accn }))]));
        return [[c, { units: kept }]];
      }),
    );
  const company: RawCompany = {
    name: subs?.name ?? doc.entityName ?? String(cik),
    sic: subs?.sic ? Number(subs.sic) : null,
    facts: { facts: { "us-gaap": slim("us-gaap", Object.values(C).flat()), dei: slim("dei", ["EntityCommonStockSharesOutstanding"]) } },
  };
  await writeCache(file, company);
  return company;
}

/** Metric series for one company, including filings made under earlier registrants of the same business. */
export async function edgarCompany(cik: number, predecessors: number[] = [], until?: string): Promise<EdgarCompany | null> {
  const parts = (await Promise.all([cik, ...predecessors].map(rawCompany))).filter((x): x is RawCompany => !!x);
  if (!parts.length) return null;
  const merged: NonNullable<Facts["facts"]> = {};
  // Old registrants often keep filing as subsidiaries: use each only until its successor starts reporting.
  let before = "9999";
  for (const p of parts) {
    for (const [tax, concepts] of Object.entries(p.facts.facts ?? {}))
      for (const [c, { units }] of Object.entries(concepts))
        for (const [u, list] of Object.entries(units)) (((merged[tax] ??= {})[c] ??= { units: {} }).units[u] ??= []).push(...list.filter((f) => f.filed < before));
    const income = C.net.flatMap((c) => p.facts.facts?.["us-gaap"]?.[c]?.units?.USD ?? []).map((f) => f.filed);
    if (income.length) before = income.reduce((a, b) => (b < a ? b : a), before);
  }
  return { cik, name: parts[0].name, sic: parts[0].sic, series: deriveSeries({ facts: merged }, { until, financial: !!parts[0].sic && parts[0].sic >= 6000 && parts[0].sic < 6300 }) };
}

export function sectorFromSic(sic: number | null): string {
  if (sic == null) return "Other";
  const s = sic;
  if ((s >= 1300 && s < 1400) || (s >= 2900 && s < 3000) || s === 4922 || s === 4923) return "Energy";
  if (s >= 4900 && s < 5000) return "Utilities";
  if ((s >= 6500 && s < 6600) || s === 6798) return "Real Estate";
  if (s >= 6000 && s < 6800) return "Financials";
  if ((s >= 2830 && s < 2840) || (s >= 3841 && s < 3852) || (s >= 8000 && s < 8100) || s === 5122 || s === 8731) return "Health Care";
  if ((s >= 3570 && s < 3580) || (s >= 3600 && s < 3700 && s !== 3630 && s !== 3651) || (s >= 7370 && s < 7380) || s === 3825 || s === 3826 || s === 3827) return "Technology";
  if ((s >= 4800 && s < 4900) || s === 2711 || s === 2721 || s === 7812 || s === 7819 || s === 7822 || s === 7841) return "Communication Services";
  if ((s >= 1000 && s < 1300) || (s >= 1400 && s < 1500) || (s >= 2600 && s < 2700) || (s >= 2800 && s < 2830) || (s >= 2840 && s < 2900) || (s >= 3200 && s < 3400)) return "Materials";
  if ((s >= 2000 && s < 2200) || s === 5140 || s === 5141 || s === 5150 || s === 5411 || s === 5412 || s === 5912 || s === 5331 || s === 5399) return "Consumer Staples";
  if (
    (s >= 2300 && s < 2400) ||
    (s >= 2500 && s < 2600) ||
    s === 3630 ||
    s === 3651 ||
    (s >= 3710 && s < 3720) ||
    s === 3751 ||
    (s >= 3940 && s < 3950) ||
    (s >= 5000 && s < 6000) ||
    (s >= 7000 && s < 7100) ||
    (s >= 7900 && s < 8000) ||
    s === 8200
  )
    return "Consumer Discretionary";
  if ((s >= 1500 && s < 1800) || (s >= 3400 && s < 3570) || (s >= 3580 && s < 3600) || (s >= 3700 && s < 3800) || (s >= 3800 && s < 3900) || (s >= 4000 && s < 4800) || (s >= 7300 && s < 7370) || (s >= 8700 && s < 8800))
    return "Industrials";
  return "Other";
}
