// Admin /admin/ (Story 2.3, AD-21, EXPERIENCE «Verwaltung», mockup verwaltung.html): German texts and the
// pure view logic of list, detail and metrics. No DOM here: site/src/scripts/admin/ builds the page from
// these values with textContent only. Rules for deadlines and metrics come from shared/src/metrics.ts.
// Story 2.6: orders show subtotal, shipping (amount, or «inbegriffen» for orders stored before 2.6) and the total
// incl. shipping; products get the field «Versand» next to the price (Rappen, default CHF 5.00).
// Story 6.3: the page «Windsports» (/admin/windsports/) with counts per month, breakdowns and the world map
// from the report of GET /api/admin/windsports (windsportsView below); numbers and keys only, never an id.
import { addZurichDays, formatDateTime, formatDayMonth, formatWeekdayDayMonth, PAYMENT_DAYS, SHIPPING_DAYS, zurichDate } from '../../shared/src/dates.ts';
import { computeMetrics, dueLine, formatRate, monthName, OKR2_TARGETS, waitingDays, type DueLine, type Metrics } from '../../shared/src/metrics.ts';
import { cancelReasonOf, cancelReasons, isCancelReason, MAX_CANCEL_NOTE_LENGTH, normalizeCancelNote, type CancelReason, type OrderStatus } from '../../shared/src/order-status.ts';
import {
  checkProductInput,
  DEFAULT_SHIPPING,
  formatAmount,
  groupsOf,
  formatChf,
  imageUrl,
  LIMITS,
  listingBlockers,
  MAX_IMAGES,
  MAX_UPLOAD_BYTES,
  NEW_PRODUCT_SLUG,
  PLACEHOLDER_MARKER,
  shippingOf,
  SLUG,
  SLUG_MAX,
  slugProblem,
  SNIFFED_EXT,
  sniffImage,
  UPLOAD_TYPES,
  type ImageExt,
  type Lang,
  type ListingCandidate,
  type ProductStatus,
  type StoredImage,
  type StoredProduct,
  type UploadType,
} from '../../shared/src/products.ts';
import type { Breakdown, WindsportsReport } from '../../shared/src/windsports-report.ts';
import { watchModelLabel } from '../../shared/src/garmin-devices.ts';
import { MAP_HEIGHT, MAP_NORTH, MAP_SOUTH, MAP_WIDTH, projectLonLat } from './map-projection';

/** Order as GET /api/admin/orders returns it (contract.yaml OrderAdminView). */
export interface AdminOrder {
  readonly orderNumber: string;
  readonly status: OrderStatus;
  readonly lang: 'de' | 'en';
  readonly customer: { readonly name: string; readonly email: string };
  readonly address: { readonly street: string; readonly extra?: string; readonly zip: string; readonly city: string; readonly country: string };
  readonly items: ReadonlyArray<{ readonly slug: string; readonly name: { readonly de: string; readonly en: string }; readonly unitPrice: number; readonly quantity: number; readonly lineTotal: number }>;
  /** Shipping charged once (Story 2.6); missing on orders stored before 2.6 (shipping was in the prices). */
  readonly shipping?: number;
  /** Total incl. shipping: what the buyer pays with Twint. */
  readonly total: number;
  readonly timestamps: { readonly ordered: string; readonly paid?: string; readonly production?: string; readonly shipped?: string; readonly cancelled?: string };
  readonly trackingNumber?: string;
  /** Storno-Grund: reason and note of a cancellation; missing on cancellations before the reason existed (= unpaid). */
  readonly cancelReason?: CancelReason;
  readonly cancelNote?: string;
  readonly knownPerson: boolean;
  readonly isTest: boolean;
  readonly mailLog: ReadonlyArray<{ readonly template: string; readonly at: string; readonly ok: boolean; readonly errorCode?: string }>;
}

export const ADMIN_BASE = '/admin/';
export const METRICS_PATH = '/admin/kennzahlen';
/** Page «Artikel» (Story 2.4); the editor lives at /admin/artikel/<slug>. */
export const PRODUCTS_PATH = '/admin/artikel';
export const productPath = (slug: string) => `${PRODUCTS_PATH}/${slug}`;
/** Editor of a new product (Story 2.5); no product may take the slug «neu». */
export const NEW_PRODUCT_PATH = productPath(NEW_PRODUCT_SLUG);
export const orderPath = (orderNumber: string) => `/admin/orders/${orderNumber}`;
/** Page «Gruppen» (Artikelgruppen); the editor lives at /admin/gruppen/<slug>, a new group at /admin/gruppen/neu. */
export const GROUPS_PATH = '/admin/gruppen';
export const groupPath = (slug: string) => `${GROUPS_PATH}/${slug}`;
export const NEW_GROUP_PATH = groupPath(NEW_PRODUCT_SLUG);
/** Page «Windsports» (Story 6.3, E06-REQ-43). */
export const WINDSPORTS_PATH = '/admin/windsports/';

export const adminText = {
  title: 'Verwaltung',
  navLabel: 'Verwaltung',
  navOrders: 'Bestellungen',
  navProducts: 'Artikel',
  navGroups: 'Gruppen',
  navMetrics: 'Kennzahlen',
  navWindsports: 'Windsports',
  logout: 'Abmelden',
  loginLabel: 'Digital Universe · Verwaltung',
  loginTitle: 'Anmelden',
  loginText: 'Die Bestellungen siehst du erst nach der Anmeldung.',
  loginButton: 'Mit Cognito anmelden',
  loginMfa: 'Danach Code aus der Authenticator-App (MFA Pflicht).',
  loginExpired: 'Sitzung abgelaufen? Melde dich neu an; deine letzte Ansicht öffnet sich danach wieder.',
  loginFailed: 'Die Anmeldung hat nicht geklappt. Versuch es nochmals.',
  configMissing: 'Konfiguration fehlt',
  configMissingText: 'Die Datei /admin/config.json fehlt. Sie entsteht beim Deploy; lokal gibt es keine Anmeldung.',
  noJs: 'Die Verwaltung braucht JavaScript.',
  loading: 'Lädt …',
  loadError: 'Die Bestellungen liessen sich nicht laden.',
  reload: 'Neu laden',
  listTitle: 'Bestellungen',
  filterLabel: 'Filter',
  emptyTodo: 'Nichts zu tun.',
  emptyTodoText: 'Keine Bestellung wartet auf Zahlung, Produktion oder Versand. Neue Bestellungen meldet dir eine Mail an info@digitaluniverse.ch.',
  emptyOther: 'Keine Bestellungen in dieser Ansicht.',
  columns: ['Nummer', 'Datum', 'Kunde · Lieferadresse', 'Positionen', 'Total', 'Status'],
  mailFailed: '✕ Mail nicht gesendet',
  testOrder: 'Testbestellung',
  back: '← Alle Bestellungen',
  orderBlock: 'Bestellung',
  customer: 'Kunde',
  deliveryAddress: 'Lieferadresse',
  copyAddress: 'Adresse kopieren',
  copyNumber: 'Nummer kopieren',
  copied: 'Kopiert',
  lines: 'Positionen',
  total: 'Total',
  inclShipping: 'inkl. Versand',
  subtotal: 'Zwischensumme',
  shipping: 'Versand in der Schweiz',
  /** Orders stored before Story 2.6: shipping was in the prices (E04-REQ-98). */
  shippingIncluded: 'inbegriffen',
  twintMessage: 'Twint-Mitteilung',
  language: 'Sprache',
  tracking: 'Sendungsnummer',
  languages: { de: 'Deutsch', en: 'Englisch' },
  mailLogTitle: 'Mails an den Kunden',
  mailLogEmpty: 'Noch keine Mail protokolliert.',
  mailSent: '✓ gesendet',
  mailNotSent: '✕ Mail nicht gesendet',
  resend: 'Mail nochmals senden',
  resent: 'Mail gesendet.',
  resendFailed: 'Die Mail kam wieder nicht an.',
  nextStep: 'Nächster Schritt',
  cancel: 'Abbrechen',
  done: 'Abgeschlossen. Es gibt keinen weiteren Schritt.',
  trackingLabel: 'Sendungsnummer',
  trackingOptional: '(optional)',
  trackingHint: 'Steht dann in der Mail «versendet» mit Link zur Sendungsverfolgung.',
  trackingPlaceholder: 'z. B. 99.00.123456.78901234',
  trackingTooLong: 'Die Sendungsnummer hat höchstens 64 Zeichen.',
  cancelReasonLegend: 'Grund',
  cancelReasonRequired: '(Pflicht)',
  cancelReasonMissing: 'Wähl einen Grund.',
  cancelNoteLabel: 'Nachricht an den Käufer',
  cancelNoteOptional: '(optional)',
  cancelNoteHint: 'Steht als eigener Absatz in der Mail «storniert», genau so, wie du sie schreibst.',
  cancelNoteTooLong: `Die Nachricht hat höchstens ${MAX_CANCEL_NOTE_LENGTH} Zeichen.`,
  cancelReasonFact: 'Grund',
  cancelNoteFact: 'Nachricht an den Käufer',
  knownPerson: 'Person bekannt',
  knownPersonHint: 'Zählt nicht als fremde Bestellung (Kennzahl erste fremde Bestellung).',
  isTest: 'Testbestellung',
  isTestHint: 'Zählt in keiner Kennzahl.',
  conflict: 'Diese Bestellung hat sich geändert. Ich habe sie neu geladen.',
  notAllowed: 'Dieser Schritt ist für den aktuellen Status nicht erlaubt. Ich habe die Bestellung neu geladen.',
  notFound: 'Diese Bestellung gibt es nicht.',
  pageNotFound: 'Diese Seite gibt es in der Verwaltung nicht.',
  saveFailed: 'Das hat nicht geklappt. Versuch es nochmals.',
  metricsTitle: 'Kennzahlen',
  metricsLead: 'Aus den Bestellungen berechnet. Storniert und Testbestellungen zählen nicht. Zeiten in Schweizer Zeit.',
  metricsColumns: ['Monat', 'Bestellt', 'Bezahlt', 'davon fremd', 'Versendet', 'Versand ≤ 7 Tage', 'Storniert'],
  metricsNote: 'Monat = Monat der Zahlung (bezahlt, Versand ≤ 7 Tage) bzw. der Bestellung, des Versands oder des Stornos. Nur in der Verwaltung; keine Daten öffentlich.',
  footerLabel: 'Rechtliches',
  imprint: 'Impressum',
  privacy: 'Datenschutz',
} as const;

export const statusLabel: Readonly<Record<OrderStatus, string>> = {
  ordered: 'Bestellt',
  paid: 'Bezahlt',
  production: 'In Produktion',
  shipped: 'Versendet',
  cancelled: 'Storniert',
};

/** Storno-Grund: the reasons as the confirmation offers them, with what the mail says. */
export const cancelReasonText: Readonly<Record<CancelReason, { label: string; hint: string }>> = {
  unpaid: { label: 'wegen nicht bezahlt', hint: 'Mail: innert 14 Tagen keine Zahlung angekommen.' },
  customer_request: { label: 'auf Kundenwunsch', hint: 'Mail: wie gewünscht storniert, bezahlter Betrag kommt zurück.' },
};

export const cancelReasonOptions: ReadonlyArray<{ readonly value: CancelReason; readonly label: string; readonly hint: string }> = cancelReasons.map(
  (value) => ({ value, ...cancelReasonText[value] }),
);

export interface CancelChoice {
  readonly cancelReason: CancelReason;
  readonly cancelNote?: string;
}

/**
 * Checks the cancellation form as the API does: a reason is required (no preselection), the note is optional,
 * normalized (shared/src/order-status.ts) and at most 1000 characters.
 */
export function checkCancel(reason: string | undefined, note: string): { ok: true; value: CancelChoice } | { ok: false; field: 'reason' | 'note'; message: string } {
  if (!isCancelReason(reason)) return { ok: false, field: 'reason', message: adminText.cancelReasonMissing };
  const normalized = normalizeCancelNote(note);
  if (!normalized.ok) return { ok: false, field: 'note', message: adminText.cancelNoteTooLong };
  return { ok: true, value: { cancelReason: reason, ...(normalized.value ? { cancelNote: normalized.value } : {}) } };
}

