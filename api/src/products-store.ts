// ProductStore and ShopBucket of products-admin (AD-33, AD-34, AD-39) on the table du-<stage>-orders and
// the shop bucket. Keys: PRODUCT/<slug>, CATALOG/META, PRODUCTLOG#<slug> | PRODUCTLOG#_catalog |
// PRODUCTLOG#_deleted with SK <ISO time>#<ULID>. Never Scan, never an order key: the role does not allow
// it either. Every change is one TransactWriteItems (product under the condition version, log entry,
// ADD revision 1 on CATALOG/META).
// Artikelgruppen: groups GROUP/<slug> with the log GROUPLOG#<slug> and GROUPLOG#_deleted, written the same way
// (same revision, so a group change republishes the catalogue); the seed marker of the groups is SEED/groups.
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { GetCommand, PutCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { StoredGroup } from '../../shared/src/groups.ts';
import { CATALOG_CACHE_CONTROL, CATALOG_KEY, IMAGE_CACHE_CONTROL, MAX_VARIANT_BYTES, type StoredProduct } from '../../shared/src/products.ts';
import type { CatalogMeta } from './catalog.ts';
import { productKey, type DocumentClient } from './dynamo-store.ts';
import type { SeedStore } from './products-seed.ts';
import { IMAGE_PREFIX, UPLOAD_EXPIRES_SECONDS, type DeletedGroup, type DeletedProduct, type GroupLogEntry, type ProductLogEntry, type ProductStore, type ReorderItem, type ShopBucket, type WriteResult } from './products-admin.ts';
import { ulid } from './ulid.ts';

export const META_KEY = { PK: 'CATALOG', SK: 'META' } as const;
export const DELETED_LOG = 'PRODUCTLOG#_deleted';
export const CATALOG_LOG = 'PRODUCTLOG#_catalog';
export const DELETED_GROUP_LOG = 'GROUPLOG#_deleted';
/** Key of a group record (Artikelgruppen). */
export const groupKey = (slug: string) => ({ PK: 'GROUP', SK: slug });
/** Log entries expire after two years (TTL attribute expireAt, seconds). */
export const LOG_TTL_SECONDS = 2 * 365 * 24 * 60 * 60;

export { ulid };

/** The table item of a log entry below partition (PRODUCTLOG#<slug>, …). */
export function logItem(partition: string, entry: object & { at: string }) {
  const at = Date.parse(entry.at);
  return { PK: partition, SK: `${entry.at}#${ulid(at)}`, ...entry, expireAt: Math.floor(at / 1000) + LOG_TTL_SECONDS };
}

const revisionUpdate = (tableName: string) => ({
  Update: {
    TableName: tableName,
    Key: META_KEY,
    UpdateExpression: 'ADD #revision :one',
    ExpressionAttributeNames: { '#revision': 'revision' },
    ExpressionAttributeValues: { ':one': 1 },
  },
});

function strip<T>(item: Record<string, unknown>): T {
  const { PK: _pk, SK: _sk, expireAt: _expire, ...rest } = item;
  return rest as T;
}

/** True when the transaction failed on the condition of the item at index (or any item when index is omitted). */
export function conditionFailed(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== 'TransactionCanceledException') return false;
  const reasons = (error as Error & { CancellationReasons?: { Code?: string }[] }).CancellationReasons ?? [];
  return reasons.some((r) => r?.Code === 'ConditionalCheckFailed');
}

const versionCondition = { ConditionExpression: '#version = :v', ExpressionAttributeNames: { '#version': 'version' } };

