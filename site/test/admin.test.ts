// Admin /admin/ (Story 2.3, AD-21, EXPERIENCE «Verwaltung»): routing, list, tiles, detail panel, mail log,
// metrics view, login URLs (PKCE), and the rule «customer text only as text» (no HTML APIs in the scripts).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addressText,
  failedMail,
  filterOrders,
  listRow,
  listTiles,
  mailRows,
  metricsView,
  nextStepPanel,
  normalizeTracking,
  orderFacts,
  parseRoute,
  safeReturnPath,
  statusErrorMessage,
  tabCounts,
  trackSteps,
  type AdminOrder,
} from '../src/admin';
import { authorizeUrl, base64url, codeChallenge, logoutUrl, parseConfig, parsePendingLogin, parseToken, redirectUri, tokenRequest } from '../src/scripts/admin/auth';
import { computeMetrics } from '../../shared/src/metrics.ts';

const now = new Date('2027-01-08T10:00:00Z');

function order(fields: Partial<AdminOrder> & { orderNumber: string }): AdminOrder {
  return {
    status: 'ordered',
    lang: 'de',
    customer: { name: 'Lea Muster', email: 'lea@beispiel.ch' },
    address: { street: 'Seestrasse 12', zip: '8820', city: 'Wädenswil', country: 'CH' },
    items: [
      { slug: 'sup-board-lock', name: { de: 'SUP Board Lock', en: 'SUP Board Lock' }, unitPrice: 3900, quantity: 2, lineTotal: 7800 },
      { slug: 'ebike-chain-butler', name: { de: 'EBike Chain Butler', en: 'EBike Chain Butler' }, unitPrice: 2900, quantity: 1, lineTotal: 2900 },
    ],
    total: 10700,
    timestamps: { ordered: '2027-01-01T13:32:00Z' },
    knownPerson: false,
    isTest: false,
    mailLog: [{ template: 'ordered', at: '2027-01-01T13:32:01Z', ok: true }],
    ...fields,
  };
}

const ordered = order({ orderNumber: 'DU-2027-0001' });
const paid = order({
  orderNumber: 'DU-2027-0002',
  status: 'paid',
  timestamps: { ordered: '2027-01-01T09:00:00Z', paid: '2027-01-02T08:10:00Z' },
});
const production = order({
  orderNumber: 'DU-2027-0003',
  status: 'production',
  timestamps: { ordered: '2027-01-02T09:00:00Z', paid: '2027-01-02T09:10:00Z', production: '2027-01-04T17:05:00Z' },
  mailLog: [
    { template: 'ordered', at: '2027-01-02T09:00:01Z', ok: true },
    { template: 'operator-new-order', at: '2027-01-02T09:00:02Z', ok: true },
    { template: 'paid', at: '2027-01-02T09:10:01Z', ok: true },
    { template: 'production', at: '2027-01-04T17:05:01Z', ok: false, errorCode: 'MessageRejected' },
  ],
});
const shipped = order({
  orderNumber: 'DU-2027-0004',
  status: 'shipped',
  timestamps: { ordered: '2026-12-20T09:00:00Z', paid: '2026-12-21T09:00:00Z', production: '2026-12-22T09:00:00Z', shipped: '2026-12-23T09:00:00Z' },
  trackingNumber: '99.00.123456.78901234',
});
const cancelled = order({ orderNumber: 'DU-2027-0005', status: 'cancelled', timestamps: { ordered: '2026-12-10T09:00:00Z', cancelled: '2026-12-28T09:00:00Z' } });
const all = [ordered, paid, production, shipped, cancelled];

