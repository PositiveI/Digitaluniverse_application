// POST /api/orders core (contract.yaml createOrder, AD-16 to AD-18, E04-REQ-11/12/14/15/17/21/22/34/55/61):
// record fields, server prices, every error code, idempotent replay and conflict, mails and mailLog,
// mail failures, logs without personal data.
import { describe, expect, it } from 'vitest';
import { createOrderHandler, IDEMPOTENCY_TTL_SECONDS, type LogEntry, type OrderDeps } from '../src/orders.ts';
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
      total: 10750,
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
      total: 10750,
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
    expect(operator.subject).toBe("Neue Bestellung DU-2026-0001 · CHF 107.50");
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
