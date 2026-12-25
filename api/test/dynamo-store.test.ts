// OrderStore on DynamoDB (arch «Data schema», AD-17): only GetItem, UpdateItem and a transaction of two
// conditional Puts on IDEMP#, COUNTER# and ORDER# keys; never Query, Scan or DeleteItem.
import { readFileSync } from 'node:fs';
import { GetCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { describe, expect, it } from 'vitest';
import { dynamoStore, productReader } from '../src/dynamo-store.ts';
import type { OrderRecord } from '../src/orders.ts';

function fakeClient(answer: (command: unknown) => unknown = () => ({})) {
  const commands: Array<{ name: string; input: Record<string, unknown> }> = [];
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      commands.push({ name: command.constructor.name, input: command.input });
      return answer(command);
    },
  };
  return { client: client as never, commands };
}

const order = { PK: 'ORDER#DU-2026-0001', orderNumber: 'DU-2026-0001' } as unknown as OrderRecord;

describe('dynamoStore', () => {
  it('reads idempotency and order with consistent GetItem', async () => {
    const { client, commands } = fakeClient((c) => (c instanceof GetCommand ? { Item: { orderNumber: 'DU-2026-0001', bodyHash: 'h' } } : {}));
    const store = dynamoStore(client, 'du-test-orders');
    expect(await store.getIdempotency('k')).toEqual({ orderNumber: 'DU-2026-0001', bodyHash: 'h' });
    await store.getOrder('DU-2026-0001');
    expect(commands.map((c) => [c.name, c.input.Key, c.input.ConsistentRead])).toEqual([
      ['GetCommand', { PK: 'IDEMP#k', SK: 'IDEMP' }, true],
      ['GetCommand', { PK: 'ORDER#DU-2026-0001', SK: 'ORDER' }, true],
    ]);
  });

  it('counts with an atomic ADD on COUNTER#ORDER#<year>', async () => {
    const { client, commands } = fakeClient((c) => (c instanceof UpdateCommand ? { Attributes: { last: 7 } } : {}));
    expect(await dynamoStore(client, 't').nextOrderNumber(2026)).toBe(7);
    expect(commands[0].input).toMatchObject({ Key: { PK: 'COUNTER#ORDER#2026', SK: 'COUNTER' }, UpdateExpression: 'ADD #last :one' });
  });

  it('writes idempotency and order in one transaction, both only if new', async () => {
    const { client, commands } = fakeClient();
    const result = await dynamoStore(client, 't').putOrder(order, { key: 'k', orderNumber: 'DU-2026-0001', bodyHash: 'h', expireAt: 99 });
    expect(result).toBe('ok');
    expect(commands[0].name).toBe('TransactWriteCommand');
    const items = commands[0].input.TransactItems as Array<{ Put: { Item: Record<string, unknown>; ConditionExpression: string } }>;
    expect(items.map((i) => i.Put.Item.PK)).toEqual(['IDEMP#k', 'ORDER#DU-2026-0001']);
    expect(items[0].Put.Item).toMatchObject({ SK: 'IDEMP', expireAt: 99, bodyHash: 'h' });
    for (const i of items) expect(i.Put.ConditionExpression).toBe('attribute_not_exists(PK)');
  });

  it('reports a taken idempotency key; other failures are thrown', async () => {
    const cancelled = Object.assign(new Error('cancelled'), { name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }] });
    const taken = fakeClient((c) => {
      if (c instanceof TransactWriteCommand) throw cancelled;
      return {};
    });
    expect(await dynamoStore(taken.client, 't').putOrder(order, { key: 'k', orderNumber: 'x', bodyHash: 'h', expireAt: 1 })).toBe('idempotency_exists');
    const other = fakeClient(() => {
      throw Object.assign(new Error('x'), { name: 'ProvisionedThroughputExceededException' });
    });
    await expect(dynamoStore(other.client, 't').putOrder(order, { key: 'k', orderNumber: 'x', bodyHash: 'h', expireAt: 1 })).rejects.toThrow();
  });

  it('appends to mailLog with list_append on an existing order', async () => {
    const { client, commands } = fakeClient();
    const store = dynamoStore(client, 't');
    await store.appendMailLog('DU-2026-0001', []);
    expect(commands).toHaveLength(0);
    await store.appendMailLog('DU-2026-0001', [{ template: 'ordered', at: 'now', ok: true }]);
    expect(commands[0].input).toMatchObject({
      Key: { PK: 'ORDER#DU-2026-0001', SK: 'ORDER' },
      ConditionExpression: 'attribute_exists(PK)',
    });
    expect(String(commands[0].input.UpdateExpression)).toContain('list_append');
  });

  it('Story 2.4: reads products with a consistent BatchGetItem on PRODUCT/<slug> and retries unprocessed keys', async () => {
    let call = 0;
    const { client, commands } = fakeClient(() => {
      call++;
      return call === 1
        ? { Responses: { t: [{ slug: 'a', price: 100 }] }, UnprocessedKeys: { t: { Keys: [{ PK: 'PRODUCT', SK: 'b' }] } } }
        : { Responses: { t: [{ slug: 'b', price: 200 }] } };
    });
    const waits: number[] = [];
    const read = productReader(client, 't', async (ms) => {
      waits.push(ms);
    });
    expect((await read(['a', 'b', 'a'])).map((p) => p.slug)).toEqual(['a', 'b']);
    expect(commands.map((c) => c.name)).toEqual(['BatchGetCommand', 'BatchGetCommand']);
    expect(commands[0].input).toEqual({ RequestItems: { t: { Keys: [{ PK: 'PRODUCT', SK: 'a' }, { PK: 'PRODUCT', SK: 'b' }], ConsistentRead: true } } });
    expect(commands[1].input).toEqual({ RequestItems: { t: { Keys: [{ PK: 'PRODUCT', SK: 'b' }], ConsistentRead: true } } });
    expect(waits).toHaveLength(1);
    const stuck = fakeClient(() => ({ Responses: { t: [] }, UnprocessedKeys: { t: { Keys: [{ PK: 'PRODUCT', SK: 'x' }] } } }));
    await expect(productReader(stuck.client, 't', async () => {})(['x'])).rejects.toThrow(/unprocessed/);
    expect(await productReader(stuck.client, 't')([])).toEqual([]);
  });

  it('the API source never queries, scans or deletes', () => {
    for (const file of ['dynamo-store.ts', 'orders.ts', 'orders-public.ts']) {
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
      expect(source, file).not.toMatch(/\b(QueryCommand|ScanCommand|DeleteCommand|DeleteItemCommand|BatchWriteCommand|BatchWriteItemCommand)\b/);
    }
  });
});
