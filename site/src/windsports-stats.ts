// Usage figures on the microsite Windsports (E02-REQ-10, -11, -20, -25, -26; EXPERIENCE.md
// «Kennzahl-Band», states K0–K5). Pure functions, used by the script of WindsportsStats.astro and
// by the tests: read /data/windsports-stats.json (contract in arch-epic E02), check it and turn it
// into the texts of the band. Anything wrong gives null: then the band stays hidden.
import type { Lang } from './i18n';

/** Same domain, behavior /data/* on the DataBucket (AD-25). */
export const STATS_PATH = '/data/windsports-stats.json';
/** A country appears only with at least this many watches (E02-REQ-20, D-1); the page filters too. */
export const MIN_WATCHES_PER_COUNTRY = 10;
/** Older files are not shown (E02-REQ-26, D-6). Exactly 30 days is still shown. */
export const MAX_AGE_DAYS = 30;
/** Network error or no answer within 3 s: no band, no retry (K4). */
export const FETCH_TIMEOUT_MS = 3000;
/** At most this many country pills; the rest as «+n weitere». */
export const MAX_COUNTRY_PILLS = 8;
/** generatedAt may lie this much in the future (clock of the visitor). */
const FUTURE_TOLERANCE_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const TIME_ZONE = 'Europe/Zurich';

export interface Stats {
  readonly generatedAt: Date;
  readonly watches: number;
  readonly sessions: number;
  /** Countries with at least MIN_WATCHES_PER_COUNTRY watches, watches descending, then code. */
  readonly countries: ReadonlyArray<{ readonly code: string; readonly watches: number }>;
}

/** Texts of the band that the script needs (from windsportsText). */
export interface StatsText {
  /** Over every figure: «ungefähr» / «about». */
  readonly statsApprox: string;
  /** Last pill: «+{n} weitere» / «+{n} more». */
  readonly statsMore: string;
}

export interface BandModel {
  readonly approx: string;
  readonly watches: string;
  readonly sessions: string;
  /** Number of countries shown; null when there is no country (K2: two tiles). */
  readonly countryCount: string | null;
  /** Country names in the page language, at most MAX_COUNTRY_PILLS. */
  readonly countries: readonly string[];
  /** «+2 weitere» when more countries than pills, else null. */
  readonly moreCountries: string | null;
  /** «24. Dezember 2026» / «24 December 2026». */
  readonly date: string;
  /** YYYY-MM-DD in Europe/Zurich, for <time datetime>. */
  readonly datetime: string;
}

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const FIELDS = ['schemaVersion', 'generatedAt', 'since', 'watches', 'sessions', 'countryCount', 'minWatchesPerCountry', 'countries'];

/**
 * Checks the parsed file (E02-REQ-11, E02-REQ-26). Valid: schemaVersion 1, all contract fields,
 * counts are integers >= 0, watches > 0 (a zero argues against the app, K3), generatedAt a date
 * at most 30 days old and not in the future. Countries below the minimum or malformed are dropped.
 */
export function parseStats(raw: unknown, now: Date): Stats | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const s = raw as Record<string, unknown>;
  if (!FIELDS.every((field) => field in s)) return null;
  if (s.schemaVersion !== 1) return null;
  if (!isCount(s.watches) || !isCount(s.sessions) || !isCount(s.countryCount) || s.watches === 0) return null;
  if (!isCount(s.minWatchesPerCountry) || s.minWatchesPerCountry < 1) return null;
  if (typeof s.since !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(s.since)) return null;
  if (typeof s.generatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(s.generatedAt)) return null;
  const generatedAt = new Date(s.generatedAt);
  const age = now.getTime() - generatedAt.getTime();
  if (Number.isNaN(age) || age < -FUTURE_TOLERANCE_MS || age > MAX_AGE_DAYS * DAY_MS) return null;
  if (!Array.isArray(s.countries)) return null;

  const countries = s.countries
    .filter((c): c is { code: string; watches: number } => {
      if (typeof c !== 'object' || c === null) return false;
      const { code, watches } = c as Record<string, unknown>;
      return typeof code === 'string' && /^[A-Z]{2}$/.test(code) && isCount(watches) && watches >= MIN_WATCHES_PER_COUNTRY;
    })
    .map(({ code, watches }) => ({ code, watches }))
    .sort((a, b) => b.watches - a.watches || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  return { generatedAt, watches: s.watches, sessions: s.sessions, countries };
}

const LOCALE: Record<Lang, string> = { de: 'de-CH', en: 'en-GB' };

/** YYYY-MM-DD of a moment in Europe/Zurich. */
function isoDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** Texts of the band in the page language (E02-REQ-25: exact figures, marked as about). */
export function bandModel(stats: Stats, lang: Lang, text: StatsText): BandModel {
  const number = new Intl.NumberFormat(LOCALE[lang]);
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([lang], { type: 'region' });
  } catch {
    names = null;
  }
  const shown = stats.countries.slice(0, MAX_COUNTRY_PILLS).map((c) => names?.of(c.code) ?? c.code);
  const rest = stats.countries.length - shown.length;
  return {
    approx: text.statsApprox,
    watches: number.format(stats.watches),
    sessions: number.format(stats.sessions),
    countryCount: stats.countries.length > 0 ? number.format(stats.countries.length) : null,
    countries: shown,
    moreCountries: rest > 0 ? text.statsMore.replace('{n}', number.format(rest)) : null,
    date: new Intl.DateTimeFormat(LOCALE[lang], { day: 'numeric', month: 'long', year: 'numeric', timeZone: TIME_ZONE }).format(stats.generatedAt),
    datetime: isoDate(stats.generatedAt),
  };
}

/**
 * Loads and checks the file once (K0 → K1/K2 or K3/K4). Any failure (status not 200, no JSON,
 * invalid, network error, more than FETCH_TIMEOUT_MS) gives null; no retry.
 */
export async function loadStats(
  fetchFn: (input: string, init: RequestInit) => Promise<Response>,
  now: Date,
  timeoutMs: number = FETCH_TIMEOUT_MS,
): Promise<Stats | null> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(null);
    }, timeoutMs);
  });
  const load = async (): Promise<Stats | null> => {
    try {
      const response = await fetchFn(STATS_PATH, { signal: controller.signal, headers: { accept: 'application/json' } });
      if (response.status !== 200) return null;
      return parseStats(JSON.parse(await response.text()), now);
    } catch {
      return null;
    }
  };
  try {
    return await Promise.race([load(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
