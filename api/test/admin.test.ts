// /api/admin/* core (contract.yaml listOrders, setStatus, updateOrderFlags, resendStatusMail; AD-19, AD-21;
// E04-REQ-26 to -32, -40, -41, -47, -48, -49, -57): every row of the API matrix of Story 2.3, mails and
// mailLog, mail failures, logs without personal data.
import { describe, expect, it } from 'vitest';
import { createAdminHandler, type AdminDeps, type AdminStore } from '../src/admin.ts';
import { statusMail, trackingUrl } from '../src/mail-render.ts';
import type { LogEntry, MailLogEntry, OrderRecord } from '../src/orders.ts';
import type { OrderStatus } from '../../shared/src/order-status.ts';
import { realTemplates, recordingMailer } from './helpers.ts';

const NOW = new Date('2027-01-20T10:00:00.000Z');
const QR = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const SECRET_NAME = 'Lea <script>alert(1)</script> Muster';
const SECRET_MAIL = 'lea@example.ch';

function order(n: number, patch: Partial<OrderRecord> = {}): OrderRecord {
  const orderNumber = `DU-2027-${String(n).padStart(4, '0')}`;
  const ordered = new Date(Date.UTC(2027, 0, n, 13, 0)).toISOString();
  return {
    PK: `ORDER#${orderNumber}`,
    SK: 'ORDER',
    GSI1PK: 'ORDER',
    GSI1SK: ordered,
    orderNumber,
    status: 'ordered',
    lang: 'de',
    customer: { name: SECRET_NAME, email: SECRET_MAIL },
    address: { street: 'Seestrasse 12', zip: '8820', city: 'Wädenswil', country: 'CH' },
    items: [{ slug: 'sup-board-lock', name: { de: 'SUP Board Lock', en: 'SUP Board Lock' }, unitPrice: 3900, quantity: 2, lineTotal: 7800 }],
    total: 7800,
    timestamps: { ordered },
    knownPerson: false,
    isTest: false,
    mailLog: [{ template: 'ordered', at: ordered, ok: true, messageId: 'm0' }],
    idempotencyKey: 'key',
    version: 1,
    ...patch,
  };
}

/** In-memory AdminStore with the semantics of the table: conditional status update, ALL_NEW answers. */
function memoryAdminStore(initial: OrderRecord[]) {
  const orders = new Map(initial.map((o) => [o.orderNumber, o]));
  const writes: string[] = [];
  const store: AdminStore = {
    async listOrders() {
      return [...orders.values()].sort((a, b) => b.GSI1SK.localeCompare(a.GSI1SK));
    },
    async getOrder(n) {
      return orders.get(n);
    },
    async setStatus(n, { from, to, at, trackingNumber, cancelReason, cancelNote }) {
      await Promise.resolve();
      const current = orders.get(n);
      if (!current) return { ok: false, reason: 'not_found' };
      if (current.status !== from) return { ok: false, reason: 'status_conflict' };
      const next: OrderRecord = {
        ...current,
        status: to,
        timestamps: { ...current.timestamps, [to]: at },
        version: current.version + 1,
        ...(trackingNumber ? { trackingNumber } : {}),
        ...(cancelReason ? { cancelReason } : {}),
        ...(cancelNote ? { cancelNote } : {}),
      };
      orders.set(n, next);
      writes.push(`status ${n} ${to}`);
      return { ok: true, order: next };
    },
    async updateFlags(n, flags) {
      const current = orders.get(n);
      if (!current) return undefined;
      const next = { ...current, ...flags };
      orders.set(n, next);
      writes.push(`flags ${n}`);
      return next;
    },
    async appendMailLog(n, entries: readonly MailLogEntry[]) {
      const current = orders.get(n)!;
      const next = { ...current, mailLog: [...current.mailLog, ...entries] };
      orders.set(n, next);
      return next;
    },
  };
  return { store, orders, writes };
}

