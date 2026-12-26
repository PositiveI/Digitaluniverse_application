// Status machine (arch «Status machine») and dates of an order in Europe/Zurich (AD-18, E04-REQ-54/55).
import { describe, expect, it } from 'vitest';
import { formatLongDate, formatShortDate, paymentDeadline, zurichYear } from '../src/dates.ts';
import {
  cancelReasonOf,
  cancelReasons,
  canTransition,
  INITIAL_STATUS,
  isCancelReason,
  isFinal,
  isOrderStatus,
  MAX_CANCEL_NOTE_LENGTH,
  normalizeCancelNote,
  orderStatuses,
} from '../src/order-status.ts';

describe('Storno-Grund', () => {
  it('knows exactly the reasons unpaid and customer_request', () => {
    expect(cancelReasons).toEqual(['unpaid', 'customer_request']);
    expect(isCancelReason('unpaid')).toBe(true);
    expect(isCancelReason('customer_request')).toBe(true);
    for (const value of ['', 'other', 'UNPAID', undefined, null, 1]) expect(isCancelReason(value)).toBe(false);
  });

  it('an order without (valid) reason counts as unpaid', () => {
    expect(cancelReasonOf({})).toBe('unpaid');
    expect(cancelReasonOf({ cancelReason: 'x' })).toBe('unpaid');
    expect(cancelReasonOf({ cancelReason: 'customer_request' })).toBe('customer_request');
  });

  it('normalizes the note: line breaks as LF, tab as space, control characters removed, trimmed, empty = none', () => {
    expect(normalizeCancelNote('  a\r\nb\rc\td\u0000\u0007\u001b\u007f\u0085 e  ')).toEqual({ ok: true, value: 'a\nb\nc de' });
    expect(normalizeCancelNote(' \n\t ')).toEqual({ ok: true });
    expect(normalizeCancelNote('')).toEqual({ ok: true });
  });

  it('takes at most 1000 characters after normalizing', () => {
    expect(MAX_CANCEL_NOTE_LENGTH).toBe(1000);
    expect(normalizeCancelNote(` ${'x'.repeat(1000)} `)).toEqual({ ok: true, value: 'x'.repeat(1000) });
    expect(normalizeCancelNote('x'.repeat(1001))).toEqual({ ok: false });
  });
});

describe('order status', () => {
  it('starts with ordered', () => {
    expect(INITIAL_STATUS).toBe('ordered');
  });

  it('allows only the forward path and cancelling an unpaid order', () => {
    expect(canTransition('ordered', 'paid')).toBe(true);
    expect(canTransition('ordered', 'cancelled')).toBe(true);
    expect(canTransition('paid', 'production')).toBe(true);
    expect(canTransition('production', 'shipped')).toBe(true);
    expect(canTransition('ordered', 'shipped')).toBe(false);
    expect(canTransition('paid', 'cancelled')).toBe(false);
    expect(canTransition('shipped', 'ordered')).toBe(false);
  });

  it('shipped and cancelled are final', () => {
    expect(orderStatuses.filter(isFinal)).toEqual(['shipped', 'cancelled']);
    expect(isOrderStatus('paid')).toBe(true);
    expect(isOrderStatus('lost')).toBe(false);
  });
});

describe('dates', () => {
  it('the order number year is the year in Zurich', () => {
    expect(zurichYear(new Date('2026-12-31T23:30:00Z'))).toBe(2027);
    expect(zurichYear(new Date('2026-12-31T22:30:00Z'))).toBe(2026);
  });

  it('payment deadline is 14 days after the order, written out per language', () => {
    const deadline = paymentDeadline('2026-12-25T09:00:00.000Z');
    expect(deadline.toISOString()).toBe('2027-01-08T09:00:00.000Z');
    expect(formatLongDate(deadline, 'de')).toBe('Freitag, 8. Januar 2027');
    expect(formatLongDate(deadline, 'en')).toBe('Friday, 8 January 2027');
    expect(formatShortDate(deadline, 'de')).toBe('08.01.2027');
  });

  it('adds 14 calendar days in Zurich across the March change (CET -> CEST)', () => {
    // 2027-03-20 23:30 in Zurich -> 2027-04-03 23:30 CEST.
    const deadline = paymentDeadline('2027-03-20T22:30:00.000Z');
    expect(deadline.toISOString()).toBe('2027-04-03T21:30:00.000Z');
    expect(formatLongDate(deadline, 'de')).toBe('Samstag, 3. April 2027');
  });

  it('adds 14 calendar days in Zurich across the October change (CEST -> CET)', () => {
    // 2027-10-21 00:30 CEST in Zurich -> 2027-11-04 00:30 CET.
    const deadline = paymentDeadline('2027-10-20T22:30:00.000Z');
    expect(deadline.toISOString()).toBe('2027-11-03T23:30:00.000Z');
    expect(formatLongDate(deadline, 'en')).toBe('Thursday, 4 November 2027');
  });
});
