/**
 * S&P 500 changes newer than the last row of the membership file, from
 * Wikipedia's change log. The file is updated only now and then, so a live
 * review would otherwise rank an old member list. The back-test doesn't use this.
 */
export interface MemberChange {
  date: string;
  added: string | null;
  removed: string | null;
}
type Row = { date: string; symbols: string[] };

const cells = (html: string) =>
  [...html.matchAll(/<tr[\s\S]*?<\/tr>/g)].map(([r]) =>
    [...r.matchAll(/<t[dh][\s\S]*?<\/t[dh]>/g)].map(([c]) =>
      c
        .replace(/<[^>]+>/g, "")
        .replace(/&#160;|&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .trim(),
    ),
  );
const ticker = (s: string | undefined) => (/^[A-Z]{1,5}(?:[.-][A-Z])?$/.test(s ?? "") ? s!.replace(".", "-") : null);

/** Rows of "Effective date | added ticker | name | removed ticker | name | reason", oldest first. */
export function parseChanges(html: string): MemberChange[] {
  const table = html.match(/<table[\s\S]*?<\/table>/g)?.find((t) => /Effective Date/i.test(t));
  if (!table) throw new Error("S&P 500 change log: table not found");
  return cells(table)
    .flatMap((c) => {
      const t = Date.parse(`${c[0]} UTC`);
      const [added, removed] = [ticker(c[1]), ticker(c[3])];
      return c.length >= 5 && Number.isFinite(t) && (added || removed) ? [{ date: new Date(t).toISOString().slice(0, 10), added, removed }] : [];
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Tickers in the first table of the "List of S&P 500 companies" page. */
export function parseCurrentMembers(html: string): string[] {
  const table = html.match(/<table[\s\S]*?<\/table>/)?.[0] ?? "";
  return cells(table).flatMap((c) => (c.length > 6 && ticker(c[0]) ? [ticker(c[0])!] : []));
}

/** The membership file with every later change added as a new row. */
export function withRecentChanges(rows: Row[], changes: MemberChange[]): Row[] {
  const out = [...rows];
  for (const c of changes) {
    const last = out[out.length - 1];
    // Changes on the file's last day are already in it.
    if (c.date <= rows[rows.length - 1].date) continue;
    const set = new Set(last.symbols);
    if (c.removed) set.delete(c.removed);
    if (c.added) set.add(c.added);
    const next = { date: c.date, symbols: [...set] };
    if (last.date === c.date) out[out.length - 1] = next;
    else out.push(next);
  }
  return out;
}

/** Names on only one of the two lists: the updated file's newest row, and the current member list. Renamed tickers show up here too. */
export function disagreement(rows: Row[], current: string[]): string[] {
  const a = new Set(rows[rows.length - 1].symbols);
  const b = new Set(current);
  return [...[...a].filter((s) => !b.has(s)), ...[...b].filter((s) => !a.has(s))].sort();
}

async function page(title: string): Promise<string> {
  const res = await fetch(`https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(title)}&prop=text&format=json&formatversion=2`, {
    headers: { "User-Agent": "research-script/1.0" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`Wikipedia (${title}): HTTP ${res.status}`);
  return ((await res.json()) as { parse: { text: string } }).parse.text;
}

/** More differing tickers than this means one of the sources is wrong or out of date. */
const MAX_DISAGREEMENT = 6;

export async function bringUpToDate(rows: Row[], log: (msg: string) => void): Promise<Row[]> {
  const fileEnd = rows[rows.length - 1].date;
  const changes = parseChanges(await page("Historical components of the S&P 500"));
  const current = parseCurrentMembers(await page("List of S&P 500 companies"));
  const out = withRecentChanges(rows, changes);
  for (const c of changes) if (c.date > fileEnd) log(`  member change ${c.date}: +${c.added ?? "none"} −${c.removed ?? "none"}`);
  const diff = disagreement(out, current);
  log(`Member file ends ${fileEnd}; now updated to ${out[out.length - 1].date}. Differs from today's list in: ${diff.join(", ") || "nothing"}`);
  if (current.length < 495 || diff.length > MAX_DISAGREEMENT) throw new Error("The S&P 500 member sources disagree; not reviewing on a doubtful list.");
  return out;
}
