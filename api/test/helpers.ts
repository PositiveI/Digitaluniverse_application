// Test doubles for the order core: an in-memory OrderStore with the transaction semantics of the table,
// a recording mailer and the real mail templates from content/mail.
import { readdirSync, readFileSync } from 'node:fs';
import type { StoredGroup } from '../../shared/src/groups.ts';
import type { StoredProduct } from '../../shared/src/products.ts';
import type { DeletedGroup, DeletedProduct, GroupLogEntry, ProductLogEntry, ProductStore, ShopBucket } from '../src/products-admin.ts';
import type { SeedBucket, SeedStore } from '../src/products-seed.ts';
import { validateTemplates, type MailTemplates } from '../src/mail-render.ts';
import type { IdempotencyRecord, MailLogEntry, Mailer, OrderProduct, OrderRecord, OrderStore, OutgoingMail } from '../src/orders.ts';

export function memoryOrderStore() {
  const idempotency = new Map<string, IdempotencyRecord>();
  const orders = new Map<string, OrderRecord>();
  const counters = new Map<number, number>();
  const store: OrderStore = {
    async getIdempotency(key) {
      const record = idempotency.get(key);
      return record ? { orderNumber: record.orderNumber, bodyHash: record.bodyHash } : undefined;
    },
    async getOrder(orderNumber) {
      return orders.get(orderNumber);
    },
    async nextOrderNumber(year) {
      const next = (counters.get(year) ?? 0) + 1;
      counters.set(year, next);
      return next;
    },
    async putOrder(order, record) {
      await Promise.resolve();
      if (idempotency.has(record.key) || orders.has(order.orderNumber)) return 'idempotency_exists';
      idempotency.set(record.key, record);
      orders.set(order.orderNumber, order);
      return 'ok';
    },
    async appendMailLog(orderNumber, entries: readonly MailLogEntry[]) {
      const order = orders.get(orderNumber);
      if (!order) throw new Error('missing');
      orders.set(orderNumber, { ...order, mailLog: [...order.mailLog, ...entries] });
    },
  };
  return { store, idempotency, orders, counters };
}

export function recordingMailer(fail: (mail: OutgoingMail) => Error | undefined = () => undefined) {
  const sent: OutgoingMail[] = [];
  const mailer: Mailer = {
    async send(mail) {
      const error = fail(mail);
      if (error) throw error;
      sent.push(mail);
      return { messageId: `msg-${sent.length}` };
    },
  };
  return { mailer, sent };
}

export function realTemplates(): MailTemplates {
  const dir = new URL('../../content/mail/', import.meta.url);
  const files = readdirSync(dir).filter((f) => f.endsWith('.json'));
  return validateTemplates(Object.fromEntries(files.map((f) => [f.replace(/\.json$/, ''), JSON.parse(readFileSync(new URL(f, dir), 'utf8'))])));
}

/** A product record as orders-public reads it (Story 2.4: from the table, not bundled). */
export function orderProduct(
  slug: string,
  status: OrderProduct['status'],
  price: number | null,
  de: string,
  en: string,
  shipping: number | null = 500,
): OrderProduct {
  return {
    slug,
    status,
    price,
    shipping,
    name: { de, en },
    short: { de: 'Kurz', en: 'Short' },
    description: { de: ['Absatz'], en: ['Paragraph'] },
    images: [{ alt: { de: 'Bild', en: 'Image' } }],
  };
}

export const catalog: OrderProduct[] = [
  orderProduct('sup-board-lock', 'visible', 3900, 'SUP Board Lock', 'SUP Board Lock'),
  orderProduct('nose-guard', 'visible', 2950, 'Nasenschutz', 'Nose guard'),
  orderProduct('sold', 'sold-out', 4500, 'Weg', 'Gone'),
  orderProduct('hid', 'hidden', 5000, 'Versteckt', 'Hidden'),
  orderProduct('free', 'visible', null, 'Ohne Preis', 'No price'),
];

/** loadCatalog over a list that a test may change between orders; records the requested slugs. */
export function memoryCatalog(products: OrderProduct[] = [...catalog]) {
  const requests: string[][] = [];
  const loadCatalog = async (slugs: readonly string[]) => {
    requests.push([...slugs]);
    return products.filter((p) => slugs.includes(p.slug));
  };
  return { products, requests, loadCatalog };
}

// Story 2.4: in-memory product store and shop bucket with the semantics of table and bucket.

const PRODUCT_ID_1 = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const PRODUCT_ID_2 = '01JABCDEFGHJKMNPQRSTVWXYZ1';

