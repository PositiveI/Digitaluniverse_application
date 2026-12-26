// Story 6.3 (E06-REQ-34 to E06-REQ-42): GET /api/admin/windsports scans every page of windsports-events with
// a projection on nine attributes, answers with the report (no id, no watch_id, rounded points) and on a
// failure with 503 raw_table_missing or 500 internal, without a partial result and without values in the log.
// All ids, watch ids and coordinates below are invented.
import { ScanCommand, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { describe, expect, it } from 'vitest';
import type { WindsportsReport } from '../../shared/src/windsports-report.ts';
import { createWindsportsHandler, REPORT_ATTRIBUTE_NAMES, REPORT_PROJECTION, WINDSPORTS_ROUTE_KEY, type WindsportsLogEntry } from '../src/windsports-admin.ts';

const now = new Date('2026-12-26T10:00:00Z');
const TABLE = 'windsports-events';

type Item = Record<string, AttributeValue>;
const item = (fields: Record<string, string>): Item => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, { S: v }]));

const page1: Item[] = [
  item({ id: 'fx-secret-id-1', watch_id: 'fx-secret-watch-1', latitude: '46.478512', longitude: '9.812345', ActivityStart: '3.11.2026  14:05', app_name: 'Windsports', activity: 'Kitesurf', app_version: '2.1', watch: 'fenix7' }),
  item({ id: 'fx-secret-id-2', watch_id: 'fx-secret-watch-2', latitude: '46.478987', longitude: '9.811987', ActivityStart: '1.12.2026  10:00', app_name: 'Windsports', activity: 'Windsurf', app_version: '2.2', watch: 'epix2' }),
];
const page2: Item[] = [
  { ...item({ id: 'fx-secret-id-3', watch_id: 'fx-secret-watch-1', ActivityStart: '2.12.2026  10:00', app_name: '' }), latitude: { N: '36.0143' }, longitude: { N: '-5.6044' } },
  item({ id: 'fx-secret-id-4', watch_id: '', latitude: '46.5', longitude: '9.8', ActivityStart: '2.12.2026' }),
];

/** Fake DynamoDB: answers the pages in order, or throws `failOn` at the given call (0-based). */
function fakeDynamo(pages: Item[][], fail?: { at: number; error: Error }) {
  const inputs: ScanCommand['input'][] = [];
  return {
    inputs,
    async send(command: ScanCommand) {
      expect(command).toBeInstanceOf(ScanCommand);
      const call = inputs.length;
      inputs.push(command.input);
      if (fail && fail.at === call) throw fail.error;
      const last = call === pages.length - 1;
      return { Items: pages[call], ...(last ? {} : { LastEvaluatedKey: { id: { S: `fx-key-${call}` } } }) };
    },
  };
}

