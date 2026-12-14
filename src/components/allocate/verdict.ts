import type { Verdict } from "@/lib/research/engine/stats";

export const VERDICT_TEXT: Record<Verdict, { tone: "up" | "down" | "neutral"; label: string; text: string }> = {
  shown: { tone: "up", label: "Shown", text: "Beat holding every stock equally, by more than luck is likely to explain, even after allowing for the number of setups tried." },
  plausible: { tone: "neutral", label: "Plausible", text: "Probably ahead of holding every stock equally, but luck can't be ruled out." },
  "not shown": { tone: "neutral", label: "Not shown", text: "No reliable difference from holding every stock equally." },
  underperformed: { tone: "down", label: "Behind", text: "Probably worse than holding every stock equally." },
};
