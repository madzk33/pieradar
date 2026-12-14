/**
 * POST: start a plan (returns its id immediately; the work continues
 * after the response). GET ?ids=a,b: the saved plans among those ids. There is
 * deliberately no way to list everyone's: see lib/saved-plans.ts.
 */
import { NextResponse, after } from "next/server";
import { and, desc, inArray, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/lib/db/client";
import type { ResearchResult } from "@/lib/research/run";
import { createPlan, executePlan, PlanParamsSchema, type PlanResult } from "@/lib/research/plan";
import { MAX_SAVED, PLAN_ID } from "@/lib/saved-plans";
import { clientKey, rateLimit } from "@/lib/research/rate-limit";

export const maxDuration = 300;

export async function POST(req: Request) {
  const limited = rateLimit(`research:${clientKey(req)}`, 12, 10 * 60_000);
  if (!limited.ok) return NextResponse.json({ error: `Too many runs, try again in ${limited.retryAfterS}s` }, { status: 429 });
  const parsed = PlanParamsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const id = await createPlan(parsed.data);
  after(() => executePlan(id, parsed.data));
  return NextResponse.json({ id });
}

export async function GET(req: Request) {
  const ids = (new URL(req.url).searchParams.get("ids") ?? "").split(",").filter((id) => PLAN_ID.test(id)).slice(0, MAX_SAVED);
  if (!ids.length) return NextResponse.json([]);
  const db = await getDb();
  const rows = await db
    .select()
    .from(schema.researchRuns)
    .where(and(inArray(schema.researchRuns.id, ids), isNotNull(schema.researchRuns.savedAt)))
    .orderBy(desc(schema.researchRuns.savedAt))
    .limit(MAX_SAVED);
  return NextResponse.json(
    rows.map((r) => {
      const res = r.result as ResearchResult | PlanResult | null;
      return { id: r.id, name: r.savedName, savedAt: r.savedAt, params: r.params, summary: res?.summary ?? null, generatedAt: res?.generatedAt ?? null };
    }),
    { headers: { "Cache-Control": "no-store" } },
  );
}
