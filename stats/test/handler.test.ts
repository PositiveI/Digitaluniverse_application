// E02-REQ-07/09/12/19/28, AD-24/26/28: one run of the job against a fake S3 client.
import { GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STATS_FIELDS } from '../src/contract.ts';
import { StatsJobError } from '../src/errors.ts';
import {
  CACHE_CONTROL,
  CONTENT_TYPE,
  configFromEnv,
  handler,
  METRIC_NAME,
  METRIC_NAMESPACE,
  runStatsJob,
  type JobConfig,
} from '../src/handler.ts';
import { planImport } from '../../windsports/scripts/import-csv.ts';
import { dynamoError, fakeDynamo, item } from './dynamo-fake.ts';
import { body, csv, fixture, personalValues, watchesAt } from './helpers.ts';

const config: JobConfig = {
  stage: 'test',
  rawBucket: 'fx-raw-bucket',
  rawKey: 'daten.csv',
  dataBucket: 'fx-data-bucket',
  dataKey: 'data/windsports-stats.json',
  minWatchesPerCountry: 10,
};
const now = () => new Date('2026-12-25T02:15:04Z');

const awsError = (name: string, status: number) =>
  Object.assign(new Error(`${name}: bucket fx-raw-bucket key daten.csv fx-watch-aaa1`), { name, $metadata: { httpStatusCode: status } });

interface FakeOptions {
  /** Current stats file: content and ETag; undefined = NoSuchKey. */
  previous?: { content: string; etag: string };
  /** Raw CSV, or an error for GetObject on the raw bucket. */
  raw?: string | Buffer | Error;
  /** Error for PutObject (e.g. 412). */
  putError?: Error;
}

function fakeS3(options: FakeOptions) {
  const calls: Array<{ type: string; input: Record<string, unknown> }> = [];
  const puts: Array<Record<string, unknown>> = [];
  const s3 = {
    async send(command: GetObjectCommand | PutObjectCommand) {
      const input = command.input as unknown as Record<string, unknown>;
      if (command instanceof GetObjectCommand) {
        calls.push({ type: 'get', input });
        if (input.Bucket === config.dataBucket) {
          if (!options.previous) throw awsError('NoSuchKey', 404);
          const { content, etag } = options.previous;
          return { ETag: etag, Body: { transformToString: async () => content } };
        }
        if (options.raw instanceof Error) throw options.raw;
        return { Body: body(options.raw ?? '') };
      }
      calls.push({ type: 'put', input });
      if (options.putError) throw options.putError;
      puts.push(input);
      return { ETag: '"new"' };
    },
  };
  return { s3, calls, puts };
}

function recorder() {
  const lines: string[] = [];
  const logger = { log: (l: string) => lines.push(l), warn: (l: string) => lines.push(l), error: (l: string) => lines.push(l) };
  return { logger, lines };
}

const fixtureCsv = fixture('sessions.csv');
const bigCsv = csv([...watchesAt('silvaplana', 12), ...watchesAt('sylt', 9)]);

