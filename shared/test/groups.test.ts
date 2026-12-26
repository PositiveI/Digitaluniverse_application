// Artikelgruppen: group form check, listing rules, seed files, product groups and the public catalogue.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkGroupInput, groupListingBlockers, validateGroupData, type StoredGroup } from '../src/groups.ts';
import {
  checkProductInput,
  INITIAL_GROUP,
  isGroupList,
  LIMITS,
  parsePublicCatalog,
  toPublicCatalog,
  validateProductData,
} from '../src/products.ts';
import { fallbackCatalog, seedGroups, seedProducts, withSeedGroups } from '../src/seed.ts';

const content = fileURLToPath(new URL('../../content', import.meta.url));
const ID1 = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const ID2 = '01JABCDEFGHJKMNPQRSTVWXYZ1';
const now = new Date('2026-12-26T10:00:00Z');

const form = (over: Record<string, unknown> = {}) => ({
  status: 'visible',
  name: { de: 'Camping', en: 'Camping' },
  short: { de: 'Für draussen', en: 'For outside' },
  ...over,
});

const group = (over: Partial<StoredGroup> = {}): StoredGroup => ({
  slug: 'camping',
  order: 10,
  status: 'visible',
  name: { de: 'Camping', en: 'Camping' },
  short: { de: 'Kurz', en: 'Short' },
  description: { de: [], en: [] },
  seoTitle: { de: '', en: '' },
  seoDescription: { de: '', en: '' },
  image: null,
  version: 1,
  createdAt: now.toISOString(),
  updatedAt: now.toISOString(),
  updatedBy: 'seed',
  ...over,
});

