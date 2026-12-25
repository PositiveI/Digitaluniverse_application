// Metrics of the admin (AD-22, E04-REQ-33, OKR-1, OKR-2, OKR-5) and the deadline line of an order
// (E04-REQ-56, EXPERIENCE «Verwaltung»). One source of rules for the admin page and the tests.
// Months are calendar months in Europe/Zurich; times are stored in UTC. No Node API: runs in the browser.
import { addZurichDays, formatWeekdayDayMonth, PAYMENT_DAYS, SHIPPING_DAYS, zurichDayDiff, zurichMonth } from './dates.ts';
import type { OrderStatus } from './order-status.ts';

/** What the metrics need of an order (OrderAdminView in contract.yaml). */
export interface MetricOrder {
  readonly orderNumber: string;
  readonly status: OrderStatus;
  readonly timestamps: {
    readonly ordered: string;
    readonly paid?: string;
    readonly production?: string;
    readonly shipped?: string;
    readonly cancelled?: string;
  };
  readonly knownPerson: boolean;
  readonly isTest: boolean;
}

/** OKR-5 limit: shipped at most 7 × 24 h after the payment. */
export const SHIP_LIMIT_MS = SHIPPING_DAYS * 24 * 60 * 60 * 1000;
/** OKR-2 targets (epic OKR table): passable, good, excellent paid orders per month. */
export const OKR2_TARGETS = { passable: 2, good: 5, excellent: 15 } as const;

export interface ShipRate {
  /** Paid in the month and shipped within 7 × 24 h. */
  readonly onTime: number;
  /** Paid in the month and shipped, or paid more than 7 × 24 h ago (AD-22). */
  readonly due: number;
  /** onTime / due as a fraction 0..1; null when nothing is due. */
  readonly rate: number | null;
}

export interface MonthRow {
  /** YYYY-MM in Europe/Zurich. */
  readonly month: string;
  /** Ordered in the month, cancelled orders excluded (they count only in «cancelled»). */
  readonly ordered: number;
  /** Paid in the month. */
  readonly paid: number;
  /** Paid in the month by a person the operator does not know (OKR-1). */
  readonly paidForeign: number;
  /** Shipped in the month. */
  readonly shipped: number;
  /** OKR-5 of the orders paid in the month (AD-22). */
  readonly shipRate: ShipRate;
  /** Cancelled in the month. */
  readonly cancelled: number;
}

export interface Metrics {
  readonly launchDate: string;
  /** OKR-1: earliest paid order with knownPerson = false; days from launchDate (Zurich calendar days). */
  readonly firstForeign: { readonly orderNumber: string; readonly paidAt: string; readonly days: number } | null;
  /** OKR-2: mean of paid orders over months 4 to 6 after the launch month (month 1); null until month 6 is over. */
  readonly paidMean: { readonly months: readonly string[]; readonly mean: number | null };
  /** OKR-5 of the current month (by payment month, AD-22). */
  readonly currentMonth: string;
  readonly currentShipRate: ShipRate;
  /** Paid orders in the current month (OKR-2 tile of the list). */
  readonly currentPaid: number;
  /** One row per month from the launch month (or the earliest data) to the current month, newest first. */
  readonly months: readonly MonthRow[];
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date YYYY-MM-DD (2027-13-40 and 2027-02-30 are not). */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value;
}

