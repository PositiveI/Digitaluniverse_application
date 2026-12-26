// windsports-ingest with the real AWS SDK clients against a local HTTP stub (no AWS): checks that the error
// names, HTTP status codes and retry metadata the handler relies on come out of the SDK as the code expects
// (DynamoDB ConditionalCheckFailedException incl. an SDK retry, S3 404 NoSuchKey, 412 PreconditionFailed,
// ETag and body of GetObject). Every value is invented (fx-…).
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { S3Client } from '@aws-sdk/client-s3';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WINDSPORTS_CSV_HEADER } from '../../shared/src/windsports-events.ts';
import { ingest, type IngestConfig } from '../src/handler.ts';
import { RESPONSE_FAILED, RESPONSE_OK } from '../src/ingest.ts';
import { logCollector } from './helpers.ts';

type Reply = { status: number; headers?: Record<string, string>; body?: string };
type Route = (req: IncomingMessage, body: string) => Reply;

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise((done) => s.close(done))));
});

/** Starts a stub; `route` answers each request; returns its endpoint and the requests seen. */
async function stub(route: Route) {
  const seen: Array<{ method: string; url: string; headers: IncomingMessage['headers']; body: string }> = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      const reply = route(req, body);
      res.writeHead(reply.status, reply.headers ?? {});
      res.end(reply.body ?? '');
    });
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { endpoint: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen };
}

const credentials = { accessKeyId: 'fx-key', secretAccessKey: 'fx-secret' };
const dynamoClient = (endpoint: string) => new DynamoDBClient({ endpoint, region: 'eu-central-1', credentials, maxAttempts: 3 });
const s3Client = (endpoint: string) => new S3Client({ endpoint, region: 'eu-central-1', credentials, forcePathStyle: true, maxAttempts: 1 });

const dynamoJson = (status: number, body: unknown): Reply => ({
  status,
  headers: { 'content-type': 'application/x-amz-json-1.0' },
  body: JSON.stringify(body),
});
const CCF = { __type: 'com.amazonaws.dynamodb.v20120810#ConditionalCheckFailedException', message: 'The conditional request failed' };
const s3Error = (status: number, code: string): Reply => ({
  status,
  headers: { 'content-type': 'application/xml' },
  body: `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>fx</Message></Error>`,
});

const PAYLOAD = { id: 'fx-wire-1', watch_id: 'fx-wire-watch', app_name: 'Windsports', latitude: 46.4552, longitude: 9.7951 };
const CONTEXT = { awsRequestId: 'fx-wire-request' };
const CONFIG: IngestConfig = { tableName: 'windsports-events', csv: { bucket: 'fx-bucket', key: 'daten.csv' } };
const post = { body: JSON.stringify(PAYLOAD) };
const OLD_CSV = `${WINDSPORTS_CSV_HEADER}\nfx-old,fx-old-watch,,Windsports,,,,,,\n`;

/** S3 stub: GetObject answers `get`, PutObject answers 200 or the queued errors; records the put bodies. */
function s3Route(get: Reply, putReplies: Reply[] = []) {
  const puts: Array<{ headers: IncomingMessage['headers']; body: string }> = [];
  const route: Route = (req, body) => {
    if (req.method === 'GET') return get;
    puts.push({ headers: req.headers, body });
    return putReplies.shift() ?? { status: 200, headers: { etag: '"fx-etag-new"' } };
  };
  return { route, puts };
}

