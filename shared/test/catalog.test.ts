// Story 2.4 «Artikelpflege»: form check, listing rules, public catalogue and the seed mapping.
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkProductInput,
  IMAGE_ID,
  imageUrl,
  isOrderableOn,
  listingBlockers,
  parsePublicCatalog,
  toPublicCatalog,
  type StoredProduct,
} from '../src/products.ts';
import { pngSize, SEED_ACTOR, seedImageId, seedProducts } from '../src/seed.ts';

const content = fileURLToPath(new URL('../../content', import.meta.url));
const ID1 = '01JABCDEFGHJKMNPQRSTVWXYZ0';
const ID2 = '01JABCDEFGHJKMNPQRSTVWXYZ1';

const stored = (over: Partial<StoredProduct> = {}): StoredProduct => ({
  slug: 'sup-board-lock',
  order: 10,
  status: 'visible',
  price: 4250,
  shipping: 500,
  name: { de: 'SUP Board Lock', en: 'SUP Board Lock' },
  short: { de: 'Kurz', en: 'Short' },
  description: { de: ['Absatz'], en: ['Paragraph'] },
  images: [
    { id: ID1, ext: 'png', width: 700, height: 500, alt: { de: 'Bild', en: 'Image' }, rendering: true },
    { id: ID2, ext: 'webp', width: 640, height: 480, alt: { de: 'Zwei', en: 'Two' } },
  ],
  version: 2,
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-02T10:00:00.000Z',
  updatedBy: 'operator',
  ...over,
});

/** The form the admin sends for a stored product (without slug, order and meta fields). */
const form = (p: StoredProduct = stored()) => ({
  status: p.status,
  price: p.price,
  shipping: p.shipping,
  name: { ...p.name },
  short: { ...p.short },
  description: { de: [...p.description.de], en: [...p.description.en] },
  images: p.images.map((i) => ({ ...i, alt: { ...i.alt } })),
});

