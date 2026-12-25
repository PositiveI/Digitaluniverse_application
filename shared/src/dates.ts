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
 * End of the payment term: the same wall-clock time in Europe/Zurich 14 calendar days after the order,
 * so the date shown stays right when the 14 days cross a daylight-saving change.
 */
export function paymentDeadline(orderedAt: string | Date): Date {
  const ordered = new Date(orderedAt).getTime();
  const wall = new Date(zurichWallMs(ordered));
  wall.setUTCDate(wall.getUTCDate() + PAYMENT_DAYS);
  const target = wall.getTime();
  // Zurich wall time -> UTC: subtract the offset, then correct once with the offset at the result.
  let utc = target - (zurichWallMs(ordered) - ordered);
  utc = target - (zurichWallMs(utc) - utc);
  return new Date(utc);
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
