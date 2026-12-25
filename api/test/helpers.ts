// Test doubles for the order core: an in-memory OrderStore with the transaction semantics of the table,
// a recording mailer and the real mail templates from content/mail.
import { readdirSync, readFileSync } from 'node:fs';
import type { StoredProduct } from '../../shared/src/products.ts';
import type { DeletedProduct, ProductLogEntry, ProductStore, ShopBucket } from '../src/products-admin.ts';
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
export function orderProduct(slug: string, status: OrderProduct['status'], price: number | null, de: string, en: string): OrderProduct {
  return {
    slug,
    status,
    price,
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

export function memoryProductStore(initial: StoredProduct[] = []) {
  const products = new Map(initial.map((p) => [p.slug, p]));
  const logs = new Map<string, ProductLogEntry[]>();
  const deleted: DeletedProduct[] = [];
  const meta = { revision: 0, publishedRevision: 0, publishedAt: '' };
  let marker: { seedVersion: number; at: string; slugs: string[] } | undefined;
  const append = (partition: string, entry: ProductLogEntry) => logs.set(partition, [...(logs.get(partition) ?? []), entry]);
  const store: ProductStore & SeedStore = {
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
  return { store, products, entries: logs, deleted, meta, marker: () => marker };
}

export function memoryBucket() {
  const objects = new Map<string, { body: string | Uint8Array; contentType?: string; cacheControl?: string }>();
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
  };
  return {
    bucket,
    objects,
    catalog: () => JSON.parse(String(objects.get('data/shop/products.json')?.body ?? 'null')),
    failCatalog: (fail: boolean) => {
      failCatalog = fail;
    },
  };
}
