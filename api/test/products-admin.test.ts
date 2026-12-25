// Story 2.4 «Artikelpflege» core (contract /api/admin/products*, /api/admin/catalog/*; AD-33 to AD-38 as cut
// by the story): list, read, save with If-Match, conflicts, checks, listing rules per stage, delete with log
// and images, history, reorder in one step, republish, logs without product texts.
import { describe, expect, it } from 'vitest';
import { IMAGE_CACHE_CONTROL, IMAGE_ID, type StoredProduct } from '../../shared/src/products.ts';
import { actorOf, createProductsHandler, type ProductLog, type ProductsDeps, type ProductsRequest } from '../src/products-admin.ts';
import { jpegBytes, memoryBucket, memoryProductStore, pngBytes, storedProduct, webpBytes } from './helpers.ts';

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
    shipping: p.shipping,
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

  it('Story 2.6, E04-REQ-105, Änderung protokolliert: shipping 800 is stored, logged as changed shipping, in the catalogue', async () => {
    const t = setup();
    const r = await t.put('sup-board-lock', form(undefined, { shipping: 800 }));
    expect(r.statusCode).toBe(200);
    expect(json(r).product.shipping).toBe(800);
    expect(t.products.get('sup-board-lock')!.shipping).toBe(800);
    expect(t.entries.get('sup-board-lock')![0]).toMatchObject({ changed: ['shipping'], before: storedProduct() });
    expect(t.catalog().products[0]).toMatchObject({ slug: 'sup-board-lock', price: 3900, shipping: 800 });
  });

  it('Story 2.6: a record stored before 2.6 (no shipping) gets the shipping of the form; the log names shipping', async () => {
    const { shipping: _, ...old } = storedProduct();
    const t = setup([old as StoredProduct]);
    const r = await t.put('sup-board-lock', form(undefined, { shipping: 500, price: 4250 }));
    expect(r.statusCode).toBe(200);
    expect(t.products.get('sup-board-lock')!.shipping).toBe(500);
    expect(t.entries.get('sup-board-lock')![0].changed).toEqual(['price', 'shipping']);
  });

  it.each([
    ['-1', -1],
    ['5.5', 5.5],
    ['text', '5'],
    ['1000001', 1_000_001],
    ['missing', undefined],
  ])('Story 2.6, Ungültiger Versandbetrag: shipping %s is 400 invalid_product [shipping], nothing written', async (_case, shipping) => {
    const t = setup();
    const r = await t.put('sup-board-lock', form(undefined, { shipping }));
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'invalid_product', fields: ['shipping'] });
    expect(t.products.get('sup-board-lock')!.version).toBe(1);
    expect(t.meta.revision).toBe(0);
  });

  it('Story 2.6, E04-REQ-104: visible or sold-out with shipping null is 400 product_not_listable [shipping]; hidden is 200', async () => {
    for (const status of ['visible', 'sold-out']) {
      const t = setup();
      const r = await t.put('sup-board-lock', form(undefined, { shipping: null, status }));
      expect(r.statusCode).toBe(400);
      expect(json(r).error).toMatchObject({ code: 'product_not_listable', fields: ['shipping'] });
      expect(t.products.get('sup-board-lock')!.version).toBe(1);
    }
    const t = setup();
    const r = await t.put('sup-board-lock', form(undefined, { shipping: null, status: 'hidden' }));
    expect(r.statusCode).toBe(200);
    expect(t.products.get('sup-board-lock')!.shipping).toBeNull();
  });

  it('Story 2.6: a shipping change with a stale If-Match is 409 version_conflict', async () => {
    const t = setup([storedProduct({ version: 2 })]);
    const r = await t.put('sup-board-lock', form(undefined, { shipping: 800 }), '"1"');
    expect(r.statusCode).toBe(409);
    expect(json(r).error.code).toBe('version_conflict');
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
    ['an image id twice', { images: [storedProduct().images[0], storedProduct().images[0]] }, ['images']],
    ['an image without English alt text (Alt-Text Pflicht)', { images: [{ ...storedProduct().images[0], alt: { de: 'Schloss', en: '' } }] }, ['images[0].alt.en']],
  ])('E04-REQ-69: %s is 400 invalid_product with fields', async (_case, patch, fields) => {
    const t = setup();
    const r = await t.put('sup-board-lock', form(undefined, patch));
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'invalid_product', fields });
    expect(t.products.get('sup-board-lock')!.version).toBe(1);
  });

  it('an unknown key or no JSON is 400 invalid_request', async () => {
    const t = setup();
    for (const body of [form(undefined, { colour: 'red' }), '{', '[]']) {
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
    expect((await t.call('PATCH /api/admin/products')).statusCode).toBe(404);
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

// ---------------------------------------------------------------------------------------------------
// Story 2.5: create, image upload, new / replaced / removed / reordered images.
// ---------------------------------------------------------------------------------------------------

/** The body of «Als Entwurf speichern» of a new product. */
function newProduct(patch: Record<string, unknown> = {}) {
  return {
    slug: 'test-halter',
    status: 'hidden',
    price: null,
    shipping: 500,
    name: { de: 'Test-Halter', en: 'Test holder' },
    short: { de: 'Hält den Test.', en: 'Holds the test.' },
    description: { de: [], en: [] },
    images: [],
    ...patch,
  };
}

const post = (t: ReturnType<typeof setup>, body: unknown) =>
  t.call('POST /api/admin/products', { body: typeof body === 'string' ? body : JSON.stringify(body) });
const upload = (t: ReturnType<typeof setup>, slug: string, body: unknown) =>
  t.call('POST /api/admin/products/{slug}/images', { pathParameters: { slug }, body: JSON.stringify(body) });

const NEW_ID = '01JNEWS0000000000000000000';

/** Puts both variants of an uploaded image into the bucket. */
function uploaded(t: ReturnType<typeof setup>, id: string, ext: string, l: Uint8Array, s: Uint8Array, type = `image/${ext === 'jpg' ? 'jpeg' : ext}`, slug = 'sup-board-lock') {
  t.objects.set(`data/shop/img/${slug}/${id}-l.${ext}`, { body: l, contentType: type, cacheControl: IMAGE_CACHE_CONTROL });
  t.objects.set(`data/shop/img/${slug}/${id}-s.${ext}`, { body: s, contentType: type, cacheControl: IMAGE_CACHE_CONTROL });
}

const newImage = (patch: Record<string, unknown> = {}) => ({ id: NEW_ID, ext: 'webp', width: 1, height: 1, alt: { de: 'Schloss', en: 'Lock' }, ...patch });

describe('Story 2.5: POST /api/admin/products', () => {
  it('E04-REQ-80, Reihenfolge neu: 201, ETag "1", hidden, order = max + 10, version 1, log create without before, revision + 1, catalogue lists it as hidden', async () => {
    const t = setup([storedProduct({ order: 40 }), storedProduct({ slug: 'other', order: 20 })]);
    const r = await post(t, newProduct());
    expect(r.statusCode).toBe(201);
    expect(r.headers.etag).toBe('"1"');
    const body = json(r);
    expect(body.product).toMatchObject({ slug: 'test-halter', status: 'hidden', order: 50, version: 1, price: null, shipping: 500, createdAt: NOW.toISOString(), updatedBy: USER, images: [] });
    expect(body.publish).toEqual({ ok: true, revision: 1 });
    expect(t.entries.get('test-halter')).toEqual([{ at: NOW.toISOString(), action: 'create', by: USER, toVersion: 1 }]);
    expect(t.meta.revision).toBe(1);
    expect(t.catalog().hidden).toContain('test-halter');
    expect(t.logs.map((l) => l.event)).toContain('product_created');
  });

  it('an empty table starts at order 10', async () => {
    const t = setup([]);
    expect(json(await post(t, newProduct())).product.order).toBe(10);
  });

  it('Anlegen Pflichtfelder: empty name.en / short.de, status visible, images given are 400 invalid_product with fields; nothing written', async () => {
    const t = setup([]);
    const r = await post(t, newProduct({ name: { de: 'Halter', en: '' }, short: { de: ' ', en: 'x' }, status: 'visible', images: [newImage()] }));
    expect(r.statusCode).toBe(400);
    expect(json(r).error.code).toBe('invalid_product');
    expect([...json(r).error.fields].sort()).toEqual(['images', 'name.en', 'short.de', 'status']);
    expect(t.products.size).toBe(0);
    expect(t.meta.revision).toBe(0);
  });

  it('the 51st product is 400 catalog_full', async () => {
    const fifty = Array.from({ length: 50 }, (_, i) => storedProduct({ slug: `p${i}`, order: (i + 1) * 10 }));
    const t = setup(fifty);
    const r = await post(t, newProduct());
    expect(r.statusCode).toBe(400);
    expect(json(r).error.code).toBe('catalog_full');
    expect(t.products.has('test-halter')).toBe(false);
  });

  it.each(['kasse', 'artikel', 'item', 'neu', 'Test_Halter', '', 'a'.repeat(61)])('E04-REQ-81: slug %j is 400 invalid_product [slug]', async (slug) => {
    const t = setup([]);
    const r = await post(t, newProduct({ slug }));
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'invalid_product', fields: ['slug'] });
    expect(t.products.size).toBe(0);
  });

  it('a missing slug is 400 invalid_product [slug]; a slug that is not text or an unknown key is invalid_request', async () => {
    const t = setup([]);
    const { slug: _slug, ...noSlug } = newProduct();
    expect(json(await post(t, noSlug)).error).toMatchObject({ code: 'invalid_product', fields: ['slug'] });
    expect(json(await post(t, newProduct({ slug: 5 }))).error.code).toBe('invalid_request');
    expect(json(await post(t, newProduct({ colour: 'red' }))).error.code).toBe('invalid_request');
    expect(json(await post(t, '{')).error.code).toBe('invalid_request');
  });

  it('E04-REQ-81: an existing slug is 400 product_exists [slug], also when another tab wins the race (attribute_not_exists)', async () => {
    const t = setup([storedProduct()]);
    const taken = await post(t, newProduct({ slug: 'sup-board-lock' }));
    expect(taken.statusCode).toBe(400);
    expect(json(taken).error).toMatchObject({ code: 'product_exists', fields: ['slug'] });
    expect(t.products.get('sup-board-lock')!.name.de).toBe('SUP Board Lock');
    const race = setup([]);
    race.store.createProduct = async () => 'exists';
    const r = await post(race, newProduct());
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'product_exists', fields: ['slug'] });
  });
});

