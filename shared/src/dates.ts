// Dates of an order: stored in UTC (ISO 8601), the order number year and the dates shown to buyers
// in Europe/Zurich (AD-18, E04-REQ-54/55). No Node API: also used by the confirmation page.
import type { Lang } from './products.ts';

export const ZONE = 'Europe/Zurich';
/** Payment term in days from the order (D-9). */
export const PAYMENT_DAYS = 14;
/** Calendar year of the instant in Europe/Zurich (order number DU-<JJJJ>-<NNNN>). */
export function zurichYear(date: Date): number {
  return Number(new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric' }).format(date));
}

/** Wall-clock time in Europe/Zurich of an instant, as if it were UTC (milliseconds). */
function zurichWallMs(ms: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(ms));
  const n = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'), ms % 1000);
}

/**
 * The same wall-clock time in Europe/Zurich n calendar days later, so a date shown to people stays right
 * when the days cross a daylight-saving change (payment term +14, shipping deadline +7).
 */
export function addZurichDays(date: string | Date, days: number): Date {
  const start = new Date(date).getTime();
  const wall = new Date(zurichWallMs(start));
  wall.setUTCDate(wall.getUTCDate() + days);
  const target = wall.getTime();
  // Zurich wall time -> UTC: subtract the offset, then correct once with the offset at the result.
  let utc = target - (zurichWallMs(start) - start);
  utc = target - (zurichWallMs(utc) - utc);
  return new Date(utc);
}

/** End of the payment term: 14 calendar days after the order in Europe/Zurich (D-9). */
export function paymentDeadline(orderedAt: string | Date): Date {
  return addZurichDays(orderedAt, PAYMENT_DAYS);
}

/** Shipping promise in days from the payment (INV-2, mail «paid», admin deadline line). */
export const SHIPPING_DAYS = 7;

/** Latest shipping date: 7 calendar days after the payment in Europe/Zurich (mail «paid», E04-REQ-29). */
export function shippingDeadline(paidAt: string | Date): Date {
  return addZurichDays(paidAt, SHIPPING_DAYS);
}

/** Calendar date in Europe/Zurich as YYYY-MM-DD. */
export function zurichDate(date: string | Date): string {
  return new Date(zurichWallMs(new Date(date).getTime())).toISOString().slice(0, 10);
}

/** Calendar month in Europe/Zurich as YYYY-MM (metrics, AD-22). */
export function zurichMonth(date: string | Date): string {
  return zurichDate(date).slice(0, 7);
}

/** Whole calendar days from the date of a to the date of b, both in Europe/Zurich (b later = positive). */
export function zurichDayDiff(a: string | Date, b: string | Date): number {
  return Math.round((Date.parse(zurichDate(b)) - Date.parse(zurichDate(a))) / 86_400_000);
}

const WEEKDAYS_DE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

/** Short date for the admin (German only, AD-21) in Europe/Zurich: «15.01.». */
export function formatDayMonth(date: string | Date): string {
  const [, month, day] = zurichDate(date).split('-');
  return `${day}.${month}.`;
}

/** «Fr 15.01.» in Europe/Zurich. */
export function formatWeekdayDayMonth(date: string | Date): string {
  const wall = new Date(zurichWallMs(new Date(date).getTime()));
  return `${WEEKDAYS_DE[wall.getUTCDay()]} ${formatDayMonth(date)}`;
}

/** «01.01. 14:32» in Europe/Zurich (status track and mail log of the admin). */
export function formatDateTime(date: string | Date): string {
  const wall = new Date(zurichWallMs(new Date(date).getTime())).toISOString();
  return `${formatDayMonth(date)} ${wall.slice(11, 16)}`;
}

/** Long date in Europe/Zurich: DE «Freitag, 8. Januar 2027», EN «Friday, 8 January 2027». */
export function formatLongDate(date: Date, lang: Lang): string {
  const parts = new Intl.DateTimeFormat(lang === 'de' ? 'de-CH' : 'en-GB', {
    timeZone: ZONE,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '';
  return lang === 'de'
    ? `${part('weekday')}, ${part('day')}. ${part('month')} ${part('year')}`
    : `${part('weekday')}, ${part('day')} ${part('month')} ${part('year')}`;
}

/** Short date in Europe/Zurich: DE «25.12.2026», EN «25/12/2026». */
export function formatShortDate(date: Date, lang: Lang): string {
  return new Intl.DateTimeFormat(lang === 'de' ? 'de-CH' : 'en-GB', {
    timeZone: ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(date);
}