export function storedProduct(over: Partial<StoredProduct> = {}): StoredProduct {
  return {
    slug: 'sup-board-lock',
    order: 10,
    status: 'visible',
    price: 3900,
    shipping: 500,
    name: { de: 'SUP Board Lock', en: 'SUP Board Lock' },
    short: { de: 'Ein Schloss für dein Board.', en: 'A lock for your board.' },
    description: { de: ['Absatz eins.', 'Absatz zwei.'], en: ['Paragraph one.', 'Paragraph two.'] },
    images: [
      { id: PRODUCT_ID_1, ext: 'png', width: 700, height: 500, alt: { de: 'Schloss', en: 'Lock' } },
      { id: PRODUCT_ID_2, ext: 'png', width: 640, height: 480, alt: { de: 'Schlüssel', en: 'Key' } },
    ],
    version: 1,
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
    updatedBy: 'seed',
    ...over,
  };
}

/** Artikelgruppen: a group record with texts in both languages, no image. */
export function storedGroup(over: Partial<StoredGroup> = {}): StoredGroup {
  return {
    slug: 'outdoor',
    order: 30,
    status: 'visible',
    name: { de: 'Outdoor', en: 'Outdoor' },
    short: { de: 'Teile für draussen.', en: 'Parts for outdoors.' },
    description: { de: [], en: [] },
    seoTitle: { de: '', en: '' },
    seoDescription: { de: '', en: '' },
    image: null,
    version: 1,
    createdAt: '2026-12-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
    updatedBy: 'seed',
    ...over,
  };
}

export function memoryProductStore(initial: StoredProduct[] = [], initialGroups: StoredGroup[] = []) {
  const products = new Map(initial.map((p) => [p.slug, p]));
  const groups = new Map(initialGroups.map((g) => [g.slug, g]));
  const logs = new Map<string, ProductLogEntry[]>();
  const groupLogs = new Map<string, GroupLogEntry[]>();
  const deleted: DeletedProduct[] = [];
  const deletedGroups: DeletedGroup[] = [];
  const meta = { revision: 0, publishedRevision: 0, publishedAt: '' };
  let marker: { seedVersion: number; at: string; slugs: string[] } | undefined;
  let groupMarker: { seedVersion: number; at: string; slugs: string[] } | undefined;
  const append = (partition: string, entry: ProductLogEntry) => logs.set(partition, [...(logs.get(partition) ?? []), entry]);
  const appendGroup = (slug: string, entry: GroupLogEntry) => groupLogs.set(slug, [...(groupLogs.get(slug) ?? []), entry]);
  const store: ProductStore & SeedStore = {
    async listGroups() {
      return [...groups.values()];
    },
    async getGroup(slug) {
      return groups.get(slug);
    },
    async createGroup(group, entry) {
      if (groups.has(group.slug)) return 'exists';
      groups.set(group.slug, group);
      appendGroup(group.slug, entry);
      meta.revision++;
      return 'ok';
    },
    async updateGroup(next, expected, entry) {
      if (groups.get(next.slug)?.version !== expected) return 'conflict';
      groups.set(next.slug, next);
      appendGroup(next.slug, entry);
      meta.revision++;
      return 'ok';
    },
    async deleteGroup(slug, expected, entry) {
      if (groups.get(slug)?.version !== expected) return 'conflict';
      groups.delete(slug);
      appendGroup(slug, entry);
      deletedGroups.unshift({ slug, by: entry.by, at: entry.at });
      meta.revision++;
      return 'ok';
    },
    async groupHistory(slug, limit) {
      return [...(groupLogs.get(slug) ?? [])].reverse().slice(0, limit);
    },
    async deletedGroups() {
      return [...deletedGroups];
    },
    async getGroupMarker() {
      return groupMarker?.seedVersion;
    },
    async putGroupIfAbsent(group, entry) {
      if (groups.has(group.slug)) return 'exists';
      groups.set(group.slug, group);
      appendGroup(group.slug, entry);
      meta.revision++;
      return 'ok';
    },
    async putGroupMarker(seedVersion, at, slugs) {
      groupMarker = { seedVersion, at, slugs: [...slugs] };
    },
    async getMeta() {
      return { revision: meta.revision, publishedRevision: meta.publishedRevision };
    },
    async listProducts() {
      return [...products.values()];
    },
    async setPublished(revision, at) {
      if (revision > meta.publishedRevision) Object.assign(meta, { publishedRevision: revision, publishedAt: at });
    },
    async getProduct(slug) {
      return products.get(slug);
    },
    async createProduct(product, entry) {
      if (products.has(product.slug)) return 'exists';
      products.set(product.slug, product);
      append(product.slug, entry);
      meta.revision++;
      return 'ok';
    },
    async updateProduct(next, expected, entry) {
      if (products.get(next.slug)?.version !== expected) return 'conflict';
      products.set(next.slug, next);
      append(next.slug, entry);
      meta.revision++;
      return 'ok';
    },
    async deleteProduct(slug, expected, entry) {
      if (products.get(slug)?.version !== expected) return 'conflict';
      products.delete(slug);
      append(slug, entry);
      deleted.unshift({ slug, by: entry.by, at: entry.at });
      meta.revision++;
      return 'ok';
    },
    async reorder(items, entry) {
      if (items.some((i) => products.get(i.product.slug)?.version !== i.expectedVersion)) return 'conflict';
      for (const i of items) if (i.changed) products.set(i.product.slug, i.product);
      append('_catalog', entry);
      meta.revision++;
      return 'ok';
    },
    async history(slug, limit) {
      return [...(logs.get(slug) ?? [])].reverse().slice(0, limit);
    },
    async deletedProducts() {
      return [...deleted];
    },
    async getMarker() {
      return marker?.seedVersion;
    },
    async putProductIfAbsent(product, entry) {
      if (products.has(product.slug)) return 'exists';
      products.set(product.slug, product);
      append(product.slug, entry);
      meta.revision++;
      return 'ok';
    },
    async putMarker(seedVersion, at, slugs) {
      marker = { seedVersion, at, slugs: [...slugs] };
    },
  };
  return { store, products, groups, entries: logs, groupEntries: groupLogs, deleted, deletedGroups, meta, marker: () => marker, groupMarker: () => groupMarker };
}