/** Reason and note of a cancelled order for the detail; an order without reason shows «wegen nicht bezahlt». */
export function cancelFacts(order: AdminOrder): { reason: string; note: string[] } | undefined {
  if (order.status !== 'cancelled') return undefined;
  const note = order.cancelNote?.trim();
  return { reason: cancelReasonText[cancelReasonOf(order)].label, note: note ? note.split(/\r?\n/) : [] };
}

/** Name of the customer mail per status, as the confirmation in the panel names it. */
export const mailName: Readonly<Record<OrderStatus, string>> = {
  ordered: 'bestellt',
  paid: 'Zahlung erhalten',
  production: 'in Produktion',
  shipped: 'versendet',
  cancelled: 'storniert',
};

// ---------------------------------------------------------------------------------------------------------
// Routing (history.pushState; CloudFront serves /admin/index.html for every path under /admin/).

export type Route =
  | { view: 'list' }
  | { view: 'order'; orderNumber: string }
  | { view: 'metrics' }
  | { view: 'products' }
  | { view: 'product'; slug: string }
  | { view: 'product-new' }
  | { view: 'groups' }
  | { view: 'group'; slug: string }
  | { view: 'group-new' }
  | { view: 'windsports' }
  | { view: 'notfound' };

export function parseRoute(pathname: string): Route {
  const path = pathname.replace(/\/+$/, '');
  if (path === '/admin' || path === '') return { view: 'list' };
  if (path === '/admin/kennzahlen') return { view: 'metrics' };
  if (path === '/admin/windsports') return { view: 'windsports' };
  if (path === PRODUCTS_PATH) return { view: 'products' };
  if (path === NEW_PRODUCT_PATH) return { view: 'product-new' };
  const product = /^\/admin\/artikel\/([^/]+)$/.exec(path);
  if (product) return SLUG.test(product[1]) ? { view: 'product', slug: product[1] } : { view: 'notfound' };
  if (path === GROUPS_PATH) return { view: 'groups' };
  if (path === NEW_GROUP_PATH) return { view: 'group-new' };
  const group = /^\/admin\/gruppen\/([^/]+)$/.exec(path);
  if (group) return SLUG.test(group[1]) ? { view: 'group', slug: group[1] } : { view: 'notfound' };
  const m = /^\/admin\/orders\/(DU-\d{4}-\d{4,})$/.exec(path);
  if (m) return { view: 'order', orderNumber: m[1] };
  return { view: 'notfound' };
}

/** Only paths of the admin are valid return paths after the login (no open redirect). */
export function safeReturnPath(path: string | null | undefined): string {
  if (!path || !path.startsWith('/admin/') || path.startsWith('//') || /[\\\s]/.test(path)) return ADMIN_BASE;
  return path;
}

// ---------------------------------------------------------------------------------------------------------
// List

export type Tab = 'todo' | 'all' | 'shipped' | 'cancelled';
export const tabs: ReadonlyArray<{ id: Tab; label: string }> = [
  { id: 'todo', label: 'Zu tun' },
  { id: 'all', label: 'Alle' },
  { id: 'shipped', label: 'Versendet' },
  { id: 'cancelled', label: 'Storniert' },
];

const TODO: readonly OrderStatus[] = ['ordered', 'paid', 'production'];

export function inTab(order: Pick<AdminOrder, 'status'>, tab: Tab): boolean {
  if (tab === 'all') return true;
  if (tab === 'todo') return TODO.includes(order.status);
  return order.status === tab;
}

/** Orders of a tab, newest first (by order time; the API sends them newest first already). */
export function filterOrders<T extends Pick<AdminOrder, 'status' | 'timestamps'>>(orders: readonly T[], tab: Tab): T[] {
  return orders.filter((o) => inTab(o, tab)).sort((a, b) => Date.parse(b.timestamps.ordered) - Date.parse(a.timestamps.ordered));
}

export function tabCounts(orders: ReadonlyArray<Pick<AdminOrder, 'status'>>): Record<Tab, number> {
  return {
    todo: orders.filter((o) => inTab(o, 'todo')).length,
    all: orders.length,
    shipped: orders.filter((o) => inTab(o, 'shipped')).length,
    cancelled: orders.filter((o) => inTab(o, 'cancelled')).length,
  };
}

export function addressLines(order: Pick<AdminOrder, 'customer' | 'address'>): string[] {
  const a = order.address;
  return [order.customer.name, a.street, ...(a.extra ? [a.extra] : []), `${a.zip} ${a.city}`];
}

/** «Hauptstr. 3, 3011 Bern» for the list. */
export function shortAddress(order: Pick<AdminOrder, 'address'>): string {
  return `${order.address.street}, ${order.address.zip} ${order.address.city}`;
}

/** Address for «Adresse kopieren»: one line per row, as on the parcel label. */
export function addressText(order: Pick<AdminOrder, 'customer' | 'address'>): string {
  return [...addressLines(order), 'Schweiz'].join('\n');
}

export function lineTexts(order: Pick<AdminOrder, 'items'>, withPrice = false): string[] {
  return order.items.map((i) => `${i.quantity} × ${i.name.de}${withPrice ? ` · ${formatChf(i.lineTotal)}` : ''}`);
}

export interface MailRow {
  readonly label: string;
  readonly ok: boolean;
  readonly result: string;
  readonly errorCode?: string;
}

const CUSTOMER_TEMPLATES = new Set<string>(['ordered', 'paid', 'production', 'shipped', 'cancelled']);

/** Mail log of the customer mails, oldest first (the operator mail is not listed). */
export function mailRows(order: Pick<AdminOrder, 'mailLog'>): MailRow[] {
  return order.mailLog
    .filter((e) => CUSTOMER_TEMPLATES.has(e.template))
    .map((e) => ({
      label: `${statusLabel[e.template as OrderStatus]} · ${formatDateTime(e.at)}`,
      ok: e.ok,
      result: e.ok ? adminText.mailSent : adminText.mailNotSent,
      ...(e.errorCode ? { errorCode: e.errorCode } : {}),
    }));
}

/**
 * The failed customer mail that still needs attention (E04-REQ-31): a customer mail whose last attempt failed,
 * also after the order moved on to the next status. The current status comes first, because «Mail nochmals
 * senden» resends that one; a successful resend clears it.
 */
export function failedMail(order: Pick<AdminOrder, 'status' | 'mailLog'>): { template: OrderStatus; errorCode: string } | null {
  const candidates = [order.status, ...[...CUSTOMER_TEMPLATES].filter((t) => t !== order.status)];
  for (const template of candidates) {
    const attempts = order.mailLog.filter((e) => e.template === template);
    const last = attempts[attempts.length - 1];
    if (last && !last.ok) return { template: template as OrderStatus, errorCode: last.errorCode ?? 'unbekannt' };
  }
  return null;
}

export function mailFailedNotice(failed: { template: OrderStatus; errorCode: string }): { title: string; text: string } {
  return {
    title: `Die Mail «${statusLabel[failed.template]}» kam nicht an.`,
    text: `Der Status ist gesetzt. Fehler: ${failed.errorCode}.`,
  };
}

export interface ListRow {
  readonly orderNumber: string;
  readonly href: string;
  readonly date: string;
  readonly name: string;
  readonly address: string;
  readonly lines: string[];
  readonly total: string;
  readonly status: OrderStatus;
  readonly statusLabel: string;
  readonly due: DueLine | null;
  readonly mailFailed: boolean;
  readonly isTest: boolean;
}

export function listRow(order: AdminOrder, now: Date): ListRow {
  return {
    orderNumber: order.orderNumber,
    href: orderPath(order.orderNumber),
    date: formatDayMonth(order.timestamps.ordered),
    name: order.customer.name,
    address: shortAddress(order),
    lines: lineTexts(order),
    total: formatChf(order.total),
    status: order.status,
    statusLabel: statusLabel[order.status],
    due: dueLine(order, now),
    mailFailed: failedMail(order) !== null,
    isTest: order.isTest,
  };
}

export interface Tile {
  readonly label: string;
  readonly value: string;
  readonly sub: string;
}

/** The four tiles above the list (EXPERIENCE «Kacheln über der Liste»). */
export function listTiles(orders: readonly AdminOrder[], launchDate: string, now: Date): Tile[] {
  const open = orders.filter((o) => o.status === 'ordered');
  const oldest = open.reduce<number | null>((max, o) => Math.max(max ?? 0, waitingDays(o.timestamps.ordered, now)), null);
  const toShip = orders.filter((o) => (o.status === 'paid' || o.status === 'production') && o.timestamps.paid);
  const next = toShip.map((o) => addZurichDays(o.timestamps.paid!, SHIPPING_DAYS)).sort((a, b) => a.getTime() - b.getTime())[0];
  const metrics = computeMetrics(orders, launchDate, now);
  const month = monthName(metrics.currentMonth, false);
  const rate = metrics.currentShipRate;
  return [
    { label: 'Offene Zahlungen', value: String(open.length), sub: oldest === null ? 'keine' : `älteste seit ${days(oldest)}` },
    { label: 'Zu versenden', value: String(toShip.length), sub: next ? `nächste Frist ${formatWeekdayDayMonth(next)}` : 'keine' },
    {
      label: `Bezahlt im ${month}`,
      value: String(metrics.currentPaid),
      sub: `Ziel ${OKR2_TARGETS.passable} · gut ${OKR2_TARGETS.good} · sehr gut ${OKR2_TARGETS.excellent}`,
    },
    { label: 'Versand ≤ 7 Tage', value: formatRate(rate.rate), sub: `${month}, ${rate.onTime} von ${rate.due}` },
  ];
}

function days(n: number): string {
  return n === 0 ? 'heute' : n === 1 ? '1 Tag' : `${n} Tagen`;
}

// ---------------------------------------------------------------------------------------------------------
// Detail

export interface TrackStep {
  readonly label: string;
  readonly done: boolean;
  readonly time?: string;
}

/** Status track with Swiss times; the open shipping step shows its deadline («bis 09.01.»). */
export function trackSteps(order: Pick<AdminOrder, 'status' | 'timestamps'>): TrackStep[] {
  const steps: OrderStatus[] = ['ordered', 'paid', 'production', 'shipped'];
  return steps.map((s) => {
    const at = order.timestamps[s];
    if (at) return { label: statusLabel[s], done: true, time: formatDateTime(at) };
    if (s === 'shipped' && order.timestamps.paid && order.status !== 'cancelled') {
      return { label: statusLabel[s], done: false, time: `bis ${formatDayMonth(addZurichDays(order.timestamps.paid, SHIPPING_DAYS))}` };
    }
    return { label: statusLabel[s], done: false };
  });
}

export interface Facts {
  readonly email: string;
  readonly mailto: string;
  readonly address: string[];
  readonly lines: string[];
  /** Sum of the lines (Story 2.6). */
  readonly subtotal: string;
  /** Shipping amount, or «inbegriffen» for an order without shipping (Story 2.6, E04-REQ-98). */
  readonly shipping: string;
  readonly total: string;
  readonly twint: string;
  readonly language: string;
  readonly tracking?: string;
}

export function orderFacts(order: AdminOrder): Facts {
  return {
    email: order.customer.email,
    mailto: `mailto:${encodeURIComponent(order.customer.email).replace(/%40/g, '@')}`,
    address: addressLines(order),
    lines: lineTexts(order, true),
    subtotal: formatChf(order.items.reduce((sum, line) => sum + line.lineTotal, 0)),
    shipping: order.shipping !== undefined ? formatChf(order.shipping) : adminText.shippingIncluded,
    total: formatChf(order.total),
    twint: order.orderNumber,
    language: adminText.languages[order.lang],
    ...(order.trackingNumber ? { tracking: order.trackingNumber } : {}),
  };
}

export interface Confirm {
  readonly title: string;
  readonly text: string;
  readonly yes: string;
}

export interface StepAction {
  readonly to: OrderStatus;
  readonly button: string;
  readonly danger: boolean;
  /** Text of the inline confirmation (recipient and mail name, EXPERIENCE «Bestätigung im Panel»). */
  confirm(trackingNumber?: string): Confirm;
}

export interface Panel {
  readonly hints: string[];
  readonly primary: StepAction | null;
  readonly cancel: StepAction | null;
  readonly cancelHint?: string;
  readonly tracking: boolean;
}

const IRREVERSIBLE = 'Das lässt sich nicht rückgängig machen.';

