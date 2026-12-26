// Artikelgruppen: group records GROUP/<slug> in products-admin (list, read, create, change with If-Match, delete
// only when empty, history, image upload with the product pipeline), the shared address /<lang>/shop/<slug>/ of
// groups and products (slug_taken both ways), product forms with `groups`, the published catalogue with groups,
// the DynamoDB commands of the group store, and the group seed with the migration groups-outdoor-initial.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { StoredGroup } from '../../shared/src/groups.ts';
import { INITIAL_GROUP, parsePublicCatalog, PLACEHOLDER_MARKER, type StoredProduct } from '../../shared/src/products.ts';
import { GROUP_SEED_VERSION, SEED_VERSION, seedGroups, seedProducts } from '../../shared/src/seed.ts';
import { createProductsHandler, type ProductLog, type ProductsDeps, type ProductsRequest } from '../src/products-admin.ts';
import { createSeedHandler, runSeed, type SeedBundle } from '../src/products-seed.ts';
import { groupKey, productsStore, seedStore } from '../src/products-store.ts';
import { memoryBucket, memoryProductStore, pngBytes, storedGroup, storedProduct } from './helpers.ts';

const NOW = new Date('2026-12-26T09:00:00.000Z');
const USER = 'op-1';
const json = (r: { body: string }) => JSON.parse(r.body);

function setup(products: StoredProduct[] = [storedProduct({ groups: ['outdoor'] })], groups: StoredGroup[] = [storedGroup()], deps: Partial<ProductsDeps> = {}) {
  const db = memoryProductStore(products, groups);
  const s3 = memoryBucket();
  const logs: ProductLog[] = [];
  const handle = createProductsHandler({ store: db.store, bucket: s3.bucket, now: () => NOW, wwwRules: false, log: (e) => logs.push(e), ...deps });
  const call = (routeKey: string, request: Partial<ProductsRequest> = {}) => handle({ routeKey, actor: USER, ...request });
  const body = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));
  const create = (value: unknown) => call('POST /api/admin/groups', { body: body(value) });
  const put = (slug: string, value: unknown, version: string | null = '"1"') =>
    call('PUT /api/admin/groups/{slug}', { pathParameters: { slug }, headers: version === null ? {} : { 'If-Match': version }, body: body(value) });
  const del = (slug: string, version: string | null = '"1"') =>
    call('DELETE /api/admin/groups/{slug}', { pathParameters: { slug }, headers: version === null ? {} : { 'if-match': version } });
  return { ...db, ...s3, logs, call, create, put, del };
}

/** The group form the admin sends. */
function groupForm(g: StoredGroup = storedGroup(), patch: Record<string, unknown> = {}) {
  return {
    order: g.order,
    status: g.status,
    name: g.name,
    short: g.short,
    description: g.description,
    seoTitle: g.seoTitle,
    seoDescription: g.seoDescription,
    image: g.image,
    ...patch,
  };
}

const newGroup = (slug: string, patch: Record<string, unknown> = {}) => ({ slug, ...groupForm(storedGroup({ slug }), { order: undefined, ...patch }) });

describe('GET /api/admin/groups', () => {
  it('lists every group incl. hidden by order with its number of products, revisions and deleted ones', async () => {
    const t = setup(
      [storedProduct({ slug: 'a', groups: ['outdoor', 'camping'] }), storedProduct({ slug: 'b', order: 20, groups: ['outdoor'] }), storedProduct({ slug: 'c', order: 30 })],
      [storedGroup(), storedGroup({ slug: 'camping', order: 10, status: 'hidden' }), storedGroup({ slug: 'discgolf', order: 20 })],
    );
    const r = await t.call('GET /api/admin/groups');
    expect(r.statusCode).toBe(200);
    const data = json(r);
    expect(data.groups.map((g: StoredGroup & { productCount: number }) => [g.slug, g.productCount])).toEqual([
      ['camping', 1],
      ['discgolf', 0],
      ['outdoor', 2],
    ]);
    expect(data).toMatchObject({ revision: 0, publishedRevision: 0, deleted: [] });
  });
});