export interface MemoryObject {
  readonly body: string | Uint8Array;
  readonly contentType?: string;
  readonly cacheControl?: string;
  /** Default: now (a fresh upload). */
  readonly lastModified?: Date;
}

export function memoryBucket() {
  const objects = new Map<string, MemoryObject>();
  const presigned: { key: string; contentType: string }[] = [];
  let failCatalog = false;
  const bucket: ShopBucket & SeedBucket = {
    async putCatalog(body) {
      if (failCatalog) throw Object.assign(new Error('S3 down'), { name: 'ServiceUnavailable' });
      objects.set('data/shop/products.json', { body });
    },
    async putImage(key, body, contentType, cacheControl) {
      objects.set(key, { body, contentType, cacheControl });
    },
    async deleteImages(slug) {
      for (const key of [...objects.keys()]) if (key.startsWith(`data/shop/img/${slug}/`)) objects.delete(key);
    },
    async presignImageUpload(key, contentType) {
      presigned.push({ key, contentType });
      return { url: 'https://du-test-api-shopbucket.s3.eu-central-2.amazonaws.com/', fields: { key, 'Content-Type': contentType, Policy: 'p', 'X-Amz-Signature': 's' } };
    },
    async inspectImage(key) {
      const object = objects.get(key);
      if (!object) return undefined;
      const bytes = typeof object.body === 'string' ? new TextEncoder().encode(object.body) : object.body;
      return { contentType: object.contentType ?? 'application/octet-stream', size: bytes.length, head: bytes.subarray(0, 65536) };
    },
    async deleteObjects(keys) {
      for (const key of keys) objects.delete(key);
    },
    async listImages() {
      return [...objects.entries()]
        .filter(([key]) => key.startsWith('data/shop/img/'))
        .map(([key, o]) => ({ key, lastModified: o.lastModified ?? new Date() }));
    },
  };
  return {
    bucket,
    objects,
    presigned,
    catalog: () => JSON.parse(String(objects.get('data/shop/products.json')?.body ?? 'null')),
    failCatalog: (fail: boolean) => {
      failCatalog = fail;
    },
  };
}

// Story 2.5: image files with real headers (magic bytes, size) for the upload checks.

const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** The first bytes of a PNG with the given size (IHDR). */
export function pngBytes(width: number, height: number): Uint8Array {
  return Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...be32(13), 73, 72, 68, 82, ...be32(width), ...be32(height), 8, 6, 0, 0, 0]);
}

/** The first bytes of a lossy WebP (VP8) with the given size. */
export function webpBytes(width: number, height: number): Uint8Array {
  const text = (t: string) => Array.from(t, (c) => c.charCodeAt(0));
  return Uint8Array.from([...text('RIFF'), 0, 0, 0, 0, ...text('WEBP'), ...text('VP8 '), 0, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a, width & 255, (width >> 8) & 255, height & 255, (height >> 8) & 255]);
}

/** The first bytes of a baseline JPEG with the given size (APP0, SOF0). */
export function jpegBytes(width: number, height: number): Uint8Array {
  return Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, ...new Array(14).fill(0), 0xff, 0xc0, 0, 17, 8, (height >> 8) & 255, height & 255, (width >> 8) & 255, width & 255, 3]);
}