/** Panel «Nächster Schritt»: exactly one main button for the next status; «Stornieren …» only on ordered (E04-REQ-41). */
export function nextStepPanel(order: AdminOrder, now: Date): Panel {
  const name = order.customer.name;
  const shipBy = (paidAt: string | Date) => formatWeekdayDayMonth(addZurichDays(paidAt, SHIPPING_DAYS));
  switch (order.status) {
    case 'ordered': {
      const waited = waitingDays(order.timestamps.ordered, now);
      return {
        hints: [`Prüf in Twint: CHF ${formatAmount(order.total)} mit Mitteilung ${order.orderNumber}.`],
        primary: {
          to: 'paid',
          button: 'Als bezahlt markieren',
          danger: false,
          confirm: () => ({
            title: 'Als bezahlt markieren?',
            text: `${name} bekommt die Mail «${mailName.paid}» mit Versand bis ${shipBy(now)} ${IRREVERSIBLE}`,
            yes: 'Ja, bezahlt',
          }),
        },
        cancel: {
          to: 'cancelled',
          button: 'Stornieren …',
          danger: true,
          confirm: () => ({
            title: 'Bestellung stornieren?',
            text: `${name} bekommt die Mail «${mailName.cancelled}». ${IRREVERSIBLE}`,
            yes: 'Ja, stornieren',
          }),
        },
        cancelHint:
          waited >= PAYMENT_DAYS
            ? `Keine Zahlung seit ${days(waited)}. Stornieren ist fällig.`
            : `Keine Zahlung seit ${days(waited)}. Stornieren ist ab Tag ${PAYMENT_DAYS} vorgesehen.`,
        tracking: false,
      };
    }
    case 'paid':
      return {
        hints: [`Frist: Versand bis ${shipBy(order.timestamps.paid ?? now)} (${SHIPPING_DAYS} Tage ab Zahlung).`],
        primary: {
          to: 'production',
          button: 'In Produktion',
          danger: false,
          confirm: () => ({
            title: 'In Produktion setzen?',
            text: `${name} bekommt die Mail «${mailName.production}». ${IRREVERSIBLE}`,
            yes: 'Ja, in Produktion',
          }),
        },
        cancel: null,
        tracking: false,
      };
    case 'production':
      return {
        hints: [`Frist: Versand bis ${shipBy(order.timestamps.paid ?? now)} (${SHIPPING_DAYS} Tage ab Zahlung).`],
        primary: {
          to: 'shipped',
          button: 'Als versendet markieren',
          danger: false,
          confirm: (trackingNumber?: string) => ({
            title: 'Als versendet markieren?',
            text: `${name} bekommt die Mail «${mailName.shipped}» ${
              trackingNumber ? `mit der Sendungsnummer ${trackingNumber}` : 'ohne Sendungsnummer'
            }. ${IRREVERSIBLE}`,
            yes: 'Ja, versendet',
          }),
        },
        cancel: null,
        tracking: true,
      };
    default:
      return { hints: [adminText.done], primary: null, cancel: null, tracking: false };
  }
}

/** Tracking number as the API takes it: trimmed, empty = none, at most 64 characters. */
export function normalizeTracking(value: string): { ok: true; value?: string } | { ok: false; message: string } {
  const trimmed = value.trim();
  if (trimmed === '') return { ok: true };
  if (trimmed.length > 64) return { ok: false, message: adminText.trackingTooLong };
  return { ok: true, value: trimmed };
}

/** Message for a failed status change (E04-REQ-28: conflict or forbidden step → reload the order). */
export function statusErrorMessage(status: number): { message: string; reload: boolean } {
  if (status === 409) return { message: adminText.conflict, reload: true };
  if (status === 422) return { message: adminText.notAllowed, reload: true };
  if (status === 404) return { message: adminText.notFound, reload: false };
  return { message: adminText.saveFailed, reload: false };
}

// ---------------------------------------------------------------------------------------------------------
// Metrics page

export interface MetricsView {
  readonly tiles: Tile[];
  readonly rows: string[][];
  /** Share of on-time shipping per row for the bar (0..1), null when nothing is due. */
  readonly rates: Array<number | null>;
}

function dateCh(iso: string): string {
  const [y, m, d] = zurichDate(iso).split('-');
  return `${d}.${m}.${y}`;
}

/** «12 Tage nach Start», «am Starttag»; an order paid before launchDate (e.g. on test) says «vor dem Start». */
function daysFromStart(n: number): string {
  if (n === 0) return 'am Starttag';
  const amount = Math.abs(n) === 1 ? '1 Tag' : `${Math.abs(n)} Tage`;
  return n > 0 ? `${amount} nach Start` : `${amount} vor dem Start`;
}

export function metricsView(metrics: Metrics): MetricsView {
  const launch = `${metrics.launchDate.slice(8, 10)}.${metrics.launchDate.slice(5, 7)}.${metrics.launchDate.slice(0, 4)}`;
  const first = metrics.firstForeign;
  const mean = metrics.paidMean;
  const rate = metrics.currentShipRate;
  const tiles: Tile[] = [
    {
      label: 'Erste bezahlte fremde Bestellung',
      value: first ? dateCh(first.paidAt) : '–',
      sub: first ? `${first.orderNumber} · ${daysFromStart(first.days)} (OKR-1)` : `noch keine · Start ${launch} (OKR-1)`,
    },
    {
      label: 'Bezahlt pro Monat, Mittel 3 Monate',
      value: mean.mean === null ? '–' : mean.mean.toFixed(1),
      sub: `${monthName(mean.months[0], false)} bis ${monthName(mean.months[2])}, Monat 4 bis 6 nach Start (OKR-2)`,
    },
    {
      label: `Versand ≤ 7 Tage, ${monthName(metrics.currentMonth, false)}`,
      value: formatRate(rate.rate),
      sub: `${rate.onTime} von ${rate.due} (OKR-5)`,
    },
  ];
  const rows = metrics.months.map((m) => [
    monthName(m.month),
    String(m.ordered),
    String(m.paid),
    String(m.paidForeign),
    String(m.shipped),
    `${m.shipRate.onTime} von ${m.shipRate.due} · ${formatRate(m.shipRate.rate)}`,
    String(m.cancelled),
  ]);
  return { tiles, rows, rates: metrics.months.map((m) => m.shipRate.rate) };
}

// ---------------------------------------------------------------------------------------------------------
// Artikel (Story 2.4, EXPERIENCE «Artikel», mockup artikel.html): list, order mode, editor. Saving publishes
// at once; the only draft is the status «Ausgeblendet». Limits come from contract.yaml (shared LIMITS:
// name 80, short text 200, price CHF 1.00 to 10'000.00; story deviation 7), not from the UX assumption.
// Story 2.5 adds create (/admin/artikel/neu, a hidden draft, images after the first save), image slots
// (upload, replace, remove, order, alt texts DE/EN) and the browser checks of a chosen file.

/** GET /api/admin/products: all products (incl. hidden) by order, the catalogue revisions, deleted ones. */
export interface ProductList {
  readonly products: readonly StoredProduct[];
  readonly revision: number;
  readonly publishedRevision: number;
  readonly deleted: readonly DeletedProduct[];
}

export interface DeletedProduct {
  readonly slug: string;
  readonly by: string;
  readonly at: string;
}

/** One entry of GET /api/admin/products/{slug}/history (newest first). */
export interface ProductLogEntry {
  readonly at: string;
  readonly action: 'create' | 'update' | 'delete' | 'reorder' | 'seed';
  readonly by: string;
  readonly fromVersion?: number;
  readonly toVersion?: number;
  readonly changed?: readonly string[];
}

/** Result of writing /data/shop/products.json after a change. */
export interface PublishInfo {
  readonly ok: boolean;
  readonly revision?: number;
}

/** The signed-in operator (ID token claims kept in sessionStorage by auth.ts). */
export interface AdminUser {
  readonly username?: string;
  readonly email?: string;
}

/**
 * PUT /api/admin/products/{slug}: the whole form, no slug, no order; stored images by id (alt and rendering
 * editable), new uploads with id/ext/size. POST /api/admin/products (create): with slug, status hidden, no images.
 */
export interface ProductBody {
  readonly slug?: string;
  readonly status: ProductStatus;
  readonly price: number | null;
  /** Shipping in Rappen (Story 2.6); null only for a hidden product. */
  readonly shipping: number | null;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, string[]>;
  readonly images: StoredImage[];
  /** Artikelgruppen: the slugs of the groups, sorted; left out = the stored groups stay. */
  readonly groups?: string[];
}