export function productsStore(client: DocumentClient, tableName: string): ProductStore {
  async function query(partition: string, options: { newestFirst?: boolean; limit?: number; consistent?: boolean } = {}) {
    const items: Record<string, unknown>[] = [];
    let startKey: Record<string, unknown> | undefined;
    do {
      const page = await client.send(
        new QueryCommand({
          TableName: tableName,
          KeyConditionExpression: 'PK = :pk',
          ExpressionAttributeValues: { ':pk': partition },
          ConsistentRead: options.consistent ?? false,
          ScanIndexForward: !options.newestFirst,
          ...(options.limit ? { Limit: options.limit - items.length } : {}),
          ...(startKey ? { ExclusiveStartKey: startKey } : {}),
        }),
      );
      items.push(...((page.Items ?? []) as Record<string, unknown>[]));
      startKey = page.LastEvaluatedKey as Record<string, unknown> | undefined;
    } while (startKey && (!options.limit || items.length < options.limit));
    return items;
  }

  async function transact(items: object[]): Promise<WriteResult> {
    try {
      await client.send(new TransactWriteCommand({ TransactItems: items as never }));
      return 'ok';
    } catch (error) {
      if (conditionFailed(error)) return 'conflict';
      throw error;
    }
  }

  return {
    async getMeta(): Promise<CatalogMeta> {
      const result = await client.send(new GetCommand({ TableName: tableName, Key: META_KEY, ConsistentRead: true }));
      const item = result.Item ?? {};
      return { revision: Number(item.revision ?? 0), publishedRevision: Number(item.publishedRevision ?? 0) };
    },

    async listProducts() {
      return (await query('PRODUCT', { consistent: true })).map((item) => strip<StoredProduct>(item));
    },

    async listGroups() {
      return (await query('GROUP', { consistent: true })).map((item) => strip<StoredGroup>(item));
    },

    async getGroup(slug) {
      const result = await client.send(new GetCommand({ TableName: tableName, Key: groupKey(slug), ConsistentRead: true }));
      return result.Item ? strip<StoredGroup>(result.Item) : undefined;
    },

    async createGroup(group, entry) {
      const result = await transact([
        { Put: { TableName: tableName, Item: { ...groupKey(group.slug), ...group }, ConditionExpression: 'attribute_not_exists(PK)' } },
        { Put: { TableName: tableName, Item: logItem(`GROUPLOG#${group.slug}`, entry) } },
        revisionUpdate(tableName),
      ]);
      return result === 'conflict' ? 'exists' : 'ok';
    },

    async updateGroup(next, expectedVersion, entry) {
      return transact([
        { Put: { TableName: tableName, Item: { ...groupKey(next.slug), ...next }, ...versionCondition, ExpressionAttributeValues: { ':v': expectedVersion } } },
        { Put: { TableName: tableName, Item: logItem(`GROUPLOG#${next.slug}`, entry) } },
        revisionUpdate(tableName),
      ]);
    },

    async deleteGroup(slug, expectedVersion, entry) {
      const deleted: DeletedGroup = { slug, by: entry.by, at: entry.at };
      return transact([
        { Delete: { TableName: tableName, Key: groupKey(slug), ...versionCondition, ExpressionAttributeValues: { ':v': expectedVersion } } },
        { Put: { TableName: tableName, Item: logItem(`GROUPLOG#${slug}`, entry) } },
        { Put: { TableName: tableName, Item: logItem(DELETED_GROUP_LOG, deleted) } },
        revisionUpdate(tableName),
      ]);
    },

    async groupHistory(slug, limit) {
      return (await query(`GROUPLOG#${slug}`, { newestFirst: true, limit })).map((item) => strip<GroupLogEntry>(item));
    },

    async deletedGroups() {
      return (await query(DELETED_GROUP_LOG, { newestFirst: true, limit: 50 })).map((item) => {
        const { slug, by, at } = strip<DeletedGroup>(item);
        return { slug, by, at };
      });
    },

    async setPublished(revision, at) {
      try {
        await client.send(
          new UpdateCommand({
            TableName: tableName,
            Key: META_KEY,
            UpdateExpression: 'SET #published = :r, #publishedAt = :at',
            ConditionExpression: 'attribute_not_exists(#published) OR #published < :r',
            ExpressionAttributeNames: { '#published': 'publishedRevision', '#publishedAt': 'publishedAt' },
            ExpressionAttributeValues: { ':r': revision, ':at': at },
          }),
        );
      } catch (error) {
        // A newer catalogue is already noted: nothing to do.
        if (!(error instanceof Error && error.name === 'ConditionalCheckFailedException')) throw error;
      }
    },

    async getProduct(slug) {
      const result = await client.send(new GetCommand({ TableName: tableName, Key: productKey(slug), ConsistentRead: true }));
      return result.Item ? strip<StoredProduct>(result.Item) : undefined;
    },

    async createProduct(product, entry) {
      const result = await transact([
        { Put: { TableName: tableName, Item: { ...productKey(product.slug), ...product }, ConditionExpression: 'attribute_not_exists(PK)' } },
        { Put: { TableName: tableName, Item: logItem(`PRODUCTLOG#${product.slug}`, entry) } },
        revisionUpdate(tableName),
      ]);
      return result === 'conflict' ? 'exists' : 'ok';
    },

    async updateProduct(next, expectedVersion, entry) {
      return transact([
        {
          Put: {
            TableName: tableName,
            Item: { ...productKey(next.slug), ...next },
            ...versionCondition,
            ExpressionAttributeValues: { ':v': expectedVersion },
          },
        },
        { Put: { TableName: tableName, Item: logItem(`PRODUCTLOG#${next.slug}`, entry) } },
        revisionUpdate(tableName),
      ]);
    },

    async deleteProduct(slug, expectedVersion, entry) {
      const deleted: DeletedProduct = { slug, by: entry.by, at: entry.at };
      return transact([
        { Delete: { TableName: tableName, Key: productKey(slug), ...versionCondition, ExpressionAttributeValues: { ':v': expectedVersion } } },
        { Put: { TableName: tableName, Item: logItem(`PRODUCTLOG#${slug}`, entry) } },
        { Put: { TableName: tableName, Item: logItem(DELETED_LOG, deleted) } },
        revisionUpdate(tableName),
      ]);
    },

    async reorder(items: readonly ReorderItem[], entry: ProductLogEntry) {
      return transact([
        ...items.map((item) =>
          item.changed
            ? {
                Put: {
                  TableName: tableName,
                  Item: { ...productKey(item.product.slug), ...item.product },
                  ...versionCondition,
                  ExpressionAttributeValues: { ':v': item.expectedVersion },
                },
              }
            : {
                ConditionCheck: {
                  TableName: tableName,
                  Key: productKey(item.product.slug),
                  ...versionCondition,
                  ExpressionAttributeValues: { ':v': item.expectedVersion },
                },
              },
        ),
        { Put: { TableName: tableName, Item: logItem(CATALOG_LOG, entry) } },
        revisionUpdate(tableName),
      ]);
    },

    async history(slug, limit) {
      return (await query(`PRODUCTLOG#${slug}`, { newestFirst: true, limit })).map((item) => strip<ProductLogEntry>(item));
    },

    async deletedProducts() {
      return (await query(DELETED_LOG, { newestFirst: true, limit: 50 })).map((item) => {
        const { slug, by, at } = strip<DeletedProduct>(item);
        return { slug, by, at };
      });
    },
  };
}

