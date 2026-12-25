// E04 Story 2.2: checkout and confirmation in the browser (E04-REQ-09/10/15/16/17/20/44/45/53/54,
// EXPERIENCE «Kasse», «Bestätigung», «Fehlertexte»): cart vs. build data, client checks with the API
// rules, request body, idempotency key per attempt, interpretation of the API answers, confirmation
// view from sessionStorage, and container renders of the pages.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { describe, expect, it } from 'vitest';
import AddToCart from '../src/components/shop/AddToCart.astro';
import Checkout from '../src/components/shop/Checkout.astro';
import Confirmation from '../src/components/shop/Confirmation.astro';
import TermsPage from '../src/components/shop/TermsPage.astro';
import {
  ATTEMPT_KEY,
  checkoutPath,
  checkoutUi,
  catalogClientProducts,
  clientProducts,
  confirmationPath,
  fieldErrorText,
  termsPath,
  TWINT_QR_PATH,
  type ClientProduct,
} from '../src/checkout';
import { alternatePath, slugPairs } from '../src/i18n';
import { RESERVED_SLUGS } from '../../shared/src/products.ts';
import { type Product, type ShopSettings } from '../src/shop';
import { fixtureCatalog, fixtureProducts as products } from './fixtures';
import {
  attemptFor,
  attemptStore,
  canOrder,
  fieldErrors,
  interpretResponse,
  isOrderConfirmation,
  orderBody,
  parseAttempt,
  reconcile,
  totals,
} from '../src/scripts/checkout';
import { confirmationView, parseConfirmation } from '../src/scripts/confirmation';
import { memoryStore, type Cart } from '../src/scripts/cart';

const name = { de: 'Teil', en: 'Part' };
const catalog: ClientProduct[] = [
  { slug: 'ok', status: 'visible', price: 3900, shipping: 500, name },
  { slug: 'sold', status: 'sold-out', price: 4500, shipping: 500, name },
  { slug: 'hid', status: 'hidden', price: 5000, shipping: null, name },
  { slug: 'free', status: 'visible', price: null, shipping: 500, name },
];
const cart = (...items: Array<[string, number]>): Cart => ({ v: 1, items: items.map(([slug, qty]) => ({ slug, qty })) });
const values = { name: 'Anna Muster', email: 'anna@example.ch', street: 'Seeweg 1', extra: '', zip: '8001', city: 'Zürich' };

describe('paths', () => {
  it('checkout, confirmation and terms per language, the switch maps them onto each other', () => {
    expect([checkoutPath('de'), checkoutPath('en')]).toEqual(['/de/shop/kasse/', '/en/shop/checkout/']);
    expect([confirmationPath('de'), confirmationPath('en')]).toEqual(['/de/shop/bestaetigung/', '/en/shop/confirmation/']);
    expect([termsPath('de'), termsPath('en')]).toEqual(['/de/agb/', '/en/terms/']);
    expect(alternatePath(checkoutPath('de'))).toBe(checkoutPath('en'));
    expect(alternatePath(confirmationPath('en'))).toBe(confirmationPath('de'));
    expect(alternatePath(termsPath('de'))).toBe(termsPath('en'));
  });
});

describe('reserved product slugs', () => {
  it('equal every page slug that the language switch translates (slugPairs)', () => {
    expect([...RESERVED_SLUGS].sort()).toEqual(slugPairs.flatMap((p) => [p.de, p.en]).sort());
  });
});

