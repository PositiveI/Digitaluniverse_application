// Report of the admin page /admin/windsports/ (E06, Story 6.3; AD-43, AD-45; E06-REQ-37 to E06-REQ-41).
// Counts the raw data of windsports-events server-side: valid sessions and watches per month, the sessions
// per activity, app version, watch model and country, and the map points rounded to 3 decimals.
//
// Same rules as the usage-figures job (E06-REQ-39): every row goes through the shared WindsportsCounter
// first, and only a row it counts as a new valid session feeds the breakdowns; month, country and the
// parsing of coordinates come from shared/src/windsports-rules.ts as well.
//
// The answer holds numbers and keys only, never an id or watch_id (E06-REQ-41), and coordinates only
// rounded (AD-45). Ids and watch ids live in the sets of one builder, i.e. in the memory of one call.
// Keys from the data go into Map objects only, never into object literals (no __proto__ problem).
import {
  activityMonth,
  countryOf,
  monthText,
  parseCoordinate,
  WINDSPORTS_COUNTED_FIELDS,
  WindsportsCounter,
  type WindsportsRow,
} from './windsports-rules.ts';

/** The nine attributes the report reads: the six counted fields plus activity, app version and watch model. */
export const WINDSPORTS_REPORT_FIELDS = [...WINDSPORTS_COUNTED_FIELDS, 'activity', 'app_version', 'watch'] as const;

export type WindsportsReportField = (typeof WINDSPORTS_REPORT_FIELDS)[number];

/** One raw item as the report needs it: every field as a string ("" when missing). */
export type WindsportsReportRow = Readonly<Record<WindsportsReportField, string>>;

/** Sessions per key, sessions descending, then key; key "" = unknown. */
export type Breakdown = Array<{ key: string; sessions: number }>;

export interface WindsportsBreakdowns {
  readonly activities: Breakdown;
  readonly appVersions: Breakdown;
  readonly watchModels: Breakdown;
  /** ISO 3166-1 alpha-2 from the coordinate (countryOf, as the job); "" = no country. */
  readonly countries: Breakdown;
}

export interface WindsportsMonth extends WindsportsBreakdowns {
  /** YYYY-MM of ActivityStart. */
  readonly month: string;
  readonly sessions: number;
  /** Different watch_id with a valid session in this month. */
  readonly watches: number;
}

export interface WindsportsMapPoint {
  readonly lat: number;
  readonly lon: number;
  readonly sessions: number;
}

/** Answer of GET /api/admin/windsports: numbers and keys only, never an id or watch_id. */
export interface WindsportsReport {
  readonly generatedAt: string;
  readonly totals: {
    readonly sessions: number;
    readonly watches: number;
    /** Countries with at least one session, no minimum (only behind the login). */
    readonly countries: number;
    /** Valid sessions without a plausible ActivityStart: in the totals and on the map, in no month. */
    readonly undatedSessions: number;
  };
  readonly overall: WindsportsBreakdowns;
  /** Every month from the first to the last month with data, gaps with 0. */
  readonly months: WindsportsMonth[];
  readonly points: WindsportsMapPoint[];
}

/** Longest key of a breakdown. */
export const MAX_KEY_LENGTH = 64;

/** Key of a breakdown: trimmed, "" and "undefined" become "" (unknown), at most 64 characters. */
export function breakdownKey(raw: string | undefined): string {
  const value = (raw ?? '').trim();
  if (value === '' || value === 'undefined') return '';
  const chars = Array.from(value);
  return chars.length > MAX_KEY_LENGTH ? chars.slice(0, MAX_KEY_LENGTH).join('') : value;
}

