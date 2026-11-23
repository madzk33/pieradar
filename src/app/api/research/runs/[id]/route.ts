import { NextResponse } from "next/server";
import { getRun } from "@/lib/research/run";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const run = await getRun(id);
  if (!run) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(
    { id: run.id, status: run.status, stages: run.stages, params: run.params, result: run.status === "done" ? run.result : null, error: run.error, savedName: run.savedName, configVersion: run.configVersion },
    { headers: { "Cache-Control": "no-store" } },
  );
}
