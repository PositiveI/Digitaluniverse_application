// AD-28, E02-REQ-28: the checks a new file must pass before it replaces the last valid one.
import { describe, expect, it } from 'vitest';
import { STATS_FIELDS, validateStats, type WindsportsStats } from '../src/contract.ts';

const good: WindsportsStats = {
  schemaVersion: 1,
  generatedAt: '2026-12-26T02:15:04Z',
  since: '2025-09',
  watches: 1234,
  sessions: 20567,
  countryCount: 23,
  minWatchesPerCountry: 10,
  countries: [
    { code: 'DE', watches: 410 },
    { code: 'CH', watches: 57 },
    { code: 'AT', watches: 12 },
    { code: 'NL', watches: 12 },
  ],
};
const withField = (field: string, value: unknown) => ({ ...good, [field]: value });

describe('validateStats (AD-28)', () => {
  it('accepts the example of the contract, also without a last file', () => {
    expect(validateStats(good)).toEqual([]);
    expect(validateStats(good, undefined)).toEqual([]);
  });

  it('field list has the 8 contract fields', () => {
    expect([...STATS_FIELDS]).toEqual(['schemaVersion', 'generatedAt', 'since', 'watches', 'sessions', 'countryCount', 'minWatchesPerCountry', 'countries']);
  });

  it('rejects an additional or a missing field', () => {
    expect(validateStats({ ...good, watchIds: ['x'] })).toContain('fields');
    const { since: _since, ...missing } = good;
    expect(validateStats(missing)).toContain('fields');
  });

  it.each([
    ['schemaVersion', 2],
    ['generatedAt', '26.12.2026'],
    ['generatedAt', 'not a date'],
    ['since', '2025-13'],
    ['since', ''],
    ['watches', -1],
    ['watches', 1.5],
    ['sessions', '20567'],
    ['countryCount', null],
    ['minWatchesPerCountry', 0],
    ['countries', {}],
  ])('rejects %s = %j', (field, value) => {
    expect(validateStats(withField(field, value))).toContain(field);
  });

  it('rejects watches > sessions', () => {
    expect(validateStats({ ...good, watches: 30000 })).toContain('watches>sessions');
  });

  it.each([
    ['lower-case code', [{ code: 'de', watches: 410 }], 'countries[0].code'],
    ['three-letter code', [{ code: 'DEU', watches: 410 }], 'countries[0].code'],
    ['duplicate code', [{ code: 'DE', watches: 410 }, { code: 'DE', watches: 57 }], 'countries[1].code'],
    ['country below the minimum', [{ code: 'DE', watches: 9 }], 'countries[0].watches'],
    ['extra field (e.g. a watch id)', [{ code: 'DE', watches: 410, ids: ['x'] }], 'countries[0].fields'],
    ['wrong order', [{ code: 'CH', watches: 57 }, { code: 'DE', watches: 410 }], 'countries[1].order'],
    ['tie not by code', [{ code: 'NL', watches: 12 }, { code: 'AT', watches: 12 }], 'countries[1].order'],
  ])('rejects countries with %s', (_, countries, problem) => {
    expect(validateStats({ ...good, countries })).toContain(problem);
  });

  it('rejects more listed countries than countryCount', () => {
    expect(validateStats({ ...good, countryCount: 3 })).toContain('countries>countryCount');
  });

  it('E02-REQ-12: sessions must reach 90 % of the last file', () => {
    expect(validateStats({ ...good, sessions: 9000 }, { sessions: 10000 })).toEqual([]);
    expect(validateStats({ ...good, sessions: 8999 }, { sessions: 10000 })).toContain('sessions<90%');
  });

  it('a last file without usable sessions count skips the 90 % check', () => {
    expect(validateStats({ ...good, sessions: 2000 }, { sessions: 'many' })).toEqual([]);
    expect(validateStats({ ...good, sessions: 2000 }, null)).toEqual([]);
  });

  it('rejects anything that is not an object', () => {
    expect(validateStats(null)).toEqual(['not-an-object']);
    expect(validateStats([good])).toEqual(['not-an-object']);
  });
});
