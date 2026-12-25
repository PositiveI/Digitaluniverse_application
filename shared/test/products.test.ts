// Product rules shared by site, API and infra (AD-15): validation incl. reserved slugs, orderable, prices.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  catalogEntry,
  DEFAULT_SHIPPING,
  formatAmount,
  formatChf,
  IMAGE_EDGE,
  isOrderable,
  MAX_UPLOAD_BYTES,
  MAX_VARIANT_BYTES,
  NEW_PRODUCT_SLUG,
  RESERVED_SLUGS,
  shippingOf,
  slugProblem,
  sniffImage,
  UPLOAD_TYPES,
  validateProductData,
} from '../src/products.ts';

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
    [{ shipping: -1 }, /shipping/],
    [{ shipping: 5.5 }, /shipping/],
    [{ shipping: null }, /shipping/],
    [{ shipping: 1_000_001 }, /shipping/],
  ])('rejects %o', (patch, message) => {
    expect(() => validateProductData('sup-board-lock', { ...real, ...patch })).toThrow(message);
  });
});

describe('shipping in the product file (Story 2.6)', () => {
  it('is optional with default 500 and takes 0..1000000', () => {
    expect(validateProductData('sup-board-lock', real).shipping).toBe(real.shipping ?? DEFAULT_SHIPPING);
    const { shipping: _, ...without } = real;
    expect(validateProductData('sup-board-lock', without).shipping).toBe(500);
    expect(validateProductData('sup-board-lock', { ...real, shipping: 0 }).shipping).toBe(0);
    expect(validateProductData('sup-board-lock', { ...real, shipping: 800 }).shipping).toBe(800);
  });

  it('shippingOf: a record without the attribute counts as 500, null stays null', () => {
    expect(DEFAULT_SHIPPING).toBe(500);
    expect(shippingOf({})).toBe(500);
    expect(shippingOf({ shipping: 800 })).toBe(800);
    expect(shippingOf({ shipping: 0 })).toBe(0);
    expect(shippingOf({ shipping: null })).toBeNull();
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

  it('Story 2.6: not orderable with shipping null; a missing attribute counts as 500', () => {
    expect(isOrderable({ status: 'visible', price: 3900, shipping: null })).toBe(false);
    expect(isOrderable({ status: 'visible', price: 3900, shipping: 0 })).toBe(true);
  });

  it('catalogEntry keeps slug, status, price, shipping and names only', () => {
    expect(Object.keys(catalogEntry({ ...real, status: 'visible' })).sort()).toEqual(['name', 'price', 'shipping', 'slug', 'status']);
    expect(catalogEntry({ ...real, status: 'visible', shipping: undefined }).shipping).toBe(500);
    expect(catalogEntry({ ...real, status: 'visible', shipping: 800 }).shipping).toBe(800);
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

describe('Story 2.5: slugs of new products', () => {
  it('reserves the detail route artikel/item and the admin route neu', () => {
    expect(RESERVED_SLUGS).toContain('artikel');
    expect(RESERVED_SLUGS).toContain('item');
    expect(NEW_PRODUCT_SLUG).toBe('neu');
  });

  it.each([
    ['test-halter', undefined],
    ['a'.repeat(60), undefined],
    ['kasse', 'reserved'],
    ['artikel', 'reserved'],
    ['item', 'reserved'],
    ['neu', 'reserved'],
    ['Test_Halter', 'format'],
    ['', 'format'],
    ['a'.repeat(61), 'format'],
    ['-halter', 'format'],
    ['test--halter', 'format'],
  ])('slugProblem(%j) = %s', (slug, problem) => {
    expect(slugProblem(slug)).toBe(problem);
  });
});

describe('Story 2.5: sniffImage (magic bytes, «Dateiinhalt zählt»)', () => {
  const bytes = (...parts: (number[] | string)[]) =>
    Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? Array.from(p, (c) => c.charCodeAt(0)) : p)));
  const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const le16 = (n: number) => [n & 255, (n >>> 8) & 255];
  const le24 = (n: number) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];

  it('PNG: size from IHDR', () => {
    const png = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], be32(13), 'IHDR', be32(1400), be32(933));
    expect(sniffImage(png)).toEqual({ type: 'png', width: 1400, height: 933 });
  });

  it('WebP: VP8, VP8L and VP8X', () => {
    const vp8 = bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8 ', [0, 0, 0, 0], [0, 0, 0], [0x9d, 0x01, 0x2a], le16(1400), le16(933));
    expect(sniffImage(vp8)).toEqual({ type: 'webp', width: 1400, height: 933 });
    const bits = (640 - 1) | ((480 - 1) << 14);
    const vp8l = bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8L', [0, 0, 0, 0], [0x2f], [bits & 255, (bits >>> 8) & 255, (bits >>> 16) & 255, (bits >>> 24) & 255]);
    expect(sniffImage(vp8l)).toEqual({ type: 'webp', width: 640, height: 480 });
    const vp8x = bytes('RIFF', [0, 0, 0, 0], 'WEBP', 'VP8X', [10, 0, 0, 0], [0, 0, 0, 0], le24(1399), le24(1049));
    expect(sniffImage(vp8x)).toEqual({ type: 'webp', width: 1400, height: 1050 });
  });

  it('JPEG: size from the first SOF marker after other segments', () => {
    const app0 = [0xff, 0xe0, 0, 16, ...new Array(14).fill(0)];
    const sof0 = [0xff, 0xc0, 0, 17, 8, ...[(1050 >> 8) & 255, 1050 & 255], ...[(1400 >> 8) & 255, 1400 & 255], 3];
    expect(sniffImage(bytes([0xff, 0xd8], app0, sof0))).toEqual({ type: 'jpeg', width: 1400, height: 1050 });
    expect(sniffImage(bytes([0xff, 0xd8], app0))).toEqual({ type: 'jpeg' });
  });

  it.each([
    ['PDF', '%PDF-1.7\n'],
    ['HTML', '<!doctype html><script>alert(1)</script>'],
    ['SVG', '<svg xmlns="http://www.w3.org/2000/svg"></svg>'],
    ['GIF', 'GIF89a'],
    ['empty', ''],
  ])('rejects %s', (_name, text) => {
    expect(sniffImage(bytes(text))).toBeUndefined();
  });

  it('limits and types', () => {
    expect(MAX_UPLOAD_BYTES).toBe(10_485_760);
    expect(MAX_VARIANT_BYTES).toBe(3_145_728);
    expect(IMAGE_EDGE).toEqual({ l: 1400, s: 640 });
    expect(UPLOAD_TYPES).toEqual({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' });
  });
});