describe('Story 2.5: slug fixed, listing needs image and description', () => {
  it('Slug fest: PUT with another slug is 400 invalid_product [slug], nothing changed', async () => {
    const t = setup();
    const r = await t.put('sup-board-lock', { ...form(), slug: 'anders' });
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'invalid_product', fields: ['slug'] });
    expect(t.products.get('sup-board-lock')!.version).toBe(1);
    expect(t.products.has('anders')).toBe(false);
  });

  it('E04-REQ-90: visible or sold-out without images is 400 product_not_listable [images]; listed without description.de [description.de]', async () => {
    for (const status of ['visible', 'sold-out']) {
      const t = setup();
      const r = await t.put('sup-board-lock', form(undefined, { status, images: [] }));
      expect(r.statusCode).toBe(400);
      expect(json(r).error).toMatchObject({ code: 'product_not_listable', fields: ['images'] });
    }
    const t = setup();
    const r = await t.put('sup-board-lock', form(undefined, { description: { de: [], en: ['x'] } }));
    expect(json(r).error).toMatchObject({ code: 'product_not_listable', fields: ['description.de'] });
  });

  it('Letztes Bild: removing the last image of a listed product is rejected, the old image stays', async () => {
    const one = storedProduct({ images: [storedProduct().images[0]] });
    const t = setup([one]);
    uploaded(t, one.images[0].id, 'png', pngBytes(700, 500), pngBytes(640, 457));
    const r = await t.put('sup-board-lock', form(one, { images: [] }));
    expect(json(r).error).toMatchObject({ code: 'product_not_listable', fields: ['images'] });
    expect(t.products.get('sup-board-lock')!.images).toHaveLength(1);
    expect(t.objects.size).toBe(2);
  });

  it('hidden may have no images and no description: 200, the removed objects are deleted', async () => {
    const t = setup();
    for (const image of storedProduct().images) uploaded(t, image.id, 'png', pngBytes(700, 500), pngBytes(640, 457));
    const r = await t.put('sup-board-lock', form(undefined, { status: 'hidden', images: [], description: { de: [], en: [] } }));
    expect(r.statusCode).toBe(200);
    expect(json(r).product.images).toEqual([]);
    expect([...t.objects.keys()].filter((k) => k.startsWith('data/shop/img/'))).toEqual([]);
  });

  it('removed objects are deleted only after products.json was written; publish failed → they stay', async () => {
    const removeAll = form(undefined, { status: 'hidden', images: [], description: { de: [], en: [] } });
    const prepared = () => {
      const t = setup();
      for (const image of storedProduct().images) uploaded(t, image.id, 'png', pngBytes(700, 500), pngBytes(640, 457));
      const images = () => [...t.objects.keys()].filter((k) => k.startsWith('data/shop/img/'));
      const atPublish: string[][] = [];
      const putCatalog = t.bucket.putCatalog.bind(t.bucket);
      t.bucket.putCatalog = async (body) => {
        atPublish.push(images());
        return putCatalog(body);
      };
      return { t, images, atPublish, before: images() };
    };

    const ok = prepared();
    const saved = await ok.t.put('sup-board-lock', removeAll);
    expect(json(saved).publish.ok).toBe(true);
    expect(ok.atPublish).toEqual([ok.before]);
    expect(ok.images()).toEqual([]);

    const down = prepared();
    down.t.failCatalog(true);
    const failed = await down.t.put('sup-board-lock', removeAll);
    expect(failed.statusCode).toBe(200);
    expect(json(failed).publish.ok).toBe(false);
    expect(down.images()).toEqual(down.before);
  });
});