describe('reconcile', () => {
  it('«Ausverkauft oder verborgen nach dem Hinzufügen»: marks lines, drops unknown slugs', () => {
    const { cart: kept, lines } = reconcile(cart(['ok', 2], ['gone', 1], ['sold', 1], ['hid', 1], ['free', 1]), catalog);
    expect(kept).toEqual(cart(['ok', 2], ['sold', 1], ['hid', 1], ['free', 1]));
    expect(lines.map((l) => l.state)).toEqual(['ok', 'sold-out', 'hidden', 'no-price']);
    expect(lines[0].lineTotal).toBe(7800);
    expect(canOrder(lines)).toBe(false);
    expect(totals(lines)).toEqual({ count: 2, subtotal: 7800, shipping: 500, total: 8300 });
  });

  it('only orderable lines allow ordering; an empty cart never does', () => {
    expect(canOrder(reconcile(cart(['ok', 3]), catalog).lines)).toBe(true);
    expect(canOrder(reconcile(cart(), catalog).lines)).toBe(false);
  });

  it('E04-REQ-15: slugs refused by the API (product_unavailable) block ordering', () => {
    const { lines } = reconcile(cart(['ok', 1]), catalog, new Set(['ok']));
    expect(lines[0].state).toBe('rejected');
    expect(canOrder(lines)).toBe(false);
  });

  it('clientProducts keeps only what the browser needs', () => {
    const [p] = clientProducts([{ ...products[0], price: 1200 }], { [products[0].slug]: '/data/shop/img/x-s.png' });
    expect(Object.keys(p).sort()).toEqual(['image', 'name', 'price', 'shipping', 'slug', 'status']);
  });

  it('Story 2.4: catalogClientProducts takes listed products with the small image and keeps hidden slugs as hidden', () => {
    const [first, ...rest] = fixtureCatalog.products;
    const list = catalogClientProducts({ products: rest, hidden: [first.slug] });
    expect(list.map((p) => p.slug)).toEqual([...rest.map((p) => p.slug), first.slug]);
    expect(list[0].image).toBe(rest[0].images[0].srcSmall);
    expect(list[0].image).toMatch(/^\/data\/shop\/img\/sup-board-lock\/[^/]+-s\.png$/);
    expect(list.at(-1)).toEqual({ slug: first.slug, status: 'hidden', price: null, shipping: null, name: { de: first.slug, en: first.slug } });
    // Hidden live, but in the build data of the page: keeps its real name and thumbnail.
    const built = catalogClientProducts(fixtureCatalog);
    const hiddenLive = catalogClientProducts({ products: rest, hidden: [first.slug] }, built).at(-1);
    expect(hiddenLive).toEqual({ slug: first.slug, status: 'hidden', price: null, shipping: null, name: first.name, image: first.images[0].srcSmall });
    // A deleted product is in neither list: its cart line drops out.
    expect(catalogClientProducts({ products: [], hidden: [] })).toEqual([]);
    // A slug in both lists counts as listed.
    expect(catalogClientProducts({ products: [first], hidden: [first.slug] })).toHaveLength(1);
  });

  it('Story 2.5 «Bestellbar neu»: a product created after the build is orderable from the live catalogue', () => {
    const [first] = fixtureCatalog.products;
    const built = catalogClientProducts(fixtureCatalog);
    const fresh = { ...first, slug: 'test-halter', status: 'visible' as const, price: 2500, name: { de: 'Test-Halter', en: 'Test holder' } };
    const live = catalogClientProducts({ products: [...fixtureCatalog.products, fresh], hidden: [] }, built);
    // Unknown to the build data: before the live catalogue, the line is not shown (and not removed, settled stays false).
    expect(reconcile(cart(['test-halter', 2]), built).lines).toEqual([]);
    const { cart: kept, lines } = reconcile(cart(['test-halter', 2]), live);
    expect(kept).toEqual(cart(['test-halter', 2]));
    expect(lines[0]).toMatchObject({ slug: 'test-halter', state: 'ok', lineTotal: 5000 });
    expect(lines[0].product).toMatchObject({ name: { de: 'Test-Halter' }, image: first.images[0].srcSmall });
    expect(canOrder(lines)).toBe(true);
  });

  it('Story 2.5: the checkout removes unknown lines only after the live catalogue loaded, never after an error', () => {
    const source = readFileSync(fileURLToPath(new URL('../src/scripts/checkout.ts', import.meta.url)), 'utf8');
    const body = source.slice(source.indexOf('void loadLiveCatalog()'));
    expect(body.indexOf('if (!catalog) return;')).toBeGreaterThan(0);
    expect(body.indexOf('if (!catalog) return;')).toBeLessThan(body.indexOf('settled = true'));
  });
});