describe('runStatsJob', () => {
  it('E02-REQ-07: first run writes the file with If-None-Match: *, content type and cache header', async () => {
    const { s3, calls, puts } = fakeS3({ raw: bigCsv });
    const { logger, lines } = recorder();
    const summary = await runStatsJob({ s3, config, now, logger });

    expect(calls.map((c) => c.type)).toEqual(['get', 'get', 'put']);
    // One GetObject on daten.csv (AD-24).
    expect(calls.filter((c) => c.input.Bucket === config.rawBucket)).toEqual([{ type: 'get', input: { Bucket: config.rawBucket, Key: 'daten.csv' } }]);
    expect(puts).toHaveLength(1);
    const put = puts[0];
    expect(put).toMatchObject({ Bucket: config.dataBucket, Key: config.dataKey, ContentType: CONTENT_TYPE, CacheControl: CACHE_CONTROL, IfNoneMatch: '*' });
    expect(put.IfMatch).toBeUndefined();
    expect(CONTENT_TYPE).toBe('application/json; charset=utf-8');
    expect(CACHE_CONTROL).toBe('public, max-age=3600');

    const written = JSON.parse(put.Body as string);
    expect(Object.keys(written)).toEqual([...STATS_FIELDS]);
    expect(written).toEqual({
      schemaVersion: 1,
      generatedAt: '2026-12-25T02:15:04Z',
      since: '2026-06',
      watches: 21,
      sessions: 21,
      countryCount: 2,
      minWatchesPerCountry: 10,
      countries: [{ code: 'CH', watches: 12 }],
    });
    expect(summary).toMatchObject({ watches: 21, sessions: 21, countryCount: 2, countriesListed: 1, firstFile: true });

    // Metric StatsWritten=1 in Embedded Metric Format, dimension Stage (AD-30).
    const emf = lines.map((l) => JSON.parse(l)).find((l) => l._aws);
    expect(emf).toMatchObject({
      _aws: { CloudWatchMetrics: [{ Namespace: METRIC_NAMESPACE, Dimensions: [['Stage']], Metrics: [{ Name: METRIC_NAME, Unit: 'Count' }] }] },
      Stage: 'test',
      StatsWritten: 1,
    });
    expect(METRIC_NAMESPACE).toBe('digitaluniverse/windsports-stats');
  });

  it('E02-REQ-07: later run replaces the file only with If-Match on the ETag it read', async () => {
    const previous = { content: JSON.stringify({ sessions: 20 }), etag: '"abc"' };
    const { s3, puts } = fakeS3({ raw: bigCsv, previous });
    const summary = await runStatsJob({ s3, config, now, logger: recorder().logger });
    expect(puts[0]).toMatchObject({ IfMatch: '"abc"' });
    expect(puts[0].IfNoneMatch).toBeUndefined();
    expect(summary.firstFile).toBe(false);
  });

  it('E02-REQ-12: sessions below 90 % of the last file: no PutObject, the run throws', async () => {
    const previous = { content: JSON.stringify({ sessions: 24 }), etag: '"abc"' };
    const { s3, calls } = fakeS3({ raw: bigCsv, previous });
    const { logger, lines } = recorder();
    const err = await runStatsJob({ s3, config, now, logger }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StatsJobError);
    expect((err as StatsJobError).code).toBe('INVALID_RESULT(sessions<90%)');
    expect(calls.some((c) => c.type === 'put')).toBe(false);
    expect(lines.some((l) => l.includes(METRIC_NAME))).toBe(false);
  });

  it('unreadable last file counts as none for the 90 % check, warns without content, keeps If-Match', async () => {
    const previous = { content: '<html>fx-secret-previous</html>', etag: '"old"' };
    const { s3, puts } = fakeS3({ raw: bigCsv, previous });
    const { logger, lines } = recorder();
    await runStatsJob({ s3, config, now, logger });
    expect(puts[0]).toMatchObject({ IfMatch: '"old"' });
    expect(lines.join('\n')).toMatch(/not valid JSON/);
    expect(lines.join('\n')).not.toContain('fx-secret-previous');
  });

  it.each([
    ['missing column watch_id', fixture('no-watch-id.csv'), 'MISSING_COLUMN_WATCH_ID'],
    ['CSV missing', awsError('NoSuchKey', 404), 'RAW_NOT_FOUND'],
    ['CSV forbidden (403)', awsError('AccessDenied', 403), 'RAW_ACCESS_DENIED'],
    ['broken row', fixture('broken.csv'), 'CSV_'],
  ])('E02-REQ-12: %s: no PutObject, the run throws', async (_, raw, code) => {
    const { s3, calls } = fakeS3({ raw, previous: { content: JSON.stringify({ sessions: 1 }), etag: '"abc"' } });
    const err = await runStatsJob({ s3, config, now, logger: recorder().logger }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StatsJobError);
    expect((err as StatsJobError).code.startsWith(code)).toBe(true);
    expect(calls.some((c) => c.type === 'put')).toBe(false);
    expect((err as Error).message).not.toMatch(/fx-raw-bucket|daten\.csv|fx-watch/);
  });

  it('E02-REQ-07: concurrent run replaced the file meanwhile: If-Match fails (412), the run throws', async () => {
    const previous = { content: JSON.stringify({ sessions: 20 }), etag: '"read-by-us"' };
    const { s3, calls, puts } = fakeS3({ raw: bigCsv, previous, putError: awsError('PreconditionFailed', 412) });
    const err = await runStatsJob({ s3, config, now, logger: recorder().logger }).catch((e: unknown) => e);
    expect((err as StatsJobError).code).toBe('WRITE_CONFLICT');
    expect(calls.find((c) => c.type === 'put')?.input).toMatchObject({ IfMatch: '"read-by-us"' });
    // The file of the other run stays: this run stored nothing.
    expect(puts).toHaveLength(0);
  });

  it('other read error of the last file stops the run before reading the CSV', async () => {
    const { s3, calls } = fakeS3({ raw: bigCsv });
    const failing = {
      send: async (command: GetObjectCommand | PutObjectCommand) => {
        if (command instanceof GetObjectCommand && command.input.Bucket === config.dataBucket) throw awsError('AccessDenied', 403);
        return s3.send(command);
      },
    };
    const err = await runStatsJob({ s3: failing, config, now, logger: recorder().logger }).catch((e: unknown) => e);
    expect((err as StatsJobError).code).toBe('PREVIOUS_READ_AccessDenied');
    expect(calls).toHaveLength(0);
  });

  it('optional event field rawKey replaces the key (operator failure test)', async () => {
    const { s3, calls } = fakeS3({ raw: awsError('AccessDenied', 403) });
    const err = await runStatsJob({ s3, config, now, logger: recorder().logger }, { rawKey: 'missing.csv' }).catch((e: unknown) => e);
    expect((err as StatsJobError).code).toBe('RAW_ACCESS_DENIED');
    expect(calls.find((c) => c.input.Bucket === config.rawBucket)?.input.Key).toBe('missing.csv');
  });

  it('unexpected error becomes a bare code', async () => {
    const s3 = { send: async () => { throw new TypeError('boom fx-watch-aaa1'); } };
    const err = await runStatsJob({ s3, config, now, logger: recorder().logger }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StatsJobError);
    expect((err as Error).message).not.toContain('fx-watch-aaa1');
  });
});