describe('Story 2.5: POST /api/admin/products/{slug}/images', () => {
  it('E04-REQ-83: 201 with ULID, ext, maxBytes, expiresAt + 5 min and presigned POSTs for l and s on the exact keys', async () => {
    const t = setup([storedProduct({ images: [storedProduct().images[0]] })]);
    const r = await upload(t, 'sup-board-lock', { contentType: 'image/webp', bytes: 3_000_000 });
    expect(r.statusCode).toBe(201);
    const body = json(r);
    expect(body.imageId).toMatch(IMAGE_ID);
    expect(body).toMatchObject({ ext: 'webp', maxBytes: 3_145_728, expiresAt: new Date(NOW.getTime() + 300_000).toISOString() });
    expect(body.uploads.map((u: { variant: string }) => u.variant)).toEqual(['l', 's']);
    expect(body.uploads[0].fields.key).toBe(`data/shop/img/sup-board-lock/${body.imageId}-l.webp`);
    expect(t.presigned).toEqual([
      { key: `data/shop/img/sup-board-lock/${body.imageId}-l.webp`, contentType: 'image/webp' },
      { key: `data/shop/img/sup-board-lock/${body.imageId}-s.webp`, contentType: 'image/webp' },
    ]);
    // Nothing changes on the product until a PUT names the image.
    expect(t.products.get('sup-board-lock')!.version).toBe(1);
  });

  it('JPEG and PNG get jpg and png', async () => {
    const t = setup([storedProduct({ images: [] })]);
    expect(json(await upload(t, 'sup-board-lock', { contentType: 'image/jpeg', bytes: 1 })).ext).toBe('jpg');
    expect(json(await upload(t, 'sup-board-lock', { contentType: 'image/png', bytes: 1 })).ext).toBe('png');
  });

  it.each(['application/pdf', 'image/svg+xml', 'text/html', 'image/gif'])('E04-REQ-87: %s is 400 invalid_image_type [contentType]', async (contentType) => {
    const t = setup();
    const r = await upload(t, 'sup-board-lock', { contentType, bytes: 1000 });
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'invalid_image_type', fields: ['contentType'] });
    expect(t.presigned).toEqual([]);
  });

  it('E04-REQ-88: 10.5 MB is 400 image_too_large [bytes]; exactly 10 MB is fine', async () => {
    const t = setup([storedProduct({ images: [] })]);
    const r = await upload(t, 'sup-board-lock', { contentType: 'image/png', bytes: 11_010_048 });
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'image_too_large', fields: ['bytes'] });
    expect((await upload(t, 'sup-board-lock', { contentType: 'image/png', bytes: 10_485_760 })).statusCode).toBe(201);
  });

  it('E04-REQ-89: a product with 3 images is 400 too_many_images; with replaces = one of its ids 201; a foreign replaces 400 invalid_request', async () => {
    const three = storedProduct({ images: [...storedProduct().images, { ...storedProduct().images[0], id: '01JABCDEFGHJKMNPQRSTVWXYZ2' }] });
    const t = setup([three]);
    const full = await upload(t, 'sup-board-lock', { contentType: 'image/webp', bytes: 1000 });
    expect(full.statusCode).toBe(400);
    expect(json(full).error.code).toBe('too_many_images');
    expect((await upload(t, 'sup-board-lock', { contentType: 'image/webp', bytes: 1000, replaces: three.images[1].id })).statusCode).toBe(201);
    const foreign = await upload(t, 'sup-board-lock', { contentType: 'image/webp', bytes: 1000, replaces: '01JZZZZZZZZZZZZZZZZZZZZZZZ' });
    expect(foreign.statusCode).toBe(400);
    expect(json(foreign).error.code).toBe('invalid_request');
  });

  it('unknown slug 404; unknown key, missing bytes or no JSON 400 invalid_request', async () => {
    const t = setup();
    expect((await upload(t, 'nope', { contentType: 'image/webp', bytes: 1 })).statusCode).toBe(404);
    for (const body of [{ contentType: 'image/webp', bytes: 1, file: 'x' }, { contentType: 'image/webp' }, { contentType: 'image/webp', bytes: 1.5 }]) {
      expect(json(await upload(t, 'sup-board-lock', body)).error.code).toBe('invalid_request');
    }
  });
});