describe('routing', () => {
  it.each([
    ['/admin/', { view: 'list' }],
    ['/admin', { view: 'list' }],
    ['/admin/kennzahlen', { view: 'metrics' }],
    ['/admin/kennzahlen/', { view: 'metrics' }],
    ['/admin/orders/DU-2027-0001', { view: 'order', orderNumber: 'DU-2027-0001' }],
    ['/admin/orders/<script>', { view: 'notfound' }],
    ['/admin/other', { view: 'notfound' }],
  ])('%s', (path, route) => {
    expect(parseRoute(path)).toEqual(route);
  });

  it('returns only to admin paths after the login (no open redirect)', () => {
    expect(safeReturnPath('/admin/orders/DU-2027-0001')).toBe('/admin/orders/DU-2027-0001');
    for (const bad of [null, '', 'https://evil.example/admin/', '//evil.example/admin/', '/de/', '/admin/\\evil']) {
      expect(safeReturnPath(bad)).toBe('/admin/');
    }
  });
});

describe('list', () => {
  it('tabs «Zu tun», «Alle», «Versendet», «Storniert» with counts; to do = ordered, paid, production', () => {
    expect(tabCounts(all)).toEqual({ todo: 3, all: 5, shipped: 1, cancelled: 1 });
    expect(filterOrders(all, 'todo').map((o) => o.orderNumber)).toEqual(['DU-2027-0003', 'DU-2027-0001', 'DU-2027-0002']);
    expect(filterOrders(all, 'all')[0].orderNumber).toBe('DU-2027-0003');
    expect(filterOrders(all, 'cancelled').map((o) => o.status)).toEqual(['cancelled']);
  });

  it('row: number, date, customer with address, lines, total, status with due line and mail error', () => {
    const row = listRow(production, now);
    expect(row).toMatchObject({
      orderNumber: 'DU-2027-0003',
      href: '/admin/orders/DU-2027-0003',
      date: '02.01.',
      name: 'Lea Muster',
      address: 'Seestrasse 12, 8820 Wädenswil',
      lines: ['2 × SUP Board Lock', '1 × EBike Chain Butler'],
      total: 'CHF 107.00',
      statusLabel: 'In Produktion',
      mailFailed: true,
    });
    expect(row.due).toEqual({ text: 'Versand bis morgen, Sa 09.01.', level: 'error' });
    expect(listRow(ordered, now).due).toEqual({ text: 'wartet auf Zahlung seit 7 Tagen', level: 'normal' });
    expect(listRow(ordered, now).mailFailed).toBe(false);
  });

  it('E04-REQ-56: ordered for 15 days shows «Storno fällig» in error', () => {
    const late = order({ orderNumber: 'DU-2027-0006', timestamps: { ordered: '2026-12-24T10:00:00Z' } });
    expect(listRow(late, now).due).toEqual({ text: 'wartet auf Zahlung seit 15 Tagen · Storno fällig', level: 'error' });
  });

  it('tiles: open payments, to ship with next deadline, paid this month with OKR-2 targets, shipping ≤ 7 days', () => {
    const tiles = listTiles(all, '2027-01-01', now);
    expect(tiles).toEqual([
      { label: 'Offene Zahlungen', value: '1', sub: 'älteste seit 7 Tagen' },
      { label: 'Zu versenden', value: '2', sub: 'nächste Frist Sa 09.01.' },
      { label: 'Bezahlt im Januar', value: '2', sub: 'Ziel 2 · gut 5 · sehr gut 15' },
      { label: 'Versand ≤ 7 Tage', value: '–', sub: 'Januar, 0 von 0' },
    ]);
  });

  it('a successful resend clears the mail error; the operator mail never counts', () => {
    const resent = { ...production, mailLog: [...production.mailLog, { template: 'production', at: '2027-01-05T08:00:00Z', ok: true }] };
    expect(failedMail(production)).toEqual({ template: 'production', errorCode: 'MessageRejected' });
    expect(failedMail(resent)).toBeNull();
    expect(mailRows(production).map((r) => r.label)).toEqual(['Bestellt · 02.01. 10:00', 'Bezahlt · 02.01. 10:10', 'In Produktion · 04.01. 18:05']);
    expect(mailRows(production).map((r) => r.result)).toEqual(['✓ gesendet', '✓ gesendet', '✕ Mail nicht gesendet']);
  });

  it('E04-REQ-31: a failed mail stays marked after the next status change', () => {
    const moved = {
      ...production,
      status: 'shipped' as const,
      timestamps: { ...production.timestamps, shipped: '2027-01-05T08:00:00Z' },
      mailLog: [...production.mailLog, { template: 'shipped' as const, at: '2027-01-05T08:00:01Z', ok: true }],
    };
    expect(failedMail(moved)).toEqual({ template: 'production', errorCode: 'MessageRejected' });
    expect(listRow(moved, now).mailFailed).toBe(true);
  });
});

