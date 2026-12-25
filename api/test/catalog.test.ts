// Story 2.4, AD-34: publishing /data/shop/products.json after a change (revision loop, at most 3 rounds,
// failure = ok false, publishedRevision only upwards).
import { describe, expect, it } from 'vitest';
import { parsePublicCatalog } from '../../shared/src/products.ts';
import { publishCatalog, PUBLISH_ROUNDS } from '../src/catalog.ts';
import { memoryBucket, memoryProductStore, storedProduct } from './helpers.ts';

const NOW = new Date('2026-12-25T10:00:00.000Z');

describe('publishCatalog', () => {
  it('writes the listed products with the current revision and notes it as published', async () => {
    const db = memoryProductStore([storedProduct(), storedProduct({ slug: 'hid', status: 'hidden', order: 5 })]);
    db.meta.revision = 4;
    const s3 = memoryBucket();
    expect(await publishCatalog({ store: db.store, bucket: s3.bucket, now: () => NOW, log: () => {} })).toEqual({ ok: true, revision: 4 });
    const file = s3.catalog();
    expect(parsePublicCatalog(file)).toBeDefined();
    expect(file).toMatchObject({ schema: 1, revision: 4, generatedAt: NOW.toISOString(), hidden: ['hid'] });
    expect(file.products.map((p: { slug: string }) => p.slug)).toEqual(['sup-board-lock']);
    expect(db.meta).toMatchObject({ publishedRevision: 4, publishedAt: NOW.toISOString() });
  });

  it('writes again when another change landed meanwhile (newest file wins), at most 3 rounds', async () => {
    const db = memoryProductStore([storedProduct()]);
    const s3 = memoryBucket();
    let writes = 0;
    const put = s3.bucket.putCatalog;
    s3.bucket.putCatalog = async (body) => {
      writes++;
      if (writes === 1) {
        db.products.set('sup-board-lock', storedProduct({ price: 4250, version: 2 }));
        db.meta.revision++;
      }
      return put(body);
    };
    expect(await publishCatalog({ store: db.store, bucket: s3.bucket, now: () => NOW, log: () => {} })).toEqual({ ok: true, revision: 1 });
    expect(writes).toBe(2);
    expect(s3.catalog().products[0].price).toBe(4250);

    // A change after every write: stops after PUBLISH_ROUNDS.
    let rounds = 0;
    s3.bucket.putCatalog = async (body) => {
      rounds++;
      db.meta.revision++;
      return put(body);
    };
    await publishCatalog({ store: db.store, bucket: s3.bucket, now: () => NOW, log: () => {} });
    expect(rounds).toBe(PUBLISH_ROUNDS);
  });

  it('an S3 or table failure answers ok false and logs only the error code', async () => {
    const db = memoryProductStore([storedProduct()]);
    db.meta.revision = 2;
    const s3 = memoryBucket();
    s3.failCatalog(true);
    const logs: unknown[] = [];
    expect(await publishCatalog({ store: db.store, bucket: s3.bucket, now: () => NOW, log: (e) => logs.push(e) })).toEqual({ ok: false, revision: 2 });
    expect(db.meta.publishedRevision).toBe(0);
    expect(logs).toEqual([{ level: 'error', event: 'catalog_publish_failed', code: 'ServiceUnavailable', revision: 2 }]);
  });
});
