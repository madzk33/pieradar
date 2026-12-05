import type { Metadata } from "next";
import Link from "next/link";
import { desc } from "drizzle-orm";
import { getDb, schema } from "@/lib/db/client";
import type { BacktestResult } from "@/lib/research/backtest";
import { BacktestReport } from "@/components/allocate/backtest-report";
import { CONFIG_VERSION } from "@/lib/research/engine/config";

export const metadata: Metadata = { title: "Back-test" };
export const dynamic = "force-dynamic";

export default async function Page() {
  const db = await getDb();
  const [latest] = await db.select().from(schema.researchBacktests).orderBy(desc(schema.researchBacktests.createdAt)).limit(1);
  if (!latest)
    return (
      <div className="mx-auto max-w-md py-20 text-center text-[14px] text-muted">
        No back-test has been run yet. Run <code className="rounded bg-surface-2 px-1.5 py-0.5">npm run research:backtest</code>, then reload.
        <div className="mt-4">
          <Link href="/allocate" className="text-accent hover:underline">
            Back to Allocate
          </Link>
        </div>
      </div>
    );
  return <BacktestReport result={latest.result as BacktestResult} createdAt={latest.createdAt.toISOString()} currentConfig={CONFIG_VERSION} />;
}
