// POST /api/orders core (contract.yaml createOrder, AD-16 to AD-18, E04-REQ-11/12/14/15/17/21/22/34/55/61):
// record fields, server prices, every error code, idempotent replay and conflict, mails and mailLog,
// mail failures, logs without personal data.
import { describe, expect, it } from 'vitest';
import { priceLines } from '../../shared/src/order-input.ts';
import { formatChf } from '../../shared/src/products.ts';
import { confirmationOf, createOrderHandler, IDEMPOTENCY_TTL_SECONDS, type LogEntry, type OrderDeps, type OrderRecord } from '../src/orders.ts';
import { memoryCatalog, memoryOrderStore, orderProduct, realTemplates, recordingMailer } from './helpers.ts';

const KEY = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const OTHER_KEY = '9b2c1a6e-1d2f-4c3b-8a7e-6f5d4c3b2a10';
const NOW = new Date('2026-12-25T09:00:00.000Z');
const QR = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

const order = (patch: Record<string, unknown> = {}) => ({
  lang: 'de',
  customer: { name: 'Anna Muster', email: 'anna@example.ch' },
  address: { street: 'Seeweg 1', zip: '8001', city: 'Zürich', country: 'CH' },
  items: [
    { slug: 'sup-board-lock', quantity: 2, unitPrice: 1 },
    { slug: 'nose-guard', quantity: 1 },
  ],
  website: '',
  total: 5,
  ...patch,
});

function setup(options: { fail?: Parameters<typeof recordingMailer>[0]; deps?: Partial<OrderDeps> } = {}) {
  const db = memoryOrderStore();
  const mail = recordingMailer(options.fail);
  const logs: LogEntry[] = [];
  const products = memoryCatalog();
  const handle = createOrderHandler({
    store: db.store,
    mailer: mail.mailer,
    loadCatalog: products.loadCatalog,
    templates: realTemplates(),
    qrPng: QR,
    now: () => NOW,
    siteUrl: 'https://test.digitaluniverse.ch',
    operatorEmail: 'info@digitaluniverse.ch',
    log: (e) => logs.push(e),
    ...options.deps,
  });
  const post = (body: unknown, key: string | null = KEY, raw = false) =>
    handle({ headers: key === null ? {} : { 'Idempotency-Key': key }, body: raw ? (body as string) : JSON.stringify(body) });
  return { ...db, ...mail, logs, handle, post, products };
}

const json = (r: { body: string }) => JSON.parse(r.body);

describe('201: a new order', () => {
  it('stores the order with server prices and answers with the confirmation', async () => {
    const t = setup();
    const r = await t.post(order());
    expect(r.statusCode).toBe(201);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(json(r)).toEqual({
      orderNumber: 'DU-2026-0001',
      status: 'ordered',
      createdAt: NOW.toISOString(),
      lang: 'de',
      items: [
        { slug: 'sup-board-lock', name: 'SUP Board Lock', unitPrice: 3900, quantity: 2, lineTotal: 7800 },
        { slug: 'nose-guard', name: 'Nasenschutz', unitPrice: 2950, quantity: 1, lineTotal: 2950 },
      ],
      subtotal: 10750,
      shipping: 500,
      total: 11250,
      currency: 'CHF',
    });
    const record = t.orders.get('DU-2026-0001')!;
    expect(record).toMatchObject({
      PK: 'ORDER#DU-2026-0001',
      SK: 'ORDER',
      GSI1PK: 'ORDER',
      GSI1SK: NOW.toISOString(),
      status: 'ordered',
      lang: 'de',
      customer: { name: 'Anna Muster', email: 'anna@example.ch' },
      address: { street: 'Seeweg 1', zip: '8001', city: 'Zürich', country: 'CH' },
      shipping: 500,
      total: 11250,
      timestamps: { ordered: NOW.toISOString() },
      knownPerson: false,
      isTest: false,
      idempotencyKey: KEY,
      version: 1,
    });
    expect(record.mailLog.map((e) => [e.template, e.ok])).toEqual([
      ['ordered', true],
      ['operator-new-order', true],
    ]);
    const idem = t.idempotency.get(KEY)!;
    expect(idem.orderNumber).toBe('DU-2026-0001');
    expect(idem.expireAt).toBe(Math.floor(NOW.getTime() / 1000) + IDEMPOTENCY_TTL_SECONDS);
  });

  it('numbers orders per year in Zurich: DU-<year>-<NNNN>', async () => {
    const t = setup();
    await t.post(order());
    const r = await t.post(order(), OTHER_KEY);
    expect(json(r).orderNumber).toBe('DU-2026-0002');
    const late = setup({ deps: { now: () => new Date('2026-12-31T23:30:00Z') } });
    expect(json(await late.post(order())).orderNumber).toBe('DU-2027-0001');
  });

  it('accepts a base64 body and a lower-case header', async () => {
    const t = setup();
    const r = await t.handle({ headers: { 'idempotency-key': KEY.toUpperCase() }, body: Buffer.from(JSON.stringify(order())).toString('base64'), isBase64Encoded: true });
    expect(r.statusCode).toBe(201);
  });
});

