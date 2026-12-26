// E06-REQ-24 to E06-REQ-26, E06-REQ-29 to E06-REQ-32 (Story 6.2): counting from the table
// windsports-events against a fake DynamoDB client. The table items of the equality test come from the
// real 6.1 import (planImport) of the same fixture CSV the CSV reader counts.
import { describe, expect, it } from 'vitest';
import { planImport } from '../../windsports/scripts/import-csv.ts';
import { aggregate } from '../src/aggregate.ts';
import { STATS_FIELDS, validateStats } from '../src/contract.ts';
import { StatsJobError } from '../src/errors.ts';
import { aggregateTable, SCAN_ATTRIBUTE_NAMES, SCAN_PROJECTION } from '../src/table.ts';
import { dynamoError, fakeDynamo, item, type Item } from './dynamo-fake.ts';
import { body, fixture, watchesAt } from './helpers.ts';

const now = new Date('2026-12-26T02:15:04.123Z');
const TABLE = 'windsports-events';
const liveCsv = fixture('sessions-live.csv');

/** Items as the 6.1 import writes them: every first row of a trimmed id, all ten fields as strings. */
const importedItems = (): Item[] => planImport(liveCsv.toString('utf8')).items.map((event) => item(event));

/** Values of id, watch_id and coordinates in the fixture (personal data in real files). */
const secrets = () =>
  [
    ...new Set(
      planImport(liveCsv.toString('utf8')).items.flatMap((e) => [e.id, e.watch_id, e.latitude, e.longitude].map((v) => v.trim())),
    ),
  ].filter((v) => v.length >= 4 && v !== 'undefined');

describe('aggregateTable: scan (E06-REQ-24 to E06-REQ-26)', () => {
  it('reads all 3 pages, passes ExclusiveStartKey on and counts every item', async () => {
    const items = importedItems();
    expect(items.length).toBeGreaterThanOrEqual(9);
    const { dynamo, scans } = fakeDynamo(items, { pageSize: Math.ceil(items.length / 3) });
    const stats = await aggregateTable(dynamo, TABLE, { minWatchesPerCountry: 1, now });

    expect(scans).toHaveLength(3);
    expect(scans[0].ExclusiveStartKey).toBeUndefined();
    const pageSize = Math.ceil(items.length / 3);
    expect(scans[1].ExclusiveStartKey).toEqual({ id: items[pageSize - 1].id });
    expect(scans[2].ExclusiveStartKey).toEqual({ id: items[2 * pageSize - 1].id });
    // Sessions from every page: the last valid session sits on page 3.
    expect(stats.sessions).toBe(10);
    expect(stats.watches).toBe(8);
  });

  it('every scan asks for exactly id, watch_id, latitude, longitude, ActivityStart and app_name', async () => {
    const items = importedItems();
    const { dynamo, scans } = fakeDynamo(items, { pageSize: 4 });
    await aggregateTable(dynamo, TABLE, { minWatchesPerCountry: 1, now });
    expect(scans.length).toBeGreaterThan(1);
    for (const scan of scans) {
      expect(scan.TableName).toBe(TABLE);
      expect(scan.ProjectionExpression).toBe('#id, #watch_id, #latitude, #longitude, #ActivityStart, #app_name');
      expect(scan.ExpressionAttributeNames).toEqual({
        '#id': 'id',
        '#watch_id': 'watch_id',
        '#latitude': 'latitude',
        '#longitude': 'longitude',
        '#ActivityStart': 'ActivityStart',
        '#app_name': 'app_name',
      });
      expect(Object.keys(scan).sort()).toEqual(
        ['ExpressionAttributeNames', 'ProjectionExpression', 'TableName', ...(scan.ExclusiveStartKey ? ['ExclusiveStartKey'] : [])].sort(),
      );
    }
    expect(SCAN_PROJECTION).toBe(scans[0].ProjectionExpression);
    expect(SCAN_ATTRIBUTE_NAMES).toEqual(scans[0].ExpressionAttributeNames);
  });
});

