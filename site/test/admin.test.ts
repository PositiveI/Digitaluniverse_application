// Admin /admin/ (Story 2.3, AD-21, EXPERIENCE «Verwaltung»): routing, list, tiles, detail panel, mail log,
// metrics view, login URLs (PKCE), and the rule «customer text only as text» (no HTML APIs in the scripts).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addressText,
  cancelFacts,
  cancelReasonOptions,
  checkCancel,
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
  checkImageFile,
  DEFAULT_SHIPPING_TEXT,
  parseShipping,
  productText,
  shippingMessages,
  emptyForm,
  formFieldErrors,
  imageSaveBlock,
  imageText,
  replacesFor,
  scaledSize,
  slotPath,
  slotTitle,
  slugFromName,
  slugText,
  type FormImage,
  GROUPS_PATH,
  groupPath,
  NEW_GROUP_PATH,
} from '../src/admin';
import {
  checkGroupForm,
  emptyGroupForm,
  groupDeleteConfirm,
  groupErrorText,
  groupFieldErrors,
  groupFieldId,
  groupFieldLabel,
  groupFormBody,
  groupFormFromGroup,
  groupListSummary,
  groupLogLine,
  groupOptionLabel,
  groupRow,
  groupStatusLabel,
  notEmptyProducts,
  notEmptyText,
  parseGroupOrder,
  sameGroupForm,
  type AdminGroup,
} from '../src/admin-groups';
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
    ['/admin/artikel/neu', { view: 'product-new' }],
    ['/admin/artikel/neu/', { view: 'product-new' }],
    ['/admin/artikel/sup-board-lock/', { view: 'product', slug: 'sup-board-lock' }],
    ['/admin/artikel/SUP_Lock', { view: 'notfound' }],
    ['/admin/artikel/-lock', { view: 'notfound' }],
    ['/admin/artikel/a/b', { view: 'notfound' }],
    // Story 6.3
    ['/admin/windsports/', { view: 'windsports' }],
    ['/admin/windsports', { view: 'windsports' }],
    ['/admin/windsports/x', { view: 'notfound' }],
  ])('%s', (path, route) => {
    expect(parseRoute(path)).toEqual(route);
  });

  it('returns only to admin paths after the login (no open redirect)', () => {
    expect(safeReturnPath('/admin/orders/DU-2027-0001')).toBe('/admin/orders/DU-2027-0001');
    // Story 6.3, E06-REQ-48: back to the page «Windsports» after the login.
    expect(safeReturnPath('/admin/windsports/')).toBe('/admin/windsports/');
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
      // Story 2.6: an order stored before 2.6 has no shipping: «inbegriffen», its stored total (E04-REQ-97/98).
      subtotal: 'CHF 107.00',
      shipping: 'inbegriffen',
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

  it('Storno-Grund: two reasons in this order, no preselection, with what the mail says', () => {
    expect(cancelReasonOptions.map((o) => [o.value, o.label])).toEqual([
      ['unpaid', 'wegen nicht bezahlt'],
      ['customer_request', 'auf Kundenwunsch'],
    ]);
    expect(cancelReasonOptions.every((o) => o.hint.startsWith('Mail: '))).toBe(true);
  });

  it('Storno-Grund: checkCancel requires a reason, the note is optional, normalized and at most 1000 characters', () => {
    expect(checkCancel(undefined, '')).toEqual({ ok: false, field: 'reason', message: 'Wähl einen Grund.' });
    expect(checkCancel('other', 'x')).toMatchObject({ ok: false, field: 'reason' });
    expect(checkCancel('unpaid', '')).toEqual({ ok: true, value: { cancelReason: 'unpaid' } });
    expect(checkCancel('customer_request', '  Danke!\r\nBis bald.  ')).toEqual({ ok: true, value: { cancelReason: 'customer_request', cancelNote: 'Danke!\nBis bald.' } });
    expect(checkCancel('unpaid', 'x'.repeat(1000))).toMatchObject({ ok: true });
    expect(checkCancel('unpaid', 'x'.repeat(1001))).toEqual({ ok: false, field: 'note', message: 'Die Nachricht hat höchstens 1000 Zeichen.' });
  });

  it('Storno-Grund: the detail of a cancelled order names reason and note; without reason «wegen nicht bezahlt»', () => {
    expect(cancelFacts(ordered)).toBeUndefined();
    expect(cancelFacts(cancelled)).toEqual({ reason: 'wegen nicht bezahlt', note: [] });
    expect(cancelFacts({ ...cancelled, cancelReason: 'customer_request', cancelNote: 'Zeile 1\nZeile 2' })).toEqual({ reason: 'auf Kundenwunsch', note: ['Zeile 1', 'Zeile 2'] });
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
    shipping: 500,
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
      shipping: 'CHF 5.00',
      status: 'visible',
      statusLabel: 'Verfügbar',
      check: '3D-Darstellung statt Foto',
      changed: '24.12. 21:14',
      hidden: false,
    });
    expect(productRow(product({ status: 'hidden', price: null, images: [] }), 0)).toMatchObject({ price: '–', statusLabel: 'Ausgeblendet', hidden: true });
    expect(productRow(product({ images: [] }), 0).thumb).toBeUndefined();
    // Story 2.6 «Liste mit Versand»: the shipping column, «–» without.
    expect(productRow(product({ shipping: 800 }), 0).shipping).toBe('CHF 8.00');
    expect(productRow(product({ status: 'hidden', shipping: null }), 0).shipping).toBe('–');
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
  it('form ↔ PUT body: whole form without slug/order, stored images by id with alt and rendering', () => {
    const p = product();
    const form = formFromProduct(p);
    expect(form).toEqual({
      status: 'visible',
      price: '39.00',
      shipping: '5.00',
      slug: 'sup-board-lock',
      name: { de: 'SUP Board Lock', en: 'SUP Board Lock' },
      short: { de: 'Ein Schloss für dein SUP-Board.', en: 'A lock for your SUP board.' },
      description: { de: 'Erster Absatz.\n\nZweiter Absatz.', en: 'First paragraph.' },
      images: [
        { kind: 'stored', key: '01JFA00000000000000000000A', id: '01JFA00000000000000000000A', ext: 'png', width: 700, height: 525, alt: { de: 'Schloss', en: 'Lock' }, rendering: true },
        { kind: 'stored', key: '01JFA00000000000000000000B', id: '01JFA00000000000000000000B', ext: 'webp', width: 700, height: 525, alt: { de: 'Am Board', en: 'On the board' }, rendering: false },
      ],
      groups: [],
    });
    const images = [
      { ...form.images[0], rendering: false },
      { ...form.images[1], rendering: true },
    ];
    const body = formBody({ ...form, images, name: { de: ' Lock ', en: 'Lock' } }, p, 4250, 800);
    expect(Object.keys(body).sort()).toEqual(['description', 'groups', 'images', 'name', 'price', 'shipping', 'short', 'status']);
    expect(body.shipping).toBe(800);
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
    expect(sameForm(form, { ...form, images: form.images.map((i) => ({ ...i, rendering: false })) })).toBe(false);
    expect(sameForm(form, { ...form, images: [...form.images].reverse() })).toBe(false);
    expect(sameForm(form, { ...form, images: [{ ...form.images[0], alt: { de: ' Schloss ', en: 'Lock' } }, form.images[1]] })).toBe(true);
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
      'f-img-1-alt-de',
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
    expect(leaveText('/admin/windsports/')).toBe('Wenn du jetzt zu «Windsports» wechselst, gehen sie verloren.');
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
    const stored = product().images;
    expect(parseProductDraft(text, 'sup-board-lock', 3, stored)).toEqual(form);
    expect(parseProductDraft(text, 'sup-board-lock', 4, stored)).toBeUndefined();
    expect(parseProductDraft(text, 'other', 3, stored)).toBeUndefined();
    expect(parseProductDraft(text, 'sup-board-lock', 3, [stored[1]])).toBeUndefined();
    expect(parseProductDraft('{', 'sup-board-lock', 3, stored)).toBeUndefined();
    expect(parseProductDraft(null, 'sup-board-lock', 3, stored)).toBeUndefined();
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

// ---------------------------------------------------------------------------------------------------------
// Story 2.5: create, image slots, file checks

const png = (width: number, height: number) => {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
};
const jpeg = (width: number, height: number) => new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, height >> 8, height & 255, width >> 8, width & 255, 3]);

describe('Artikel anlegen (Story 2.5)', () => {
  it('proposes the address from the German name (ä→ae, ö→oe, ü→ue, ß→ss, accents dropped, at most 60)', () => {
    expect(slugFromName('Action Cam Hardcase')).toBe('action-cam-hardcase');
    expect(slugFromName('  Grösse & Füsse: Öse für Straßen-Räder ')).toBe('groesse-fuesse-oese-fuer-strassen-raeder');
    expect(slugFromName('Crème brûlée – Édition №1')).toBe('creme-brulee-edition-1');
    expect(slugFromName('---')).toBe('');
    const long = slugFromName(`${'a'.repeat(59)} bcd`);
    expect(long).toBe('a'.repeat(59));
    expect(long.length).toBeLessThanOrEqual(60);
  });

  it('new form: hidden, empty; POST body with slug, status hidden and no images; address errors by kind', () => {
    const form = { ...emptyForm(), slug: 'action-cam-hardcase', name: { de: 'Action Cam Hardcase', en: 'Action cam hard case' }, short: { de: 'Koffer.', en: 'Case.' } };
    expect(emptyForm().status).toBe('hidden');
    expect(formBody(form, undefined, null, 500)).toEqual({
      slug: 'action-cam-hardcase',
      status: 'hidden',
      price: null,
      shipping: 500,
      name: { de: 'Action Cam Hardcase', en: 'Action cam hard case' },
      short: { de: 'Koffer.', en: 'Case.' },
      description: { de: [], en: [] },
      groups: [],
      images: [],
    });
    expect(checkForm(form).ok).toBe(true);
    const message = (slug: string) => {
      const check = checkForm({ ...form, slug });
      return check.ok ? '' : check.errors.find((e) => e.path === 'slug')?.message;
    };
    expect(message('Action Cam')).toBe(slugText.format);
    expect(message('')).toBe(slugText.format);
    expect(message('checkout')).toBe('Diese Adresse braucht der Shop für eine eigene Seite. Wähl eine andere.');
    expect(message('artikel')).toBe(slugText.reserved);
    expect(message('neu')).toBe(slugText.reserved);
    expect(slugText.taken('SUP Board Lock')).toBe('Diese Adresse hat schon «SUP Board Lock». Wähl eine andere.');
    expect(slugText.taken()).toBe('Diese Adresse ist schon vergeben. Wähl eine andere.');
    expect(fieldId('slug')).toBe('f-slug');
  });
});

describe('Bildplätze (Story 2.5, Flow 7)', () => {
  const stored = product().images;
  const slot = (fields: Partial<FormImage>): FormImage => ({ kind: 'new', key: 'k', alt: { de: '', en: '' }, rendering: false, ...fields });

  it('checks a chosen file by its bytes, type and ending; at most 10 MB', () => {
    expect(checkImageFile({ name: 'foto.png', type: 'image/png', size: 2_000_000 }, png(4000, 3000))).toEqual({ ok: true, type: 'image/png', width: 4000, height: 3000 });
    expect(checkImageFile({ name: 'foto.JPG', type: 'image/jpeg', size: 1000 }, jpeg(800, 600))).toEqual({ ok: true, type: 'image/jpeg', width: 800, height: 600 });
    expect(checkImageFile({ name: 'scan.pdf', type: 'application/pdf', size: 1000 }, new TextEncoder().encode('%PDF-1.7'))).toEqual({ ok: false, message: imageText.format });
    expect(checkImageFile({ name: 'foto.jpg', type: 'image/jpeg', size: 1000 }, png(10, 10))).toEqual({ ok: false, message: imageText.format });
    expect(checkImageFile({ name: 'foto.webp', type: '', size: 1000 }, png(10, 10))).toEqual({ ok: false, message: imageText.format });
    expect(checkImageFile({ name: 'foto.png', type: 'image/png', size: 14 * 1024 * 1024 }, png(10, 10))).toEqual({
      ok: false,
      message: 'Das Bild ist 14 MB gross. Erlaubt sind höchstens 10 MB.',
    });
  });

  it('variant sizes: long edge 1400 (l) and 640 (s), aspect kept, never enlarged', () => {
    expect(scaledSize(4000, 3000, 1400)).toEqual({ width: 1400, height: 1050 });
    expect(scaledSize(4000, 3000, 640)).toEqual({ width: 640, height: 480 });
    expect(scaledSize(3000, 4000, 1400)).toEqual({ width: 1050, height: 1400 });
    expect(scaledSize(800, 600, 1400)).toEqual({ width: 800, height: 600 });
  });

  it('texts of the slots (EXPERIENCE «Fehlertexte Artikel», «Zustände Artikel»)', () => {
    expect(imageText.tooMany(2)).toBe('Es haben nur 3 Bilder Platz. 2 Dateien habe ich nicht übernommen.');
    expect(imageText.tooMany(1)).toBe('Es haben nur 3 Bilder Platz. 1 Datei habe ich nicht übernommen.');
    expect(imageText.small(800)).toBe('Das Bild ist nur 800 px breit und wirkt auf grossen Bildschirmen unscharf.');
    expect(imageText.uploading(45.2)).toBe('Wird hochgeladen … 45 %');
    expect(imageText.failed('foto.jpg')).toBe('foto.jpg kam nicht an. Prüf die Verbindung und versuch es nochmals.');
    expect(imageText.moved(0)).toBe('Bild ist jetzt Bild 1, Hauptbild.');
    expect(slotTitle(0)).toBe('Bild 1 · Hauptbild');
    expect(slotTitle(2)).toBe('Bild 3 · optional');
    expect(imageText.refused('too_many_images')).toContain('3 Bilder');
  });

  it('saving waits for uploads and failed slots, with the reason', () => {
    const form = formFromProduct(product());
    expect(imageSaveBlock(form)).toBe('');
    expect(imageSaveBlock({ ...form, images: [...form.images, slot({ kind: 'uploading' })] })).toBe('Speichern geht, sobald Bild 3 hochgeladen ist.');
    expect(imageSaveBlock({ ...form, images: [slot({ kind: 'failed' }), ...form.images] })).toBe('Speichern geht, sobald Bild 1 hochgeladen oder entfernt ist.');
  });

  it('new image in the PUT body without rendering; lost uploads are not sent; API paths map to slots', () => {
    const p = product();
    const form = formFromProduct(p);
    const added = slot({ id: '01JNEWS0000000000000000000', ext: 'webp', width: 1400, height: 1050, alt: { de: 'Koffer', en: 'Case' }, rendering: true });
    const next = { ...form, images: [{ kind: 'lost', key: 'lost-0', alt: { de: '', en: '' }, rendering: false } as FormImage, form.images[1], added] };
    const body = formBody(next, p, 3900, 500);
    expect(body.images).toEqual([
      { id: '01JFA00000000000000000000B', ext: 'webp', width: 700, height: 525, alt: { de: 'Am Board', en: 'On the board' } },
      { id: '01JNEWS0000000000000000000', ext: 'webp', width: 1400, height: 1050, alt: { de: 'Koffer', en: 'Case' } },
    ]);
    expect(checkForm(next, p).ok).toBe(true);
    expect(slotPath(next, 'images[1].alt.de')).toBe('images[2].alt.de');
    expect(formFieldErrors(next, ['images[1]'], 'invalid_image').map((e) => [e.path, e.message])).toEqual([
      ['images[2]', 'Bild 3 ist nicht vollständig angekommen. Entferne es und lade es nochmals hoch.'],
    ]);
    const missingAlt = checkForm({ ...next, images: [form.images[1], { ...added, alt: { de: 'Koffer', en: ' ' } }] }, p);
    expect(missingAlt.ok ? [] : missingAlt.errors.map((e) => [e.path, e.message])).toEqual([['images[1].alt.en', 'Beschreib Bild 2 auf Englisch.']]);
  });

  it('listed needs an image and a description (Story 2.5); hidden does not', () => {
    const p = product();
    const bare = { ...formFromProduct(p), images: [], description: { de: '', en: 'x' } };
    const check = checkForm(bare, p);
    expect(check.ok ? [] : check.errors.map((e) => [e.path, e.message])).toEqual([
      ['description.de', 'Gib mindestens einen Absatz auf Deutsch ein.'],
      ['images', 'Ein Artikel im Shop braucht mindestens ein Bild.'],
    ]);
    expect(checkForm({ ...bare, status: 'hidden' }, p).ok).toBe(true);
  });

  it('an upload with 3 saved images replaces the slot\'s image or one removed in the form', () => {
    const three = product({ images: [...stored, { ...stored[1], id: '01JFA00000000000000000000C' }] });
    const form = formFromProduct(three);
    expect(replacesFor(form, three, form.images[0])).toBe('01JFA00000000000000000000A');
    expect(replacesFor(form, three, slot({ kind: 'uploading', replaces: '01JFA00000000000000000000C' }))).toBe('01JFA00000000000000000000C');
    const removed = { ...form, images: [form.images[0], form.images[2]] };
    expect(replacesFor(removed, three, slot({ kind: 'uploading' }))).toBe('01JFA00000000000000000000B');
    expect(replacesFor(form, three, slot({ kind: 'uploading' }))).toBeUndefined();
  });

  it('a draft over a new login: stored images back with their alt texts, unsaved uploads as empty slots', () => {
    const p = product();
    const form = formFromProduct(p);
    const withUpload = { ...form, images: [form.images[0], slot({ id: '01JNEWS0000000000000000000', ext: 'webp', width: 10, height: 10, alt: { de: 'Neu', en: 'New' } })] };
    const back = parseProductDraft(draftText('sup-board-lock', 3, withUpload), 'sup-board-lock', 3, p.images);
    expect(back?.images.map((i) => [i.kind, i.alt.de])).toEqual([
      ['stored', 'Schloss'],
      ['lost', 'Neu'],
    ]);
    const fresh = parseProductDraft(draftText('neu', 0, { ...emptyForm(), slug: 'x', name: { de: 'X', en: '' } }), 'neu', 0, []);
    expect(fresh?.slug).toBe('x');
  });
});

describe('AD-21: customer text only as text', () => {
  const dir = fileURLToPath(new URL('../src/scripts/admin/', import.meta.url));
  const sources = [
    ...readdirSync(dir).map((f) => join(dir, f)),
    fileURLToPath(new URL('../src/admin.ts', import.meta.url)),
    fileURLToPath(new URL('../src/admin-groups.ts', import.meta.url)),
    fileURLToPath(new URL('../src/pages/admin/index.astro', import.meta.url)),
    fileURLToPath(new URL('../src/components/admin/AdminShell.astro', import.meta.url)),
  ];

  it('the check covers the scripts of the page «Artikel»', () => {
    const names = sources.map((f) => f.replace(/\\/g, '/').split('/').pop());
    expect(names).toEqual(expect.arrayContaining(['app.ts', 'api.ts', 'auth.ts', 'views.ts', 'products-api.ts', 'products-views.ts', 'image-resize.ts', 'windsports-views.ts', 'admin.ts', 'admin-groups.ts', 'groups-api.ts', 'groups-views.ts']));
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

    it('E04-REQ-64, Story 6.3, Artikelgruppen: navigation «Bestellungen · Artikel · Gruppen · Kennzahlen · Windsports · Abmelden», «Artikel» current on its pages', async () => {
      Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true });
      const { nav } = await import('../src/scripts/admin/views');
      const node = nav('products', () => {}, () => {}) as unknown as FakeNode;
      expect(node.children.map((c) => c.children[0].data)).toEqual(['Bestellungen', 'Artikel', 'Gruppen', 'Kennzahlen', 'Windsports', 'Abmelden']);
      expect(node.children.map((c) => c.attrs.href)).toEqual(['/admin/', '/admin/artikel', '/admin/gruppen', '/admin/kennzahlen', '/admin/windsports/', undefined]);
      expect(node.children.map((c) => c.attrs['aria-current'])).toEqual([undefined, 'page', undefined, undefined, undefined, undefined]);
      const windsports = nav('windsports', () => {}, () => {}) as unknown as FakeNode;
      expect(windsports.children.map((c) => c.attrs['aria-current'])).toEqual([undefined, undefined, undefined, undefined, 'page', undefined]);
      const groups = nav('groups', () => {}, () => {}) as unknown as FakeNode;
      expect(groups.children.map((c) => c.attrs['aria-current'])).toEqual([undefined, undefined, 'page', undefined, undefined, undefined]);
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

    const textsOf = (n: FakeNode): string[] => (n.kind === 'text' ? [n.data!] : n.children.flatMap(textsOf));

    it('Storno-Grund: the confirmation form has two radios without preselection, the button disabled, a note of max. 1000', async () => {
      Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true });
      const { cancelForm, el } = await import('../src/scripts/admin/views');
      const yes = el('button', {}, 'Ja, stornieren') as unknown as FakeNode & HTMLElement;
      const form = cancelForm(yes);
      expect(yes.attrs.disabled).toBe('');
      const radios = created.filter((n) => n.tag === 'input' && n.attrs.type === 'radio');
      expect(radios.map((r) => r.attrs.value)).toEqual(['unpaid', 'customer_request']);
      expect(radios.every((r) => r.attrs.name === 'cancelReason' && r.attrs.checked === undefined)).toBe(true);
      const note = created.find((n) => n.tag === 'textarea');
      expect(note?.attrs).toMatchObject({ name: 'cancelNote', maxlength: '1000' });
      const texts = textsOf(form.node as unknown as FakeNode);
      expect(texts).toEqual(expect.arrayContaining(['Grund', 'wegen nicht bezahlt', 'auf Kundenwunsch', 'Nachricht an den Käufer', '(optional)']));
      expect(texts.some((t) => t.includes('Mail «storniert»'))).toBe(true);
    });

    it('Storno-Grund: the detail of a cancelled order shows reason and note as text, never as markup', async () => {
      Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true });
      const { detailView } = await import('../src/scripts/admin/views');
      const noop = async () => {};
      const handlers = { navigate: () => {}, setStatus: noop, setFlag: noop, resend: noop, copy: () => {}, normalizeTracking: () => ({ ok: true as const }) };
      const evil = { ...cancelled, cancelReason: 'customer_request' as const, cancelNote: '<script>alert(1)</script>\nZeile 2' };
      const node = detailView(evil, now, handlers) as unknown as FakeNode;
      const texts = textsOf(node);
      expect(texts).toEqual(expect.arrayContaining(['Grund', 'auf Kundenwunsch', 'Nachricht an den Käufer', '<script>alert(1)</script>', 'Zeile 2']));
      expect(created.some((n) => n.tag === 'script')).toBe(false);
      created.length = 0;
      expect(textsOf(detailView(cancelled, now, handlers) as unknown as FakeNode)).toContain('wegen nicht bezahlt');
    });
  });
});