export const MARKER_KEY = { PK: 'SEED', SK: 'products' } as const;
/** Marker of the group seed (Artikelgruppen), separate from the products' one. */
export const GROUP_MARKER_KEY = { PK: 'SEED', SK: 'groups' } as const;

/** SeedStore on the table: the product store for reads and publishing, plus marker and conditional puts. */
export function seedStore(client: DocumentClient, tableName: string): SeedStore {
  const products = productsStore(client, tableName);
  return {
    getMeta: products.getMeta,
    listProducts: products.listProducts,
    listGroups: products.listGroups,
    getGroup: products.getGroup,
    setPublished: products.setPublished,
    getProduct: products.getProduct,
    // Story 2.6: the shipping migration writes like a save in the admin (version condition, log, revision).
    updateProduct: products.updateProduct,
    async getMarker() {
      const result = await client.send(new GetCommand({ TableName: tableName, Key: MARKER_KEY, ConsistentRead: true }));
      return typeof result.Item?.seedVersion === 'number' ? result.Item.seedVersion : undefined;
    },
    async putProductIfAbsent(product, entry) {
      try {
        await client.send(
          new TransactWriteCommand({
            TransactItems: [
              { Put: { TableName: tableName, Item: { ...productKey(product.slug), ...product }, ConditionExpression: 'attribute_not_exists(PK)' } },
              { Put: { TableName: tableName, Item: logItem(`PRODUCTLOG#${product.slug}`, entry) } },
              {
                Update: {
                  TableName: tableName,
                  Key: META_KEY,
                  UpdateExpression: 'ADD #revision :one',
                  ExpressionAttributeNames: { '#revision': 'revision' },
                  ExpressionAttributeValues: { ':one': 1 },
                },
              },
            ],
          }),
        );
        return 'ok';
      } catch (error) {
        if (conditionFailed(error)) return 'exists';
        throw error;
      }
    },
    async putMarker(seedVersion, at, slugs) {
      await client.send(new PutCommand({ TableName: tableName, Item: { ...MARKER_KEY, seedVersion, at, slugs: [...slugs] } }));
    },
    async getGroupMarker() {
      const result = await client.send(new GetCommand({ TableName: tableName, Key: GROUP_MARKER_KEY, ConsistentRead: true }));
      return typeof result.Item?.seedVersion === 'number' ? result.Item.seedVersion : undefined;
    },
    async putGroupIfAbsent(group, entry) {
      try {
        await client.send(
          new TransactWriteCommand({
            TransactItems: [
              { Put: { TableName: tableName, Item: { ...groupKey(group.slug), ...group }, ConditionExpression: 'attribute_not_exists(PK)' } },
              { Put: { TableName: tableName, Item: logItem(`GROUPLOG#${group.slug}`, entry) } },
              revisionUpdate(tableName),
            ],
          }),
        );
        return 'ok';
      } catch (error) {
        if (conditionFailed(error)) return 'exists';
        throw error;
      }
    },
    async putGroupMarker(seedVersion, at, slugs) {
      await client.send(new PutCommand({ TableName: tableName, Item: { ...GROUP_MARKER_KEY, seedVersion, at, slugs: [...slugs] } }));
    },
  };
}