function setup(initial: OrderRecord[] = [order(1)], options: { fail?: Parameters<typeof recordingMailer>[0]; deps?: Partial<AdminDeps> } = {}) {
  const db = memoryAdminStore(initial);
  const mail = recordingMailer(options.fail);
  const logs: LogEntry[] = [];
  const handle = createAdminHandler({
    store: db.store,
    mailer: mail.mailer,
    templates: realTemplates(),
    qrPng: QR,
    now: () => NOW,
    siteUrl: 'https://test.digitaluniverse.ch',
    log: (e) => logs.push(e),
    ...options.deps,
  });
  const status = (n: string, body: unknown, raw = false) =>
    handle({ routeKey: 'POST /api/admin/orders/{orderNumber}/status', pathParameters: { orderNumber: n }, body: raw ? (body as string) : JSON.stringify(body) });
  const patch = (n: string, body: unknown, raw = false) =>
    handle({ routeKey: 'PATCH /api/admin/orders/{orderNumber}', pathParameters: { orderNumber: n }, body: raw ? (body as string) : JSON.stringify(body) });
  const resend = (n: string) => handle({ routeKey: 'POST /api/admin/orders/{orderNumber}/mail', pathParameters: { orderNumber: n } });
  const list = () => handle({ routeKey: 'GET /api/admin/orders' });
  return { ...db, ...mail, logs, handle, status, patch, resend, list };
}

const json = (r: { body: string }) => JSON.parse(r.body);
const N1 = 'DU-2027-0001';

describe('E04-REQ-26: GET /api/admin/orders', () => {
  it('lists all orders newest first without table keys, idempotency key and version', async () => {
    const t = setup([order(1), order(3), order(2)]);
    const r = await t.list();
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const { orders } = json(r);
    expect(orders.map((o: OrderRecord) => o.orderNumber)).toEqual(['DU-2027-0003', 'DU-2027-0002', 'DU-2027-0001']);
    for (const o of orders) {
      for (const key of ['PK', 'SK', 'GSI1PK', 'GSI1SK', 'idempotencyKey', 'version']) expect(o).not.toHaveProperty(key);
      for (const key of ['orderNumber', 'status', 'lang', 'customer', 'address', 'items', 'total', 'timestamps', 'knownPerson', 'isTest', 'mailLog']) {
        expect(o).toHaveProperty(key);
      }
    }
  });

  it('an unknown route below /api/admin/ is 404 not_found (ANY /api/admin/{proxy+})', async () => {
    const t = setup();
    for (const routeKey of ['ANY /api/admin/{proxy+}', 'DELETE /api/admin/orders/{orderNumber}']) {
      const r = await t.handle({ routeKey, pathParameters: { proxy: 'orders/x' } });
      expect(r.statusCode).toBe(404);
      expect(json(r).error.code).toBe('not_found');
    }
  });
});

describe('E04-REQ-27/29/30: setStatus forward', () => {
  it('ordered -> paid -> production -> shipped: 200 each, timestamps in UTC, version +1, one mail each in the order language', async () => {
    const t = setup();
    const steps: Array<[OrderStatus, OrderStatus]> = [
      ['ordered', 'paid'],
      ['paid', 'production'],
      ['production', 'shipped'],
    ];
    for (const [i, [from, to]] of steps.entries()) {
      const r = await t.status(N1, { from, to });
      expect(r.statusCode, `${from}->${to}`).toBe(200);
      const view = json(r).order;
      expect(view.status).toBe(to);
      expect(view.timestamps[to]).toBe(NOW.toISOString());
      expect(view.timestamps[to]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(t.orders.get(N1)!.version).toBe(2 + i);
      expect(view.mailLog.at(-1)).toEqual({ template: to, at: NOW.toISOString(), ok: true, messageId: `msg-${i + 1}` });
    }
    expect(t.sent.map((m) => m.subject)).toEqual([
      'Bestellung DU-2027-0001: Zahlung erhalten',
      'Bestellung DU-2027-0001: in Produktion',
      'Bestellung DU-2027-0001: versendet',
    ]);
    expect(t.sent.every((m) => m.to === SECRET_MAIL && m.inlineImages === undefined)).toBe(true);
  });

  it('INV-3, E04-REQ-40: ordered -> cancelled sends the mail «storniert» with reason and reply hint', async () => {
    const t = setup([order(1, { lang: 'en' })]);
    const r = await t.status(N1, { from: 'ordered', to: 'cancelled', cancelReason: 'unpaid' });
    expect(r.statusCode).toBe(200);
    expect(json(r).order.status).toBe('cancelled');
    expect(json(r).order.timestamps.cancelled).toBe(NOW.toISOString());
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].subject).toBe('Order DU-2027-0001: cancelled');
    expect(t.sent[0].text).toContain('no payment arrived within 14 days');
    expect(t.sent[0].text).toContain('Already paid? Then reply to this mail');
    expect(t.sent[0].html).toContain('href="https://test.digitaluniverse.ch/en/shop/"');
  });
});

