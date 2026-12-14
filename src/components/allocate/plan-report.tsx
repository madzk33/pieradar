"use client";

import { useState } from "react";
import Link from "next/link";
import { Check, Download, Plus, Printer, RefreshCw } from "lucide-react";
import { stockHref } from "@/lib/links";
import { rememberPlan } from "@/lib/saved-plans";
import type { PlanResult } from "@/lib/research/plan";
import { EvidenceTable } from "./evidence-table";
import { Disclosure, localPrice, money, pct } from "./shared";

const monthName = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
const dayName = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export function PlanReport({
  runId,
  result,
  savedName,
  busy,
  error,
  onRegenerate,
  onNew,
}: {
  runId: string;
  result: PlanResult;
  savedName: string | null;
  busy: boolean;
  error: string | null;
  onRegenerate: () => void;
  onNew: () => void;
}) {
  const ccy = result.baseCurrency;
  const { summary, orders, after, momentum, review } = result;
  const fund = orders.find((o) => o.kind === "fund");
  const stocks = orders.filter((o) => o.kind === "stock");
  const bought = stocks.reduce((a, o) => a + o.amount, 0);
  const topSector = summary.sectors[0] && summary.sectors[0].amount > 0.3 * bought ? summary.sectors[0] : null;
  const [name, setName] = useState(savedName ?? "");
  const [saved, setSaved] = useState<string | null>(savedName);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  const save = async () => {
    setSaveErr(null);
    const res = await fetch(`/api/research/runs/${runId}/save`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) });
    if (res.ok) {
      setSaved(name);
      if (!rememberPlan(runId)) setSaveErr("This browser blocks storage, so keep this page's link to find the plan again.");
    } else setSaveErr(((await res.json()) as { error?: string }).error ?? "Couldn't save");
  };
  const csv = () => {
    const rows = orders.map((o) => [o.id, o.t212Ticker, `"${o.name.replace(/"/g, '""')}"`, o.kind, o.amount.toFixed(2), o.shares.toFixed(6), o.price, o.priceCurrency].join(","));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([[`ticker,trading212,name,type,amount_${ccy},shares,price,price_currency`, ...rows].join("\n")], { type: "text/csv" }));
    a.download = `pieradar-plan-${result.generatedAt.slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const parts = [
    { label: "Index fund", value: after.fund, color: "var(--color-accent)" },
    { label: "Momentum stocks", value: after.momentum, color: "var(--color-gold)" },
    { label: "Your other stocks", value: after.otherStocks, color: "var(--color-dim)" },
  ].filter((p) => p.value > 0);
  const partTotal = parts.reduce((a, p) => a + p.value, 0);

  return (
    <div className="mx-auto max-w-[860px] space-y-5 print:space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-bold tracking-tight md:text-[28px]">Your plan for {money(summary.budget, ccy, summary.budget % 1 ? 2 : 0)}</h1>
          <p className="mt-1 text-[12.5px] text-muted">
            Made {new Date(result.generatedAt).toLocaleString("en-GB")}
            {momentum.listed > 0 && momentum.reviewedAt && ` · momentum list based on prices to ${dayName(momentum.reviewedAt)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <Btn onClick={onRegenerate} disabled={busy} icon={<RefreshCw size={15} className={busy ? "animate-spin" : undefined} />}>Refresh prices</Btn>
          <Btn onClick={csv} icon={<Download size={15} />}>CSV</Btn>
          <Btn onClick={() => window.print()} icon={<Printer size={15} />}>Print</Btn>
          <Btn onClick={onNew} icon={<Plus size={15} />}>New</Btn>
        </div>
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-down/40 bg-down-soft p-3 text-[13px]">
          Couldn&apos;t refresh: {error}
        </p>
      )}

      {result.notes.length + momentum.unavailable.length + (momentum.tooSmall ? 1 : 0) > 0 && (
        <ul className="space-y-1.5 rounded-xl border border-line bg-surface p-3 text-[13px]">
          {result.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
          {momentum.tooSmall && momentum.smallestAmount != null && <li>With these settings, the momentum part can start once you add about {money(momentum.smallestAmount, ccy)} at once.</li>}
          {momentum.unavailable.length > 0 && <li>Momentum stocks left out: {momentum.unavailable.map((u) => `${u.name} (${u.reason})`).join(", ")}.</li>}
        </ul>
      )}

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
        <h2 className="text-[15px] font-semibold">Buy now</h2>
        {orders.length === 0 && <p className="mt-2 text-[13.5px] text-muted">Nothing can be bought with this amount.</p>}
        <dl className="mt-3 space-y-2.5">
          {fund && (
            <div className="flex items-baseline justify-between gap-3">
              <dt className="min-w-0">
                <div className="text-[14px] font-semibold">{fund.name}</div>
                <div className="text-[12px] text-muted">
                  {fund.id} · {shares(fund.shares)} shares at {localPrice(fund.price, fund.priceCurrency)}
                </div>
              </dt>
              <dd className="tabular text-[17px] font-bold">{money(fund.amount, ccy, 2)}</dd>
            </div>
          )}
          {stocks.length > 0 && (
            <div className="flex items-baseline justify-between gap-3">
              <dt>
                <div className="text-[14px] font-semibold">
                  {stocks.length} momentum {stocks.length === 1 ? "stock" : "stocks"} <span className="text-[12px] font-normal text-dim">· experimental</span>
                </div>
                <div className="text-[12px] text-muted">Listed below</div>
              </dt>
              <dd className="tabular text-[17px] font-bold">{money(bought, ccy, 2)}</dd>
            </div>
          )}
          {summary.unallocated >= 0.01 && (
            <div className="flex items-baseline justify-between gap-3 text-muted">
              <dt className="text-[13.5px]">Left over</dt>
              <dd className="tabular text-[14px]">{money(summary.unallocated, ccy, 2)}</dd>
            </div>
          )}
        </dl>
      </section>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
        <h2 className="text-[15px] font-semibold">Your portfolio afterwards</h2>
        <div className="mt-3 flex h-3 overflow-hidden rounded-full bg-surface-3" aria-hidden>
          {parts.map((p) => (
            <div key={p.label} style={{ width: `${(p.value / partTotal) * 100}%`, background: p.color }} />
          ))}
        </div>
        <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[13px]">
          {parts.map((p) => (
            <li key={p.label} className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-full" style={{ background: p.color }} />
              <span className="text-muted">{p.label}</span>
              <span className="tabular font-medium">
                {pct(p.value / partTotal, 1)} · {money(p.value, ccy)}
              </span>
            </li>
          ))}
        </ul>
        {summary.portfolioVol != null && (
          <p className="mt-3 text-[12.5px] text-muted">
            Over the past year this purchase would have moved by about {pct(summary.portfolioVol, 0)} a year, with a worst fall of {pct(Math.abs(summary.historicalMaxDrawdown ?? 0), 0)}. Bigger falls happen: the
            S&amp;P 500 fell 24% between month-ends in our 2012–2024 test.
          </p>
        )}
      </section>

      {(review.sell.length > 0 || review.note) && (
        <section className="rounded-[var(--radius-card)] border border-gold/40 bg-gold/10 p-4 text-[13px]">
          <h2 className="text-[15px] font-semibold">Review: consider selling</h2>
          <ul className="mt-2 space-y-1">
            {review.sell.map((s) => (
              <li key={s.id}>
                {s.name} ({s.id}): {s.reason.toLowerCase()}. Only relevant if you bought it for this plan.
              </li>
            ))}
            {review.note && <li>{review.note}</li>}
          </ul>
        </section>
      )}

      {stocks.length > 0 && (
        <section className="rounded-[var(--radius-card)] border border-line bg-surface">
          <div className="p-4 pb-2">
            <h2 className="text-[15px] font-semibold">Momentum stocks</h2>
            <p className="mt-1 text-[12.5px] text-muted">
              Chosen by fixed rules from {momentum.ranked} S&amp;P 500 companies ranked: the steadiest strong risers over a year, with more in larger companies.
            </p>
            {momentum.sinceReview && (
              <p className="mt-2 text-[13px]">
                The list uses prices to {dayName(momentum.reviewedAt!)}
                {momentum.recordedAt && ` and was written down on ${dayName(momentum.recordedAt)}`}. From that price date until now, these stocks returned{" "}
                <strong className={momentum.sinceReview.momentum < 0 ? "text-down" : "text-up"}>{pct(momentum.sinceReview.momentum, 1, true)}</strong> together, against{" "}
                <strong>{pct(momentum.sinceReview.sp500, 1, true)}</strong> for the S&amp;P 500.
                {topSector && ` ${pct(topSector.amount / bought, 0)} of this part is in ${topSector.sector}, so it can fall hard when that sector does.`}
              </p>
            )}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="border-y border-line text-left text-[11.5px] text-dim">
                  <th className="px-4 py-2 font-medium">Company</th>
                  <th className="hidden px-3 py-2 font-medium sm:table-cell">Sector</th>
                  <th className="px-3 py-2 text-right font-medium">Rank</th>
                  <th className="hidden px-3 py-2 text-right font-medium sm:table-cell">Shares</th>
                  <th className="px-4 py-2 text-right font-medium">Amount</th>
                </tr>
              </thead>
              <tbody>
                {stocks.map((o) => (
                  <tr key={o.id} className="border-b border-line/60 last:border-0">
                    <td className="px-4 py-2">
                      {o.hasPage ? (
                        <Link href={stockHref(o.id)} className="font-medium hover:text-accent hover:underline">
                          {o.name}
                        </Link>
                      ) : (
                        <span className="font-medium">{o.name}</span>
                      )}{" "}
                      <span className="text-[12px] text-dim">{o.id}</span>
                    </td>
                    <td className="hidden px-3 py-2 text-muted sm:table-cell">{o.sector}</td>
                    <td className="px-3 py-2 text-right tabular text-muted">{o.rank}</td>
                    <td className="hidden px-3 py-2 text-right tabular text-muted sm:table-cell">{shares(o.shares)}</td>
                    <td className="px-4 py-2 text-right tabular font-medium">{money(o.amount, ccy, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-[13px]">
        <h2 className="text-[15px] font-semibold">What to do next</h2>
        <ul className="mt-2 list-disc space-y-1 pl-4 text-muted">
          <li>Adding more later? Enter what you own, and the new money goes to whatever is furthest below target. You don&apos;t need to sell anything.</li>
          {momentum.asked > 0 && review.next && <li>The momentum list changes only twice a year. Next review: {monthName(review.next)}.</li>}
          <li>PieRadar never places orders. You place them yourself in Trading 212.</li>
        </ul>
      </section>

      <section className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 print:hidden">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name this plan"
          aria-label="Plan name"
          maxLength={80}
          className="h-10 min-w-0 flex-1 rounded-full border border-line bg-surface-2 px-4 text-[16px] outline-none focus:border-accent md:text-[14px]"
        />
        <button type="button" onClick={save} disabled={!name.trim()} className="h-10 rounded-full bg-accent px-4 text-[13.5px] font-semibold text-white disabled:opacity-50">
          Save
        </button>
        {saved && (
          <span className="flex items-center gap-1 text-[12.5px] text-up">
            <Check size={14} /> Saved as “{saved}”
          </span>
        )}
        {saveErr && <span className="text-[12.5px] text-down">{saveErr}</span>}
      </section>

      <EvidenceTable />
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-[12.5px] text-muted">
        <h2 className="mb-1.5 text-[13.5px] font-semibold text-fg">Limits and data</h2>
        <ul className="list-disc space-y-1 pl-4">
          {result.limitations.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </section>
      <Disclosure />
    </div>
  );
}

const shares = (n: number) => n.toLocaleString("en-GB", { maximumFractionDigits: n < 1 ? 4 : 2 });

function Btn({ onClick, icon, disabled, children }: { onClick: () => void; icon: React.ReactNode; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} className="flex h-9 items-center gap-1.5 rounded-full border border-line bg-surface-2 px-3 text-[12.5px] font-medium hover:border-line-strong disabled:opacity-50">
      {icon}
      {children}
    </button>
  );
}
