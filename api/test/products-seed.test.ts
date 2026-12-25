// Story 2.4, AD-40 «Übernahme»: the seed writes the four products once, hidden, with images l and s, log
// «seed», marker and catalogue; never overwrites, a deleted product does not come back, Delete does nothing.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IMAGE_CACHE_CONTROL, type StoredProduct } from '../../shared/src/products.ts';
import { seedProducts, SEED_VERSION } from '../../shared/src/seed.ts';
import { createProductsHandler } from '../src/products-admin.ts';
import { createSeedHandler, runSeed, type SeedBundle } from '../src/products-seed.ts';
import { memoryBucket, memoryProductStore, storedProduct } from './helpers.ts';

const NOW = new Date('2026-12-25T06:00:00.000Z');
const content = fileURLToPath(new URL('../../content', import.meta.url));

function bundle(wwwRules = false): SeedBundle {
  const data = seedProducts(content, { wwwRules, now: NOW });
  return { seedVersion: SEED_VERSION, products: data.products, images: data.images.map((i) => ({ keys: i.keys, base64: i.bytes.toString('base64') })) };
}

function setup(initial = memoryProductStore()) {
  const s3 = memoryBucket();
  const deps = { store: initial.store, bucket: s3.bucket, data: bundle(), now: () => NOW, log: () => {} };
  return { db: initial, s3, deps };
}

describe('products seed', () => {
  it('E04-REQ-63: first run writes 4 hidden products (version 1, by seed), images l and s, log seed, marker, catalogue', async () => {
    const { db, s3, deps } = setup();
    const result = await createSeedHandler(deps)({ RequestType: 'Create' });
    expect(result.PhysicalResourceId).toBe('du-products-seed');
    expect([...db.products.keys()].sort()).toEqual(['action-cam-hardcase', 'ebike-chain-butler', 'sup-board-lock', 'windsurf-nose-guard']);
    for (const p of db.products.values()) {
      expect(p).toMatchObject({ status: 'hidden', version: 1, updatedBy: 'seed', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() });
      expect(db.entries.get(p.slug)).toEqual([{ at: NOW.toISOString(), action: 'seed', by: 'seed', toVersion: 1 }]);
      for (const image of p.images) {
        for (const variant of ['l', 's']) {
          const object = s3.objects.get(`data/shop/img/${p.slug}/${image.id}-${variant}.png`);
          expect(object?.contentType).toBe('image/png');
          expect(object?.cacheControl).toBe(IMAGE_CACHE_CONTROL);
        }
      }
    }
    expect(db.marker()).toMatchObject({ seedVersion: 1, at: NOW.toISOString() });
    expect(db.marker()!.slugs).toHaveLength(4);
    expect(s3.catalog()).toMatchObject({ schema: 1, revision: 4, products: [] });
    expect(s3.catalog().hidden).toHaveLength(4);
  });

  it('runs once: with the marker nothing is written, a deleted product does not come back', async () => {
    const { db, deps } = setup();
    await runSeed(deps);
    db.products.delete('sup-board-lock');
    db.products.set('ebike-chain-butler', storedProduct({ slug: 'ebike-chain-butler', price: 4250, version: 5 }));
    const again = await createSeedHandler(deps)({ RequestType: 'Update', PhysicalResourceId: 'du-products-seed' });
    expect(again.Data?.seeded).toBe('');
    expect(db.products.has('sup-board-lock')).toBe(false);
    expect(db.products.get('ebike-chain-butler')!.version).toBe(5);
  });

  it('without marker an existing product stays untouched (no overwrite, no images)', async () => {
    const db = memoryProductStore([storedProduct({ version: 7, price: 4250 })]);
    const { s3, deps } = setup(db);
    const result = await runSeed(deps);
    expect(result.skipped).toEqual(['sup-board-lock']);
    expect(result.seeded).toHaveLength(3);
    expect(db.products.get('sup-board-lock')).toMatchObject({ version: 7, price: 4250 });
    expect([...s3.objects.keys()].some((k) => k.startsWith('data/shop/img/sup-board-lock/'))).toBe(false);
  });

  it('Delete of the stack does nothing', async () => {
    const { db, s3, deps } = setup();
    expect(await createSeedHandler(deps)({ RequestType: 'Delete', PhysicalResourceId: 'du-products-seed' })).toEqual({ PhysicalResourceId: 'du-products-seed' });
    expect(db.products.size).toBe(0);
    expect(s3.objects.size).toBe(0);
  });

  it('«Übernahme verbirgt»: after the seed, PUT with price and visible on test is 200', async () => {
    const { db, s3, deps } = setup();
    await runSeed(deps);
    const handle = createProductsHandler({ store: db.store, bucket: s3.bucket, now: () => NOW, wwwRules: false, log: () => {} });
    const p = db.products.get('sup-board-lock')!;
    const body = { status: 'visible', price: 4250, shipping: p.shipping, name: p.name, short: p.short, description: p.description, images: p.images };
    const r = await handle({ routeKey: 'PUT /api/admin/products/{slug}', pathParameters: { slug: p.slug }, headers: { 'If-Match': '"1"' }, body: JSON.stringify(body), actor: 'op' });
    expect(r.statusCode).toBe(200);
    expect(s3.catalog().products[0]).toMatchObject({ slug: 'sup-board-lock', price: 4250 });
    // On www the same request is blocked (PLATZHALTER, renderings).
    const www = createProductsHandler({ store: db.store, bucket: s3.bucket, now: () => NOW, wwwRules: true, log: () => {} });
    const nose = db.products.get('windsurf-nose-guard')!;
    const blocked = await www({ routeKey: 'PUT /api/admin/products/{slug}', pathParameters: { slug: 'windsurf-nose-guard' }, headers: { 'If-Match': '"1"' }, body: JSON.stringify({ ...body, name: nose.name, short: nose.short, description: nose.description, images: nose.images }), actor: 'op' });
    expect(blocked.statusCode).toBe(400);
    expect(JSON.parse(blocked.body).error.code).toBe('product_not_listable');
  });
});

