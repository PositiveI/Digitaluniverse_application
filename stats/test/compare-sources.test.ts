// E06-REQ-32 (Story 6.2): comparison of daten.csv and windsports-events on the switch day; prints only
// sums, exit 0 equal, 1 difference, 2 error. Fake clients, invented fixture values only.
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { WINDSPORTS_RAW } from '../../infra/lib/windsports-raw.ts';
import { planImport } from '../../windsports/scripts/import-csv.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { aggregate } from '../src/aggregate.ts';
import { compareStats, parseOptions, run, UsageError, type Clients } from '../scripts/compare-sources.ts';
import { dynamoError, fakeDynamo, item, type Item } from './dynamo-fake.ts';
import { body, fixture, fixturePath } from './helpers.ts';

const now = new Date('2026-12-26T02:15:04Z');
const liveCsv = fixture('sessions-live.csv');
const importedItems = (): Item[] => planImport(liveCsv.toString('utf8')).items.map((event) => item(event));
const secrets = () =>
  [...new Set(planImport(liveCsv.toString('utf8')).items.flatMap((e) => [e.id, e.watch_id, e.latitude, e.longitude].map((v) => v.trim())))].filter(
    (v) => v.length >= 4 && v !== 'undefined',
  );

function fakeS3(raw: Buffer | Error) {
  const gets: Array<Record<string, unknown>> = [];
  const s3 = {
    async send(command: GetObjectCommand) {
      gets.push(command.input as unknown as Record<string, unknown>);
      if (raw instanceof Error) throw raw;
      return { Body: body(raw) };
    },
  };
  return { s3, gets };
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  return { io: { out: (l: string) => out.push(l), err: (l: string) => err.push(l) }, out, err };
}

const clients = (s3: Clients['s3'], dynamo: Clients['dynamo']) => () => ({ s3, dynamo });