describe('Story 2.5: new images on PUT (E04-REQ-83, E04-REQ-84, «Dateiinhalt zählt»)', () => {
  it('E04-REQ-84: a new image at place 1 with the alt texts of the old one replaces it: 200, no rendering, size from file l, old objects deleted after the commit, log images with before', async () => {
    const t = setup();
    const [old, second] = storedProduct().images;
    uploaded(t, old.id, 'png', pngBytes(700, 500), pngBytes(640, 457));
    uploaded(t, NEW_ID, 'webp', webpBytes(1400, 933), webpBytes(640, 427));
    const r = await t.put('sup-board-lock', form(undefined, { images: [newImage({ alt: old.alt, rendering: true }), second] }));
    expect(r.statusCode).toBe(200);
    const image = json(r).product.images[0];
    expect(image).toEqual({ id: NEW_ID, ext: 'webp', width: 1400, height: 933, alt: old.alt });
    expect(t.objects.has(`data/shop/img/sup-board-lock/${old.id}-l.png`)).toBe(false);
    expect(t.objects.has(`data/shop/img/sup-board-lock/${old.id}-s.png`)).toBe(false);
    expect(t.objects.has(`data/shop/img/sup-board-lock/${NEW_ID}-l.webp`)).toBe(true);
    const [entry] = t.entries.get('sup-board-lock')!;
    expect(entry.changed).toEqual(['images']);
    expect(entry.before).toEqual(storedProduct());
    expect(t.catalog().products[0].images[0]).toMatchObject({ src: `/data/shop/img/sup-board-lock/${NEW_ID}-l.webp`, width: 1400, height: 933 });
  });

  it('E04-REQ-83: a new image at the end is the last image; JPEG and PNG pass as well', async () => {
    for (const [ext, l, sm] of [
      ['jpg', jpegBytes(1400, 1050), jpegBytes(640, 480)],
      ['png', pngBytes(900, 1400), pngBytes(411, 640)],
    ] as const) {
      const t = setup();
      uploaded(t, NEW_ID, ext, l, sm);
      const r = await t.put('sup-board-lock', form(undefined, { images: [...storedProduct().images, newImage({ ext })] }));
      expect(r.statusCode).toBe(200);
      expect(json(r).product.images.map((i: { id: string }) => i.id).at(-1)).toBe(NEW_ID);
    }
  });

  it.each([
    ['variant s missing (upload broke off)', (t: ReturnType<typeof setup>) => t.objects.set(`data/shop/img/sup-board-lock/${NEW_ID}-l.webp`, { body: webpBytes(1400, 933), contentType: 'image/webp' })],
    ['PDF bytes as .png', (t: ReturnType<typeof setup>) => uploaded(t, NEW_ID, 'png', new TextEncoder().encode('%PDF-1.7 xxxxxxxxxxxxxxxxxxxx'), new TextEncoder().encode('%PDF-1.7'))],
    ['HTML', (t: ReturnType<typeof setup>) => uploaded(t, NEW_ID, 'webp', new TextEncoder().encode('<html><script>alert(1)</script>'), new TextEncoder().encode('<html>'))],
    ['SVG', (t: ReturnType<typeof setup>) => uploaded(t, NEW_ID, 'webp', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>'), new TextEncoder().encode('<svg/>'))],
    ['l wider than 1400', (t: ReturnType<typeof setup>) => uploaded(t, NEW_ID, 'webp', webpBytes(1600, 1067), webpBytes(640, 427))],
    ['s longer than 640', (t: ReturnType<typeof setup>) => uploaded(t, NEW_ID, 'webp', webpBytes(1400, 933), webpBytes(800, 533))],
    ['type ≠ ext (PNG bytes as webp)', (t: ReturnType<typeof setup>) => uploaded(t, NEW_ID, 'webp', pngBytes(1400, 933), pngBytes(640, 427))],
    ['stored Content-Type ≠ ext', (t: ReturnType<typeof setup>) => uploaded(t, NEW_ID, 'webp', webpBytes(1400, 933), webpBytes(640, 427), 'text/html')],
  ])('Ersetzen gescheitert, %s: 400 invalid_image [images[0]], product unchanged, objects of the id deleted', async (_case, prepare) => {
    const t = setup();
    const [old, second] = storedProduct().images;
    uploaded(t, old.id, 'png', pngBytes(700, 500), pngBytes(640, 457));
    prepare(t);
    const r = await t.put('sup-board-lock', form(undefined, { images: [newImage({ alt: old.alt }), second] }));
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'invalid_image', fields: ['images[0]'] });
    expect(t.products.get('sup-board-lock')).toEqual(storedProduct());
    expect([...t.objects.keys()].filter((k) => k.includes(NEW_ID))).toEqual([]);
    expect(t.objects.has(`data/shop/img/sup-board-lock/${old.id}-l.png`)).toBe(true);
    expect(t.meta.revision).toBe(0);
  });

  it('a new image with an empty English alt text is 400 invalid_product [images[0].alt.en] (Alt-Text Pflicht)', async () => {
    const t = setup();
    uploaded(t, NEW_ID, 'webp', webpBytes(1400, 933), webpBytes(640, 427));
    const r = await t.put('sup-board-lock', form(undefined, { images: [newImage({ alt: { de: 'Schloss', en: '' } })] }));
    expect(json(r).error).toMatchObject({ code: 'invalid_product', fields: ['images[0].alt.en'] });
  });

  it('E04-REQ-85/86, Protokoll Bilder: reorder and a changed alt text are saved and logged as images with before', async () => {
    const t = setup();
    const [a, b] = storedProduct().images;
    const r = await t.put('sup-board-lock', form(undefined, { images: [b, { ...a, alt: { de: 'Schloss', en: 'Board lock' } }] }));
    expect(r.statusCode).toBe(200);
    expect(json(r).product.images.map((i: { id: string }) => i.id)).toEqual([b.id, a.id]);
    expect(json(r).product.images[1].alt.en).toBe('Board lock');
    expect(t.entries.get('sup-board-lock')![0]).toMatchObject({ changed: ['images'], before: storedProduct() });
    expect(t.catalog().products[0].images[0].src).toContain(b.id);
    expect(t.catalog().products[0].images[1].alt.en).toBe('Board lock');
  });

  it('known images keep ext and size of the record whatever the form says', async () => {
    const t = setup();
    const [a, b] = storedProduct().images;
    const r = await t.put('sup-board-lock', form(undefined, { images: [{ ...a, width: 1, height: 1, ext: 'webp' }, b] }));
    expect(json(r).product.images[0]).toEqual(a);
  });
});