describe('client checks (same rules as the API)', () => {
  it('a complete Swiss address passes', () => {
    expect(fieldErrors(values)).toEqual([]);
  });

  it('E04-REQ-10: names every invalid field in form order', () => {
    expect(fieldErrors({ name: ' ', email: 'anna', street: '', extra: 'x'.repeat(101), zip: '123', city: '' })).toEqual(
      ['name', 'email', 'street', 'extra', 'zip', 'city'].map((field) => ({ field, code: 'invalid_field' })),
    );
  });

  it('E04-REQ-12: a Liechtenstein postcode is not deliverable, 0999 and 9700 are invalid', () => {
    expect(fieldErrors({ ...values, zip: '9490' })).toEqual([{ field: 'zip', code: 'country_not_allowed' }]);
    expect(fieldErrors({ ...values, zip: '0999' })).toEqual([{ field: 'zip', code: 'invalid_field' }]);
    expect(fieldErrors({ ...values, zip: '9700' })).toEqual([{ field: 'zip', code: 'invalid_field' }]);
  });

  it('texts for a country error say «only Switzerland»', () => {
    expect(fieldErrorText('de', 'zip', 'country_not_allowed')).toContain('Schweiz');
    expect(fieldErrorText('en', 'zip', 'country_not_allowed')).toContain('Switzerland');
    expect(fieldErrorText('de', 'email', 'invalid_field')).toContain('@');
  });
});

describe('orderBody and attempt', () => {
  it('builds the contract body: trimmed, country CH, no extra when empty, honeypot', () => {
    expect(orderBody({ ...values, name: ' Anna Muster ' }, cart(['ok', 2]), 'de')).toEqual({
      lang: 'de',
      customer: { name: 'Anna Muster', email: 'anna@example.ch' },
      address: { street: 'Seeweg 1', zip: '8001', city: 'Zürich', country: 'CH' },
      items: [{ slug: 'ok', quantity: 2 }],
      website: '',
    });
    expect(orderBody({ ...values, extra: 'c/o X' }, cart(['ok', 1]), 'en').address).toMatchObject({ extra: 'c/o X' });
  });

  it('E04-REQ-17: same body keeps the key (retry), a changed body gets a new one', () => {
    let n = 0;
    const key = () => `key-${++n}`;
    const first = attemptFor(null, 'a', key);
    expect(first).toEqual({ key: 'key-1', body: 'a' });
    expect(attemptFor(first, 'a', key)).toBe(first);
    expect(attemptFor(first, 'b', key)).toEqual({ key: 'key-2', body: 'b' });
    expect(parseAttempt(JSON.stringify(first))).toEqual(first);
    expect(parseAttempt('nope')).toBeNull();
    expect(parseAttempt('{"key":1}')).toBeNull();
  });

  it('E04-REQ-17: without sessionStorage the attempt stays in page memory, so a retry keeps its key', () => {
    let n = 0;
    const key = () => `key-${++n}`;
    const submit = (body: string) => {
      const store = attemptStore(undefined);
      const attempt = attemptFor(parseAttempt(store.getItem(ATTEMPT_KEY)), body, key);
      store.setItem(ATTEMPT_KEY, JSON.stringify(attempt));
      return attempt.key;
    };
    const first = submit('body');
    expect(submit('body')).toBe(first);
    expect(submit('changed')).not.toBe(first);
    expect(attemptStore(undefined)).toBe(attemptStore(undefined));
    attemptStore(undefined).removeItem(ATTEMPT_KEY);
    const session = memoryStore();
    expect(attemptStore(session)).toBe(session);
  });
});