describe('checkGroupInput', () => {
  it('accepts a minimal form; description and SEO default to empty, texts are trimmed', () => {
    const result = checkGroupInput(form({ name: { de: '  Camping ', en: 'Camping' } }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.name.de).toBe('Camping');
    expect(result.value.description).toEqual({ de: [], en: [] });
    expect(result.value.seoTitle).toEqual({ de: '', en: '' });
    expect(result.value.image).toBeNull();
  });

  it('names every failing field', () => {
    const result = checkGroupInput(
      form({
        name: { de: '', en: 'x' },
        seoTitle: { de: 'x'.repeat(71), en: '' },
        seoDescription: { de: '', en: 'x'.repeat(161) },
        status: 'gone',
        order: -1,
        description: { de: [''], en: [] },
      }),
    );
    expect(result).toEqual({
      ok: false,
      code: 'invalid_group',
      fields: expect.arrayContaining(['name.de', 'seoTitle.de', 'seoDescription.en', 'status', 'order', 'description.de']),
    });
  });

  it('rejects unknown keys and non-objects as invalid_request', () => {
    expect(checkGroupInput(form({ evil: 1 }))).toEqual({ ok: false, code: 'invalid_request', fields: [] });
    expect(checkGroupInput('x')).toEqual({ ok: false, code: 'invalid_request', fields: [] });
    expect(checkGroupInput(form({ name: { de: 'a', en: 'b', fr: 'c' } }))).toEqual({ ok: false, code: 'invalid_request', fields: [] });
  });

  it('checks the slug of a new group (format, reserved) and fixes it on update', () => {
    expect(checkGroupInput(form({ slug: 'Camping!' }))).toMatchObject({ ok: false, fields: ['slug'] });
    expect(checkGroupInput(form({ slug: 'kasse' }))).toMatchObject({ ok: false, fields: ['slug'] });
    expect(checkGroupInput(form({ slug: 'gruppe' }))).toMatchObject({ ok: false, fields: ['slug'] });
    expect(checkGroupInput(form({ slug: 'other' }), group())).toMatchObject({ ok: false, fields: ['slug'] });
    expect(checkGroupInput(form({ slug: 'camping' }), group()).ok).toBe(true);
  });

  it('a new image is checked in full and reported; the stored one keeps its size; a replaced one is removed', () => {
    const image = { id: ID1, ext: 'webp', width: 1400, height: 900, alt: { de: 'Zelt', en: 'Tent' } };
    const fresh = checkGroupInput(form({ image }));
    expect(fresh).toMatchObject({ ok: true, newImageId: ID1 });
    const stored = group({ image: { id: ID1, ext: 'webp', width: 1400, height: 900, alt: { de: 'a', en: 'b' } } });
    const same = checkGroupInput(form({ image: { id: ID1, alt: { de: 'Neu', en: 'New' } } }), stored);
    expect(same).toMatchObject({ ok: true, value: { image: { id: ID1, width: 1400, alt: { de: 'Neu' } } } });
    expect(same.ok && same.newImageId).toBeFalsy();
    const replaced = checkGroupInput(form({ image: { ...image, id: ID2 } }), stored);
    expect(replaced).toMatchObject({ ok: true, newImageId: ID2, removedImage: { id: ID1 } });
    const removed = checkGroupInput(form({ image: null }), stored);
    expect(removed).toMatchObject({ ok: true, removedImage: { id: ID1 }, value: { image: null } });
    expect(checkGroupInput(form({ image: { id: 'x', ext: 'gif', width: 0, height: 1, alt: { de: '', en: 'x' } } }))).toMatchObject({
      ok: false,
      fields: expect.arrayContaining(['image.id', 'image.ext', 'image.size', 'image.alt.de']),
    });
  });
});

describe('groupListingBlockers', () => {
  it('blocks a visible group with PLATZHALTER on www only', () => {
    const marked = group({ short: { de: 'PLATZHALTER', en: 'ok' } });
    expect(groupListingBlockers(marked, { wwwRules: true })).toEqual(['short.de']);
    expect(groupListingBlockers(marked, { wwwRules: false })).toEqual([]);
    expect(groupListingBlockers({ ...marked, status: 'hidden' }, { wwwRules: true })).toEqual([]);
  });
});

describe('seed files content/groups', () => {
  it('ships Camping, Discgolf (EN Disc golf) and Outdoor, visible, without image or description', () => {
    const groups = seedGroups(content, { wwwRules: true, now });
    expect(groups.map((g) => g.slug)).toEqual(['camping', 'discgolf', 'outdoor']);
    expect(groups.find((g) => g.slug === 'discgolf')!.name).toEqual({ de: 'Discgolf', en: 'Disc golf' });
    for (const g of groups) {
      expect(g.status).toBe('visible');
      expect(g.image).toBeNull();
      expect(g.description).toEqual({ de: [], en: [] });
      expect(groupListingBlockers(g, { wwwRules: true })).toEqual([]);
    }
  });

  it('every seed product names existing groups (all in outdoor)', () => {
    const slugs = new Set(seedGroups(content, { wwwRules: false, now }).map((g) => g.slug));
    for (const p of seedProducts(content, { wwwRules: false, now }).products) {
      expect(p.groups).toContain(INITIAL_GROUP);
      expect(p.groups!.every((s) => slugs.has(s))).toBe(true);
      expect(slugs.has(p.slug)).toBe(false);
    }
  });

  it('validateGroupData fails on unknown keys, wrong file name and reserved slugs', () => {
    const data = { slug: 'camping', order: 10, ...form() };
    expect(validateGroupData('camping', data).slug).toBe('camping');
    expect(() => validateGroupData('camping', { ...data, image: null })).toThrow(/unknown key/);
    expect(() => validateGroupData('other', data)).toThrow(/file name/);
    expect(() => validateGroupData('kasse', { ...data, slug: 'kasse' })).toThrow(/reserved/);
    expect(() => validateGroupData('camping', { ...data, name: { de: '', en: '' } })).toThrow(/name\.de/);
  });
});

describe('product groups', () => {
  it('isGroupList: distinct valid slugs, at most LIMITS.groups', () => {
    expect(isGroupList([])).toBe(true);
    expect(isGroupList(['camping', 'outdoor'])).toBe(true);
    expect(isGroupList(['camping', 'camping'])).toBe(false);
    expect(isGroupList(['Camping'])).toBe(false);
    expect(isGroupList('camping')).toBe(false);
    expect(isGroupList(Array.from({ length: LIMITS.groups + 1 }, (_, i) => `g${i}`))).toBe(false);
  });

  it('checkProductInput takes groups only when given and rejects bad lists', () => {
    const product = seedProducts(content, { wwwRules: false, now }).products[0];
    const { slug: _s, version: _v, createdAt: _c, updatedAt: _u, updatedBy: _b, ...input } = product;
    const images = input.images.map(({ rendering: _r, ...i }) => i);
    const ok = checkProductInput({ ...input, images, groups: ['outdoor', 'camping'] }, product);
    expect(ok.ok && ok.value.groups).toEqual(['camping', 'outdoor']);
    const bad = checkProductInput({ ...input, images, groups: ['Nope'] }, product);
    expect(bad).toMatchObject({ ok: false, fields: expect.arrayContaining(['groups']) });
  });

  it('a product file with a bad groups list fails the build', () => {
    const real = JSON.parse(readFileSync(new URL('../../content/products/sup-board-lock.json', import.meta.url), 'utf8'));
    expect(validateProductData('sup-board-lock', real).groups).toEqual(['outdoor']);
    expect(() => validateProductData('sup-board-lock', { ...real, groups: 'outdoor' })).toThrow(/groups/);
  });
});

describe('public catalogue with groups', () => {
  const products = seedProducts(content, { wwwRules: false, now }).products;

  it('lists visible groups by order and per product only visible groups in group order', () => {
    const groups = [group({ slug: 'outdoor', order: 30 }), group({ slug: 'camping', order: 10 }), group({ slug: 'secret', status: 'hidden' })];
    const withFirst = 0;
    const withGroups = products.map((p, i) => ({ ...p, status: 'visible' as const, groups: i === withFirst ? ['outdoor', 'secret', 'camping', 'deleted'] : [] }));
    const catalog = toPublicCatalog(withGroups, 3, now, groups);
    expect(catalog.groups!.map((g) => g.slug)).toEqual(['camping', 'outdoor']);
    const first = catalog.products.find((p) => p.slug === withGroups[withFirst].slug)!;
    expect(first.groups).toEqual(['camping', 'outdoor']);
    expect(JSON.stringify(catalog.groups)).not.toMatch(/version|updatedBy|createdAt/);
    expect(parsePublicCatalog(JSON.parse(JSON.stringify(catalog)))).toEqual(catalog);
  });

  it('a group image is published below data/shop/img/<group>/', () => {
    const image = { id: ID1, ext: 'webp' as const, width: 1400, height: 900, alt: { de: 'Zelt', en: 'Tent' } };
    const catalog = toPublicCatalog(products, 1, now, [group({ image })]);
    expect(catalog.groups![0].image).toMatchObject({ src: `/data/shop/img/camping/${ID1}-l.webp`, srcSmall: `/data/shop/img/camping/${ID1}-s.webp` });
  });

  it('a catalogue without groups (published before Artikelgruppen) puts every product in outdoor', () => {
    const old = JSON.parse(JSON.stringify(toPublicCatalog(products, 1, now)));
    for (const p of old.products) delete p.groups;
    const parsed = parsePublicCatalog(old)!;
    expect(parsed.groups).toBeUndefined();
    expect(parsed.products.every((p) => p.groups.join() === INITIAL_GROUP)).toBe(true);
    const filled = withSeedGroups(parsed, content, { wwwRules: false, now });
    expect(filled.groups!.map((g) => g.slug)).toEqual(['camping', 'discgolf', 'outdoor']);
    expect(withSeedGroups(filled, content, { wwwRules: false, now })).toBe(filled);
  });

  it('rejects a catalogue with a broken group; the fallback catalogue carries the seed groups', () => {
    const catalog = JSON.parse(JSON.stringify(toPublicCatalog(products, 1, now, [group()])));
    catalog.groups[0].name = 'x';
    expect(parsePublicCatalog(catalog)).toBeUndefined();
    expect(fallbackCatalog(content, { wwwRules: false, now }).groups).toHaveLength(3);
  });
});
