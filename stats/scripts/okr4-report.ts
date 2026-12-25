// OKR-4 report (E02-REQ-18, AD-32): monthly share of visits of the microsite Windsports that move on to
// the shop through a teaser (?src=windsports). Run by the operator once a month, locally, with the SSO
// profile, read only on the access-log bucket of prod (output AccessLogBucketName of du-prod-web):
//
//   npm run okr4 -w stats -- --bucket <name> --profile <sso> [--prefix cloudfront/] [--from YYYY-MM] [--to YYYY-MM]
//
// Sends only ListObjectsV2 and GetObject. Streams each .gz file (gunzip) through the counter in
// src/okr4.ts and prints one line per month. Never prints an IP address, a user agent or a log line and
// writes no file (AD-32). A file without #Fields line is skipped with a note naming only its key; an
// access error ends with exit code 1 and the name of the error.
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { parseArgs } from 'node:util';
import { createGunzip } from 'node:zlib';
import { GetObjectCommand, ListObjectsV2Command, S3Client } from '@aws-sdk/client-s3';
import { errorName } from '../src/errors.ts';
import { formatReport, MONTH, Okr4Counter, shiftMonth, type MonthRange } from '../src/okr4.ts';

export const REGION = 'eu-central-1';

/** The part of the S3 client the report uses; tests pass a fake. */
export interface S3Like {
  send(command: ListObjectsV2Command | GetObjectCommand): Promise<unknown>;
}

export interface Output {
  out(line: string): void;
  err(line: string): void;
}

export interface Options {
  readonly bucket: string;
  readonly prefix: string;
  readonly profile?: string;
  readonly range: MonthRange;
}

export class UsageError extends Error {}

const USAGE = 'usage: npm run okr4 -w stats -- --bucket <name> [--profile <sso>] [--prefix cloudfront/] [--from YYYY-MM] [--to YYYY-MM]';

/** Options from the command line; throws UsageError on a missing bucket or a bad month. */
export function parseOptions(argv: readonly string[]): Options {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        bucket: { type: 'string' },
        prefix: { type: 'string', default: 'cloudfront/' },
        from: { type: 'string' },
        to: { type: 'string' },
        profile: { type: 'string' },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch {
    throw new UsageError(USAGE);
  }
  const bucket = values.bucket?.trim();
  if (!bucket) throw new UsageError(`--bucket is required\n${USAGE}`);
  for (const name of ['from', 'to'] as const) {
    const v = values[name];
    if (v !== undefined && !MONTH.test(v)) throw new UsageError(`--${name} must be YYYY-MM\n${USAGE}`);
  }
  if (values.from && values.to && values.from > values.to) throw new UsageError(`--from is after --to\n${USAGE}`);
  return { bucket, prefix: values.prefix ?? 'cloudfront/', profile: values.profile, range: { from: values.from, to: values.to } };
}

const KEY_DATE = /\.(\d{4}-\d{2})-\d{2}-\d{2}\.[^./]+(\.gz)?$/;

/**
 * True when a log file may hold lines of the range. The key carries the UTC hour of delivery, so one
 * month of margin on each side keeps lines at a month boundary; the counter filters the lines exactly.
 */
export function keyInRange(key: string, range: MonthRange): boolean {
  const month = KEY_DATE.exec(key)?.[1];
  if (!month) return false;
  if (range.from && month < shiftMonth(range.from, -1)) return false;
  if (range.to && month > shiftMonth(range.to, 1)) return false;
  return true;
}

async function* listKeys(s3: S3Like, bucket: string, prefix: string): AsyncGenerator<string> {
  let token: string | undefined;
  do {
    const page = (await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }))) as {
      Contents?: { Key?: string }[];
      IsTruncated?: boolean;
      NextContinuationToken?: string;
    };
    for (const item of page.Contents ?? []) if (item.Key) yield item.Key;
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
}

function toReadable(body: unknown): Readable {
  if (body instanceof Readable) return body;
  if (body && typeof body === 'object' && Symbol.asyncIterator in body) return Readable.from(body as AsyncIterable<Uint8Array>);
  throw new TypeError('S3 body is not a stream');
}

/** Runs the report; returns the exit code. Output goes only through `io`. */
export async function run(argv: readonly string[], io: Output, makeS3: (profile?: string) => S3Like): Promise<number> {
  let options: Options;
  try {
    options = parseOptions(argv);
  } catch (err) {
    io.err(err instanceof UsageError ? err.message : USAGE);
    return 2;
  }
  const counter = new Okr4Counter(options.range);
  try {
    const s3 = makeS3(options.profile);
    let files = 0;
    for await (const key of listKeys(s3, options.bucket, options.prefix)) {
      if (!keyInRange(key, options.range)) continue;
      const object = (await s3.send(new GetObjectCommand({ Bucket: options.bucket, Key: key }))) as { Body?: unknown };
      const body = toReadable(object.Body);
      const gunzip = key.endsWith('.gz') ? createGunzip() : undefined;
      // pipe() does not forward an error of the body (e.g. ECONNRESET): pass it on, so readline ends with it.
      if (gunzip) body.on('error', (err) => gunzip.destroy(err)).pipe(gunzip);
      const lines = createInterface({ input: gunzip ?? body, crlfDelay: Infinity });
      let outcome;
      try {
        outcome = await counter.addFile(lines);
      } finally {
        // Also on an early return (no #Fields): release the body and its socket.
        lines.close();
        gunzip?.destroy();
        body.destroy();
      }
      if (outcome === 'no-fields') io.err(`Hinweis: ${key} ohne #Fields-Zeile, übersprungen`);
      if (outcome === 'missing-fields') io.err(`Hinweis: ${key} ohne nötige Felder in #Fields, übersprungen`);
      files += 1;
    }
    if (files === 0) io.err('Hinweis: keine Protokolldatei im Zeitraum gefunden');
  } catch (err) {
    // Only the name of the error (e.g. AccessDenied, NoSuchBucket, CredentialsProviderError): its message
    // may carry bucket or key names, never log content, but the name is enough to act on.
    io.err(`Fehler: ${errorName(err)}`);
    return 1;
  }
  io.out(formatReport(counter.results()));
  return 0;
}

if (import.meta.main) {
  const code = await run(
    process.argv.slice(2),
    { out: (line) => console.log(line), err: (line) => console.error(line) },
    (profile) => new S3Client({ region: REGION, ...(profile ? { profile } : {}) }),
  );
  process.exitCode = code;
}