export const productText = {
  title: 'Artikel',
  lead: 'Was du hier speicherst, ist sofort im Shop live. Ausgeblendete Artikel sieht nur du.',
  columns: ['Pos.', 'Bild', 'Artikel', 'Preis', 'Versand', 'Status', 'Geändert'],
  moveColumn: 'Verschieben',
  reorder: 'Reihenfolge ändern',
  reorderSave: 'Reihenfolge speichern',
  reorderCancel: 'Abbrechen',
  reorderHintTitle: 'Reihenfolge ändern',
  reorderHint: 'Nutze ↑ und ↓. Nach «Reihenfolge speichern» gilt sie sofort im Shop. Ausgeblendete Artikel behalten ihren Platz für später.',
  reorderSaved: 'Reihenfolge gespeichert. Sie gilt jetzt im Shop.',
  reorderConflict: 'Die Artikel wurden inzwischen geändert. Ich habe die Liste neu geladen; ordne sie nochmals.',
  reorderFailed: 'Die Reihenfolge ist nicht gespeichert. Die Verwaltung erreicht den Server nicht; versuch es nochmals.',
  loadErrorList: 'Die Artikel lassen sich gerade nicht laden.',
  loadErrorProduct: 'Dieser Artikel lässt sich gerade nicht laden.',
  loadErrorText: 'Prüf die Verbindung und lade die Seite neu.',
  reload: 'Neu laden',
  empty: 'Noch keine Artikel.',
  deletedTitle: 'Gelöscht',
  deletedLead: 'Diese Artikel sind gelöscht und nicht mehr im Shop.',
  back: '← Alle Artikel',
  viewInShop: 'Im Shop ansehen ↗',
  notFound: 'Diesen Artikel gibt es nicht (mehr).',
  sectionImages: 'Bilder',
  sectionTexts: 'Texte',
  sectionStatus: 'Status und Preis',
  sectionDelete: 'Artikel löschen',
  sectionLog: 'Änderungsprotokoll',
  imagesLead:
    'Bis 3 Bilder. Bild 1 ist das Hauptbild in Katalog, Teaser und Produktseite. JPG, PNG oder WebP, höchstens 10 MB, am besten mindestens 1600 px breit.',
  imagesAfterCreate: 'Bilder kannst du nach dem ersten Speichern hinzufügen.',
  mainImage: 'Bild 1 · Hauptbild',
  optional: 'optional',
  dropHere: 'Bild hierher ziehen',
  chooseImage: 'Bild auswählen',
  replaceImage: 'Ersetzen',
  removeImage: 'Entfernen',
  moveFront: '← Nach vorne',
  moveBack: 'Nach hinten →',
  cancelUpload: 'Hochladen abbrechen',
  retryUpload: 'Nochmals versuchen',
  otherImage: 'Anderes Bild wählen',
  uploadFailedTitle: 'Hochladen fehlgeschlagen.',
  uploadAgain: 'Bitte nochmals hochladen',
  altCheck: 'Passt die Beschreibung noch zum neuen Bild?',
  altHint: 'Was zeigt das Bild? Für Screenreader und wenn das Bild nicht lädt.',
  altDe: 'Bildbeschreibung Deutsch',
  altEn: 'Bildbeschreibung Englisch',
  newTitle: 'Neuer Artikel',
  create: '+ Artikel anlegen',
  emptyText: 'Leg den ersten an. Er bleibt ausgeblendet, bis du ihn auf «Verfügbar» stellst und speicherst.',
  newStatusHint: 'Ein neuer Artikel startet ausgeblendet. Nach dem ersten Speichern kannst du Bilder hinzufügen und ihn veröffentlichen.',
  newState: 'Neu · noch nicht gespeichert',
  addressPrefix: '/shop/',
  addressNewHint: 'Wird aus dem Namen vorgeschlagen. Nach dem Speichern bleibt sie fest.',
  catalogFull: `Der Shop hat schon ${LIMITS.products} Artikel. Lösche zuerst einen, bevor du einen neuen anlegst.`,
  rendering: '3D-Darstellung, kein Foto',
  renderingTag: '3D',
  german: 'Deutsch',
  english: 'Englisch',
  name: 'Name',
  short: 'Kurztext',
  shortHint: 'Ein Satz für Katalog und Teaser.',
  description: 'Beschreibung',
  descriptionHint: 'Absätze mit einer leeren Zeile trennen.',
  price: 'Preis',
  currency: 'CHF',
  priceHint: 'Ohne Versand. Leer lassen, wenn der Preis noch fehlt.',
  /** Story 2.6: shipping of the product, next to the price. */
  shipping: 'Versand',
  shippingHint: 'Pro Bestellung zählt der höchste Versandbetrag der bestellten Artikel einmal.',
  priceChanged: 'Der neue Preis gilt nach dem Speichern für neue Bestellungen. Bestehende Bestellungen behalten ihren Preis.',
  statusLegend: 'Status im Shop',
  statusHint: 'Speichern veröffentlicht sofort. Nur «Ausgeblendet» bleibt unsichtbar.',
  needsPrice: 'Braucht einen Preis.',
  address: 'Adresse im Shop',
  addressHint: 'Fest seit dem Anlegen, damit Links und Warenkörbe gültig bleiben.',
  deleteHint: 'Nur vorübergehend weg? Stell den Status auf «Ausgeblendet».',
  deleteButton: 'Artikel löschen …',
  deleteYes: 'Ja, löschen',
  deleteNo: 'Abbrechen',
  deleteFailed: 'Das Löschen hat nicht geklappt. Versuch es nochmals.',
  publish: 'Speichern und veröffentlichen',
  draft: 'Als Entwurf speichern',
  saving: 'Wird gespeichert …',
  discard: 'Änderungen verwerfen',
  noChangesReason: 'Es gibt nichts zu speichern.',
  conflictTitle: 'Dieser Artikel wurde inzwischen geändert, wohl in einem anderen Tab.',
  conflictText:
    'Deine Änderungen hier sind nicht gespeichert. Lade den Artikel neu und trag sie nochmals ein. Neu laden verwirft, was du hier geändert hast.',
  conflictReload: 'Artikel neu laden',
  goneTitle: 'Diesen Artikel gibt es nicht mehr.',
  goneText: 'Er wurde in einem anderen Tab gelöscht. Deine Änderungen sind nicht gespeichert.',
  saveFailedTitle: 'Nicht gespeichert.',
  saveFailedText: 'Die Verwaltung erreicht den Server nicht. Deine Änderungen bleiben hier; versuch es nochmals.',
  rejectedText: 'Die Verwaltung hat die Angaben nicht angenommen. Lade den Artikel neu und versuch es nochmals.',
  sessionTitle: 'Deine Sitzung ist abgelaufen. Nichts ist gespeichert.',
  sessionText: 'Ich habe deine Änderungen in diesem Tab gesichert. Melde dich neu an; danach siehst du sie wieder und speicherst nochmals.',
  sessionButton: 'Neu anmelden',
  restored: 'Wiederhergestellte Änderungen, noch nicht gespeichert.',
  leaveTitle: 'Du hast ungespeicherte Änderungen.',
  leaveStay: 'Hier bleiben',
  leaveGo: 'Verwerfen und wechseln',
  staleTitle: 'Der Shop zeigt noch den alten Stand.',
  staleText: 'Gespeichert ist alles; nur die Datei für den Shop liess sich nicht schreiben.',
  republish: 'Erneut veröffentlichen',
  republished: 'Veröffentlicht. Der Shop zeigt jetzt den neuen Stand.',
  republishFailed: 'Das Veröffentlichen hat wieder nicht geklappt. Versuch es in ein paar Minuten nochmals.',
  logEmpty: 'Noch keine Einträge.',
  logError: 'Das Protokoll lässt sich gerade nicht laden.',
  seedActor: 'Übernahme',
  view: 'Ansehen ↗',
  /** Artikelgruppen: checkboxes in the editor. */
  sectionGroups: 'Gruppen',
  groupsLead: 'Der Artikel erscheint auf der Seite jeder gewählten Gruppe. Ohne Gruppe steht er auf keiner Gruppenseite.',
  groupsLoading: 'Gruppen werden geladen …',
  groupsEmpty: 'Noch keine Gruppen. Leg sie unter «Gruppen» an.',
  groupsLoadError: 'Die Gruppen lassen sich gerade nicht laden. Die Zuordnung bleibt, wie sie gespeichert ist.',
  groupHidden: '(verborgen)',
} as const;

export const productStatusLabel: Readonly<Record<ProductStatus, string>> = {
  visible: 'Verfügbar',
  'sold-out': 'Ausverkauft',
  hidden: 'Ausgeblendet',
};

/** Explanation of each status option (radio group «Status im Shop»). */
export const productStatusText: Readonly<Record<ProductStatus, string>> = {
  visible: 'Im Shop, bestellbar.',
  'sold-out': 'Im Shop sichtbar, nicht bestellbar.',
  hidden: 'Nicht im Shop. Entwurf, nur hier sichtbar.',
};

/** Product page in the shop («Im Shop ansehen ↗»). */
export const shopPath = (slug: string) => `/de/shop/${slug}/`;

/** Small image of the product (list thumb, editor preview): /data/shop/img/<slug>/<id>-s.<ext>. */
export function smallImageUrl(slug: string, image: Pick<StoredImage, 'id' | 'ext'>): string {
  return imageUrl(slug, image, 's');
}

// --- Price and shipping -------------------------------------------------------------------------------------

export type PriceParse = { readonly ok: true; readonly value: number | null } | { readonly ok: false; readonly message: string };

const chf = (rappen: number) => `CHF ${formatAmount(rappen)}`;

/**
 * Amount field → Rappen (price and shipping): «39», «39.5», «39.50», «39,50», «CHF 39.50», «1'234.50» → integer
 * Rappen; empty → null. At most two decimals, within min..max. No floating point on the way.
 */
function parseAmount(text: string, limits: { readonly min: number; readonly max: number }, messages: { readonly format: string; readonly min: string; readonly max: string }): PriceParse {
  const cleaned = text.trim().replace(/^chf\s*/i, '').replace(/['’\s]/g, '');
  if (cleaned === '') return { ok: true, value: null };
  const m = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(cleaned);
  if (!m) return { ok: false, message: messages.format };
  const rappen = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  if (!Number.isSafeInteger(rappen) || rappen > limits.max) return { ok: false, message: messages.max };
  if (rappen < limits.min) return { ok: false, message: messages.min };
  return { ok: true, value: rappen };
}

export const priceMessages = {
  format: 'Gib den Preis in Franken ein, zum Beispiel 39 oder 39.50.',
  min: `Der Preis muss mindestens ${chf(LIMITS.priceMin)} sein.`,
  max: `Der Preis ist ungewöhnlich hoch. Prüf ihn; erlaubt sind höchstens ${chf(LIMITS.priceMax)}.`,
  required: 'Ohne Preis kann der Artikel nicht verfügbar sein. Gib einen Preis ein oder wähl «Ausverkauft» oder «Ausgeblendet».',
} as const;

/**
 * Price field → Rappen: «39», «39.5», «39.50», «39,50», «CHF 39.50», «1'234.50» → integer Rappen; empty → null
 * (no price). At most two decimals; CHF 1.00 to 10'000.00 (contract). No floating point on the way.
 */
export function parsePrice(text: string): PriceParse {
  return parseAmount(text, { min: LIMITS.priceMin, max: LIMITS.priceMax }, priceMessages);
}


export const shippingMessages = {
  format: 'Gib den Versand in Franken ein, zum Beispiel 5 oder 8.50.',
  min: 'Gib den Versand in Franken ein, zum Beispiel 5 oder 8.50.',
  max: `Der Versand ist ungewöhnlich hoch. Prüf ihn; erlaubt sind höchstens ${chf(LIMITS.shippingMax)}.`,
  required: 'Braucht einen Versandbetrag.',
} as const;

/**
 * Story 2.6: shipping field → Rappen, like the price («5», «8.5», «8,50», «CHF 8.50»), CHF 0.00 to 10'000.00;
 * empty → null (no shipping: allowed only while hidden).
 */
export function parseShipping(text: string): PriceParse {
  return parseAmount(text, { min: 0, max: LIMITS.shippingMax }, shippingMessages);
}

/** Value of the price field: 3950 → «39.50», 123450 → «1234.50», null → «». */
export function priceInputText(rappen: number | null): string {
  if (rappen === null) return '';
  return `${Math.floor(rappen / 100)}.${String(rappen % 100).padStart(2, '0')}`;
}

/** Story 2.6: shipping a new product starts with (E04-REQ-107), as the field shows it («5.00»). */
export const DEFAULT_SHIPPING_TEXT = priceInputText(DEFAULT_SHIPPING);

/** Price and shipping columns of the list: «CHF 42.50», «–» without amount. */
export function priceCell(rappen: number | null): string {
  return rappen === null ? '–' : formatChf(rappen);
}

// --- Description ------------------------------------------------------------------------------------------

/** Paragraphs → textarea: one blank line between paragraphs. */
export function paragraphsToText(paragraphs: readonly string[]): string {
  return paragraphs.join('\n\n');
}

/** Textarea → paragraphs: a blank line separates paragraphs; trimmed; empty paragraphs dropped. */
export function textToParagraphs(text: string): string[] {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n[ \t]*\n/)
    .map((p) => p.trim())
    .filter((p) => p !== '');
}

// --- List -------------------------------------------------------------------------------------------------

export const checkLineText = {
  price: 'Kein Preis',
  shipping: 'Kein Versand',
  image: 'Kein Bild',
  rendering: '3D-Darstellung statt Foto',
  placeholder: `Text mit ${PLACEHOLDER_MARKER}`,
} as const;

/**
 * A www blocker that is a PLATZHALTER text: not the price, not a rendering, not a missing image or an empty
 * description (Story 2.5 blocks those for every stage; the check line names «Kein Bild» on its own).
 */
function placeholderBlocker(candidate: ListingCandidate, field: string): boolean {
  if (field === 'price' || field === 'shipping' || field === 'images' || field.endsWith('.rendering')) return false;
  const description = /^description\.(de|en)$/.exec(field);
  return !(description && candidate.description[description[1] as Lang].length === 0);
}

/**
 * Check line under the status (EXPERIENCE «Prüfzeile»): what keeps the product from going live on www.
 * The page does not know the stage, so it always shows the www rules (listingBlockers with wwwRules), as if
 * the product were listed; a hint only, it blocks nothing. Empty string when nothing is open.
 */
export function checkLine(product: ListingCandidate): string {
  const blockers = listingBlockers({ ...product, status: 'visible' }, { wwwRules: true });
  const parts: string[] = [];
  if (blockers.includes('price')) parts.push(checkLineText.price);
  if (blockers.includes('shipping')) parts.push(checkLineText.shipping);
  if (product.images.length === 0) parts.push(checkLineText.image);
  if (blockers.some((f) => f.endsWith('.rendering'))) parts.push(checkLineText.rendering);
  if (blockers.some((f) => placeholderBlocker(product, f))) parts.push(checkLineText.placeholder);
  return parts.join(' · ');
}

/** Footer of the list: «4 Artikel · 3 im Shop · 1 ausgeblendet. Die Reihenfolge …». */
export function listSummary(products: ReadonlyArray<Pick<StoredProduct, 'status'>>): string {
  const hidden = products.filter((p) => p.status === 'hidden').length;
  return `${products.length} Artikel · ${products.length - hidden} im Shop · ${hidden} ausgeblendet. Die Reihenfolge hier ist die Reihenfolge im Katalog.`;
}

export interface ProductRow {
  readonly slug: string;
  readonly href: string;
  readonly position: number;
  readonly nameDe: string;
  readonly nameEn: string;
  readonly thumb?: string;
  readonly price: string;
  /** Shipping column (Story 2.6): «CHF 8.00», «–» without. */
  readonly shipping: string;
  readonly status: ProductStatus;
  readonly statusLabel: string;
  readonly check: string;
  readonly changed: string;
  readonly hidden: boolean;
}

export function productRow(product: StoredProduct, index: number): ProductRow {
  return {
    slug: product.slug,
    href: productPath(product.slug),
    position: index + 1,
    nameDe: product.name.de,
    nameEn: product.name.en,
    ...(product.images[0] ? { thumb: smallImageUrl(product.slug, product.images[0]) } : {}),
    price: priceCell(product.price),
    shipping: priceCell(shippingOf(product)),
    status: product.status,
    statusLabel: productStatusLabel[product.status],
    check: checkLine(product),
    changed: formatDateTime(product.updatedAt),
    hidden: product.status === 'hidden',
  };
}

/** The shop shows an older state than the one saved (publish failed earlier or just now). */
export function catalogStale(list: Pick<ProductList, 'revision' | 'publishedRevision'>): boolean {
  return list.publishedRevision < list.revision;
}

/** «slug · gelöscht 02.01. 10:00 von lea@…» for the section «Gelöscht». */
export function deletedLine(entry: DeletedProduct, me: AdminUser): string {
  return `${entry.slug} · gelöscht ${formatDateTime(entry.at)} von ${actorName(entry.by, me)}`;
}

export function deletedNotice(name: string): { title: string; text: string } {
  return { title: `«${name}» ist gelöscht.`, text: 'Er ist nicht mehr im Shop. Bestehende Bestellungen bleiben unverändert.' };
}

// --- Order mode -------------------------------------------------------------------------------------------

/** Moves one entry up (-1) or down (+1); at the edge the list stays as it is. */
export function moveItem<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const target = index + delta;
  const out = [...list];
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return out;
  [out[index], out[target]] = [out[target], out[index]];
  return out;
}