describe('detail', () => {
  it('status track with Swiss times and the shipping deadline on the open step', () => {
    expect(trackSteps(production)).toEqual([
      { label: 'Bestellt', done: true, time: '02.01. 10:00' },
      { label: 'Bezahlt', done: true, time: '02.01. 10:10' },
      { label: 'In Produktion', done: true, time: '04.01. 18:05' },
      { label: 'Versendet', done: false, time: 'bis 09.01.' },
    ]);
  });

  it('order block: mailto, address, lines with price, total, Twint message, language, tracking', () => {
    expect(orderFacts(shipped)).toEqual({
      email: 'lea@beispiel.ch',
      mailto: 'mailto:lea@beispiel.ch',
      address: ['Lea Muster', 'Seestrasse 12', '8820 Wädenswil'],
      lines: ['2 × SUP Board Lock · CHF 78.00', '1 × EBike Chain Butler · CHF 29.00'],
      total: 'CHF 107.00',
      twint: 'DU-2027-0004',
      language: 'Deutsch',
      tracking: '99.00.123456.78901234',
    });
    expect(addressText(ordered)).toBe('Lea Muster\nSeestrasse 12\n8820 Wädenswil\nSchweiz');
  });

  it('ordered: «Als bezahlt markieren» with the confirmation naming recipient, mail and ship date; «Stornieren …»', () => {
    const panel = nextStepPanel(ordered, now);
    expect(panel.hints).toEqual(['Prüf in Twint: CHF 107.00 mit Mitteilung DU-2027-0001.']);
    expect(panel.primary?.button).toBe('Als bezahlt markieren');
    expect(panel.primary?.to).toBe('paid');
    expect(panel.primary?.confirm()).toEqual({
      title: 'Als bezahlt markieren?',
      text: 'Lea Muster bekommt die Mail «Zahlung erhalten» mit Versand bis Fr 15.01. Das lässt sich nicht rückgängig machen.',
      yes: 'Ja, bezahlt',
    });
    expect(panel.cancel?.button).toBe('Stornieren …');
    expect(panel.cancel?.confirm()).toEqual({
      title: 'Bestellung stornieren?',
      text: 'Lea Muster bekommt die Mail «storniert». Das lässt sich nicht rückgängig machen.',
      yes: 'Ja, stornieren',
    });
    expect(panel.cancelHint).toBe('Keine Zahlung seit 7 Tagen. Stornieren ist ab Tag 14 vorgesehen.');
  });

  it('E04-REQ-41: «Stornieren …» only on ordered; one main button per status; none when final', () => {
    expect(nextStepPanel(paid, now)).toMatchObject({ cancel: null, tracking: false });
    expect(nextStepPanel(paid, now).primary?.to).toBe('production');
    expect(nextStepPanel(production, now)).toMatchObject({ cancel: null, tracking: true });
    expect(nextStepPanel(production, now).primary?.confirm('99.00.1').text).toContain('mit der Sendungsnummer 99.00.1');
    expect(nextStepPanel(production, now).primary?.confirm().text).toContain('ohne Sendungsnummer');
    for (const o of [shipped, cancelled]) expect(nextStepPanel(o, now)).toMatchObject({ primary: null, cancel: null });
  });

  it('E04-REQ-47: tracking number trimmed, empty = none, at most 64 characters', () => {
    expect(normalizeTracking('  99.00.1  ')).toEqual({ ok: true, value: '99.00.1' });
    expect(normalizeTracking('   ')).toEqual({ ok: true });
    expect(normalizeTracking('x'.repeat(64))).toEqual({ ok: true, value: 'x'.repeat(64) });
    expect(normalizeTracking('x'.repeat(65)).ok).toBe(false);
  });

  it('E04-REQ-28: 409 and 422 show the conflict hint and reload', () => {
    expect(statusErrorMessage(409)).toEqual({ message: 'Diese Bestellung hat sich geändert. Ich habe sie neu geladen.', reload: true });
    expect(statusErrorMessage(422).reload).toBe(true);
    expect(statusErrorMessage(500).reload).toBe(false);
  });
});

