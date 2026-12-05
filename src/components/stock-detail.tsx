"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useId, useMemo, useState } from "react";
import clsx from "clsx";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { StockPageData } from "@/lib/stock";
import type { LiveQuote } from "@/lib/research/data/yahoo";
import { ago, pct, price, tone, toneText } from "@/lib/format";
import { InstrumentLogo } from "./instrument-logo";
import { FlashValue } from "./live";

const RANGES = ["1M", "3M", "6M", "YTD", "1Y", "3Y", "5Y"] as const;
type Range = (typeof RANGES)[number];

const DIP: Record<string, { label: string; body: string }> = {
  not_a_dip: {
    label: "Not classed as a dip",
    body: "Measured against this stock's own typical swings, the current fall from its high isn't unusual. Very volatile stocks can fall a long way without counting as a dip.",
  },
  quality_dip: {
    label: "Quality dip",
    body: "Down meaningfully from its high while the business shows no deterioration signals.",
  },
  deep_dip: {
    label: "Deep dip",
    body: "Down far more than usual for this stock. Higher potential rebound, higher risk.",
  },
  value_trap: {
    label: "Possible value trap",
    body: "The price is down and the fundamentals are deteriorating too.",
  },
};

function rangeStart(r: Range, last: string): string {
  const d = new Date(last + "T00:00:00Z");
  if (r === "YTD") return `${last.slice(0, 4)}-01-01`;
  const months = { "1M": 1, "3M": 3, "6M": 6, "1Y": 12, "3Y": 36, "5Y": 60 }[r];
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}

