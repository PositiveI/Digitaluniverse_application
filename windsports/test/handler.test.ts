// E06-REQ-01 to E06-REQ-09: one call of windsports-ingest against fake DynamoDB and S3 clients.
import { ConditionalCheckFailedException, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WINDSPORTS_CSV_HEADER, WINDSPORTS_EVENT_FIELDS } from '../../shared/src/windsports-events.ts';
import { configFromEnv, handler, ingest, type IngestConfig } from '../src/handler.ts';
import { RESPONSE_BODY_REQUIRED, RESPONSE_FAILED, RESPONSE_INVALID_JSON, RESPONSE_OK } from '../src/ingest.ts';
import { awsError, fakeDynamo, fakeS3, fixtureText, logCollector } from './helpers.ts';

/** Invented payload with all ten fields, as the app sends it. */
const PAYLOAD = {
  id: 'fx-sess-7a1c',
  watch_id: 'fx-watch-9f3e2d',
  watch: '006-B3290-00',
  app_name: 'Windsports',
  app_version: '4.2.0',
  ActivityStart: '26.12.2026  14:05',
  activity: 'windsurfing',
  Logo: 'fx-logo-1',
  latitude: 46.45521,
  longitude: 9.79514,
};
/** Values that must never show up in a log line or a response (E06-REQ-09). */
const SECRETS = ['fx-sess-7a1c', 'fx-watch-9f3e2d', '46.45521', '9.79514', 'fx-logo-1', 'fx-request-42'];
const CONTEXT = { awsRequestId: 'fx-request-42' };
const CSV_ON: IngestConfig = { tableName: 'windsports-events', csv: { bucket: 'fx-bucket', key: 'daten.csv' } };
const CSV_OFF: IngestConfig = { tableName: 'windsports-events' };
const EXISTING_CSV = `${WINDSPORTS_CSV_HEADER}\nfx-old-1,fx-watch-old,006-B1,Windsports,4.0.0,1.1.2026  10:00,windsurfing,,47.1,8.2\n`;

function setup(config: IngestConfig, options: { dynamo?: Parameters<typeof fakeDynamo>[0]; s3?: Parameters<typeof fakeS3>[0] } = {}) {
  const dynamo = fakeDynamo(options.dynamo);
  const s3 = fakeS3({ content: EXISTING_CSV, ...options.s3 });
  const { lines, logger } = logCollector();
  const call = (event: unknown, context = CONTEXT) =>
    ingest(event as never, context, { dynamo: dynamo as never, s3: s3 as never, config, logger });
  return { dynamo, s3, lines, call };
}

const post = (body: unknown) => ({ body: typeof body === 'string' ? body : JSON.stringify(body) });

function expectNoSecrets(lines: string[], response: unknown) {
  const text = [...lines, JSON.stringify(response)].join('\n');
  for (const secret of SECRETS) expect(text, secret).not.toContain(secret);
}

describe('responses equal windsports-data byte for byte (E06-REQ-05)', () => {
  /** The four responses exactly as index.mjs of windsports-data returns them. */
  const fixture = JSON.parse(fixtureText('windsports-data-responses.json')) as Record<'ok' | 'invalidJson' | 'bodyRequired' | 'failed', unknown>;

  it('the response constants equal the fixture of index.mjs (no extra headers)', () => {
    expect(RESPONSE_OK).toStrictEqual(fixture.ok);
    expect(RESPONSE_INVALID_JSON).toStrictEqual(fixture.invalidJson);
    expect(RESPONSE_BODY_REQUIRED).toStrictEqual(fixture.bodyRequired);
    expect(RESPONSE_FAILED).toStrictEqual(fixture.failed);
  });

  it('the handler answers exactly with the fixture responses', async () => {
    expect(await setup(CSV_OFF).call(post(PAYLOAD))).toStrictEqual(fixture.ok);
    expect(await setup(CSV_OFF).call({ body: '{nicht json' })).toStrictEqual(fixture.invalidJson);
    expect(await setup(CSV_OFF).call({})).toStrictEqual(fixture.bodyRequired);
    expect(await setup(CSV_OFF, { dynamo: { error: () => awsError('InternalServerError', 500) } }).call(post(PAYLOAD))).toStrictEqual(fixture.failed);
  });
});