describe('no personal data in file, console or errors (E02-REQ-09, E02-REQ-19, AD-26)', () => {
  const output: string[] = [];
  beforeEach(() => {
    output.length = 0;
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        output.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }
  });
  afterEach(() => vi.restoreAllMocks());

  const secrets = [...personalValues('sessions.csv'), ...personalValues('broken.csv')];

  it('successful run with the fixture (default logger = console)', async () => {
    const { s3, puts } = fakeS3({ raw: fixtureCsv });
    await runStatsJob({ s3, config: { ...config, minWatchesPerCountry: 1 }, now });
    expect(puts).toHaveLength(1);
    const written = puts[0].Body as string;
    expect(output.length).toBeGreaterThan(0);
    for (const secret of secrets) {
      expect(written).not.toContain(secret);
      expect(output.join('\n')).not.toContain(secret);
    }
    expect(output.join('\n')).not.toContain(config.rawBucket);
  });

  it('failing run with a broken row that holds a fixture id', async () => {
    const { s3 } = fakeS3({ raw: fixture('broken.csv') });
    const err = (await runStatsJob({ s3, config, now }).catch((e: unknown) => e)) as StatsJobError;
    const text = [err.message, err.stack, JSON.stringify(err), ...output].join('\n');
    expect(err.line).toBe(3);
    expect(output.join('\n')).toMatch(/"code":"CSV_[A-Z_]+","line":3/);
    for (const secret of secrets) expect(text).not.toContain(secret);
    expect(text).not.toContain(config.rawBucket);
  });
});

describe('configuration', () => {
  const env = {
    STAGE: 'test',
    RAW_BUCKET: 'fx-raw-bucket',
    RAW_KEY: 'daten.csv',
    DATA_BUCKET: 'fx-data-bucket',
    DATA_KEY: 'data/windsports-stats.json',
    MIN_WATCHES_PER_COUNTRY: '10',
  };

  it('reads the environment set by CDK', () => {
    expect(configFromEnv(env)).toEqual(config);
  });

  it.each(Object.keys(env))('fails without %s and names only the variable', (name) => {
    expect(() => configFromEnv({ ...env, [name]: '' })).toThrow(new StatsJobError(`CONFIG_${name}`));
  });

  it('rejects a minimum below 1', () => {
    expect(() => configFromEnv({ ...env, MIN_WATCHES_PER_COUNTRY: '0' })).toThrow(StatsJobError);
  });

  it('handler fails with a code when the environment is missing', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const saved = process.env.RAW_BUCKET;
    delete process.env.RAW_BUCKET;
    try {
      await expect(handler({})).rejects.toThrow(StatsJobError);
    } finally {
      if (saved !== undefined) process.env.RAW_BUCKET = saved;
      vi.restoreAllMocks();
    }
  });
});

