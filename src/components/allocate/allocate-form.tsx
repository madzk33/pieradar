"use client";

import { useState } from "react";
import clsx from "clsx";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, Loader2, Sparkles } from "lucide-react";
import { Chip, CURRENCY_SYMBOL, Disclosure, MARKET_LABELS, MODE_INFO, SECTORS, type RunMode } from "./shared";

export interface FormParams {
  amount: number;
  currency: "GBP" | "EUR" | "USD";
  mode: RunMode;
  split?: { sip: number; dip: number; upside: number };
  horizonYears: 1 | 3 | 5 | 10;
  risk: "low" | "medium" | "high";
  markets: string[];
  excludeSectors: string[];
  preferSectors: string[];
  excludeTickers: string[];
  maxHoldings?: number;
  maxPosition?: number;
  fractional: boolean;
  existing: { id: string; value: number }[];
}

const ALL_MARKETS = Object.keys(MARKET_LABELS);

function parseExisting(text: string): { items: { id: string; value: number }[]; error?: string } {
  const items: { id: string; value: number }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([A-Za-z0-9.\-]{1,12})[\s,;:]+([0-9]+(?:[.,][0-9]+)?)$/.exec(line);
    if (!m) return { items: [], error: `Couldn't read “${line}”. Use: TICKER VALUE (e.g. AAPL 1200)` };
    items.push({ id: m[1].toUpperCase(), value: Number(m[2].replace(",", ".")) });
  }
  return { items };
}

