// Dates in Europe/Zurich (Story 2.3): +n calendar days across daylight saving, months, short forms of the admin.
import { describe, expect, it } from 'vitest';
import {
  addZurichDays,
  formatDateTime,
  formatDayMonth,
  formatWeekdayDayMonth,
  paymentDeadline,
  shippingDeadline,
  zurichDate,
  zurichDayDiff,
  zurichMonth,
} from '../src/dates.ts';

describe('addZurichDays', () => {
  it('keeps the wall-clock time across the change to summer and to winter time', () => {
    // 24 March 2027 22:00 UTC = 23:00 CET; 7 days later 23:00 CEST = 21:00 UTC.
    expect(addZurichDays('2027-03-24T22:00:00.000Z', 7).toISOString()).toBe('2027-03-31T21:00:00.000Z');
    expect(addZurichDays('2027-10-27T22:00:00.000Z', 7).toISOString()).toBe('2027-11-03T23:00:00.000Z');
  });

  it('paymentDeadline is +14, shippingDeadline +7 days', () => {
    expect(paymentDeadline('2027-01-01T13:00:00Z').toISOString()).toBe('2027-01-15T13:00:00.000Z');
    expect(shippingDeadline('2027-01-08T09:10:00Z').toISOString()).toBe('2027-01-15T09:10:00.000Z');
  });
});

describe('Zurich calendar', () => {
  it('date and month of an instant in Europe/Zurich', () => {
    expect(zurichDate('2027-01-31T23:30:00Z')).toBe('2027-02-01');
    expect(zurichMonth('2027-01-31T23:30:00Z')).toBe('2027-02');
    expect(zurichMonth('2027-06-30T21:59:00Z')).toBe('2027-06');
    expect(zurichMonth('2027-06-30T22:00:00Z')).toBe('2027-07');
  });

  it('zurichDayDiff counts calendar days', () => {
    expect(zurichDayDiff('2027-01-01T22:59:00Z', '2027-01-01T23:01:00Z')).toBe(1);
    expect(zurichDayDiff('2027-03-20T10:00:00Z', '2027-04-03T10:00:00Z')).toBe(14);
    expect(zurichDayDiff('2027-01-05T10:00:00Z', '2027-01-01T10:00:00Z')).toBe(-4);
  });

  it('short forms of the admin', () => {
    expect(formatDayMonth('2027-01-08T10:00:00Z')).toBe('08.01.');
    expect(formatWeekdayDayMonth('2027-01-15T10:00:00Z')).toBe('Fr 15.01.');
    expect(formatDateTime('2027-01-01T13:32:00Z')).toBe('01.01. 14:32');
    expect(formatDateTime('2027-07-01T13:32:00Z')).toBe('01.07. 15:32');
  });
});