// ---------------------------------------------------------------------------------------------------------
// Story 2.6 «Versand pro Bestellung»

describe('Story 2.6: orders with shipping (E04-REQ-101)', () => {
  // 2 × A (3900) + 1 × B (2400), shipping 800: 10200 + 800 = 11000.
  const withShipping = order({
    orderNumber: 'DU-2027-0009',
    items: [
      { slug: 'a', name: { de: 'Teil A', en: 'Part A' }, unitPrice: 3900, quantity: 2, lineTotal: 7800 },
      { slug: 'b', name: { de: 'Teil B', en: 'Part B' }, unitPrice: 2400, quantity: 1, lineTotal: 2400 },
    ],
    shipping: 800,
    total: 11000,
  });

  it('Twint prüfen, Liste mit Total: list 110.00; detail subtotal / shipping / total; check hint names 110.00', () => {
    expect(listRow(withShipping, now).total).toBe('CHF 110.00');
    expect(orderFacts(withShipping)).toMatchObject({ subtotal: 'CHF 102.00', shipping: 'CHF 8.00', total: 'CHF 110.00' });
    expect(nextStepPanel(withShipping, now).hints).toEqual(['Prüf in Twint: CHF 110.00 mit Mitteilung DU-2027-0009.']);
  });

  it('E04-REQ-97/98: an order without shipping shows «inbegriffen» and its stored total', () => {
    const old = order({ orderNumber: 'DU-2027-0010', items: [withShipping.items[0]], total: 3900 });
    expect(orderFacts({ ...old, items: [{ ...old.items[0], quantity: 1, lineTotal: 3900 }] })).toMatchObject({ shipping: 'inbegriffen', total: 'CHF 39.00' });
    expect(listRow(old, now).total).toBe('CHF 39.00');
  });
});

