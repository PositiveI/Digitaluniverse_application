// Comparison of the two raw-data sources of the usage-figures job on the switch day (E06-REQ-32,
// Story 6.2). Run by the operator locally with the SSO profile, read only, before the switch
// WINDSPORTS_STATS_SOURCE in infra/lib/du-app.ts goes to «table»:
//
//   npm run compare-sources -w stats -- --profile <sso>
//   npm run compare-sources -w stats -- --file <absolute path/to/daten.csv> --profile <sso>
//
// Counts daten.csv (from the app's bucket, name only in infra/lib/windsports-raw.ts, or a local copy)
// with the CSV reader of the job and the table windsports-events with the table reader of the job, both
// with the same rules (shared/src/windsports-rules.ts) and the same reference time. Sends only GetObject
// on daten.csv (not with --file) and Scan on the table. Prints only the sums of both sources and their
// difference, never a row, an id, a watch_id or a coordinate; errors only as name or code.
// Exit codes: 0 equal, 1 difference, 2 usage, read or format error.
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DynamoDBClient, type ScanCommand } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { WINDSPORTS_RAW } from '../../infra/lib/windsports-raw.ts';
import { WINDSPORTS_API, WINDSPORTS_EVENTS_TABLE } from '../../shared/src/windsports-events.ts';
import { aggregate } from '../src/aggregate.ts';
import type { WindsportsStats } from '../src/contract.ts';
import { errorName, StatsJobError } from '../src/errors.ts';
import { aggregateTable } from '../src/table.ts';

/** Same value as MIN_WATCHES_PER_COUNTRY of the job (infra/lib/windsports-stats.ts, AD-27, D-1). */
export const DEFAULT_MIN_WATCHES = 10;

export interface Clients {
  readonly s3: { send(command: GetObjectCommand): Promise<unknown> };
  readonly dynamo: { send(command: ScanCommand): Promise<unknown> };
}

export interface Output {
  out(line: string): void;
  err(line: string): void;
}

export interface Options {
  readonly file?: string;
  readonly profile?: string;
  readonly table: string;
  readonly minWatchesPerCountry: number;
}

export class UsageError extends Error {}

const USAGE =
  'usage: npm run compare-sources -w stats -- [--file <daten.csv>] [--profile <sso>] [--table windsports-events] [--min-watches 10]';

export function parseOptions(argv: readonly string[]): Options {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        file: { type: 'string' },
        profile: { type: 'string' },
        table: { type: 'string', default: WINDSPORTS_EVENTS_TABLE },
        'min-watches': { type: 'string', default: String(DEFAULT_MIN_WATCHES) },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new UsageError(USAGE);
  }
  const table = values.table?.trim();
  if (!table) throw new UsageError(`--table is empty\n${USAGE}`);
  // A blank --file must not fall back to the object in S3.
  if (values.file !== undefined && values.file.trim() === '') throw new UsageError(`--file is empty\n${USAGE}`);
  const min = Number(values['min-watches']);
  if (!Number.isInteger(min) || min < 1) throw new UsageError(`--min-watches must be a whole number >= 1\n${USAGE}`);
  // npm run -w stats runs in stats/: a relative --file is meant from the directory npm was started in.
  const file = values.file?.trim() ? resolve(process.env.INIT_CWD ?? process.cwd(), values.file.trim()) : undefined;
  return { file, profile: values.profile, table, minWatchesPerCountry: min };
}

/** Name or code of a failure, never its message (it may hold values, bucket or table names). */
const failure = (err: unknown) => (err instanceof StatsJobError ? err.code : errorName(err));

async function csvStats(options: Options, clients: Clients, now: Date): Promise<WindsportsStats> {
  let source: AsyncIterable<Uint8Array | string>;
  if (options.file) {
    source = createReadStream(options.file);
  } else {
    const object = (await clients.s3.send(new GetObjectCommand({ Bucket: WINDSPORTS_RAW.bucketName, Key: WINDSPORTS_RAW.key }))) as {
      Body?: AsyncIterable<Uint8Array | string>;
    };
    if (!object.Body) throw new StatsJobError('RAW_EMPTY_BODY');
    source = object.Body;
  }
  return aggregate(source, { minWatchesPerCountry: options.minWatchesPerCountry, now });
}

const pad = (value: string | number, width: number) => String(value).padEnd(width);

/** Lines of the comparison and whether both sources agree on every figure of the file. */
export function compareStats(csv: WindsportsStats, table: WindsportsStats): { lines: string[]; equal: boolean } {
  const lines = [`${pad('', 22)}${pad('CSV', 10)}${pad('Tabelle', 10)}Abweichung`];
  let equal = true;
  for (const field of ['sessions', 'watches', 'countryCount'] as const) {
    const diff = table[field] - csv[field];
    if (diff !== 0) equal = false;
    lines.push(`${pad(field, 22)}${pad(csv[field], 10)}${pad(table[field], 10)}${diff}`);
  }
  const listDiff = table.countries.length - csv.countries.length;
  lines.push(`${pad('countries (gelistet)', 22)}${pad(csv.countries.length, 10)}${pad(table.countries.length, 10)}${listDiff}`);
  const sameList = JSON.stringify(csv.countries) === JSON.stringify(table.countries);
  if (!sameList) equal = false;
  lines.push(`${pad('countries (Liste)', 22)}${sameList ? 'gleich' : 'abweichend'}`);
  const sameSince = csv.since === table.since;
  if (!sameSince) equal = false;
  lines.push(`${pad('since', 22)}${pad(csv.since || '-', 10)}${pad(table.since || '-', 10)}${sameSince ? 'gleich' : 'abweichend'}`);
  return { lines, equal };
}

/** Runs the comparison; returns the exit code. Output goes only through `io`. */
export async function run(
  argv: readonly string[],
  io: Output,
  makeClients: (profile?: string) => Clients,
  now: Date = new Date(),
): Promise<number> {
  let options: Options;
  try {
    options = parseOptions(argv);
  } catch (err) {
    io.err(err instanceof UsageError ? err.message : USAGE);
    return 2;
  }
  let clients: Clients;
  try {
    clients = makeClients(options.profile);
  } catch (err) {
    io.err(`Fehler: ${failure(err)}`);
    return 2;
  }
  let csv: WindsportsStats;
  try {
    csv = await csvStats(options, clients, now);
  } catch (err) {
    io.err(`Fehler beim Lesen der CSV: ${failure(err)}`);
    return 2;
  }
  let table: WindsportsStats;
  try {
    table = await aggregateTable(clients.dynamo, options.table, { minWatchesPerCountry: options.minWatchesPerCountry, now });
  } catch (err) {
    io.err(`Fehler beim Lesen der Tabelle: ${failure(err)}`);
    return 2;
  }

  const { lines, equal } = compareStats(csv, table);
  io.out(`Stichtag: ${now.toISOString()} (beide Quellen), Mindestzahl Länder: ${options.minWatchesPerCountry}`);
  for (const line of lines) io.out(line);
  if (equal) {
    io.out('Ergebnis: gleich (Abweichung 0)');
    return 0;
  }
  io.out('Ergebnis: ABWEICHUNG, Schalter nicht umstellen');
  return 1;
}

if (import.meta.main) {
  const region = WINDSPORTS_API.region;
  const code = await run(
    process.argv.slice(2),
    { out: (line) => console.log(line), err: (line) => console.error(line) },
    (profile) => ({
      s3: new S3Client({ region, ...(profile ? { profile } : {}) }),
      dynamo: new DynamoDBClient({ region, ...(profile ? { profile } : {}) }),
    }),
  );
  process.exitCode = code;
}
