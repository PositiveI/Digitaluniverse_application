// Order rules shared by checkout and API (contract.yaml OrderRequest, arch «Validation»): the order of
// the checks, every error code with its fields or slugs, normalisation and server prices.
import { describe, expect, it } from 'vitest';
import { checkFields, MAX_LINES, priceLines, validateOrderRequest } from '../src/order-input.ts';
import type { CatalogEntry } from '../src/products.ts';

const name = { de: 'Teil', en: 'Part' };
const catalog: CatalogEntry[] = [
  { slug: 'ok', status: 'visible', price: 3900, shipping: 500, name },
  { slug: 'ok-two', status: 'visible', price: 1250, shipping: 800, name },
  { slug: 'sold', status: 'sold-out', price: 4500, shipping: 500, name },
  { slug: 'hid', status: 'hidden', price: 5000, shipping: 500, name },
  { slug: 'free', status: 'visible', price: null, shipping: 500, name },
  { slug: 'no-ship', status: 'visible', price: 2000, shipping: null, name },
];

const body = (patch: Record<string, unknown> = {}) => ({
  lang: 'de',
  customer: { name: 'Anna Muster', email: 'anna@example.ch' },
  address: { street: 'Seeweg 1', zip: '8001', city: 'Zürich', country: 'CH' },
  items: [{ slug: 'ok', quantity: 2 }],
  website: '',
  ...patch,
});
const error = (b: unknown) => {
  const r = validateOrderRequest(b, catalog);
  return r.ok ? undefined : r.error;
};

describe('validateOrderRequest', () => {
  it('accepts a valid order and normalises it (trimmed, known fields only, no empty extra)', () => {
    const r = validateOrderRequest(
      body({
        customer: { name: '  Anna Muster ', email: ' anna@example.ch', phone: '079' },
        address: { street: 'Seeweg 1 ', extra: '  ', zip: '8001', city: 'Zürich', country: 'CH', state: 'ZH' },
        unknown: true,
      }),
      catalog,
    );
    expect(r).toEqual({
      ok: true,
      order: {
        lang: 'de',
        customer: { name: 'Anna Muster', email: 'anna@example.ch' },
        address: { street: 'Seeweg 1', zip: '8001', city: 'Zürich', country: 'CH' },
        items: [{ slug: 'ok', quantity: 2 }],
      },
    });
  });

  it('keeps a non-empty address line 2 and works without website', () => {
    const { website: _, ...rest } = body({ address: { street: 'S 1', extra: 'c/o X', zip: '3000', city: 'Bern', country: 'CH' } });
    const r = validateOrderRequest(rest, catalog);
    expect(r.ok && r.order.address.extra).toBe('c/o X');
  });

  describe('invalid_request (400)', () => {
    it.each([
      ['not an object', 'x'],
      ['null', null],
      ['an array', []],
      ['unknown language', body({ lang: 'fr' })],
      ['no language', body({ lang: undefined })],
      ['honeypot filled', body({ website: 'http://spam' })],
      ['customer not an object', body({ customer: 'Anna' })],
      ['address not an object', body({ address: ['x'] })],
    ])('%s', (_, b) => {
      expect(error(b)).toEqual({ status: 400, code: 'invalid_request' });
    });
  });

  describe('cart_invalid (400)', () => {
    it.each([
      ['no items', body({ items: [] })],
      ['items missing', body({ items: undefined })],
      ['quantity 0', body({ items: [{ slug: 'ok', quantity: 0 }] })],
      ['quantity 6', body({ items: [{ slug: 'ok', quantity: 6 }] })],
      ['quantity 1.5', body({ items: [{ slug: 'ok', quantity: 1.5 }] })],
      ['quantity as text', body({ items: [{ slug: 'ok', quantity: '2' }] })],
      ['line not an object', body({ items: ['ok'] })],
      ['slug twice', body({ items: [{ slug: 'ok', quantity: 1 }, { slug: 'ok', quantity: 2 }] })],
      ['more than 20 lines', body({ items: Array.from({ length: MAX_LINES + 1 }, (_, i) => ({ slug: `p${i}`, quantity: 1 })) })],
    ])('%s', (_, b) => {
      expect(error(b)).toEqual({ status: 400, code: 'cart_invalid' });
    });

    it('checks the cart before the fields', () => {
      expect(error(body({ items: [], customer: {} }))?.code).toBe('cart_invalid');
    });
  });

  describe('invalid_field (400)', () => {
    it('names every bad field at once, in form order', () => {
      expect(
        error(body({ customer: { name: ' ', email: 'anna@' }, address: { street: '', extra: 'x'.repeat(101), zip: '80011', city: '', country: 'CH' } })),
      ).toEqual({ status: 400, code: 'invalid_field', fields: ['name', 'email', 'street', 'extra', 'zip', 'city'] });
    });

    it('missing customer and address count as empty fields', () => {
      expect(error(body({ customer: undefined, address: undefined }))).toEqual({
        status: 400,
        code: 'invalid_field',
        fields: ['name', 'email', 'street', 'zip', 'city'],
      });
    });

    it.each([
      ['name too long', { customer: { name: 'x'.repeat(101), email: 'a@b.ch' } }, ['name']],
      ['email as number', { customer: { name: 'A B', email: 42 } }, ['email']],
      ['zip 0999', { address: { street: 'S 1', zip: '0999', city: 'X', country: 'CH' } }, ['zip']],
      ['zip 9700', { address: { street: 'S 1', zip: '9700', city: 'X', country: 'CH' } }, ['zip']],
      ['zip with letters', { address: { street: 'S 1', zip: '80a1', city: 'X', country: 'CH' } }, ['zip']],
    ])('%s', (_, patch, fields) => {
      expect(error(body(patch))).toEqual({ status: 400, code: 'invalid_field', fields });
    });

    it('fields are checked before the country', () => {
      expect(error(body({ address: { street: '', zip: '8001', city: 'X', country: 'DE' } }))?.code).toBe('invalid_field');
    });
  });

  describe('country_not_allowed (400)', () => {
    it('another country names the field country', () => {
      expect(error(body({ address: { street: 'S 1', zip: '8001', city: 'X', country: 'DE' } }))).toEqual({
        status: 400,
        code: 'country_not_allowed',
        fields: ['country'],
      });
    });

    it('a missing country counts as not CH', () => {
      expect(error(body({ address: { street: 'S 1', zip: '8001', city: 'X' } }))?.fields).toEqual(['country']);
    });

    it.each(['9485', '9490', '9498'])('Liechtenstein postcode %s names the field zip', (zip) => {
      expect(error(body({ address: { street: 'S 1', zip, city: 'Vaduz', country: 'CH' } }))).toEqual({
        status: 400,
        code: 'country_not_allowed',
        fields: ['zip'],
      });
    });

    it('9484 and 9499 are Swiss', () => {
      for (const zip of ['9484', '9499']) expect(error(body({ address: { street: 'S 1', zip, city: 'X', country: 'CH' } }))).toBeUndefined();
    });
  });

  describe('product_unavailable (409)', () => {
    it('lists unknown, sold-out, hidden and unpriced slugs', () => {
      const items = ['ok', 'nope', 'sold', 'hid', 'free', 'Bad Slug'].map((slug) => ({ slug, quantity: 1 }));
      expect(error(body({ items }))).toEqual({ status: 409, code: 'product_unavailable', slugs: ['nope', 'sold', 'hid', 'free', 'Bad Slug'] });
    });
  });
});