describe('mails', () => {
  it('E04-REQ-22/55: the buyer gets «ordered» in the order language with the QR inline', async () => {
    const t = setup();
    await t.post(order({ lang: 'en' }));
    const [buyer, operator] = t.sent;
    expect(buyer.to).toBe('anna@example.ch');
    expect(buyer.subject).toBe('Order DU-2026-0001 received – please pay with Twint');
    expect(buyer.text).toContain('CHF 107.50');
    expect(buyer.text).toContain('Friday, 8 January 2027');
    expect(buyer.html).toContain('cid:twint-qr');
    expect(buyer.html).toContain('https://test.digitaluniverse.ch/en/terms/');
    expect(buyer.inlineImages).toEqual([{ contentId: 'twint-qr', fileName: 'twint-qr.png', contentType: 'image/png', data: QR }]);
    expect(operator.to).toBe('info@digitaluniverse.ch');
  });

  it('E04-REQ-21: the operator mail has number, total, parts, language and admin link, no customer data', async () => {
    const t = setup();
    await t.post(order());
    const operator = t.sent[1];
    expect(operator.subject).toBe("Neue Bestellung DU-2026-0001 · CHF 112.50");
    expect(operator.text).toContain('3 Teile');
    expect(operator.text).toContain('Sprache: DE');
    expect(operator.text).toContain('https://test.digitaluniverse.ch/admin/orders/DU-2026-0001');
    for (const part of [operator.subject, operator.text, operator.html]) {
      for (const personal of ['Anna', 'anna@example.ch', 'Seeweg', 'Zürich']) expect(part).not.toContain(personal);
    }
    expect(operator.inlineImages).toBeUndefined();
  });

  it('a mail failure keeps the 201 and lands in mailLog with the error code', async () => {
    const t = setup({
      fail: (mail) => (mail.to === 'anna@example.ch' ? Object.assign(new Error('rejected'), { name: 'MessageRejected' }) : undefined),
    });
    const r = await t.post(order());
    expect(r.statusCode).toBe(201);
    const log = t.orders.get('DU-2026-0001')!.mailLog;
    expect(log[0]).toMatchObject({ template: 'ordered', ok: false, errorCode: 'MessageRejected' });
    expect(log[1]).toMatchObject({ template: 'operator-new-order', ok: true, messageId: 'msg-1' });
    expect(t.logs).toContainEqual({ level: 'warn', event: 'mail_failed', orderNumber: 'DU-2026-0001', template: 'ordered', code: 'MessageRejected' });
  });

  it('a mail that cannot be rendered keeps the 201 and lands in mailLog; the other mail is sent', async () => {
    const templates = realTemplates();
    const broken = { ...templates, 'ordered.de': { ...templates['ordered.de'], text: 'Hallo {vorname}' } };
    const t = setup({ deps: { templates: broken } });
    const r = await t.post(order());
    expect(r.statusCode).toBe(201);
    const log = t.orders.get('DU-2026-0001')!.mailLog;
    expect(log[0]).toMatchObject({ template: 'ordered', ok: false, errorCode: 'Error' });
    expect(log[1]).toMatchObject({ template: 'operator-new-order', ok: true });
    expect(t.sent.map((m) => m.to)).toEqual(['info@digitaluniverse.ch']);
  });

  it('a failing mailLog write still answers 201', async () => {
    const t = setup();
    t.store.appendMailLog = async () => {
      throw Object.assign(new Error('x'), { name: 'ConditionalCheckFailedException' });
    };
    expect((await t.post(order())).statusCode).toBe(201);
    expect(t.logs.some((l) => l.event === 'mail_log_failed')).toBe(true);
  });
});