describe('POST /api/admin/groups', () => {
  it('creates a group (version 1, log create, revision + 1) at the end and publishes it with the catalogue', async () => {
    const t = setup();
    const r = await t.create(newGroup('camping', { name: { de: ' Camping ', en: 'Camping' } }));
    expect(r.statusCode).toBe(201);
    expect(r.headers.etag).toBe('"1"');
    const group = json(r).group as StoredGroup;
    expect(group).toMatchObject({ slug: 'camping', order: 40, version: 1, updatedBy: USER, image: null, name: { de: 'Camping', en: 'Camping' } });
    expect(t.groupEntries.get('camping')).toEqual([{ at: NOW.toISOString(), action: 'create', by: USER, toVersion: 1 }]);
    expect(json(r).publish).toEqual({ ok: true, revision: 1 });
    expect(t.catalog().groups.map((g: { slug: string }) => g.slug)).toEqual(['outdoor', 'camping']);
  });

  it('400 slug_taken when a product has the slug (/<lang>/shop/<slug>/ is shared), group_exists for a group', async () => {
    const t = setup();
    const taken = await t.create(newGroup('sup-board-lock'));
    expect(taken.statusCode).toBe(400);
    expect(json(taken).error).toMatchObject({ code: 'slug_taken', fields: ['slug'] });
    const exists = await t.create(newGroup('outdoor'));
    expect(json(exists).error).toMatchObject({ code: 'group_exists', fields: ['slug'] });
    expect(t.groups.size).toBe(1);
  });

  it('400 invalid_group for reserved or malformed slugs, missing texts, too long SEO texts and an image', async () => {
    const t = setup();
    for (const slug of ['gruppe', 'group', 'kasse', 'artikel', 'neu', 'Camping', '-x']) {
      const r = await t.create(newGroup(slug));
      expect(json(r).error, slug).toMatchObject({ code: 'invalid_group', fields: ['slug'] });
    }
    const r = await t.create(
      newGroup('camping', { name: { de: '', en: 'Camping' }, seoTitle: { de: 'x'.repeat(71), en: '' }, seoDescription: { de: '', en: 'y'.repeat(161) } }),
    );
    expect(json(r).error.fields.sort()).toEqual(['name.de', 'seoDescription.en', 'seoTitle.de']);
    const withImage = await t.create(newGroup('camping', { image: { id: '01JABCDEFGHJKMNPQRSTVWXYZ0', ext: 'png', width: 10, height: 10, alt: { de: 'a', en: 'b' } } }));
    expect(json(withImage).error).toMatchObject({ code: 'invalid_group', fields: ['image'] });
    expect(json(await t.create('{"slug":')).error.code).toBe('invalid_request');
    expect(json(await t.create({ ...newGroup('camping'), extra: 1 })).error.code).toBe('invalid_request');
  });

  it('400 groups_full at 30 groups', async () => {
    const groups = Array.from({ length: 30 }, (_, i) => storedGroup({ slug: `g${i}`, order: i }));
    const t = setup([], groups);
    expect(json(await t.create(newGroup('camping'))).error.code).toBe('groups_full');
  });

  it('www rules: PLATZHALTER keeps a visible group out (group_not_listable), hidden is fine', async () => {
    const t = setup([], [], { wwwRules: true });
    const marked = { de: `${PLACEHOLDER_MARKER} Text`, en: 'Text' };
    const r = await t.create(newGroup('camping', { short: marked }));
    expect(json(r).error).toMatchObject({ code: 'group_not_listable', fields: ['short.de'] });
    expect((await t.create(newGroup('camping', { short: marked, status: 'hidden' }))).statusCode).toBe(201);
  });
});