describe('new call (E06-REQ-01, E06-REQ-02, E06-REQ-05)', () => {
  it('PutItem with attribute_not_exists(id) and the ten fields as strings; 200', async () => {
    const { dynamo, lines, call } = setup(CSV_OFF);
    const response = await call(post({ ...PAYLOAD, extra: 'ignored' }));
    expect(response).toEqual(RESPONSE_OK);
    expect(dynamo.calls).toHaveLength(1);
    const command = dynamo.calls[0] as unknown as PutItemCommand;
    expect(command).toBeInstanceOf(PutItemCommand);
    expect(command.input).toEqual({
      TableName: 'windsports-events',
      ConditionExpression: 'attribute_not_exists(id)',
      Item: {
        id: { S: 'fx-sess-7a1c' },
        watch_id: { S: 'fx-watch-9f3e2d' },
        watch: { S: '006-B3290-00' },
        app_name: { S: 'Windsports' },
        app_version: { S: '4.2.0' },
        ActivityStart: { S: '26.12.2026  14:05' },
        activity: { S: 'windsurfing' },
        Logo: { S: 'fx-logo-1' },
        latitude: { S: '46.45521' },
        longitude: { S: '9.79514' },
      },
    });
    expect(Object.keys(command.input.Item!).sort()).toEqual([...WINDSPORTS_EVENT_FIELDS].sort());
    expectNoSecrets(lines, response);
  });

  it('missing field and null are stored as ""; the CSV cell stays empty', async () => {
    const { Logo: _logo, ...withoutLogo } = PAYLOAD;
    const { dynamo, s3, call } = setup(CSV_ON);
    expect(await call(post({ ...withoutLogo, latitude: null }))).toEqual(RESPONSE_OK);
    const item = (dynamo.calls[0] as unknown as PutItemCommand).input.Item!;
    expect(item.Logo).toEqual({ S: '' });
    expect(item.latitude).toEqual({ S: '' });
    const lastRow = s3.object!.content.trim().split('\n').at(-1);
    expect(lastRow).toBe('fx-sess-7a1c,fx-watch-9f3e2d,006-B3290-00,Windsports,4.2.0,26.12.2026  14:05,windsurfing,,,9.79514');
  });

  it.each([
    ['missing', {}],
    ['blank', { id: '  ' }],
    ['null', { id: null }],
  ])('id %s: stored as noid-<awsRequestId>, 200, same id in the CSV row', async (_label, idPart) => {
    const { id: _id, ...rest } = PAYLOAD;
    const { dynamo, s3, call } = setup(CSV_ON);
    expect(await call(post({ ...rest, ...idPart }))).toEqual(RESPONSE_OK);
    expect((dynamo.calls[0] as unknown as PutItemCommand).input.Item!.id).toEqual({ S: 'noid-fx-request-42' });
    expect(s3.object!.content.trim().split('\n').at(-1)!.startsWith('noid-fx-request-42,')).toBe(true);
  });

  it('a JSON body that is no object (array, number) is kept as a call without fields', async () => {
    const { dynamo, call } = setup(CSV_OFF);
    expect(await call(post('[1,2]'))).toEqual(RESPONSE_OK);
    const item = (dynamo.calls[0] as unknown as PutItemCommand).input.Item!;
    expect(item.id).toEqual({ S: 'noid-fx-request-42' });
    expect(item.watch_id).toEqual({ S: '' });
  });
});