describe('checkProductInput', () => {
  it('accepts the whole form and trims texts', () => {
    const result = checkProductInput({ ...form(), name: { de: '  SUP  ', en: 'SUP' } }, stored());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.name.de).toBe('SUP');
      expect(result.value.images).toEqual(stored().images);
      expect(result.value.order).toBeUndefined();
    }
  });

  it('accepts a price of null and the contract limits', () => {
    expect(checkProductInput({ ...form(), price: null, status: 'hidden' }, stored()).ok).toBe(true);
    expect(checkProductInput({ ...form(), price: 100 }, stored()).ok).toBe(true);
    expect(checkProductInput({ ...form(), price: 1_000_000 }, stored()).ok).toBe(true);
    expect(checkProductInput({ ...form(), name: { de: 'x'.repeat(80), en: 'y' } }, stored()).ok).toBe(true);
  });

  it.each([
    ['price 0', { price: 0 }, ['price']],
    ['price in francs', { price: 42.5 }, ['price']],
    ['price over 10000 francs', { price: 1_000_001 }, ['price']],
    ['an empty English name', { name: { de: 'Name', en: ' ' } }, ['name.en']],
    ['a name over 80', { name: { de: 'x'.repeat(81), en: 'y' } }, ['name.de']],
    ['a short text over 200', { short: { de: 'x', en: 'y'.repeat(201) } }, ['short.en']],
    ['an empty paragraph', { description: { de: [' '], en: ['x'] } }, ['description.de']],
    ['nine paragraphs', { description: { de: Array(9).fill('x'), en: ['x'] } }, ['description.de']],
    ['an unknown status', { status: 'sichtbar' }, ['status']],
    ['an order below 0', { order: -1 }, ['order']],
    ['shipping -1 (Story 2.6)', { shipping: -1 }, ['shipping']],
    ['shipping in francs', { shipping: 5.5 }, ['shipping']],
    ['shipping as text', { shipping: '5' }, ['shipping']],
    ['shipping over 10000 francs', { shipping: 1_000_001 }, ['shipping']],
    ['no shipping key', { shipping: undefined }, ['shipping']],
  ])('rejects %s', (_case, patch, fields) => {
    expect(checkProductInput({ ...form(), ...patch }, stored())).toEqual({ ok: false, code: 'invalid_product', fields });
  });

  it('images (Story 2.5): known ids keep their file data, take alt and rendering from the form', () => {
    const images = form().images;
    const flipped = checkProductInput({ ...form(), images: [{ ...images[0], rendering: false }, { ...images[1], rendering: true }] }, stored());
    expect(flipped.ok && flipped.value.images.map((i) => i.rendering)).toEqual([undefined, true]);
    const swapped = checkProductInput({ ...form(), images: [{ ...images[1], width: 9999, ext: 'png', alt: { de: ' Neu ', en: 'New' } }, images[0]] }, stored());
    expect(swapped.ok && swapped.value.images[0]).toEqual({ ...stored().images[1], alt: { de: 'Neu', en: 'New' } });
    expect(swapped.ok && [swapped.newImageIds, swapped.removedImages]).toEqual([[], []]);
    const fail = { ok: false, code: 'invalid_product', fields: ['images'] };
    expect(checkProductInput({ ...form(), images: [...images, images[0], images[1]] }, stored())).toEqual(fail);
    expect(checkProductInput({ ...form(), images: [images[0], images[0]] }, stored())).toEqual(fail);
    expect(checkProductInput({ ...form(), images: [{ ...images[0], alt: { de: 'Bild', en: '' } }] }, stored())).toEqual({
      ok: false,
      code: 'invalid_product',
      fields: ['images[0].alt.en'],
    });
  });

  it('images (Story 2.5): an unknown valid id is a new image without rendering; removed images are reported', () => {
    const fresh = { id: '01JNEWS0000000000000000000', ext: 'webp', width: 1400, height: 933, alt: { de: 'Neu', en: 'New' }, rendering: true };
    const result = checkProductInput({ ...form(), images: [fresh, form().images[1]] }, stored());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.images[0]).toEqual({ id: fresh.id, ext: 'webp', width: 1400, height: 933, alt: { de: 'Neu', en: 'New' } });
      expect(result.newImageIds).toEqual([fresh.id]);
      expect(result.removedImages).toEqual([stored().images[0]]);
    }
    const empty = checkProductInput({ ...form(), status: 'hidden', images: [], description: { de: [], en: [] } }, stored());
    expect(empty.ok && empty.removedImages.length).toBe(2);
    expect(checkProductInput({ ...form(), images: [{ ...fresh, id: 'nope' }] }, stored())).toEqual({ ok: false, code: 'invalid_product', fields: ['images[0].id'] });
  });

  it('slug (Story 2.5): fixed for a stored product, form and reservation for a new one', () => {
    expect(checkProductInput({ ...form(), slug: 'anders' }, stored())).toEqual({ ok: false, code: 'invalid_product', fields: ['slug'] });
    expect(checkProductInput({ ...form(), slug: 'sup-board-lock' }, stored()).ok).toBe(true);
    for (const slug of ['kasse', 'artikel', 'item', 'neu', 'Test_Halter', '', 'a'.repeat(61)]) {
      expect(checkProductInput({ ...form(), slug }).ok).toBe(false);
    }
    expect(checkProductInput({ ...form(), slug: 'a'.repeat(60) }).ok).toBe(true);
  });

  it('without a stored product, checks the image shape', () => {
    const images = [{ id: 'nope', ext: 'gif', width: 0, height: 1, alt: { de: 'a', en: '' } }];
    expect(checkProductInput({ ...form(), images })).toEqual({
      ok: false,
      code: 'invalid_product',
      fields: ['images[0].id', 'images[0].ext', 'images[0].size', 'images[0].alt.en'],
    });
    expect(checkProductInput(form()).ok).toBe(true);
  });

  it('shipping (Story 2.6): integer Rappen 0..1000000 or null, taken into the value', () => {
    for (const shipping of [0, 500, 800, 1_000_000, null]) {
      const result = checkProductInput({ ...form(), shipping }, stored());
      expect(result.ok && result.value.shipping).toBe(shipping);
    }
  });

  it.each([
    ['not an object', null],
    ['an unknown key', { ...form(), prize: 1 }],
    ['an unknown language', { ...form(), name: { de: 'a', en: 'b', fr: 'c' } }],
    ['an unknown image key', { ...form(), images: [{ ...form().images[0], title: 'x' }] }],
    ['a slug that is not text', { ...form(), slug: 5 }],
  ])('invalid_request for %s', (_case, body) => {
    expect(checkProductInput(body, stored())).toEqual({ ok: false, code: 'invalid_request', fields: [] });
  });
});