describe('E04-REQ-28/41: forbidden transitions', () => {
  it.each([
    ['paid', 'ordered', 'paid'],
    ['ordered', 'shipped', 'ordered'],
    ['paid', 'cancelled', 'paid'],
    ['shipped', 'cancelled', 'shipped'],
    ['shipped', 'ordered', 'shipped'],
    ['cancelled', 'paid', 'cancelled'],
    ['ordered', 'ordered', 'ordered'],
  ] as const)('%s -> %s is 422 transition_not_allowed, nothing written, no mail', async (from, to, current) => {
    const t = setup([order(1, { status: current })]);
    const r = await t.status(N1, { from, to });
    expect(r.statusCode).toBe(422);
    expect(json(r).error.code).toBe('transition_not_allowed');
    expect(t.writes).toEqual([]);
    expect(t.sent).toEqual([]);
    expect(t.orders.get(N1)!.status).toBe(current);
  });
});

describe('status conflict (double click, second tab)', () => {
  it('twice ordered -> paid: first 200, then 409 status_conflict, exactly one mail', async () => {
    const t = setup();
    const [a, b] = await Promise.all([t.status(N1, { from: 'ordered', to: 'paid' }), t.status(N1, { from: 'ordered', to: 'paid' })]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    expect(json([a, b].find((r) => r.statusCode === 409)!).error.code).toBe('status_conflict');
    expect(t.sent).toHaveLength(1);
  });
});

describe('unknown and invalid', () => {
  it('unknown number: 404 not_found for status, flags and mail', async () => {
    const t = setup();
    for (const r of [
      await t.status('DU-2027-0099', { from: 'ordered', to: 'paid' }),
      await t.patch('DU-2027-0099', { isTest: true }),
      await t.resend('DU-2027-0099'),
      await t.status('not-a-number', { from: 'ordered', to: 'paid' }),
    ]) {
      expect(r.statusCode).toBe(404);
      expect(json(r).error.code).toBe('not_found');
    }
    expect(t.sent).toEqual([]);
  });

  it.each([
    ['no JSON', '{oops', true],
    ['an array', '[]', true],
    ['an unknown key', { from: 'ordered', to: 'paid', note: 'x' }, false],
    ['an unknown status', { from: 'ordered', to: 'refunded' }, false],
    ['no from', { to: 'paid' }, false],
    ['a tracking number on to = paid', { from: 'ordered', to: 'paid', trackingNumber: '99' }, false],
    ['a tracking number of 65 characters', { from: 'production', to: 'shipped', trackingNumber: 'x'.repeat(65) }, false],
    ['a tracking number that is no string', { from: 'production', to: 'shipped', trackingNumber: 99 }, false],
  ])('setStatus with %s is 400 invalid_request', async (_, body, raw) => {
    const t = setup([order(1, { status: 'production' })]);
    const r = await t.status(N1, body, raw);
    expect(r.statusCode).toBe(400);
    expect(json(r).error.code).toBe('invalid_request');
    expect(t.writes).toEqual([]);
  });
});

describe('E04-REQ-47: tracking number', () => {
  it('production -> shipped with 64 characters: stored, the mail names it and links «Sendung verfolgen»', async () => {
    const number = '99.00.123456.78901234'.padEnd(64, '9');
    const t = setup([order(1, { status: 'production' })]);
    const r = await t.status(N1, { from: 'production', to: 'shipped', trackingNumber: number });
    expect(r.statusCode).toBe(200);
    expect(json(r).order.trackingNumber).toBe(number);
    expect(t.sent[0].text).toContain(`Sendungsnummer: ${number}`);
    expect(t.sent[0].html).toContain('Sendung verfolgen');
    expect(t.sent[0].html).toContain(`href="${trackingUrl(number)}"`);
  });

  it('without a number the mail says «1 bis 3 Werktagen»', async () => {
    const t = setup([order(1, { status: 'production' })]);
    await t.status(N1, { from: 'production', to: 'shipped', trackingNumber: '  ' });
    expect(t.orders.get(N1)!.trackingNumber).toBeUndefined();
    expect(t.sent[0].text).toContain('Es kommt in der Regel in 1 bis 3 Werktagen an.');
    expect(t.sent[0].html).not.toContain('Sendung verfolgen');
  });
});

describe('Storno-Grund: cancelReason and cancelNote', () => {
  it.each([
    ['no reason', {}],
    ['an unknown reason', { cancelReason: 'other' }],
    ['an empty reason', { cancelReason: '' }],
    ['a reason that is no string', { cancelReason: 1 }],
    ['a null reason', { cancelReason: null }],
    ['a note but no reason', { cancelNote: 'Hallo' }],
  ])('ordered -> cancelled with %s is 400 invalid_cancel_reason, nothing written, no mail', async (_, extra) => {
    const t = setup();
    const r = await t.status(N1, { from: 'ordered', to: 'cancelled', ...extra });
    expect(r.statusCode).toBe(400);
    expect(json(r).error.code).toBe('invalid_cancel_reason');
    expect(t.writes).toEqual([]);
    expect(t.sent).toEqual([]);
    expect(t.orders.get(N1)!.status).toBe('ordered');
  });

  it.each([
    ['cancelReason on to = paid', { from: 'ordered', to: 'paid', cancelReason: 'unpaid' }],
    ['cancelNote on to = paid', { from: 'ordered', to: 'paid', cancelNote: 'x' }],
    ['cancelReason on to = shipped', { from: 'production', to: 'shipped', cancelReason: 'customer_request' }],
    ['a note of 1001 characters', { from: 'ordered', to: 'cancelled', cancelReason: 'unpaid', cancelNote: 'x'.repeat(1001) }],
    ['a note that is no string', { from: 'ordered', to: 'cancelled', cancelReason: 'unpaid', cancelNote: ['x'] }],
    ['a null note', { from: 'ordered', to: 'cancelled', cancelReason: 'unpaid', cancelNote: null }],
  ])('setStatus with %s is 400 invalid_request, nothing written, no mail', async (_, body) => {
    const t = setup([order(1, { status: body.from as OrderStatus })]);
    const r = await t.status(N1, body);
    expect(r.statusCode).toBe(400);
    expect(json(r).error.code).toBe('invalid_request');
    expect(t.writes).toEqual([]);
    expect(t.sent).toEqual([]);
  });

  it('a forbidden transition stays 422 even with a valid reason', async () => {
    const t = setup([order(1, { status: 'paid' })]);
    const r = await t.status(N1, { from: 'paid', to: 'cancelled', cancelReason: 'customer_request' });
    expect(r.statusCode).toBe(422);
    expect(json(r).error.code).toBe('transition_not_allowed');
    expect(t.writes).toEqual([]);
  });

  it('customer_request with a note: stored with the status, shown in the answer, mail «wie gewünscht» with the note', async () => {
    const t = setup();
    const r = await t.status(N1, { from: 'ordered', to: 'cancelled', cancelReason: 'customer_request', cancelNote: 'Danke für die Nachricht.\nBis bald!' });
    expect(r.statusCode).toBe(200);
    expect(json(r).order).toMatchObject({ status: 'cancelled', cancelReason: 'customer_request', cancelNote: 'Danke für die Nachricht.\nBis bald!' });
    expect(t.orders.get(N1)).toMatchObject({ cancelReason: 'customer_request', cancelNote: 'Danke für die Nachricht.\nBis bald!' });
    expect(t.writes).toEqual([`status ${N1} cancelled`]);
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0].subject).toBe('Bestellung DU-2027-0001: storniert');
    expect(t.sent[0].text).toContain('wie gewünscht habe ich deine Bestellung DU-2027-0001 vom 1. Januar 2027 storniert.');
    expect(t.sent[0].text).toContain('ich zahle dir den Betrag zurück.');
    expect(t.sent[0].text).toContain('Danke für die Nachricht.\nBis bald!');
    expect(t.sent[0].text).not.toContain('keine Zahlung angekommen');
    expect(t.sent[0].html).toContain('Danke für die Nachricht.<br>Bis bald!');
  });

  it('the note is normalized: CR LF to LF, control characters removed, trimmed; blank = no note', async () => {
    const t = setup([order(1), order(2)]);
    await t.status(N1, { from: 'ordered', to: 'cancelled', cancelReason: 'unpaid', cancelNote: '  Zeile 1\r\nZeile\u0007 2\u0000  ' });
    expect(t.orders.get(N1)!.cancelNote).toBe('Zeile 1\nZeile 2');
    const r = await t.status('DU-2027-0002', { from: 'ordered', to: 'cancelled', cancelReason: 'unpaid', cancelNote: ' \n\t ' });
    expect(r.statusCode).toBe(200);
    expect(t.orders.get('DU-2027-0002')!.cancelNote).toBeUndefined();
    expect(t.orders.get('DU-2027-0002')!.cancelReason).toBe('unpaid');
  });

  it('a note of 1000 characters (plus blanks around it) is taken', async () => {
    const t = setup();
    const r = await t.status(N1, { from: 'ordered', to: 'cancelled', cancelReason: 'unpaid', cancelNote: `  ${'ä'.repeat(1000)}\n` });
    expect(r.statusCode).toBe(200);
    expect(t.orders.get(N1)!.cancelNote).toBe('ä'.repeat(1000));
  });

  it('HTML in the note never reaches the html part as markup; the text part keeps it unchanged', async () => {
    const evil = '</p><script>alert(1)</script>\n<img src=x onerror="alert(2)">';
    const t = setup();
    await t.status(N1, { from: 'ordered', to: 'cancelled', cancelReason: 'customer_request', cancelNote: evil });
    const mail = t.sent[0];
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).not.toContain('<img src=x');
    expect(mail.html).toContain('&lt;/p&gt;&lt;script&gt;alert(1)&lt;/script&gt;<br>&lt;img src=x onerror=&quot;alert(2)&quot;&gt;');
    expect(mail.text).toContain(evil);
  });

  it('E04-REQ-34: the note and the name never appear in the logs', async () => {
    const t = setup();
    await t.status(N1, { from: 'ordered', to: 'cancelled', cancelReason: 'customer_request', cancelNote: 'Geheimer Hinweis' });
    await t.status(N1, { from: 'ordered', to: 'cancelled', cancelReason: 'nope', cancelNote: 'Geheimer Hinweis' });
    const logs = JSON.stringify(t.logs);
    expect(logs).not.toContain('Geheimer Hinweis');
    expect(logs).not.toContain('Muster');
  });

  it('«Mail nochmals senden» uses the stored reason and note; an old cancellation without reason is «unpaid»', async () => {
    const at = '2027-01-15T10:00:00.000Z';
    const t = setup([
      order(1, { status: 'cancelled', timestamps: { ordered: '2027-01-01T13:00:00.000Z', cancelled: at }, cancelReason: 'customer_request', cancelNote: 'Gern wieder.' }),
      order(2, { status: 'cancelled', timestamps: { ordered: '2027-01-02T13:00:00.000Z', cancelled: at } }),
    ]);
    await t.resend(N1);
    await t.resend('DU-2027-0002');
    expect(t.sent[0].text).toContain('wie gewünscht habe ich deine Bestellung');
    expect(t.sent[0].text).toContain('Gern wieder.');
    expect(t.sent[1].text).toContain('ist innert 14 Tagen keine Zahlung angekommen');
    expect(t.sent[1].html).toContain('Keine Zahlung innert 14 Tagen, die Bestellung ist storniert.');
  });
});

