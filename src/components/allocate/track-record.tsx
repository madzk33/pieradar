import clsx from "clsx";
import { MIN_PERIODS, type MomentumRecord, type TrackRecord } from "@/lib/research/track-record";
import { VERDICT_TEXT } from "./verdict";

const NAMES = { sip: "Smart SIP", dip: "Smart Dip", upside: "High-Upside" } as const;
const MODES = ["sip", "dip", "upside"] as const;
const pct = (x: number) => `${x > 0 ? "+" : ""}${(x * 100).toFixed(1)}%`;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const MOMENTUM_VERDICT: Record<NonNullable<MomentumRecord["verdict"]>, string> = {
  shown: "Beat the S&P 500 by more than luck is likely to explain.",
  plausible: "Probably ahead of the S&P 500, but luck can't be ruled out.",
  "not shown": "No reliable difference from the S&P 500.",
  underperformed: "Probably worse than the S&P 500.",
};

function MomentumView({ record: r }: { record: MomentumRecord }) {
  return (
    <section className="space-y-3">
      <h2 className="text-[18px] font-semibold">Momentum</h2>
      <p className="max-w-[75ch] text-[13px] text-muted">
        The momentum list is written down before anyone knows how it turns out, then compared with the S&amp;P 500. Its rules are frozen, so this can&apos;t be tuned to
        fit the past. It is the strongest evidence here, but it takes time.
      </p>
      <p className="rounded-xl border border-line bg-surface p-3 text-[13.5px]">
        {!r.recordedAt
          ? "No list recorded yet."
          : `Recording since ${day(r.recordedAt)}. ${r.finished} of ${MIN_PERIODS} full months needed before a verdict.${r.total ? "" : " The first returns appear after two market closes."}`}
      </p>
      {r.recordedAt && r.before && (
        <p className="max-w-[75ch] text-[13px] text-muted">
          The first list uses prices to {day(r.before.from)}. From then until it was written down it returned {pct(r.before.momentum)}, against {pct(r.before.sp500)} for
          the S&amp;P 500. That isn&apos;t counted here in either direction.
        </p>
      )}
      {r.total && (
        <div className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="border-b border-line text-left text-[11.5px] text-dim">
                {["Month", "Momentum", "S&P 500"].map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {r.months.map((m) => (
                <tr key={m.month} className="border-b border-line/60">
                  <td className="px-3 py-2">
                    {m.month} {!m.complete && <span className="text-dim">part month</span>}
                  </td>
                  <ReturnCell v={m.momentum} />
                  <ReturnCell v={m.sp500} />
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="px-3 py-2">Total</td>
                <ReturnCell v={r.total.momentum} />
                <ReturnCell v={r.total.sp500} />
              </tr>
            </tbody>
          </table>
        </div>
      )}
      {r.verdict && <p className="text-[13.5px]">{MOMENTUM_VERDICT[r.verdict]}</p>}
    </section>
  );
}

export function TrackRecordView({ record, momentum }: { record: TrackRecord | null; momentum: MomentumRecord }) {
  if (!record) return <MomentumView record={momentum} />;
  const { snapshots, periods, total, finished, verdicts } = record;
  const last = snapshots.at(-1);
  return (
    <div className="space-y-5">
      <MomentumView record={momentum} />
      <h2 className="pt-2 text-[18px] font-semibold">Retired strategies</h2>
      <p className="max-w-[75ch] text-[13px] text-muted">
        Still recorded, so the decision to retire them can be checked. Once a month, each strategy&apos;s picks are written down before anyone knows how they turn out, then compared with holding every eligible stock
        equally.
      </p>
      {!last ? (
        <p className="rounded-xl border border-line bg-surface p-4 text-[13.5px]">
          Nothing recorded yet. The first picks are saved automatically a minute or two after the local site starts.
        </p>
      ) : (
        <>
          <p className="rounded-xl border border-line bg-surface p-3 text-[13.5px]">
            Recording since {day(snapshots[0].recordedAt)}. {finished} of {MIN_PERIODS} finished months needed before a verdict; changing the rules restarts the
            count.{!total && " The first returns appear after two market closes."}
          </p>
          {total && (
            <section className="overflow-x-auto rounded-[var(--radius-card)] border border-line bg-surface">
              <table className="w-full min-w-[640px] text-[13px]">
                <thead>
                  <tr className="border-b border-line text-left text-[11.5px] text-dim">
                    {["Picks from", ...MODES.map((m) => NAMES[m]), "Every stock equally", "S&P 500"].map((h) => (
                      <th key={h} className="px-3 py-2 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {periods.map((p) => (
                    <tr key={p.month} className="border-b border-line/60">
                      <td className="px-3 py-2">
                        {p.month} <span className="text-dim">{p.complete ? "" : `to ${day(p.to)}`}</span>
                      </td>
                      {MODES.map((m) => (
                        <ReturnCell key={m} v={p.modes[m]} />
                      ))}
                      <ReturnCell v={p.universe} />
                      <ReturnCell v={p.sp500} />
                    </tr>
                  ))}
                  <tr className="font-semibold">
                    <td className="px-3 py-2">Total</td>
                    {MODES.map((m) => (
                      <ReturnCell key={m} v={total.modes[m]} />
                    ))}
                    <ReturnCell v={total.universe} />
                    <ReturnCell v={total.sp500} />
                  </tr>
                </tbody>
              </table>
            </section>
          )}
          {verdicts && (
            <ul className="space-y-1 text-[13.5px]">
              {MODES.map((m) => (
                <li key={m}>
                  <strong>{NAMES[m]}:</strong> {VERDICT_TEXT[verdicts[m]].text}
                </li>
              ))}
            </ul>
          )}
          <section className="grid gap-4 md:grid-cols-3">
            {MODES.map((m) => (
              <div key={m} className="rounded-[var(--radius-card)] border border-line bg-surface p-4 text-[12.5px]">
                <h2 className="mb-2 text-[14px] font-semibold">
                  {NAMES[m]} picks, {last.month}
                </h2>
                {last.picks[m].length ? (
                  <ul className="space-y-0.5">
                    {last.picks[m].map((p) => (
                      <li key={p.id} className="flex justify-between gap-2">
                        <span className="truncate">{p.name}</span>
                        <span className="tabular text-muted">{(p.weight * 100).toFixed(1)}%</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted">Nothing qualified, so this strategy holds cash.</p>
                )}
              </div>
            ))}
          </section>
          <p className="text-[12px] text-dim">
            Bought at the first close after the day they were recorded; costs of 0.20% per trade are included for the strategies and the every-stock
            comparison, not for the index. Returns are in each stock&apos;s own currency. Picks are recorded only while the site runs: a missed month extends the
            previous one.
          </p>
        </>
      )}
    </div>
  );
}

function ReturnCell({ v }: { v: number }) {
  return <td className={clsx("px-3 py-2 tabular", v >= 0 ? "text-up" : "text-down")}>{pct(v)}</td>;
}
