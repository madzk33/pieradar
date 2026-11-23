/**
 * POST: start a research run (returns its id immediately; the work continues
 * after the response). GET: list saved runs.
 */
import { NextResponse, after } from "next/server";
import { desc, isNotNull } from "drizzle-orm";
import { getDb, schema } from "@/lib/db/client";
import { createRun, executeRun, ResearchParamsSchema, type ResearchResult } from "@/lib/research/run";
import { clientKey, rateLimit } from "@/lib/research/rate-limit";

export const maxDuration = 300;

export async function POST(req: Request) {
  const limited = rateLimit(`research:${clientKey(req)}`, 12, 10 * 60_000);
  if (!limited.ok) return NextResponse.json({ error: `Too many runs, try again in ${limited.retryAfterS}s` }, { status: 429 });
  const parsed = ResearchParamsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400 });
  const id = await createRun(parsed.data);
  after(() => executeRun(id, parsed.data));
  return NextResponse.json({ id });
}

export async function GET() {
  const db = await getDb();
  const rows = await db
    .select()
    .from(schema.researchRuns)
    .where(isNotNull(schema.researchRuns.savedAt))
    .orderBy(desc(schema.researchRuns.savedAt))
    .limit(50);
  return NextResponse.json(
    rows.map((r) => {
      const res = r.result as ResearchResult | null;
      return { id: r.id, name: r.savedName, savedAt: r.savedAt, params: r.params, summary: res?.summary ?? null, generatedAt: res?.generatedAt ?? null };
    }),
  );
}
