"use client";

import { useCallback, useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import type { ResearchResult } from "@/lib/research/run";
import type { PlanResult } from "@/lib/research/plan";
import { AllocateForm, type FormParams } from "./allocate-form";
import { RunProgress, type Stage } from "./run-progress";
import { Report } from "./report";
import { PlanReport } from "./plan-report";
import { SavedRuns } from "./saved-runs";

interface RunResponse {
  id: string;
  status: "running" | "done" | "error";
  stages: Stage[];
  params: FormParams;
  result: ResearchResult | PlanResult | null;
  error: string | null;
  savedName: string | null;
}

export function AllocateApp() {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const runId = sp.get("run");
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const { data: run } = useQuery({
    queryKey: ["research-run", runId],
    enabled: !!runId,
    queryFn: async () => {
      const res = await fetch(`/api/research/runs/${runId}`, { cache: "no-store" });
      if (!res.ok) throw new Error("Run not found");
      return (await res.json()) as RunResponse;
    },
    refetchInterval: (q) => (q.state.data?.status === "running" || !q.state.data ? 1000 : false),
  });

  const start = useCallback(
    async (p: FormParams) => {
      setStarting(true);
      setStartError(null);
      try {
        const res = await fetch("/api/research/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p) });
        const json = (await res.json()) as { id?: string; error?: string };
        if (!json.id) throw new Error(json.error ?? "Couldn't make the plan");
        router.push(`${pathname}?run=${json.id}`, { scroll: true });
      } catch (err) {
        setStartError((err as Error).message);
      } finally {
        setStarting(false);
      }
    },
    [pathname, router],
  );

  useEffect(() => {
    if (run?.status === "done") window.scrollTo({ top: 0 });
  }, [run?.status]);

  if (!runId) {
    return (
      <div className="space-y-8">
        <AllocateForm busy={starting} error={startError} onSubmit={start} />
        <SavedRuns />
      </div>
    );
  }
  if (!run || run.status === "running") return <RunProgress stages={run?.stages ?? []} error={null} />;
  if (run.status === "error" || !run.result)
    return (
      <div className="space-y-4">
        <RunProgress stages={run.stages} error={run.error ?? "Unknown error"} />
        <div className="text-center">
          <button type="button" onClick={() => router.push(pathname)} className="rounded-full bg-surface-3 px-4 py-2 text-[13.5px]">
            Back
          </button>
        </div>
      </div>
    );
  if ("kind" in run.result)
    return <PlanReport key={run.id} runId={run.id} result={run.result} savedName={run.savedName} busy={starting} error={startError} onRegenerate={() => start(run.params)} onNew={() => router.push(pathname)} />;
  return <Report key={run.id} runId={run.id} result={run.result} savedName={run.savedName} onNew={() => router.push(pathname)} />;
}
