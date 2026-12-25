// E02-REQ-28/32, E02-REQ-12, AD-26/27: counting of the raw data with invented fixtures.
import { describe, expect, it } from 'vitest';
import { activityMonth, aggregate, countryOf, detectDelimiter, parseCoordinate } from '../src/aggregate.ts';
import { STATS_FIELDS, validateStats } from '../src/contract.ts';
import { StatsJobError } from '../src/errors.ts';
import { body, csv, fixture, personalValues, SPOTS, watchesAt } from './helpers.ts';

const now = new Date('2026-12-25T02:15:04.123Z');
const run = (content: string | Buffer, min = 10) => aggregate(body(content), { minWatchesPerCountry: min, now });

describe('aggregate: contract (E02-REQ-28)', () => {
  it('returns exactly the 8 contract fields in contract order, schemaVersion 1', async () => {
    const stats = await run(fixture('sessions.csv'));
    expect(Object.keys(stats)).toEqual([...STATS_FIELDS]);
    expect(stats.schemaVersion).toBe(1);
    expect(stats.generatedAt).toBe('2026-12-25T02:15:04Z');
  });

  it('E02-REQ-12: counts valid sessions only (duplicate id, empty watch_id or id, foreign app_name dropped)', async () => {
    const stats = await run(fixture('sessions.csv'), 1);
    // fx-sess-0001..0008 and 0011; not: duplicate 0001, empty watch_id, OtherApp, empty id.
    expect(stats.sessions).toBe(9);
    // aaa1..aaa8; not dup9 (duplicate id), othr (foreign app), noid (empty id).
    expect(stats.watches).toBe(8);
  });

  it('E02-REQ-12: the first row per id decides: invalid first row, valid duplicate is not counted', async () => {
    const stats = await run(
      csv([
        { id: 'fx-dup-x', watch_id: '', ActivityStart: '1.6.2026  10:00' },
        { id: 'fx-dup-x', watch_id: 'fx-dup-w', ActivityStart: '1.6.2026  10:00' },
        { id: 'fx-ok-y', watch_id: 'fx-ok-w', ActivityStart: '1.6.2026  10:00' },
      ]),
    );
    expect(stats.sessions).toBe(1);
    expect(stats.watches).toBe(1);
  });

  it('E02-REQ-12: since = earliest valid month; invalid dates count as session but not for since', async () => {
    const stats = await run(fixture('sessions.csv'), 1);
    // 15.8.2025 is the earliest valid date; «1.13.2024» and «kaputt» are invalid, 2020 belongs to the duplicate.
    expect(stats.since).toBe('2025-08');
  });

  it('E02-REQ-32: countries from the coordinate; 0,0, empty and out of range give no country', async () => {
    const stats = await run(fixture('sessions.csv'), 1);
    expect(stats.countryCount).toBe(5);
    expect(stats.countries).toEqual([
      { code: 'CH', watches: 2 },
      { code: 'DE', watches: 1 },
      { code: 'ES', watches: 1 },
      { code: 'IT', watches: 1 },
      { code: 'US', watches: 1 },
    ]);
    expect(validateStats(stats)).toEqual([]);
  });

  it('E02-REQ-19: the result holds no fixture id, watch_id or coordinate', async () => {
    const stats = await run(fixture('sessions.csv'), 1);
    const text = JSON.stringify(stats);
    const secrets = personalValues('sessions.csv');
    expect(secrets.length).toBeGreaterThan(20);
    for (const secret of secrets) expect(text).not.toContain(secret);
  });
});

