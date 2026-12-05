import { NextResponse, type NextRequest } from "next/server";
import { getStockQuote, resolveStockSymbol } from "@/lib/stock";

/** Live quote for one known stock (polled by the stock page). */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ symbol: string }> }) {
  const symbol = await resolveStockSymbol(safeDecode((await params).symbol));
  if (!symbol) return NextResponse.json({ error: "Unknown stock" }, { status: 404 });
  const quote = await getStockQuote(symbol).catch(() => null);
  return NextResponse.json({ symbol, quote }, { headers: { "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30" } });
}

/** Route params may arrive encoded or already decoded; a stray "%" must not crash the page. */
function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}
