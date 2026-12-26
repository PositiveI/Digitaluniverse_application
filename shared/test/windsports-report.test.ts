// Story 6.3 (E06-REQ-37 to E06-REQ-41): the admin report counts server-side with the shared rules of the
// usage-figures job (WindsportsCounter) and answers with numbers, keys and rounded points only.
// All ids and watch ids below are invented (fx-…).
import { describe, expect, it } from 'vitest';
import { WindsportsCounter } from '../src/windsports-rules.ts';
import {
  breakdownKey,
  mapPoint,
  roundCoordinate,
  WINDSPORTS_REPORT_FIELDS,
  WindsportsReportBuilder,
  type WindsportsReport,
  type WindsportsReportRow,
} from '../src/windsports-report.ts';

const now = new Date('2026-12-26T10:00:00Z');
const CH = { latitude: '46.4552', longitude: '9.7951' }; // St. Moritz
const ES = { latitude: '36.0143', longitude: '-5.6044' }; // Tarifa

const row = (fields: Partial<WindsportsReportRow>): WindsportsReportRow => ({
  id: '',
  watch_id: '',
  latitude: '',
  longitude: '',
  ActivityStart: '',
  app_name: 'Windsports',
  activity: '',
  app_version: '',
  watch: '',
  ...fields,
});

/** 5 sessions of 3 watches in 2026-11 and 2026-12, plus one item without watch_id. */
const fixture: WindsportsReportRow[] = [
  row({ id: 'fx-1', watch_id: 'fx-w1', ActivityStart: '3.11.2026  14:05', activity: 'Kitesurf', app_version: '2.1', watch: 'fenix7', ...CH }),
  row({ id: 'fx-2', watch_id: 'fx-w2', ActivityStart: '20.11.2026  09:00', activity: 'Windsurf', app_version: '2.1', watch: 'fenix7', ...CH }),
  row({ id: 'fx-3', watch_id: 'fx-w1', ActivityStart: '1.12.2026  10:00', activity: 'Kitesurf', app_version: '2.2', watch: 'fenix7', ...ES }),
  row({ id: 'fx-4', watch_id: 'fx-w3', ActivityStart: '2026-12-05T08:00:00', activity: 'Kitesurf', app_version: '2.2', watch: 'epix2', ...ES }),
  row({ id: 'fx-5', watch_id: 'fx-w3', ActivityStart: '24.12.2026  16:30', activity: 'Windsurf', app_version: '2.2', watch: 'epix2', ...CH }),
  row({ id: 'fx-6', watch_id: '', ActivityStart: '24.12.2026  16:30', activity: 'Windsurf', app_version: '9.9', watch: 'other', ...CH }),
];

function build(rows: readonly WindsportsReportRow[]): WindsportsReport {
  const builder = new WindsportsReportBuilder(now);
  for (const r of rows) builder.add(r);
  return builder.result();
}