describe('aggregate: countries (E02-REQ-32, AD-27)', () => {
  it('lists a country with 10 watches, not one with 9; countryCount counts both', async () => {
    const stats = await run(csv([...watchesAt('silvaplana', 10), ...watchesAt('sylt', 9)]));
    expect(stats.countries).toEqual([{ code: 'CH', watches: 10 }]);
    expect(stats.countryCount).toBe(2);
    expect(stats.watches).toBe(19);
    expect(validateStats(stats)).toEqual([]);
  });

  it('counts watches per country, not sessions', async () => {
    const rows = watchesAt('tarifa', 10);
    const again = rows.map((r) => ({ ...r, id: `${r.id}-again` }));
    const stats = await run(csv([...rows, ...again]));
    expect(stats.sessions).toBe(20);
    expect(stats.countries).toEqual([{ code: 'ES', watches: 10 }]);
  });

  it('sorts by watches descending, then by code', async () => {
    const stats = await run(csv([...watchesAt('sylt', 3), ...watchesAt('silvaplana', 2), ...watchesAt('gardasee', 2), ...watchesAt('maui', 4)]), 1);
    expect(stats.countries.map((c) => c.code)).toEqual(['US', 'DE', 'CH', 'IT']);
  });

  it('no country at all: empty list, countryCount 0', async () => {
    const stats = await run(csv([{ id: 'fx-a', watch_id: 'fx-w', ActivityStart: '1.1.2026  10:00' }]));
    expect(stats.countries).toEqual([]);
    expect(stats.countryCount).toBe(0);
  });

  it.each(Object.entries(SPOTS))('spot %s lies in its country', (_, spot) => {
    expect(countryOf(parseCoordinate(spot.latitude), parseCoordinate(spot.longitude))).toBe(spot.code);
  });

  it.each([
    ['0,0', 0, 0],
    ['empty', null, null],
    ['latitude only', 46.4, null],
    ['latitude > 90', 95.1, 9.8],
    ['longitude > 180', 46.4, 200.5],
    ['longitude < -180', 46.4, -180.5],
    ['open sea', 40, -40],
  ])('no country for %s', (_, lat, lon) => {
    expect(countryOf(lat, lon)).toBeNull();
  });
});

describe('aggregate: raw format', () => {
  it('semicolon file with BOM, CRLF, decimal comma, column names in other case and with spaces', async () => {
    const stats = await run(fixture('sessions-semicolon.csv'), 1);
    expect(stats.sessions).toBe(2);
    expect(stats.watches).toBe(2);
    expect(stats.countries).toEqual([
      { code: 'CH', watches: 1 },
      { code: 'DE', watches: 1 },
    ]);
    expect(stats.since).toBe('2025-09');
  });

  it('tab-separated file', async () => {
    const stats = await run(csv(watchesAt('gardasee', 10), '\t'));
    expect(stats.countries).toEqual([{ code: 'IT', watches: 10 }]);
  });

  it('works with the whole file in one chunk and in single bytes', async () => {
    const content = fixture('sessions.csv');
    const one = await aggregate(body(content, content.length), { minWatchesPerCountry: 1, now });
    const tiny = await aggregate(body(content, 1), { minWatchesPerCountry: 1, now });
    expect(tiny).toEqual(one);
  });

  it('live header shape of daten.csv (Watch Id, Application Name, Timestamp with leading spaces)', async () => {
    const csv =
      'Id,Watch Id, Watch Model, Application Name, Application Version, Timestamp, Activity, Logo, Latitude, Longitude\n' +
      'fx-1,fx-w1, fx-model, Windsports, 1.0, 5.10.2025 10:00:00, windsurfing, , 46.4552, 9.7951\n' +
      'fx-2,fx-w2, fx-model, Windsports, 1.0, 21.9.2025 11:00:00, windsurfing, , 52.52, 13.405\n' +
      'fx-3,fx-w3, fx-model, OtherApp, 1.0, 21.9.2025 11:00:00, windsurfing, , 52.52, 13.405\n';
    const stats = await run(csv, 1);
    expect(stats.sessions).toBe(2);
    expect(stats.watches).toBe(2);
    expect(stats.countries.map((c) => c.code).sort()).toEqual(['CH', 'DE']);
    expect(stats.since).toBe('2025-09');
  });

  it('detectDelimiter picks the most frequent of comma, semicolon and tab', () => {
    expect(detectDelimiter('id,watch_id,latitude')).toBe(',');
    expect(detectDelimiter('id;watch_id;latitude')).toBe(';');
    expect(detectDelimiter('id\twatch_id\tlatitude')).toBe('\t');
    expect(detectDelimiter('id')).toBe(',');
  });

  it('parseCoordinate accepts dot and decimal comma, rejects the rest', () => {
    expect(parseCoordinate('46.4552')).toBe(46.4552);
    expect(parseCoordinate(' 46,4552 ')).toBe(46.4552);
    expect(parseCoordinate('-5.6913')).toBe(-5.6913);
    expect(parseCoordinate('')).toBeNull();
    expect(parseCoordinate(undefined)).toBeNull();
    expect(parseCoordinate('abc')).toBeNull();
    expect(parseCoordinate('1e3')).toBeNull();
  });

  it('activityMonth reads d.m.yyyy and ISO, rejects impossible and future dates', () => {
    expect(activityMonth('3.9.2025  14:05', now)).toBe(2025 * 12 + 8);
    expect(activityMonth('2025-09-03T14:05:00', now)).toBe(2025 * 12 + 8);
    expect(activityMonth('31.2.2025  10:00', now)).toBeNull();
    expect(activityMonth('1.13.2024  10:00', now)).toBeNull();
    expect(activityMonth('1.1.1999  10:00', now)).toBeNull();
    expect(activityMonth('1.1.2027  10:00', now)).toBeNull();
    expect(activityMonth('', now)).toBeNull();
  });

  it('without any valid date since stays empty and the contract check fails', async () => {
    const stats = await run(csv([{ id: 'fx-a', watch_id: 'fx-w', ActivityStart: 'kaputt' }]));
    expect(stats.since).toBe('');
    expect(validateStats(stats)).toContain('since');
  });
});

