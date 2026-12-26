// E06-REQ-29 (Story 6.2): the shared counting rules of the Windsports raw data (job on CSV and table,
// admin 6.3). The detailed cases run through the CSV reader in stats/test/aggregate.test.ts.
import { describe, expect, it } from 'vitest';
import { activityMonth, countryOf, parseCoordinate, WINDSPORTS_COUNTED_FIELDS, WindsportsCounter, type WindsportsRow } from '../src/windsports-rules.ts';

const now = new Date('2026-12-26T02:15:04Z');
const row = (fields: Partial<WindsportsRow>): WindsportsRow => ({ id: '', watch_id: '', latitude: '', longitude: '', ActivityStart: '', app_name: '', ...fields });

describe('windsports-rules', () => {
  it('counts the six fields of the raw data', () => {
    expect(WINDSPORTS_COUNTED_FIELDS).toEqual(['id', 'watch_id', 'latitude', 'longitude', 'ActivityStart', 'app_name']);
  });

  it('first row per trimmed id, watch_id not empty, app_name empty or Windsports; "undefined" is a value', () => {
    const counter = new WindsportsCounter(now);
    counter.add(row({ id: ' fx-1 ', watch_id: 'fx-w1', latitude: '46.4552', longitude: '9.7951', ActivityStart: '3.9.2025  14:05', app_name: ' WINDSPORTS ' }));
    counter.add(row({ id: 'fx-1', watch_id: 'fx-w9', ActivityStart: '1.1.2020  10:00' }));
    counter.add(row({ id: '', watch_id: 'fx-w8' }));
    counter.add(row({ id: 'fx-2', watch_id: '  ' }));
    counter.add(row({ id: 'fx-3', watch_id: 'fx-w3', app_name: 'OtherApp' }));
    counter.add(row({ id: 'fx-4', watch_id: 'undefined', app_name: '' }));
    counter.add(row({ id: 'fx-5', watch_id: 'fx-w1', latitude: '54.9011', longitude: '8.3077', app_name: 'undefined' }));
    expect(counter.result(1)).toEqual({
      since: '2025-09',
      watches: 2,
      sessions: 2,
      countryCount: 1,
      countries: [{ code: 'CH', watches: 1 }],
    });
    expect(counter.result(2).countries).toEqual([]);
  });

  it('Story 6.3: add() tells whether the row counted as a new valid session', () => {
    const counter = new WindsportsCounter(now);
    expect(counter.add(row({ id: 'fx-1', watch_id: 'fx-w1' }))).toBe(true);
    expect(counter.add(row({ id: ' fx-1 ', watch_id: 'fx-w2' }))).toBe(false); // duplicate after trim
    expect(counter.add(row({ id: '  ', watch_id: 'fx-w1' }))).toBe(false); // empty id
    expect(counter.add(row({ id: 'fx-2', watch_id: 'fx-w1', app_name: 'OtherApp' }))).toBe(false); // foreign app
    expect(counter.add(row({ id: 'fx-3', watch_id: ' ' }))).toBe(false); // empty watch_id
    expect(counter.add(row({ id: 'fx-4', watch_id: 'undefined', app_name: 'Windsports' }))).toBe(true);
    expect(counter.result(1).sessions).toBe(2);
  });

  it('rule functions', () => {
    expect(parseCoordinate(' 46,4552 ')).toBe(46.4552);
    expect(parseCoordinate('undefined')).toBeNull();
    expect(countryOf(46.4552, 9.7951)).toBe('CH');
    expect(countryOf(0, 0)).toBeNull();
    expect(activityMonth('3.9.2025  14:05', now)).toBe(2025 * 12 + 8);
    expect(activityMonth('undefined', now)).toBeNull();
  });

  it('empty counter: no since, all zero', () => {
    expect(new WindsportsCounter(now).result(10)).toEqual({ since: '', watches: 0, sessions: 0, countryCount: 0, countries: [] });
  });
});