describe('listingBlockers (AD-38, Story 2.4)', () => {
  const marked = stored({ description: { de: ['PLATZHALTER: Masse'], en: ['Size'] } });

  it('listed needs an image and a description in both languages; hidden does not (Story 2.5, E04-REQ-90)', () => {
    expect(listingBlockers(stored({ images: [] }), { wwwRules: false })).toEqual(['images']);
    expect(listingBlockers(stored({ status: 'sold-out', images: [] }), { wwwRules: false })).toEqual(['images']);
    expect(listingBlockers(stored({ description: { de: [], en: ['x'] } }), { wwwRules: false })).toEqual(['description.de']);
    expect(listingBlockers(stored({ status: 'hidden', images: [], description: { de: [], en: [] } }), { wwwRules: true })).toEqual([]);
  });

  it('visible needs a price; sold-out and hidden do not', () => {
    expect(listingBlockers(stored({ price: null }), { wwwRules: false })).toEqual(['price']);
    expect(listingBlockers(stored({ price: null, status: 'sold-out' }), { wwwRules: false })).toEqual([]);
    expect(listingBlockers(stored({ price: null, status: 'hidden' }), { wwwRules: true })).toEqual([]);
  });

  it('test stage allows PLATZHALTER and renderings, www does not', () => {
    expect(listingBlockers(marked, { wwwRules: false })).toEqual([]);
    expect(listingBlockers(marked, { wwwRules: true })).toEqual(['description.de', 'images[0].rendering']);
    expect(listingBlockers(stored({ status: 'sold-out', images: [stored().images[0]] }), { wwwRules: true })).toEqual(['images[0].rendering']);
    const alt = stored({ images: [{ ...stored().images[1], alt: { de: 'Bild', en: 'PLATZHALTER' } }] });
    expect(listingBlockers(alt, { wwwRules: true })).toEqual(['images[0].alt.en']);
  });

  it('listed needs a shipping amount (Story 2.6, E04-REQ-104); hidden may lack it; no attribute counts as 500', () => {
    expect(listingBlockers(stored({ shipping: null }), { wwwRules: false })).toEqual(['shipping']);
    expect(listingBlockers(stored({ shipping: null, status: 'sold-out' }), { wwwRules: false })).toEqual(['shipping']);
    expect(listingBlockers(stored({ shipping: null, status: 'hidden' }), { wwwRules: true })).toEqual([]);
    const { shipping: _, ...old } = stored();
    expect(listingBlockers(old, { wwwRules: false })).toEqual([]);
    expect(listingBlockers(stored({ shipping: 0 }), { wwwRules: false })).toEqual([]);
  });

  it('isOrderableOn applies the stage rules (E04-REQ-76)', () => {
    expect(isOrderableOn(stored(), { wwwRules: false })).toBe(true);
    expect(isOrderableOn(stored(), { wwwRules: true })).toBe(false);
    expect(isOrderableOn(stored({ images: [stored().images[1]] }), { wwwRules: true })).toBe(true);
  });
});

describe('public catalogue (AD-34)', () => {
  const products = [
    stored({ slug: 'b', order: 20, shipping: 800 }),
    stored({ slug: 'a', order: 30, status: 'sold-out', price: null }),
    stored({ slug: 'c', order: 10, status: 'hidden' }),
  ];
  const catalog = toPublicCatalog(products, 7, new Date('2026-12-25T10:00:00Z'));

  it('lists only visible and sold-out by order, hidden as slug only', () => {
    expect(catalog.products.map((p) => p.slug)).toEqual(['b', 'a']);
    expect(catalog.hidden).toEqual(['c']);
    expect(catalog.revision).toBe(7);
    expect(catalog.generatedAt).toBe('2026-12-25T10:00:00.000Z');
  });

  it('carries the shipping of each product (Story 2.6); a record without it gets 500', () => {
    expect(catalog.products.map((p) => p.shipping)).toEqual([800, 500]);
    const { shipping: _, ...old } = stored({ slug: 'old' });
    expect(toPublicCatalog([old as StoredProduct], 1, new Date()).products[0].shipping).toBe(500);
  });

  it('never contains version, updatedBy, rendering or image keys', () => {
    const text = JSON.stringify(catalog);
    for (const word of ['version', 'updatedBy', 'createdAt', 'rendering', 'operator']) expect(text).not.toContain(word);
    expect(catalog.products[0].images[0]).toEqual({
      src: `/data/shop/img/b/${ID1}-l.png`,
      srcSmall: `/data/shop/img/b/${ID1}-s.png`,
      width: 700,
      height: 500,
      alt: { de: 'Bild', en: 'Image' },
    });
    expect(imageUrl('b', { id: ID2, ext: 'webp' }, 's')).toBe(`/data/shop/img/b/${ID2}-s.webp`);
  });

  it('parsePublicCatalog accepts its own output and rejects anything else', () => {
    expect(parsePublicCatalog(JSON.parse(JSON.stringify(catalog)))).toEqual(catalog);
    expect(parsePublicCatalog({ ...catalog, hidden: undefined })?.hidden).toEqual([]);
    // Story 2.6: a catalogue published before 2.6 has no shipping: 500.
    const { shipping: _, ...old } = catalog.products[0];
    expect(parsePublicCatalog({ ...catalog, products: [old] })?.products[0].shipping).toBe(500);
    expect(parsePublicCatalog({ ...catalog, products: [{ ...old, shipping: 0 }] })?.products[0].shipping).toBe(0);
    const product = catalog.products[0];
    for (const bad of [
      null,
      { ...catalog, schema: 2 },
      { ...catalog, products: [{ ...product, status: 'hidden' }] },
      { ...catalog, products: [{ ...product, price: '42.50' }] },
      { ...catalog, products: [{ ...product, name: { de: 'x' } }] },
      { ...catalog, products: [{ ...product, images: [] }] },
      { ...catalog, products: [{ ...product, images: [{ ...product.images[0], src: 'https://evil.example/x.png' }] }] },
      { ...catalog, products: [{ ...product, images: [{ ...product.images[0], src: 'javascript:alert(1)' }] }] },
      { ...catalog, hidden: ['Not A Slug'] },
      { ...catalog, products: [{ ...product, shipping: null }] },
      { ...catalog, products: [{ ...product, shipping: -1 }] },
      { ...catalog, products: [{ ...product, shipping: 5.5 }] },
      { ...catalog, products: [{ ...product, shipping: '500' }] },
      { ...catalog, products: [{ ...product, shipping: 1_000_001 }] },
    ]) {
      expect(parsePublicCatalog(bad)).toBeUndefined();
    }
  });
});