/** Body of PUT /api/admin/catalog/order: every product with its version, in the new order. */
export function orderItems(products: ReadonlyArray<Pick<StoredProduct, 'slug' | 'version'>>): { slug: string; version: number }[] {
  return products.map((p) => ({ slug: p.slug, version: p.version }));
}

export function sameOrder(a: ReadonlyArray<{ slug: string }>, b: ReadonlyArray<{ slug: string }>): boolean {
  return a.length === b.length && a.every((p, i) => p.slug === b[i].slug);
}

/** «verschoben, war 2» under the name of a moved row; empty when the row is at its old place. */
export function movedNote(slug: string, index: number, original: ReadonlyArray<{ slug: string }>): string {
  const was = original.findIndex((p) => p.slug === slug);
  return was === -1 || was === index ? '' : `verschoben, war ${was + 1}`;
}

/** Announcement after a move: «SUP Board Lock ist jetzt an Position 1 von 4.» */
export function positionAnnouncement(name: string, index: number, total: number): string {
  return `${name} ist jetzt an Position ${index + 1} von ${total}.`;
}

/** aria-label of ↑ / ↓: «SUP Board Lock nach oben». */
export const moveLabel = (name: string, delta: -1 | 1) => `${name} nach ${delta === -1 ? 'oben' : 'unten'}`;

// --- Editor form ------------------------------------------------------------------------------------------

/**
 * One image slot of the editor (EXPERIENCE `image-slot`, Story 2.5): stored = saved with the product;
 * new = uploaded, not saved yet; uploading / failed = file on its way or lost on the way (blocks saving);
 * lost = an upload that did not survive a new login («Bitte nochmals hochladen», not sent).
 * Alt texts stay on the slot through replace and retry.
 */
export interface FormImage {
  readonly kind: 'stored' | 'new' | 'uploading' | 'failed' | 'lost';
  /** Stable key of the slot in the page (image id once known). */
  readonly key: string;
  readonly id?: string;
  readonly ext?: ImageExt;
  /** Size of the variant l. */
  readonly width?: number;
  readonly height?: number;
  readonly alt: Record<Lang, string>;
  /** «3D-Darstellung, kein Foto»; only for stored images (a new image starts as photo). */
  readonly rendering: boolean;
  /** Name of the chosen file (uploading, failed). */
  readonly file?: string;
  /** Upload progress 0 to 100. */
  readonly percent?: number;
  /** Id of the stored image this slot replaces (upload request `replaces`). */
  readonly replaces?: string;
  /** Replaced image: «Passt die Beschreibung noch zum neuen Bild?» (hint, no error). */
  readonly altCheck?: boolean;
  /** Width of the chosen original (hint «Das Bild ist nur 800 px breit …»). */
  readonly sourceWidth?: number;
}

/** What the editor fields hold (raw text as typed). */
export interface ProductForm {
  readonly status: ProductStatus;
  readonly price: string;
  /** Shipping as typed (Story 2.6); «5.00» for a new product. */
  readonly shipping: string;
  /** Address in the shop; editable only before the first save. */
  readonly slug: string;
  readonly name: Record<Lang, string>;
  readonly short: Record<Lang, string>;
  readonly description: Record<Lang, string>;
  readonly images: readonly FormImage[];
  /** Artikelgruppen: slugs of the checked groups, sorted. */
  readonly groups: readonly string[];
}

export function storedSlot(image: StoredImage): FormImage {
  return {
    kind: 'stored',
    key: image.id,
    id: image.id,
    ext: image.ext,
    width: image.width,
    height: image.height,
    alt: { de: image.alt.de, en: image.alt.en },
    rendering: image.rendering === true,
  };
}

export function formFromProduct(product: StoredProduct): ProductForm {
  return {
    status: product.status,
    price: priceInputText(product.price),
    shipping: priceInputText(shippingOf(product)),
    slug: product.slug,
    name: { de: product.name.de, en: product.name.en },
    short: { de: product.short.de, en: product.short.en },
    description: { de: paragraphsToText(product.description.de), en: paragraphsToText(product.description.en) },
    images: product.images.map(storedSlot),
    groups: [...groupsOf(product)].sort(),
  };
}

/** Form of /admin/artikel/neu: everything empty, status «Ausgeblendet» (Flow 6); shipping CHF 5.00 (E04-REQ-107). */
export function emptyForm(): ProductForm {
  return {
    status: 'hidden',
    price: '',
    shipping: DEFAULT_SHIPPING_TEXT,
    slug: '',
    name: { de: '', en: '' },
    short: { de: '', en: '' },
    description: { de: '', en: '' },
    images: [],
    groups: [],
  };
}

const trimPair = (r: Record<Lang, string>): Record<Lang, string> => ({ de: r.de.trim(), en: r.en.trim() });

function normalizedForm(form: ProductForm) {
  const price = parsePrice(form.price);
  const shipping = parseShipping(form.shipping);
  return {
    status: form.status,
    price: price.ok ? price.value : form.price.trim(),
    shipping: shipping.ok ? shipping.value : form.shipping.trim(),
    slug: form.slug.trim(),
    name: trimPair(form.name),
    short: trimPair(form.short),
    description: { de: textToParagraphs(form.description.de), en: textToParagraphs(form.description.en) },
    images: form.images.map((i) => [i.kind, i.id ?? i.key, trimPair(i.alt), i.rendering]),
    groups: [...form.groups].sort(),
  };
}

/** Same content (spaces around texts, «39.5» vs «39.50», extra blank lines do not count as a change). */
export function sameForm(a: ProductForm, b: ProductForm): boolean {
  return JSON.stringify(normalizedForm(a)) === JSON.stringify(normalizedForm(b));
}

/** Slots that go into the body: stored and uploaded images, in slot order. */
const sentImages = (form: ProductForm) => form.images.filter((i) => i.kind === 'stored' || i.kind === 'new');

/**
 * The body of a form. With the stored product: PUT (no slug, no order; stored images by id with alt and
 * rendering, new ones with id/ext/size and without rendering). Without: POST create (slug, no images).
 */
export function formBody(form: ProductForm, product: StoredProduct | undefined, price: number | null, shipping: number | null): ProductBody {
  const common = {
    status: form.status,
    price,
    shipping,
    name: trimPair(form.name),
    short: trimPair(form.short),
    description: { de: textToParagraphs(form.description.de), en: textToParagraphs(form.description.en) },
    groups: [...new Set(form.groups)].sort(),
  };
  if (!product) return { slug: form.slug.trim(), ...common, images: [] };
  return {
    ...common,
    images: sentImages(form).map((image) => ({
      id: image.id ?? '',
      ext: image.ext ?? 'jpg',
      width: image.width ?? 0,
      height: image.height ?? 0,
      alt: trimPair(image.alt),
      ...(image.kind === 'stored' && image.rendering ? { rendering: true as const } : {}),
    })),
  };
}

/**
 * API paths of the body name images by their place in the body; the editor shows slots, which may hold
 * slots that are not sent (lost uploads). images[1].alt.de of the body → images[2].alt.de of the slots.
 */
export function slotPath(form: ProductForm, path: string): string {
  const m = /^images\[(\d+)\](.*)$/.exec(path);
  if (!m) return path;
  const sent = form.images.map((image, i) => ({ image, i })).filter(({ image }) => image.kind === 'stored' || image.kind === 'new');
  const slot = sent[Number(m[1])];
  return slot ? `images[${slot.i}]${m[2]}` : path;
}

/** Why saving waits for an image (EXPERIENCE «Upload läuft», «Upload fehlgeschlagen»); '' when nothing waits. */
export function imageSaveBlock(form: ProductForm): string {
  const uploading = form.images.findIndex((i) => i.kind === 'uploading');
  if (uploading !== -1) return imageText.uploadWait(uploading + 1);
  const failed = form.images.findIndex((i) => i.kind === 'failed');
  if (failed !== -1) return imageText.failedWait(failed + 1);
  return '';
}

/**
 * The stored image an upload may replace (request `replaces`): the one this slot replaces, otherwise a stored
 * image removed in the form and not yet taken by another upload. The API counts stored images; with 3 saved
 * images a new upload needs one of them to go.
 */
export function replacesFor(form: ProductForm, product: StoredProduct, slot: FormImage | undefined): string | undefined {
  if (slot?.replaces) return slot.replaces;
  if (slot?.kind === 'stored') return slot.id;
  const inForm = new Set(form.images.filter((i) => i.kind === 'stored').map((i) => i.id));
  const taken = new Set(form.images.map((i) => i.replaces).filter(Boolean));
  return product.images.find((image) => !inForm.has(image.id) && !taken.has(image.id))?.id;
}

export type ProductErrorKind = 'invalid_product' | 'product_not_listable' | 'invalid_image';

export interface FieldError {
  /** API field path: price, name.de, description.en, images[1].rendering, … */
  readonly path: string;
  readonly kind: ProductErrorKind;
  /** Name of the field in the error summary («Kurztext Englisch»). */
  readonly label: string;
  readonly message: string;
}

const langName: Record<Lang, string> = { de: 'Deutsch', en: 'Englisch' };
const langAdverb: Record<Lang, string> = { de: 'auf Deutsch', en: 'auf Englisch' };
const textFieldName: Record<'name' | 'short' | 'description', string> = { name: 'Name', short: 'Kurztext', description: 'Beschreibung' };

/** Label of a field path in the error summary. */
export function fieldLabel(path: string): string {
  const text = /^(name|short|description)\.(de|en)$/.exec(path);
  if (text) return `${textFieldName[text[1] as 'name']} ${langName[text[2] as Lang]}`;
  const image = /^images\[(\d+)\](?:\.(rendering|alt)(?:\.(de|en))?)?/.exec(path);
  if (image) {
    const n = Number(image[1]) + 1;
    if (image[2] === 'rendering') return `Bild ${n}, ${productText.rendering}`;
    if (image[2] === 'alt') return `Bild ${n}, Bildbeschreibung${image[3] ? ` ${langName[image[3] as Lang]}` : ''}`;
    return `Bild ${n}`;
  }
  if (path === 'images') return productText.sectionImages;
  if (path === 'price') return productText.price;
  if (path === 'shipping') return productText.shipping;
  if (path === 'status') return productText.statusLegend;
  if (path === 'slug') return productText.address;
  if (path === 'order') return 'Position';
  if (path === 'groups') return productText.sectionGroups;
  return path;
}

/** Element id of the field of a path (links of the error summary, aria-describedby). */
export function fieldId(path: string): string {
  const text = /^(name|short|description)\.(de|en)$/.exec(path);
  if (text) return `f-${text[1]}-${text[2]}`;
  const alt = /^images\[(\d+)\]\.alt\.(de|en)$/.exec(path);
  if (alt) return `f-img-${alt[1]}-alt-${alt[2]}`;
  const image = /^images\[(\d+)\](\.rendering)?/.exec(path);
  if (image) return image[2] ? `f-img-${image[1]}-rendering` : `f-img-${image[1]}`;
  if (path === 'price') return 'f-price';
  if (path === 'shipping') return 'f-shipping';
  if (path === 'status') return 'f-status-visible';
  if (path === 'slug') return 'f-slug';
  if (path === 'groups') return 'f-groups';
  return 'f-images';
}

