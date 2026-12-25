// OKR-4 evaluation (E02-REQ-18, AD-31, AD-32; arch-epic «Auswertung OKR-4»): counts per month the visits
// of the microsite Windsports and the moves from there into the shop (teaser links with ?src=windsports)
// in CloudFront standard logs. Pure logic, no I/O; the CLI is scripts/okr4-report.ts.
//
// - Visit: GET, status 200, path /de/windsports/ or /en/windsports/ (also with index.html).
// - Move: GET, status 200, path under /de/shop/ or /en/shop/ with src=windsports in the query.
// - Same IP, user agent and calendar day count once. The keys live only in memory during one run.
// - User agents with bot, crawl, spider or preview (decoded, lower case) are left out.
// Nothing here returns or prints an IP address, a user agent or a log line (AD-32).

export const TEASER_SRC = 'windsports';

/** Fields a file must name in its #Fields line. */
export const REQUIRED_FIELDS = ['date', 'c-ip', 'cs-method', 'cs-uri-stem', 'sc-status', 'cs(User-Agent)', 'cs-uri-query'] as const;

const VISIT_PATH = /^\/(de|en)\/windsports\/(index\.html)?$/;
const SHOP_PATH = /^\/(de|en)\/shop\//;
const BOT = /bot|crawl|spider|preview/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export interface MonthRange {
  /** First month to count, YYYY-MM (inclusive). */
  readonly from?: string;
  /** Last month to count, YYYY-MM (inclusive). */
  readonly to?: string;
}

export interface MonthResult {
  readonly month: string;
  readonly visits: number;
  readonly moves: number;
}

/** Field names of a «#Fields:» line, or undefined when the line is none. */
export function parseFields(line: string): string[] | undefined {
  const match = /^#Fields:\s*(.*)$/.exec(line.trim());
  return match ? match[1].split(/\s+/).filter(Boolean) : undefined;
}

/** User agent as CloudFront logs it (URL-encoded, sometimes twice), decoded and in lower case. */
export function decodeAgent(raw: string): string {
  let value = raw;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(value);
      if (next === value) break;
      value = next;
    } catch {
      break;
    }
  }
  return value.toLowerCase();
}

export function isBot(rawAgent: string): boolean {
  return BOT.test(decodeAgent(rawAgent));
}

/** True when the query of a request carries src=windsports. */
export function hasTeaserSrc(query: string): boolean {
  if (!query || query === '-') return false;
  return new URLSearchParams(query).getAll('src').includes(TEASER_SRC);
}

export type Kind = 'visit' | 'move';

/** What a request counts as: a visit of the microsite, a move into the shop, or nothing. */
export function classify(method: string, status: string, path: string, query: string): Kind | undefined {
  if (method !== 'GET' || status !== '200') return undefined;
  if (VISIT_PATH.test(path)) return 'visit';
  if (SHOP_PATH.test(path) && hasTeaserSrc(query)) return 'move';
  return undefined;
}

export type FileOutcome = 'counted' | 'no-fields' | 'missing-fields';

/**
 * Counter over one or more log files. Each file starts with its own #Fields line; a file without it
 * (or without a required field) is skipped as a whole. Lines outside the month range are ignored.
 */
export class Okr4Counter {
  private readonly visits = new Map<string, Set<string>>();
  private readonly moves = new Map<string, Set<string>>();
  private readonly range: MonthRange;

  constructor(range: MonthRange = {}) {
    this.range = range;
  }

  /** Counts the lines of one file. Never throws on a malformed line; such lines are left out. */
  async addFile(lines: AsyncIterable<string> | Iterable<string>): Promise<FileOutcome> {
    let index: Record<(typeof REQUIRED_FIELDS)[number], number> | undefined;
    for await (const raw of lines) {
      const line = raw.replace(/\r$/, '');
      if (line === '') continue;
      if (line.startsWith('#')) {
        const fields = parseFields(line);
        if (!fields) continue;
        const found = Object.fromEntries(REQUIRED_FIELDS.map((name) => [name, fields.indexOf(name)])) as Record<
          (typeof REQUIRED_FIELDS)[number],
          number
        >;
        if (Object.values(found).some((i) => i < 0)) return 'missing-fields';
        index = found;
        continue;
      }
      if (!index) return 'no-fields';
      this.addLine(line.split('\t'), index);
    }
    return 'counted';
  }

  private addLine(cols: string[], index: Record<(typeof REQUIRED_FIELDS)[number], number>): void {
    const get = (name: (typeof REQUIRED_FIELDS)[number]) => cols[index[name]] ?? '';
    const date = get('date');
    if (!DATE.test(date)) return;
    const month = date.slice(0, 7);
    if (!this.inRange(month)) return;
    const kind = classify(get('cs-method'), get('sc-status'), get('cs-uri-stem'), get('cs-uri-query'));
    if (!kind) return;
    const agent = get('cs(User-Agent)');
    if (isBot(agent)) return;
    const target = kind === 'visit' ? this.visits : this.moves;
    let keys = target.get(month);
    if (!keys) target.set(month, (keys = new Set()));
    keys.add(`${date}|${get('c-ip')}|${agent}`);
  }

  private inRange(month: string): boolean {
    return (!this.range.from || month >= this.range.from) && (!this.range.to || month <= this.range.to);
  }

  /**
   * One result per month, ascending: every month with a visit or a move, and with from and to given
   * every month in between (zero when nothing was logged).
   */
  results(): MonthResult[] {
    const months = new Set([...this.visits.keys(), ...this.moves.keys()]);
    if (this.range.from && this.range.to) for (const m of monthsBetween(this.range.from, this.range.to)) months.add(m);
    return [...months].sort().map((month) => ({
      month,
      visits: this.visits.get(month)?.size ?? 0,
      moves: this.moves.get(month)?.size ?? 0,
    }));
  }
}

/** Months from..to inclusive, YYYY-MM. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

/** Month shifted by n months: shiftMonth('2026-01', -1) -> '2025-12'. */
export function shiftMonth(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

/** Share of moves in visits with one decimal, e.g. '10.5 %'; '–' without visits. */
export function formatShare(visits: number, moves: number): string {
  return visits === 0 ? '–' : `${((moves / visits) * 100).toFixed(1)} %`;
}

/** Table «Monat · Besuche · Wechsel · Anteil», one line per month; only aggregated numbers. */
export function formatReport(results: readonly MonthResult[]): string {
  const row = (cells: readonly string[]) =>
    [cells[0].padEnd(7), cells[1].padStart(7), cells[2].padStart(7), cells[3].padStart(7)].join('  ').trimEnd();
  return [
    row(['Monat', 'Besuche', 'Wechsel', 'Anteil']),
    ...results.map((r) => row([r.month, String(r.visits), String(r.moves), formatShare(r.visits, r.moves)])),
  ].join('\n');
}