describe('E04-REQ-31: mail failure', () => {
  it('SES throws: status stays set, 200, mailLog {ok: false, errorCode}', async () => {
    const t = setup([order(1)], { fail: () => Object.assign(new Error('rejected'), { name: 'MessageRejected' }) });
    const r = await t.status(N1, { from: 'ordered', to: 'paid' });
    expect(r.statusCode).toBe(200);
    expect(t.orders.get(N1)!.status).toBe('paid');
    expect(json(r).order.mailLog.at(-1)).toEqual({ template: 'paid', at: NOW.toISOString(), ok: false, errorCode: 'MessageRejected' });
  });

  it('a broken template becomes a mailLog entry, never a 500 after the change', async () => {
    const templates = { ...realTemplates(), 'paid.de': { subject: '{nope}', text: 'x', html: 'x' } };
    const t = setup([order(1)], { deps: { templates } });
    const r = await t.status(N1, { from: 'ordered', to: 'paid' });
    expect(r.statusCode).toBe(200);
    expect(json(r).order.mailLog.at(-1)).toMatchObject({ template: 'paid', ok: false });
  });

  it('a failing mailLog write keeps the answer 200 with the entry', async () => {
    const t = setup();
    t.store.appendMailLog = async () => {
      throw Object.assign(new Error('x'), { name: 'ProvisionedThroughputExceededException' });
    };
    const r = await t.status(N1, { from: 'ordered', to: 'paid' });
    expect(r.statusCode).toBe(200);
    expect(json(r).order.mailLog.at(-1)).toMatchObject({ template: 'paid', ok: true });
  });
});