describe('POST /api/admin/products and PUT with groups', () => {
  const productBody = (slug: string, groups?: string[]) => ({
    slug,
    status: 'hidden',
    price: null,
    shipping: 500,
    name: { de: 'Neu', en: 'New' },
    short: { de: 'Kurz', en: 'Short' },
    description: { de: [], en: [] },
    images: [],
    ...(groups ? { groups } : {}),
  });

  it('a product may not take the slug of a group (400 slug_taken)', async () => {
    const t = setup();
    const r = await t.call('POST /api/admin/products', { body: JSON.stringify(productBody('outdoor')) });
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'slug_taken', fields: ['slug'] });
  });

  it('creates with existing groups only; unknown groups are 400 invalid_product [groups]; left out = none', async () => {
    const t = setup();
    expect(json(await t.call('POST /api/admin/products', { body: JSON.stringify(productBody('neu-teil', ['outdoor'])) })).product.groups).toEqual(['outdoor']);
    expect(json(await t.call('POST /api/admin/products', { body: JSON.stringify(productBody('neu-zwei')) })).product.groups).toEqual([]);
    const unknown = await t.call('POST /api/admin/products', { body: JSON.stringify(productBody('neu-drei', ['camping'])) });
    expect(json(unknown).error).toMatchObject({ code: 'invalid_product', fields: ['groups'] });
    const twice = await t.call('POST /api/admin/products', { body: JSON.stringify(productBody('neu-vier', ['outdoor', 'outdoor'])) });
    expect(json(twice).error).toMatchObject({ code: 'invalid_product', fields: ['groups'] });
  });

  it('PUT sets, keeps (key left out) and checks groups; the log names groups', async () => {
    const p = storedProduct({ groups: ['outdoor'] });
    const t = setup([p], [storedGroup(), storedGroup({ slug: 'camping', order: 10 })]);
    const form = { status: p.status, price: p.price, shipping: p.shipping, name: p.name, short: p.short, description: p.description, images: p.images };
    const kept = await t.call('PUT /api/admin/products/{slug}', { pathParameters: { slug: p.slug }, headers: { 'if-match': '"1"' }, body: JSON.stringify(form) });
    expect(json(kept).product.groups).toEqual(['outdoor']);
    const set = await t.call('PUT /api/admin/products/{slug}', { pathParameters: { slug: p.slug }, headers: { 'if-match': '"2"' }, body: JSON.stringify({ ...form, groups: ['outdoor', 'camping'] }) });
    expect(json(set).product.groups).toEqual(['camping', 'outdoor']);
    expect(t.entries.get(p.slug)!.at(-1)!.changed).toEqual(['groups']);
    // The catalogue names the groups of the product in group order.
    expect(t.catalog().products[0].groups).toEqual(['camping', 'outdoor']);
    const bad = await t.call('PUT /api/admin/products/{slug}', { pathParameters: { slug: p.slug }, headers: { 'if-match': '"3"' }, body: JSON.stringify({ ...form, groups: ['discgolf'] }) });
    expect(json(bad).error).toMatchObject({ code: 'invalid_product', fields: ['groups'] });
  });
});

