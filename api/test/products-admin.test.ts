// Story 2.4 «Artikelpflege» core (contract /api/admin/products*, /api/admin/catalog/*; AD-33 to AD-38 as cut
// by the story): list, read, save with If-Match, conflicts, checks, listing rules per stage, delete with log
// and images, history, reorder in one step, republish, logs without product texts.
import { describe, expect, it } from 'vitest';
import type { StoredProduct } from '../../shared/src/products.ts';
import { actorOf, createProductsHandler, type ProductLog, type ProductsDeps, type ProductsRequest } from '../src/products-admin.ts';
import { memoryBucket, memoryProductStore, storedProduct } from './helpers.ts';

const NOW = new Date('2026-12-25T10:30:00.000Z');
const USER = 'c3a1-operator';

function setup(initial: StoredProduct[] = [storedProduct()], deps: Partial<ProductsDeps> = {}) {
  const db = memoryProductStore(initial);
  const s3 = memoryBucket();
  const logs: ProductLog[] = [];
  const handle = createProductsHandler({ store: db.store, bucket: s3.bucket, now: () => NOW, wwwRules: false, log: (e) => logs.push(e), ...deps });
  const call = (routeKey: string, request: Partial<ProductsRequest> = {}) => handle({ routeKey, actor: USER, ...request });
  const put = (slug: string, body: unknown, version: string | null = '"1"') =>
    call('PUT /api/admin/products/{slug}', {
      pathParameters: { slug },
      headers: version === null ? {} : { 'If-Match': version },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  const del = (slug: string, version: string | null = '"1"') =>
    call('DELETE /api/admin/products/{slug}', { pathParameters: { slug }, headers: version === null ? {} : { 'if-match': version } });
  return { ...db, ...s3, logs, handle, call, put, del };
}

/** The form the admin sends: the whole product without slug, order and meta fields. */
function form(p: StoredProduct = storedProduct(), patch: Record<string, unknown> = {}) {
  return {
    status: p.status,
    price: p.price,
    name: p.name,
    short: p.short,
    description: p.description,
    images: p.images,
    ...patch,
  };
}

const json = (r: { body: string }) => JSON.parse(r.body);

describe('GET /api/admin/products', () => {
  it('lists every product incl. hidden by order, with revision, publishedRevision and deleted', async () => {
    const t = setup([storedProduct({ slug: 'b', order: 20 }), storedProduct({ slug: 'a', order: 30, status: 'hidden' }), storedProduct({ slug: 'c', order: 10 })]);
    const r = await t.call('GET /api/admin/products');
    expect(r.statusCode).toBe(200);
    expect(json(r)).toMatchObject({ revision: 0, publishedRevision: 0, deleted: [] });
    expect(json(r).products.map((p: StoredProduct) => p.slug)).toEqual(['c', 'b', 'a']);
  });
});

describe('GET /api/admin/products/{slug}', () => {
  it('answers with the product and ETag "<version>"', async () => {
    const t = setup([storedProduct({ version: 3 })]);
    const r = await t.call('GET /api/admin/products/{slug}', { pathParameters: { slug: 'sup-board-lock' } });
    expect(r.statusCode).toBe(200);
    expect(r.headers.etag).toBe('"3"');
    expect(json(r).product.slug).toBe('sup-board-lock');
  });

  it('404 not_found for an unknown or malformed slug', async () => {
    const t = setup();
    for (const slug of ['nope', 'Bad.Slug']) {
      const r = await t.call('GET /api/admin/products/{slug}', { pathParameters: { slug } });
      expect(r.statusCode).toBe(404);
      expect(json(r).error.code).toBe('not_found');
    }
  });
});

describe('PUT /api/admin/products/{slug}', () => {
  it('E04-REQ-73: a price-only change logs only price, whatever the key order of the stored maps', async () => {
    const reverse = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).reverse()) as T;
    const p = storedProduct();
    const shuffled: StoredProduct = {
      ...p,
      name: reverse(p.name),
      short: reverse(p.short),
      description: reverse(p.description),
      images: p.images.map((i) => reverse({ ...i, alt: reverse(i.alt) })),
    };
    const t = setup([shuffled]);
    const r = await t.put('sup-board-lock', form(p, { price: 4250 }));
    expect(r.statusCode).toBe(200);
    expect(t.entries.get('sup-board-lock')![0].changed).toEqual(['price']);
  });

  it('E04-REQ-65: price «42.50» = 4250 Rappen: 200, version 2, ETag "2", log with changed and before, products.json new', async () => {
    const t = setup();
    const r = await t.put('sup-board-lock', form(undefined, { price: 4250 }));
    expect(r.statusCode).toBe(200);
    expect(r.headers.etag).toBe('"2"');
    const body = json(r);
    expect(body.product).toMatchObject({ price: 4250, version: 2, updatedBy: USER, updatedAt: NOW.toISOString(), createdAt: '2026-12-01T08:00:00.000Z', order: 10 });
    expect(body.publish).toEqual({ ok: true, revision: 1 });
    expect(t.products.get('sup-board-lock')!.price).toBe(4250);
    // E04-REQ-73/74: who, when (UTC), from/to version, what changed, the record before.
    expect(t.entries.size).toBe(1);
    const [entry] = t.entries.get('sup-board-lock')!;
    expect(entry).toEqual({ at: NOW.toISOString(), action: 'update', by: USER, fromVersion: 1, toVersion: 2, changed: ['price'], before: storedProduct() });
    expect(t.catalog().products[0]).toMatchObject({ slug: 'sup-board-lock', price: 4250 });
    expect(t.meta.publishedRevision).toBe(1);
  });

  it('clears the price for hidden and sold-out', async () => {
    for (const status of ['hidden', 'sold-out']) {
      const t = setup();
      const r = await t.put('sup-board-lock', form(undefined, { price: null, status }));
      expect(r.statusCode).toBe(200);
      expect(json(r).product.price).toBeNull();
    }
  });

  it('E04-REQ-68: visible without price is 400 product_not_listable [price], nothing written', async () => {
    const t = setup();
    const r = await t.put('sup-board-lock', form(undefined, { price: null }));
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'product_not_listable', fields: ['price'] });
    expect(t.products.get('sup-board-lock')!.version).toBe(1);
    expect(t.objects.size).toBe(0);
  });

  it.each([
    ['empty English name', { name: { de: 'SUP', en: '' } }, ['name.en']],
    ['price 0', { price: 0 }, ['price']],
    ['four images', { images: [...storedProduct().images, ...storedProduct().images] }, ['images']],
    ['a foreign image id', { images: [{ ...storedProduct().images[0], id: '01JZZZZZZZZZZZZZZZZZZZZZZZ' }, storedProduct().images[1]] }, ['images']],
    ['changed alt text', { images: [{ ...storedProduct().images[0], alt: { de: 'Neu', en: 'Lock' } }, storedProduct().images[1]] }, ['images']],
  ])('E04-REQ-69: %s is 400 invalid_product with fields', async (_case, patch, fields) => {
    const t = setup();
    const r = await t.put('sup-board-lock', form(undefined, patch));
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'invalid_product', fields });
    expect(t.products.get('sup-board-lock')!.version).toBe(1);
  });

  it('an unknown key, no JSON or another slug is 400 invalid_request', async () => {
    const t = setup();
    for (const body of [form(undefined, { colour: 'red' }), '{', form(undefined, { slug: 'other' }), '[]']) {
      const r = await t.put('sup-board-lock', body);
      expect(r.statusCode).toBe(400);
      expect(json(r).error.code).toBe('invalid_request');
    }
  });

  it('E04-REQ-91: toggling rendering is saved and logged as changed images', async () => {
    const t = setup();
    const images = [{ ...storedProduct().images[0], rendering: true }, storedProduct().images[1]];
    const r = await t.put('sup-board-lock', form(undefined, { images }));
    expect(r.statusCode).toBe(200);
    expect(json(r).product.images[0].rendering).toBe(true);
    expect(t.entries.get('sup-board-lock')![0].changed).toEqual(['images']);
  });

  it('order of another product is 400 invalid_product [order]; a free order is saved', async () => {
    const t = setup([storedProduct(), storedProduct({ slug: 'other', order: 20 })]);
    const taken = await t.put('sup-board-lock', { ...form(), order: 20 });
    expect(taken.statusCode).toBe(400);
    expect(json(taken).error).toMatchObject({ code: 'invalid_product', fields: ['order'] });
    const free = await t.put('sup-board-lock', { ...form(), order: 25 });
    expect(json(free).product.order).toBe(25);
  });

  it('E04-REQ-70: an old If-Match is 409 version_conflict with the current product, nothing changed', async () => {
    const t = setup([storedProduct({ version: 2, price: 4250 })]);
    const r = await t.put('sup-board-lock', form(undefined, { price: 5000 }), '"1"');
    expect(r.statusCode).toBe(409);
    expect(json(r).error).toMatchObject({ code: 'version_conflict', product: { version: 2, price: 4250 } });
    expect(t.products.get('sup-board-lock')!.price).toBe(4250);
  });

  it('a conflict inside the transaction (other tab between read and write) is 409 with the new state', async () => {
    const t = setup();
    const original = t.store.updateProduct;
    t.store.updateProduct = async (...args) => {
      t.products.set('sup-board-lock', storedProduct({ version: 2, price: 9900 }));
      return original(...args);
    };
    const r = await t.put('sup-board-lock', form(undefined, { price: 4250 }));
    expect(r.statusCode).toBe(409);
    expect(json(r).error.product).toMatchObject({ version: 2, price: 9900 });
  });

  it('without If-Match 428 precondition_required; malformed If-Match 400; unknown slug 404', async () => {
    const t = setup();
    const missing = await t.put('sup-board-lock', form(), null);
    expect(missing.statusCode).toBe(428);
    expect(json(missing).error.code).toBe('precondition_required');
    expect((await t.put('sup-board-lock', form(), 'abc')).statusCode).toBe(400);
    expect((await t.put('nope', form())).statusCode).toBe(404);
  });

  it('E04-REQ-75: on www PLATZHALTER and renderings block listing (description.de, images[0].rendering); on test they do not', async () => {
    const marked = { description: { de: ['PLATZHALTER: Masse'], en: ['Size'] } };
    const rendering = { images: [{ ...storedProduct().images[0], rendering: true }, storedProduct().images[1]] };
    const www = setup([storedProduct()], { wwwRules: true });
    const cases = [
      form(undefined, marked),
      form(undefined, { ...rendering, status: 'sold-out' }),
    ];
    const expected = [['description.de'], ['images[0].rendering']];
    for (const [i, body] of cases.entries()) {
      const r = await www.put('sup-board-lock', body);
      expect(r.statusCode).toBe(400);
      expect(json(r).error).toMatchObject({ code: 'product_not_listable', fields: expected[i] });
    }
    // Marking an image of a listed product as rendering is blocked as well.
    expect(json(await www.put('sup-board-lock', form(undefined, rendering))).error.fields).toEqual(['images[0].rendering']);
    // Marker gone, photo: 200.
    expect((await www.put('sup-board-lock', form())).statusCode).toBe(200);
    // test stage: all 200.
    const test = setup();
    expect((await test.put('sup-board-lock', form(undefined, marked))).statusCode).toBe(200);
    expect((await test.put('sup-board-lock', form(undefined, { ...marked, ...rendering }), '"2"')).statusCode).toBe(200);
  });

  it('«Übernahme verbirgt»: a hidden seed product with PLATZHALTER and renderings can be listed on test with a price', async () => {
    const seeded = storedProduct({ status: 'hidden', price: null, description: { de: ['PLATZHALTER'], en: ['PLATZHALTER'] }, images: [{ ...storedProduct().images[0], rendering: true }] });
    const t = setup([seeded]);
    const r = await t.put('sup-board-lock', form(seeded, { price: 4250, status: 'visible' }));
    expect(r.statusCode).toBe(200);
    expect(t.catalog().products.map((p: { slug: string }) => p.slug)).toEqual(['sup-board-lock']);
    expect(t.catalog().hidden).toEqual([]);
  });

  it('a failed publish keeps the change: 200 with publish.ok false, publishedRevision behind', async () => {
    const t = setup();
    t.failCatalog(true);
    const r = await t.put('sup-board-lock', form(undefined, { price: 4250 }));
    expect(r.statusCode).toBe(200);
    expect(json(r).publish).toEqual({ ok: false, revision: 1 });
    expect(t.products.get('sup-board-lock')!.price).toBe(4250);
    const list = json(await t.call('GET /api/admin/products'));
    expect(list.publishedRevision).toBeLessThan(list.revision);
    // «Erneut veröffentlichen»
    t.failCatalog(false);
    const again = await t.call('POST /api/admin/catalog/publish');
    expect(again.statusCode).toBe(200);
    expect(json(again).publish).toEqual({ ok: true, revision: 1 });
  });
});