const PLACEHOLDER_ON_WWW = `Der Text enthält ${PLACEHOLDER_MARKER}. Auf www geht das nur bei «Ausgeblendet»: ersetz den Platzhalter oder wähl «Ausgeblendet».`;

/** Texts of the address field (EXPERIENCE «Fehlertexte Artikel»). */
export const slugText = {
  format: 'Nur Kleinbuchstaben, Ziffern und Bindestriche, zum Beispiel action-cam-hardcase.',
  long: `Die Adresse ist zu lang. Erlaubt sind ${SLUG_MAX} Zeichen.`,
  reserved: 'Diese Adresse braucht der Shop für eine eigene Seite. Wähl eine andere.',
  /**
   * «Diese Adresse hat schon «SUP Board Lock». Wähl eine andere.»; without a name (the other product could not be
   * read) a neutral text. A deleted product's address is free again, so this never names a deleted one.
   */
  taken: (name?: string) => (name ? `Diese Adresse hat schon «${name}». Wähl eine andere.` : 'Diese Adresse ist schon vergeben. Wähl eine andere.'),
  /** Artikelgruppen: product and group pages share /<lang>/shop/<slug>/ (API code slug_taken). */
  takenByGroup: 'Diese Adresse hat schon eine Gruppe. Wähl eine andere.',
} as const;

/** Text of a slug the API or the browser refuses (format or reserved). */
export function slugMessage(slug: string): string {
  const problem = slugProblem(slug.trim());
  if (problem === 'reserved') return slugText.reserved;
  if (slug.trim().length > SLUG_MAX && SLUG.test(slug.trim())) return slugText.long;
  return slugText.format;
}

/**
 * German text of a field error (EXPERIENCE «Fehlertexte Artikel», numbers from contract.yaml). `body` is the
 * form as sent, so lengths can be named («Der Name ist 92 Zeichen lang. Erlaubt sind 80.»).
 */
export function fieldErrorMessage(path: string, kind: ProductErrorKind, body?: Partial<ProductBody>): string {
  if (path === 'price') {
    if (kind === 'product_not_listable') return priceMessages.required;
    const price = body?.price;
    if (typeof price === 'number' && price < LIMITS.priceMin) return priceMessages.min;
    if (typeof price === 'number' && price > LIMITS.priceMax) return priceMessages.max;
    return priceMessages.format;
  }
  if (path === 'shipping') {
    if (kind === 'product_not_listable') return shippingMessages.required;
    const shipping = body?.shipping;
    if (typeof shipping === 'number' && shipping > LIMITS.shippingMax) return shippingMessages.max;
    // A form without shipping (null) that is not listable is the API's «missing»; anything else is the format.
    return shipping === null || shipping === undefined ? shippingMessages.required : shippingMessages.format;
  }
  if (path === 'slug') return slugMessage(body?.slug ?? '');
  const text = /^(name|short)\.(de|en)$/.exec(path);
  if (text) {
    if (kind === 'product_not_listable') return PLACEHOLDER_ON_WWW;
    const field = text[1] as 'name' | 'short';
    const lang = text[2] as Lang;
    const value = body?.[field]?.[lang]?.trim() ?? '';
    const max = field === 'name' ? LIMITS.name : LIMITS.short;
    const what = field === 'name' ? 'Der Name' : 'Der Kurztext';
    if (value.length > max) return `${what} ist ${value.length} Zeichen lang. Erlaubt sind ${max}.`;
    return field === 'name' ? `Gib den Namen ${langAdverb[lang]} ein.` : `Gib einen Kurztext ${langAdverb[lang]} ein.`;
  }
  const description = /^description\.(de|en)$/.exec(path);
  if (description) {
    const lang = description[1] as Lang;
    const paragraphs = body?.description?.[lang] ?? [];
    // Listed without description (Story 2.5) or PLATZHALTER on www: both come as product_not_listable.
    if (kind === 'product_not_listable') return body?.description && paragraphs.length === 0 ? `Gib mindestens einen Absatz ${langAdverb[lang]} ein.` : PLACEHOLDER_ON_WWW;
    if (paragraphs.length > LIMITS.paragraphs) return `Die Beschreibung hat ${paragraphs.length} Absätze. Erlaubt sind ${LIMITS.paragraphs}.`;
    const long = paragraphs.find((p) => p.length > LIMITS.paragraph);
    if (long) return `Ein Absatz ist ${long.length} Zeichen lang. Erlaubt sind ${LIMITS.paragraph} je Absatz.`;
    return `Gib mindestens einen Absatz ${langAdverb[lang]} ein.`;
  }
  const image = /^images\[(\d+)\](?:\.(rendering|alt)(?:\.(de|en))?)?/.exec(path);
  if (image) {
    const n = Number(image[1]) + 1;
    if (kind === 'invalid_image') return imageText.invalid(n);
    if (image[2] === 'rendering') {
      return kind === 'product_not_listable'
        ? `Bild ${n} ist eine 3D-Darstellung. Auf www braucht ein Artikel im Shop Fotos des echten Teils; wähl «Ausgeblendet», bis Fotos da sind.`
        : 'Die Markierung 3D-Darstellung ist ungültig. Lade den Artikel neu.';
    }
    if (image[2] === 'alt') {
      return kind === 'product_not_listable'
        ? `Die Beschreibung von Bild ${n} enthält ${PLACEHOLDER_MARKER}. Auf www geht das nur bei «Ausgeblendet».`
        : `Beschreib Bild ${n} ${langAdverb[(image[3] ?? 'de') as Lang]}.`;
    }
    return `Bild ${n} passt nicht zum gespeicherten Stand. Lade den Artikel neu.`;
  }
  if (path === 'images') {
    return kind === 'product_not_listable'
      ? 'Ein Artikel im Shop braucht mindestens ein Bild.'
      : 'Die Bilder passen nicht zum gespeicherten Stand. Lade den Artikel neu.';
  }
  if (path === 'status') return 'Wähl einen Status.';
  if (path === 'order') return 'Diese Position hat schon ein anderer Artikel. Lade die Liste neu.';
  if (path === 'groups') return 'Eine gewählte Gruppe gibt es nicht mehr. Lade den Artikel neu.';
  return 'Diese Angabe stimmt nicht.';
}

export function fieldErrors(paths: readonly string[], kind: ProductErrorKind, body?: Partial<ProductBody>): FieldError[] {
  return [...new Set(paths)].map((path) => ({ path, kind, label: fieldLabel(path), message: fieldErrorMessage(path, kind, body) }));
}

/** API errors of a save (body paths) as errors at the slots of the form. */
export function formFieldErrors(form: ProductForm, paths: readonly string[], kind: ProductErrorKind, body?: Partial<ProductBody>): FieldError[] {
  return fieldErrors(paths, kind, body).map((e) => {
    const path = slotPath(form, e.path);
    return path === e.path ? e : { ...e, path, label: fieldLabel(path), message: fieldErrorMessage(path, kind, body) };
  });
}

/** «Speichern geht noch nicht. Bitte korrigier 3 Angaben:» */
export function errorSummaryTitle(count: number): string {
  return `Speichern geht noch nicht. Bitte korrigier ${count === 1 ? '1 Angabe' : `${count} Angaben`}:`;
}

export type FormCheck =
  | { readonly ok: true; readonly body: ProductBody }
  | { readonly ok: false; readonly errors: FieldError[]; readonly body: ProductBody };

/**
 * Check before PUT (with the stored product) or POST (without), with the same rules as the API
 * (checkProductInput, listingBlockers without www rules: the page does not know the stage; www-only blockers
 * come back from the API as product_not_listable). Image paths name slots.
 */
export function checkForm(form: ProductForm, product?: StoredProduct): FormCheck {
  const price = parsePrice(form.price);
  const shipping = parseShipping(form.shipping);
  const body = formBody(form, product, price.ok ? price.value : null, shipping.ok ? shipping.value : null);
  const errors: FieldError[] = [];
  if (!price.ok) errors.push({ path: 'price', kind: 'invalid_product', label: productText.price, message: price.message });
  if (!shipping.ok) errors.push({ path: 'shipping', kind: 'invalid_product', label: productText.shipping, message: shipping.message });
  const checked = checkProductInput(body, product);
  if (!checked.ok) {
    const own = (f: string) => (f === 'price' && !price.ok) || (f === 'shipping' && !shipping.ok);
    errors.push(...formFieldErrors(form, checked.fields.filter((f) => !own(f)), 'invalid_product', body));
  } else if (price.ok && shipping.ok) {
    errors.push(...formFieldErrors(form, listingBlockers(checked.value, { wwwRules: false }), 'product_not_listable', body));
  }
  return errors.length > 0 ? { ok: false, errors, body } : { ok: true, body };
}

// --- New product and image files (Story 2.5) ---------------------------------------------------------------

/**
 * Address proposed from the German name (EXPERIENCE «Adresse im Shop»): lower case, ä→ae, ö→oe, ü→ue, ß→ss,
 * other accents dropped, everything else → «-», no dashes at the ends, at most 60 characters.
 */
export function slugFromName(name: string): string {
  return name
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, '');
}

/** Texts of the image slots (EXPERIENCE «Fehlertexte Artikel», «Zustände Artikel», Flow 7). */
export const imageText = {
  format: 'Diese Datei ist kein Bild im Format JPG, PNG oder WebP.',
  /** «Das Bild ist 14 MB gross. Erlaubt sind höchstens 10 MB.» */
  size: (bytes: number) => `Das Bild ist ${Math.max(Math.round(bytes / (1024 * 1024)), 11)} MB gross. Erlaubt sind höchstens ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`,
  /** «Es haben nur 3 Bilder Platz. 2 Dateien habe ich nicht übernommen.» */
  tooMany: (left: number) => `Es haben nur ${MAX_IMAGES} Bilder Platz. ${left === 1 ? '1 Datei' : `${left} Dateien`} habe ich nicht übernommen.`,
  /** Hint below 1200 px width (no error). */
  small: (width: number) => `Das Bild ist nur ${width} px breit und wirkt auf grossen Bildschirmen unscharf.`,
  uploading: (percent: number) => `Wird hochgeladen … ${Math.round(percent)} %`,
  failed: (file: string) => `${file} kam nicht an. Prüf die Verbindung und versuch es nochmals.`,
  uploadWait: (n: number) => `Speichern geht, sobald Bild ${n} hochgeladen ist.`,
  failedWait: (n: number) => `Speichern geht, sobald Bild ${n} hochgeladen oder entfernt ist.`,
  invalid: (n: number) => `Bild ${n} ist nicht vollständig angekommen. Entferne es und lade es nochmals hoch.`,
  /** Announcement after a move (Flow 7). */
  moved: (index: number) => (index === 0 ? 'Bild ist jetzt Bild 1, Hauptbild.' : `Bild ist jetzt Bild ${index + 1}.`),
  removed: (n: number) => `Bild ${n} entfernt. Wirksam mit dem Speichern.`,
  uploaded: (n: number) => `Bild ${n} hochgeladen. Beschreib es auf Deutsch und Englisch.`,
  /** Upload request refused by the API (code → text). */
  refused: (code: string | undefined) =>
    code === 'invalid_image_type'
      ? imageText.format
      : code === 'image_too_large'
        ? `Das Bild ist zu gross. Erlaubt sind höchstens ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`
        : code === 'too_many_images'
          ? `Es haben nur ${MAX_IMAGES} Bilder Platz. Entferne oder ersetze zuerst ein Bild.`
          : 'Das Hochladen wurde abgelehnt. Lade den Artikel neu und versuch es nochmals.',
} as const;

/** Slot title: «Bild 1 · Hauptbild», «Bild 2 · optional». */
export function slotTitle(index: number): string {
  return index === 0 ? productText.mainImage : `Bild ${index + 1} · ${productText.optional}`;
}

const EXT_OF_NAME: Readonly<Record<string, ImageExt>> = { jpg: 'jpg', jpeg: 'jpg', png: 'png', webp: 'webp' };

export type ImageFileCheck =
  | { readonly ok: true; readonly type: UploadType; readonly width?: number; readonly height?: number }
  | { readonly ok: false; readonly message: string };

/**
 * Browser check of a chosen file before uploading (Flow 7 step 2, «Dateiinhalt zählt»): the first bytes must be
 * JPEG, PNG or WebP and match the declared type and the file name's ending (when given); at most 10 MB.
 */
