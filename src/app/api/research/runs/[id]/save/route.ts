import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/lib/db/client";

const Body = z.object({ name: z.string().trim().min(1).max(80) });

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Give the allocation a name" }, { status: 400 });
  const db = await getDb();
  const updated = await db
    .update(schema.researchRuns)
    .set({ savedName: parsed.data.name, savedAt: new Date() })
    .where(eq(schema.researchRuns.id, id))
    .returning({ id: schema.researchRuns.id });
  if (!updated.length) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
