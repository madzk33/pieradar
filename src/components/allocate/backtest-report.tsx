"use client";

import { useState } from "react";
import clsx from "clsx";
import Link from "next/link";
import { stockHref } from "@/lib/links";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { BacktestResult, SeriesStats } from "@/lib/research/backtest";
import { MODE_INFO, pct, type Mode } from "./shared";

const COLORS = ["#2e8cff", "#23c26b", "#f5b942", "#a66bff", "#8b94a3", "#ff7a45"];
const DIP_LABEL: Record<string, string> = { quality_dip: "Quality dips", deep_dip: "Deep dips", value_trap: "Value traps", not_a_dip: "Not a dip" };

function nav(s: SeriesStats) {
  let v = 1;
  return s.monthly.map((m) => ({ date: m.date, v: (v *= 1 + m.ret) - 1 }));
}

export function BacktestReport({ result, createdAt, currentConfig }: { result: BacktestResult; createdAt: string; currentConfig: string }) {
  const modes = Object.keys(result.modes) as Mode[];
  const [mode, setMode] = useState<Mode>(modes[0]);
  const r = result.modes[mode]!;
  const lines: SeriesStats[] = [r.asAllocated, r.equalWeightPicks, result.baselines.equalWeightUniverse, result.baselines.sp500, ...(result.baselines.world ? [result.baselines.world] : [])];
  const chart = lines[0].monthly.map((m, i) => Object.fromEntries([["date", m.date], ...lines.map((s, k) => [`s${k}`, nav(s)[i].v])]));
  const ex = r.halves ? [r.halves.engine[0] - r.halves.universe[0], r.halves.engine[1] - r.halves.universe[1]] : null;
  const ahead = r.fullyInvested.cagr > result.baselines.equalWeightUniverse.cagr;
  const consistent = ex ? ex[0] > 0 && ex[1] > 0 : false;
  const verdict = !ahead
    ? { tone: "down", text: "Behind the equal-weight universe over this window." }
    : !consistent
      ? { tone: "neutral", text: "Ahead overall, but not in both halves of the window: the result depends on one stretch, so it isn't reliable." }
      : r.random.percentileOfStrategy >= 0.9
        ? { tone: "up", text: "Ahead of the equal-weight universe in both halves of the window and ahead of most random portfolios." }
        : { tone: "neutral", text: "Ahead in both halves, but by a margin random portfolios often matched: a small edge that may be luck." };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-[26px] font-bold tracking-tight md:text-[30px]">Back-test</h1>
        <p className="mt-1 text-[13px] text-muted">
          The engine&apos;s rules applied month by month to point-in-time data, {result.window.start} → {result.window.end} ({result.window.months} months), config{" "}
          {result.configVersion}. Run {new Date(createdAt).toLocaleString("en-GB")}.
        </p>
      </div>

      {result.configVersion !== currentConfig && (
        <p className="rounded-xl border border-down/40 bg-down-soft p-3 text-[13px]">
          <strong>Out of date.</strong> This back-test used config {result.configVersion}; the engine is now on {currentConfig}. Re-run{" "}
          <code className="rounded bg-surface-2 px-1.5 py-0.5">npm run research:backtest</code> for current results.
        </p>
      )}

      <p className="rounded-xl border border-gold/40 bg-gold/10 p-3 text-[13px]">
        <strong>A sanity check, not proof.</strong> {result.window.months} months is a short window and the universe is today&apos;s survivors, which flatters
        stock-picking. Past results don&apos;t predict future returns.
      </p>

      <div className="flex gap-2">
        {modes.map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setMode(m)}
            className={clsx("rounded-full px-4 py-1.5 text-[13px] font-medium", m === mode ? "bg-fg text-bg" : "bg-surface-2 text-muted hover:text-fg")}
          >
            {MODE_INFO[m].title}
          </button>
        ))}
      </div>

      <section className={clsx("rounded-xl border p-3 text-[13.5px]", verdict.tone === "up" ? "border-up/40 bg-up-soft" : verdict.tone === "down" ? "border-down/40 bg-down-soft" : "border-line bg-surface")}>
        {verdict.text} Engine (fully invested) beat {pct(r.random.percentileOfStrategy, 0)} of {r.random.paths} random portfolios of the same size.
      </section>

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
        <h2 className="mb-2 text-[14px] font-semibold">Growth of 1 (cumulative return)</h2>
        <div className="h-[300px]">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chart} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid stroke="var(--color-line)" vertical={false} />
              <XAxis dataKey="date" tick={{ fill: "var(--color-dim)", fontSize: 11 }} tickFormatter={(d: string) => d.slice(0, 7)} minTickGap={40} />
              <YAxis orientation="right" tickFormatter={(v: number) => pct(v, 0)} tick={{ fill: "var(--color-dim)", fontSize: 11 }} width={48} />
              <Tooltip
                contentStyle={{ background: "var(--color-surface-2)", border: "1px solid var(--color-line-strong)", borderRadius: 12, fontSize: 12 }}
                formatter={(v, k) => [pct(Number(v), 1, true), lines[Number(String(k).slice(1))]?.label ?? ""]}
                labelFormatter={(d) => String(d)}
              />
              {lines.map((_, k) => (
                <Line key={k} type="monotone" dataKey={`s${k}`} stroke={COLORS[k]} strokeWidth={k === 0 ? 2.5 : 1.5} dot={false} isAnimationActive={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        </div>
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
          {lines.map((s, k) => (
            <li key={s.label} className="flex items-center gap-1.5">
              <span className="h-0.5 w-4 rounded" style={{ background: COLORS[k] }} />
              {s.label}
            </li>
          ))}
        </ul>
      </section>

      <section className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface">
        <table className="w-full min-w-[720px] text-[13px]">
          <thead>
            <tr className="border-b border-line text-left text-[11.5px] text-dim">
              {["Portfolio", "Total", "Per year", "Volatility", "Return / vol", "Worst fall", "Months beating S&P"].map((h) => (
                <th key={h} className="px-3 py-2 font-medium first:pl-4">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[r.asAllocated, r.fullyInvested, r.equalWeightPicks, r.inverseVolPicks, result.baselines.equalWeightUniverse, result.baselines.sp500, ...(result.baselines.world ? [result.baselines.world] : [])].map((s, i) => (
              <tr key={s.label} className={clsx("border-b border-line/60 last:border-0", i < 4 && "bg-accent-soft/30")}>
                <td className="px-3 py-2 pl-4">{s.label}</td>
                <td className={clsx("px-3 tabular", s.totalReturn >= 0 ? "text-up" : "text-down")}>{pct(s.totalReturn, 1, true)}</td>
                <td className="px-3 tabular">{pct(s.cagr, 1, true)}</td>
                <td className="px-3 tabular">{pct(s.vol, 1)}</td>
                <td className="px-3 tabular">{s.ratio == null ? "—" : s.ratio.toFixed(2)}</td>
                <td className="px-3 tabular text-down">{pct(s.maxDrawdown, 1)}</td>
                <td className="px-3 tabular">{s.beatBenchmarkMonths == null ? "—" : `${s.beatBenchmarkMonths} / ${s.monthly.length}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="px-4 py-2 text-[12px] text-dim">
          Avg {r.avgHoldings.toFixed(1)} holdings · {pct(r.avgInvested, 0)} invested · {pct(r.avgTurnover, 0)} turnover a month · {r.monthsWithoutPicks} months with no
          qualifying picks. Random portfolios (per year): 5th {pct(r.random.p5)}, median {pct(r.random.p50)}, 95th {pct(r.random.p95)}.
        </p>
      </section>

      {r.halves && ex && (
        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-[13px]">
            <h2 className="mb-2 text-[14px] font-semibold">Does it hold up in both halves?</h2>
            <table className="w-full">
              <thead>
                <tr className="text-left text-[11.5px] text-dim">
                  <th className="py-1 font-medium" />
                  <th className="py-1 font-medium">Before {r.halves.split.slice(0, 7)}</th>
                  <th className="py-1 font-medium">After</th>
                </tr>
              </thead>
              <tbody className="tabular">
                <tr>
                  <td className="py-1 text-muted">Engine, per year</td>
                  <td>{pct(r.halves.engine[0], 1, true)}</td>
                  <td>{pct(r.halves.engine[1], 1, true)}</td>
                </tr>
                <tr>
                  <td className="py-1 text-muted">Equal-weight universe</td>
                  <td>{pct(r.halves.universe[0], 1, true)}</td>
                  <td>{pct(r.halves.universe[1], 1, true)}</td>
                </tr>
                <tr className="font-semibold">
                  <td className="py-1">Difference</td>
                  <td className={ex[0] >= 0 ? "text-up" : "text-down"}>{pct(ex[0], 1, true)}</td>
                  <td className={ex[1] >= 0 ? "text-up" : "text-down"}>{pct(ex[1], 1, true)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-[13px]">
            <h2 className="mb-2 text-[14px] font-semibold">What it held</h2>
            <p className="text-[12px] text-muted">
              Sectors (avg weight): {r.sectorWeights.slice(0, 5).map((s) => `${s.sector} ${pct(s.weight, 0)}`).join(" · ")}
            </p>
            <ul className="mt-2 space-y-0.5 text-[12.5px]">
              {r.mostHeld.slice(0, 8).map((h) => (
                <li key={h.id} className="flex justify-between gap-2">
                  <span className="truncate">
                    <Link href={stockHref(h.id)} className="hover:text-accent hover:underline">
                      {h.name}
                    </Link>{" "}
                    <span className="text-dim">{h.id}</span>
                  </span>
                  <span className="tabular text-muted">
                    {pct(h.avgWeight, 1)} avg · {h.months}/{result.window.months} months
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
        <h2 className="text-[14px] font-semibold">Does the dip classifier separate good dips from bad ones?</h2>
        <p className="mt-0.5 text-[12px] text-muted">Forward returns of every eligible stock by its classification at the time, compared with the equal-weight universe.</p>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[560px] text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-[11.5px] text-dim">
                {["Class", "Obs. (3m)", "Avg 3m", "vs universe", "Beat universe", "Obs. (6m)", "Avg 6m", "vs universe", "Beat universe"].map((h, i) => (
                  <th key={i} className="px-2 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.dip.map((d) => (
                <tr key={d.class} className="border-b border-line/60 last:border-0">
                  <td className="px-2 py-2">{DIP_LABEL[d.class]}</td>
                  <td className="px-2 tabular">{d.n3m}</td>
                  <td className="px-2 tabular">{pct(d.avg3m, 1, true)}</td>
                  <td className={clsx("px-2 tabular", (d.excess3m ?? 0) >= 0 ? "text-up" : "text-down")}>{pct(d.excess3m, 1, true)}</td>
                  <td className="px-2 tabular">{pct(d.hit3m, 0)}</td>
                  <td className="px-2 tabular">{d.n6m}</td>
                  <td className="px-2 tabular">{pct(d.avg6m, 1, true)}</td>
                  <td className={clsx("px-2 tabular", (d.excess6m ?? 0) >= 0 ? "text-up" : "text-down")}>{pct(d.excess6m, 1, true)}</td>
                  <td className="px-2 tabular">{pct(d.hit6m, 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-[12px] text-dim">Observations overlap month to month (the same stock is counted at each rebalance), so they aren&apos;t independent.</p>
      </section>

      <section className="grid gap-4 md:grid-cols-2">
        <List title="Assumptions" items={result.assumptions} />
        <List title="Limitations" items={result.limitations} />
      </section>
    </div>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-[12.5px] text-muted">
      <h2 className="mb-1.5 text-[13.5px] font-semibold text-fg">{title}</h2>
      <ul className="list-disc space-y-1 pl-4">
        {items.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
    </div>
  );
}
