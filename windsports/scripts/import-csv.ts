// One-time import of daten.csv into windsports-events (E06, Story 6.1; E06-REQ-17 to E06-REQ-20).
// Run by the operator locally with the SSO profile, after the stack is deployed and the API switched:
//
//   npm run import-csv -w windsports -- --profile <sso> [--dry-run]
//   npm run import-csv -w windsports -- --file <path/to/daten.csv> --profile <sso> [--dry-run]
//
// Reads the CSV from the app's bucket (name only in infra/lib/windsports-raw.ts) or from a local file,
// maps every header column to its payload field and writes each first row of a (trimmed) id with
// PutItem + attribute_not_exists(id), 16 at a time: existing items stay unchanged, so the import can run
// again. Rows without id and repeated ids are skipped and counted. Prints only counts and error names,
// never a field value. Exit codes: 0 done, 1 AWS error or failed writes, 2 usage or CSV format error
// (unknown column, no id column), checked before anything is written.
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { parse } from 'csv-parse/sync';
import { WINDSPORTS_RAW } from '../../infra/lib/windsports-raw.ts';
import {
  columnToField,
  WINDSPORTS_API,
  WINDSPORTS_EVENT_FIELDS,
  WINDSPORTS_EVENTS_TABLE,
  type WindsportsEvent,
  type WindsportsEventField,
} from '../../shared/src/windsports-events.ts';
import { errorName } from '../src/ingest.ts';

export const CONCURRENCY = 16;

export interface Clients {
  readonly s3: { send(command: GetObjectCommand): Promise<unknown> };
  readonly dynamo: { send(command: PutItemCommand): Promise<unknown> };
}

export interface Output {
  out(line: string): void;
  err(line: string): void;
}

export interface Options {
  readonly file?: string;
  readonly profile?: string;
  readonly dryRun: boolean;
  readonly table: string;
}

export class UsageError extends Error {}
/** CSV that cannot be imported safely (exit 2, nothing written). */
export class FormatError extends Error {}

const USAGE = 'usage: npm run import-csv -w windsports -- [--file <daten.csv>] [--profile <sso>] [--dry-run] [--table windsports-events]';

export function parseOptions(argv: readonly string[]): Options {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        file: { type: 'string' },
        profile: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        table: { type: 'string', default: WINDSPORTS_EVENTS_TABLE },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new UsageError(USAGE);
  }
  const table = values.table?.trim();
  if (!table) throw new UsageError(`--table is empty\n${USAGE}`);
  // A blank --file must not fall back to the production object in S3.
  if (values.file !== undefined && values.file.trim() === '') throw new UsageError(`--file is empty\n${USAGE}`);
  // npm run -w windsports runs in windsports/: a relative --file is meant from the directory npm was started in.
  const file = values.file?.trim() ? resolve(process.env.INIT_CWD ?? process.cwd(), values.file.trim()) : undefined;
  return { file, profile: values.profile, dryRun: values['dry-run'] ?? false, table };
}

export interface Plan {
  /** Data rows read (header excluded, empty lines ignored). */
  readonly read: number;
  /** First row of every id, in file order. */
  readonly items: WindsportsEvent[];
  readonly skippedDuplicate: number;
  readonly skippedEmpty: number;
  /**
   * Rows with an id whose number of cells differs from the header (e.g. an unquoted comma written by
   * windsports-data): imported as they are, values may be shifted; only counted, never printed.
   */
  readonly columnMismatch: number;
}

/**
 * Items to write from the CSV text (E06-REQ-17, E06-REQ-19). Throws FormatError for an unknown header
 * column, two columns of the same field or no id column; the message names only header columns.
 */
