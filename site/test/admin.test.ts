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
import {
  actorName,
  catalogStale,
  checkForm,
  checkLine,
  deleteConfirm,
  deletedLine,
  draftText,
  errorSummaryTitle,
  fieldErrors,
  fieldId,
  formBody,
  formFromProduct,
  leaveText,
  listSummary,
  logLine,
  moveItem,
  moveLabel,
  movedNote,
  orderItems,
  paragraphsToText,
  parsePrice,
  parseProductDraft,
  positionAnnouncement,
  priceCell,
  priceInputText,
  productPath,
  productRow,
  PRODUCTS_PATH,
  sameForm,
  sameOrder,
  saveButtonLabel,
  saveStateText,
  statusChangeHint,
  statusOptionText,
  textToParagraphs,
  wwwHints,
} from '../src/admin';
import {
  authorizeUrl,
  base64url,
  codeChallenge,
  idTokenClaims,
  logoutUrl,
  parseConfig,
  parsePendingLogin,
  parseToken,
  parseUser,
  redirectUri,
  tokenRequest,
} from '../src/scripts/admin/auth';
import { ifMatch, versionFromEtag } from '../src/scripts/admin/products-api';
import { computeMetrics } from '../../shared/src/metrics.ts';
import type { StoredProduct } from '../../shared/src/products.ts';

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
    ['/admin/artikel', { view: 'products' }],
    ['/admin/artikel/', { view: 'products' }],
    ['/admin/artikel/sup-board-lock', { view: 'product', slug: 'sup-board-lock' }],
    ['/admin/artikel/sup-board-lock/', { view: 'product', slug: 'sup-board-lock' }],
    ['/admin/artikel/SUP_Lock', { view: 'notfound' }],
    ['/admin/artikel/-lock', { view: 'notfound' }],
    ['/admin/artikel/a/b', { view: 'notfound' }],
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

// ---------------------------------------------------------------------------------------------------------
// Artikel (Story 2.4, EXPERIENCE «Artikel»)

function product(fields: Partial<StoredProduct> = {}): StoredProduct {
  return {
    slug: 'sup-board-lock',
    order: 10,
    status: 'visible',
    price: 3900,
    name: { de: 'SUP Board Lock', en: 'SUP Board Lock' },
    short: { de: 'Ein Schloss für dein SUP-Board.', en: 'A lock for your SUP board.' },
    description: { de: ['Erster Absatz.', 'Zweiter Absatz.'], en: ['First paragraph.'] },
    images: [
      { id: '01JFA00000000000000000000A', ext: 'png', width: 700, height: 525, alt: { de: 'Schloss', en: 'Lock' }, rendering: true },
      { id: '01JFA00000000000000000000B', ext: 'webp', width: 700, height: 525, alt: { de: 'Am Board', en: 'On the board' } },
    ],
    version: 3,
    createdAt: '2026-12-20T08:00:00Z',
    updatedAt: '2026-12-24T20:14:00Z',
    updatedBy: 'seed',
    ...fields,
  };
}