const confirmation = {
  orderNumber: 'DU-2026-0001',
  status: 'ordered',
  createdAt: '2026-12-25T09:00:00.000Z',
  lang: 'de',
  items: [{ slug: 'ok', name: 'Teil', unitPrice: 3900, quantity: 2, lineTotal: 7800 }],
  total: 7800,
  currency: 'CHF',
};

describe('interpretResponse (Fehlertexte)', () => {
  it('201 and 200 (replay) are a success', () => {
    expect(interpretResponse(201, confirmation)).toEqual({ kind: 'success', order: confirmation });
    expect(interpretResponse(200, confirmation).kind).toBe('success');
    expect(interpretResponse(201, { orderNumber: 'x' })).toEqual({ kind: 'top', message: 'failed' });
  });

  it('field errors map to the fields, a country error to the postcode', () => {
    expect(interpretResponse(400, { error: { code: 'invalid_field', fields: ['email', 'zip', 'bogus'] } })).toEqual({
      kind: 'fields',
      errors: [
        { field: 'email', code: 'invalid_field' },
        { field: 'zip', code: 'invalid_field' },
      ],
    });
    expect(interpretResponse(400, { error: { code: 'country_not_allowed', fields: ['country'] } })).toEqual({
      kind: 'fields',
      errors: [{ field: 'zip', code: 'country_not_allowed' }],
    });
  });

  it('product_unavailable marks the lines; cart_invalid, 429, conflict and anything else go on top', () => {
    expect(interpretResponse(409, { error: { code: 'product_unavailable', slugs: ['ok'] } })).toEqual({ kind: 'lines', slugs: ['ok'] });
    expect(interpretResponse(400, { error: { code: 'cart_invalid' } })).toEqual({ kind: 'top', message: 'cartInvalid' });
    expect(interpretResponse(429, null)).toEqual({ kind: 'top', message: 'rateLimited' });
    expect(interpretResponse(409, { error: { code: 'idempotency_conflict' } })).toEqual({ kind: 'top', message: 'failed', resetAttempt: true });
    expect(interpretResponse(500, { error: { code: 'internal' } })).toEqual({ kind: 'top', message: 'failed' });
    expect(interpretResponse(502, 'Bad Gateway')).toEqual({ kind: 'top', message: 'failed' });
  });
});

describe('confirmation view', () => {
  it('E04-REQ-20/54: total from the answer, amount to copy, deadline in 14 days (Europe/Zurich)', () => {
    const stored = parseConfirmation(JSON.stringify({ order: confirmation, email: 'anna@example.ch', cartTotal: 7800 }))!;
    const view = confirmationView(stored, 'de');
    expect(view).toMatchObject({
      orderNumber: 'DU-2026-0001',
      total: 'CHF 78.00',
      amountPlain: '78.00',
      deadline: 'Freitag, 8. Januar 2027',
      orderedOn: '25.12.2026',
      priceChanged: false,
      email: 'anna@example.ch',
    });
    expect(view.lines).toEqual(['2 × Teil · CHF 78.00']);
    expect(confirmationView(stored, 'en').deadline).toBe('Friday, 8 January 2027');
  });

  it('INV-1: line names follow the page language from the build data, else the API name', () => {
    const order = { ...confirmation, items: [...confirmation.items, { slug: 'gone', name: 'Altes Teil', unitPrice: 100, quantity: 1, lineTotal: 100 }], total: 7900 };
    const stored = parseConfirmation(JSON.stringify({ order, email: '', cartTotal: 7900 }))!;
    const names = { ok: { de: 'Teil', en: 'Part' } };
    expect(confirmationView(stored, 'en', names).lines).toEqual(['2 × Part · CHF 78.00', '1 × Altes Teil · CHF 1.00']);
    expect(confirmationView(stored, 'de', names).lines[0]).toBe('2 × Teil · CHF 78.00');
  });

  it('«Total vom Server weicht ab»: warns when the cart total differed', () => {
    const stored = parseConfirmation(JSON.stringify({ order: confirmation, email: '', cartTotal: 7000 }))!;
    expect(confirmationView(stored, 'de').priceChanged).toBe(true);
  });

  it('no or broken stored data shows the «no order» state', () => {
    expect(parseConfirmation(null)).toBeUndefined();
    expect(parseConfirmation('{')).toBeUndefined();
    expect(parseConfirmation(JSON.stringify({ order: { ...confirmation, orderNumber: 'X-1' } }))).toBeUndefined();
    expect(isOrderConfirmation({ ...confirmation, total: 78.5 })).toBe(false);
  });
});