describe('table source (Story 6.2; E06-REQ-24, E06-REQ-25, E06-REQ-30, E06-REQ-31)', () => {
  const tableConfig: JobConfig = {
    stage: 'test',
    rawSource: 'table',
    rawTable: 'windsports-events',
    dataBucket: 'fx-data-bucket',
    dataKey: 'data/windsports-stats.json',
    minWatchesPerCountry: 1,
  };
  const liveCsv = fixture('sessions-live.csv');
  const items = () => planImport(liveCsv.toString('utf8')).items.map((event) => item(event));
  const liveSecrets = () =>
    [...new Set(planImport(liveCsv.toString('utf8')).items.flatMap((e) => [e.id, e.watch_id, e.latitude, e.longitude].map((v) => v.trim())))].filter(
      (v) => v.length >= 4 && v !== 'undefined',
    );

  it('scans all pages, reads no raw object from S3 and writes the same file as the CSV run', async () => {
    const { dynamo, scans } = fakeDynamo(items(), { pageSize: 5 });
    const { s3, calls, puts } = fakeS3({ raw: awsError('AccessDenied', 403) });
    const summary = await runStatsJob({ s3, dynamo, config: tableConfig, now, logger: recorder().logger });

    expect(scans).toHaveLength(3);
    expect(scans.every((s) => s.TableName === 'windsports-events')).toBe(true);
    // Only the stats file: GetObject of the last file and the conditional PutObject, nothing on raw data.
    expect(calls.map((c) => [c.type, c.input.Bucket, c.input.Key])).toEqual([
      ['get', config.dataBucket, config.dataKey],
      ['put', config.dataBucket, config.dataKey],
    ]);

    const fromCsv = fakeS3({ raw: liveCsv });
    await runStatsJob({ s3: fromCsv.s3, config: { ...config, minWatchesPerCountry: 1 }, now, logger: recorder().logger });
    expect(puts[0].Body).toBe(fromCsv.puts[0].Body);
    expect(JSON.parse(puts[0].Body as string)).toMatchObject({ sessions: 10, watches: 8, countryCount: 5, since: '2025-08' });
    expect(summary).toMatchObject({ sessions: 10, watches: 8, firstFile: true });
  });

  it('AD-28 unchanged: sessions below 90 % of the last file: no PutObject', async () => {
    const { dynamo } = fakeDynamo(items());
    const { s3, calls } = fakeS3({ previous: { content: JSON.stringify({ sessions: 12 }), etag: '"abc"' } });
    const err = await runStatsJob({ s3, dynamo, config: tableConfig, now, logger: recorder().logger }).catch((e: unknown) => e);
    expect((err as StatsJobError).code).toBe('INVALID_RESULT(sessions<90%)');
    expect(calls.some((c) => c.type === 'put')).toBe(false);
  });

  it.each([
    ['table missing', dynamoError('ResourceNotFoundException'), 0, 'RAW_TABLE_NOT_FOUND'],
    ['access denied', dynamoError('AccessDeniedException'), 0, 'RAW_ACCESS_DENIED'],
    ['other error on page 2', dynamoError('ThrottlingException'), 1, 'RAW_SCAN_ThrottlingException'],
  ])('%s: no PutObject, the run throws, the log holds only the code', async (_, error, failOnPage, code) => {
    const { dynamo } = fakeDynamo(items(), { pageSize: 4, error, failOnPage });
    const { s3, calls } = fakeS3({ previous: { content: JSON.stringify({ sessions: 1 }), etag: '"abc"' } });
    const { logger, lines } = recorder();
    const err = (await runStatsJob({ s3, dynamo, config: tableConfig, now, logger }).catch((e: unknown) => e)) as StatsJobError;
    expect(err).toBeInstanceOf(StatsJobError);
    expect(err.code).toBe(code);
    expect(calls.some((c) => c.type === 'put')).toBe(false);
    expect(lines.map((l) => JSON.parse(l))).toEqual([{ msg: 'stats job failed', code }]);
    const text = [err.message, err.stack, ...lines].join('\n');
    expect(text).not.toContain('windsports-events');
    for (const secret of liveSecrets()) expect(text).not.toContain(secret);
  });

  it.each([
    ['no item carries watch_id', [item({ id: 'fx-t-1', app_name: 'Windsports', ActivityStart: '1.6.2026  10:00' })]],
    ['no item at all', []],
  ])('%s: MISSING_FIELD_WATCH_ID, no PutObject', async (_, list) => {
    const { dynamo } = fakeDynamo(list);
    const { s3, calls } = fakeS3({});
    const err = (await runStatsJob({ s3, dynamo, config: tableConfig, now, logger: recorder().logger }).catch((e: unknown) => e)) as StatsJobError;
    expect(err.code).toBe('MISSING_FIELD_WATCH_ID');
    expect(calls.some((c) => c.type === 'put')).toBe(false);
  });

  it('operator failure test: event rawTable "falsch" scans that name, fails, the file stays', async () => {
    const { dynamo, scans } = fakeDynamo(items(), { error: dynamoError('AccessDeniedException') });
    const { s3, calls } = fakeS3({ previous: { content: JSON.stringify({ sessions: 1 }), etag: '"abc"' } });
    const err = (await runStatsJob({ s3, dynamo, config: tableConfig, now, logger: recorder().logger }, { rawTable: 'falsch' }).catch(
      (e: unknown) => e,
    )) as StatsJobError;
    expect(scans[0].TableName).toBe('falsch');
    expect(err.code).toBe('RAW_ACCESS_DENIED');
    expect(calls.some((c) => c.type === 'put')).toBe(false);
  });

  it('rawKey of the CSV failure test does not change the table, rawTable does not touch the CSV run', async () => {
    const { dynamo, scans } = fakeDynamo(items());
    await runStatsJob({ s3: fakeS3({}).s3, dynamo, config: tableConfig, now, logger: recorder().logger }, { rawKey: 'missing.csv' });
    expect(scans[0].TableName).toBe('windsports-events');
    const { s3, calls } = fakeS3({ raw: liveCsv });
    await runStatsJob({ s3, config: { ...config, minWatchesPerCountry: 1 }, now, logger: recorder().logger }, { rawTable: 'falsch' });
    expect(calls.find((c) => c.input.Bucket === config.rawBucket)?.input.Key).toBe('daten.csv');
  });

  it('table source without a DynamoDB client fails with a code', async () => {
    const { s3, calls } = fakeS3({});
    const err = (await runStatsJob({ s3, config: tableConfig, now, logger: recorder().logger }).catch((e: unknown) => e)) as StatsJobError;
    expect(err.code).toBe('CONFIG_DYNAMO_CLIENT');
    expect(calls.some((c) => c.type === 'put')).toBe(false);
  });

  it('E06-REQ-31: no fixture value in file or console (default logger), also with a failing scan', async () => {
    const output: string[] = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        output.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
      });
    }
    try {
      const { s3, puts } = fakeS3({});
      await runStatsJob({ s3, dynamo: fakeDynamo(items(), { pageSize: 4 }).dynamo, config: tableConfig, now });
      const failing = fakeDynamo(items(), { pageSize: 4, error: dynamoError('InternalServerError'), failOnPage: 2 }).dynamo;
      const err = (await runStatsJob({ s3: fakeS3({}).s3, dynamo: failing, config: tableConfig, now }).catch((e: unknown) => e)) as Error;
      expect(puts).toHaveLength(1);
      expect(output.length).toBeGreaterThan(1);
      const text = [puts[0].Body as string, ...output, err.message, err.stack].join('\n');
      expect(liveSecrets().length).toBeGreaterThan(20);
      for (const secret of liveSecrets()) expect(text).not.toContain(secret);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe('configuration of the source (Story 6.2)', () => {
  const base = { STAGE: 'test', DATA_BUCKET: 'fx-data-bucket', DATA_KEY: 'data/windsports-stats.json', MIN_WATCHES_PER_COUNTRY: '10' };

  it('RAW_SOURCE=table reads RAW_TABLE and ignores bucket and key', () => {
    expect(configFromEnv({ ...base, RAW_SOURCE: 'table', RAW_TABLE: 'windsports-events', RAW_BUCKET: 'x', RAW_KEY: 'y' })).toEqual({
      stage: 'test',
      rawSource: 'table',
      rawTable: 'windsports-events',
      dataBucket: 'fx-data-bucket',
      dataKey: 'data/windsports-stats.json',
      minWatchesPerCountry: 10,
    });
  });

  it('RAW_SOURCE=table without RAW_TABLE fails and names only the variable', () => {
    expect(() => configFromEnv({ ...base, RAW_SOURCE: 'table' })).toThrow(new StatsJobError('CONFIG_RAW_TABLE'));
  });

  it('RAW_SOURCE=csv needs bucket and key as in 3.2', () => {
    expect(configFromEnv({ ...base, RAW_SOURCE: 'csv', RAW_BUCKET: 'fx-raw-bucket', RAW_KEY: 'daten.csv' })).toEqual({ ...config, rawSource: 'csv' });
    expect(() => configFromEnv({ ...base, RAW_SOURCE: 'csv', RAW_KEY: 'daten.csv' })).toThrow(new StatsJobError('CONFIG_RAW_BUCKET'));
  });

  it('unknown RAW_SOURCE fails', () => {
    expect(() => configFromEnv({ ...base, RAW_SOURCE: 'excel', RAW_TABLE: 't' })).toThrow(new StatsJobError('CONFIG_RAW_SOURCE'));
  });
});
