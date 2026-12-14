"use client";

import { useMemo, useState } from "react";
import clsx from "clsx";
import Link from "next/link";
import { stockHref } from "@/lib/links";
import { Download, FileJson, Plus, Printer, RotateCcw, Save, AlertTriangle, Check } from "lucide-react";
import type { ResearchResult } from "@/lib/research/run";
import { validateEdits } from "@/lib/research/engine/allocate";
import { PositionCard } from "./position-card";
import { Disclosure, MODE_INFO, money, pct, Tag, type Mode } from "./shared";

type SleeveEdits = { amounts: Record<string, number>; removed: string[]; added: string[] };

const STATUS_TEXT = {
  fully_allocated: "Fully allocated",
  partially_allocated: "Partially allocated",
  no_qualifying_opportunities: "No qualifying opportunities",
} as const;

export function Report({
  runId,
  result,
  savedName,
  onNew,
}: {
  runId: string;
  result: ResearchResult;
  savedName: string | null;
  onNew: () => void;
}) {
  const ccy = result.baseCurrency;
  const [edits, setEdits] = useState<Record<string, SleeveEdits>>({});
  const [saveName, setSaveName] = useState(savedName ?? "");
  const [saved, setSaved] = useState<string | null>(savedName);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  const sleeves = useMemo(
    () =>
      result.sleeves.map((s) => {
        const e = edits[s.mode] ?? { amounts: {}, removed: [], added: [] };
        const rows = [
          ...s.positions.filter((p) => !e.removed.includes(p.id)).map((p) => ({ id: p.id, p, amount: e.amounts[p.id] ?? p.amountBase, manual: p.id in e.amounts })),
          ...e.added.filter((id) => !e.removed.includes(id)).map((id) => ({ id, p: null, amount: e.amounts[id] ?? 0, manual: true })),
        ];
        const total = rows.reduce((a, r) => a + r.amount, 0);
        const problems = validateEdits(
          rows.map((r) => ({ id: r.id, sector: result.candidates[r.id]?.sector ?? "Other", amountBase: r.amount })),
          s.budget,
          s.constraints,
        );
        return { s, e, rows, total, problems, edited: e.removed.length + e.added.length + Object.keys(e.amounts).length > 0 };
      }),
    [result, edits],
  );

  // Whole-portfolio figures, recomputed for edits.
  const all = sleeves.flatMap((x) => x.rows);
  const allocated = all.reduce((a, r) => a + r.amount, 0);
  const vol = useMemo(() => {
    if (!all.length || allocated <= 0) return null;
    const ids = result.covariance.ids;
    const w = all.map((r) => r.amount / allocated);
    let v = 0;
    all.forEach((a, i) =>
      all.forEach((b, j) => {
        const ia = ids.indexOf(a.id);
        const ib = ids.indexOf(b.id);
        if (ia >= 0 && ib >= 0) v += w[i] * w[j] * result.covariance.matrix[ia][ib];
      }),
    );
    return Math.sqrt(Math.max(v, 0));
  }, [all, allocated, result.covariance]);
  const expected = useMemo(() => {
    let n = 0;
    let c = 0;
    for (const r of all) {
      const sc = result.candidates[r.id]?.scen;
      if (sc?.available && sc.expectedReturn != null && allocated > 0) {
        n += (r.amount / allocated) * sc.expectedReturn;
        c += r.amount / allocated;
      }
    }
    return c > 0 ? { value: n / c, coverage: c } : null;
  }, [all, allocated, result.candidates]);
  const sectors = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of all) m.set(result.candidates[r.id]?.sector ?? "Other", (m.get(result.candidates[r.id]?.sector ?? "Other") ?? 0) + r.amount);
    return [...m].sort((a, b) => b[1] - a[1]);
  }, [all, result.candidates]);
  const anyEdits = sleeves.some((x) => x.edited);
  const budget = result.summary.budget;
  const unallocated = budget - allocated;

  const patch = (mode: Mode, fn: (e: SleeveEdits) => SleeveEdits) =>
    setEdits((prev) => ({ ...prev, [mode]: fn(prev[mode] ?? { amounts: {}, removed: [], added: [] }) }));

  const exportFile = (kind: "json" | "csv") => {
    const rows = sleeves.flatMap((x) =>
      x.rows.map((r) => {
        const c = result.candidates[r.id];
        return { strategy: MODE_INFO[x.s.mode].title, ticker: r.id, name: c?.name, market: c?.market, sector: c?.sector, amount: r.amount, weight: r.amount / budget, score: c?.scores[x.s.mode]?.score, expected12m: c?.scen?.expectedReturn };
      }),
    );
    const blob =
      kind === "json"
        ? new Blob([JSON.stringify({ runId, generatedAt: result.generatedAt, configVersion: result.configVersion, baseCurrency: ccy, positions: rows, edited: anyEdits, report: result }, null, 2)], { type: "application/json" })
        : new Blob(
            [
              ["strategy", "ticker", "name", "market", "sector", `amount_${ccy}`, "weight", "score", "expected_12m"].join(",") +
                "\n" +
                rows.map((r) => [r.strategy, r.ticker, `"${r.name ?? ""}"`, r.market, `"${r.sector}"`, r.amount.toFixed(2), r.weight.toFixed(4), r.score?.toFixed(1) ?? "", r.expected12m?.toFixed(4) ?? ""].join(",")).join("\n"),
            ],
            { type: "text/csv" },
          );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `pieradar-allocation-${result.generatedAt.slice(0, 10)}.${kind}`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const save = async () => {
    setSaveErr(null);
    const res = await fetch(`/api/research/runs/${runId}/save`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: saveName }) });
    if (res.ok) setSaved(saveName);
    else setSaveErr(((await res.json()) as { error?: string }).error ?? "Couldn't save");
  };

  return (
    <div className="space-y-5 print:space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[24px] font-bold tracking-tight md:text-[28px]">
            {result.sleeves.length > 1 ? "Combined" : MODE_INFO[result.sleeves[0].mode].title} allocation
          </h1>
          <p className="mt-1 text-[12.5px] text-muted">
            Researched {new Date(result.generatedAt).toLocaleString("en-GB")} · prices to {result.dataAsOf.latestClose} · live quotes {result.dataAsOf.quotesAt?.slice(11, 16) ?? "—"} UTC ·
            config {result.configVersion}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 print:hidden">
          <Btn onClick={() => exportFile("csv")} icon={<Download size={15} />}>CSV</Btn>
          <Btn onClick={() => exportFile("json")} icon={<FileJson size={15} />}>JSON</Btn>
          <Btn onClick={() => window.print()} icon={<Printer size={15} />}>Print / PDF</Btn>
          <Btn onClick={onNew} icon={<Plus size={15} />}>New</Btn>
        </div>
      </div>

      <p className="rounded-xl border border-gold/40 bg-gold/10 p-3 text-[13px]">
        <strong>Retired strategy.</strong> In the 2012–2024 test, Smart SIP, Smart Dip and High-Upside all returned less than the S&amp;P 500. This saved run is kept for
        reference only; make a new plan instead of buying from it.
      </p>
      <Disclosure />

      {/* Overview */}
      <section className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <Stat label="Amount" value={money(budget, ccy)} />
        <Stat label="Allocated" value={money(allocated, ccy)} sub={pct(allocated / budget, 0)} />
        <Stat label="Unallocated" value={money(Math.max(0, unallocated), ccy)} sub={unallocated < -0.005 ? "over budget" : undefined} tone={unallocated < -0.005 ? "down" : undefined} />
        <Stat label="Holdings" value={String(all.length)} sub={anyEdits ? "edited" : STATUS_TEXT[result.summary.status]} />
        <Stat label="Est. volatility" value={pct(vol, 1)} sub="a year, from 1y of prices" />
        <Stat label="Worst 1y fall" value={pct(result.summary.historicalMaxDrawdown, 1)} sub={anyEdits ? "engine's allocation" : "historical, not a forecast"} />
        <Stat
          label="Model expected return"
          value={pct(expected?.value, 1, true)}
          sub={expected ? `12m, assumption-based · covers ${pct(expected.coverage, 0)}` : "unavailable"}
        />
        <Stat label="Sectors" value={String(sectors.length)} />
      </section>

      {sectors.length > 0 && (
        <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
          <h2 className="mb-2 text-[14px] font-semibold">Sector distribution</h2>
          <div className="flex h-3 overflow-hidden rounded-full bg-surface-3">
            {sectors.map(([s, v], i) => (
              <div key={s} title={`${s}: ${pct(v / allocated)}`} style={{ width: `${(v / allocated) * 100}%`, background: `hsl(${(i * 47) % 360} 60% 55%)` }} />
            ))}
          </div>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
            {sectors.map(([s, v], i) => (
              <li key={s} className="flex items-center gap-1.5">
                <span className="h-2 w-2 rounded-full" style={{ background: `hsl(${(i * 47) % 360} 60% 55%)` }} />
                {s} <span className="tabular text-fg">{pct(v / allocated, 0)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Sleeves */}
      {sleeves.map(({ s, e, rows, total, problems, edited }) => {
        const addable = s.alternates.filter((id) => !rows.some((r) => r.id === id) && result.candidates[id]);
        return (
          <section key={s.mode} className="space-y-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-[18px] font-semibold">
                {MODE_INFO[s.mode].title} <span className="text-[13px] font-normal text-muted">· {money(total, ccy)} of {money(s.budget, ccy)}</span>
              </h2>
              {edited && (
                <button type="button" onClick={() => setEdits((p) => ({ ...p, [s.mode]: { amounts: {}, removed: [], added: [] } }))} className="flex items-center gap-1 text-[12.5px] text-accent print:hidden">
                  <RotateCcw size={13} /> Reset to engine allocation
                </button>
              )}
            </div>

            {s.budget - total > 0.01 * s.budget && (
              <div className="rounded-xl border border-line bg-surface p-3 text-[13px]">
                <div className="font-medium">{money(s.budget - total, ccy)} left unallocated</div>
                <ul className="mt-1 list-disc pl-4 text-muted">
                  {(edited ? ["Your edits changed the allocated total."] : s.outcome.reasons.length ? s.outcome.reasons : ["Not enough qualifying opportunities within the limits."]).map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
            )}
            {problems.length > 0 && (
              <div className="flex gap-2 rounded-xl border border-gold/40 bg-gold/10 p-3 text-[13px]">
                <AlertTriangle size={16} className="mt-0.5 shrink-0 text-gold" />
                <ul>
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
            {s.outcome.warnings.length > 0 && !edited && (
              <ul className="list-disc pl-5 text-[12.5px] text-muted">
                {s.outcome.warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            )}

            {rows.length === 0 && (
              <p className="rounded-xl border border-dashed border-line p-6 text-center text-[13.5px] text-muted">
                No stock met this strategy&apos;s requirements right now, so nothing was allocated. That&apos;s deliberate: standards aren&apos;t lowered to spend the budget.
              </p>
            )}

            <div className="space-y-3">
              {rows.map((r) => (
                <PositionCard
                  key={r.id}
                  mode={s.mode}
                  c={result.candidates[r.id]}
                  p={r.p}
                  amount={r.amount}
                  budget={s.budget}
                  baseCurrency={ccy}
                  manual={r.manual}
                  onAmount={(v) => patch(s.mode, (x) => ({ ...x, amounts: { ...x.amounts, [r.id]: v } }))}
                  onRemove={() => patch(s.mode, (x) => ({ ...x, removed: [...x.removed, r.id] }))}
                />
              ))}
            </div>

            {addable.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 print:hidden">
                <span className="text-[12.5px] text-muted">Add another qualifying stock:</span>
                {addable.slice(0, 8).map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => patch(s.mode, (x) => ({ ...x, added: [...x.added, id], removed: x.removed.filter((r) => r !== id) }))}
                    className="rounded-full bg-surface-2 px-3 py-1 text-[12.5px] hover:bg-surface-3"
                  >
                    + {result.candidates[id].name} <span className="text-dim">({Math.round(result.candidates[id].scores[s.mode]?.score ?? 0)})</span>
                  </button>
                ))}
              </div>
            )}
            {e.removed.length > 0 && (
              <p className="text-[12px] text-dim">
                Removed: {e.removed.map((id) => result.candidates[id]?.name ?? id).join(", ")}
              </p>
            )}
          </section>
        );
      })}

      {/* Save */}
      <section className="flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] border border-line bg-surface p-4 print:hidden">
        <Save size={16} className="text-muted" />
        <input
          value={saveName}
          onChange={(e) => setSaveName(e.target.value)}
          placeholder="Name this allocation to save it"
          maxLength={80}
          className="h-10 min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3 text-[16px] outline-none focus:border-accent md:text-[14px]"
        />
        <button type="button" onClick={save} disabled={!saveName.trim()} className="h-10 rounded-full bg-accent px-4 text-[13.5px] font-semibold text-white disabled:opacity-50">
          Save
        </button>
        {saved && (
          <span className="flex items-center gap-1 text-[12.5px] text-up">
            <Check size={14} /> Saved as “{saved}”{anyEdits && " (the engine's version; edits are kept in exports)"}
          </span>
        )}
        {saveErr && <span className="text-[12.5px] text-down">{saveErr}</span>}
      </section>

      {/* Screening & limitations */}
      <details className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-[13px]">
        <summary className="cursor-pointer font-semibold">
          Screening: {result.screened.filter((x) => x.status === "eligible").length} eligible of {result.screened.length} researched
        </summary>
        <ul className="mt-2 max-h-72 space-y-1 overflow-y-auto text-[12.5px]">
          {result.screened
            .filter((x) => x.status !== "eligible")
            .map((x) => (
              <li key={x.id} className="text-muted">
                <Link href={stockHref(x.id)} className="text-fg hover:text-accent hover:underline">
                  {x.name}
                </Link>{" "}
                ({x.id}) <Tag tone={x.status === "excluded" ? "neutral" : "warn"}>{x.status.replace("_", " ")}</Tag> {x.reasons.join("; ")}
              </li>
            ))}
        </ul>
      </details>
      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-[12.5px] text-muted">
        <h2 className="mb-1.5 text-[13.5px] font-semibold text-fg">Data limitations</h2>
        <ul className="list-disc space-y-1 pl-4">
          {result.limitations.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "down" }) {
  return (
    <div className="rounded-2xl border border-line bg-surface px-3 py-3">
      <div className="text-[11px] text-dim">{label}</div>
      <div className={clsx("mt-1 text-[17px] font-bold tabular", tone === "down" && "text-down")}>{value}</div>
      {sub && <div className="mt-0.5 text-[11px] text-dim">{sub}</div>}
    </div>
  );
}

function Btn({ onClick, icon, children }: { onClick: () => void; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex h-9 items-center gap-1.5 rounded-full border border-line bg-surface-2 px-3 text-[12.5px] font-medium hover:border-line-strong">
      {icon}
      {children}
    </button>
  );
}