describe('E04-REQ-48: send the mail again', () => {
  it('sends the mail of the current status and appends mailLog', async () => {
    const t = setup([order(1, { status: 'paid', timestamps: { ordered: '2027-01-01T13:00:00.000Z', paid: '2027-01-08T09:10:00.000Z' } })]);
    const r = await t.resend(N1);
    expect(r.statusCode).toBe(200);
    expect(json(r).mailLogEntry).toEqual({ template: 'paid', at: NOW.toISOString(), ok: true, messageId: 'msg-1' });
    expect(t.orders.get(N1)!.mailLog).toHaveLength(2);
    expect(t.sent[0].text).toContain('Freitag, 15. Januar 2027');
  });

  it('in status ordered it sends «bestellt» with the QR code inline', async () => {
    const t = setup();
    await t.resend(N1);
    expect(t.sent[0].subject).toBe('Bestellung DU-2027-0001 eingegangen – bitte mit Twint zahlen');
    expect(t.sent[0].inlineImages?.[0]).toMatchObject({ contentId: 'twint-qr', data: QR });
  });

  it('Story 2.4, E04-REQ-72: after the product was deleted or repriced, the mail uses name and price of order.items', async () => {
    // The admin has no product source at all: an order keeps its copy of name and price.
    const items = [{ slug: 'gone-part', name: { de: 'Altes Teil', en: 'Old part' }, unitPrice: 4250, quantity: 1, lineTotal: 4250 }];
    const t = setup([order(1, { items, total: 4250 })]);
    expect((await t.resend(N1)).statusCode).toBe(200);
    expect(t.sent[0].text).toContain('Altes Teil');
    expect(t.sent[0].text).toContain('42.50');
    expect(t.orders.get(N1)!.items).toEqual(items);
  });
});

