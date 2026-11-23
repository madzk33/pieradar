"use client";

import { useState } from "react";
import Link from "next/link";
import { useQueries, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import type { ResearchResult } from "@/lib/research/run";
import { MODE_INFO, money, pct, type RunMode } from "./shared";

interface SavedRun {
  id: string;
  name: string;
  savedAt: string;
  params: { amount: number; currency: string; mode: RunMode };
  summary: ResearchResult["summary"] | null;
}

/** Saved allocations, with side-by-side comparison of any two. */
export function SavedRuns() {
  const { data } = useQuery({ queryKey: ["saved-runs"], queryFn: async () => (await (await fetch("/api/research/runs")).json()) as SavedRun[] });
  const [picked, setPicked] = useState<string[]>([]);
  const details = useQueries({
    queries: picked.map((id) => ({
      queryKey: ["research-run", id],
      queryFn: async () => (await (await fetch(`/api/research/runs/${id}`)).json()) as { result: ResearchResult; savedName: string },
    })),
  });
  if (!data?.length) return null;
  const loaded = details.map((d) => d.data).filter(Boolean) as { result: ResearchResult; savedName: string }[];

  return (
    <section className="mx-auto max-w-[720px] space-y-3">
      <h2 className="text-[17px] font-semibold">Saved allocations</h2>
      <ul className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface">
        {data.map((r) => (
          <li key={r.id} className="flex items-center gap-3 border-b border-line px-4 py-3 last:border-0">
            <input
              type="checkbox"
              aria-label={`Compare ${r.name}`}
              checked={picked.includes(r.id)}
              onChange={() => setPicked((p) => (p.includes(r.id) ? p.filter((x) => x !== r.id) : [...p, r.id].slice(-2)))}
              className="h-4 w-4 accent-[var(--color-accent)]"
            />
            <Link href={`/allocate?run=${r.id}`} className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium">{r.name}</div>
              <div className="text-[12px] text-muted">
                {MODE_INFO[r.params.mode].title} · {money(r.params.amount, r.params.currency)} · {new Date(r.savedAt).toLocaleDateString("en-GB")}
              </div>
            </Link>
            {r.summary && <span className="tabular text-[12.5px] text-muted">{r.summary.holdings} holdings · {pct(r.summary.allocated / r.summary.budget, 0)} invested</span>}
          </li>
        ))}
      </ul>
      <p className="text-[12px] text-dim">Tick two to compare them side by side.</p>

      {loaded.length === 2 && (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface">
          <table className="w-full min-w-[460px] text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-[12px] text-dim">
                <th className="px-4 py-2 font-medium" />
                {loaded.map((l) => (
                  <th key={l.savedName} className="px-4 py-2 font-semibold text-fg">
                    {l.savedName}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {(
                [
                  ["Amount", (r: ResearchResult) => money(r.summary.budget, r.baseCurrency)],
                  ["Allocated", (r: ResearchResult) => `${money(r.summary.allocated, r.baseCurrency)} (${pct(r.summary.allocated / r.summary.budget, 0)})`],
                  ["Holdings", (r: ResearchResult) => String(r.summary.holdings)],
                  ["Est. volatility", (r: ResearchResult) => pct(r.summary.portfolioVol)],
                  ["Worst 1y fall (historical)", (r: ResearchResult) => pct(r.summary.historicalMaxDrawdown)],
                  ["Model expected 12m return", (r: ResearchResult) => pct(r.summary.expectedReturn?.value, 1, true)],
                  ["Largest sector", (r: ResearchResult) => (r.summary.sectors[0] ? `${r.summary.sectors[0].sector} ${pct(r.summary.sectors[0].amount / Math.max(r.summary.allocated, 1), 0)}` : "—")],
                  [
                    "Top holdings",
                    (r: ResearchResult) =>
                      r.sleeves
                        .flatMap((s) => s.positions)
                        .sort((a, b) => b.amountBase - a.amountBase)
                        .slice(0, 5)
                        .map((p) => r.candidates[p.id]?.local ?? p.id)
                        .join(", "),
                  ],
                ] as [string, (r: ResearchResult) => string][]
              ).map(([label, f]) => (
                <tr key={label} className="border-b border-line/60 last:border-0">
                  <th className="px-4 py-2 text-left font-medium text-muted">{label}</th>
                  {loaded.map((l, i) => (
                    <td key={i} className={clsx("px-4 py-2 tabular")}>
                      {f(l.result)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