describe('Artikel: paths, price and paragraphs', () => {
  it('paths of the page', () => {
    expect(PRODUCTS_PATH).toBe('/admin/artikel');
    expect(productPath('sup-board-lock')).toBe('/admin/artikel/sup-board-lock');
  });

  it.each([
    ['39', 3900],
    ['39.5', 3950],
    ['39,5', 3950],
    ['39.50', 3950],
    ['39,50', 3950],
    ['CHF 39.50', 3950],
    ['chf39', 3900],
    ['  42.00 ', 4200],
    ["1'234.50", 123450],
    ['1.00', 100],
    ['10000', 1_000_000],
    ['10000.00', 1_000_000],
  ])('price «%s» → %i Rappen', (text, rappen) => {
    expect(parsePrice(text)).toEqual({ ok: true, value: rappen });
  });

  it('empty price = no price; invalid or out of range → German message', () => {
    expect(parsePrice('')).toEqual({ ok: true, value: null });
    expect(parsePrice('   ')).toEqual({ ok: true, value: null });
    for (const bad of ['abc', '39.505', '-5', '39.', '.5', '3 9,5x', '39.5.0']) {
      expect(parsePrice(bad)).toEqual({ ok: false, message: 'Gib den Preis in Franken ein, zum Beispiel 39 oder 39.50.' });
    }
    expect(parsePrice('0')).toEqual({ ok: false, message: 'Der Preis muss mindestens CHF 1.00 sein.' });
    expect(parsePrice('0.99')).toEqual({ ok: false, message: 'Der Preis muss mindestens CHF 1.00 sein.' });
    expect(parsePrice('10000.05')).toEqual({ ok: false, message: "Der Preis ist ungewöhnlich hoch. Prüf ihn; erlaubt sind höchstens CHF 10'000.00." });
    expect(parsePrice('99999999999999999999').ok).toBe(false);
  });

  it('Rappen → field «39.50» and list «CHF 42.50» / «–»', () => {
    expect(priceInputText(3950)).toBe('39.50');
    expect(priceInputText(3900)).toBe('39.00');
    expect(priceInputText(123405)).toBe('1234.05');
    expect(priceInputText(null)).toBe('');
    expect(priceCell(4250)).toBe('CHF 42.50');
    expect(priceCell(123450)).toBe("CHF 1'234.50");
    expect(priceCell(null)).toBe('–');
    for (const rappen of [100, 3950, 123405, 1_000_000]) expect(parsePrice(priceInputText(rappen))).toEqual({ ok: true, value: rappen });
  });

  it('paragraphs ↔ textarea: blank line separates, trimmed, empty ones dropped', () => {
    const paragraphs = ['Erster Absatz.', 'Zweiter Absatz\nmit Zeilenumbruch.'];
    expect(paragraphsToText(paragraphs)).toBe('Erster Absatz.\n\nZweiter Absatz\nmit Zeilenumbruch.');
    expect(textToParagraphs(paragraphsToText(paragraphs))).toEqual(paragraphs);
    expect(textToParagraphs('  Eins  \r\n\r\n\r\n   \n Zwei \n  \nDrei\n\n')).toEqual(['Eins', 'Zwei', 'Drei']);
    expect(textToParagraphs('   \n\n  ')).toEqual([]);
  });
});

describe('Artikel: list', () => {
  it('check line with the www rules: price, 3D rendering, PLATZHALTER; also for hidden products', () => {
    expect(checkLine(product())).toBe('3D-Darstellung statt Foto');
    expect(checkLine(product({ price: null, status: 'hidden' }))).toBe('Kein Preis · 3D-Darstellung statt Foto');
    expect(checkLine(product({ short: { de: 'PLATZHALTER', en: 'x' } }))).toBe('3D-Darstellung statt Foto · Text mit PLATZHALTER');
    const photo = product().images.map(({ rendering: _r, ...rest }) => rest);
    expect(checkLine(product({ images: photo }))).toBe('');
    expect(checkLine(product({ images: [] }))).toBe('Kein Bild');
    expect(checkLine(product({ images: [{ ...photo[0], alt: { de: 'PLATZHALTER', en: 'x' } }] }))).toBe('Text mit PLATZHALTER');
  });

  it('row: position, link, names, thumb URL, price, status, changed in Swiss time', () => {
    expect(productRow(product(), 1)).toEqual({
      slug: 'sup-board-lock',
      href: '/admin/artikel/sup-board-lock',
      position: 2,
      nameDe: 'SUP Board Lock',
      nameEn: 'SUP Board Lock',
      thumb: '/data/shop/img/sup-board-lock/01JFA00000000000000000000A-s.png',
      price: 'CHF 39.00',
      status: 'visible',
      statusLabel: 'Verfügbar',
      check: '3D-Darstellung statt Foto',
      changed: '24.12. 21:14',
      hidden: false,
    });
    expect(productRow(product({ status: 'hidden', price: null, images: [] }), 0)).toMatchObject({ price: '–', statusLabel: 'Ausgeblendet', hidden: true });
    expect(productRow(product({ images: [] }), 0).thumb).toBeUndefined();
  });

  it('footer, stale catalogue, deleted line', () => {
    const list = [product(), product({ slug: 'b', status: 'sold-out' }), product({ slug: 'c' }), product({ slug: 'd', status: 'hidden' })];
    expect(listSummary(list)).toBe('4 Artikel · 3 im Shop · 1 ausgeblendet. Die Reihenfolge hier ist die Reihenfolge im Katalog.');
    expect(catalogStale({ revision: 5, publishedRevision: 4 })).toBe(true);
    expect(catalogStale({ revision: 5, publishedRevision: 5 })).toBe(false);
    const me = { username: 'a1b2c3', email: 'betreiber@digitaluniverse.ch' };
    expect(deletedLine({ slug: 'action-cam-hardcase', by: 'a1b2c3', at: '2027-01-02T09:00:00Z' }, me)).toBe(
      'action-cam-hardcase · gelöscht 02.01. 10:00 von betreiber@digitaluniverse.ch',
    );
  });

  it('order mode: move up/down, stays at the edges, one body with all versions', () => {
    const list = [product({ slug: 'a', version: 1 }), product({ slug: 'b', version: 4 }), product({ slug: 'c', version: 2 })];
    expect(moveItem(list, 1, -1).map((p) => p.slug)).toEqual(['b', 'a', 'c']);
    expect(moveItem(list, 1, 1).map((p) => p.slug)).toEqual(['a', 'c', 'b']);
    expect(moveItem(list, 0, -1).map((p) => p.slug)).toEqual(['a', 'b', 'c']);
    expect(moveItem(list, 2, 1).map((p) => p.slug)).toEqual(['a', 'b', 'c']);
    expect(list.map((p) => p.slug)).toEqual(['a', 'b', 'c']);
    const moved = moveItem(list, 1, -1);
    expect(orderItems(moved)).toEqual([
      { slug: 'b', version: 4 },
      { slug: 'a', version: 1 },
      { slug: 'c', version: 2 },
    ]);
    expect(sameOrder(list, moved)).toBe(false);
    expect(sameOrder(list, [...list])).toBe(true);
    expect(movedNote('b', 0, list)).toBe('verschoben, war 2');
    expect(movedNote('c', 2, list)).toBe('');
    expect(positionAnnouncement('SUP Board Lock', 0, 4)).toBe('SUP Board Lock ist jetzt an Position 1 von 4.');
    expect(moveLabel('SUP Board Lock', -1)).toBe('SUP Board Lock nach oben');
    expect(moveLabel('SUP Board Lock', 1)).toBe('SUP Board Lock nach unten');
  });
});