export function StockDetailView({ initial }: { initial: StockPageData }) {
  const s = initial;
  const { data: live } = useQuery({
    queryKey: ["stock-quote", s.symbol],
    queryFn: async ({ signal }) => {
      const res = await fetch(`/api/stock/${encodeURIComponent(s.symbol)}`, {
        signal,
      });
      if (!res.ok) throw new Error("quote");
      return ((await res.json()) as { quote: LiveQuote | null }).quote;
    },
    initialData: s.quote,
    refetchInterval: 30_000,
  });
  const quote = live ?? s.quote;
  const day = quote ? quote.price / quote.prevClose - 1 : null;

  return (
    <div className="space-y-4">
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-5 md:p-6">
        <div className="flex items-start gap-4">
          <InstrumentLogo ticker={s.ticker} domain={s.domain} color={s.color} size={56} />
          <div className="min-w-0 flex-1">
            <h1 className="text-[24px] font-bold tracking-tight md:text-[28px]">{s.name}</h1>
            <div className="mt-0.5 flex flex-wrap gap-x-2 text-[13px] text-muted">
              <span className="font-semibold text-fg">{s.ticker}</span>
              {s.symbol !== s.ticker && <span>{s.symbol}</span>}
              {(s.exchange || s.market) && <span>· {s.exchange ?? s.market}</span>}
              <span>· {s.sector}</span>
            </div>
          </div>
        </div>
        <div className="mt-5 flex flex-wrap items-end gap-x-4 gap-y-1">
          <FlashValue value={quote?.price ?? null} className="text-[34px] font-bold tracking-tight tabular">
            {price(quote?.price ?? s.tech?.lastClose ?? null, s.currency)}
          </FlashValue>
          <span className={clsx("pb-1.5 text-[15px] font-semibold tabular", toneText[tone(day)])}>{pct(day)} today</span>
        </div>
        <div className="mt-1 text-[12px] text-dim">
          {quote ? <>Last trade {ago(quote.at)} · checks for new prices every 30s</> : <>Live quote unavailable · showing last close {s.pricesThrough ?? ""}</>}
        </div>
      </section>

      <PriceChart history={s.history} currency={s.currency} />

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Performance & risk">
          {s.tech ? (
            <Rows
              rows={[
                ["1 month", pct(s.tech.ret1m), tone(s.tech.ret1m)],
                ["3 months", pct(s.tech.ret3m), tone(s.tech.ret3m)],
                ["6 months", pct(s.tech.ret6m), tone(s.tech.ret6m)],
                ["1 year", pct(s.tech.ret1y), tone(s.tech.ret1y)],
                ["52-week high", price(s.tech.high52w, s.currency)],
                ["Below 52-week high", pct(-s.tech.drawdownFromHigh, { sign: false, digits: 1 }), s.tech.drawdownFromHigh > 0 ? "down" : undefined],
                ["Volatility (1y, annualised)", pct(s.tech.volAnnual, { sign: false, digits: 0 })],
                ["Worst fall in the last year", pct(s.tech.maxDrawdown1y, { sign: false, digits: 1 })],
                ["Beta vs its home market", s.tech.beta == null ? "—" : s.tech.beta.toFixed(2)],
                ["RSI (14 days)", s.tech.rsi14 == null ? "—" : s.tech.rsi14.toFixed(0)],
              ]}
            />
          ) : (
            <Empty>No price history available.</Empty>
          )}
        </Card>

        {s.isFund ? (
          <Card title="Fund or ETF">
            <Empty>
              Funds don&apos;t have company financials, valuation multiples or dip assessments. Check the provider&apos;s factsheet for holdings, fees and
              tracking.
            </Empty>
          </Card>
        ) : (
          <>
            <Card title="Valuation">
              {s.val ? (
                <>
                  <Rows
                    rows={[
                      ["Market value", bigMoney(s.val.marketCap, s.valCurrency)],
                      ["P/E (trailing)", ratio(s.val.pe)],
                      ["P/E (forward)", ratio(s.val.forwardPe)],
                      ["Price / sales", ratio(s.val.ps)],
                      ["Price / book", ratio(s.val.pb)],
                      ["EV / EBITDA", ratio(s.val.evEbitda)],
                      ["Free-cash-flow yield", pct(s.val.fcfYield, { sign: false, digits: 1 })],
                    ]}
                  />
                  <div className="mt-3 rounded-xl bg-surface-2 p-3 text-[12.5px]">
                    <div className="font-semibold capitalize">{s.val.label}</div>
                    {s.val.ownHistoryPercentile != null && (
                      <div className="mt-0.5 text-muted">
                        {s.val.historyMultiple === "pe" ? "P/E" : "P/S"} is higher than {Math.round(s.val.ownHistoryPercentile * 100)}% of its readings over ~2
                        years.
                      </div>
                    )}
                    {s.val.reasons.map((r) => (
                      <div key={r} className="text-muted">
                        · {r}
                      </div>
                    ))}
                    {!s.inResearchUniverse && <div className="mt-1 text-dim">Compared with its own history only (no sector comparison for this stock).</div>}
                  </div>
                </>
              ) : (
                <Empty>No valuation data available for this stock.</Empty>
              )}
            </Card>

            <Card title="Business">
              {s.fund ? (
                <Rows
                  rows={[
                    ["Revenue growth (last year)", pct(s.fund.revenueGrowthYoY, { digits: 1 }), tone(s.fund.revenueGrowthYoY)],
                    ["Revenue growth (3-year, per year)", pct(s.fund.revenueCagr3y, { digits: 1 }), tone(s.fund.revenueCagr3y)],
                    ["Gross margin", pct(s.fund.grossMargin, { sign: false, digits: 1 })],
                    ["Operating margin", pct(s.fund.operatingMargin, { sign: false, digits: 1 })],
                    ["Net margin", pct(s.fund.netMargin, { sign: false, digits: 1 })],
                    ["Free-cash-flow margin", pct(s.fund.fcfMargin, { sign: false, digits: 1 })],
                    ["Return on equity", pct(s.fund.roe, { sign: false, digits: 1 })],
                    ["Net debt / EBITDA", s.fund.netDebtToEbitda == null ? "—" : `${s.fund.netDebtToEbitda.toFixed(1)}×`],
                    ["Share count change (1y)", pct(s.fund.dilution, { digits: 1 })],
                    ["Latest annual report", s.fund.latestAnnual ?? "—"],
                  ]}
                />
              ) : (
                <Empty>No financial statements available for this instrument.</Empty>
              )}
            </Card>

            <Card title="Price move">
              {s.dip && s.tech ? (
                <div className="text-[13px]">
                  <div className={clsx("font-semibold", s.dip.class === "value_trap" ? "text-down" : s.dip.class === "deep_dip" ? "text-gold" : "")}>
                    {DIP[s.dip.class].label}
                  </div>
                  <p className="mt-1 text-muted">{DIP[s.dip.class].body}</p>
                  <p className="mt-2 text-muted">
                    {pct(-s.tech.drawdownFromHigh, { digits: 1 })} from its 52-week high, {s.tech.daysSinceHigh} trading days ago
                    {s.tech.dipZ != null && <> — {s.tech.dipZ.toFixed(1)}× its typical 3-month move</>}.
                  </p>
                  {s.dip.deteriorationSignals.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-down">
                      {s.dip.deteriorationSignals.map((d) => (
                        <li key={d}>· {d}</li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-3 text-[11.5px] text-dim">
                    These labels are a screen, not a forecast.{" "}
                    <Link href="/allocate/backtest" className="text-accent hover:underline">
                      See how each kind of dip has performed in the back-test
                    </Link>
                  </p>
                </div>
              ) : (
                <Empty>Not assessed for this instrument.</Empty>
              )}
            </Card>
          </>
        )}
      </div>

      <Card title={`Pies holding ${s.ticker}${s.pies.total ? ` · ${s.pies.total.toLocaleString()}` : ""}`}>
        {s.pies.total ? (
          <>
            <ol className="-mx-1">
              {s.pies.top.map((p) => (
                <li key={p.id}>
                  <Link href={`/pie/${p.id}`} className="grid grid-cols-[1fr_auto_auto_14px] items-center gap-3 rounded-lg px-1 py-2 hover:bg-surface-2">
                    <div className="min-w-0">
                      <div className="truncate text-[13.5px] font-medium">{p.name}</div>
                      <div className="truncate text-[11.5px] text-muted">by {p.creatorName}</div>
                    </div>
                    <span className="text-[12.5px] tabular text-muted">{pct(p.weight, { sign: false, digits: 1 })} weight</span>
                    <span className={clsx("w-24 whitespace-nowrap text-right text-[12.5px] font-medium tabular", toneText[tone(p.y1)])}>{pct(p.y1)} 1Y</span>
                    <ChevronRight size={14} className="text-dim" />
                  </Link>
                </li>
              ))}
            </ol>
            {s.pies.total > s.pies.top.length && s.pieTicker && (
              <Link href={`/?ticker=${encodeURIComponent(s.pieTicker)}`} className="mt-2 inline-block text-[13px] font-medium text-accent hover:underline">
                See all {s.pies.total.toLocaleString()} pies →
              </Link>
            )}
          </>
        ) : (
          <Empty>No indexed pie holds this stock right now.</Empty>
        )}
      </Card>

      <p className="text-[11.5px] leading-relaxed text-dim">
        Research information, not investment advice. Prices through {s.pricesThrough ?? "—"} plus the live quote; financials and valuation from public filings
        via{" "}
        <a href={s.sources.quote} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 hover:text-fg">
          Yahoo Finance <ArrowUpRight size={11} />
        </a>{" "}
        (
        <a href={s.sources.financials} target="_blank" rel="noopener noreferrer" className="hover:text-fg">
          financials
        </a>
        ).
      </p>
    </div>
  );
}

/** 4.98e12 → "US$4.98T" (falls back to the currency code). */
function bigMoney(v: number | null, ccy: string | null): string {
  if (v == null) return "—";
  // Pence amounts: show in pounds (Intl would otherwise read "GBp" as GBP and overstate 100×).
  if (ccy === "GBp" || ccy === "GBX") return bigMoney(v / 100, "GBP");
  const abs = Math.abs(v);
  const [div, unit] = abs >= 1e12 ? [1e12, "T"] : abs >= 1e9 ? [1e9, "B"] : abs >= 1e6 ? [1e6, "M"] : [1, ""];
  const n = (v / div).toLocaleString("en-GB", { maximumFractionDigits: 2 });
  const sym = ccy
    ? (Intl.NumberFormat("en-GB", { style: "currency", currency: ccy })
        .formatToParts(0)
        .find((p) => p.type === "currency")?.value ?? ccy)
    : "";
  return `${sym}${n}${unit}`;
}

const ratio = (v: number | null) => (v == null ? "—" : `${v.toFixed(1)}×`);

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 md:p-5">
      <h2 className="mb-2 text-[15px] font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Rows({ rows }: { rows: [string, string, ("up" | "down" | "flat")?][] }) {
  return (
    <dl className="divide-y divide-line/60 text-[13px]">
      {rows.map(([k, v, t]) => (
        <div key={k} className="flex items-baseline justify-between gap-3 py-1.5">
          <dt className="text-muted">{k}</dt>
          <dd className={clsx("font-medium tabular", t && toneText[t])}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-[13px] text-muted">{children}</p>;
}

function PriceChart({ history, currency }: { history: { day: string; close: number }[]; currency: string }) {
  const [range, setRange] = useState<Range>("1Y");
  const gid = useId().replace(/:/g, "");
  const rows = useMemo(() => {
    if (!history.length) return [];
    const from = rangeStart(range, history[history.length - 1].day);
    return history.filter((h) => h.day >= from);
  }, [history, range]);
  const change = rows.length > 1 ? rows[rows.length - 1].close / rows[0].close - 1 : null;
  const color = tone(change) === "down" ? "var(--color-down)" : "var(--color-up)";

  return (
    <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 md:p-5">
      <h2 className="text-[13px] font-medium text-muted">Price · {range}</h2>
      <div className={clsx("mt-1 text-[24px] font-bold tracking-tight tabular", toneText[tone(change)])}>{pct(change)}</div>
      <div className="relative mt-3 h-[240px] md:h-[300px]">
        {rows.length < 2 ? (
          <div className="flex h-full items-center justify-center text-[13px] text-muted">Not enough price history for this range.</div>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={rows} margin={{ top: 8, right: 4, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id={`s${gid}`} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.28} />
                  <stop offset="100%" stopColor={color} stopOpacity={0} />
                </linearGradient>
              </defs>
              <XAxis dataKey="day" hide />
              <YAxis
                orientation="right"
                tickFormatter={(v: number) => price(v, currency)}
                tick={{ fill: "var(--color-dim)", fontSize: 11 }}
                axisLine={false}
                tickLine={false}
                width={72}
                domain={["auto", "auto"]}
              />
              <Tooltip
                cursor={{ stroke: "var(--color-line-strong)" }}
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0].payload as {
                    day: string;
                    close: number;
                  };
                  return (
                    <div className="rounded-xl border border-line-strong bg-surface-2 px-3 py-2 text-[12px] shadow-xl">
                      <div className="text-muted">
                        {new Date(p.day + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}
                      </div>
                      <div className="font-semibold tabular">{price(p.close, currency)}</div>
                    </div>
                  );
                }}
              />
              <Area type="monotone" dataKey="close" stroke={color} strokeWidth={2} fill={`url(#s${gid})`} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
      <div className="no-scrollbar mt-3 flex gap-1 overflow-x-auto">
        {RANGES.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => setRange(r)}
            className={clsx(
              "shrink-0 rounded-full px-3 py-1.5 text-[12.5px] font-semibold tabular transition-colors",
              range === r ? "bg-surface-3 text-fg" : "text-dim hover:text-fg",
            )}
          >
            {r}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[11px] text-dim">Prices adjusted for dividends and splits.</p>
    </section>
  );
}
