"use client";

import { useState } from "react";
import clsx from "clsx";
import Link from "next/link";
import { stockHref } from "@/lib/links";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { BacktestResult, SeriesStats } from "@/lib/research/backtest";
import { MODE_INFO, pct, type Mode } from "./shared";
import { VERDICT_TEXT } from "./verdict";
import { FACTOR_LABELS } from "@/lib/research/engine/config";
import type { FactorEvidence, ScenarioCheck } from "@/lib/research/backtest";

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
  const long = result.dataset?.id === "sp500-pit";
  const verdict = r.evidence
    ? VERDICT_TEXT[r.evidence.verdict]
    : !ahead
    ? { tone: "down", text: "Behind the equal-weight universe over this window." }
    : !consistent
      ? { tone: "neutral", text: "Ahead overall, but not in both halves of the window: the result depends on one stretch, so it isn't reliable." }
      : r.random.percentileOfStrategy >= 0.9
        ? { tone: "up", text: "Ahead of the equal-weight universe in both halves of the window and ahead of most random portfolios." }
        : { tone: "neutral", text: "Ahead in both halves, but by a margin random portfolios often matched: a small edge that may be luck." };

  return (
    <div className="space-y-5">
      <div>
        <p className="mt-1 text-[13px] text-muted">
          The engine&apos;s rules applied month by month to point-in-time data, {result.window.start} → {result.window.end} ({result.window.months} months), config{" "}
          {result.configVersion}. Run {new Date(createdAt).toLocaleString("en-GB")}.
        </p>
      </div>

      {result.configVersion !== currentConfig && (
        <p className="rounded-xl border border-down/40 bg-down-soft p-3 text-[13px]">
          <strong>Out of date.</strong> This back-test used config {result.configVersion}; the engine is now on {currentConfig}. Re-run{" "}
          <code className="rounded bg-surface-2 px-1.5 py-0.5">npm run research:{long ? "longtest" : "backtest"}</code> for current results.
        </p>
      )}

      <p className="rounded-xl border border-gold/40 bg-gold/10 p-3 text-[13px]">
        {long ? (
          <>
            <strong>The fairest historical test here.</strong> It uses the stocks that were in the S&amp;P 500 at the time, and the rules weren&apos;t tuned on these
            years. {result.dataset?.avgMissing != null && `On average ${Math.round(result.dataset.avgMissing)} members a month are missing because no free data exists for them, mostly companies later taken over or delisted. `}
            {result.holdout && result.holdout.ruleSetsRun > 1 && `${result.holdout.ruleSetsRun} different rule sets have now been run on it, so it is no longer untouched. `}
            US stocks only.
          </>
        ) : (
          <>
            <strong>A sanity check, not proof.</strong> {result.window.months} months is a short window and the universe is today&apos;s survivors, which flatters
            stock-picking.
          </>
        )}{" "}
        Past results don&apos;t predict future returns.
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
        {r.evidence?.vsUniverse && (
          <dl className="mt-3 grid gap-x-6 gap-y-2 text-[12.5px] sm:grid-cols-3">
            <div>
              <dt className="text-muted">Lead over every stock equally, per year</dt>
              <dd className="tabular">
                {pct(r.evidence.vsUniverse.annual, 1, true)} <span className="text-dim">(90% range {pct(r.evidence.vsUniverse.lo, 1, true)} to {pct(r.evidence.vsUniverse.hi, 1, true)})</span>
              </dd>
            </div>
            {r.evidence.vsSp500 && (
              <div>
                <dt className="text-muted">Lead over the S&amp;P 500, per year</dt>
                <dd className="tabular">
                  {pct(r.evidence.vsSp500.annual, 1, true)} <span className="text-dim">(90% range {pct(r.evidence.vsSp500.lo, 1, true)} to {pct(r.evidence.vsSp500.hi, 1, true)})</span>
                </dd>
              </div>
            )}
            <div>
              <dt className="text-muted">Confidence after allowing for {r.evidence.trials} setups tried</dt>
              <dd className="tabular">
                {pct(r.evidence.deflatedSharpe, 0)} <span className="text-dim">(95% needed)</span>
              </dd>
            </div>
          </dl>
        )}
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

      {result.variants && <WeightSets result={result} mode={mode} />}
      {result.factorEvidence && <FactorEvidenceSection result={result} />}
      {result.scenarioCheck && <ScenarioCheckSection check={result.scenarioCheck} live={result.scenarioModel ?? "v2"} />}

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

function WeightSets({ result, mode }: { result: BacktestResult; mode: Mode }) {
  const live = result.variants.find((v) => v.id === result.liveVariant);
  const liveWeights = Object.entries(live?.weights[mode] ?? {}).sort((a, b) => (b[1] ?? 0) - (a[1] ?? 0));
  return (
    <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h2 className="text-[14px] font-semibold">How were the {MODE_INFO[mode].title} weights chosen?</h2>
      <p className="mt-0.5 text-[12px] text-muted">
        Each weight set runs through the same months, rules and costs. Rule fixed in advance: a new set replaces v1.0 only if it beats v1.0 in both halves of
        the window and beats most random portfolios.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[620px] text-[13px]">
          <thead>
            <tr className="border-b border-line text-left text-[11.5px] text-dim">
              <th className="px-2 py-2 font-medium">Weight set</th>
              <th className="px-2 py-2 text-right font-medium">Return / yr</th>
              <th className="px-2 py-2 text-right font-medium">Return / risk</th>
              <th className="px-2 py-2 text-right font-medium">1st half</th>
              <th className="px-2 py-2 text-right font-medium">2nd half</th>
              <th className="px-2 py-2 text-right font-medium">Beats random</th>
              <th className="px-2 py-2 text-right font-medium">Turnover / mo</th>
            </tr>
          </thead>
          <tbody>
            {result.variants.map((v) => {
              const r = v.modes[mode];
              if (!r) return null;
              return (
                <tr key={v.id} className={clsx("border-b border-line/60 last:border-0", v.id === result.liveVariant && "bg-accent-soft")}>
                  <td className="px-2 py-2">
                    <div className="font-medium">
                      {v.label}
                      {v.id === result.liveVariant && <span className="ml-1.5 text-[11px] font-semibold text-accent">LIVE</span>}
                    </div>
                    <div className="text-[11.5px] text-muted">{v.description}</div>
                  </td>
                  <td className="px-2 text-right tabular">{pct(r.fullyInvested.cagr, 1, true)}</td>
                  <td className="px-2 text-right tabular">{r.fullyInvested.ratio?.toFixed(2) ?? "—"}</td>
                  <td className={clsx("px-2 text-right tabular", r.halves.engine[0] >= r.halves.universe[0] ? "text-up" : "text-down")}>{pct(r.halves.engine[0], 1, true)}</td>
                  <td className={clsx("px-2 text-right tabular", r.halves.engine[1] >= r.halves.universe[1] ? "text-up" : "text-down")}>{pct(r.halves.engine[1], 1, true)}</td>
                  <td className="px-2 text-right tabular">{pct(r.random.percentileOfStrategy, 0)}</td>
                  <td className="px-2 text-right tabular">{pct(r.avgTurnover, 0)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-1 text-[11.5px] text-dim">Halves are green when ahead of the equal-weight universe in that half.</p>
      {liveWeights.length > 0 && (
        <div className="mt-4">
          <h3 className="text-[13px] font-semibold">Live weights</h3>
          <div className="mt-2 space-y-1.5">
            {liveWeights.map(([k, w]) => (
              <div key={k} className="grid grid-cols-[150px_1fr_44px] items-center gap-2 text-[12.5px]">
                <span className="text-muted">{FACTOR_LABELS[k as keyof typeof FACTOR_LABELS] ?? k}</span>
                <div className="h-2 rounded-full bg-surface-3">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${((w ?? 0) / 35) * 100}%` }} />
                </div>
                <span className="text-right tabular">{(w ?? 0).toFixed(0)}%</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function FactorEvidenceSection({ result }: { result: BacktestResult }) {
  const long = result.priceFactorEvidence;
  return (
    <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h2 className="text-[14px] font-semibold">Which factors actually predicted returns?</h2>
      <p className="mt-0.5 text-[12px] text-muted">
        Each month: the rank correlation (IC) between a factor&apos;s scores and the next month&apos;s returns across eligible stocks. Factors that work in
        practice average roughly 0.02–0.05. A t-statistic around 2 or more suggests it isn&apos;t just noise.
      </p>
      <EvidenceTable rows={result.factorEvidence} title={`Inside the strategy window (${result.window.months} months, all factors)`} show3m />
      {long && (
        <EvidenceTable
          rows={long.rows}
          title={`Price-only factors, longer record: ${long.from.slice(0, 7)} → ${long.to.slice(0, 7)} (${long.rows[0]?.months ?? 0} months, ${long.stocks} stocks)`}
        />
      )}
      <p className="mt-2 text-[11.5px] text-dim">
        {result.dataset?.id === "sp500-pit"
          ? "Uses the stocks that were in the S&P 500 at the time. Most companies later taken over or delisted are still missing."
          : "Uses today's large companies only (survivorship bias): stocks that later shrank or failed are missing, which tends to flatter high-volatility and high-momentum stocks over long periods."}
      </p>
    </section>
  );
}

function EvidenceTable({ rows, title, show3m = false }: { rows: FactorEvidence[]; title: string; show3m?: boolean }) {
  return (
    <div className="mt-3">
      <h3 className="text-[12.5px] font-semibold">{title}</h3>
      <div className="mt-1 overflow-x-auto">
        <table className="w-full min-w-[520px] text-[13px]">
          <thead>
            <tr className="border-b border-line text-left text-[11.5px] text-dim">
              <th className="px-2 py-2 font-medium">Factor</th>
              <th className="px-2 py-2 text-right font-medium">Avg IC (1m)</th>
              <th className="px-2 py-2 text-right font-medium">t-stat</th>
              <th className="px-2 py-2 text-right font-medium">Months positive</th>
              {show3m && <th className="px-2 py-2 text-right font-medium">Avg IC (3m)</th>}
              <th className="px-2 py-2 font-medium">Reading</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => {
              const t = f.tStat ?? 0;
              const reading = t >= 2 ? "Strong evidence" : t >= 1 ? "Weak positive" : t <= -1 ? "Worked against" : "No clear signal";
              return (
                <tr key={f.factor} className="border-b border-line/60 last:border-0">
                  <td className="px-2 py-1.5">{f.label}</td>
                  <td className={clsx("px-2 text-right tabular", (f.meanIc ?? 0) >= 0 ? "text-up" : "text-down")}>{f.meanIc == null ? "—" : f.meanIc.toFixed(3)}</td>
                  <td className="px-2 text-right tabular">{f.tStat == null ? "—" : f.tStat.toFixed(2)}</td>
                  <td className="px-2 text-right tabular">{pct(f.hitRate, 0)}</td>
                  {show3m && <td className="px-2 text-right tabular">{f.meanIc3m == null ? "—" : f.meanIc3m.toFixed(3)}</td>}
                  <td className={clsx("px-2 text-[12px]", t >= 2 ? "text-up" : t <= -1 ? "text-down" : "text-muted")}>{reading}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ScenarioCheckSection({ check, live }: { check: ScenarioCheck; live: "v1" | "v2" }) {
  const v2 = check.models.find((m) => m.id === "v2");
  const gap = v2?.avgExpected != null && v2.avgRealised != null ? v2.avgRealised - v2.avgExpected : null;
  const off = (x: number | null, target: number | undefined) => x != null && target != null && Math.abs(x - target) > 0.05;
  const models = check.models.filter((m) => m.observations > 0);
  return (
    <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h2 className="text-[14px] font-semibold">Does the scenario model hold up?</h2>
      <p className="mt-0.5 text-[12px] text-muted">
        At each month-end from {check.from.slice(0, 7)} to {check.to.slice(0, 7)}, every eligible stock&apos;s scenarios were built from what was known then and
        compared with its actual 12-month return ({check.observations.toLocaleString()} stock-months). v2.0 claims about 10% of outcomes land below bear and 10%
        above bull.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[640px] text-[13px]">
          <thead>
            <tr className="border-b border-line text-left text-[11.5px] text-dim">
              <th className="px-2 py-2 font-medium">Model</th>
              <th className="px-2 py-2 text-right font-medium">Below bear</th>
              <th className="px-2 py-2 text-right font-medium">Inside</th>
              <th className="px-2 py-2 text-right font-medium">Above bull</th>
              <th className="px-2 py-2 text-right font-medium">Ranking IC</th>
              <th className="px-2 py-2 text-right font-medium">t-stat</th>
              <th className="px-2 py-2 text-right font-medium">Avg expected</th>
              <th className="px-2 py-2 text-right font-medium">Avg actual</th>
            </tr>
          </thead>
          <tbody>
            {models.map((m) => (
              <tr key={m.id} className="border-b border-line/60 last:border-0">
                <td className="px-2 py-2">
                  <div>
                    {m.label}
                    {m.id === live && <span className="ml-1.5 text-[11px] font-semibold text-accent">LIVE</span>}
                  </div>
                  <div className="text-[11.5px] text-dim">
                    {m.description} {m.months !== check.months && `(${m.months} months)`}
                  </div>
                </td>
                <td className={clsx("px-2 text-right tabular", off(m.below, m.target?.below) && "text-down")}>{pct(m.below, 0)}</td>
                <td className={clsx("px-2 text-right tabular", off(m.inside, m.target?.inside) && "text-down")}>{pct(m.inside, 0)}</td>
                <td className={clsx("px-2 text-right tabular", off(m.above, m.target?.above) && "text-down")}>{pct(m.above, 0)}</td>
                <td className="px-2 text-right tabular">{m.meanIc == null ? "—" : m.meanIc.toFixed(3)}</td>
                <td className="px-2 text-right tabular">{m.tStat == null ? "—" : m.tStat.toFixed(2)}</td>
                <td className="px-2 text-right tabular">{pct(m.avgExpected, 1, true)}</td>
                <td className="px-2 text-right tabular">{pct(m.avgRealised, 1, true)}</td>
              </tr>
            ))}
            <tr className="text-dim">
              <td className="px-2 py-2 text-[12px]">Reference: rank by volatility alone</td>
              <td colSpan={3} />
              <td className="px-2 text-right tabular">{check.volatilityIc.meanIc == null ? "—" : check.volatilityIc.meanIc.toFixed(3)}</td>
              <td className="px-2 text-right tabular">{check.volatilityIc.tStat == null ? "—" : check.volatilityIc.tStat.toFixed(2)}</td>
              <td colSpan={2} />
            </tr>
          </tbody>
        </table>
      </div>
      <ul className="mt-2 space-y-1 text-[11.5px] text-dim">
        <li>
          Ranking IC: monthly rank correlation of expected return with the 12-month outcome. Outcomes overlap (11 of 12 months shared), so the t-statistic is the
          worst-case one (plain t ÷ √12).
        </li>
        <li>
          Range width {check.liveWidth}× volatility was set from this check (the width that holds 80% of outcomes here is{" "}
          {check.fittedWidth == null ? "—" : `${check.fittedWidth.toFixed(2)}×`}), so the v2.0 range figures are in-sample; the walk-forward row is the
          out-of-sample check, on few months so far.
        </li>
        <li>
          {check.months} decision months whose outcomes span only about {Math.max(1, Math.round((check.months + 12) / 12))} years of market moves
          {gap != null && Math.abs(gap) >= 0.03 && `; on average outcomes came in ${pct(Math.abs(gap), 1)} ${gap > 0 ? "above" : "below"} v2.0's expectation`}.
          Market-wide moves aren&apos;t forecast. Today&apos;s large companies only (survivorship bias).
        </li>
      </ul>
    </section>
  );
}