describe('idempotency (AD-18, E04-REQ-17/61)', () => {
  it('the same key and body answer 200 with the same order, no second order or mail', async () => {
    const t = setup();
    const first = await t.post(order());
    const again = await t.post(order({ website: '', extraField: 1 }));
    expect(again.statusCode).toBe(200);
    expect(json(again)).toEqual(json(first));
    expect(t.orders.size).toBe(1);
    expect(t.sent).toHaveLength(2);
  });

  it('a double click (two requests at the same time) creates one order', async () => {
    const t = setup();
    const [a, b] = await Promise.all([t.post(order()), t.post(order())]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 201]);
    expect(json(a).orderNumber).toBe(json(b).orderNumber);
    expect(t.orders.size).toBe(1);
  });

  it('the same key with another body is a conflict (409)', async () => {
    const t = setup();
    await t.post(order());
    const r = await t.post(order({ address: { street: 'Bergweg 2', zip: '3000', city: 'Bern', country: 'CH' } }));
    expect(r.statusCode).toBe(409);
    expect(json(r).error.code).toBe('idempotency_conflict');
  });
});

describe('errors', () => {
  it.each([
    ['no Idempotency-Key', order(), null, false],
    ['a key that is no UUID', order(), 'abc', false],
    ['no JSON', '{', KEY, true],
    ['a body over 16 KB', JSON.stringify({ ...order(), pad: 'x'.repeat(17 * 1024) }), KEY, true],
    ['an unknown language', order({ lang: 'fr' }), KEY, false],
    ['a filled honeypot', order({ website: 'x' }), KEY, false],
  ])('400 invalid_request for %s', async (_, body, key, raw) => {
    const t = setup();
    const r = await t.post(body, key, raw);
    expect(r.statusCode).toBe(400);
    expect(json(r).error.code).toBe('invalid_request');
    expect(t.orders.size).toBe(0);
  });

  it('400 cart_invalid for 6 pieces', async () => {
    const r = await setup().post(order({ items: [{ slug: 'sup-board-lock', quantity: 6 }] }));
    expect([r.statusCode, json(r).error.code]).toEqual([400, 'cart_invalid']);
  });

  it('400 invalid_field lists the fields', async () => {
    const r = await setup().post(order({ customer: { name: '', email: 'x' } }));
    expect(json(r).error).toMatchObject({ code: 'invalid_field', fields: ['name', 'email'] });
  });

  it('400 country_not_allowed for DE (country) and 9490 (zip)', async () => {
    const de = await setup().post(order({ address: { street: 'S 1', zip: '8001', city: 'X', country: 'DE' } }));
    expect(json(de).error).toMatchObject({ code: 'country_not_allowed', fields: ['country'] });
    const li = await setup().post(order({ address: { street: 'S 1', zip: '9490', city: 'Vaduz', country: 'CH' } }));
    expect(json(li).error).toMatchObject({ code: 'country_not_allowed', fields: ['zip'] });
  });

  it('409 product_unavailable lists unknown, sold-out, hidden and unpriced slugs', async () => {
    const items = ['sup-board-lock', 'nope', 'sold', 'hid', 'free'].map((slug) => ({ slug, quantity: 1 }));
    const r = await setup().post(order({ items }));
    expect(r.statusCode).toBe(409);
    expect(json(r).error).toMatchObject({ code: 'product_unavailable', slugs: ['nope', 'sold', 'hid', 'free'] });
  });

  it('500 internal when the store fails, without details', async () => {
    const t = setup();
    t.store.nextOrderNumber = async () => {
      throw Object.assign(new Error('Table du-test-orders, Anna'), { name: 'ResourceNotFoundException' });
    };
    const r = await t.post(order());
    expect(r.statusCode).toBe(500);
    expect(json(r).error.code).toBe('internal');
    expect(r.body).not.toContain('Anna');
    expect(t.logs).toContainEqual({ level: 'error', event: 'internal_error', code: 'ResourceNotFoundException', status: 500 });
  });
});