describe('Story 2.6: shipping of a product in the editor', () => {
  it('parseShipping like the price: «5», «8.5», «8,50», «CHF 8.50», «0»; empty → null; format and maximum', () => {
    expect(parseShipping('5')).toEqual({ ok: true, value: 500 });
    expect(parseShipping('8.5')).toEqual({ ok: true, value: 850 });
    expect(parseShipping('8,50')).toEqual({ ok: true, value: 850 });
    expect(parseShipping(' CHF 8.50 ')).toEqual({ ok: true, value: 850 });
    expect(parseShipping('0')).toEqual({ ok: true, value: 0 });
    expect(parseShipping('')).toEqual({ ok: true, value: null });
    expect(parseShipping("10'000.00")).toEqual({ ok: true, value: 1_000_000 });
    expect(parseShipping('10000.01')).toEqual({ ok: false, message: shippingMessages.max });
    for (const bad of ['-1', '5.555', 'fünf', '5.-']) expect(parseShipping(bad)).toEqual({ ok: false, message: shippingMessages.format });
  });

  it('E04-REQ-107: a new product starts with shipping 5.00; the POST body sends 500', () => {
    expect(emptyForm().shipping).toBe('5.00');
    expect(DEFAULT_SHIPPING_TEXT).toBe('5.00');
    const form = { ...emptyForm(), slug: 'test-halter', name: { de: 'Halter', en: 'Holder' }, short: { de: 'Hält.', en: 'Holds.' } };
    const check = checkForm(form);
    expect(check.ok).toBe(true);
    expect(check.body.shipping).toBe(500);
  });

  it('form of a stored product: its shipping; a record without shipping (before the migration) shows 5.00; changes count', () => {
    expect(formFromProduct(product({ shipping: 800 })).shipping).toBe('8.00');
    const { shipping: _, ...old } = product();
    expect(formFromProduct(old as StoredProduct).shipping).toBe('5.00');
    const form = formFromProduct(product());
    expect(sameForm(form, { ...form, shipping: '5' })).toBe(true);
    expect(sameForm(form, { ...form, shipping: '8' })).toBe(false);
    expect(checkForm({ ...form, shipping: '8' }, product()).body.shipping).toBe(800);
  });

  it('E04-REQ-103: the price hint says the price is without shipping; the field has a hint on the rule', () => {
    expect(productText.priceHint).toBe('Ohne Versand. Leer lassen, wenn der Preis noch fehlt.');
    expect(productText.shippingHint).toBe('Pro Bestellung zählt der höchste Versandbetrag der bestellten Artikel einmal.');
    expect(productText.columns).toContain('Versand');
  });

  it('Fehler am Feld: errors sit at «Versand» (f-shipping): format, maximum, listed without shipping', () => {
    expect(fieldId('shipping')).toBe('f-shipping');
    const form = formFromProduct(product());
    const format = checkForm({ ...form, shipping: 'fünf' }, product());
    expect(!format.ok && format.errors).toEqual([{ path: 'shipping', kind: 'invalid_product', label: 'Versand', message: shippingMessages.format }]);
    const missing = checkForm({ ...form, shipping: '' }, product());
    expect(!missing.ok && missing.errors).toEqual([{ path: 'shipping', kind: 'product_not_listable', label: 'Versand', message: 'Braucht einen Versandbetrag.' }]);
    expect(checkForm({ ...form, status: 'hidden', shipping: '' }, product()).ok).toBe(true);
    // The API's answers name the same field and texts.
    expect(fieldErrors(['shipping'], 'product_not_listable', { shipping: null })[0]).toMatchObject({ label: 'Versand', message: 'Braucht einen Versandbetrag.' });
    expect(fieldErrors(['shipping'], 'invalid_product', { shipping: 1_000_001 })[0].message).toBe(shippingMessages.max);
    expect(fieldErrors(['shipping'], 'invalid_product', { shipping: 5.5 as number })[0].message).toBe(shippingMessages.format);
  });

  it('a kept draft without the field gets the shipping of the product, or 5.00 for a new one; the check line names a missing shipping', () => {
    const p = product({ shipping: 800 });
    const form = formFromProduct(p);
    const { shipping: _, ...oldForm } = form;
    const text = draftText(p.slug, p.version, oldForm as typeof form);
    expect(parseProductDraft(text, p.slug, p.version, p.images, '8.00')?.shipping).toBe('8.00');
    expect(parseProductDraft(draftText('neu', 0, { ...emptyForm(), shipping: undefined } as unknown as typeof form), 'neu', 0, [])?.shipping).toBe('5.00');
    expect(parseProductDraft(draftText(p.slug, p.version, { ...form, shipping: '9' }), p.slug, p.version, p.images, '8.00')?.shipping).toBe('9');
    expect(checkLine(product({ shipping: null, images: [product().images[1]] }))).toBe('Kein Versand');
  });

  it('the change log names «Versand»', () => {
    const me = { username: 'op', email: 'op@x.ch' };
    expect(logLine({ at: '2027-01-08T08:14:00Z', action: 'update', by: 'seed', fromVersion: 1, toVersion: 2, changed: ['shipping'] }, me).what).toBe('Geändert: Versand · Version 1 → 2');
  });
});