describe('windsports-report', () => {
  it('reads nine attributes', () => {
    expect([...WINDSPORTS_REPORT_FIELDS]).toEqual(['id', 'watch_id', 'latitude', 'longitude', 'ActivityStart', 'app_name', 'activity', 'app_version', 'watch']);
  });

  it('E06-REQ-37, E06-REQ-38: sessions and watches per month; an item without watch_id counts nowhere', () => {
    const report = build(fixture);
    expect(report.generatedAt).toBe('2026-12-26T10:00:00.000Z');
    expect(report.months.map((m) => [m.month, m.sessions, m.watches])).toEqual([
      ['2026-11', 2, 2],
      ['2026-12', 3, 2],
    ]);
    expect(report.totals).toEqual({ sessions: 5, watches: 3, countries: 2, undatedSessions: 0 });
    expect(report.months.reduce((sum, m) => sum + m.sessions, 0)).toBe(report.totals.sessions);
    expect(report.overall.appVersions).not.toContainEqual(expect.objectContaining({ key: '9.9' }));
  });

  it('E06-REQ-39: breakdowns per month and overall, country as the job (countryOf)', () => {
    const report = build(fixture);
    const [nov, dec] = report.months;
    expect(nov.activities).toEqual([
      { key: 'Kitesurf', sessions: 1 },
      { key: 'Windsurf', sessions: 1 },
    ]);
    expect(nov.appVersions).toEqual([{ key: '2.1', sessions: 2 }]);
    expect(nov.watchModels).toEqual([{ key: 'fenix7', sessions: 2 }]);
    expect(nov.countries).toEqual([{ key: 'CH', sessions: 2 }]);
    expect(dec.activities).toEqual([
      { key: 'Kitesurf', sessions: 2 },
      { key: 'Windsurf', sessions: 1 },
    ]);
    expect(dec.appVersions).toEqual([{ key: '2.2', sessions: 3 }]);
    expect(dec.watchModels).toEqual([
      { key: 'epix2', sessions: 2 },
      { key: 'fenix7', sessions: 1 },
    ]);
    expect(dec.countries).toEqual([
      { key: 'ES', sessions: 2 },
      { key: 'CH', sessions: 1 },
    ]);
    expect(report.overall).toEqual({
      activities: [
        { key: 'Kitesurf', sessions: 3 },
        { key: 'Windsurf', sessions: 2 },
      ],
      appVersions: [
        { key: '2.2', sessions: 3 },
        { key: '2.1', sessions: 2 },
      ],
      watchModels: [
        { key: 'fenix7', sessions: 3 },
        { key: 'epix2', sessions: 2 },
      ],
      countries: [
        { key: 'CH', sessions: 3 },
        { key: 'ES', sessions: 2 },
      ],
    });
  });

  it('E06-REQ-39: "" and "undefined" are the key "" (unknown); keys trimmed and at most 64 characters', () => {
    const report = build([
      row({ id: 'fx-1', watch_id: 'fx-w1', activity: 'undefined', app_version: '  ', watch: ' fenix7 ', ActivityStart: '1.12.2026' }),
      row({ id: 'fx-2', watch_id: 'fx-w1', activity: '', app_version: 'x'.repeat(80), ActivityStart: '1.12.2026' }),
    ]);
    expect(report.overall.activities).toEqual([{ key: '', sessions: 2 }]);
    expect(report.overall.appVersions).toEqual([
      { key: '', sessions: 1 },
      { key: 'x'.repeat(64), sessions: 1 },
    ]);
    expect(report.overall.watchModels).toEqual([
      { key: '', sessions: 1 },
      { key: 'fenix7', sessions: 1 },
    ]);
    expect(report.overall.countries).toEqual([{ key: '', sessions: 2 }]);
    expect(breakdownKey(undefined)).toBe('');
    expect(breakdownKey('__proto__')).toBe('__proto__');
  });

  it('E06-REQ-39: same rules as the job: duplicate id, foreign app, invalid date', () => {
    const rows = [
      ...fixture,
      row({ id: ' fx-1 ', watch_id: 'fx-w9', ActivityStart: '1.1.2020', ...ES }), // duplicate after trim
      row({ id: 'fx-7', watch_id: 'fx-w7', app_name: 'OtherApp', ActivityStart: '1.12.2026', ...ES }), // foreign app
      row({ id: 'fx-8', watch_id: 'fx-w8', ActivityStart: '31.2.2026', activity: 'Wing', ...CH }), // invalid date
      row({ id: 'fx-9', watch_id: 'undefined', app_name: '', ActivityStart: 'undefined' }), // "undefined" is a value
    ];
    const report = build(rows);
    const counter = new WindsportsCounter(now);
    for (const r of rows) counter.add(r);
    const counts = counter.result(1);
    expect(report.totals).toEqual({ sessions: counts.sessions, watches: counts.watches, countries: counts.countryCount, undatedSessions: 2 });
    expect(report.totals.sessions).toBe(7);
    expect(report.months.map((m) => [m.month, m.sessions])).toEqual([
      ['2026-11', 2],
      ['2026-12', 3],
    ]);
    expect(report.overall.activities).toContainEqual({ key: 'Wing', sessions: 1 });
    expect(report.months.flatMap((m) => m.activities.map((a) => a.key))).not.toContain('Wing');
    // The undated session at CH is on the map.
    expect(report.points).toContainEqual({ lat: 46.455, lon: 9.795, sessions: 4 });
  });

  it('months without data between two months are filled with 0', () => {
    const report = build([
      row({ id: 'fx-1', watch_id: 'fx-w1', ActivityStart: '5.10.2026' }),
      row({ id: 'fx-2', watch_id: 'fx-w1', ActivityStart: '5.12.2026' }),
    ]);
    expect(report.months.map((m) => [m.month, m.sessions, m.watches, m.activities])).toEqual([
      ['2026-10', 1, 1, [{ key: '', sessions: 1 }]],
      ['2026-11', 0, 0, []],
      ['2026-12', 1, 1, [{ key: '', sessions: 1 }]],
    ]);
  });

  it('E06-REQ-40: points rounded to 3 decimals; none for 0,0, 91,0 or an empty coordinate (sessions count anyway)', () => {
    const report = build([
      row({ id: 'fx-1', watch_id: 'fx-w1', latitude: '46.47851', longitude: '9.81234' }),
      // Plan matrix: «46.47849» would round to 46.478 (Math.round), so the second point uses 46.47899.
      row({ id: 'fx-2', watch_id: 'fx-w2', latitude: '46.47899', longitude: '9.81199' }),
      row({ id: 'fx-3', watch_id: 'fx-w3', latitude: '0', longitude: '0' }),
      row({ id: 'fx-4', watch_id: 'fx-w4', latitude: '91', longitude: '0' }),
      row({ id: 'fx-5', watch_id: 'fx-w5', latitude: '', longitude: '' }),
    ]);
    expect(report.points).toEqual([{ lat: 46.479, lon: 9.812, sessions: 2 }]);
    expect(report.totals.sessions).toBe(5);
    expect(report.totals.undatedSessions).toBe(5);
    expect(report.months).toEqual([]);
    expect(roundCoordinate(-0.0001)).toBe(0);
    expect(Object.is(roundCoordinate(-0.0001), -0)).toBe(false);
    expect(mapPoint(0, 0)).toBeNull();
    expect(mapPoint(10, 181)).toBeNull();
    expect(mapPoint(-90, -180)).toEqual({ lat: -90, lon: -180 });
    // Open sea has no country but is a point.
    expect(mapPoint(40, -40)).toEqual({ lat: 40, lon: -40 });
  });

  it('E06-REQ-41: the answer holds no id, no watch_id and no unrounded coordinate', () => {
    const rows = [
      row({ id: 'fx-secret-id-1', watch_id: 'fx-secret-watch-1', latitude: '46.123456', longitude: '9.654321', ActivityStart: '1.12.2026' }),
      row({ id: 'fx-secret-id-2', watch_id: 'fx-secret-watch-2', latitude: '36.987654', longitude: '-5.123456', ActivityStart: '2.12.2026' }),
    ];
    const json = JSON.stringify(build(rows));
    for (const value of ['fx-secret-id-1', 'fx-secret-id-2', 'fx-secret-watch-1', 'fx-secret-watch-2', '46.123456', '9.654321', '36.987654', '-5.123456', '46.1234', '9.6543']) {
      expect(json).not.toContain(value);
    }
    expect(json).not.toMatch(/"(id|watch_id)":/);
    expect(json).toContain('"lat":46.123');
  });

  it('an empty table gives zeros, no month, no point', () => {
    expect(build([])).toEqual({
      generatedAt: '2026-12-26T10:00:00.000Z',
      totals: { sessions: 0, watches: 0, countries: 0, undatedSessions: 0 },
      overall: { activities: [], appVersions: [], watchModels: [], countries: [] },
      months: [],
      points: [],
    });
  });
});