describe('E04-REQ-34: logs', () => {
  it('hold only order number, error code, status, never name, e-mail or address', async () => {
    const t = setup({ fail: () => new Error('down') });
    await t.post(order());
    await t.post(order());
    await t.post(order(), OTHER_KEY.replace('9b', '9c'));
    await t.post(order({ customer: { name: 'Anna Muster', email: 'bad' } }), OTHER_KEY);
    expect(t.logs.length).toBeGreaterThan(3);
    const text = JSON.stringify(t.logs);
    for (const personal of ['Anna', 'Muster', 'anna@example.ch', 'Seeweg', '8001', 'Zürich']) expect(text).not.toContain(personal);
    for (const entry of t.logs) {
      expect(Object.keys(entry).every((k) => ['level', 'event', 'orderNumber', 'code', 'status', 'template'].includes(k))).toBe(true);
    }
  });
});

describe('Story 2.4: prices and status from the product records (AD-37)', () => {
  it('E04-REQ-67: the price saved in the admin counts, not the one of the browser or an earlier one', async () => {
    const t = setup();
    const index = t.products.products.findIndex((p) => p.slug === 'sup-board-lock');
    t.products.products[index] = { ...t.products.products[index], price: 4250 };
    const r = await t.post(order({ items: [{ slug: 'sup-board-lock', quantity: 1, unitPrice: 100 }] }));
    expect(r.statusCode).toBe(201);
    expect(json(r).items[0]).toMatchObject({ unitPrice: 4250, lineTotal: 4250 });
    expect(t.orders.get('DU-2026-0001')!.items[0]).toMatchObject({ slug: 'sup-board-lock', unitPrice: 4250, name: { de: 'SUP Board Lock', en: 'SUP Board Lock' } });
    expect(t.products.requests).toEqual([['sup-board-lock']]);
  });

  it('reads each slug once and only valid slugs; no read for a body without items', async () => {
    const t = setup();
    await t.post(order({ items: [{ slug: 'sup-board-lock', quantity: 1 }, { slug: 'sup-board-lock', quantity: 2 }, { slug: 'Bad Slug', quantity: 1 }] }));
    await t.post(order({ items: 'x' }), OTHER_KEY);
    expect(t.products.requests).toEqual([['sup-board-lock']]);
  });

  it('a deleted product (no record) is product_unavailable', async () => {
    const t = setup();
    t.products.products.splice(0, t.products.products.length);
    const r = await t.post(order());
    expect(r.statusCode).toBe(409);
    expect(json(r).error).toMatchObject({ code: 'product_unavailable', slugs: ['sup-board-lock', 'nose-guard'] });
  });

  it('E04-REQ-76: on www a visible product with PLATZHALTER or a rendering cannot be ordered; on test it can', async () => {
    const marked = orderProduct('marked', 'visible', 3900, 'Teil', 'Part');
    const products = [
      { ...marked, description: { de: ['PLATZHALTER: Masse'], en: ['Size'] } },
      { ...orderProduct('render', 'visible', 2900, 'Bild', 'Image'), images: [{ alt: { de: 'a', en: 'b' }, rendering: true }] },
    ];
    const items = [{ slug: 'marked', quantity: 1 }, { slug: 'render', quantity: 1 }];
    const www = setup({ deps: { loadCatalog: memoryCatalog(products).loadCatalog, wwwRules: true } });
    const blocked = await www.post(order({ items }));
    expect(blocked.statusCode).toBe(409);
    expect(json(blocked).error).toMatchObject({ code: 'product_unavailable', slugs: ['marked', 'render'] });
    const test = setup({ deps: { loadCatalog: memoryCatalog(products).loadCatalog, wwwRules: false } });
    expect((await test.post(order({ items }))).statusCode).toBe(201);
  });
});

// ---------------------------------------------------------------------------------------------------
// Story 2.6 «Versand pro Bestellung»: A price 3900 shipping 500, B price 2400 shipping 800 (Rappen).
// ---------------------------------------------------------------------------------------------------