describe('DELETE /api/admin/products/{slug}', () => {
  it('E04-REQ-71: deletes, logs with before, notes it as deleted, removes its images, publishes', async () => {
    const t = setup([storedProduct(), storedProduct({ slug: 'other', order: 20 })]);
    t.objects.set('data/shop/img/sup-board-lock/a-l.png', { body: 'x' });
    t.objects.set('data/shop/img/other/b-l.png', { body: 'y' });
    const r = await t.del('sup-board-lock');
    expect(r.statusCode).toBe(200);
    expect(json(r)).toEqual({ publish: { ok: true, revision: 1 } });
    expect(t.products.has('sup-board-lock')).toBe(false);
    expect(t.entries.get('sup-board-lock')).toEqual([{ at: NOW.toISOString(), action: 'delete', by: USER, fromVersion: 1, before: storedProduct() }]);
    expect(t.objects.has('data/shop/img/sup-board-lock/a-l.png')).toBe(false);
    expect(t.objects.has('data/shop/img/other/b-l.png')).toBe(true);
    expect(t.catalog().products.map((p: { slug: string }) => p.slug)).toEqual(['other']);
    const list = json(await t.call('GET /api/admin/products'));
    expect(list.deleted).toEqual([{ slug: 'sup-board-lock', by: USER, at: NOW.toISOString() }]);
    // The history of a deleted product stays readable.
    const history = json(await t.call('GET /api/admin/products/{slug}/history', { pathParameters: { slug: 'sup-board-lock' } }));
    expect(history.entries[0].action).toBe('delete');
  });

  it('404 for an unknown product, 409 for an old version, 428 without If-Match', async () => {
    const t = setup([storedProduct({ version: 2 })]);
    expect((await t.del('nope')).statusCode).toBe(404);
    const stale = await t.del('sup-board-lock', '"1"');
    expect(stale.statusCode).toBe(409);
    expect(json(stale).error.product.version).toBe(2);
    expect((await t.del('sup-board-lock', null)).statusCode).toBe(428);
    expect(t.products.has('sup-board-lock')).toBe(true);
  });

  it('a failure deleting images does not fail the request', async () => {
    const t = setup();
    t.bucket.deleteImages = async () => {
      throw Object.assign(new Error('denied'), { name: 'AccessDenied' });
    };
    expect((await t.del('sup-board-lock')).statusCode).toBe(200);
    expect(t.logs.map((l) => [l.event, l.code])).toContainEqual(['images_delete_failed', 'AccessDenied']);
  });
});

