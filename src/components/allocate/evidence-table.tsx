import clsx from "clsx";
import Link from "next/link";
import { LONG_TEST } from "@/lib/research/evidence";

const signed = (x: number) => `${x > 0 ? "+" : x < 0 ? "−" : ""}${Math.abs(x * 100).toFixed(1)}`;

/** What the 2012–2024 test found, shown next to every plan. */
export function EvidenceTable({ link = true }: { link?: boolean }) {
  const { rows, momentumLead: lead, from, to } = LONG_TEST;
  return (
    <section className="rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <h2 className="text-[14px] font-semibold">Why an index fund first</h2>
      <p className="mt-1 max-w-[75ch] text-[12.5px] text-muted">
        We tested every strategy on US companies from {from} to {to}. Only momentum finished ahead of the S&amp;P 500, and not by enough to rule out luck: its likely
        lead ranges from {signed(lead.low)} to {signed(lead.high)} points a year.
      </p>
      <table className="mt-3 w-full text-[13px]">
        <thead>
          <tr className="border-b border-line text-left text-[11.5px] text-dim">
            <th className="py-1.5 pr-2 font-medium">Strategy</th>
            <th className="px-2 py-1.5 text-right font-medium">Per year</th>
            <th className="py-1.5 pl-2 text-right font-medium">Worst fall</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-line/60 last:border-0">
              <td className={clsx("py-1.5 pr-2", r.status === "retired" && "text-muted")}>
                {r.name}
                {r.status !== "index" && <span className="text-[11.5px] text-dim"> · {r.status === "retired" ? "retired" : "experimental"}</span>}
              </td>
              <td className={clsx("px-2 py-1.5 text-right tabular", r.status === "index" && "font-semibold")}>{(r.perYear * 100).toFixed(1)}%</td>
              <td className="py-1.5 pl-2 text-right tabular text-muted">{signed(r.worstFall)}%</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-[12px] text-dim">
        After trading costs, except for the index. Past results don&apos;t predict future ones.
        {link && (
          <>
            {" "}
            <Link href="/allocate/backtest" className="text-accent hover:underline">
              See the full evidence
            </Link>
          </>
        )}
      </p>
    </section>
  );
}