function sdkError(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

function handlerWith(dynamo: ReturnType<typeof fakeDynamo>) {
  const logs: WindsportsLogEntry[] = [];
  const handle = createWindsportsHandler({ dynamo, table: TABLE, now: () => now, log: (e) => logs.push(e) });
  return { handle, logs };
}

describe('GET /api/admin/windsports', () => {
  it('scan paging and projection: scans every page, passing ExclusiveStartKey, with a projection on exactly nine attributes', async () => {
    const dynamo = fakeDynamo([page1, page2]);
    const { handle, logs } = handlerWith(dynamo);
    const response = await handle({ routeKey: WINDSPORTS_ROUTE_KEY });
    expect(response.statusCode).toBe(200);
    expect(response.headers).toEqual({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    expect(dynamo.inputs).toHaveLength(2);
    expect(dynamo.inputs[0].ExclusiveStartKey).toBeUndefined();
    expect(dynamo.inputs[1].ExclusiveStartKey).toEqual({ id: { S: 'fx-key-0' } });
    for (const input of dynamo.inputs) {
      expect(input.TableName).toBe(TABLE);
      expect(input.ProjectionExpression).toBe(REPORT_PROJECTION);
      expect(input.ExpressionAttributeNames).toEqual(REPORT_ATTRIBUTE_NAMES);
      // No filter, no limit, nothing else: only the documented keys of a plain Scan.
      for (const key of Object.keys(input)) expect(['ExclusiveStartKey', 'ExpressionAttributeNames', 'ProjectionExpression', 'TableName']).toContain(key);
    }
    expect(Object.values(REPORT_ATTRIBUTE_NAMES).sort()).toEqual(['ActivityStart', 'activity', 'app_name', 'app_version', 'id', 'latitude', 'longitude', 'watch', 'watch_id'].sort());

    const report = JSON.parse(response.body) as WindsportsReport;
    expect(report.totals).toEqual({ sessions: 3, watches: 2, countries: 2, undatedSessions: 0 });
    expect(report.months.map((m) => [m.month, m.sessions, m.watches])).toEqual([
      ['2026-11', 1, 1],
      ['2026-12', 2, 2],
    ]);
    expect(report.points).toEqual([
      { lat: 46.479, lon: 9.812, sessions: 2 },
      { lat: 36.014, lon: -5.604, sessions: 1 },
    ]);
    expect(logs).toEqual([]);
  });

  it('E06-REQ-41: the answer holds no id or watch_id value or key and no unrounded coordinate', async () => {
    const { handle } = handlerWith(fakeDynamo([page1, page2]));
    const { body } = await handle({ routeKey: WINDSPORTS_ROUTE_KEY });
    for (const value of ['fx-secret', 'fx-key', '46.478512', '9.812345', '46.478987', '9.811987', '36.0143', '-5.6044', '46.5,', '9.8,']) {
      expect(body).not.toContain(value);
    }
    expect(body).not.toMatch(/"(id|watch_id)":/);
  });

  it('another route answers 404 not_found without scanning', async () => {
    const dynamo = fakeDynamo([page1]);
    const { handle } = handlerWith(dynamo);
    for (const routeKey of ['GET /api/admin/windsports/x', 'POST /api/admin/windsports', 'ANY /api/admin/{proxy+}']) {
      const response = await handle({ routeKey });
      expect(response.statusCode).toBe(404);
      expect(JSON.parse(response.body).error.code).toBe('not_found');
    }
    expect(dynamo.inputs).toEqual([]);
  });

  it('E06-REQ-42/47: a missing table answers 503 raw_table_missing; the log names only the error', async () => {
    const { handle, logs } = handlerWith(fakeDynamo([page1], { at: 0, error: sdkError('ResourceNotFoundException', 'Requested resource not found: Table: windsports-events not found') }));
    const response = await handle({ routeKey: WINDSPORTS_ROUTE_KEY });
    expect(response.statusCode).toBe(503);
    expect(JSON.parse(response.body)).toEqual({ error: { code: 'raw_table_missing', message: expect.any(String) } });
    expect(logs).toEqual([{ msg: 'windsports raw table missing', code: 'ResourceNotFoundException' }]);
    expect(response.body).not.toContain('Requested resource');
  });

  it('E06-REQ-42/47: another error, also on page 2, answers 500 internal without partial result; nothing of the message in log or answer', async () => {
    const leaky = 'Item {"id":"fx-secret-id-3","watch_id":"fx-secret-watch-1","latitude":"36.0143"} failed';
    for (const at of [0, 1]) {
      const { handle, logs } = handlerWith(fakeDynamo([page1, page2], { at, error: sdkError('ProvisionedThroughputExceededException', leaky) }));
      const response = await handle({ routeKey: WINDSPORTS_ROUTE_KEY });
      expect(response.statusCode).toBe(500);
      expect(JSON.parse(response.body)).toEqual({ error: { code: 'internal', message: 'Internal error, try again.' } });
      expect(logs).toEqual([{ msg: 'windsports report failed', code: 'ProvisionedThroughputExceededException' }]);
      const out = response.body + JSON.stringify(logs);
      for (const value of ['fx-secret', '36.0143', '46.47', 'Kitesurf', 'totals', 'points']) expect(out).not.toContain(value);
    }
  });

  it('an error with a strange name is logged as Error', async () => {
    const { handle, logs } = handlerWith(fakeDynamo([page1], { at: 0, error: sdkError('bad name 46.47,9.81', 'x') }));
    expect((await handle({ routeKey: WINDSPORTS_ROUTE_KEY })).statusCode).toBe(500);
    expect(logs).toEqual([{ msg: 'windsports report failed', code: 'Error' }]);
  });
});
