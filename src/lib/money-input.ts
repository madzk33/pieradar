/**
 * An amount as people type it: 3000, 3,000, 3 000, £1,234.56, 1000,50 or
 * 1.234,56. Null when it isn't clearly one number (1.000 could be one or a
 * thousand), so a wrong amount is never guessed.
 */
export function parseMoney(text: string): number | null {
  const s = text.trim().replace(/^[£€$]\s*/, "").replace(/^\d{1,3}(?: \d{3})+(?=$|[.,]\d{1,2}$)/, (m) => m.replace(/ /g, ""));
  if (/^\d+(?:\.\d{1,2})?$/.test(s)) return Number(s);
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(s)) return Number(s.replace(/,/g, ""));
  if (/^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/.test(s)) return Number(s.replace(/\./g, "").replace(",", "."));
  return null;
}

/** Holdings typed one per line: ticker, then value. */
export function parseHoldings(text: string): { items: { id: string; value: number }[]; error?: string } {
  const items: { id: string; value: number }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([A-Za-z0-9.\-]{1,12})[\s,;:]+(.+)$/.exec(line);
    const value = m && parseMoney(m[2]);
    if (!m || value == null) return { items: [], error: `Couldn't read “${line}”. Use a ticker, then its value, e.g. AAPL 1200 or AAPL 1,200.50` };
    items.push({ id: m[1].toUpperCase(), value });
  }
  return { items };
}
