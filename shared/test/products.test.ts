// Product rules shared by site, API and infra (AD-15): validation incl. reserved slugs, orderable, prices.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { catalogEntry, formatAmount, formatChf, isOrderable, RESERVED_SLUGS, validateProductData } from '../src/products.ts';

const real = JSON.parse(readFileSync(new URL('../../content/products/sup-board-lock.json', import.meta.url), 'utf8'));

describe('validateProductData', () => {
  it('accepts a real product file', () => {
    expect(validateProductData('sup-board-lock', real).slug).toBe('sup-board-lock');
  });

  it.each(RESERVED_SLUGS)('Story 2.2: slug «%s» is reserved for a page', (slug) => {
    expect(() => validateProductData(slug, { ...real, slug })).toThrow(/reserved for a page/);
  });

  it.each([
    [{ price: 0 }, /price/],
    [{ price: 12.5 }, /price/],
    [{ status: 'gone' }, /unknown status/],
    [{ slug: 'Other' }, /slug/],
    [{ extra: 1 }, /extra/],
  ])('rejects %o', (patch, message) => {
    expect(() => validateProductData('sup-board-lock', { ...real, ...patch })).toThrow(message);
  });
});

describe('image flag rendering (Story 2.3, release gate)', () => {
  const image = (extra: Record<string, unknown>) => ({ ...real, images: [{ ...real.images[0], ...extra }] });

  it('keeps rendering: true and leaves it out otherwise', () => {
    expect(validateProductData('sup-board-lock', image({ rendering: true })).images[0].rendering).toBe(true);
    const { rendering: _, ...plain } = real.images[0];
    expect(validateProductData('sup-board-lock', { ...real, images: [plain] }).images[0]).not.toHaveProperty('rendering');
  });

  it.each([false, 'yes', 1])('rejects rendering: %j', (value) => {
    expect(() => validateProductData('sup-board-lock', image({ rendering: value }))).toThrow(/rendering must be true/);
  });

  it('images in content/products carry rendering: true or leave it out (the release gate blocks renderings)', () => {
    for (const slug of ['action-cam-hardcase', 'ebike-chain-butler', 'sup-board-lock', 'windsurf-nose-guard']) {
      const data = JSON.parse(readFileSync(new URL(`../../content/products/${slug}.json`, import.meta.url), 'utf8'));
      for (const img of validateProductData(slug, data).images) expect([true, undefined], `${slug} ${img.file}`).toContain(img.rendering);
    }
  });
});

describe('isOrderable (AD-15)', () => {
  it('only visible with a price', () => {
    expect(isOrderable({ status: 'visible', price: 3900 })).toBe(true);
    expect(isOrderable({ status: 'visible', price: null })).toBe(false);
    expect(isOrderable({ status: 'sold-out', price: 3900 })).toBe(false);
    expect(isOrderable({ status: 'hidden', price: 3900 })).toBe(false);
  });

  it('catalogEntry keeps slug, status, price and names only', () => {
    expect(Object.keys(catalogEntry({ ...real, status: 'visible' })).sort()).toEqual(['name', 'price', 'slug', 'status']);
  });
});

describe('formatChf', () => {
  it.each([
    [3900, 'CHF 39.00'],
    [10750, 'CHF 107.50'],
    [123450, "CHF 1'234.50"],
    [5, 'CHF 0.05'],
  ])('%i -> %s', (rappen, text) => {
    expect(formatChf(rappen)).toBe(text);
  });

  it('formatAmount without currency for copying', () => {
    expect(formatAmount(10700)).toBe('107.00');
  });
});