describe('seed mapping (AD-40)', () => {
  it('pngSize reads the PNG header', () => {
    const header = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 2, 188, 0, 0, 1, 94]);
    expect(pngSize(header)).toEqual({ width: 700, height: 350 });
    expect(() => pngSize(new Uint8Array(30))).toThrow(/PNG/);
  });

  it('seedImageId is deterministic and looks like a ULID', () => {
    const id = seedImageId('sup-board-lock', 'sup-board-lock.png');
    expect(id).toMatch(IMAGE_ID);
    expect(id).toBe(seedImageId('sup-board-lock', 'sup-board-lock.png'));
    expect(id).not.toBe(seedImageId('sup-board-lock', 'sup-board-lock-render.png'));
  });

  it('maps the four product files to hidden records, version 1, by seed (Übernahme verbirgt)', () => {
    const now = new Date('2026-12-25T08:00:00Z');
    for (const wwwRules of [false, true]) {
      const { products, images } = seedProducts(content, { wwwRules, now });
      expect(products.map((p) => p.slug).sort()).toEqual(['action-cam-hardcase', 'ebike-chain-butler', 'sup-board-lock', 'windsurf-nose-guard']);
      for (const p of products) {
        expect(p).toMatchObject({ status: 'hidden', version: 1, updatedBy: SEED_ACTOR, createdAt: now.toISOString(), price: null, shipping: 500 });
        for (const image of p.images) {
          expect(image.id).toMatch(IMAGE_ID);
          expect(image.ext).toBe('png');
          expect(image.width).toBeGreaterThan(0);
          expect(image.rendering).toBe(true);
        }
      }
      expect(images.length).toBe(products.reduce((n, p) => n + p.images.length, 0));
      expect(images[0].keys[0]).toMatch(/^data\/shop\/img\/[a-z-]+\/[0-9A-Z]{26}-l\.png$/);
      expect(images[0].keys[1]).toMatch(/-s\.png$/);
    }
  });

  it('keeps a product listed when the rules allow it (test stage, price set)', async () => {
    const { mkdtempSync, mkdirSync, writeFileSync, copyFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'du-seed-'));
    mkdirSync(join(dir, 'products', 'images'), { recursive: true });
    const real = JSON.parse((await import('node:fs')).readFileSync(join(content, 'products', 'sup-board-lock.json'), 'utf8'));
    writeFileSync(join(dir, 'products', 'sup-board-lock.json'), JSON.stringify({ ...real, price: 4250 }));
    for (const image of real.images) copyFileSync(join(content, 'products', 'images', image.file), join(dir, 'products', 'images', image.file));
    const now = new Date();
    expect(seedProducts(dir, { wwwRules: false, now }).products[0].status).toBe('visible');
    expect(seedProducts(dir, { wwwRules: true, now }).products[0].status).toBe('hidden');
  });
});