describe('pages (container)', () => {
  const container = () => AstroContainer.create();
  const settings: ShopSettings = { vatNote: { de: 'MWST', en: 'VAT' }, absence: { de: '', en: '' } };
  const away: ShopSettings = { ...settings, absence: { de: 'Ferien bis 5. Januar.', en: 'On holiday until 5 January.' } };
  const priced: Product[] = products.map((p, i) => ({ ...p, price: 1000 + i }));

  const checkout = async (lang: 'de' | 'en', s = settings) =>
    (await container()).renderToString(Checkout, {
      props: { lang, products: priced, settings: s },
      request: new Request(`https://test.digitaluniverse.ch${checkoutPath(lang)}`),
    });
  const confirm = async (lang: 'de' | 'en', s = settings) =>
    (await container()).renderToString(Confirmation, {
      props: { lang, products, settings: s },
      request: new Request(`https://test.digitaluniverse.ch${confirmationPath(lang)}`),
    });

  it.each(['de', 'en'] as const)('E04-REQ-44/59: checkout %s links the terms, privacy, delivery promise, no cookie', async (lang) => {
    const html = await checkout(lang);
    const t = checkoutUi[lang];
    expect(html).toContain(`href="${termsPath(lang)}"`);
    expect(html).toContain(t.agbLink);
    expect(html).toContain(t.placeOrder);
    expect(html).toContain('data-delivery-promise');
    expect(html).toContain('name="website"');
    expect(html).toContain('<meta name="robots" content="noindex">');
    expect(html).not.toContain('data-shop-absence');
    const data = /<script type="application\/json" data-checkout-products>([\s\S]*?)<\/script>/.exec(html)?.[1];
    expect(JSON.parse(data!).map((p: ClientProduct) => p.slug)).toEqual(priced.map((p) => p.slug));
  });

  it('E04-REQ-46: absence text on checkout and confirmation when set, before the summary', async () => {
    const html = await checkout('de', away);
    expect(html).toContain('Ferien bis 5. Januar.');
    expect(html.indexOf('data-shop-absence')).toBeLessThan(html.indexOf('data-place-order'));
    expect(await confirm('en', away)).toContain('On holiday until 5 January.');
    expect(await confirm('en')).not.toContain('data-shop-absence');
  });

  it.each(['de', 'en'] as const)('E04-REQ-45/53: confirmation %s shows QR with alt, download, phone steps', async (lang) => {
    const html = await confirm(lang);
    const t = checkoutUi[lang];
    expect(html).toContain(`src="${TWINT_QR_PATH}"`);
    expect(html).toContain(`alt="${t.qrAlt}"`);
    expect(html).toMatch(new RegExp(`href="${TWINT_QR_PATH}"[^>]*download`));
    expect(html).toContain(t.samePhone);
    expect(html).toContain(t.phoneStep1);
    expect(html).toContain(t.nextNote);
    expect(html).toContain(t.noOrderTitle);
    expect(html).toContain(`"${products[0].slug}":{"de":`);
    expect(html).toContain('<script type="application/json" data-confirmation-names>');
  });

  it.each(['de', 'en'] as const)('AddToCart %s: button, status line to the checkout, note without JavaScript', async (lang) => {
    const html = await (await container()).renderToString(AddToCart, { props: { lang, slug: 'sup-board-lock' } });
    expect(html).toContain('data-slug="sup-board-lock"');
    expect(html).toContain(checkoutUi[lang].addToCart);
    expect(html).toContain(`href="${checkoutPath(lang)}"`);
    expect(html).toContain(checkoutUi[lang].noJs);
  });

  it.each(['de', 'en'] as const)('terms %s: at most the release mark as PLATZHALTER, terms link in the footer', async (lang) => {
    const html = await (await container()).renderToString(TermsPage, {
      props: { lang },
      request: new Request(`https://test.digitaluniverse.ch${termsPath(lang)}`),
    });
    // At most the release mark of the operator; none after approval.
    expect(html.match(/PLATZHALTER/g)?.length ?? 0).toBe(html.includes('PLATZHALTER: Entwurf, vom Betreiber zu prüfen und freizugeben') ? 1 : 0);
    const footer = /<footer\b[\s\S]*<\/footer>/.exec(html)?.[0] ?? '';
    expect(footer).toContain(`href="${termsPath(lang)}"`);
  });
});