describe('duplicate (E06-REQ-03, E06-REQ-04, E06-REQ-07)', () => {
  it('ConditionalCheckFailedException: 200, existing item unchanged, no S3 call', async () => {
    const { dynamo, s3, lines, call } = setup(CSV_ON, { dynamo: { existing: ['fx-sess-7a1c'] } });
    const response = await call(post(PAYLOAD));
    expect(response).toEqual(RESPONSE_OK);
    expect(dynamo.items.get('fx-sess-7a1c')).toEqual({ id: { S: 'fx-sess-7a1c' } });
    expect(s3.calls).toHaveLength(0);
    expectNoSecrets(lines, response);
  });

  it('real SDK exception class (first attempt): treated as duplicate, no S3 call', async () => {
    const error = new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: { httpStatusCode: 400, attempts: 1 } });
    const { s3, lines, call } = setup(CSV_ON, { dynamo: { error: () => error } });
    expect(await call(post(PAYLOAD))).toStrictEqual(RESPONSE_OK);
    expect(s3.calls).toHaveLength(0);
    expect(lines).toEqual([JSON.stringify({ msg: 'duplicate' })]);
  });

  it('condition fails only on an SDK retry (first attempt wrote, answer lost): 200 and the CSV row is appended', async () => {
    // The SDK's retry middleware sets $metadata.attempts on the error it finally throws.
    const error = new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: { httpStatusCode: 400, attempts: 2 } });
    const { s3, lines, call } = setup(CSV_ON, { dynamo: { error: () => error } });
    const response = await call(post(PAYLOAD));
    expect(response).toStrictEqual(RESPONSE_OK);
    expect(s3.calls.map((c) => c.constructor.name)).toEqual(['GetObjectCommand', 'PutObjectCommand']);
    expect(s3.object!.content.trim().split('\n').at(-1)!.startsWith('fx-sess-7a1c,')).toBe(true);
    expect(lines).toEqual([JSON.stringify({ msg: 'put retried, condition failed' }), JSON.stringify({ msg: 'recorded', csv: true, attempts: 1 })]);
    expectNoSecrets(lines, response);
  });

  it('second call with the same id: one item, one CSV row', async () => {
    const { dynamo, s3, call } = setup(CSV_ON);
    await call(post(PAYLOAD));
    await call(post(PAYLOAD));
    expect(dynamo.items.size).toBe(1);
    expect(s3.object!.content.trim().split('\n')).toHaveLength(3);
  });
});

describe('bad requests (E06-REQ-05)', () => {
  it.each([
    ['no body', {}],
    ['body null', { body: null }],
    ['body empty', { body: '' }],
    ['JSON null', { body: 'null' }],
    ['event null', null],
  ])('%s: 400 body required, nothing written', async (_label, event) => {
    const { dynamo, s3, call } = setup(CSV_ON);
    expect(await call(event)).toEqual(RESPONSE_BODY_REQUIRED);
    expect(dynamo.calls).toHaveLength(0);
    expect(s3.calls).toHaveLength(0);
  });

  it('invalid JSON: 400 invalid JSON, nothing written, nothing of the body logged', async () => {
    const { dynamo, lines, call } = setup(CSV_ON);
    const response = await call({ body: '{nicht json fx-watch-9f3e2d' });
    expect(response).toEqual(RESPONSE_INVALID_JSON);
    expect(dynamo.calls).toHaveLength(0);
    expectNoSecrets(lines, response);
  });
});

describe('table fails (E06-REQ-06)', () => {
  it('any other PutItem error: 500, no S3 call, only the error name logged', async () => {
    const { s3, lines, call } = setup(CSV_ON, { dynamo: { error: () => awsError('ProvisionedThroughputExceededException', 400) } });
    const response = await call(post(PAYLOAD));
    expect(response).toEqual(RESPONSE_FAILED);
    expect(s3.calls).toHaveLength(0);
    expect(lines.join('\n')).toContain('ProvisionedThroughputExceededException');
    expectNoSecrets(lines, response);
  });

  it('an error without a usable name is logged as Error', async () => {
    const { lines, call } = setup(CSV_OFF, { dynamo: { error: () => Object.assign(new Error('fx-watch-9f3e2d'), { name: 'weird name: fx-watch-9f3e2d' }) } });
    expect(await call(post(PAYLOAD))).toEqual(RESPONSE_FAILED);
    expect(lines).toEqual([JSON.stringify({ msg: 'put failed', error: 'Error' })]);
  });
});