export function AllocateForm({ busy, error, onSubmit }: { busy: boolean; error: string | null; onSubmit: (p: FormParams) => void }) {
  const [amount, setAmount] = useState("10000");
  const [currency, setCurrency] = useState<FormParams["currency"]>("GBP");
  const [mode, setMode] = useState<RunMode>("sip");
  const [split, setSplit] = useState({ sip: 50, dip: 30, upside: 20 });
  const [more, setMore] = useState(false);
  const [horizon, setHorizon] = useState<FormParams["horizonYears"]>(3);
  const [risk, setRisk] = useState<FormParams["risk"]>("medium");
  const [markets, setMarkets] = useState<string[]>(ALL_MARKETS);
  const [excludeSectors, setExcludeSectors] = useState<string[]>([]);
  const [preferSectors, setPreferSectors] = useState<string[]>([]);
  const [excludeTickers, setExcludeTickers] = useState("");
  const [maxHoldings, setMaxHoldings] = useState("");
  const [maxPosition, setMaxPosition] = useState("");
  const [fractional, setFractional] = useState(true);
  const [existing, setExisting] = useState("");

  const splitTotal = split.sip + split.dip + split.upside;
  const amountNum = Number(amount.replace(/[, ]/g, ""));
  const existingParsed = parseExisting(existing);
  const problems = [
    !(amountNum > 0) && "Enter an amount greater than zero",
    mode === "combined" && Math.abs(splitTotal - 100) > 0.01 && `Strategy split adds up to ${splitTotal}%, it must be 100%`,
    markets.length === 0 && "Choose at least one market",
    existingParsed.error,
  ].filter(Boolean) as string[];

  const toggle = (list: string[], set: (v: string[]) => void, v: string) => set(list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (problems.length || busy) return;
        onSubmit({
          amount: amountNum,
          currency,
          mode,
          split: mode === "combined" ? split : undefined,
          horizonYears: horizon,
          risk,
          markets,
          excludeSectors,
          preferSectors,
          excludeTickers: excludeTickers.split(/[\s,]+/).filter(Boolean),
          maxHoldings: maxHoldings ? Number(maxHoldings) : undefined,
          maxPosition: maxPosition ? Number(maxPosition) / 100 : undefined,
          fractional,
          existing: existingParsed.items,
        });
      }}
      className="mx-auto max-w-[720px] space-y-5"
    >
      <div>
        <h1 className="text-[26px] font-bold tracking-tight md:text-[32px]">Allocate</h1>
        <p className="mt-1 text-[14px] text-muted">
          Enter an amount and pick a strategy. PieRadar screens {"~360"} large companies on Trading 212&apos;s markets using real prices and
          financials, then proposes how to split the money, and explains every choice.{" "}
          <a href="/allocate/backtest" className="text-accent hover:underline">
            How has it done historically?
          </a>
        </p>
      </div>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 md:p-5">
        <label className="block text-[12.5px] font-medium text-muted" htmlFor="amount">
          Amount to invest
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

        <div className="mt-5 grid grid-cols-2 gap-2 md:grid-cols-4">
          {(Object.keys(MODE_INFO) as RunMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              aria-pressed={mode === m}
              className={clsx(
                "rounded-2xl border p-3 text-left transition-colors",
                mode === m ? "border-accent bg-accent-soft" : "border-line bg-surface-2 hover:border-line-strong",
              )}
            >
              <div className={clsx("text-[14px] font-semibold", mode === m && "text-accent")}>{MODE_INFO[m].title}</div>
              <div className="mt-1 text-[11.5px] leading-snug text-muted">{MODE_INFO[m].blurb}</div>
            </button>
          ))}
        </div>

        {mode === "combined" && (
          <div className="mt-4 rounded-2xl bg-surface-2 p-3">
            <div className="mb-2 flex items-center justify-between text-[12.5px]">
              <span className="text-muted">Split between strategies</span>
              <span className={clsx("font-semibold tabular", Math.abs(splitTotal - 100) > 0.01 ? "text-down" : "text-up")}>{splitTotal}%</span>
            </div>
            <div className="grid grid-cols-3 gap-2">
              {(["sip", "dip", "upside"] as const).map((k) => (
                <label key={k} className="text-[12px] text-muted">
                  {MODE_INFO[k].title}
                  <div className="mt-1 flex items-center gap-1">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={split[k]}
                      onChange={(e) => setSplit({ ...split, [k]: Math.max(0, Math.min(100, Number(e.target.value) || 0)) })}
                      className="h-10 w-full rounded-xl border border-line bg-surface px-2 text-[16px] tabular outline-none focus:border-accent md:text-[14px]"
                    />
                    <span>%</span>
                  </div>
                  {amountNum > 0 && <div className="mt-1 tabular text-dim">≈ {CURRENCY_SYMBOL[currency]}{Math.round((amountNum * split[k]) / 100).toLocaleString()}</div>}
                </label>
              ))}
            </div>
          </div>
        )}

        <button type="button" onClick={() => setMore((m) => !m)} className="mt-4 flex items-center gap-1 text-[13px] font-medium text-accent" aria-expanded={more}>
          Preferences <ChevronDown size={15} className={clsx("transition-transform", more && "rotate-180")} />
          <span className="font-normal text-dim">(optional: risk, markets, sectors, limits, existing holdings)</span>
        </button>

        <AnimatePresence initial={false}>
          {more && (
            <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
              <div className="space-y-4 pt-4">
                <Row label="Risk tolerance">
                  {(["low", "medium", "high"] as const).map((r) => (
                    <Chip key={r} active={risk === r} onClick={() => setRisk(r)}>
                      {r[0].toUpperCase() + r.slice(1)}
                    </Chip>
                  ))}
                  <span className="text-[11.5px] text-dim">
                    {risk === "low" ? "≤10% per holding, calmer stocks, no deep dips" : risk === "high" ? "≤20% per holding, volatile stocks allowed" : "≤15% per holding"}
                  </span>
                </Row>
                <Row label="Investment horizon">
                  {([1, 3, 5, 10] as const).map((h) => (
                    <Chip key={h} active={horizon === h} onClick={() => setHorizon(h)}>
                      {h} yr{h > 1 ? "s" : ""}
                    </Chip>
                  ))}
                </Row>
                <Row label="Markets">
                  {ALL_MARKETS.map((m) => (
                    <Chip key={m} active={markets.includes(m)} onClick={() => toggle(markets, setMarkets, m)}>
                      {MARKET_LABELS[m]}
                    </Chip>
                  ))}
                </Row>
                <Row label="Exclude sectors">
                  {SECTORS.map((s) => (
                    <Chip key={s} active={excludeSectors.includes(s)} onClick={() => toggle(excludeSectors, setExcludeSectors, s)}>
                      {s}
                    </Chip>
                  ))}
                </Row>
                <Row label="Prefer sectors (small score tilt)">
                  {SECTORS.map((s) => (
                    <Chip key={s} active={preferSectors.includes(s)} onClick={() => toggle(preferSectors, setPreferSectors, s)}>
                      {s}
                    </Chip>
                  ))}
                </Row>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field label="Exclude tickers" value={excludeTickers} onChange={setExcludeTickers} placeholder="TSLA, BP." />
                  <Field label="Max holdings" value={maxHoldings} onChange={setMaxHoldings} placeholder="default" type="number" />
                  <Field label="Max per holding (%)" value={maxPosition} onChange={setMaxPosition} placeholder="from risk" type="number" />
                </div>
                <label className="flex items-center gap-2 text-[13px]">
                  <input type="checkbox" checked={fractional} onChange={(e) => setFractional(e.target.checked)} className="h-4 w-4 accent-[var(--color-accent)]" />
                  Allow fractional shares <span className="text-dim">(off = whole shares only; leftovers stay uninvested)</span>
                </label>
                <label className="block text-[12.5px] text-muted">
                  Existing holdings (counted toward sector limits), one per line: TICKER VALUE in {currency}
                  <textarea
                    value={existing}
                    onChange={(e) => setExisting(e.target.value)}
                    rows={3}
                    placeholder={"AAPL 1200\nVUSA.L 3000"}
                    className="mt-1 w-full rounded-xl border border-line bg-surface-2 px-3 py-2 font-mono text-[14px] outline-none focus:border-accent"
                  />
                </label>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {(problems.length > 0 || error) && (
        <ul className="space-y-1 rounded-xl border border-down/40 bg-down-soft p-3 text-[13px]">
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
        Research &amp; allocate
      </button>
      <Disclosure />
    </form>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-[12px] font-medium uppercase tracking-wide text-dim">{label}</div>
      <div className="flex flex-wrap items-center gap-1.5">{children}</div>
    </div>
  );
}

function Field({ label, value, onChange, placeholder, type = "text" }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string }) {
  return (
    <label className="block text-[12.5px] text-muted">
      {label}
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="mt-1 h-10 w-full rounded-xl border border-line bg-surface-2 px-3 text-[16px] text-fg outline-none placeholder:text-dim focus:border-accent md:text-[14px]"
      />
    </label>
  );
}
