// E02-REQ-18, AD-32: OKR-4 report on CloudFront log fixtures with invented values only (IPs from
// 192.0.2.0/24 and 198.51.100.0/24, user agents marked FixtureUA). The fixtures hold 20 calls of the
// microsite (one of them a double visit), one bot, two moves with src=windsports and noise lines
// (404, POST, shop without src, other src, 304, other pages).
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { gzipSync } from 'node:zlib';
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import {
  classify,
  decodeAgent,
  formatReport,
  formatShare,
  hasTeaserSrc,
  isBot,
  monthsBetween,
  Okr4Counter,
  parseFields,
  shiftMonth,
} from '../src/okr4.ts';
import { keyInRange, parseOptions, run, UsageError, type S3Like } from '../scripts/okr4-report.ts';
import { fixture } from './helpers.ts';

const FILES = ['cloudfront-2026-11-a.log', 'cloudfront-2026-11-b.log'];
const lines = (name: string) => fixture(name).toString('utf8').split('\n');

/** IP addresses and user agents of the fixtures (raw and decoded): none may reach the output. */
function personal(): string[] {
  const values = new Set<string>();
  for (const name of [...FILES, 'cloudfront-no-fields.log']) {
    for (const line of lines(name)) {
      if (!line || line.startsWith('#')) continue;
      const cols = line.split('\t');
      values.add(cols[4]);
      values.add(cols[10]);
      values.add(decodeURIComponent(cols[10]));
    }
  }
  return [...values, 'FixtureUA', 'FIXTUREREQ', '192.0.2.', '198.51.100.'];
}

const header = '#Version: 1.0\n#Fields: date time c-ip cs-method cs-uri-stem sc-status cs(User-Agent) cs-uri-query\n';
const row = (date: string, ip: string, path: string, query = '-', ua = 'Agent', method = 'GET', status = '200') =>
  [date, '10:00:00', ip, method, path, status, ua, query].join('\t');