// ---------------------------------------------------------------------------------------------------------
// Artikelgruppen: page «Gruppen» and the group checkboxes of the product editor.

function adminGroup(fields: Partial<AdminGroup> = {}): AdminGroup {
  return {
    slug: 'camping',
    order: 10,
    status: 'visible',
    name: { de: 'Camping', en: 'Camping' },
    short: { de: 'Für draussen.', en: 'For outside.' },
    description: { de: ['Erster Absatz.'], en: ['First paragraph.'] },
    seoTitle: { de: '', en: '' },
    seoDescription: { de: '', en: '' },
    image: null,
    version: 2,
    createdAt: '2027-01-01T09:00:00Z',
    updatedAt: '2027-01-02T09:00:00Z',
    updatedBy: 'seed',
    productCount: 2,
    ...fields,
  };
}

describe('Artikelgruppen: routing and navigation', () => {
  it('/admin/gruppen, /admin/gruppen/neu and /admin/gruppen/<slug>', () => {
    expect(parseRoute('/admin/gruppen')).toEqual({ view: 'groups' });
    expect(parseRoute('/admin/gruppen/')).toEqual({ view: 'groups' });
    expect(parseRoute('/admin/gruppen/neu')).toEqual({ view: 'group-new' });
    expect(parseRoute('/admin/gruppen/camping')).toEqual({ view: 'group', slug: 'camping' });
    expect(parseRoute('/admin/gruppen/Bad Slug')).toEqual({ view: 'notfound' });
    expect(groupPath('camping')).toBe('/admin/gruppen/camping');
    expect(NEW_GROUP_PATH).toBe('/admin/gruppen/neu');
    expect(GROUPS_PATH).toBe('/admin/gruppen');
    expect(safeReturnPath('/admin/gruppen/camping')).toBe('/admin/gruppen/camping');
    expect(leaveText('/admin/gruppen')).toBe('Wenn du jetzt zu «Gruppen» wechselst, gehen sie verloren.');
  });
});

