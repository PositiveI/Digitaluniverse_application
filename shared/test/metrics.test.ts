// Metrics after AD-22 (E04-REQ-32, -33, -49; OKR-1, OKR-2, OKR-5) and the deadline line of the admin
// (E04-REQ-56, EXPERIENCE «Fristzeile»).
import { describe, expect, it } from 'vitest';
import { addMonths, computeMetrics, dueLine, formatRate, isIsoDate, monthName, waitingDays, type MetricOrder } from '../src/metrics.ts';

let n = 0;
function o(timestamps: MetricOrder['timestamps'], patch: Partial<MetricOrder> = {}): MetricOrder {
  n += 1;
  const status = timestamps.cancelled ? 'cancelled' : timestamps.shipped ? 'shipped' : timestamps.production ? 'production' : timestamps.paid ? 'paid' : 'ordered';
  return { orderNumber: `DU-2027-${String(n).padStart(4, '0')}`, status, timestamps, knownPerson: false, isTest: false, ...patch };
}

const LAUNCH = '2027-01-15';

describe('isIsoDate', () => {
  it.each([
    ['2027-01-15', true],
    ['2027-02-28', true],
    ['2028-02-29', true],
    ['2027-02-29', false],
    ['2027-13-40', false],
    ['2027-1-5', false],
    ['', false],
    [20270115, false],
    [null, false],
  ])('%j -> %s', (value, ok) => {
    expect(isIsoDate(value)).toBe(ok);
  });
});

describe('computeMetrics (AD-22)', () => {
  const NOW = new Date('2027-08-10T10:00:00.000Z');
  const orders: MetricOrder[] = [
    // January: known person pays, test order pays, a foreign one is cancelled.
    o({ ordered: '2027-01-16T10:00:00Z', paid: '2027-01-17T10:00:00Z', shipped: '2027-01-20T10:00:00Z' }, { knownPerson: true }),
    o({ ordered: '2027-01-16T11:00:00Z', paid: '2027-01-16T12:00:00Z', shipped: '2027-01-16T13:00:00Z' }, { isTest: true }),
    o({ ordered: '2027-01-18T10:00:00Z', cancelled: '2027-02-02T10:00:00Z' }),
    // February: first foreign payment (paid late on 31 Jan UTC = 1 Feb in Zurich), shipped after 8 days.
    o({ ordered: '2027-01-30T10:00:00Z', paid: '2027-01-31T23:30:00Z', shipped: '2027-02-08T23:31:00Z' }),
    // April to June: months 4 to 6 after the launch month January.
    o({ ordered: '2027-04-01T10:00:00Z', paid: '2027-04-02T10:00:00Z', shipped: '2027-04-08T10:00:00Z' }),
    o({ ordered: '2027-04-03T10:00:00Z', paid: '2027-04-03T10:00:00Z', shipped: '2027-04-10T09:59:00Z' }),
    o({ ordered: '2027-05-03T10:00:00Z', paid: '2027-05-03T10:00:00Z', shipped: '2027-05-05T10:00:00Z' }, { knownPerson: true }),
    o({ ordered: '2027-06-28T10:00:00Z', paid: '2027-06-29T10:00:00Z', shipped: '2027-07-01T10:00:00Z' }),
    o({ ordered: '2027-06-29T10:00:00Z', paid: '2027-06-29T11:00:00Z', shipped: '2027-07-05T10:00:00Z' }, { isTest: true }),
    // August: one paid 2 days ago (not due yet), one paid 9 days ago and not shipped (due, late).
    o({ ordered: '2027-08-08T10:00:00Z', paid: '2027-08-08T10:00:00Z' }),
    o({ ordered: '2027-07-30T10:00:00Z', paid: '2027-08-01T09:00:00Z' }),
  ];
  const m = computeMetrics(orders, LAUNCH, NOW);
  const row = (month: string) => m.months.find((r) => r.month === month)!;

  it('OKR-1: earliest payment of a person not known, in days from launchDate (Zurich days)', () => {
    expect(m.firstForeign).toEqual({ orderNumber: orders[3].orderNumber, paidAt: '2027-01-31T23:30:00Z', days: 17 });
  });

  it('E04-REQ-32: «Person bekannt» does not count for OKR-1; E04-REQ-49: test orders count nowhere', () => {
    const onlyKnown = computeMetrics([orders[0], orders[1]], LAUNCH, NOW);
    expect(onlyKnown.firstForeign).toBeNull();
    const all = computeMetrics(orders.map((x) => ({ ...x, isTest: true })), LAUNCH, NOW);
    expect(all.firstForeign).toBeNull();
    expect(all.months.every((r) => r.ordered + r.paid + r.paidForeign + r.shipped + r.cancelled + r.shipRate.due === 0)).toBe(true);
  });

  it('OKR-2: paid per Zurich month and the mean over months 4 to 6 after the launch month', () => {
    expect(row('2027-01').paid).toBe(1);
    expect(row('2027-02').paid).toBe(1);
    expect(row('2027-04').paid).toBe(2);
    expect(row('2027-05').paid).toBe(1);
    expect(row('2027-06').paid).toBe(1);
    expect(m.paidMean).toEqual({ months: ['2027-04', '2027-05', '2027-06'], mean: 4 / 3 });
    expect(computeMetrics(orders, LAUNCH, new Date('2027-06-30T10:00:00Z')).paidMean.mean).toBeNull();
  });

  it('OKR-5 by payment month: numerator shipped ≤ 7 × 24 h, denominator shipped or paid > 7 × 24 h ago', () => {
    expect(row('2027-02').shipRate).toEqual({ onTime: 0, due: 1, rate: 0 });
    expect(row('2027-04').shipRate).toEqual({ onTime: 2, due: 2, rate: 1 });
    expect(row('2027-06').shipRate).toEqual({ onTime: 1, due: 1, rate: 1 });
    expect(m.currentMonth).toBe('2027-08');
    expect(m.currentShipRate).toEqual({ onTime: 0, due: 1, rate: 0 });
    expect(m.currentPaid).toBe(2);
  });

  it('cancelled orders count only as cancelled, in the month of the cancellation', () => {
    expect(row('2027-01').ordered).toBe(2);
    expect(row('2027-01').cancelled).toBe(0);
    expect(row('2027-02').cancelled).toBe(1);
  });

  it('«davon fremd», shipped per month; rows newest first from the launch month to now', () => {
    expect(row('2027-04').paidForeign).toBe(2);
    expect(row('2027-05').paidForeign).toBe(0);
    expect(row('2027-07').shipped).toBe(1);
    expect(m.months.map((r) => r.month)).toEqual(['2027-08', '2027-07', '2027-06', '2027-05', '2027-04', '2027-03', '2027-02', '2027-01']);
    expect(row('2027-03')).toMatchObject({ ordered: 0, paid: 0, shipRate: { due: 0, rate: null } });
  });

  it('refuses a launchDate that is no date', () => {
    expect(() => computeMetrics([], '2027-13-40', NOW)).toThrow(/launchDate/);
  });

  it('Story 2.6: KPIs do not change with the order field shipping (no revenue metric)', () => {
    const withShipping = orders.map((x, i) => ({ ...x, shipping: i % 2 === 0 ? 500 : 800, subtotal: 3900, total: 4400 })) as MetricOrder[];
    expect(computeMetrics(withShipping, LAUNCH, NOW)).toEqual(m);
  });
});