describe('GET/PUT /api/admin/groups/{slug}', () => {
  it('GET answers with the group and ETag; 404 for an unknown slug', async () => {
    const t = setup([], [storedGroup({ version: 4 })]);
    const r = await t.call('GET /api/admin/groups/{slug}', { pathParameters: { slug: 'outdoor' } });
    expect(r.headers.etag).toBe('"4"');
    expect(json(r).group.slug).toBe('outdoor');
    expect((await t.call('GET /api/admin/groups/{slug}', { pathParameters: { slug: 'nope' } })).statusCode).toBe(404);
  });

  it('saves with If-Match (428 without, 409 version_conflict with the current group), logs changed fields with before', async () => {
    const t = setup();
    expect((await t.put('outdoor', groupForm(), null)).statusCode).toBe(428);
    const stale = await t.put('outdoor', groupForm(), '"7"');
    expect(stale.statusCode).toBe(409);
    expect(json(stale).error).toMatchObject({ code: 'version_conflict', group: { slug: 'outdoor', version: 1 } });
    const r = await t.put('outdoor', groupForm(storedGroup(), { order: 5, description: { de: ['Absatz.'], en: ['Paragraph.'] }, seoTitle: { de: 'Outdoor-Teile', en: '' } }));
    expect(r.statusCode).toBe(200);
    expect(json(r).group).toMatchObject({ order: 5, version: 2, seoTitle: { de: 'Outdoor-Teile', en: '' } });
    const entry = t.groupEntries.get('outdoor')!.at(-1)!;
    expect(entry).toMatchObject({ action: 'update', fromVersion: 1, toVersion: 2, changed: ['order', 'description', 'seoTitle'] });
    expect(entry.before).toMatchObject({ version: 1 });
    expect(t.catalog().groups[0]).toMatchObject({ slug: 'outdoor', description: { de: ['Absatz.'], en: ['Paragraph.'] }, image: null });
    // The slug is fixed: another slug in the body fails.
    expect(json(await t.put('outdoor', { ...groupForm(), slug: 'x' }, '"2"')).error.fields).toEqual(['slug']);
  });

  it('a new image is checked from its files (size of l), the replaced one is deleted after publishing', async () => {
    const t = setup();
    const issued = await t.call('POST /api/admin/groups/{slug}/image', { pathParameters: { slug: 'outdoor' }, body: JSON.stringify({ contentType: 'image/png', bytes: 2000 }) });
    expect(issued.statusCode).toBe(201);
    const grant = json(issued);
    expect(grant.uploads.map((u: { variant: string }) => u.variant)).toEqual(['l', 's']);
    expect(t.presigned.map((p) => p.key)).toEqual([`data/shop/img/outdoor/${grant.imageId}-l.png`, `data/shop/img/outdoor/${grant.imageId}-s.png`]);
    // Missing files: invalid_image, the group stays.
    const image = { id: grant.imageId, ext: 'png', width: 1, height: 1, alt: { de: 'Zelt', en: 'Tent' } };
    expect(json(await t.put('outdoor', groupForm(storedGroup(), { image }))).error).toMatchObject({ code: 'invalid_image', fields: ['image'] });
    t.objects.set(`data/shop/img/outdoor/${grant.imageId}-l.png`, { body: pngBytes(1400, 933), contentType: 'image/png' });
    t.objects.set(`data/shop/img/outdoor/${grant.imageId}-s.png`, { body: pngBytes(640, 427), contentType: 'image/png' });
    const r = await t.put('outdoor', groupForm(storedGroup(), { image }));
    expect(r.statusCode).toBe(200);
    expect(json(r).group.image).toMatchObject({ id: grant.imageId, width: 1400, height: 933 });
    expect(t.catalog().groups[0].image).toMatchObject({ src: `/data/shop/img/outdoor/${grant.imageId}-l.png`, width: 1400, alt: { de: 'Zelt', en: 'Tent' } });
    // Remove the image: its objects go after the publish.
    const removed = await t.put('outdoor', groupForm(storedGroup(), { image: null }), '"2"');
    expect(json(removed).group.image).toBeNull();
    expect([...t.objects.keys()].filter((k) => k.startsWith('data/shop/img/outdoor/'))).toEqual([]);
  });

  it('image upload: 404 for an unknown group, refused types and sizes', async () => {
    const t = setup();
    const up = (slug: string, value: unknown) => t.call('POST /api/admin/groups/{slug}/image', { pathParameters: { slug }, body: JSON.stringify(value) });
    expect((await up('nope', { contentType: 'image/png', bytes: 1 })).statusCode).toBe(404);
    expect(json(await up('outdoor', { contentType: 'image/gif', bytes: 1 })).error.code).toBe('invalid_image_type');
    expect(json(await up('outdoor', { contentType: 'image/png', bytes: 11 * 1024 * 1024 })).error.code).toBe('image_too_large');
    expect(json(await up('outdoor', { contentType: 'image/png', bytes: 1, replaces: 'x' })).error.code).toBe('invalid_request');
  });

  it('the orphan cleanup after a publish keeps the objects of a group image', async () => {
    const image = { id: '01JABCDEFGHJKMNPQRSTVWXYZ5', ext: 'png' as const, width: 640, height: 480, alt: { de: 'a', en: 'b' } };
    const t = setup([], [storedGroup({ image })]);
    const old = new Date(NOW.getTime() - 48 * 3600 * 1000);
    t.objects.set(`data/shop/img/outdoor/${image.id}-l.png`, { body: 'x', lastModified: old });
    t.objects.set('data/shop/img/outdoor/01JABCDEFGHJKMNPQRSTVWXYZ9-l.png', { body: 'x', lastModified: old });
    await t.call('POST /api/admin/catalog/publish');
    expect(t.objects.has(`data/shop/img/outdoor/${image.id}-l.png`)).toBe(true);
    expect(t.objects.has('data/shop/img/outdoor/01JABCDEFGHJKMNPQRSTVWXYZ9-l.png')).toBe(false);
  });
});