describe('Story 2.5: orphaned uploads', () => {
  const old = new Date(NOW.getTime() - 25 * 60 * 60 * 1000);
  const fresh = new Date(NOW.getTime() - 60 * 60 * 1000);

  it('every publish deletes objects no product names that are older than 24 h; fresh uploads and named images stay', async () => {
    const t = setup();
    const named = storedProduct().images[0];
    t.objects.set(`data/shop/img/sup-board-lock/${named.id}-l.png`, { body: pngBytes(700, 500), lastModified: old });
    t.objects.set('data/shop/img/sup-board-lock/01JOLD00000000000000000000-l.webp', { body: 'x', lastModified: old });
    t.objects.set('data/shop/img/gone/01JOLD00000000000000000001-s.webp', { body: 'x', lastModified: old });
    t.objects.set('data/shop/img/sup-board-lock/01JFRESH000000000000000000-l.webp', { body: 'x', lastModified: fresh });
    const r = await t.call('POST /api/admin/catalog/publish');
    expect(r.statusCode).toBe(200);
    expect([...t.objects.keys()].filter((k) => k.startsWith('data/shop/img/')).sort()).toEqual([
      `data/shop/img/sup-board-lock/${named.id}-l.png`,
      'data/shop/img/sup-board-lock/01JFRESH000000000000000000-l.webp',
    ]);
  });

  it('a failing cleanup only logs images_cleanup_failed', async () => {
    const t = setup();
    t.bucket.listImages = async () => {
      throw Object.assign(new Error('denied'), { name: 'AccessDenied' });
    };
    const r = await t.put('sup-board-lock', form(undefined, { price: 4250 }));
    expect(r.statusCode).toBe(200);
    expect(t.logs.map((l) => [l.event, l.code])).toContainEqual(['images_cleanup_failed', 'AccessDenied']);
  });

  it('logs of create and upload hold no texts', async () => {
    const t = setup([]);
    await post(t, newProduct({ name: { de: 'Geheimer Halter', en: 'Secret holder' } }));
    await upload(t, 'test-halter', { contentType: 'image/webp', bytes: 5 });
    const text = JSON.stringify(t.logs);
    for (const secret of ['Geheimer', 'Secret', USER]) expect(text).not.toContain(secret);
    expect(t.logs.map((l) => l.event)).toEqual(['product_created', 'catalog_published', 'image_upload_issued']);
  });
});