describe('double writing to daten.csv (E06-REQ-07, E06-REQ-08)', () => {
  it('switch on: Get + conditional Put, exactly one row more in header order', async () => {
    const { s3, call } = setup(CSV_ON);
    expect(await call(post(PAYLOAD))).toEqual(RESPONSE_OK);
    expect(s3.calls.map((c) => c.constructor.name)).toEqual(['GetObjectCommand', 'PutObjectCommand']);
    const put = s3.calls[1].input;
    expect(put).toMatchObject({ Bucket: 'fx-bucket', Key: 'daten.csv', ContentType: 'text/csv', IfMatch: '"etag-0"' });
    const before = EXISTING_CSV.trim().split('\n');
    const after = s3.object!.content.split('\n');
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.slice(before.length)).toEqual([
      'fx-sess-7a1c,fx-watch-9f3e2d,006-B3290-00,Windsports,4.2.0,26.12.2026  14:05,windsurfing,fx-logo-1,46.45521,9.79514',
      '',
    ]);
  });

  it('switch off: no S3 call', async () => {
    const { s3, call } = setup(CSV_OFF);
    expect(await call(post(PAYLOAD))).toEqual(RESPONSE_OK);
    expect(s3.calls).toHaveLength(0);
  });

  it('PutObject fails: the item stays, 200, only the error name logged', async () => {
    const { dynamo, lines, call } = setup(CSV_ON, { s3: { putErrors: [awsError('AccessDenied', 403)] } });
    const response = await call(post(PAYLOAD));
    expect(response).toEqual(RESPONSE_OK);
    expect(dynamo.items.has('fx-sess-7a1c')).toBe(true);
    expect(lines).toContain(JSON.stringify({ msg: 'csv append failed', code: 'WRITE_AccessDenied' }));
    expectNoSecrets(lines, response);
  });

  it('GetObject fails: the item stays, 200', async () => {
    const { dynamo, lines, call } = setup(CSV_ON, { s3: { getError: awsError('SlowDown', 503) } });
    expect(await call(post(PAYLOAD))).toEqual(RESPONSE_OK);
    expect(dynamo.items.size).toBe(1);
    expect(lines).toContain(JSON.stringify({ msg: 'csv append failed', code: 'READ_SlowDown' }));
  });
});

describe('configuration from the environment', () => {
  it('CSV_ENABLED true needs bucket and key; false needs only the table', () => {
    expect(configFromEnv({ TABLE_NAME: 'windsports-events', CSV_ENABLED: 'true', CSV_BUCKET: 'fx-bucket', CSV_KEY: 'daten.csv' })).toEqual(CSV_ON);
    expect(configFromEnv({ TABLE_NAME: 'windsports-events', CSV_ENABLED: 'false' })).toEqual(CSV_OFF);
    expect(() => configFromEnv({ TABLE_NAME: 'windsports-events', CSV_ENABLED: 'yes' })).toThrow('CONFIG_CSV_ENABLED');
    expect(() => configFromEnv({ TABLE_NAME: 'windsports-events', CSV_ENABLED: 'true' })).toThrow('CONFIG_CSV_BUCKET');
    expect(() => configFromEnv({ CSV_ENABLED: 'false' })).toThrow('CONFIG_TABLE_NAME');
  });

  describe('handler without configuration', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    it('answers 500 and logs only the code', async () => {
      vi.stubEnv('TABLE_NAME', '');
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      expect(await handler(post(PAYLOAD), CONTEXT)).toEqual(RESPONSE_FAILED);
      expect(error).toHaveBeenCalledWith(JSON.stringify({ msg: 'config error', code: 'CONFIG_TABLE_NAME' }));
    });
  });
});
