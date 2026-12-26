// Usage-figures job of the microsite Windsports (E02, Story 3.2; arch-epic «Kennzahlen-Job»).
// Daily by EventBridge Scheduler: read the last file (ETag), read the raw data (RAW_SOURCE: «csv»
// streams daten.csv with one GetObject, AD-24; «table» scans windsports-events, AD-44, Story 6.2),
// count in memory with the shared rules, check the result (AD-28) and only then replace the file with a conditional
// PutObject, so a parallel run cannot overwrite a newer file (If-Match / If-None-Match: *).
// Logs carry only sums and error codes (AD-26); the metric StatsWritten goes out as Embedded
// Metric Format in the log, so no extra IAM right is needed (AD-30).
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { aggregate } from './aggregate.ts';
import { previousSessions, validateStats, type WindsportsStats } from './contract.ts';
import { errorName, httpStatus, StatsJobError } from './errors.ts';
import { aggregateTable, type DynamoLike } from './table.ts';

export const METRIC_NAMESPACE = 'digitaluniverse/windsports-stats';
export const METRIC_NAME = 'StatsWritten';
export const CONTENT_TYPE = 'application/json; charset=utf-8';
export const CACHE_CONTROL = 'public, max-age=3600';

/** Where the raw data comes from; switched together with the role in infra/lib/du-app.ts. */
export type RawSource = 'csv' | 'table';

export interface JobConfig {
  readonly stage: string;
  /** Source of the raw data; undefined means csv (Story 3.2). */
  readonly rawSource?: RawSource;
  /** csv: bucket of the Windsports app (read only, AD-24). Never logged. */
  readonly rawBucket?: string;
  readonly rawKey?: string;
  /** table: name of the raw-data table windsports-events (read only, AD-44). */
  readonly rawTable?: string;
  readonly dataBucket: string;
  readonly dataKey: string;
  readonly minWatchesPerCountry: number;
}

/**
 * Event of the schedule ({}). Only for the operator's failure test: rawKey replaces the key of daten.csv
 * (csv), rawTable the table name (table); IAM allows only daten.csv or windsports-events, so any other
 * name ends with RAW_ACCESS_DENIED and the file stays.
 */
export interface StatsEvent {
  readonly rawKey?: unknown;
  readonly rawTable?: unknown;
}

/** The part of the S3 client the job uses; tests pass a fake. */
export interface S3Like {
  send(command: GetObjectCommand | PutObjectCommand): Promise<unknown>;
}

export interface Logger {
  log(line: string): void;
  warn(line: string): void;
  error(line: string): void;
}

export interface JobDeps {
  readonly s3: S3Like;
  /** DynamoDB client, needed when the source is the table. */
  readonly dynamo?: DynamoLike;
  readonly config: JobConfig;
  readonly now?: () => Date;
  readonly logger?: Logger;
}

export interface JobSummary {
  readonly watches: number;
  readonly sessions: number;
  readonly countryCount: number;
  readonly countriesListed: number;
  readonly since: string;
  readonly firstFile: boolean;
}

/** Configuration from the environment set by CDK (infra/lib/windsports-stats.ts). */
export function configFromEnv(env: Record<string, string | undefined>): JobConfig {
  const value = (name: string) => {
    const v = env[name]?.trim();
    if (!v) throw new StatsJobError(`CONFIG_${name}`);
    return v;
  };
  const min = Number(value('MIN_WATCHES_PER_COUNTRY'));
  if (!Number.isInteger(min) || min < 1) throw new StatsJobError('CONFIG_MIN_WATCHES_PER_COUNTRY');
  const sourceText = env.RAW_SOURCE?.trim();
  if (sourceText !== undefined && sourceText !== '' && sourceText !== 'csv' && sourceText !== 'table') {
    throw new StatsJobError('CONFIG_RAW_SOURCE');
  }
  const source: RawSource | undefined = sourceText === 'csv' || sourceText === 'table' ? sourceText : undefined;
  const raw: Pick<JobConfig, 'rawSource' | 'rawBucket' | 'rawKey' | 'rawTable'> =
    source === 'table'
      ? { rawSource: source, rawTable: value('RAW_TABLE') }
      : { ...(source ? { rawSource: source } : {}), rawBucket: value('RAW_BUCKET'), rawKey: value('RAW_KEY') };
  return {
    stage: value('STAGE'),
    ...raw,
    dataBucket: value('DATA_BUCKET'),
    dataKey: value('DATA_KEY'),
    minWatchesPerCountry: min,
  };
}

interface S3Body {
  transformToString?: (encoding?: string) => Promise<string>;
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | string>;
}

async function bodyText(body: S3Body | undefined): Promise<string> {
  if (!body) return '';
  if (typeof body.transformToString === 'function') return body.transformToString('utf-8');
  const parts: Buffer[] = [];
  for await (const chunk of body as AsyncIterable<Uint8Array | string>) parts.push(Buffer.from(chunk));
  return Buffer.concat(parts).toString('utf8');
}

interface Previous {
  /** ETag of the current file, undefined on the first run. */
  readonly etag?: string;
  /** Parsed content, undefined when missing or not readable. */
  readonly content?: unknown;
}