describe('DELETE /api/admin/groups/{slug}', () => {
  it('400 group_not_empty while products name the group, with those products', async () => {
    const t = setup([storedProduct({ groups: ['outdoor'] }), storedProduct({ slug: 'b', order: 2, name: { de: 'Bravo', en: 'Bravo' }, groups: ['outdoor'] })]);
    const r = await t.del('outdoor');
    expect(r.statusCode).toBe(400);
    expect(json(r).error).toMatchObject({ code: 'group_not_empty', products: [{ slug: 'b', name: 'Bravo' }, { slug: 'sup-board-lock', name: 'SUP Board Lock' }] });
    expect(t.groups.has('outdoor')).toBe(true);
  });

  it('deletes an empty group under its version, logs it, publishes and removes its images', async () => {
    const t = setup([storedProduct({ groups: [] })]);
    t.objects.set('data/shop/img/outdoor/01JABCDEFGHJKMNPQRSTVWXYZ5-l.png', { body: 'x' });
    expect((await t.del('outdoor', '"3"')).statusCode).toBe(409);
    const r = await t.del('outdoor');
    expect(r.statusCode).toBe(200);
    expect(t.groups.has('outdoor')).toBe(false);
    expect(t.deletedGroups).toEqual([{ slug: 'outdoor', by: USER, at: NOW.toISOString() }]);
    expect(t.groupEntries.get('outdoor')!.at(-1)).toMatchObject({ action: 'delete', fromVersion: 1 });
    expect(t.catalog().groups).toEqual([]);
    expect(t.objects.has('data/shop/img/outdoor/01JABCDEFGHJKMNPQRSTVWXYZ5-l.png')).toBe(false);
    const history = await t.call('GET /api/admin/groups/{slug}/history', { pathParameters: { slug: 'outdoor' } });
    expect(json(history).entries.map((e: { action: string }) => e.action)).toEqual(['delete']);
    expect(json(await t.call('GET /api/admin/groups')).deleted).toEqual([{ slug: 'outdoor', by: USER, at: NOW.toISOString() }]);
  });
});

describe('published catalogue with groups', () => {
  it('lists only visible groups by order; products name only visible groups; old readers still parse it', async () => {
    const t = setup(
      [storedProduct({ groups: ['outdoor', 'secret'] })],
      [storedGroup(), storedGroup({ slug: 'secret', order: 1, status: 'hidden' }), storedGroup({ slug: 'camping', order: 10 })],
    );
    await t.call('POST /api/admin/catalog/publish');
    const file = t.catalog();
    expect(file.groups.map((g: { slug: string }) => g.slug)).toEqual(['camping', 'outdoor']);
    expect(file.groups[0]).not.toHaveProperty('version');
    expect(file.products[0].groups).toEqual(['outdoor']);
    const parsed = parsePublicCatalog(file)!;
    expect(parsed.groups!.map((g) => g.slug)).toEqual(['camping', 'outdoor']);
    expect(parsed.products[0].groups).toEqual(['outdoor']);
  });
});

