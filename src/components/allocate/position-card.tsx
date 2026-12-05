"use client";

import { useState } from "react";
import clsx from "clsx";
import Link from "next/link";
import { stockHref } from "@/lib/links";
import { ChevronDown, ExternalLink, Trash2 } from "lucide-react";
import type { CandidateDetail, ReportPosition } from "@/lib/research/run";
import { FACTOR_LABELS } from "@/lib/research/engine/config";
import { InstrumentLogo } from "../instrument-logo";
import { localPrice, money, pct, Tag, type Mode } from "./shared";

const DIP_LABEL = { quality_dip: "Quality dip", deep_dip: "Deep dip", value_trap: "Value trap", not_a_dip: null } as const;

export function PositionCard({
  mode,
  c,
  p,
  amount,
  budget,
  baseCurrency,
  onAmount,
  onRemove,
  manual,
}: {
  mode: Mode;
  c: CandidateDetail;
  p: ReportPosition | null;
  amount: number;
  budget: number;
  baseCurrency: string;
  onAmount: (v: number) => void;
  onRemove: () => void;
  manual: boolean;
}) {
  const [open, setOpen] = useState(false);
  const score = c.scores[mode];
  const dip = c.dip ? DIP_LABEL[c.dip.class] : null;
  const s = c.scen;

  return (
    <article className="rounded-[var(--radius-card)] border border-line bg-surface">
      <div className="flex flex-wrap items-start gap-3 p-4">
        <InstrumentLogo ticker={c.local} domain={null} color={null} size={36} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <h3 className="text-[15px] font-semibold">
              <Link href={stockHref(c.id)} className="hover:text-accent hover:underline">
                {c.name}
              </Link>
            </h3>
            <span className="text-[12px] text-muted">
              {c.id} · {c.market} · {c.sector}
            </span>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            <Tag tone="accent" title="Opportunity score for this strategy (0–100, percentile-based)">
              Score {score?.score != null ? Math.round(score.score) : "—"}
            </Tag>
            <Tag tone={c.confidence === "High" ? "up" : c.confidence === "Medium" ? "neutral" : "warn"} title="How much of this strategy's evidence is backed by data">
              {c.confidence} evidence
            </Tag>
            <Tag tone={c.riskClass === "Lower" ? "up" : c.riskClass === "Moderate" ? "neutral" : "warn"}>{c.riskClass} risk</Tag>
            {dip && <Tag tone={c.dip?.class === "deep_dip" ? "warn" : "neutral"}>{dip}</Tag>}
            {c.val && <Tag>{c.val.label}</Tag>}
            {manual && <Tag tone="warn">Edited by you</Tag>}
          </div>
        </div>
        <div className="text-right">
          <div className="text-[13px] tabular">{localPrice(c.quote?.price ?? c.tech.lastClose, c.currency)}</div>
          <div className={clsx("text-[12px] font-medium tabular", (c.quote?.change ?? 0) >= 0 ? "text-up" : "text-down")}>{pct(c.quote?.change, 2, true)} today</div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 border-t border-line px-4 py-3 sm:grid-cols-[1.2fr_1fr_1fr_1fr]">
        <label className="text-[11.5px] text-dim">
          Allocation ({pct(amount / budget, 1)})
          <div className="mt-1 flex items-center gap-1">
            <input
              type="number"
              min={0}
              step="1"
              value={Math.round(amount * 100) / 100}
              onChange={(e) => onAmount(Math.max(0, Number(e.target.value) || 0))}
              className="h-9 w-full rounded-lg border border-line bg-surface-2 px-2 text-[15px] font-semibold tabular text-fg outline-none focus:border-accent"
              aria-label={`Amount for ${c.name}`}
            />
            <button type="button" onClick={onRemove} aria-label={`Remove ${c.name}`} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-dim hover:bg-down-soft hover:text-down">
              <Trash2 size={15} />
            </button>
          </div>
          {p && !manual && (
            <div className="mt-1 tabular text-[11px] text-dim">
              ≈ {p.shares < 1 ? p.shares.toFixed(4) : p.shares.toFixed(p.shares % 1 ? 2 : 0)} shares · {localPrice(p.amountLocal, c.currency)}
            </div>
          )}
        </label>
        {(["bear", "base", "bull"] as const).map((k) => (
          <div key={k} className="text-[11.5px] text-dim">
            {k === "bear" ? "Bear" : k === "base" ? "Base" : "Bull"} · 12m
            {s?.available && s[k] ? (
              <>
                <div className={clsx("mt-1 text-[15px] font-semibold tabular", s[k]!.return >= 0 ? "text-up" : "text-down")}>{pct(s[k]!.return, 0, true)}</div>
                <div className="tabular">{localPrice(s[k]!.price, c.currency)}</div>
              </>
            ) : (
              <div className="mt-1 text-[12px] text-muted">unavailable</div>
            )}
          </div>
        ))}
      </div>

      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex w-full items-center justify-between border-t border-line px-4 py-2.5 text-[13px] font-medium text-accent hover:bg-surface-2"
      >
        Research: why this stock, why this amount, risks &amp; sources
        <ChevronDown size={16} className={clsx("transition-transform", open && "rotate-180")} />
      </button>

      {open && (
        <div className="grid gap-4 border-t border-line p-4 text-[13px] md:grid-cols-2">
          {p && (
            <>
              <Block title="Why this stock?" items={p.whyStock} />
              <Block title="Why now?" items={p.whyNow} />
              <Block title={`Why ${money(amount, baseCurrency)}?`} items={manual ? ["You set this amount; the engine's sizing is shown in the original report."] : p.whyAmount} />
              <Block title="Risks & counterarguments" items={p.risks} tone="down" />
              <Block title="What would invalidate the case" items={p.invalidation} />
            </>
          )}
          {!p && <Block title="Added by you" items={["This stock qualified but wasn't selected by the allocator; its research is below."]} />}
          {s && (
            <Block
              title={s.available ? `Scenario assumptions (expected ${pct(s.expectedReturn, 1, true)})` : "Scenarios"}
              items={s.available ? s.assumptions : [s.reason ?? "Unavailable"]}
            />
          )}
          {score && (
            <div>
              <h4 className="mb-2 font-semibold">Score breakdown</h4>
              <ul className="space-y-1.5">
                {score.contributions.map((f) => (
                  <li key={f.factor} className="grid grid-cols-[1fr_auto] items-center gap-2 text-[12.5px]">
                    <span className="text-muted">
                      {FACTOR_LABELS[f.factor]} <span className="text-dim">· weight {f.weight}%</span>
                    </span>
                    <span className="tabular">{f.notYetAssessed ? <span className="text-dim">not yet assessed</span> : f.value == null ? <span className="text-dim">no data</span> : Math.round(f.value)}</span>
                    {f.value != null && (
                      <div className="col-span-2 h-1.5 rounded-full bg-surface-3">
                        <div className="h-full rounded-full bg-accent" style={{ width: `${f.value}%` }} />
                      </div>
                    )}
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-[11.5px] text-dim">Factors are percentile ranks among the eligible stocks; weights are configuration, not proven predictors.</p>
            </div>
          )}
          <div className="md:col-span-2">
            <h4 className="mb-2 font-semibold">Sources</h4>
            <ul className="space-y-2">
              {c.sources.map((src) => (
                <li key={src.url + src.title} className="rounded-lg bg-surface-2 p-2.5">
                  <a href={src.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-accent hover:underline">
                    {src.title} <ExternalLink size={12} />
                  </a>
                  <div className="text-[12px] text-dim">
                    {src.publisher}
                    {src.asOf && ` · ${src.asOf.slice(0, 10)}`}
                  </div>
                  <div className="text-[12.5px] text-muted">{src.finding}</div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </article>
  );
}

function Block({ title, items, tone }: { title: string; items: string[]; tone?: "down" }) {
  if (!items.length) return null;
  return (
    <div>
      <h4 className={clsx("mb-1.5 font-semibold", tone === "down" && "text-down")}>{title}</h4>
      <ul className="list-disc space-y-1 pl-4 text-muted marker:text-dim">
        {items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </div>
  );
}