// ---------------------------------------------------------------------------------------------------------
// Story 2.6 «Versand pro Bestellung»: A price 3900 shipping 500, B price 2400 shipping 800.

describe('Story 2.6: checkout with shipping (E04-REQ-94)', () => {
  const ab: ClientProduct[] = [
    { slug: 'a', status: 'visible', price: 3900, shipping: 500, name },
    { slug: 'b', status: 'visible', price: 2400, shipping: 800, name },
    { slug: 'gone', status: 'sold-out', price: 2400, shipping: 1200, name },
    { slug: 'no-ship', status: 'visible', price: 2400, shipping: null, name },
  ];

  it('Kasse rechnet neu: 2 × A + 1 × B = 102.00 / 8.00 / 110.00; without B 78.00 / 5.00 / 83.00; 5 × A shipping once', () => {
    expect(totals(reconcile(cart(['a', 2], ['b', 1]), ab).lines)).toEqual({ count: 3, subtotal: 10200, shipping: 800, total: 11000 });
    expect(totals(reconcile(cart(['a', 2]), ab).lines)).toEqual({ count: 2, subtotal: 7800, shipping: 500, total: 8300 });
    expect(totals(reconcile(cart(['a', 5]), ab).lines)).toEqual({ count: 5, subtotal: 19500, shipping: 500, total: 20000 });
  });

  it('Leere Kasse: no line or only a sold-out line: no shipping and no total (count 0)', () => {
    expect(totals(reconcile(cart(), ab).lines)).toEqual({ count: 0, subtotal: 0, shipping: 0, total: 0 });
    expect(totals(reconcile(cart(['gone', 1]), ab).lines)).toEqual({ count: 0, subtotal: 0, shipping: 0, total: 0 });
    // A sold-out line never adds its shipping to the orderable ones.
    expect(totals(reconcile(cart(['a', 1], ['gone', 1]), ab).lines).shipping).toBe(500);
  });

  it('a product without shipping cannot be ordered (no-price)', () => {
    const { lines } = reconcile(cart(['no-ship', 1]), ab);
    expect(lines[0].state).toBe('no-price');
    expect(canOrder(lines)).toBe(false);
  });

  it('E04-REQ-108: the live catalogue brings the shipping of each product into the checkout', () => {
    const live = catalogClientProducts({ products: fixtureCatalog.products.map((p) => (p.slug === 'sup-board-lock' ? { ...p, shipping: 600 } : p)), hidden: [] });
    expect(live.find((p) => p.slug === 'sup-board-lock')?.shipping).toBe(600);
    expect(totals(reconcile(cart(['sup-board-lock', 1]), live).lines).shipping).toBe(600);
  });
});