/** The part of the S3 client the bucket uses (tests pass a fake; presigning needs a real S3Client). */
export type ObjectClient = Pick<S3Client, 'send'>;

/** Bytes of an object the API reads to check an upload (magic bytes, JPEG frame header). */
export const IMAGE_HEAD_BYTES = 64 * 1024;

/** HeadObject/GetObject of a missing key: 404, or 403 when the role may not list that key (no s3:ListBucket for it). */
function missing(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const status = (error as Error & { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  return ['NotFound', 'NoSuchKey', 'Forbidden', 'AccessDenied'].includes(error.name) || status === 404 || status === 403;
}

export function shopBucket(
  client: ObjectClient | S3Client,
  bucketName: string,
): ShopBucket & { putImage(key: string, body: Uint8Array, contentType: string, cacheControl: string): Promise<void> } {
  return {
    /**
     * AD-36: the conditions S3 enforces itself: the key (exactly), Content-Type exactly the requested type,
     * 1 to MAX_VARIANT_BYTES bytes, Cache-Control exactly IMAGE_CACHE_CONTROL; valid for 5 minutes. The URL is the
     * regional endpoint of the bucket (the client's region); the browser posts the file as the last field "file".
     */
    async presignImageUpload(key, contentType) {
      const { url, fields } = await createPresignedPost(client as S3Client, {
        Bucket: bucketName,
        Key: key,
        Conditions: [
          ['content-length-range', 1, MAX_VARIANT_BYTES],
          ['eq', '$Content-Type', contentType],
          ['eq', '$Cache-Control', IMAGE_CACHE_CONTROL],
        ],
        Fields: { 'Content-Type': contentType, 'Cache-Control': IMAGE_CACHE_CONTROL },
        Expires: UPLOAD_EXPIRES_SECONDS,
      });
      return { url, fields };
    },

    async inspectImage(key) {
      try {
        const head = await client.send(new HeadObjectCommand({ Bucket: bucketName, Key: key }));
        const object = await client.send(new GetObjectCommand({ Bucket: bucketName, Key: key, Range: `bytes=0-${IMAGE_HEAD_BYTES - 1}` }));
        const bytes = object.Body ? await object.Body.transformToByteArray() : new Uint8Array();
        return { contentType: head.ContentType ?? '', size: Number(head.ContentLength ?? 0), head: bytes.subarray(0, IMAGE_HEAD_BYTES) };
      } catch (error) {
        if (missing(error)) return undefined;
        throw error;
      }
    },

    async deleteObjects(keys) {
      for (const key of keys) {
        if (key.startsWith(IMAGE_PREFIX)) await client.send(new DeleteObjectCommand({ Bucket: bucketName, Key: key }));
      }
    },

    async listImages() {
      const objects: { key: string; lastModified: Date }[] = [];
      let token: string | undefined;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket: bucketName, Prefix: IMAGE_PREFIX, ...(token ? { ContinuationToken: token } : {}) }));
        for (const object of page.Contents ?? []) {
          if (object.Key?.startsWith(IMAGE_PREFIX)) objects.push({ key: object.Key, lastModified: object.LastModified ?? new Date(0) });
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return objects;
    },

    async putCatalog(body) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucketName,
          Key: CATALOG_KEY,
          Body: body,
          ContentType: 'application/json; charset=utf-8',
          CacheControl: CATALOG_CACHE_CONTROL,
        }),
      );
    },

    async putImage(key, body, contentType, cacheControl) {
      await client.send(new PutObjectCommand({ Bucket: bucketName, Key: key, Body: body, ContentType: contentType, CacheControl: cacheControl }));
    },

    async deleteImages(slug) {
      const prefix = `data/shop/img/${slug}/`;
      let token: string | undefined;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket: bucketName, Prefix: prefix, ...(token ? { ContinuationToken: token } : {}) }));
        for (const object of page.Contents ?? []) {
          if (object.Key?.startsWith(prefix)) await client.send(new DeleteObjectCommand({ Bucket: bucketName, Key: object.Key }));
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
    },
  };
}