export function checkImageFile(file: { readonly name: string; readonly type: string; readonly size: number }, bytes: Uint8Array): ImageFileCheck {
  const sniffed = sniffImage(bytes);
  if (!sniffed) return { ok: false, message: imageText.format };
  const ext = SNIFFED_EXT[sniffed.type];
  const type = (Object.keys(UPLOAD_TYPES) as UploadType[]).find((t) => UPLOAD_TYPES[t] === ext)!;
  if (file.type !== '' && file.type !== type && !(file.type === 'image/jpg' && type === 'image/jpeg')) return { ok: false, message: imageText.format };
  const ending = /\.([a-z0-9]+)$/i.exec(file.name)?.[1].toLowerCase();
  if (ending !== undefined && EXT_OF_NAME[ending] !== ext) return { ok: false, message: imageText.format };
  if (file.size > MAX_UPLOAD_BYTES) return { ok: false, message: imageText.size(file.size) };
  return { ok: true, type, ...(sniffed.width && sniffed.height ? { width: sniffed.width, height: sniffed.height } : {}) };
}

/** Size of a variant: the long edge at most `edge` px, aspect kept, never enlarged. */
export function scaledSize(width: number, height: number, edge: number): { width: number; height: number } {
  const long = Math.max(width, height);
  if (long <= edge) return { width, height };
  const factor = edge / long;
  return { width: Math.max(1, Math.round(width * factor)), height: Math.max(1, Math.round(height * factor)) };
}

/** Hints without a block (EXPERIENCE: neutral notice in the editor): renderings and PLATZHALTER on www. */
export function wwwHints(candidate: ListingCandidate): Array<{ title: string; text: string }> {
  const blockers = listingBlockers({ ...candidate, status: 'visible' }, { wwwRules: true });
  const hints: Array<{ title: string; text: string }> = [];
  const rendering = candidate.images.findIndex((i) => i.rendering === true);
  if (rendering !== -1) {
    hints.push({ title: `Bild ${rendering + 1} ist eine 3D-Darstellung.`, text: 'Für den Go-live auf www braucht es Fotos des echten Teils.' });
  }
  if (blockers.some((f) => placeholderBlocker(candidate, f))) {
    hints.push({ title: `Ein Text enthält ${PLACEHOLDER_MARKER}.`, text: 'Auf www blockiert das den Go-live.' });
  }
  return hints;
}

/** Main button: «Speichern und veröffentlichen» for a listed status, «Als Entwurf speichern» for hidden. */
export function saveButtonLabel(status: ProductStatus): string {
  return status === 'hidden' ? productText.draft : productText.publish;
}

/** Sentence under the radio group when the chosen status differs from the saved one (Flow 5). */
export function statusChangeHint(saved: ProductStatus, chosen: ProductStatus): string {
  if (saved === chosen) return '';
  if (chosen === 'hidden') return 'Nach dem Speichern verschwindet der Artikel aus dem Shop. Wer ihn im Warenkorb hat, kann ihn nicht mehr bestellen.';
  if (saved === 'hidden') return 'Nach dem Speichern erscheint der Artikel im Shop.';
  if (chosen === 'sold-out') return 'Nach dem Speichern ist der Artikel nicht mehr bestellbar. Die Produktseite zeigt «Frag per Mail nach».';
  return '';
}

/** Option text of a status; «Verfügbar» names the missing price («Braucht einen Preis.»). */
export function statusOptionText(status: ProductStatus, priceText: string): string {
  return status === 'visible' && priceText.trim() === '' ? `${productStatusText.visible} ${productText.needsPrice}` : productStatusText[status];
}

/** HH:MM in Swiss time. */
export function swissTime(date: string | Date): string {
  return formatDateTime(date).slice(-5);
}

export type SaveState = 'clean' | 'dirty' | 'saving' | 'saved' | 'failed';

/** Text of the save state in the save bar (EXPERIENCE «Speicherstand»). */
export function saveStateText(state: SaveState, status: ProductStatus, savedAt?: string | Date): string {
  const live = status !== 'hidden';
  switch (state) {
    case 'clean':
      return live ? 'Keine Änderungen · live im Shop' : 'Keine Änderungen · ausgeblendet, nicht im Shop';
    case 'dirty':
      return 'Ungespeicherte Änderungen';
    case 'saving':
      return productText.saving;
    case 'saved':
      return `Gespeichert um ${swissTime(savedAt ?? new Date())} · ${live ? 'jetzt live im Shop' : 'ausgeblendet, nicht im Shop'}`;
    case 'failed':
      return 'Nicht gespeichert';
  }
}

/** sessionStorage key of unsaved editor changes kept over a new login (EXPERIENCE «Sitzung abgelaufen»). */
export const DRAFT_KEY = 'du-admin-product-draft';

export function draftText(slug: string, version: number, form: ProductForm): string {
  return JSON.stringify({ slug, version, form });
}

/**
 * The kept form of this product and version, or undefined (other product, other version, broken). A new
 * product keeps its draft under slug «neu», version 0. Stored images come back from the product (by id) with
 * the kept alt texts and 3D mark; every other slot (an upload not saved) comes back empty as «lost»
 * («Bitte nochmals hochladen»), with its alt texts.
 */
export function parseProductDraft(
  text: string | null,
  slug: string,
  version: number,
  images: readonly StoredImage[],
  /** Story 2.6: shipping of a draft kept before the field existed: the product's, or «5.00» for a new one. */
  shipping: string = DEFAULT_SHIPPING_TEXT,
  /** Artikelgruppen: groups of a draft kept before the checkboxes existed: the product's. */
  groups: readonly string[] = [],
): ProductForm | undefined {
  if (!text) return undefined;
  try {
    const d = JSON.parse(text) as { slug?: unknown; version?: unknown; form?: Record<string, unknown> };
    const f = d.form;
    if (d.slug !== slug || d.version !== version || typeof f !== 'object' || f === null) return undefined;
    const pair = (v: unknown): v is Record<Lang, string> =>
      typeof v === 'object' && v !== null && typeof (v as Record<string, unknown>).de === 'string' && typeof (v as Record<string, unknown>).en === 'string';
    if (!['visible', 'sold-out', 'hidden'].includes(f.status as string) || typeof f.price !== 'string' || typeof f.slug !== 'string') return undefined;
    if (f.shipping !== undefined && typeof f.shipping !== 'string') return undefined;
    if (f.groups !== undefined && !(Array.isArray(f.groups) && f.groups.every((g) => typeof g === 'string' && SLUG.test(g)))) return undefined;
    if (!pair(f.name) || !pair(f.short) || !pair(f.description)) return undefined;
    if (!Array.isArray(f.images) || f.images.length > MAX_IMAGES) return undefined;
    const slots: FormImage[] = [];
    for (const [i, raw] of (f.images as unknown[]).entries()) {
      if (typeof raw !== 'object' || raw === null) return undefined;
      const entry = raw as Record<string, unknown>;
      if (!pair(entry.alt)) return undefined;
      const alt = { de: entry.alt.de, en: entry.alt.en };
      const stored = entry.kind === 'stored' ? images.find((image) => image.id === entry.id) : undefined;
      if (entry.kind === 'stored' && !stored) return undefined;
      slots.push(stored ? { ...storedSlot(stored), alt, rendering: entry.rendering === true } : { kind: 'lost', key: `lost-${i}`, alt, rendering: false });
    }
    return {
      status: f.status as ProductStatus,
      price: f.price,
      shipping: typeof f.shipping === 'string' ? f.shipping : shipping,
      slug: f.slug,
      name: { de: f.name.de, en: f.name.en },
      short: { de: f.short.de, en: f.short.en },
      description: { de: f.description.de, en: f.description.en },
      images: slots,
      groups: Array.isArray(f.groups) ? [...new Set(f.groups as string[])].sort() : [...groups].sort(),
    };
  } catch {
    return undefined;
  }
}

/** Inline confirmation of «Artikel löschen …» (Flow 9). */
export function deleteConfirm(product: Pick<StoredProduct, 'name' | 'images'>): { title: string; text: string } {
  const n = product.images.length;
  const subject = n === 0 ? 'Der Artikel verschwindet' : n === 1 ? 'Der Artikel und sein Bild verschwinden' : `Der Artikel und seine ${n} Bilder verschwinden`;
  return {
    title: `«${product.name.de}» löschen?`,
    text: `${subject} sofort aus dem Shop und aus der Verwaltung. Wer ihn im Warenkorb hat, kann ihn nicht mehr bestellen. Bestehende Bestellungen bleiben unverändert. Das lässt sich nicht rückgängig machen.`,
  };
}

/** Sentence of the inline confirmation when leaving the editor with changes («… zu «Bestellungen» wechselst …»). */
export function leaveText(path: string): string {
  const route = parseRoute(path.split('?')[0]);
  const target =
    route.view === 'list' || route.view === 'order'
      ? adminText.navOrders
      : route.view === 'metrics'
        ? adminText.navMetrics
        : route.view === 'products' || route.view === 'product' || route.view === 'product-new'
          ? adminText.navProducts
          : route.view === 'groups' || route.view === 'group' || route.view === 'group-new'
            ? adminText.navGroups
            : route.view === 'windsports'
              ? adminText.navWindsports
              : '';
  return target ? `Wenn du jetzt zu «${target}» wechselst, gehen sie verloren.` : 'Wenn du jetzt wechselst, gehen sie verloren.';
}

// --- Change log -------------------------------------------------------------------------------------------

/** Who changed something: the signed-in operator as e-mail, the seed as «Übernahme», others as stored. */
export function actorName(by: string, me: AdminUser): string {
  if (by === 'seed') return productText.seedActor;
  if (me.username && by === me.username) return me.email ?? by;
  return by;
}

export const changedFieldLabel: Readonly<Record<string, string>> = {
  status: 'Status',
  price: 'Preis',
  shipping: 'Versand',
  name: 'Name',
  short: 'Kurztext',
  description: 'Beschreibung',
  images: 'Bilder',
  order: 'Reihenfolge',
  groups: 'Gruppen',
};

const actionLabel: Readonly<Record<ProductLogEntry['action'], string>> = {
  create: 'Angelegt',
  update: 'Geändert',
  delete: 'Gelöscht',
  reorder: 'Reihenfolge geändert',
  seed: 'Übernommen',
};

export interface LogLine {
  readonly when: string;
  readonly who: string;
  readonly what: string;
}

