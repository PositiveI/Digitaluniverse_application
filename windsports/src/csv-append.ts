// Double writing to daten.csv while CSV_ENABLED is true (E06-REQ-07, until Story 6.4): read the file,
// append one row in the column order of its header line and write it back conditionally (If-Match on
// the ETag, If-None-Match: * for a new file), so two calls at the same time cannot overwrite each other.
// A lost race (412/409) is retried, at most CSV_MAX_ATTEMPTS attempts. Errors carry only names.
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import {
  columnToField,
  WINDSPORTS_CSV_HEADER,
  type WindsportsEvent,
} from '../../shared/src/windsports-events.ts';
import { errorName, httpStatus } from './ingest.ts';

export const CSV_CONTENT_TYPE = 'text/csv';
export const CSV_MAX_ATTEMPTS = 3;

/** The part of the S3 client the append uses; tests pass a fake. */
export interface S3Like {
  send(command: GetObjectCommand | PutObjectCommand): Promise<unknown>;
}

export interface CsvTarget {
  readonly bucket: string;
  readonly key: string;
}

/** Failure of the CSV append; the message holds only a code and an error name, never values. */
export class CsvAppendError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`csv append failed: ${code}`);
    this.name = 'CsvAppendError';
    this.code = code;
  }
}

/** One CSV cell: quoted after RFC 4180 only when it holds a comma, a quote or a line break. */
export function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Row of an event in the column order of a header line; unknown columns stay empty. */
export function csvRow(header: string, event: WindsportsEvent): string {
  return header
    .split(',')
    .map((column) => {
      const field = columnToField(column);
      return csvCell(field ? event[field] : '');
    })
    .join(',');
}

/** File content with the row appended, as windsports-data wrote it: `content.trim() + '\n' + row + '\n'`. */
export function appendRow(content: string | undefined, event: WindsportsEvent): string {
  const existing = (content ?? '').trim();
  if (existing === '') return `${WINDSPORTS_CSV_HEADER}\n${csvRow(WINDSPORTS_CSV_HEADER, event)}\n`;
  const header = existing.split(/\r?\n/, 1)[0];
  return `${existing}\n${csvRow(header, event)}\n`;
}

interface S3Body {
  transformToString?: (encoding?: string) => Promise<string>;
}

async function readCsv(s3: S3Like, target: CsvTarget): Promise<{ content?: string; etag?: string }> {
  let response: { Body?: S3Body; ETag?: string };
  try {
    response = (await s3.send(new GetObjectCommand({ Bucket: target.bucket, Key: target.key }))) as typeof response;
  } catch (err) {
    if (errorName(err) === 'NoSuchKey' || httpStatus(err) === 404) return {};
    throw new CsvAppendError(`READ_${errorName(err)}`);
  }
  if (!response.ETag) throw new CsvAppendError('READ_WITHOUT_ETAG');
  // Without a readable body the If-Match put would replace the whole file with header + one row.
  if (typeof response.Body?.transformToString !== 'function') throw new CsvAppendError('READ_WITHOUT_BODY');
  try {
    const content = await response.Body.transformToString('utf-8');
    return { content, etag: response.ETag };
  } catch (err) {
    throw new CsvAppendError(`READ_${errorName(err)}`);
  }
}

const isConflict = (err: unknown) =>
  ['PreconditionFailed', 'ConditionalRequestConflict'].includes(errorName(err)) || httpStatus(err) === 412 || httpStatus(err) === 409;

/** Appends one row for the event to daten.csv; throws CsvAppendError when it cannot. */
export async function appendCsvRow(s3: S3Like, target: CsvTarget, event: WindsportsEvent): Promise<{ attempts: number }> {
  for (let attempt = 1; attempt <= CSV_MAX_ATTEMPTS; attempt += 1) {
    const { content, etag } = await readCsv(s3, target);
    try {
      await s3.send(
        new PutObjectCommand({
          Bucket: target.bucket,
          Key: target.key,
          Body: appendRow(content, event),
          ContentType: CSV_CONTENT_TYPE,
          ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }),
        }),
      );
      return { attempts: attempt };
    } catch (err) {
      if (!isConflict(err)) throw new CsvAppendError(`WRITE_${errorName(err)}`);
    }
  }
  throw new CsvAppendError('WRITE_CONFLICT');
}