describe('GET /api/admin/products/{slug}/history', () => {
  it('newest first, at most 50', async () => {
    const t = setup();
    for (let v = 1; v <= 52; v++) {
      const r = await t.put('sup-board-lock', form(undefined, { price: 4000 + v }), `"${v}"`);
      expect(r.statusCode).toBe(200);
    }
    const r = await t.call('GET /api/admin/products/{slug}/history', { pathParameters: { slug: 'sup-board-lock' } });
    const entries = json(r).entries;
    expect(entries).toHaveLength(50);
    expect(entries[0]).toMatchObject({ fromVersion: 52, toVersion: 53 });
  });
});

describe('E04-REQ-78: PUT /api/admin/catalog/order', () => {
  const three = () => [storedProduct({ slug: 'a', order: 10 }), storedProduct({ slug: 'b', order: 20 }), storedProduct({ slug: 'c', order: 30 })];
  const reorder = (t: ReturnType<typeof setup>, items: unknown) => t.call('PUT /api/admin/catalog/order', { body: JSON.stringify(items) });

  it('swaps two products in one step: order 10, 20, …, version + 1 only where changed, one log entry', async () => {
    const t = setup(three());
    const r = await reorder(t, { items: [{ slug: 'b', version: 1 }, { slug: 'a', version: 1 }, { slug: 'c', version: 1 }] });
    expect(r.statusCode).toBe(200);
    expect(json(r).products.map((p: StoredProduct) => [p.slug, p.order, p.version])).toEqual([
      ['b', 10, 2],
      ['a', 20, 2],
      ['c', 30, 1],
    ]);
    expect(t.entries.get('_catalog')).toEqual([{ at: NOW.toISOString(), action: 'reorder', by: USER, changed: ['order'], order: ['b', 'a', 'c'] }]);
    expect(t.catalog().products.map((p: { slug: string }) => p.slug)).toEqual(['b', 'a', 'c']);
    expect(t.meta.revision).toBe(1);
  });

  it('a duplicate, missing or unknown slug is 400 invalid_request', async () => {
    const t = setup(three());
    for (const items of [
      [{ slug: 'a', version: 1 }, { slug: 'a', version: 1 }, { slug: 'c', version: 1 }],
      [{ slug: 'a', version: 1 }, { slug: 'b', version: 1 }],
      [{ slug: 'a', version: 1 }, { slug: 'b', version: 1 }, { slug: 'x', version: 1 }],
      [{ slug: 'a', version: 1, order: 5 }, { slug: 'b', version: 1 }, { slug: 'c', version: 1 }],
      [],
    ]) {
      const r = await reorder(t, { items });
      expect(r.statusCode).toBe(400);
      expect(json(r).error.code).toBe('invalid_request');
    }
  });

  it('an old version is 409 version_conflict, nothing changed', async () => {
    const t = setup([...three().slice(0, 2), storedProduct({ slug: 'c', order: 30, version: 4 })]);
    const r = await reorder(t, { items: [{ slug: 'c', version: 1 }, { slug: 'b', version: 1 }, { slug: 'a', version: 1 }] });
    expect(r.statusCode).toBe(409);
    expect(json(r).error).toMatchObject({ code: 'version_conflict', product: { slug: 'c', version: 4 } });
    expect(t.products.get('a')!.order).toBe(10);
  });
});