describe('Artikel: editor', () => {
  it('form ↔ PUT body: whole form without slug/order, images unchanged except rendering', () => {
    const p = product();
    const form = formFromProduct(p);
    expect(form).toEqual({
      status: 'visible',
      price: '39.00',
      name: { de: 'SUP Board Lock', en: 'SUP Board Lock' },
      short: { de: 'Ein Schloss für dein SUP-Board.', en: 'A lock for your SUP board.' },
      description: { de: 'Erster Absatz.\n\nZweiter Absatz.', en: 'First paragraph.' },
      rendering: [true, false],
    });
    const body = formBody({ ...form, rendering: [false, true], name: { de: ' Lock ', en: 'Lock' } }, p, 4250);
    expect(Object.keys(body).sort()).toEqual(['description', 'images', 'name', 'price', 'short', 'status']);
    expect(body.name).toEqual({ de: 'Lock', en: 'Lock' });
    expect(body.price).toBe(4250);
    expect(body.images).toEqual([
      { id: '01JFA00000000000000000000A', ext: 'png', width: 700, height: 525, alt: { de: 'Schloss', en: 'Lock' } },
      { id: '01JFA00000000000000000000B', ext: 'webp', width: 700, height: 525, alt: { de: 'Am Board', en: 'On the board' }, rendering: true },
    ]);
    expect(checkForm(form, p)).toMatchObject({ ok: true });
  });

  it('dirty only on a real change («39.5» = «39.50», spaces and extra blank lines do not count)', () => {
    const form = formFromProduct(product());
    expect(sameForm(form, { ...form, price: '39', name: { de: ' SUP Board Lock ', en: 'SUP Board Lock' } })).toBe(true);
    expect(sameForm(form, { ...form, description: { ...form.description, de: 'Erster Absatz.\n\n\n\nZweiter Absatz.\n' } })).toBe(true);
    expect(sameForm(form, { ...form, price: '42' })).toBe(false);
    expect(sameForm(form, { ...form, status: 'hidden' })).toBe(false);
    expect(sameForm(form, { ...form, rendering: [false, false] })).toBe(false);
  });

  it('E04-REQ-68: «Verfügbar» without price → error at the price, same rule as the API', () => {
    const p = product();
    const check = checkForm({ ...formFromProduct(p), price: '' }, p);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.errors).toEqual([
        {
          path: 'price',
          kind: 'product_not_listable',
          label: 'Preis',
          message: 'Ohne Preis kann der Artikel nicht verfügbar sein. Gib einen Preis ein oder wähl «Ausverkauft» oder «Ausgeblendet».',
        },
      ]);
    }
    expect(checkForm({ ...formFromProduct(p), price: '', status: 'sold-out' }, p).ok).toBe(true);
    expect(checkForm({ ...formFromProduct(p), price: '', status: 'hidden' }, p).ok).toBe(true);
  });

  it('E04-REQ-69: field errors keep the paths and name the contract limits', () => {
    const p = product();
    const form = formFromProduct(p);
    const check = checkForm({ ...form, price: '39.999', name: { de: 'x'.repeat(92), en: '' }, short: { de: 'ok', en: 'y'.repeat(201) }, description: { de: '  ', en: 'ok' } }, p);
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.errors.map((e) => [e.path, e.label, e.message])).toEqual([
        ['price', 'Preis', 'Gib den Preis in Franken ein, zum Beispiel 39 oder 39.50.'],
        ['name.de', 'Name Deutsch', 'Der Name ist 92 Zeichen lang. Erlaubt sind 80.'],
        ['name.en', 'Name Englisch', 'Gib den Namen auf Englisch ein.'],
        ['short.en', 'Kurztext Englisch', 'Der Kurztext ist 201 Zeichen lang. Erlaubt sind 200.'],
        ['description.de', 'Beschreibung Deutsch', 'Gib mindestens einen Absatz auf Deutsch ein.'],
      ]);
    }
    expect(errorSummaryTitle(1)).toBe('Speichern geht noch nicht. Bitte korrigier 1 Angabe:');
    expect(errorSummaryTitle(3)).toBe('Speichern geht noch nicht. Bitte korrigier 3 Angaben:');
  });

  it('API field paths → German text and field id (incl. www blockers)', () => {
    const errors = fieldErrors(['description.de', 'images[0].rendering', 'images[1].alt.en', 'images', 'order'], 'product_not_listable');
    expect(errors.map((e) => e.label)).toEqual(['Beschreibung Deutsch', 'Bild 1, 3D-Darstellung, kein Foto', 'Bild 2, Bildbeschreibung Englisch', 'Bilder', 'Position']);
    expect(errors[0].message).toContain('PLATZHALTER');
    expect(errors[1].message).toBe('Bild 1 ist eine 3D-Darstellung. Auf www braucht ein Artikel im Shop Fotos des echten Teils; wähl «Ausgeblendet», bis Fotos da sind.');
    expect(fieldErrors(['images[1].alt.en'], 'invalid_product')[0].message).toBe('Beschreib Bild 2 auf Englisch.');
    expect(fieldErrors(['price'], 'invalid_product', { price: 50 })[0].message).toBe('Der Preis muss mindestens CHF 1.00 sein.');
    expect(fieldErrors(['description.en'], 'invalid_product', { description: { de: [], en: Array(9).fill('x') } })[0].message).toBe(
      'Die Beschreibung hat 9 Absätze. Erlaubt sind 8.',
    );
    expect(fieldErrors(['images'], 'invalid_product')[0].message).toBe('Die Bilder passen nicht zum gespeicherten Stand. Lade den Artikel neu.');
    expect(['price', 'name.de', 'short.en', 'description.de', 'images[1].rendering', 'images[1].alt.de', 'images', 'status'].map(fieldId)).toEqual([
      'f-price',
      'f-name-de',
      'f-short-en',
      'f-description-de',
      'f-img-1-rendering',
      'f-img-1',
      'f-images',
      'f-status-visible',
    ]);
  });

  it('save button, status hints, save state, delete confirmation, leave text', () => {
    expect(saveButtonLabel('visible')).toBe('Speichern und veröffentlichen');
    expect(saveButtonLabel('sold-out')).toBe('Speichern und veröffentlichen');
    expect(saveButtonLabel('hidden')).toBe('Als Entwurf speichern');
    expect(statusChangeHint('visible', 'visible')).toBe('');
    expect(statusChangeHint('hidden', 'visible')).toBe('Nach dem Speichern erscheint der Artikel im Shop.');
    expect(statusChangeHint('hidden', 'sold-out')).toBe('Nach dem Speichern erscheint der Artikel im Shop.');
    expect(statusChangeHint('visible', 'hidden')).toContain('verschwindet der Artikel aus dem Shop');
    expect(statusChangeHint('visible', 'sold-out')).toBe('Nach dem Speichern ist der Artikel nicht mehr bestellbar. Die Produktseite zeigt «Frag per Mail nach».');
    expect(statusOptionText('visible', '')).toBe('Im Shop, bestellbar. Braucht einen Preis.');
    expect(statusOptionText('visible', '39')).toBe('Im Shop, bestellbar.');
    expect(saveStateText('clean', 'visible')).toBe('Keine Änderungen · live im Shop');
    expect(saveStateText('clean', 'hidden')).toBe('Keine Änderungen · ausgeblendet, nicht im Shop');
    expect(saveStateText('saved', 'visible', '2027-01-08T08:14:00Z')).toBe('Gespeichert um 09:14 · jetzt live im Shop');
    expect(saveStateText('saved', 'hidden', '2027-07-08T07:14:00Z')).toBe('Gespeichert um 09:14 · ausgeblendet, nicht im Shop');
    expect(saveStateText('failed', 'visible')).toBe('Nicht gespeichert');
    expect(deleteConfirm(product())).toEqual({
      title: '«SUP Board Lock» löschen?',
      text: 'Der Artikel und seine 2 Bilder verschwinden sofort aus dem Shop und aus der Verwaltung. Wer ihn im Warenkorb hat, kann ihn nicht mehr bestellen. Bestehende Bestellungen bleiben unverändert. Das lässt sich nicht rückgängig machen.',
    });
    expect(deleteConfirm(product({ images: [product().images[0]] })).text).toMatch(/^Der Artikel und sein Bild verschwinden/);
    expect(leaveText('/admin/')).toBe('Wenn du jetzt zu «Bestellungen» wechselst, gehen sie verloren.');
    expect(leaveText('/admin/kennzahlen')).toBe('Wenn du jetzt zu «Kennzahlen» wechselst, gehen sie verloren.');
    expect(leaveText('/admin/artikel')).toBe('Wenn du jetzt zu «Artikel» wechselst, gehen sie verloren.');
  });

  it('www hints: 3D rendering and PLATZHALTER as notices, nothing for photos', () => {
    const p = product();
    expect(wwwHints(p)).toEqual([{ title: 'Bild 1 ist eine 3D-Darstellung.', text: 'Für den Go-live auf www braucht es Fotos des echten Teils.' }]);
    const photo = product({ images: p.images.map(({ rendering: _r, ...rest }) => rest), description: { de: ['PLATZHALTER'], en: ['x'] } });
    expect(wwwHints(photo)).toEqual([{ title: 'Ein Text enthält PLATZHALTER.', text: 'Auf www blockiert das den Go-live.' }]);
  });

  it('a draft kept over a new login comes back only for the same product and version', () => {
    const form = { ...formFromProduct(product()), price: '42' };
    const text = draftText('sup-board-lock', 3, form);
    expect(parseProductDraft(text, 'sup-board-lock', 3, 2)).toEqual(form);
    expect(parseProductDraft(text, 'sup-board-lock', 4, 2)).toBeUndefined();
    expect(parseProductDraft(text, 'other', 3, 2)).toBeUndefined();
    expect(parseProductDraft(text, 'sup-board-lock', 3, 3)).toBeUndefined();
    expect(parseProductDraft('{', 'sup-board-lock', 3, 2)).toBeUndefined();
    expect(parseProductDraft(null, 'sup-board-lock', 3, 2)).toBeUndefined();
  });

  it('If-Match and ETag', () => {
    expect(ifMatch(3)).toBe('"3"');
    expect(versionFromEtag('"4"', 3)).toBe(4);
    expect(versionFromEtag('W/"5"', 3)).toBe(5);
    expect(versionFromEtag(undefined, 3)).toBe(3);
    expect(versionFromEtag('abc', 3)).toBe(3);
  });
});

