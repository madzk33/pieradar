"use client";

import { Check, Loader2 } from "lucide-react";

export interface Stage {
  key: string;
  label: string;
  startedAt: string;
  finishedAt?: string;
  detail?: string;
}

/** Shows exactly the stages the server has recorded — nothing simulated. */
export function RunProgress({ stages, error }: { stages: Stage[]; error: string | null }) {
  return (
    <div className="mx-auto max-w-[620px]">
      <h2 className="text-[20px] font-semibold">Making your plan…</h2>
      <p className="mt-1 text-[13px] text-muted">The first plan of the day refreshes prices and can take a minute; later ones reuse them.</p>
      <ol className="mt-5 space-y-2">
        {stages.length === 0 && (
          <li className="flex items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2.5 text-[13.5px] text-muted">
            <Loader2 size={16} className="animate-spin text-accent" /> Starting…
          </li>
        )}
        {stages.map((s) => {
          const done = !!s.finishedAt;
          const secs = done ? (Date.parse(s.finishedAt!) - Date.parse(s.startedAt)) / 1000 : null;
          return (
            <li key={s.key} className="flex items-start gap-3 rounded-xl border border-line bg-surface px-3 py-2.5">
              {done ? <Check size={16} className="mt-0.5 text-up" /> : <Loader2 size={16} className="mt-0.5 animate-spin text-accent" />}
              <div className="min-w-0 flex-1">
                <div className="flex justify-between gap-2 text-[13.5px]">
                  <span className={done ? "text-fg" : "font-medium text-fg"}>{s.label}</span>
                  {secs != null && <span className="tabular text-[12px] text-dim">{secs < 0.1 ? "<0.1" : secs.toFixed(1)}s</span>}
                </div>
                {s.detail && <div className="mt-0.5 text-[12px] text-muted">{s.detail}</div>}
              </div>
            </li>
          );
        })}
      </ol>
      {error && <p className="mt-4 rounded-xl border border-down/40 bg-down-soft p-3 text-[13px]">Couldn&apos;t make the plan: {error}</p>}
    </div>
  );
}