describe('Artikelgruppen: group form', () => {
  it('form ↔ PUT body: texts trimmed, paragraphs split, order as number, image with alt; no slug', () => {
    const g = adminGroup({ image: { id: '01JFA00000000000000000000A', ext: 'webp', width: 1400, height: 900, alt: { de: 'Zelt', en: 'Tent' } } });
    const form = groupFormFromGroup(g);
    expect(form).toMatchObject({ status: 'visible', order: '10', slug: 'camping', description: { de: 'Erster Absatz.', en: 'First paragraph.' }, image: { kind: 'stored', id: '01JFA00000000000000000000A' } });
    const body = groupFormBody({ ...form, order: ' 5 ', name: { de: ' Zelten ', en: 'Camping' }, description: { de: 'A\n\nB', en: '' } }, g);
    expect(body).toEqual({
      order: 5,
      status: 'visible',
      name: { de: 'Zelten', en: 'Camping' },
      short: { de: 'Für draussen.', en: 'For outside.' },
      description: { de: ['A', 'B'], en: [] },
      seoTitle: { de: '', en: '' },
      seoDescription: { de: '', en: '' },
      image: { id: '01JFA00000000000000000000A', ext: 'webp', width: 1400, height: 900, alt: { de: 'Zelt', en: 'Tent' } },
    });
    expect(checkGroupForm(form, g)).toMatchObject({ ok: true });
    expect(sameGroupForm(form, { ...form, name: { de: ' Camping ', en: 'Camping' } })).toBe(true);
    expect(sameGroupForm(form, { ...form, status: 'hidden' })).toBe(false);
    expect(sameGroupForm(form, { ...form, image: null })).toBe(false);
  });

  it('new group: POST body with slug, without image; empty order = at the end', () => {
    const form = { ...emptyGroupForm(), slug: 'discgolf', name: { de: 'Discgolf', en: 'Disc golf' }, short: { de: 'Scheiben.', en: 'Discs.' } };
    expect(emptyGroupForm().status).toBe('visible');
    const body = groupFormBody(form, undefined);
    expect(body.slug).toBe('discgolf');
    expect('image' in body).toBe(false);
    expect('order' in body).toBe(false);
    expect(checkGroupForm(form).ok).toBe(true);
  });

  it('errors name the field in German, with the same rules as the API', () => {
    const form = { ...emptyGroupForm(), slug: 'kasse', order: 'zehn', name: { de: '', en: 'x' }, short: { de: 'k', en: 'k' }, seoTitle: { de: 'x'.repeat(71), en: '' } };
    const check = checkGroupForm(form);
    expect(check.ok).toBe(false);
    if (check.ok) return;
    const byPath = Object.fromEntries(check.errors.map((e) => [e.path, e]));
    expect(byPath.order).toMatchObject({ label: 'Reihenfolge', message: 'Gib eine ganze Zahl von 0 bis 100000 ein oder lass das Feld leer.' });
    expect(byPath['name.de']).toMatchObject({ label: 'Name Deutsch', message: 'Gib den Namen auf Deutsch ein.' });
    expect(byPath['seoTitle.de']).toMatchObject({ label: 'SEO-Titel Deutsch', message: 'SEO-Titel ist 71 Zeichen lang. Erlaubt sind 70.' });
    expect(byPath.slug).toMatchObject({ label: 'Adresse im Shop', message: slugText.reserved });
    expect(groupFieldId('seoDescription.en')).toBe('g-seoDescription-en');
    expect(groupFieldId('image.alt.de')).toBe('g-alt-de');
    expect(groupFieldLabel('image.alt.en')).toBe('Bildbeschreibung Englisch');
    expect(parseGroupOrder('')).toEqual({ ok: true });
    expect(parseGroupOrder('100001')).toEqual({ ok: false });
  });

  it('API codes: slug_taken and group_exists at the address, groups_full as notice; PLATZHALTER on www', () => {
    expect(groupErrorText('slug_taken')).toMatchObject({ field: 'slug', message: expect.stringContaining('Artikel') });
    expect(groupErrorText('group_exists')).toMatchObject({ field: 'slug' });
    expect(groupErrorText('groups_full')?.message).toBe('Der Shop hat schon 30 Gruppen. Lösche zuerst eine, bevor du eine neue anlegst.');
    expect(groupErrorText('version_conflict')).toBeUndefined();
    expect(groupFieldErrors(['short.de'], 'group_not_listable')[0].message).toContain('PLATZHALTER');
  });

  it('group_not_empty: a clear message naming the products', () => {
    const products = notEmptyProducts([{ slug: 'sup-board-lock', name: 'SUP Board Lock' }, { slug: 'x' }, 'y']);
    expect(products).toEqual([{ slug: 'sup-board-lock', name: 'SUP Board Lock' }]);
    expect(notEmptyText(products)).toEqual({
      title: 'Die Gruppe ist nicht leer.',
      text: 'Sie enthält noch 1 Artikel: «SUP Board Lock». Nimm die Gruppe zuerst bei diesen Artikeln heraus (Artikel bearbeiten, Häkchen bei der Gruppe entfernen) oder stell sie auf «Verborgen».',
    });
    expect(notEmptyProducts(undefined)).toEqual([]);
    expect(groupDeleteConfirm(adminGroup()).title).toBe('«Camping» löschen?');
  });

  it('list row, summary, status labels and change log', () => {
    const row = groupRow(adminGroup({ status: 'hidden', productCount: 1, image: { id: '01JFA00000000000000000000A', ext: 'jpg', width: 10, height: 10, alt: { de: 'a', en: 'b' } } }));
    expect(row).toMatchObject({ href: '/admin/gruppen/camping', products: '1 Artikel', statusLabel: 'Verborgen', hidden: true, thumb: '/data/shop/img/camping/01JFA00000000000000000000A-s.jpg' });
    expect(groupStatusLabel).toEqual({ visible: 'Sichtbar', hidden: 'Verborgen' });
    expect(groupListSummary([adminGroup(), adminGroup({ status: 'hidden' })])).toMatch(/^2 Gruppen · 1 sichtbar · 1 verborgen\./);
    const me = { username: 'op', email: 'op@x.ch' };
    expect(groupLogLine({ at: '2027-01-08T08:14:00Z', action: 'update', by: 'op', fromVersion: 1, toVersion: 2, changed: ['seoTitle', 'image', 'name'] }, me)).toMatchObject({
      who: 'op@x.ch',
      what: 'Geändert: SEO-Titel, Bild, Name · Version 1 → 2',
    });
    expect(groupOptionLabel(adminGroup({ status: 'hidden' }), productText.groupHidden)).toBe('Camping (verborgen)');
  });
});