describe('metrics page (E04-REQ-33)', () => {
  it('three tiles and one row per month, newest first', () => {
    const view = metricsView(computeMetrics(all, '2026-12-15', now));
    expect(view.tiles.map((t) => t.label)).toEqual(['Erste bezahlte fremde Bestellung', 'Bezahlt pro Monat, Mittel 3 Monate', 'Versand ≤ 7 Tage, Januar']);
    expect(view.tiles[0]).toMatchObject({ value: '21.12.2026', sub: 'DU-2027-0004 · 6 Tage nach Start (OKR-1)' });
    expect(view.tiles[1].value).toBe('–');
    expect(view.rows.map((r) => r[0])).toEqual(['Januar 2027', 'Dezember 2026']);
    expect(view.rows[1]).toEqual(['Dezember 2026', '1', '1', '1', '1', '1 von 1 · 100 %', '1']);
  });
});

describe('login (AD-21: code flow with PKCE, client without secret, sessionStorage)', () => {
  const config = { region: 'eu-central-1', userPoolId: 'eu-central-1_abc', clientId: 'client123', authDomain: 'https://du-test-admin-1.auth.eu-central-1.amazoncognito.com' };

  it('reads /admin/config.json and rejects incomplete values', () => {
    expect(parseConfig(config)).toEqual(config);
    expect(parseConfig({ ...config, clientId: '' })).toBeUndefined();
    expect(parseConfig({ ...config, authDomain: 'javascript:alert(1)' })).toBeUndefined();
    expect(parseConfig(null)).toBeUndefined();
  });

  it('authorize URL with S256 challenge, state, openid and redirect /admin/', async () => {
    const url = new URL(authorizeUrl(config, redirectUri('https://test.digitaluniverse.ch'), 'st', await codeChallenge('verifier')));
    expect(url.origin + url.pathname).toBe(`${config.authDomain}/oauth2/authorize`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'client123',
      redirect_uri: 'https://test.digitaluniverse.ch/admin/',
      scope: 'openid',
      state: 'st',
      code_challenge: 'iMnq5o6zALKXGivsnlom_0F5_WYda32GHkxlV7mq7hQ',
      code_challenge_method: 'S256',
    });
  });

  it('token request without client secret; logout ends the Cognito session', () => {
    const request = tokenRequest(config, 'code1', 'verifier', 'https://www.digitaluniverse.ch/admin/');
    expect(request.url).toBe(`${config.authDomain}/oauth2/token`);
    expect(Object.fromEntries(request.body)).toEqual({
      grant_type: 'authorization_code',
      client_id: 'client123',
      code: 'code1',
      redirect_uri: 'https://www.digitaluniverse.ch/admin/',
      code_verifier: 'verifier',
    });
    expect(request.body.has('client_secret')).toBe(false);
    expect(logoutUrl(config, 'https://www.digitaluniverse.ch/admin/')).toBe(
      `${config.authDomain}/logout?client_id=client123&logout_uri=https%3A%2F%2Fwww.digitaluniverse.ch%2Fadmin%2F`,
    );
  });

  it('stored token counts only until one minute before it expires', () => {
    const t = JSON.stringify({ accessToken: 'a', expiresAt: 1_000_000 });
    expect(parseToken(t, 900_000)).toEqual({ accessToken: 'a', expiresAt: 1_000_000 });
    expect(parseToken(t, 950_000)).toBeUndefined();
    expect(parseToken('{', 0)).toBeUndefined();
    expect(parsePendingLogin(JSON.stringify({ state: 's', verifier: 'v', returnTo: '/admin/' }))).toEqual({ state: 's', verifier: 'v', returnTo: '/admin/' });
    expect(parsePendingLogin(JSON.stringify({ state: 's' }))).toBeUndefined();
    expect(base64url(new Uint8Array([251, 255]))).toBe('-_8');
  });
});

