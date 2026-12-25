// Admin /admin/ (Story 2.3, AD-21, EXPERIENCE «Verwaltung», mockup verwaltung.html): German texts and the
// pure view logic of list, detail and metrics. No DOM here: site/src/scripts/admin/ builds the page from
// these values with textContent only. Rules for deadlines and metrics come from shared/src/metrics.ts.
import { addZurichDays, formatDateTime, formatDayMonth, formatWeekdayDayMonth, PAYMENT_DAYS, SHIPPING_DAYS, zurichDate } from '../../shared/src/dates.ts';
import { computeMetrics, dueLine, formatRate, monthName, OKR2_TARGETS, waitingDays, type DueLine, type Metrics } from '../../shared/src/metrics.ts';
import type { OrderStatus } from '../../shared/src/order-status.ts';
import { formatAmount, formatChf } from '../../shared/src/products.ts';

/** Order as GET /api/admin/orders returns it (contract.yaml OrderAdminView). */
export interface AdminOrder {
  readonly orderNumber: string;
  readonly status: OrderStatus;
  readonly lang: 'de' | 'en';
  readonly customer: { readonly name: string; readonly email: string };
  readonly address: { readonly street: string; readonly extra?: string; readonly zip: string; readonly city: string; readonly country: string };
  readonly items: ReadonlyArray<{ readonly slug: string; readonly name: { readonly de: string; readonly en: string }; readonly unitPrice: number; readonly quantity: number; readonly lineTotal: number }>;
  readonly total: number;
  readonly timestamps: { readonly ordered: string; readonly paid?: string; readonly production?: string; readonly shipped?: string; readonly cancelled?: string };
  readonly trackingNumber?: string;
  readonly knownPerson: boolean;
  readonly isTest: boolean;
  readonly mailLog: ReadonlyArray<{ readonly template: string; readonly at: string; readonly ok: boolean; readonly errorCode?: string }>;
}

export const ADMIN_BASE = '/admin/';
export const METRICS_PATH = '/admin/kennzahlen';
export const orderPath = (orderNumber: string) => `/admin/orders/${orderNumber}`;

export const adminText = {
  title: 'Verwaltung',
  navLabel: 'Verwaltung',
  navOrders: 'Bestellungen',
  navMetrics: 'Kennzahlen',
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

export type Route = { view: 'list' } | { view: 'order'; orderNumber: string } | { view: 'metrics' } | { view: 'notfound' };

export function parseRoute(pathname: string): Route {
  const path = pathname.replace(/\/+$/, '');
  if (path === '/admin' || path === '') return { view: 'list' };
  if (path === '/admin/kennzahlen') return { view: 'metrics' };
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
