// E02-REQ-10/11/20/25/26: usage-figures band of the microsite Windsports. Reading and checking the
// file (states K1–K4 of EXPERIENCE.md), the texts of the band in both languages, loading with
// timeout, and the band in the build: hidden, directly under the stage, before the features.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WindsportsStats from '../src/components/WindsportsStats.astro';
import { windsportsPath, windsportsText } from '../src/windsports';
import {
  bandModel,
  FETCH_TIMEOUT_MS,
  loadStats,
  MAX_AGE_DAYS,
  MIN_WATCHES_PER_COUNTRY,
  parseStats,
  STATS_PATH,
  type Stats,
} from '../src/windsports-stats';

const langs = ['de', 'en'] as const;
const DAY = 24 * 60 * 60 * 1000;
/** «Today» of the tests: 25 December 2026, 10:00 in Zurich. */
const now = new Date('2026-12-25T09:00:00Z');

/** A valid file as the job writes it, generated yesterday 03:15 Zurich. */
const file = (overrides: Record<string, unknown> = {}) => ({
  schemaVersion: 1,
  generatedAt: '2026-12-24T02:15:04Z',
  since: '2025-09',
  watches: 1248,
  sessions: 38511,
  countryCount: 6,
  minWatchesPerCountry: 10,
  countries: [
    { code: 'CH', watches: 410 },
    { code: 'DE', watches: 57 },
  ],
  ...overrides,
});

const text = (lang: 'de' | 'en') => windsportsText[lang];
const valid = (overrides: Record<string, unknown> = {}) => parseStats(file(overrides), now) as Stats;

describe('parseStats (E02-REQ-11, E02-REQ-26)', () => {
  it('K1: accepts the file of the job', () => {
    expect(parseStats(file(), now)).toEqual({
      generatedAt: new Date('2026-12-24T02:15:04Z'),
      watches: 1248,
      sessions: 38511,
      countries: [
        { code: 'CH', watches: 410 },
        { code: 'DE', watches: 57 },
      ],
    });
  });

  it.each([
    ['404 page (HTML string)', '<!doctype html><title>404</title>'],
    ['null', null],
    ['array', [file()]],
    ['schemaVersion 2', file({ schemaVersion: 2 })],
    ['watches 0', file({ watches: 0 })],
    ['watches negative', file({ watches: -5 })],
    ['sessions negative', file({ sessions: -1 })],
    ['watches not an integer', file({ watches: 12.5 })],
    ['watches as text', file({ watches: '1248' })],
    ['countryCount negative', file({ countryCount: -1 })],
    ['minWatchesPerCountry 0', file({ minWatchesPerCountry: 0 })],
    ['since invalid', file({ since: '2025-13' })],
    ['generatedAt no date', file({ generatedAt: 'gestern' })],
    ['generatedAt in the future', file({ generatedAt: '2026-12-25T09:30:00Z' })],
    ['countries not a list', file({ countries: null })],
  ])('K3: %s gives null', (_, raw) => {
    expect(parseStats(raw, now)).toBeNull();
  });

  it.each(['schemaVersion', 'generatedAt', 'since', 'watches', 'sessions', 'countryCount', 'minWatchesPerCountry', 'countries'])(
    'K3: missing field %s gives null',
    (field) => {
      const raw: Record<string, unknown> = file();
      delete raw[field];
      expect(parseStats(raw, now)).toBeNull();
    },
  );

  it('tolerates a visitor clock up to 10 minutes behind', () => {
    expect(parseStats(file({ generatedAt: '2026-12-25T09:09:00Z' }), now)).not.toBeNull();
    expect(parseStats(file({ generatedAt: '2026-12-25T09:11:00Z' }), now)).toBeNull();
  });

  it(`K1b/E02-REQ-26: ${MAX_AGE_DAYS} days old is still shown, 31 days old is not`, () => {
    expect(MAX_AGE_DAYS).toBe(30);
    expect(parseStats(file({ generatedAt: new Date(now.getTime() - 10 * DAY).toISOString() }), now)).not.toBeNull();
    expect(parseStats(file({ generatedAt: new Date(now.getTime() - 30 * DAY).toISOString() }), now)).not.toBeNull();
    expect(parseStats(file({ generatedAt: new Date(now.getTime() - 31 * DAY).toISOString() }), now)).toBeNull();
  });

  it('E02-REQ-20: the page drops countries below 10 watches and malformed entries, sorts by watches', () => {
    expect(MIN_WATCHES_PER_COUNTRY).toBe(10);
    const stats = valid({
      countries: [
        { code: 'AT', watches: 12 },
        { code: 'XX', watches: 9 },
        { code: 'de', watches: 50 },
        { code: 'FR', watches: '40' },
        { code: 'CH', watches: 410 },
        null,
        { code: 'NL', watches: 12 },
      ],
    });
    expect(stats.countries).toEqual([
      { code: 'CH', watches: 410 },
      { code: 'AT', watches: 12 },
      { code: 'NL', watches: 12 },
    ]);
  });
});