describe('windsports-ingest with the real SDK against a local stub', () => {
  it('new item: PutItem with the condition, GetObject, PutObject with If-Match on the ETag; 200', async () => {
    const dynamo = await stub(() => dynamoJson(200, {}));
    const s3 = s3Route({ status: 200, headers: { etag: '"fx-etag-0"', 'content-type': 'text/csv' }, body: OLD_CSV });
    const s3Stub = await stub(s3.route);
    const { lines, logger } = logCollector();
    const response = await ingest(post, CONTEXT, { dynamo: dynamoClient(dynamo.endpoint), s3: s3Client(s3Stub.endpoint), config: CONFIG, logger });
    expect(response).toStrictEqual(RESPONSE_OK);
    expect(dynamo.seen[0].headers['x-amz-target']).toBe('DynamoDB_20120810.PutItem');
    expect(JSON.parse(dynamo.seen[0].body)).toMatchObject({ TableName: 'windsports-events', ConditionExpression: 'attribute_not_exists(id)' });
    expect(s3.puts).toHaveLength(1);
    expect(s3.puts[0].headers['if-match']).toBe('"fx-etag-0"');
    expect(s3.puts[0].body).toBe(`${OLD_CSV}fx-wire-1,fx-wire-watch,,Windsports,,,,,46.4552,9.7951\n`);
    expect(lines).toEqual([JSON.stringify({ msg: 'recorded', csv: true, attempts: 1 })]);
  });

  it('ConditionalCheckFailedException on the first attempt: duplicate, no S3 request', async () => {
    const dynamo = await stub(() => dynamoJson(400, CCF));
    const s3Stub = await stub(() => ({ status: 500 }));
    const { lines, logger } = logCollector();
    const response = await ingest(post, CONTEXT, { dynamo: dynamoClient(dynamo.endpoint), s3: s3Client(s3Stub.endpoint), config: CONFIG, logger });
    expect(response).toStrictEqual(RESPONSE_OK);
    expect(dynamo.seen).toHaveLength(1);
    expect(s3Stub.seen).toHaveLength(0);
    expect(lines).toEqual([JSON.stringify({ msg: 'duplicate' })]);
  });

  it('500 after the write, then ConditionalCheckFailedException on the SDK retry: the CSV row is appended', async () => {
    let call = 0;
    const dynamo = await stub(() => (call++ === 0 ? dynamoJson(500, { __type: 'com.amazonaws.dynamodb.v20120810#InternalServerError', message: 'fx' }) : dynamoJson(400, CCF)));
    const s3 = s3Route({ status: 200, headers: { etag: '"fx-etag-0"' }, body: OLD_CSV });
    const s3Stub = await stub(s3.route);
    const { lines, logger } = logCollector();
    const response = await ingest(post, CONTEXT, { dynamo: dynamoClient(dynamo.endpoint), s3: s3Client(s3Stub.endpoint), config: CONFIG, logger });
    expect(response).toStrictEqual(RESPONSE_OK);
    expect(dynamo.seen).toHaveLength(2);
    expect(s3.puts).toHaveLength(1);
    expect(lines).toEqual([JSON.stringify({ msg: 'put retried, condition failed' }), JSON.stringify({ msg: 'recorded', csv: true, attempts: 1 })]);
  });

  it('table missing (ResourceNotFoundException): 500 of windsports-data, only the error name logged', async () => {
    const dynamo = await stub(() => dynamoJson(400, { __type: 'com.amazonaws.dynamodb.v20120810#ResourceNotFoundException', message: 'fx' }));
    const s3Stub = await stub(() => ({ status: 500 }));
    const { lines, logger } = logCollector();
    const response = await ingest(post, CONTEXT, { dynamo: dynamoClient(dynamo.endpoint), s3: s3Client(s3Stub.endpoint), config: CONFIG, logger });
    expect(response).toStrictEqual(RESPONSE_FAILED);
    expect(lines).toEqual([JSON.stringify({ msg: 'put failed', error: 'ResourceNotFoundException' })]);
  });

  it('daten.csv missing (404 NoSuchKey): written new with If-None-Match: *', async () => {
    const dynamo = await stub(() => dynamoJson(200, {}));
    const s3 = s3Route(s3Error(404, 'NoSuchKey'));
    const s3Stub = await stub(s3.route);
    const { logger } = logCollector();
    expect(await ingest(post, CONTEXT, { dynamo: dynamoClient(dynamo.endpoint), s3: s3Client(s3Stub.endpoint), config: CONFIG, logger })).toStrictEqual(RESPONSE_OK);
    expect(s3.puts).toHaveLength(1);
    expect(s3.puts[0].headers['if-none-match']).toBe('*');
    expect(s3.puts[0].headers['if-match']).toBeUndefined();
    expect(s3.puts[0].body.startsWith(`${WINDSPORTS_CSV_HEADER}\nfx-wire-1,`)).toBe(true);
  });

  it('412 PreconditionFailed on PutObject: read again and retried; 409 ConditionalRequestConflict too', async () => {
    const dynamo = await stub(() => dynamoJson(200, {}));
    const s3 = s3Route({ status: 200, headers: { etag: '"fx-etag-0"' }, body: OLD_CSV }, [s3Error(412, 'PreconditionFailed'), s3Error(409, 'ConditionalRequestConflict')]);
    const s3Stub = await stub(s3.route);
    const { lines, logger } = logCollector();
    expect(await ingest(post, CONTEXT, { dynamo: dynamoClient(dynamo.endpoint), s3: s3Client(s3Stub.endpoint), config: CONFIG, logger })).toStrictEqual(RESPONSE_OK);
    expect(s3.puts).toHaveLength(3);
    expect(s3Stub.seen.filter((r) => r.method === 'GET')).toHaveLength(3);
    expect(lines).toEqual([JSON.stringify({ msg: 'recorded', csv: true, attempts: 3 })]);
  });

  it('403 AccessDenied on PutObject: the item stays, 200, code with the error name only', async () => {
    const dynamo = await stub(() => dynamoJson(200, {}));
    const s3 = s3Route({ status: 200, headers: { etag: '"fx-etag-0"' }, body: OLD_CSV }, [s3Error(403, 'AccessDenied')]);
    const s3Stub = await stub(s3.route);
    const { lines, logger } = logCollector();
    expect(await ingest(post, CONTEXT, { dynamo: dynamoClient(dynamo.endpoint), s3: s3Client(s3Stub.endpoint), config: CONFIG, logger })).toStrictEqual(RESPONSE_OK);
    expect(lines).toEqual([JSON.stringify({ msg: 'csv append failed', code: 'WRITE_AccessDenied' })]);
  });
});
