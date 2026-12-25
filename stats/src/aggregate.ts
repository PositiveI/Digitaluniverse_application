// Counting of the Windsports raw data (arch-epic E02 «Rohdatenformat»; AD-26, AD-27, E02-REQ-28,
// E02-REQ-32). Streams daten.csv once and keeps watch_id, id and coordinates only in the sets and
// maps of this call (AD-26): nothing of a data row leaves this function, not even in errors.
// Country from the coordinate offline with the border data bundled in country-coder (AD-27).
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { iso1A2Code } from '@rapideditor/country-coder';
import { CsvError, parse } from 'csv-parse';
import { SCHEMA_VERSION, type CountryStats, type WindsportsStats } from './contract.ts';
import { StatsJobError } from './errors.ts';

export interface AggregateOptions {
  /** Countries below this number of watches are counted in countryCount but not listed (AD-27). */
  readonly minWatchesPerCountry: number;
  /** Time of the run: generatedAt, and upper bound for plausible session dates. */
  readonly now: Date;
}

/** Only rows of this app count; an empty app_name counts too (arch-epic «Gültige Session»). */
const APP_NAME = 'windsports';
const DELIMITERS = [',', ';', '\t'] as const;
/** The header must show up within this many bytes. */
const MAX_HEADER_BYTES = 64 * 1024;

/** Delimiter of the file from its header line: the most frequent of comma, semicolon and tab. */
export function detectDelimiter(headerLine: string): string {
  let best: string = ',';
  let bestCount = 0;
  for (const d of DELIMITERS) {
    const count = headerLine.split(d).length - 1;
    if (count > bestCount) {
      best = d;
      bestCount = count;
    }
  }
  return best;
}

/** Column name: without BOM, trimmed, lower case, spaces and dashes as underscores, aliases resolved. */
/** Header aliases: the live daten.csv says "Watch Id", "Application Name" and "Timestamp". */
const COLUMN_ALIASES: Record<string, string> = {
  watchid: 'watch_id',
  application_name: 'app_name',
  applicationname: 'app_name',
  timestamp: 'activitystart',
  activity_start: 'activitystart',
};
const columnName = (raw: string) => {
  const name = raw.replace(/^﻿/, '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return COLUMN_ALIASES[name] ?? name;
};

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

const monthText = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;

/** Byte chunks of the source as Buffers (the S3 body yields Uint8Array). */
async function* chunks(source: AsyncIterable<Uint8Array | string>): AsyncGenerator<Buffer> {
  for await (const chunk of source) yield typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
}

/**
 * Counts watches, sessions and countries in one pass over the CSV and returns the file content in
 * contract order. Throws StatsJobError with code (and line for CSV errors) and nothing else.
 */
export async function aggregate(source: AsyncIterable<Uint8Array | string>, options: AggregateOptions): Promise<WindsportsStats> {
  const sessionIds = new Set<string>();
  /** Every non-empty id seen, valid or not: only the first row per id counts (duplicates dropped). */
  const seenIds = new Set<string>();
  const watchIds = new Set<string>();
  const watchesByCountry = new Map<string, Set<string>>();
  let earliest: number | null = null;

  try {
    // Read until the end of the header line to pick the delimiter, then stream everything.
    const iterator = chunks(source)[Symbol.asyncIterator]();
    const head: Buffer[] = [];
    let headBytes = 0;
    let headerLine: string | null = null;
    while (headerLine === null) {
      const next = await iterator.next();
      if (next.done) break;
      head.push(next.value);
      headBytes += next.value.length;
      const joined = Buffer.concat(head);
      const end = joined.indexOf(0x0a);
      if (end >= 0) headerLine = joined.subarray(0, end).toString('utf8');
      else if (headBytes > MAX_HEADER_BYTES) throw new StatsJobError('HEADER_TOO_LONG');
    }
    if (headerLine === null) headerLine = Buffer.concat(head).toString('utf8');
    if (headerLine.replace(/^﻿/, '').trim() === '') throw new StatsJobError('EMPTY_CSV');

    async function* all(): AsyncGenerator<Buffer> {
      yield* head;
      for (let next = await iterator.next(); !next.done; next = await iterator.next()) yield next.value;
    }

    const parser = parse({
      delimiter: detectDelimiter(headerLine),
      bom: true,
      relax_column_count: true,
      skip_empty_lines: true,
    });

    let columns: Record<'id' | 'watch_id' | 'latitude' | 'longitude' | 'activitystart' | 'app_name', number> | null = null;

    await pipeline(Readable.from(all()), parser, async (records: AsyncIterable<string[]>) => {
      for await (const record of records) {
        if (columns === null) {
          const names = record.map(columnName);
          const at = (name: string) => names.indexOf(name);
          if (at('id') < 0) throw new StatsJobError('MISSING_COLUMN_ID');
          if (at('watch_id') < 0) throw new StatsJobError('MISSING_COLUMN_WATCH_ID');
          columns = {
            id: at('id'),
            watch_id: at('watch_id'),
            latitude: at('latitude'),
            longitude: at('longitude'),
            activitystart: at('activitystart'),
            app_name: at('app_name'),
          };
          continue;
        }
        const field = (index: number) => (index >= 0 ? (record[index] ?? '').trim() : '');

        const id = field(columns.id);
        const watch = field(columns.watch_id);
        const app = field(columns.app_name).toLowerCase();
        if (id === '' || seenIds.has(id)) continue; // first row per session id decides
        seenIds.add(id);
        if (watch === '' || (app !== '' && app !== APP_NAME)) continue;
        sessionIds.add(id);
        watchIds.add(watch);

        const country = countryOf(parseCoordinate(record[columns.latitude]), parseCoordinate(record[columns.longitude]));
        if (country !== null) {
          let set = watchesByCountry.get(country);
          if (!set) watchesByCountry.set(country, (set = new Set()));
          set.add(watch);
        }

        const month = activityMonth(field(columns.activitystart), options.now);
        if (month !== null && (earliest === null || month < earliest)) earliest = month;
      }
    });
    if (columns === null) throw new StatsJobError('EMPTY_CSV');
  } catch (err) {
    throw toJobError(err);
  }

  const countries: CountryStats[] = [...watchesByCountry]
    .map(([code, set]) => ({ code, watches: set.size }))
    .filter((c) => c.watches >= options.minWatchesPerCountry)
    .sort((a, b) => b.watches - a.watches || (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));

  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: options.now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    // No valid date at all: empty, so the contract check fails instead of inventing a month.
    since: earliest === null ? '' : monthText(earliest),
    watches: watchIds.size,
    sessions: sessionIds.size,
    countryCount: watchesByCountry.size,
    minWatchesPerCountry: options.minWatchesPerCountry,
    countries,
  };
}

/** csv-parse errors carry field values (message, raw, field): keep only code and line (AD-26). */
function toJobError(err: unknown): StatsJobError {
  if (err instanceof StatsJobError) return err;
  if (err instanceof CsvError) {
    const raw = typeof err.code === 'string' && /^[A-Z_]{1,64}$/.test(err.code) ? err.code : 'ERROR';
    const lines = (err as { lines?: unknown }).lines;
    return new StatsJobError(raw.startsWith('CSV_') ? raw : `CSV_${raw}`, typeof lines === 'number' ? lines : undefined);
  }
  return new StatsJobError('RAW_READ_FAILED');
}
