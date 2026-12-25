// Contract of /data/windsports-stats.json (arch-epic E02, «Story seam contracts»; AD-28).
// One source for the job and its tests: field list, type and the checks a new file must pass
// before it may replace the last valid one. Problems are reported as field names only, never
// with values (AD-26).

export const SCHEMA_VERSION = 1;

/** Sessions of a new file must reach this share of the last valid file (AD-28). */
export const MIN_SESSIONS_RATIO = 0.9;

/** All fields of the file, in the order the job writes them. No other field is allowed. */
export const STATS_FIELDS = [
  'schemaVersion',
  'generatedAt',
  'since',
  'watches',
  'sessions',
  'countryCount',
  'minWatchesPerCountry',
  'countries',
] as const;

export const COUNTRY_FIELDS = ['code', 'watches'] as const;

export interface CountryStats {
  /** ISO 3166-1 alpha-2, upper case. */
  readonly code: string;
  /** Watches with at least one session in this country, at least minWatchesPerCountry. */
  readonly watches: number;
}

export interface WindsportsStats {
  readonly schemaVersion: 1;
  /** ISO 8601 UTC, time of the run that wrote the file. */
  readonly generatedAt: string;
  /** YYYY-MM, month of the earliest valid session. */
  readonly since: string;
  readonly watches: number;
  readonly sessions: number;
  /** Countries with at least one watch, also below the minimum. */
  readonly countryCount: number;
  readonly minWatchesPerCountry: number;
  /** Only countries with watches >= minWatchesPerCountry, watches descending, then code. */
  readonly countries: readonly CountryStats[];
}

const isCount = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0;
const sameKeys = (value: object, expected: readonly string[]) => {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => keys.includes(key));
};
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const COUNTRY_CODE = /^[A-Z]{2}$/;

/** Sessions of the last valid file, or undefined when there is none or it has no usable count. */
export function previousSessions(previous: unknown): number | undefined {
  if (typeof previous !== 'object' || previous === null) return undefined;
  const sessions = (previous as { sessions?: unknown }).sessions;
  return isCount(sessions) ? sessions : undefined;
}

/**
 * AD-28: checks a new file against the contract and against the last valid file.
 * Returns the names of the violated rules (empty when the file may be written).
 */
export function validateStats(next: unknown, previous?: unknown): string[] {
  const problems: string[] = [];
  if (typeof next !== 'object' || next === null || Array.isArray(next)) return ['not-an-object'];
  const s = next as Record<string, unknown>;

  if (!sameKeys(s, STATS_FIELDS)) problems.push('fields');
  if (s.schemaVersion !== SCHEMA_VERSION) problems.push('schemaVersion');
  if (typeof s.generatedAt !== 'string' || !ISO_UTC.test(s.generatedAt) || Number.isNaN(Date.parse(s.generatedAt))) {
    problems.push('generatedAt');
  }
  if (typeof s.since !== 'string' || !MONTH.test(s.since)) problems.push('since');
  for (const field of ['watches', 'sessions', 'countryCount'] as const) {
    if (!isCount(s[field])) problems.push(field);
  }
  const min = s.minWatchesPerCountry;
  const minOk = Number.isInteger(min) && (min as number) >= 1;
  if (!minOk) problems.push('minWatchesPerCountry');
  if (isCount(s.watches) && isCount(s.sessions) && s.watches > s.sessions) problems.push('watches>sessions');

  const list: unknown = s.countries;
  if (!Array.isArray(list)) {
    problems.push('countries');
  } else {
    const codes = new Set<string>();
    list.forEach((entry: unknown, i) => {
      const c = entry as Record<string, unknown>;
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry) || !sameKeys(c, COUNTRY_FIELDS)) {
        problems.push(`countries[${i}].fields`);
        return;
      }
      if (typeof c.code !== 'string' || !COUNTRY_CODE.test(c.code) || codes.has(c.code)) problems.push(`countries[${i}].code`);
      else codes.add(c.code);
      if (!isCount(c.watches) || (minOk && c.watches < (min as number))) problems.push(`countries[${i}].watches`);
      if (i > 0) {
        const p = list[i - 1] as Record<string, unknown>;
        const ordered =
          typeof p.watches === 'number' && typeof c.watches === 'number' &&
          (p.watches > c.watches || (p.watches === c.watches && String(p.code) < String(c.code)));
        if (!ordered) problems.push(`countries[${i}].order`);
      }
    });
    if (isCount(s.countryCount) && list.length > s.countryCount) problems.push('countries>countryCount');
  }

  const before = previousSessions(previous);
  if (before !== undefined && isCount(s.sessions) && s.sessions < MIN_SESSIONS_RATIO * before) {
    problems.push('sessions<90%');
  }
  return problems;
}
