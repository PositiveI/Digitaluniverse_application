// Story 2.4, AD-35, E04-REQ-66/77, INV-2: the live catalogue of the static shop pages. Pure functions only
// (the project has no DOM test environment): reading /data/shop/products.json, the live order, the price
// text and what a product page shows per state. Any error keeps the built state (undefined).
import { describe, expect, it } from 'vitest';
import { CATALOG_PATH } from '../../shared/src/products.ts';
import { fetchLiveCatalog, liveOrder, pageState, priceText } from '../src/scripts/catalog-live';
import { fixtureCatalog } from './fixtures';

const json = (body: unknown, ok = true) => async () => ({ ok, json: async () => body });

describe('fetchLiveCatalog', () => {
  it('reads /data/shop/products.json without cache and returns the checked catalogue', async () => {
    const calls: { input: string; init?: RequestInit }[] = [];
    const catalog = await fetchLiveCatalog(async (input, init) => {
      calls.push({ input, init });
      return { ok: true, json: async () => JSON.parse(JSON.stringify(fixtureCatalog)) };
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].input).toBe(CATALOG_PATH);
    expect(calls[0].init?.cache).toBe('no-cache');
    expect(calls[0].init?.signal).toBeDefined();
    expect(catalog?.products.map((p) => p.slug)).toEqual(fixtureCatalog.products.map((p) => p.slug));
  });

  it('keeps the built state (undefined) on an error answer, a network error, invalid JSON or schema', async () => {
    expect(await fetchLiveCatalog(json(fixtureCatalog, false))).toBeUndefined();
    expect(await fetchLiveCatalog(async () => Promise.reject(new TypeError('offline')))).toBeUndefined();
    expect(
      await fetchLiveCatalog(async () => ({ ok: true, json: async () => Promise.reject(new SyntaxError('bad')) })),
    ).toBeUndefined();
    expect(await fetchLiveCatalog(json({ schema: 2, products: [] }))).toBeUndefined();
    // An image outside the shop bucket path is not accepted (no foreign sources in the page).
    const [first] = fixtureCatalog.products;
    const foreign = { ...fixtureCatalog, products: [{ ...first, images: [{ ...first.images[0], src: 'https://evil.example/x.png' }] }] };
    expect(await fetchLiveCatalog(json(foreign))).toBeUndefined();
  });

  it('gives up after the timeout', async () => {
    const never = (_input: string, init?: RequestInit) =>
      new Promise<never>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
    expect(await fetchLiveCatalog(never, 10)).toBeUndefined();
  });
});

describe('overlay rules', () => {
  it('priceText: CHF amount, empty without price', () => {
    expect(priceText(4250)).toBe('CHF 42.50');
    expect(priceText(null)).toBe('');
  });

  it('liveOrder: built cards in the live order, unlisted ones drop out', () => {
    const [a, b, c] = fixtureCatalog.products;
    const live = { ...fixtureCatalog, products: [c, a] };
    expect(liveOrder(live, [a.slug, b.slug, c.slug])).toEqual([c.slug, a.slug]);
    expect(liveOrder({ ...fixtureCatalog, products: [] }, [a.slug])).toEqual([]);
  });

  it('pageState, INV-2, E04-REQ-77: visible with price orderable with delivery promise; sold out without; gone = not found', () => {
    const [p] = fixtureCatalog.products;
    expect(pageState({ ...p, status: 'visible', price: 3900 })).toEqual({ notFound: false, soldOut: false, orderable: true, delivery: true });
    expect(pageState({ ...p, status: 'sold-out', price: null })).toEqual({ notFound: false, soldOut: true, orderable: false, delivery: false });
    expect(pageState(undefined)).toEqual({ notFound: true, soldOut: false, orderable: false, delivery: false });
  });
});