/** Month YYYY-MM shifted by n months. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}

function monthsBetween(from: string, to: string): string[] {
  const list: string[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) list.push(m);
  return list;
}

function shipRate(paidInMonth: readonly MetricOrder[], now: Date): ShipRate {
  let onTime = 0;
  let due = 0;
  for (const o of paidInMonth) {
    const paid = Date.parse(o.timestamps.paid!);
    const shipped = o.timestamps.shipped ? Date.parse(o.timestamps.shipped) : undefined;
    if (shipped === undefined && now.getTime() - paid <= SHIP_LIMIT_MS) continue;
    due += 1;
    if (shipped !== undefined && shipped - paid <= SHIP_LIMIT_MS) onTime += 1;
  }
  return { onTime, due, rate: due === 0 ? null : onTime / due };
}

/** Metrics after AD-22: test orders never count; cancelled orders count only as cancelled. */
export function computeMetrics(all: readonly MetricOrder[], launchDate: string, now: Date): Metrics {
  if (!isIsoDate(launchDate)) throw new Error(`launchDate "${launchDate}" is not a date YYYY-MM-DD`);
  const orders = all.filter((o) => !o.isTest);
  const currentMonth = zurichMonth(now);
  const launchMonth = launchDate.slice(0, 7);
  const paidIn = (month: string) => orders.filter((o) => o.timestamps.paid && zurichMonth(o.timestamps.paid) === month);

  let firstForeign: Metrics['firstForeign'] = null;
  for (const o of orders) {
    if (o.knownPerson || !o.timestamps.paid) continue;
    if (!firstForeign || Date.parse(o.timestamps.paid) < Date.parse(firstForeign.paidAt)) {
      firstForeign = { orderNumber: o.orderNumber, paidAt: o.timestamps.paid, days: zurichDayDiff(`${launchDate}T12:00:00Z`, o.timestamps.paid) };
    }
  }

  const meanMonths = [addMonths(launchMonth, 3), addMonths(launchMonth, 4), addMonths(launchMonth, 5)];
  const meanDone = currentMonth > meanMonths[2];
  const paidMean = {
    months: meanMonths,
    mean: meanDone ? meanMonths.reduce((sum, m) => sum + paidIn(m).length, 0) / meanMonths.length : null,
  };

  const stamps = orders.flatMap((o) => Object.values(o.timestamps).filter((t): t is string => typeof t === 'string'));
  const earliest = stamps.reduce((min, t) => (zurichMonth(t) < min ? zurichMonth(t) : min), launchMonth);
  const latest = stamps.reduce((max, t) => (zurichMonth(t) > max ? zurichMonth(t) : max), currentMonth);
  const months = monthsBetween(earliest, latest)
    .reverse()
    .map((month): MonthRow => {
      const paid = paidIn(month);
      const inMonth = (t?: string) => t !== undefined && zurichMonth(t) === month;
      return {
        month,
        ordered: orders.filter((o) => o.status !== 'cancelled' && inMonth(o.timestamps.ordered)).length,
        paid: paid.length,
        paidForeign: paid.filter((o) => !o.knownPerson).length,
        shipped: orders.filter((o) => inMonth(o.timestamps.shipped)).length,
        shipRate: shipRate(paid, now),
        cancelled: orders.filter((o) => inMonth(o.timestamps.cancelled)).length,
      };
    });

  return {
    launchDate,
    firstForeign,
    paidMean,
    currentMonth,
    currentShipRate: shipRate(paidIn(currentMonth), now),
    currentPaid: paidIn(currentMonth).length,
    months,
  };
}

const MONTHS_DE = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

/** «Januar 2027» for YYYY-MM; withYear false gives «Januar». */
export function monthName(month: string, withYear = true): string {
  const [y, m] = month.split('-').map(Number);
  return withYear ? `${MONTHS_DE[m - 1]} ${y}` : MONTHS_DE[m - 1];
}

/** «100 %», «67 %»; null -> «–». */
export function formatRate(rate: number | null): string {
  return rate === null ? '–' : `${Math.round(rate * 100)} %`;
}

export interface DueLine {
  readonly text: string;
  /** error: payment overdue (day 14 on, «Storno fällig») or shipping deadline tomorrow, today or past. */
  readonly level: 'normal' | 'error';
}

/**
 * Deadline line of an order in list and detail (EXPERIENCE «Fristzeile», E04-REQ-56):
 * ordered -> «wartet auf Zahlung seit N Tagen», from day 14 in error with «Storno fällig»;
 * paid or production -> «Versand bis <date>» (payment + 7 calendar days), in error from 1 day before.
 * shipped and cancelled have none. Only a display: the system never cancels by itself (E04-REQ-57).
 */
export function dueLine(order: Pick<MetricOrder, 'status' | 'timestamps'>, now: Date): DueLine | null {
  if (order.status === 'ordered') {
    const days = zurichDayDiff(order.timestamps.ordered, now);
    const since = days <= 0 ? 'seit heute' : days === 1 ? 'seit 1 Tag' : `seit ${days} Tagen`;
    const overdue = days >= PAYMENT_DAYS;
    return { text: `wartet auf Zahlung ${since}${overdue ? ' · Storno fällig' : ''}`, level: overdue ? 'error' : 'normal' };
  }
  if ((order.status === 'paid' || order.status === 'production') && order.timestamps.paid) {
    const deadline = addZurichDays(order.timestamps.paid, SHIPPING_DAYS);
    const left = zurichDayDiff(now, deadline);
    const date = formatWeekdayDayMonth(deadline);
    const text =
      left < 0 ? `Versand überfällig, Frist war ${date}` : left === 0 ? `Versand bis heute, ${date}` : left === 1 ? `Versand bis morgen, ${date}` : `Versand bis ${date}`;
    return { text, level: left <= 1 ? 'error' : 'normal' };
  }
  return null;
}

/** Days an order has been waiting for its payment (tile «Offene Zahlungen»). */
export function waitingDays(orderedAt: string, now: Date): number {
  return Math.max(0, zurichDayDiff(orderedAt, now));
}
