// Counting of the Windsports raw data from daten.csv (arch-epic E02 «Rohdatenformat»; AD-26, AD-27,
// E02-REQ-28, E02-REQ-32). Streams the CSV once and hands every data row to the shared
// WindsportsCounter (shared/src/windsports-rules.ts), the same rules the table reader uses (E06-REQ-29).
// watch_id, id and coordinates stay in the counter's sets of this call (AD-26): nothing of a data row
// leaves this function, not even in errors.
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { CsvError, parse } from 'csv-parse';
import { WindsportsCounter, type WindsportsCounts } from '../../shared/src/windsports-rules.ts';
import { SCHEMA_VERSION, type WindsportsStats } from './contract.ts';
import { StatsJobError } from './errors.ts';

// The rules live in the shared building block; re-exported for the existing callers and tests.
export { activityMonth, countryOf, parseCoordinate } from '../../shared/src/windsports-rules.ts';

export interface AggregateOptions {
  /** Countries below this number of watches are counted in countryCount but not listed (AD-27). */
  readonly minWatchesPerCountry: number;
  /** Time of the run: generatedAt, and upper bound for plausible session dates. */
  readonly now: Date;
}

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

/** Byte chunks of the source as Buffers (the S3 body yields Uint8Array). */
async function* chunks(source: AsyncIterable<Uint8Array | string>): AsyncGenerator<Buffer> {
  for await (const chunk of source) yield typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
}

/** The contract file (field order of the contract) from the sums of a counter. */
export function statsFromCounter(counter: WindsportsCounter, options: AggregateOptions): WindsportsStats {
  const counts: WindsportsCounts = counter.result(options.minWatchesPerCountry);
  return {
    schemaVersion: SCHEMA_VERSION,
    generatedAt: options.now.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    // No valid date at all: empty, so the contract check fails instead of inventing a month.
    since: counts.since,
    watches: counts.watches,
    sessions: counts.sessions,
    countryCount: counts.countryCount,
    minWatchesPerCountry: options.minWatchesPerCountry,
    countries: counts.countries.map(({ code, watches }) => ({ code, watches })),
  };
}

/**
 * Counts watches, sessions and countries in one pass over the CSV and returns the file content in
 * contract order. Throws StatsJobError with code (and line for CSV errors) and nothing else.
 */
export async function aggregate(source: AsyncIterable<Uint8Array | string>, options: AggregateOptions): Promise<WindsportsStats> {
  const counter = new WindsportsCounter(options.now);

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
        // A missing column or cell is "" (the counter trims every value itself).
        const field = (index: number) => (index >= 0 ? (record[index] ?? '') : '');
        counter.add({
          id: field(columns.id),
          watch_id: field(columns.watch_id),
          latitude: field(columns.latitude),
          longitude: field(columns.longitude),
          ActivityStart: field(columns.activitystart),
          app_name: field(columns.app_name),
        });
      }
    });
    if (columns === null) throw new StatsJobError('EMPTY_CSV');
  } catch (err) {
    throw toJobError(err);
  }

  return statsFromCounter(counter, options);
}

/** csv-parse errors carry field values (message, raw, field): keep only code and line (AD-26). */
export function toJobError(err: unknown): StatsJobError {
  if (err instanceof StatsJobError) return err;
  if (err instanceof CsvError) {
    const raw = typeof err.code === 'string' && /^[A-Z_]{1,64}$/.test(err.code) ? err.code : 'ERROR';
    const lines = (err as { lines?: unknown }).lines;
    return new StatsJobError(raw.startsWith('CSV_') ? raw : `CSV_${raw}`, typeof lines === 'number' ? lines : undefined);
  }
  return new StatsJobError('RAW_READ_FAILED');
}
