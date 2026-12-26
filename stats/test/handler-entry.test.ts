// Story 6.2: the Lambda entry handler() with RAW_SOURCE=table creates a DynamoDB client and passes it
// to the job. SDK constructors are mocked (own file, so vi.mock does not leak into other tests).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { planImport } from '../../windsports/scripts/import-csv.ts';
import { fakeDynamo, item } from './dynamo-fake.ts';
import { fixture } from './helpers.ts';

const fakes = vi.hoisted(() => ({
  dynamoSend: undefined as undefined | ((command: unknown) => Promise<unknown>),
  s3Send: undefined as undefined | ((command: unknown) => Promise<unknown>),
}));

vi.mock('@aws-sdk/client-dynamodb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aws-sdk/client-dynamodb')>();
  return {
    ...actual,
    DynamoDBClient: class {
      send(command: unknown) {
        return fakes.dynamoSend!(command);
      }
    },
  };
});

vi.mock('@aws-sdk/client-s3', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@aws-sdk/client-s3')>();
  return {
    ...actual,
    S3Client: class {
      send(command: unknown) {
        return fakes.s3Send!(command);
      }
    },
  };
});

const ENV = {
  STAGE: 'test',
  RAW_SOURCE: 'table',
  RAW_TABLE: 'windsports-events',
  DATA_BUCKET: 'fx-data-bucket',
  DATA_KEY: 'data/windsports-stats.json',
  MIN_WATCHES_PER_COUNTRY: '1',
} as const;

describe('handler() with RAW_SOURCE=table', () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const name of [...Object.keys(ENV), 'RAW_BUCKET', 'RAW_KEY']) saved[name] = process.env[name];
    Object.assign(process.env, ENV);
    delete process.env.RAW_BUCKET;
    delete process.env.RAW_KEY;
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    vi.restoreAllMocks();
  });

  it('sends Scans with the real client path and returns a summary', async () => {
    const items = planImport(fixture('sessions-live.csv').toString('utf8')).items.map((e) => item(e));
    const { dynamo, scans } = fakeDynamo(items, { pageSize: 5 });
    fakes.dynamoSend = (command) => dynamo.send(command as never);
    const s3Calls: string[] = [];
    fakes.s3Send = async (command) => {
      const name = (command as object).constructor.name;
      s3Calls.push(name);
      if (name === 'GetObjectCommand') throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey', $metadata: { httpStatusCode: 404 } });
      return { ETag: '"new"' };
    };
    const { handler } = await import('../src/handler.ts');
    const summary = await handler({});
    expect(scans).toHaveLength(3);
    expect(scans[0].TableName).toBe('windsports-events');
    expect(s3Calls).toEqual(['GetObjectCommand', 'PutObjectCommand']);
    expect(summary).toMatchObject({ sessions: 10, watches: 8, firstFile: true });
  });
});