describe('group store (DynamoDB commands)', () => {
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
  const cancelled = () => Object.assign(new Error('cancelled'), { name: 'TransactionCanceledException', CancellationReasons: [{ Code: 'ConditionalCheckFailed' }] });
  const entry = { at: NOW.toISOString(), action: 'update' as const, by: 'op', fromVersion: 1, toVersion: 2, changed: ['name'] };

  it('lists groups with a consistent Query on GROUP, without table keys', async () => {
    const { client, commands } = fakeClient(() => ({ Items: [{ PK: 'GROUP', SK: 'outdoor', slug: 'outdoor' }] }));
    expect(await productsStore(client, 't').listGroups()).toEqual([{ slug: 'outdoor' }]);
    expect(commands[0].input).toMatchObject({ ExpressionAttributeValues: { ':pk': 'GROUP' }, ConsistentRead: true });
  });

  it('creates, saves and deletes in one transaction each: condition, GROUPLOG#, revision; conflicts are reported', async () => {
    const { client, commands } = fakeClient();
    const store = productsStore(client, 't');
    expect(await store.createGroup(storedGroup(), { ...entry, action: 'create' })).toBe('ok');
    expect(await store.updateGroup(storedGroup({ version: 2 }), 1, entry)).toBe('ok');
    expect(await store.deleteGroup('outdoor', 2, { ...entry, action: 'delete' })).toBe('ok');
    const [created, updated, deleted] = commands.map((c) => c.input.TransactItems as Array<Record<string, Record<string, unknown>>>);
    expect(created[0].Put).toMatchObject({ Item: { ...groupKey('outdoor') }, ConditionExpression: 'attribute_not_exists(PK)' });
    expect(created[1].Put.Item).toMatchObject({ PK: 'GROUPLOG#outdoor', action: 'create' });
    expect(created[2].Update).toMatchObject({ Key: { PK: 'CATALOG', SK: 'META' }, UpdateExpression: 'ADD #revision :one' });
    expect(updated[0].Put).toMatchObject({ Item: { PK: 'GROUP', SK: 'outdoor', version: 2 }, ConditionExpression: '#version = :v', ExpressionAttributeValues: { ':v': 1 } });
    expect(deleted[0].Delete).toMatchObject({ Key: { PK: 'GROUP', SK: 'outdoor' }, ExpressionAttributeValues: { ':v': 2 } });
    expect(deleted[2].Put.Item).toMatchObject({ PK: 'GROUPLOG#_deleted', slug: 'outdoor' });
    const conflict = fakeClient(() => {
      throw cancelled();
    });
    expect(await productsStore(conflict.client, 't').updateGroup(storedGroup(), 1, entry)).toBe('conflict');
    expect(await productsStore(conflict.client, 't').createGroup(storedGroup(), entry)).toBe('exists');
    expect(await seedStore(conflict.client, 't').putGroupIfAbsent(storedGroup(), { ...entry, action: 'seed' })).toBe('exists');
  });

  it('the group seed marker is SEED/groups', async () => {
    const { client, commands } = fakeClient(() => ({ Item: { seedVersion: 1 } }));
    const store = seedStore(client, 't');
    expect(await store.getGroupMarker()).toBe(1);
    await store.putGroupMarker(1, NOW.toISOString(), ['outdoor']);
    expect(commands[0].input).toMatchObject({ Key: { PK: 'SEED', SK: 'groups' }, ConsistentRead: true });
    expect(commands[1].input.Item).toMatchObject({ PK: 'SEED', SK: 'groups', seedVersion: 1, slugs: ['outdoor'] });
  });
});