describe('Artikel: change log (E04-REQ-73, -74)', () => {
  const me = { username: '7f3c-uuid', email: 'betreiber@digitaluniverse.ch' };

  it('who: own user name → e-mail, seed → «Übernahme», others raw', () => {
    expect(actorName('7f3c-uuid', me)).toBe('betreiber@digitaluniverse.ch');
    expect(actorName('seed', me)).toBe('Übernahme');
    expect(actorName('other-uuid', me)).toBe('other-uuid');
    expect(actorName('7f3c-uuid', {})).toBe('7f3c-uuid');
    expect(actorName('7f3c-uuid', { username: '7f3c-uuid' })).toBe('7f3c-uuid');
  });

  it('line: Swiss time, who, changed fields in German, version from → to', () => {
    expect(logLine({ at: '2027-01-08T08:14:00Z', action: 'update', by: '7f3c-uuid', fromVersion: 1, toVersion: 2, changed: ['price', 'status'] }, me)).toEqual({
      when: '08.01. 09:14',
      who: 'betreiber@digitaluniverse.ch',
      what: 'Geändert: Preis, Status · Version 1 → 2',
    });
    expect(logLine({ at: '2027-07-08T08:14:00Z', action: 'seed', by: 'seed', toVersion: 1 }, me)).toEqual({
      when: '08.07. 10:14',
      who: 'Übernahme',
      what: 'Übernommen · Version 1',
    });
    expect(logLine({ at: '2027-01-08T08:14:00Z', action: 'reorder', by: 'x', fromVersion: 2, toVersion: 3, changed: ['order'] }, me).what).toBe(
      'Reihenfolge geändert · Version 2 → 3',
    );
    expect(logLine({ at: '2027-01-08T08:14:00Z', action: 'update', by: 'x', changed: ['images', 'description', 'name', 'short'] }, me).what).toBe(
      'Geändert: Bilder, Beschreibung, Name, Kurztext',
    );
    expect(logLine({ at: '2027-01-08T08:14:00Z', action: 'delete', by: 'x', fromVersion: 4 }, me).what).toBe('Gelöscht · Version 4');
  });

  it('ID token: e-mail and Cognito user name for the display, nothing else', () => {
    const payload = btoa(JSON.stringify({ 'cognito:username': '7f3c-uuid', email: 'betreiber@digitaluniverse.ch', sub: 's', 'custom:x': 'ü' }))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    expect(idTokenClaims(`h.${payload}.sig`)).toEqual({ username: '7f3c-uuid', email: 'betreiber@digitaluniverse.ch' });
    expect(idTokenClaims('nope')).toBeUndefined();
    expect(idTokenClaims('a.!!!.b')).toBeUndefined();
    expect(idTokenClaims(undefined)).toBeUndefined();
    expect(parseUser(JSON.stringify({ username: 'u', email: 'e@x.ch' }))).toEqual({ username: 'u', email: 'e@x.ch' });
    expect(parseUser(null)).toEqual({});
    expect(parseUser('{')).toEqual({});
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

  it('the check covers the scripts of the page «Artikel»', () => {
    const names = sources.map((f) => f.replace(/\\/g, '/').split('/').pop());
    expect(names).toEqual(expect.arrayContaining(['app.ts', 'api.ts', 'auth.ts', 'views.ts', 'products-api.ts', 'products-views.ts', 'admin.ts']));
  });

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

    it('E04-REQ-64: navigation «Bestellungen · Artikel · Kennzahlen · Abmelden», «Artikel» current on its pages', async () => {
      Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true });
      const { nav } = await import('../src/scripts/admin/views');
      const node = nav('products', () => {}, () => {}) as unknown as FakeNode;
      expect(node.children.map((c) => c.children[0].data)).toEqual(['Bestellungen', 'Artikel', 'Kennzahlen', 'Abmelden']);
      expect(node.children.map((c) => c.attrs.href)).toEqual(['/admin/', '/admin/artikel', '/admin/kennzahlen', undefined]);
      expect(node.children.map((c) => c.attrs['aria-current'])).toEqual([undefined, 'page', undefined, undefined]);
    });

    it('product status pill: label as a text node, no element from text', async () => {
      Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true });
      const { productPill } = await import('../src/scripts/admin/products-views');
      const pill = productPill('sold-out') as unknown as FakeNode;
      expect(pill.attrs.class).toBe('status-pill product-sold-out');
      expect(pill.children[1]).toEqual({ kind: 'text', data: 'Ausverkauft', attrs: {}, children: [] });
      expect(created.some((n) => n.tag === 'script')).toBe(false);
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
