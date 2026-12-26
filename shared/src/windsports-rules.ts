// Counting rules of the Windsports raw data (arch-epic E02 «Rohdatenformat»; AD-26, AD-27; E06-REQ-29).
// One building block for every reader of the raw data: the usage-figures job on daten.csv and on the
// table windsports-events (Story 6.2) and the admin read function (6.3), so all of them count alike.
//
// The values of a row (id, watch_id, coordinates) are personal data of foreign users: they live only in
// the sets of one WindsportsCounter, i.e. in the memory of one run (AD-26). Nothing here logs, prints or
// throws a value. Countries come from the coordinate offline with the border data bundled in
// country-coder (AD-27), never from a network service.
//
// The rules are exactly those of Story 3.2: only "" after trimming counts as empty. The literal
// "undefined" (imported from the old CSV) counts as a value on both sources alike, so CSV and table give
// the same figures (E06-REQ-32); a new rule for it would need its own decision (note to 6.3).
import { iso1A2Code } from '@rapideditor/country-coder';

/** Only rows of this app count; an empty app_name counts too (case-insensitive). */
export const WINDSPORTS_APP_NAME = 'windsports';

/** The six fields the counting reads, all as strings ("" when missing). */
export const WINDSPORTS_COUNTED_FIELDS = ['id', 'watch_id', 'latitude', 'longitude', 'ActivityStart', 'app_name'] as const;

export type WindsportsCountedField = (typeof WINDSPORTS_COUNTED_FIELDS)[number];

/** One raw row (CSV line or table item) as the counter needs it. */
export type WindsportsRow = Readonly<Record<WindsportsCountedField, string>>;

/** Decimal degrees; accepts a decimal comma. Empty or not a number gives null. */
export function parseCoordinate(raw: string | undefined): number | null {
  const value = (raw ?? '').trim().replace(',', '.');
  if (!/^[+-]?\d+(\.\d+)?$/.test(value)) return null;
  return Number(value);
}

/** ISO country of a session coordinate, or null for empty, 0,0, out-of-range or open-sea points. */
export function countryOf(latitude: number | null, longitude: number | null): string | null {
  if (latitude === null || longitude === null) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  if (latitude === 0 && longitude === 0) return null;
  const code = iso1A2Code([longitude, latitude]);
  return code && /^[A-Z]{2}$/.test(code) ? code : null;
}

/**
 * Month index (year * 12 + month - 1) of ActivityStart, or null when the value is no plausible date.
 * The app writes local watch time as «d.m.yyyy  HH:MM»; ISO dates are accepted too.
 */
export function activityMonth(raw: string | undefined, now: Date): number | null {
  const value = (raw ?? '').trim();
  const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s|$)/.exec(value) ?? /^(\d{4})-(\d{2})-(\d{2})(?:[T\s]|$)/.exec(value);
  if (!m) return null;
  const [year, month, day] = m[1].length === 4 ? [+m[1], +m[2], +m[3]] : [+m[3], +m[2], +m[1]];
  const time = Date.UTC(year, month - 1, day);
  const date = new Date(time);
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  // Not before the app existed in this form, not later than tomorrow (local time of the watch).
  if (year < 2000 || time > now.getTime() + 2 * 24 * 60 * 60 * 1000) return null;
  return year * 12 + month - 1;
}

/** «YYYY-MM» of a month index from activityMonth. */
export const monthText = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;

export interface CountryCount {
  /** ISO 3166-1 alpha-2, upper case. */
  readonly code: string;
  /** Watches with at least one valid session in this country. */
  readonly watches: number;
}

/** Sums of one counting run; no id, watch_id or coordinate. */
export interface WindsportsCounts {
  /** YYYY-MM of the earliest valid session, "" when no valid session has a plausible date. */
  readonly since: string;
  readonly watches: number;
  readonly sessions: number;
  /** Countries with at least one watch, also below the minimum. */
  readonly countryCount: number;
  /** Only countries with watches >= minWatchesPerCountry, watches descending, then code. */
  readonly countries: readonly CountryCount[];
}

/**
 * Counts valid sessions, watches and countries row by row («Gültige Session»): the first row per
 * trimmed id decides (later rows of that id and rows without id are dropped); a session is valid when
 * watch_id is not empty and app_name is empty or «windsports» (any case). ActivityStart only feeds
 * `since`; invalid dates count as session but not for `since`.
 */
export class WindsportsCounter {
  readonly #now: Date;
  /** Every non-empty id seen, valid or not: only the first row per id counts. */
  readonly #seenIds = new Set<string>();
  readonly #sessionIds = new Set<string>();
  readonly #watchIds = new Set<string>();
  readonly #watchesByCountry = new Map<string, Set<string>>();
  #earliest: number | null = null;

  /** `now`: time of the run, upper bound for plausible session dates. */
  constructor(now: Date) {
    this.#now = now;
  }

  /**
   * Counts one row. Returns true when the row is a new valid session, false otherwise (Story 6.3: the
   * admin report counts its breakdowns only for rows that return true, so it follows these rules exactly).
   */
  add(row: WindsportsRow): boolean {
    const id = (row.id ?? '').trim();
    const watch = (row.watch_id ?? '').trim();
    const app = (row.app_name ?? '').trim().toLowerCase();
    if (id === '' || this.#seenIds.has(id)) return false; // first row per session id decides
    this.#seenIds.add(id);
    if (watch === '' || (app !== '' && app !== WINDSPORTS_APP_NAME)) return false;
    this.#sessionIds.add(id);
    this.#watchIds.add(watch);

    const country = countryOf(parseCoordinate(row.latitude), parseCoordinate(row.longitude));
    if (country !== null) {
      let set = this.#watchesByCountry.get(country);
      if (!set) this.#watchesByCountry.set(country, (set = new Set()));
      set.add(watch);
    }

    const month = activityMonth(row.ActivityStart, this.#now);
    if (month !== null && (this.#earliest === null || month < this.#earliest)) this.#earliest = month;
    return true;
  }

  /** Sums so far; countries below `minWatchesPerCountry` are counted in countryCount only (AD-27). */
  result(minWatchesPerCountry: number): WindsportsCounts {
    const countries: CountryCount[] = [...this.#watchesByCountry]
      .map(([code, set]) => ({ code, watches: set.size }))
      .filter((c) => c.watches >= minWatchesPerCountry)
      .sort((a, b) => b.watches - a.watches || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
    return {
      since: this.#earliest === null ? '' : monthText(this.#earliest),
      watches: this.#watchIds.size,
      sessions: this.#sessionIds.size,
      countryCount: this.#watchesByCountry.size,
      countries,
    };
  }
}
