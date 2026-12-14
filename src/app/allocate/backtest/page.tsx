import type { Metadata } from "next";
import clsx from "clsx";
import Link from "next/link";
import { desc, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db/client";
import type { BacktestResult } from "@/lib/research/backtest";
import { BacktestReport } from "@/components/allocate/backtest-report";
import { TrackRecordView } from "@/components/allocate/track-record";
import { CONFIG_VERSION } from "@/lib/research/engine/config";
import { getMomentumRecord, getTrackRecord } from "@/lib/research/track-record";
import { EvidenceTable } from "@/components/allocate/evidence-table";

export const metadata: Metadata = { title: "Does it work?" };
export const dynamic = "force-dynamic";

const TESTS = [
  { id: "long", label: "2012–2024 test" },
  { id: "live", label: "Live record" },
  { id: "recent", label: "Recent back-test (retired strategies)" },
] as const;
/** The retired strategies' detailed runs and monthly picks are only kept on the machine that made them. */
const HOSTED = !!process.env.VERCEL;
const SHOWN = HOSTED ? TESTS.filter((t) => t.id !== "recent") : TESTS;
type Test = (typeof TESTS)[number]["id"];

export default async function Page({ searchParams }: { searchParams: Promise<{ test?: string | string[] }> }) {
  const asked = (await searchParams).test;
  const test: Test = SHOWN.find((t) => t.id === asked)?.id ?? "long";
  return (
    <div className="space-y-5">
      <h1 className="text-[26px] font-bold tracking-tight md:text-[30px]">Does it work?</h1>
      <nav aria-label="Evidence" className="flex flex-wrap gap-2">
        {SHOWN.map((t) => (
          <Link
            key={t.id}
            href={`/allocate/backtest?test=${t.id}`}
            aria-current={t.id === test ? "page" : undefined}
            className={clsx("rounded-full px-4 py-1.5 text-[13px] font-medium", t.id === test ? "bg-fg text-bg" : "bg-surface-2 text-muted hover:text-fg")}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {test === "long" && <EvidenceTable link={false} />}
      {test === "live" ? (
        <TrackRecordView record={HOSTED ? null : await getTrackRecord()} momentum={await getMomentumRecord()} />
      ) : HOSTED ? null : (
        <>
          <h2 className="text-[18px] font-semibold">Retired strategies in detail</h2>
          <SavedBacktest long={test === "long"} />
        </>
      )}
    </div>
  );
}

async function SavedBacktest({ long }: { long: boolean }) {
  const db = await getDb();
  const dataset = sql`coalesce(${schema.researchBacktests.params}->>'dataset', 'current')`;
  const [latest] = await db
    .select()
    .from(schema.researchBacktests)
    .where(sql`${dataset} = ${long ? "sp500-pit" : "current"}`)
    .orderBy(desc(schema.researchBacktests.createdAt))
    .limit(1);
  if (!latest)
    return (
      <p className="max-w-[75ch] rounded-xl border border-line bg-surface p-4 text-[13.5px] text-muted">
        This test hasn&apos;t been run yet. Stop the site, run{" "}
        <code className="rounded bg-surface-2 px-1.5 py-0.5">npm run research:{long ? "longtest" : "backtest"}</code>, then start it again.
        {long && " It needs SEC_CONTACT set in .env.local first."}
      </p>
    );
  return <BacktestReport key={latest.id} result={latest.result as BacktestResult} createdAt={latest.createdAt.toISOString()} currentConfig={CONFIG_VERSION} />;
}