describe('E04-REQ-32/49: flags', () => {
  it('PATCH {knownPerson: true} and {isTest: true}: 200 {order}', async () => {
    const t = setup();
    let r = await t.patch(N1, { knownPerson: true });
    expect(r.statusCode).toBe(200);
    expect(json(r).order).toMatchObject({ knownPerson: true, isTest: false });
    r = await t.patch(N1, { isTest: true, knownPerson: false });
    expect(json(r).order).toMatchObject({ knownPerson: false, isTest: true });
    expect(t.orders.get(N1)!.status).toBe('ordered');
    expect(t.sent).toEqual([]);
  });

  it.each([[{}], [{ note: 1 }], [{ isTest: 'yes' }], [{ knownPerson: true, status: 'paid' }], ['nope']])('PATCH %j is 400 invalid_request', async (body) => {
    const t = setup();
    const r = await t.patch(N1, body, typeof body === 'string');
    expect(r.statusCode).toBe(400);
    expect(json(r).error.code).toBe('invalid_request');
  });
});

describe('E04-REQ-57: no automatic cancellation', () => {
  it('an order 30 days in ordered stays ordered without a call; only setStatus changes status', async () => {
    const t = setup([order(1, { timestamps: { ordered: '2026-12-21T09:00:00.000Z' } })]);
    const { orders } = json(await t.list());
    expect(orders[0].status).toBe('ordered');
    await t.resend(N1);
    await t.patch(N1, { knownPerson: true });
    expect(t.orders.get(N1)!.status).toBe('ordered');
    expect(t.writes.some((w) => w.startsWith('status'))).toBe(false);
  });
});