async function readPrevious(deps: JobDeps, logger: Logger): Promise<Previous> {
  const { s3, config } = deps;
  let response: { Body?: S3Body; ETag?: string };
  try {
    response = (await s3.send(new GetObjectCommand({ Bucket: config.dataBucket, Key: config.dataKey }))) as typeof response;
  } catch (err) {
    if (errorName(err) === 'NoSuchKey' || httpStatus(err) === 404) return {};
    throw new StatsJobError(`PREVIOUS_READ_${errorName(err)}`);
  }
  if (!response.ETag) throw new StatsJobError('PREVIOUS_WITHOUT_ETAG');
  let text: string;
  try {
    text = await bodyText(response.Body);
  } catch (err) {
    throw new StatsJobError(`PREVIOUS_READ_${errorName(err)}`);
  }
  try {
    const content: unknown = JSON.parse(text);
    if (previousSessions(content) === undefined) logger.warn(JSON.stringify({ msg: 'last stats file has no valid sessions count, 90% check skipped' }));
    return { etag: response.ETag, content };
  } catch {
    // Unreadable file counts as none for the 90% check; the conditional write still needs its ETag.
    logger.warn(JSON.stringify({ msg: 'last stats file is not valid JSON, 90% check skipped' }));
    return { etag: response.ETag };
  }
}

/** One run of the job. Writes nothing unless every check passes (AD-28, E02-REQ-12). */
export async function runStatsJob(deps: JobDeps, event: StatsEvent = {}): Promise<JobSummary> {
  const { s3, config } = deps;
  const logger = deps.logger ?? console;
  const now = (deps.now ?? (() => new Date()))();
  try {
    const previous = await readPrevious(deps, logger);
    const options = { minWatchesPerCountry: config.minWatchesPerCountry, now };

    let stats: WindsportsStats;
    if (config.rawSource === 'table') {
      // E06-REQ-24: the table, never daten.csv.
      const table = typeof event.rawTable === 'string' && event.rawTable !== '' ? event.rawTable : config.rawTable;
      if (!table) throw new StatsJobError('CONFIG_RAW_TABLE');
      if (!deps.dynamo) throw new StatsJobError('CONFIG_DYNAMO_CLIENT');
      stats = await aggregateTable(deps.dynamo, table, options);
    } else {
      const rawKey = typeof event.rawKey === 'string' && event.rawKey !== '' ? event.rawKey : config.rawKey;
      let raw: { Body?: AsyncIterable<Uint8Array | string> };
      try {
        raw = (await s3.send(new GetObjectCommand({ Bucket: config.rawBucket, Key: rawKey }))) as typeof raw;
      } catch (err) {
        const name = errorName(err);
        const status = httpStatus(err);
        if (name === 'NoSuchKey' || status === 404) throw new StatsJobError('RAW_NOT_FOUND');
        if (name === 'AccessDenied' || status === 403) throw new StatsJobError('RAW_ACCESS_DENIED');
        throw new StatsJobError(`RAW_READ_${name}`);
      }
      if (!raw.Body) throw new StatsJobError('RAW_EMPTY_BODY');
      stats = await aggregate(raw.Body, options);
    }

    const problems = validateStats(stats, previous.content);
    if (problems.length > 0) throw new StatsJobError(`INVALID_RESULT(${problems.join(',')})`);

    try {
      await s3.send(
        new PutObjectCommand({
          Bucket: config.dataBucket,
          Key: config.dataKey,
          Body: JSON.stringify(stats),
          ContentType: CONTENT_TYPE,
          CacheControl: CACHE_CONTROL,
          ...(previous.etag ? { IfMatch: previous.etag } : { IfNoneMatch: '*' }),
        }),
      );
    } catch (err) {
      const name = errorName(err);
      const status = httpStatus(err);
      // 412: another run replaced the file since we read it; 409: concurrent conditional write.
      if (name === 'PreconditionFailed' || status === 412 || status === 409) throw new StatsJobError('WRITE_CONFLICT');
      throw new StatsJobError(`WRITE_${name}`);
    }

    const summary: JobSummary = {
      watches: stats.watches,
      sessions: stats.sessions,
      countryCount: stats.countryCount,
      countriesListed: stats.countries.length,
      since: stats.since,
      firstFile: previous.etag === undefined,
    };
    logger.log(
      JSON.stringify({
        _aws: {
          Timestamp: now.getTime(),
          CloudWatchMetrics: [{ Namespace: METRIC_NAMESPACE, Dimensions: [['Stage']], Metrics: [{ Name: METRIC_NAME, Unit: 'Count' }] }],
        },
        Stage: config.stage,
        [METRIC_NAME]: 1,
      }),
    );
    logger.log(JSON.stringify({ msg: 'stats written', ...summary }));
    return summary;
  } catch (err) {
    // Anything unexpected becomes a bare code: the original message may hold raw values or names.
    const jobError = err instanceof StatsJobError ? err : new StatsJobError(`UNEXPECTED_${errorName(err)}`);
    logger.error(JSON.stringify({ msg: 'stats job failed', code: jobError.code, ...(jobError.line ? { line: jobError.line } : {}) }));
    throw jobError;
  }
}

let client: S3Client | undefined;
let dynamoClient: DynamoDBClient | undefined;

/** Lambda entry (du-<stage>-windsports-stats). */
export async function handler(event: StatsEvent = {}): Promise<JobSummary> {
  let config: JobConfig;
  try {
    config = configFromEnv(process.env);
  } catch (err) {
    const code = err instanceof StatsJobError ? err.code : 'CONFIG';
    console.error(JSON.stringify({ msg: 'stats job failed', code }));
    throw err instanceof StatsJobError ? err : new StatsJobError(code);
  }
  client ??= new S3Client({});
  if (config.rawSource === 'table') dynamoClient ??= new DynamoDBClient({});
  return runStatsJob({ s3: client, ...(dynamoClient ? { dynamo: dynamoClient } : {}), config }, event ?? {});
}
