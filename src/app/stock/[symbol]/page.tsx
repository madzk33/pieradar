import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { StockDetailView } from "@/components/stock-detail";
import { getStockPage } from "@/lib/stock";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ symbol: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const symbol = safeDecode((await params).symbol);
  return { title: symbol };
}

export default async function StockPage({ params }: Props) {
  const data = await getStockPage(safeDecode((await params).symbol));
  if (!data) notFound();
  return <StockDetailView initial={data} />;
}

/** Route params may arrive encoded or already decoded; a stray "%" must not crash the page. */
function safeDecode(v: string): string {
  try {
    return decodeURIComponent(v);
  } catch {
    return v;
  }
}
