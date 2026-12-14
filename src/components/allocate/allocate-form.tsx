"use client";

import { useState } from "react";
import clsx from "clsx";
import { Loader2, Sparkles } from "lucide-react";
import { parseHoldings, parseMoney } from "@/lib/money-input";
import type { PlanParams } from "@/lib/research/plan";
import { EvidenceTable } from "./evidence-table";
import { Chip, CURRENCY_SYMBOL, Disclosure } from "./shared";

export type FormParams = PlanParams;

const CORES: { id: PlanParams["core"]; title: string; blurb: string }[] = [
  { id: "world", title: "World", blurb: "Thousands of companies in developed and emerging markets. Doesn't rely on one country." },
  { id: "sp500", title: "S&P 500", blurb: "About 500 large US companies. Did better than the world in recent years; that may not last." },
];

const MOMENTUM: { value: number; label: string }[] = [
  { value: 0, label: "None" },
  { value: 5, label: "5%" },
  { value: 10, label: "10%" },
  { value: 15, label: "15%" },
  { value: 20, label: "20%" },
];

export function AllocateForm({ busy, error, onSubmit }: { busy: boolean; error: string | null; onSubmit: (p: FormParams) => void }) {
  const [amount, setAmount] = useState("1000");
  const [currency, setCurrency] = useState<FormParams["currency"]>("GBP");
  const [core, setCore] = useState<PlanParams["core"]>("world");
  const [momentum, setMomentum] = useState(0);
  const [fractional, setFractional] = useState(true);
  const [existing, setExisting] = useState("");
  const [excludeTickers, setExcludeTickers] = useState("");

  const amountNum = parseMoney(amount) ?? 0;
  const existingParsed = parseHoldings(existing);
  const problems = [!(amountNum > 0) && "Enter an amount, e.g. 1000 or 1,000.50", existingParsed.error].filter(Boolean) as string[];

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (problems.length || busy) return;
        onSubmit({
          kind: "plan",
          amount: amountNum,
          currency,
          core,
          momentum,
          fractional,
          excludeTickers: excludeTickers.split(/[\s,]+/).filter(Boolean),
          existing: existingParsed.items,
        });
      }}
      className="mx-auto max-w-[720px] space-y-5"
    >
      <div>
        <h1 className="text-[26px] font-bold tracking-tight md:text-[32px]">Allocate</h1>
        <p className="mt-1 text-[14px] text-muted">
          Enter an amount and get a simple plan: a low-cost index fund, with an optional small part in momentum stocks.
        </p>
      </div>

      <section className="space-y-5 rounded-[var(--radius-card)] border border-line bg-surface p-4 md:p-5">
        <div>
          <label className="block text-[12.5px] font-medium text-muted" htmlFor="amount">
            New money to invest
          </label>
          <div className="mt-2 flex gap-2">
            <div className="relative flex-1">
              <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[22px] font-semibold text-dim">{CURRENCY_SYMBOL[currency]}</span>
              <input
                id="amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                className="h-14 w-full rounded-2xl border border-line bg-surface-2 pl-10 pr-4 text-[24px] font-bold tabular outline-none focus:border-accent"
              />
            </div>
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value as FormParams["currency"])}
              aria-label="Currency"
              className="h-14 rounded-2xl border border-line bg-surface-2 px-3 text-[15px] font-semibold outline-none focus:border-accent"
            >
              <option value="GBP">GBP</option>
              <option value="EUR">EUR</option>
              <option value="USD">USD</option>
            </select>
          </div>
        </div>

        <fieldset>
          <legend className="text-[12.5px] font-medium text-muted">Index fund</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {CORES.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setCore(c.id)}
                aria-pressed={core === c.id}
                className={clsx("rounded-2xl border p-3 text-left transition-colors", core === c.id ? "border-accent bg-accent-soft" : "border-line bg-surface-2 hover:border-line-strong")}
              >
                <div className={clsx("text-[14px] font-semibold", core === c.id && "text-accent")}>{c.title}</div>
                <div className="mt-1 text-[12px] leading-snug text-muted">{c.blurb}</div>
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="text-[12.5px] font-medium text-muted">Momentum stocks (experimental)</legend>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {MOMENTUM.map((m) => (
              <Chip key={m.value} active={momentum === m.value} onClick={() => setMomentum(m.value)}>
                {m.label}
              </Chip>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-muted">
            {momentum === 0
              ? "Everything goes into the index fund. The simplest choice, and the one with the strongest evidence."
              : `At most ${momentum}% of your total in 50 large US stocks that have risen most steadily over the past year. Its lead over the index in our test could be luck.`}
          </p>
        </fieldset>

        <label className="block text-[12.5px] font-medium text-muted">
          What you already own (optional)
          <textarea
            value={existing}
            onChange={(e) => setExisting(e.target.value)}
            rows={3}
            placeholder={"VWRP 3000\nAAPL 1200"}
            className="mt-2 w-full rounded-xl border border-line bg-surface-2 px-3 py-2 font-mono text-[16px] font-normal text-fg outline-none placeholder:text-dim focus:border-accent md:text-[14px]"
          />
          <span className="mt-1 block text-[12px] font-normal">One per line: ticker, then its value in {currency}. New money then goes to whatever is furthest below target.</span>
        </label>

        <div className="grid items-end gap-3 sm:grid-cols-2">
          <label className="block text-[12.5px] font-medium text-muted">
            Stocks to leave out (optional)
            <input
              value={excludeTickers}
              onChange={(e) => setExcludeTickers(e.target.value)}
              placeholder="TSLA, XOM"
              className="mt-2 h-10 w-full rounded-xl border border-line bg-surface-2 px-3 text-[16px] font-normal text-fg outline-none placeholder:text-dim focus:border-accent md:text-[14px]"
            />
          </label>
          <label className="flex min-h-10 items-center gap-2 text-[13px]">
            <input type="checkbox" checked={fractional} onChange={(e) => setFractional(e.target.checked)} className="h-4 w-4 accent-[var(--color-accent)]" />
            Allow fractional shares
          </label>
        </div>
      </section>

      {(problems.length > 0 || error) && (
        <ul role="alert" className="space-y-1 rounded-xl border border-down/40 bg-down-soft p-3 text-[13px]">
          {[...problems, ...(error ? [error] : [])].map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}

      <button
        type="submit"
        disabled={busy || problems.length > 0}
        className="flex h-12 w-full items-center justify-center gap-2 rounded-full bg-accent text-[15px] font-semibold text-white transition-transform active:scale-[0.99] disabled:opacity-50"
      >
        {busy ? <Loader2 size={17} className="animate-spin" /> : <Sparkles size={17} />}
        Make my plan
      </button>
      <EvidenceTable />
      <Disclosure />
    </form>
  );
}