describe('aggregateTable: same rules as the CSV (E06-REQ-29, E06-REQ-32)', () => {
  it.each([1, 10])('fixture CSV and its imported items give the identical file (min %i)', async (min) => {
    const fromCsv = await aggregate(body(liveCsv), { minWatchesPerCountry: min, now });
    const { dynamo } = fakeDynamo(importedItems(), { pageSize: 5 });
    const fromTable = await aggregateTable(dynamo, TABLE, { minWatchesPerCountry: min, now });
    expect(Object.keys(fromTable)).toEqual([...STATS_FIELDS]);
    expect(fromTable).toEqual(fromCsv);
  });

  it('the fixture covers the rules: duplicate, empty id, foreign app, bad coordinate, spaces, "undefined"', async () => {
    const { dynamo } = fakeDynamo(importedItems());
    const stats = await aggregateTable(dynamo, TABLE, { minWatchesPerCountry: 1, now });
    // 0001-0005, 0007, 0008, 0011, 0012 ("undefined" is a watch_id like any other, as in 3.2), 0013.
    expect(stats).toMatchObject({ sessions: 10, watches: 8, since: '2025-08', countryCount: 5 });
    expect(stats.countries).toEqual([
      { code: 'CH', watches: 2 },
      { code: 'DE', watches: 1 },
      { code: 'ES', watches: 1 },
      { code: 'IT', watches: 1 },
      { code: 'US', watches: 1 },
    ]);
    expect(validateStats(stats)).toEqual([]);
  });

  it('countries only from 10 watches, also from the table', async () => {
    const rows = [...watchesAt('silvaplana', 10), ...watchesAt('sylt', 9)];
    const { dynamo } = fakeDynamo(rows.map((r) => item(r as unknown as Record<string, string>)), { pageSize: 7 });
    const stats = await aggregateTable(dynamo, TABLE, { minWatchesPerCountry: 10, now });
    expect(stats.countries).toEqual([{ code: 'CH', watches: 10 }]);
    expect(stats.countryCount).toBe(2);
  });

  it('a missing attribute counts as empty (items of windsports-ingest store "" anyway)', async () => {
    const { dynamo } = fakeDynamo([
      item({ id: 'fx-t-1', watch_id: 'fx-t-w1', ActivityStart: '1.6.2026  10:00' }),
      item({ id: 'fx-t-2', ActivityStart: '1.6.2026  10:00' }),
    ]);
    const stats = await aggregateTable(dynamo, TABLE, { minWatchesPerCountry: 1, now });
    expect(stats).toMatchObject({ sessions: 1, watches: 1, countryCount: 0, since: '2026-06' });
  });
});

describe('aggregateTable: errors without values (E06-REQ-30, E06-REQ-31)', () => {
  const failure = async (promise: Promise<unknown>) => {
    const err = await promise.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StatsJobError);
    return err as StatsJobError;
  };

  it.each([
    ['table missing', 'ResourceNotFoundException', 0, 'RAW_TABLE_NOT_FOUND'],
    ['access denied', 'AccessDeniedException', 0, 'RAW_ACCESS_DENIED'],
    ['other error', 'ProvisionedThroughputExceededException', 0, 'RAW_SCAN_ProvisionedThroughputExceededException'],
    ['error on page 2', 'InternalServerError', 1, 'RAW_SCAN_InternalServerError'],
  ])('%s: %s gives %s', async (_, name, failOnPage, code) => {
    const { dynamo, scans } = fakeDynamo(importedItems(), { pageSize: 4, error: dynamoError(name), failOnPage });
    const err = await failure(aggregateTable(dynamo, TABLE, { minWatchesPerCountry: 1, now }));
    expect(err.code).toBe(code);
    expect(scans).toHaveLength(failOnPage + 1);
    const text = [err.message, err.stack, JSON.stringify(err)].join('\n');
    expect(text).not.toContain('windsports-events');
    for (const secret of secrets()) expect(text).not.toContain(secret);
  });

  it('error without a usable name gives RAW_SCAN_Error', async () => {
    const { dynamo } = fakeDynamo([], { error: Object.assign(new Error('fx-live-watch-1'), { name: 'bad name with spaces' }) });
    expect((await failure(aggregateTable(dynamo, TABLE, { minWatchesPerCountry: 1, now }))).code).toBe('RAW_SCAN_Error');
  });

  it.each([
    ['no item carries watch_id', [item({ id: 'fx-t-1', ActivityStart: '1.6.2026  10:00' }), item({ id: 'fx-t-2' })]],
    ['empty table', []],
  ])('%s: MISSING_FIELD_WATCH_ID', async (_, items) => {
    const { dynamo } = fakeDynamo(items);
    expect((await failure(aggregateTable(dynamo, TABLE, { minWatchesPerCountry: 1, now }))).code).toBe('MISSING_FIELD_WATCH_ID');
  });

  it('one item with watch_id "" is enough: the field exists', async () => {
    const { dynamo } = fakeDynamo([item({ id: 'fx-t-1', watch_id: '', ActivityStart: '1.6.2026  10:00' })]);
    const stats = await aggregateTable(dynamo, TABLE, { minWatchesPerCountry: 1, now });
    expect(stats.sessions).toBe(0);
  });

  it('the result holds no fixture id, watch_id or coordinate', async () => {
    const { dynamo } = fakeDynamo(importedItems(), { pageSize: 3 });
    const text = JSON.stringify(await aggregateTable(dynamo, TABLE, { minWatchesPerCountry: 1, now }));
    expect(secrets().length).toBeGreaterThan(20);
    for (const secret of secrets()) expect(text).not.toContain(secret);
  });
});