describe('compare-sources', () => {
  it('same data in CSV (S3) and table: only sums, deviation 0, exit 0', async () => {
    const { s3, gets } = fakeS3(liveCsv);
    const { dynamo, scans } = fakeDynamo(importedItems(), { pageSize: 4 });
    const { io: output, out, err } = io();
    const code = await run(['--profile', 'du'], output, clients(s3, dynamo), now);
    expect(code).toBe(0);
    expect(err).toEqual([]);
    expect(gets).toEqual([{ Bucket: WINDSPORTS_RAW.bucketName, Key: WINDSPORTS_RAW.key }]);
    expect(scans.length).toBeGreaterThan(1);
    expect(scans.every((s) => s.TableName === 'windsports-events')).toBe(true);
    expect(out[0]).toBe('Stichtag: 2026-12-26T02:15:04.000Z (beide Quellen), Mindestzahl Länder: 10');
    expect(out).toContain('sessions              10        10        0');
    expect(out).toContain('watches               8         8         0');
    expect(out).toContain('countryCount          5         5         0');
    expect(out.at(-1)).toBe('Ergebnis: gleich (Abweichung 0)');
    const text = out.join('\n');
    for (const secret of secrets()) expect(text).not.toContain(secret);
  });

  it('--file reads the local copy instead of S3', async () => {
    const { s3, gets } = fakeS3(new Error('must not be called'));
    const { dynamo } = fakeDynamo(importedItems());
    const { io: output } = io();
    expect(await run(['--file', fixturePath('sessions-live.csv'), '--min-watches', '1'], output, clients(s3, dynamo), now)).toBe(0);
    expect(gets).toEqual([]);
  });

  it('a missing item in the table: deviation shown as numbers only, exit 1', async () => {
    const { s3 } = fakeS3(liveCsv);
    const items = importedItems().filter((i) => i.id.S !== 'fx-live-0013');
    const { dynamo } = fakeDynamo(items);
    const { io: output, out } = io();
    const code = await run(['--min-watches', '1'], output, clients(s3, dynamo), now);
    expect(code).toBe(1);
    expect(out).toContain('sessions              10        9         -1');
    expect(out).toContain('countries (Liste)     abweichend');
    expect(out.at(-1)).toBe('Ergebnis: ABWEICHUNG, Schalter nicht umstellen');
    const text = out.join('\n');
    for (const secret of secrets()) expect(text).not.toContain(secret);
  });

  it.each([
    ['table missing', dynamoError('ResourceNotFoundException'), 'Fehler beim Lesen der Tabelle: RAW_TABLE_NOT_FOUND'],
    ['scan denied', dynamoError('AccessDeniedException'), 'Fehler beim Lesen der Tabelle: RAW_ACCESS_DENIED'],
  ])('%s: exit 2, only the code', async (_, error, line) => {
    const { s3 } = fakeS3(liveCsv);
    const { dynamo } = fakeDynamo(importedItems(), { error });
    const { io: output, out, err } = io();
    expect(await run([], output, clients(s3, dynamo), now)).toBe(2);
    expect(err).toEqual([line]);
    expect(out).toEqual([]);
  });

  it('CSV not readable: exit 2 with the error name, no table scan', async () => {
    const { s3 } = fakeS3(Object.assign(new Error('AccessDenied: windsports/daten.csv fx-live-watch-1'), { name: 'AccessDenied' }));
    const { dynamo, scans } = fakeDynamo(importedItems());
    const { io: output, err } = io();
    expect(await run([], output, clients(s3, dynamo), now)).toBe(2);
    expect(err).toEqual(['Fehler beim Lesen der CSV: AccessDenied']);
    expect(scans).toHaveLength(0);
  });

  it('CSV without watch_id column: exit 2 with the job code', async () => {
    const { s3 } = fakeS3(fixture('no-watch-id.csv'));
    const { dynamo } = fakeDynamo(importedItems());
    const { io: output, err } = io();
    expect(await run([], output, clients(s3, dynamo), now)).toBe(2);
    expect(err).toEqual(['Fehler beim Lesen der CSV: MISSING_COLUMN_WATCH_ID']);
  });

  it('usage errors: exit 2', async () => {
    const { s3 } = fakeS3(liveCsv);
    const { dynamo } = fakeDynamo([]);
    for (const argv of [['--unknown'], ['--file', ' '], ['--table', ''], ['--min-watches', '0'], ['positional']]) {
      const { io: output, err } = io();
      expect(await run(argv, output, clients(s3, dynamo), now)).toBe(2);
      expect(err.join('\n')).toContain('usage: npm run compare-sources');
    }
    expect(() => parseOptions(['--min-watches', 'x'])).toThrow(UsageError);
    expect(parseOptions([])).toEqual({ file: undefined, profile: undefined, table: 'windsports-events', minWatchesPerCountry: 10 });
  });
});

describe('compareStats verdict', () => {
  const base = () => aggregate(body(liveCsv), { minWatchesPerCountry: 1, now });

  it('equal files are equal', async () => {
    expect(compareStats(await base(), await base()).equal).toBe(true);
  });

  it('only countries differ (same sums and list length): not equal', async () => {
    const csv = await base();
    const table = { ...csv, countries: csv.countries.map((c, i) => (i === 0 ? { ...c, watches: c.watches + 1 } : c)) };
    const { equal, lines } = compareStats(csv, table);
    expect(equal).toBe(false);
    expect(lines).toContain('countries (Liste)     abweichend');
  });

  it('only since differs: not equal', async () => {
    const csv = await base();
    const { equal, lines } = compareStats(csv, { ...csv, since: '2019-01' });
    expect(equal).toBe(false);
    expect(lines.at(-1)).toMatch(/abweichend$/);
  });
});

describe('--file path', () => {
  it('a relative --file resolves against INIT_CWD (where npm was started), an absolute one stays', () => {
    const saved = process.env.INIT_CWD;
    const operatorDir = join(tmpdir(), 'fx-operator');
    process.env.INIT_CWD = operatorDir;
    try {
      expect(parseOptions(['--file', 'daten.csv']).file).toBe(join(operatorDir, 'daten.csv'));
      expect(parseOptions(['--file', fixturePath('sessions-live.csv')]).file).toBe(fixturePath('sessions-live.csv'));
    } finally {
      if (saved === undefined) delete process.env.INIT_CWD;
      else process.env.INIT_CWD = saved;
    }
  });
});