describe('dueLine (E04-REQ-56)', () => {
  const now = new Date('2027-01-20T10:00:00.000Z');

  it('ordered: «wartet auf Zahlung seit N Tagen», from day 14 in error with «Storno fällig»', () => {
    expect(dueLine({ status: 'ordered', timestamps: { ordered: '2027-01-11T10:00:00Z' } }, now)).toEqual({ text: 'wartet auf Zahlung seit 9 Tagen', level: 'normal' });
    expect(dueLine({ status: 'ordered', timestamps: { ordered: '2027-01-05T10:00:00Z' } }, now)).toEqual({
      text: 'wartet auf Zahlung seit 15 Tagen · Storno fällig',
      level: 'error',
    });
    expect(dueLine({ status: 'ordered', timestamps: { ordered: '2027-01-06T10:00:00Z' } }, now)?.level).toBe('error');
    expect(dueLine({ status: 'ordered', timestamps: { ordered: '2027-01-07T10:00:00Z' } }, now)?.level).toBe('normal');
    expect(dueLine({ status: 'ordered', timestamps: { ordered: '2027-01-19T10:00:00Z' } }, now)?.text).toBe('wartet auf Zahlung seit 1 Tag');
    expect(dueLine({ status: 'ordered', timestamps: { ordered: '2027-01-20T08:00:00Z' } }, now)?.text).toBe('wartet auf Zahlung seit heute');
  });

  it('paid or production: «Versand bis <date>», in error from 1 day before', () => {
    expect(dueLine({ status: 'paid', timestamps: { ordered: 'x', paid: '2027-01-18T09:00:00Z' } }, now)).toEqual({ text: 'Versand bis Mo 25.01.', level: 'normal' });
    expect(dueLine({ status: 'production', timestamps: { ordered: 'x', paid: '2027-01-14T09:00:00Z' } }, now)).toEqual({
      text: 'Versand bis morgen, Do 21.01.',
      level: 'error',
    });
    expect(dueLine({ status: 'paid', timestamps: { ordered: 'x', paid: '2027-01-13T09:00:00Z' } }, now)).toEqual({ text: 'Versand bis heute, Mi 20.01.', level: 'error' });
    expect(dueLine({ status: 'paid', timestamps: { ordered: 'x', paid: '2027-01-10T09:00:00Z' } }, now)).toEqual({
      text: 'Versand überfällig, Frist war So 17.01.',
      level: 'error',
    });
  });

  it('shipped and cancelled have no line', () => {
    expect(dueLine({ status: 'shipped', timestamps: { ordered: 'x', paid: '2027-01-10T09:00:00Z', shipped: 'y' } }, now)).toBeNull();
    expect(dueLine({ status: 'cancelled', timestamps: { ordered: '2027-01-01T09:00:00Z', cancelled: 'y' } }, now)).toBeNull();
  });

  it('waitingDays never goes below 0', () => {
    expect(waitingDays('2027-01-11T10:00:00Z', now)).toBe(9);
    expect(waitingDays('2027-01-21T10:00:00Z', now)).toBe(0);
  });
});

describe('helpers', () => {
  it('addMonths, monthName, formatRate', () => {
    expect(addMonths('2027-11', 3)).toBe('2028-02');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(monthName('2027-03')).toBe('März 2027');
    expect(monthName('2027-12', false)).toBe('Dezember');
    expect(formatRate(1)).toBe('100 %');
    expect(formatRate(2 / 3)).toBe('67 %');
    expect(formatRate(null)).toBe('–');
  });
});