describe('routes and logs', () => {
  it('unknown routes are 404; a store failure is 500 internal without details', async () => {
    const t = setup();
    expect((await t.call('POST /api/admin/products')).statusCode).toBe(404);
    t.store.listProducts = async () => {
      throw Object.assign(new Error('SUP Board Lock secret'), { name: 'ProvisionedThroughputExceededException' });
    };
    const r = await t.call('GET /api/admin/products');
    expect(r.statusCode).toBe(500);
    expect(r.body).not.toContain('secret');
  });

  it('logs only slug, action, versions and error codes, never texts or prices', async () => {
    const t = setup([storedProduct({ name: { de: 'Geheimer Name', en: 'Secret name' } })]);
    await t.put('sup-board-lock', form(t.products.get('sup-board-lock'), { price: 4250 }));
    await t.put('sup-board-lock', form(undefined, { name: { de: '', en: 'x' } }), '"2"');
    await t.del('sup-board-lock', '"2"');
    expect(t.logs.map((l) => l.event)).toEqual(['product_saved', 'catalog_published', 'product_rejected', 'product_deleted', 'catalog_published']);
    const text = JSON.stringify(t.logs);
    for (const secret of ['Geheimer', 'Secret', '4250', 'Schloss', USER]) expect(text).not.toContain(secret);
    for (const entry of t.logs) {
      expect(Object.keys(entry).every((k) => ['level', 'event', 'slug', 'action', 'fromVersion', 'toVersion', 'code', 'status', 'revision'].includes(k))).toBe(true);
    }
  });

  it('actorOf: access token claim username, else sub', () => {
    const claims = (c: Record<string, unknown>) => ({ requestContext: { authorizer: { jwt: { claims: c } } } });
    expect(actorOf(claims({ username: 'op', sub: 's-1' }))).toBe('op');
    expect(actorOf(claims({ sub: 's-1' }))).toBe('s-1');
    expect(actorOf({})).toBe('unknown');
  });
});