describe('Story 2.6: migration shipping-default-500 (E04-REQ-106, Vorgabe protokolliert)', () => {
  /** A record stored before Story 2.6: without the attribute shipping. */
  const old = (over: Partial<StoredProduct> = {}): StoredProduct => {
    const { shipping: _, ...rest } = storedProduct(over);
    return rest as StoredProduct;
  };

  /** Store with the seed marker set, so only the migration runs. */
  async function migrated(initial: StoredProduct[]) {
    const db = memoryProductStore(initial);
    await db.store.putMarker(SEED_VERSION, '2026-12-01T00:00:00.000Z', []);
    const { s3, deps } = setup(db);
    return { db, s3, deps };
  }

  it('sets 500 on every record without shipping: version + 1, by seed, log update [shipping] with before, revision + 1 each, catalogue new; 800 stays', async () => {
    const a = old({ slug: 'a', order: 10, version: 3 });
    const b = old({ slug: 'b', order: 20, status: 'hidden', price: null });
    const c = old({ slug: 'c', order: 30, status: 'sold-out' });
    const d = storedProduct({ slug: 'd', order: 40, shipping: 800, version: 2 });
    const { db, s3, deps } = await migrated([a, b, c, d]);
    const result = await createSeedHandler(deps)({ RequestType: 'Update', PhysicalResourceId: 'du-products-seed', ResourceProperties: { migrations: ['shipping-default-500'] } });
    expect(result.Data).toMatchObject({ seeded: '', migrated: 'a,b,c', published: 'true' });
    for (const before of [a, b, c]) {
      expect(db.products.get(before.slug)).toEqual({ ...before, shipping: 500, version: before.version + 1, updatedAt: NOW.toISOString(), updatedBy: 'seed' });
      expect(db.entries.get(before.slug)).toEqual([
        { at: NOW.toISOString(), action: 'update', by: 'seed', fromVersion: before.version, toVersion: before.version + 1, changed: ['shipping'], before },
      ]);
    }
    expect(db.products.get('d')).toEqual(d);
    expect(db.entries.has('d')).toBe(false);
    expect(db.meta.revision).toBe(3);
    expect(s3.catalog()).toMatchObject({ revision: 3 });
    expect(s3.catalog().products.map((p: { slug: string; shipping: number }) => [p.slug, p.shipping])).toEqual([
      ['a', 500],
      ['c', 500],
      ['d', 800],
    ]);

    // Second run: nothing written, no log entry, no new publish.
    const catalogBefore = JSON.stringify(s3.catalog());
    const again = await runSeed(deps);
    expect(again).toMatchObject({ migrated: [], seeded: [] });
    expect(again.publish).toBeUndefined();
    expect(db.meta.revision).toBe(3);
    for (const slug of ['a', 'b', 'c']) expect(db.entries.get(slug)).toHaveLength(1);
    expect(JSON.stringify(s3.catalog())).toBe(catalogBefore);
  });

  it('never overwrites a maintained value, also not null', async () => {
    const kept = [storedProduct({ slug: 'x', shipping: 0 }), storedProduct({ slug: 'y', status: 'hidden', shipping: null })];
    const { db, deps } = await migrated(kept);
    expect((await runSeed(deps)).migrated).toEqual([]);
    expect([...db.products.values()]).toEqual(kept);
  });

  it('Seed neu: an empty table gets records with shipping 500 from the files; the migration writes nothing', async () => {
    const { db, deps } = setup();
    const result = await runSeed(deps);
    expect(result.seeded).toHaveLength(4);
    expect(result.migrated).toEqual([]);
    for (const p of db.products.values()) {
      expect(p.shipping).toBe(500);
      expect(db.entries.get(p.slug)).toHaveLength(1);
    }
  });

  it('version conflict (operator saved meanwhile): reads again; with shipping now it is skipped, else written against the new version', async () => {
    const { db, deps } = await migrated([old({ slug: 'a' }), old({ slug: 'b', order: 20 })]);
    const update = db.store.updateProduct.bind(db.store);
    let raced = false;
    db.store.updateProduct = async (next, expected, entry) => {
      if (!raced) {
        raced = true;
        // The operator saves a with 800 and b (still without shipping, e.g. an old client) between read and write.
        db.products.set('a', { ...db.products.get('a')!, shipping: 800, version: 2 });
        const { shipping: _, ...bWithout } = { ...db.products.get('b')!, version: 2 };
        db.products.set('b', bWithout as StoredProduct);
      }
      return update(next, expected, entry);
    };
    const result = await runSeed(deps);
    expect(result.migrated).toEqual(['b']);
    expect(db.products.get('a')).toMatchObject({ shipping: 800, version: 2 });
    expect(db.products.get('b')).toMatchObject({ shipping: 500, version: 3 });
    expect(db.entries.get('b')![0]).toMatchObject({ fromVersion: 2, toVersion: 3, changed: ['shipping'] });
    expect(db.entries.has('a')).toBe(false);
  });

  it('an Update with a higher seedVersion seeds missing products and migrates old ones in one run', async () => {
    const db = memoryProductStore([old({ slug: 'sup-board-lock', version: 4 })]);
    const { deps } = setup(db);
    const result = await runSeed(deps);
    expect(result.skipped).toEqual(['sup-board-lock']);
    expect(result.seeded).toHaveLength(3);
    expect(result.migrated).toEqual(['sup-board-lock']);
    expect(db.products.get('sup-board-lock')).toMatchObject({ shipping: 500, version: 5 });
    expect(result.publish?.ok).toBe(true);
  });
});
