// Story 2.4, AD-33/AD-39: the DynamoDB and S3 commands of products-admin and the seed: consistent Query on
// PRODUCT, one transaction per change (condition on version, log entry with TTL, ADD revision), conflicts,
// catalogue and image objects in the shop bucket. Never Scan, never an ORDER# key.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CATALOG_CACHE_CONTROL, IMAGE_ID } from '../../shared/src/products.ts';
import { LOG_TTL_SECONDS, productsStore, seedStore, shopBucket, ulid } from '../src/products-store.ts';
import { storedProduct } from './helpers.ts';

function fakeClient(answer: (name: string, input: Record<string, unknown>) => unknown = () => ({})) {
  const commands: Array<{ name: string; input: Record<string, unknown> }> = [];
  const client = {
    send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
      commands.push({ name: command.constructor.name, input: command.input });
      return answer(command.constructor.name, command.input);
    },
  };
  return { client: client as never, commands };
}

const cancelled = () =>
  Object.assign(new Error('cancelled'), { name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ConditionalCheckFailed' }, { Code: 'None' }] });

const entry = { at: '2026-12-25T10:00:00.000Z', action: 'update' as const, by: 'op', fromVersion: 1, toVersion: 2, changed: ['price'] };

describe('productsStore', () => {
  it('lists products with a consistent Query on PRODUCT over all pages, without table keys', async () => {
    const { client, commands } = fakeClient((_n, input) =>
      input.ExclusiveStartKey ? { Items: [{ PK: 'PRODUCT', SK: 'b', slug: 'b' }] } : { Items: [{ PK: 'PRODUCT', SK: 'a', slug: 'a' }], LastEvaluatedKey: { PK: 'PRODUCT', SK: 'a' } },
    );
    expect(await productsStore(client, 't').listProducts()).toEqual([{ slug: 'a' }, { slug: 'b' }]);
    expect(commands[0]).toMatchObject({ name: 'QueryCommand', input: { KeyConditionExpression: 'PK = :pk', ExpressionAttributeValues: { ':pk': 'PRODUCT' }, ConsistentRead: true } });
  });

  it('saves in one transaction: Put under version, log with TTL, ADD revision', async () => {
    const { client, commands } = fakeClient();
    const next = storedProduct({ version: 2 });
    expect(await productsStore(client, 't').updateProduct(next, 1, entry)).toBe('ok');
    const items = commands[0].input.TransactItems as Array<Record<string, Record<string, unknown>>>;
    expect(items[0].Put).toMatchObject({ Item: { PK: 'PRODUCT', SK: 'sup-board-lock', version: 2 }, ConditionExpression: '#version = :v', ExpressionAttributeValues: { ':v': 1 } });
    const log = items[1].Put.Item as Record<string, unknown>;
    expect(log.PK).toBe('PRODUCTLOG#sup-board-lock');
    expect(String(log.SK)).toMatch(/^2026-12-25T10:00:00\.000Z#[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(log.expireAt).toBe(Date.parse(entry.at) / 1000 + LOG_TTL_SECONDS);
    expect(items[2].Update).toMatchObject({ Key: { PK: 'CATALOG', SK: 'META' }, UpdateExpression: 'ADD #revision :one' });
  });

  it('a failed version condition is a conflict; other errors are thrown', async () => {
    const conflict = fakeClient(() => {
      throw cancelled();
    });
    expect(await productsStore(conflict.client, 't').updateProduct(storedProduct(), 1, entry)).toBe('conflict');
    expect(await productsStore(conflict.client, 't').deleteProduct('x', 1, { ...entry, action: 'delete' })).toBe('conflict');
    const broken = fakeClient(() => {
      throw Object.assign(new Error('x'), { name: 'InternalServerError' });
    });
    await expect(productsStore(broken.client, 't').updateProduct(storedProduct(), 1, entry)).rejects.toThrow();
  });

  it('deletes under version with log, PRODUCTLOG#_deleted and revision', async () => {
    const { client, commands } = fakeClient();
    await productsStore(client, 't').deleteProduct('sup-board-lock', 3, { ...entry, action: 'delete', before: storedProduct() });
    const items = commands[0].input.TransactItems as Array<Record<string, Record<string, unknown>>>;
    expect(items[0].Delete).toMatchObject({ Key: { PK: 'PRODUCT', SK: 'sup-board-lock' }, ExpressionAttributeValues: { ':v': 3 } });
    expect(items[1].Put.Item).toMatchObject({ PK: 'PRODUCTLOG#sup-board-lock', action: 'delete' });
    expect(items[2].Put.Item).toMatchObject({ PK: 'PRODUCTLOG#_deleted', slug: 'sup-board-lock', by: 'op', at: entry.at });
    expect(items[3].Update.Key).toEqual({ PK: 'CATALOG', SK: 'META' });
  });

  it('reorders in one transaction: Put for changed, ConditionCheck for the others, one log PRODUCTLOG#_catalog', async () => {
    const { client, commands } = fakeClient();
    await productsStore(client, 't').reorder(
      [
        { product: storedProduct({ slug: 'a', order: 10, version: 2 }), expectedVersion: 1, changed: true },
        { product: storedProduct({ slug: 'b', order: 20 }), expectedVersion: 1, changed: false },
      ],
      { ...entry, action: 'reorder' },
    );
    const items = commands[0].input.TransactItems as Array<Record<string, Record<string, unknown>>>;
    expect(Object.keys(items[0])).toEqual(['Put']);
    expect(items[1].ConditionCheck).toMatchObject({ Key: { PK: 'PRODUCT', SK: 'b' }, ExpressionAttributeValues: { ':v': 1 } });
    expect(items[2].Put.Item).toMatchObject({ PK: 'PRODUCTLOG#_catalog' });
    expect(items).toHaveLength(4);
  });

  it('history: newest first, limited; meta and publishedRevision only upwards', async () => {
    const { client, commands } = fakeClient((name) => (name === 'GetCommand' ? { Item: { revision: 5, publishedRevision: 4 } } : { Items: [{ PK: 'x', SK: 'y', expireAt: 1, action: 'seed' }] }));
    const store = productsStore(client, 't');
    expect(await store.history('a', 50)).toEqual([{ action: 'seed' }]);
    expect(commands[0].input).toMatchObject({ ExpressionAttributeValues: { ':pk': 'PRODUCTLOG#a' }, ScanIndexForward: false, Limit: 50 });
    expect(await store.getMeta()).toEqual({ revision: 5, publishedRevision: 4 });
    await store.setPublished(5, 'now');
    expect(commands.at(-1)!.input).toMatchObject({ Key: { PK: 'CATALOG', SK: 'META' }, ConditionExpression: 'attribute_not_exists(#published) OR #published < :r' });
  });

  it('ignores an older publish (condition failed)', async () => {
    const { client } = fakeClient(() => {
      throw Object.assign(new Error('c'), { name: 'ConditionalCheckFailedException' });
    });
    await expect(productsStore(client, 't').setPublished(1, 'now')).resolves.toBeUndefined();
  });

  it('seedStore: marker SEED/products, products only if absent', async () => {
    const { client, commands } = fakeClient((name) => (name === 'GetCommand' ? { Item: { seedVersion: 1 } } : {}));
    const store = seedStore(client, 't');
    expect(await store.getMarker()).toBe(1);
    expect(await store.putProductIfAbsent(storedProduct(), { at: entry.at, action: 'seed', by: 'seed', toVersion: 1 })).toBe('ok');
    const items = commands[1].input.TransactItems as Array<Record<string, Record<string, unknown>>>;
    expect(items[0].Put.ConditionExpression).toBe('attribute_not_exists(PK)');
    await store.putMarker(1, 'now', ['a']);
    expect(commands[2].input.Item).toEqual({ PK: 'SEED', SK: 'products', seedVersion: 1, at: 'now', slugs: ['a'] });
    const taken = fakeClient(() => {
      throw cancelled();
    });
    expect(await seedStore(taken.client, 't').putProductIfAbsent(storedProduct(), { at: entry.at, action: 'seed', by: 'seed' })).toBe('exists');
  });

  it('the product sources never scan and never touch ORDER# keys', () => {
    for (const file of ['products-store.ts', 'products-admin.ts', 'products-seed.ts', 'catalog.ts']) {
      const source = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
      expect(source, file).not.toMatch(/\b(ScanCommand|BatchWriteCommand)\b|ORDER#/);
    }
  });
});

describe('shopBucket', () => {
  it('writes the catalogue with JSON type and no-cache revalidation', async () => {
    const { client, commands } = fakeClient();
    await shopBucket(client, 'b').putCatalog('{}');
    expect(commands[0]).toEqual({
      name: 'PutObjectCommand',
      input: { Bucket: 'b', Key: 'data/shop/products.json', Body: '{}', ContentType: 'application/json; charset=utf-8', CacheControl: CATALOG_CACHE_CONTROL },
    });
  });

  it('deletes every object below data/shop/img/<slug>/ over all pages', async () => {
    const { client, commands } = fakeClient((name, input) => {
      if (name !== 'ListObjectsV2Command') return {};
      return input.ContinuationToken
        ? { Contents: [{ Key: 'data/shop/img/a/2-l.png' }] }
        : { Contents: [{ Key: 'data/shop/img/a/1-l.png' }, { Key: 'data/shop/img/a/1-s.png' }], IsTruncated: true, NextContinuationToken: 't' };
    });
    await shopBucket(client, 'b').deleteImages('a');
    expect(commands[0].input).toMatchObject({ Prefix: 'data/shop/img/a/' });
    expect(commands.filter((c) => c.name === 'DeleteObjectCommand').map((c) => c.input.Key)).toEqual([
      'data/shop/img/a/1-l.png',
      'data/shop/img/a/1-s.png',
      'data/shop/img/a/2-l.png',
    ]);
  });

  it('ulid: 26 characters, sortable by time', () => {
    expect(ulid(1)).toMatch(IMAGE_ID);
    expect(ulid(1000) < ulid(2000)).toBe(true);
  });
});