describe('priceLines (E04-REQ-11: the server sets the price; Story 2.6 shipping)', () => {
  it('takes unit prices from the catalogue, sums them and adds the highest shipping once', () => {
    expect(priceLines([{ slug: 'ok', quantity: 2 }, { slug: 'ok-two', quantity: 1 }], catalog)).toEqual({
      lines: [
        { slug: 'ok', name, unitPrice: 3900, quantity: 2, lineTotal: 7800 },
        { slug: 'ok-two', name, unitPrice: 1250, quantity: 1, lineTotal: 1250 },
      ],
      subtotal: 9050,
      shipping: 800,
      total: 9850,
    });
  });

  it('matrix: 2 × A + 1 × B = 10200 + 800 = 11000; 5 × A = 19500 + 500 = 20000 (E04-REQ-93, -95)', () => {
    const ab: typeof catalog = [
      { slug: 'a', status: 'visible', price: 3900, shipping: 500, name },
      { slug: 'b', status: 'visible', price: 2400, shipping: 800, name },
    ];
    expect(priceLines([{ slug: 'a', quantity: 2 }, { slug: 'b', quantity: 1 }], ab)).toMatchObject({ subtotal: 10200, shipping: 800, total: 11000 });
    expect(priceLines([{ slug: 'a', quantity: 5 }], ab)).toMatchObject({ subtotal: 19500, shipping: 500, total: 20000 });
  });

  it('refuses a product without price or shipping', () => {
    expect(() => priceLines([{ slug: 'free', quantity: 1 }], catalog)).toThrow();
    expect(() => priceLines([{ slug: 'no-ship', quantity: 1 }], catalog)).toThrow(/shipping/);
  });
});

describe('checkFields', () => {
  it('splits invalid from abroad', () => {
    expect(checkFields({ name: 'A', email: 'a@b.ch', street: 'S', extra: '', zip: '9490', city: 'V' })).toEqual({ invalid: [], abroad: ['zip'] });
  });
});