describe('aggregate: errors without raw data (E02-REQ-12, AD-26)', () => {
  const failure = async (content: string | Buffer) => {
    try {
      await run(content);
    } catch (err) {
      return err;
    }
    throw new Error('expected a failure');
  };

  it('missing column watch_id', async () => {
    const err = await failure(fixture('no-watch-id.csv'));
    expect(err).toBeInstanceOf(StatsJobError);
    expect((err as StatsJobError).code).toBe('MISSING_COLUMN_WATCH_ID');
  });

  it('missing column id', async () => {
    const err = await failure('session,watch_id\nfx-1,fx-w\n');
    expect((err as StatsJobError).code).toBe('MISSING_COLUMN_ID');
  });

  it('empty file', async () => {
    expect(((await failure('')) as StatsJobError).code).toBe('EMPTY_CSV');
    expect(((await failure('\n\n')) as StatsJobError).code).toBe('EMPTY_CSV');
  });

  it('broken row: only code and line number, no field value', async () => {
    const err = (await failure(fixture('broken.csv'))) as StatsJobError;
    expect(err).toBeInstanceOf(StatsJobError);
    expect(err.code).toMatch(/^CSV_/);
    expect(err.line).toBe(3);
    expect(err.message).toBe(`stats job failed: ${err.code} at line 3`);
    expect(err.cause).toBeUndefined();
    const text = `${err.message}\n${err.stack}\n${JSON.stringify(err)}`;
    for (const secret of personalValues('broken.csv')) expect(text).not.toContain(secret);
    expect(text).not.toContain('watch-2');
  });

  it('a failing stream becomes RAW_READ_FAILED without its message', async () => {
    async function* failing() {
      yield Buffer.from('id,watch_id\nfx-1,fx-w\n');
      throw new Error('socket hang up near fx-secret-watch');
    }
    const err = await aggregate(failing(), { minWatchesPerCountry: 10, now }).catch((e: unknown) => e);
    expect((err as StatsJobError).code).toBe('RAW_READ_FAILED');
    expect((err as Error).message).not.toContain('fx-secret-watch');
  });
});