describe('Story 2.6: shipping per order', () => {
  const A = 'a-part';
  const B = 'b-part';
  function shop(extra: Partial<OrderDeps> = {}) {
    const products = memoryCatalog([orderProduct(A, 'visible', 3900, 'Teil A', 'Part A', 500), orderProduct(B, 'visible', 2400, 'Teil B', 'Part B', 800)]);
    const t = setup({ deps: { loadCatalog: products.loadCatalog, ...extra } });
    return { ...t, products };
  }
  const cart = (items: Array<[string, number]>, patch: Record<string, unknown> = {}) =>
    order({ items: items.map(([slug, quantity]) => ({ slug, quantity })), total: undefined, ...patch });

  it('E04-REQ-93, -95, -96, Versand aus dem Bestand: 2 × A + 1 × B stores 800 / 11000; 5 × A stores 500 / 20000', async () => {
    const t = shop();
    const r = await t.post(cart([[A, 2], [B, 1]]));
    expect(r.statusCode).toBe(201);
    expect(t.orders.get('DU-2026-0001')).toMatchObject({ shipping: 800, total: 11000 });
    const five = await t.post(cart([[A, 5]]), OTHER_KEY);
    expect(json(five)).toMatchObject({ subtotal: 19500, shipping: 500, total: 20000 });
    expect(t.orders.get('DU-2026-0002')).toMatchObject({ shipping: 500, total: 20000 });
  });

  it('Betrag aus dem Browser verworfen: total, shipping and subtotal in the body are dropped, same bodyHash', async () => {
    const t = shop();
    const r = await t.post(cart([[A, 2], [B, 1]], { total: 100, shipping: 0, subtotal: 1 }));
    expect(r.statusCode).toBe(201);
    expect(t.orders.get('DU-2026-0001')).toMatchObject({ shipping: 800, total: 11000 });
    const plain = shop();
    await plain.post(cart([[A, 2], [B, 1]]));
    expect(t.idempotency.get(KEY)!.bodyHash).toBe(plain.idempotency.get(KEY)!.bodyHash);
  });

  it('Antwort mit Versand: 201 and the replay 200 carry subtotal 10200, shipping 800, total 11000', async () => {
    const t = shop();
    const first = await t.post(cart([[A, 2], [B, 1]]));
    const replay = await t.post(cart([[A, 2], [B, 1]]));
    expect(replay.statusCode).toBe(200);
    for (const r of [first, replay]) expect(json(r)).toMatchObject({ subtotal: 10200, shipping: 800, total: 11000, currency: 'CHF' });
  });

  it('Replay of an order stored before 2.6: without shipping and subtotal, its total unchanged (E04-REQ-97)', async () => {
    const t = shop();
    await t.post(cart([[A, 1]]));
    const stored = t.orders.get('DU-2026-0001')!;
    const { shipping: _, ...old } = { ...stored, total: 3900 };
    t.orders.set('DU-2026-0001', old as OrderRecord);
    const replay = await t.post(cart([[A, 1]]));
    expect(replay.statusCode).toBe(200);
    const body = json(replay);
    expect(body.total).toBe(3900);
    expect(body).not.toHaveProperty('shipping');
    expect(body).not.toHaveProperty('subtotal');
  });

  it('Versand bleibt: changing the shipping of B afterwards leaves the order at 800 / 11000', async () => {
    const t = shop();
    await t.post(cart([[A, 2], [B, 1]]));
    const b = t.products.products.findIndex((p) => p.slug === B);
    t.products.products[b] = { ...t.products.products[b], shipping: 900 };
    expect(t.orders.get('DU-2026-0001')).toMatchObject({ shipping: 800, total: 11000 });
    expect(json(await t.post(cart([[A, 2], [B, 1]])))).toMatchObject({ shipping: 800, total: 11000 });
    // A new order reads the new amount.
    expect(json(await t.post(cart([[B, 1]]), OTHER_KEY))).toMatchObject({ shipping: 900, total: 3300 });
  });

  it('a record not migrated yet (no attribute shipping) counts as 500; shipping null cannot be ordered', async () => {
    const { shipping: _, ...legacy } = orderProduct(A, 'visible', 3900, 'Teil A', 'Part A');
    const products = memoryCatalog([legacy, orderProduct(B, 'visible', 2400, 'Teil B', 'Part B', null)]);
    const t = setup({ deps: { loadCatalog: products.loadCatalog } });
    expect(json(await t.post(cart([[A, 1]])))).toMatchObject({ shipping: 500, total: 4400 });
    const r = await t.post(cart([[B, 1]]), OTHER_KEY);
    expect(r.statusCode).toBe(409);
    expect(json(r).error).toMatchObject({ code: 'product_unavailable', slugs: [B] });
  });

  it('E04-REQ-100, Betreiber-Mail: «bestellt» DE/EN with subtotal, shipping and total, amount 110.00; operator total CHF 110.00', async () => {
    for (const [lang, subtotal, shipping] of [
      ['de', 'Zwischensumme: CHF 102.00', 'Versand in der Schweiz: CHF 8.00'],
      ['en', 'Subtotal: CHF 102.00', 'Shipping within Switzerland: CHF 8.00'],
    ] as const) {
      const t = shop();
      await t.post(cart([[A, 2], [B, 1]], { lang }));
      const [buyer, operator] = t.sent;
      expect(buyer.text).toContain(subtotal);
      expect(buyer.text).toContain(shipping);
      expect(buyer.text).toContain('Total: CHF 110.00');
      expect(buyer.text).toContain('110.00');
      expect(buyer.html).toContain('CHF 8.00');
      expect(buyer.text).not.toMatch(/inbegriffen|included/);
      expect(operator.subject).toContain('CHF 110.00');
      expect(operator.text).toContain('CHF 110.00');
    }
  });

  it('INV-5: PLZ 9490 and country DE stay 400 country_not_allowed', async () => {
    const t = shop();
    const li = await t.post(cart([[A, 1]], { address: { street: 'S 1', zip: '9490', city: 'Vaduz', country: 'CH' } }));
    expect(json(li).error).toMatchObject({ code: 'country_not_allowed', fields: ['zip'] });
    const de = await t.post(cart([[A, 1]], { address: { street: 'S 1', zip: '8001', city: 'Berlin', country: 'DE' } }), OTHER_KEY);
    expect(json(de).error).toMatchObject({ code: 'country_not_allowed', fields: ['country'] });
  });

  it('20 random carts: answer, stored order, mail «bestellt» and confirmationOf agree with priceLines to the Rappen', async () => {
    // Fixed seed (mulberry32), 1..5 pieces per part, different shipping amounts.
    let seed = 0x2d6;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
      return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
    };
    const parts = [
      orderProduct('p1', 'visible', 3900, 'P1', 'P1', 500),
      orderProduct('p2', 'visible', 2400, 'P2', 'P2', 800),
      orderProduct('p3', 'visible', 12950, 'P3', 'P3', 0),
      orderProduct('p4', 'visible', 100, 'P4', 'P4', 1250),
      orderProduct('p5', 'visible', 99900, 'P5', 'P5', 700),
    ];
    const catalogEntries = parts.map((p) => ({ slug: p.slug, status: p.status, price: p.price, shipping: p.shipping ?? null, name: p.name }));
    const products = memoryCatalog(parts);
    const t = setup({ deps: { loadCatalog: products.loadCatalog } });
    for (let n = 0; n < 20; n++) {
      const chosen = parts.filter(() => random() < 0.5);
      const lines = (chosen.length > 0 ? chosen : [parts[Math.floor(random() * parts.length)]]).map((p) => ({ slug: p.slug, quantity: 1 + Math.floor(random() * 5) }));
      const expected = priceLines(lines, catalogEntries);
      expect(expected.shipping).toBe(Math.max(...lines.map((l) => parts.find((p) => p.slug === l.slug)!.shipping as number)));
      const key = `3f2504e0-4f89-41d3-9a0c-${String(n).padStart(12, '0')}`;
      const r = await t.post(order({ items: lines, total: 1 }), key);
      expect(r.statusCode).toBe(201);
      const body = json(r);
      expect([body.subtotal, body.shipping, body.total]).toEqual([expected.subtotal, expected.shipping, expected.total]);
      const record = t.orders.get(body.orderNumber)!;
      expect([record.shipping, record.total]).toEqual([expected.shipping, expected.total]);
      expect(confirmationOf(record)).toMatchObject({ subtotal: expected.subtotal, shipping: expected.shipping, total: expected.total });
      const mail = t.sent.find((m) => m.to === 'anna@example.ch' && m.subject.includes(body.orderNumber))!;
      expect(mail.text).toContain(`Zwischensumme: ${formatChf(expected.subtotal)}`);
      expect(mail.text).toContain(`Versand in der Schweiz: ${formatChf(expected.shipping)}`);
      expect(mail.text).toContain(`Total: ${formatChf(expected.total)}`);
    }
  });
});