describe('Artikelgruppen: groups in the product editor', () => {
  it('the form carries the groups sorted; the body sends them; a change makes the form dirty', () => {
    const p = product({ groups: ['outdoor', 'camping'] });
    const form = formFromProduct(p);
    expect(form.groups).toEqual(['camping', 'outdoor']);
    expect(formBody(form, p, 3900, 500).groups).toEqual(['camping', 'outdoor']);
    expect(sameForm(form, { ...form, groups: ['outdoor', 'camping'] })).toBe(true);
    expect(sameForm(form, { ...form, groups: ['camping'] })).toBe(false);
    expect(formFromProduct(product()).groups).toEqual([]);
    expect(checkForm({ ...form, groups: ['Nope'] }, p)).toMatchObject({ ok: false, errors: [{ path: 'groups', label: 'Gruppen' }] });
    expect(fieldId('groups')).toBe('f-groups');
    expect(fieldErrors(['groups'], 'invalid_product')[0].message).toBe('Eine gewählte Gruppe gibt es nicht mehr. Lade den Artikel neu.');
    expect(slugText.takenByGroup).toBe('Diese Adresse hat schon eine Gruppe. Wähl eine andere.');
    expect(logLine({ at: '2027-01-08T08:14:00Z', action: 'update', by: 'seed', changed: ['groups'] }, {}).what).toBe('Geändert: Gruppen');
  });

  it('a kept draft keeps its groups; a draft from before the checkboxes gets the product groups', () => {
    const p = product({ groups: ['outdoor'] });
    const form = formFromProduct(p);
    expect(parseProductDraft(draftText(p.slug, p.version, { ...form, groups: ['camping'] }), p.slug, p.version, p.images, '5.00', ['outdoor'])?.groups).toEqual(['camping']);
    const { groups: _g, ...old } = form;
    expect(parseProductDraft(draftText(p.slug, p.version, old as typeof form), p.slug, p.version, p.images, '5.00', ['outdoor'])?.groups).toEqual(['outdoor']);
    expect(parseProductDraft(draftText(p.slug, p.version, { ...form, groups: ['<b>'] }), p.slug, p.version, p.images)).toBeUndefined();
  });
});