describe('Story 2.6: confirmation with shipping (E04-REQ-99)', () => {
  const withShipping = {
    ...confirmation,
    items: [
      { slug: 'a', name: 'Teil A', unitPrice: 3900, quantity: 2, lineTotal: 7800 },
      { slug: 'b', name: 'Teil B', unitPrice: 2400, quantity: 1, lineTotal: 2400 },
    ],
    subtotal: 10200,
    shipping: 800,
    total: 11000,
  };

  it('subtotal, shipping and total; the Twint amount is the total incl. shipping; no warning when the cart total matches', () => {
    const stored = parseConfirmation(JSON.stringify({ order: withShipping, email: '', cartTotal: 11000 }))!;
    expect(confirmationView(stored, 'de')).toMatchObject({ subtotal: 'CHF 102.00', shipping: 'CHF 8.00', total: 'CHF 110.00', amountPlain: '110.00', priceChanged: false });
  });

  it('Abweichung erkannt: server 11100 vs. cart 11000 shows «Der Preis hat sich geändert»', () => {
    const stored = parseConfirmation(JSON.stringify({ order: { ...withShipping, shipping: 900, total: 11100 }, email: '', cartTotal: 11000 }))!;
    expect(confirmationView(stored, 'de').priceChanged).toBe(true);
  });

  it('Bestätigung ohne Versandbetrag: an answer without shipping shows only its total, no shipping row', () => {
    const stored = parseConfirmation(JSON.stringify({ order: confirmation, email: '', cartTotal: 7800 }))!;
    const view = confirmationView(stored, 'de');
    expect(view.shipping).toBeUndefined();
    expect(view.subtotal).toBeUndefined();
    expect(view.total).toBe('CHF 78.00');
  });

  it('isOrderConfirmation: subtotal and shipping optional, but whole Rappen', () => {
    expect(isOrderConfirmation(withShipping)).toBe(true);
    expect(isOrderConfirmation({ ...withShipping, shipping: 8.5 })).toBe(false);
    expect(isOrderConfirmation({ ...withShipping, subtotal: '102' })).toBe(false);
    expect(isOrderConfirmation({ ...withShipping, shipping: -1 })).toBe(false);
  });

  it.each(['de', 'en'] as const)('pages %s: summary rows subtotal, shipping (amount, no «inbegriffen»), total; confirmation rows', async (lang) => {
    const t = checkoutUi[lang];
    const html = await (await AstroContainer.create()).renderToString(Checkout, {
      props: { lang, products, settings: { vatNote: { de: 'MWST', en: 'VAT' }, absence: { de: '', en: '' } } },
      request: new Request(`https://test.digitaluniverse.ch${checkoutPath(lang)}`),
    });
    expect(html).toContain(t.subtotal);
    expect(html).toContain(t.shippingSwiss);
    expect(html).toMatch(/<div class="row"[^>]*data-summary-shipping-row[^>]*hidden/);
    expect(html).toMatch(/<div class="total"[^>]*data-summary-total-row[^>]*hidden/);
    expect(html).toContain('data-summary-shipping');
    expect(html).not.toMatch(/inbegriffen|>included</);
    const data = JSON.parse(/<script type="application\/json" data-checkout-products>([\s\S]*?)<\/script>/.exec(html)![1]) as ClientProduct[];
    expect(data.every((p) => typeof p.shipping === 'number' || p.status === 'hidden')).toBe(true);
    const confirmHtml = await (await AstroContainer.create()).renderToString(Confirmation, {
      props: { lang, products, settings: { vatNote: { de: 'MWST', en: 'VAT' }, absence: { de: '', en: '' } } },
      request: new Request(`https://test.digitaluniverse.ch${confirmationPath(lang)}`),
    });
    expect(confirmHtml).toMatch(/data-order-subtotal-row[^>]*hidden/);
    expect(confirmHtml).toMatch(/data-order-shipping-row[^>]*hidden/);
  });
});
