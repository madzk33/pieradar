"use client";

import clsx from "clsx";
import type { ReactNode } from "react";

export type Mode = "sip" | "dip" | "upside";
export type RunMode = Mode | "combined";

/** Strategies from before the index-fund plan: still shown for saved runs and old tests, no longer offered. */
export const MODE_INFO: Record<RunMode, { title: string; short: string; blurb: string }> = {
  sip: { title: "Smart SIP", short: "SIP", blurb: "Long-term, diversified core: business quality, financial strength, consistency and sensible valuations." },
  dip: { title: "Smart Dip", short: "Dip", blurb: "Quality companies trading well below recent highs, without signs that the business itself is deteriorating." },
  upside: { title: "High-Upside", short: "Upside", blurb: "Companies with strong growth and room to grow into their valuation, judged against the downside." },
  combined: { title: "Combined", short: "Mix", blurb: "Split one amount across the three strategies in proportions you choose." },
};

export const MARKET_LABELS: Record<string, string> = {
  US: "United States",
  UK: "United Kingdom",
  DE: "Germany",
  FR: "France",
  NL: "Netherlands",
  ES: "Spain",
  CH: "Switzerland",
  CA: "Canada",
  BE: "Belgium",
  AT: "Austria",
  PT: "Portugal",
};

export const SECTORS = [
  "Communication Services",
  "Consumer Discretionary",
  "Consumer Staples",
  "Energy",
  "Financials",
  "Health Care",
  "Industrials",
  "Materials",
  "Real Estate",
  "Technology",
  "Utilities",
];

export const CURRENCY_SYMBOL: Record<string, string> = { GBP: "£", EUR: "€", USD: "$" };

export function money(v: number | null | undefined, ccy: string, digits = 0): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return Intl.NumberFormat("en-GB", { style: "currency", currency: ccy, maximumFractionDigits: digits, minimumFractionDigits: digits }).format(v);
}

export function localPrice(v: number | null | undefined, ccy: string): string {
  if (v == null) return "—";
  if (ccy === "GBp" || ccy === "GBX") return `${v.toLocaleString("en-GB", { maximumFractionDigits: 2 })}p`;
  try {
    return Intl.NumberFormat("en-GB", { style: "currency", currency: ccy, maximumFractionDigits: 2 }).format(v);
  } catch {
    return `${v.toFixed(2)} ${ccy}`;
  }
}

export const pct = (x: number | null | undefined, d = 1, sign = false) =>
  x == null || !Number.isFinite(x) ? "—" : `${sign && x > 0 ? "+" : ""}${(x * 100).toFixed(d)}%`;

export function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={clsx("rounded-full px-3 py-1.5 text-[12.5px] font-medium transition-colors", active ? "bg-fg text-bg" : "bg-surface-2 text-muted hover:text-fg")}
    >
      {children}
    </button>
  );
}

export function Tag({ tone = "neutral", children, title }: { tone?: "neutral" | "up" | "down" | "warn" | "accent"; children: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={clsx(
        "inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium",
        tone === "up" && "bg-up-soft text-up",
        tone === "down" && "bg-down-soft text-down",
        tone === "warn" && "bg-gold/15 text-gold",
        tone === "accent" && "bg-accent-soft text-accent",
        tone === "neutral" && "bg-surface-3 text-muted",
      )}
    >
      {children}
    </span>
  );
}

export function Disclosure() {
  return (
    <p className="rounded-xl border border-line bg-surface px-3 py-2 text-[12px] text-muted">
      <strong className="text-fg">General research, not personal advice.</strong> PieRadar produces a model allocation from public market data for you to
      review. It doesn&apos;t know your full circumstances, isn&apos;t regulated advice, and never places orders. Prices can fall as well as rise.
    </p>
  );
}
