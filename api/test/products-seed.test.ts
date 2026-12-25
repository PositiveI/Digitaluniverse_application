// Story 2.4, AD-40 «Übernahme»: the seed writes the four products once, hidden, with images l and s, log
// «seed», marker and catalogue; never overwrites, a deleted product does not come back, Delete does nothing.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { IMAGE_CACHE_CONTROL } from '../../shared/src/products.ts';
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
    const body = { status: 'visible', price: 4250, name: p.name, short: p.short, description: p.description, images: p.images };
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