describe('okr4 logic', () => {
  it('parses the #Fields line', () => {
    expect(parseFields('#Fields: date time c-ip')).toEqual(['date', 'time', 'c-ip']);
    expect(parseFields('#Version: 1.0')).toBeUndefined();
  });

  it('decodes the user agent (also twice encoded) and filters bots', () => {
    expect(decodeAgent('Mozilla/5.0%20(X)')).toBe('mozilla/5.0 (x)');
    expect(decodeAgent('Bad%E0%A4%A')).toBe('bad%e0%a4%a');
    expect(isBot('Mozilla%2520Googlebot')).toBe(true);
    for (const ua of ['Twitterbot', 'SomeCrawler', 'Baiduspider', 'Slack%20Link%20Preview', 'BOT']) expect(isBot(ua), ua).toBe(true);
    expect(isBot('Mozilla/5.0%20(iPhone)')).toBe(false);
  });

  it('reads src=windsports from the query only', () => {
    expect(hasTeaserSrc('src=windsports')).toBe(true);
    expect(hasTeaserSrc('a=1&src=windsports')).toBe(true);
    expect(hasTeaserSrc('src=newsletter')).toBe(false);
    expect(hasTeaserSrc('srcx=windsports')).toBe(false);
    expect(hasTeaserSrc('-')).toBe(false);
  });

  it('classifies visits and moves: GET, 200, microsite and shop paths', () => {
    expect(classify('GET', '200', '/de/windsports/', '-')).toBe('visit');
    expect(classify('GET', '200', '/en/windsports/index.html', '-')).toBe('visit');
    expect(classify('GET', '200', '/en/windsports/', 'src=windsports')).toBe('visit');
    expect(classify('GET', '200', '/de/windsports/x.png', '-')).toBeUndefined();
    expect(classify('GET', '200', '/fr/windsports/', '-')).toBeUndefined();
    expect(classify('HEAD', '200', '/de/windsports/', '-')).toBeUndefined();
    expect(classify('GET', '304', '/de/windsports/', '-')).toBeUndefined();
    expect(classify('GET', '200', '/de/shop/windsurf-nose-guard/', 'src=windsports')).toBe('move');
    expect(classify('GET', '200', '/en/shop/sup-board-lock/', 'src=windsports')).toBe('move');
    expect(classify('GET', '200', '/de/shop/windsurf-nose-guard/', '-')).toBeUndefined();
    expect(classify('POST', '200', '/de/shop/x/', 'src=windsports')).toBeUndefined();
  });

  it('counts the same IP, user agent and day once, another day again, per month of the line', async () => {
    const counter = new Okr4Counter();
    const text =
      header +
      [
        row('2026-10-31', '192.0.2.1', '/de/windsports/'),
        row('2026-10-31', '192.0.2.1', '/de/windsports/'),
        row('2026-10-31', '192.0.2.1', '/de/windsports/', '-', 'Other'),
        row('2026-11-01', '192.0.2.1', '/de/windsports/'),
        row('2026-11-01', '192.0.2.1', '/de/shop/a/', 'src=windsports'),
        row('2026-11-01', '192.0.2.1', '/de/shop/b/', 'src=windsports'),
      ].join('\n');
    expect(await counter.addFile(text.split('\n'))).toBe('counted');
    expect(counter.results()).toEqual([
      { month: '2026-10', visits: 2, moves: 0 },
      { month: '2026-11', visits: 1, moves: 1 },
    ]);
  });

  it('skips a file without #Fields line or without a required field, counts nothing from it', async () => {
    const counter = new Okr4Counter();
    expect(await counter.addFile(lines('cloudfront-no-fields.log'))).toBe('no-fields');
    expect(await counter.addFile(['#Fields: date time c-ip', row('2026-11-01', '192.0.2.1', '/de/windsports/')])).toBe('missing-fields');
    expect(counter.results()).toEqual([]);
  });

  it('ignores lines outside the month range and lists every month of the range', async () => {
    const counter = new Okr4Counter({ from: '2026-11', to: '2027-01' });
    await counter.addFile((header + [row('2026-10-31', '192.0.2.1', '/de/windsports/'), row('2026-12-02', '192.0.2.1', '/de/windsports/')].join('\n')).split('\n'));
    expect(counter.results()).toEqual([
      { month: '2026-11', visits: 0, moves: 0 },
      { month: '2026-12', visits: 1, moves: 0 },
      { month: '2027-01', visits: 0, moves: 0 },
    ]);
  });

  it('months and share', () => {
    expect(monthsBetween('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
    expect(formatShare(19, 2)).toBe('10.5 %');
    expect(formatShare(0, 0)).toBe('–');
    expect(formatShare(4, 4)).toBe('100.0 %');
  });

  it('formats one line per month: month, visits, moves, share', () => {
    expect(formatReport([{ month: '2026-11', visits: 19, moves: 2 }]).split('\n')).toEqual([
      'Monat    Besuche  Wechsel   Anteil',
      '2026-11       19        2   10.5 %',
    ]);
  });

  it('E02-REQ-18: fixtures give 19 visits, 2 moves, 10.5 % in 2026-11', async () => {
    const counter = new Okr4Counter();
    for (const name of FILES) expect(await counter.addFile(lines(name))).toBe('counted');
    expect(counter.results()).toEqual([{ month: '2026-11', visits: 19, moves: 2 }]);
  });
});

describe('okr4 report script', () => {
  const KEYS = {
    'cloudfront/E1ABCDEF.2026-11-14-10.aaaa1111.gz': 'cloudfront-2026-11-a.log',
    'cloudfront/E1ABCDEF.2026-11-21-11.bbbb2222.gz': 'cloudfront-2026-11-b.log',
    'cloudfront/E1ABCDEF.2026-11-21-12.cccc3333.gz': 'cloudfront-no-fields.log',
  } as Record<string, string>;

  /** Fake S3: two pages of keys, gzipped fixtures as streams; records every command. */
  function fakeS3(options: { failWith?: string } = {}) {
    const sent: unknown[] = [];
    const s3: S3Like = {
      async send(command) {
        sent.push(command);
        if (options.failWith) throw Object.assign(new Error(`Access to bucket du-secret-bucket denied`), { name: options.failWith });
        if (command instanceof ListObjectsV2Command) {
          const keys = Object.keys(KEYS);
          if (!command.input.ContinuationToken) {
            return { Contents: keys.slice(0, 2).map((Key) => ({ Key })), IsTruncated: true, NextContinuationToken: 'page-2' };
          }
          return { Contents: [...keys.slice(2), 'cloudfront/E1ABCDEF.2026-08-01-00.dddd4444.gz', 'cloudfront/readme.txt'].map((Key) => ({ Key })), IsTruncated: false };
        }
        if (command instanceof GetObjectCommand) {
          const name = KEYS[command.input.Key ?? ''];
          // An older file outside every fixture month: only the header.
          const content = name ? readFileSync(new URL(`./fixtures/${name}`, import.meta.url)) : Buffer.from(header);
          const gz = gzipSync(content);
          return { Body: Readable.from([gz.subarray(0, 50), gz.subarray(50)]) };
        }
        throw new Error('unexpected command');
      },
    };
    return { s3, sent };
  }

  async function report(argv: string[], s3: S3Like) {
    const out: string[] = [];
    const err: string[] = [];
    const profiles: (string | undefined)[] = [];
    const code = await run(argv, { out: (l) => out.push(l), err: (l) => err.push(l) }, (profile) => {
      profiles.push(profile);
      return s3;
    });
    return { code, out: out.join('\n'), err: err.join('\n'), profiles };
  }

  it('OKR-4: prints one line per month, only aggregated numbers, sends only List and Get', async () => {
    const { s3, sent } = fakeS3();
    const result = await report(['--bucket', 'du-prod-web-logs', '--profile', 'du-sso', '--from', '2026-10', '--to', '2026-11'], s3);
    expect(result.code).toBe(0);
    expect(result.profiles).toEqual(['du-sso']);
    expect(result.out.split('\n')).toEqual([
      'Monat    Besuche  Wechsel   Anteil',
      '2026-10        0        0        –',
      '2026-11       19        2   10.5 %',
    ]);
    // The file without #Fields is skipped with a note that names only its key, no content.
    expect(result.err).toBe('Hinweis: cloudfront/E1ABCDEF.2026-11-21-12.cccc3333.gz ohne #Fields-Zeile, übersprungen');
    for (const command of sent) expect(command instanceof ListObjectsV2Command || command instanceof GetObjectCommand).toBe(true);
    expect(sent.filter((c) => c instanceof ListObjectsV2Command)).toHaveLength(2);
    // Out of range (2026-08) and keys without a date are never read.
    expect(sent.filter((c) => c instanceof GetObjectCommand).map((c) => (c as GetObjectCommand).input.Key)).toEqual(Object.keys(KEYS));
    const list = sent[0] as ListObjectsV2Command;
    expect(list.input).toMatchObject({ Bucket: 'du-prod-web-logs', Prefix: 'cloudfront/' });
    for (const value of personal()) {
      expect(result.out, value).not.toContain(value);
      expect(result.err, value).not.toContain(value);
    }
  });

  it('broken download: the body fails mid-stream, the run ends with exit 1 instead of hanging', async () => {
    const gz = gzipSync(readFileSync(new URL('./fixtures/cloudfront-2026-11-a.log', import.meta.url)));
    let body: Readable | undefined;
    const s3: S3Like = {
      async send(command) {
        if (command instanceof ListObjectsV2Command) return { Contents: [{ Key: 'cloudfront/E1ABCDEF.2026-11-14-10.aaaa1111.gz' }], IsTruncated: false };
        body = new Readable({ read() {} });
        body.push(gz.subarray(0, 40));
        setTimeout(() => body!.destroy(Object.assign(new Error('socket hang up'), { name: 'ECONNRESET' })), 10);
        return { Body: body };
      },
    };
    const result = await report(['--bucket', 'b'], s3);
    expect(result.code).toBe(1);
    expect(result.out).toBe('');
    expect(result.err).toBe('Fehler: ECONNRESET');
    expect(body!.destroyed).toBe(true);
  }, 5000);

  it('without range: all months found', async () => {
    const { s3 } = fakeS3();
    const result = await report(['--bucket', 'b'], s3);
    expect(result.code).toBe(0);
    expect(result.profiles).toEqual([undefined]);
    expect(result.out.split('\n').slice(1)).toEqual(['2026-11       19        2   10.5 %']);
  });

  it('access error: exit code ≠ 0 with the name of the error only', async () => {
    const { s3 } = fakeS3({ failWith: 'AccessDenied' });
    const result = await report(['--bucket', 'du-secret-bucket', '--profile', 'du-sso'], s3);
    expect(result.code).toBe(1);
    expect(result.out).toBe('');
    expect(result.err).toBe('Fehler: AccessDenied');
  });

  it('options: --bucket required, months YYYY-MM, prefix default cloudfront/', async () => {
    expect(() => parseOptions([])).toThrow(UsageError);
    expect(() => parseOptions(['--bucket', 'b', '--from', '2026-13'])).toThrow(/--from must be YYYY-MM/);
    expect(() => parseOptions(['--bucket', 'b', '--from', '2026-12', '--to', '2026-11'])).toThrow(/--from is after --to/);
    expect(() => parseOptions(['--bucket', 'b', '--unknown'])).toThrow(UsageError);
    expect(parseOptions(['--bucket', 'b'])).toEqual({ bucket: 'b', prefix: 'cloudfront/', profile: undefined, range: { from: undefined, to: undefined } });
    const { s3, sent } = fakeS3();
    expect((await report([], s3)).code).toBe(2);
    expect(sent).toHaveLength(0);
  });

  it('key filter keeps one month of margin around the range', () => {
    const key = (d: string) => `cloudfront/E1ABCDEF.${d}-00.abc.gz`;
    expect(keyInRange(key('2026-11-14'), {})).toBe(true);
    expect(keyInRange(key('2026-12-01'), { from: '2026-11', to: '2026-11' })).toBe(true);
    expect(keyInRange(key('2026-10-31'), { from: '2026-11', to: '2026-11' })).toBe(true);
    expect(keyInRange(key('2026-09-30'), { from: '2026-11' })).toBe(false);
    expect(keyInRange(key('2027-01-01'), { to: '2026-11' })).toBe(false);
    expect(keyInRange('cloudfront/readme.txt', {})).toBe(false);
  });
});