describe('Artikelgruppen: list page with a minimal DOM (AD-21)', () => {
  interface Node0 {
    kind: 'element' | 'text';
    tag?: string;
    data?: string;
    attrs: Record<string, string>;
    children: Node0[];
  }
  const created: Node0[] = [];
  const fakeDocument = {
    createElement(tag: string) {
      const node: Node0 & Record<string, unknown> = {
        kind: 'element',
        tag,
        attrs: {},
        children: [],
        setAttribute(name: string, value: string) {
          node.attrs[name] = value;
        },
        addEventListener() {},
        append(...nodes: Node0[]) {
          node.children.push(...nodes);
        },
      };
      created.push(node);
      return node;
    },
    createTextNode(data: string): Node0 {
      return { kind: 'text', data, attrs: {}, children: [] };
    },
  };
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'document');
    created.length = 0;
  });

  it('group names with markup stay text; rows link to the editor; the product count shows', async () => {
    Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true });
    const { groupListPage } = await import('../src/scripts/admin/groups-views');
    const evil = adminGroup({ slug: 'evil', name: { de: '<img src=x onerror=alert(1)>', en: '<script>x</script>' } });
    groupListPage({ navigate: () => {}, me: {} }, { groups: [evil, adminGroup({ status: 'hidden', productCount: 0 })], revision: 3, publishedRevision: 3, deleted: [{ slug: 'old', by: 'seed', at: '2027-01-01T09:00:00Z' }] });
    expect(created.some((n) => n.tag === 'script')).toBe(false);
    expect(created.filter((n) => n.tag === 'img')).toHaveLength(0);
    const texts: string[] = [];
    const walk = (n: Node0) => (n.kind === 'text' ? texts.push(n.data!) : n.children.forEach(walk));
    created.forEach(walk);
    expect(texts).toContain('<img src=x onerror=alert(1)>');
    expect(texts).toEqual(expect.arrayContaining(['2 Artikel', '0 Artikel', 'Verborgen', '+ Gruppe anlegen']));
    expect(created.filter((n) => n.tag === 'a').map((n) => n.attrs.href)).toEqual(expect.arrayContaining(['/admin/gruppen/neu', '/admin/gruppen/evil', '/admin/gruppen/camping']));
    expect(texts.some((t) => t.startsWith('old · gelöscht'))).toBe(true);
  });
});