describe('bandModel (E02-REQ-10, E02-REQ-20, E02-REQ-25)', () => {
  it('DE: «ungefähr», de-CH numbers, date in German, datetime in Zurich', () => {
    const model = bandModel(valid(), 'de', text('de'));
    expect(model.approx).toBe('ungefähr');
    // de-CH groups with an apostrophe; CLDR versions differ between ’ (U+2019) and ' (U+0027).
    expect(model.watches).toMatch(/^1[’']248$/);
    expect(model.watches).toBe(new Intl.NumberFormat('de-CH').format(1248));
    expect(model.sessions).toMatch(/^38[’']511$/);
    expect(model.date).toBe('24. Dezember 2026');
    expect(model.datetime).toBe('2026-12-24');
    expect(model.countryCount).toBe('2');
    expect(model.countries).toEqual(['Schweiz', 'Deutschland']);
    expect(model.moreCountries).toBeNull();
  });

  it('EN: «about», en-GB numbers, date in English', () => {
    const model = bandModel(valid(), 'en', text('en'));
    expect(model.approx).toBe('about');
    expect(model.watches).toBe('1,248');
    expect(model.sessions).toBe('38,511');
    expect(model.date).toBe('24 December 2026');
    expect(model.datetime).toBe('2026-12-24');
    expect(model.countries).toEqual(['Switzerland', 'Germany']);
  });

  it('datetime follows Europe/Zurich, not UTC', () => {
    // 23:30 UTC on 31 December is already 1 January in Zurich.
    const stats = { ...valid(), generatedAt: new Date('2026-12-31T23:30:00Z') };
    expect(bandModel(stats, 'de', text('de')).datetime).toBe('2027-01-01');
    expect(bandModel(stats, 'de', text('de')).date).toBe('1. Januar 2027');
  });

  it('10 countries with at least 10 watches and one with 9: count 10, 8 pills, «+2 weitere» / «+2 more»', () => {
    const codes = ['CH', 'DE', 'NL', 'FR', 'AT', 'IT', 'ES', 'GB', 'DK', 'BE'];
    const countries = [...codes.map((code, i) => ({ code, watches: 100 - i })), { code: 'PT', watches: 9 }];
    const stats = valid({ countries, countryCount: 11 });
    const de = bandModel(stats, 'de', text('de'));
    expect(de.countryCount).toBe('10');
    expect(de.countries).toHaveLength(8);
    expect(de.countries[0]).toBe('Schweiz');
    expect(de.countries).not.toContain('Portugal');
    expect(de.moreCountries).toBe('+2 weitere');
    const en = bandModel(stats, 'en', text('en'));
    expect(en.countries).toHaveLength(8);
    expect(en.moreCountries).toBe('+2 more');
    expect(en.countries).not.toContain('Portugal');
  });

  it('K2: no country: model without countries (two tiles)', () => {
    const model = bandModel(valid({ countries: [] }), 'de', text('de'));
    expect(model.countryCount).toBeNull();
    expect(model.countries).toEqual([]);
    expect(model.moreCountries).toBeNull();
  });

  it('texts in windsports.ts: «ungefähr»/«about», «+{n} weitere»/«+{n} more», minimum 10 in the label', () => {
    expect(text('de').statsApprox).toBe('ungefähr');
    expect(text('en').statsApprox).toBe('about');
    expect(text('de').statsMore).toBe('+{n} weitere');
    expect(text('en').statsMore).toBe('+{n} more');
    for (const lang of langs) expect(text(lang).statsCountries).toContain(String(MIN_WATCHES_PER_COUNTRY));
  });
});

describe('loadStats (K3, K4)', () => {
  afterEach(() => vi.useRealTimers());

  const respond = (status: number, body: string) => async () => new Response(body, { status });

  it(`K1: fetches ${STATS_PATH} once and returns the checked data`, async () => {
    const fetchFn = vi.fn<(input: string, init: RequestInit) => Promise<Response>>(respond(200, JSON.stringify(file())));
    const stats = await loadStats(fetchFn, now);
    expect(stats?.watches).toBe(1248);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0][0]).toBe('/data/windsports-stats.json');
    expect(fetchFn.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ['404 with the HTML error page', respond(404, '<!doctype html><title>Seite nicht gefunden</title>')],
    ['200 but HTML', respond(200, '<!doctype html>')],
    ['200 but not JSON', respond(200, '{"schemaVersion":1,')],
    ['200 with schemaVersion 2', respond(200, JSON.stringify(file({ schemaVersion: 2 })))],
    ['500', respond(500, JSON.stringify(file()))],
    ['network error', async () => { throw new TypeError('Failed to fetch'); }],
  ])('K3/K4: %s gives null, no retry', async (_, impl) => {
    const fetchFn = vi.fn(impl);
    expect(await loadStats(fetchFn, now)).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it(`K4: no answer within ${FETCH_TIMEOUT_MS} ms: aborts the request and gives null`, async () => {
    vi.useFakeTimers();
    expect(FETCH_TIMEOUT_MS).toBe(3000);
    let signal: AbortSignal | undefined;
    const fetchFn = vi.fn((_: string, init: RequestInit) => {
      signal = init.signal ?? undefined;
      return new Promise<Response>(() => {});
    });
    const result = loadStats(fetchFn, now);
    await vi.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS - 1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toBeNull();
    expect(signal?.aborted).toBe(true);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('WindsportsStats component', () => {
  const render = async (lang: 'de' | 'en') => (await AstroContainer.create()).renderToString(WindsportsStats, { props: { lang } });

  it.each(langs)('K0/K5: renders hidden, with h2, dl with three tiles, country list and time, no figures (%s)', async (lang) => {
    const html = await render(lang);
    const t = windsportsText[lang];
    expect(html).toMatch(/<section\b(?=[^>]*\shidden)(?=[^>]*data-stats\b)[^>]*>/);
    expect(html).toMatch(new RegExp(`<h2\\b[^>]*class="label"[^>]*>${t.statsHeading}</h2>`));
    expect(html.match(/<dt\b/g)).toHaveLength(3);
    for (const label of [t.statsWatches, t.statsSessions, t.statsCountries]) expect(html).toContain(label);
    // E02-REQ-25: «ungefähr» / «about» over watches and sessions only, not over the countries tile.
    expect(html.match(new RegExp(`>${t.statsApprox}<`, 'g'))).toHaveLength(2);
    const countries = /<div\b[^>]*data-stats-countries[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
    expect(countries).toContain(t.statsCountries);
    expect(countries).not.toContain(t.statsApprox);
    expect(countries).not.toContain('class="approx"');
    expect(html).toMatch(new RegExp(`<ul\\b[^>]*aria-label="${t.statsCountriesList}"`));
    expect(html).toMatch(/<time\b[^>]*data-stats-date/);
    expect(html).not.toMatch(/<a\b|aria-live/);
    // No figure in the HTML: they come only from the file.
    expect(html).not.toMatch(/data-stats-(watches|sessions|country-count)[^>]*>[^<]+</);
  });
});

describe('built microsite: usage-figures band', () => {
  const dist = fileURLToPath(new URL('../dist', import.meta.url));
  if (!existsSync(dist)) {
    it('needs a build first', () => {
      throw new Error('site/dist is missing: run "npm run build" before the tests');
    });
    return;
  }
  const read = (path: string) => readFileSync(join(dist, ...path.split('/').filter(Boolean), 'index.html'), 'utf8');

  for (const lang of langs) {
    const path = windsportsPath(lang);

    it(`E02-REQ-11: ${path} has the band hidden in the HTML, the rest of the page is complete`, () => {
      const html = read(path);
      const section = /<section\b[^>]*data-stats\b[^>]*>/.exec(html)?.[0] ?? '';
      expect(section).toMatch(/\shidden(\s|>|=)/);
      expect(html.match(/data-stats(\s|>)/g)).toHaveLength(1);
      expect(html).toContain(windsportsText[lang].featuresHeading);
      expect(html).toContain('data-closing');
    });

    it(`E02-REQ-10: ${path} has the band directly under the stage and before the features`, () => {
      const html = read(path);
      const stageEnd = html.indexOf('</section>', html.indexOf('class="stage'));
      const band = html.search(/<section\b[^>]*data-stats\b/);
      const features = html.indexOf('id="features-heading"');
      expect(stageEnd).toBeGreaterThan(-1);
      expect(band).toBeGreaterThan(stageEnd);
      expect(html.slice(stageEnd + '</section>'.length, band).trim()).toBe('');
      expect(features).toBeGreaterThan(band);
    });

    it(`E02-REQ-11: ${path} loads the figures with an inline module script from ${STATS_PATH}`, () => {
      const html = read(path);
      const script = /<script type="module">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? '';
      expect(script).toContain(STATS_PATH);
      expect(script).toMatch(/AbortController/);
      expect(script).not.toMatch(/innerHTML/);
    });
  }
});