export function planImport(text: string): Plan {
  let rows: string[][];
  try {
    rows = parse(text, { bom: true, relax_column_count: true, skip_empty_lines: true }) as string[][];
  } catch (err) {
    // csv-parse quotes field values in its messages: only the name leaves.
    throw new FormatError(`CSV nicht lesbar (${errorName(err)})`);
  }
  if (rows.length === 0) throw new FormatError('CSV ohne Kopfzeile');
  const [header, ...data] = rows;
  const columns: Array<WindsportsEventField> = [];
  for (const [index, column] of header.entries()) {
    const field = columnToField(column);
    if (!field) throw new FormatError(`unbekannte Spalte ${index + 1} in der Kopfzeile: «${column.trim()}»`);
    if (columns.includes(field)) throw new FormatError(`Spalte ${index + 1} bildet ${field} doppelt ab`);
    columns.push(field);
  }
  const idIndex = columns.indexOf('id');
  if (idIndex < 0) throw new FormatError('Kopfzeile ohne Spalte id');

  const seen = new Set<string>();
  const items: WindsportsEvent[] = [];
  let skippedDuplicate = 0;
  let skippedEmpty = 0;
  let columnMismatch = 0;
  for (const row of data) {
    // Same rule as the usage-figures job (stats/src/aggregate.ts): the trimmed id decides, first row wins.
    const id = (row[idIndex] ?? '').trim();
    if (id === '') {
      skippedEmpty += 1;
      continue;
    }
    if (row.length !== header.length) columnMismatch += 1;
    if (seen.has(id)) {
      skippedDuplicate += 1;
      continue;
    }
    seen.add(id);
    const item = Object.fromEntries(WINDSPORTS_EVENT_FIELDS.map((f) => [f, ''])) as WindsportsEvent;
    for (const [index, field] of columns.entries()) item[field] = row[index] ?? '';
    item.id = id;
    items.push(item);
  }
  return { read: data.length, items, skippedDuplicate, skippedEmpty, columnMismatch };
}

export interface WriteResult {
  readonly written: number;
  readonly existing: number;
  readonly failed: number;
  /** Names of the errors of failed writes (no values). */
  readonly errors: ReadonlySet<string>;
}

/** Conditional PutItem of every item, `concurrency` at a time (E06-REQ-18: existing items stay). */
export async function writeItems(
  dynamo: Clients['dynamo'],
  table: string,
  items: readonly WindsportsEvent[],
  concurrency = CONCURRENCY,
): Promise<WriteResult> {
  let next = 0;
  let written = 0;
  let existing = 0;
  let failed = 0;
  const errors = new Set<string>();
  const worker = async () => {
    while (next < items.length) {
      const item = items[next];
      next += 1;
      try {
        await dynamo.send(
          new PutItemCommand({
            TableName: table,
            Item: Object.fromEntries(Object.entries(item).map(([name, value]) => [name, { S: value }])),
            ConditionExpression: 'attribute_not_exists(id)',
          }),
        );
        written += 1;
      } catch (err) {
        const name = errorName(err);
        if (name === 'ConditionalCheckFailedException') existing += 1;
        else {
          failed += 1;
          errors.add(name);
        }
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return { written, existing, failed, errors };
}

async function readSource(options: Options, clients: Clients): Promise<string> {
  if (options.file) return readFile(options.file, 'utf8');
  const object = (await clients.s3.send(new GetObjectCommand({ Bucket: WINDSPORTS_RAW.bucketName, Key: WINDSPORTS_RAW.key }))) as {
    Body?: { transformToString(encoding?: string): Promise<string> };
  };
  if (!object.Body) throw new Error('empty body');
  return object.Body.transformToString('utf-8');
}

/** Runs the import; returns the exit code. Output goes only through `io`. */
export async function run(argv: readonly string[], io: Output, makeClients: (profile?: string) => Clients): Promise<number> {
  let options: Options;
  try {
    options = parseOptions(argv);
  } catch (err) {
    io.err(err instanceof UsageError ? err.message : USAGE);
    return 2;
  }
  let clients: Clients;
  let text: string;
  try {
    clients = makeClients(options.profile);
    text = await readSource(options, clients);
  } catch (err) {
    io.err(`Fehler beim Lesen der CSV: ${errorName(err)}`);
    return 1;
  }
  let plan: Plan;
  try {
    plan = planImport(text);
  } catch (err) {
    io.err(`Abbruch, nichts geschrieben: ${err instanceof FormatError ? err.message : errorName(err)}`);
    return 2;
  }

  const skipped = plan.skippedDuplicate + plan.skippedEmpty;
  io.out(`gelesen:      ${plan.read}`);
  io.out(`übersprungen: ${skipped} (doppelte id: ${plan.skippedDuplicate}, leere id: ${plan.skippedEmpty})`);
  io.out(`abweichende Spaltenzahl: ${plan.columnMismatch} (trotzdem übernommen, Werte evtl. verschoben)`);
  if (options.dryRun) {
    io.out(`zu schreiben: ${plan.items.length} (Trockenlauf, nichts geschrieben; Tabelle ${options.table})`);
    return 0;
  }
  const result = await writeItems(clients.dynamo, options.table, plan.items);
  io.out(`geschrieben:  ${result.written}`);
  io.out(`vorhanden:    ${result.existing} (unverändert)`);
  io.out(`fehlgeschlagen: ${result.failed}`);
  if (result.failed > 0) {
    io.err(`Fehler: ${[...result.errors].sort().join(', ')}; das Skript kann erneut laufen (vorhandene Einträge bleiben)`);
    return 1;
  }
  return 0;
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