describe('group seed and migration groups-outdoor-initial', () => {
  const content = fileURLToPath(new URL('../../content', import.meta.url));
  function bundle(): SeedBundle {
    const data = seedProducts(content, { wwwRules: false, now: NOW });
    return {
      seedVersion: SEED_VERSION,
      products: data.products,
      images: data.images.map((i) => ({ keys: i.keys, base64: i.bytes.toString('base64') })),
      groupSeedVersion: GROUP_SEED_VERSION,
      groups: seedGroups(content, { wwwRules: false, now: NOW }),
    };
  }

  it('content/groups/ holds Camping, Discgolf (Disc golf) and Outdoor, visible, in that order, without image', () => {
    const groups = seedGroups(content, { wwwRules: true, now: NOW });
    expect(groups.map((g) => [g.slug, g.name.de, g.name.en, g.status, g.image])).toEqual([
      ['camping', 'Camping', 'Camping', 'visible', null],
      ['discgolf', 'Discgolf', 'Disc golf', 'visible', null],
      ['outdoor', 'Outdoor', 'Outdoor', 'visible', null],
    ]);
  });

  it('a new stage: groups first (marker SEED/groups), then the products in outdoor; the catalogue lists the groups', async () => {
    const db = memoryProductStore();
    const s3 = memoryBucket();
    const result = await createSeedHandler({ store: db.store, bucket: s3.bucket, data: bundle(), now: () => NOW, log: () => {} })({ RequestType: 'Create' });
    expect(result.Data?.groupsSeeded).toBe('camping,discgolf,outdoor');
    expect(db.groupMarker()).toMatchObject({ seedVersion: GROUP_SEED_VERSION, slugs: ['camping', 'discgolf', 'outdoor'] });
    expect(db.groupEntries.get('outdoor')).toEqual([{ at: NOW.toISOString(), action: 'seed', by: 'seed', toVersion: 1 }]);
    for (const p of db.products.values()) expect(p.groups).toEqual(['outdoor']);
    expect(s3.catalog().groups.map((g: { slug: string }) => g.slug)).toEqual(['camping', 'discgolf', 'outdoor']);
  });

  it('an existing stage: groups once (attribute_not_exists), every product without groups into outdoor once, logged', async () => {
    const db = memoryProductStore([storedProduct({ version: 3 }), storedProduct({ slug: 'b', order: 2, groups: [] })]);
    const s3 = memoryBucket();
    const logs: { event: string; slug?: string; code?: string }[] = [];
    const deps = { store: db.store, bucket: s3.bucket, data: bundle(), now: () => NOW, log: (e: { event: string; slug?: string; code?: string }) => logs.push(e) };
    // The product marker exists already: only groups and migrations run.
    await db.store.putMarker(SEED_VERSION, NOW.toISOString(), []);
    const first = await runSeed(deps);
    expect(first.groupsSeeded).toEqual(['camping', 'discgolf', 'outdoor']);
    expect(first.grouped).toEqual(['sup-board-lock']);
    expect(db.products.get('sup-board-lock')).toMatchObject({ groups: [INITIAL_GROUP], version: 4, updatedBy: 'seed' });
    expect(db.entries.get('sup-board-lock')!.at(-1)).toMatchObject({ action: 'update', changed: ['groups'], fromVersion: 3, toVersion: 4 });
    // A product the operator left without groups stays so.
    expect(db.products.get('b')!.groups).toEqual([]);
    expect(first.publish?.ok).toBe(true);
    // Second run: nothing to do, no publish; an edited or deleted group is not seeded again.
    db.groups.delete('camping');
    const again = await runSeed(deps);
    expect(again).toMatchObject({ groupsSeeded: [], grouped: [] });
    expect(again.publish).toBeUndefined();
    expect(db.groups.has('camping')).toBe(false);
  });

  it('a product with the slug of a seed group keeps it: the group is skipped; without outdoor the migration waits', async () => {
    const db = memoryProductStore([storedProduct({ slug: 'outdoor' })]);
    const s3 = memoryBucket();
    const logs: { event: string; slug?: string; code?: string }[] = [];
    await db.store.putMarker(SEED_VERSION, NOW.toISOString(), []);
    const result = await runSeed({ store: db.store, bucket: s3.bucket, data: bundle(), now: () => NOW, log: (e) => logs.push(e) });
    expect(result.groupsSeeded).toEqual(['camping', 'discgolf']);
    expect(logs).toContainEqual(expect.objectContaining({ event: 'group_seed_skipped', slug: 'outdoor', code: 'slug_taken' }));
    expect(result.grouped).toEqual([]);
    expect(logs).toContainEqual(expect.objectContaining({ event: 'migration_skipped', code: 'groups-outdoor-initial' }));
    expect(db.products.get('outdoor')!.groups).toBeUndefined();
  });
});