describe('E04-REQ-34: logs', () => {
  it('hold order number, code and status only, never name or e-mail', async () => {
    const t = setup([order(1)], { fail: () => new Error('x') });
    await t.list();
    await t.status(N1, { from: 'ordered', to: 'paid' });
    await t.status(N1, { from: 'ordered', to: 'paid' });
    await t.patch(N1, { isTest: true });
    await t.resend(N1);
    const text = JSON.stringify(t.logs);
    expect(t.logs.length).toBeGreaterThan(4);
    expect(text).not.toContain('Lea');
    expect(text).not.toContain(SECRET_MAIL);
    expect(text).not.toContain('Seestrasse');
    for (const entry of t.logs) {
      for (const key of Object.keys(entry)) expect(['level', 'event', 'orderNumber', 'code', 'status', 'template']).toContain(key);
    }
  });

  it('an error of the store is 500 internal', async () => {
    const t = setup();
    t.store.listOrders = async () => {
      throw new Error('boom');
    };
    const r = await t.list();
    expect(r.statusCode).toBe(500);
    expect(json(r).error.code).toBe('internal');
  });
});

describe('mail texts escape customer text (AD-20)', () => {
  it('the name with <script> is escaped in the html part', () => {
    const mail = statusMail(order(1, { status: 'paid', timestamps: { ordered: '2027-01-01T13:00:00.000Z', paid: '2027-01-08T09:10:00.000Z' } }), 'paid', realTemplates(), 'https://x');
    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&lt;script&gt;');
  });
});

describe('Story 2.6: shipping in the admin (E04-REQ-97, -98, -101)', () => {
  const items = [
    { slug: 'a', name: { de: 'Teil A', en: 'Part A' }, unitPrice: 3900, quantity: 2, lineTotal: 7800 },
    { slug: 'b', name: { de: 'Teil B', en: 'Part B' }, unitPrice: 2400, quantity: 1, lineTotal: 2400 },
  ];

  it('the list passes shipping and total incl. shipping through', async () => {
    const t = setup([order(1, { items, shipping: 800, total: 11000 })]);
    const [o] = json(await t.list()).orders;
    expect(o).toMatchObject({ shipping: 800, total: 11000 });
  });

  it('Alte Bestellung nicht umgeschrieben: status «bezahlt» and «Mail nochmals senden» keep the record without shipping; mails say «inbegriffen», total 39.00', async () => {
    const old = order(1, { items: [{ ...items[0], quantity: 1, lineTotal: 3900 }], total: 3900 });
    const t = setup([old]);
    const [listed] = json(await t.list()).orders;
    expect(listed).not.toHaveProperty('shipping');
    expect(listed.total).toBe(3900);
    expect((await t.status(N1, { from: 'ordered', to: 'paid' })).statusCode).toBe(200);
    expect((await t.resend(N1)).statusCode).toBe(200);
    const stored = t.orders.get(N1)!;
    expect(stored).not.toHaveProperty('shipping');
    expect(stored.total).toBe(3900);
    for (const mail of t.sent) {
      expect(mail.text).toContain('Versand in der Schweiz: inbegriffen');
      expect(mail.text).toContain('Total: CHF 39.00');
    }
  });

  it('an order with shipping: the status mail names subtotal, shipping 8.00 and total 110.00', async () => {
    const t = setup([order(1, { items, shipping: 800, total: 11000 })]);
    await t.status(N1, { from: 'ordered', to: 'paid' });
    expect(t.sent[0].text).toContain('Zwischensumme: CHF 102.00');
    expect(t.sent[0].text).toContain('Versand in der Schweiz: CHF 8.00');
    expect(t.sent[0].text).toContain('Total: CHF 110.00');
    expect(t.orders.get(N1)).toMatchObject({ shipping: 800, total: 11000 });
  });
});