/** Rounds a coordinate to 3 decimals (~100 m, AD-45); -0 becomes 0. */
export function roundCoordinate(x: number): number {
  const rounded = Math.round(x * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

/** Rounded map point of a coordinate, or null when empty, out of range or exactly 0,0 (as countryOf). */
export function mapPoint(latitude: number | null, longitude: number | null): { lat: number; lon: number } | null {
  if (latitude === null || longitude === null) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  if (latitude === 0 && longitude === 0) return null;
  return { lat: roundCoordinate(latitude), lon: roundCoordinate(longitude) };
}

class Tally {
  readonly activities = new Map<string, number>();
  readonly appVersions = new Map<string, number>();
  readonly watchModels = new Map<string, number>();
  readonly countries = new Map<string, number>();
  readonly watches = new Set<string>();
  sessions = 0;

  add(row: WindsportsReportRow, watch: string, country: string): void {
    this.sessions += 1;
    this.watches.add(watch);
    bump(this.activities, breakdownKey(row.activity));
    bump(this.appVersions, breakdownKey(row.app_version));
    bump(this.watchModels, breakdownKey(row.watch));
    bump(this.countries, country);
  }

  breakdowns(): WindsportsBreakdowns {
    return {
      activities: sorted(this.activities),
      appVersions: sorted(this.appVersions),
      watchModels: sorted(this.watchModels),
      countries: sorted(this.countries),
    };
  }
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function sorted(map: Map<string, number>): Breakdown {
  return [...map]
    .map(([key, sessions]) => ({ key, sessions }))
    .sort((a, b) => b.sessions - a.sessions || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * Builds the report row by row. `add` hands the row to the shared WindsportsCounter first and counts it
 * only when the counter takes it as a new valid session (first row per trimmed id, watch_id not empty,
 * app_name empty or «windsports»). `result` gives the answer; nothing of it names an id or watch_id.
 */
export class WindsportsReportBuilder {
  readonly #now: Date;
  readonly #counter: WindsportsCounter;
  readonly #overall = new Tally();
  readonly #months = new Map<number, Tally>();
  readonly #points = new Map<string, { lat: number; lon: number; sessions: number }>();
  #undated = 0;

  /** `now`: time of the call, upper bound for plausible session dates and generatedAt. */
  constructor(now: Date) {
    this.#now = now;
    this.#counter = new WindsportsCounter(now);
  }

  add(row: WindsportsReportRow): void {
    const counted: WindsportsRow = {
      id: row.id,
      watch_id: row.watch_id,
      latitude: row.latitude,
      longitude: row.longitude,
      ActivityStart: row.ActivityStart,
      app_name: row.app_name,
    };
    if (!this.#counter.add(counted)) return;
    const watch = (row.watch_id ?? '').trim();
    const latitude = parseCoordinate(row.latitude);
    const longitude = parseCoordinate(row.longitude);
    const country = countryOf(latitude, longitude) ?? '';
    this.#overall.add(row, watch, country);

    const month = activityMonth(row.ActivityStart, this.#now);
    if (month === null) {
      this.#undated += 1;
    } else {
      let tally = this.#months.get(month);
      if (!tally) this.#months.set(month, (tally = new Tally()));
      tally.add(row, watch, country);
    }

    const point = mapPoint(latitude, longitude);
    if (point) {
      const key = `${point.lat},${point.lon}`;
      const known = this.#points.get(key);
      if (known) known.sessions += 1;
      else this.#points.set(key, { ...point, sessions: 1 });
    }
  }

  result(): WindsportsReport {
    const counts = this.#counter.result(1);
    const indexes = [...this.#months.keys()];
    const months: WindsportsMonth[] = [];
    if (indexes.length > 0) {
      const first = Math.min(...indexes);
      const last = Math.max(...indexes);
      for (let index = first; index <= last; index += 1) {
        const tally = this.#months.get(index) ?? new Tally();
        months.push({ month: monthText(index), sessions: tally.sessions, watches: tally.watches.size, ...tally.breakdowns() });
      }
    }
    const points = [...this.#points.values()]
      .map((p) => ({ lat: p.lat, lon: p.lon, sessions: p.sessions }))
      .sort((a, b) => b.sessions - a.sessions || a.lat - b.lat || a.lon - b.lon);
    return {
      generatedAt: this.#now.toISOString(),
      totals: { sessions: counts.sessions, watches: counts.watches, countries: counts.countryCount, undatedSessions: this.#undated },
      overall: this.#overall.breakdowns(),
      months,
      points,
    };
  }
}
