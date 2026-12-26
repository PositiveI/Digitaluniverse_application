// Test helpers: fake AWS clients and a log collector. Every value is invented (fx-…); no test calls AWS.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const fixturePath = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
export const fixtureText = (name: string) => readFileSync(fixturePath(name), 'utf8');

/** AWS SDK–like error; its message holds invented values that must never be logged. */
export const awsError = (name: string, status?: number) =>
  Object.assign(new Error(`${name}: fx-watch-aaa1 46.4552 fx-sess-0001 bucket fx-bucket`), {
    name,
    ...(status === undefined ? {} : { $metadata: { httpStatusCode: status } }),
  });

/** Collects log lines of a Logger. */
export function logCollector() {
  const lines: string[] = [];
  return {
    lines,
    logger: { log: (l: string) => lines.push(l), warn: (l: string) => lines.push(l), error: (l: string) => lines.push(l) },
  };
}

interface Command {
  constructor: { name: string };
  input: Record<string, unknown>;
}

/** Fake DynamoDB: PutItem with attribute_not_exists(id) on an in-memory table. */
export function fakeDynamo(options: { existing?: Iterable<string>; error?: (input: Record<string, unknown>) => Error | undefined } = {}) {
  const items = new Map<string, Record<string, { S: string }>>();
  for (const id of options.existing ?? []) items.set(id, { id: { S: id } });
  const calls: Command[] = [];
  return {
    items,
    calls,
    async send(raw: unknown): Promise<unknown> {
      const command = raw as Command;
      calls.push(command);
      if (command.constructor.name !== 'PutItemCommand') throw new Error(`unexpected ${command.constructor.name}`);
      const error = options.error?.(command.input);
      if (error) throw error;
      const item = command.input.Item as Record<string, { S: string }>;
      const id = item.id.S;
      if (command.input.ConditionExpression === 'attribute_not_exists(id)' && items.has(id)) {
        throw awsError('ConditionalCheckFailedException', 400);
      }
      items.set(id, item);
      return {};
    },
  };
}

/** Fake S3 with one object and conditional writes (If-Match / If-None-Match: *). */
export function fakeS3(options: { content?: string; getError?: Error; putErrors?: Error[] } = {}) {
  let object: { content: string; etag: string } | undefined =
    options.content === undefined ? undefined : { content: options.content, etag: '"etag-0"' };
  let version = 0;
  const putErrors = [...(options.putErrors ?? [])];
  const calls: Command[] = [];
  return {
    calls,
    get object() {
      return object;
    },
    /** Another writer replaces the object (simulates a lost race). */
    replace(content: string) {
      version += 1;
      object = { content, etag: `"etag-${version}"` };
    },
    async send(raw: unknown): Promise<unknown> {
      const command = raw as Command;
      calls.push(command);
      const input = command.input;
      if (command.constructor.name === 'GetObjectCommand') {
        if (options.getError) throw options.getError;
        if (!object) throw awsError('NoSuchKey', 404);
        const { content, etag } = object;
        return { ETag: etag, Body: { transformToString: async () => content } };
      }
      if (command.constructor.name === 'PutObjectCommand') {
        const error = putErrors.shift();
        if (error) throw error;
        if (input.IfNoneMatch === '*' && object) throw awsError('PreconditionFailed', 412);
        if (input.IfMatch !== undefined && input.IfMatch !== object?.etag) throw awsError('PreconditionFailed', 412);
        version += 1;
        object = { content: String(input.Body), etag: `"etag-${version}"` };
        return { ETag: object.etag };
      }
      throw new Error(`unexpected ${command.constructor.name}`);
    },
  };
}