/** One line of «Änderungsprotokoll»: Swiss time, who, action with changed fields, version from → to. */
export function logLine(entry: ProductLogEntry, me: AdminUser): LogLine {
  const fields = [...new Set((entry.changed ?? []).map((f) => changedFieldLabel[f.split(/[.[]/)[0]] ?? f))];
  const parts = [entry.action === 'update' && fields.length > 0 ? `${actionLabel.update}: ${fields.join(', ')}` : (actionLabel[entry.action] ?? entry.action)];
  if (entry.fromVersion !== undefined && entry.toVersion !== undefined) parts.push(`Version ${entry.fromVersion} → ${entry.toVersion}`);
  else if (entry.toVersion !== undefined) parts.push(`Version ${entry.toVersion}`);
  else if (entry.fromVersion !== undefined) parts.push(`Version ${entry.fromVersion}`);
  return { when: formatDateTime(entry.at), who: actorName(entry.by, me), what: parts.join(' · ') };
}

// ---------------------------------------------------------------------------------------------------------
// Windsports (Story 6.3, AD-43, AD-45, E06-REQ-43 to E06-REQ-47): counts per month as bar charts and a table,
// breakdowns per month (top 10 plus «Übrige»), and the map points on the world map /admin/windsports-world.svg.
// Everything comes from the report of GET /api/admin/windsports: sums and rounded points, never an id.

export const windsportsText = {
  title: 'Windsports',
  lead: 'Aufrufe der Windsports-App aus der Tabelle windsports-events, serverseitig gezählt nach den Regeln der Kennzahlen der Microseite. Nur Summen, keine einzelnen Einträge. Monat = Monat des Aktivitätsstarts.',
  loadError: 'Die Auswertung liess sich nicht laden.',
  loadErrorText: 'Versuch es in einer Minute nochmals.',
  tableMissing: 'Tabelle fehlt noch',
  tableMissingText:
    'Die Tabelle windsports-events gibt es noch nicht. Sie entsteht mit dem Stack windsports-backend (Runbook Schritt 3); danach erscheinen hier die Zahlen.',
  empty: 'Noch keine Daten',
  emptyText: 'Die Tabelle enthält noch keine gültige Session. Sobald die App Aufrufe schreibt, erscheinen hier Diagramme und Karte.',
  tileSessions: 'Sessions',
  tileWatches: 'Uhren',
  tileCountries: 'Länder',
  tileLastMonth: 'Neuester Monat',
  watchesSub: 'verschiedene Uhren',
  countriesSub: 'mit mindestens einer Session',
  noMonth: 'kein Monat mit Datum',
  chartSessions: 'Sessions pro Monat',
  chartWatches: 'Uhren pro Monat',
  monthColumns: ['Monat', 'Sessions', 'Uhren'],
  breakdownTitle: 'Aufschlüsselung',
  monthSelect: 'Monat',
  allMonths: 'Alle Monate',
  breakdownColumns: ['Sessions', 'Anteil'],
  activities: 'Aktivität',
  appVersions: 'App-Version',
  watchModels: 'Uhrenmodell',
  countries: 'Land',
  unknown: 'unbekannt',
  others: 'Übrige',
  noSessions: 'Keine Sessions in diesem Monat.',
  mapTitle: 'Karte der Spots',
  mapLead:
    'Koordinaten auf 3 Nachkommastellen gerundet (etwa 100 m), ohne Uhren-ID. Kreisgrösse nach Anzahl Sessions. Zoomen mit Mausrad oder + und −, verschieben durch Ziehen.',
  mapControls: 'Kartenansicht',
  viewWorld: 'Welt',
  viewEurope: 'Europa',
  zoomIn: 'Vergrössern',
  zoomOut: 'Verkleinern',
  mapSource: 'Kartendaten: Natural Earth',
  mapLabel: 'Weltkarte mit den Spots der Windsports-Sessions',
  noPoints: 'Keine Session mit gültiger Koordinate.',
} as const;

/** Path of the world map (static file of the build, own domain). */
export const WORLD_MAP_PATH = '/admin/windsports-world.svg';
/** Viewbox of the world map and the points: Equal Earth (site/src/map-projection.ts), the same formula as the map file. */
export const WORLD_VIEWBOX = { width: MAP_WIDTH, height: MAP_HEIGHT } as const;
/** Radius of a map point in the whole-map view (viewBox units), by the square root of its share of the largest point. */
export const POINT_RADIUS = { min: 2, max: 11 } as const;
/** Zoom of the map: largest factor, step of «+» / «−» and the mouse wheel. */
export const MAP_ZOOM = { max: 24, step: 1.6 } as const;
/** Viewbox of the bar charts. */
export const CHART_VIEWBOX = { width: 600, height: 160 } as const;
/** Rows of a breakdown before «Übrige». */
export const BREAKDOWN_TOP = 10;

/** Visible part of the map (an SVG viewBox), always with the aspect ratio of the whole map. */
export interface MapBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Keeps a box inside the map: at most the whole map, at least 1/MAP_ZOOM.max of it, never beyond an edge. */
export function clampMapBox(box: MapBox): MapBox {
  const width = Math.min(WORLD_VIEWBOX.width, Math.max(WORLD_VIEWBOX.width / MAP_ZOOM.max, box.width));
  const height = (width * WORLD_VIEWBOX.height) / WORLD_VIEWBOX.width;
  const x = Math.min(WORLD_VIEWBOX.width - width, Math.max(0, box.x + (box.width - width) / 2));
  const y = Math.min(WORLD_VIEWBOX.height - height, Math.max(0, box.y + (box.height - height) / 2));
  return { x: round2(x), y: round2(y), width: round2(width), height: round2(height) };
}

/** Zooms by `factor` (> 1 = closer) around the point fx, fy (0..1 of the box, default the middle). */
export function zoomMapBox(box: MapBox, factor: number, fx = 0.5, fy = 0.5): MapBox {
  const width = box.width / factor;
  const height = box.height / factor;
  const px = box.x + fx * box.width;
  const py = box.y + fy * box.height;
  return clampMapBox({ x: px - fx * width, y: py - fy * height, width, height });
}

/** Moves the box by dx, dy (viewBox units), kept inside the map. */
export function panMapBox(box: MapBox, dx: number, dy: number): MapBox {
  return clampMapBox({ ...box, x: box.x + dx, y: box.y + dy });
}

/** Zoom factor of a box (1 = whole map). */
export function mapZoom(box: MapBox): number {
  return WORLD_VIEWBOX.width / box.width;
}

/** Radius of a point at a zoom: shrinks with the zoom, slower than the map grows, so spots separate. */
export function pointRadiusAt(r: number, zoom: number): number {
  return round2(r / Math.pow(zoom, 0.75));
}

/** «33'214»: thousands with an apostrophe (de-CH). */
export function formatCount(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

/** «1 Session», «12 Sessions». */
export function sessionsText(n: number): string {
  return n === 1 ? '1 Session' : `${formatCount(n)} Sessions`;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** German name of a country code (Intl.DisplayNames), the code when unknown, «unbekannt» for "". */
export function countryName(code: string): string {
  if (code === '') return windsportsText.unknown;
  try {
    const name = new Intl.DisplayNames(['de-CH', 'de'], { type: 'region' }).of(code);
    return name && name !== code ? name.replace(/ß/g, 'ss') : code;
  } catch {
    return code;
  }
}

export interface BarView {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Tooltip (<title>): «November 2026: 12 Sessions». */
  readonly title: string;
}

export interface ChartView {
  readonly title: string;
  readonly max: number;
  readonly bars: BarView[];
  /** Axis: first and last month, maximum. */
  readonly first: string;
  readonly last: string;
}

export interface BreakdownRow {
  readonly label: string;
  readonly sessions: number;
  /** «42 %» of the sessions of the selection. */
  readonly share: string;
  /** 0..1 of the largest row, for the bar. */
  readonly ratio: number;
}

export interface BreakdownSection {
  readonly title: string;
  readonly rows: BreakdownRow[];
}

export interface MapPointView {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly title: string;
}

export interface WindsportsView {
  readonly tiles: Tile[];
  readonly sessionsChart: ChartView;
  readonly watchesChart: ChartView;
  /** Month table: month, sessions, watches. */
  readonly rows: string[][];
  /** Options of the month selection: «Alle Monate» (value "") first, then the months newest first. */
  readonly options: Array<{ value: string; label: string }>;
  /** Breakdowns per option value ("" = all months). */
  readonly breakdowns: ReadonlyMap<string, BreakdownSection[]>;
  readonly points: MapPointView[];
  /** Note on sessions without date, "" when there are none. */
  readonly undatedNote: string;
  readonly generatedAt: string;
}

/** Bars of one series, heights relative to the maximum of the series. */
function chart(title: string, report: WindsportsReport, value: (m: WindsportsReport['months'][number]) => number, unit: (n: number) => string): ChartView {
  const months = report.months;
  const max = Math.max(0, ...months.map(value));
  const slot = months.length > 0 ? CHART_VIEWBOX.width / months.length : CHART_VIEWBOX.width;
  const width = round2(slot * 0.7);
  const bars = months.map((m, i) => {
    const height = max > 0 ? round2((value(m) / max) * CHART_VIEWBOX.height) : 0;
    return { x: round2(i * slot + (slot - width) / 2), y: round2(CHART_VIEWBOX.height - height), width, height, title: `${monthName(m.month)}: ${unit(value(m))}` };
  });
  return {
    title,
    max,
    bars,
    first: months.length > 0 ? monthName(months[0].month) : '',
    last: months.length > 0 ? monthName(months[months.length - 1].month) : '',
  };
}

function breakdownRows(breakdown: Breakdown, label: (key: string) => string): BreakdownRow[] {
  const total = breakdown.reduce((sum, b) => sum + b.sessions, 0);
  const top = breakdown.slice(0, BREAKDOWN_TOP).map((b) => ({ label: label(b.key), sessions: b.sessions }));
  const rest = breakdown.slice(BREAKDOWN_TOP).reduce((sum, b) => sum + b.sessions, 0);
  if (rest > 0) top.push({ label: windsportsText.others, sessions: rest });
  const largest = Math.max(0, ...top.map((r) => r.sessions));
  return top.map((r) => ({
    ...r,
    share: total > 0 ? `${Math.round((r.sessions / total) * 100)} %` : '–',
    ratio: largest > 0 ? round2(r.sessions / largest) : 0,
  }));
}

const plainKey = (key: string) => (key === '' ? windsportsText.unknown : key);

/**
 * Watch models by Garmin device name (shared/src/garmin-devices.ts): part numbers with the same name are
 * summed into one row; an unknown part number keeps its raw value, "" stays «unbekannt». Sorted as the
 * report (sessions descending, then name).
 */
export function watchModelBreakdown(breakdown: Breakdown): Breakdown {
  const sums = new Map<string, number>();
  for (const b of breakdown) {
    const key = b.key === '' ? '' : watchModelLabel(b.key);
    sums.set(key, (sums.get(key) ?? 0) + b.sessions);
  }
  return [...sums]
    .map(([key, sessions]) => ({ key, sessions }))
    .sort((a, b) => b.sessions - a.sessions || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

function sections(b: WindsportsReport['overall']): BreakdownSection[] {
  return [
    { title: windsportsText.activities, rows: breakdownRows(b.activities, plainKey) },
    { title: windsportsText.appVersions, rows: breakdownRows(b.appVersions, plainKey) },
    { title: windsportsText.watchModels, rows: breakdownRows(watchModelBreakdown(b.watchModels), plainKey) },
    { title: windsportsText.countries, rows: breakdownRows(b.countries, countryName) },
  ];
}

/** Pure view of the report: tiles, two bar charts, month table, breakdowns per month, map points. */
export function windsportsView(report: WindsportsReport): WindsportsView {
  const months = report.months;
  const last = months[months.length - 1];
  const tiles: Tile[] = [
    { label: windsportsText.tileSessions, value: formatCount(report.totals.sessions), sub: months.length > 0 ? `seit ${monthName(months[0].month)}` : windsportsText.noMonth },
    { label: windsportsText.tileWatches, value: formatCount(report.totals.watches), sub: windsportsText.watchesSub },
    { label: windsportsText.tileCountries, value: formatCount(report.totals.countries), sub: windsportsText.countriesSub },
    {
      label: windsportsText.tileLastMonth,
      value: last ? formatCount(last.sessions) : '–',
      sub: last ? `${monthName(last.month)}, ${last.watches === 1 ? '1 Uhr' : `${formatCount(last.watches)} Uhren`}` : windsportsText.noMonth,
    },
  ];
  const breakdowns = new Map<string, BreakdownSection[]>([['', sections(report.overall)]]);
  for (const m of months) breakdowns.set(m.month, sections(m));
  const maxPoint = report.points.reduce((max, p) => Math.max(max, p.sessions), 0);
  const points = report.points
    .filter((p) => p.lat >= MAP_SOUTH && p.lat <= MAP_NORTH)
    .map((p) => {
      const [x, y] = projectLonLat(p.lon, p.lat);
      return {
        cx: round2(x),
        cy: round2(y),
        r: round2(POINT_RADIUS.min + (POINT_RADIUS.max - POINT_RADIUS.min) * Math.sqrt(maxPoint > 0 ? p.sessions / maxPoint : 0)),
        title: sessionsText(p.sessions),
      };
    });
  const undated = report.totals.undatedSessions;
  return {
    tiles,
    sessionsChart: chart(windsportsText.chartSessions, report, (m) => m.sessions, sessionsText),
    watchesChart: chart(windsportsText.chartWatches, report, (m) => m.watches, (n) => (n === 1 ? '1 Uhr' : `${formatCount(n)} Uhren`)),
    rows: months.map((m) => [monthName(m.month), formatCount(m.sessions), formatCount(m.watches)]),
    options: [{ value: '', label: windsportsText.allMonths }, ...[...months].reverse().map((m) => ({ value: m.month, label: monthName(m.month) }))],
    breakdowns,
    points,
    undatedNote:
      undated === 0
        ? ''
        : `${undated === 1 ? '1 Session hat' : `${formatCount(undated)} Sessions haben`} kein gültiges Datum: in den Summen, in «Alle Monate» und auf der Karte, aber in keinem Monat.`,
    generatedAt: `Stand ${formatDateTime(report.generatedAt)}`,
  };
}