describe('AD-21: customer text only as text', () => {
  const dir = fileURLToPath(new URL('../src/scripts/admin/', import.meta.url));
  const sources = [
    ...readdirSync(dir).map((f) => join(dir, f)),
    fileURLToPath(new URL('../src/admin.ts', import.meta.url)),
    fileURLToPath(new URL('../src/pages/admin/index.astro', import.meta.url)),
    fileURLToPath(new URL('../src/components/admin/AdminShell.astro', import.meta.url)),
  ];

  it('no innerHTML, outerHTML, insertAdjacentHTML, document.write, set:html, cookie or localStorage in the admin', () => {
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'set:html', 'document.cookie', 'localStorage', 'eval(']) {
        expect(text.includes(banned), `${file}: ${banned}`).toBe(false);
      }
    }
  });

  describe('el() with a minimal DOM', () => {
    interface FakeNode {
      kind: 'element' | 'text';
      tag?: string;
      data?: string;
      attrs: Record<string, string>;
      children: FakeNode[];
    }
    const created: FakeNode[] = [];
    const fakeDocument = {
      createElement(tag: string) {
        const node: FakeNode & Record<string, unknown> = {
          kind: 'element',
          tag,
          attrs: {},
          children: [],
          setAttribute(name: string, value: string) {
            node.attrs[name] = value;
          },
          addEventListener() {},
          append(...nodes: FakeNode[]) {
            node.children.push(...nodes);
          },
          replaceChildren(...nodes: FakeNode[]) {
            node.children = nodes;
          },
        };
        created.push(node);
        return node;
      },
      createTextNode(data: string): FakeNode {
        return { kind: 'text', data, attrs: {}, children: [] };
      },
    };

    afterEach(() => {
      Reflect.deleteProperty(globalThis, 'document');
      created.length = 0;
    });

    it('a customer name with a script tag stays a text node', async () => {
      Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true });
      const { el, listView } = await import('../src/scripts/admin/views');
      const evil = order({ orderNumber: 'DU-2027-0009', customer: { name: '<script>alert(1)</script>', email: 'x@beispiel.ch' } });
      const node = el('td', {}, evil.customer.name) as unknown as FakeNode;
      expect(node.children).toEqual([{ kind: 'text', data: '<script>alert(1)</script>', attrs: {}, children: [] }]);
      listView([evil], 'todo', '2027-01-01', now, () => {}, () => {});
      expect(created.some((n) => n.tag === 'script')).toBe(false);
      const texts: string[] = [];
      const walk = (n: FakeNode) => (n.kind === 'text' ? texts.push(n.data!) : n.children.forEach(walk));
      created.forEach(walk);
      expect(texts).toContain('<script>alert(1)</script>');
    });

    it('E04-REQ-56: the detail shows «Storno fällig» in error for an order unpaid for 15 days', async () => {
      Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true });
      const { detailView } = await import('../src/scripts/admin/views');
      const late = order({ orderNumber: 'DU-2027-0010', timestamps: { ordered: '2026-12-24T09:00:00Z' } });
      const noop = async () => {};
      detailView(late, now, {
        navigate: () => {},
        setStatus: noop,
        setFlag: noop,
        resend: noop,
        copy: () => {},
        normalizeTracking: () => ({ ok: true }),
      });
      const due = created.find((n) => n.attrs['data-due'] !== undefined);
      expect(due?.attrs.class).toBe('due warn');
      expect(due?.children[0].data).toBe('wartet auf Zahlung seit 15 Tagen · Storno fällig');
    });
  });
});
